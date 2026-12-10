/** Turns a passed `check` into the plan that is committed, and says what sending it can cost. */
import { type Address, decodeFunctionData } from 'viem';
import { sponsorAbi, willPayCalldata } from '../context/payment-context.ts';
import type { Plan, PlanStep } from '../evidence/types.ts';
import type { CheckReport } from '../suite/check.ts';
import type { Suite, SuiteStep } from '../suite/types.ts';

export function buildPlan(suite: Suite, report: CheckReport, committer: Address): Plan {
  const next = new Map<Address, bigint>();
  for (const account of Object.values(report.accounts)) next.set(account.address, account.nonce);
  // The commitment is the committer's first transaction of the run.
  const committerNonce = next.get(committer) ?? 0n;
  next.set(committer, committerNonce + 1n);

  const steps = report.steps.map((checked, i): PlanStep => {
    const step = suite.steps[i] as SuiteStep;
    const sender = checked.from.address;
    const nonce = next.get(sender) ?? 0n;
    // A rejected request is never included, so it uses no nonce.
    if (checked.outcome !== 'rejected') next.set(sender, nonce + 1n);
    const { quota } = step.expect;
    const claim = step.willPay;
    let sent: Pick<PlanStep, 'to' | 'value' | 'data' | 'payerData' | 'willPay'> = {
      to: step.to,
      value: `${step.value}`,
      data: step.data,
      payerData: step.payerData,
    };
    if (claim && checked.willPay) {
      const { context, returns } = checked.willPay;
      // A claim about the sender itself carries the nonce this transaction will have.
      const claimed = context.sender === sender ? { ...context, nonce } : context;
      sent = {
        to: suite.sponsor.address,
        value: '0',
        data: willPayCalldata(claimed),
        payerData: '0x',
        willPay: {
          sender: context.sender,
          expectReturns: claim.returns,
          predictedReturns: returns,
          expectEvents: claim.events,
        },
      };
    }
    return {
      index: i + 1,
      name: step.name,
      from: step.from,
      sender,
      ...sent,
      gas: `${step.gas}`,
      maxFeePerGas: `${checked.gas.maxFeePerGas}`,
      maxPriorityFeePerGas: `${checked.gas.maxPriorityFeePerGas}`,
      nonce: `${nonce}`,
      ...(step.together ? { together: true as const } : {}),
      ...(step.held ? { held: true as const } : {}),
      expect: {
        outcome: step.expect.outcome,
        payer: step.expect.payer,
        quota:
          quota === null
            ? null
            : `${quota === 'unchanged' ? 0n : quota === 'reserved' ? -checked.gas.reservation : quota}`,
        ...(step.expect.moves
          ? {
              moves: Object.fromEntries(
                Object.entries(step.expect.moves).map(([name, wei]) => [name, `${wei}`]),
              ),
            }
          : {}),
      },
      prediction: {
        outcome: checked.outcome,
        payer: checked.payer,
        method: checked.method,
        quotaChange:
          checked.quota === null || checked.quota === 'unreadable'
            ? null
            : `${checked.quota.change}`,
      },
    };
  });

  return {
    schemaVersion: 1,
    kind: 'wontpay-plan',
    ...(suite.guard ? { guard: true as const } : {}),
    name: suite.name,
    source: suite.source,
    chainId: `${suite.chainId}`,
    sponsor: suite.sponsor.address,
    usesNonce: suite.sponsor.usesNonce,
    quota: suite.quota,
    ...(suite.watch.length === 0 ? {} : { watch: suite.watch }),
    waterLevel: suite.waterLevel
      ? {
          maxTxPerBlock: `${suite.waterLevel.maxTxPerBlock}`,
          maxTxGas: `${suite.waterLevel.maxTxGas}`,
        }
      : null,
    accounts: suite.accounts,
    committer,
    committerNonce: `${committerNonce}`,
    predictedAtBlock: `${report.block.number}`,
    steps,
  };
}

