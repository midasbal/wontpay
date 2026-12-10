/**
 * `explain --why`: the cause of a refusal or a failure, from a transaction hash alone.
 *
 * The request is rebuilt from the mined transaction and judged at the block before it (the state it
 * ran on, if nothing earlier in its block changed it) by the same reasoning `check` uses: the
 * sponsor's decision, the sponsored simulation with the transaction's own fee fields, the gas
 * diagnosis, the sponsor's own preview where it has one, and the quota. What the chain recorded
 * (status, gas used, who was charged by balances) is then compared with that replay. One cause is
 * named when they agree and nothing earlier in the block touches the same accounts; otherwise the
 * answer is "undetermined" or "possibly affected", with what disagreed. A simulation is never the
 * verdict: the receipt is, and the replay only says why.
 */
import { type Address, decodeAbiParameters, type Hex, toFunctionSelector } from 'viem';
import { ATLANTIC } from './chain.ts';
import { CannotJudgeError } from './errors.ts';
import { type ExplainOptions, type Explanation, explainLoaded } from './explain.ts';
import { type Loaded, loadSponsored } from './outcome/attribute.ts';
import type { Outcome, Payer } from './outcome/types.ts';
import { memoRpc } from './rpc/memo.ts';
import { array, type Json } from './rpc/parse.ts';
import type { Rpc } from './rpc/rpc.ts';
import { callBody } from './simulate/calls.ts';
import type { GasFinding } from './simulate/gas.ts';
import { check, type StepReport } from './suite/check.ts';
import type { SponsorPreview } from './suite/preview.ts';
import type { Suite } from './suite/types.ts';

export type CauseKind =
  /** It succeeded: there is nothing to explain. */
  | 'none'
  /** The sponsor's willPay said no. `reason` is the sponsor's own word for it when it has a preview. */
  | 'sponsor-refused'
  /** willPay approves with enough gas and runs out of it at the transaction's limit. */
  | 'will-pay-out-of-gas'
  /** The sponsor approved and the app reverted. `reason` is the app's error where it was read. */
  | 'app-revert'
  /** The sponsor approved, willPay fitted, and the call ran out of gas. */
  | 'call-out-of-gas'
  | 'undetermined';

export interface Cause {
  kind: CauseKind;
  /** The sponsor's decision, or the app's error, as named on chain; null where nothing names it. */
  reason: string | null;
  /** One plain sentence. */
  sentence: string;
}

/** `sponsor-refused:InsufficientBudget`, `call-out-of-gas`: the cause as a short code. */
export const causeCode = (cause: Cause): string =>
  cause.reason === null ? cause.kind : `${cause.kind}:${cause.reason}`;

/** What the app returned when its call reverted. */
export interface AppError {
  /** The first four bytes of the revert data; null when there was none. */
  selector: Hex | null;
  /** `ZeroInput`, `Error`, `Panic`; null for a selector wontpay has no name for. */
  name: string | null;
  text: string;
}

/**
 * Custom errors wontpay can name. A 4-byte selector does not say what the error is called, so
 * this is a list and not a decoder: the organizers' ReferenceApp reverts `run(0)` with ZeroInput
 * (`0xaf458c07`, observed in evidence pack 06). Any other selector is printed as it is.
 */
export const KNOWN_ERRORS = ['ZeroInput()'] as const;

const ERROR_STRING = '0x08c379a0';
const PANIC = '0x4e487b71';

export function decodeAppError(data: Hex | undefined): AppError {
  if (data === undefined || data === '0x') {
    return { selector: null, name: null, text: 'reverted with no data' };
  }
  const selector = data.slice(0, 10) as Hex;
  try {
    if (selector === ERROR_STRING) {
      const [message] = decodeAbiParameters([{ type: 'string' }], `0x${data.slice(10)}`);
      return { selector, name: 'Error', text: `reverted with the message "${message}"` };
    }
    if (selector === PANIC) {
      const [code] = decodeAbiParameters([{ type: 'uint256' }], `0x${data.slice(10)}`);
      return { selector, name: 'Panic', text: `reverted with panic code ${code}` };
    }
  } catch {
    return { selector, name: null, text: `reverted with data ${selector} that does not decode` };
  }
  for (const signature of KNOWN_ERRORS) {
    if (toFunctionSelector(signature) === selector && data.length === 10) {
      const name = signature.slice(0, signature.indexOf('('));
      return { selector, name, text: `reverted with ${signature} (${selector})` };
    }
  }
  return {
    selector,
    name: null,
    text: `reverted with the custom error ${selector}, which wontpay has no name for`,
  };
}

