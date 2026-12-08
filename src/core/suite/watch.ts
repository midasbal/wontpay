/**
 * `watch`: accounts whose quota must not move on a step that is not theirs. Holds the rule for when
 * that is asserted, and the batch that lets the sequence driver read several quotas as one view.
 */
import { type Address, decodeFunctionResult, encodeFunctionData, type Hex, parseAbi } from 'viem';
import { ATLANTIC } from '../chain.ts';
import { decodeQuota, quotaCalldata } from './quota.ts';
import type { QuotaView } from './types.ts';

const multicallAbi = parseAbi([
  'struct Call3 { address target; bool allowFailure; bytes callData; }',
  'struct Answer { bool success; bytes returnData; }',
  'function aggregate3(Call3[] calls) payable returns (Answer[])',
]);

export interface Parties {
  /** Who sends the transaction. */
  requester: Address;
  /** Whose request it is about: the requester, except in a direct call claiming another's. */
  claimed: Address;
  /** The step says what happens to the claimed account's quota (`expect.quota`). */
  quotaStated: boolean;
}

/**
 * The requester may spend its own quota. The claimed account is judged by `expect.quota`; where a
 * step says nothing about it, the watch applies, so that a watched account is never left unguarded.
 */
export function mustHold(account: Address, step: Parties): boolean {
  if (account === step.requester) return false;
  return account !== step.claimed || !step.quotaStated;
}

/** One call to Multicall3 that reads the quota of each account. */
export function quotaBatch(
  view: QuotaView,
  accounts: readonly Address[],
): { target: Address; data: Hex } {
  const calls = accounts.map((account) => ({
    target: view.target,
    allowFailure: true,
    callData: quotaCalldata(view, account),
  }));
  return {
    target: ATLANTIC.multicall3,
    data: encodeFunctionData({ abi: multicallAbi, functionName: 'aggregate3', args: [calls] }),
  };
}

/** The quotas in a batch's answer; null for each that could not be read. */
export function decodeBatch(view: QuotaView, data: Hex, count: number): (bigint | null)[] {
  const unreadable = Array.from({ length: count }, () => null);
  if (data === '0x') return unreadable;
  try {
    const answers = decodeFunctionResult({
      abi: multicallAbi,
      functionName: 'aggregate3',
      data,
    });
    if (answers.length !== count) return unreadable;
    return answers.map((a) => (a.success ? decodeQuota(view, a.returnData) : null));
  } catch {
    return unreadable;
  }
}
