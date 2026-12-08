// All responses here are constructed to exercise error handling. None of them is chain data.
// One message is the public gateway's own wording, seen once (2026-12-07), link text shortened.
// One message text is real: the public gateway's, seen once (2026-12-07).
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'node:test';
import {
  CapabilityError,
  createRpc,
  RateLimitError,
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

const limited: RpcResponse = { error: { code: -32005, message: 'rate limit exceeded' } };

/** Time passes only when the Rpc sleeps. */
function constructedRpc(transport: Transport) {
  const waits: number[] = [];
  const said: string[] = [];
  const rpc = createRpc({
    transport,
    sleep: async (ms) => void waits.push(ms),
    onWait: (_ms, why) => said.push(why),
  });
  return { rpc, waits, said };
}

test('too many requests: it waits, says so, and carries on', async () => {
  const { transport, calls } = scripted(limited, limited, { result: '0x1' });
  const { rpc, waits, said } = constructedRpc({
    ...transport,
    host: 'atlantic.dplabs-internal.com',
  });
  assert.equal(await rpc.result('eth_call', []), '0x1');
  assert.deepEqual(waits, [2000, 5000]);
  assert.equal(calls(), 3);
  assert.match(
    said[0] as string,
    /says too many requests: "rate limit exceeded" \(the public endpoint limits requests per second, and to 500 per 5 minutes\)\. Waiting 2 s \(2 s so far; gives up after 360 s\)/,
  );
});

test('a limit that does not lift is given up on after more than five minutes', async () => {
  const { transport, calls } = scripted(limited);
  const { rpc, waits } = constructedRpc(transport);
  await assert.rejects(
    rpc.result('eth_call', []),
    (error: Error) =>
      error instanceof RateLimitError &&
      /still limiting requests after 352 s of waiting: "rate limit exceeded"\. Wait a few minutes/.test(
        error.message,
      ),
  );
  assert.deepEqual(waits, [2000, 5000, 15_000, 30_000, 60_000, 120_000, 120_000]);
  assert.equal(calls(), 8);
});

test('requests limited together wait once', async () => {
  let calls = 0;
  const { rpc, waits } = constructedRpc({
    host: 'constructed.invalid',
    send: async () => {
      calls += 1;
      return calls <= 3 ? limited : { result: '0x1' };
    },
  });
  await Promise.all([1, 2, 3].map(() => rpc.result('eth_call', [])));
  assert.deepEqual(waits, [2000]);
});

test('a limited send is not sent again, and is not read as a refusal by the node', async () => {
  for (const answer of [limited, new RateLimitError('HTTP 429')]) {
    const { transport, calls } = scripted(answer, { result: '0x1' });
    const { rpc, waits } = constructedRpc(transport);
    await assert.rejects(
      rpc.request('eth_sendRawTransaction', []),
      /never sent again: whether it arrived cannot be known/,
    );
    assert.equal(calls(), 1);
    assert.deepEqual(waits, []);
  }
});

test('only "too many requests" is taken for it', async () => {
  const same = [
    [3, 'execution reverted: rate limit exceeded'],
    [-32000, 'intrinsic gas limit exceeded'],
    [-32000, 'exceeds block gas limit'],
    [-32029, 'not enough funds'],
    [-32600, 'errcode: 165, errmsg: TX_SPONSOR_GASPRICE_TOO_HIGH'],
  ] as const;
  for (const [code, message] of same) {
    const { rpc, waits } = constructedRpc(scripted({ error: { code, message } }).transport);
    assert.deepEqual(await rpc.request('eth_call', []), { error: { code, message } });
    assert.deepEqual(waits, []);
  }
  for (const message of [
    // As the public gateway worded it.
    'cu limit exceeded; Request too fast per second. Please visit https://zan.top/ to unlock more.',
    'Too Many Requests',
    'request rate limited',
    'daily request limit reached',
    'You have exceeded your compute units per second capacity',
  ]) {
    const answers = scripted({ error: { code: -32000, message } }, { result: '0x1' });
    const { rpc, waits } = constructedRpc(answers.transport);
    await rpc.result('eth_call', []);
    assert.deepEqual(waits, [2000], message);
  }
});

test('HTTP 429 from a constructed endpoint on this machine: Retry-After is honoured', async (t) => {
  let calls = 0;
  const server = createServer((request, response) => {
    request.resume();
    calls += 1;
    if (calls === 1) response.writeHead(429, { 'retry-after': '90' }).end('slow down');
    else if (calls === 2) response.writeHead(503).end('{"message":"Too Many Requests"}');
    else response.end('{"jsonrpc":"2.0","id":1,"result":"0x1"}');
  });
  await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready));
  t.after(() => server.close());
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const waits: number[] = [];
  const rpc = createRpc({ url, sleep: async (ms) => void waits.push(ms) });
  assert.equal(await rpc.result('eth_chainId', []), '0x1');
  assert.deepEqual(waits, [90_000, 5000]);
});

test('a constructed HTTP 429: the body is read, and its words decide the wording', async (t) => {
  const bodies = [
    // As the public gateway worded it, inside a JSON-RPC error.
    '{"jsonrpc":"2.0","id":1,"error":{"code":-32011,"message":"cu limit exceeded; Request too fast per second."}}',
    'daily quota reached for key abcdefghijklmnop',
  ];
  let calls = 0;
  const server = createServer((request, response) => {
    request.resume();
    const body = bodies[calls];
    calls += 1;
    if (body === undefined) response.end('{"jsonrpc":"2.0","id":1,"result":"0x1"}');
    else response.writeHead(429).end(body);
  });
  await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready));
  t.after(() => server.close());
  const { port } = server.address() as { port: number };
  const said: string[] = [];
  const rpc = createRpc({
    url: `http://127.0.0.1:${port}/v2/abcdefghijklmnop`,
    sleep: async () => {},
    onWait: (_ms, why) => said.push(why),
  });
  assert.equal(await rpc.result('eth_chainId', []), '0x1');
  assert.match(
    said[0] as string,
    /a limit per second\): "cu limit exceeded; Request too fast per second\."\./,
  );
  assert.doesNotMatch(said[0] as string, /5 minutes/);
  // Another endpoint's words are shown as they are, without the key its URL holds.
  assert.match(said[1] as string, /says too many requests: "daily quota reached for key \.\.\."/);
});

test('an endpoint that cannot be reached is named with a reason, never the URL', async () => {
  const rpc = createRpc({ url: 'http://127.0.0.1:9/v2/abcdefghijklmnop', retries: 0 });
  await assert.rejects(rpc.result('eth_chainId', []), (error: Error) => {
    assert.equal(
      error.message,
      'Cannot reach 127.0.0.1:9: Node refuses to connect to that port (asking eth_chainId).',
    );
    return true;
  });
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
