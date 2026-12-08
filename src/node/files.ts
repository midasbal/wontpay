import { readFileSync, writeFileSync } from 'node:fs';
import { InputError } from '../core/index.ts';

const reason = (error: unknown) => (error as NodeJS.ErrnoException).code ?? 'unknown error';

export function readText(path: string): string {
  try {
    return readFileSync(path, 'utf8');
  } catch (error) {
    throw new InputError(`Cannot read ${path} (${reason(error)}).`);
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
