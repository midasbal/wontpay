/**
 * The vault over a span of blocks, in windows of 1,000 blocks (what `eth_getLogs` answers on the
 * public endpoint). Per window: the locked balance at both ends, and the registry's events for the
 * payer inside it. Every read is pinned to a block, so the series does not change between runs.
 */
import { type Address, type Hex, numberToHex, toEventSelector } from 'viem';
import { ATLANTIC } from '../chain.ts';
import { CannotJudgeError } from '../errors.ts';
import { readCall } from '../rpc/call.ts';
import { array, hex, object, quantity } from '../rpc/parse.ts';
import type { Rpc } from '../rpc/rpc.ts';
import { WINDOW_BLOCKS, type WindowRead } from './forecast.ts';

/** `lockedBalanceOf(address)`. */
const LOCKED_BALANCE_OF = '0x59355736';

/** The kit's ChallengeSponsor emits it on every approval (`sender` and `nonce` are indexed). */
export const QUOTA_RESERVED = toEventSelector('QuotaReserved(address,uint64,uint256,uint256)');

const word = (address: Address) => `0x${address.slice(2).toLowerCase().padStart(64, '0')}` as Hex;

/** The block numbers that end each window, from `from` up to and including `to`. */
export function boundaries(from: bigint, to: bigint): bigint[] {
  const found = [from];
  for (let b = from + WINDOW_BLOCKS; b < to; b += WINDOW_BLOCKS) found.push(b);
  if (to > from) found.push(to);
  return found;
}

/** `windows` whole windows ending at `head`. */
export function boundariesBack(head: bigint, windows: number): bigint[] {
  return Array.from({ length: windows + 1 }, (_, i) => head - WINDOW_BLOCKS * BigInt(windows - i));
}

export async function lockedAt(rpc: Rpc, payer: Address, block: bigint): Promise<bigint> {
  const data = `${LOCKED_BALANCE_OF}${word(payer).slice(2)}`;
  const got = readCall(
    await rpc.request('eth_call', [{ to: ATLANTIC.sponsorRegistry, data }, numberToHex(block)]),
  );
  if (got.kind !== 'ok') {
    throw new HistoryUnreadable(`The locked balance at block ${block} cannot be read.`);
  }
  return quantity(got.data, 'locked balance');
}

export class HistoryUnreadable extends CannotJudgeError {}

export async function blockTime(rpc: Rpc, block: bigint): Promise<bigint> {
  const found = object(
    await rpc.result('eth_getBlockByNumber', [numberToHex(block), false]),
    'block',
  );
  return quantity(found.timestamp, 'block time');
}

interface Log {
  block: bigint;
  topics: string[];
  tx: string;
}

async function logs(rpc: Rpc, filter: Record<string, unknown>): Promise<Log[]> {
  return array(await rpc.result('eth_getLogs', [filter]), 'logs').map((item) => {
    const log = object(item, 'log');
    return {
      block: quantity(log.blockNumber, 'log block'),
      topics: array(log.topics, 'log topics').map((t) => hex(t, 'log topic')),
      tx: String(hex(log.transactionHash, 'log transaction')).toLowerCase(),
    };
  });
}

/** What the sponsor's own events say about a window. Addresses are counted, never kept. */
export interface SponsorEvents {
  /** All logs of the sponsor in the window. */
  events: number;
  /** `QuotaReserved` logs. */
  reservations: number;
  /** Reservations in the transactions the caller named. */
  separate: number;
  /** The rest of the reservations. */
  others: number;
  /** Different senders among those. */
  otherSenders: number;
}

export interface SeriesOptions {
  payer: Address;
  bounds: readonly bigint[];
  /** Locked balances already read, by block. */
  known?: ReadonlyMap<bigint, bigint>;
  /** Also read the sponsor's own events; `separate` names transactions to count apart. */
  sponsorEvents?: { address: Address; separate: ReadonlySet<string> };
}

export interface Series {
  windows: WindowRead[];
  sponsor: SponsorEvents[] | null;
  /** Different senders of the others' reservations over every window; null without sponsor events. */
  otherSenders: number | null;
}

export async function readSeries(rpc: Rpc, options: SeriesOptions): Promise<Series> {
  const { payer, bounds } = options;
  const locked: bigint[] = [];
  for (const block of bounds) {
    locked.push(options.known?.get(block) ?? (await lockedAt(rpc, payer, block)));
  }
  const windows: WindowRead[] = [];
  const sponsor: SponsorEvents[] = [];
  const everyone = new Set<string>();
  for (let i = 1; i < bounds.length; i++) {
    const start = bounds[i - 1] as bigint;
    const end = bounds[i] as bigint;
    const range = { fromBlock: numberToHex(start + 1n), toBlock: numberToHex(end) };
    const found = await logs(rpc, {
      address: ATLANTIC.sponsorRegistry,
      ...range,
      topics: [null, word(payer)],
    });
    windows.push({
      start,
      end,
      lockedStart: locked[i - 1] as bigint,
      lockedEnd: locked[i] as bigint,
      events: found.map((log) => ({ block: log.block, topic0: log.topics[0] ?? '0x' })),
    });
    if (options.sponsorEvents) {
      const own = await logs(rpc, { address: options.sponsorEvents.address, ...range });
      const reserved = own.filter((log) => log.topics[0] === QUOTA_RESERVED);
      const others = reserved.filter((log) => !options.sponsorEvents?.separate.has(log.tx));
      const senders = new Set(others.map((log) => log.topics[1] ?? ''));
      for (const s of senders) everyone.add(s);
      sponsor.push({
        events: own.length,
        reservations: reserved.length,
        separate: reserved.length - others.length,
        others: others.length,
        otherSenders: senders.size,
      });
    }
  }
  return {
    windows,
    sponsor: options.sponsorEvents ? sponsor : null,
    otherSenders: options.sponsorEvents ? everyone.size : null,
  };
}
