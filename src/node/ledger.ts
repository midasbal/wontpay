/**
 * The record of a run on disk. It holds signed transactions, which anyone could broadcast, so it
 * lives in the ignored `.wontpay` folder and is readable only by its owner.
 */
import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { InputError, type Ledger, type LedgerState, RefusedError } from '../core/index.ts';

export const RUNS_DIR = join('.wontpay', 'runs');

export const newRunId = (now: Date = new Date()): string =>
  `${now.toISOString().replace(/[:.]/g, '-')}-${Math.random().toString(16).slice(2, 6)}`;

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** One process at a time per run, so two cannot sign the same step. */
function lock(runDir: string): void {
  const path = join(runDir, 'lock');
  try {
    writeFileSync(path, `${process.pid}`, { flag: 'wx' });
  } catch {
    const owner = Number(readFileSync(path, 'utf8'));
    if (owner !== process.pid && alive(owner)) {
      throw new RefusedError(`Process ${owner} is already working on ${runDir}.`);
    }
    writeFileSync(path, `${process.pid}`);
  }
}

/** Windows flushes only what is open for writing, and cannot flush a folder at all. */
function flush(path: string, flags: 'r' | 'r+'): void {
  const descriptor = openSync(path, flags);
  try {
    fsyncSync(descriptor);
  } finally {
    closeSync(descriptor);
  }
}

export interface FileLedger extends Ledger {
  readonly runDir: string;
  close(): void;
}

export function fileLedger(runDir: string): FileLedger {
  const file = join(runDir, 'ledger.json');
  let locked = false;
  const hold = () => {
    if (!locked) lock(runDir);
    locked = true;
  };
  return {
    runDir,
    load() {
      if (!existsSync(file)) throw new InputError(`${runDir} has no ledger.json.`);
      hold();
      const state = JSON.parse(readFileSync(file, 'utf8')) as LedgerState;
      if (state.kind !== 'wontpay-ledger' || state.schemaVersion !== 1) {
        throw new InputError(`${file} is not a wontpay ledger of version 1.`);
      }
      return state;
    },
    save(state) {
      mkdirSync(runDir, { recursive: true, mode: 0o700 });
      hold();
      // Written aside, flushed, then renamed: a crash leaves the old file or the new one.
      const temporary = `${file}.tmp`;
      writeFileSync(temporary, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
      flush(temporary, 'r+');
      renameSync(temporary, file);
      // To make the rename itself last: the folder elsewhere, the renamed file again on Windows.
      if (process.platform === 'win32') flush(file, 'r+');
      else flush(runDir, 'r');
    },
    close() {
      if (locked) rmSync(join(runDir, 'lock'), { force: true });
      locked = false;
    },
  };
}

export interface OpenRun {
  dir: string;
  /** Steps without a result, of how many. */
  open: number;
  total: number;
}

/**
 * Earlier runs of these accounts that sent a commitment and stopped before the last step: finishing
 * one costs less than starting over. A run that ended in a mismatch is finished.
 */
export function openRuns(root: string, addresses: ReadonlySet<string>): OpenRun[] {
  if (!existsSync(root)) return [];
  return readdirSync(root).flatMap((name) => {
    const dir = join(root, name);
    const file = join(dir, 'ledger.json');
    if (!existsSync(file)) return [];
    const { commitment, steps, plan } = JSON.parse(readFileSync(file, 'utf8')) as LedgerState;
    const open = steps.filter((step) => !step?.observed).length;
    const ours = plan.steps.some((step) => addresses.has(step.sender));
    const over =
      commitment === null ||
      commitment.send?.accepted === false ||
      steps.some((step) => (step?.differences.length ?? 0) > 0);
    return ours && open > 0 && !over ? [{ dir, open, total: plan.steps.length }] : [];
  });
}

/**
 * Earlier runs that signed something whose fate is unknown, for any of these accounts. Starting
 * a new run next to one could spend the same quota twice.
 */
export function unfinishedRuns(root: string, addresses: ReadonlySet<string>): string[] {
  if (!existsSync(root)) return [];
  return readdirSync(root)
    .map((name) => join(root, name))
    .filter((runDir) => {
      const file = join(runDir, 'ledger.json');
      if (!existsSync(file)) return false;
      const state = JSON.parse(readFileSync(file, 'utf8')) as LedgerState;
      const open = (sender: string, send: boolean | null | undefined) =>
        addresses.has(sender) && send !== false;
      const { commitment, steps, plan } = state;
      return (
        (commitment !== null &&
          !commitment.included &&
          open(plan.committer, commitment.send?.accepted)) ||
        steps.some(
          (step, i) =>
            step !== null &&
            !step.observed &&
            open(plan.steps[i]?.sender ?? '', step.send?.accepted),
        )
      );
    });
}
