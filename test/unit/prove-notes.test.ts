// What `prove` saves about a step in the pack, and how the plan table shows amounts.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { renderPlan } from '../../src/cli/render-prove.ts';
import {
  formatAmount,
  formatRounded,
  formatRoundedUp,
  type PlanStep,
  type PlanSummary,
} from '../../src/core/index.ts';
import { stepCost } from '../../src/core/prove/plan.ts';
import { constructedChain } from '../helpers/chain.ts';
import { FUNDED, workspace } from '../helpers/run.ts';

const json = (path: string) => JSON.parse(readFileSync(path, 'utf8'));

test('prove saves what it noticed about a step into the pack, and verify shows it as recorded', async (t) => {
  const { prove, pack, cli } = workspace(t);
  const chain = constructedChain(FUNDED, { listsRefused: true });
  const ran = await cli(prove, chain.rpc, 'yes');
  assert.equal(ran.code, 0, ran.out + ran.err);

  const third = json(join(pack, 'steps/03.json'));
  assert.deepEqual(third.notes, [
    third.notes[0],
    third.notes[1],
    `At the end of the run, block ${json(join(pack, 'snapshot-after.json')).block.number}, the node still lists it as pending, and no block up to there holds it.`,
  ]);
  // The node's error 80004, said in words, saved as it was said.
  assert.match(
    third.notes[1],
    /^What the error means: The transaction was not included, so nobody paid\. The sender account does not exist on chain yet\. To change it: /,
  );
  assert.match(
    third.notes[0],
    /^the node refused it but still lists it as pending\. No block up to \d+ holds it\.$/,
  );
  // Steps that had nothing to note carry no field at all, as packs made before it existed.
  assert.equal('notes' in json(join(pack, 'steps/01.json')), false);
  assert.equal('notes' in json(join(pack, 'steps/02.json')), false);
  assert.match(
    readFileSync(join(pack, 'attribution.md'), 'utf8'),
    /Recorded by `prove` during the run: the node refused it/,
  );

  const checked = await cli(['verify', pack], chain.rpc);
  assert.equal(checked.code, 0, checked.out);
  assert.match(
    checked.out,
    /Recorded by prove during the run \(as saved in the pack; not derived again\)/,
  );
  assert.match(
    checked.out,
    /Step 3, 0x[0-9a-f]{64}: the node refused it but still lists it as pending/,
  );
  // The same bytes read from the node now are a separate section, derived at verify time.
  assert.match(checked.out, /After the run \(not part of the verdict\)/);
});

test('a note that was edited after the run no longer verifies', async (t) => {
  const { prove, pack, cli } = workspace(t);
  const chain = constructedChain(FUNDED, { listsRefused: true });
  assert.equal((await cli(prove, chain.rpc, 'yes')).code, 0);
  const path = join(pack, 'steps/03.json');
  const step = json(path);
  step.notes[0] = 'the node refused it and never listed it';
  writeFileSync(path, `${JSON.stringify(step, null, 2)}\n`);
  const checked = await cli(['verify', pack], chain.rpc);
  assert.equal(checked.code, 1, checked.out);
  assert.match(checked.out, /attribution\.md is not what the data in the pack produces/);
});

test('a node that does not list the refused bytes leaves the end-of-run note alone and says so', async (t) => {
  const { prove, pack, cli } = workspace(t);
  const chain = constructedChain(FUNDED);
  assert.equal((await cli(prove, chain.rpc, 'yes')).code, 0);
  const third = json(join(pack, 'steps/03.json'));
  assert.deepEqual(third.notes, [
    third.notes[0],
    `At the end of the run, block ${json(join(pack, 'snapshot-after.json')).block.number}, the node does not list it.`,
  ]);
  assert.match(third.notes[0], /^What the error means: /);
});

const step = (over: Record<string, unknown>): PlanStep =>
  ({
    gas: '30000',
    maxFeePerGas: '10000000000',
    value: '0',
    to: '0x2',
    sender: '0x1',
    willPay: null,
    prediction: { outcome: 'refused', payer: 'sender', quotaChange: '0' },
    ...over,
  }) as unknown as PlanStep;

