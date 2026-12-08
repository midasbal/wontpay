import assert from 'node:assert/strict';
import { test } from 'node:test';
import { explain, type Outcome, type Payer } from '../../src/core/index.ts';
import { loadFixture, replayRpc } from '../helpers/fixtures.ts';

type Row = [name: string, outcome: Outcome, paidBy: Payer, maxFee: Outcome, gasPrice: Outcome];

// Outcome and payer as established by exp-01 (E2 to E5) and recon (the rest).
const known: Row[] = [
  ['E2', 'success', 'sponsor', 'success', 'success'],
  ['E3', 'refused', 'sender', 'success', 'refused'],
  ['E4', 'refused', 'sender', 'refused', 'refused'],
  ['E5', 'refused', 'sender', 'refused', 'refused'],
  ['A7-success', 'success', 'sponsor', 'success', 'success'],
  ['A7-app-revert', 'app-revert', 'sponsor', 'undetermined', 'app-revert'],
  ['A7-refused-1', 'refused', 'sender', 'success', 'refused'],
  ['A7-refused-2', 'refused', 'sender', 'success', 'refused'],
  ['A7-refused-3', 'refused', 'sender', 'refused', 'refused'],
  ['B2-targeted-success', 'success', 'sponsor', 'success', 'success'],
  ['extra-success-1', 'success', 'sponsor', 'success', 'success'],
  ['extra-success-2', 'success', 'sponsor', 'success', 'success'],
  ['extra-refused', 'refused', 'sender', 'success', 'refused'],
  // Three transactions of one sender in block 34084949.
  ['multi-1', 'success', 'sponsor', 'success', 'success'],
  ['multi-2', 'success', 'sponsor', 'success', 'success'],
  ['multi-3', 'success', 'sponsor', 'success', 'success'],
];

for (const [name, outcome, paidBy, maxFee, gasPrice] of known) {
  test(`explain ${name}: ${outcome}, paid by ${paidBy}`, async () => {
    const fixture = loadFixture(name);
    const story = await explain(replayRpc(fixture), fixture.subject.txHash);
    assert.equal(story.outcome, outcome);
    assert.equal(story.paidBy, paidBy);
    const { senderBalance, vault, replay } = story;
    assert.ok(senderBalance && vault && replay);
    assert.equal(senderBalance.check, 'consistent');
    assert.equal(vault.check.status, 'matches');
    assert.equal(replay.maxFee.outcome, maxFee);
    assert.equal(replay.gasPrice.outcome, gasPrice);
    // The receipt names the sponsor even when the sender was charged.
    assert.equal(story.receiptPayer, story.sponsor);
    const change = senderBalance.after - senderBalance.before;
    assert.equal(change, paidBy === 'sender' ? -story.fee.amount : 0n);
    // The vault settles once per block, for every transaction it paid.
    const paidInBlock = BigInt(name.startsWith('multi-') ? 3 : paidBy === 'sponsor' ? 1 : 0);
    assert.equal(vault.before - vault.after, paidInBlock * story.fee.amount);
  });
}

test('replay says when earlier transactions of the block are not applied', async () => {
  for (const [name, earlier] of [
    ['multi-1', 0],
    ['multi-2', 1],
    ['multi-3', 2],
  ] as const) {
    const fixture = loadFixture(name);
    const story = await explain(replayRpc(fixture), fixture.subject.txHash);
    assert.deepEqual([story.block.index, story.block.transactions], [earlier, 3]);
    const flagged = story.caveats.some((c) => c.includes(`inexact: ${earlier} transaction(s)`));
    assert.equal(flagged, earlier > 0, name);
  }
});
