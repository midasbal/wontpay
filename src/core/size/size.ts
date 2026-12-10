/**
 * Sizing: the lowest gas limit at which the node says the request succeeds and the sponsor pays,
 * with a margin, and the max fee that goes with it. Simulation only: nothing is signed or sent, and
 * nothing here says a send is safe. The design and the measurements behind it are in docs/SIZING.md.
 */
import type { Address, Hex } from 'viem';
import { numberToHex, toFunctionSelector } from 'viem';
import type { AccountState } from '../admission/state.ts';
import { InputError } from '../errors.ts';
import { suiteFor } from '../preflight.ts';
import type { CallResult } from '../rpc/call.ts';
import { readCall } from '../rpc/call.ts';
import type { Rpc } from '../rpc/rpc.ts';
import { callMaxFee, estimateSponsoredGas, type SimRequest } from '../simulate/calls.ts';
import { ESTIMATE_CEILINGS, FALLBACK_GAS, intrinsicGas } from '../simulate/gas.ts';
import { runSequence, type SequenceStep } from '../simulate/sequence.ts';
import { prepare } from '../suite/check.ts';
import { decodeQuota, quotaCalldata } from '../suite/quota.ts';
import type { QuotaView } from '../suite/types.ts';
import { type FeeAdvice, feeRule, GWEI } from './fee.ts';
import { type Gain, type GainReading, readGain } from './gain.ts';
import { type ConditionReading, type Margin, marginRule } from './margin.ts';
import { lowestPassing, readSpots, type Spot } from './search.ts';

export interface SizingRequest {
  from: Address;
  to: Address;
  data: Hex;
  value: bigint;
  /** The sponsor named as payer. */
  payer: Address;
  payerData?: Hex;
}

export interface SizingOptions {
  /** Pin this block instead of the head read at the start. Every probe of the search asks at it. */
  block?: bigint;
  /** Replaces the fee rule (the report then carries the warnings the rule would give). */
  maxFeePerGas?: bigint;
  /** Default 0. */
  maxPriorityFeePerGas?: bigint;
  /** Replaces the margin rule; the report says it is the caller's. */
  margin?: bigint;
  /** Look for where willPay starts to approve (about 14 requests). Default true. */
  window?: boolean;
  /** A quota view, 'find' (the getters wontpay knows, default) or null (none). */
  quota?: QuotaView | 'find' | null;
  /** Set if the policy's willPay reads `ctx.nonce`. */
  usesNonce?: boolean;
  chainId?: bigint;
  selfTestPayer?: Address;
}

export type SizingStatus = 'sized' | 'no-limit-works' | 'not-monotone' | 'unavailable';

export interface SizingReport {
  status: SizingStatus;
  /** Why there is no advice (the status is not `sized`, or the sponsor does not reserve by the limit). */
  withheld: string | null;
  block: { number: bigint; baseFee: bigint };
  sponsor: Address;
  sender: Address;
  boundary: {
    intrinsic: bigint;
    /** Where willPay starts to approve; null when not looked for or not different from success. */
    lowestApproved: bigint | null;
    lowestSuccess: bigint | null;
    /** `app-revert`: the request reverts inside the app at every limit, and that revert is what is sized. */
    callKind: 'success' | 'app-revert';
    /** The highest limit the search started from, and where that came from. */
    searchedUpTo: bigint;
    estimate: bigint | null;
  };
  margin: (Margin & { conditions: ConditionReading[] }) | null;
  advice: {
    gasLimit: bigint;
    maxFeePerGas: bigint;
    maxPriorityFeePerGas: bigint;
    reservation: bigint;
    /** What the sponsor is charged at the price in force (the base fee for a zero tip). */
    priceCharged: bigint;
  } | null;
  fee: FeeAdvice;
  /** The starter kit's own sizing of the same request, for comparison. */
  reference: {
    gasLimit: bigint;
    maxFeePerGas: bigint;
    reservation: bigint;
    /** reference reservation over the advised one. */
    ratio: number;
    limitFactor: number;
    feeFactor: number;
  } | null;
  gain: Gain;
  spot: { gas: bigint; answer: 'success' | 'other' }[];
  /** The sponsor's own cap on the gas limit, when it answers `maxGasLimitPerTx()`. */
  sponsorGasCap: bigint | null;
  quota: { remaining: bigint | null; largestLimit: bigint | null };
  costOfError: {
    /** Below where willPay approves (or below success, if the window was not looked for). */
    tooLow: { upTo: bigint; senderPays: bigint; priceCharged: bigint } | null;
    /** Between approval and success. */
    inWindow: {
      from: bigint;
      to: bigint;
      reservedUpTo: bigint;
      sponsorPaysUpTo: bigint;
    } | null;
    /** Above what is needed. */
    tooHigh: { perThousandGas: bigint; gasUsedAbout: bigint; sponsorPays: bigint } | null;
  };
  /** What this sizing did not cover, each as a sentence. */
  notes: string[];
  requests: number;
}

