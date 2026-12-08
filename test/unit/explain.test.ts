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
  ['A7-app-revert', 'app-revert', 'sponsor', 'undetermined', 'undetermined'],
  ['A7-refused-1', 'refused', 'sender', 'success', 'refused'],
  ['A7-refused-2', 'refused', 'sender', 'success', 'refused'],
  ['A7-refused-3', 'refused', 'sender', 'refused', 'refused'],
  ['B2-targeted-success', 'success', 'sponsor', 'success', 'success'],
  ['extra-success-1', 'success', 'sponsor', 'success', 'success'],
  ['extra-success-2', 'success', 'sponsor', 'success', 'success'],
  ['extra-refused', 'refused', 'sender', 'success', 'refused'],
];

for (const [name, outcome, paidBy, maxFee, gasPrice] of known) {
  test(`explain ${name}: ${outcome}, paid by ${paidBy}`, async () => {
    const fixture = loadFixture(name);
    const story = await explain(replayRpc(fixture), fixture.subject.txHash);
    assert.equal(story.outcome, outcome);
    assert.equal(story.paidBy, paidBy);
    assert.equal(story.senderBalance.check, 'consistent');
    assert.equal(story.vault.check.status, 'matches');
    assert.equal(story.replay.maxFee.outcome, maxFee);
    assert.equal(story.replay.gasPrice.outcome, gasPrice);
    // The receipt names the sponsor even when the sender was charged.
    assert.equal(story.receiptPayer, story.sponsor);
    const change = story.senderBalance.after - story.senderBalance.before;
    assert.equal(change, paidBy === 'sender' ? -story.fee.amount : 0n);
    const debit = story.vault.before - story.vault.after;
    assert.equal(debit, paidBy === 'sponsor' ? story.fee.amount : 0n);
  });
}
