// The six packs of our run on the organizers' ChallengeSponsor (evidence/challenge), verified
// offline against what the chain answered when they were recorded, and read for the claims the
// submission makes about them. The chain data is real; edited copies are made here.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { verdictOf } from '../../src/cli/render-verify.ts';
import { commitmentHash, type PackFiles, parseSuite, verify } from '../../src/core/index.ts';
import { readPack, recordedTransactions } from '../../src/node/index.ts';
import { loadFixture, replayRpc, root } from '../helpers/fixtures.ts';

const PACKS = [
  ['02-control-b', 'verify-challenge-control-b', 1],
  ['03-identity', 'verify-challenge-identity', 1],
  ['04-isolation', 'verify-challenge-isolation', 4],
  ['05-gas', 'verify-challenge-gas', 2],
  ['06-accounting', 'verify-challenge-accounting', 3],
  ['07-free-rejection', 'verify-challenge-free-rejection', 1],
] as const;

const GWEI = 1_000_000_000n;
const B = '0xB04977D980649AF3Ee1C53171980Bbfa281b3900';

const load = (pack: string): PackFiles => readPack(join(root, 'evidence', 'challenge', pack));
const json = (files: PackFiles, path: string) => JSON.parse(files[path] as string);
const stepsOf = (files: PackFiles, count: number) =>
  Array.from({ length: count }, (_, i) => json(files, `steps/0${i + 1}.json`));

for (const [pack, fixture, count] of PACKS) {
  test(`${pack}: the pack matches the chain and every step went as committed`, async () => {
    const files = load(pack);
    const report = await verify(replayRpc(loadFixture(fixture)), files);
    assert.deepEqual(report.differences, []);
    assert.equal(verdictOf(report), 'ok');
    assert.equal(report.steps.length, count);
    assert.equal(
      commitmentHash(json(files, 'plan.json'), json(files, 'snapshot-before.json')),
      report.commitment.hash,
    );
    assert.equal(json(files, 'pack.json').status, 'complete');
  });

  test(`${pack}: the file it was run from describes the plan that was committed`, () => {
    const path = `scenarios/challenge/${pack}.yaml`;
    const suite = parseSuite(readFileSync(join(root, path), 'utf8'), { source: path });
    const plan = json(load(pack), 'plan.json');
    assert.equal(suite.name, plan.name);
    assert.equal(suite.steps.length, count);
    for (const [i, step] of suite.steps.entries()) {
      const planned = plan.steps[i];
      assert.equal(step.name, planned.name);
      assert.equal(step.from, planned.from);
      assert.equal(suite.accounts[step.from]?.toLowerCase(), planned.sender.toLowerCase());
      assert.equal(step.gas.toString(), planned.gas);
      assert.equal(step.maxFeePerGas.toString(), planned.maxFeePerGas);
      assert.equal(step.maxPriorityFeePerGas.toString(), planned.maxPriorityFeePerGas);
    }
  });
}

test('the fee is explicit: 10 gwei on every step, and 21 gwei only on the bid the node must turn away', () => {
  for (const [pack, , count] of PACKS) {
    const plan = json(load(pack), 'plan.json');
    for (const step of plan.steps.slice(0, count)) {
      const want = pack === '07-free-rejection' ? 21n * GWEI : 10n * GWEI;
      assert.equal(BigInt(step.maxFeePerGas), want, `${pack} step ${step.index}`);
      assert.equal(step.maxPriorityFeePerGas, '0');
    }
  }
});

test('B sends one transaction in all, its control; no commitment comes from B', () => {
  const senders = PACKS.flatMap(([pack]) =>
    json(load(pack), 'plan.json').steps.map((step: { sender: string }) => step.sender),
  );
  assert.equal(senders.filter((sender) => sender === B).length, 1);
  for (const [pack] of PACKS) {
    const plan = json(load(pack), 'plan.json');
    assert.notEqual(plan.committer, B, pack);
  }
});

test("a sponsored success reserves gas x maxFeePerGas of the sender's quota, and the sponsor pays the gas", () => {
  for (const [pack, , count] of PACKS) {
    for (const step of stepsOf(load(pack), count)) {
      const { observed } = step;
      if (observed.paidBy !== 'sponsor' || observed.outcome !== 'success') continue;
      const plan = json(load(pack), 'plan.json').steps[step.index - 1];
      const reserved = BigInt(observed.quota.before) - BigInt(observed.quota.after);
      assert.equal(reserved, BigInt(plan.gas) * BigInt(plan.maxFeePerGas), `${pack} ${step.index}`);
      // The sender's balance did not change: the sponsor paid.
      assert.equal(observed.senderBalance.before, observed.senderBalance.after);
      assert.equal(observed.receipt.status, 1);
    }
  }
});

