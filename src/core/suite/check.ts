/**
 * Judges each step of a scenario at one pinned block. Nothing is sent.
 *
 * A step is first judged on its own, from the node's sponsored simulation. If an earlier step in
 * the file could have changed the sponsor's state, the sequence driver replays the order, and its
 * answer is used only where it agrees with the node on each step taken alone.
 *
 * For a policy that is not deployed, its setup is run first and the result is laid over a funded
 * sponsor's address for every simulation that follows (core/setup).
 */
import { type Address, type Hex, numberToHex } from 'viem';
import { type AdmissionCheck, admissionChecks } from '../admission/checks.ts';
import { type AccountState, readAccount, readVault, type VaultState } from '../admission/state.ts';
import type { PaymentContext } from '../context/payment-context.ts';
import { CannotJudgeError, InputError } from '../errors.ts';
import type { Outcome, Payer } from '../outcome/types.ts';
import type { CallResult } from '../rpc/call.ts';
import { object, quantity } from '../rpc/parse.ts';
import type { Rpc } from '../rpc/rpc.ts';
import { requireSelfTest, type SelfTestReport } from '../rpc/self-test.ts';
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
import { judge } from '../simulate/judge.ts';
import { bodyLine, type ReplayLine } from '../simulate/replay.ts';
import { runSequence, type SequenceOutcome, type SequenceStep } from '../simulate/sequence.ts';
import { decodeQuota, quotaCalldata, readQuota } from './quota.ts';
import type { Suite, SuiteStep } from './types.ts';

export type CheckMethod =
  | 'sponsored-gas-price'
  | 'direct-will-pay'
  | 'ordered-will-pay'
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
  forms: { maxFee: ReplayLine; gasPrice: ReplayLine; bodyOnly: ReplayLine };
  direct: Authorization | null;
  feeFormsDisagree: boolean;
  admission: AdmissionCheck[];
  gas: {
    limit: bigint;
    estimate: bigint | null;
    maxFeePerGas: bigint;
    maxPriorityFeePerGas: bigint;
    /** gas x maxFeePerGas: the most a policy that reserves quota would set aside. */
    reservation: bigint;
  };
  quota: { before: bigint; after: bigint; change: bigint } | 'unreadable' | null;
  caveats: string[];
}

export interface CheckReport {
  source: string;
  name: string;
  chainId: bigint;
  sponsor: Address;
  block: { number: bigint; baseFee: bigint; timestamp: bigint };
  vault: VaultState;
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
}

export const OVERLAY_LABEL =
  'node simulation on a borrowed address and vault, storage copied by the tool, nonce 0, no receipt';

/** Everything known about one step before the order of steps is considered. */
export interface Alone {
  step: SuiteStep;
  request: SimRequest & { to: Address };
  context: PaymentContext;
  effectivePrice: bigint;
  outcome: Outcome;
  method: CheckMethod;
  detail: string;
  caveats: string[];
  forms: StepReport['forms'];
  direct: Authorization | null;
  admission: AdmissionCheck[];
  estimate: bigint | null;
}

const payerOf = (outcome: Outcome, self: boolean): Payer => {
  if (outcome === 'rejected') return 'nobody';
  if (outcome === 'undetermined') return 'undetermined';
  if (outcome === 'refused' || self) return 'sender';
  return 'sponsor';
};

const included = (outcome: Outcome) => outcome !== 'rejected';
const mayHaveWritten = (outcome: Outcome) => outcome !== 'rejected' && outcome !== 'refused';

