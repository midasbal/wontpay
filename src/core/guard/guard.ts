/**
 * `createGuard`: judges a sponsored request against the requests of the same account that are
 * already in flight, and sends it only through the caller's `sign`. The guard never holds a key.
 *
 * What it reads (one block N, the head): the request alone (`preflight`), the receipts of its own
 * open requests, the account's nonces, and, with requests in flight, an ordered replay behind them.
 * What it writes: its ledger, ahead of each effect, so a crash never loses track of a signed request.
 */
import { type Address, type Hex, keccak256, numberToHex } from 'viem';
import { ATLANTIC } from '../chain.ts';
import { InputError, WontpayError } from '../errors.ts';
import { metered } from '../monitor/meter.ts';
import { type PreflightRequest, preflight, suiteFor } from '../preflight.ts';
import { memoRpc } from '../rpc/memo.ts';
import { object, quantity } from '../rpc/parse.ts';
import type { Rpc } from '../rpc/rpc.ts';
import { describeSendError, type SendErrorStory } from '../rpc/send-error.ts';
import { type CheckReport, check } from '../suite/check.ts';
import { KNOWN_VIEWS, quotaView, readQuota } from '../suite/quota.ts';
import {
  parseSponsoredTx,
  recoverSender,
  type SignedSponsoredTx,
  type SponsoredTx,
} from '../tx/sponsored.ts';
import { decide } from './decide.ts';
import {
  checkGuardLedger,
  emptyGuardLedger,
  inFlightOf,
  newEntryId,
  nextNonce,
  viewOf,
} from './ledger.ts';
import { type GuardRecord, recordOf } from './record.ts';
import { type ChainView, settleEntry } from './settle.ts';
import {
  type Decided,
  type DecideInputs,
  type GuardEntry,
  type GuardLedger,
  type GuardLedgerState,
  type GuardRequest,
  type HeldView,
  IN_FLIGHT,
} from './types.ts';
import { guardWording, type WordingFacts } from './wording.ts';

type GuardOptionsQuota = { view: string; field?: string } | null;

/** The values the guard uses when it is not given others. Choices, not measurements (see GUARD.md). */
export const GUARD_DEFAULTS = { maxInFlight: 4, settleAfter: 2, quarantine: 600 } as const;

