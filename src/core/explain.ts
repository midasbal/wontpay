import {
  type Address,
  encodeFunctionData,
  formatUnits,
  type Hex,
  isHex,
  numberToHex,
  pad,
  parseAbi,
} from 'viem';
import { ATLANTIC } from './chain.ts';
import { CannotJudgeError, InputError, WontpayError } from './errors.ts';
import { type Classification, classify } from './outcome/classify.ts';
import type { BlockTx, Outcome, Payer } from './outcome/types.ts';
import { checkVault, type VaultCheck } from './outcome/vault.ts';
import { readCall } from './rpc/call.ts';
import { address, array, hex, type Json, object, quantity } from './rpc/parse.ts';
import type { Rpc } from './rpc/rpc.ts';
import {
  checkHistory,
  type SelfTestCheck,
  type SelfTestReport,
  selfTest,
} from './rpc/self-test.ts';
import { type Replay, replay } from './simulate/replay.ts';
import {
  fromRpcTransaction,
  recoverSender,
  SPONSORED_TX_TYPE,
  sponsoredTxHash,
} from './tx/sponsored.ts';

const registryAbi = parseAbi(['function lockedBalanceOf(address) view returns (uint256)']);

export interface Explanation {
  txHash: Hex;
  chainId: bigint;
  block: { number: bigint; index: number; transactions: number };
  sender: Address;
  to: Address | null;
  /** The payer named in the transaction. */
  sponsor: Address;
  /** The `payer` field of the receipt. It repeats the transaction; it is not who was charged. */
  receiptPayer: Address;
  receipt: { status: 0 | 1; logs: number; logsFromSponsor: number };
  outcome: Outcome;
  paidBy: Payer;
  /** The account that was charged, or null when undetermined. */
  charged: Address | null;
  fee: { gasUsed: bigint; gasPrice: bigint; amount: bigint };
  decidedBy: Classification['method'];
  /** null when the endpoint's historical state cannot be trusted. */
  senderBalance: { before: bigint; after: bigint; check: Classification['balanceCheck'] } | null;
  vault: { before: bigint; after: bigint; check: VaultCheck } | null;
  /** null when the endpoint cannot be trusted to simulate; `replayOmitted` says why. */
  replay: Replay | null;
  replayOmitted: string | null;
  caveats: string[];
  selfTest: SelfTestReport;
}

export interface ExplainOptions {
  chainId?: bigint;
  selfTestPayer?: Address;
}

