/** Plain JSON, one canonical spelling of it, and a comparison that names what differs. */
import { type Hex, keccak256, stringToHex } from 'viem';
import type { PlainSnapshot, Plan } from './types.ts';

const asText = (_: string, value: unknown) => (typeof value === 'bigint' ? `${value}` : value);

export const toPlain = <T>(value: unknown): T => JSON.parse(JSON.stringify(value, asText)) as T;

export const toFile = (value: unknown): string => `${JSON.stringify(value, asText, 2)}\n`;

/** Sorted keys, no spaces, integers as decimal strings. */
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (typeof value === 'object' && value !== null) {
    const record = value as Record<string, unknown>;
    const fields = Object.keys(record)
      .filter((key) => record[key] !== undefined)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonical(record[key])}`);
    return `{${fields.join(',')}}`;
  }
  return typeof value === 'bigint' ? `"${value}"` : JSON.stringify(value);
}

export const commitmentHash = (plan: Plan, snapshot: PlainSnapshot): Hex =>
  keccak256(stringToHex(canonical({ plan, snapshot })));

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

/** Every place where two documents differ. Hex letter case does not count. */
export function differences(claimed: unknown, actual: unknown, path: string): string[] {
  if (isRecord(claimed) && isRecord(actual)) {
    const keys = new Set([...Object.keys(claimed), ...Object.keys(actual)]);
    return [...keys].flatMap((key) => differences(claimed[key], actual[key], `${path}.${key}`));
  }
  const spell = (v: unknown) => {
    const text = v === undefined ? 'nothing' : canonical(v);
    return /^"0x[0-9a-fA-F]*"$/.test(text) ? text.toLowerCase() : text;
  };
  return spell(claimed) === spell(actual)
    ? []
    : [`${path}: the pack says ${spell(claimed)}, found ${spell(actual)}`];
}
