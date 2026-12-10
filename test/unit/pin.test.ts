// `prove` refuses a key that is not the account's key, before anything is signed or asked of the
// chain, and `--pin` makes the file's own addresses the only ones. Constructed chain, throwaway keys.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { test } from 'node:test';
import { constructedChain, SPONSOR } from '../helpers/chain.ts';
import { FUNDED, KEYS, STRANGER, USER, workspace } from '../helpers/run.ts';

const PINNED = `version: 1
name: pinned accounts
sponsor: { address: ${SPONSOR} }
quota:
  view: allowanceOf(address) returns (uint256 remaining, uint256 period)
accounts:
  user: ${USER}
  stranger: ${STRANGER}
steps:
  - { name: within, from: user, to: user, gas: 60000, expect: { outcome: success, payer: sponsor, quota: reserved } }
`;

function pinned(t: Parameters<typeof workspace>[0]) {
  const w = workspace(t);
  writeFileSync(w.scenario, PINNED);
  return w;
}

test('a key under the wrong name is refused before any request, and no key is shown', async (t) => {
  const { cli, scenario, envFile, pack } = pinned(t);
  const chain = constructedChain(FUNDED);
  let asked = 0;
  const counted = {
    ...chain.rpc,
    request: async (...args: Parameters<typeof chain.rpc.request>) => {
      asked += 1;
      return chain.rpc.request(...args);
    },
  } as typeof chain.rpc;
  // user's name holds the stranger's key: the variables are swapped.
  const got = await cli(
    [
      'prove',
      scenario,
      '--pin',
      '--key-file',
      envFile,
      '--key',
      'user=STRANGER_KEY',
      '--key',
      'stranger=USER_KEY',
      '--pack',
      pack,
    ],
    counted,
    'yes',
  );
  assert.equal(got.code, 2, got.out + got.err);
  assert.match(
    got.err,
    new RegExp(
      `The key for user belongs to ${STRANGER}, but user is ${USER} in the file\\. Nothing was signed or sent\\.`,
    ),
  );
  assert.equal(asked, 0, 'nothing was asked of the chain');
  assert.equal(chain.sent.length, 0);
  for (const key of Object.values(KEYS)) assert.ok(!(got.out + got.err).includes(key.slice(2)));
});

test('a key that sends nothing in this file is checked too', async (t) => {
  const { cli, scenario, envFile, pack } = pinned(t);
  const chain = constructedChain(FUNDED);
  // The step is the user's and its key is right; the stranger's variable holds the user's key.
  const got = await cli(
    [
      'prove',
      scenario,
      '--pin',
      '--key-file',
      envFile,
      '--key',
      'user=USER_KEY',
      '--key',
      'stranger=USER_KEY',
      '--pack',
      pack,
    ],
    chain.rpc,
    'yes',
  );
  assert.equal(got.code, 2, got.out + got.err);
  assert.match(got.err, /The key for stranger belongs to 0x/);
  assert.equal(chain.sent.length, 0);
});

test('--pin refuses an address given outside the file, and a key with no address in the file', async (t) => {
  const { cli, scenario, envFile, pack, dir } = pinned(t);
  const chain = constructedChain(FUNDED);
  const keys = ['--key-file', envFile, '--key', 'user=USER_KEY', '--key', 'stranger=STRANGER_KEY'];
  const base = ['prove', scenario, ...keys, '--pin', '--pack', pack];

  const flag = await cli([...base, '--account', `user=${STRANGER}`], chain.rpc, 'yes');
  assert.equal(flag.code, 2);
  assert.match(
    flag.err,
    /--pin: the file fixes the address of user, so --account user= must not be given\./,
  );

  const env = await cli(base, chain.rpc, 'yes', { env: { WONTPAY_ACCOUNT_STRANGER: USER } });
  assert.equal(env.code, 2);
  assert.match(
    env.err,
    /--pin: the file fixes the address of stranger, so WONTPAY_ACCOUNT_STRANGER must not be given\./,
  );

  // An empty slot would be filled from the key itself: that is what --pin forbids.
  const open = `${dir}/open.yaml`;
  writeFileSync(open, readFileSync(scenario, 'utf8').replace(`user: ${USER}`, 'user:'));
  const slot = await cli(['prove', open, ...keys, '--pin', '--pack', pack], chain.rpc, 'yes');
  assert.equal(slot.code, 2, slot.out + slot.err);
  assert.equal(chain.sent.length, 0);
});

test('with the right keys, --pin changes nothing: the run commits, sends and verifies', async (t) => {
  const { cli, scenario, envFile, pack } = pinned(t);
  const chain = constructedChain(FUNDED);
  const keys = ['--key-file', envFile, '--key', 'user=USER_KEY', '--key', 'stranger=STRANGER_KEY'];
  const ran = await cli(
    ['prove', scenario, ...keys, '--pin', '--committer', 'user', '--pack', pack],
    chain.rpc,
    'yes',
  );
  assert.equal(ran.code, 0, ran.out + ran.err);
  assert.equal(chain.sent.length, 2);
  const checked = await cli(['verify', pack], chain.rpc);
  assert.equal(checked.code, 0, checked.out);
});
