/**
 * The window mode: the vault over blocks A to B, in windows of 1,000 blocks, from pinned reads
 * only (no probe, because the probe judges the head). It is the proof's input: what fell, in which
 * windows, and what the registry and the sponsor's own events say happened in them.
 */
import type { Address } from 'viem';
import { InputError } from '../errors.ts';
import type { Rpc } from '../rpc/rpc.ts';
import type { WindowRead } from './forecast.ts';
import { metered } from './meter.ts';
import { blockTime, boundaries, readSeries, type SponsorEvents } from './series.ts';

export interface WindowOptions {
  sponsor: Address;
  from: bigint;
  to: bigint;
  /** Count the sponsor's own events too (one more request a window). Default true. */
  sponsorEvents?: boolean;
  /** Transactions (hashes, any case) whose reservations are counted apart, such as the caller's own. */
  separate?: readonly string[];
}

export interface WindowReport {
  schemaVersion: 1;
  host: string;
  sponsor: Address;
  from: bigint;
  to: bigint;
  windowBlocks: bigint;
  /** Seconds, at `from` and at `to`. */
  times: { from: bigint; to: bigint };
  windows: (WindowRead & { sponsor: SponsorEvents | null })[];
  /** Different senders of the reservations that were not counted apart, over every window. */
  otherSenders: number | null;
  requests: number;
}

/** `A..B`, as `--window` is written. */
export function parseWindow(text: string): { from: bigint; to: bigint } {
  const match = /^(\d+)\.\.(\d+)$/.exec(text);
  if (!match)
    throw new InputError('--window must be two block numbers, such as 34312425..34333687.');
  const [from, to] = [BigInt(match[1] as string), BigInt(match[2] as string)];
  if (to <= from) throw new InputError('--window must end after it starts.');
  return { from, to };
}

export async function monitorWindow(rpc: Rpc, options: WindowOptions): Promise<WindowReport> {
  const meter = metered(rpc);
  const r = meter.rpc;
  const { sponsor, from, to } = options;
  const bounds = boundaries(from, to);
  const series = await readSeries(r, {
    payer: sponsor,
    bounds,
    ...(options.sponsorEvents === false
      ? {}
      : {
          sponsorEvents: {
            address: sponsor,
            separate: new Set((options.separate ?? []).map((h) => h.toLowerCase())),
          },
        }),
  });
  const times = { from: await blockTime(r, from), to: await blockTime(r, to) };
  return {
    schemaVersion: 1,
    host: rpc.host,
    sponsor,
    from,
    to,
    windowBlocks: 1000n,
    times,
    windows: series.windows.map((w, i) => ({ ...w, sponsor: series.sponsor?.[i] ?? null })),
    otherSenders: series.otherSenders,
    requests: meter.total(),
  };
}

/** What a window run asks of the endpoint: the balances, the logs, two block times. */
export function planWindow(from: bigint, to: bigint, sponsorEvents = true): number {
  const k = boundaries(from, to).length - 1;
  return k + 1 + k + (sponsorEvents ? k : 0) + 2;
}
