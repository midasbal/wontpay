/** Reads a quota through the view a scenario declares. Anything unexpected is "unreadable". */
import { type Address, encodeFunctionData, type Hex, parseAbiItem } from 'viem';
import { readCall } from '../rpc/call.ts';
import type { Rpc } from '../rpc/rpc.ts';
import type { QuotaView } from './types.ts';

/**
 * A view written as "name(address) returns (uint256 remaining, ...)". `shape`: it is not that.
 * `field`: it returns nothing of the name asked for.
 */
export function quotaView(
  view: string,
  field: string | undefined,
  target: Address,
): QuotaView | 'shape' | 'field' {
  const match = /^(\w+)\(address(?: \w+)?\) returns \(([^()]+)\)$/.exec(view.trim());
  if (!match) return 'shape';
  const outputs = String(match[2])
    .split(',')
    .map((part) => part.trim().split(/\s+/));
  if (!outputs.every(([type]) => /^uint(\d+)?$/.test(String(type)))) return 'shape';
  const index = field === undefined ? 0 : outputs.findIndex(([, name]) => name === field);
  if (index < 0) return 'field';
  try {
    const item = parseAbiItem(`function ${view.replace(' returns', ' view returns')}`);
    return {
      target,
      abi: [item],
      functionName: String(match[1]),
      field: index,
      words: outputs.length,
    };
  } catch {
    return 'shape';
  }
}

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

/**
 * Getters tried when a scenario declares no quota view, in this order, one request each: the
 * organizers' ChallengeSponsor and the starter kit's Track 1 template (`remainingBudgetWei`), then
 * FaucetSponsor (`allowanceOf`).
 */
export const KNOWN_VIEWS: readonly { view: string; field?: string }[] = [
  { view: 'remainingBudgetWei(address) returns (uint256 remaining)' },
  { view: 'allowanceOf(address) returns (uint256 remaining, uint256 period)', field: 'remaining' },
];

/** The first known getter the sponsor answers for `account`, or null (then nothing is read). */
export async function findQuotaView(
  rpc: Rpc,
  sponsor: Address,
  account: Address,
  at: Hex,
): Promise<QuotaView | null> {
  for (const { view, field } of KNOWN_VIEWS) {
    const found = quotaView(view, field, sponsor);
    if (found === 'shape' || found === 'field') continue;
    if ((await readQuota(rpc, found, account, at)) !== null) return found;
  }
  return null;
}
