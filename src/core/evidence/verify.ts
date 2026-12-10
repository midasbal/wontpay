/**
 * `verify`: takes nothing in a pack on trust. The commitment, the snapshots, every transaction and
 * every verdict are read from the chain again with the code that produced them, and compared.
 * Needs no key.
 */
import {
  decodeFunctionData,
  formatUnits,
  type Hex,
  keccak256,
  numberToHex,
  parseTransaction,
  recoverTransactionAddress,
  type TransactionSerialized,
} from 'viem';
import { ATLANTIC } from '../chain.ts';
import { sponsorAbi } from '../context/payment-context.ts';
import { CannotJudgeError, InputError } from '../errors.ts';
import { decide } from '../guard/decide.ts';
import {
  ALLOWANCE_HOLD,
  causeOfRecord,
  decidedFields,
  decidedFieldsOf,
  type GuardFile,
  type GuardRecord,
  holdSentence,
  inputsOf,
  isHeld,
} from '../guard/record.ts';
import { suiteOf } from '../prove/plan.ts';
import { memoRpc } from '../rpc/memo.ts';
import { object, quantity } from '../rpc/parse.ts';
import type { Rpc } from '../rpc/rpc.ts';
import { checkHistory } from '../rpc/self-test.ts';
import { readQuota } from '../suite/quota.ts';
import { snapshot } from '../suite/snapshot.ts';
import { parseSponsoredTx, recoverSender, SPONSORED_TX_TYPE } from '../tx/sponsored.ts';
import { guardedBy, missed, observeAbsent, observeDirect, observeIncluded } from './observe.ts';
import { indexOf, type PackContent, type PackFiles, stepFile } from './pack.ts';
import { commitmentHash, differences, toPlain } from './plain.ts';
import { blockGroups, groupSentences, indicesOf, sharedSteps } from './together.ts';
import type {
  CommitmentRecord,
  Observation,
  PackIndex,
  PackStep,
  PlainSnapshot,
  Plan,
  PlanStep,
} from './types.ts';
import { writeup } from './writeup.ts';

export interface VerifiedStep {
  index: number;
  name: string;
  txHash: Hex | null;
  predicted: string;
  /** What the chain shows, or null for a step the pack does not contain. */
  observed: string | null;
  asPredicted: boolean | null;
}

export interface VerifyReport {
  runId: string;
  name: string;
  sponsor: string;
  status: 'complete' | 'stopped';
  stoppedBecause: string | null;
  commitment: { hash: Hex; txHash: Hex; block: string };
  /** Where the pack and the chain, or the pack and itself, disagree. */
  differences: string[];
  steps: VerifiedStep[];
  notes: string[];
  /** What happened to bytes of this pack after its run. Never part of the verdict. */
  later: string[];
  /** What `prove` saved about its steps. Shown as it was written: nothing here is derived again. */
  recorded: string[];
  /** Present when steps were included in one block: they were checked together, and this says so. */
  sameBlock?: string[];
  /** What decided each step the guard held: the ledger, or the allowance alone. */
  holds?: string[];
}

function parse<T>(files: PackFiles, path: string): T {
  const text = files[path];
  if (text === undefined) throw new InputError(`The pack has no ${path}.`);
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new InputError(`${path} is not valid JSON.`);
  }
}

export async function verify(rpc: Rpc, files: PackFiles): Promise<VerifyReport> {
  const index = parse<PackIndex>(files, 'pack.json');
  if (index.kind !== 'wontpay-evidence' || index.schemaVersion !== 1) {
    throw new InputError('This is not a wontpay evidence pack of version 1.');
  }
  try {
    return await verifyPack(memoRpc(rpc), files, index);
  } catch (error) {
    // A pack edited into nonsense must be reported, not crash.
    if (error instanceof SyntaxError || error instanceof TypeError || error instanceof RangeError) {
      throw new InputError(`The pack is malformed: ${error.message}`);
    }
    throw error;
  }
}

