// The guard's pure parts: `decide`, `settleEntry`, the wording, and the ledger file. No chain.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  decideGuard as decide,
  type GuardEntry,
  type GuardInputs,
  guardWording,
  InputError,
  RefusedError,
  settleEntry,
} from '../../src/core/index.ts';
import { fileGuardLedger, readGuardLedger } from '../../src/node/index.ts';

const HASH = `0x${'ab'.repeat(32)}` as const;
const inputs = (over: Partial<GuardInputs> = {}): GuardInputs => ({
  block: 100n,
  alone: 'success',
  quota: 1_000n,
  thisReservation: 600n,
  gasBound: 600n,
  inFlight: [],
  held: null,
  foreignPending: 0n,
  ordered: null,
  maxInFlight: 4,
  ...over,
});
const flying = (n: number, bound = 600n) =>
  Array.from({ length: n }, (_, i) => ({
    id: `g-${i + 1}`,
    hash: HASH,
    nonce: BigInt(i),
    bound,
  }));

test('decide is pure: the same inputs give the same answer, and the inputs are not changed', () => {
  const frozen = inputs({ inFlight: flying(1) });
  Object.freeze(frozen);
  for (const entry of frozen.inFlight) Object.freeze(entry);
  assert.deepEqual(decide(frozen), decide(frozen));
  assert.equal(decide(frozen).action, 'hold');
});

test('decide is monotone: more in flight never turns a hold or a refusal into a send', () => {
  for (const quota of [0n, 500n, 600n, 1_000n, 1_800n, 10_000n]) {
    for (const ordered of [null, 'success', 'refused'] as const) {
      let seen: string | null = null;
      for (let n = 0; n <= 5; n += 1) {
        const got = decide(inputs({ quota, ordered, inFlight: flying(n) })).action;
        if (seen !== null && seen !== 'send') {
          assert.notEqual(
            got,
            'send',
            `quota ${quota} ordered ${ordered}: ${n} in flight after ${seen}`,
          );
        }
        seen = got;
      }
    }
  }
});

test('decide, the table: each row is one rule of the design', () => {
  const rows: [string, Partial<GuardInputs>, string, string | null][] = [
    ['alone refused', { alone: 'refused' }, 'refuse', 'refused-alone'],
    ['alone rejected', { alone: 'rejected' }, 'refuse', 'rejected'],
    ['alone undetermined', { alone: 'undetermined' }, 'refuse', 'undetermined'],
    ['nothing in flight and it fits', {}, 'send', null],
    [
      'a held send',
      { held: { id: 'g-1', hash: HASH, nonce: 0n, listed: true } },
      'hold',
      'nonce-held',
    ],
    ['transactions not sent here', { foreignPending: 1n }, 'hold', 'unknown-in-flight'],
    ['the limit', { inFlight: flying(2), maxInFlight: 2, quota: 100_000n }, 'hold', 'too-many'],
    ['fits behind one', { inFlight: flying(1), quota: 1_200n }, 'send', null],
    ['does not fit behind one', { inFlight: flying(1) }, 'hold', 'in-flight'],
    [
      'the replay says refused though the numbers fit',
      { inFlight: flying(1), quota: 1_200n, ordered: 'refused' },
      'hold',
      'in-flight',
    ],
    [
      'the quota alone is too small',
      { inFlight: flying(1), quota: 500n },
      'refuse',
      'refused-after-in-flight',
    ],
    [
      'no quota view, the replay approves',
      { inFlight: flying(1), quota: null, ordered: 'success' },
      'send',
      null,
    ],
    [
      'no quota view, the replay refuses',
      { inFlight: flying(1), quota: null, ordered: 'refused' },
      'hold',
      'in-flight',
    ],
    [
      'no quota view, no replay',
      { inFlight: flying(1), quota: null, ordered: null },
      'hold',
      'unknown-in-flight',
    ],
    ['no quota view, nothing in flight', { quota: null }, 'send', null],
  ];
  for (const [name, over, action, reason] of rows) {
    const got = decide(inputs(over));
    assert.equal(got.action, action, name);
    assert.equal(got.action === 'send' ? null : got.reason, reason, name);
    assert.equal(got.assumed, 'worst-order');
  }
});

