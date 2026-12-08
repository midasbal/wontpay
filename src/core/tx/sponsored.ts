/**
 * Pharos sponsored transaction, type 0x53: `0x53 || rlp([14 fields])`.
 * viem has no such type, so the field layout is written here on top of its RLP, keccak and
 * signature recovery primitives.
 */
import {
  type Address,
  concatHex,
  fromRlp,
  getAddress,
  type Hex,
  hexToBytes,
  isAddress,
  keccak256,
  recoverAddress,
  toHex,
  toRlp,
} from 'viem';
import { InputError } from '../errors.ts';
import { address, array, hex, type Json, quantity } from '../rpc/parse.ts';

export const SPONSORED_TX_TYPE: Hex = '0x53';
const PAYER_MAGIC: Hex = '0x00';
const SECP256K1_N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
const UINT64_MAX = (1n << 64n) - 1n;
const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000';

export interface AccessListEntry {
  address: Address;
  storageKeys: readonly Hex[];
}

export interface SponsoredTx {
  chainId: bigint;
  nonce: bigint;
  maxPriorityFeePerGas: bigint;
  maxFeePerGas: bigint;
  gas: bigint;
  /** null for contract creation */
  to: Address | null;
  value: bigint;
  data: Hex;
  accessList: readonly AccessListEntry[];
  payer: Address;
  payerData: Hex;
}

export interface SignedSponsoredTx extends SponsoredTx {
  yParity: 0 | 1;
  r: bigint;
  s: bigint;
}

type Rlp = Hex | readonly Rlp[];

/** RLP integers are minimal big-endian; zero is the empty string. */
function int(value: bigint): Hex {
  if (value === 0n) return '0x';
  const digits = value.toString(16);
  return `0x${digits.length % 2 ? '0' : ''}${digits}`;
}

function unsignedFields(tx: SponsoredTx): Rlp[] {
  return [
    int(tx.chainId),
    int(tx.nonce),
    int(tx.maxPriorityFeePerGas),
    int(tx.maxFeePerGas),
    int(tx.gas),
    tx.to ?? '0x',
    int(tx.value),
    tx.data,
    tx.accessList.map((entry) => [entry.address, [...entry.storageKeys]]),
    tx.payer,
    tx.payerData,
  ];
}

function checkBounds(tx: SponsoredTx): void {
  for (const name of ['chainId', 'nonce', 'maxPriorityFeePerGas', 'maxFeePerGas', 'gas'] as const) {
    if (tx[name] < 0n || tx[name] > UINT64_MAX) throw new InputError(`${name} must fit in uint64`);
  }
  if (!isAddress(tx.payer, { strict: false }) || tx.payer === ZERO_ADDRESS) {
    throw new InputError('payer must be a non-zero address');
  }
}

function checkSignature(r: bigint, s: bigint): void {
  if (r <= 0n || r >= SECP256K1_N || s <= 0n || s > SECP256K1_N / 2n) {
    throw new InputError('signature values are out of range (low-s required)');
  }
}

export function serializeSponsoredTx(tx: SignedSponsoredTx): Hex {
  checkBounds(tx);
  const fields = [...unsignedFields(tx), int(BigInt(tx.yParity)), int(tx.r), int(tx.s)];
  return concatHex([SPONSORED_TX_TYPE, toRlp(fields)]);
}

export function parseSponsoredTx(raw: Hex): SignedSponsoredTx {
  const fail = (why: string): never => {
    throw new InputError(`Not a valid 0x53 transaction: ${why}`);
  };
  if (!raw.startsWith(SPONSORED_TX_TYPE)) fail('wrong type byte');
  const fields = fromRlp(`0x${raw.slice(4)}`, 'hex') as unknown as Rlp;
  if (!Array.isArray(fields) || fields.length !== 14) fail('expected 14 fields');
  const list = fields as readonly Rlp[];
  const bytes = (i: number): Hex => {
    const field = list[i];
    return typeof field === 'string' ? field : fail(`field ${i + 1} must be a string`);
  };
  const num = (i: number): bigint => (bytes(i) === '0x' ? 0n : BigInt(bytes(i)));
  const addr = (value: Rlp | undefined): Address =>
    typeof value === 'string' && value.length === 42
      ? getAddress(value)
      : fail('addresses must be 20 bytes');

  const accessList = (Array.isArray(list[8]) ? list[8] : fail('access list')).map((entry: Rlp) => {
    if (!Array.isArray(entry) || entry.length !== 2 || !Array.isArray(entry[1])) {
      return fail('access list entry');
    }
    return { address: addr(entry[0]), storageKeys: entry[1] as Hex[] };
  });
  const parity = num(11);
  if (parity !== 0n && parity !== 1n) fail('y_parity must be 0 or 1');

  const tx: SignedSponsoredTx = {
    chainId: num(0),
    nonce: num(1),
    maxPriorityFeePerGas: num(2),
    maxFeePerGas: num(3),
    gas: num(4),
    to: bytes(5) === '0x' ? null : addr(list[5]),
    value: num(6),
    data: bytes(7),
    accessList,
    payer: addr(list[9]),
    payerData: bytes(10),
    yParity: parity === 1n ? 1 : 0,
    r: num(12),
    s: num(13),
  };
  checkSignature(tx.r, tx.s);
  // Rejects non-canonical encodings that the RLP decoder would tolerate.
  if (serializeSponsoredTx(tx) !== raw.toLowerCase()) fail('encoding is not canonical');
  return tx;
}

