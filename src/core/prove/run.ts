/**
 * Sends a committed plan one transaction at a time.
 *
 * Two rules keep a quota from being spent twice. A signed transaction is stored before it is
 * broadcast, and a step that has a stored transaction is only ever looked up by its hash: nothing
 * new is signed for it.
 */
import { type Address, type Hex, numberToHex } from 'viem';
import { readAccount, readVault } from '../admission/state.ts';
import { CannotJudgeError, WontpayError } from '../errors.ts';
import { missed, observeAbsent, observeDirect, observeIncluded } from '../evidence/observe.ts';
import { blockGroups, groupSentences, sharedSteps } from '../evidence/together.ts';
import type { Observation, PackStep, PlanStep, Send } from '../evidence/types.ts';
import { createGuard, type Decision, type Guard } from '../guard/guard.ts';
import { ALLOWANCE_HOLD, isHeld } from '../guard/record.ts';
import type { GuardRequest } from '../guard/types.ts';
import { type Json, object, quantity } from '../rpc/parse.ts';
import type { Rpc } from '../rpc/rpc.ts';
import { describeSendError, meaningNote, parseNodeError } from '../rpc/send-error.ts';
import { judgeStep, predictMoves } from '../suite/check.ts';
import { type Signer, signPlainTx, signSponsoredTx } from '../tx/signer.ts';
import { stepCost, stepOf, suiteOf } from './plan.ts';
import type { LedgerState, LedgerStep, RunOptions, Stop } from './types.ts';

const refused = (reason: string): Stop => ({ kind: 'refused', reason });
const pending = (reason: string): Stop => ({ kind: 'pending', reason });

/** Waits between looks for a receipt, about a minute in all; shorter when the node said no. */
const WAIT_SENT = [1500, 1500, 2000, 2000, 3000, 3000, 5000, 5000, 10000, 10000, 10000, 10000];
const WAIT_REFUSED = [3000, 5000, 7000];

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function broadcast(rpc: Rpc, raw: Hex, hash: Hex): Promise<Send> {
  try {
    // Never retried: the Rpc sends this method once.
    const response = await rpc.request('eth_sendRawTransaction', [raw]);
    if ('error' in response) return { accepted: false, error: JSON.stringify(response.error) };
    return response.result === hash
      ? { accepted: true, error: null }
      : { accepted: true, error: `the endpoint answered ${JSON.stringify(response.result)}` };
  } catch (error) {
    if (!(error instanceof WontpayError)) throw error;
    return { accepted: null, error: error.message };
  }
}

async function waitForReceipt(rpc: Rpc, hash: Hex, send: Send, options: RunOptions) {
  const sleep = options.sleep ?? pause;
  for (const wait of send.accepted === false ? WAIT_REFUSED : WAIT_SENT) {
    await sleep(wait);
    const receipt = await rpc.result('eth_getTransactionReceipt', [hash]);
    if (receipt !== null) return object(receipt, 'receipt');
  }
  return null;
}

/**
 * What the node's error to a send means, as a note, or undefined when the node took the send. The
 * hash is not looked up here: the run does that itself.
 */
async function meaningOf(
  rpc: Rpc,
  send: Send,
  sponsor?: Address,
  maxFeePerGas?: string,
): Promise<string | undefined> {
  if (send.accepted !== false || send.error === null) return undefined;
  const error = parseNodeError(send.error);
  if (error === null) return undefined;
  const story = await describeSendError(rpc, error, {
    ...(sponsor === undefined ? {} : { sponsor }),
    ...(maxFeePerGas === undefined ? {} : { maxFeePerGas: BigInt(maxFeePerGas) }),
  });
  return meaningNote(story);
}

const known = async (rpc: Rpc, hash: Hex) =>
  (await rpc.result('eth_getTransactionByHash', [hash])) !== null;