const SELECTOR_GAS_CAP = toFunctionSelector('maxGasLimitPerTx()');
const word = (hex: Hex): bigint | null =>
  hex.length === 66 && /^0x[0-9a-fA-F]{64}$/.test(hex) ? BigInt(hex) : null;

const pass = (kind: 'success' | 'app-revert', r: CallResult): boolean =>
  kind === 'success'
    ? r.kind === 'ok'
    : r.kind === 'revert' && r.data !== undefined && r.data !== '0x';
/** willPay approved: the call ran, ran out of gas after approval, or reverted with a reason. */
const approved = (r: CallResult): boolean =>
  r.kind === 'ok' ||
  r.kind === 'unknown' ||
  (r.kind === 'revert' && r.data !== undefined && r.data !== '0x');
const ratio = (top: bigint, bottom: bigint): number =>
  bottom === 0n ? 0 : Number((top * 100n) / bottom) / 100;
const ceilDiv = (a: bigint, b: bigint): bigint => (a + b - 1n) / b;

function says(r: CallResult): string {
  switch (r.kind) {
    case 'ok':
      return 'success';
    case 'revert':
      return r.data === '0x' ? 'a revert with no reason' : 'a revert';
    case 'rejected':
      return r.reason;
    default:
      return r.message;
  }
}

