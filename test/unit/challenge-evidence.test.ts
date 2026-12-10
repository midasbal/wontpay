// The ten packs of our run on the organizers' ChallengeSponsor (evidence/challenge), verified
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
  ['08a-sizing-advice', 'verify-challenge-sizing-advice', 1],
  ['08b-sizing-boundary', 'verify-challenge-sizing-boundary', 1],
  ['08c-sizing-out-of-gas', 'verify-challenge-sizing-out-of-gas', 1],
  ['08d-sizing-refused', 'verify-challenge-sizing-refused', 1],
] as const;

/** Packs 02 to 07 and pack 08, which is A's own: its commitments and its steps are A's. */
const SIZING = PACKS.filter(([pack]) => pack.startsWith('08'));
const EARLIER = PACKS.filter(([pack]) => !pack.startsWith('08'));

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
  for (const [pack, , count] of EARLIER) {
    const plan = json(load(pack), 'plan.json');
    for (const step of plan.steps.slice(0, count)) {
      const want = pack === '07-free-rejection' ? 21n * GWEI : 10n * GWEI;
      assert.equal(BigInt(step.maxFeePerGas), want, `${pack} step ${step.index}`);
      assert.equal(step.maxPriorityFeePerGas, '0');
    }
  }
});

test("the sizing packs are A's: 2 gwei, a tip of 0, and A sends each commitment", () => {
  const A = '0xbC90048754D1De57D46b6A74dab2D39E4d68Fe37';
  for (const [pack] of SIZING) {
    const plan = json(load(pack), 'plan.json');
    assert.equal(plan.committer, A, pack);
    for (const step of plan.steps) {
      assert.equal(step.sender, A);
      assert.equal(step.maxFeePerGas, `${2n * GWEI}`);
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

test("08: the limits are the size report's, and the chain did what the check predicted on all four rows", () => {
  const report = JSON.parse(
    readFileSync(join(root, 'evidence', 'challenge', 'size-before-08.json'), 'utf8'),
  ).report;
  const gases = SIZING.map(([pack]) => json(load(pack), 'plan.json').steps[0].gas);
  const success = BigInt(report.boundary.lowestSuccess);
  assert.deepEqual(gases, [
    `${report.advice.gasLimit}`,
    `${success}`,
    `${success - 1n}`,
    `${BigInt(report.boundary.lowestApproved) - 1n}`,
  ]);
  for (const [pack] of SIZING) {
    const plan = json(load(pack), 'plan.json');
    const [step] = stepsOf(load(pack), 1);
    assert.equal(step.observed.outcome, plan.steps[0].prediction.outcome, pack);
    assert.deepEqual(step.differences, [], pack);
    // B's quota is watched, and held.
    const watched = step.observed.watched.find((w: { name: string }) => w.name === 'b');
    assert.equal(watched.mustHold, true);
    assert.equal(watched.quota.before, watched.quota.after);
  }
});

test('08a: the advice reserves limit x fee, 7.25 times less than the kit size for the same gas used', () => {
  const [advice] = stepsOf(load('08a-sizing-advice'), 1);
  const [, kit] = stepsOf(load('05-gas'), 2);
  const reserved = (step: typeof advice) =>
    BigInt(step.observed.quota.before) - BigInt(step.observed.quota.after);
  assert.equal(reserved(advice), 36_866n * 2n * GWEI);
  assert.equal(reserved(kit), 53_477n * 10n * GWEI);
  assert.equal((Number(reserved(kit)) / Number(reserved(advice))).toFixed(2), '7.25');
  assert.equal(advice.observed.receipt.gasUsed, kit.observed.receipt.gasUsed);
  assert.deepEqual([advice.observed.paidBy, advice.observed.receipt.status], ['sponsor', 1]);
});

test('08b: the lowest limit at which the node said the call succeeds succeeded on chain', () => {
  const [step] = stepsOf(load('08b-sizing-boundary'), 1);
  assert.equal(json(load('08b-sizing-boundary'), 'plan.json').steps[0].gas, '34266');
  assert.deepEqual(
    [step.observed.outcome, step.observed.paidBy, step.observed.receipt.status],
    ['success', 'sponsor', 1],
  );
});

test('08c: approved, the call ran out of gas, included with status 0, the sponsor paid, the quota used', () => {
  const [step] = stepsOf(load('08c-sizing-out-of-gas'), 1);
  const { observed } = step;
  assert.equal(json(load('08c-sizing-out-of-gas'), 'plan.json').steps[0].gas, '34265');
  assert.deepEqual(
    [observed.outcome, observed.paidBy, observed.decidedBy, observed.receipt.status],
    ['call-out-of-gas', 'sponsor', 'receipt', 0],
  );
  // All of the limit was used, the sender's balance did not move, and the whole reservation went.
  assert.equal(observed.receipt.gasUsed, '34265');
  assert.equal(observed.senderBalance.before, observed.senderBalance.after);
  assert.equal(BigInt(observed.quota.before) - BigInt(observed.quota.after), 34_265n * 2n * GWEI);
  assert.equal(
    BigInt(observed.vault.before) - BigInt(observed.vault.after),
    BigInt(observed.receipt.gasUsed) * BigInt(observed.receipt.effectiveGasPrice),
  );
});

test('08d: below where willPay approves the request is refused, A pays the whole limit, the quota is unchanged', () => {
  const [step] = stepsOf(load('08d-sizing-refused'), 1);
  const { observed } = step;
  assert.deepEqual(
    [observed.outcome, observed.paidBy, observed.receipt.status],
    ['refused', 'sender', 0],
  );
  assert.equal(observed.receipt.gasUsed, '33956');
  assert.equal(observed.quota.before, observed.quota.after);
  assert.equal(
    BigInt(observed.senderBalance.before) - BigInt(observed.senderBalance.after),
    BigInt(observed.receipt.gasUsed) * BigInt(observed.receipt.effectiveGasPrice),
  );
});

test('the snapshot after pack 08 reads the balances and quota the packs end with', () => {
  const after = JSON.parse(
    readFileSync(join(root, 'evidence', 'challenge', 'after-08.json'), 'utf8'),
  ).snapshots[0];
  const [step] = stepsOf(load('08d-sizing-refused'), 1);
  assert.equal(after.accounts.a.balance, step.observed.senderBalance.after);
  assert.equal(after.accounts.a.quota, step.observed.quota.after);
});
