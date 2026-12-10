/** Counts the requests a run makes, by the part of the run that made them. */
import type { Rpc } from '../rpc/rpc.ts';

export interface Meter {
  rpc: Rpc;
  /** Requests from now on count under this name. */
  section(name: string): void;
  /** Requests made so far, by section. */
  counts(): Record<string, number>;
  total(): number;
}

export function metered(inner: Rpc): Meter {
  const counts: Record<string, number> = {};
  let current = 'other';
  const count = () => {
    counts[current] = (counts[current] ?? 0) + 1;
  };
  return {
    rpc: {
      host: inner.host,
      request(method, params) {
        count();
        return inner.request(method, params);
      },
      result(method, params) {
        count();
        return inner.result(method, params);
      },
    },
    section(name) {
      current = name;
    },
    counts: () => ({ ...counts }),
    total: () => Object.values(counts).reduce((sum, n) => sum + n, 0),
  };
}
