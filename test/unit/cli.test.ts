import assert from 'node:assert/strict';
import { test } from 'node:test';
import { run } from '../../src/cli/run.ts';
import type { Rpc } from '../../src/core/index.ts';
import { loadFixture, replayRpc } from '../helpers/fixtures.ts';

async function cli(argv: string[], rpc?: Rpc) {
  let out = '';
  let err = '';
  const code = await run(argv, {
    out: (text) => {
      out += text;
    },
    err: (text) => {
      err += text;
    },
    env: {},
    color: false,
    ...(rpc ? { rpc } : {}),
  });
  return { code, out, err };
}

const e3 = loadFixture('E3');

test('explain prints the verdict first and shows the payer gap', async () => {
  const { code, out } = await cli(['explain', e3.subject.txHash], replayRpc(e3));
  assert.equal(code, 0);
  assert.match(out, /^The sender paid 0\.000034872 PHRS: the sponsor refused this request\.\n/);
  assert.match(out, /Receipt "payer" +0x0873E89858D3B08da1B7Bd63a8846a12FfdB1356 {2}the sponsor/);
  assert.match(out, /Actually charged +0xdDB104E537a4A5Ed29d302E55a3ABE7F9Ff8f479 {2}the sender/);
  assert.match(out, /maxFeePerGas form +success .*<- not what happened/);
});

test('--json is one document with a schema version and decimal strings', async () => {
  const { code, out } = await cli(['explain', e3.subject.txHash, '--json'], replayRpc(e3));
  assert.equal(code, 0);
  const document = JSON.parse(out);
  assert.equal(document.schemaVersion, 1);
  assert.equal(document.fee.amount, '34872000000000');
  assert.equal(document.paidBy, 'sender');
});

test('a transaction that is not 0x53 gets a clear message and exit 2', async () => {
  const fixture = loadFixture('ordinary-tx');
  const { code, err } = await cli(['explain', fixture.subject.txHash], replayRpc(fixture));
  assert.equal(code, 2);
  assert.match(err, /type 0x2 transaction, not a sponsored \(0x53\) one/);
});

test('usage errors exit 2', async () => {
  assert.equal((await cli(['explain', '0x1234'])).code, 2);
  assert.equal((await cli(['explain'])).code, 2);
  assert.equal((await cli(['frobnicate'])).code, 2);
  assert.equal((await cli(['explain', '--nope'])).code, 2);
  assert.equal((await cli(['--help'])).code, 0);
});

test('a failed self-test exits 3 and prints no verdict', async () => {
  // Constructed response, not chain data: the endpoint ignores the code override.
  const rpc = replayRpc(e3, (method, params) =>
    method === 'eth_call' && params.length === 3 ? { result: '0x' } : undefined,
  );
  const { code, out, err } = await cli(['explain', e3.subject.txHash], rpc);
  assert.equal(code, 3);
  assert.equal(out, '');
  assert.match(err, /no verdict is given/);
});

test('an unknown hash exits 3', async () => {
  // Constructed response, not chain data.
  const rpc = replayRpc(e3, () => ({ result: null }));
  const { code, err } = await cli(['explain', e3.subject.txHash], rpc);
  assert.equal(code, 3);
  assert.match(err, /knows no transaction/);
});
