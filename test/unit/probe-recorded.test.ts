// The four probes of the demonstrations, replayed from recorded chain data. Each written file is
// then judged by `check` against the same recording.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { loadFixture, replayRpc, root } from '../helpers/fixtures.ts';
import { workspace } from '../helpers/run.ts';

async function probed(t: TestContext, name: string) {
  const { dir, cli } = workspace(t);
  const fixture = loadFixture(`probe-${name}`);
  const { scenario, step } = fixture.subject;
  const rpc = () => replayRpc(fixture);
  const out = join(dir, 'probe.yaml');
  const claim = join(dir, 'probe.claim.yaml');
  const argv = ['probe', join(root, scenario as string), ...(step ? ['--step', step] : [])];

  const human = await cli(argv, rpc());
  assert.equal(human.code, 0, human.out + human.err);
  const json = await cli([...argv, '--out', out, '--json'], rpc());
  assert.equal(json.code, 0, json.out + json.err);

  // Each written file passes check as written.
  for (const file of [out, claim].filter((path) => existsSync(path))) {
    const checked = await cli(['check', file], rpc());
    assert.equal(checked.code, 0, checked.out + checked.err);
  }
  const { report } = JSON.parse(json.out);
  const ranges = Object.fromEntries(
    report.boundaries.map((b: { field: string; approved: unknown[] }) => [b.field, b.approved]),
  );
  return { text: human.out, report, ranges, claimed: existsSync(claim) };
}

test('probe of the live FaucetSponsor: the gas limit ends at the daily allowance', async (t) => {
  const { text, ranges, claimed } = await probed(t, 'faucet');
  assert.deepEqual(ranges.gas, [{ from: '0', to: '10000000' }]);
  assert.match(text, /gas limit +up to 10,000,000 +steps 13, 14/);
  assert.match(text, /claimed with chain ID 1 +willPay true/);
  assert.match(text, /claimed by third +willPay false +user unmoved/);
  assert.match(text, /Step\(s\) 14: refused, yet eth_call in the maxFeePerGas form says success/);
  assert.ok(claimed);
});

test('probe of the reference policy: its gas cap and its fee boundary', async (t) => {
  const { text, ranges, claimed } = await probed(t, 'reference');
  assert.deepEqual(ranges.gas, [{ from: '0', to: '200000' }]);
  assert.deepEqual(ranges.maxFeePerGas, [{ from: '0', to: '20000000000' }]);
  assert.deepEqual(ranges.value, [{ from: '0', to: '0' }]);
  assert.doesNotMatch(text, /MOVED/);
  assert.match(text, /another target +refused, sender pays/);
  assert.ok(claimed);
});

test('probe of the field order mutant: every approved fee is below the base fee', async (t) => {
  const { text, ranges, claimed } = await probed(t, 'field-order');
  assert.deepEqual(ranges.maxFeePerGas, [{ from: '0', to: '200000' }]);
  assert.match(text, /As written: refused, sender pays/);
  assert.match(text, /every approved maxFeePerGas found is at most 200,000 wei, and the base fee/);
  assert.equal(claimed, false);
});

test('probe of the payerData mutant: a stranger naming the user spends its quota', async (t) => {
  const { text, report } = await probed(t, 'identity');
  assert.match(
    text,
    /sent by third, payerData names user +success, sponsor pays +user MOVED -0\.00015 PHRS/,
  );
  assert.match(report.scenario, /moves: \{ user: "-0\.00015 PHRS" \}/);
});
