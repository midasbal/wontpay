import { readFileSync, writeFileSync } from 'node:fs';
import { sep } from 'node:path';
import { InputError } from '../core/index.ts';

/** The same path with '/', for text that must read the same on every system. */
export const slashed = (path: string): string => path.split(sep).join('/');

const reason = (error: unknown) => (error as NodeJS.ErrnoException).code ?? 'unknown error';

export function readText(path: string): string {
  try {
    return readFileSync(path, 'utf8');
  } catch (error) {
    throw new InputError(
      reason(error) === 'EISDIR'
        ? `${path} is a folder. Name a scenario file in it.`
        : `Cannot read ${path} (${reason(error)}).`,
    );
  }
}

/** Never overwrites: a snapshot may be evidence of how things were. */
export function writeNewFile(path: string, text: string): void {
  try {
    writeFileSync(path, text, { flag: 'wx' });
  } catch (error) {
    throw new InputError(
      reason(error) === 'EEXIST'
        ? `${path} already exists and is not overwritten.`
        : `Cannot write ${path} (${reason(error)}).`,
    );
  }
}