test('decide: the numbers are the sum of the bounds, and the simulated reservation wins over the limit', () => {
  const got = decide(
    inputs({
      quota: 5_000n,
      inFlight: [
        { id: 'g-1', hash: HASH, nonce: 0n, bound: 700n },
        { id: 'g-2', hash: HASH, nonce: 1n, bound: 300n },
      ],
      thisReservation: 900n,
      gasBound: 600n,
    }),
  );
  assert.deepEqual(got.numbers, {
    quota: 5_000n,
    reservedInFlight: 1_000n,
    thisReservation: 900n,
    available: 4_000n,
    after: 3_100n,
  });
  assert.equal(decide(inputs({ thisReservation: null })).numbers.thisReservation, 600n);
});

const entry = (over: Partial<GuardEntry> = {}): GuardEntry => ({
  id: 'g-0001',
  state: 'sent',
  from: '0x1111111111111111111111111111111111111111',
  to: '0x1111111111111111111111111111111111111111',
  value: '0',
  data: '0x',
  payerData: '0x',
  gas: '60000',
  maxFeePerGas: '10',
  maxPriorityFeePerGas: '0',
  nonce: '5',
  bound: '600000',
  judged: { block: '99', alone: 'success', reservation: '600000', inFlight: 0 },
  hash: HASH,
  raw: '0x53',
  send: { accepted: true, error: null, listed: null, at: '2026-12-10T12:00:00.000Z' },
  included: null,
  createdAt: '2026-12-10T12:00:00.000Z',
  events: [],
  ...over,
});
const NOW = Date.parse('2026-12-10T12:00:30Z');
const params = { settleAfter: 2, quarantine: 600 };
const receipt = (block: bigint, hash = `0x${'11'.repeat(32)}` as const) => ({
  block,
  blockHash: hash,
  status: 1,
  gasUsed: 41_995n,
});

test('constructed: settling an entry, row by row', () => {
  const view = (over: object) => ({
    block: 110n,
    latest: 5n,
    receipt: null,
    listed: true,
    nowMs: NOW,
    ...over,
  });
  const rows: [string, GuardEntry, object, string, RegExp | null][] = [
    [
      'included, one block deep',
      entry(),
      { receipt: receipt(110n) },
      'included',
      /included in block 110/,
    ],
    [
      'included, deep enough',
      entry(),
      { receipt: receipt(109n) },
      'settled',
      /settled at block 110 \(2 blocks\)/,
    ],
    [
      'a receipt after the block read does not count yet',
      entry(),
      { receipt: receipt(111n) },
      'sent',
      null,
    ],
    ['listed, nothing else', entry(), {}, 'sent', null],
    [
      'the nonce was used by another transaction',
      entry(),
      { latest: 6n, listed: false },
      'replaced',
      /does not hold/,
    ],
    [
      'signed, and the node does not know it',
      entry({ state: 'signed', send: null }),
      { listed: false },
      'signed-unknown',
      /does not know it/,
    ],
    [
      'signed, and the node lists it',
      entry({ state: 'signed', send: null }),
      { listed: true },
      'sent',
      /reached the node/,
    ],
    [
      'an intent without bytes',
      entry({ state: 'intent', raw: null, hash: null, send: null }),
      { listed: false },
      'not-sent',
      /never signed/,
    ],
    [
      'a send error, now listed',
      entry({
        state: 'send-error',
        send: { accepted: false, error: '{}', listed: false, at: '2026-12-10T12:00:00.000Z' },
      }),
      {},
      'send-error',
      /lists it as pending/,
    ],
    [
      'a send error, unlisted, inside the quarantine',
      entry({
        state: 'send-error',
        send: { accepted: false, error: '{}', listed: false, at: '2026-12-10T12:00:00.000Z' },
      }),
      { listed: false },
      'send-error',
      null,
    ],
    [
      'a send error, unlisted, after the quarantine',
      entry({
        state: 'send-error',
        send: { accepted: false, error: '{}', listed: false, at: '2026-12-10T11:00:00.000Z' },
      }),
      { listed: false },
      'dropped',
      /closed as dropped/,
    ],
    [
      'bytes that were never sent are not closed by waiting',
      entry({ state: 'signed-unknown', send: null, createdAt: '2026-12-10T10:00:00.000Z' }),
      { listed: false },
      'signed-unknown',
      null,
    ],
    [
      'a reorg: the receipt is gone',
      entry({
        state: 'included',
        included: { block: '108', blockHash: HASH, status: 1, gasUsed: '1' },
      }),
      { listed: false },
      'sent',
      /no longer on the chain/,
    ],
    [
      'a reorg: the same transaction in another block',
      entry({
        state: 'included',
        included: { block: '108', blockHash: HASH, status: 1, gasUsed: '1' },
      }),
      { receipt: receipt(109n, `0x${'22'.repeat(32)}`) },
      'settled',
      /now in block 109, not block 108/,
    ],
  ];
  for (const [name, before, over, state, note] of rows) {
    const got = settleEntry(before, view(over), params);
    assert.equal(got.entry.state, state, name);
    if (note) assert.match(got.notes.join('\n'), note, name);
    else assert.deepEqual(got.notes, [], name);
  }
});

