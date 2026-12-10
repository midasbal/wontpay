/**
 * Judges each step of a scenario at one pinned block. Nothing is sent.
 *
 * A step is first judged on its own, from the node's sponsored simulation. If an earlier step in
 * the file could have changed the sponsor's state, the sequence driver replays the order, and its
 * answer is used only where it agrees with the node on each step taken alone.
 *
 * A step with `willPay` is not sponsored: it is an ordinary transaction calling the sponsor, judged
 * as one. `willPay`'s answer is then part of the simulation only.
 *
 * For a policy that is not deployed, its setup is run first and the result is laid over a funded
 * sponsor's address for every simulation that follows (core/setup).
 */
import { type Address, encodeFunctionData, type Hex, numberToHex, parseAbi } from 'viem';
import { type AdmissionCheck, admissionChecks, ordinaryChecks } from '../admission/checks.ts';
import { type AccountState, readAccount, readVault, type VaultState } from '../admission/state.ts';
import { type PaymentContext, willPayCalldata } from '../context/payment-context.ts';
import { CannotJudgeError, InputError } from '../errors.ts';
import { formatAmount } from '../explain.ts';
import type { Outcome, Payer } from '../outcome/types.ts';
import { type CallResult, readCall } from '../rpc/call.ts';
import { object, quantity } from '../rpc/parse.ts';
import type { Rpc } from '../rpc/rpc.ts';
import { requireSelfTest, type SelfTestReport } from '../rpc/self-test.ts';
import { gasPriceCause, waterLevelCause, withdrawalCause } from '../rpc/send-error.ts';
import { overlayRpc } from '../setup/overlay.ts';
import { runSetup, type SetupResult } from '../setup/run.ts';
import type { OverlayReport, PolicyArtifact } from '../setup/types.ts';
import {
  type Authorization,
  callBody,
  callGasPrice,
  callMaxFee,
  directWillPay,
  estimateSponsoredGas,
  type SimRequest,
} from '../simulate/calls.ts';
import { diagnoseGas, type GasFinding, intrinsicGas } from '../simulate/gas.ts';
import { judge } from '../simulate/judge.ts';
import { bodyLine, type ReplayLine } from '../simulate/replay.ts';
import { runSequence, type SequenceOutcome, type SequenceStep } from '../simulate/sequence.ts';
import { resolveFee } from './fee.ts';
import { comparePreview, kitPreview, readPreview, type SponsorPreview } from './preview.ts';
import { decodeQuota, findQuotaView, quotaCalldata, readQuota } from './quota.ts';
import type { Fee, PreviewView, QuotaView, Suite, SuiteStep } from './types.ts';
import { decodeBatch, mustHold, quotaBatch } from './watch.ts';

export type CheckMethod =
  | 'sponsored-gas-price'
  | 'gas-finding'
  | 'direct-will-pay'
  | 'ordered-will-pay'
  | 'direct-call'
  | 'admission';

export interface StepReport {
  name: string;
  line: number;
  from: { name: string; address: Address };
  to: Address;
  expect: SuiteStep['expect'];
  outcome: Outcome;
  payer: Payer;
  method: CheckMethod;
  detail: string;
  result: 'pass' | 'fail' | 'undetermined';
  mismatches: string[];
  /** What the step would get if it were the next transaction sent, ignoring earlier steps. */
  alone: { outcome: Outcome; detail: string };
  order: 'unaffected' | 'depends' | 'unknown';
  /** The node's sponsored simulation by fee form; null for a direct call. */
  forms: { maxFee: ReplayLine; gasPrice: ReplayLine; bodyOnly: ReplayLine } | null;
  direct: Authorization | null;
  /** Set for a direct call: the claimed request, and what willPay returns in simulation. */
  willPay: { context: PaymentContext; returns: boolean | null } | null;
  feeFormsDisagree: boolean;
  admission: AdmissionCheck[];
  gas: {
    limit: bigint;
    estimate: bigint | null;
    maxFeePerGas: bigint;
    maxPriorityFeePerGas: bigint;
    /** gas x maxFeePerGas: the most a policy that reserves quota would set aside. */
    reservation: bigint;
    /** Set when asking the node again at another limit showed the gas limit to be the cause. */
    finding: GasFinding | null;
  };
  quota: { before: bigint; after: bigint; change: bigint } | 'unreadable' | null;
  /**
   * The sponsor's own preview of its decision, read next to the node's verdict and never in place of
   * it; null where the sponsor has none.
   */
  preview: SponsorPreview | null;
  /**
   * Present only if the file has `watch`: the accounts that must not move on this step, with the
   * simulated change of each; null where it could not be established.
   */
  watched?: { name: string; address: Address; change: bigint | null }[];
  caveats: string[];
}

export interface CheckReport {
  source: string;
  name: string;
  chainId: bigint;
  sponsor: Address;
  /** `past`: the caller named this block, so it is not the one the node judges funds on. */
  block: {
    number: bigint;
    baseFee: bigint;
    timestamp: bigint;
    past?: boolean;
    /** The node's eth_gasPrice, now; read only when a quota is read or a fee is `gasPrice`. */
    gasPrice: bigint | null;
  };
  vault: VaultState;
  /**
   * What the sponsor itself says about its state. `paused` is read, once per file, with `paused()`,
   * and only when a step was refused or could not be judged and the sponsor is deployed: null means
   * it was not asked, or the sponsor has no such getter.
   */
  sponsorState: { paused: boolean | null };
  /** The quota view used: the file's, or the one found by asking the sponsor (`quotaFound`). */
  quotaView: QuotaView | null;
  quotaFound: boolean;
  /** The sponsor's own preview, declared in the file or recognised by the sponsor's shape. */
  previewView: PreviewView | null;
  accounts: Record<string, AccountState & { quota: bigint | 'unreadable' | null }>;
  steps: StepReport[];
  passed: number;
  failed: number;
  undetermined: number;
  caveats: string[];
  selfTest: SelfTestReport;
  /** Set when the sponsor is not deployed: every verdict is then a simulation on a copy. */
  overlay: OverlayReport | null;
}

