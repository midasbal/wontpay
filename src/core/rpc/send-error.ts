/**
 * What an error from the node means, and what to do about it. The meaning of each code is in
 * `NODE_ERRORS` with where we saw it: a cause is stated plainly only when we saw the error ourselves.
 * A rule that comes from the specification, whose error text we have not seen, is said to come from
 * the specification, every time.
 */
import { type Address, formatUnits, type Hex } from 'viem';
import { readVault, type VaultState } from '../admission/state.ts';
import { CapabilityError, RateLimitError, WontpayError } from '../errors.ts';
import { listingOf } from '../evidence/observe.ts';
import { formatAmount } from '../explain.ts';
import type { Rpc } from './rpc.ts';

export type SendErrorKind =
  | 'sender-not-found'
  | 'vault-below-water-level'
  | 'fee-above-vault-cap'
  | 'payer-without-vault'
  /** 165 where the vault could not tell which of its two meanings applies. */
  | 'gas-price-above-cap-or-no-vault'
  | 'withdrawal-pending'
  | 'rate-limited'
  | 'out-of-gas'
  | 'value-not-covered'
  | 'generic-execution-failure'
  | 'method-unavailable'
  | 'fee-below-base-fee'
  | 'revert'
  /** The failure did not come from the node's answer: a dropped connection, a timeout. */
  | 'no-answer'
  | 'unrecognised';

/**
 * `observed`: we saw the error ourselves. `specification`: the rule is the specification's, and the
 * node's own error text for it has not been seen by us.
 */
export interface Seen {
  mark: 'observed' | 'specification';
  /** Where, in words a reader can follow into this repository. */
  where: string;
}

export interface NodeError {
  code: number;
  /** Matched against the message; null when the code alone decides. */
  text: RegExp | null;
  kind: SendErrorKind;
  /** The node's own name for it, where it has one. */
  name: string;
  meaning: string;
  seen: Seen[];
}

const PACK_07 = 'send, evidence/challenge/07-free-rejection, step 1';
const OVERLAY = 'simulation, evidence/overlay-validation/README.md';

/**
 * Every error code we have a statement about. A code or text that is not here is returned as
 * `unrecognised`, verbatim, and never read as one of these.
 */
export const NODE_ERRORS: readonly NodeError[] = [
  {
    code: -32600,
    text: /errcode: 80004\b/,
    kind: 'sender-not-found',
    name: 'INVALID_ACCOUNT_ADDRESS',
    meaning: 'the sender account does not exist on chain (it has never held a balance)',
    seen: [{ mark: 'observed', where: 'send, evidence/rehearsal/faucet-sponsor, step 4' }],
  },
  {
    code: -32600,
    text: /errcode: 164\b/,
    kind: 'vault-below-water-level',
    name: 'TX_SPONSOR_BELOW_WATER_LEVEL',
    meaning: "the sponsor's vault holds less than the node's water level",
    seen: [
      { mark: 'observed', where: `${OVERLAY}; test/fixtures/check-admission-withdrawal.json` },
    ],
  },
  {
    code: -32600,
    text: /errcode: 165\b/,
    kind: 'gas-price-above-cap-or-no-vault',
    name: 'TX_SPONSOR_GASPRICE_TOO_HIGH',
    meaning:
      "the request's max fee is above the vault's maximum gas price, or the payer has no vault (its maximum is 0)",
    seen: [
      {
        mark: 'observed',
        where: `${PACK_07} (21 gwei against a cap of 20); test/fixtures/check-admission-fees.json`,
      },
      {
        mark: 'observed',
        where:
          'simulation, payer without a vault: our run of the unfunded sponsor, test/fixtures/check-admission-unfunded.json',
      },
    ],
  },
  {
    code: -32600,
    text: /errcode: 166\b/,
    kind: 'withdrawal-pending',
    name: 'TX_SPONSOR_WITHDRAW_PENDING',
    meaning: "the sponsor's vault has a withdrawal waiting to be claimed",
    seen: [{ mark: 'observed', where: OVERLAY }],
  },
  {
    code: -32011,
    text: null,
    kind: 'rate-limited',
    name: 'cu limit exceeded',
    meaning: 'the endpoint is limiting requests per second',
    seen: [
      {
        mark: 'observed',
        where: 'a receipt poll on the public endpoint, 2026-12-07; test/unit/rpc.test.ts',
      },
    ],
  },
  {
    code: -32015,
    text: null,
    kind: 'out-of-gas',
    name: 'The execution has run out of gas.',
    meaning: 'the gas limit given to the call ran out before the call finished',
    seen: [
      {
        mark: 'observed',
        where: 'simulation, test/fixtures/check-ref-gas.json; not seen at a send',
      },
    ],
  },
  {
    code: -32029,
    text: null,
    kind: 'value-not-covered',
    name: 'The caller does not have enough funds for value transfer.',
    meaning: "the sender's balance does not cover the value the request carries",
    seen: [
      {
        mark: 'observed',
        where:
          'simulation, a request with a value of 1 PROS from an account without it; test/unit/rpc.test.ts',
      },
    ],
  },
  {
    code: -32013,
    text: null,
    kind: 'generic-execution-failure',
    name: 'Generic execution failure.',
    meaning:
      'the node gives no reason; in our runs it came from a call whose caller could not afford its own gas',
    seen: [
      {
        mark: 'observed',
        where:
          'simulation, test/fixtures/check-admission-fees.json: the text; the cause is our reading of when it appeared',
      },
    ],
  },
  {
    code: -32012,
    text: null,
    kind: 'method-unavailable',
    name: 'Method is not available on this public endpoint.',
    meaning: 'the endpoint does not offer the method (we saw it for debug_traceTransaction)',
    seen: [{ mark: 'observed', where: 'the public endpoint, debug_traceTransaction' }],
  },
  {
    code: 3,
    text: null,
    kind: 'revert',
    name: 'execution reverted',
    meaning:
      'in a simulation: willPay refused, or ran out of gas, or the call reverted; the node answers all three alike',
    seen: [
      {
        mark: 'observed',
        where: 'simulation, most fixtures; never at a send, which is not simulated',
      },
    ],
  },
];

