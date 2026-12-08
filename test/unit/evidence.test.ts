// The two rehearsal packs, verified offline against what the chain answered when they were
// recorded. The edited copies are made here; the chain data is real.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { verdictOf } from '../../src/cli/render-verify.ts';
import { commitmentHash, type PackFiles, verify } from '../../src/core/index.ts';
import { readPack } from '../../src/node/index.ts';
import { loadFixture, replayRpc, root } from '../helpers/fixtures.ts';

function load(name: string) {
  const fixture = loadFixture(name);
  return { fixture, files: readPack(join(root, fixture.subject.pack as string)) };
}

for (const name of ['verify-faucet', 'verify-order', 'verify-watch']) {
  test(`${name}: the rehearsal pack matches the chain and every step went as committed`, async () => {
    const { fixture, files } = load(name);
    const report = await verify(replayRpc(fixture), files);
    assert.deepEqual(report.differences, []);
    assert.equal(verdictOf(report), 'ok');
    const plan = JSON.parse(files['plan.json'] as string);
    const before = JSON.parse(files['snapshot-before.json'] as string);
    assert.equal(commitmentHash(plan, before), report.commitment.hash);
  });
}

test('the rehearsal packs hold signed bytes only for transactions that are on chain', () => {
  const { files } = load('verify-faucet');
  const raws = [1, 2, 3, 4].map((n) => JSON.parse(files[`steps/0${n}.json`] as string).raw);
  assert.deepEqual(
    raws.map((raw) => raw === null),
    [false, false, false, true],
  );
});

test('verify-watch: the pack carries the bystander at the block before and of each step', async () => {
  const { fixture, files } = load('verify-watch');
  const report = await verify(replayRpc(fixture), files);
  // The bystander is held on the first step; on the second it is the claimed account.
  assert.match(report.steps[0]?.observed ?? '', /1 watched unmoved/);
  assert.doesNotMatch(report.steps[1]?.observed ?? '', /watched/);
  const seen = [1, 2].map((n) => JSON.parse(files[`steps/0${n}.json`] as string).observed.watched);
  assert.deepEqual(
    seen.map(([w]) => [w.name, w.mustHold, w.quota.before === w.quota.after]),
    [
      ['other', true, true],
      ['other', false, true],
    ],
  );
  const path = 'steps/01.json';
  const step = JSON.parse(files[path] as string);
  step.observed.watched[0].quota.after = '1';
  const edited = await verify(replayRpc(fixture), { ...files, [path]: JSON.stringify(step) });
  assert.match(edited.differences.join('\n'), /watched/);
});

test('an edited rehearsal pack fails', async () => {
  const { fixture, files } = load('verify-order');
  const edited = async (path: string, from: string | RegExp, to: string) => {
    const changed: PackFiles = { ...files, [path]: (files[path] as string).replace(from, to) };
    assert.notEqual(changed[path], files[path], path);
    const report = await verify(replayRpc(fixture), changed);
    assert.equal(verdictOf(report), 'differs', path);
    return report.differences.join('\n');
  };
  // The verdict of the refused step, claimed as paid by the sponsor.
  assert.match(
    await edited('steps/02.json', '"paidBy": "sender"', '"paidBy": "sponsor"'),
    /paidBy/,
  );
  // A prediction rewritten after the fact no longer matches what was committed on chain.
  assert.match(
    await edited('plan.json', '"outcome": "refused"', '"outcome": "success"'),
    /commitment transaction\.data/,
  );
  assert.match(await edited('steps/01.json', /"gasUsed": "\d+"/, '"gasUsed": "21000"'), /gasUsed/);
});