async function verifyPack(rpc: Rpc, files: PackFiles, index: PackIndex): Promise<VerifyReport> {
  const plan = parse<Plan>(files, 'plan.json');
  const before = parse<PlainSnapshot>(files, 'snapshot-before.json');
  const after = parse<PlainSnapshot | null>(files, 'snapshot-after.json');
  const commitment = parse<CommitmentRecord>(files, 'commitment.json');
  // Only a guarded run has one. A pack without it is read exactly as before.
  const guardFile =
    files['guard.json'] === undefined ? null : parse<GuardFile>(files, 'guard.json');
  const found: string[] = [];
  const notes: string[] = [
    'A pack shows that its plan existed before its transactions, not that no other run was made.',
  ];

  const chainId = quantity(await rpc.result('eth_chainId', []), 'chain id');
  if (chainId !== ATLANTIC.chainId || `${chainId}` !== plan.chainId) {
    throw new CannotJudgeError(
      `The endpoint is on chain ${chainId}; the pack is for ${plan.chainId}.`,
    );
  }

  const committedAt = await verifyCommitment(rpc, plan, before, commitment, found);

  const readSnapshot = async (claimed: PlainSnapshot, label: string) => {
    const block = BigInt(claimed.block.number);
    const actual = toPlain<PlainSnapshot>(await snapshot(rpc, suiteOf(plan), { block }));
    requireAnswers(rpc.host, claimed, actual);
    found.push(...differences(claimed, actual, label));
    return block;
  };
  if ((await readSnapshot(before, 'snapshot-before')) >= committedAt.block) {
    found.push('snapshot-before was not taken before the commitment');
  }

  const steps: PackStep[] = [];
  const verified: VerifiedStep[] = [];
  const later: string[] = [];
  const end = runEnd(files, plan, after);
  let lastBlock = committedAt.block;
  // Steps the pack records in one block are judged together, from what is read again below. A pack
  // with none is judged step by step, exactly as before.
  const together = recordedGroups(plan, files);
  const derived = new Map<number, Observation>();
  const waiting = new Map<number, { step: PackStep; planned: PlanStep; row: VerifiedStep }>();
  const sentences: string[] = [];
  const holds: string[] = [];
  for (const planned of plan.steps) {
    const path = stepFile(planned.index);
    const events = planned.willPay?.expectEvents;
    const moving = guardedBy(plan, planned).filter((name) => planned.expect.moves?.[name]);
    const predicted =
      `${planned.prediction.outcome}, ${planned.prediction.payer} pays` +
      (events === undefined || events === null ? '' : `, ${events} sponsor event(s)`) +
      watchedText(guardedBy(plan, planned).length - moving.length, moving);
    const row = { index: planned.index, name: planned.name, predicted };
    if (files[path] === undefined) {
      const hold = heldDecision(planned, guardFile);
      if (hold) {
        const byAllowance = causeOfRecord(hold) === 'allowance';
        verified.push({
          ...row,
          predicted: `held by the guard, nothing sent (the chain would say ${planned.prediction.outcome}, ${planned.prediction.payer} pays)`,
          txHash: null,
          observed: `held by the guard, nothing sent${byAllowance ? ` (${ALLOWANCE_HOLD})` : ''}`,
          asPredicted: true,
        });
        holds.push(
          `Step ${planned.index}: ${holdSentence(hold, (wei) => `${formatUnits(wei, 18)} ${ATLANTIC.symbol}`)}`,
        );
        continue;
      }
      verified.push({ ...row, txHash: null, observed: null, asPredicted: null });
      continue;
    }
    const step = parse<PackStep>(files, path);
    steps.push(step);
    const run = { committedAt, end, found, later };
    const observed = await verifyStep(rpc, plan, planned, step, run);
    lastBlock = BigInt(observed.blocks.after);
    const result: VerifiedStep = {
      ...row,
      txHash: step.txHash,
      observed:
        `${observed.outcome}, ${observed.paidBy} pays` +
        (observed.willPay ? `, ${observed.willPay.events} sponsor event(s)` : '') +
        watchedSummary(planned, observed),
      asPredicted: true,
    };
    verified.push(result);
    const group = together.find((g) => g.includes(planned.index));
    if (!group) {
      const mismatches = missed(planned, observed);
      found.push(...differences(step.differences, mismatches, `${path} differences`));
      result.asPredicted = mismatches.length === 0;
      continue;
    }
    // A step in a shared block waits for the others of its block: they are judged together.
    derived.set(planned.index, observed);
    waiting.set(planned.index, { step, planned, row: result });
    if (!group.every((index) => derived.has(index))) continue;
    const checked = blockGroups(
      plan,
      new Map(group.map((index) => [index, derived.get(index) as Observation])),
    );
    const shared = sharedSteps(checked);
    for (const index of group) {
      const own = waiting.get(index);
      if (!own) continue;
      const seen = derived.get(index) as Observation;
      const extra =
        checked.find((g) => g.members.some((m) => m.index === index))?.differences ?? [];
      const mismatches = [...missed(own.planned, seen, shared.has(index)), ...extra];
      found.push(
        ...differences(own.step.differences, mismatches, `${stepFile(index)} differences`),
      );
      own.row.asPredicted = mismatches.length === 0;
    }
    for (const g of checked) sentences.push(...groupSentences(g));
  }

  for (const path of Object.keys(files)) {
    const known = plan.steps.some((s) => stepFile(s.index) === path);
    if (path.startsWith('steps/') && !known) found.push(`${path} is not a step of the plan`);
  }
  await noteUsedNonces(rpc, plan, verified, notes);
  if (plan.guard && guardFile === null)
    found.push('the plan says the run was guarded, but the pack has no guard.json');
  if (!plan.guard && guardFile !== null)
    found.push('the pack has a guard.json, but its plan was not guarded');
  const heldSteps = plan.steps.filter(
    (s) => files[stepFile(s.index)] === undefined && heldDecision(s, guardFile),
  );
  if (plan.guard && guardFile !== null) {
    await verifyGuard(rpc, plan, steps, guardFile, { committedAt, commitment, end, found, notes });
  }

  if (after === null) notes.push('The pack has no snapshot taken after the run.');
  else if ((await readSnapshot(after, 'snapshot-after')) < lastBlock) {
    found.push('snapshot-after was taken before the last step');
  }

  const content: PackContent = {
    runId: index.runId,
    endpointHost: index.endpointHost,
    plan,
    before,
    after,
    commitment,
    steps,
    stoppedBecause: index.stoppedBecause,
    ...(heldSteps.length > 0 ? { held: heldSteps.map((s) => s.index) } : {}),
    ...(guardFile ? { guard: guardFile } : {}),
  };
  found.push(...differences(index, indexOf(content), 'pack.json'));
  const complete =
    steps.length + heldSteps.length === plan.steps.length &&
    steps.every((s) => !s.differences.length);
  if (index.status === 'complete' && !complete) {
    found.push('pack.json says complete, but not every step is there and matched');
  }
  // A checkout or an archive tool may rewrite line endings: that is not a change of evidence.
  const text = files['attribution.md']?.replaceAll('\r\n', '\n');
  // Packs made while the token was called PHRS hold that name: the same unit, so they still verify.
  const names = [ATLANTIC.symbol, ATLANTIC.formerSymbol];
  if (!names.some((name) => text === writeup(plan, commitment, steps, name, guardFile))) {
    found.push('attribution.md is not what the data in the pack produces');
  }
  if (steps.some((s) => !s.observed.included)) {
    notes.push(
      'For a step that was not included, the chain shows only that nothing happened. The node message in the pack cannot be re-derived.',
    );
  }
  if (plan.steps.some((s) => s.willPay)) {
    notes.push(
      'The chain keeps no return value: what willPay answered in a direct call is a simulation on the previous block, repeated here.',
    );
  }
  notes.push('The node answers recorded just before each signature are not verifiable.');

  return {
    runId: index.runId,
    name: plan.name,
    sponsor: plan.sponsor,
    status: index.status,
    stoppedBecause: index.stoppedBecause,
    commitment: {
      hash: commitment.hash,
      txHash: commitment.txHash,
      block: `${committedAt.block}`,
    },
    differences: found,
    steps: verified,
    notes,
    later,
    recorded: steps.flatMap((s) =>
      (s.notes ?? []).map((n) => `Step ${s.index}, ${s.txHash}: ${n}`),
    ),
    ...(sentences.length > 0 ? { sameBlock: sentences } : {}),
    ...(holds.length > 0 ? { holds } : {}),
  };
}