export interface ListedAfter {
  /** `not-listed`: the node does not know the hash. `pending`: it lists it and no block holds it. */
  state: 'not-listed' | 'pending' | 'included' | 'unreadable';
  block?: bigint;
  reason?: string;
}

export interface SendErrorStory {
  code: number;
  message: string;
  kind: SendErrorKind;
  /** The node's own name for it, when the table has one. */
  name: string | null;
  /** What the table says the error means, before anything was read for this request. */
  meaning: string;
  seen: Seen[];
  /** `observed` when we saw this error ourselves; `specification` for a rule we know only from it. */
  mark: 'observed' | 'specification' | 'none';
  at: 'send' | 'simulation';
  /**
   * `nobody`: not included, so nobody paid. `unknown`: the error does not say, or the node lists
   * the transaction after all; `listed` tells which.
   */
  whoPays: 'nobody' | 'unknown';
  /** One or two sentences a person can act on. */
  summary: string;
  /** What to change, with numbers read from the chain where it needs them; null if nothing helps. */
  fix: string | null;
  /** What was read from the vault to decide between meanings. */
  vault: { locked: bigint; maxGasPrice: bigint | null } | null;
  /** Asked after a send error, when a hash was given; null when not asked. */
  listed: ListedAfter | null;
  /** True while the node lists the transaction as pending: it can hold the sender's nonce. */
  nonceMayBeHeld: boolean;
}

export interface DescribeOptions {
  /** The signed transaction's hash: the node is asked whether it still lists it. */
  hash?: Hex;
  /** The sponsor named in the request: its vault is read where that tells the meanings apart. */
  sponsor?: Address;
  /** The request's max fee, to compare with the vault's cap. */
  maxFeePerGas?: bigint;
  /** The base fee of the block the request was meant for: to name a fee below it. */
  baseFee?: bigint;
  /** Default `send`. A simulation sent nothing. */
  at?: 'send' | 'simulation';
}

const gweiText = (wei: bigint) => `${formatUnits(wei, 9)} gwei`;

/** The table entry for an error, or null. The first whose code and text both match. */
export function lookupNodeError(error: { code: number; message: string }): NodeError | null {
  return (
    NODE_ERRORS.find(
      (entry) =>
        entry.code === error.code &&
        (entry.text === null || entry.text.test(String(error.message))),
    ) ?? null
  );
}

/** A node error is `{code, message}`; the library's own errors for a limit or a missing method are too. */
export function nodeErrorOf(
  error: { code: number; message: string } | Error,
): { code: number; message: string } | null {
  if ('code' in error && typeof error.code === 'number') {
    return { code: error.code, message: String(error.message) };
  }
  if (error instanceof RateLimitError) return { code: -32011, message: error.message };
  if (error instanceof CapabilityError) return { code: -32012, message: error.message };
  return null;
}

