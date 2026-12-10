/**
 * Reads an included sponsored transaction and works out who paid, from chain data only. `explain`,
 * `prove` and `verify` all judge through here.
 */
import {
  type Address,
  encodeFunctionData,
  type Hex,
  numberToHex,
  pad,
  parseAbi,
  toFunctionSelector,
} from 'viem';
import { ATLANTIC } from '../chain.ts';
import { sponsorAbi } from '../context/payment-context.ts';
import { CannotJudgeError, InputError, RateLimitError, WontpayError } from '../errors.ts';
import { readCall } from '../rpc/call.ts';
import { address, array, hex, type Json, object, quantity } from '../rpc/parse.ts';
import type { Rpc } from '../rpc/rpc.ts';
import {
  fromRpcTransaction,
  recoverSender,
  type SignedSponsoredTx,
  SPONSORED_TX_TYPE,
  sponsoredTxHash,
} from '../tx/sponsored.ts';
import { type Classification, classify } from './classify.ts';
import type { BlockTx } from './types.ts';
import { checkVault, type VaultCheck } from './vault.ts';

const WILL_PAY = toFunctionSelector(sponsorAbi[0]);

const registryAbi = parseAbi(['function lockedBalanceOf(address) view returns (uint256)']);

export interface Loaded {
  hash: Hex;
  tx: SignedSponsoredTx;
  number: bigint;
  receipt: Json;
  receipts: Json[];
  block: BlockTx[];
  subject: BlockTx;
  /** Earlier transactions of the same sender in the same block. */
  earlierBySender: number;
}

/** Fetches a transaction with its block, and checks that the fields really are that transaction. */
export async function loadSponsored(rpc: Rpc, hash: Hex): Promise<Loaded> {
  const found = await rpc.result('eth_getTransactionByHash', [hash]);
  if (found === null) {
    throw new CannotJudgeError(
      'The endpoint knows no transaction with this hash. A rejected transaction is never included and leaves no record, so this can be a rejection or a wrong hash.',
    );
  }
  const json = object(found, 'transaction');
  if (json.type !== SPONSORED_TX_TYPE) {
    if (String(json.input).startsWith(WILL_PAY)) {
      throw new InputError(
        'This is a direct call to willPay: an ordinary transaction, not a sponsored one. Its sender paid for it like any other, and what willPay returned is not recorded on chain.',
      );
    }
    throw new InputError(
      `This is a type ${String(json.type)} transaction, not a sponsored (0x53) one. wontpay explains only sponsored transactions.`,
    );
  }
  if (json.blockNumber === null) {
    throw new CannotJudgeError('The transaction is pending: it has not been included yet.');
  }
  const number = quantity(json.blockNumber, 'block number');
  const at = numberToHex(number);

  const receipt = object(await rpc.result('eth_getTransactionReceipt', [hash]), 'receipt');
  const header = object(await rpc.result('eth_getBlockByNumber', [at, true]), 'block');
  const receipts = array(await rpc.result('eth_getBlockReceipts', [at]), 'block receipts').map(
    (entry) => object(entry, 'receipt'),
  );
  if (header.hash !== receipt.blockHash) {
    throw new CannotJudgeError('The block changed while it was being read. Try again.');
  }
  const block = joinBlock(array(header.transactions, 'transactions'), receipts);
  const subject = block.find((tx) => tx.hash === hash);
  if (!subject?.payer)
    throw new CannotJudgeError('The block data does not contain the transaction.');

  // The endpoint's fields must reproduce the hash and the signature must recover the sender.
  const tx = fromRpcTransaction(json);
  if (sponsoredTxHash(tx) !== hash || (await recoverSender(tx)) !== subject.from) {
    throw new CannotJudgeError('The endpoint returned fields that do not match the transaction.');
  }
  const earlierBySender = block.filter(
    (t) => t.from === subject.from && t.index < subject.index,
  ).length;
  return { hash, tx, number, receipt, receipts, block, subject, earlierBySender };
}

export interface Attribution {
  /** null when the endpoint's historical state cannot be trusted. */
  balance: { before: bigint; after: bigint } | null;
  vault: { before: bigint; after: bigint } | null;
  vaultCheck: VaultCheck | null;
  verdict: Classification;
}

/**
 * An included transaction that failed (status 0), authorized and charged to the sponsor, and used
 * all of its gas limit, is read as a call that ran out of gas. A call that burns all its gas by
 * other means (an invalid opcode, say) looks the same: the caveat says so. Nothing else changes.
 */