export function sponsoredTxHash(tx: SignedSponsoredTx): Hex {
  return keccak256(serializeSponsoredTx(tx));
}

export function senderDigest(tx: SponsoredTx): Hex {
  checkBounds(tx);
  return keccak256(concatHex([SPONSORED_TX_TYPE, toRlp(unsignedFields(tx))]));
}

/** Digest an EOA payer signs. It does not cover the call itself. */
export function payerDigest(tx: SponsoredTx, sender: Address): Hex {
  const fields: Rlp[] = [
    int(tx.chainId),
    sender,
    int(tx.nonce),
    int(tx.maxPriorityFeePerGas),
    int(tx.maxFeePerGas),
    int(tx.gas),
  ];
  return keccak256(concatHex([SPONSORED_TX_TYPE, PAYER_MAGIC, toRlp(fields)]));
}

async function recover(hash: Hex, r: bigint, s: bigint, yParity: number): Promise<Address> {
  checkSignature(r, s);
  return recoverAddress({
    hash,
    signature: { r: toHex(r, { size: 32 }), s: toHex(s, { size: 32 }), yParity },
  });
}

export function recoverSender(tx: SignedSponsoredTx): Promise<Address> {
  return recover(senderDigest(tx), tx.r, tx.s, tx.yParity);
}

/** For a payer without code, `payerData` is `r || s || y_parity` over the payer digest. */
export async function recoverEoaPayer(tx: SponsoredTx, sender: Address): Promise<Address> {
  const data = hexToBytes(tx.payerData);
  const parity = data[64];
  if (data.length !== 65 || (parity !== 0 && parity !== 1)) {
    throw new InputError('an EOA payer signature is r || s || y_parity, 65 bytes');
  }
  const r = BigInt(toHex(data.slice(0, 32)));
  const s = BigInt(toHex(data.slice(32, 64)));
  return recover(payerDigest(tx, sender), r, s, parity);
}

/** Rebuilds the transaction from an `eth_getTransactionByHash` result. */
export function fromRpcTransaction(json: Json): SignedSponsoredTx {
  if (json.type !== SPONSORED_TX_TYPE) throw new InputError('not a 0x53 transaction');
  const parity = quantity(json.v, 'v');
  if (parity !== 0n && parity !== 1n) throw new InputError('unexpected v value');
  return {
    chainId: quantity(json.chainId, 'chainId'),
    nonce: quantity(json.nonce, 'nonce'),
    maxPriorityFeePerGas: quantity(json.maxPriorityFeePerGas, 'maxPriorityFeePerGas'),
    maxFeePerGas: quantity(json.maxFeePerGas, 'maxFeePerGas'),
    gas: quantity(json.gas, 'gas'),
    to: json.to === null ? null : address(json.to, 'to'),
    value: quantity(json.value, 'value'),
    data: hex(json.input, 'input'),
    accessList: array(json.accessList ?? [], 'access list').map((raw) => {
      const entry = raw as Json;
      return {
        address: address(entry.address, 'access list address'),
        storageKeys: array(entry.storageKeys, 'storage keys').map((k) => hex(k, 'storage key')),
      };
    }),
    payer: address(json.payer, 'payer'),
    payerData: hex(json.payerData, 'payerData'),
    yParity: parity === 1n ? 1 : 0,
    r: quantity(json.r, 'r'),
    s: quantity(json.s, 's'),
  };
}