export async function sizeGas(
  rpc: Rpc,
  request: SizingRequest,
  options: SizingOptions = {},
): Promise<SizingReport> {
  let requests = 0;
  const counted: Rpc = {
    host: rpc.host,
    request: (method, params) => {
      requests++;
      return rpc.request(method, params);
    },
    result: (method, params) => {
      requests++;
      return rpc.result(method, params);
    },
  };
  for (const [name, value] of [
    ['value', request.value],
    ['margin', options.margin ?? 0n],
  ] as const) {
    if (typeof value !== 'bigint' || value < 0n)
      throw new InputError(`${name} must not be negative.`);
  }

  const payerData = request.payerData ?? '0x';
  const lookedForWindow = options.window !== false;
  const base = suiteFor(
    {
      from: request.from,
      to: request.to,
      payer: request.payer,
      gas: 21_000n,
      data: request.data,
      value: request.value,
      payerData,
    },
    {
      ...(options.usesNonce === true ? { usesNonce: true } : {}),
      ...(options.chainId === undefined ? {} : { chainId: options.chainId }),
    },
  );
  const given = options.quota !== undefined && options.quota !== 'find' ? options.quota : null;
  const suite = given === null ? base : { ...base, quota: given };
  const stage = await prepare(counted, suite, {
    ...(options.block === undefined ? {} : { block: options.block }),
    ...(options.selfTestPayer === undefined ? {} : { selfTestPayer: options.selfTestPayer }),
    detectQuota: options.quota === undefined || options.quota === 'find',
  });
  const { block, at, vault } = stage;
  const sender = stage.accounts.sender as AccountState & { quota: bigint | 'unreadable' | null };
  const view = stage.suite.quota;
  const remaining = typeof sender.quota === 'bigint' ? sender.quota : null;

  const tip = options.maxPriorityFeePerGas ?? 0n;
  const fee = feeRule({
    baseFee: block.baseFee,
    vaultCap: vault.maxGasPrice,
    ...(options.maxFeePerGas === undefined ? {} : { given: options.maxFeePerGas }),
  });
  const maxFee = fee.maxFeePerGas;
  const baseFee = block.baseFee;
  const priceCharged = baseFee + tip < maxFee ? baseFee + tip : maxFee;
  const intrinsic = intrinsicGas(request.data, payerData).required;
  const quotaLimit = remaining === null || maxFee === 0n ? null : remaining / maxFee;

  const empty = (
    status: SizingStatus,
    withheld: string,
    more: Partial<SizingReport['boundary']> = {},
  ): SizingReport => ({
    status,
    withheld,
    block: { number: block.number, baseFee },
    sponsor: request.payer,
    sender: request.from,
    boundary: {
      intrinsic,
      lowestApproved: null,
      lowestSuccess: null,
      callKind: 'success',
      searchedUpTo: 0n,
      estimate: null,
      ...more,
    },
    margin: null,
    advice: null,
    fee,
    reference: null,
    gain: { kind: 'unknown', why: 'not asked', readings: [] },
    spot: [],
    sponsorGasCap: null,
    quota: { remaining, largestLimit: quotaLimit },
    costOfError: { tooLow: null, inWindow: null, tooHigh: null },
    notes: [],
    requests,
  });

  if (fee.withheld !== null) return finish(empty('unavailable', fee.withheld));
  if (sender.exists === false) {
    return finish(
      empty(
        'unavailable',
        'The sender account does not exist on this chain: the node turns the request away (errcode 80004) at every limit.',
      ),
    );
  }
  if (quotaLimit !== null && quotaLimit < intrinsic) {
    return finish(
      empty(
        'no-limit-works',
        `The sender's quota (${remaining} wei) covers at most ${quotaLimit} gas at ${maxFee} wei a gas, below what the request costs before anything runs (${intrinsic}).`,
      ),
    );
  }

  const simulated = (gas: bigint, accessList?: SimRequest['accessList']): SimRequest => ({
    from: request.from,
    to: request.to,
    data: request.data,
    value: request.value,
    gas,
    payer: request.payer,
    payerData,
    ...(accessList === undefined ? {} : { accessList }),
  });
  const fees = { maxFeePerGas: maxFee, maxPriorityFeePerGas: tip };
  const asked = new Map<string, CallResult>();
  const ask = async (gas: bigint, atBlock: Hex = at, list?: SimRequest['accessList']) => {
    const key = `${atBlock}:${gas}:${list === undefined ? '' : JSON.stringify(list)}`;
    const known = asked.get(key);
    if (known) return known;
    const got = await callMaxFee(counted, simulated(gas, list), fees, atBlock);
    asked.set(key, got);
    return got;
  };

  // The node's estimate says where to start: it is not minimal, but it is a limit that ran.
  let estimate: bigint | null = null;
  const effective = baseFee + tip < maxFee ? baseFee + tip : maxFee;
  for (const ceiling of ESTIMATE_CEILINGS) {
    estimate = await estimateSponsoredGas(counted, simulated(ceiling), effective, at);
    if (estimate !== null) break;
  }
  const start = estimate ?? FALLBACK_GAS;
  const clamp = (gas: bigint) => (quotaLimit !== null && quotaLimit < gas ? quotaLimit : gas);
  const ladder = [...new Set([clamp(start), clamp(start * 2n)])].filter((g) => g >= intrinsic);

  let callKind: 'success' | 'app-revert' = 'success';
  let top: bigint | null = null;
  let last: CallResult = { kind: 'unknown', message: 'nothing was asked' };
  for (const gas of ladder) {
    last = await ask(gas);
    if (last.kind === 'rejected') break;
    if (last.kind === 'ok') {
      top = gas;
      break;
    }
    if (last.kind === 'revert' && last.data !== undefined && last.data !== '0x') {
      callKind = 'app-revert';
      top = gas;
      break;
    }
  }
  const searchedUpTo = ladder.at(-1) ?? 0n;
  if (top === null) {
    const quotaBound = quotaLimit !== null && searchedUpTo === quotaLimit;
    const why = `At ${ladder.map((g) => g.toLocaleString('en-US')).join(' and ')} gas the node says: ${says(last)}.${quotaBound ? ` The sender's quota allows at most ${quotaLimit} gas at this fee, so higher limits were not asked.` : ''} No limit shown to work, so none is advised; run wontpay check for the reason.`;
    return finish(
      empty(last.kind === 'rejected' ? 'unavailable' : 'no-limit-works', why, {
        searchedUpTo,
        estimate,
      }),
    );
  }

  const works = async (gas: bigint, atBlock: Hex = at, list?: SimRequest['accessList']) =>
    pass(callKind, await ask(gas, atBlock, list));
  const success = await lowestPassing((gas) => works(gas), intrinsic - 1n, top);

  // Where willPay starts to approve: the question between "refused" and "included".
  let lowestApproved: bigint | null = null;
  if (lookedForWindow && success > intrinsic) {
    const first = await ask(intrinsic);
    if (first.kind === 'revert' && first.data === '0x') {
      const found = await lowestPassing(
        async (gas) => approved(await ask(gas)),
        intrinsic,
        success,
      );
      lowestApproved = found < success ? found : null;
    }
  }

  // The spread: the same boundary under a warm access list and at a later block.
  const conditions: ConditionReading[] = [];
  const boundaryUnder = async (
    name: string,
    atBlock: Hex,
    list?: SimRequest['accessList'],
  ): Promise<ConditionReading> => {
    if (await works(success - 1n, atBlock, list)) {
      return {
        name,
        boundary: null,
        spread: 0n,
        note: 'needs no more (it succeeds one gas lower)',
      };
    }
    if (await works(success, atBlock, list)) {
      return { name, boundary: success, spread: 0n, note: 'the same boundary' };
    }
    if (!(await works(top, atBlock, list))) {
      return {
        name,
        boundary: null,
        spread: 0n,
        note: `not found: it does not succeed at ${top} gas under this condition`,
      };
    }
    const moved = await lowestPassing((gas) => works(gas, atBlock, list), success, top);
    return {
      name,
      boundary: moved,
      spread: moved - success,
      note: `the boundary is ${moved - success} gas higher`,
    };
  };
  const listed = await counted.request('eth_createAccessList', [
    {
      from: request.from,
      to: request.to,
      data: request.data,
      value: numberToHex(request.value),
      gas: numberToHex(success),
      payer: request.payer,
      type: '0x53',
      ...(payerData === '0x' ? {} : { payerData }),
      maxFeePerGas: numberToHex(maxFee),
      maxPriorityFeePerGas: numberToHex(tip),
    },
    at,
  ]);
  const list =
    'result' in listed &&
    typeof listed.result === 'object' &&
    listed.result !== null &&
    Array.isArray((listed.result as { accessList?: unknown }).accessList)
      ? (listed.result as { accessList: NonNullable<SimRequest['accessList']> }).accessList
      : null;
  if (list === null) {
    conditions.push({
      name: 'a warm access list',
      boundary: null,
      spread: 0n,
      note: 'not measured: the node gave no access list',
    });
  } else {
    conditions.push(await boundaryUnder('a warm access list', at, list));
  }
  const head = await counted.request('eth_blockNumber', []);
  const headNumber =
    'result' in head && typeof head.result === 'string' && /^0x[0-9a-f]+$/i.test(head.result)
      ? BigInt(head.result)
      : null;
  if (headNumber !== null && headNumber > block.number) {
    conditions.push(
      await boundaryUnder(`block ${headNumber.toLocaleString('en-US')}`, numberToHex(headNumber)),
    );
  } else {
    conditions.push({
      name: 'a later block',
      boundary: null,
      spread: 0n,
      note: 'not measured: the chain has no newer block than the one pinned',
    });
  }
  const margin = {
    ...marginRule(conditions, options.margin === undefined ? {} : { given: options.margin }),
    conditions,
  };

  // The sponsor's own cap on the gas limit, where it has one: spot checks stay under it.
  const capAnswer = readCall(
    await counted.request('eth_call', [{ to: request.payer, data: SELECTOR_GAS_CAP }, at]),
  );
  const sponsorGasCap = capAnswer.kind === 'ok' ? word(capAnswer.data) : null;

  let advised = success + margin.applied;
  const notes: string[] = [];
  if (sponsorGasCap !== null && advised > sponsorGasCap) {
    advised = sponsorGasCap;
    notes.push(`The advised limit is clamped at the sponsor's own cap, ${sponsorGasCap} gas.`);
  }
  if (quotaLimit !== null && advised > quotaLimit) {
    notes.push(
      `The sender's quota (${remaining} wei) allows at most ${quotaLimit} gas at ${maxFee} wei a gas, so the advised limit is that, not the boundary plus the margin.`,
    );
    advised = quotaLimit;
  }
  if (advised < success) advised = success;

  const above = [advised, ceilDiv(advised * 3n, 2n), advised * 2n, sponsorGasCap ?? 0n]
    .filter((g) => g > 0n && (sponsorGasCap === null || g <= sponsorGasCap))
    .filter((g) => quotaLimit === null || g <= quotaLimit);
  const spots: Spot[] = [{ gas: success, passed: true }];
  for (const gas of [...new Set(above)]) {
    if (gas !== success) spots.push({ gas, passed: await works(gas) });
  }
  const read = readSpots(spots);
  const advisedPassed = spots.find((s) => s.gas === advised)?.passed ?? true;
  const spotAnswers = spots
    .filter((s) => s.gas !== success)
    .map((s) => ({ gas: s.gas, answer: s.passed ? ('success' as const) : ('other' as const) }));
  if (read.ceiling !== null) {
    notes.push(
      `The node stops saying success from ${read.ceiling} gas (a cap of the sponsor, probably: nothing below it fails).`,
    );
  }

  // Does the quota fall with the limit?
  let gain: Gain = {
    kind: 'unknown',
    why: 'the sponsor has no quota view wontpay knows',
    readings: [],
  };
  if (view) {
    const upper = [advised * 2n, sponsorGasCap, quotaLimit].reduce<bigint>(
      (low, bound) => (bound !== null && bound < low ? bound : low),
      advised * 2n,
    );
    if (upper > advised) {
      const step = (gas: bigint): SequenceStep => ({
        request: { ...simulated(gas), to: request.to },
        context: {
          chainId: suite.chainId,
          sender: request.from,
          nonce: sender.nonce,
          gasLimit: gas,
          maxFeePerGas: maxFee,
          maxPriorityFeePerGas: tip,
          calls: [{ to: request.to, value: request.value, data: request.data }],
          payerData,
        },
        quota: { target: view.target, data: quotaCalldata(view, request.from) },
      });
      const ran = await runSequence(
        counted,
        [step(advised), step(upper)],
        { carry: false, gasPrice: effective, rootBalance: sender.balance },
        at,
      );
      const readings: [GainReading, GainReading] = [
        { gas: advised, change: null },
        { gas: upper, change: null },
      ];
      if ('ran' in ran) {
        ran.ran.forEach((r, i) => {
          const before = decodeQuota(view, r.quotaBefore);
          const after = decodeQuota(view, r.quotaAfter);
          const target = readings[i];
          if (target && r.outcome !== 'refused' && before !== null && after !== null) {
            target.change = before - after;
          }
        });
      }
      gain = readGain(readings, { maxFeePerGas: maxFee, priceCharged });
    } else {
      gain = {
        kind: 'unknown',
        why: 'there is no second limit under the caps to compare with',
        readings: [],
      };
    }
  }

  // What the sponsor sets aside per gas of limit: read from the simulation where it could be.
  const rateFor = (fee: bigint, price: bigint): bigint =>
    gain.kind === 'yes' && gain.basis === 'price-charged' ? price : fee;
  const reservation = advised * rateFor(maxFee, priceCharged);
  if (gain.kind === 'yes' && gain.basis !== 'max-fee') {
    notes.push(
      `The simulation sets aside ${gain.basis === 'price-charged' ? 'the limit times the price charged' : `${gain.rate} wei a gas`}, which is below the limit times the max fee (${advised * maxFee} wei). That the sponsor does the same on chain, with a max fee above the base fee, has not been seen for this sponsor: the larger figure is the most it could set aside.`,
    );
  }
  const nodePrice = block.gasPrice;
  const kitFee = nodePrice !== null && nodePrice > GWEI ? nodePrice : GWEI;
  const kitLimit = estimate === null ? null : ceilDiv(estimate * 12n, 10n);
  const reference =
    kitLimit === null || nodePrice === null
      ? null
      : {
          gasLimit: kitLimit,
          maxFeePerGas: kitFee,
          reservation: kitLimit * rateFor(kitFee, priceCharged),
          ratio: ratio(kitLimit * rateFor(kitFee, priceCharged), reservation),
          limitFactor: ratio(kitLimit, advised),
          feeFactor: ratio(rateFor(kitFee, priceCharged), rateFor(maxFee, priceCharged)),
        };

  let status: SizingStatus = 'sized';
  let withheld: string | null = null;
  if (read.hole !== null || !advisedPassed) {
    status = 'not-monotone';
    withheld = read.hole
      ? `The node says success at ${success} gas and again above ${read.hole.gas}, but not at ${read.hole.gas}: the answer is not a threshold in the gas limit here, so no limit is advised. Use the node's estimate${estimate === null ? '' : ` (${estimate})`}.`
      : `The node says success at ${success} gas but not at ${advised}, the boundary plus the margin: no limit is advised.`;
  } else if (gain.kind === 'no') {
    withheld = `This sponsor does not reserve quota by the gas limit (${gain.why}): a smaller limit saves nothing here and only adds the risk of a refusal. Use the node's estimate${estimate === null ? '' : ` (${estimate} gas)`}.`;
  }
  const advice =
    status === 'sized' && gain.kind !== 'no'
      ? {
          gasLimit: advised,
          maxFeePerGas: maxFee,
          maxPriorityFeePerGas: tip,
          reservation,
          priceCharged,
        }
      : null;
  if (advice !== null && remaining !== null && reservation > remaining) {
    notes.push(`The reservation ${reservation} wei is above the sender's quota ${remaining} wei.`);
  }

  const report: SizingReport = {
    status,
    withheld,
    block: { number: block.number, baseFee },
    sponsor: request.payer,
    sender: request.from,
    boundary: {
      intrinsic,
      lowestApproved,
      lowestSuccess: success,
      callKind,
      searchedUpTo,
      estimate,
    },
    margin,
    advice,
    fee,
    reference,
    gain,
    spot: spotAnswers,
    sponsorGasCap,
    quota: { remaining, largestLimit: quotaLimit },
    costOfError: {
      tooLow: {
        upTo: (lowestApproved ?? success) - 1n,
        senderPays: ((lowestApproved ?? success) - 1n) * priceCharged,
        priceCharged,
      },
      inWindow:
        lowestApproved === null
          ? null
          : {
              from: lowestApproved,
              to: success - 1n,
              reservedUpTo: (success - 1n) * rateFor(maxFee, priceCharged),
              sponsorPaysUpTo: (success - 1n) * priceCharged,
            },
      tooHigh: {
        perThousandGas: 1_000n * rateFor(maxFee, priceCharged),
        gasUsedAbout: success,
        sponsorPays: success * priceCharged,
      },
    },
    notes,
    requests,
  };
  return finish(report);

  function finish(r: SizingReport): SizingReport {
    const lines = [...r.notes, ...fee.warnings];
    if (r.margin !== null) {
      lines.push(
        r.margin.source === 'given'
          ? `The margin ${r.margin.applied.toLocaleString('en-US')} gas is the one given, not the rule's.`
          : `The boundary was measured under ${r.margin.conditions.length} conditions (${r.margin.conditions.map((c) => c.name).join(', ')}); the largest spread was ${r.margin.observed} gas. The margin ${r.margin.applied.toLocaleString('en-US')} gas is ${r.margin.source === 'floor' ? `the fixed floor of ${r.margin.floor.toLocaleString('en-US')} gas, which is above the measured spread: a floor is a precaution (one cold account access), not a measurement` : 'the measured spread'}.`,
      );
    }
    lines.push(
      'It does not cover a first write to an empty storage slot (20,000 gas under the usual schedule) that another transaction could cause before this one is included, a different input (another request has its own boundary), a sponsor or app that changed after this block, or any other transaction that lands first.',
      'Simulation only: nothing was sent, the order of the node and the chain at inclusion may differ, and the outcome inside the stretch between approval and success is the node\'s reading ("out of gas"); it was seen on chain once, on the ChallengeSponsor (evidence/challenge/08c-sizing-out-of-gas), and is not assumed for another sponsor.',
    );
    if (r.boundary.lowestApproved === null && lookedForWindow) {
      lines.push(
        'Approval and success begin at the same limit here: there is no stretch between them.',
      );
    }
    if (!lookedForWindow) {
      lines.push(
        'Where willPay starts to approve was not looked for (--no-window): the refusal cost below is bounded by the success boundary, not by approval.',
      );
    }
    return { ...r, notes: lines, requests };
  }
}