export interface CheckOptions {
  selfTestPayer?: Address;
  /** Judge at this past block instead of the latest. */
  block?: bigint;
  /** The compiled contract of `sponsor.policy`. */
  policy?: PolicyArtifact;
  /** Names of accounts to read besides the ones that take part in a step. */
  alsoRead?: readonly string[];
  /**
   * Whether a step that is not a clean success is asked about again at a sufficient gas limit, to
   * see if the limit is the cause. Costs 1 to 3 requests per such step. Default: true.
   */
  diagnoseGas?: boolean;
  /**
   * Whether, with no quota view in the file, the sponsor is asked for the getters wontpay knows
   * (remainingBudgetWei, allowanceOf), one request each. Default: true.
   */
  detectQuota?: boolean;
}

export const OVERLAY_LABEL =
  'node simulation on a borrowed address and vault, storage copied by the tool, nonce 0, no receipt';

/** Everything known about one step before the order of steps is considered. */
export interface Alone {
  step: SuiteStep;
  request: SimRequest & { to: Address };
  context: PaymentContext;
  effectivePrice: bigint;
  /** Of the transaction that would be sent. */
  fees: { maxFeePerGas: bigint; maxPriorityFeePerGas: bigint };
  outcome: Outcome;
  method: CheckMethod;
  detail: string;
  caveats: string[];
  forms: StepReport['forms'];
  direct: Authorization | null;
  /** willPay's answer in a direct call; null if it reverts or the step is not one. */
  returns: boolean | null;
  admission: AdmissionCheck[];
  estimate: bigint | null;
  finding: GasFinding | null;
  /**
   * Set when willPay runs out of gas at this limit: it rolls back whatever it wrote, so the request
   * is refused, the sender pays, and no quota changes. Such a step is not run by the driver.
   */
  rolledBack: boolean;
  preview: SponsorPreview | null;
}

/** Who the claimed request of a direct call is about. */
export interface Claimed {
  address: Address;
  nonce: bigint;
}

const payerOf = (outcome: Outcome, self: boolean): Payer => {
  if (outcome === 'rejected') return 'nobody';
  if (outcome === 'undetermined') return 'undetermined';
  if (outcome === 'refused' || self) return 'sender';
  return 'sponsor';
};

const included = (outcome: Outcome) => outcome !== 'rejected';
/**
 * The driver stands in for willPay's effects, with ample gas for the call. A request whose call runs
 * out of gas at its own limit is approved all the same, so the driver may see it succeed or fail.
 */
const driverAgrees = (judged: Outcome, ran: Outcome) =>
  judged === ran || (judged === 'call-out-of-gas' && (ran === 'success' || ran === 'app-revert'));
const mayHaveWritten = (outcome: Outcome) => outcome !== 'rejected' && outcome !== 'refused';

/**
 * Whether the driver and the node agree that the sponsor approved. The driver spends a few gas of its
 * own, so at the exact limit where the call just succeeds it can see the call run out of gas where the
 * node does not. What willPay wrote to the quota is the same either way; what the call itself writes
 * is not simulated then. Used only where steps are not carried into each other.
 */
const approvalAgrees = (judged: Outcome, ran: Outcome) =>
  (judged === 'success' || judged === 'app-revert' || judged === 'call-out-of-gas') &&
  (ran === 'success' || ran === 'app-revert');

const DRIVER_GAS =
  'The sequence driver spends a few gas of its own and saw the call end differently from the node here, at the edge of what it needs. The quota below is what willPay wrote, as the driver read it; what the call itself writes is not simulated.';

/** The endpoint tested, the block pinned, the accounts read and any overlay laid. */
export async function prepare(rpc: Rpc, given: Suite, options: CheckOptions = {}) {
  let suite = given;
  if (suite.policy && !options.policy) {
    throw new InputError(`${suite.source}: the compiled contract of sponsor.policy is needed.`);
  }
  // An overlay borrows this vault, so it is also the one the endpoint is tested with.
  const payer = options.selfTestPayer ?? (suite.policy ? suite.sponsor.address : undefined);
  const selfTest = await requireSelfTest(rpc, {
    chainId: suite.chainId,
    ...(payer === undefined ? {} : { payer }),
    ...(options.block === undefined ? {} : { atBlock: options.block }),
    ...(suite.policy ? { storageOverride: true } : {}),
  });
  const tag = options.block === undefined ? 'latest' : numberToHex(options.block);
  const header = object(await rpc.result('eth_getBlockByNumber', [tag, false]), 'block');
  const block = {
    number: quantity(header.number, 'block number'),
    baseFee: quantity(header.baseFeePerGas, 'base fee'),
    timestamp: quantity(header.timestamp, 'timestamp'),
    gasPrice: null as bigint | null,
    // The caller named the block, so the node's funding answers may be about another state.
    ...(options.block === undefined ? {} : { past: true }),
  };
  const at = numberToHex(block.number);
  const sponsor = suite.sponsor.address;

  const states: Record<string, AccountState> = {};
  const involved = suite.steps.flatMap((step) =>
    step.willPay ? [step.from, step.willPay.sender] : [step.from],
  );
  for (const name of new Set([...involved, ...(options.alsoRead ?? [])])) {
    const address = suite.accounts[name];
    if (!address) throw new CannotJudgeError(`Account "${name}" has no address.`);
    states[name] = await readAccount(rpc, address, at);
  }
  const vault = await readVault(rpc, sponsor, at);

  // No quota view in the file: ask the sponsor for the getters wontpay knows, one request each.
  let quotaFound = false;
  const first = suite.accounts[involved[0] ?? ''];
  if (!suite.quota && !suite.policy && options.detectQuota !== false && first) {
    const found = await findQuotaView(rpc, sponsor, first, at);
    if (found) {
      suite = { ...suite, quota: found };
      quotaFound = true;
    }
  }
  const fees = suite.steps.flatMap((step) =>
    step.willPay
      ? [
          step.maxFeePerGas,
          step.maxPriorityFeePerGas,
          step.willPay.maxFeePerGas,
          step.willPay.maxPriorityFeePerGas,
        ]
      : [step.maxFeePerGas, step.maxPriorityFeePerGas],
  );
  if (suite.quota || fees.includes('gasPrice')) {
    block.gasPrice = quantity(await rpc.result('eth_gasPrice', []), 'gas price');
  }
  // The kit's ChallengeSponsor has a preview; a file may declare one for any sponsor.
  const previewView: PreviewView | null = suite.policy
    ? null
    : (suite.preview ??
      (suite.quota?.functionName === 'remainingBudgetWei' && suite.quota.target === sponsor
        ? kitPreview(sponsor)
        : null));

  let setup: SetupResult | null = null;
  if (suite.policy && options.policy) {
    setup = await runSetup(rpc, {
      source: suite.source,
      policy: options.policy,
      spec: suite.policy,
      borrow: sponsor,
      addresses: [...Object.values(suite.accounts), ...suite.steps.map((step) => step.to)],
      selectors: suite.steps
        .filter((step) => step.data.length >= 10)
        .map((step) => step.data.slice(0, 10) as Hex),
      asks: suite.steps.map((step) => {
        const sender = states[step.from] as AccountState;
        const claimed = step.willPay ? (states[step.willPay.sender] as AccountState) : sender;
        const { context } = requestOf(suite, step, sender, block, claimed);
        return step.willPay
          ? { context, call: { from: sender.address, gas: step.gas } }
          : { context };
      }),
      block,
    });
  }
  // From here on the sponsor's code and storage are the copied policy's, if there is one.
  const sim = setup ? overlayRpc(rpc, setup.overlay) : rpc;

  const accounts: CheckReport['accounts'] = {};
  for (const [name, state] of Object.entries(states)) {
    const quota = suite.quota
      ? ((await readQuota(sim, suite.quota, state.address, at)) ?? 'unreadable')
      : null;
    accounts[name] = { ...state, quota };
  }

  return {
    selfTest,
    block,
    at,
    sponsor,
    accounts,
    vault,
    setup,
    sim,
    suite,
    quotaFound,
    previewView,
  };
}

