/** Reads the chain state that decides whether a sponsored transaction can be included at all. */
import { type Address, encodeFunctionData, type Hex, numberToHex, parseAbi } from 'viem';
import { ATLANTIC } from '../chain.ts';
import { CannotJudgeError, CapabilityError } from '../errors.ts';
import { readCall } from '../rpc/call.ts';
import { array, hex, object, quantity } from '../rpc/parse.ts';
import type { Rpc } from '../rpc/rpc.ts';

const registryAbi = parseAbi([
  'function lockedBalanceOf(address) view returns (uint256)',
  'function withdrawalOf(address) view returns (uint256, uint256)',
]);

/** EIP-1967: every proxy call reads it, so it shows up in every access list. */
export const IMPLEMENTATION_SLOT: Hex =
  '0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc';

/** A block number as hex, or `latest`. */
export type BlockTag = Hex | 'latest';

export interface AccountState {
  address: Address;
  /** null when the endpoint does not say and balance, nonce and code are all empty. */
  exists: boolean | null;
  balance: bigint;
  nonce: bigint;
  codeHash: Hex;
}

export const EMPTY_CODE_HASH = '0xc5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470';

export async function readAccount(rpc: Rpc, address: Address, at: Hex): Promise<AccountState> {
  const proof = object(await rpc.result('eth_getProof', [address, [], at]), 'account proof');
  const balance = quantity(proof.balance, 'balance');
  const nonce = quantity(proof.nonce, 'nonce');
  const codeHash = hex(proof.codeHash, 'code hash');
  const used = balance > 0n || nonce > 0n || codeHash !== EMPTY_CODE_HASH;
  // `isExist` is a Pharos addition to the standard proof.
  const exists = typeof proof.isExist === 'boolean' ? proof.isExist : used ? true : null;
  return { address, exists, balance, nonce, codeHash };
}

export interface VaultState {
  payer: Address;
  locked: bigint;
  /** null when the slot cannot be located on this endpoint. */
  maxGasPrice: bigint | null;
  pendingWithdrawal: { amount: bigint; claimableAtBlock: bigint };
}

async function registryCall(rpc: Rpc, data: Hex, at: BlockTag): Promise<Hex> {
  const got = readCall(await rpc.request('eth_call', [{ to: ATLANTIC.sponsorRegistry, data }, at]));
  if (got.kind !== 'ok') throw new CannotJudgeError('The sponsor vault cannot be read.');
  return got.data;
}

/**
 * The registry has no getter for `max_gasprice`. It sits in the slot after the locked balance, and
 * the access list of `lockedBalanceOf` names that slot. The value found there must equal what the
 * getter returns, or the layout has changed and the price is reported as unknown.
 */
async function readMaxGasPrice(rpc: Rpc, data: Hex, locked: bigint, at: BlockTag) {
  let list: unknown;
  try {
    list = await rpc.result('eth_createAccessList', [{ to: ATLANTIC.sponsorRegistry, data }, at]);
  } catch (error) {
    if (error instanceof CapabilityError) return null;
    throw error;
  }
  const entry = array(object(list, 'access list').accessList, 'access list')
    .map((item) => object(item, 'access list entry'))
    .find((item) => String(item.address).toLowerCase() === ATLANTIC.sponsorRegistry);
  const slots = array(entry?.storageKeys, 'storage keys').filter(
    (key) => key !== IMPLEMENTATION_SLOT,
  );
  if (slots.length !== 1) return null;
  const slot = BigInt(hex(slots[0], 'storage key'));
  const read = async (index: bigint) => {
    const key = numberToHex(index, { size: 32 });
    const params = [ATLANTIC.sponsorRegistry, key, at];
    return quantity(await rpc.result('eth_getStorageAt', params), 'storage value');
  };
  if ((await read(slot)) !== locked) return null;
  return read(slot + 1n);
}

export async function readVault(rpc: Rpc, payer: Address, at: BlockTag): Promise<VaultState> {
  const args = [payer] as const;
  const lockedData = encodeFunctionData({
    abi: registryAbi,
    functionName: 'lockedBalanceOf',
    args,
  });
  const locked = quantity(await registryCall(rpc, lockedData, at), 'locked balance');
  const withdrawal = await registryCall(
    rpc,
    encodeFunctionData({ abi: registryAbi, functionName: 'withdrawalOf', args }),
    at,
  );
  if (withdrawal.length !== 130)
    throw new CannotJudgeError('The pending withdrawal is unreadable.');
  return {
    payer,
    locked,
    maxGasPrice: await readMaxGasPrice(rpc, lockedData, locked, at),
    pendingWithdrawal: {
      amount: BigInt(withdrawal.slice(0, 66)),
      claimableAtBlock: BigInt(`0x${withdrawal.slice(66)}`),
    },
  };
}