/** The steps a pack records as included in one block, as lists of plan indices. */
function recordedGroups(plan: Plan, files: PackFiles): number[][] {
  const seen = new Map<number, Observation>();
  try {
    for (const planned of plan.steps) {
      const text = files[stepFile(planned.index)];
      if (text !== undefined) seen.set(planned.index, (JSON.parse(text) as PackStep).observed);
    }
    return blockGroups(plan, seen).map((g) => indicesOf(g));
  } catch {
    // A step file that cannot be read is reported where it is read, in the loop.
    return [];
  }
}

/** The last block the pack speaks about: its final snapshot, or the last step's. */
function runEnd(files: PackFiles, plan: Plan, after: PlainSnapshot | null): bigint {
  const blocks = plan.steps
    .filter((step) => files[stepFile(step.index)] !== undefined)
    .map((step) => parse<PackStep>(files, stepFile(step.index)).observed.blocks.after);
  if (after !== null) blocks.push(after.block.number);
  let last = 0n;
  for (const block of blocks.map(BigInt)) if (block > last) last = block;
  return last;
}

interface Answers {
  accounts: Record<string, { exists: boolean | null }>;
  sponsor: { vault: { maxGasPrice: string | null } };
}

/**
 * What an endpoint cannot tell is read as null. Comparing that with a recorded value would call a
 * good pack false, so it ends the verification without a verdict instead.
 */
