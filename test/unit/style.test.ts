import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { test } from 'node:test';

const root = join(import.meta.dirname, '..', '..');
const skippedDirs = new Set(['.git', '.wontpay', 'dist', 'node_modules']);
// En and em dash, built from code points so this file does not contain them itself.
const longDashes = new RegExp(`[${String.fromCharCode(0x2013, 0x2014)}]`);

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return skippedDirs.has(entry.name) ? [] : sourceFiles(path);
    // Never open env files: they may hold keys.
    return entry.name.startsWith('.env') ? [] : [path];
  });
}

test('no em or en dashes in code, comments or docs', () => {
  const offenders = sourceFiles(root)
    .filter((path) => longDashes.test(readFileSync(path, 'utf8')))
    .map((path) => relative(root, path));
  assert.deepEqual(offenders, []);
});
