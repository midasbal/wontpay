/** Bisection over gas limits. The question is monotone only as far as the spot checks can tell. */

/**
 * The lowest value at which `passes` holds, given that it fails at `fails` and passes at `passes`
 * (both already known). One question per halving: `ceil(log2(passesAt - failsAt))` of them.
 */
export async function lowestPassing(
  passes: (value: bigint) => Promise<boolean>,
  failsAt: bigint,
  passesAt: bigint,
): Promise<bigint> {
  let low = failsAt;
  let high = passesAt;
  while (high - low > 1n) {
    const middle = low + (high - low) / 2n;
    if (await passes(middle)) high = middle;
    else low = middle;
  }
  return high;
}

export interface Spot {
  gas: bigint;
  passed: boolean;
}

/**
 * Spot checks above the boundary are in ascending order. A hole is a failure below a pass; a run of
 * failures that reaches the top is a ceiling (a cap), not a hole.
 */
export function readSpots(spots: readonly Spot[]): {
  hole: Spot | null;
  ceiling: bigint | null;
} {
  const sorted = [...spots].sort((a, b) => (a.gas < b.gas ? -1 : a.gas > b.gas ? 1 : 0));
  let lastPass = -1;
  sorted.forEach((s, i) => {
    if (s.passed) lastPass = i;
  });
  const hole = sorted.slice(0, Math.max(lastPass, 0)).find((s) => !s.passed) ?? null;
  const ceilingSpot = sorted.slice(lastPass + 1).find((s) => !s.passed) ?? null;
  return { hole, ceiling: ceilingSpot === null ? null : ceilingSpot.gas };
}
