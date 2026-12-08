// examples/send-sponsored.ts run as a developer would, against a CONSTRUCTED chain served on
// localhost: none of it is chain data. It needs the built package (npm run build).
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { preflight } from '../../src/core/index.ts';
import { constructedChain, SPONSOR } from '../helpers/chain.ts';
import { root } from '../helpers/fixtures.ts';
import { KEYS, USER, workspace } from '../helpers/run.ts';

const funded = { [USER]: { balance: 10n ** 9n, quota: 1_000_000n } };

async function serve(t: TestContext, chain: ReturnType<typeof constructedChain>, drop?: string) {
  const server = createServer((request, response) => {
    let body = '';
    request.on('data', (part) => {
      body += part;
    });
    request.on('end', async () => {
      const { id, method, params } = JSON.parse(body);
      // A connection that breaks: whether the node got the request cannot be known.
      if (method === drop) return void response.destroy();
      const answer = await chain.rpc
        .request(method, params)
        .catch((error: Error) => ({ error: { code: -32601, message: error.message } }));
      response.end(JSON.stringify({ jsonrpc: '2.0', id, ...answer }));
    });
  });
  await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready));
  t.after(() => server.close());
  return `http://127.0.0.1:${(server.address() as { port: number }).port}`;
}

async function example(t: TestContext, gas: string, drop?: string) {
  const { envFile } = workspace(t);
  const chain = constructedChain(funded);
  const url = await serve(t, chain, drop);
  const args = [
    join(root, 'examples', 'send-sponsored.ts'),
    '--key-file',
    envFile,
    '--key',
    'USER_KEY',
    '--gas',
    gas,
    '--sponsor',
    SPONSOR,
  ];
  const env = {
    ...process.env,
    WONTPAY_RPC_URL: url,
    // A URL: on Windows a path such as C:\\x is not one, and backslashes here are escapes.
    NODE_OPTIONS: `--import ${pathToFileURL(join(root, 'test', 'helpers', 'no-net.mjs')).href}`,
  };
  const ran = await new Promise<{ code: number; out: string }>((done) => {
    execFile(process.execPath, args, { env, cwd: root }, (error, stdout, stderr) => {
      done({ code: typeof error?.code === 'number' ? error.code : 0, out: stdout + stderr });
    });
  });
  assert.ok(!ran.out.includes(KEYS.user.slice(2)), 'the key is never printed');
  return { ...ran, sent: chain.sent };
}

test('the example sends a predicted success once and says who paid', async (t) => {
  const { code, out, sent } = await example(t, '60000');
  assert.equal(code, 0, out);
  assert.equal(sent.length, 1);
  assert.match(out, /predicted: success, paid by sponsor/);
  assert.match(out, /The sponsor paid .*: approved, and the call succeeded/);
});

test('the example stops before signing when the prediction is a refusal', async (t) => {
  const { code, out, sent } = await example(t, '200000');
  assert.equal(code, 1, out);
  assert.equal(sent.length, 0);
  assert.match(out, /predicted: refused, paid by sender/);
  assert.match(out, /NOT SENT\. Nothing was signed\./);
  assert.doesNotMatch(out, /sending 0x/);
});

test('a send that breaks off is reported as possibly sent, with its hash', async (t) => {
  const { code, out } = await example(t, '60000', 'eth_sendRawTransaction');
  assert.equal(code, 3, out);
  assert.match(out, /It may have been sent: do not resend\./);
  assert.match(out, /node dist\/cli\/main\.js explain 0x[0-9a-f]{64}/);
});

test('preflight with a quota view says what the request would do to it', async () => {
  const got = await preflight(
    constructedChain(funded).rpc,
    { from: USER, to: USER, payer: SPONSOR, gas: 60_000n },
    { quota: { view: 'allowanceOf(address) returns (uint256 remaining, uint256 period)' } },
  );
  assert.deepEqual(got.quota, { before: 1_000_000n, after: 400_000n, change: -600_000n });
});
