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
import type { PackStep, PlanStep, Send } from '../evidence/types.ts';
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
  const now = await simulateNow(rpc, state, step, notBefore, options);
  const beforeSigning = now.recorded;
  const answerChanged = step.willPay && now.answer !== step.willPay.predictedReturns;
  if (beforeSigning.outcome !== step.prediction.outcome || answerChanged) {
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

  for (const step of state.plan.steps) {
    let entry = state.steps[step.index - 1] ?? null;
    if (entry?.observed) {
      if (entry.differences.length > 0) return mismatch(step, entry);
      notBefore = BigInt(entry.observed.blocks.after);
      continue;
    }
    if (!entry) {
      const signed = await signStep(rpc, state, step, notBefore, options);
      if ('reason' in signed) return signed;
      entry = signed;
    } else if (!(await known(rpc, entry.txHash))) {
      if (options.rebroadcast) {
        const stopped = await resend(rpc, state, entry, `step ${step.index}`, options);
        if (stopped) return stopped;
      } else if (entry.send?.accepted !== false) {
        return pending(`step ${step.index}: ${signedElsewhere(entry.txHash)}`);
      }
    }

    // A run interrupted around the broadcast has no stored answer. The chain decides from here.
    entry.send ??= { accepted: null, error: 'no answer to the broadcast was recorded' };
    const send = entry.send;
    const receipt = await waitForReceipt(rpc, entry.txHash, send, options);
    if (!receipt && send.accepted !== false) {
      return pending(
        `step ${step.index}: ${entry.txHash} is not included after a minute; resume later`,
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
    entry.differences = missed(step, entry.observed);
    options.ledger.save(state);
    options.report?.({
      kind: 'step',
      index: step.index,
      name: step.name,
      txHash: entry.txHash,
      observed: entry.observed,
      differences: entry.differences,
      ...(note === undefined ? {} : { note }),
    });
    if (entry.differences.length > 0) return mismatch(step, entry);
    notBefore = BigInt(entry.observed.blocks.after);
  }
  return null;
}

const mismatch = (step: PlanStep, entry: LedgerStep): Stop => ({
  kind: 'mismatch',
  reason: `step ${step.index} did not match its prediction: ${entry.differences.join('; ')}`,
});