export async function check(
  rpc: Rpc,
  given: Suite,
  options: CheckOptions = {},
): Promise<CheckReport> {
  const stage = await prepare(rpc, given, options);
  const { selfTest, block, at, sponsor, accounts, vault, setup, sim, suite, quotaFound } = stage;
  let previewView = stage.previewView;

  const alone: Alone[] = [];
  for (const [i, step] of suite.steps.entries()) {
    const account = accounts[step.from] as AccountState;
    const claimed = step.willPay ? (accounts[step.willPay.sender] as AccountState) : account;
    const judged = await judgeStep(
      sim,
      suite,
      step,
      account,
      vault,
      block,
      claimed,
      options.diagnoseGas !== false,
    );
    const copied = setup ? confirmCopy(judged, setup.approved[i] === true) : judged;
    // The sponsor's own preview, next to the node's verdict. A found one that does not answer is
    // asked no more: the sponsor has none.
    const view = previewView;
    if (view && !step.willPay) {
      const raw = await readPreview(sim, view, judged.context, at);
      if (raw === null && view.found) previewView = null;
      else if (raw !== null) {
        copied.preview = comparePreview(raw, view, copied, formatAmount);
      }
    }
    alone.push(copied);
  }
  const reports = await applyOrder(sim, suite, alone, accounts, block, at);
  const sponsorState = await readSponsorState(
    rpc,
    sponsor,
    at,
    setup === null && !suite.policy,
    reports,
  );

  const count = (result: StepReport['result']) => reports.filter((r) => r.result === result).length;
  return {
    source: suite.source,
    name: suite.name,
    chainId: suite.chainId,
    sponsor,
    block,
    vault,
    sponsorState,
    quotaView: suite.quota,
    quotaFound,
    previewView,
    accounts,
    steps: reports,
    passed: count('pass'),
    failed: count('fail'),
    undetermined: count('undetermined'),
    caveats: [
      ...(setup ? [`Overlay: ${OVERLAY_LABEL}.`] : []),
      ...(quotaFound && suite.quota
        ? [
            `The file declares no quota view: the sponsor answered ${suite.quota.functionName}(address), so quotas are read through it.`,
          ]
        : []),
      ...(previewView?.found
        ? [
            `The sponsor's own preview, ${previewView.functionName}, was found by the shape of its quota getter and is read next to the node's answers.`,
          ]
        : []),
      `Node simulation at block ${block.number}: no receipt exists, and state can change before a real send.`,
      "willPay sees that block's number and time; the node's sponsored simulation passes nonce 0.",
    ],
    selfTest,
    overlay: setup?.report ?? null,
  };
}

const pausedAbi = parseAbi(['function paused() view returns (bool)']);

/**
 * One `paused()` call for the whole file, made only when a step was refused or could not be judged:
 * a paused sponsor is a cause the node's answer does not name. When the sponsor says it is paused,
 * the steps it explains say so; no verdict changes. A sponsor without the getter answers null.
 */
async function readSponsorState(
  rpc: Rpc,
  sponsor: Address,
  at: Hex,
  deployed: boolean,
  reports: StepReport[],
): Promise<CheckReport['sponsorState']> {
  const asks = reports.some((r) => r.outcome === 'refused' || r.outcome === 'undetermined');
  if (!deployed || !asks) return { paused: null };
  const data = encodeFunctionData({ abi: pausedAbi, functionName: 'paused' });
  const got = readCall(await rpc.request('eth_call', [{ to: sponsor, data }, at]));
  const paused =
    got.kind === 'ok' && /^0x0{63}[01]$/.test(got.data) ? got.data.endsWith('1') : null;
  if (paused === true) {
    for (const report of reports) {
      if (report.outcome === 'refused' || report.outcome === 'undetermined') {
        report.detail = `${report.detail}; the sponsor is paused (paused() returns true), which refuses every request`;
      }
    }
  }
  return { paused };
}

/**
 * The node rejected a request on the sponsor's vault. Its three errors are generic, and the vault,
 * already read, says what it is about. A cause the vault does not support keeps the node's words.
 */