/** What the receipt and the balances showed: the side of the comparison that is the evidence. */
export interface ReceiptSide {
  outcome: Outcome;
  paidBy: Payer;
  status: 0 | 1;
  gasUsed: bigint;
  gasLimit: bigint;
}

/** What replaying the request at the parent block said. */
export interface ReplaySide {
  outcome: Outcome;
  payer: Payer;
  detail: string;
  finding: GasFinding | null;
  preview: SponsorPreview | null;
  paused: boolean | null;
  appError: AppError | null;
}

export interface Agreement {
  agrees: boolean;
  /** What differed, in plain words; empty when they agree. */
  differences: string[];
}

const count = (n: bigint) => n.toLocaleString('en-US');

/** The replay against the receipt. Every difference is listed; any one makes the answer undetermined. */
export function compareWithReceipt(
  receipt: ReceiptSide,
  replay: ReplaySide,
  at: bigint,
): Agreement {
  const differences: string[] = [];
  if (receipt.outcome === 'undetermined') {
    differences.push('the receipt and the balances do not show what happened');
  } else if (replay.outcome !== receipt.outcome) {
    differences.push(
      `replayed at block ${at} the request is ${replay.outcome} (${replay.detail}); the chain shows ${receipt.outcome}`,
    );
  } else if (receipt.paidBy !== 'undetermined' && replay.payer !== receipt.paidBy) {
    differences.push(
      `replayed at block ${at} ${replay.payer} pays; the chain shows ${receipt.paidBy}`,
    );
  }
  const whole = receipt.outcome === 'call-out-of-gas' || replay.finding?.cause === 'sponsor-check';
  if (whole && receipt.outcome !== 'undetermined' && receipt.gasUsed !== receipt.gasLimit) {
    differences.push(
      `an out-of-gas cause uses the whole limit, but the receipt shows ${count(receipt.gasUsed)} of ${count(receipt.gasLimit)} gas used`,
    );
  }
  return { agrees: differences.length === 0, differences };
}

const decisionSentence = (preview: SponsorPreview) =>
  `the sponsor's own preview names it: ${preview.name}`;

/** The one cause, from a replay that agrees with the receipt. */
export function nameCause(receipt: ReceiptSide, replay: ReplaySide, at: bigint): Cause {
  const where = `replayed at block ${at}`;
  switch (receipt.outcome) {
    case 'success':
      return {
        kind: 'none',
        reason: null,
        sentence: `It succeeded: there is nothing to explain (${where}, the request was approved and the call succeeded).`,
      };
    case 'app-revert': {
      const error = replay.appError;
      const named = error?.name ?? null;
      return {
        kind: 'app-revert',
        reason: named,
        sentence: `The sponsor approved and the app's call ${error ? error.text : 'reverted'} (${where}). The sponsor paid and the quota was used.`,
      };
    }
    case 'call-out-of-gas': {
      const fix = replay.finding?.suggestedGas;
      return {
        kind: 'call-out-of-gas',
        reason: null,
        sentence: `The sponsor approved and willPay fitted, but the gas limit ${count(receipt.gasLimit)} does not cover the call, which ran out of gas (${where}); the sponsor paid and the quota was used${fix ? `. Asked again at ${count(fix)}, the node says it succeeds` : ''}.`,
      };
    }
    case 'refused': {
      const { preview, finding } = replay;
      if (finding?.cause === 'sponsor-check') {
        const note =
          preview?.approved === true
            ? ", although the sponsor's own preview says Approved: a preview is a view and cannot know how much gas willPay needs"
            : '';
        return {
          kind: 'will-pay-out-of-gas',
          reason: null,
          sentence: `The gas limit ${count(receipt.gasLimit)} covers the transaction but not the sponsor's willPay, which ran out of gas and so refused (${where})${note}. The sender paid and no quota was used.${finding.suggestedGas ? ` Asked again at ${count(finding.suggestedGas)}, the node says the sponsor approves and the call succeeds.` : ''}`,
        };
      }
      if (preview && !preview.approved) {
        return {
          kind: 'sponsor-refused',
          reason: preview.name,
          sentence: `The sponsor refused: ${decisionSentence(preview)} (${where}). The sender paid and no quota was used.`,
        };
      }
      if (replay.paused === true) {
        return {
          kind: 'sponsor-refused',
          reason: 'Paused',
          sentence: `The sponsor refused because it was paused (paused() returned true, ${where}). The sender paid.`,
        };
      }
      if (preview?.approved === true) {
        return {
          kind: 'undetermined',
          reason: null,
          sentence: `willPay refused, but the sponsor's own preview says Approved and gas is not the cause (${where}): nothing names the reason.`,
        };
      }
      return {
        kind: 'sponsor-refused',
        reason: null,
        sentence: `The sponsor refused (${where}); this sponsor has no preview that names the reason, so only that willPay said no is known. The sender paid.`,
      };
    }
    default:
      return {
        kind: 'undetermined',
        reason: null,
        sentence: `The chain data does not show what happened (${where}).`,
      };
  }
}

