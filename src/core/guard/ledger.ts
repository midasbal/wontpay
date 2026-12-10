/** The guard's ledger: its starting state, what counts as in flight, and an in-memory copy for tests. */
import type { Address } from 'viem';
import { InputError } from '../errors.ts';
import {
  type GuardEntry,
  type GuardLedger,
  type GuardLedgerState,
  IN_FLIGHT,
  type InFlightView,
} from './types.ts';

export function emptyGuardLedger(chainId: bigint, sponsor: Address, now: string): GuardLedgerState {
  return {
    kind: 'wontpay-guard-ledger',
    schemaVersion: 1,
    chainId: `${chainId}`,
    sponsor,
    createdAt: now,
    quota: null,
    accounts: {},
    entries: [],
  };
}

/** A ledger file must be this chain's and this sponsor's, or the numbers in it mean nothing here. */
export function checkGuardLedger(
  state: GuardLedgerState,
  expected: { chainId?: bigint; sponsor?: Address },
  where: string,
): void {
  if (state?.kind !== 'wontpay-guard-ledger' || state.schemaVersion !== 1) {
    throw new InputError(`${where} is not a wontpay guard ledger of version 1.`);
  }
  if (
    !/^\d+$/.test(String(state.chainId)) ||
    typeof state.sponsor !== 'string' ||
    !Array.isArray(state.entries) ||
    typeof state.accounts !== 'object' ||
    state.accounts === null
  ) {
    throw new InputError(`${where} is damaged: it lacks its chain, sponsor, accounts or entries.`);
  }
  if (expected.chainId !== undefined && state.chainId !== `${expected.chainId}`) {
    throw new InputError(`${where} is for chain ${state.chainId}, not chain ${expected.chainId}.`);
  }
  if (
    expected.sponsor !== undefined &&
    state.sponsor.toLowerCase() !== expected.sponsor.toLowerCase()
  ) {
    throw new InputError(`${where} is for the sponsor ${state.sponsor}, not ${expected.sponsor}.`);
  }
}

/** A ledger kept in memory, for tests and for runs that do not need to survive a restart. */
export function memoryGuardLedger(initial?: GuardLedgerState): GuardLedger & {
  readonly saves: number;
} {
  let state = initial ? structuredClone(initial) : null;
  let saves = 0;
  return {
    load: () => (state ? structuredClone(state) : null),
    save(next) {
      state = structuredClone(next);
      saves += 1;
    },
    get saves() {
      return saves;
    },
  };
}

const same = (a: Address, b: Address) => a.toLowerCase() === b.toLowerCase();

/** Requests of one account that the ledger still has to account for. */
export function inFlightOf(state: GuardLedgerState, from: Address): GuardEntry[] {
  return state.entries.filter((entry) => same(entry.from, from) && IN_FLIGHT.has(entry.state));
}

export const viewOf = (entry: GuardEntry): InFlightView => ({
  id: entry.id,
  hash: entry.hash,
  nonce: BigInt(entry.nonce),
  bound: BigInt(entry.bound),
});

/** `max(latest count, highest open nonce + 1)`. Never the pending count (see GUARD.md). */
export function nextNonce(state: GuardLedgerState, from: Address, latest: bigint): bigint {
  let next = latest;
  for (const entry of inFlightOf(state, from)) {
    const after = BigInt(entry.nonce) + 1n;
    if (after > next) next = after;
  }
  return next;
}

export function newEntryId(state: GuardLedgerState): string {
  const numbers = state.entries.map((entry) => Number(entry.id.slice(2)));
  return `g-${String(Math.max(0, ...numbers) + 1).padStart(4, '0')}`;
}
