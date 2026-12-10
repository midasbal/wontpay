/**
 * Why a request that does not come out as a clean success may be a gas limit problem, and what
 * limit would work. It asks the node again at a sufficient limit: if the answer changes, gas was
 * the cause. Read-only; nothing is signed or sent.
 */
import type { Address, Hex } from 'viem';
import { formatUnits } from 'viem';
import { ATLANTIC } from '../chain.ts';
import type { PaymentContext } from '../context/payment-context.ts';
import type { CallResult } from '../rpc/call.ts';
import type { Rpc } from '../rpc/rpc.ts';
import {
  type Authorization,
  callBody,
  callGasPrice,
  directWillPay,
  estimateSponsoredGas,
  type SimRequest,
} from './calls.ts';

/** What a transaction costs before anything in it runs. */
const BASE_GAS = 21_000n;

export interface Intrinsic {
  /** 21,000 and the data and payerData at 4 gas a zero byte and 16 a nonzero byte. */
  standard: bigint;
  /** 21,000 and 10 gas a token of the data, a zero byte being 1 token and a nonzero byte 4. */
  floor: bigint;
  /** What the gas limit must reach: the larger of the two. */
  required: bigint;
}

function weigh(hex: Hex) {
  const bytes = hex.slice(2).match(/../g) ?? [];
  const zeros = bytes.filter((byte) => byte === '00').length;
  return { zeros: BigInt(zeros), others: BigInt(bytes.length - zeros) };
}

/**
 * Observed on the Atlantic node by eth_call, at the gas where it stops answering "out of gas":
 * the data counts at the standard rates and also against a floor of 10 gas a token; payerData
 * counts at the standard rates only, and is not part of the floor. The two combine as a maximum
 * (six boundary pairs, one limit answered "out of gas" and the next not; see docs/PREFLIGHT.md).
 */
export function intrinsicGas(data: Hex, payerData: Hex): Intrinsic {
  const d = weigh(data);
  const p = weigh(payerData);
  const standard = BASE_GAS + 4n * (d.zeros + p.zeros) + 16n * (d.others + p.others);
  const floor = BASE_GAS + 10n * (d.zeros + 4n * d.others);
  return { standard, floor, required: standard > floor ? standard : floor };
}

export type GasCause =
  /** Below what the request costs before anything runs. Cannot be sent as it is. */
  | 'below-intrinsic'
  /** Enough for that, not for the sponsor's willPay. Refused; the sender pays. */
  | 'sponsor-check'
  /** Enough for willPay, not for the call. The sponsor pays and the quota is used. */
  | 'call'
  /** The sponsor refuses the limit itself, and approves a lower one. */
  | 'too-high';

/** A gas limit problem, found by asking the node again at another limit. */
export interface GasFinding {
  cause: GasCause;
  /** In plain words, for a person. */
  summary: string;
  /** The gas limit that was judged. */
  limit: bigint;
  /** What the request costs before anything runs. */
  intrinsic: bigint;
  /** A limit at which the node, asked again, gives a clean success; null if none was found. */
  suggestedGas: bigint | null;
}

/** Asked first: the usual per-call caps fit under it. Then a larger one for heavy calls. */
export const ESTIMATE_CEILINGS = [200_000n, 2_000_000n] as const;
/** Added to the node's estimate before asking again. */
export const MARGIN = { numerator: 11n, denominator: 10n } as const;
/** When the node gives no estimate, this is asked instead. */
export const FALLBACK_GAS = 200_000n;

const count = (n: bigint) => n.toLocaleString('en-US');
const coins = (wei: bigint) => `${formatUnits(wei, 18)} ${ATLANTIC.symbol}`;

export interface GasInput {
  request: SimRequest;
  context: PaymentContext;
  payer: Address;
  effectivePrice: bigint;
  maxFeePerGas: bigint;
  senderBalance: bigint;
  at: Hex;
  intrinsic: Intrinsic;
  /** The node's sponsored simulation, as answered. */
  sponsored: CallResult;
  body: CallResult;
  direct: Authorization | null;
  /** The direct willPay answer rules, not the node's sponsored form. */
  directDecides: boolean;
  /**
   * With `directDecides`: the node's simulation with the request's own fee fields, which reads
   * whether the request fits in its gas limit. Absent where the node's simulation cannot be used.
   */
  fit?: CallResult;
}

export interface GasDiagnosis {
  finding: GasFinding | null;
  /** The node's sponsored estimate, at a limit where the request runs. */
  estimate: bigint | null;
  /** The limit the node was asked again at; null if it was not asked. */
  askedAt: bigint | null;
}

/** The node's sponsored estimate, asked at a limit that lets the request run, or null. */
async function findEstimate(rpc: Rpc, input: GasInput): Promise<bigint | null> {
  const { request, effectivePrice, at, direct } = input;
  for (const ceiling of ESTIMATE_CEILINGS) {
    const estimate = await estimateSponsoredGas(
      rpc,
      { ...request, gas: ceiling },
      effectivePrice,
      at,
    );
    if (estimate !== null) return estimate;
    // willPay has refused at full gas: more gas cannot change a refusal, so one try is enough.
    if (direct === 'refused') return null;
  }
  return null;
}

