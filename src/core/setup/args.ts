/** Turns arguments written in a scenario into ABI values, by the type the contract declares. */
import { type AbiParameter, getAddress, isHex, toFunctionSelector } from 'viem';
import { parseAmount } from '../suite/amount.ts';
import type { ArgValue } from './types.ts';

/** Values seen in setup calls, by ABI type. They are the mapping keys the tool can try. */
export type Seen = (type: string, value: string) => void;

export function encodeArg(
  parameter: AbiParameter,
  value: ArgValue,
  fail: (message: string) => never,
  seen: Seen = () => {},
): unknown {
  const { type } = parameter;
  const array = /^(.*)\[(\d*)\]$/.exec(type);
  if (array) {
    if (!Array.isArray(value)) return fail(`${type} needs a list`);
    if (array[2] && value.length !== Number(array[2])) {
      return fail(`${type} needs exactly ${array[2]} values`);
    }
    const element = { ...parameter, type: String(array[1]) };
    return value.map((item) => encodeArg(element, item, fail, seen));
  }
  if (type === 'tuple') {
    const components = 'components' in parameter ? parameter.components : [];
    if (!Array.isArray(value) || value.length !== components.length) {
      const names = components.map((c) => c.name).join(', ');
      return fail(`a struct needs a list of its ${components.length} fields (${names})`);
    }
    return components.map((component, i) => encodeArg(component, value[i] as ArgValue, fail, seen));
  }
  if (Array.isArray(value)) return fail(`${type} needs a single value`);

  if (type === 'address') {
    if (!/^0x[0-9a-fA-F]{40}$/.test(value)) return fail('expected an address or an account name');
    const address = getAddress(value.toLowerCase());
    seen(type, address);
    return address;
  }
  if (type === 'bool') {
    if (value !== 'true' && value !== 'false') return fail('expected true or false');
    return value === 'true';
  }
  if (type === 'string') {
    seen(type, value);
    return value;
  }
  const integer = /^(u?)int(\d*)$/.exec(type);
  if (integer) {
    const negative = !integer[1] && value.startsWith('-');
    const size = parseAmount(negative ? value.slice(1) : value);
    if (size === null) return fail(`${type} must be a number, "<n> gwei" or "<n> PROS"`);
    const number = negative ? -size : size;
    const bits = BigInt(integer[2] || 256);
    const limit = 1n << (integer[1] ? bits : bits - 1n);
    if (number >= limit || number < (integer[1] ? 0n : -limit)) {
      return fail(`${value} does not fit ${type}`);
    }
    seen(type, number.toString());
    return number;
  }
  // `bytes4` is often a function selector, which reads better as its signature.
  if (type === 'bytes4' && value.includes('(')) {
    try {
      const selector = toFunctionSelector(value);
      seen(type, selector);
      return selector;
    } catch {
      return fail(`"${value}" is not a function signature`);
    }
  }
  const bytes = /^bytes(\d*)$/.exec(type);
  if (bytes) {
    if (!isHex(value) || value.length % 2 !== 0) return fail(`${type} must be 0x and whole bytes`);
    if (bytes[1] && value.length !== 2 + 2 * Number(bytes[1])) {
      return fail(`${type} needs exactly ${bytes[1]} bytes`);
    }
    seen(type, value.toLowerCase());
    return value;
  }
  return fail(`arguments of type ${type} are not supported`);
}
