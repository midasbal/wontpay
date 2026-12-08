import type { Hex } from 'viem';
import type { RpcResponse } from './transport.ts';

/** What an `eth_call` answered. An unrecognised error is never read as a revert. */
export type CallResult =
  | { kind: 'ok'; data: Hex }
  | { kind: 'revert' }
  | { kind: 'rejected'; reason: string }
  | { kind: 'unknown'; message: string };

export function readCall(response: RpcResponse): CallResult {
  if ('result' in response) {
    const data = response.result;
    if (typeof data === 'string' && data.startsWith('0x')) return { kind: 'ok', data: data as Hex };
    return { kind: 'unknown', message: 'eth_call returned a non-hex result' };
  }
  const { code, message } = response.error;
  if (code === 3) return { kind: 'revert' };
  if (code === -32600 && /errcode: 165\b/.test(message)) {
    return {
      kind: 'rejected',
      reason: 'gas price above the sponsor vault maximum, or the payer has no funded vault',
    };
  }
  if (code === -32600 && /errcode: 164\b/.test(message)) {
    return { kind: 'rejected', reason: 'the sponsor vault is below the water level' };
  }
  if (code === -32600 && /errcode: 166\b/.test(message)) {
    return { kind: 'rejected', reason: 'the sponsor vault has a pending withdrawal' };
  }
  if (code === -32029) return { kind: 'rejected', reason: 'the sender cannot cover the value' };
  return { kind: 'unknown', message: `${message} (code ${code})` };
}
