/**
 * What the chain shows about one planned step. `prove` records it and `verify` derives it again
 * with this same code.
 */
import { type Hex, numberToHex } from 'viem';
import { attribute, loadSponsored } from '../outcome/attribute.ts';
import { address, quantity } from '../rpc/parse.ts';
import type { Rpc } from '../rpc/rpc.ts';
import { checkHistory } from '../rpc/self-test.ts';
import { readQuota } from '../suite/quota.ts';
import type { Observation, Plan, PlanStep } from './types.ts';

async function quotaAt(rpc: Rpc, plan: Plan, step: PlanStep, before: bigint, after: bigint) {
  if (!plan.quota) return null;
  const was = await readQuota(rpc, plan.quota, step.sender, numberToHex(before));
  const is = await readQuota(rpc, plan.quota, step.sender, numberToHex(after));
  return was === null || is === null
    ? ('unreadable' as const)
    : { before: `${was}`, after: `${is}` };
}

export async function observeIncluded(
  rpc: Rpc,
  plan: Plan,
  step: PlanStep,
  hash: Hex,
): Promise<Observation> {
  const loaded = await loadSponsored(rpc, hash);
  const { number, receipt, subject } = loaded;
  const history = await checkHistory(rpc, {
    account: subject.from,
    blockNumber: number - 1n,
    nonce: loaded.tx.nonce - BigInt(loaded.earlierBySender),
  });
  const { balance, vault, vaultCheck, verdict } = await attribute(rpc, loaded, history.passed);
  return {
    included: true,
    outcome: verdict.outcome,
    paidBy: verdict.paidBy,
    decidedBy: verdict.method,
    blocks: { before: `${number - 1n}`, after: `${number}` },
    receipt: {
      blockNumber: `${number}`,
      blockHash: receipt.blockHash as Hex,
      transactionIndex: subject.index,
      status: subject.status,
      gasUsed: `${subject.gasUsed}`,
      effectiveGasPrice: `${subject.price}`,
      payer: address(receipt.payer, 'receipt payer'),
      logs: subject.logCount,
    },
    senderBalance: balance ? { before: `${balance.before}`, after: `${balance.after}` } : null,
    vault:
      vault && vaultCheck
        ? { before: `${vault.before}`, after: `${vault.after}`, reconciliation: vaultCheck.status }
        : null,
    quota: await quotaAt(rpc, plan, step, number - 1n, number),
  };
}

/**
 * A transaction the node did not include. Nobody paid if the sender's nonce was never used and its
 * balance did not move between the two blocks.
 */
export async function observeAbsent(
  rpc: Rpc,
  plan: Plan,
  step: PlanStep,
  hash: Hex,
  blocks: { before: bigint; after: bigint },
): Promise<Observation> {
  const found = await rpc.result('eth_getTransactionByHash', [hash]);
  const nonce = quantity(
    await rpc.result('eth_getTransactionCount', [step.sender, numberToHex(blocks.after)]),
    'nonce',
  );
  const balanceAt = async (block: bigint) =>
    quantity(await rpc.result('eth_getBalance', [step.sender, numberToHex(block)]), 'balance');
  const before = await balanceAt(blocks.before);
  const after = await balanceAt(blocks.after);
  const rejected = found === null && nonce === BigInt(step.nonce) && before === after;
  return {
    included: false,
    outcome: rejected ? 'rejected' : 'undetermined',
    paidBy: rejected ? 'nobody' : 'undetermined',
    decidedBy: 'not-included',
    blocks: { before: `${blocks.before}`, after: `${blocks.after}` },
    receipt: null,
    senderBalance: { before: `${before}`, after: `${after}` },
    vault: null,
    quota: await quotaAt(rpc, plan, step, blocks.before, blocks.after),
  };
}

/** Where the chain disagrees with the committed prediction. */
export function missed(step: PlanStep, observed: Observation): string[] {
  const { prediction } = step;
  const out: string[] = [];
  const compare = (what: string, predicted: string, got: string) => {
    if (predicted !== got) out.push(`${what}: predicted ${predicted}, on chain ${got}`);
  };
  compare('outcome', prediction.outcome, observed.outcome);
  compare('payer', prediction.payer, observed.paidBy);
  if (prediction.quotaChange !== null) {
    const { quota } = observed;
    compare(
      'quota change in wei',
      prediction.quotaChange,
      quota === null || quota === 'unreadable'
        ? 'unreadable'
        : `${BigInt(quota.after) - BigInt(quota.before)}`,
    );
  }
  return out;
}
