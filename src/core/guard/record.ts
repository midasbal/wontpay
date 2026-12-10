/**
 * A decision as a plain document: what `decide` read and what it answered. An evidence pack keeps
 * these, and `verify` reads the inputs again from the chain and decides again.
 */
import type { Hex } from 'viem';
import type { Outcome } from '../outcome/types.ts';
import type { Decided, DecideInputs } from './types.ts';

type Dec = string;

/**
 * What decided a request that was not sent. `ledger`: the allowance covered it alone and what is in
 * flight did not leave enough (the guard's own subtraction). `allowance`: the allowance read at the
 * block was already below what the request reserves, which any preflight says without a ledger.
 * `node`: the node's answer alone refused it, for a reason other than the allowance.
 */
export type Cause = 'ledger' | 'allowance' | 'node';

/** The sentence a pack and its write-up use when the allowance, not the ledger, decided. */
export const ALLOWANCE_HOLD =
  "the hold came from the allowance read; the ledger's in-flight subtraction was not what decided it";

export interface GuardRecord {
  /** The pack step this decision was about; set by `prove`. */
  step?: number;
  block: Dec;
  action: 'send' | 'hold' | 'refuse';
  reason: string | null;
  /** Why it was not sent; null for a send. */
  cause?: Cause | null;
  /**
   * Set by `prove` for a request judged in a burst: the block read once before the group's first
   * send, and for each earlier request of the group whether it was still in flight at that block.
   */
  burst?: { block: Dec; earlier: { step: number; hash: Hex; inFlight: boolean }[] };
  assumed: 'worst-order';
  inFlight: number;
  waitingFor: Hex[];
  alone: Outcome;
  ordered: Outcome | null;
  inputs: {
    quota: Dec | null;
    thisReservation: Dec | null;
    gasBound: Dec;
    inFlight: { id: string; hash: Hex | null; nonce: Dec; bound: Dec }[];
    held: { id: string; hash: Hex | null; nonce: Dec; listed: boolean | null } | null;
    foreignPending: Dec;
    maxInFlight: number;
  };
  numbers: {
    quota: Dec | null;
    reservedInFlight: Dec | null;
    thisReservation: Dec | null;
    available: Dec | null;
    after: Dec | null;
  };
  requests: number;
  text: string[];
}

/** `guard.json` of a pack: what the guard read and answered for each step, as it ran. */
export interface GuardFile {
  kind: 'wontpay-guard-decisions';
  schemaVersion: 1;
  assumed: 'worst-order';
  /** The guard's chosen values (not measurements). */
  settings: { maxInFlight: number; settleAfter: number; quarantine: number };
  decisions: GuardRecord[];
}

const dec = (value: bigint | null): Dec | null => (value === null ? null : `${value}`);

/** What decided a request that was not sent, from the numbers of its decision. */
export function causeOf(
  action: GuardRecord['action'],
  quota: bigint | null,
  thisReservation: bigint | null,
  gasBound: bigint,
): Cause | null {
  if (action === 'send') return null;
  if (action === 'hold') return 'ledger';
  // A request the node refused alone has no simulated reservation: what it asks for is its limit.
  const needs = thisReservation ?? gasBound;
  return quota !== null && quota < needs ? 'allowance' : 'node';
}

export const causeOfRecord = (record: GuardRecord): Cause | null =>
  causeOf(
    record.action,
    big(record.inputs.quota),
    big(record.inputs.thisReservation),
    BigInt(record.inputs.gasBound),
  );

export function recordOf(
  decided: Decided,
  inputs: DecideInputs,
  requests: number,
  text: string[],
): GuardRecord {
  const { numbers } = decided;
  return {
    block: `${decided.block}`,
    action: decided.action,
    reason: decided.action === 'send' ? null : decided.reason,
    cause: causeOf(decided.action, inputs.quota, inputs.thisReservation, inputs.gasBound),
    assumed: 'worst-order',
    inFlight: decided.inFlight,
    waitingFor: decided.action === 'hold' ? decided.waitingFor : [],
    alone: decided.alone,
    ordered: decided.ordered,
    inputs: {
      quota: dec(inputs.quota),
      thisReservation: dec(inputs.thisReservation),
      gasBound: `${inputs.gasBound}`,
      inFlight: inputs.inFlight.map((e) => ({
        id: e.id,
        hash: e.hash,
        nonce: `${e.nonce}`,
        bound: `${e.bound}`,
      })),
      held: inputs.held ? { ...inputs.held, nonce: `${inputs.held.nonce}` } : null,
      foreignPending: `${inputs.foreignPending}`,
      maxInFlight: inputs.maxInFlight,
    },
    numbers: {
      quota: dec(numbers.quota),
      reservedInFlight: dec(numbers.reservedInFlight),
      thisReservation: dec(numbers.thisReservation),
      available: dec(numbers.available),
      after: dec(numbers.after),
    },
    requests,
    text,
  };
}