function fundingDetail(
  rejected: Extract<CallResult, { kind: 'rejected' }>,
  vault: VaultState,
  maxFeePerGas: bigint,
): string {
  const cause =
    rejected.funding === 'max-gas-price'
      ? gasPriceCause(vault, maxFeePerGas)
      : rejected.funding === 'water-level'
        ? waterLevelCause(vault)
        : rejected.funding === 'withdrawal'
          ? withdrawalCause(vault)
          : null;
  if (cause === null) return rejected.reason;
  // Where the vault cannot tell the two meanings of 165 apart, the node's words stay first.
  const undecided = cause.kind === 'gas-price-above-cap-or-no-vault';
  return undecided ? `${rejected.reason}. ${cause.sentence}` : cause.sentence;
}

/** Fees resolved against the block, and the context willPay would be given. */
function requestOf(
  suite: Suite,
  step: SuiteStep,
  account: AccountState,
  block: CheckReport['block'],
  claimed: Claimed,
) {
  const resolve = (fee: Fee) => resolveFee(fee, block);
  const maxFeePerGas = resolve(step.maxFeePerGas);
  const maxPriorityFeePerGas = resolve(step.maxPriorityFeePerGas);
  const tipped = block.baseFee + maxPriorityFeePerGas;
  // biome-ignore lint/complexity/useMathMinMax: these are bigint, which Math.min rejects.
  const effectivePrice = tipped < maxFeePerGas ? tipped : maxFeePerGas;
  const request = {
    from: account.address,
    to: step.to,
    data: step.data,
    value: step.value,
    gas: step.gas,
    payer: suite.sponsor.address,
    payerData: step.payerData,
  };
  // A sponsored send describes itself; a direct call carries whatever the step claims.
  const claim = step.willPay;
  const context: PaymentContext = {
    chainId: claim?.chainId ?? suite.chainId,
    sender: claim ? claimed.address : account.address,
    nonce: claim ? (claim.nonce ?? claimed.nonce) : account.nonce,
    gasLimit: claim ? claim.gas : step.gas,
    maxFeePerGas: claim ? resolve(claim.maxFeePerGas) : maxFeePerGas,
    maxPriorityFeePerGas: claim ? resolve(claim.maxPriorityFeePerGas) : maxPriorityFeePerGas,
    calls: claim?.calls ?? [{ to: step.to, value: step.value, data: step.data }],
    payerData: step.payerData,
  };
  return { request, context, effectivePrice, maxFeePerGas, maxPriorityFeePerGas };
}

/**
 * The setup run asked willPay with the policy's complete storage. If the copy answers otherwise,
 * something it holds was not copied, and no verdict is given.
 */
function confirmCopy(judged: Alone, approvedAtSetup: boolean): Alone {
  const { outcome, step } = judged;
  if (outcome === 'rejected' || outcome === 'undetermined') return judged;
  const approved = step.willPay ? judged.returns === true : outcome !== 'refused';
  if (approved === approvedAtSetup) return judged;
  // Gas first: the setup run asks willPay inside one call, on storage it has just touched, so it
  // can need less gas than the node's own simulation. Asking again at a higher limit tells.
  if (approvedAtSetup && judged.finding?.cause === 'sponsor-check') {
    return {
      ...judged,
      caveats: [
        ...judged.caveats,
        'The setup run approved: it asks willPay inside one call and needs less gas than the node does here. Asked again at the higher limit, the node agrees, so the copy is not missing storage.',
      ],
    };
  }
  const there = approvedAtSetup ? 'approved' : 'refused';
  return {
    ...judged,
    outcome: 'undetermined',
    returns: null,
    detail: `the copy does not answer like the setup run, where willPay ${there}: storage the tool cannot discover is probably involved (or the policy reads ctx.nonce: set usesNonce)`,
  };
}

/** Said whenever the sponsor approves and the call reverts. */
const APP_REVERT =
  "app-revert: the sponsor approves, the call reverts, the transaction is included, the sponsor is charged and the quota is used anyway, because willPay's writes are kept when the call fails.";
const APP_REVERT_FORMS =
  "Both node forms read undetermined because the node's sponsored simulation cannot tell an app revert from a refusal: either comes back as a revert, so willPay was asked directly to tell them apart.";
const NOT_AT_THIS_BLOCK =
  "not simulated: the node judges the sponsor's funds as they are now, not at this block";
const VAULT_RULES = new Set([
  'vault max gas price',
  'no pending withdrawal',
  'locked balance',
  'water level',
]);

