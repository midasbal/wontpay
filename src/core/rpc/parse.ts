import { type Address, getAddress, type Hex, isAddress, isHex } from 'viem';
import { RpcError } from '../errors.ts';

export type Json = Record<string, unknown>;

function bad(what: string): never {
  throw new RpcError(`The endpoint returned an unexpected ${what}.`);
}

export function object(value: unknown, what: string): Json {
  return typeof value === 'object' && value !== null ? (value as Json) : bad(what);
}

export function array(value: unknown, what: string): unknown[] {
  return Array.isArray(value) ? value : bad(what);
}

export function hex(value: unknown, what: string): Hex {
  return typeof value === 'string' && isHex(value) ? value : bad(what);
}

export function quantity(value: unknown, what: string): bigint {
  const text = hex(value, what);
  return text === '0x' ? bad(what) : BigInt(text);
}

export function address(value: unknown, what: string): Address {
  return typeof value === 'string' && isAddress(value, { strict: false })
    ? getAddress(value)
    : bad(what);
}