const big = (value: Dec | null): bigint | null => (value === null ? null : BigInt(value));

/** The inputs of a recorded decision, to decide again. */
export function inputsOf(record: GuardRecord): DecideInputs {
  const { inputs } = record;
  return {
    block: BigInt(record.block),
    alone: record.alone,
    quota: big(inputs.quota),
    thisReservation: big(inputs.thisReservation),
    gasBound: BigInt(inputs.gasBound),
    inFlight: inputs.inFlight.map((e) => ({
      id: e.id,
      hash: e.hash,
      nonce: BigInt(e.nonce),
      bound: BigInt(e.bound),
    })),
    held: inputs.held ? { ...inputs.held, nonce: BigInt(inputs.held.nonce) } : null,
    foreignPending: BigInt(inputs.foreignPending),
    ordered: record.ordered,
    maxInFlight: inputs.maxInFlight,
  };
}

/** What `decide` must give again for a record to stand: the action, the reason and every number. */
export function decidedFields(record: GuardRecord): unknown {
  return {
    action: record.action,
    reason: record.reason,
    cause: causeOfRecord(record),
    inFlight: record.inFlight,
    numbers: record.numbers,
  };
}

export function decidedFieldsOf(decided: Decided, gasBound: bigint): unknown {
  const { numbers } = decided;
  return {
    action: decided.action,
    reason: decided.action === 'send' ? null : decided.reason,
    cause: causeOf(
      decided.action,
      decided.numbers.quota,
      decided.numbers.thisReservation,
      gasBound,
    ),
    inFlight: decided.inFlight,
    numbers: {
      quota: dec(numbers.quota),
      reservedInFlight: dec(numbers.reservedInFlight),
      thisReservation: dec(numbers.thisReservation),
      available: dec(numbers.available),
      after: dec(numbers.after),
    },
  };
}

/** A decision that leaves a request unsent as the plan's `held` step expects: a hold, or a refusal by the allowance alone. */
export const isHeld = (record: GuardRecord): boolean =>
  record.action === 'hold' || (record.action === 'refuse' && causeOfRecord(record) === 'allowance');

const first = (text: string) => `${text.charAt(0).toUpperCase()}${text.slice(1)}`;

/**
 * What decided a request the guard did not send, in a sentence, from its record. For a hold that
 * the allowance decided alone it says so plainly: `ALLOWANCE_HOLD`.
 */
export function holdSentence(record: GuardRecord, amount: (wei: bigint) => string): string {
  const { numbers } = record;
  const read = (value: Dec | null) => (value === null ? null : amount(BigInt(value)));
  const quota = read(numbers.quota);
  const needs = read(numbers.thisReservation) ?? read(record.inputs.gasBound);
  const earlier = record.burst?.earlier ?? [];
  const flying = earlier.filter((e) => e.inFlight).map((e) => e.step);
  const landed = earlier.filter((e) => !e.inFlight).map((e) => e.step);
  const steps = (list: number[]) => `step${list.length === 1 ? '' : 's'} ${list.join(', ')}`;
  if (causeOfRecord(record) === 'allowance') {
    return `${first(ALLOWANCE_HOLD)}. At block ${record.block} the allowance read was ${quota}, below the ${needs} this request needs on its own, so a preflight says refused without any ledger.${landed.length > 0 ? ` ${first(steps(landed))} had already been included at or before that block.` : ''}`;
  }
  const inFlight = flying.length > 0 ? steps(flying) : `${record.inFlight} request(s) in flight`;
  return `The hold came from the ledger: at block ${record.block} the allowance read was ${quota}, which covers this request alone (it needs ${needs}), but ${inFlight}, not yet included at that block, may reserve up to ${read(numbers.reservedInFlight)}, which leaves ${read(numbers.available)}.`;
}
