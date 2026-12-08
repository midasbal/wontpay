// The failing endpoints below are constructed stand-ins, not chain data.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { CannotJudgeError, check, createRpc, explain, selfTest } from '../../src/core/index.ts';
import { loadPolicy } from '../../src/node/policy.ts';
import { loadFixture, recordedCheck, replayRpc, root } from '../helpers/fixtures.ts';

/** An endpoint that ignores `payer` runs a plain call, so every probe "succeeds". */
const ignoresPayer = createRpc({
  transport: {
    host: 'constructed.invalid',
    async send(method) {
      if (method === 'eth_chainId') return { result: '0xa8231' };
      if (method === 'eth_getBlockByNumber') {
        return { result: { number: '0x1', baseFeePerGas: '0x3b9aca00' } };
      }
      return { result: '0x' };
    },
  },
});

test('the self-test fails against an endpoint that ignores payer', async () => {
  const report = await selfTest(ignoresPayer);
  assert.equal(report.passed, false);
  const failed = report.checks.filter((check) => !check.passed).map((check) => check.name);
  assert.deepEqual(failed, [
    'refusing sponsor, gasPrice form',
    'refusing sponsor, maxFeePerGas form',
  ]);
});

const e3 = loadFixture('E3'); // refused: only balances show who paid
const e2 = loadFixture('E2'); // succeeded: the receipt shows it

/** Constructed: the endpoint ignores the code override, so "always false" does not revert. */
const ignoresOverride = (method: string, params: readonly unknown[]) =>
  method === 'eth_call' && params.length === 3 ? { result: '0x' as const } : undefined;
/** Constructed: the endpoint answers an old-state question with the wrong value. */
const wrongHistory = (method: string) =>
  method === 'eth_getTransactionCount' ? { result: '0x4' } : undefined;

test('a failed simulation self-test omits the replay and keeps the verdict', async () => {
  const story = await explain(replayRpc(e3, ignoresOverride), e3.subject.txHash);
  assert.deepEqual([story.outcome, story.paidBy], ['refused', 'sender']);
  assert.equal(story.replay, null);
  assert.match(String(story.replayOmitted), /refusing sponsor, gasPrice form/);
  assert.equal(story.selfTest.passed, false);
});

test('wrong historical state: balances are not used, so a refusal cannot be shown', async () => {
  const refused = await explain(replayRpc(e3, wrongHistory), e3.subject.txHash);
  assert.deepEqual([refused.outcome, refused.paidBy], ['undetermined', 'undetermined']);
  assert.equal(refused.senderBalance, null);
  assert.equal(refused.replay, null);
  const approved = await explain(replayRpc(e2, wrongHistory), e2.subject.txHash);
  assert.deepEqual([approved.outcome, approved.paidBy], ['success', 'sponsor']);
});

test('another chain gets no verdict', async () => {
  const rpc = replayRpc(e3, (method) => (method === 'eth_chainId' ? { result: '0x1' } : undefined));
  await assert.rejects(explain(rpc, e3.subject.txHash), /Wrong chain: chain id 1/);
});

test('check gives no verdict at all when the self-test fails', async () => {
  const { fixture, suite } = recordedCheck('check-faucet');
  await assert.rejects(check(replayRpc(fixture, ignoresOverride), suite), (error: Error) => {
    assert.ok(error instanceof CannotJudgeError);
    assert.match(error.message, /failed the self-test, so no verdict is given/);
    assert.match(error.message, /Missing: `payer` with code overrides in eth_call/);
    return true;
  });
});

test('an overlay check gets no verdict where `state` does not replace storage', async () => {
  const { fixture, suite } = recordedCheck('check-ref-spent-today');
  /** Constructed: the endpoint adds `state` to the real storage, so a real slot shows through. */
  const merges = (method: string, params: readonly unknown[]) =>
    method === 'eth_call' && JSON.stringify(params[2] ?? {}).includes('"state"')
      ? { result: `0x${'1'.padStart(64, '0')}${'2a'.padStart(64, '0')}` as const }
      : undefined;
  const policy = loadPolicy(
    suite.policy as NonNullable<typeof suite.policy>,
    join(root, suite.source),
  );
  await assert.rejects(check(replayRpc(fixture, merges), suite, { policy }), (error: Error) => {
    assert.ok(error instanceof CannotJudgeError);
    assert.match(error.message, /Missing: storage overrides \(`state`\) in eth_call/);
    return true;
  });
});

test('the self-test borrows the payer it is given', async () => {
  const payer = '0x2222222222222222222222222222222222222222';
  const seen = new Set<string>();
  const rpc = createRpc({
    transport: {
      host: 'constructed.invalid',
      async send(method, params) {
        if (method === 'eth_chainId') return { result: '0xa8231' };
        if (method === 'eth_getBlockByNumber') {
          return { result: { number: '0x1', baseFeePerGas: '0x1' } };
        }
        seen.add((params[0] as { payer: string }).payer);
        return { result: '0x' };
      },
    },
  });
  assert.equal((await selfTest(rpc, { payer })).payer, payer);
  assert.deepEqual([...seen], [payer]);
});
