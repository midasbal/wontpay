/**
 * `prove`: check, show what sending can cost, ask, commit to the predictions on chain, send, and
 * export the evidence. `resume` picks a stored run up again.
 */
import type { Address, Hex } from 'viem';
import { EMPTY_CODE_HASH } from '../admission/state.ts';
import { ATLANTIC } from '../chain.ts';
import { willPayCalldata } from '../context/payment-context.ts';
import { InputError, RefusedError } from '../errors.ts';
import { listingOf } from '../evidence/observe.ts';
import { type PackContent, type PackFiles, packFiles } from '../evidence/pack.ts';
import { commitmentHash, toPlain } from '../evidence/plain.ts';
import type { PackStep, PlainSnapshot, Plan } from '../evidence/types.ts';
import { formatAmount } from '../explain.ts';
import { GUARD_DEFAULTS } from '../guard/guard.ts';
import { isHeld } from '../guard/record.ts';
import { attempt } from '../outcome/attribute.ts';
import { memoRpc } from '../rpc/memo.ts';
import { quantity } from '../rpc/parse.ts';
import type { Rpc } from '../rpc/rpc.ts';
import { requireSelfTest } from '../rpc/self-test.ts';
import { type CheckReport, check } from '../suite/check.ts';
import { snapshot } from '../suite/snapshot.ts';
import type { Suite } from '../suite/types.ts';
import { buildPlan, type StepCost, stepCost, suiteOf } from './plan.ts';
import { continueRun } from './run.ts';
import type { LedgerState, RunOptions, Stop } from './types.ts';

export interface PlanSummary {
  plan: Plan;
  report: CheckReport;
  steps: StepCost[];
  commitment: { expected: bigint; worst: bigint };
  /** By account name, if every transaction of that account cost the most it could. */
  worst: Record<string, bigint>;
  sponsorWorst: bigint;
  /** What the senders are likely to pay in all, if the predictions hold. */
  expected: bigint;
}

export interface ProveOptions extends RunOptions {
  runId: string;
  confirm: (summary: PlanSummary) => Promise<boolean>;
  allowCharged?: boolean;
  /** Send steps that the file expects to move a watched account's quota. */
  allowMoves?: boolean;
  /** Account name that sends the commitment; default: the first sender able to. */
  committer?: string;
  selfTestPayer?: Address;
}

export interface ProveResult {
  /** null when every step matched its committed prediction. */
  stopped: Stop | null;
  /** null when nothing reached the chain. */
  files: PackFiles | null;
  state: LedgerState;
}

function requireAtlantic(chainId: bigint): void {
  if (chainId !== ATLANTIC.chainId) {
    throw new RefusedError(
      `wontpay sends only on Pharos Atlantic (chain ${ATLANTIC.chainId}), not on chain ${chainId}.`,
    );
  }
}

/** Everything that stops a run before any request is made or after the check. */
function requireSigners(suite: Suite, options: ProveOptions): void {
  for (const step of suite.steps) {
    if (!options.signers[step.from]) {
      throw new RefusedError(
        `Step "${step.name}" is sent by ${step.from}, which has no key. Map one with --key ${step.from}=<VARIABLE>.`,
      );
    }
  }
  // Every key that was given, also one that sends nothing here (the committer, say): a key under the
  // wrong name would otherwise sign for another account. Addresses are public; no key is shown.
  for (const [name, signer] of Object.entries(options.signers)) {
    const address = suite.accounts[name];
    if (address !== undefined && signer.address !== address) {
      throw new InputError(
        `The key for ${name} belongs to ${signer.address}, but ${name} is ${address} in the file. Nothing was signed or sent.`,
      );
    }
  }
}

const GET_FUNDS = [
  `Send it testnet ${ATLANTIC.symbol} from one of these, then run this again:`,
  ...ATLANTIC.faucets.map((faucet) => `  ${faucet}`),
  `Our three bundled proofs cost one account 0.00024 ${ATLANTIC.symbol}; yours may cost more.`,
  'Before asking, prove shows the most it could cost.',
  'A spend cap (--max-spend) is a guard, not a guarantee.',
].join('\n');