export async function explain(
  rpc: Rpc,
  txHash: string,
  options: ExplainOptions = {},
): Promise<Explanation> {
  if (!isHex(txHash) || txHash.length !== 66) {
    throw new InputError('A transaction hash is 0x followed by 64 hex characters.');
  }
  const hash = txHash.toLowerCase() as Hex;

  const found = await rpc.result('eth_getTransactionByHash', [hash]);
  if (found === null) {
    throw new CannotJudgeError(
      'The endpoint knows no transaction with this hash. A rejected transaction is never included and leaves no record, so this can be a rejection or a wrong hash.',
    );
  }
  const json = object(found, 'transaction');
  if (json.type !== SPONSORED_TX_TYPE) {
    throw new InputError(
      `This is a type ${String(json.type)} transaction, not a sponsored (0x53) one. wontpay explains only sponsored transactions.`,
    );
  }
  if (json.blockNumber === null) {
    throw new CannotJudgeError('The transaction is pending: it has not been included yet.');
  }
  const number = quantity(json.blockNumber, 'block number');
  const at = numberToHex(number);
  const before = numberToHex(number - 1n);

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

  const chainId = options.chainId ?? ATLANTIC.chainId;
  const earlier = block.filter((t) => t.from === subject.from && t.index < subject.index).length;
  // The self-test decides what may be believed. It never decides whether there is a verdict.
  const simulation = await attempt(() =>
    selfTest(rpc, {
      chainId,
      ...(options.selfTestPayer === undefined ? {} : { payer: options.selfTestPayer }),
    }),
  );
  const wrongChain = simulation.value?.checks.find((c) => c.name === 'chain' && !c.passed);
  if (wrongChain) throw new CannotJudgeError(`Wrong chain: ${wrongChain.detail}.`);
  const history = await attempt(() =>
    checkHistory(rpc, {
      account: subject.from,
      blockNumber: number - 1n,
      nonce: tx.nonce - BigInt(earlier),
    }),
  );
  const checks: SelfTestCheck[] = [
    ...(simulation.value?.checks ?? [
      { name: 'simulation', passed: false, detail: simulation.error },
    ]),
    history.value ?? { name: 'historical state', passed: false, detail: history.error },
  ];
  const report: SelfTestReport = {
    host: rpc.host,
    payer: options.selfTestPayer ?? (ATLANTIC.faucetSponsor as Address),
    passed: checks.every((c) => c.passed),
    checks,
  };
  const historyServed = history.value?.passed === true;

  const balanceAt = async (blockTag: Hex) =>
    quantity(await rpc.result('eth_getBalance', [subject.from, blockTag]), 'balance');
  const vaultAt = async (blockTag: Hex) => {
    const data = encodeFunctionData({
      abi: registryAbi,
      functionName: 'lockedBalanceOf',
      args: [tx.payer],
    });
    const call = { to: ATLANTIC.sponsorRegistry, data };
    const got = readCall(await rpc.request('eth_call', [call, blockTag]));
    if (got.kind !== 'ok') throw new CannotJudgeError('The sponsor vault balance cannot be read.');
    return quantity(got.data, 'vault balance');
  };
  const balance = historyServed
    ? { before: await balanceAt(before), after: await balanceAt(at) }
    : null;
  // The vault is a cross-check: failing to read it does not take the verdict away.
  const vault = historyServed
    ? (await attempt(async () => ({ before: await vaultAt(before), after: await vaultAt(at) })))
        .value
    : null;
  const code = hex(await rpc.result('eth_getCode', [subject.from, before]), 'code');

  const verdict = classify({ subject, block, balance, senderHasCode: code !== '0x' });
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

  let simulated: Replay | null = null;
  let replayOmitted: string | null = null;
  const failed = checks.filter((c) => !c.passed);
  if (failed.length > 0 || !balance) {
    replayOmitted = `the endpoint failed the self-test (${failed.map((c) => `${c.name}: ${c.detail}`).join('; ')})`;
  } else {
    const replayed = await attempt(() =>
      replay(rpc, {
        tx,
        sender: subject.from,
        blockNumber: number,
        index: subject.index,
        effectiveGasPrice: subject.price,
        senderBalance: balance.before,
      }),
    );
    simulated = replayed.value;
    replayOmitted = replayed.value ? null : replayed.error;
  }

  const logs = array(receipt.logs, 'logs') as Json[];
  const caveats = [...verdict.caveats];
  if (vaultCheck?.status === 'differs')
    caveats.push(`Sponsor vault does not reconcile: ${vaultCheck.reason}.`);
  caveats.push(...(simulated?.caveats ?? []));

  return {
    txHash: hash,
    chainId: tx.chainId,
    block: { number, index: subject.index, transactions: block.length },
    sender: subject.from,
    to: tx.to,
    sponsor: tx.payer,
    receiptPayer: address(receipt.payer, 'receipt payer'),
    receipt: {
      status: subject.status,
      logs: logs.length,
      logsFromSponsor: logs.filter((log) => address(log.address, 'log address') === tx.payer)
        .length,
    },
    outcome: verdict.outcome,
    paidBy: verdict.paidBy,
    charged:
      verdict.paidBy === 'sender' ? subject.from : verdict.paidBy === 'sponsor' ? tx.payer : null,
    fee: { gasUsed: subject.gasUsed, gasPrice: subject.price, amount: verdict.fee },
    decidedBy: verdict.method,
    senderBalance: balance ? { ...balance, check: verdict.balanceCheck } : null,
    vault: vault && vaultCheck ? { ...vault, check: vaultCheck } : null,
    replay: simulated,
    replayOmitted,
    caveats,
    selfTest: report,
  };
}

/** A failed endpoint call becomes a reason; anything else is a bug and is thrown. */
async function attempt<T>(
  action: () => Promise<T>,
): Promise<{ value: T; error: '' } | { value: null; error: string }> {
  try {
    return { value: await action(), error: '' };
  } catch (error) {
    if (!(error instanceof WontpayError)) throw error;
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

export function formatAmount(wei: bigint): string {
  return `${formatUnits(wei, 18)} ${ATLANTIC.symbol}`;
}

/** The verdict as one plain sentence. */
export function summarize(story: Explanation): string {
  const amount = formatAmount(story.fee.amount);
  if (story.paidBy === 'undetermined') {
    return 'Undetermined: the chain data does not show who paid.';
  }
  if (story.sender === story.sponsor) {
    return `The sender paid ${amount}: it named itself as the payer.`;
  }
  switch (story.outcome) {
    case 'success':
      return `The sponsor paid ${amount}: approved, and the call succeeded.`;
    case 'app-revert':
      return `The sponsor paid ${amount}: approved, but the call itself reverted.`;
    case 'refused':
      return `The sender paid ${amount}: the sponsor refused this request.`;
    default:
      return 'Undetermined: the chain data does not show what happened.';
  }
}