export interface GuardOptions {
  rpc: Rpc;
  /** The funded payer. */
  sponsor: Address;
  ledger: GuardLedger;
  /** The quota getter, as in a scenario. Left out, the sponsor is asked for the getters wontpay knows. */
  quota?: { view: string; field?: string };
  chainId?: bigint;
  /** More requests than this in flight is a hold, whatever the quota says. A choice, not a measurement. Default 4. */
  maxInFlight?: number;
  /** Blocks past inclusion before a receipt settles an entry. A choice. Default 2. */
  settleAfter?: number;
  /** Seconds a send error that the node does not list stays "may be pending". A choice. Default 600. */
  quarantine?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

export type Decision = Decided & {
  /** The fields judged, with the nonce the guard will use; only for a send. */
  transaction: SponsoredTx | null;
  /** What this answer cost, counted by the requests made for it. */
  requests: number;
  text: string[];
  notSeen: string[];
  /** The same decision as a plain document, with what it read. */
  record: GuardRecord;
};

export interface SubmitResult {
  decision: Decision;
  /** The request as it was written to the ledger; null unless the decision was to send. */
  entry: GuardEntry | null;
  /** What the node's error means, when the send failed. */
  story: SendErrorStory | null;
  /** Requests of the whole submit: the judgement and the send. */
  requests: number;
}

export type Signed = Hex | { raw: Hex };

export interface SettleReport {
  block: bigint;
  entries: GuardEntry[];
  /** What changed, in words. */
  changes: string[];
  requests: number;
}

export interface RecoverReport extends SettleReport {
  /** Signed requests the node does not know; they are sent again only with `rebroadcast`. */
  unknown: GuardEntry[];
  rebroadcast: GuardEntry[];
}

export interface WaitOptions {
  sign: (transaction: SponsoredTx) => Promise<Signed>;
  timeoutMs?: number;
  pollMs?: number;
  onHold?: (decision: Decision) => void;
}

export interface Guard {
  /** `block`: judge at this block, read earlier by the caller, and not at the head. */
  judge(request: GuardRequest, at?: { block?: bigint }): Promise<Decision>;
  submit(
    request: GuardRequest,
    options: { sign: (transaction: SponsoredTx) => Promise<Signed>; block?: bigint },
  ): Promise<SubmitResult>;
  settle(): Promise<SettleReport>;
  recover(options?: { rebroadcast?: boolean }): Promise<RecoverReport>;
  waitFor(
    request: GuardRequest,
    options: WaitOptions,
  ): Promise<SubmitResult & { timedOut: boolean }>;
  /** The ledger as it is now. */
  state(): GuardLedgerState;
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const maxOf = (a: bigint, b: bigint) => (a > b ? a : b);

interface Reads {
  block: bigint;
  at: Hex;
}

export function createGuard(options: GuardOptions): Guard {
  const chainId = options.chainId ?? ATLANTIC.chainId;
  const maxInFlight = options.maxInFlight ?? GUARD_DEFAULTS.maxInFlight;
  const settleAfter = options.settleAfter ?? GUARD_DEFAULTS.settleAfter;
  const quarantine = options.quarantine ?? GUARD_DEFAULTS.quarantine;
  const now = options.now ?? Date.now;
  const pause = options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const stamp = () => new Date(now()).toISOString();
  if (!Number.isInteger(maxInFlight) || maxInFlight < 1) {
    throw new InputError('maxInFlight must be a whole number of at least 1.');
  }
  if (!Number.isInteger(settleAfter) || settleAfter < 1) {
    throw new InputError('settleAfter must be a whole number of blocks, at least 1.');
  }

  let queue: Promise<unknown> = Promise.resolve();
  /** One thing at a time in this process, so two submits cannot take the same nonce. */
  function exclusive<T>(work: () => Promise<T>): Promise<T> {
    const run = queue.then(work, work);
    queue = run.catch(() => undefined);
    return run;
  }

  function load(): GuardLedgerState {
    const found = options.ledger.load();
    if (found === null) return emptyGuardLedger(chainId, options.sponsor, stamp());
    checkGuardLedger(found, { chainId, sponsor: options.sponsor }, 'The guard ledger');
    return found;
  }

  /**
   * The block every read of one judgement is made at: the head, or `pinned`, a block the caller read
   * earlier. A caller that sends several requests in a burst reads the head once and judges all of
   * them at it, so that a request sent a moment ago is still in flight at that block.
   */
  async function head(rpc: Rpc, pinned?: bigint): Promise<Reads> {
    if (pinned !== undefined) return { block: pinned, at: numberToHex(pinned) };
    const header = object(await rpc.result('eth_getBlockByNumber', ['latest', false]), 'block');
    const block = quantity(header.number, 'block number');
    return { block, at: numberToHex(block) };
  }

  /** The quota getter: given, or in the ledger, or the first known one the sponsor answers for. */
  async function quotaOf(rpc: Rpc, state: GuardLedgerState, from: Address, at: Hex) {
    const stored = state.quota
      ? { view: state.quota.view, ...(state.quota.field ? { field: state.quota.field } : {}) }
      : null;
    const given = options.quota ?? stored;
    const candidates = given ? [given] : [...KNOWN_VIEWS];
    for (const candidate of candidates) {
      const view = quotaView(candidate.view, candidate.field, options.sponsor);
      if (view === 'shape' || view === 'field') {
        if (given) throw new InputError(`The quota view "${candidate.view}" is not usable.`);
        continue;
      }
      if (given || (await readQuota(rpc, view, from, at)) !== null) {
        state.quota = { view: candidate.view, field: candidate.field ?? null };
        return { view: candidate.view, ...(candidate.field ? { field: candidate.field } : {}) };
      }
    }
    return null;
  }

  async function latestOf(rpc: Rpc, address: Address, at: Hex): Promise<bigint> {
    return quantity(await rpc.result('eth_getTransactionCount', [address, at]), 'nonce');
  }

  /** Reads the chain for every open entry at block N and moves each as far as the chain says. */
  async function refresh(
    rpc: Rpc,
    state: GuardLedgerState,
    reads: Reads,
    known: Map<string, bigint>,
  ): Promise<string[]> {
    const changes: string[] = [];
    for (const [i, entry] of state.entries.entries()) {
      if (!IN_FLIGHT.has(entry.state) && entry.state !== 'included') continue;
      const key = entry.from.toLowerCase();
      let latest = known.get(key);
      if (latest === undefined) {
        latest = await latestOf(rpc, entry.from, reads.at);
        known.set(key, latest);
      }
      let receipt: ChainView['receipt'] = null;
      let listed: boolean | null = false;
      if (entry.hash === null) {
        listed = false;
      } else {
        const found = await rpc.result('eth_getTransactionReceipt', [entry.hash]);
        if (found !== null) {
          const body = object(found, 'receipt');
          receipt = {
            block: quantity(body.blockNumber, 'block number'),
            blockHash: body.blockHash as Hex,
            status: Number(quantity(body.status, 'status')),
            gasUsed: quantity(body.gasUsed, 'gas used'),
          };
          listed = true;
        } else {
          listed = (await rpc.result('eth_getTransactionByHash', [entry.hash])) !== null;
        }
      }
      const settled = settleEntry(
        entry,
        { block: reads.block, latest, receipt, listed, nowMs: now() },
        { settleAfter, quarantine },
      );
      if (settled.notes.length > 0) {
        state.entries[i] = settled.entry;
        for (const note of settled.notes) changes.push(`${entry.id}: ${note}`);
      } else if (settled.entry.send !== entry.send) {
        state.entries[i] = settled.entry;
      }
    }
    return changes;
  }

  function orderedSuite(
    state: GuardLedgerState,
    request: PreflightRequest,
    quota: GuardOptionsQuota,
  ) {
    const base = suiteFor(request, quota ? { quota, chainId } : { chainId });
    const own = inFlightOf(state, request.from)
      .sort((a, b) => Number(BigInt(a.nonce) - BigInt(b.nonce)))
      .map((entry) => {
        const asked = suiteFor(
          {
            from: entry.from,
            to: entry.to,
            payer: options.sponsor,
            gas: BigInt(entry.gas),
            data: entry.data,
            value: BigInt(entry.value),
            payerData: entry.payerData,
            maxFeePerGas: BigInt(entry.maxFeePerGas),
            maxPriorityFeePerGas: BigInt(entry.maxPriorityFeePerGas),
          },
          { chainId },
        ).steps[0] as (typeof base.steps)[number];
        return { ...asked, name: `in flight ${entry.id}` };
      });
    return { ...base, order: 'sequential' as const, steps: [...own, ...base.steps] };
  }

  async function judgeNow(
    state: GuardLedgerState,
    request: GuardRequest,
    pinned?: bigint,
  ): Promise<{ decision: Decision; inputs: DecideInputs }> {
    const meter = metered(options.rpc);
    const rpc = memoRpc(meter.rpc);
    meter.section('head');
    const reads = await head(rpc, pinned);
    const { block, at } = reads;
    meter.section('quota view');
    const quota = await quotaOf(rpc, state, request.from, at);

    meter.section('alone');
    const asked: PreflightRequest = {
      from: request.from,
      to: request.to,
      payer: options.sponsor,
      gas: request.gas,
      ...(request.data === undefined ? {} : { data: request.data }),
      ...(request.value === undefined ? {} : { value: request.value }),
      ...(request.payerData === undefined ? {} : { payerData: request.payerData }),
      ...(request.maxFeePerGas === undefined ? {} : { maxFeePerGas: request.maxFeePerGas }),
      ...(request.maxPriorityFeePerGas === undefined
        ? {}
        : { maxPriorityFeePerGas: request.maxPriorityFeePerGas }),
    };
    const alone = await preflight(rpc, asked, {
      block,
      chainId,
      ...(quota ? { quota } : { detectQuota: false }),
    });

    meter.section('settle');
    const latest = await latestOf(rpc, request.from, at);
    const known = new Map<string, bigint>([[request.from.toLowerCase(), latest]]);
    const changes = await refresh(rpc, state, reads, known);

    meter.section('nonces');
    const pending = quantity(
      await meter.rpc.result('eth_getTransactionCount', [request.from, 'pending']),
      'nonce',
    );
    const mine = inFlightOf(state, request.from);
    const expected = latest + BigInt(mine.length);
    const foreignPending = pending > expected ? pending - expected : 0n;
    const account = state.accounts[request.from.toLowerCase()] ?? { seen: null };
    state.accounts[request.from.toLowerCase()] = account;
    const firstLook = account.seen === null;
    let foreignIncluded = 0n;
    if (account.seen) {
      const was = BigInt(account.seen.latest);
      const ours = state.entries.filter(
        (e) =>
          same(e.from, request.from) &&
          e.included !== null &&
          BigInt(e.nonce) >= was &&
          BigInt(e.nonce) < latest,
      ).length;
      const moved = latest - was - BigInt(ours);
      foreignIncluded = moved > 0n ? moved : 0n;
    }

    const q = alone.quota;
    const quotaNow = q && q !== 'unreadable' ? q.before : null;
    const simulated = q && q !== 'unreadable' && q.change < 0n ? -q.change : null;
    const tx = alone.transaction;
    const gasBound = tx.gas * tx.maxFeePerGas;

    let ordered: Decided['ordered'] = null;
    if (mine.length > 0 && alone.outcome === 'success') {
      meter.section('ordered replay');
      try {
        const report: CheckReport = await check(
          rpc,
          orderedSuite(state, { ...asked, maxFeePerGas: tx.maxFeePerGas }, quota),
          { block, ...(quota ? {} : { detectQuota: false }) },
        );
        ordered = report.steps.at(-1)?.outcome ?? null;
      } catch (error) {
        if (!(error instanceof WontpayError)) throw error;
        ordered = null;
      }
    }

    const sendError = mine.find((e) => e.state === 'send-error');
    const held: HeldView | null = sendError
      ? {
          id: sendError.id,
          hash: sendError.hash,
          nonce: BigInt(sendError.nonce),
          listed: sendError.send?.listed ?? null,
        }
      : null;
    const inputs: DecideInputs = {
      block,
      alone: alone.outcome,
      quota: quotaNow,
      thisReservation: simulated,
      gasBound,
      inFlight: mine.map(viewOf),
      held,
      foreignPending,
      ordered,
      maxInFlight,
    };
    const decided = decide(inputs);
    const facts: WordingFacts = {
      firstLook,
      foreignIncluded,
      foreign: foreignPending > 0n ? { latest, pending, expected } : null,
      held: sendError
        ? {
            hash: sendError.hash,
            nonce: BigInt(sendError.nonce),
            listed: sendError.send?.listed ?? null,
            error: errorCode(sendError.send?.error ?? null),
          }
        : null,
      waiting: mine.map((e) => ({ hash: e.hash, nonce: BigInt(e.nonce) })),
      settleAfter,
      quarantine,
      reservationFrom: simulated === null ? 'limit' : 'simulation',
    };
    const words = guardWording(decided, facts);
    if (changes.length > 0) {
      words.notSeen.push(...changes.map((c) => `Ledger: ${c}.`));
    }
    account.seen = { block: `${block}`, latest: `${latest}`, pending: `${pending}` };
    options.ledger.save(state);

    const requests = meter.total();
    const next = nextNonce(state, request.from, latest);
    const decision: Decision = {
      ...decided,
      transaction: decided.action === 'send' ? { ...tx, nonce: next } : null,
      requests,
      text: words.text,
      notSeen: words.notSeen,
      record: recordOf(decided, inputs, requests, words.text),
    };
    return { decision, inputs };
  }

  const errorCode = (text: string | null): string | null => {
    if (text === null) return null;
    try {
      const body = JSON.parse(text) as { code?: number; message?: string };
      return typeof body.code === 'number' ? `error ${body.code}` : null;
    } catch {
      return null;
    }
  };

  /** Sends bytes the ledger holds and writes what the node said. Never signs. */
  async function broadcast(
    rpc: Rpc,
    state: GuardLedgerState,
    entry: GuardEntry,
  ): Promise<SendErrorStory | null> {
    const raw = entry.raw as Hex;
    const hash = entry.hash as Hex;
    let story: SendErrorStory | null = null;
    let accepted: boolean | null;
    let error: string | null = null;
    let failure: { code: number; message: string } | Error | null = null;
    try {
      const response = await rpc.request('eth_sendRawTransaction', [raw]);
      if ('error' in response) {
        accepted = false;
        error = JSON.stringify(response.error);
        failure = response.error;
      } else {
        accepted = true;
        if (response.result !== hash) {
          entry.events.push({
            at: stamp(),
            note: `the endpoint answered ${JSON.stringify(response.result)}`,
          });
        }
      }
    } catch (caught) {
      if (!(caught instanceof WontpayError)) throw caught;
      accepted = null;
      error = caught.message;
      failure = caught;
    }
    if (failure === null) {
      entry.state = 'sent';
      entry.send = { accepted: true, error: null, listed: null, at: stamp() };
    } else {
      story = await describeSendError(rpc, failure, {
        hash,
        sponsor: options.sponsor,
        maxFeePerGas: BigInt(entry.maxFeePerGas),
      });
      const state2 = story.listed?.state;
      const listed =
        state2 === 'pending' || state2 === 'included'
          ? true
          : state2 === 'not-listed'
            ? false
            : null;
      entry.state = 'send-error';
      entry.send = { accepted, error, listed, at: stamp() };
      entry.events.push({ at: stamp(), note: story.summary });
    }
    options.ledger.save(state);
    return story;
  }

  /** The bytes must be exactly the request that was judged, and signed by its sender. */
  async function checkSigned(raw: Hex, tx: SponsoredTx, from: Address): Promise<SignedSponsoredTx> {
    let parsed: SignedSponsoredTx;
    try {
      parsed = parseSponsoredTx(raw);
    } catch (error) {
      throw new InputError(
        `The signed bytes are not a sponsored transaction: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    const wrong: string[] = [];
    const compare = (what: string, a: unknown, b: unknown) => {
      if (`${a}`.toLowerCase() !== `${b}`.toLowerCase()) wrong.push(what);
    };
    compare('chainId', parsed.chainId, tx.chainId);
    compare('nonce', parsed.nonce, tx.nonce);
    compare('gas', parsed.gas, tx.gas);
    compare('maxFeePerGas', parsed.maxFeePerGas, tx.maxFeePerGas);
    compare('maxPriorityFeePerGas', parsed.maxPriorityFeePerGas, tx.maxPriorityFeePerGas);
    compare('to', parsed.to, tx.to);
    compare('value', parsed.value, tx.value);
    compare('data', parsed.data, tx.data);
    compare('payer', parsed.payer, tx.payer);
    compare('payerData', parsed.payerData, tx.payerData);
    compare('sender', await recoverSender(parsed), from);
    if (wrong.length > 0) {
      throw new InputError(
        `The signed bytes are not the request that was judged (${wrong.join(', ')} differ). Nothing was sent.`,
      );
    }
    return parsed;
  }

  async function submitNow(
    request: GuardRequest,
    sign: (transaction: SponsoredTx) => Promise<Signed>,
    pinned?: bigint,
  ): Promise<SubmitResult> {
    const state = load();
    const { decision } = await judgeNow(state, request, pinned);
    if (decision.action !== 'send' || decision.transaction === null) {
      return { decision, entry: null, story: null, requests: decision.requests };
    }
    const meter = metered(options.rpc);
    const tx = decision.transaction;
    const entry: GuardEntry = {
      id: newEntryId(state),
      state: 'intent',
      from: request.from,
      to: request.to,
      value: `${tx.value}`,
      data: tx.data,
      payerData: tx.payerData,
      gas: `${tx.gas}`,
      maxFeePerGas: `${tx.maxFeePerGas}`,
      maxPriorityFeePerGas: `${tx.maxPriorityFeePerGas}`,
      nonce: `${tx.nonce}`,
      bound: `${maxOf(tx.gas * tx.maxFeePerGas, decision.numbers.thisReservation ?? 0n)}`,
      judged: {
        block: `${decision.block}`,
        alone: decision.alone,
        reservation:
          decision.record.inputs.thisReservation === null
            ? null
            : decision.record.inputs.thisReservation,
        inFlight: decision.inFlight,
      },
      hash: null,
      raw: null,
      send: null,
      included: null,
      createdAt: stamp(),
      events: [],
    };
    // 1. Intent, with the nonce and the bound, before anything is signed.
    const written = load();
    written.entries.push(entry);
    options.ledger.save(written);
    // 2. The caller signs. A refusal to sign, or other bytes than judged, ends the entry.
    let raw: Hex;
    try {
      const signed = await sign(tx);
      raw = typeof signed === 'string' ? signed : signed.raw;
      await checkSigned(raw, tx, request.from);
    } catch (error) {
      entry.state = 'not-sent';
      entry.events.push({ at: stamp(), note: 'not signed as judged, so nothing was sent' });
      options.ledger.save(written);
      throw error;
    }
    // 3. Signed bytes, on disk, before the send.
    entry.state = 'signed';
    entry.raw = raw;
    entry.hash = keccak256(raw);
    options.ledger.save(written);
    // 4. The send, and what the node said.
    const story = await broadcast(meter.rpc, written, entry);
    return { decision, entry, story, requests: decision.requests + meter.total() };
  }

  async function settleNow(rebroadcast: boolean | null): Promise<RecoverReport> {
    const meter = metered(options.rpc);
    const rpc = memoRpc(meter.rpc);
    const state = load();
    const reads = await head(rpc);
    const changes = await refresh(rpc, state, reads, new Map());
    const sent: GuardEntry[] = [];
    const unknown = state.entries.filter((e) => e.state === 'signed-unknown');
    if (rebroadcast === true) {
      for (const entry of unknown) {
        if (entry.raw === null || entry.hash === null) continue;
        await broadcast(meter.rpc, state, entry);
        changes.push(`${entry.id}: sent the stored bytes again, as asked`);
        sent.push(entry);
      }
    }
    options.ledger.save(state);
    return {
      block: reads.block,
      entries: state.entries,
      changes,
      requests: meter.total(),
      unknown: rebroadcast === true ? [] : unknown,
      rebroadcast: sent,
    };
  }

  return {
    judge: (request, at) =>
      exclusive(async () => {
        const state = load();
        return (await judgeNow(state, request, at?.block)).decision;
      }),
    submit: (request, { sign, block }) => exclusive(() => submitNow(request, sign, block)),
    settle: () => exclusive(() => settleNow(null)),
    recover: (recovery) => exclusive(() => settleNow(recovery?.rebroadcast === true)),
    async waitFor(request, wait) {
      const deadline = now() + (wait.timeoutMs ?? 120_000);
      for (;;) {
        const result = await exclusive(() => submitNow(request, wait.sign));
        if (result.decision.action !== 'hold') return { ...result, timedOut: false };
        wait.onHold?.(result.decision);
        if (now() >= deadline) return { ...result, timedOut: true };
        await pause(wait.pollMs ?? 3000);
        await exclusive(() => settleNow(null));
      }
    },
    state: () => load(),
  };
}
