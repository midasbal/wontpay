/**
 * Who paid for a sponsored transaction, from chain data only. Nothing here is specific to one
 * sponsor contract: no event signature or quota getter is assumed.
 */
import { type BlockTx, feeOf, type Outcome, type Payer, wasAuthorized } from './types.ts';

/** More unknown fees than this in one block cannot be enumerated. */
const MAX_UNKNOWNS = 16;

export interface ClassifyInput {
  subject: BlockTx;
  block: readonly BlockTx[];
  /** null when the endpoint's historical state cannot be trusted. */
  balance: { before: bigint; after: bigint } | null;
  senderHasCode: boolean;
}

export interface Classification {
  outcome: Outcome;
  paidBy: Payer;
  method: 'receipt' | 'balances';
  fee: bigint;
  /** How the sender balance change relates to the verdict. */
  balanceCheck: 'consistent' | 'unexplained' | 'contradicts' | 'not-applicable' | 'untrusted';
  caveats: string[];
}

/** For every subset of `fees` adding up to `total`, whether it contains the first fee. */
function matchingSubsets(fees: readonly bigint[], total: bigint): boolean[] {
  const found: boolean[] = [];
  for (let mask = 0; mask < 1 << fees.length; mask += 1) {
    const sum = fees.reduce((acc, fee, i) => (mask & (1 << i) ? acc + fee : acc), 0n);
    if (sum === total) found.push((mask & 1) === 1);
  }
  return found;
}

export function classify({
  subject,
  block,
  balance,
  senderHasCode,
}: ClassifyInput): Classification {
  const sender = subject.from;
  const fee = feeOf(subject);
  const base = { fee, caveats: [] as string[] };
  const undetermined = (
    why: string,
    balanceCheck: Classification['balanceCheck'] = 'unexplained',
  ): Classification => ({
    ...base,
    outcome: 'undetermined',
    paidBy: 'undetermined',
    method: 'balances',
    balanceCheck,
    caveats: [why],
  });

  if (subject.payer === sender) {
    const outcome: Outcome =
      subject.status === 1
        ? 'success'
        : subject.logCount > 0 || !senderHasCode
          ? 'app-revert'
          : 'undetermined';
    return {
      ...base,
      outcome,
      paidBy: 'sender',
      method: 'receipt',
      balanceCheck: 'not-applicable',
      caveats: ['The sender named itself as payer, so the fee is settled from its own vault.'],
    };
  }

  if (balance === null) {
    const why = 'The endpoint did not serve historical state correctly, so balances are not used.';
    return wasAuthorized(subject)
      ? {
          ...base,
          outcome: subject.status === 1 ? 'success' : 'app-revert',
          paidBy: 'sponsor',
          method: 'receipt',
          balanceCheck: 'untrusted',
          caveats: [why],
        }
      : undetermined(`${why} This receipt alone does not show who paid.`, 'untrusted');
  }

  // What the sender's balance should have changed by, apart from fees nobody can tell yet.
  let known = 0n;
  const unknownFees: bigint[] = [];
  for (const tx of block) {
    if (tx.hash === subject.hash) continue;
    if (tx.from === sender) {
      if (tx.status === 1 && tx.to !== sender) known -= tx.value;
      if (tx.payer === null) known -= feeOf(tx);
      else if (tx.payer !== sender && !wasAuthorized(tx)) unknownFees.push(feeOf(tx));
    } else if (tx.to === sender && tx.status === 1) {
      known += tx.value;
    }
  }
  const valueOut = subject.status === 1 && subject.to !== sender ? subject.value : 0n;
  /** Fees that must have left the sender's balance for the numbers to add up. */
  const feesTaken = known - valueOut - (balance.after - balance.before);

  if (unknownFees.length + 1 > MAX_UNKNOWNS) {
    return undetermined(
      'Too many reverted transactions from this sender in one block to separate.',
    );
  }

  if (wasAuthorized(subject)) {
    const approved: Classification = {
      ...base,
      outcome: subject.status === 1 ? 'success' : 'app-revert',
      paidBy: 'sponsor',
      method: 'receipt',
      balanceCheck: 'consistent',
    };
    if (matchingSubsets(unknownFees, feesTaken).length > 0) return approved;
    if (matchingSubsets(unknownFees, feesTaken - fee).length > 0) {
      return undetermined(
        'The receipt says authorization passed, but the sender balance fell as if it paid the fee.',
        'contradicts',
      );
    }
    return {
      ...approved,
      balanceCheck: 'unexplained',
      caveats: ["The sender balance also moved for reasons this block's transactions do not show."],
    };
  }

  const subjectIncluded = matchingSubsets([fee, ...unknownFees], feesTaken);
  if (subjectIncluded.length === 0) {
    return undetermined(
      "The sender balance change is not explained by this block's transactions, for example because of an internal transfer.",
    );
  }
  if (subjectIncluded.every(Boolean)) {
    return {
      ...base,
      outcome: 'refused',
      paidBy: 'sender',
      method: 'balances',
      balanceCheck: 'consistent',
      caveats: senderHasCode
        ? ['The sender account has code (a delegation), so other calls can move its balance.']
        : [],
    };
  }
  if (!subjectIncluded.some(Boolean)) {
    if (balance.before < fee) {
      return undetermined(
        'The sender could not have covered the fee, so an unchanged balance does not show that the sponsor paid.',
      );
    }
    return {
      ...base,
      outcome: 'app-revert',
      paidBy: 'sponsor',
      method: 'balances',
      balanceCheck: 'consistent',
      caveats: ['The policy logged nothing, so only the unchanged balance shows it approved.'],
    };
  }
  return undetermined(
    'Several transactions from this sender in the block could each account for the balance change.',
  );
}
