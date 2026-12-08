// Every combination of constructed answers. None of this is chain data.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type Authorization, type CallResult, judge, type Outcome } from '../../src/core/index.ts';

const ok: CallResult = { kind: 'ok', data: '0x' };
const revert: CallResult = { kind: 'revert' };
const rejected: CallResult = { kind: 'rejected', reason: 'no' };
const unknown: CallResult = { kind: 'unknown', message: 'odd' };

type Row = [CallResult, CallResult, Authorization | null, boolean, Outcome];

const rows: Row[] = [
  [ok, ok, null, false, 'success'],
  [ok, ok, 'refused', false, 'undetermined'],
  [rejected, ok, null, false, 'rejected'],
  [unknown, ok, null, false, 'undetermined'],
  [revert, ok, null, false, 'refused'],
  [revert, revert, null, false, 'undetermined'],
  [revert, ok, 'refused', false, 'refused'],
  [revert, revert, 'refused', false, 'refused'],
  [revert, revert, 'approved', false, 'app-revert'],
  // Approved and the call works alone, yet together they fail: not to be guessed.
  [revert, ok, 'approved', false, 'undetermined'],
  [revert, ok, 'unknown', false, 'refused'],
  // The node's form cannot express the request: only the direct answer counts.
  [ok, ok, 'refused', true, 'refused'],
  [revert, ok, 'approved', true, 'success'],
  [ok, revert, 'approved', true, 'app-revert'],
  [ok, ok, null, true, 'undetermined'],
  [rejected, ok, 'approved', true, 'rejected'],
];

test('judge', () => {
  rows.forEach(([sponsored, body, direct, directDecides, outcome], i) => {
    const got = judge({ sponsored, body, direct, directDecides }).outcome;
    assert.equal(got, outcome, `row ${i + 1}`);
  });
});