/** What the senders have paid so far in this run. Anything unclear counts at its worst. */
export function spent(state: LedgerState): bigint {
  const included = state.commitment?.included;
  let total = included ? BigInt(included.gasUsed) * BigInt(included.effectiveGasPrice) : 0n;
  for (const [i, entry] of state.steps.entries()) {
    const step = state.plan.steps[i];
    const observed = entry?.observed;
    if (!step || !observed) continue;
    const cost = stepCost(step, null);
    if (observed.paidBy === 'undetermined') total += cost.senderWorst;
    if (observed.paidBy === 'sender' && observed.receipt) {
      total += BigInt(observed.receipt.gasUsed) * BigInt(observed.receipt.effectiveGasPrice);
    }
    if (observed.outcome === 'success' && step.to !== step.sender) total += BigInt(step.value);
  }
  return total;
}

function overCap(state: LedgerState, next: bigint, options: RunOptions): Stop | null {
  const { maxSpend } = options;
  if (maxSpend === undefined || spent(state) + next <= maxSpend) return null;
  return refused(
    `the spend cap would be exceeded: ${spent(state)} wei paid, ${next} wei more expected, cap ${maxSpend} wei`,
  );
}

async function pendingNonce(rpc: Rpc, address: string): Promise<bigint> {
  return quantity(await rpc.result('eth_getTransactionCount', [address, 'pending']), 'nonce');
}

const signedElsewhere = (txHash: Hex) =>
  `${txHash} was signed earlier and the chain does not have it. Nothing new is signed for it. To send the stored bytes again, resume with --rebroadcast.`;

/** Sends stored bytes again, if whoever runs this agrees. Returns why not, or null. */
async function resend(
  rpc: Rpc,
  state: LedgerState,
  entry: { txHash: Hex; raw: Hex; send: Send | null },
  what: string,
  options: RunOptions,
): Promise<Stop | null> {
  const agreed = await options.confirmRebroadcast?.({ what, txHash: entry.txHash });
  if (agreed === false) {
    return refused(`${what}: not confirmed, so the stored bytes of ${entry.txHash} were not sent.`);
  }
  entry.send = await broadcast(rpc, entry.raw, entry.txHash);
  options.ledger.save(state);
  return null;
}

/** Returns why it stopped, or null when the commitment is on chain. */
async function commit(rpc: Rpc, state: LedgerState, options: RunOptions): Promise<Stop | null> {
  const reverted = (status: number) => (status === 1 ? null : refused('the commitment reverted'));
  const { plan, hash, commitmentFees } = state;
  const gas = BigInt(commitmentFees.gas);
  const maxFeePerGas = BigInt(commitmentFees.maxFeePerGas);
  let entry = state.commitment;
  if (entry?.included) return reverted(entry.included.status);

  if (!entry) {
    const signer = Object.values(options.signers).find((s) => s.address === plan.committer);
    if (!signer) return refused(`no key for the committer ${plan.committer}`);
    const nonce = await pendingNonce(rpc, plan.committer);
    if (nonce !== BigInt(plan.committerNonce)) {
      return refused(
        `the committer's nonce is ${nonce}, the plan was made for ${plan.committerNonce}; start a new run`,
      );
    }
    const capped = overCap(state, gas * maxFeePerGas, options);
    if (capped) return capped;
    const signed = await signPlainTx(
      {
        chainId: BigInt(plan.chainId),
        nonce,
        maxFeePerGas,
        maxPriorityFeePerGas: 0n,
        gas,
        to: plan.committer,
        data: hash,
      },
      signer,
    );
    entry = { txHash: signed.hash, raw: signed.raw, send: null, included: null };
    state.commitment = entry;
    options.ledger.save(state);
    entry.send = await broadcast(rpc, signed.raw, signed.hash);
    options.ledger.save(state);
  } else if (!(await known(rpc, entry.txHash))) {
    if (options.rebroadcast) {
      const stopped = await resend(rpc, state, entry, 'the commitment', options);
      if (stopped) return stopped;
    } else if (entry.send?.accepted !== false) {
      return pending(signedElsewhere(entry.txHash));
    }
  }

  const send = entry.send ?? { accepted: null, error: null };
  const receipt = await waitForReceipt(rpc, entry.txHash, send, options);
  if (!receipt) {
    const meant = send.accepted === false ? await meaningOf(rpc, send) : undefined;
    return send.accepted === false
      ? refused(
          `the node rejected the commitment: ${send.error}${meant === undefined ? '' : `. ${meant}`}`,
        )
      : pending(`the commitment ${entry.txHash} is not included yet; resume later`);
  }
  entry.included = includedAt(receipt);
  options.ledger.save(state);
  options.report?.({ kind: 'commitment', txHash: entry.txHash, block: entry.included.blockNumber });
  return reverted(entry.included.status);
}

