// The two rehearsal packs, verified offline against what the chain answered when they were
// recorded. The edited copies are made here; the chain data is real.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { renderVerify, verdictOf } from '../../src/cli/render-verify.ts';
import { commitmentHash, type PackFiles, verify } from '../../src/core/index.ts';
import { readPack, recordedTransactions } from '../../src/node/index.ts';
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

// The last step of this pack never reached a block. Its lookup by hash is edited here to what a
// node could say afterwards; the pack ends at the block of its final snapshot.
test('verify-faucet: what the node lists after the run is a note, in the run a failure', async () => {
  const { fixture, files } = load('verify-faucet');
  const { txHash } = JSON.parse(files['steps/04.json'] as string);
  const end = BigInt(JSON.parse(files['snapshot-after.json'] as string).block.number);
  const judged = async (blockNumber: string | null) => {
    const edited = structuredClone(fixture);
    const lookup = edited.exchanges.find(
      (e) => e.method === 'eth_getTransactionByHash' && (e.params as string[])[0] === txHash,
    );
    assert.ok(lookup);
    lookup.response = { result: { hash: txHash, blockNumber } };
    return verify(replayRpc(edited), files);
  };
  const hex = (n: bigint) => `0x${n.toString(16)}`;

  const pending = await judged(null);
  assert.equal(verdictOf(pending), 'ok');
  assert.match(pending.later.join(), /pending at the node now, after the run ended/);

  const later = await judged(hex(end + 1n));
  assert.equal(verdictOf(later), 'ok');
  assert.match(
    later.later.join(),
    new RegExp(`included later, at block ${end + 1n}, after the run`),
  );
  assert.match(renderVerify(later, false), /After the run \(not part of the verdict\)/);

  const during = await judged(hex(end));
  assert.equal(verdictOf(during), 'differs');
  assert.match(
    during.differences.join('\n'),
    new RegExp(`included at block ${end}, during the run`),
  );
  assert.deepEqual(during.later, []);
});

test('the published packs name every transaction that must not be signed again', () => {
  const recorded = recordedTransactions();
  const { files } = load('verify-faucet');
  for (const n of [1, 4]) {
    const { txHash } = JSON.parse(files[`steps/0${n}.json`] as string);
    assert.equal(recorded.get(txHash), `evidence/rehearsal/faucet-sponsor/steps/0${n}.json`);
  }
});
