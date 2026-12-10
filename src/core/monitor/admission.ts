/**
 * The admission probe: one `eth_call` of a sponsored request, at the head, and how the node's own
 * funding checks answered it. It is the only water-level signal there is, because the water level
 * itself cannot be read (the chain configuration has the transactions per block and no gas cap per
 * transaction). It says what the node answered for this request at this moment, nothing about the
 * next block, and nothing about whether `willPay` approves the request: that is `check`'s question.
 */
import { type Address, type Hex, numberToHex } from 'viem';
import { type CallResult, type Funding, ranOutOfGas, readCall } from '../rpc/call.ts';
import type { Rpc } from '../rpc/rpc.ts';

export interface ProbeRequest {
  sender: Address;
  to: Address;
  data: Hex;
  gas: bigint;
  maxFeePerGas: bigint;
  sponsor: Address;
}

export type Admission =
  | { status: 'admitted' }
  /** The node's own refusal of the vault: 164 water level, 165 price or no vault, 166 withdrawal. */
  | { status: 'refused'; code: 164 | 165 | 166; funding: Funding; reason: string }
  /** Anything else the node said. Not read as either. */
  | { status: 'unknown'; message: string };

const CODES: Record<Funding, 164 | 165 | 166> = {
  'water-level': 164,
  'max-gas-price': 165,
  withdrawal: 166,
};

/** The call's answer as an admission. A revert or a run out of gas happened after admission. */
export function admissionOf(result: CallResult): Admission {
  if (result.kind === 'ok' || result.kind === 'revert' || ranOutOfGas(result)) {
    return { status: 'admitted' };
  }
  if (result.kind === 'rejected' && result.funding !== undefined) {
    return {
      status: 'refused',
      code: CODES[result.funding],
      funding: result.funding,
      reason: result.reason,
    };
  }
  return {
    status: 'unknown',
    message:
      result.kind === 'unknown' ? result.message : result.kind === 'rejected' ? result.reason : '',
  };
}

/** One request. The body has the key order the recorded fixtures of the other commands use. */
export async function admissionProbe(rpc: Rpc, request: ProbeRequest): Promise<Admission> {
  const body = {
    from: request.sender,
    to: request.to,
    data: request.data,
    value: '0x0',
    gas: numberToHex(request.gas),
    payer: request.sponsor,
    type: '0x53',
    maxFeePerGas: numberToHex(request.maxFeePerGas),
    maxPriorityFeePerGas: '0x0',
  };
  return admissionOf(readCall(await rpc.request('eth_call', [body, 'latest'])));
}