const includedAt = (receipt: Json) => ({
  blockNumber: `${quantity(receipt.blockNumber, 'block number')}`,
  transactionIndex: Number(quantity(receipt.transactionIndex, 'index')),
  status: Number(quantity(receipt.status, 'status')),
  gasUsed: `${quantity(receipt.gasUsed, 'gas used')}`,
  effectiveGasPrice: `${quantity(receipt.effectiveGasPrice, 'gas price')}`,
});

/** The node's answer for this step now, at a block no older than what was just sent. */
async function simulateNow(
  rpc: Rpc,
  state: LedgerState,
  step: PlanStep,
  notBefore: bigint,
  options: RunOptions,
): Promise<{
  answer: boolean | null;
  recorded: PackStep['beforeSigning'];
  /** Why the watched accounts forbid signing, or null. */
  bystander: string | null;
}> {
  for (let attempt = 0; ; attempt += 1) {
    const header = object(await rpc.result('eth_getBlockByNumber', ['latest', false]), 'block');
    const block = {
      number: quantity(header.number, 'block number'),
      baseFee: quantity(header.baseFeePerGas, 'base fee'),
      timestamp: quantity(header.timestamp, 'timestamp'),
      // The plan holds every fee in wei, so the node's gas price is not needed here.
      gasPrice: null,
    };
    if (block.number >= notBefore) {
      const at = numberToHex(block.number);
      const account = await readAccount(rpc, step.sender, at);
      const vault = await readVault(rpc, state.plan.sponsor, at);
      const suite = suiteOf(state.plan);
      const planned = stepOf(state.plan, step);
      const claimed = { address: step.willPay?.sender ?? step.sender, nonce: account.nonce };
      // A refusal predicted from a finding about gas (willPay runs out of gas) is judged the same way:
      // asked again at a sufficient limit, so that the same answer is reached.
      const diagnose = step.prediction.outcome === 'refused';
      const judged = await judgeStep(rpc, suite, planned, account, vault, block, claimed, diagnose);
      const { outcome, method, detail, returns } = judged;
      // Every watched account but the sender, with the change the file commits to: none, a
      // declared move, or for the claimed account of a direct call its stated quota change.
      const held = (state.plan.watch ?? []).flatMap((name) => {
        const address = state.plan.accounts[name] as Address;
        if (address === step.sender) return [];
        const stated = address === step.willPay?.sender ? step.expect.quota : null;
        const committed = stated === null ? (planned.expect.moves?.[name] ?? 0n) : BigInt(stated);
        return [{ name, address, committed }];
      });
      let bystander: string | null = null;
      // A rejected request is never included, so it can move nothing.
      if (held.length > 0 && outcome !== 'rejected') {
        const moves = await predictMoves(rpc, suite, judged, held, account.balance, at);
        for (const [i, { name, change }] of moves.entries()) {
          if (change === held[i]?.committed) continue;
          bystander =
            change === null
              ? `what the watched account ${name} would do cannot be established at block ${block.number}`
              : `the node now predicts the quota of the watched account ${name} would change by ${change} wei`;
          break;
        }
      }
      return {
        answer: returns,
        recorded: { block: `${block.number}`, outcome, method, detail },
        bystander,
      };
    }
    if (attempt === 5) {
      throw new CannotJudgeError(`The endpoint is still behind block ${notBefore}.`);
    }
    await (options.sleep ?? pause)(1500);
  }
}

