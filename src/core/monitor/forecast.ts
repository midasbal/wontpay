/**
 * The depletion forecast, a pure function of what was read. It gives a range from the fastest and
 * the slowest window against a floor the user chose, and it says so when it does not have enough to
 * say anything. It never gives a date, and never a distance to the water level, which cannot be read.
 */
import { formatAmount } from '../explain.ts';

/** The window's width in blocks: the most `eth_getLogs` answers on the public endpoint. */
export const WINDOW_BLOCKS = 1000n;
/**
 * Clean windows a forecast needs. A chosen number and not a statistic: with fewer, the fastest and
 * the slowest window are one or two transactions, and a range from them says nothing. 8 windows
 * are 8,000 blocks, about two hours at 0.9 s a block.
 */
export const MINIMUM_CLEAN_WINDOWS = 8;

export interface WindowRead {
  /** Exclusive: the window is the blocks after this one, up to and including `end`. */
  start: bigint;
  end: bigint;
  lockedStart: bigint;
  lockedEnd: bigint;
  /** Registry events for this payer in the window. */
  events: { block: bigint; topic0: string }[];
}

export interface Excluded {
  start: bigint;
  end: bigint;
  reason: 'event' | 'rise' | 'short';
  topics: string[];
}

export type Forecast =
  | { kind: 'not-run'; reason: string; text: string }
  | { kind: 'below-floor'; text: string }
  | {
      kind: 'not-enough';
      windows: number;
      clean: number;
      needed: number;
      excluded: Excluded[];
      text: string;
    }
  | { kind: 'no-fall'; windows: number; clean: number; text: string }
  | {
      kind: 'range';
      windows: number;
      clean: number;
      fell: number;
      /** Wei per window of 1,000 blocks. */
      fastest: bigint;
      slowest: bigint;
      headroom: bigint;
      spanSeconds: bigint;
      /** At the fastest rate, rounded down. */
      shortestSeconds: bigint;
      /** At the slowest; null when a window did not fall (there is no upper bound). */
      longestSeconds: bigint | null;
      text: string;
    };

export interface ForecastInput {
  windows: readonly WindowRead[];
  floor: bigint;
  /** Block times of the first window's start and the last window's end, in seconds. */
  startTime: bigint;
  endTime: bigint;
  minimum?: number;
}

/** The sentence every forecast that gives a rate or a time ends with. */
export const SHARED_SLOPE =
  'This is the slope of everyone who uses this sponsor, not of your account; a burst, a deposit or a withdrawal changes it, and it is not a promise.';

const count = (n: bigint | number) => n.toLocaleString('en-US');

/** Rounded down, in one unit: minutes below two hours, hours below 48 hours, else days. */
export function spanText(seconds: bigint): string {
  const unit = (n: bigint, name: string) => `${count(n)} ${name}${n === 1n ? '' : 's'}`;
  if (seconds < 60n) return 'less than a minute';
  if (seconds < 7200n) return unit(seconds / 60n, 'minute');
  if (seconds < 172_800n) return unit(seconds / 3600n, 'hour');
  return unit(seconds / 86_400n, 'day');
}

export function excludedText(excluded: readonly Excluded[], shown = 3): string {
  const part = (e: Excluded) => {
    const where = `blocks ${count(e.start + 1n)} to ${count(e.end)}`;
    if (e.reason === 'short') return `${where} are fewer than ${count(WINDOW_BLOCKS)}`;
    return e.reason === 'event'
      ? `a registry event in ${where} (topic ${e.topics.map((t) => `${t.slice(0, 10)}...`).join(', ')})`
      : `the balance rose in ${where} with no event`;
  };
  const more = excluded.length > shown ? `; and ${excluded.length - shown} more` : '';
  return `${excluded.slice(0, shown).map(part).join('; ')}${more}`;
}