function holds(name: string, report: CheckReport): string {
  const account = report.accounts[name];
  const never = account?.exists === false ? ' and does not exist on chain yet' : '';
  return `${name} (${account?.address}) holds ${formatAmount(account?.balance ?? 0n)}${never}`;
}

/** An account that should send something and cannot pay for it: the likeliest first mistake. */
function requireFunds(report: CheckReport): void {
  const money = new Set(['sender account exists', 'sender covers the fee']);
  const broke = report.steps.find(
    (s) =>
      s.expect.outcome !== 'rejected' &&
      s.admission.some((c) => c.status === 'fail' && money.has(c.name)),
  );
  if (!broke) return;
  throw new RefusedError(
    `${holds(broke.from.name, report)}, too little to send "${broke.name}". Nothing was signed or sent.\n${GET_FUNDS}`,
  );
}

function requireSendable(
  report: CheckReport,
  options: Pick<ProveOptions, 'allowCharged' | 'allowMoves'>,
  suite: Suite,
): void {
  requireFunds(report);
  const wrong = report.steps.filter(
    (s) => s.result !== 'pass' || s.expect.outcome === 'undetermined',
  );
  if (wrong.length > 0) {
    const list = wrong.map(
      (s) => `"${s.name}": ${s.mismatches.join('; ') || 'no definite expectation'}`,
    );
    throw new RefusedError(`check does not pass, so nothing is sent.\n  ${list.join('\n  ')}`);
  }
  // A step the guard is expected to hold is never sent, so nobody is charged for it.
  const charged = report.steps.filter((s, i) => s.outcome === 'refused' && !suite.steps[i]?.held);
  if (charged.length > 0 && options.allowCharged !== true) {
    throw new RefusedError(
      `${charged.length} step(s) are expected to be refused, and a refused sender pays: ${charged.map((s) => `"${s.name}"`).join(', ')}. Add --allow-charged to send them.`,
    );
  }
  const moving = report.steps.filter((s) => s.expect.moves !== undefined);
  if (moving.length > 0 && options.allowMoves !== true) {
    throw new RefusedError(
      `${moving.length} step(s) would move the quota of a watched account, as the file expects: ${moving.map((s) => `"${s.name}"`).join(', ')}. That quota would be spent. Add --allow-moves to send them.`,
    );
  }
}

/** The commitment costs gas, so its sender must exist and hold something. */
function chooseCommitter(
  suite: Suite,
  report: CheckReport,
  named: string | undefined,
  keyed: (name: string) => boolean,
): Address {
  const able = (name: string) => {
    const account = report.accounts[name];
    const price = 2n * report.block.baseFee;
    return (
      account !== undefined &&
      account.exists === true &&
      account.codeHash === EMPTY_CODE_HASH &&
      account.balance >= 100_000n * price &&
      keyed(name)
    );
  };
  const name = named ?? suite.steps.map((s) => s.from).find(able);
  if (name === undefined || !able(name)) {
    const seen = Object.keys(report.accounts)
      .filter(keyed)
      .map((n) => holds(n, report));
    throw new RefusedError(
      `No account can send the commitment: it needs a key, an activated account without code, and some ${ATLANTIC.symbol}. ${seen.join('; ')}.\nName one with --committer, or fund one.\n${GET_FUNDS}`,
    );
  }
  return report.accounts[name]?.address as Address;
}

/**
 * Per step, the gas its sender is likely to pay for: for a refusal a gas estimate of `willPay`, for
 * a direct call the one the check already made.
 */
