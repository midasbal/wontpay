/** Block-level check: a sponsor's vault is settled once per block for all its fees. */
import type { Address, Hex } from 'viem';
import { type BlockTx, feeOf, wasAuthorized } from './types.ts';

export interface VaultCheck {
  status: 'matches' | 'differs' | 'not-comparable';
  /** Vault balance before minus after. */
  debit: bigint;
  /** Fees this block's receipts charge to the sponsor. */
  expected: bigint | null;
  reason: string;
}

export interface VaultInput {
  payer: Address;
  before: bigint;
  after: bigint;
  block: readonly BlockTx[];
  subject: Hex;
  /** null when who paid the subject is undetermined. */
  subjectChargedToVault: boolean | null;
  /** Registry events naming this payer in the block: deposits, withdrawals, settings. */
  registryEvents: number;
}

export function checkVault(input: VaultInput): VaultCheck {
  const debit = input.before - input.after;
  const skip = (reason: string): VaultCheck => ({
    status: 'not-comparable',
    debit,
    expected: null,
    reason,
  });
  if (input.registryEvents > 0) {
    return skip('the registry also logged an event for this sponsor in the block');
  }
  if (input.subjectChargedToVault === null) {
    return skip('who paid this transaction is itself undetermined');
  }

  let expected = 0n;
  let paid = 0;
  let unclear = 0;
  for (const tx of input.block) {
    if (tx.payer !== input.payer) continue;
    const subject = tx.hash === input.subject;
    if (subject ? input.subjectChargedToVault : wasAuthorized(tx)) {
      expected += feeOf(tx);
      paid += 1;
    } else if (!subject) {
      unclear += 1;
    }
  }
  if (debit === expected) {
    const reason =
      paid === 0
        ? 'nothing in this block is charged to it'
        : `${paid} transaction(s) in this block are charged to it`;
    return { status: 'matches', debit, expected, reason };
  }
  const reason =
    unclear > 0
      ? `${unclear} other reverted transaction(s) without logs in this block are unclear`
      : 'the receipts of this block do not account for the change';
  return { status: 'differs', debit, expected, reason };
}
