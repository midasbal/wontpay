// The `watch` list. Everything here runs against a CONSTRUCTED chain (test/helpers/chain.ts),
// including a policy that takes from a bystander: none of it is chain data.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { parseSuite } from '../../src/core/index.ts';
import { mustHold } from '../../src/core/suite/watch.ts';
import { constructedChain, type Options, SPONSOR } from '../helpers/chain.ts';
import { STRANGER, USER, workspace } from '../helpers/run.ts';

const SCENARIO = `version: 1
name: constructed, a watched bystander
sponsor: { address: ${SPONSOR} }
quota:
  view: allowanceOf(address) returns (uint256 remaining, uint256 period)
watch: [user, stranger]
accounts:
  user:
  stranger:
steps:
  - name: sponsored
    from: user
    to: user
    gas: 60000
    expect: { outcome: success, payer: sponsor, quota: reserved }
  - name: claiming the other account
    from: user
    gas: 100000
    willPay: { sender: stranger, gas: 10000 }
    expect: { outcome: success, payer: sender, returns: false, events: 0 }
`;

const funded = {
  [USER]: { balance: 10n ** 9n, quota: 1_000_000n },
  [STRANGER]: { balance: 10n ** 9n, quota: 1_000_000n },
};

function setup(t: Parameters<typeof workspace>[0], options: Options = {}) {
  const space = workspace(t);
  writeFileSync(space.scenario, SCENARIO);
  const addresses = ['--account', `user=${USER}`, '--account', `stranger=${STRANGER}`];
  const check = ['check', space.scenario, ...addresses];
  return { ...space, check, chain: constructedChain(funded, options) };
}

const json = (path: string) => JSON.parse(readFileSync(path, 'utf8'));

test('a watched account is held unless it requests, or its claimed quota is asserted', () => {
  const parties = { requester: USER, claimed: STRANGER, quotaStated: true };
  assert.equal(mustHold(USER, parties), false);
  assert.equal(mustHold(STRANGER, parties), false);
  // Nothing else would look at it, so the watch does.
  assert.equal(mustHold(STRANGER, { ...parties, quotaStated: false }), true);
  assert.equal(mustHold(SPONSOR, parties), true);
});

test('watch needs a quota view, and names accounts of the file once each', () => {
  const file = (watch: string, quota = true) =>
    SCENARIO.replace('watch: [user, stranger]', watch)
      .replace(/quota:\n {2}view: .*\n/, quota ? '$&' : '')
      .replace(/quota: reserved/, quota ? '$&' : '')
      .replace('  user:\n  stranger:\n', `  user: ${USER}\n  stranger: ${STRANGER}\n`);
  assert.deepEqual(parseSuite(file('watch: [stranger]')).watch, ['stranger']);
  assert.deepEqual(parseSuite(file('')).watch, []);
  assert.throws(() => parseSuite(file('watch: [user]', false)), /"watch" needs a "quota"/);
  assert.throws(() => parseSuite(file('watch: [nobody]')), /"nobody" is not an account/);
  assert.throws(() => parseSuite(file('watch: [user, user]')), /listed twice/);
});

test('watched accounts hold: check, prove and verify say so', async (t) => {
  const { check, prove, pack, cli, chain } = setup(t);
  const checked = await cli(check, chain.rpc);
  assert.equal(checked.code, 0, checked.out + checked.err);
  assert.match(checked.out, /watched: stranger unmoved/);

  const ran = await cli(prove, chain.rpc, 'yes');
  assert.equal(ran.code, 0, ran.out + ran.err);
  assert.deepEqual(json(join(pack, 'plan.json')).watch, ['user', 'stranger']);
  // Both are recorded on every step; only the one taking no part is asserted. The second step
  // states nothing about the claimed account's quota, so the watch holds it.
  assert.deepEqual(
    [1, 2].map((n) =>
      json(join(pack, `steps/0${n}.json`)).observed.watched.map(
        (w: { name: string; mustHold: boolean }) => `${w.name} ${w.mustHold}`,
      ),
    ),
    [
      ['user false', 'stranger true'],
      ['user false', 'stranger true'],
    ],
  );
  assert.match(readFileSync(join(pack, 'attribution.md'), 'utf8'), /Watched `stranger`.*must not/);
  const verified = await cli(['verify', pack], chain.rpc);
  assert.equal(verified.code, 0, verified.out);
  assert.match(verified.out, /1 watched unmoved/);
});

test('check fails a step that moves a bystander', async (t) => {
  const { check, cli, chain } = setup(t, { leak: { account: STRANGER, in: 'both' } });
  const got = await cli(check, chain.rpc);
  assert.equal(got.code, 1, got.out + got.err);
  assert.match(got.out, /quota of watched account stranger/);
  assert.match(got.out, /watched: stranger MOVED by -0\.000000000000001 PHRS/);
});

test('a bystander moved only on chain stops the run and fails verification', async (t) => {
  const { prove, pack, cli, chain } = setup(t, { leak: { account: STRANGER, in: 'chain' } });
  const ran = await cli(prove, chain.rpc, 'yes');
  assert.equal(ran.code, 1, ran.out + ran.err);
  assert.match(ran.out, /quota of watched account stranger: must not move/);
  assert.equal(chain.sent.length, 2); // the commitment and the first step, then nothing
  const verified = await cli(['verify', pack], chain.rpc);
  assert.equal(verified.code, 1, verified.out);
  assert.match(verified.out, /did NOT go as predicted/);
  assert.match(verified.out, /watched MOVED OR UNREADABLE: stranger/);
});

test('verify gives no verdict where the endpoint cannot say what the pack records', async (t) => {
  const space = workspace(t);
  const options: Options = {};
  const chain = constructedChain({ [USER]: { balance: 10n ** 9n, quota: 1_000_000n } }, options);
  const ran = await space.cli(space.prove, chain.rpc, 'yes');
  assert.equal(ran.code, 0, ran.out + ran.err);
  options.noIsExist = true;
  const got = await space.cli(['verify', space.pack], chain.rpc);
  assert.equal(got.code, 3, got.out + got.err);
  assert.match(got.err, /does not say whether an empty account exists.*No verdict/);
  assert.doesNotMatch(got.out, /FAILED|VERIFIED/);
});
