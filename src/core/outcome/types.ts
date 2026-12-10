import type { Address, Hex } from 'viem';

/**
 * `refused`: included after willPay said no. `rejected`: never included. `call-out-of-gas`: willPay
 * approved and the call ran out of gas, so the transaction is included with status 0, the sponsor
 * is charged and the quota is used. It is `app-revert`'s sibling: the call failed because of the gas
 * limit and not because of the app, and on chain it shows as status 0 with all of the limit used.
 */
export type Outcome =
  | 'success'
  | 'app-revert'
  | 'call-out-of-gas'
  | 'refused'
  | 'rejected'
  | 'undetermined';

export type Payer = 'sponsor' | 'sender' | 'nobody' | 'undetermined';

/** One transaction of a block, joined with its receipt. */
export interface BlockTx {
  hash: Hex;
  index: number;
  type: string;
  from: Address;
  to: Address | null;
  value: bigint;
  status: 0 | 1;
  gasUsed: bigint;
  price: bigint;
  logCount: number;
  /** The payer named in a 0x53 transaction, else null. */
  payer: Address | null;
}

export const feeOf = (tx: BlockTx): bigint => tx.gasUsed * tx.price;

/** Success, or logs kept after a revert, both mean authorization passed. */
export const wasAuthorized = (tx: BlockTx): boolean => tx.status === 1 || tx.logCount > 0;