/** One step, as if it were the next transaction sent at this block. */
export async function judgeStep(
  rpc: Rpc,
  suite: Suite,
  step: SuiteStep,
  account: AccountState,
  vault: VaultState,
  block: CheckReport['block'],
  claimed: Claimed = account,
  diagnose = false,
): Promise<Alone> {
  const at = numberToHex(block.number);
  const resolved = requestOf(suite, step, account, block, claimed);
  if (step.willPay) return judgeDirectCall(rpc, step, account, block, resolved);
  const past = block.past === true;
  const { request, context, effectivePrice, maxFeePerGas, maxPriorityFeePerGas } = resolved;

  const intrinsic = intrinsicGas(step.data, step.payerData);
  const maxFee = await callMaxFee(rpc, request, { maxFeePerGas, maxPriorityFeePerGas }, at);
  const gasPrice = await callGasPrice(rpc, request, effectivePrice, at);
  const body = await callBody(rpc, request, at);

  // At a past block the node's funding answers describe the vault as it is now.
  const aboutNow = (r: CallResult) => past && r.kind === 'rejected' && r.funding !== undefined;
  const stale = [gasPrice, maxFee].find(aboutNow);
  const belowLevel = [maxFee, gasPrice].some(
    (r) => !past && r.kind === 'rejected' && r.funding === 'water-level',
  );
  const admission = admissionChecks({
    sender: account,
    vault,
    baseFee: block.baseFee,
    maxFeePerGas,
    maxPriorityFeePerGas,
    waterLevel: suite.waterLevel,
    nodeSaysBelowWaterLevel: belowLevel,
    gas: { limit: step.gas, intrinsic: intrinsic.required },
    ...(past ? { pastBlock: block.number } : {}),
  });
  const failed = admission.filter((c) => c.status === 'fail');
  const nodeRejected = [gasPrice, maxFee].find((r) => r.kind === 'rejected' && !aboutNow(r));

  // Where the gasPrice form shows willPay a different context than the real send would.
  const higherMaxFee = maxFeePerGas > block.baseFee;
  // Where the node would not simulate this block, only willPay itself can answer for it.
  const directDecides = higherMaxFee || suite.sponsor.usesNonce || stale !== undefined;
  const caveats: string[] = [];
  let direct: Authorization | null = null;
  if (
    failed.length === 0 &&
    !nodeRejected &&
    (directDecides || gasPrice.kind === 'revert' || maxFee.kind === 'revert')
  ) {
    direct = await directWillPay(
      rpc,
      {
        context,
        payer: suite.sponsor.address,
        gasPrice: effectivePrice,
        senderBalance: account.balance,
      },
      at,
    );
  }
  if (stale?.kind === 'rejected') {
    caveats.push(
      `The node answered "${stale.reason}". It judges funds on the vault as it is now, not as it was at block ${block.number}, so that answer is not used: the admission rules read the vault at that block.`,
    );
  } else if (past && failed.some((c) => VAULT_RULES.has(c.name))) {
    caveats.push(
      `The node's simulation did not object to the vault: it judges funds as they are now. At block ${block.number} the vault fails the rules above.`,
    );
  }
  if (directDecides && direct !== null) {
    const why = higherMaxFee
      ? 'maxFeePerGas is above the base fee'
      : suite.sponsor.usesNonce
        ? 'the policy is declared to use the nonce'
        : 'the node would not simulate this block';
    caveats.push(`${why}, so willPay was asked directly with the exact context.`);
  }

  const line = (method: ReplayLine['method'], got: CallResult): ReplayLine => {
    if (aboutNow(got)) return { method, outcome: 'undetermined', detail: NOT_AT_THIS_BLOCK };
    const judged = judge({ sponsored: got, body, direct: null, directDecides: false });
    return { method, outcome: judged.outcome, detail: judged.detail };
  };
  const forms = {
    maxFee: line('sponsored-max-fee', maxFee),
    gasPrice: line('sponsored-gas-price', gasPrice),
    bodyOnly: bodyLine(body),
  };

  let outcome: Outcome;
  let method: CheckMethod = 'sponsored-gas-price';
  let detail: string;
  if (failed.length > 0) {
    outcome = 'rejected';
    method = 'admission';
    detail = failed.map((c) => c.detail).join('; ');
  } else if (nodeRejected?.kind === 'rejected') {
    outcome = 'rejected';
    detail = fundingDetail(nodeRejected, vault, maxFeePerGas);
  } else if (account.exists === null) {
    outcome = 'undetermined';
    method = 'admission';
    detail = 'whether the sender account exists is unknown';
  } else if (
    stale?.kind === 'rejected' &&
    stale.funding === 'water-level' &&
    !admission.some((c) => c.name === 'water level' && c.status === 'pass')
  ) {
    outcome = 'undetermined';
    method = 'admission';
    detail = `the node finds the vault below the water level now; for block ${block.number} that needs M and G (waterLevel in the file)`;
  } else {
    const sponsored: CallResult = aboutNow(gasPrice)
      ? { kind: 'unknown', message: NOT_AT_THIS_BLOCK }
      : gasPrice;
    // The request's own fee fields are what shows whether it fits in its gas limit; where the
    // node cannot simulate this block (funding judged now) there is nothing to read.
    const fit = directDecides && !aboutNow(maxFee) ? maxFee : undefined;
    const judged = judge({ sponsored, body, direct, directDecides, ...(fit ? { fit } : {}) });
    outcome = judged.outcome;
    detail = judged.detail;
    if (judged.by === 'direct') method = 'direct-will-pay';
  }
  if (failed.some((c) => c.name === 'sender account exists')) {
    caveats.push(
      'The specification does not state this rule. The node enforces it: a send from such an account was rejected with errcode 80004.',
    );
  }
  if (suite.sponsor.usesNonce) {
    caveats.push('Fee form lines below pass nonce 0, which this policy is declared to depend on.');
  }

  // A clean success needs only the estimate. Anything else asks the node again at a limit that
  // should be enough: if the answer changes, the gas limit was the cause.
  let estimate: bigint | null = null;
  let finding: GasFinding | null = null;
  if (outcome === 'success') {
    estimate = await estimateSponsoredGas(rpc, request, effectivePrice, at);
  } else if (
    diagnose &&
    (outcome !== 'rejected' || failed.some((c) => c.name === 'gas covers the intrinsic cost'))
  ) {
    const diagnosis = await diagnoseGas(rpc, {
      request,
      context,
      payer: suite.sponsor.address,
      effectivePrice,
      maxFeePerGas,
      senderBalance: account.balance,
      at,
      intrinsic,
      sponsored: gasPrice,
      body,
      direct,
      directDecides,
      ...(directDecides && !aboutNow(maxFee) ? { fit: maxFee } : {}),
    });
    ({ estimate, finding } = diagnosis);
  }
  if (finding === null && estimate !== null && step.gas < estimate) {
    caveats.push(`The gas limit is below the node's sponsored estimate of ${estimate}.`);
  }
  if (finding !== null) caveats.push(finding.summary);
  // The sponsor's check runs out of gas: the node's two forms refuse, and willPay asked directly
  // may only say "unknown" (out of gas). Asked again at a sufficient limit it approves, so the
  // limit is the cause, and the answer follows from that: an out-of-gas inside willPay rolls back
  // everything it wrote, so the request is refused, the sender pays and no quota changes.
  const rolledBack = finding?.cause === 'sponsor-check';
  if (rolledBack) {
    outcome = 'refused';
    method = 'gas-finding';
    detail = `willPay runs out of gas at ${step.gas.toLocaleString('en-US')} gas: the sponsor's check fails, so the request is refused, the sender pays, and willPay's writes are rolled back (no quota changes)`;
  }
  return {
    step,
    request,
    context,
    effectivePrice,
    fees: { maxFeePerGas, maxPriorityFeePerGas },
    outcome,
    method,
    detail,
    caveats,
    forms,
    direct,
    returns: null,
    admission,
    estimate,
    finding,
    rolledBack,
    preview: null,
  };
}

