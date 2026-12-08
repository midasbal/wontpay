// All responses here are constructed to exercise error handling. None of them is chain data.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  CapabilityError,
  createRpc,
  RpcError,
  type RpcResponse,
  readCall,
  type Transport,
} from '../../src/core/index.ts';

function scripted(...steps: (RpcResponse | Error)[]) {
  let calls = 0;
  const transport: Transport = {
    host: 'constructed.invalid',
    async send() {
      const step = steps[Math.min(calls, steps.length - 1)] as RpcResponse | Error;
      calls += 1;
      if (step instanceof Error) throw step;
      return step;
    },
  };
  return { transport, calls: () => calls };
}

test('the sliding window holds a request until the oldest one leaves it', async () => {
  let time = 0;
  const waits: number[] = [];
  const rpc = createRpc({
    transport: scripted({ result: '0x1' }).transport,
    budget: { requests: 2, windowMs: 1000 },
    now: () => time,
    sleep: async (ms) => {
      waits.push(ms);
      time += ms;
    },
  });
  await Promise.all([1, 2, 3, 4, 5].map(() => rpc.result('eth_chainId', [])));
  assert.deepEqual(waits, [1000, 1000]);
});

test('reads are retried, sends never are', async () => {
  const flaky = new RpcError('HTTP 503', true);
  const sleep = async () => {};
  const read = scripted(flaky, flaky, { result: '0x1' });
  assert.equal(await createRpc({ transport: read.transport, sleep }).result('eth_call', []), '0x1');
  assert.equal(read.calls(), 3);

  const dead = scripted(flaky);
  await assert.rejects(createRpc({ transport: dead.transport, sleep }).result('eth_call', []));
  assert.equal(dead.calls(), 4);

  const send = scripted(flaky, { result: '0x1' });
  const rpc = createRpc({ transport: send.transport, sleep });
  await assert.rejects(rpc.request('eth_sendRawTransaction', []), RpcError);
  assert.equal(send.calls(), 1);
});

test('a missing method is a capability error', async () => {
  const { transport } = scripted({ error: { code: -32012, message: 'not available' } });
  await assert.rejects(createRpc({ transport }).request('debug_traceCall', []), CapabilityError);
});

test('call errors map to verdicts; unknown errors are never a revert', () => {
  const error = (code: number, message: string) => readCall({ error: { code, message } });
  assert.equal(error(3, 'execution reverted:').kind, 'revert');
  assert.equal(
    error(-32600, 'errcode: 165, errmsg: TX_SPONSOR_GASPRICE_TOO_HIGH').kind,
    'rejected',
  );
  assert.equal(
    error(-32600, 'errcode: 164, errmsg: TX_SPONSOR_BELOW_WATER_LEVEL').kind,
    'rejected',
  );
  assert.equal(error(-32029, 'not enough funds').kind, 'rejected');
  assert.equal(error(-32600, 'errcode: 1650, errmsg: OTHER').kind, 'unknown');
  assert.equal(error(-32013, 'Generic execution failure.').kind, 'unknown');
  assert.equal(readCall({ result: '0x01' }).kind, 'ok');
});
