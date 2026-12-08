/** Lays the copied policy over the borrowed address in every simulation that follows. */
import type { Address, Hex } from 'viem';
import { createRpc, type Rpc } from '../rpc/rpc.ts';

export interface Overlay {
  address: Address;
  code: Hex;
  /** Replaces all storage: the borrowed sponsor's own is not visible. */
  state: Record<Hex, Hex>;
}

const SIMULATIONS = new Set(['eth_call', 'eth_estimateGas']);

export function overlayRpc(rpc: Rpc, overlay: Overlay): Rpc {
  const { address, code, state } = overlay;
  return createRpc({
    // The wrapped Rpc already paces and retries.
    budget: { requests: Number.MAX_SAFE_INTEGER, windowMs: 1 },
    retries: 0,
    transport: {
      host: rpc.host,
      send(method, params) {
        if (!SIMULATIONS.has(method)) return rpc.request(method, params);
        const [call, block, overrides] = params as [unknown, unknown, object | undefined];
        // A contract just deployed holds nothing.
        const laid = { ...overrides, [address]: { code, state, balance: '0x0' } };
        return rpc.request(method, [call, block, laid]);
      },
    },
  });
}
