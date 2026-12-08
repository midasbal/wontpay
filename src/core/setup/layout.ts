/**
 * Which slots to read back. The compiler's storage layout names every declared variable; a
 * mapping's entries can only be found for keys we can guess, which are the values that appear in
 * the setup and in the scenario.
 */
import { concatHex, getAddress, type Hex, keccak256, numberToHex, padHex, stringToHex } from 'viem';
import type { StorageEntry, StorageLayout, StorageType } from './types.ts';

/** Elements of a dynamic array, and words of a long string, read in advance. */
const ARRAY_READ = 32;
const STRING_READ = 8;
const SLOT_LIMIT = 2048;

export type KeyKind = 'address' | 'bool' | 'bytes4' | 'bytes32' | 'bytes' | 'string' | 'number';
export type Keys = Record<KeyKind, Set<string>>;

export function emptyKeys(): Keys {
  return {
    address: new Set(),
    bool: new Set(['false', 'true']),
    bytes4: new Set(),
    // The default admin role of access control contracts.
    bytes32: new Set([`0x${'0'.repeat(64)}`]),
    bytes: new Set(),
    string: new Set(),
    number: new Set(['0', '1']),
  };
}

export function keyKind(label: string): KeyKind {
  if (label.startsWith('address') || label.startsWith('contract ')) return 'address';
  if (label === 'bool' || label === 'string' || label === 'bytes') return label;
  if (label === 'bytes4') return 'bytes4';
  if (label.startsWith('bytes')) return 'bytes32';
  return 'number';
}

function typeOf(layout: StorageLayout, id: string): StorageType {
  const type = layout.types?.[id];
  if (!type) throw new Error(`the storage layout does not describe ${id}`);
  return type;
}

/** The slot of `mapping[key]`. */
export function mappingSlot(keyLabel: string, key: string, slot: bigint): bigint {
  const base = numberToHex(slot, { size: 32 });
  const kind = keyKind(keyLabel);
  let encoded: Hex;
  if (kind === 'string') encoded = stringToHex(key);
  else if (kind === 'bytes') encoded = key as Hex;
  else if (kind === 'address') encoded = padHex(getAddress(key), { size: 32 });
  else if (kind === 'bool') encoded = numberToHex(key === 'true' ? 1 : 0, { size: 32 });
  else if (kind === 'number') {
    const signed = keyLabel.startsWith('int');
    encoded = numberToHex(BigInt(key), { size: 32, signed });
  } else encoded = padHex(key as Hex, { size: 32, dir: 'right' });
  return BigInt(keccak256(concatHex([encoded, base])));
}

const dataSlot = (slot: bigint) => BigInt(keccak256(numberToHex(slot, { size: 32 })));
const words = (type: StorageType) => (BigInt(type.numberOfBytes) + 31n) / 32n;

export interface Candidate {
  /** Top level variable the slot belongs to. */
  variable: string;
  slot: bigint;
}

export interface Candidates {
  candidates: Candidate[];
  notCopied: string[];
  /** Arrays and strings whose length is only known after reading them. */
  lengths: { variable: string; slot: bigint; kind: 'array' | 'bytes' }[];
}