async function likelyGas(rpc: Rpc, plan: Plan, report: CheckReport): Promise<(string | null)[]> {
  const estimates: (string | null)[] = [];
  for (const [i, step] of plan.steps.entries()) {
    if (step.willPay) {
      const estimate = report.steps[i]?.gas.estimate ?? null;
      estimates.push(estimate === null ? null : `${estimate}`);
      continue;
    }
    if (step.prediction.outcome !== 'refused' || step.held) {
      estimates.push(null);
      continue;
    }
    const data = willPayCalldata({
      chainId: BigInt(plan.chainId),
      sender: step.sender,
      nonce: BigInt(step.nonce),
      gasLimit: BigInt(step.gas),
      maxFeePerGas: BigInt(step.maxFeePerGas),
      maxPriorityFeePerGas: BigInt(step.maxPriorityFeePerGas),
      calls: [{ to: step.to, value: BigInt(step.value), data: step.data }],
      payerData: step.payerData,
    });
    const params = [{ from: step.sender, to: plan.sponsor, data }, 'latest'];
    const response = await rpc.request('eth_estimateGas', params);
    estimates.push('result' in response ? `${quantity(response.result, 'gas estimate')}` : null);
  }
  return estimates;
}

function summarizePlan(state: LedgerState, report: CheckReport): PlanSummary {
  const { plan, commitmentFees, refusedGas } = state;
  const price = BigInt(commitmentFees.maxFeePerGas);
  const gas = BigInt(commitmentFees.gas);
  const commitment = { expected: gas * report.block.baseFee, worst: gas * price };
  const steps = plan.steps.map((step, i) => {
    const estimate = refusedGas[i];
    return stepCost(step, estimate ? BigInt(estimate) : null);
  });
  const worst: Record<string, bigint> = {};
  for (const [name, address] of Object.entries(plan.accounts)) {
    const own = plan.steps.reduce(
      (sum, step, i) => (step.sender === address ? sum + (steps[i]?.senderWorst ?? 0n) : sum),
      address === plan.committer ? commitment.worst : 0n,
    );
    if (own > 0n || plan.steps.some((s) => s.sender === address)) worst[name] = own;
  }
  return {
    plan,
    report,
    steps,
    commitment,
    worst,
    sponsorWorst: steps.reduce((sum, cost) => sum + cost.sponsorWorst, 0n),
    expected: steps.reduce((sum, cost) => sum + cost.expected, commitment.expected),
  };
}

/** What stops a file from being sent at all, whatever keys there are. */
function requireSendableFile(suite: Suite): void {
  requireAtlantic(suite.chainId);
  if (suite.policy) {
    throw new RefusedError(
      'This file describes a policy that is not deployed, so nothing can be sent. Use check.',
    );
  }
  if (suite.order === 'independent') {
    throw new RefusedError(
      'This file judges each step on its own. Sent one after another they would affect each other, so prove needs "order: sequential".',
    );
  }
}

interface PlanOptions {
  runId: string;
  allowCharged?: boolean;
  allowMoves?: boolean;
  committer?: string;
  selfTestPayer?: Address;
}

/**
 * The check, the snapshot, the plan and its commitment: everything prove decides before it asks.
 * Reads the chain and signs nothing; `keyed` says which accounts have a key.
 */