function requireAnswers(host: string, claimed: PlainSnapshot, actual: PlainSnapshot): void {
  // The pack's copy may be anything; the optional chaining is for an edited one.
  const was = claimed as unknown as Partial<Answers>;
  const is = actual as unknown as Answers;
  const missing: string[] = [];
  const unsaid = Object.entries(was.accounts ?? {}).some(
    ([name, account]) => typeof account?.exists === 'boolean' && is.accounts[name]?.exists === null,
  );
  if (unsaid) missing.push('whether an empty account exists (`isExist` of eth_getProof)');
  if (was.sponsor?.vault?.maxGasPrice != null && is.sponsor.vault.maxGasPrice === null) {
    missing.push("the vault's maximum gas price (eth_createAccessList)");
  }
  if (missing.length > 0) {
    throw new CannotJudgeError(
      `Endpoint ${host} does not say ${missing.join(', or ')}, which this pack records. No verdict: use another endpoint.`,
    );
  }
}

/** How many of the accounts that had to hold did, or which did not. */
function watchedSummary(planned: PlanStep, { watched }: Observation): string {
  const held = watched?.filter((w) => w.mustHold) ?? [];
  const wrong = held.filter(
    (w) =>
      w.quota === 'unreadable' ||
      BigInt(w.quota.after) - BigInt(w.quota.before) !==
        BigInt(planned.expect.moves?.[w.name] ?? 0),
  );
  if (wrong.length > 0) {
    return `, watched NOT AS COMMITTED: ${wrong.map((w) => w.name).join(', ')}`;
  }
  const moving = held.filter((w) => planned.expect.moves?.[w.name]).map((w) => w.name);
  return watchedText(held.length - moving.length, moving);
}

const watchedText = (unmoved: number, moving: string[]): string =>
  (unmoved > 0 ? `, ${unmoved} watched unmoved` : '') +
  (moving.length > 0 ? `, ${moving.join(', ')} moved as committed` : '');

interface Position {
  block: bigint;
  index: number;
}

async function verifyCommitment(
  rpc: Rpc,
  plan: Plan,
  before: PlainSnapshot,
  claimed: CommitmentRecord,
  found: string[],
): Promise<Position> {
  const hash = commitmentHash(plan, before);
  if (hash !== claimed.hash) {
    found.push(`the plan and snapshot hash to ${hash}, commitment.json says ${claimed.hash}`);
  }
  const tx = await rpc.result('eth_getTransactionByHash', [claimed.txHash]);
  if (tx === null) throw new CannotJudgeError('The commitment transaction is not on this chain.');
  const json = object(tx, 'transaction');
  const receipt = object(
    await rpc.result('eth_getTransactionReceipt', [claimed.txHash]),
    'receipt',
  );
  const block = quantity(receipt.blockNumber, 'block number');
  const nonce = quantity(json.nonce, 'nonce');

  // Balances and quotas at old blocks are meaningless if the endpoint does not really serve them.
  const history = await checkHistory(rpc, {
    account: plan.committer,
    blockNumber: block - 1n,
    nonce,
  });
  if (!history.passed) {
    throw new CannotJudgeError(
      `The endpoint does not serve old state correctly: ${history.detail}.`,
    );
  }

  const onChain = {
    from: String(json.from),
    to: String(json.to),
    value: `${quantity(json.value, 'value')}`,
    data: String(json.input),
    nonce: `${nonce}`,
  };
  const expected = {
    from: plan.committer,
    to: plan.committer,
    value: '0',
    // The data on chain must be the hash of the plan in this pack.
    data: hash,
    nonce: plan.committerNonce,
  };
  found.push(...differences(expected, onChain, 'commitment transaction'));
  const record = {
    ...claimed,
    blockNumber: `${block}`,
    transactionIndex: Number(quantity(receipt.transactionIndex, 'index')),
    gasUsed: `${quantity(receipt.gasUsed, 'gas used')}`,
    effectiveGasPrice: `${quantity(receipt.effectiveGasPrice, 'gas price')}`,
  };
  found.push(...differences(claimed, record, 'commitment.json'));
  const raw = claimed.raw as TransactionSerialized;
  if (
    keccak256(raw) !== claimed.txHash ||
    parseTransaction(raw).data !== claimed.hash ||
    (await recoverTransactionAddress({ serializedTransaction: raw })) !== plan.committer
  ) {
    found.push('commitment.json raw bytes are not the commitment transaction');
  }
  return { block, index: record.transactionIndex };
}

