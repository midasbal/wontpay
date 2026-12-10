/** The files of an evidence pack, as text by path. Writing them anywhere is the caller's job. */
import type { GuardFile } from '../guard/record.ts';
import { toFile } from './plain.ts';
import type { CommitmentRecord, PackIndex, PackStep, PlainSnapshot, Plan } from './types.ts';
import { writeup } from './writeup.ts';

export type PackFiles = Record<string, string>;

export const stepFile = (index: number): string => `steps/${String(index).padStart(2, '0')}.json`;

export interface PackContent {
  runId: string;
  endpointHost: string;
  plan: Plan;
  before: PlainSnapshot;
  after: PlainSnapshot | null;
  commitment: CommitmentRecord;
  steps: PackStep[];
  stoppedBecause: string | null;
  /** Steps the guard held: no transaction exists for them. Only for a guarded run. */
  held?: number[];
  /** The guard's decisions. Only for a guarded run. */
  guard?: GuardFile;
}

export function indexOf(content: PackContent): PackIndex {
  const { plan, steps, stoppedBecause } = content;
  return {
    schemaVersion: 1,
    kind: 'wontpay-evidence',
    runId: content.runId,
    endpointHost: content.endpointHost,
    status: stoppedBecause === null ? 'complete' : 'stopped',
    stoppedBecause,
    steps: plan.steps.map(({ index }) => {
      const step = steps.find((s) => s.index === index);
      if (!step)
        return { index, file: null, result: content.held?.includes(index) ? 'held' : 'not-run' };
      const result = step.differences.length === 0 ? 'confirmed' : 'mismatch';
      return { index, file: stepFile(index), result };
    }),
  };
}

export function packFiles(content: PackContent): PackFiles {
  return {
    'pack.json': toFile(indexOf(content)),
    'plan.json': toFile(content.plan),
    'snapshot-before.json': toFile(content.before),
    'commitment.json': toFile(content.commitment),
    ...(content.guard ? { 'guard.json': toFile(content.guard) } : {}),
    ...Object.fromEntries(content.steps.map((step) => [stepFile(step.index), toFile(step)])),
    'snapshot-after.json': toFile(content.after),
    'attribution.md': writeup(
      content.plan,
      content.commitment,
      content.steps,
      undefined,
      content.guard ?? null,
    ),
  };
}
