/**
 * What a ledger entry becomes when the chain is read for it at one block. Pure: the chain's answers
 * come in as data, the entry and a note come out.
 *
 * An entry is never dropped while it might still be included: only a free nonce and a whole
 * quarantine without a listing close it, and a nonce used by something else replaces it.
 */
import type { Hex } from 'viem';
import type { EntryState, GuardEntry } from './types.ts';
import { IN_FLIGHT } from './types.ts';

export interface ChainView {
  /** The block everything was read at. */
  block: bigint;
  /** The account's transaction count at `block`. */
  latest: bigint;
  /** The receipt of the entry's hash, if there is one. */
  receipt: { block: bigint; blockHash: Hex; status: number; gasUsed: bigint } | null;
  /** Whether the node lists the hash at all; only read when there is no receipt. */
  listed: boolean | null;
  nowMs: number;
}

export interface SettleParams {
  settleAfter: number;
  /** Seconds a send that the node does not list stays "may be pending". */
  quarantine: number;
}

export interface Settled {
  entry: GuardEntry;
  /** What changed, in words; empty when nothing did. */
  notes: string[];
}

const iso = (ms: number) => new Date(ms).toISOString();

export function settleEntry(entry: GuardEntry, view: ChainView, params: SettleParams): Settled {
  const notes: string[] = [];
  const next: GuardEntry = { ...entry, events: [...entry.events] };
  const note = (text: string) => {
    notes.push(text);
    next.events.push({ at: iso(view.nowMs), note: text });
  };
  const move = (state: EntryState, text: string) => {
    next.state = state;
    note(text);
  };
  const { receipt } = view;
  const nonce = BigInt(entry.nonce);

  if (receipt && receipt.block <= view.block) {
    const block = `${receipt.block}`;
    const record = {
      block,
      blockHash: receipt.blockHash,
      status: receipt.status,
      gasUsed: `${receipt.gasUsed}`,
    };
    const moved = entry.included !== null && entry.included.blockHash !== receipt.blockHash;
    if (entry.included === null || moved) {
      const was = entry.state;
      const late =
        was === 'send-error'
          ? 'the node had answered the send with an error, and the transaction was included anyway: '
          : '';
      note(
        moved
          ? `the transaction is now in block ${block}, not block ${entry.included?.block}: the chain changed`
          : `${late}included in block ${block}, status ${receipt.status}`,
      );
    }
    next.included = record;
    const deep = view.block - receipt.block + 1n >= BigInt(params.settleAfter);
    const state: EntryState = deep ? 'settled' : 'included';
    if (state !== entry.state) {
      next.state = state;
      if (deep) note(`settled at block ${view.block} (${params.settleAfter} blocks)`);
    }
    return { entry: next, notes };
  }

  // No receipt at or before the block read.
  if (entry.state === 'settled' || entry.state === 'included') {
    next.included = null;
    move(
      'sent',
      'the receipt is gone: the block that held it is no longer on the chain. It counts as in flight again',
    );
    return { entry: next, notes };
  }
  if (!IN_FLIGHT.has(entry.state)) return { entry: next, notes };

  if (entry.state === 'intent') {
    // Nothing was signed, or the bytes were lost with the crash: it never reached the node.
    if (entry.raw === null) {
      move('not-sent', 'recovered: it was never signed, so nothing reached the node');
      return { entry: next, notes };
    }
  }
  if (view.latest > nonce) {
    move(
      'replaced',
      `the account's nonce ${entry.nonce} was used at block ${view.block} by a transaction this ledger does not hold`,
    );
    return { entry: next, notes };
  }
  if (view.listed === true) {
    if (entry.state === 'signed') {
      move('sent', 'the node lists it: the send reached the node');
      return { entry: next, notes };
    }
    if (entry.state === 'send-error' && entry.send && entry.send.listed !== true) {
      next.send = { ...entry.send, listed: true };
      note('the node lists it as pending');
    }
    return { entry: next, notes };
  }
  if (view.listed === null) return { entry: next, notes };

  // Not listed, no receipt, nonce still free.
  if (entry.state === 'signed') {
    move('signed-unknown', 'signed, and the node does not know it');
    return { entry: next, notes };
  }
  // Bytes that were never sent could still be broadcast by whoever holds them: only the caller
  // closes such an entry, by sending them (recover with rebroadcast) or by using the nonce.
  if (entry.send === null) return { entry: next, notes };
  if (entry.send.listed !== false) next.send = { ...entry.send, listed: false };
  const sentAt = Date.parse(entry.send.at);
  if (view.nowMs - sentAt >= params.quarantine * 1000) {
    move(
      'dropped',
      `the node has not listed it for ${params.quarantine} seconds and nonce ${entry.nonce} is still free: closed as dropped`,
    );
  }
  return { entry: next, notes };
}
