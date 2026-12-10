/**
 * The guard's vocabulary: one entry per request it sent, the ledger that keeps them, and the
 * decision it gives. Integers are decimal strings in the ledger, so a file reads the same
 * everywhere; the decision carries bigints.
 */
import type { Address, Hex } from 'viem';
import type { Outcome } from '../outcome/types.ts';

/**
 * `intent`: the nonce and the bound are written, nothing is signed. `signed`: the bytes exist. `sent`:
 * the node took them. `send-error`: the node answered with an error, and the transaction may still
 * be pending. `signed-unknown`: signed, and the node does not know it (found after a restart).
 * `included`: a receipt at a block the guard has seen, not yet `settleAfter` blocks deep. `settled`:
 * included and deep enough. The rest are closed without an inclusion: `not-sent` (never signed),
 * `dropped` (not listed for the whole quarantine and the nonce is free) and `replaced` (the nonce
 * was used by a transaction this ledger does not hold).
 */
export type EntryState =
  | 'intent'
  | 'signed'
  | 'sent'
  | 'send-error'
  | 'signed-unknown'
  | 'included'
  | 'settled'
  | 'not-sent'
  | 'dropped'
  | 'replaced';

/** What the guard still has to account for: no receipt is known at the block it judges at. */
export const IN_FLIGHT: ReadonlySet<EntryState> = new Set([
  'intent',
  'signed',
  'sent',
  'send-error',
  'signed-unknown',
]);

export interface GuardEvent {
  at: string;
  note: string;
}

export interface GuardEntry {
  id: string;
  state: EntryState;
  from: Address;
  to: Address;
  value: string;
  data: Hex;
  payerData: Hex;
  gas: string;
  maxFeePerGas: string;
  maxPriorityFeePerGas: string;
  nonce: string;
  /** The most this request may reserve: the larger of gas x maxFeePerGas and the simulated reservation. */
  bound: string;
  judged: {
    block: string;
    alone: Outcome;
    /** What the node's simulation said this request would reserve, or null. */
    reservation: string | null;
    /** How many of this account's requests were in flight when it was judged. */
    inFlight: number;
  };
  hash: Hex | null;
  raw: Hex | null;
  send: {
    accepted: boolean | null;
    error: string | null;
    /** What the node said about the hash after an error: pending (true), unknown (false) or unread (null). */
    listed: boolean | null;
    at: string;
  } | null;
  included: { block: string; blockHash: Hex; status: number; gasUsed: string } | null;
  createdAt: string;
  events: GuardEvent[];
}

export interface GuardAccount {
  /** What the guard saw of the account at its last judgement. */
  seen: { block: string; latest: string; pending: string } | null;
}

export interface GuardLedgerState {
  kind: 'wontpay-guard-ledger';
  schemaVersion: 1;
  chainId: string;
  sponsor: Address;
  createdAt: string;
  /** The quota getter the guard reads, once found or given. */
  quota: { view: string; field: string | null } | null;
  accounts: Record<string, GuardAccount>;
  entries: GuardEntry[];
}

/** Durable storage of the guard's ledger. `save` must not return before the data would survive a crash. */
export interface GuardLedger {
  /** null when nothing was saved yet. */
  load(): GuardLedgerState | null;
  save(state: GuardLedgerState): void;
}

export interface GuardRequest {
  from: Address;
  to: Address;
  gas: bigint;
  data?: Hex;
  value?: bigint;
  payerData?: Hex;
  /** Default: the base fee of the block judged. */
  maxFeePerGas?: bigint;
  maxPriorityFeePerGas?: bigint;
}

export type HoldReason = 'in-flight' | 'nonce-held' | 'unknown-in-flight' | 'too-many';
export type RefuseReason =
  | 'refused-alone'
  | 'refused-after-in-flight'
  | 'rejected'
  | 'undetermined';

export interface Numbers {
  /** The account's quota at `block`, after everything included by then. */
  quota: bigint | null;
  /** The sum of the bounds of the requests still in flight. */
  reservedInFlight: bigint | null;
  /** What the node's simulation says this request would reserve. */
  thisReservation: bigint | null;
  /** quota - reservedInFlight. */
  available: bigint | null;
  /** available - thisReservation; negative means the sponsor would refuse it. */
  after: bigint | null;
}

/** One request of the ledger as `decide` sees it. */
export interface InFlightView {
  id: string;
  hash: Hex | null;
  nonce: bigint;
  bound: bigint;
}

/** A send that errored and may still hold the account's nonce. */
export interface HeldView {
  id: string;
  hash: Hex | null;
  nonce: bigint;
  /** What the node said about the hash: pending (true), unknown (false), unread (null). */
  listed: boolean | null;
}

/** Everything `decide` reads. All of it was read at one block. */
export interface DecideInputs {
  block: bigint;
  /** What `preflight` says for this request alone. */
  alone: Outcome;
  quota: bigint | null;
  /** From the node's simulation of this request; null when it did not say. */
  thisReservation: bigint | null;
  /** gas x maxFeePerGas of this request: used when the simulation did not say. */
  gasBound: bigint;
  inFlight: InFlightView[];
  held: HeldView | null;
  /** Transactions of the account that are pending and that this ledger did not send. */
  foreignPending: bigint;
  /** What the ordered replay says for this request behind the ones in flight; null when not asked. */
  ordered: Outcome | null;
  maxInFlight: number;
}

interface Common {
  /** Requests of this account that are in flight, as far as the ledger knows. */
  inFlight: number;
  assumed: 'worst-order';
  block: bigint;
  alone: Outcome;
  ordered: Outcome | null;
  numbers: Numbers;
}

export type Verdict =
  | { action: 'send' }
  | { action: 'hold'; reason: HoldReason; waitingFor: Hex[] }
  | { action: 'refuse'; reason: RefuseReason };

export type Decided = Verdict & Common;