async function verifyStep(
  rpc: Rpc,
  plan: Plan,
  planned: PlanStep,
  step: PackStep,
  run: { committedAt: Position; end: bigint; found: string[]; later: string[] },
) {
  const { committedAt, end, found, later } = run;
  const path = stepFile(planned.index);
  if (step.index !== planned.index) found.push(`${path} carries index ${step.index}`);

  let included = step.observed.included;
  if (included) {
    const tx = await rpc.result('eth_getTransactionByHash', [step.txHash]);
    const type = planned.willPay ? '0x2' : SPONSORED_TX_TYPE;
    if (tx === null || object(tx, 'transaction').type !== type) {
      const kind = planned.willPay ? 'ordinary' : 'sponsored';
      found.push(`${path}: the chain has no ${kind} transaction ${step.txHash}`);
      included = false;
    }
  }
  if (!included) {
    const blocks = {
      before: BigInt(step.observed.blocks.before),
      after: BigInt(step.observed.blocks.after),
    };
    if (blocks.before < committedAt.block || blocks.after < blocks.before) {
      found.push(`${path}: the blocks it was checked at are not after the commitment`);
    }
    if (!step.observed.included && step.raw !== null) {
      found.push(`${path} carries raw bytes for a step that is not on chain`);
    }
    const { observed, listed } = await observeAbsent(rpc, plan, planned, step.txHash, blocks, end);
    if (listed !== null) {
      const { block } = listed;
      const subject = `Step ${planned.index}, ${step.txHash}`;
      if (block === null) {
        later.push(
          `${subject}: pending at the node now, after the run ended (block ${end}). No block holds it.`,
        );
      } else if (block > end) {
        later.push(
          `${subject}: included later, at block ${block}, after the run ended (block ${end}).`,
        );
      } else {
        found.push(
          `${path}: included at block ${block}, during the run, which ended at block ${end}`,
        );
      }
    }
    found.push(...differences(step.observed, observed, path));
    return observed;
  }

  if (step.raw === null || keccak256(step.raw) !== step.txHash) {
    found.push(`${path}: the raw bytes do not hash to the transaction`);
  } else if (planned.willPay) {
    found.push(...(await directAgainstPlan(plan, planned, step.raw, path)));
  } else {
    // The transaction that ran must be the one that was planned.
    const tx = parseSponsoredTx(step.raw);
    const sent = {
      sender: await recoverSender(tx),
      to: tx.to,
      value: `${tx.value}`,
      data: tx.data,
      payerData: tx.payerData,
      gas: `${tx.gas}`,
      maxFeePerGas: `${tx.maxFeePerGas}`,
      maxPriorityFeePerGas: `${tx.maxPriorityFeePerGas}`,
      nonce: `${tx.nonce}`,
      payer: tx.payer,
      chainId: `${tx.chainId}`,
      accessList: tx.accessList.length,
    };
    const { sender, to, value, data, payerData, gas, nonce } = planned;
    const wanted = {
      sender,
      to,
      value,
      data,
      payerData,
      gas,
      maxFeePerGas: planned.maxFeePerGas,
      maxPriorityFeePerGas: planned.maxPriorityFeePerGas,
      nonce,
      payer: plan.sponsor,
      chainId: plan.chainId,
      accessList: 0,
    };
    found.push(...differences(sent, wanted, `${path} transaction against the plan`));
  }
  const observe = planned.willPay ? observeDirect : observeIncluded;
  const observed = await observe(rpc, plan, planned, step.txHash);
  found.push(...differences(step.observed, observed, path));
  const at = BigInt(observed.blocks.after);
  const position = observed.receipt?.transactionIndex ?? 0;
  if (at < committedAt.block || (at === committedAt.block && position <= committedAt.index)) {
    found.push(`${path}: mined before the commitment`);
  }
  return observed;
}