/** An ordinary transaction from the sender to the sponsor, carrying the claimed request. */
async function judgeDirectCall(
  rpc: Rpc,
  step: SuiteStep,
  account: AccountState,
  block: CheckReport['block'],
  resolved: ReturnType<typeof requestOf>,
): Promise<Alone> {
  const { request, context, effectivePrice, maxFeePerGas, maxPriorityFeePerGas } = resolved;
  const admission = ordinaryChecks({
    sender: account,
    baseFee: block.baseFee,
    gas: step.gas,
    maxFeePerGas,
    maxPriorityFeePerGas,
  });
  const call = {
    from: account.address,
    to: request.payer,
    data: willPayCalldata(context),
    gas: numberToHex(step.gas),
    gasPrice: numberToHex(effectivePrice),
  };
  const failed = admission.filter((c) => c.status === 'fail');
  let outcome: Outcome = 'rejected';
  let method: CheckMethod = 'admission';
  let detail = failed.map((c) => c.detail).join('; ');
  let returns: boolean | null = null;
  let estimate: bigint | null = null;
  if (failed.length === 0) {
    const at = numberToHex(block.number);
    const got: CallResult = readCall(await rpc.request('eth_call', [call, at]));
    method = 'direct-call';
    if (got.kind === 'ok') {
      outcome = 'success';
      // As the node reads it: only the 32 byte encoding of `true` approves.
      returns = got.data.length === 66 && BigInt(got.data) === 1n;
      detail = `an ordinary transaction; willPay returns ${returns} (simulation)`;
      const response = await rpc.request('eth_estimateGas', [call, at]);
      if ('result' in response) estimate = quantity(response.result, 'gas estimate');
    } else if (got.kind === 'revert') {
      outcome = 'app-revert';
      detail = 'willPay reverts: the transaction would be included and fail';
    } else if (got.kind === 'rejected') {
      outcome = 'rejected';
      detail = got.reason;
    } else {
      outcome = 'undetermined';
      detail = got.message;
    }
  }
  return {
    step,
    request,
    context,
    effectivePrice,
    fees: { maxFeePerGas, maxPriorityFeePerGas },
    outcome,
    method,
    detail,
    caveats:
      estimate !== null && step.gas < estimate
        ? [`The gas limit is below the node's estimate of ${estimate}.`]
        : [],
    forms: null,
    direct: null,
    returns,
    admission,
    estimate,
    finding: null,
    rolledBack: false,
    preview: null,
  };
}

function driverStep(
  suite: Suite,
  a: Alone,
  held: readonly { address: Address }[],
  nonceOffset: bigint,
): SequenceStep {
  // The quota read is that of the request's sender, who a direct call may only claim to be.
  const own = a.context.sender === a.request.from;
  return {
    request: a.request,
    context: own ? { ...a.context, nonce: a.context.nonce + nonceOffset } : a.context,
    quota: !suite.quota
      ? null
      : suite.watch.length === 0
        ? { target: suite.quota.target, data: quotaCalldata(suite.quota, a.context.sender) }
        : // The driver reads one view per step: the claimed sender's quota first, then the
          // watched ones, batched.
          quotaBatch(suite.quota, [a.context.sender, ...held.map((w) => w.address)]),
    ...(suite.watch.length === 0 ? {} : { extraGas: 40_000n * BigInt(suite.watch.length + 1) }),
    ...(a.step.willPay ? { direct: true } : {}),
  };
}

export interface Prediction {
  name: string;
  /** Wei the step would change the account's quota by; null where that cannot be established. */
  change: bigint | null;
}

/**
 * What the given accounts' quotas would do if this one step were sent now. Used before signing, so
 * that a step which would move a bystander is never sent.
 */
export async function predictMoves(
  rpc: Rpc,
  suite: Suite,
  judged: Alone,
  held: readonly { name: string; address: Address }[],
  balance: bigint,
  at: Hex,
): Promise<Prediction[]> {
  const unknown = held.map(({ name }) => ({ name, change: null }));
  const view = suite.quota;
  if (!view) return unknown;
  // willPay ran out of gas and rolled back what it wrote: nothing moves.
  if (judged.rolledBack) return held.map(({ name }) => ({ name, change: 0n }));
  const ran = await runSequence(
    rpc,
    [driverStep(suite, judged, held, 0n)],
    { carry: false, gasPrice: judged.effectivePrice, rootBalance: balance },
    at,
  );
  const result = 'ran' in ran ? ran.ran[0] : undefined;
  // A driver that does not answer like the node says nothing about what would move.
  if (
    !result ||
    !(
      driverAgrees(judged.outcome, result.outcome) || approvalAgrees(judged.outcome, result.outcome)
    )
  ) {
    return unknown;
  }
  const before = decodeBatch(view, result.quotaBefore, held.length + 1);
  const after = decodeBatch(view, result.quotaAfter, held.length + 1);
  return held.map(({ name }, i) => {
    const was = before[i + 1] ?? null;
    const is = after[i + 1] ?? null;
    return { name, change: was === null || is === null ? null : is - was };
  });
}