async function readVaultOf(rpc: Rpc, sponsor: Address): Promise<VaultState | null> {
  try {
    return await readVault(rpc, sponsor, 'latest');
  } catch (error) {
    if (error instanceof WontpayError) return null;
    throw error;
  }
}

async function listedAfter(rpc: Rpc, hash: Hex): Promise<ListedAfter> {
  try {
    const listed = await listingOf(rpc, hash);
    if (listed === null) return { state: 'not-listed' };
    return listed.block === null
      ? { state: 'pending' }
      : { state: 'included', block: listed.block };
  } catch (error) {
    if (error instanceof WontpayError) return { state: 'unreadable', reason: error.message };
    throw error;
  }
}

function markOf(seen: Seen[]): SendErrorStory['mark'] {
  if (seen.some((s) => s.mark === 'observed')) return 'observed';
  return seen.length > 0 ? 'specification' : 'none';
}

/**
 * Says what a node error means for this request. Reads the vault (5 requests) only for 164, 165 and
 * 166 and only when `sponsor` is given, and looks the hash up (1 request) only when `hash` is given.
 * Never throws for an error it does not know: that is `unrecognised`, with the node's words.
 */
export async function describeSendError(
  rpc: Rpc,
  error: { code: number; message: string } | Error,
  options: DescribeOptions = {},
): Promise<SendErrorStory> {
  const at = options.at ?? 'send';
  const raw = nodeErrorOf(error) ?? {
    code: 0,
    message: error instanceof Error ? error.message : String(error),
  };
  const entry = lookupNodeError(raw);
  const answered = nodeErrorOf(error) !== null;
  // Our own reading of the specification's rule, from the request and not from the node's text: an
  // error the table does not know, for a request whose max fee is below the base fee it was meant for.
  const belowBase =
    entry === null &&
    answered &&
    options.maxFeePerGas !== undefined &&
    options.baseFee !== undefined &&
    options.maxFeePerGas < options.baseFee;
  const seen: Seen[] = belowBase
    ? [
        {
          mark: 'specification',
          where:
            'the sponsored-transaction proposal: max_fee_per_gas must be at least the block base fee; the real error text was not seen by us',
        },
      ]
    : (entry?.seen ?? []);
  const base: SendErrorStory = {
    code: raw.code,
    message: raw.message,
    kind: belowBase
      ? 'fee-below-base-fee'
      : (entry?.kind ?? (answered ? 'unrecognised' : 'no-answer')),
    name: entry?.name ?? null,
    meaning: belowBase
      ? "the request's max fee is below the block's base fee, which the specification makes invalid"
      : (entry?.meaning ??
        (answered
          ? 'this error is not in the table of errors we have seen'
          : 'the node did not answer')),
    seen,
    mark: markOf(seen),
    at,
    whoPays: 'nobody',
    summary: '',
    fix: null,
    vault: null,
    listed: null,
    nonceMayBeHeld: false,
  };
  const story = await explainEntry(rpc, base, options);
  if (at === 'send' && options.hash !== undefined) {
    story.listed = await listedAfter(rpc, options.hash);
    if (story.listed.state === 'pending') {
      story.nonceMayBeHeld = true;
      story.whoPays = 'unknown';
      story.summary += ` The node still lists ${options.hash} as pending: the sender's nonce may be held, so do not send another transaction from this account until it is included or gone.`;
    } else if (story.listed.state === 'included') {
      story.whoPays = 'unknown';
      story.summary += ` The node lists ${options.hash} in block ${story.listed.block}: the error did not stop it. Run explain on it to see who paid.`;
    } else if (story.listed.state === 'unreadable') {
      story.whoPays = 'unknown';
      story.summary += ` Whether the node lists ${options.hash} could not be read (${story.listed.reason}): look it up before sending again.`;
    } else {
      story.summary += ` The node does not list ${options.hash}.`;
    }
  } else if (at === 'send' && story.kind === 'rate-limited') {
    // Without a hash there is no way to tell whether the send reached the node.
    story.whoPays = 'unknown';
  }
  return story;
}

/** What the vault says about the three funding errors. Pure: the vault is already read. */
export interface FundingCause {
  kind: SendErrorKind;
  /** A sentence about this vault and, where it matters, this request's fee. */
  sentence: string;
  fix: string | null;
  vault: { locked: bigint; maxGasPrice: bigint | null };
}

const vaultOf = (vault: VaultState) => ({ locked: vault.locked, maxGasPrice: vault.maxGasPrice });