test('what a sender is estimated to pay never passes what it can pay at most', () => {
  // A refusal at 30,000 gas, for which the node's estimate of willPay is 44,564.
  const refused = stepCost(step({}), 44_564n);
  assert.equal(refused.expected, 30_000n * 10_000_000_000n);
  assert.ok(refused.expected <= refused.senderWorst);
  // With a value attached, the most includes it; the estimate does not.
  const withValue = stepCost(step({ value: '1' }), 44_564n);
  assert.equal(withValue.senderWorst, 30_000n * 10_000_000_000n + 1n);
  assert.ok(withValue.expected <= withValue.senderWorst);
  // A direct call, estimated above the limit it is signed with.
  const direct = stepCost(
    step({
      willPay: {} as PlanStep['willPay'],
      prediction: {
        outcome: 'success',
        payer: 'sender',
        quotaChange: null,
      } as PlanStep['prediction'],
    }),
    80_000n,
  );
  assert.equal(direct.expected, direct.senderWorst);
  // An estimate under the limit is used as it is.
  assert.equal(stepCost(step({}), 20_000n).expected, 20_000n * 10_000_000_000n);
  assert.equal(stepCost(step({}), null).expected, 30_000n * 10_000_000_000n);
});

test('amounts in the plan keep 9 significant digits, so one wei beside a fee does not show', () => {
  const fee = 53_477n * 10_000_000_000n;
  assert.equal(formatRounded(fee), '0.00053477 PROS');
  assert.equal(formatRounded(fee + 1n), '0.00053477 PROS');
  assert.equal(formatRounded(0n), '0 PROS');
  assert.equal(formatRounded(-fee - 1n), '-0.00053477 PROS');
  // A value of nine digits or fewer is exact, however small.
  assert.equal(formatRounded(1n), '0.000000000000000001 PROS');
  assert.equal(formatRounded(123_456_789n), '0.000000000123456789 PROS');
  assert.equal(formatRounded(34_266n * 1_000_000_000n), '0.000034266 PROS');
});

test('the plan table shows a step that attaches 1 wei without the stray digits', () => {
  const planned = step({
    value: '1',
    index: 1,
    name: 'attaches 1 wei',
    from: 'user',
  });
  const cost = stepCost(planned, 44_564n);
  const summary = {
    plan: { name: 'x', accounts: {}, steps: [planned], committer: 'user' },
    report: { source: 'x.yaml', accounts: {}, steps: [] },
    steps: [cost],
    commitment: { expected: 22_280n * 1_000_000_000n },
    expected: cost.expected,
    worst: { user: cost.senderWorst },
    sponsorWorst: cost.sponsorWorst,
  } as unknown as PlanSummary;
  const shown = renderPlan(summary, undefined, false);
  assert.doesNotMatch(shown, /0\.0003000000000/);
  const row = shown.split('\n').find((line) => line.includes('attaches 1 wei')) as string;
  // The estimate and the exact sponsor figure read 0.0003; the sender bound beside them is rounded up, never below the truth.
  assert.equal(row.match(/0\.0003 PROS/g)?.length, 2, row);
  assert.equal(row.match(/0\.000300000001 PROS/g)?.length, 1, row);
  assert.match(shown, /At most, if every fee limit were reached: user 0\.000300000001 PROS/);
});

test('an upper bound is rounded up and an estimate is not: the 534770000000001 wei case', () => {
  const wei = 534_770_000_000_001n;
  assert.equal(formatRounded(wei), '0.00053477 PROS');
  assert.equal(formatRoundedUp(wei), '0.000534770001 PROS');
  // The truth, printed exactly, is what the rounded bound must not fall below.
  assert.equal(formatAmount(wei), '0.000534770000000001 PROS');
  // An exact value, and one of nine digits or fewer, are not moved.
  assert.equal(formatRoundedUp(53_477n * 10_000_000_000n), '0.00053477 PROS');
  assert.equal(formatRoundedUp(1n), '0.000000000000000001 PROS');
  assert.equal(formatRoundedUp(0n), '0 PROS');
  // Over many values, the rounded bound never falls below the value, and the estimate stays near it.
  const parse = (shown: string) => {
    const [whole = '0', frac = ''] = shown.replace(' PROS', '').split('.');
    return BigInt(whole) * 10n ** 18n + BigInt(frac.padEnd(18, '0'));
  };
  for (let n = 1n; n < 40n; n += 1n) {
    const value = 7_919n ** n + n;
    assert.ok(parse(formatRoundedUp(value)) >= value, `${value}`);
    assert.ok(parse(formatRoundedUp(value)) - value < value / 10n ** 8n + 1n, `${value}`);
  }
  // A negative bound moves towards zero: up is towards the larger number.
  assert.equal(formatRoundedUp(-534_770_000_000_001n), '-0.00053477 PROS');
});
