// Constructed blocks that the chain has not produced for us. None of this is chain data.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type BlockTx, checkVault, classify } from '../../src/core/index.ts';
import { withOutOfGas } from '../../src/core/outcome/attribute.ts';

const SENDER = '0x1111111111111111111111111111111111111111';
const SPONSOR = '0x2222222222222222222222222222222222222222';

const tx = (n: number, over: Partial<BlockTx> = {}): BlockTx => ({
  hash: `0x${String(n).padStart(64, '0')}`,
  index: n,
  type: '0x53',
  from: SENDER,
  to: SENDER,
  value: 0n,
  status: 0,
  gasUsed: 100n,
  price: 1n,
  logCount: 0,
  payer: SPONSOR,
  ...over,
});

const judge = (block: BlockTx[], change: bigint, before = 10_000n) =>
  classify({
    subject: block[0] as BlockTx,
    block,
    balance: { before, after: before + change },
    senderHasCode: false,
  });

const verdict = (result: ReturnType<typeof classify>) => [result.outcome, result.paidBy];

test('two refusals in one block are separated when only one reading fits', () => {
  const block = [tx(0), tx(1, { gasUsed: 70n })];
  assert.deepEqual(verdict(judge(block, -170n)), ['refused', 'sender']);
  assert.deepEqual(verdict(judge(block, -100n)), ['refused', 'sender']);
  assert.deepEqual(verdict(judge(block, -70n)), ['app-revert', 'sponsor']);
});

test('two identical fees with one charge cannot be separated', () => {
  assert.deepEqual(verdict(judge([tx(0), tx(1)], -100n)), ['undetermined', 'undetermined']);
});

test('ordinary transactions and incoming transfers are accounted for', () => {
  const ordinary = tx(1, { type: '0x2', payer: null, status: 1, to: SPONSOR, value: 5n });
  const incoming = tx(2, { type: '0x2', payer: null, from: SPONSOR, status: 1, value: 40n });
  assert.deepEqual(verdict(judge([tx(0), ordinary, incoming], -165n)), ['refused', 'sender']);
});

test('an unexplained balance change is undetermined, not guessed', () => {
  assert.deepEqual(verdict(judge([tx(0)], 999n)), ['undetermined', 'undetermined']);
});

test('a reverted call with no logs and an untouched balance was approved', () => {
  assert.deepEqual(verdict(judge([tx(0)], 0n)), ['app-revert', 'sponsor']);
});

test('an unchanged balance proves nothing if the sender could not afford the fee', () => {
  assert.deepEqual(verdict(judge([tx(0)], 0n, 50n)), ['undetermined', 'undetermined']);
});

test('a balance that contradicts the receipt downgrades the verdict', () => {
  const result = judge([tx(0, { logCount: 1 })], -100n);
  assert.equal(result.balanceCheck, 'contradicts');
  assert.deepEqual(verdict(result), ['undetermined', 'undetermined']);
});

test('a sender that names itself pays through its own vault', () => {
  assert.deepEqual(verdict(judge([tx(0, { payer: SENDER, status: 1 })], 0n)), [
    'success',
    'sender',
  ]);
});

test('without trustworthy balances only the receipt can decide', () => {
  const blind = (subject: BlockTx) =>
    verdict(classify({ subject, block: [subject], balance: null, senderHasCode: false }));
  assert.deepEqual(blind(tx(0, { status: 1 })), ['success', 'sponsor']);
  assert.deepEqual(blind(tx(0, { logCount: 1 })), ['app-revert', 'sponsor']);
  assert.deepEqual(blind(tx(0)), ['undetermined', 'undetermined']);
});

test('vault reconciliation reports a mismatch or why it cannot compare', () => {
  const block = [tx(0, { status: 1 }), tx(1, { from: SPONSOR, status: 1 })];
  const input = {
    payer: SPONSOR,
    before: 1000n,
    after: 800n,
    block,
    subject: block[0]?.hash as `0x${string}`,
    subjectChargedToVault: true,
    registryEvents: 0,
  } as const;
  assert.equal(checkVault(input).status, 'matches');
  assert.equal(checkVault({ ...input, after: 900n }).status, 'differs');
  assert.equal(checkVault({ ...input, registryEvents: 1 }).status, 'not-comparable');
  assert.equal(checkVault({ ...input, subjectChargedToVault: null }).status, 'not-comparable');
});

// call-out-of-gas: status 0, authorized, the sponsor charged, and all of the gas limit used.
// Constructed receipts: no such transaction is on chain yet (pack 08 row 3 is the experiment).
test('a failed call that used its whole gas limit is read as out of gas, nothing else is', () => {
  const read = (over: Partial<BlockTx>, limit: bigint, balanceChange = 0n) =>
    withOutOfGas(judge([tx(0, over)], balanceChange), tx(0, over), limit);
  const out = read({ gasUsed: 34_265n, logCount: 1 }, 34_265n);
  assert.deepEqual(verdict(out), ['call-out-of-gas', 'sponsor']);
  assert.match(out.caveats.join(' '), /burns all its gas by other means looks the same/);
  // Less than the limit used: an ordinary app revert.
  assert.deepEqual(verdict(read({ gasUsed: 34_233n, logCount: 1 }, 150_000n)), [
    'app-revert',
    'sponsor',
  ]);
  // The sender paid: a refusal is not relabelled, even when it used its whole limit.
  assert.deepEqual(verdict(read({ gasUsed: 30_000n }, 30_000n, -30_000n)), ['refused', 'sender']);
  // A success that used its whole limit is still a success.
  assert.deepEqual(verdict(read({ gasUsed: 100n, status: 1, logCount: 1 }, 100n)), [
    'success',
    'sponsor',
  ]);
});
