import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { privateKeyToAccount } from 'viem/accounts';
import { envSigners } from '../../src/node/index.ts';
import { root } from '../helpers/fixtures.ts';
import { KEYS, workspace } from '../helpers/run.ts';

const windows = process.platform === 'win32';
const onWindows = { skip: windows ? 'Windows has no file modes' : false };

test('key new writes mode 600, prints the address and never the key', async (t) => {
  const { dir, cli } = workspace(t);
  const file = join(dir, 'fresh.env');
  const { code, out, err } = await cli(['key', 'new', '--key-file', file, '--name', 'FRESH']);
  assert.equal(code, 0);
  if (!windows) assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.equal(/cannot be checked/.test(err), windows);
  const key = /^FRESH=(0x[0-9a-f]{64})$/m.exec(readFileSync(file, 'utf8'))?.[1] as `0x${string}`;
  assert.ok(out.includes(privateKeyToAccount(key).address));
  assert.ok(!`${out}${err}`.includes(key.slice(2)));

  const again = await cli(['key', 'new', '--key-file', file]);
  assert.equal(again.code, 2);
  assert.match(again.err, /already exists/);
});

test('an env file that others can read is refused', onWindows, async (t) => {
  const { envFile, prove, cli } = workspace(t);
  chmodSync(envFile, 0o640);
  const { code, err } = await cli(prove);
  assert.equal(code, 5);
  assert.match(err, /readable by others \(mode 640\)/);
});

// Real on a Windows runner; elsewhere the platform is only pretended.
test('on Windows a key file is used, and one line says its permissions are not checked', async (t) => {
  const { dir, envFile } = workspace(t);
  const platform = Object.getOwnPropertyDescriptor(process, 'platform') as PropertyDescriptor;
  Object.defineProperty(process, 'platform', { ...platform, value: 'win32' });
  t.after(() => Object.defineProperty(process, 'platform', platform));
  chmodSync(envFile, 0o644);
  const second = join(dir, 'second.env');
  writeFileSync(second, 'OTHER=1\n');

  const said: string[] = [];
  const signers = envSigners(
    [envFile, second],
    { user: 'USER_KEY', stranger: 'STRANGER_KEY' },
    { notice: (line) => said.push(line) },
  );
  assert.deepEqual(Object.keys(signers), ['user', 'stranger']);
  assert.equal(said.length, 1);
  assert.match(said[0] as string, /^Note: file permissions cannot be checked on this system/);
});

test('key errors never repeat the key', async (t) => {
  const { dir, envFile, scenario, cli } = workspace(t);
  const bare = KEYS.user.slice(2);
  // A key pasted where a variable name belongs.
  for (const pasted of [KEYS.user, bare]) {
    const got = await cli(['prove', scenario, '--key-file', envFile, '--key', `user=${pasted}`]);
    assert.equal(got.code, 2);
    assert.ok(!`${got.out}${got.err}`.includes(bare));
  }
  const broken = join(dir, 'broken.env');
  writeFileSync(broken, `K=${KEYS.user}ff\n`, { mode: 0o600 });
  assert.throws(
    () => envSigners([broken], { user: 'K' }),
    (error: Error) => !error.message.includes(bare) && /not a private key/.test(error.message),
  );
});

test('no flag is called --env-file: Node would read that argument itself', (t) => {
  const { dir } = workspace(t);
  // A real process, because the interception happens before any of our code runs.
  const main = join(root, 'src', 'cli', 'main.ts');
  const file = join(dir, 'not-there-yet.env');
  const got = spawnSync(process.execPath, [main, 'key', 'new', '--key-file', file]);
  assert.equal(got.status, 0, got.stderr.toString());
  if (!windows) assert.equal(statSync(file).mode & 0o777, 0o600);
});
