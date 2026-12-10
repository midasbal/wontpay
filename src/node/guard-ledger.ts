/**
 * The guard's ledger on disk. It holds signed transactions, which anyone could broadcast, so it lives
 * in the ignored `.wontpay` folder and is readable only by its owner. One process at a time: a lock
 * file names the process that works on it, as the run ledger of `prove` does.
 */
import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import {
  type GuardLedger,
  type GuardLedgerState,
  InputError,
  RefusedError,
} from '../core/index.ts';

export const GUARD_DIR = join('.wontpay', 'guard');

/** `.wontpay/guard/<sponsor>-<chainId>.json`. */
export const guardLedgerPath = (sponsor: string, chainId: bigint): string =>
  join(GUARD_DIR, `${sponsor.toLowerCase()}-${chainId}.json`);

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function lock(file: string): void {
  const path = `${file}.lock`;
  try {
    writeFileSync(path, `${process.pid}`, { flag: 'wx', mode: 0o600 });
  } catch {
    const owner = Number(readFileSync(path, 'utf8'));
    if (owner !== process.pid && alive(owner)) {
      throw new RefusedError(`Process ${owner} is already working on ${file}.`);
    }
    writeFileSync(path, `${process.pid}`, { mode: 0o600 });
  }
}

function flush(path: string, flags: 'r' | 'r+'): void {
  const descriptor = openSync(path, flags);
  try {
    fsyncSync(descriptor);
  } finally {
    closeSync(descriptor);
  }
}

export interface FileGuardLedger extends GuardLedger {
  readonly file: string;
  /** Lets go of the lock. */
  close(): void;
}

export function fileGuardLedger(file: string): FileGuardLedger {
  let locked = false;
  const hold = () => {
    if (!locked) lock(file);
    locked = true;
  };
  return {
    file,
    load() {
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
      hold();
      if (!existsSync(file)) return null;
      try {
        return JSON.parse(readFileSync(file, 'utf8')) as GuardLedgerState;
      } catch {
        throw new InputError(`${file} is not valid JSON, so it is not read as a guard ledger.`);
      }
    },
    save(state) {
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
      hold();
      // Written aside, flushed, then renamed: a crash leaves the old file or the new one.
      const temporary = `${file}.tmp`;
      writeFileSync(temporary, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
      flush(temporary, 'r+');
      renameSync(temporary, file);
      if (process.platform === 'win32') flush(file, 'r+');
      else flush(dirname(file), 'r');
    },
    close() {
      if (locked) rmSync(`${file}.lock`, { force: true });
      locked = false;
    },
  };
}

/** Reads a guard ledger without taking its lock, for `guard status`. Null when there is none. */
export function readGuardLedger(file: string): GuardLedgerState | null {
  if (!existsSync(file)) return null;
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as GuardLedgerState;
  } catch {
    throw new InputError(`${file} is not valid JSON, so it is not read as a guard ledger.`);
  }
}
