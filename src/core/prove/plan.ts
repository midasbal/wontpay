/** Turns a passed `check` into the plan that is committed, and says what sending it can cost. */
import type { Address } from 'viem';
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
    return {
      index: i + 1,
      name: step.name,
      from: step.from,
      sender,
      to: step.to,
      value: `${step.value}`,
      data: step.data,
      payerData: step.payerData,
      gas: `${step.gas}`,
      maxFeePerGas: `${checked.gas.maxFeePerGas}`,
      maxPriorityFeePerGas: `${checked.gas.maxPriorityFeePerGas}`,
      nonce: `${nonce}`,
      expect: {
        outcome: step.expect.outcome,
        payer: step.expect.payer,
        quota:
          quota === null
            ? null
            : `${quota === 'unchanged' ? 0n : quota === 'reserved' ? -checked.gas.reservation : quota}`,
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
    name: suite.name,
    source: suite.source,
    chainId: `${suite.chainId}`,
    sponsor: suite.sponsor.address,
    usesNonce: suite.sponsor.usesNonce,
    quota: suite.quota,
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
    waterLevel: plan.waterLevel
      ? {
          maxTxPerBlock: BigInt(plan.waterLevel.maxTxPerBlock),
          maxTxGas: BigInt(plan.waterLevel.maxTxGas),
        }
      : null,
    quota: plan.quota,
    accounts: plan.accounts,
    steps: plan.steps.map(stepOf),
  };
}

export function stepOf(step: PlanStep): SuiteStep {
  return {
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
    expect: { outcome: step.expect.outcome, payer: step.expect.payer, quota: null },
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

export function stepCost(step: PlanStep, refusedGas: bigint | null): StepCost {
  const gas = BigInt(step.gas);
  const price = BigInt(step.maxFeePerGas);
  const value = step.to === step.sender ? 0n : BigInt(step.value);
  const { outcome } = step.prediction;
  const expected =
    outcome === 'refused' ? (refusedGas ?? gas) * price : outcome === 'success' ? value : 0n;
  return { expected, senderWorst: gas * price + value, sponsorWorst: gas * price };
}