test('05: 30,000 gas is refused and costs A its gas; the kit size is approved and the sponsor pays', () => {
  const [low, kit] = stepsOf(load('05-gas'), 2);
  assert.equal(json(load('05-gas'), 'plan.json').steps[0].gas, '30000');
  assert.deepEqual(
    [low.observed.outcome, low.observed.paidBy, low.observed.receipt.status],
    ['refused', 'sender', 0],
  );
  assert.equal(low.observed.quota.before, low.observed.quota.after);
  // The sender paid for the whole limit: the sponsor's check ran out of gas.
  assert.equal(
    BigInt(low.observed.senderBalance.before) - BigInt(low.observed.senderBalance.after),
    BigInt(low.observed.receipt.gasUsed) * BigInt(low.observed.receipt.effectiveGasPrice),
  );
  assert.deepEqual(
    [kit.observed.outcome, kit.observed.paidBy, kit.observed.receipt.status],
    ['success', 'sponsor', 1],
  );
});

test("05 holds the sponsor's own preview next to the node's answer, saved from check", () => {
  const text = readFileSync(
    join(root, 'evidence', 'challenge', '05-gas', 'check-05-gas.txt'),
    'utf8',
  );
  assert.match(
    text,
    /The sponsor's own preview says Approved, reserving 0\.0003 PROS, but on the node willPay runs out of gas at this limit: the request would be refused and the sender pays\./,
  );
});

test("06: an app revert and a direct willPay call both use A's quota; who paid differs", () => {
  const [revert, direct, success] = stepsOf(load('06-accounting'), 3);
  assert.deepEqual([revert.observed.outcome, revert.observed.paidBy], ['app-revert', 'sponsor']);
  assert.deepEqual([direct.observed.outcome, direct.observed.paidBy], ['success', 'sender']);
  assert.deepEqual([success.observed.outcome, success.observed.paidBy], ['success', 'sponsor']);
  // The direct call is an ordinary transaction (type 2), the others are sponsored (type 0x53).
  assert.match(direct.raw, /^0x02/);
  assert.match(revert.raw, /^0x53/);
  for (const step of [revert, direct, success]) {
    assert.ok(BigInt(step.observed.quota.before) > BigInt(step.observed.quota.after));
  }
});

test('04: every boundary request is refused, paid by its sender, and leaves the quota alone', () => {
  for (const step of stepsOf(load('04-isolation'), 4)) {
    assert.deepEqual([step.observed.outcome, step.observed.paidBy], ['refused', 'sender']);
    assert.equal(step.observed.quota.before, step.observed.quota.after);
    assert.equal(step.observed.receipt.status, 0);
  }
});

test('07: the node turned the bid away with error 165 and nothing was included or paid', () => {
  const [bid] = stepsOf(load('07-free-rejection'), 1);
  assert.equal(bid.raw, null);
  assert.equal(bid.send.accepted, false);
  assert.match(bid.send.error, /errcode: 165, errmsg: TX_SPONSOR_GASPRICE_TOO_HIGH/);
  assert.deepEqual(
    [bid.observed.included, bid.observed.paidBy, bid.observed.receipt],
    [false, 'nobody', null],
  );
  assert.equal(bid.observed.senderBalance.before, bid.observed.senderBalance.after);
});

test('every challenge transaction is one prove will never sign again', () => {
  const recorded = recordedTransactions();
  for (const [pack, , count] of PACKS) {
    const files = load(pack);
    assert.equal(
      recorded.get(json(files, 'commitment.json').txHash),
      `evidence/challenge/${pack}/commitment.json`,
    );
    for (const step of stepsOf(files, count)) {
      assert.equal(
        recorded.get(step.txHash),
        `evidence/challenge/${pack}/steps/0${step.index}.json`,
      );
    }
  }
});

test('an edited challenge pack fails', async () => {
  const files = load('05-gas');
  const rpc = () => replayRpc(loadFixture('verify-challenge-gas'));
  const edited = async (path: string, from: string | RegExp, to: string) => {
    const changed: PackFiles = { ...files, [path]: (files[path] as string).replace(from, to) };
    assert.notEqual(changed[path], files[path], path);
    const report = await verify(rpc(), changed);
    assert.equal(verdictOf(report), 'differs', path);
    return report.differences.join('\n');
  };
  // The refusal claimed as a sponsor payment.
  assert.match(
    await edited('steps/01.json', '"paidBy": "sender"', '"paidBy": "sponsor"'),
    /paidBy/,
  );
  // A plan rewritten after the fact no longer matches what was committed on chain.
  assert.match(
    await edited('plan.json', '"gas": "30000"', '"gas": "53477"'),
    /commitment transaction\.data/,
  );
});
