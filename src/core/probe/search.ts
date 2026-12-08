/**
 * Which values of each numeric field are approved, with the others left as they are. Many values go
 * into one question, so a handful of requests settle several fields at once.
 *
 * It finds where the answer changes between values it has tried. What lies between two tried values
 * with the same answer is not known: one threshold per change is assumed.
 */

export interface Axis {
  base: bigint;
  /** The largest value tried. */
  ceiling: bigint;
}

export interface Ranges {
  /** Runs of approved values, ends included and exact where a neighbour is refused. */
  approved: { from: bigint; to: bigint }[];
  /** false: the answer changes too often to be thresholds, and the ends are only what was tried. */
  settled: boolean;
}

export type Ask = (questions: { axis: number; value: bigint }[]) => Promise<boolean[]>;

/** More changes of answer than this along one field is not a threshold. */
const MAX_CHANGES = 3;

export async function search(
  axes: readonly Axis[],
  ask: Ask,
  batch: number,
): Promise<(Ranges & { atBase: boolean })[]> {
  const tried = axes.map(() => new Map<bigint, boolean>());

  const put = async (questions: { axis: number; value: bigint }[]) => {
    for (let i = 0; i < questions.length; i += batch) {
      const part = questions.slice(i, i + batch);
      const answers = await ask(part);
      for (const [j, { axis, value }] of part.entries()) {
        tried[axis]?.set(value, answers[j] === true);
      }
    }
  };
  const sorted = (axis: number) =>
    [...(tried[axis] ?? [])].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  /** Neighbouring tried values with different answers. */
  const changes = (axis: number) => {
    const values = sorted(axis);
    return values.slice(1).flatMap(([high, answer], i) => {
      const [low, before] = values[i] as [bigint, boolean];
      return answer === before ? [] : [{ axis, low, high }];
    });
  };

  // 0, the value as written, the ceiling and the powers of 256 between them.
  await put(
    axes.flatMap(({ base, ceiling }, axis) => {
      const values = new Set([0n, base, ceiling]);
      for (let v = 1n; v < ceiling; v *= 256n) values.add(v);
      return [...values].map((value) => ({ axis, value }));
    }),
  );

  for (;;) {
    const open = axes
      .flatMap((_, axis) => {
        const found = changes(axis);
        return found.length > MAX_CHANGES ? [] : found;
      })
      .filter(({ low, high }) => high - low > 1n);
    if (open.length === 0) break;
    const share = BigInt(Math.max(1, Math.floor(batch / open.length)));
    await put(
      open.flatMap(({ axis, low, high }) => {
        const inside = high - low - 1n;
        const n = inside < share ? inside : share;
        return Array.from({ length: Number(n) }, (_, i) => ({
          axis,
          value: low + ((high - low) * BigInt(i + 1)) / (n + 1n),
        }));
      }),
    );
  }

  return axes.map(({ base }, axis) => {
    const approved: Ranges['approved'] = [];
    let current: Ranges['approved'][number] | null = null;
    for (const [value, yes] of sorted(axis)) {
      if (!yes) current = null;
      else if (current) current.to = value;
      else {
        current = { from: value, to: value };
        approved.push(current);
      }
    }
    return {
      approved,
      settled: changes(axis).length <= MAX_CHANGES,
      atBase: tried[axis]?.get(base) === true,
    };
  });
}
