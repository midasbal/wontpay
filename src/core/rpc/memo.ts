/**
 * Remembers answers that cannot change: reads pinned to a block number, and the chain id. A plan
 * and its snapshot read the same state, and the public endpoint counts every request.
 */
import { createRpc, type Rpc } from './rpc.ts';
import type { RpcResponse } from './transport.ts';

const PINNED = new Set([
  'eth_call',
  'eth_createAccessList',
  'eth_getBalance',
  'eth_getBlockByNumber',
  'eth_getBlockReceipts',
  'eth_getCode',
  'eth_getProof',
  'eth_getStorageAt',
  'eth_getTransactionCount',
]);

const isBlockNumber = (v: unknown) => typeof v === 'string' && /^0x[0-9a-f]{1,16}$/.test(v);

export function memoRpc(rpc: Rpc): Rpc {
  const known = new Map<string, RpcResponse>();
  const memo = createRpc({
    // The wrapped Rpc already paces and retries.
    budget: { requests: Number.MAX_SAFE_INTEGER, windowMs: 1 },
    retries: 0,
    transport: {
      host: rpc.host,
      async send(method, params) {
        const keep = method === 'eth_chainId' || (PINNED.has(method) && params.some(isBlockNumber));
        const key = JSON.stringify([method, params]);
        const cached = known.get(key);
        if (cached) return cached;
        const response = await rpc.request(method, params);
        if (keep && 'result' in response) known.set(key, response);
        return response;
      },
    },
  });
  return memo;
}