export function candidateSlots(layout: StorageLayout, keys: Keys): Candidates {
  const found: Candidates = { candidates: [], notCopied: [], lengths: [] };
  const missing = new Set<string>();

  const walk = (variable: string, path: string, id: string, slot: bigint) => {
    const type = typeOf(layout, id);
    if (found.candidates.length >= SLOT_LIMIT) {
      missing.add(`${variable}: more than ${SLOT_LIMIT} slots in all, the rest are not read`);
      return;
    }
    const add = (at: bigint) => found.candidates.push({ variable, slot: at });

    const elements = (base: string, count: number, start: bigint) => {
      const element = typeOf(layout, base);
      const size = Number(element.numberOfBytes);
      if (element.encoding === 'inplace' && !element.members && !element.base && size <= 16) {
        const slots = Math.ceil(count / Math.floor(32 / size));
        for (let i = 0; i < slots; i += 1) add(start + BigInt(i));
      } else {
        for (let i = 0; i < count; i += 1) {
          walk(variable, `${path}[${i}]`, base, start + BigInt(i) * words(element));
        }
      }
    };

    if (type.encoding === 'mapping') {
      const label = typeOf(layout, String(type.key)).label;
      const known = [...keys[keyKind(label)]];
      if (known.length === 0) {
        missing.add(`${path}: no ${label} key appears in the setup or the scenario`);
      }
      for (const key of known) {
        walk(variable, `${path}[${key}]`, String(type.value), mappingSlot(label, key, slot));
      }
    } else if (type.encoding === 'dynamic_array') {
      add(slot);
      found.lengths.push({ variable, slot, kind: 'array' });
      elements(String(type.base), ARRAY_READ, dataSlot(slot));
    } else if (type.encoding === 'bytes') {
      add(slot);
      found.lengths.push({ variable, slot, kind: 'bytes' });
      for (let i = 0; i < STRING_READ; i += 1) add(dataSlot(slot) + BigInt(i));
    } else if (type.members) {
      for (const member of type.members) {
        walk(variable, `${path}.${member.label}`, member.type, slot + BigInt(member.slot));
      }
    } else if (type.base) {
      const count = Number(/\[(\d+)\]$/.exec(type.label)?.[1] ?? 0);
      if (count > ARRAY_READ) {
        missing.add(`${path}: only the first ${ARRAY_READ} of ${count} elements are read`);
      }
      elements(type.base, Math.min(count, ARRAY_READ), slot);
    } else {
      add(slot);
    }
  };

  for (const entry of layout.storage)
    walk(entry.label, entry.label, entry.type, BigInt(entry.slot));
  found.notCopied = [...missing];
  return found;
}

/** After reading: arrays and strings longer than what was read. */
export function tooLong(lengths: Candidates['lengths'], value: (slot: bigint) => bigint): string[] {
  return lengths.flatMap(({ variable, slot, kind }) => {
    const word = value(slot);
    if (kind === 'array') {
      return word > BigInt(ARRAY_READ)
        ? [`${variable}: ${word} elements, only the first ${ARRAY_READ} are copied`]
        : [];
    }
    // A long string stores 2 x length + 1; a short one keeps its bytes in the slot itself.
    const length = (word & 1n) === 1n ? word >> 1n : 0n;
    return length > BigInt(32 * STRING_READ)
      ? [`${variable}: ${length} bytes, only the first ${32 * STRING_READ} are copied`]
      : [];
  });
}

export interface Place {
  slot: bigint;
  /** Bytes from the right end of the slot, and size of the value. */
  offset: number;
  size: number;
  label: string;
}

/** Finds `name[key].member` in the layout. Returns a message when it cannot. */
export function locate(
  layout: StorageLayout,
  path: string,
  key: (written: string) => string,
): Place | string {
  const parts = /^([A-Za-z_$][\w$]*)((?:\[[^\]]*\]|\.[A-Za-z_$][\w$]*)*)$/.exec(path);
  if (!parts) return 'must look like name, name[key] or name[key].member';
  let entry: StorageEntry | undefined = layout.storage.find((e) => e.label === parts[1]);
  if (!entry) return `there is no variable "${parts[1]}"`;
  let slot = BigInt(entry.slot);
  let offset = entry.offset;
  let id = entry.type;
  for (const [step] of String(parts[2]).matchAll(/\[[^\]]*\]|\.[A-Za-z_$][\w$]*/g)) {
    const type = typeOf(layout, id);
    if (step.startsWith('.')) {
      entry = type.members?.find((m) => m.label === step.slice(1));
      if (!entry) return `${type.label} has no member "${step.slice(1)}"`;
      slot += BigInt(entry.slot);
      offset = entry.offset;
      id = entry.type;
    } else if (type.encoding === 'mapping') {
      const label = typeOf(layout, String(type.key)).label;
      try {
        slot = mappingSlot(label, key(step.slice(1, -1).trim()), slot);
      } catch {
        return `"${step.slice(1, -1)}" is not a ${label}`;
      }
      offset = 0;
      id = String(type.value);
    } else {
      return `${type.label} is not a mapping`;
    }
  }
  const type = typeOf(layout, id);
  const size = Number(type.numberOfBytes);
  if (type.encoding !== 'inplace' || type.members || type.base) {
    return `${type.label} is not a single value; name one of its parts`;
  }
  return { slot, offset, size, label: type.label };
}
