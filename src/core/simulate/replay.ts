/**
 * What a simulation would have said just before the transaction's block. This is context for the
 * verdict, never the verdict itself.
 */
import { type Address, numberToHex } from 'viem';
import type { Outcome } from '../outcome/types.ts';
import { type CallResult, readCall } from '../rpc/call.ts';
import type { Rpc } from '../rpc/rpc.ts';
import type { SponsoredTx } from '../tx/sponsored.ts';

export interface ReplayLine {
  method: 'sponsored-max-fee' | 'sponsored-gas-price' | 'body-only';
  outcome: Outcome;
  detail: string;
}

export interface Replay {
  atBlock: bigint;
  maxFee: ReplayLine;
  gasPrice: ReplayLine;
  bodyOnly: ReplayLine;
  caveats: string[];
}

export interface ReplayInput {
  tx: SponsoredTx;
  sender: Address;
  blockNumber: bigint;
  index: number;
  effectiveGasPrice: bigint;
}

function sponsored(method: ReplayLine['method'], got: CallResult, body: CallResult): ReplayLine {
  switch (got.kind) {
    case 'ok':
      return { method, outcome: 'success', detail: 'approved, and the call succeeds' };
    case 'revert':
      return body.kind === 'ok'
        ? { method, outcome: 'refused', detail: 'reverts, while the call alone succeeds' }
        : {
            method,
            outcome: 'undetermined',
            detail: 'reverts, but so does the call alone: refusal and app revert look the same',
          };
    case 'rejected':
      return { method, outcome: 'rejected', detail: got.reason };
    case 'unknown':
      return { method, outcome: 'undetermined', detail: got.message };
  }
}

function bodyLine(body: CallResult): ReplayLine {
  const method = 'body-only';
  switch (body.kind) {
    case 'ok':
      return { method, outcome: 'success', detail: 'the call on its own, without a sponsor' };
    case 'revert':
      return { method, outcome: 'app-revert', detail: 'the call on its own, without a sponsor' };
    case 'rejected':
      return { method, outcome: 'rejected', detail: body.reason };
    case 'unknown':
      return { method, outcome: 'undetermined', detail: body.message };
  }
}

export async function replay(rpc: Rpc, input: ReplayInput): Promise<Replay> {
  const { tx, sender, index, effectiveGasPrice } = input;
  const atBlock = input.blockNumber - 1n;
  const at = numberToHex(atBlock);
  const body = {
    from: sender,
    ...(tx.to ? { to: tx.to } : {}),
    data: tx.data,
    value: numberToHex(tx.value),
    gas: numberToHex(tx.gas),
    ...(tx.accessList.length ? { accessList: tx.accessList } : {}),
  };
  const withPayer = {
    ...body,
    payer: tx.payer,
    type: '0x53',
    ...(tx.payerData === '0x' ? {} : { payerData: tx.payerData }),
  };
  const call = async (object: unknown) => readCall(await rpc.request('eth_call', [object, at]));

  const bodyOnly = await call(body);
  const maxFee = await call({
    ...withPayer,
    maxFeePerGas: numberToHex(tx.maxFeePerGas),
    maxPriorityFeePerGas: numberToHex(tx.maxPriorityFeePerGas),
  });
  const gasPrice = await call({ ...withPayer, gasPrice: numberToHex(effectiveGasPrice) });

  const caveats = [
    `Replay is a simulation: willPay sees nonce 0 and the number and time of block ${atBlock}.`,
  ];
  if (index > 0) {
    caveats.push(
      `Replay is inexact: ${index} transaction(s) ran earlier in the block and are not applied.`,
    );
  }
  if (tx.to === null) {
    caveats.push(
      'Replay of a contract creation is unreliable: this node does not run it in eth_call.',
    );
  }
  if (tx.maxFeePerGas > effectiveGasPrice) {
    caveats.push(
      'In the gasPrice form willPay sees a lower maxFeePerGas than the transaction carried.',
    );
  }
  return {
    atBlock,
    maxFee: sponsored('sponsored-max-fee', maxFee, bodyOnly),
    gasPrice: sponsored('sponsored-gas-price', gasPrice, bodyOnly),
    bodyOnly: bodyLine(bodyOnly),
    caveats,
  };
}
