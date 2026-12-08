/**
 * Signing without seeing a key. A `Signer` is handed in by whoever holds one; the library only
 * asks it to sign a digest.
 */
import { type Address, type Hex, keccak256, serializeTransaction, toHex } from 'viem';
import { InputError } from '../errors.ts';
import {
  parseSponsoredTx,
  recoverSender,
  type SponsoredTx,
  senderDigest,
  serializeSponsoredTx,
} from './sponsored.ts';

export interface Signature {
  r: bigint;
  s: bigint;
  yParity: 0 | 1;
}

export interface Signer {
  readonly address: Address;
  signHash(hash: Hex): Promise<Signature>;
}

export interface Signed {
  raw: Hex;
  hash: Hex;
}

export async function signSponsoredTx(tx: SponsoredTx, signer: Signer): Promise<Signed> {
  const raw = serializeSponsoredTx({ ...tx, ...(await signer.signHash(senderDigest(tx))) });
  // Parsing again enforces canonical encoding and a low-s signature before anything is sent.
  if ((await recoverSender(parseSponsoredTx(raw))) !== signer.address) {
    throw new InputError('The signature does not recover to the signer address.');
  }
  return { raw, hash: keccak256(raw) };
}

export interface PlainTx {
  chainId: bigint;
  nonce: bigint;
  maxFeePerGas: bigint;
  maxPriorityFeePerGas: bigint;
  gas: bigint;
  to: Address;
  data: Hex;
}

/** An ordinary type 2 transaction that moves no value. */
export async function signPlainTx(tx: PlainTx, signer: Signer): Promise<Signed> {
  const unsigned = {
    type: 'eip1559',
    chainId: Number(tx.chainId),
    nonce: Number(tx.nonce),
    maxFeePerGas: tx.maxFeePerGas,
    maxPriorityFeePerGas: tx.maxPriorityFeePerGas,
    gas: tx.gas,
    to: tx.to,
    data: tx.data,
    value: 0n,
  } as const;
  const { r, s, yParity } = await signer.signHash(keccak256(serializeTransaction(unsigned)));
  const raw = serializeTransaction(unsigned, {
    r: toHex(r, { size: 32 }),
    s: toHex(s, { size: 32 }),
    yParity,
  });
  return { raw, hash: keccak256(raw) };
}
