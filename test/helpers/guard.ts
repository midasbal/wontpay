/** A CONSTRUCTED ledger entry: a request the ledger says was sent and not yet included. No transaction exists for it. */
import { type Address, keccak256, stringToHex } from 'viem';
import { type GuardEntry, type GuardLedgerState, newEntryId } from '../../src/core/guard/index.ts';

export function constructedInFlight(
  state: GuardLedgerState,
  from: Address,
  gas: bigint,
  maxFeePerGas: bigint,
  nonce: bigint,
  now: string,
): GuardEntry {
  const id = newEntryId(state);
  const bound = `${gas * maxFeePerGas}`;
  return {
    id,
    state: 'sent',
    from,
    to: from,
    value: '0',
    data: '0x',
    payerData: '0x',
    gas: `${gas}`,
    maxFeePerGas: `${maxFeePerGas}`,
    maxPriorityFeePerGas: '0',
    nonce: `${nonce}`,
    bound,
    judged: { block: '0', alone: 'success', reservation: bound, inFlight: 0 },
    hash: keccak256(stringToHex(`constructed in flight ${id}`)),
    raw: '0x53',
    send: { accepted: true, error: null, listed: null, at: now },
    included: null,
    createdAt: now,
    events: [],
  };
}