/** A direct call must be the planned one, and claim the account the plan says it watches. */
async function directAgainstPlan(
  plan: Plan,
  planned: PlanStep,
  raw: Hex,
  path: string,
): Promise<string[]> {
  const serialized = raw as TransactionSerialized;
  const tx = parseTransaction(serialized);
  const [context] = decodeFunctionData({ abi: sponsorAbi, data: planned.data }).args;
  const sent = {
    sender: await recoverTransactionAddress({ serializedTransaction: serialized }),
    to: tx.to,
    value: `${tx.value ?? 0n}`,
    data: tx.data,
    gas: `${tx.gas}`,
    maxFeePerGas: `${tx.maxFeePerGas}`,
    maxPriorityFeePerGas: `${tx.maxPriorityFeePerGas ?? 0n}`,
    nonce: `${tx.nonce}`,
    chainId: `${tx.chainId}`,
    claimedSender: context.sender,
  };
  const { sender, data, gas, maxFeePerGas, maxPriorityFeePerGas, nonce } = planned;
  const wanted = {
    sender,
    to: plan.sponsor,
    value: '0',
    data,
    gas,
    maxFeePerGas,
    maxPriorityFeePerGas,
    nonce,
    chainId: plan.chainId,
    claimedSender: planned.willPay?.sender,
  };
  return differences(sent, wanted, `${path} transaction against the plan`);
}

/**
 * A step left out of a pack, or passed off as rejected, still shows in the sender's nonce if it
 * was in fact included. The nonce may also have been used by something else, so this is a note.
 */
async function noteUsedNonces(
  rpc: Rpc,
  plan: Plan,
  verified: VerifiedStep[],
  notes: string[],
): Promise<void> {
  for (const row of verified) {
    const planned = plan.steps[row.index - 1];
    if (!planned) continue;
    const rejected = row.observed?.startsWith('rejected') === true;
    const leftOut = row.observed === null && planned.prediction.outcome !== 'rejected';
    if (!rejected && !leftOut) continue;
    // Another step of the plan may rightly use the nonce a rejected one never consumed.
    const shared = plan.steps.some(
      (s) => s !== planned && s.sender === planned.sender && s.nonce === planned.nonce,
    );
    if (shared) continue;
    const now = quantity(
      await rpc.result('eth_getTransactionCount', [planned.sender, 'latest']),
      'nonce',
    );
    if (now > BigInt(planned.nonce)) {
      notes.push(
        `Step ${row.index} (${leftOut ? 'not in the pack' : 'rejected'}): ${planned.from} has since used nonce ${planned.nonce} on chain.`,
      );
    }
  }
}

/** The recorded decision to hold this step, if the plan expects a hold and the guard made it. */
function heldDecision(planned: PlanStep, file: GuardFile | null): GuardRecord | null {
  if (!planned.held || file === null) return null;
  // A refusal by the allowance alone also leaves nothing sent; `verifyGuard` says which it was.
  return file.decisions.find((d) => d.step === planned.index && isHeld(d)) ?? null;
}

/**
 * A guarded run's decisions, read again. For each: the quota at the block it was made at, the
 * requests it counted as in flight (each must be a step of this pack with no receipt at or before
 * that block and its nonce unused there), the reservation, and then `decide` on those inputs. For
 * each step it held: nothing of it reached the chain, and the quota left would have refused it.
 */