/** 165 has two meanings; the vault tells them apart. */
export function gasPriceCause(vault: VaultState, maxFeePerGas?: bigint): FundingCause {
  const cap = vault.maxGasPrice;
  const read = vaultOf(vault);
  if (vault.locked === 0n || cap === 0n) {
    return {
      kind: 'payer-without-vault',
      sentence: `The payer has no funded vault: ${formatAmount(vault.locked)} locked and a maximum gas price of ${cap === null ? 'unknown' : gweiText(cap)}, so every fee is above it.`,
      fix: 'The sponsor must lock funds for this payer in the SponsorRegistry. No max fee fixes it.',
      vault: read,
    };
  }
  if (cap === null) {
    return {
      kind: 'gas-price-above-cap-or-no-vault',
      sentence: `The vault holds ${formatAmount(vault.locked)} but its maximum gas price could not be read, so the two meanings of this error cannot be told apart.`,
      fix: 'Set the max fee low, at or under the base fee, and ask the sponsor for its maximum gas price.',
      vault: read,
    };
  }
  if (maxFeePerGas !== undefined && maxFeePerGas <= cap) {
    return {
      kind: 'gas-price-above-cap-or-no-vault',
      sentence: `The node says the fee is too high, but the request's max fee ${gweiText(maxFeePerGas)} is not above the vault's maximum ${gweiText(cap)} now: the vault may have changed since the node answered, or the node judges it differently.`,
      fix: null,
      vault: read,
    };
  }
  const given =
    maxFeePerGas === undefined ? '' : ` The request's max fee was ${gweiText(maxFeePerGas)}.`;
  return {
    kind: 'fee-above-vault-cap',
    sentence: `The request's max fee is above the vault's maximum gas price of ${gweiText(cap)}.${given} The vault holds ${formatAmount(vault.locked)}, so the payer has a vault: the fee is the cause.`,
    fix: `Sign with a max fee of at most ${gweiText(cap)}.`,
    vault: read,
  };
}

export function waterLevelCause(vault: VaultState): FundingCause {
  const waiting = vault.pendingWithdrawal;
  const held =
    waiting.amount > 0n
      ? ` A withdrawal of ${formatAmount(waiting.amount)} is waiting to be claimed (from block ${waiting.claimableAtBlock}), which can be the reason the vault is low.`
      : '';
  return {
    kind: 'vault-below-water-level',
    sentence: `The vault holds ${formatAmount(vault.locked)}; the water level itself cannot be read from the chain.${held}`,
    fix: 'Nothing in the request changes this. The sponsor has to lock more funds in the registry; use another sponsor until then.',
    vault: vaultOf(vault),
  };
}

export function withdrawalCause(vault: VaultState): FundingCause {
  const waiting = vault.pendingWithdrawal;
  const text =
    waiting.amount > 0n
      ? `${formatAmount(waiting.amount)} is waiting to be claimed (from block ${waiting.claimableAtBlock}).`
      : 'The registry shows no withdrawal waiting now: the node judges the vault as it is now, so it may have been claimed since.';
  return {
    kind: 'withdrawal-pending',
    sentence: text,
    fix: 'Nothing in the request changes this. The sponsor has to claim or cancel the withdrawal; use another sponsor until then.',
    vault: vaultOf(vault),
  };
}

