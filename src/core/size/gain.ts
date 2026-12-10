/**
 * Does the quota fall with the limit, and at what rate per gas? Read, not assumed: the simulated
 * quota before and after the same request at two limits.
 *
 * ChallengeSponsor takes `limit x maxFeePerGas` (seen in the simulation and on chain: receipts and
 * quota moves of packs 02 to 07). FaucetSponsor's simulation takes `limit x price charged`, which
 * is the base fee for a zero tip; it was told apart from the max fee only once the max fee was above
 * the base fee, and has not been seen on chain with a max fee above the base fee.
 */
export interface GainReading {
  gas: bigint;
  /** The quota that went; null when it could not be read or the request was not simulated to success. */
  change: bigint | null;
}

export type RateBasis = 'max-fee' | 'price-charged' | 'other';

export type Gain =
  | {
      kind: 'yes';
      /** Quota per gas of limit, in wei. */
      rate: bigint;
      basis: RateBasis;
      why: string;
      readings: GainReading[];
    }
  | { kind: 'no' | 'unknown'; why: string; readings: GainReading[] };

const wei = (value: bigint): string => `${value.toLocaleString('en-US')} wei`;

export function readGain(
  readings: readonly [GainReading, GainReading],
  fees: { maxFeePerGas: bigint; priceCharged: bigint },
): Gain {
  const [a, b] = readings;
  const list = [a, b];
  if (a.change === null || b.change === null) {
    return {
      kind: 'unknown',
      why: 'the quota could not be read at both limits, so no saving is claimed',
      readings: list,
    };
  }
  if (a.gas === b.gas) {
    return { kind: 'unknown', why: 'two different limits could not be asked', readings: list };
  }
  const [low, high] = a.gas < b.gas ? [a, b] : [b, a];
  const lowChange = low.change as bigint;
  const highChange = high.change as bigint;
  const both = `${wei(lowChange)} at ${low.gas.toLocaleString('en-US')} gas and ${wei(highChange)} at ${high.gas.toLocaleString('en-US')} gas`;
  if (highChange === lowChange) {
    return {
      kind: 'no',
      why: `the same quota goes at both limits (${both}): this sponsor does not set aside quota by the gas limit`,
      readings: list,
    };
  }
  const extra = highChange - lowChange;
  const gas = high.gas - low.gas;
  const proportional = extra % gas === 0n && lowChange === low.gas * (extra / gas);
  if (!proportional || extra < 0n) {
    return {
      kind: 'unknown',
      why: `the quota that goes changes with the limit (${both}) but not in proportion to it, so no saving is claimed`,
      readings: list,
    };
  }
  const rate = extra / gas;
  const basis: RateBasis =
    rate === fees.maxFeePerGas ? 'max-fee' : rate === fees.priceCharged ? 'price-charged' : 'other';
  const what =
    basis === 'max-fee'
      ? 'the limit times the max fee'
      : basis === 'price-charged'
        ? 'the limit times the price charged (the base fee), not the max fee'
        : `the limit times ${wei(rate)}`;
  return {
    kind: 'yes',
    rate,
    basis,
    why: `the quota that goes is ${what}: ${both}`,
    readings: list,
  };
}