test('the wording: every kind of decision, from inputs, says the fixed things', () => {
  const facts = {
    firstLook: false,
    foreignIncluded: 0n,
    foreign: null,
    held: null,
    waiting: [],
    settleAfter: 2,
    quarantine: 600,
    reservationFrom: 'simulation' as const,
  };
  const cases = [
    inputs(),
    inputs({ inFlight: flying(1) }),
    inputs({ alone: 'refused' }),
    inputs({ alone: 'rejected' }),
    inputs({ alone: 'undetermined' }),
    inputs({ inFlight: flying(2), maxInFlight: 2, quota: 9_999n }),
    inputs({ inFlight: flying(1), quota: null }),
    inputs({ quota: null }),
  ];
  for (const given of cases) {
    const decided = decide(given);
    const { text } = guardWording(decided, { ...facts, waiting: given.inFlight });
    const all = text.join(' ');
    assert.match(all, /In flight: \d+, assuming the worst order/);
    assert.match(all, /Other senders and other processes are not seen\./);
    assert.doesNotMatch(all, /\bsafe\b|\bok\b/i);
    assert.ok(!all.includes(String.fromCharCode(0x2014)));
    if (decided.action === 'send') assert.match(all, /not a guarantee/);
  }
});

test('the ledger file is mode 600, written whole, and one process holds it', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'wontpay-guard-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'guard', 'ledger.json');
  const ledger = fileGuardLedger(file);
  assert.equal(ledger.load(), null);
  ledger.save({
    kind: 'wontpay-guard-ledger',
    schemaVersion: 1,
    chainId: '688689',
    sponsor: '0x0873E89858D3B08da1B7Bd63a8846a12FfdB1356',
    createdAt: '2026-12-10T12:00:00.000Z',
    quota: null,
    accounts: {},
    entries: [],
  });
  if (process.platform !== 'win32') {
    assert.equal(statSync(file).mode & 0o777, 0o600);
    assert.equal(statSync(`${file}.lock`).mode & 0o777, 0o600);
  }
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).kind, 'wontpay-guard-ledger');
  assert.equal(readGuardLedger(file)?.chainId, '688689', 'status reads without the lock');

  // Another live process holds it.
  mkdirSync(join(dir, 'other'));
  const taken = join(dir, 'other', 'ledger.json');
  writeFileSync(`${taken}.lock`, `${process.ppid}`);
  assert.throws(
    () => fileGuardLedger(taken).load(),
    (error: unknown) => {
      assert.ok(error instanceof RefusedError);
      assert.match(
        (error as Error).message,
        new RegExp(`Process ${process.ppid} is already working on`),
      );
      return true;
    },
  );
  ledger.close();
  assert.throws(() => statSync(`${file}.lock`), /ENOENT/);
});

test('a ledger file that is not JSON is refused with its name', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'wontpay-guard-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'ledger.json');
  writeFileSync(file, '{ not json');
  assert.throws(
    () => fileGuardLedger(file).load(),
    (error: unknown) => {
      assert.ok(error instanceof InputError);
      assert.ok((error as Error).message.includes(file));
      return true;
    },
  );
  assert.throws(() => readGuardLedger(file), InputError);
});
