import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { test } from 'node:test';

const root = join(import.meta.dirname, '..', '..');
const skippedDirs = new Set(['.git', '.wontpay', 'dist', 'node_modules']);
// En and em dash, built from code points so this file does not contain them itself.
const longDashes = new RegExp(`[${String.fromCharCode(0x2013, 0x2014)}]`);

/** As package.json and Markdown links write paths, on every system. */
const inRepo = (path: string) => relative(root, path).split(sep).join('/');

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
    .map(inRepo);
  assert.deepEqual(offenders, []);
});

test('every file has LF line endings, which .gitattributes keeps on every system', () => {
  const offenders = sourceFiles(root)
    .filter((path) => readFileSync(path, 'utf8').includes('\r'))
    .map(inRepo);
  assert.deepEqual(offenders, []);
});

test('every relative link in a shipped document points at a shipped file', () => {
  const { files } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  const shipped = (path: string) =>
    ['README.md', 'LICENSE'].includes(path) ||
    ((files as string[]).some((entry) => path === entry || path.startsWith(`${entry}/`)) &&
      !path.startsWith('contracts/test'));
  const broken = sourceFiles(root)
    .map(inRepo)
    .filter((path) => path.endsWith('.md') && shipped(path))
    .flatMap((path) =>
      [...readFileSync(join(root, path), 'utf8').matchAll(/\]\(([^)\s]+)\)/g)]
        .map((match) => String(match[1]).split('#')[0] as string)
        .filter((target) => target !== '' && !target.startsWith('http'))
        .map((target) => inRepo(join(root, dirname(path), target)))
        .filter((target) => !(shipped(target) && existsSync(join(root, target))))
        .map((target) => `${path} -> ${target}`),
    );
  assert.deepEqual(broken, []);
});

// `wontpay` is not on the PATH of a clone, and `npx` would fetch whoever owns that name.
test('documented commands are written as they work in a clone', () => {
  const command = /\b(npx wontpay|wontpay (check|prove|verify|probe|snapshot|explain|key)\b)/;
  const offenders = sourceFiles(root)
    .filter((path) => /\.(md|yaml)$/.test(path))
    .filter((path) => command.test(readFileSync(path, 'utf8')))
    .map(inRepo);
  assert.deepEqual(offenders, []);
});
