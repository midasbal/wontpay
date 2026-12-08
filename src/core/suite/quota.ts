/** Reads a quota through the view a scenario declares. Anything unexpected is "unreadable". */
import { type Address, encodeFunctionData, type Hex } from 'viem';
import { readCall } from '../rpc/call.ts';
import type { Rpc } from '../rpc/rpc.ts';
import type { QuotaView } from './types.ts';

export const quotaCalldata = (view: QuotaView, account: Address): Hex =>
  encodeFunctionData({ abi: view.abi, functionName: view.functionName, args: [account] });

/** The remaining quota in a return value, or null when it is not what the view declares. */
export function decodeQuota(view: QuotaView, data: Hex): bigint | null {
  if (data.length !== 2 + 64 * view.words) return null;
  return BigInt(`0x${data.slice(2 + 64 * view.field, 66 + 64 * view.field)}`);
}

export async function readQuota(
  rpc: Rpc,
  view: QuotaView,
  account: Address,
  at: Hex,
): Promise<bigint | null> {
  const call = { to: view.target, data: quotaCalldata(view, account) };
  const got = readCall(await rpc.request('eth_call', [call, at]));
  return got.kind === 'ok' ? decodeQuota(view, got.data) : null;
}