async function verifyGuard(
  rpc: Rpc,
  plan: Plan,
  steps: PackStep[],
  file: GuardFile,
  run: {
    committedAt: Position;
    commitment: CommitmentRecord;
    end: bigint;
    found: string[];
    notes: string[];
  },
): Promise<void> {
  const { committedAt, commitment, end, found, notes } = run;
  if (file.kind !== 'wontpay-guard-decisions' || file.schemaVersion !== 1) {
    found.push('guard.json is not a wontpay guard decision file of version 1');
    return;
  }
  const view = plan.quota;
  if (view === null) {
    found.push(
      'guard.json: the plan has no quota view, so what the guard read cannot be read again',
    );
    return;
  }
  const same = (a: string | null | undefined, b: string | null | undefined) =>
    (a ?? '').toLowerCase() === (b ?? '').toLowerCase();
  const reservationOf = (planned: PlanStep): bigint | null => {
    // A step of this pack that asked the same thing and was included shows what it reserved.
    for (const step of steps) {
      const other = plan.steps[step.index - 1];
      const { quota } = step.observed;
      if (
        other &&
        other.sender === planned.sender &&
        other.to === planned.to &&
        other.data === planned.data &&
        other.value === planned.value &&
        other.gas === planned.gas &&
        other.maxFeePerGas === planned.maxFeePerGas &&
        quota &&
        quota !== 'unreadable' &&
        BigInt(quota.after) < BigInt(quota.before)
      ) {
        return BigInt(quota.before) - BigInt(quota.after);
      }
    }
    return null;
  };
  for (const record of file.decisions) {
    const planned = plan.steps.find((s) => s.index === record.step);
    const label = `guard.json, step ${record.step}`;
    if (!planned) {
      found.push(`${label}: the plan has no such step`);
      continue;
    }
    const block = BigInt(record.block);
    const at = numberToHex(block);
    if (block < committedAt.block)
      found.push(`${label}: decided at block ${block}, before the commitment`);
    const quota = await readQuota(rpc, view, planned.sender, at);
    if (quota === null) {
      found.push(`${label}: the quota cannot be read at block ${block}`);
      continue;
    }
    found.push(
      ...differences(record.inputs.quota, `${quota}`, `${label}, quota at block ${block}`),
    );

    const sentBefore = steps.filter(
      (s) => s.index < planned.index && plan.steps[s.index - 1]?.sender === planned.sender,
    );
    const listed = new Set(record.inputs.inFlight.map((e) => e.hash?.toLowerCase()));
    for (const earlier of sentBefore) {
      const included = earlier.observed.receipt
        ? BigInt(earlier.observed.receipt.blockNumber)
        : null;
      if ((included === null || included > block) && !listed.has(earlier.txHash.toLowerCase())) {
        found.push(
          `${label}: step ${earlier.index} was in flight at block ${block}, and the decision does not count it`,
        );
      }
    }
    for (const entry of record.inputs.inFlight) {
      const origin = steps.find((s) => same(s.txHash, entry.hash));
      const base = origin ? plan.steps[origin.index - 1] : undefined;
      if (!origin || !base) {
        found.push(`${label}: ${entry.id} (${entry.hash}) is not a step of this pack`);
        continue;
      }
      const included = origin.observed.receipt ? BigInt(origin.observed.receipt.blockNumber) : null;
      if (included !== null && included <= block) {
        found.push(
          `${label}: ${entry.id} was included at block ${included}, at or before block ${block}, so it was not in flight`,
        );
      }
      const used = quantity(
        await rpc.result('eth_getTransactionCount', [planned.sender, at]),
        'nonce',
      );
      if (used > BigInt(entry.nonce)) {
        found.push(
          `${label}: the nonce ${entry.nonce} of ${entry.id} was already used at block ${block}`,
        );
      }
      if (entry.nonce !== base.nonce)
        found.push(`${label}: ${entry.id} has nonce ${entry.nonce}, the plan says ${base.nonce}`);
      const limit = BigInt(base.gas) * BigInt(base.maxFeePerGas);
      const reserved = reservationOf(base);
      const bound = reserved !== null && reserved > limit ? reserved : limit;
      found.push(...differences(`${bound}`, entry.bound, `${label}, bound of ${entry.id}`));
    }

    const gasBound = BigInt(planned.gas) * BigInt(planned.maxFeePerGas);
    found.push(...differences(`${gasBound}`, record.inputs.gasBound, `${label}, gas x max fee`));
    const reservation = reservationOf(planned);
    if (reservation !== null) {
      found.push(
        ...differences(
          `${reservation}`,
          record.inputs.thisReservation,
          `${label}, this request's reservation, read from an identical step of the pack`,
        ),
      );
    }
    if (record.inputs.held !== null || record.inputs.foreignPending !== '0') {
      notes.push(
        `${label}: the decision rests on a held send or on transactions the guard did not send, which a chain read cannot show.`,
      );
    }
    // Decided by the ledger or by the allowance alone: recorded, and derived again from the numbers.
    const cause = causeOfRecord(record);
    if (record.cause !== undefined && record.cause !== cause) {
      found.push(
        `${label}: the record says the cause was ${record.cause}, the numbers say ${cause}`,
      );
    }
    if (record.burst) {
      const burst = record.burst;
      if (burst.block !== record.block) {
        found.push(
          `${label}: judged in a burst at block ${burst.block}, but the decision says block ${record.block}`,
        );
      }
      // Every step sent before this one must be in the record, and was in flight or not as the chain says.
      for (const earlier of sentBefore) {
        const claimed = burst.earlier.find((e) => e.step === earlier.index);
        if (!claimed) {
          found.push(
            `${label}: step ${earlier.index} was sent before this decision, and the burst record does not have it`,
          );
          continue;
        }
        if (!same(claimed.hash, earlier.txHash)) {
          found.push(
            `${label}: the burst record gives ${claimed.hash} for step ${earlier.index}, the pack has ${earlier.txHash}`,
          );
        }
        const at = earlier.observed.receipt ? BigInt(earlier.observed.receipt.blockNumber) : null;
        const flying = at === null || at > block;
        if (claimed.inFlight !== flying) {
          found.push(
            `${label}: step ${earlier.index} was ${flying ? 'in flight' : `included (block ${at})`} at block ${block} on chain, and the record says ${claimed.inFlight ? 'in flight' : 'included'}`,
          );
        }
      }
      // The block was read before the group's first send, so before the block that holds a sent step.
      const own = steps.find((s) => s.index === record.step);
      if (own?.observed.receipt && block >= BigInt(own.observed.receipt.blockNumber)) {
        found.push(
          `${label}: judged at block ${block}, which is not before block ${own.observed.receipt.blockNumber}, the block that holds the request it sent`,
        );
      }
    }
    const again = decide(inputsOf(record));
    found.push(
      ...differences(
        decidedFields(record),
        decidedFieldsOf(again, BigInt(record.inputs.gasBound)),
        `${label}, decided again`,
      ),
    );

    if (planned.held) {
      if (!heldDecision(planned, file))
        found.push(`${label}: the plan expects a hold, the guard said ${record.action}`);
      const sender = planned.sender;
      const used = quantity(
        await rpc.result('eth_getTransactionCount', [sender, numberToHex(end)]),
        'nonce',
      );
      if (used !== BigInt(planned.nonce)) {
        found.push(
          `${label}: the nonce of ${planned.from} at block ${end} is ${used}, so ${used > BigInt(planned.nonce) ? `its nonce ${planned.nonce} was used` : 'it is behind the plan'}; a held step leaves it unused (${planned.nonce})`,
        );
      }
      const left = await readQuota(rpc, view, sender, numberToHex(end));
      const needs = reservation ?? gasBound;
      if (left === null || left >= needs) {
        found.push(
          `${label}: the quota at block ${end} is ${left === null ? 'unreadable' : left}, which would cover the ${needs} wei this step needs: the hold is not shown to matter`,
        );
      }
      await checkBalance(rpc, plan, steps, commitment, sender, end, label, found);
      const now = quantity(
        await rpc.result('eth_getTransactionCount', [sender, 'latest']),
        'nonce',
      );
      if (now > BigInt(planned.nonce)) {
        notes.push(
          `${label}: ${planned.from} has used nonce ${planned.nonce} on chain since the run ended (block ${end}). That is after what this pack covers.`,
        );
      }
    }
  }
  notes.push(
    'The guard decisions are read again from the chain (quota, receipts, nonces) and decided again. What the node simulated for the request alone, and for the replay behind the ones in flight, cannot be read from a past block.',
  );
}

