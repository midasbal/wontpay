import { type Address, formatUnits, type Hex, isHex } from 'viem';
import { ATLANTIC } from './chain.ts';
import { CannotJudgeError, InputError } from './errors.ts';
import { attempt, attribute, type Loaded, loadSponsored } from './outcome/attribute.ts';
import type { Classification } from './outcome/classify.ts';
import type { Outcome, Payer } from './outcome/types.ts';
import type { VaultCheck } from './outcome/vault.ts';
import { address, array, type Json } from './rpc/parse.ts';
import type { Rpc } from './rpc/rpc.ts';
import {
  checkHistory,
  type SelfTestCheck,
  type SelfTestReport,
  selfTest,
} from './rpc/self-test.ts';
import { type Replay, replay } from './simulate/replay.ts';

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
  const loaded = await loadSponsored(rpc, txHash.toLowerCase() as Hex);
  return explainLoaded(rpc, loaded, options);
}

/** `explain` for a transaction that is already loaded (`--why` loads it once and uses it twice). */
export async function explainLoaded(
  rpc: Rpc,
  loaded: Loaded,
  options: ExplainOptions = {},
): Promise<Explanation> {
  const { tx, number, receipt, block, subject, hash } = loaded;

  const chainId = options.chainId ?? ATLANTIC.chainId;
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
      nonce: tx.nonce - BigInt(loaded.earlierBySender),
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

  const { balance, vault, vaultCheck, verdict } = await attribute(rpc, loaded, historyServed);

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

export function formatAmount(wei: bigint): string {
  return `${formatUnits(wei, 18)} ${ATLANTIC.symbol}`;
}

/** Significant digits kept by `formatRounded`. A fee is never worth more. */
const ROUNDED_DIGITS = 9;

/**
 * For tables of estimates: rounded to 9 significant digits, so that a 1 wei value beside a fee
 * prints as 0.00053477 and not 0.000534770000000001. A value of fewer digits is exact, and what was
 * paid is never rounded: that is shown with `formatAmount`.
 */
export function formatRounded(wei: bigint): string {
  const size = wei < 0n ? -wei : wei;
  const drop = Math.max(0, size.toString().length - ROUNDED_DIGITS);
  const unit = 10n ** BigInt(drop);
  const rounded = ((size + unit / 2n) / unit) * unit;
  return `${wei < 0n ? '-' : ''}${formatUnits(rounded, 18)} ${ATLANTIC.symbol}`;
}

/**
 * For an upper bound ("at most", a worst case): the same 9 significant digits, rounded up, so that
 * what is shown is never below what could be charged. 534770000000001 wei prints as
 * 0.000534770001 PROS, where `formatRounded` shows the estimate 0.00053477 PROS.
 */
export function formatRoundedUp(wei: bigint): string {
  const size = wei < 0n ? -wei : wei;
  const drop = Math.max(0, size.toString().length - ROUNDED_DIGITS);
  const unit = 10n ** BigInt(drop);
  // Up is towards +infinity: a negative bound loses digits instead.
  const rounded = wei < 0n ? -((size / unit) * unit) : ((size + unit - 1n) / unit) * unit;
  return `${formatUnits(rounded, 18)} ${ATLANTIC.symbol}`;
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
    case 'call-out-of-gas':
      return `The sponsor paid ${amount}: approved, but the call ran out of gas.`;
    case 'refused':
      return `The sender paid ${amount}: the sponsor refused this request.`;
    default:
      return 'Undetermined: the chain data does not show what happened.';
  }
}