export function forecast(input: ForecastInput): Forecast {
  const { windows, floor } = input;
  const minimum = input.minimum ?? MINIMUM_CLEAN_WINDOWS;
  const last = windows[windows.length - 1];
  const first = windows[0];
  if (!first || !last) {
    return {
      kind: 'not-run',
      reason: 'no windows',
      text: 'Forecast: not run (no history was read).',
    };
  }
  const headroom = last.lockedEnd - floor;
  if (headroom <= 0n) {
    return {
      kind: 'below-floor',
      text: `Forecast: not given, the vault (${formatAmount(last.lockedEnd)}) is not above your floor of ${formatAmount(floor)}.`,
    };
  }
  const excluded: Excluded[] = [];
  const falls: bigint[] = [];
  for (const w of windows) {
    if (w.end - w.start !== WINDOW_BLOCKS) {
      excluded.push({ start: w.start, end: w.end, reason: 'short', topics: [] });
    } else if (w.events.length > 0) {
      excluded.push({
        start: w.start,
        end: w.end,
        reason: 'event',
        topics: [...new Set(w.events.map((e) => e.topic0))],
      });
    } else if (w.lockedEnd > w.lockedStart) {
      excluded.push({ start: w.start, end: w.end, reason: 'rise', topics: [] });
    } else {
      falls.push(w.lockedStart - w.lockedEnd);
    }
  }
  const clean = falls.length;
  if (clean < minimum) {
    const why =
      excluded.length > 0 ? ` (${excluded.length} excluded: ${excludedText(excluded)})` : '';
    return {
      kind: 'not-enough',
      windows: windows.length,
      clean,
      needed: minimum,
      excluded,
      text: `Not enough history: ${clean} clean windows of ${count(WINDOW_BLOCKS)} blocks read, ${minimum} are needed${why}. No forecast.`,
    };
  }
  const blocks = last.end - first.start;
  const seconds = input.endTime - input.startTime;
  if (blocks <= 0n || seconds <= 0n) {
    return {
      kind: 'not-run',
      reason: 'block times',
      text: 'Forecast: not run (the block times of the history are unreadable).',
    };
  }
  const fell = falls.filter((d) => d > 0n);
  const where = `blocks ${count(first.start)} to ${count(last.end)}, about ${spanText(seconds)}`;
  const ordered = [...falls].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const slowest = ordered[0] as bigint;
  const fastest = ordered[ordered.length - 1] as bigint;
  if (fastest === 0n) {
    return {
      kind: 'no-fall',
      windows: windows.length,
      clean,
      text: `The vault did not fall in any of ${clean} clean windows (${where}). There is no rate to forecast from, and that says nothing about the future. ${SHARED_SLOPE}`,
    };
  }
  const toSeconds = (perWindow: bigint) =>
    (headroom * WINDOW_BLOCKS * seconds) / (perWindow * blocks);
  const shortestSeconds = toSeconds(fastest);
  const longestSeconds = slowest === 0n ? null : toSeconds(slowest);
  const lead = `Forecast, from ${clean} windows of ${count(WINDOW_BLOCKS)} blocks (${where}): the vault fell in ${fell.length === clean ? 'every one' : `${fell.length} of them`}, by ${formatAmount(fastest)} at most and ${slowest === 0n ? '0' : formatAmount(slowest)} at least per window.`;
  const lasts =
    longestSeconds === null
      ? `Against your floor of ${formatAmount(floor)} (${formatAmount(headroom)} away), at the fastest rate it lasts at least ${spanText(shortestSeconds)}; there is no upper bound, because the vault did not fall in every window.`
      : `Against your floor of ${formatAmount(floor)} (${formatAmount(headroom)} away), at those rates it lasts between ${spanText(shortestSeconds)} and ${spanText(longestSeconds)}.`;
  return {
    kind: 'range',
    windows: windows.length,
    clean,
    fell: fell.length,
    fastest,
    slowest,
    headroom,
    spanSeconds: seconds,
    shortestSeconds,
    longestSeconds,
    text: `${lead} ${lasts} ${SHARED_SLOPE}`,
  };
}