export function withOutOfGas(
  verdict: Classification,
  subject: BlockTx,
  limit: bigint,
): Classification {
  if (
    verdict.outcome !== 'app-revert' ||
    verdict.paidBy !== 'sponsor' ||
    subject.status !== 0 ||
    subject.gasUsed !== limit
  ) {
    return verdict;
  }
  return {
    ...verdict,
    outcome: 'call-out-of-gas',
    caveats: [
      ...verdict.caveats,
      'Status 0 with the whole gas limit used is read as a call that ran out of gas; a call that burns all its gas by other means looks the same.',
    ],
  };
}

export async function attribute(
  rpc: Rpc,
  loaded: Loaded,
  historyServed: boolean,
): Promise<Attribution> {
  const { tx, number, subject, block, receipts, hash } = loaded;
  const at = numberToHex(number);
  const before = numberToHex(number - 1n);
  const balanceAt = async (blockTag: Hex) =>
    quantity(await rpc.result('eth_getBalance', [subject.from, blockTag]), 'balance');
  const vaultAt = (blockTag: Hex) => lockedBalance(rpc, tx.payer, blockTag);

  const balance = historyServed
    ? { before: await balanceAt(before), after: await balanceAt(at) }
    : null;
  // The vault is a cross-check: failing to read it does not take the verdict away.
  const vault = historyServed
    ? (await attempt(async () => ({ before: await vaultAt(before), after: await vaultAt(at) })))
        .value
    : null;
  const code = hex(await rpc.result('eth_getCode', [subject.from, before]), 'code');

  const verdict = withOutOfGas(
    classify({ subject, block, balance, senderHasCode: code !== '0x' }),
    subject,
    tx.gas,
  );
  const registryTopic = pad(tx.payer).toLowerCase();
  const vaultCheck = vault
    ? checkVault({
        payer: tx.payer,
        before: vault.before,
        after: vault.after,
        block,
        subject: hash,
        subjectChargedToVault:
          verdict.paidBy === 'undetermined'
            ? null
            : verdict.paidBy === 'sponsor' || subject.from === tx.payer,
        registryEvents: receipts
          .flatMap((r) => array(r.logs, 'logs') as Json[])
          .filter(
            (log) =>
              String(log.address).toLowerCase() === ATLANTIC.sponsorRegistry &&
              String((log.topics as unknown[])[1]).toLowerCase() === registryTopic,
          ).length,
      })
    : null;
  return { balance, vault, vaultCheck, verdict };
}

export async function lockedBalance(rpc: Rpc, payer: Address, at: Hex): Promise<bigint> {
  const data = encodeFunctionData({
    abi: registryAbi,
    functionName: 'lockedBalanceOf',
    args: [payer],
  });
  const call = { to: ATLANTIC.sponsorRegistry, data };
  const got = readCall(await rpc.request('eth_call', [call, at]));
  if (got.kind !== 'ok') throw new CannotJudgeError('The sponsor vault balance cannot be read.');
  return quantity(got.data, 'vault balance');
}

/** A failed endpoint call becomes a reason; anything else is a bug and is thrown. */
export async function attempt<T>(
  action: () => Promise<T>,
): Promise<{ value: T; error: '' } | { value: null; error: string }> {
  try {
    return { value: await action(), error: '' };
  } catch (error) {
    // Being limited says nothing about the chain: it ends the command, not one detail of it.
    if (!(error instanceof WontpayError) || error instanceof RateLimitError) throw error;
    return { value: null, error: error.message };
  }
}

function joinBlock(transactions: unknown[], receipts: Json[]): BlockTx[] {
  const byHash = new Map(receipts.map((r) => [String(r.transactionHash), r]));
  return transactions.map((entry) => {
    const tx = object(entry, 'transaction');
    const receipt = object(byHash.get(String(tx.hash)), 'receipt for every transaction');
    return {
      hash: hex(tx.hash, 'hash'),
      index: Number(quantity(tx.transactionIndex, 'index')),
      type: String(tx.type),
      from: address(tx.from, 'from'),
      to: tx.to === null ? null : address(tx.to, 'to'),
      value: quantity(tx.value, 'value'),
      status: quantity(receipt.status, 'status') === 1n ? 1 : 0,
      gasUsed: quantity(receipt.gasUsed, 'gas used'),
      price: quantity(receipt.effectiveGasPrice, 'gas price'),
      logCount: array(receipt.logs, 'logs').length,
      payer: tx.type === SPONSORED_TX_TYPE ? address(tx.payer, 'payer') : null,
    };
  });
}