/** Transactions earlier in the same block that may have changed the state this one ran on. */
export interface EarlierInBlock {
  /** How many ran before this one in the block. */
  before: number;
  /** The ones that involve the sender, the sponsor or the sponsor registry. */
  touching: { hash: Hex; index: number; why: string }[];
}

/**
 * Which earlier transactions of the block could have changed the state. A transaction counts if
 * its sender, recipient or payer is the sender or the sponsor (or the registry that holds the
 * vaults), or if it logged from one of them. It is not replayed: eth_call cannot apply what it
 * did exactly, so it is named and the cause is marked "possibly affected".
 */
export function earlierInBlock(loaded: Loaded): EarlierInBlock {
  const { subject, block, receipts, tx } = loaded;
  const mine = new Set<string>(
    [subject.from, tx.payer, ATLANTIC.sponsorRegistry].map((a) => a.toLowerCase()),
  );
  const logsOf = (hash: Hex) =>
    receipts
      .filter((r) => String(r.transactionHash) === hash)
      .flatMap((r) => array(r.logs, 'logs') as Json[])
      .map((log) => String(log.address).toLowerCase());
  const touching: EarlierInBlock['touching'] = [];
  for (const other of block.filter((t) => t.index < subject.index)) {
    const parties = [other.from, other.to, other.payer].filter((a) => a !== null) as Address[];
    const named = parties.find((a) => mine.has(a.toLowerCase()));
    const logged = logsOf(other.hash).find((a) => mine.has(a));
    const reason = named ? `it involves ${named}` : logged ? `it logged from ${logged}` : null;
    if (reason) touching.push({ hash: other.hash, index: other.index, why: reason });
  }
  return { before: subject.index, touching };
}

export interface Why {
  /** The ordinary explanation of the transaction, unchanged. */
  explanation: Explanation;
  /** The block the request was replayed at: the one before the transaction's. */
  replayedAt: bigint;
  cause: Cause;
  /** The cause as a short code (`sponsor-refused:WrongTarget`). */
  code: string;
  /** `possibly-affected`: earlier transactions in the block touch the same accounts. */
  certainty: 'replayed' | 'possibly-affected' | 'undetermined';
  agreement: Agreement;
  earlier: EarlierInBlock;
  receipt: ReceiptSide;
  /** The replay, as `check` reported it at the parent block. */
  replay: ReplaySide & {
    method: StepReport['method'];
    direct: StepReport['direct'];
    /** The sender's remaining quota at the parent block; null where the sponsor has no readable one. */
    quotaBefore: bigint | 'unreadable' | null;
    caveats: string[];
  };
  caveats: string[];
}

export interface WhyOptions extends ExplainOptions {}

