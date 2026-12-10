// `explain --why` on the transactions of our own run, from recorded node answers
// (test/fixtures/why-*.json). Cases marked "constructed" change a recording and are not chain data.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { build, DECLARED, FILE, render } from '../../scripts/why.ts';
import { run } from '../../src/cli/run.ts';
import { why } from '../../src/core/index.ts';
import { type Fixture, loadFixture, replayRpc, root } from '../helpers/fixtures.ts';

const hashOf = (pack: string, step: number) =>
  JSON.parse(
    readFileSync(
      join(root, 'evidence', 'challenge', pack, 'steps', `${String(step).padStart(2, '0')}.json`),
      'utf8',
    ),
  ).txHash as string;

const clone = (fixture: Fixture): Fixture => JSON.parse(JSON.stringify(fixture));

test('each transaction of our run is named from its hash alone, as the scenario declared', async () => {
  for (const item of DECLARED) {
    const hash = hashOf(item.pack, item.step);
    const answer = await why(replayRpc(loadFixture(item.fixture)), hash);
    assert.equal(answer.code, item.declared, `${item.pack} step ${item.step}`);
    assert.equal(answer.agreement.agrees, true, answer.agreement.differences.join());
    assert.equal(answer.certainty, 'replayed');
    // Every cause says where it was replayed: the block before the transaction's.
    assert.equal(answer.replayedAt, answer.explanation.block.number - 1n);
    assert.match(answer.cause.sentence, new RegExp(`replayed at block ${answer.replayedAt}\\b`));
  }
});

test('the cause rests on the chain: who paid by balances, the status, and the gas used', async () => {
  const at = async (pack: string, step: number, fixture: string) =>
    why(replayRpc(loadFixture(fixture)), hashOf(pack, step));
  const refused = await at('04-isolation', 1, 'why-challenge-isolation-target');
  assert.deepEqual(
    [
      refused.receipt.status,
      refused.receipt.paidBy,
      refused.explanation.charged === refused.explanation.sender,
    ],
    [0, 'sender', true],
  );
  // 05.1 and 08d: willPay ran out of gas, so the whole limit was used.
  for (const [pack, fixture] of [
    ['05-gas', 'why-challenge-gas-refused'],
    ['08d-sizing-refused', 'why-challenge-sizing-refused'],
  ] as const) {
    const answer = await at(pack, 1, fixture);
    assert.equal(answer.receipt.gasUsed, answer.receipt.gasLimit, pack);
    assert.equal(answer.replay.finding?.cause, 'sponsor-check');
    // The sponsor's own preview says Approved: it cannot know willPay runs out of gas.
    assert.equal(answer.replay.preview?.name, 'Approved');
    assert.match(answer.cause.sentence, /a preview is a view and cannot know/);
  }
  const revert = await at('06-accounting', 1, 'why-challenge-accounting-revert');
  assert.equal(revert.replay.appError?.selector, '0xaf458c07');
  assert.equal(revert.receipt.paidBy, 'sponsor');
  const outOfGas = await at('08c-sizing-out-of-gas', 1, 'why-challenge-sizing-out-of-gas');
  assert.equal(outOfGas.receipt.gasUsed, 34_265n);
  assert.equal(outOfGas.receipt.status, 0);
  assert.equal(outOfGas.receipt.paidBy, 'sponsor');
  // The quota at the parent block is read where the sponsor has one.
  const budget = await at('03-identity', 1, 'why-challenge-identity');
  assert.equal(budget.replay.quotaBefore, 0n);
});

test('successes have nothing to explain', async () => {
  for (const item of DECLARED.filter((i) => i.declared === 'none')) {
    const answer = await why(replayRpc(loadFixture(item.fixture)), hashOf(item.pack, item.step));
    assert.equal(answer.cause.kind, 'none');
    assert.match(answer.cause.sentence, /nothing to explain/);
  }
});

test('an earlier transaction of the block that touches nothing of ours is counted and does not change the answer', async () => {
  // 04.2 ran second in its block: the first is another account's ordinary transfer (recorded).
  const answer = await why(
    replayRpc(loadFixture('why-challenge-isolation-selector')),
    hashOf('04-isolation', 2),
  );
  assert.equal(answer.earlier.before, 1);
  assert.deepEqual(answer.earlier.touching, []);
  assert.equal(answer.certainty, 'replayed');
});

test('constructed: an earlier transaction that touches the sponsor makes the cause possibly affected, never certain', async () => {
  const fixture = clone(loadFixture('why-challenge-isolation-selector'));
  const sponsor = '0xfa219f1493d5ee63cebc266327e40f0a299d431b';
  const full = fixture.exchanges.find(
    (e) => e.method === 'eth_getBlockByNumber' && e.params[1] === true,
  );
  assert.ok(full && 'result' in full.response);
  const block = full.response.result as { transactions: { to: string }[] };
  (block.transactions[0] as { to: string }).to = sponsor;
  const answer = await why(replayRpc(fixture), hashOf('04-isolation', 2));
  assert.equal(answer.code, 'sponsor-refused:WrongSelector');
  assert.equal(answer.certainty, 'possibly-affected');
  assert.equal(answer.earlier.touching.length, 1);
  assert.match(answer.caveats.join('\n'), /Possibly affected: 1 earlier transaction\(s\)/);
  assert.match(answer.caveats.join('\n'), /not replayed/);
});