async function planRun(
  rpc: Rpc,
  suite: Suite,
  options: PlanOptions,
  keyed: (name: string) => boolean,
): Promise<{ state: LedgerState; report: CheckReport }> {
  // The predictions and the snapshot are read at the same block.
  const reads = memoRpc(rpc);
  const { committer: named, selfTestPayer } = options;
  const report = await check(reads, suite, {
    ...(selfTestPayer === undefined ? {} : { selfTestPayer }),
    // The committer need not take part in any step.
    ...(named !== undefined && suite.accounts[named] !== undefined ? { alsoRead: [named] } : {}),
  });
  requireSendable(report, options, suite);
  // A quota getter the sponsor was asked for belongs to the plan, so it is read the same way later.
  const proven = report.quotaView === suite.quota ? suite : { ...suite, quota: report.quotaView };
  const before = toPlain<PlainSnapshot>(
    await snapshot(reads, proven, { block: report.block.number }),
  );
  const committer = chooseCommitter(suite, report, named, keyed);
  const plan = toPlain<Plan>(buildPlan(proven, report, committer));
  const hash = commitmentHash(plan, before);
  const call = { from: committer, to: committer, data: hash, value: '0x0' };
  const estimate = quantity(await rpc.result('eth_estimateGas', [call, 'latest']), 'gas estimate');

  const state: LedgerState = {
    schemaVersion: 1,
    kind: 'wontpay-ledger',
    runId: options.runId,
    endpointHost: rpc.host,
    plan,
    snapshot: before,
    hash,
    // A margin on gas and price, so the commitment does not get stuck. Unused gas is not charged.
    commitmentFees: {
      gas: `${(estimate * 12n) / 10n}`,
      maxFeePerGas: `${2n * report.block.baseFee}`,
    },
    refusedGas: await likelyGas(rpc, plan, report),
    commitment: null,
    steps: plan.steps.map(() => null),
  };
  return { state, report };
}

export async function prove(rpc: Rpc, suite: Suite, options: ProveOptions): Promise<ProveResult> {
  requireSendableFile(suite);
  requireSigners(suite, options);
  const { state, report } = await planRun(
    rpc,
    suite,
    options,
    (name) => options.signers[name] !== undefined,
  );
  if (!(await options.confirm(summarizePlan(state, report)))) {
    throw new RefusedError('Not confirmed. Nothing was signed or sent.');
  }
  options.ledger.save(state);
  return finish(rpc, state, await continueRun(rpc, state, options));
}

export interface DryRunOptions {
  allowCharged?: boolean;
  allowMoves?: boolean;
  committer?: string;
  selfTestPayer?: Address;
  /** The spend cap prove would be given. */
  maxSpend?: bigint;
}

/** One check of the spend cap, as `prove` makes it before a transaction. */
export interface CapRow {
  /** `commitment`, or the number of the step. */
  what: string;
  /** Paid before it, if every earlier transaction cost what was estimated. */
  paid: bigint;
  /** What prove compares: the commitment at its limit, a step at its estimate. */
  next: bigint;
  /** Whether prove would stop here for the cap. */
  stops: boolean;
}

export interface DryRun {
  /** Always false: a dry run has no key, no ledger and no way to send. */
  sent: false;
  summary: PlanSummary;
  /** The account that would send the commitment. */
  committer: string;
  cap: CapRow[] | null;
}

/**
 * The spend cap as prove applies it: before the commitment, its limit times its max fee; before each
 * step, what has been paid plus the step's estimate. Paid so far counts every transaction at its
 * estimate (the commitment at its limit and the base fee).
 */
export function spendCapRows(summary: PlanSummary, maxSpend: bigint): CapRow[] {
  const rows: CapRow[] = [];
  let paid = 0n;
  const rule = (what: string, next: bigint) => {
    rows.push({ what, paid, next, stops: paid + next > maxSpend });
  };
  rule('commitment', summary.commitment.worst);
  paid = summary.commitment.expected;
  for (const [i, cost] of summary.steps.entries()) {
    rule(`${summary.plan.steps[i]?.index ?? i + 1}`, cost.expected);
    paid += cost.expected;
  }
  return rows;
}

/**
 * Everything `prove` checks and refuses before it signs, for the addresses pinned in the file and no
 * key: order, expectations, charged and moving steps, the committer, the plan and the spend cap.
 * It has no signer, no ledger and no send, so it cannot sign or send, whatever the answer.
 */
export async function dryRun(rpc: Rpc, suite: Suite, options: DryRunOptions = {}): Promise<DryRun> {
  requireSendableFile(suite);
  const { state, report } = await planRun(rpc, suite, { ...options, runId: 'dry-run' }, () => true);
  const summary = summarizePlan(state, report);
  const committer =
    Object.entries(state.plan.accounts).find(([, a]) => a === state.plan.committer)?.[0] ?? '?';
  return {
    sent: false,
    summary,
    committer,
    cap: options.maxSpend === undefined ? null : spendCapRows(summary, options.maxSpend),
  };
}