/** The bytes of a step. Signing is deterministic: the same key and plan give the same bytes. */
async function signRequest(state: LedgerState, step: PlanStep, signer: Signer) {
  const common = {
    chainId: BigInt(state.plan.chainId),
    nonce: BigInt(step.nonce),
    maxPriorityFeePerGas: BigInt(step.maxPriorityFeePerGas),
    maxFeePerGas: BigInt(step.maxFeePerGas),
    gas: BigInt(step.gas),
    to: step.to,
    data: step.data,
  };
  return step.willPay
    ? signPlainTx(common, signer)
    : signSponsoredTx(
        {
          ...common,
          value: BigInt(step.value),
          accessList: [],
          payer: state.plan.sponsor,
          payerData: step.payerData,
        },
        signer,
      );
}

/**
 * Refuses, before anything is paid for, a run that would sign a transaction already in published
 * evidence. One that never reached a block is otherwise valid still, and sending it again changes
 * what the node says about that evidence.
 */
async function reusesEvidence(state: LedgerState, options: RunOptions): Promise<Stop | null> {
  for (const step of state.plan.steps) {
    const signer = options.signers[step.from];
    if (state.steps[step.index - 1] || signer?.address !== step.sender) continue;
    const { hash } = await signRequest(state, step, signer);
    const where = options.recorded?.get(hash);
    if (where === undefined) continue;
    return refused(
      `step ${step.index}: it would sign exactly the bytes of ${hash}, already recorded in ${where}. Use a new key for ${step.from}. Nothing was stored or sent.`,
    );
  }
  return null;
}

/**
 * Everything checked before a step is signed: the node's answer now, the watched accounts, the nonce
 * and the spend cap. `behind`: an earlier request of this run is still in flight, so the node's
 * simulation (which does not see it) is recorded and not compared with the committed prediction.
 */
async function checkBeforeSigning(
  rpc: Rpc,
  state: LedgerState,
  step: PlanStep,
  notBefore: bigint,
  options: RunOptions,
  behind: boolean,
): Promise<{ beforeSigning: PackStep['beforeSigning'] } | Stop> {
  const now = await simulateNow(rpc, state, step, notBefore, options);
  const beforeSigning = behind
    ? {
        ...now.recorded,
        detail: `${now.recorded.detail}; sent while an earlier step is in flight, which this answer does not include`,
      }
    : now.recorded;
  const answerChanged = step.willPay && now.answer !== step.willPay.predictedReturns;
  if (!behind && (beforeSigning.outcome !== step.prediction.outcome || answerChanged)) {
    return refused(
      `step ${step.index}: the node now says ${beforeSigning.outcome} (${beforeSigning.detail}), not what was committed. Nothing was signed.`,
    );
  }
  if (now.bystander !== null) {
    return refused(`step ${step.index}: ${now.bystander}. Nothing was signed.`);
  }
  const nonce = await pendingNonce(rpc, step.sender);
  if (nonce !== BigInt(step.nonce)) {
    return refused(
      `step ${step.index}: the nonce of ${step.from} is ${nonce}, the plan was made for ${step.nonce}. Nothing was signed.`,
    );
  }
  const refusedGas = state.refusedGas[step.index - 1];
  const cost = stepCost(step, refusedGas ? BigInt(refusedGas) : null);
  const capped = overCap(state, cost.expected, options);
  if (capped) return capped;
  return { beforeSigning };
}

/** Signs and sends a new step, or says why nothing was signed. */
async function signStep(
  rpc: Rpc,
  state: LedgerState,
  step: PlanStep,
  notBefore: bigint,
  options: RunOptions,
): Promise<LedgerStep | Stop> {
  const signer = options.signers[step.from];
  if (signer?.address !== step.sender) return refused(`no key for ${step.from} (${step.sender})`);
  const checked = await checkBeforeSigning(
    rpc,
    state,
    step,
    notBefore,
    options,
    step.together === true,
  );
  if ('reason' in checked) return checked;
  const { beforeSigning } = checked;

  // The nonce was just compared with the plan's.
  const signed = await signRequest(state, step, signer);
  const entry: LedgerStep = {
    txHash: signed.hash,
    raw: signed.raw,
    send: null,
    beforeSigning,
    observed: null,
    differences: [],
  };
  state.steps[step.index - 1] = entry;
  options.ledger.save(state);
  entry.send = await broadcast(rpc, signed.raw, signed.hash);
  options.ledger.save(state);
  return entry;
}