/** The scenario a plan came from, with every value fixed. */
export function suiteOf(plan: Plan): Suite {
  return {
    source: plan.source,
    name: plan.name,
    chainId: BigInt(plan.chainId),
    sponsor: { address: plan.sponsor, usesNonce: plan.usesNonce },
    policy: null,
    order: 'sequential',
    ...(plan.guard ? { guard: true } : {}),
    waterLevel: plan.waterLevel
      ? {
          maxTxPerBlock: BigInt(plan.waterLevel.maxTxPerBlock),
          maxTxGas: BigInt(plan.waterLevel.maxTxGas),
        }
      : null,
    quota: plan.quota,
    watch: plan.watch ?? [],
    accounts: plan.accounts,
    steps: plan.steps.map((step) => stepOf(plan, step)),
  };
}

export function stepOf(plan: Plan, step: PlanStep): SuiteStep {
  const fixed: SuiteStep = {
    name: step.name,
    line: 0,
    from: step.from,
    to: step.to,
    value: BigInt(step.value),
    data: step.data,
    payerData: step.payerData,
    gas: BigInt(step.gas),
    maxFeePerGas: BigInt(step.maxFeePerGas),
    maxPriorityFeePerGas: BigInt(step.maxPriorityFeePerGas),
    willPay: null,
    ...(step.together ? { together: true } : {}),
    ...(step.held ? { held: true } : {}),
    expect: {
      outcome: step.expect.outcome,
      payer: step.expect.payer,
      quota: null,
      ...(step.expect.moves
        ? {
            moves: Object.fromEntries(
              Object.entries(step.expect.moves).map(([name, wei]) => [name, BigInt(wei)]),
            ),
          }
        : {}),
    },
  };
  if (!step.willPay) return fixed;

  // The claim is read back from the committed calldata, which is what will be signed.
  const [context] = decodeFunctionData({ abi: sponsorAbi, data: step.data }).args;
  const call = context.calls[0] ?? { to: step.to, value: 0n, data: '0x' as const };
  const name = Object.entries(plan.accounts).find(([, a]) => a === step.willPay?.sender)?.[0];
  return {
    ...fixed,
    to: call.to,
    value: call.value,
    data: call.data,
    payerData: context.payerData,
    willPay: {
      sender: name ?? step.from,
      to: call.to,
      value: call.value,
      data: call.data,
      payerData: context.payerData,
      gas: context.gasLimit,
      maxFeePerGas: context.maxFeePerGas,
      maxPriorityFeePerGas: context.maxPriorityFeePerGas,
      nonce: context.nonce,
      chainId: context.chainId,
      calls: [...context.calls],
      returns: step.willPay.expectReturns,
      events: step.willPay.expectEvents,
    },
  };
}

export interface StepCost {
  /** What the sender is likely to pay if the prediction holds. */
  expected: bigint;
  /** The most the sender could pay, whatever happens. */
  senderWorst: bigint;
  /** The most the sponsor vault could pay. */
  sponsorWorst: bigint;
}

/** `likelyGas`: an estimate of the gas a sender pays for, in a refusal or a direct call. */
export function stepCost(step: PlanStep, likelyGas: bigint | null): StepCost {
  // A step the guard is expected to hold is never signed: it costs nobody anything.
  if (step.held) return { expected: 0n, senderWorst: 0n, sponsorWorst: 0n };
  const gas = BigInt(step.gas);
  const price = BigInt(step.maxFeePerGas);
  const value = step.to === step.sender ? 0n : BigInt(step.value);
  const { outcome } = step.prediction;
  // An estimate can run above the limit the step is signed with, which is all it can use.
  const likely = likelyGas === null || likelyGas > gas ? gas : likelyGas;
  if (step.willPay) {
    const expected = outcome === 'rejected' ? 0n : likely * price;
    return { expected, senderWorst: gas * price, sponsorWorst: 0n };
  }
  const expected = outcome === 'refused' ? likely * price : outcome === 'success' ? value : 0n;
  return { expected, senderWorst: gas * price + value, sponsorWorst: gas * price };
}
