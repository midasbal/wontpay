/**
 * The getters monitor knows by name. A sponsor answers some of them and not others (FaucetSponsor
 * has no `paused()`, ChallengeSponsor has no `allowanceOf`), so which ones to read is found once,
 * when a baseline is written, and the baseline lists the ones that answered. A getter written here
 * is pinned as the raw return value and interpreted only to be shown; nothing is decided by what
 * it means. Anything else is declared with `--view`.
 */
import { type Address, type Hex, toFunctionSelector } from 'viem';
import { InputError } from '../errors.ts';
import { readCall } from '../rpc/call.ts';
import type { Rpc } from '../rpc/rpc.ts';

export type Shape = 'address' | 'bool' | 'uint' | 'bytes4' | 'words' | 'raw';

export interface KnownGetter {
  signature: string;
  shape: Shape;
  /** false: the answer changes on its own (the vault's figures) and is read, not pinned. */
  pinned: boolean;
}

export const KNOWN_GETTERS: readonly KnownGetter[] = [
  { signature: 'paused()', shape: 'bool', pinned: true },
  { signature: 'owner()', shape: 'address', pinned: true },
  { signature: 'operator()', shape: 'address', pinned: true },
  { signature: 'registry()', shape: 'address', pinned: true },
  { signature: 'maxGasLimitPerTx()', shape: 'uint', pinned: true },
  { signature: 'allowedTarget()', shape: 'address', pinned: true },
  { signature: 'allowedSelector()', shape: 'bytes4', pinned: true },
  { signature: 'vaultStatus()', shape: 'words', pinned: false },
];

export const VAULT_STATUS = 'vaultStatus()';

/** `--view`: a getter with no arguments. */
const DECLARED = /^[A-Za-z_]\w*\(\)$/;

export function declaredView(signature: string): KnownGetter {
  const trimmed = signature.trim();
  if (!DECLARED.test(trimmed)) {
    throw new InputError(
      `--view must be a getter with no arguments, such as "feeBps()": ${trimmed}`,
    );
  }
  return { signature: trimmed, shape: 'raw', pinned: true };
}

export const getterOf = (signature: string, declared: readonly KnownGetter[] = []): KnownGetter =>
  [...KNOWN_GETTERS, ...declared].find((g) => g.signature === signature) ?? {
    signature,
    shape: 'raw',
    pinned: true,
  };

/** The raw return value of a getter, or null when it reverts, is not there or returns nothing. */
export async function readView(
  rpc: Rpc,
  target: Address,
  signature: string,
  at: Hex,
): Promise<Hex | null> {
  const data = toFunctionSelector(signature);
  const got = readCall(await rpc.request('eth_call', [{ to: target, data }, at]));
  return got.kind === 'ok' && got.data !== '0x' ? (got.data.toLowerCase() as Hex) : null;
}

/** A returned value as a person reads it. Only for showing: pins compare the raw words. */
export function showRaw(shape: Shape, raw: string | null | undefined): string {
  if (raw === null || raw === undefined) return 'nothing (the call fails)';
  const words = raw.length > 2 ? (raw.slice(2).match(/.{1,64}/g) ?? []) : [];
  const first = words[0];
  if (words.length === 1 && first?.length === 64) {
    if (shape === 'address') return `0x${first.slice(24)}`;
    if (shape === 'bool' && /^0{63}[01]$/.test(first))
      return first.endsWith('1') ? 'true' : 'false';
    if (shape === 'uint' || shape === 'raw') return BigInt(`0x${first}`).toString();
    if (shape === 'bytes4') return `0x${first.slice(0, 8)}`;
  }
  return raw.length > 74 ? `${raw.slice(0, 74)}...` : raw;
}
