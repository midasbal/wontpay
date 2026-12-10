/**
 * The guard's answers in words. Every answer says how many requests are in flight and that the
 * guard assumes the worst order, and every answer says what it cannot see. A send says it is a
 * prediction and not a guarantee. The words "safe" and "ok" are not used, and no number is
 * given without its unit and the block it was read at.
 */
import type { Hex } from 'viem';
import { formatAmount } from '../explain.ts';
import type { Decided } from './types.ts';

export const NOT_SEEN = 'Other senders and other processes are not seen.';
export const WORST_ORDER = 'assuming the worst order';

export interface WordingFacts {
  /** The first judgement of this account by this ledger. */
  firstLook: boolean;
  /** Transactions of the account included since the ledger last saw it that it did not send. */
  foreignIncluded: bigint;
  /** The account's counts when transactions it did not send are pending. */
  foreign: { latest: bigint; pending: bigint; expected: bigint } | null;
  /** A send that errored and may hold the nonce. */
  held: { hash: Hex | null; nonce: bigint; listed: boolean | null; error: string | null } | null;
  /** The requests in flight, by hash and nonce. */
  waiting: { hash: Hex | null; nonce: bigint }[];
  settleAfter: number;
  quarantine: number;
  /** Where the quota number came from: 'a view' or 'the limit and the fee'. */
  reservationFrom: 'simulation' | 'limit';
}

export interface Wording {
  text: string[];
  notSeen: string[];
}

/** 34350000 as 34,350,000. */
export const blockText = (block: bigint): string =>
  `${block}`.replace(/\B(?=(\d{3})+(?!\d))/g, ',');

const short = (hash: Hex | null): string =>
  hash === null ? 'a request not yet signed' : `${hash.slice(0, 6)}...${hash.slice(-4)}`;

const requestsText = (n: number): string =>
  n === 1 ? 'the request in flight' : `the ${n} requests in flight`;

/** The arithmetic of an answer. `lead` starts the first sentence: "At block N the account has" or "the account has". */
function figures(d: Decided, lead: string): string {
  const { quota, reservedInFlight, thisReservation, available } = d.numbers;
  if (
    quota === null ||
    reservedInFlight === null ||
    thisReservation === null ||
    available === null
  ) {
    return '';
  }
  const at = `${lead} ${formatAmount(quota)}`;
  if (d.inFlight === 0) {
    return `${at} and this request would reserve ${formatAmount(thisReservation)}.`;
  }
  return `${at}; ${requestsText(d.inFlight)} may reserve up to ${formatAmount(reservedInFlight)}, which leaves ${formatAmount(available)}; this request needs ${formatAmount(thisReservation)}.`;
}

export function guardWording(d: Decided, facts: WordingFacts): Wording {
  const worst = `assuming the worst order (every request in flight is taken to run before this one and to reserve its full bound)`;
  const notSeen: string[] = [NOT_SEEN];
  if (facts.firstLook) {
    notSeen.push(
      'First look at this account: anything in flight that this ledger did not send is invisible unless it is still pending.',
    );
  }
  if (facts.foreignIncluded > 0n) {
    notSeen.push(
      `${facts.foreignIncluded} transaction(s) of this account were included since this ledger last saw it that this guard did not send. Their reservations are in the quota read, but another sender uses this account: one guard per account.`,
    );
  }
  if (d.numbers.quota === null) {
    notSeen.push(
      "This sponsor's quota cannot be read, so the guard cannot subtract reservations from it.",
    );
  } else if (facts.reservationFrom === 'limit' && d.action !== 'refuse') {
    notSeen.push(
      "The sponsor's own reservation for this request was not read from a simulation: the limit times the fee stands for it.",
    );
  }
  const lines: string[] = [];
  const atBlock = `At block ${blockText(d.block)} the account has`;
  const count = facts.foreign ? 'unknown' : `${d.inFlight}`;
  const head = (action: string, tail: string) =>
    lines.push(`${action} In flight: ${count}, ${worst}. ${tail}`);

  if (d.action === 'send') {
    head(
      'Send.',
      d.numbers.quota === null
        ? `Predicted approved at block ${blockText(d.block)}. A prediction at one block, not a guarantee.`
        : `Predicted approved at block ${blockText(d.block)}: ${figures(d, 'the account has')} A prediction at one block, not a guarantee.`,
    );
  } else if (d.action === 'hold') {
    const wait = `It is judged again when ${d.inFlight === 1 ? 'the one in flight settles' : 'those in flight settle'}.`;
    switch (d.reason) {
      case 'in-flight':
        head(
          'Hold.',
          `Not sent. ${figures(d, atBlock)} ${d.alone === 'success' ? 'Alone it would be approved.' : ''} ${wait}${d.ordered !== null && d.ordered !== 'success' ? ` Replayed behind ${d.inFlight === 1 ? 'it' : 'them'} the node says ${d.ordered}.` : ''}`,
        );
        break;
      case 'too-many':
        head(
          'Hold.',
          `Not sent. ${d.inFlight} requests of this account are in flight, the most this guard allows. ${wait}`,
        );
        break;
      case 'nonce-held': {
        const h = facts.held;
        const what = h
          ? `${short(h.hash)} (nonce ${h.nonce}) failed to send${h.error ? ` (${h.error})` : ''} and ${h.listed === true ? 'the node still lists it as pending' : h.listed === false ? 'the node does not list it, but it may still be included' : 'whether the node lists it could not be read'}, so the account's nonce ${h.nonce} may be held.`
          : "A request that failed to send may hold the account's nonce.";
        head(
          'Hold.',
          `Not sent. ${what} Nothing is sent from this account until it is included or the node stops listing it (waiting up to ${Math.round(facts.quarantine / 60)} minutes). This guard did not replace it and does not cancel it.`,
        );
        break;
      }
      case 'unknown-in-flight':
        if (facts.foreign) {
          const { latest, pending, expected } = facts.foreign;
          lines.push(
            `Hold. In flight: unknown, ${worst}. Not sent. The account has ${pending - expected} transaction(s) pending that this guard did not send (latest ${latest}, pending ${pending}, ledger expects ${expected}). Another process may use this account's quota; one guard per account.`,
          );
        } else {
          head(
            'Hold.',
            "Not sent. This sponsor's quota cannot be read, so the guard cannot subtract the reservations of the requests in flight.",
          );
        }
        break;
    }
  } else {
    switch (d.reason) {
      case 'refused-alone':
      case 'refused-after-in-flight': {
        const arithmetic = figures(d, atBlock);
        head(
          'Refuse.',
          `Not sent. ${arithmetic} The sponsor would refuse it and the sender would pay. A prediction at one block.`,
        );
        break;
      }
      case 'rejected':
        head(
          'Refuse.',
          `Not sent. The node would reject it at block ${blockText(d.block)}: it would never be included, so nobody would pay.`,
        );
        break;
      case 'undetermined':
        head(
          'Refuse.',
          `Not sent. The node's answer at block ${blockText(d.block)} could not be established, and wontpay does not guess.`,
        );
        break;
    }
  }
  const waiting = facts.waiting.filter((w) => w.hash !== null);
  if (waiting.length > 0 && d.action === 'hold') {
    lines.push(
      `Waiting for: ${waiting.map((w) => `${short(w.hash)} (nonce ${w.nonce})`).join(', ')}.`,
    );
  }
  lines.push(...notSeen);
  return { text: lines.map((line) => line.replace(/\s+/g, ' ').trim()), notSeen };
}
