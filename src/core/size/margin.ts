/**
 * The margin added to the lowest limit at which the node says the call succeeds.
 *
 * `margin = max(observed spread, floor)`. The spread is measured on the request itself: how far the
 * boundary moves with a warm access list and at a later block. On ChallengeSponsor and
 * FaucetSponsor every measured spread was 0 gas (fee, sender, quota value including the quota
 * reaching zero, access list, 20,000 blocks of history), so the floor decides. The floor is not a
 * measurement: 2,600 gas is one cold account access under the usual EVM schedule, the largest single
 * step a path that does not write can gain between simulation and inclusion. It is cheap against a
 * refusal (at 2 gwei, 2,600 gas reserves 0.0000052 PROS of quota; a refusal costs the sender up to
 * 0.000034 PROS of its own balance and the call).
 */
export const MARGIN_FLOOR = 2_600n;

export interface ConditionReading {
  /** What was varied, in words. */
  name: string;
  /** The lowest limit that succeeds under it, when it was found; null when not asked or not found. */
  boundary: bigint | null;
  /** How far above the base boundary it is (0 when equal or lower). */
  spread: bigint;
  note: string;
}

export interface Margin {
  observed: bigint;
  floor: bigint;
  applied: bigint;
  source: 'floor' | 'observed' | 'given';
}

export function marginRule(
  conditions: readonly ConditionReading[],
  options: { floor?: bigint; given?: bigint } = {},
): Margin {
  const floor = options.floor ?? MARGIN_FLOOR;
  let observed = 0n;
  for (const c of conditions) if (c.spread > observed) observed = c.spread;
  if (options.given !== undefined) {
    return { observed, floor, applied: options.given, source: 'given' };
  }
  return observed > floor
    ? { observed, floor, applied: observed, source: 'observed' }
    : { observed, floor, applied: floor, source: 'floor' };
}
