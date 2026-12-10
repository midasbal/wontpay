// The probe's search, and the probe end to end against a CONSTRUCTED chain (test/helpers/chain.ts):
// none of it is chain data. Recorded probes are in probe-recorded.test.ts.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { type Ask, search } from '../../src/core/probe/search.ts';
import { constructedChain, type Options, SPONSOR } from '../helpers/chain.ts';
import { STRANGER, USER, workspace } from '../helpers/run.ts';

const THIRD = '0x5555555555555555555555555555555555555555';
const OTHER = '0x4545454545454545454545454545454545454545';
const MAX = 2n ** 96n;

const answering =
  (rules: ((value: bigint) => boolean)[], calls: number[] = []): Ask =>
  async (questions) => {
    calls.push(questions.length);
    return questions.map(({ axis, value }) => (rules[axis] as (v: bigint) => boolean)(value));
  };

test('the search finds each threshold exactly, several fields in one question', async () => {
  const axes = [
    { base: 100_000n, ceiling: 2n ** 64n - 1n },
    { base: 10n ** 9n, ceiling: MAX },
    { base: 0n, ceiling: MAX },
    { base: 5n, ceiling: MAX },
  ];
  const calls: number[] = [];
  const [cap, floor, only, any] = await search(
    axes,
    answering(
      [(v) => v <= 10_000_000n, (v) => v >= 1_234_567_891n, (v) => v === 0n, () => true],
      calls,
    ),
    60,
  );
  assert.deepEqual(cap?.approved, [{ from: 0n, to: 10_000_000n }]);
  assert.deepEqual(floor?.approved, [{ from: 1_234_567_891n, to: MAX }]);
  assert.deepEqual(only?.approved, [{ from: 0n, to: 0n }]);
  assert.deepEqual(any?.approved, [{ from: 0n, to: MAX }]);
  assert.deepEqual(
    [cap?.atBase, floor?.atBase, only?.atBase, any?.atBase],
    [true, false, true, true],
  );
  assert.ok(calls.length <= 12, `${calls.length} questions`);
  assert.ok(calls.every((n) => n <= 60));
});

test('an answer that keeps changing is not reported as a threshold', async () => {
  const [parity] = await search(
    [{ base: 4n, ceiling: MAX }],
    // Even and odd bit lengths: many changes, no threshold.
    answering([(v) => v.toString(2).length % 16 < 8]),
    40,
  );
  assert.equal(parity?.settled, false);
});

const scenario = (extra = '') => `version: 1
name: constructed
sponsor: { address: ${SPONSOR} }
quota:
  view: allowanceOf(address) returns (uint256 remaining, uint256 period)
accounts:
  user: ${USER}
steps:
  - { name: within, from: user, to: user, gas: 60000, expect: { outcome: success } }
${extra}`;

function setup(t: Parameters<typeof workspace>[0], options: Options = {}, quota = 1_000_000n) {
  const space = workspace(t);
  writeFileSync(space.scenario, scenario());
  const out = join(space.dir, 'probe.yaml');
  const chain = constructedChain(
    {
      [USER]: { balance: 10n ** 9n, quota },
      [THIRD]: { balance: 10n ** 9n, quota: 1_000_000n },
    },
    options,
  );
  return { ...space, chain, out, claimOut: join(space.dir, 'probe.claim.yaml') };
}

test('probe writes files that pass check as written, and sends nothing', async (t) => {
  const { scenario, out, claimOut, cli, chain, dir } = setup(t);
  const ran = await cli(['probe', scenario, '--out', out, '--json'], chain.rpc);
  assert.equal(ran.code, 0, ran.out + ran.err);
  const { report } = JSON.parse(ran.out);
  assert.equal(report.concluded, true);
  assert.equal(report.request.outcome, 'success');
  // Quota 1,000,000 wei at a gas price of 10.
  const gas = report.boundaries.find((b: { field: string }) => b.field === 'gas');
  assert.deepEqual(gas.approved, [{ from: '0', to: '100000' }]);
  assert.deepEqual(
    gas.edges.map((e: { value: string; outcome: string }) => [e.value, e.outcome]),
    [
      ['100000', 'success'],
      ['100001', 'refused'],
    ],
  );
  assert.equal(report.sequence[0].returns, false);
  assert.equal(report.sequence[1].outcome, 'success');

  const written = readFileSync(out, 'utf8');
  assert.match(written, /order: independent/);
  assert.match(written, /watch: \[user\]/);
  assert.match(readFileSync(claimOut, 'utf8'), /order: sequential[\s\S]*sender: user/);
  for (const file of [out, claimOut]) {
    // `wontpay` is not on the PATH of a clone, and these files may be left lying in one.
    assert.doesNotMatch(readFileSync(file, 'utf8'), /wontpay (check|prove|probe)\b/);
    const checked = await cli(['check', file], chain.rpc);
    assert.equal(checked.code, 0, checked.out);
  }
  assert.equal(chain.sent.length, 0);
  // The command it prints names the files, so it runs as printed.
  const second = join(dir, 'second.yaml');
  const printed = await cli(['probe', scenario, '--out', second], chain.rpc);
  assert.ok(
    printed.out.includes(`check ${second} ${join(dir, 'second.claim.yaml')}\n`),
    printed.out,
  );

  // Nothing is overwritten, and it says so before asking the node anything.
  const again = await cli(['probe', scenario, '--out', out], chain.rpc);
  assert.equal(again.code, 2);
  assert.match(again.err, /already exists/);
});

