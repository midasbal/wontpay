// The failing endpoints below are constructed stand-ins, not chain data.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CannotJudgeError, createRpc, explain, selfTest } from '../../src/core/index.ts';
import { loadFixture, replayRpc } from '../helpers/fixtures.ts';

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

const fixture = loadFixture('E3');

test('no verdict is given when the self-test fails', async () => {
  const rpc = replayRpc(fixture, (method, params) =>
    method === 'eth_call' && params.length === 3 ? { result: '0x' } : undefined,
  );
  await assert.rejects(explain(rpc, fixture.subject.txHash), (error: Error) => {
    assert.ok(error instanceof CannotJudgeError);
    assert.match(error.message, /failed the self-test, so no verdict is given/);
    return true;
  });
});

test('an endpoint serving the wrong historical state gets no verdict', async () => {
  const rpc = replayRpc(fixture, (method) =>
    method === 'eth_getTransactionCount' ? { result: '0x4' } : undefined,
  );
  await assert.rejects(explain(rpc, fixture.subject.txHash), /historical state/);
});

test('another chain fails the self-test', async () => {
  const rpc = replayRpc(fixture, (method) =>
    method === 'eth_chainId' ? { result: '0x1' } : undefined,
  );
  await assert.rejects(explain(rpc, fixture.subject.txHash), /chain id 1/);
});
