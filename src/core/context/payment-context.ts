import { type Address, encodeFunctionData, type Hex } from 'viem';
import type { SponsoredTx } from '../tx/sponsored.ts';

export interface Call {
  to: Address;
  value: bigint;
  data: Hex;
}

export interface PaymentContext {
  chainId: bigint;
  sender: Address;
  nonce: bigint;
  gasLimit: bigint;
  maxFeePerGas: bigint;
  maxPriorityFeePerGas: bigint;
  calls: readonly Call[];
  payerData: Hex;
}

/** Field order follows the specification. A different order keeps the selector but breaks decoding. */
export const sponsorAbi = [
  {
    type: 'function',
    name: 'willPay',
    stateMutability: 'nonpayable',
    inputs: [
      {
        name: 'ctx',
        type: 'tuple',
        components: [
          { name: 'chainId', type: 'uint256' },
          { name: 'sender', type: 'address' },
          { name: 'nonce', type: 'uint64' },
          { name: 'gasLimit', type: 'uint64' },
          { name: 'maxFeePerGas', type: 'uint256' },
          { name: 'maxPriorityFeePerGas', type: 'uint256' },
          {
            name: 'calls',
            type: 'tuple[]',
            components: [
              { name: 'to', type: 'address' },
              { name: 'value', type: 'uint256' },
              { name: 'data', type: 'bytes' },
            ],
          },
          { name: 'payerData', type: 'bytes' },
        ],
      },
    ],
    outputs: [{ name: 'willing', type: 'bool' }],
  },
] as const;

export function willPayCalldata(context: PaymentContext): Hex {
  return encodeFunctionData({ abi: sponsorAbi, functionName: 'willPay', args: [context] });
}

/** `calls` holds exactly one element; contract creation uses the zero address as destination. */
export function contextFromTransaction(tx: SponsoredTx, sender: Address): PaymentContext {
  return {
    chainId: tx.chainId,
    sender,
    nonce: tx.nonce,
    gasLimit: tx.gas,
    maxFeePerGas: tx.maxFeePerGas,
    maxPriorityFeePerGas: tx.maxPriorityFeePerGas,
    calls: [
      { to: tx.to ?? '0x0000000000000000000000000000000000000000', value: tx.value, data: tx.data },
    ],
    payerData: tx.payerData,
  };
}