/** The sender's balance at the end is what its own transactions of this pack account for, nothing else. */
async function checkBalance(
  rpc: Rpc,
  plan: Plan,
  steps: PackStep[],
  commitment: CommitmentRecord,
  sender: string,
  end: bigint,
  label: string,
  found: string[],
): Promise<void> {
  const balance = async (block: bigint) =>
    quantity(await rpc.result('eth_getBalance', [sender, numberToHex(block)]), 'balance');
  let expected = await balance(BigInt(commitment.blockNumber) - 1n);
  if (plan.committer === sender) {
    expected -= BigInt(commitment.gasUsed) * BigInt(commitment.effectiveGasPrice);
  }
  for (const step of steps) {
    const planned = plan.steps[step.index - 1];
    const { observed } = step;
    if (!planned || planned.sender !== sender || !observed.receipt) continue;
    if (observed.paidBy === 'sender') {
      expected -= BigInt(observed.receipt.gasUsed) * BigInt(observed.receipt.effectiveGasPrice);
    }
    if (observed.outcome === 'success' && planned.to !== sender) expected -= BigInt(planned.value);
  }
  const actual = await balance(end);
  if (actual !== expected) {
    found.push(
      `${label}: the balance of the sender at block ${end} is ${actual} wei; the commitment and the steps of this pack account for ${expected} wei. Something else moved it.`,
    );
  }
}
