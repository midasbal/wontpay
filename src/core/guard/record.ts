/**
 * A decision as a plain document: what `decide` read and what it answered. An evidence pack keeps
 * these, and `verify` reads the inputs again from the chain and decides again.
 */
import type { Hex } from 'viem';
import type { Outcome } from '../outcome/types.ts';
import type { Decided, DecideInputs } from './types.ts';

type Dec = string;

export interface GuardRecord {
  /** The pack step this decision was about; set by `prove`. */
  step?: number;
  block: Dec;
  action: 'send' | 'hold' | 'refuse';
  reason: string | null;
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
    inFlight: record.inFlight,
    numbers: record.numbers,
  };
}

export function decidedFieldsOf(decided: Decided): unknown {
  const { numbers } = decided;
  return {
    action: decided.action,
    reason: decided.action === 'send' ? null : decided.reason,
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