async function explainEntry(
  rpc: Rpc,
  story: SendErrorStory,
  options: DescribeOptions,
): Promise<SendErrorStory> {
  const sent = story.at === 'send';
  const where = sent ? 'The transaction was not included, so nobody paid' : 'Nothing was sent';
  const done = (summary: string, fix: string | null): SendErrorStory => ({
    ...story,
    summary,
    fix,
  });
  const funded = async (
    lead: string,
    cause: (vault: VaultState) => FundingCause,
    unread: string,
    unreadFix: string | null,
  ): Promise<SendErrorStory> => {
    const vault = options.sponsor ? await readVaultOf(rpc, options.sponsor) : null;
    if (vault === null) {
      const why = options.sponsor
        ? 'The vault could not be read.'
        : 'Give the sponsor to read its vault.';
      return done(`${where}. ${lead} ${unread} ${why}`.replace('  ', ' '), unreadFix);
    }
    const found = cause(vault);
    return {
      ...done(`${where}. ${lead} ${found.sentence}`, found.fix),
      kind: found.kind,
      vault: found.vault,
    };
  };

  switch (story.kind) {
    case 'sender-not-found':
      return done(
        `${where}. The sender account does not exist on chain yet.`,
        'Send the account some PROS from a faucet or another account so that it exists, then sign and send again.',
      );
    case 'vault-below-water-level': {
      // Seen by us in a simulation; at a send only others reported it.
      const lead = `The node finds the sponsor vault below its water level${sent ? ' (seen by us only in a simulation, not at a send)' : ''}.`;
      return funded(
        lead,
        waterLevelCause,
        '',
        'Nothing in the request changes this. The sponsor has to lock more funds in the registry.',
      );
    }
    case 'gas-price-above-cap-or-no-vault':
    case 'fee-above-vault-cap':
    case 'payer-without-vault':
      return funded(
        '',
        (vault) => gasPriceCause(vault, options.maxFeePerGas),
        "The request's max fee is above the vault's maximum gas price, or the payer has no vault: this error says both.",
        'Read the sponsor vault (`wontpay check` does) and set the max fee at or below its maximum gas price.',
      );
    case 'withdrawal-pending':
      return funded(
        'The sponsor vault has a pending withdrawal, and the node refuses sponsored requests while it does.',
        withdrawalCause,
        '',
        'Nothing in the request changes this. The sponsor has to claim or cancel the withdrawal.',
      );
    case 'no-answer':
      return {
        ...done(
          sent
            ? `The send failed without an answer from the node: ${story.message}. It may have been sent: do not resend.`
            : `The request failed without an answer from the node: ${story.message}. Nothing was sent.`,
          sent
            ? 'Look the hash up before signing anything else: `wontpay explain` says what became of it.'
            : null,
        ),
        whoPays: sent ? 'unknown' : 'nobody',
      };
    case 'rate-limited':
      return done(
        sent
          ? 'The endpoint limited this request. Whether it reached the node is not known from the error.'
          : 'The endpoint limited this request. Nothing was sent.',
        'Wait a few seconds and ask again. After a send, look the hash up before signing anything else: never send the same transaction twice blind.',
      );
    case 'out-of-gas':
      return done(
        `${where}. The gas limit is too low for the call to finish.`,
        'Raise the gas limit. `wontpay check` asks the node again at a higher limit and names one it approves.',
      );
    case 'value-not-covered':
      return done(
        `${where}. The sender's balance does not cover the value in the request.`,
        'Lower the value, or fund the sender. The sponsor pays fees, never the value.',
      );
    case 'generic-execution-failure':
      return done(
        `${where}. The node gives no reason. In our runs this text came from a call whose caller could not afford its own gas; that is our reading of when it appeared, not something the node says.`,
        'Check that the sender can cover the gas of a call made without a sponsor, then run `wontpay check`.',
      );
    case 'method-unavailable':
      return done(
        `${where}. The endpoint does not offer this method.`,
        'Use an endpoint that offers it, or skip what needs it.',
      );
    case 'fee-below-base-fee':
      return done(
        `${where}. The request's max fee ${gweiText(options.maxFeePerGas ?? 0n)} is below the base fee ${gweiText(options.baseFee ?? 0n)} of the block it was meant for, and the specification makes such a transaction invalid. This is from the specification: the node's error for it is not in our table (${story.message}) and its exact text for this rule has not been seen by us.`,
        `Sign with a max fee of at least ${gweiText(options.baseFee ?? 0n)}, with room for it to rise.`,
      );
    case 'revert':
      return done(
        'The node answers a refusal by willPay, an out-of-gas inside willPay and a revert of the call the same way, so this error alone does not say which.',
        'Run `wontpay check` on the request: it asks again to tell them apart.',
      );
    default:
      return done(
        `${where}. The node answered with an error that is not in the table: ${story.message}`,
        null,
      );
  }
}

/** The error `prove` stores for a refused send is the node's `{code, message}` as JSON text. */
export function parseNodeError(text: string): { code: number; message: string } | null {
  try {
    const found: unknown = JSON.parse(text);
    if (typeof found !== 'object' || found === null) return null;
    const { code, message } = found as { code?: unknown; message?: unknown };
    return typeof code === 'number' && typeof message === 'string' ? { code, message } : null;
  } catch {
    return null;
  }
}

/** Starts the note `prove` saves about what an error means; the pack shows it as recorded. */
export const MEANING_NOTE = 'What the error means: ';

/** The story as one line for a note: what it means, and what to change. */
export function meaningNote(story: SendErrorStory): string {
  return `${MEANING_NOTE}${story.summary}${story.fix === null ? '' : ` To change it: ${story.fix}`}`;
}
