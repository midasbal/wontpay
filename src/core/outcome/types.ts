import type { Address, Hex } from 'viem';

/** `refused`: included after willPay said no. `rejected`: never included. */
export type Outcome = 'success' | 'app-revert' | 'refused' | 'rejected' | 'undetermined';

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