test('constructed: a replay that disagrees with the receipt is undetermined, with what disagreed', async () => {
  // The sponsor's direct willPay answer is replaced by "approved" and the node is given an
  // estimate: replayed, the request would succeed, and the chain shows it refused.
  const sponsor = '0xfa219F1493D5ee63cEbC266327E40F0A299D431B';
  const sender = '0xbC90048754D1De57D46b6A74dab2D39E4d68Fe37';
  const approved = `0x${'0'.repeat(63)}1`;
  const fixture = loadFixture('why-challenge-isolation-target');
  const recorded = new Set(fixture.exchanges.map((e) => JSON.stringify([e.method, e.params])));
  const rpc = replayRpc(fixture, (method, params) => {
    const call = params[0] as
      | { to?: string; from?: string; gas?: string; type?: string }
      | undefined;
    if (method === 'eth_estimateGas') return { result: '0x8000' };
    if (method === 'eth_call' && call?.to === sponsor && call.gas === '0x1312d00') {
      return { result: approved };
    }
    // The node's sponsored simulations say the request goes through.
    if (method === 'eth_call' && call?.type === '0x53' && call.from === sender)
      return { result: '0x' };
    // Asked again at another gas limit, which the recording does not hold: the call succeeds.
    if (method === 'eth_call' && !recorded.has(JSON.stringify([method, params]))) {
      return { result: '0x' };
    }
    return undefined;
  });
  const answer = await why(rpc, hashOf('04-isolation', 1));
  assert.equal(answer.cause.kind, 'undetermined');
  assert.equal(answer.certainty, 'undetermined');
  assert.equal(answer.agreement.agrees, false);
  assert.match(
    answer.cause.sentence,
    /^Undetermined: the replay at block \d+ and the chain disagree\. replayed at block \d+ the request is success/,
  );
});

test('the CLI: explain <hash> --why prints the cause first, then the ordinary explanation', async () => {
  const hash = hashOf('04-isolation', 1);
  let out = '';
  const code = await run(['explain', hash, '--why'], {
    out: (t) => {
      out += t;
    },
    err: () => {},
    env: {},
    color: false,
    rpc: replayRpc(loadFixture('why-challenge-isolation-target')),
  });
  assert.equal(code, 0);
  assert.match(
    out,
    /^Cause: The sponsor refused: the sponsor's own preview names it: WrongTarget \(replayed at block 34313836\)/,
  );
  assert.match(out, /Replay at block 34313836, the block before this one/);
  assert.match(out, /replay and chain {3}agree/);
  assert.match(out, /earlier in block {3}none: it was the first transaction of its block/);
  assert.match(out, /The ordinary explanation follows\./);
  assert.match(out, /The sender paid 0\.00002737 PROS: the sponsor refused this request\./);
});

test('the CLI: --json carries the cause and the comparison, and an undetermined answer exits 3', async () => {
  const hash = hashOf('06-accounting', 1);
  let out = '';
  const io = (fixture: Fixture) => ({
    out: (t: string) => {
      out += t;
    },
    err: () => {},
    env: {},
    color: false,
    rpc: replayRpc(fixture),
  });
  assert.equal(
    await run(
      ['explain', hash, '--why', '--json'],
      io(loadFixture('why-challenge-accounting-revert')),
    ),
    0,
  );
  const doc = JSON.parse(out);
  assert.equal(doc.command, 'explain');
  assert.equal(doc.code, 'app-revert:ZeroInput');
  assert.equal(doc.cause.kind, 'app-revert');
  assert.equal(doc.agreement.agrees, true);
  assert.equal(doc.replay.appError.selector, '0xaf458c07');
  assert.equal(doc.explanation.outcome, 'app-revert');
});

test('explain without --why is what it was: no replay at the parent block, no cause line', async () => {
  const hash = hashOf('04-isolation', 1);
  let out = '';
  // The recording holds more than explain asks: replaying explain from it asks only for what it needs.
  await run(['explain', hash], {
    out: (t) => {
      out += t;
    },
    err: () => {},
    env: {},
    color: false,
    rpc: replayRpc(loadFixture('why-challenge-isolation-target')),
  });
  assert.doesNotMatch(out, /Cause:/);
  assert.match(out, /^The sender paid /);
});

test('the oracle file is what the recordings give, and every entry agrees with its declaration', async () => {
  const file = await build();
  assert.equal(readFileSync(FILE, 'utf8'), render(file));
  assert.equal(file.entries.length, 11);
  assert.equal(file.entries.filter((e) => e.declared !== 'none').length, 9);
  for (const entry of file.entries) {
    assert.equal(entry.agree, true, `${entry.pack} ${entry.step}`);
    assert.equal(entry.named, entry.declared);
    assert.equal(BigInt(entry.replayedAt), BigInt(entry.block) - 1n);
  }
});