test('a bystander that moves is shown, and written down as a move', async (t) => {
  const { scenario: path, out, cli, chain } = setup(t, { leak: { account: OTHER, in: 'both' } });
  writeFileSync(
    path,
    scenario()
      .replace('accounts:', 'watch: [other]\naccounts:')
      .replace('steps:', `  other: ${OTHER}\nsteps:`),
  );
  const ran = await cli(['probe', path, '--out', out], chain.rpc);
  assert.equal(ran.code, 0, ran.out + ran.err);
  assert.match(
    ran.out,
    /sent by third +success, sponsor pays +other MOVED -0\.000000000000001 PHRS/,
  );
  assert.match(readFileSync(out, 'utf8'), /moves: \{ other: "-0\.000000000000001 PHRS" \}/);
  const checked = await cli(['check', out], chain.rpc);
  assert.equal(checked.code, 0, checked.out);
  assert.match(checked.out, /other moved by -0\.000000000000001 PHRS, as the file expects/);
});

test('an account the policy does not serve leads to no conclusion and no file', async (t) => {
  const { scenario, out, cli, chain } = setup(t, {}, 0n);
  const ran = await cli(['probe', scenario, '--out', out], chain.rpc);
  assert.equal(ran.code, 3, ran.out + ran.err);
  assert.match(ran.out, /Nothing can be concluded/);
  assert.match(ran.out, /approved nothing the probe tried/);
  assert.equal(existsSync(out), false);
});

test('a request that fails on its own gas limit is said so, not probed', async (t) => {
  // Constructed: willPay needs 40,000 gas, and the request has 30,000.
  const { scenario: path, out, cli, chain } = setup(t, { willPayGas: 40_000n });
  writeFileSync(path, scenario().replace('gas: 60000', 'gas: 30000'));
  const ran = await cli(['probe', path, '--out', out], chain.rpc);
  assert.equal(ran.code, 3, ran.out + ran.err);
  assert.match(
    ran.out,
    /fails because of its gas limit, so probing its other fields would say nothing/,
  );
  assert.match(ran.out, /covers the transaction itself \(21,000\) but not the sponsor's willPay/);
  assert.equal(existsSync(out), false);
});

test('the request to probe must be named when the file has several', async (t) => {
  const { scenario: path, cli, chain } = setup(t);
  writeFileSync(
    path,
    scenario(
      '  - { name: again, from: user, to: user, gas: 50000, expect: { outcome: success } }\n',
    ),
  );
  const ran = await cli(['probe', path], chain.rpc);
  assert.equal(ran.code, 2);
  assert.match(ran.err, /--step.*1, 2/);
  const named = await cli(['probe', path, '--step', '2'], chain.rpc);
  assert.equal(named.code, 0, named.out + named.err);
  assert.match(named.out, /Probe of "again"/);
});

test('what probe writes can be sent with prove, line by line, and verified', async (t) => {
  const { scenario: path, out, claimOut, keys, dir, pack, cli, chain: _ } = setup(t);
  const chain = constructedChain({
    [USER]: { balance: 10n ** 9n, quota: 1_000_000n },
    [STRANGER]: { balance: 10n ** 9n, quota: 1_000_000n },
  });
  const third = ['--account', `third=${STRANGER}`];
  const probed = await cli(['probe', path, ...third, '--out', out], chain.rpc);
  assert.equal(probed.code, 0, probed.out + probed.err);

  // The claim file, as written: the third party claims, then the user sends.
  const signing = [...keys.slice(0, 4), '--key', 'third=STRANGER_KEY'];
  const claim = await cli(['prove', claimOut, ...signing, '--pack', pack, '--yes'], chain.rpc);
  assert.equal(claim.code, 0, claim.out + claim.err);
  assert.match(claim.out, /All 2 steps matched/);
  const verified = await cli(['verify', pack], chain.rpc);
  assert.equal(verified.code, 0, verified.out);

  // One line of the file of single changes. The quota has moved on, so a fresh chain is used.
  const fresh = constructedChain({
    [USER]: { balance: 10n ** 9n, quota: 1_000_000n },
    [STRANGER]: { balance: 10n ** 9n, quota: 1_000_000n },
  });
  const line = await cli(
    ['prove', out, ...signing, '--step', '1', '--pack', join(dir, 'one'), '--yes'],
    fresh.rpc,
  );
  assert.equal(line.code, 0, line.out + line.err);
  assert.equal(fresh.sent.length, 2); // the commitment and the step
});

test('a third account that cannot send is said to tell nothing', async (t) => {
  const { scenario, cli, chain } = setup(t);
  const nobody = ['--account', 'third=0x6666666666666666666666666666666666666666'];
  const ran = await cli(['probe', scenario, ...nobody], chain.rpc);
  assert.equal(ran.code, 0, ran.out + ran.err);
  assert.match(ran.out, /sent by third +rejected/);
  assert.match(ran.out, /third sends are rejected before the policy is asked/);
});