/** The request of a mined transaction, as a one-step scenario judged at the parent block. */
export function suiteOf(loaded: Loaded): Suite {
  const { tx, hash } = loaded;
  if (tx.to === null) {
    throw new CannotJudgeError('This transaction creates a contract: --why does not replay those.');
  }
  return {
    source: `explain --why ${hash}`,
    name: 'the mined request',
    chainId: tx.chainId,
    sponsor: { address: tx.payer, usesNonce: false },
    policy: null,
    order: 'sequential',
    waterLevel: null,
    quota: null,
    watch: [],
    accounts: { sender: loaded.subject.from },
    steps: [
      {
        name: 'the request as mined',
        line: 0,
        from: 'sender',
        to: tx.to,
        value: tx.value,
        data: tx.data,
        payerData: tx.payerData,
        gas: tx.gas,
        maxFeePerGas: tx.maxFeePerGas,
        maxPriorityFeePerGas: tx.maxPriorityFeePerGas,
        willPay: null,
        expect: { outcome: 'success', payer: null, quota: null },
      },
    ],
  };
}

export async function why(given: Rpc, txHash: string, options: WhyOptions = {}): Promise<Why> {
  // The replay asks some of what `explain` asked; an answer pinned to a block is not asked twice.
  const rpc = memoRpc(given);
  const hash = txHash.toLowerCase();
  const loaded = await loadSponsored(rpc, hash as Hex);
  const explanation = await explainLoaded(rpc, loaded, options);
  const at = loaded.number - 1n;

  const report = await check(rpc, suiteOf(loaded), {
    block: at,
    ...(options.selfTestPayer === undefined ? {} : { selfTestPayer: options.selfTestPayer }),
  });
  const step = report.steps[0] as StepReport;

  // The app's own error, only where the sponsor approved and the call reverted.
  let appError: AppError | null = null;
  if (explanation.outcome === 'app-revert') {
    const request = {
      from: loaded.subject.from,
      to: loaded.tx.to as Address,
      data: loaded.tx.data,
      value: loaded.tx.value,
      gas: loaded.tx.gas,
      payer: loaded.tx.payer,
      payerData: loaded.tx.payerData,
    };
    const body = await callBody(rpc, request, `0x${at.toString(16)}`);
    if (body.kind === 'revert') appError = decodeAppError(body.data);
  }

  const receipt: ReceiptSide = {
    outcome: explanation.outcome,
    paidBy: explanation.paidBy,
    status: explanation.receipt.status,
    gasUsed: explanation.fee.gasUsed,
    gasLimit: loaded.tx.gas,
  };
  const replay: ReplaySide = {
    outcome: step.outcome,
    payer: step.payer,
    detail: step.detail,
    finding: step.gas.finding,
    preview: step.preview,
    paused: report.sponsorState.paused,
    appError,
  };
  const agreement = compareWithReceipt(receipt, replay, at);
  const earlier = earlierInBlock(loaded);

  const caveats: string[] = [];
  let cause: Cause;
  let certainty: Why['certainty'];
  if (!agreement.agrees) {
    cause = {
      kind: 'undetermined',
      reason: null,
      sentence: `Undetermined: the replay at block ${at} and the chain disagree. ${agreement.differences.join('; ')}.`,
    };
    certainty = 'undetermined';
    if (earlier.touching.length > 0) {
      caveats.push(
        'Transactions earlier in the block touch the same accounts and may explain the difference.',
      );
    }
  } else {
    cause = nameCause(receipt, replay, at);
    certainty =
      cause.kind === 'undetermined'
        ? 'undetermined'
        : earlier.touching.length > 0
          ? 'possibly-affected'
          : 'replayed';
  }
  if (earlier.touching.length > 0) {
    caveats.push(
      `Possibly affected: ${earlier.touching.length} earlier transaction(s) in this block touch the same sender, sponsor or vault registry (${earlier.touching.map((t) => `index ${t.index}: ${t.why}`).join('; ')}). They are not replayed: eth_call cannot apply what they did exactly, so the state at block ${at} may not be the state this transaction ran on.`,
    );
  }
  if (loaded.tx.accessList.length > 0) {
    caveats.push('The transaction carries an access list, which the replay does not pass.');
  }
  // The gas finding is shown on its own line; the other caveats are the check's own.
  caveats.push(
    ...step.caveats.filter(
      (text) => !explanation.caveats.includes(text) && text !== step.gas.finding?.summary,
    ),
  );

  return {
    explanation,
    replayedAt: at,
    cause,
    code: causeCode(cause),
    certainty,
    agreement,
    earlier,
    receipt,
    replay: {
      ...replay,
      method: step.method,
      direct: step.direct,
      quotaBefore: report.accounts.sender?.quota ?? null,
      caveats: step.caveats,
    },
    caveats,
  };
}
