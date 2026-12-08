/**
 * What a simulation would have said just before the transaction's block. This is context for the
 * verdict, never the verdict itself.
 */
import { type Address, numberToHex } from 'viem';
import { contextFromTransaction } from '../context/payment-context.ts';
import type { Outcome } from '../outcome/types.ts';
import type { CallResult } from '../rpc/call.ts';
import type { Rpc } from '../rpc/rpc.ts';
import type { SponsoredTx } from '../tx/sponsored.ts';
import { callBody, callGasPrice, callMaxFee, directWillPay, type SimRequest } from './calls.ts';
import { judge } from './judge.ts';

export interface ReplayLine {
  method: 'sponsored-max-fee' | 'sponsored-gas-price' | 'direct-will-pay' | 'body-only';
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
  /** Sender balance at the block before. */
  senderBalance: bigint;
}

export function bodyLine(body: CallResult): ReplayLine {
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
  const request: SimRequest = {
    from: sender,
    to: tx.to,
    data: tx.data,
    value: tx.value,
    gas: tx.gas,
    payer: tx.payer,
    payerData: tx.payerData,
    accessList: tx.accessList,
  };

  const body = await callBody(rpc, request, at);
  const maxFee = await callMaxFee(rpc, request, tx, at);
  const gasPrice = await callGasPrice(rpc, request, effectiveGasPrice, at);
  // The transaction was included, so the funding checks passed then. One that fails here is about
  // the vault as it is now, and willPay has to be asked for itself.
  const aboutNow = (r: CallResult) => r.kind === 'rejected' && r.funding !== undefined;
  const stale = [gasPrice, maxFee].find(aboutNow);
  // Otherwise the sponsor's own answer is needed only when both revert, to tell the two apart.
  const direct =
    stale !== undefined || (gasPrice.kind === 'revert' && body.kind === 'revert')
      ? await directWillPay(
          rpc,
          {
            context: contextFromTransaction(tx, sender),
            payer: tx.payer,
            gasPrice: effectiveGasPrice,
            senderBalance: input.senderBalance,
          },
          at,
        )
      : null;

  const line = (method: ReplayLine['method'], got: CallResult, asked: typeof direct) => {
    if (aboutNow(got) && asked === null) {
      const detail = "not simulated: the node judges the sponsor's funds as they are now";
      return { method, outcome: 'undetermined' as const, detail };
    }
    const judged = judge({
      sponsored: aboutNow(got) ? { kind: 'unknown', message: 'not simulated' } : got,
      body,
      direct: asked,
      directDecides: aboutNow(got),
    });
    return {
      method: judged.by === 'direct' ? ('direct-will-pay' as const) : method,
      outcome: judged.outcome,
      detail: judged.detail,
    };
  };

  const caveats = [
    `Replay is a simulation: willPay sees nonce 0 and the number and time of block ${atBlock}.`,
  ];
  if (stale?.kind === 'rejected') {
    caveats.push(
      `The node would not replay the sponsored request: "${stale.reason}". It judges funds on the vault as it is now, not at block ${atBlock}; the transaction was included, so they passed then.`,
    );
  }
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
    maxFee: line('sponsored-max-fee', maxFee, null),
    gasPrice: line('sponsored-gas-price', gasPrice, direct),
    bodyOnly: bodyLine(body),
    caveats,
  };
}
