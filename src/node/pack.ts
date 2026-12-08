/** Evidence packs as folders. */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { InputError, type PackFiles } from '../core/index.ts';

const FILES = [
  'pack.json',
  'plan.json',
  'snapshot-before.json',
  'commitment.json',
  'snapshot-after.json',
  'attribution.md',
];

export function readPack(dir: string): PackFiles {
  if (!existsSync(join(dir, 'pack.json'))) {
    throw new InputError(`${dir} is not an evidence pack: it has no pack.json.`);
  }
  const steps = existsSync(join(dir, 'steps'))
    ? readdirSync(join(dir, 'steps')).map((name) => `steps/${name}`)
    : [];
  return Object.fromEntries(
    [...FILES, ...steps]
      .filter((path) => existsSync(join(dir, path)))
      .map((path) => [path, readFileSync(join(dir, path), 'utf8')]),
  );
}

const runIdOf = (text: string): unknown => (JSON.parse(text) as { runId?: unknown }).runId;

/** Writes into a new folder, or over an earlier export of the same run. Nothing else. */
export function writePack(dir: string, files: PackFiles): void {
  if (existsSync(dir) && readdirSync(dir).length > 0) {
    const index = join(dir, 'pack.json');
    const same =
      existsSync(index) &&
      runIdOf(readFileSync(index, 'utf8')) === runIdOf(files['pack.json'] ?? '{}');
    if (!same) throw new InputError(`${dir} holds something else and is not overwritten.`);
  }
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
}