export async function resume(rpc: Rpc, options: RunOptions): Promise<ProveResult> {
  const state = options.ledger.load();
  requireAtlantic(BigInt(state.plan.chainId));
  // Simulation is trusted again before anything else is signed.
  await requireSelfTest(rpc, { chainId: BigInt(state.plan.chainId) });
  return finish(rpc, state, await continueRun(rpc, state, options));
}

/**
 * What the node says at the end of the run about each step that was not included, to be saved as
 * a note of that step. Not an observation of the run: a node may go on listing bytes it refused.
 */
async function listedAfterRun(
  rpc: Rpc,
  state: LedgerState,
  end: bigint | null,
): Promise<Map<Hex, string[]>> {
  const notes = new Map<Hex, string[]>();
  if (end === null) return notes;
  for (const entry of state.steps) {
    if (!entry?.observed || entry.observed.included) continue;
    const listed = await attempt(() => listingOf(rpc, entry.txHash));
    if (listed.error !== '') continue;
    const text =
      listed.value === null
        ? 'does not list it'
        : listed.value.block === null
          ? 'still lists it as pending, and no block up to there holds it'
          : `lists it in block ${listed.value.block}`;
    notes.set(entry.txHash, [`At the end of the run, block ${end}, the node ${text}.`]);
  }
  return notes;
}

/** For a guarded run: the steps the guard held and its decisions. Nothing at all otherwise. */
function guardContent(state: LedgerState): Pick<PackContent, 'held' | 'guard'> {
  const { plan, decisions } = state;
  if (!plan.guard) return {};
  const held = plan.steps
    .filter(
      (s) =>
        s.held &&
        !state.steps[s.index - 1] &&
        decisions?.some((d) => d.step === s.index && isHeld(d)),
    )
    .map((s) => s.index);
  return {
    ...(held.length > 0 ? { held } : {}),
    guard: {
      kind: 'wontpay-guard-decisions',
      schemaVersion: 1,
      assumed: 'worst-order',
      settings: { ...GUARD_DEFAULTS },
      decisions: decisions ?? [],
    },
  };
}

async function finish(rpc: Rpc, state: LedgerState, stopped: Stop | null): Promise<ProveResult> {
  const { commitment, plan } = state;
  if (!commitment?.included) return { stopped, files: null, state };
  const after = await attempt(() => snapshot(rpc, suiteOf(plan)));
  const afterRun = await listedAfterRun(rpc, state, after.value?.block.number ?? null);
  const steps = state.steps.flatMap((entry, i): PackStep[] => {
    if (!entry?.observed || !entry.send) return [];
    const { txHash, raw, beforeSigning, send, observed, differences } = entry;
    const notes = [...(entry.notes ?? []), ...(afterRun.get(txHash) ?? [])];
    return [
      {
        index: i + 1,
        txHash,
        raw: observed.included ? raw : null,
        beforeSigning,
        send,
        observed,
        differences,
        ...(notes.length === 0 ? {} : { notes }),
      },
    ];
  });
  const { blockNumber, transactionIndex, gasUsed, effectiveGasPrice } = commitment.included;
  const files = packFiles({
    runId: state.runId,
    endpointHost: state.endpointHost,
    plan,
    before: state.snapshot,
    after: after.value ? toPlain<PlainSnapshot>(after.value) : null,
    commitment: {
      hash: state.hash,
      txHash: commitment.txHash,
      raw: commitment.raw,
      blockNumber,
      transactionIndex,
      gasUsed,
      effectiveGasPrice,
    },
    steps,
    stoppedBecause: stopped?.reason ?? null,
    ...guardContent(state),
  });
  return { stopped, files, state };
}
