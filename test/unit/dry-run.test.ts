// `prove --dry-run`: the plan and every refusal, with no key, and nothing signed or sent.
import assert from 'node:assert/strict';
import { readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { spendCapRows } from '../../src/core/index.ts';
import { constructedChain } from '../helpers/chain.ts';
import { FUNDED, KEYS, SCENARIO, STRANGER, USER, workspace } from '../helpers/run.ts';

const PINNED = SCENARIO.replace('  user:\n  stranger:', `  user: ${USER}\n  stranger: ${STRANGER}`);

/** A workspace with the scenario written out with its addresses, as `--dry-run` needs. */
function pinned(t: Parameters<typeof workspace>[0], text = PINNED) {
  const w = workspace(t);
  const file = join(w.dir, 'pinned.yaml');
  writeFileSync(file, text);
  const dry = ['prove', file, '--dry-run', '--allow-charged'];
  return { ...w, file, dry };
}

test('a dry run prints the plan and the cap, reads no key, and sends nothing', async (t) => {
  const { dry, cli, runsDir, written } = pinned(t);
  const chain = constructedChain(FUNDED);
  const got = await cli([...dry, '--max-spend', '10_000_000'], chain.rpc);
  assert.equal(got.code, 0, got.out + got.err);
  assert.match(got.out, /what would be sent/);
  assert.match(got.out, /First, a commitment: 0x[0-9a-fA-F]{40} sends itself/);
  assert.match(got.out, /Committer: user/);
  assert.match(got.out, /commitment, at its limit/);
  assert.match(got.out, /step 2, estimated/);
  assert.match(got.out, /The cap holds for every step/);
  assert.match(got.out, /No key was read, and nothing was signed or sent/);
  assert.equal(chain.sent.length, 0);
  assert.throws(() => readdirSync(runsDir), /ENOENT/, 'no run folder, no ledger');
  for (const text of [got.out, got.err, ...written()]) {
    for (const key of Object.values(KEYS)) assert.ok(!text.includes(key.slice(2)));
  }
});

test('a dry run says when prove would stop for the cap', async (t) => {
  const { dry, cli } = pinned(t);
  const chain = constructedChain(FUNDED);
  // As in prove's own cap test: room for the commitment, not for the refused step after it.
  const got = await cli([...dry, '--max-spend', '800_000'], chain.rpc);
  assert.equal(got.code, 5, got.out);
  assert.match(got.out, /prove WOULD STOP: over the cap/);
  assert.match(got.out, /The cap is too low: prove would stop/);
  assert.equal(chain.sent.length, 0);
});

test('the refusals of prove are the refusals of a dry run', async (t) => {
  const { dry, cli } = pinned(t);
  const chain = constructedChain(FUNDED);

  const charged = await cli(
    dry.filter((a) => a !== '--allow-charged'),
    chain.rpc,
  );
  assert.equal(charged.code, 5);
  assert.match(charged.err, /--allow-charged/);

  const independent = pinned(t, PINNED.replace('version: 1', 'version: 1\norder: independent'));
  const got = await cli(independent.dry, chain.rpc);
  assert.equal(got.code, 5, got.out + got.err);
  assert.match(got.err, /needs "order: sequential"/);

  const other = await cli(dry, constructedChain(FUNDED, { chainId: 1672n }).rpc);
  assert.equal(other.code, 3);
  assert.equal(chain.sent.length, 0);
});

test('addresses come from the file alone, and no key, answer or run is taken', async (t) => {
  const { dry, cli, keys, dir } = pinned(t);
  const chain = constructedChain(FUNDED);
  for (const extra of [keys, ['--yes'], ['--pack', join(dir, 'p')], ['--resume', dir]]) {
    const got = await cli([...dry, ...extra], chain.rpc);
    assert.equal(got.code, 2, `${extra.join(' ')}\n${got.out}${got.err}`);
    assert.match(got.err, /--dry-run reads no key and sends nothing/);
  }
  // An address that is not written in the file cannot be supplied from outside.
  const flag = await cli([...dry, '--account', `user=${STRANGER}`], chain.rpc);
  assert.equal(flag.code, 2);
  // A file that leaves an address out has none: nothing falls back to a key.
  const blank = workspace(t);
  const got = await cli(['prove', blank.scenario, '--dry-run', '--allow-charged'], chain.rpc);
  assert.equal(got.code, 2, got.out + got.err);
  assert.equal(chain.sent.length, 0);
});

test('--json says it was a dry run and that nothing was sent', async (t) => {
  const { dry, cli } = pinned(t);
  const chain = constructedChain(FUNDED);
  const got = await cli([...dry, '--json', '--max-spend', '10_000_000'], chain.rpc);
  assert.equal(got.code, 0, got.err);
  const doc = JSON.parse(got.out);
  assert.equal(doc.dryRun, true);
  assert.equal(doc.runs[0].sent, false);
  assert.equal(doc.runs[0].committer, 'user');
  assert.equal(doc.runs[0].cap.length, 4, 'the commitment and three steps');
  assert.equal(chain.sent.length, 0);
});

test('the cap is applied as prove applies it: paid so far plus the next estimate', () => {
  const summary = {
    plan: { steps: [{ index: 1 }, { index: 2 }] },
    commitment: { expected: 30n, worst: 70n },
    steps: [{ expected: 0n }, { expected: 60n }],
  } as unknown as Parameters<typeof spendCapRows>[0];
  assert.deepEqual(
    spendCapRows(summary, 100n).map((r) => [r.what, r.paid, r.next, r.stops]),
    [
      ['commitment', 0n, 70n, false],
      ['1', 30n, 0n, false],
      ['2', 30n, 60n, false],
    ],
  );
  assert.deepEqual(
    spendCapRows(summary, 80n).map((r) => r.stops),
    [false, false, true],
  );
  assert.deepEqual(
    spendCapRows(summary, 60n).map((r) => r.stops),
    [true, false, true],
  );
});
