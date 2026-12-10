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
  assert.match(got.out, /watched: stranger MOVED by -0\.000000000000001 PROS/);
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
  assert.match(verified.out, /watched NOT AS COMMITTED: stranger/);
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

test('a step predicted to move a bystander is not signed', async (t) => {
  const options: Options = {};
  // The policy turns bad after the plan was checked and committed: the commitment is the first send.
  options.onSend = () => {
    options.leak = { account: STRANGER, in: 'both' };
    return undefined;
  };
  const { prove, cli, chain } = setup(t, options);
  const ran = await cli(prove, chain.rpc, 'yes');
  assert.equal(ran.code, 5, ran.out + ran.err);
  assert.match(ran.out, /watched account stranger would change by -1000 wei\. Nothing was signed/);
  assert.equal(chain.sent.length, 1); // the commitment only: the quota was never touched
});

test('a declared move passes check, needs a flag to send, and is verified', async (t) => {
  const { scenario, check, prove, pack, cli, chain } = setup(t, {
    leak: { account: STRANGER, in: 'both' },
  });
  writeFileSync(
    scenario,
    SCENARIO.replace('quota: reserved }', 'quota: reserved, moves: { stranger: -1000 } }'),
  );
  const checked = await cli(check, chain.rpc);
  assert.equal(checked.code, 0, checked.out + checked.err);
  assert.match(checked.out, /stranger moved by -0\.000000000000001 PROS, as the file expects/);

  const refused = await cli(prove, chain.rpc, 'yes');
  assert.equal(refused.code, 5, refused.out);
  assert.match(refused.err, /would move the quota of a watched account.*--allow-moves/);
  assert.equal(chain.sent.length, 0);

  const ran = await cli([...prove, '--allow-moves'], chain.rpc, 'yes');
  assert.equal(ran.code, 0, ran.out + ran.err);
  const verified = await cli(['verify', pack], chain.rpc);
  assert.equal(verified.code, 0, verified.out);
  assert.match(verified.out, /stranger moved as committed/);
});

test('expect.moves is only for a watched account that takes no part', () => {
  const file = (moves: string) =>
    SCENARIO.replace('quota: reserved }', `quota: reserved, moves: ${moves} }`).replace(
      '  user:\n  stranger:\n',
      `  user: ${USER}\n  stranger: ${STRANGER}\n`,
    );
  assert.deepEqual(parseSuite(file('{ stranger: -5 gwei }')).steps[0]?.expect.moves, {
    stranger: -5_000_000_000n,
  });
  assert.throws(() => parseSuite(file('{ user: -1 }')), /takes part in this step/);
  assert.throws(() => parseSuite(file('{ stranger: 0 }')), /must not be zero/);
  assert.throws(() => parseSuite(file('{ nobody: -1 }')), /is not in "watch"/);
});

test('prove --step sends chosen lines of a file judged line by line', async (t) => {
  const { scenario, prove, pack, cli, chain } = setup(t);
  writeFileSync(scenario, SCENARIO.replace('watch:', 'order: independent\nwatch:'));
  const all = await cli(prove, chain.rpc, 'yes');
  assert.equal(all.code, 5, all.out);
  const wrong = await cli([...prove, '--step', '3'], chain.rpc, 'yes');
  assert.match(wrong.err, /--step must be 1 to 2/);
  const one = await cli([...prove, '--step', '2'], chain.rpc, 'yes');
  assert.equal(one.code, 0, one.out + one.err);
  const plan = JSON.parse(readFileSync(join(pack, 'plan.json'), 'utf8'));
  assert.deepEqual(
    plan.steps.map((s: { name: string }) => s.name),
    ['claiming the other account'],
  );
});

test('a claimed account whose quota would move is not signed for, though the answer holds', async (t) => {
  const options: Options = {};
  options.onSend = () => {
    // Still answers false to the claim, but now writes while doing so.
    options.leak = { account: STRANGER, in: 'both', evenWhenRefusing: true };
    return undefined;
  };
  const { scenario, prove, cli, chain } = setup(t, options);
  writeFileSync(scenario, SCENARIO.replace('events: 0 }', 'events: 0, quota: unchanged }'));
  const ran = await cli([...prove, '--step', '2'], chain.rpc, 'yes');
  assert.equal(ran.code, 5, ran.out + ran.err);
  assert.match(ran.out, /watched account stranger would change by -1000 wei\. Nothing was signed/);
  assert.equal(chain.sent.length, 1);
});
