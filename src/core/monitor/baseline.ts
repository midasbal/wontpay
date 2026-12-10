/**
 * The baseline: what a sponsor looked like when someone reviewed it. A later run compares what it
 * reads with the pins and says what differs. It is a file to commit and review as a diff, so its
 * keys are sorted and nothing in it depends on when or by whom it was written except `madeAt`.
 */
import { InputError } from '../errors.ts';
import { gwei } from '../size/fee.ts';
import { getterOf, type KnownGetter, showRaw } from './known.ts';

export interface Baseline {
  schemaVersion: 1;
  /** A date, `2026-12-10`. */
  madeAt: string;
  block: string;
  chainId: string;
  sponsor: string;
  /**
   * Pinned: a difference is an alert. Keys: `sponsor.codeHash`, `sponsor.implementation`,
   * `sponsor.implementationCodeHash` (a proxy only), `registry.*` the same and `registry.paused`,
   * `vault.maxGasPrice`, and `view.<signature>` for each getter, as the raw return value.
   */
  pins: Record<string, string>;
  /** Every getter that answered when this was written, in the order they are read. */
  views: string[];
  /** The quota view that answered for the accounts given, as `quotaView` reads it. */
  quotaView: { view: string; field?: string } | null;
  /** Printed beside what a run reads, never an alert. */
  information: { locked: string; quota: Record<string, string> };
}

const sorted = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map(sorted)
    : value !== null && typeof value === 'object'
      ? Object.fromEntries(
          Object.entries(value as Record<string, unknown>)
            .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
            .map(([k, v]) => [k, sorted(v)]),
        )
      : value;

/** The file's text: sorted keys, two spaces, one newline at the end. */
export const baselineText = (baseline: Baseline): string =>
  `${JSON.stringify(sorted(baseline), null, 2)}\n`;

const isText = (v: unknown): v is string => typeof v === 'string';
const isRecordOfText = (v: unknown): v is Record<string, string> =>
  typeof v === 'object' && v !== null && Object.values(v).every(isText);

export function parseBaseline(text: string, source: string): Baseline {
  const bad = (why: string): never => {
    throw new InputError(`${source} is not a monitor baseline: ${why}.`);
  };
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return bad('it is not JSON');
  }
  const b = value as Partial<Baseline> | null;
  if (b === null || typeof b !== 'object') return bad('it is not an object');
  if (b.schemaVersion !== 1) return bad('its schemaVersion is not 1');
  for (const key of ['madeAt', 'block', 'chainId', 'sponsor'] as const) {
    if (!isText(b[key])) return bad(`${key} is missing`);
  }
  if (!isRecordOfText(b.pins)) return bad('pins is missing');
  if (!Array.isArray(b.views) || !b.views.every(isText)) return bad('views is missing');
  const info = b.information;
  if (!info || !isText(info.locked) || !isRecordOfText(info.quota))
    return bad('information is missing');
  const quota = b.quotaView;
  if (quota !== null && (typeof quota !== 'object' || !isText(quota?.view))) {
    return bad('quotaView is missing');
  }
  return b as Baseline;
}

export interface Drift {
  pin: string;
  /** null: not pinned, or not there. */
  was: string | null;
  now: string | null;
}

/** Every pin that differs, in the baseline's key order and then any the run read that it did not pin. */
export function compareBaseline(baseline: Baseline, now: Record<string, string>): Drift[] {
  const keys = [...new Set([...Object.keys(baseline.pins), ...Object.keys(now)])].sort();
  const drift: Drift[] = [];
  for (const pin of keys) {
    const was = baseline.pins[pin] ?? null;
    const found = now[pin] ?? null;
    if (was !== found) drift.push({ pin, was, now: found });
  }
  return drift;
}

const short = (hex: string) => (hex.length > 20 ? `${hex.slice(0, 10)}...${hex.slice(-6)}` : hex);

/** A pin's value as a person reads it. */
export function showPin(pin: string, value: string | null, declared: readonly KnownGetter[] = []) {
  if (value === null) return 'nothing (not there)';
  if (pin.startsWith('view.')) return showRaw(getterOf(pin.slice(5), declared).shape, value);
  if (pin === 'vault.maxGasPrice') return gwei(BigInt(value));
  if (pin === 'registry.paused') return showRaw('bool', value);
  return short(value);
}