async function applyOrder(
  rpc: Rpc,
  suite: Suite,
  alone: Alone[],
  accounts: CheckReport['accounts'],
  block: CheckReport['block'],
  at: Hex,
): Promise<StepReport[]> {
  // A rejected request is never included, so it neither runs nor changes anything.
  // A request whose willPay ran out of gas wrote nothing, so the driver has nothing to replay.
  const driven = (a: Alone) => included(a.outcome) && !a.rolledBack;
  const runnable = alone.filter(driven);
  const prices = new Set(runnable.map((a) => a.effectivePrice));
  const gasPrice = prices.size === 1 ? ([...prices][0] as bigint) : block.baseFee;

  const addressOf = (name: string): Address => {
    const address = suite.accounts[name];
    if (!address) throw new CannotJudgeError(`Account "${name}" has no address.`);
    return address;
  };
  const watched = suite.watch.map((name) => ({ name, address: addressOf(name) }));
  /** The watched accounts that must not move on this step. */
  const guarded = (a: Alone) =>
    watched.filter(({ address }) =>
      mustHold(address, {
        requester: a.request.from,
        claimed: a.context.sender,
        quotaStated: a.step.expect.quota !== null,
      }),
    );

  const earlierSends = new Map<Address, bigint>();
  const sequenceStep = (a: Alone, nonceOffset: bigint) =>
    driverStep(suite, a, guarded(a), nonceOffset);
  const inOrder = runnable.map((a) => {
    const offset = earlierSends.get(a.request.from) ?? 0n;
    earlierSends.set(a.request.from, offset + 1n);
    return sequenceStep(a, offset);
  });
  const root = runnable[0]?.request.from;
  const rootBalance =
    Object.values(accounts).find((account) => account.address === root)?.balance ?? 0n;
  const run = (carry: boolean, steps: SequenceStep[]) =>
    runSequence(rpc, steps, { carry, gasPrice, rootBalance }, at);

  // One step and no quota to read: the driver could add nothing, so it is not asked.
  const idle = !suite.quota && runnable.length < 2;
  const isolated = idle
    ? { ran: [] }
    : await run(
        false,
        runnable.map((a) => sequenceStep(a, 0n)),
      );
  const sequential = suite.order === 'sequential';
  const carries = sequential && runnable.length > 1;
  const carried = carries ? await run(true, inOrder) : isolated;
  const results = (r: Awaited<ReturnType<typeof run>>): SequenceOutcome[] | null =>
    'ran' in r ? r.ran : null;
  const single = results(isolated);
  const ordered = results(carried);
  const unavailable = 'unavailable' in isolated ? isolated.unavailable : null;

  // A direct call writes whatever willPay answers, so the answer after earlier steps is read
  // separately: the same earlier steps, then this request asked as a sponsored one would be.
  const answers = new Map<number, { alone: boolean; inOrder: boolean }>();
  for (const [index, a] of runnable.entries()) {
    if (!sequential || !a.step.willPay) continue;
    if (!runnable.slice(0, index).some((e) => mayHaveWritten(e.outcome))) continue;
    const asked: SequenceStep = {
      ...(inOrder[index] as SequenceStep),
      request: { ...a.request, to: a.request.from, value: 0n, data: '0x' },
      direct: false,
    };
    const approvedLast = async (carry: boolean, steps: SequenceStep[]) => {
      const last = results(await run(carry, steps))?.at(-1);
      return last === undefined ? null : last.outcome !== 'refused';
    };
    const alone = await approvedLast(false, [...inOrder.slice(0, index), asked]);
    const ordered = await approvedLast(true, [...inOrder.slice(0, index), asked]);
    if (alone !== null && ordered !== null) answers.set(index, { alone, inOrder: ordered });
  }

  /** Stays true while the driver has matched the node on every step that may have written. */
  let trusted = true;
  let writes = false;
  let position = 0;
  const spent = new Map<Address, bigint>();

  return alone.map((a): StepReport => {
    const { step } = a;
    const index = driven(a) ? position++ : -1;
    const own = index < 0 ? null : (single?.[index] ?? null);
    const seq = index < 0 ? null : (ordered?.[index] ?? null);
    const exact = own !== null && driverAgrees(a.outcome, own.outcome);
    const faithful = exact || (own !== null && !carries && approvalAgrees(a.outcome, own.outcome));
    const caveats = [...a.caveats];
    if (faithful && !exact) caveats.push(DRIVER_GAS);

    let outcome = a.outcome;
    let method = a.method;
    let detail = a.detail;
    let returns = a.returns;
    let order: StepReport['order'] = 'unaffected';
    const balance = accounts[step.from]?.balance ?? 0n;
    const out = spent.get(a.request.from) ?? 0n;

    if (index >= 0 && step.value > 0n && balance >= step.value && balance < step.value + out) {
      outcome = 'rejected';
      method = 'ordered-will-pay';
      detail = 'the sender cannot cover the value after the earlier steps';
      order = 'depends';
    } else if (index >= 0 && writes) {
      if (!trusted || !faithful || seq === null) {
        order = 'unknown';
        outcome = 'undetermined';
        method = 'ordered-will-pay';
        detail =
          unavailable === null
            ? 'earlier steps may change the answer, and the sequence driver does not match the node here'
            : `earlier steps may change the answer, and the order could not be simulated: ${unavailable}`;
      } else if (seq.outcome !== own.outcome) {
        order = 'depends';
        outcome = seq.outcome;
        method = 'ordered-will-pay';
        detail = `after the earlier steps: ${seq.outcome}; sent on its own: ${a.outcome}`;
        returns = null;
      }
      if (a.step.willPay && a.returns !== null && order !== 'unknown') {
        const answer = answers.get(index);
        if (answer === undefined || answer.alone !== a.returns) {
          order = 'unknown';
          outcome = 'undetermined';
          method = 'ordered-will-pay';
          detail = 'earlier steps may change what willPay returns, and the driver cannot say';
          returns = null;
        } else if (answer.inOrder !== a.returns && outcome === 'success') {
          order = 'depends';
          method = 'ordered-will-pay';
          detail = `after the earlier steps willPay returns ${answer.inOrder}; on its own ${a.returns}`;
          returns = answer.inOrder;
        }
      }
    }
    if (order === 'unknown') returns = null;

    // Quota change in this order, only where the driver can be believed.
    let quota: StepReport['quota'] = null;
    const bystanders = guarded(a);
    // Unknown until shown otherwise; a request that is never included moves nothing.
    let changes: (bigint | null)[] = bystanders.map(() => null);
    if (suite.quota) {
      const priced = a.effectivePrice === gasPrice;
      if (index < 0 || (outcome === 'rejected' && order === 'depends')) {
        const now = accounts[step.from]?.quota;
        quota = typeof now === 'bigint' ? { before: now, after: now, change: 0n } : 'unreadable';
        changes = bystanders.map(() => 0n);
      } else if (seq && faithful && trusted && priced) {
        const view = suite.quota;
        const read = (data: Hex) =>
          watched.length === 0
            ? [decodeQuota(view, data)]
            : decodeBatch(view, data, bystanders.length + 1);
        const [was, ...othersWere] = read(seq.quotaBefore);
        const [is, ...othersAre] = read(seq.quotaAfter);
        const before = was ?? null;
        const after = is ?? null;
        changes = bystanders.map((_, i) => {
          const then = othersWere[i] ?? null;
          const now = othersAre[i] ?? null;
          return then === null || now === null ? null : now - then;
        });
        quota =
          before === null || after === null
            ? 'unreadable'
            : { before, after, change: after - before };
      } else {
        quota = 'unreadable';
        if (!priced) caveats.push('Quota not simulated: steps in this file use different prices.');
      }
    }

    // One mismatch spoils the carried state, whichever of the two would have written.
    if (sequential && index >= 0 && !faithful) trusted = false;
    if (sequential && included(outcome)) {
      writes ||= mayHaveWritten(outcome);
      if (outcome === 'success') spent.set(a.request.from, out + step.value);
    }

    const claim = step.willPay;
    const payer = payerOf(outcome, claim !== null || a.request.from === a.request.payer);
    const reservation = a.context.gasLimit * a.context.maxFeePerGas;
    if (claim && claim.events !== null) {
      caveats.push('Events are not simulated: that expectation is checked on chain only.');
    }
    if (outcome === 'app-revert' && claim === null) {
      caveats.push(APP_REVERT);
      if (
        a.forms &&
        (a.forms.maxFee.outcome === 'undetermined' || a.forms.gasPrice.outcome === 'undetermined')
      ) {
        caveats.push(APP_REVERT_FORMS);
      }
    }
    const limitQuota = typeof quota === 'object' && quota !== null && quota.change === -reservation;
    if (
      outcome === 'success' &&
      claim === null &&
      limitQuota &&
      a.estimate !== null &&
      step.gas > 2n * a.estimate
    ) {
      const needed = a.estimate * a.fees.maxFeePerGas;
      caveats.push(
        `The gas limit ${step.gas.toLocaleString('en-US')} is more than twice the node's estimate of ${a.estimate.toLocaleString('en-US')}. This sponsor's quota falls by the limit times maxFeePerGas, ${formatAmount(reservation)} here against ${formatAmount(needed)} at the estimate, and the unused part is not given back: willPay runs before the call, and nothing in the transaction runs after it for the sponsor.`,
      );
    }
    const moved =
      watched.length === 0
        ? {}
        : { watched: bystanders.map((w, i) => ({ ...w, change: changes[i] ?? null })) };
    return {
      name: step.name,
      line: step.line,
      from: { name: step.from, address: a.request.from },
      to: step.to,
      expect: step.expect,
      outcome,
      payer,
      method,
      detail,
      ...compare(step, { outcome, payer, quota, reservation, returns, ...moved }),
      alone: { outcome: a.outcome, detail: a.detail },
      preview: a.preview,
      order,
      forms: a.forms,
      direct: a.direct,
      willPay: claim ? { context: a.context, returns } : null,
      // Two definite answers that differ. A form that failed to answer is not a disagreement.
      feeFormsDisagree:
        a.forms !== null &&
        a.forms.maxFee.outcome !== a.forms.gasPrice.outcome &&
        a.forms.maxFee.outcome !== 'undetermined' &&
        a.forms.gasPrice.outcome !== 'undetermined',
      admission: a.admission,
      gas: {
        limit: step.gas,
        estimate: a.estimate,
        finding: a.finding,
        maxFeePerGas: a.fees.maxFeePerGas,
        maxPriorityFeePerGas: a.fees.maxPriorityFeePerGas,
        reservation,
      },
      quota,
      ...moved,
      caveats,
    };
  });
}