/** Thrown inside the guard's `sign` callback to end a send with a reason. */
class StopSend extends Error {
  readonly stop: Stop;
  constructor(stop: Stop) {
    super(stop.reason);
    this.stop = stop;
  }
}

/** The guard of a guarded run. Its ledger lives in the run's own, so one lock and one write-ahead cover both. */
function guardOf(rpc: Rpc, state: LedgerState, options: RunOptions): Guard {
  return createGuard({
    rpc,
    sponsor: state.plan.sponsor,
    chainId: BigInt(state.plan.chainId),
    ledger: {
      load: () => state.guard ?? null,
      save(next) {
        state.guard = next;
        options.ledger.save(state);
      },
    },
    ...(options.sleep ? { sleep: options.sleep } : {}),
  });
}

const requestOf = (step: PlanStep): GuardRequest => ({
  from: step.sender,
  to: step.to,
  gas: BigInt(step.gas),
  data: step.data,
  value: BigInt(step.value),
  payerData: step.payerData,
  maxFeePerGas: BigInt(step.maxFeePerGas),
  maxPriorityFeePerGas: BigInt(step.maxPriorityFeePerGas),
});

/**
 * Keeps the decision for the pack. `burst` is the block the whole group was judged at, and, for each
 * earlier step of the group, whether it was still in flight there: a step sent a moment ago and
 * included in the next block is.
 */
function decided(
  state: LedgerState,
  step: PlanStep,
  decision: Decision,
  options: RunOptions,
  block: bigint | undefined,
) {
  const earlier = state.steps.flatMap((entry, i) =>
    block !== undefined && i < step.index - 1 && entry
      ? [
          {
            step: i + 1,
            hash: entry.txHash,
            inFlight: decision.record.inputs.inFlight.some(
              (e) => e.hash?.toLowerCase() === entry.txHash.toLowerCase(),
            ),
          },
        ]
      : [],
  );
  const burst = block === undefined ? {} : { burst: { block: `${block}`, earlier } };
  state.decisions = [
    ...(state.decisions ?? []),
    { ...decision.record, ...burst, step: step.index },
  ];
  options.ledger.save(state);
}

/** The head, read once before the first send of a guarded group. */
async function burstBlock(rpc: Rpc): Promise<bigint> {
  const header = object(await rpc.result('eth_getBlockByNumber', ['latest', false]), 'block');
  return quantity(header.number, 'block number');
}

/**
 * A step of a guarded run: the guard judges it, and only a "send" is signed and sent. A step the plan
 * expects held is judged and never submitted. Returns the step's entry, 'held', or why nothing was sent.
 */
