/**
 * The read-only requests a simulation is made of. The order of keys in each call object is kept
 * stable because recorded fixtures are matched exactly.
 */
import { type Address, type Hex, numberToHex } from 'viem';
import { type PaymentContext, willPayCalldata } from '../context/payment-context.ts';
import { type CallResult, readCall } from '../rpc/call.ts';
import type { Rpc } from '../rpc/rpc.ts';

/** The node never gives `willPay` more gas than this. */
export const MAX_AUTHORIZATION_GAS = 20_000_000n;

export interface SimRequest {
  from: Address;
  to: Address | null;
  data: Hex;
  value: bigint;
  gas: bigint;
  payer: Address;
  payerData: Hex;
  accessList?: readonly { address: Address; storageKeys: readonly Hex[] }[];
}

function bodyObject(r: SimRequest) {
  return {
    from: r.from,
    ...(r.to ? { to: r.to } : {}),
    data: r.data,
    value: numberToHex(r.value),
    gas: numberToHex(r.gas),
    ...(r.accessList?.length ? { accessList: r.accessList } : {}),
  };
}

function sponsoredObject(r: SimRequest) {
  return {
    ...bodyObject(r),
    payer: r.payer,
    type: '0x53',
    ...(r.payerData === '0x' ? {} : { payerData: r.payerData }),
  };
}

const call = async (rpc: Rpc, params: readonly unknown[]): Promise<CallResult> =>
  readCall(await rpc.request('eth_call', params));

/** The call on its own, with no sponsor. */
export const callBody = (rpc: Rpc, r: SimRequest, at: Hex) => call(rpc, [bodyObject(r), at]);

export const callMaxFee = (
  rpc: Rpc,
  r: SimRequest,
  fees: { maxFeePerGas: bigint; maxPriorityFeePerGas: bigint },
  at: Hex,
) =>
  call(rpc, [
    {
      ...sponsoredObject(r),
      maxFeePerGas: numberToHex(fees.maxFeePerGas),
      maxPriorityFeePerGas: numberToHex(fees.maxPriorityFeePerGas),
    },
    at,
  ]);

export const callGasPrice = (rpc: Rpc, r: SimRequest, gasPrice: bigint, at: Hex) =>
  call(rpc, [{ ...sponsoredObject(r), gasPrice: numberToHex(gasPrice) }, at]);

/** Sponsored gas estimate in the `gasPrice` form, or null when the request does not run. */
export async function estimateSponsoredGas(
  rpc: Rpc,
  r: SimRequest,
  gasPrice: bigint,
  at: Hex,
): Promise<bigint | null> {
  const params = [{ ...sponsoredObject(r), gasPrice: numberToHex(gasPrice) }, at];
  const response = await rpc.request('eth_estimateGas', params);
  return 'result' in response && typeof response.result === 'string'
    ? BigInt(response.result)
    : null;
}

export type Authorization = 'approved' | 'refused' | 'unknown';

export interface DirectInput {
  context: PaymentContext;
  payer: Address;
  /** `tx.gasprice` of the real send. With it set the node also reports the real base fee. */
  gasPrice: bigint;
  senderBalance: bigint;
}

/** Asks `willPay` itself, from the sender, with the exact context a real send would carry. */
export async function directWillPay(rpc: Rpc, input: DirectInput, at: Hex): Promise<Authorization> {
  const { context, payer, gasPrice, senderBalance } = input;
  const gas = context.gasLimit < MAX_AUTHORIZATION_GAS ? context.gasLimit : MAX_AUTHORIZATION_GAS;
  // The node takes gas x price from the caller first; adding it keeps the real balance visible.
  const balance = numberToHex(senderBalance + gas * gasPrice);
  const got = await call(rpc, [
    {
      from: context.sender,
      to: payer,
      data: willPayCalldata(context),
      gas: numberToHex(gas),
      gasPrice: numberToHex(gasPrice),
    },
    at,
    { [context.sender]: { balance } },
  ]);
  if (got.kind === 'revert') return 'refused';
  if (got.kind !== 'ok') return 'unknown';
  // Only the canonical encoding of `true` authorizes.
  return got.data.length === 66 && BigInt(got.data) === 1n ? 'approved' : 'refused';
}