function compare(
  step: SuiteStep,
  got: {
    outcome: Outcome;
    payer: Payer;
    quota: StepReport['quota'];
    reservation: bigint;
    returns: boolean | null;
    watched?: StepReport['watched'];
  },
): Pick<StepReport, 'result' | 'mismatches'> {
  const { expect } = step;
  const { outcome, payer, quota, reservation } = got;
  const mismatches: string[] = [];
  let wrong = false;
  const differ = (what: string, wanted: string, got: string, unknown: boolean) => {
    if (wanted === got) return;
    mismatches.push(`${what}: expected ${wanted}, got ${got}`);
    // One definite mismatch is a failure, whatever else could not be read.
    wrong ||= !unknown;
  };
  differ('outcome', expect.outcome, outcome, outcome === 'undetermined');
  if (expect.payer !== null) differ('payer', expect.payer, payer, payer === 'undetermined');
  const wantedReturn = step.willPay?.returns ?? null;
  if (wantedReturn !== null) {
    const unknown = got.returns === null && outcome === 'undetermined';
    differ(
      'willPay returns (simulated)',
      String(wantedReturn),
      got.returns === null ? 'no answer' : String(got.returns),
      unknown,
    );
  }
  if (expect.quota !== null) {
    const wanted =
      expect.quota === 'unchanged' ? 0n : expect.quota === 'reserved' ? -reservation : expect.quota;
    const got = quota === null || quota === 'unreadable' ? null : quota.change;
    differ(
      'quota change in wei',
      String(wanted),
      got === null ? 'unreadable' : String(got),
      got === null,
    );
  }
  const words = (change: bigint) => (change === 0n ? 'unchanged' : `a change of ${change} wei`);
  for (const { name, change } of got.watched ?? []) {
    differ(
      `quota of watched account ${name}`,
      words(step.expect.moves?.[name] ?? 0n),
      change === null ? 'unreadable' : words(change),
      change === null,
    );
  }
  return { result: wrong ? 'fail' : mismatches.length > 0 ? 'undetermined' : 'pass', mismatches };
}