async function guardStep(
  rpc: Rpc,
  state: LedgerState,
  step: PlanStep,
  notBefore: bigint,
  options: RunOptions,
  block: bigint,
): Promise<LedgerStep | 'held' | Stop> {
  const guard = guardOf(rpc, state, options);
  const request = requestOf(step);
  if (step.held) {
    const decision = await guard.judge(request, { block });
    decided(state, step, decision, options, block);
    // A request the chain would refuse is not sent either way. Whether the ledger or the allowance
    // alone decided it is recorded, and the pack and its write-up say which.
    const cause = decision.record.cause;
    if (decision.action === 'send' || (decision.action === 'refuse' && cause !== 'allowance')) {
      return {
        kind: 'mismatch',
        reason: `step ${step.index}: the guard says ${decision.action}, not hold as the plan expects. ${decision.text.join(' ')} Nothing was signed.`,
      };
    }
    options.report?.({
      kind: 'held',
      index: step.index,
      name: step.name,
      text: cause === 'allowance' ? [...decision.text, `Note: ${ALLOWANCE_HOLD}.`] : decision.text,
    });
    return 'held';
  }
  const signer = options.signers[step.from];
  if (signer?.address !== step.sender) return refused(`no key for ${step.from} (${step.sender})`);
  const behind = state.steps.some((entry, i) => i < step.index - 1 && entry && !entry.observed);
  let entry: LedgerStep | null = null;
  try {
    const result = await guard.submit(request, {
      block,
      async sign(transaction) {
        const checked = await checkBeforeSigning(rpc, state, step, notBefore, options, behind);
        if ('reason' in checked) throw new StopSend(checked);
        if (transaction.nonce !== BigInt(step.nonce)) {
          throw new StopSend(
            refused(
              `step ${step.index}: the guard would use nonce ${transaction.nonce}, the plan was made for ${step.nonce}. Nothing was signed.`,
            ),
          );
        }
        const signed = await signRequest(state, step, signer);
        entry = {
          txHash: signed.hash,
          raw: signed.raw,
          send: null,
          beforeSigning: checked.beforeSigning,
          observed: null,
          differences: [],
        };
        state.steps[step.index - 1] = entry;
        options.ledger.save(state);
        return { raw: signed.raw };
      },
    });
    decided(state, step, result.decision, options, block);
    if (result.entry === null || entry === null) {
      return refused(
        `step ${step.index}: the guard says ${result.decision.action}. ${result.decision.text.join(' ')} Nothing was signed.`,
      );
    }
    const sent = result.entry.send;
    (entry as LedgerStep).send = sent ? { accepted: sent.accepted, error: sent.error } : null;
    options.ledger.save(state);
    return entry;
  } catch (error) {
    if (error instanceof StopSend) return error.stop;
    throw error;
  }
}

/** Returns why the run stopped, or null when every step matched its prediction. */
export async function continueRun(
  rpc: Rpc,
  state: LedgerState,
  options: RunOptions,
): Promise<Stop | null> {
  const reused = await reusesEvidence(state, options);
  if (reused) return reused;
  const uncommitted = await commit(rpc, state, options);
  if (uncommitted) return uncommitted;
  let notBefore = BigInt(state.commitment?.included?.blockNumber ?? 0);

  // A group is sent before any of it is waited for: one step, or a step and the steps marked
  // `together` after it. A guarded run is one group, so that the guard judges each step while the
  // earlier ones are still in flight.
  const steps = state.plan.steps;
  for (let first = 0; first < steps.length; ) {
    let end = first + 1;
    while (end < steps.length && (state.plan.guard || steps[end]?.together)) end += 1;
    const group = steps.slice(first, end);
    first = end;
    const fresh = new Set<number>();
    const held = new Set<number>();

    // What stopped the sending of this group. What was already sent is still looked at below, so that
    // it is in the evidence: a stop here never leaves a signed step unobserved.
    let stopped: Stop | null = null;
    // A guarded group is judged in a burst: at one block, read before its first send.
    let burst: bigint | undefined;
    for (const step of group) {
      const entry = state.steps[step.index - 1] ?? null;
      if (entry) continue;
      if (state.plan.guard) {
        const before = state.decisions?.find((d) => d.step === step.index);
        if (step.held && before && isHeld(before)) {
          held.add(step.index);
          continue;
        }
        burst ??= await burstBlock(rpc);
        const sent = await guardStep(rpc, state, step, notBefore, options, burst);
        if (sent === 'held') held.add(step.index);
        else if ('reason' in sent) {
          stopped = sent;
          break;
        } else fresh.add(step.index);
        continue;
      }
      const signed = await signStep(rpc, state, step, notBefore, options);
      if ('reason' in signed) {
        stopped = signed;
        break;
      }
      fresh.add(step.index);
    }

    // Phase B: look at what was sent. Every step of the group is observed first, so that steps the
    // chain included in one block are judged together (`blockGroups`) and not one by one.
    const noted = new Map<number, string | undefined>();
    const early = (stop: Stop): Stop => judgeGroup(state, group, held, noted, options) ?? stop;
    for (const step of group) {
      const entry = state.steps[step.index - 1] ?? null;
      if (held.has(step.index) || !entry || entry.observed) continue;
      if (!fresh.has(step.index) && !(await known(rpc, entry.txHash))) {
        if (options.rebroadcast) {
          const stoppedHere = await resend(rpc, state, entry, `step ${step.index}`, options);
          if (stoppedHere) return early(stoppedHere);
        } else if (entry.send?.accepted !== false) {
          return early(pending(`step ${step.index}: ${signedElsewhere(entry.txHash)}`));
        }
      }

      // A run interrupted around the broadcast has no stored answer. The chain decides from here.
      entry.send ??= { accepted: null, error: 'no answer to the broadcast was recorded' };
      const send = entry.send;
      const receipt = await waitForReceipt(rpc, entry.txHash, send, options);
      if (!receipt && send.accepted !== false) {
        return early(
          pending(
            `step ${step.index}: ${entry.txHash} is not included after a minute; resume later`,
          ),
        );
      }
      let note: string | undefined;
      if (receipt) {
        const observe = step.willPay ? observeDirect : observeIncluded;
        entry.observed = await observe(rpc, state.plan, step, entry.txHash);
      } else {
        const head = quantity(await rpc.result('eth_blockNumber', []), 'block number');
        const blocks = { before: BigInt(entry.beforeSigning.block), after: head };
        const absent = await observeAbsent(rpc, state.plan, step, entry.txHash, blocks);
        entry.observed = absent.observed;
        if (absent.listed?.block === null) {
          note = `the node refused it but still lists it as pending. No block up to ${head} holds it.`;
        }
      }
      if (note !== undefined && !entry.notes?.includes(note))
        entry.notes = [...(entry.notes ?? []), note];
      const meant = await meaningOf(rpc, send, state.plan.sponsor, step.maxFeePerGas);
      if (meant !== undefined && !entry.notes?.includes(meant))
        entry.notes = [...(entry.notes ?? []), meant];
      noted.set(step.index, note);
      options.ledger.save(state);
    }
    const bad = judgeGroup(state, group, held, noted, options);
    if (bad) return bad;
    for (const step of group) {
      const after = state.steps[step.index - 1]?.observed?.blocks.after;
      if (after !== undefined && BigInt(after) > notBefore) notBefore = BigInt(after);
    }
    if (stopped) return stopped;
  }
  return null;
}