export async function check(
  rpc: Rpc,
  suite: Suite,
  options: CheckOptions = {},
): Promise<CheckReport> {
  if (suite.policy && !options.policy) {
    throw new InputError(`${suite.source}: the compiled contract of sponsor.policy is needed.`);
  }
  // An overlay borrows this vault, so it is also the one the endpoint is tested with.
  const payer = options.selfTestPayer ?? (suite.policy ? suite.sponsor.address : undefined);
  const selfTest = await requireSelfTest(rpc, {
    chainId: suite.chainId,
    ...(payer === undefined ? {} : { payer }),
    ...(options.block === undefined ? {} : { atBlock: options.block }),
  });
  const tag = options.block === undefined ? 'latest' : numberToHex(options.block);
  const header = object(await rpc.result('eth_getBlockByNumber', [tag, false]), 'block');
  const block = {
    number: quantity(header.number, 'block number'),
    baseFee: quantity(header.baseFeePerGas, 'base fee'),
    timestamp: quantity(header.timestamp, 'timestamp'),
  };
  const at = numberToHex(block.number);
  const sponsor = suite.sponsor.address;

  const states: Record<string, AccountState> = {};
  for (const name of new Set(suite.steps.map((step) => step.from))) {
    const address = suite.accounts[name];
    if (!address) throw new CannotJudgeError(`Account "${name}" has no address.`);
    states[name] = await readAccount(rpc, address, at);
  }
  const vault = await readVault(rpc, sponsor, at);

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
      asks: suite.steps.map(
        (step) => requestOf(suite, step, states[step.from] as AccountState, block).context,
      ),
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

  const alone: Alone[] = [];
  for (const [i, step] of suite.steps.entries()) {
    const account = accounts[step.from] as AccountState;
    const judged = await judgeStep(sim, suite, step, account, vault, block);
    alone.push(setup ? confirmCopy(judged, setup.approved[i] === true) : judged);
  }
  const reports = await applyOrder(sim, suite, alone, accounts, block, at);

  const count = (result: StepReport['result']) => reports.filter((r) => r.result === result).length;
  return {
    source: suite.source,
    name: suite.name,
    chainId: suite.chainId,
    sponsor,
    block,
    vault,
    accounts,
    steps: reports,
    passed: count('pass'),
    failed: count('fail'),
    undetermined: count('undetermined'),
    caveats: [
      ...(setup ? [`Overlay: ${OVERLAY_LABEL}.`] : []),
      `Node simulation at block ${block.number}: no receipt exists, and state can change before a real send.`,
      "willPay sees that block's number and time; the node's sponsored simulation passes nonce 0.",
    ],
    selfTest,
    overlay: setup?.report ?? null,
  };
}

/** Fees resolved against the block, and the context willPay would be given. */
function requestOf(
  suite: Suite,
  step: SuiteStep,
  account: AccountState,
  block: CheckReport['block'],
) {
  const resolve = (fee: bigint | 'base') => (fee === 'base' ? block.baseFee : fee);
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
  const context: PaymentContext = {
    chainId: suite.chainId,
    sender: account.address,
    nonce: account.nonce,
    gasLimit: step.gas,
    maxFeePerGas,
    maxPriorityFeePerGas,
    calls: [{ to: step.to, value: step.value, data: step.data }],
    payerData: step.payerData,
  };
  return { request, context, effectivePrice, maxFeePerGas, maxPriorityFeePerGas };
}

/**
 * The setup run asked willPay with the policy's complete storage. If the copy answers otherwise,
 * something it holds was not copied, and no verdict is given.
 */
function confirmCopy(judged: Alone, approvedAtSetup: boolean): Alone {
  const { outcome } = judged;
  if (outcome === 'rejected' || outcome === 'undetermined') return judged;
  if ((outcome !== 'refused') === approvedAtSetup) return judged;
  const there = approvedAtSetup ? 'approved' : 'refused';
  return {
    ...judged,
    outcome: 'undetermined',
    detail: `the copy does not answer like the setup run, where willPay ${there}: storage the tool cannot discover is probably involved (or the policy reads ctx.nonce: set usesNonce)`,
  };
}

