import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { run } from '../../src/cli/run.ts';
import type { Rpc } from '../../src/core/index.ts';
import { loadFixture, recordedCheck, replayRpc, root } from '../helpers/fixtures.ts';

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

test('a failed self-test still gives the verdict and says why there is no replay', async () => {
  // Constructed response, not chain data: the endpoint ignores the code override.
  const rpc = replayRpc(e3, (method, params) =>
    method === 'eth_call' && params.length === 3 ? { result: '0x' } : undefined,
  );
  const { code, out } = await cli(['explain', e3.subject.txHash], rpc);
  assert.equal(code, 0);
  assert.match(out, /^The sender paid 0\.000034872 PHRS/);
  assert.match(out, /Replay omitted: the endpoint failed the self-test/);
});

test('check exits 0 when every expectation is met', async () => {
  const { fixture } = recordedCheck('check-faucet');
  const path = join(root, 'scenarios', 'faucet-sponsor.yaml');
  const { code, out } = await cli(['check', path], replayRpc(fixture));
  assert.equal(code, 0);
  assert.match(out, /4 of 4 as expected, 0 failed, 0 undetermined/);
  assert.match(
    out,
    /2\. over the allowance, no tip +refused, sender +refused, sender .*fee forms disagree/,
  );
  assert.match(out, /4\. sender that does not exist .*admission rules/);
  assert.match(out, /rejected with errcode 80004/);
});

test('check exits 1 when an expectation fails, 2 on a bad file, with a line number', async () => {
  const { fixture } = recordedCheck('check-faucet');
  const folder = mkdtempSync(join(tmpdir(), 'wontpay-'));
  const original = readFileSync(join(root, 'scenarios', 'faucet-sponsor.yaml'), 'utf8');
  // The same requests, with one expectation turned around.
  const wrong = join(folder, 'wrong.yaml');
  writeFileSync(wrong, original.replace('outcome: success, payer: sponsor', 'outcome: refused'));
  const failed = await cli(['check', wrong], replayRpc(fixture));
  assert.equal(failed.code, 1);
  assert.match(failed.out, /FAIL +1\. within the allowance/);

  const broken = join(folder, 'broken.yaml');
  writeFileSync(broken, original.replace('gas: 100_000', 'gass: 100_000'));
  const rejected = await cli(['check', broken]);
  assert.equal(rejected.code, 2);
  assert.match(rejected.err, /broken\.yaml:23:5: unknown key "gass" in step/);
  rmSync(folder, { recursive: true });
});

test('a value that is not an address is refused and never echoed', async () => {
  const path = join(root, 'scenarios', 'faucet-sponsor.yaml');
  const secretLooking = `0x${'ab'.repeat(32)}`;
  const { code, out, err } = await cli(['check', path, '--account', `user=${secretLooking}`]);
  assert.equal(code, 2);
  assert.match(err, /not a 20-byte address \(only addresses are accepted, never keys\)/);
  assert.ok(!`${out}${err}`.includes('abab'));
});

test('snapshot writes a document and never overwrites one', async () => {
  const fixture = loadFixture('snapshot-faucet');
  const path = join(root, 'scenarios', 'faucet-sponsor.yaml');
  const folder = mkdtempSync(join(tmpdir(), 'wontpay-'));
  const out = join(folder, 'snapshot.json');
  const first = await cli(['snapshot', path, '--out', out], replayRpc(fixture));
  assert.equal(first.code, 0);
  const document = JSON.parse(readFileSync(out, 'utf8'));
  assert.equal(document.kind, 'wontpay-snapshot');
  const [snapshot] = document.snapshots;
  assert.match(snapshot.block.hash, /^0x[0-9a-f]{64}$/);
  assert.equal(snapshot.sponsor.vault.maxGasPrice, '20000000000');
  assert.equal(snapshot.accounts.user.exists, true);
  assert.equal(snapshot.accounts.unfunded.exists, false);
  const second = await cli(['snapshot', path, '--out', out], replayRpc(fixture));
  assert.equal(second.code, 2);
  assert.match(second.err, /already exists/);
  rmSync(folder, { recursive: true });
});

test('flags that do not belong to a command are refused', async () => {
  assert.equal((await cli(['explain', e3.subject.txHash, '--out', 'x'])).code, 2);
  assert.equal((await cli(['explain', e3.subject.txHash, '--payer', '0x12'])).code, 2);
});

test('an unknown hash exits 3', async () => {
  // Constructed response, not chain data.
  const rpc = replayRpc(e3, () => ({ result: null }));
  const { code, err } = await cli(['explain', e3.subject.txHash], rpc);
  assert.equal(code, 3);
  assert.match(err, /knows no transaction/);
});