/**
 * Judges what was observed of a group against the committed predictions and reports the steps
 * observed in this call. Steps the chain included in one block are judged together: the quota and
 * balances over that block are compared with the sum of what those steps committed to. Each step's
 * outcome and payer are always its own. Returns the first mismatch.
 */
function judgeGroup(
  state: LedgerState,
  group: PlanStep[],
  held: ReadonlySet<number>,
  noted: ReadonlyMap<number, string | undefined>,
  options: RunOptions,
): Stop | null {
  const seen = new Map<number, Observation>();
  for (const step of group) {
    const observed = state.steps[step.index - 1]?.observed;
    if (observed && !held.has(step.index)) seen.set(step.index, observed);
  }
  const groups = blockGroups(state.plan, seen);
  const shared = sharedSteps(groups);
  let first: Stop | null = null;
  for (const step of group) {
    const entry = state.steps[step.index - 1];
    const observed = seen.get(step.index);
    if (!entry || !observed) continue;
    const extra = groups.find((g) => g.members.some((m) => m.index === step.index));
    entry.differences = [
      ...missed(step, observed, shared.has(step.index)),
      ...(extra?.differences ?? []),
    ];
    if (noted.has(step.index)) {
      const note = noted.get(step.index);
      options.report?.({
        kind: 'step',
        index: step.index,
        name: step.name,
        txHash: entry.txHash,
        observed,
        differences: entry.differences,
        ...(note === undefined ? {} : { note }),
      });
    }
    if (entry.differences.length > 0 && first === null) first = mismatch(step, entry);
  }
  options.ledger.save(state);
  if (noted.size > 0) {
    for (const g of groups) options.report?.({ kind: 'block', text: groupSentences(g) });
  }
  return first;
}

const mismatch = (step: PlanStep, entry: LedgerStep): Stop => ({
  kind: 'mismatch',
  reason: `step ${step.index} did not match its prediction: ${entry.differences.join('; ')}`,
});
