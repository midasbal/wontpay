import type { Hex } from 'viem';
import type { RpcResponse } from './transport.ts';

/**
 * The node judges these on the vault as it is now, whatever block the call names (observed
 * 2026-12-08: past blocks whose own state would give another answer). At a past block they say
 * nothing about that block.
 */
export type Funding = 'water-level' | 'max-gas-price' | 'withdrawal';

/** What an `eth_call` answered. An unrecognised error is never read as a revert. */
export type CallResult =
  | { kind: 'ok'; data: Hex }
  /**
   * `data`: what the node returned with the revert, when it returned any. The sponsor's own gas
   * failure comes back empty (`0x`); a revert inside the app carries the app's error.
   */
  | { kind: 'revert'; data?: Hex }
  /** `funding`: one of the node's checks of the sponsor's vault, by what it checks. */
  | { kind: 'rejected'; reason: string; funding?: Funding }
  | { kind: 'unknown'; message: string };

/** The node's own answer when the execution runs out of gas (code -32015). */
export const ranOutOfGas = (result: CallResult): boolean =>
  result.kind === 'unknown' && /\(code -32015\)$/.test(result.message);

export function readCall(response: RpcResponse): CallResult {
  if ('result' in response) {
    const data = response.result;
    if (typeof data === 'string' && data.startsWith('0x')) return { kind: 'ok', data: data as Hex };
    return { kind: 'unknown', message: 'eth_call returned a non-hex result' };
  }
  const { code, message, data } = response.error;
  if (code === 3) {
    return typeof data === 'string' && /^0x[0-9a-fA-F]*$/.test(data)
      ? { kind: 'revert', data: data as Hex }
      : { kind: 'revert' };
  }
  if (code === -32600 && /errcode: 165\b/.test(message)) {
    return {
      kind: 'rejected',
      reason: 'gas price above the sponsor vault maximum, or the payer has no funded vault',
      funding: 'max-gas-price',
    };
  }
  if (code === -32600 && /errcode: 164\b/.test(message)) {
    const reason = 'the sponsor vault is below the water level';
    return { kind: 'rejected', reason, funding: 'water-level' };
  }
  if (code === -32600 && /errcode: 166\b/.test(message)) {
    const reason = 'the sponsor vault has a pending withdrawal';
    return { kind: 'rejected', reason, funding: 'withdrawal' };
  }
  if (code === -32029) return { kind: 'rejected', reason: 'the sender cannot cover the value' };
  return { kind: 'unknown', message: `${message} (code ${code})` };
}