/** One step, as if it were the next transaction sent at this block. */
export async function judgeStep(
  rpc: Rpc,
  suite: Suite,
  step: SuiteStep,
  account: AccountState,
  vault: VaultState,
  block: CheckReport['block'],
): Promise<Alone> {
  const at = numberToHex(block.number);
  const { request, context, effectivePrice, maxFeePerGas, maxPriorityFeePerGas } = requestOf(
    suite,
    step,
    account,
    block,
  );

  const maxFee = await callMaxFee(rpc, request, { maxFeePerGas, maxPriorityFeePerGas }, at);
  const gasPrice = await callGasPrice(rpc, request, effectivePrice, at);
  const body = await callBody(rpc, request, at);

  const belowLevel = [maxFee, gasPrice].some(
    (r) => r.kind === 'rejected' && r.reason.includes('water level'),
  );
  const admission = admissionChecks({
    sender: account,
    vault,
    baseFee: block.baseFee,
    maxFeePerGas,
    maxPriorityFeePerGas,
    waterLevel: suite.waterLevel,
    nodeSaysBelowWaterLevel: belowLevel,
  });
  const failed = admission.filter((c) => c.status === 'fail');
  const nodeRejected = [gasPrice, maxFee].find((r) => r.kind === 'rejected');

  // Where the gasPrice form shows willPay a different context than the real send would.
  const higherMaxFee = maxFeePerGas > block.baseFee;
  const directDecides = higherMaxFee || suite.sponsor.usesNonce;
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
  if (directDecides && direct !== null) {
    caveats.push(
      `${higherMaxFee ? 'maxFeePerGas is above the base fee' : 'the policy is declared to use the nonce'}, so willPay was asked directly with the exact context.`,
    );
  }

  const line = (method: ReplayLine['method'], got: CallResult): ReplayLine => {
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
    detail = nodeRejected.reason;
  } else if (account.exists === null) {
    outcome = 'undetermined';
    method = 'admission';
    detail = 'whether the sender account exists is unknown';
  } else {
    const judged = judge({ sponsored: gasPrice, body, direct, directDecides });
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

  const estimate =
    outcome === 'success' ? await estimateSponsoredGas(rpc, request, effectivePrice, at) : null;
  if (estimate !== null && step.gas < estimate) {
    caveats.push(`The gas limit is below the node's sponsored estimate of ${estimate}.`);
  }
  return {
    step,
    request,
    context,
    effectivePrice,
    outcome,
    method,
    detail,
    caveats,
    forms,
    direct,
    admission,
    estimate,
  };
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
  const runnable = alone.filter((a) => included(a.outcome));
  const prices = new Set(runnable.map((a) => a.effectivePrice));
  const gasPrice = prices.size === 1 ? ([...prices][0] as bigint) : block.baseFee;

  const earlierSends = new Map<Address, bigint>();
  const sequenceStep = (a: Alone, nonceOffset: bigint): SequenceStep => ({
    request: a.request,
    context: { ...a.context, nonce: a.context.nonce + nonceOffset },
    quota: suite.quota
      ? { target: suite.quota.target, data: quotaCalldata(suite.quota, a.request.from) }
      : null,
  });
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

  const isolated = await run(
    false,
    runnable.map((a) => sequenceStep(a, 0n)),
  );
  const sequential = suite.order === 'sequential';
  const carried = sequential && runnable.length > 1 ? await run(true, inOrder) : isolated;
  const results = (r: Awaited<ReturnType<typeof run>>): SequenceOutcome[] | null =>
    'ran' in r ? r.ran : null;
  const single = results(isolated);
  const ordered = results(carried);
  const unavailable = 'unavailable' in isolated ? isolated.unavailable : null;

  /** Stays true while the driver has matched the node on every step that may have written. */
  let trusted = true;
  let writes = false;
  let position = 0;
  const spent = new Map<Address, bigint>();

  return alone.map((a): StepReport => {
    const { step } = a;
    const index = included(a.outcome) ? position++ : -1;
    const own = index < 0 ? null : (single?.[index] ?? null);
    const seq = index < 0 ? null : (ordered?.[index] ?? null);
    const faithful = own !== null && own.outcome === a.outcome;
    const caveats = [...a.caveats];

    let outcome = a.outcome;
    let method = a.method;
    let detail = a.detail;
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
      }
    }

    // Quota change in this order, only where the driver can be believed.
    let quota: StepReport['quota'] = null;
    if (suite.quota) {
      const priced = a.effectivePrice === gasPrice;
      if (index < 0 || (outcome === 'rejected' && order === 'depends')) {
        const now = accounts[step.from]?.quota;
        quota = typeof now === 'bigint' ? { before: now, after: now, change: 0n } : 'unreadable';
      } else if (seq && faithful && trusted && priced) {
        const before = decodeQuota(suite.quota, seq.quotaBefore);
        const after = decodeQuota(suite.quota, seq.quotaAfter);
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

    const payer = payerOf(outcome, a.request.from === a.request.payer);
    const reservation = step.gas * a.context.maxFeePerGas;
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
      ...compare(step.expect, outcome, payer, quota, reservation),
      alone: { outcome: a.outcome, detail: a.detail },
      order,
      forms: a.forms,
      direct: a.direct,
      // Two definite answers that differ. A form that failed to answer is not a disagreement.
      feeFormsDisagree:
        a.forms.maxFee.outcome !== a.forms.gasPrice.outcome &&
        a.forms.maxFee.outcome !== 'undetermined' &&
        a.forms.gasPrice.outcome !== 'undetermined',
      admission: a.admission,
      gas: {
        limit: step.gas,
        estimate: a.estimate,
        maxFeePerGas: a.context.maxFeePerGas,
        maxPriorityFeePerGas: a.context.maxPriorityFeePerGas,
        reservation,
      },
      quota,
      caveats,
    };
  });
}

function compare(
  expect: SuiteStep['expect'],
  outcome: Outcome,
  payer: Payer,
  quota: StepReport['quota'],
  reservation: bigint,
): Pick<StepReport, 'result' | 'mismatches'> {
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
  return { result: wrong ? 'fail' : mismatches.length > 0 ? 'undetermined' : 'pass', mismatches };
}
