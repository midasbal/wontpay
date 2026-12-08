// Direct willPay calls, and a run with several senders. Everything runs against a CONSTRUCTED
// chain (test/helpers/chain.ts): none of it is chain data.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { parseSuite } from '../../src/core/index.ts';
import { constructedChain, SPONSOR } from '../helpers/chain.ts';
import { KEYS, STRANGER, USER, workspace } from '../helpers/run.ts';

const json = (path: string) => JSON.parse(readFileSync(path, 'utf8'));

const SCENARIO = `version: 1
name: constructed, two senders and direct calls
sponsor: { address: ${SPONSOR} }
quota:
  view: allowanceOf(address) returns (uint256 remaining, uint256 period)
accounts:
  user:
  stranger:
steps:
  - name: sponsored
    from: user
    to: user
    gas: 60000
    expect: { outcome: success, payer: sponsor, quota: reserved }
  - name: own context, directly
    from: stranger
    gas: 100000
    willPay: { gas: 60000 }
    expect: { outcome: success, payer: sender, returns: true, quota: reserved, events: 1 }
  - name: context of another account
    from: user
    gas: 100000
    willPay: { sender: stranger, gas: 10000 }
    expect: { outcome: success, payer: sender, returns: false, quota: unchanged, events: 0 }
  - name: sponsored after the direct call used the quota
    from: stranger
    to: stranger
    gas: 60000
    expect: { outcome: refused, payer: sender, quota: unchanged }
  - name: sponsored again
    from: user
    to: user
    gas: 30000
    expect: { outcome: success, payer: sponsor, quota: reserved }
`;

const funded = {
  [USER]: { balance: 10n ** 9n, quota: 1_000_000n },
  [STRANGER]: { balance: 10n ** 9n, quota: 1_000_000n },
};

function setup(t: Parameters<typeof workspace>[0]) {
  const space = workspace(t);
  writeFileSync(space.scenario, SCENARIO);
  return space;
}

test('two senders and direct calls: committed, sent in order, verified', async (t) => {
  const { prove, pack, cli, written } = setup(t);
  const chain = constructedChain(funded);
  const ran = await cli(prove, chain.rpc, 'yes');
  assert.equal(ran.code, 0, ran.out + ran.err);
  assert.match(ran.out, /Step\(s\) 2, 3: direct calls to willPay/);
  assert.match(ran.out, /All 5 steps matched/);

  // Commitment and five steps; the direct calls are ordinary transactions.
  assert.deepEqual(
    chain.sent.map((raw) => raw.slice(0, 4)),
    ['0x02', '0x53', '0x02', '0x02', '0x53', '0x53'],
  );
  const plan = json(join(pack, 'plan.json'));
  // The commitment takes the first sender's first nonce; each sender then counts its own.
  assert.deepEqual(
    plan.steps.map((s: { from: string; nonce: string }) => `${s.from} ${s.nonce}`),
    ['user 1', 'stranger 0', 'user 2', 'stranger 1', 'user 3'],
  );
  assert.equal(plan.steps[1].to, SPONSOR);
  assert.equal(plan.steps[1].willPay.sender, STRANGER);
  assert.equal(plan.steps[2].willPay.sender, STRANGER);

  const own = json(join(pack, 'steps/02.json')).observed;
  assert.deepEqual(own.willPay, { events: 1, simulatedReturns: true });
  assert.equal(own.paidBy, 'sender');
  assert.equal(own.vault, null);
  assert.equal(BigInt(own.quota.after) - BigInt(own.quota.before), -600_000n);
  const other = json(join(pack, 'steps/03.json')).observed;
  assert.deepEqual(other.willPay, { events: 0, simulatedReturns: false });
  assert.equal(other.quota.after, other.quota.before);

  const writeup = readFileSync(join(pack, 'attribution.md'), 'utf8');
  assert.match(writeup, /SIMULATED on the state of block \d+/);

  const checked = await cli(['verify', pack], chain.rpc);
  assert.equal(checked.code, 0, checked.out);
  assert.match(checked.out, /success, sender pays, 1 sponsor event\(s\)/);
  assert.match(checked.out, /chain keeps no return value/);

  for (const text of [ran.out, ran.err, checked.out, ...written()]) {
    for (const key of Object.values(KEYS)) assert.ok(!text.includes(key.slice(2)));
  }

  // A pack edited to claim another answer or another event count does not verify.
  const path = join(pack, 'steps/03.json');
  const original = readFileSync(path, 'utf8');
  for (const [from, to] of [
    ['"simulatedReturns": false', '"simulatedReturns": true'],
    ['"events": 0', '"events": 1'],
  ]) {
    writeFileSync(path, original.replace(from as string, to as string));
    const got = await cli(['verify', pack], chain.rpc);
    assert.equal(got.code, 1, got.out);
    assert.match(got.out, /^FAILED/);
  }
});

test('check orders a direct call: what it wrote is there for the next request', async (t) => {
  const { scenario, cli } = setup(t);
  const chain = constructedChain(funded);
  const addresses = ['--account', `user=${USER}`, '--account', `stranger=${STRANGER}`];
  const got = await cli(['check', scenario, ...addresses, '--json'], chain.rpc);
  assert.equal(got.code, 0, got.out + got.err);
  const [report] = JSON.parse(got.out).reports;
  assert.equal(report.steps[3].order, 'depends');
  assert.equal(report.steps[2].willPay.returns, false);
  assert.equal(report.steps[1].forms, null);
  assert.equal(report.steps[1].payer, 'sender');
});

test('words that mean sponsorship are rejected on a direct call', () => {
  const text = (step: string) => `version: 1
name: x
sponsor: { address: ${SPONSOR} }
accounts: { a: ${USER} }
steps:
${step}`;
  const base = '  - name: d\n    from: a\n    gas: 100000\n    willPay: {}\n';
  assert.throws(
    () => parseSuite(text(`${base}    expect: { outcome: refused }`)),
    /never "refused".*returns: false/,
  );
  assert.throws(
    () => parseSuite(text(`${base}    expect: { outcome: success, payer: sponsor }`)),
    /paid by its sender/,
  );
  assert.throws(
    () => parseSuite(text(`${base}    to: a\n    expect: { outcome: success }`)),
    /put "to" under "willPay"/,
  );
  assert.throws(
    () =>
      parseSuite(
        text(
          '  - { name: s, from: a, to: a, gas: 100000, expect: { outcome: success, events: 1 } }',
        ),
      ),
    /only applies to a step with "willPay"/,
  );
  const suite = parseSuite(text(`${base}    expect: { outcome: success }`));
  assert.equal(suite.steps[0]?.willPay?.to, suite.accounts.a);
  assert.equal(suite.steps[0]?.willPay?.gas, 100_000n);
});

test('explain says what a direct call is, rather than only that it is not sponsored', async (t) => {
  const { prove, pack, cli } = setup(t);
  const chain = constructedChain(funded);
  assert.equal((await cli(prove, chain.rpc, 'yes')).code, 0);
  const hash = json(join(pack, 'steps/02.json')).txHash;
  const got = await cli(['explain', hash], chain.rpc);
  assert.equal(got.code, 2);
  assert.match(got.err, /direct call to willPay.*not recorded on chain/);
});
