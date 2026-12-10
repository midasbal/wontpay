/**
 * The guard's decision, as arithmetic on what was read at one block. Pure: the same inputs always
 * give the same answer, and nothing here reads a chain or a clock.
 *
 * "Worst order": every request of the account that is in flight is taken to run before this one and
 * to reserve its full bound, whatever their real order. That is the largest subtraction that can be
 * true, so the guard can hold a request that would have been approved, and never sends one for
 * lack of looking.
 */
import type { Decided, DecideInputs, Numbers } from './types.ts';

export function numbersOf(inputs: DecideInputs): Numbers {
  const { quota, inFlight } = inputs;
  if (quota === null) {
    return {
      quota: null,
      reservedInFlight: null,
      thisReservation: null,
      available: null,
      after: null,
    };
  }
  const reservedInFlight = inFlight.reduce((sum, entry) => sum + entry.bound, 0n);
  const thisReservation = inputs.thisReservation ?? inputs.gasBound;
  const available = quota - reservedInFlight;
  return {
    quota,
    reservedInFlight,
    thisReservation,
    available,
    after: available - thisReservation,
  };
}

export function decide(inputs: DecideInputs): Decided {
  const numbers = numbersOf(inputs);
  const count = inputs.inFlight.length;
  const common = {
    inFlight: count,
    assumed: 'worst-order' as const,
    block: inputs.block,
    alone: inputs.alone,
    ordered: inputs.ordered,
    numbers,
  };
  const waiting = inputs.inFlight.flatMap((entry) => (entry.hash === null ? [] : [entry.hash]));

  // 1. The request alone: a wait does not change what the sponsor says to it.
  if (inputs.alone !== 'success') {
    const reason =
      inputs.alone === 'rejected'
        ? 'rejected'
        : inputs.alone === 'undetermined'
          ? 'undetermined'
          : 'refused-alone';
    return { action: 'refuse', reason, ...common };
  }
  // 2. A send that errored may hold the nonce: nothing goes behind it.
  if (inputs.held) {
    const { hash } = inputs.held;
    return {
      action: 'hold',
      reason: 'nonce-held',
      waitingFor: hash === null ? waiting : [hash],
      ...common,
    };
  }
  // 3. The account shows transactions this ledger did not send.
  if (inputs.foreignPending > 0n) {
    return { action: 'hold', reason: 'unknown-in-flight', waitingFor: waiting, ...common };
  }
  // 4. The limit on requests in flight.
  if (count >= inputs.maxInFlight) {
    return { action: 'hold', reason: 'too-many', waitingFor: waiting, ...common };
  }
  if (count === 0) return { action: 'send', ...common };

  // 5. Behind requests in flight. The stricter of the arithmetic and the ordered replay wins.
  if (numbers.after === null) {
    // No quota view: the replay is all there is, and it may not express the sponsor's rule.
    if (inputs.ordered === 'success') return { action: 'send', ...common };
    const reason = inputs.ordered === null ? 'unknown-in-flight' : 'in-flight';
    return { action: 'hold', reason, waitingFor: waiting, ...common };
  }
  const { quota, thisReservation } = numbers;
  if (quota !== null && thisReservation !== null && quota < thisReservation) {
    // Even with nothing in flight the quota would not cover it.
    return { action: 'refuse', reason: 'refused-after-in-flight', ...common };
  }
  if (numbers.after < 0n || (inputs.ordered !== null && inputs.ordered !== 'success')) {
    return { action: 'hold', reason: 'in-flight', waitingFor: waiting, ...common };
  }
  return { action: 'send', ...common };
}