/** Whether the whole request succeeds at this limit, asked the way the verdict was reached. */
async function succeedsAt(rpc: Rpc, input: GasInput, gas: bigint): Promise<boolean> {
  const { request, context, payer, effectivePrice, senderBalance, at } = input;
  const asked = { ...request, gas };
  if (input.directDecides) {
    const approved = await directWillPay(
      rpc,
      { context: { ...context, gasLimit: gas }, payer, gasPrice: effectivePrice, senderBalance },
      at,
    );
    return approved === 'approved' && (await callBody(rpc, asked, at)).kind === 'ok';
  }
  return (await callGasPrice(rpc, asked, effectivePrice, at)).kind === 'ok';
}

/**
 * Whether the sponsor's check ran out of gas or the call did, from what the node answered at the
 * limit. A willPay that runs out of gas makes the node's simulation revert; a call that runs out
 * of gas after approval makes it answer "out of gas". Observed on FaucetSponsor, 2026-12-10.
 */
function runsOutIn(input: GasInput): 'sponsor-check' | 'call' {
  if (input.directDecides) {
    // The direct answer (ample gas) says the policy approves; the node's simulation with the
    // request's own fee fields says which side ran out: a revert is willPay, "out of gas" the call.
    if (input.direct !== 'approved') return 'sponsor-check';
    return input.fit?.kind === 'revert' ? 'sponsor-check' : 'call';
  }
  return input.sponsored.kind === 'unknown' ? 'call' : 'sponsor-check';
}

function summarize(
  cause: GasCause,
  input: GasInput,
  suggested: bigint | null,
  estimate: bigint | null,
): string {
  const limit = input.request.gas;
  const intrinsic = input.intrinsic.required;
  const fix =
    suggested === null
      ? 'No limit that works was found.'
      : `Asked again at ${count(suggested)}, the node says the sponsor approves and the call succeeds.`;
  switch (cause) {
    case 'below-intrinsic':
      return `The gas limit ${count(limit)} is below ${count(intrinsic)}, what this request costs before anything runs (21,000 plus its data). It cannot be sent as it is: the specification makes it invalid, so it cannot be included and nobody is charged; how the node answers a real send was not observed. ${fix}`;
    case 'sponsor-check':
      return `The gas limit ${count(limit)} covers the transaction itself (${count(intrinsic)}) but not the sponsor's willPay: its check runs out of gas, so the request is refused and the sender pays, although the sponsor approves at a higher limit. ${fix}`;
    case 'call': {
      const basis = input.directDecides
        ? 'willPay approves when asked directly'
        : 'the node answers "out of gas" here, and a revert when willPay itself fails';
      return `The gas limit ${count(limit)} covers the sponsor's willPay but not the call (${basis}): the sponsor approves, the call runs out of gas, the transaction is included, the sponsor is charged and the quota is used. ${fix}`;
    }
    case 'too-high': {
      const price = input.maxFeePerGas;
      const at = suggested ?? estimate ?? 0n;
      return `The sponsor refuses the gas limit ${count(limit)} and approves ${count(at)}. Its rule depends on the limit itself: a cap, or quota set aside as gas times maxFeePerGas, which is ${coins(limit * price)} at ${count(limit)} and ${coins(at * price)} at ${count(at)}.`;
    }
  }
}

/**
 * Asks the node again at a sufficient limit. `null` as the finding means gas was not shown to be
 * the cause, or the request is not one a gas limit could fix.
 */
export async function diagnoseGas(rpc: Rpc, input: GasInput): Promise<GasDiagnosis> {
  const limit = input.request.gas;
  const below = limit < input.intrinsic.required;
  // The call itself reverts: more gas does not change that.
  if (!below && input.body.kind === 'revert')
    return { finding: null, estimate: null, askedAt: null };

  const estimate = await findEstimate(rpc, input);
  // willPay refuses at full gas and the node can run the request at no limit: nothing to ask.
  if (estimate === null && !below && input.direct === 'refused') {
    return { finding: null, estimate: null, askedAt: null };
  }
  const suggested =
    estimate === null ? FALLBACK_GAS : (estimate * MARGIN.numerator) / MARGIN.denominator;
  const flipped = await succeedsAt(rpc, input, suggested);
  const worked = flipped ? suggested : null;
  const found = (cause: GasCause): GasDiagnosis => ({
    finding: {
      cause,
      summary: summarize(cause, input, worked, estimate),
      limit,
      intrinsic: input.intrinsic.required,
      suggestedGas: worked,
    },
    estimate,
    askedAt: suggested,
  });
  if (below) return found('below-intrinsic');
  if (!flipped) return { finding: null, estimate, askedAt: suggested };
  return found(limit > suggested ? 'too-high' : runsOutIn(input));
}
