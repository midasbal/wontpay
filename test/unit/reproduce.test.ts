// `npm run reproduce`. Stage 1 replays recorded chain data. Stage 2 runs against a CONSTRUCTED
// chain (test/helpers/chain.ts) with throwaway keys; nothing there is chain data.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import {
  bundledPacks,
  bundledScenarios,
  type Context,
  reproduce,
  savedSizing,
  sizeItem,
  WHY_FILE,
  WHY_IN_FULL,
  WINDOW_FILE,
  whyItems,
  windowItem,
} from '../../scripts/reproduce.ts';
import { FAUCETS, PROOFS, sentBy } from '../../scripts/reproduce-send.ts';
import { DECLARED } from '../../scripts/why.ts';
import { run } from '../../src/cli/run.ts';
import type { Rpc, Transport } from '../../src/core/index.ts';
import { constructedChain, SPONSOR } from '../helpers/chain.ts';
import { loadFixture, replayRpc, replayTransport } from '../helpers/fixtures.ts';
import { FUNDED, KEYS, USER } from '../helpers/run.ts';

const temp = (t: TestContext) => {
  const dir = mkdtempSync(join(tmpdir(), 'wontpay-reproduce-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};

async function ran(argv: string[], io: Partial<Parameters<typeof reproduce>[1]>) {
  let out = '';
  const code = await reproduce(argv, {
    out: (text) => {
      out += text;
    },
    env: {},
    sleep: async () => {},
    ...io,
  });
  return { code, out };
}

const RECORDED: Record<string, string> = {
  'verify evidence/challenge/02-control-b': 'verify-challenge-control-b',
  'verify evidence/challenge/03-identity': 'verify-challenge-identity',
  'verify evidence/challenge/04-isolation': 'verify-challenge-isolation',
  'verify evidence/challenge/05-gas': 'verify-challenge-gas',
  'verify evidence/challenge/06-accounting': 'verify-challenge-accounting',
  'verify evidence/challenge/07-free-rejection': 'verify-challenge-free-rejection',
  'verify evidence/challenge/08a-sizing-advice': 'verify-challenge-sizing-advice',
  'verify evidence/challenge/08b-sizing-boundary': 'verify-challenge-sizing-boundary',
  'verify evidence/challenge/08c-sizing-out-of-gas': 'verify-challenge-sizing-out-of-gas',
  'verify evidence/challenge/08d-sizing-refused': 'verify-challenge-sizing-refused',
  'verify evidence/rehearsal/faucet-direct-calls': 'verify-direct',
  'verify evidence/rehearsal/faucet-direct-calls-watch': 'verify-watch',
  'verify evidence/rehearsal/faucet-quota-order': 'verify-order',
  'verify evidence/rehearsal/faucet-race-guarded': 'verify-race-guarded',
  'verify evidence/rehearsal/faucet-race-unguarded': 'verify-race-unguarded',
  'verify evidence/rehearsal/faucet-sponsor': 'verify-faucet',
  'demo:field-order': 'demo-field-order',
  'demo:identity': 'demo-identity',
};

/** Each item answered from its own recording. */
function recordings(broken?: string) {
  let current: Transport | null = null;
  const rpc: Rpc = {
    host: 'atlantic.dplabs-internal.com',
    request: (method, params) => (current as Transport).send(method, params),
    result: async () => assert.fail('the script paces and unwraps itself'),
  };
  const onItem = (item: string) => {
    const fixture = loadFixture(RECORDED[item] as string);
    if (item === broken) {
      // Constructed: every receipt reports one unit of gas more than the real one did.
      for (const { method, response } of fixture.exchanges) {
        if (method !== 'eth_getTransactionReceipt' || !('result' in response)) continue;
        const receipt = response.result as { gasUsed: string };
        receipt.gasUsed = `0x${(BigInt(receipt.gasUsed) + 1n).toString(16)}`;
      }
    }
    current = replayTransport(fixture);
  };
  return { rpc, onItem };
}

// What --quick leaves out: see NOT_IN_QUICK in scripts/reproduce.ts.
const SKIPPED_BY_QUICK = [
  'verify evidence/challenge/03-identity',
  'verify evidence/challenge/04-isolation',
  'verify evidence/challenge/06-accounting',
  'verify evidence/challenge/07-free-rejection',
  'verify evidence/challenge/08a-sizing-advice',
  'verify evidence/challenge/08b-sizing-boundary',
  'verify evidence/challenge/08c-sizing-out-of-gas',
  'verify evidence/challenge/08d-sizing-refused',
  'verify evidence/rehearsal/faucet-direct-calls',
  'verify evidence/rehearsal/faucet-quota-order',
];

test('stage 1, quick: the two race packs, two rehearsal packs, the challenge control and gas packs, both demos', async (t) => {
  const { code, out } = await ran(['--quick'], { dir: temp(t), ...recordings() });
  assert.equal(code, 0, out);
  assert.match(out, /no key is read and nothing is sent/);
  const run = Object.keys(RECORDED).filter((item) => !SKIPPED_BY_QUICK.includes(item));
  for (const item of run) assert.match(out, new RegExp(`\n${item} +PASS `));
  for (const item of SKIPPED_BY_QUICK) assert.doesNotMatch(out, new RegExp(`\n${item} `));
  assert.match(out, /Everything as claimed\. Quick run/);
  const folder = /Output of each item: (\S+)/.exec(out)?.[1] as string;
  assert.equal(readdirSync(folder).length, run.length);
});

test('stage 1, quick: no request window is passed, by the count recorded for each item', () => {
  // Recorded requests per item are the lower bound of what a run asks. Quick has to stay under
  // the library's 450 per 5 minutes, or it pauses, which the README says it does not.
  const asked = (name: string) => loadFixture(name).exchanges.length;
  const quick = Object.entries(RECORDED)
    .filter(([item]) => !SKIPPED_BY_QUICK.includes(item))
    .map(([, fixture]) => asked(fixture));
  assert.ok(quick.reduce((a, b) => a + b, 0) < 450, `${quick.join(' + ')}`);
});

test('stage 1: a pack the chain does not bear out fails the run', async (t) => {
  const broken = 'verify evidence/rehearsal/faucet-sponsor';
  const { code, out } = await ran(['--quick'], { dir: temp(t), ...recordings(broken) });
  assert.equal(code, 1, out);
  assert.match(out, new RegExp(`\n${broken} +FAIL `));
  assert.match(out, /NOT everything as claimed/);
});

test('every bundled pack and scenario is an item', () => {
  assert.deepEqual(
    bundledPacks(),
    Object.keys(RECORDED)
      .filter((item) => item.startsWith('verify '))
      .map((item) => item.slice(7)),
  );
  // 31: the two sizing scenarios (size), and the four files pack 08 was run from, which are not
  // checked (each ran once; its pack is the evidence), and the two race files, likewise.
  assert.equal(bundledScenarios().length, 31);
  for (const proof of PROOFS) {
    assert.ok(bundledScenarios().includes(proof.file));
    // The likely cost shown before sending is read from our recorded run.
    assert.ok(sentBy(proof.recorded as string).paid < 200_000n * 1_000_000_000n, proof.name);
  }
});

const SCENARIO = `version: 1
name: constructed proof
sponsor: { address: ${SPONSOR} }
quota:
  view: allowanceOf(address) returns (uint256 remaining, uint256 period)
accounts:
  user:
  unfunded:
steps:
  - { name: within, from: user, to: user, gas: 60000, expect: { outcome: success, payer: sponsor, quota: reserved } }
  - { name: over, from: user, to: user, gas: 60001, expect: { outcome: refused, payer: sender, quota: unchanged } }
  - { name: nobody, from: unfunded, to: unfunded, gas: 60000, expect: { outcome: rejected, payer: nobody, quota: unchanged } }
`;

function stage2(t: TestContext, keys = true) {
  const dir = temp(t);
  const file = join(dir, 'proof.yaml');
  writeFileSync(file, SCENARIO);
  const keyFile = join(dir, 'funded.env');
  if (keys) writeFileSync(keyFile, `WONTPAY_PRIVATE_KEY=${KEYS.user}\n`, { mode: 0o600 });
  const argv = ['--send', '--key-file', keyFile];
  const proofs = [{ name: 'constructed', file, recorded: null, proves: 'a constructed proof' }];
  return { dir, keyFile, argv, io: { dir, proofs } };
}

/** The never-funded key files that runs left behind, as text. */
const neverFunded = (dir: string) =>
  readdirSync(join(dir, 'reproduce')).map((run) =>
    readFileSync(join(dir, 'reproduce', run, 'never-funded.env'), 'utf8'),
  );

test('stage 2 makes its keys, then stops on an unfunded account with the faucets', async (t) => {
  const { dir, keyFile, argv, io } = stage2(t, false);
  const chain = constructedChain({});
  const first = await ran(argv, { ...io, rpc: chain.rpc });
  assert.equal(first.code, 5, first.out);
  const address = /Fund YOUR account: (0x[0-9a-fA-F]{40})/.exec(first.out)?.[1] as string;
  assert.match(first.out, /holds 0 PROS, and these proofs need/);
  for (const faucet of FAUCETS) assert.ok(first.out.includes(faucet));
  assert.match(first.out, /is a guard, not a guarantee\.\nNothing was sent\./);
  assert.doesNotMatch(first.out, /is enough/);
  assert.match(first.out, /DO NOT FUND 0x[0-9a-fA-F]{40}/);
  assert.equal(chain.sent.length, 0);

  // Run folders are named by the millisecond.
  await new Promise((resolve) => setTimeout(resolve, 5));
  const again = await ran(argv, { ...io, rpc: chain.rpc });
  assert.ok(again.out.includes(address), 'the same funded key the second time');
  const [one, two] = neverFunded(dir);
  assert.ok(one && two && one !== two, 'a new never-funded key for each run');
  for (const text of [readFileSync(keyFile, 'utf8'), one, two]) {
    const key = /=0x([0-9a-f]{64})/.exec(text)?.[1] as string;
    assert.ok(![first.out, again.out].some((out) => out.includes(key)), 'no key is printed');
  }
});

test('stage 2 asks once, with the cost, and sends nothing without a yes', async (t) => {
  const { argv, io, dir } = stage2(t);
  const chain = constructedChain(FUNDED);
  let asked = 0;
  const no = await ran(argv, {
    ...io,
    rpc: chain.rpc,
    ask: async () => {
      asked += 1;
      return 'no';
    },
  });
  assert.equal(no.code, 5, no.out);
  assert.equal(asked, 1);
  assert.match(no.out, /you likely pay +you pay at most/);
  assert.match(no.out, /Type yes to send up to 4 transactions/);
  assert.match(no.out, /Nothing was signed or sent/);
  assert.doesNotMatch(no.out, /Packs:|Output of each item/);
  assert.equal(chain.sent.length, 0);
  assert.ok(!existsSync(join(dir, 'runs')));
});

test('stage 2 proves, verifies its own pack and adds both to the table', async (t) => {
  const { argv, io, dir } = stage2(t);
  const chain = constructedChain(FUNDED);
  const committed = readdirSync('evidence/rehearsal');
  const got = await ran(argv, { ...io, rpc: chain.rpc, ask: async () => 'yes' });
  assert.equal(got.code, 0, got.out);
  assert.equal(chain.sent.length, 4);
  assert.match(
    got.out,
    /\nprove [^\n]*proof\.yaml +PASS +a constructed proof \(4 sent, 3 on chain, you/,
  );
  assert.match(got.out, /\nverify [^\n]*constructed +PASS /);
  assert.ok(got.out.includes(USER) && got.out.includes('4 transactions sent, 3 on chain'));
  // The folder it names holds the pack and the key, not an output file per item.
  const folder = /\nPacks: (\S+) /.exec(got.out)?.[1] as string;
  assert.deepEqual(readdirSync(folder).sort(), ['constructed', 'never-funded.env']);
  assert.ok(folder.startsWith(join(dir, 'reproduce')));
  assert.doesNotMatch(got.out, /Output of each item/);
  assert.deepEqual(readdirSync('evidence/rehearsal'), committed);
  for (const key of Object.values(KEYS)) assert.ok(!got.out.includes(key.slice(2)));
});

test('stage 2 stops before sending when the allowance is too low', async (t) => {
  const { argv, io } = stage2(t);
  const poor = constructedChain({ [USER]: { balance: 10n ** 9n, quota: 100n } });
  const got = await ran([...argv, '--yes'], { ...io, rpc: poor.rpc });
  assert.equal(got.code, 5, got.out);
  assert.match(got.out, /allowance of your account has .* left, and these proofs reserve/);
  assert.match(got.out, /renews daily at 00:00 UTC/);
  assert.equal(poor.sent.length, 0);
});

test('an endpoint that does not answer is not reported as a claim that failed', async (t) => {
  const dir = temp(t);
  const dead = ['--quick', '--rpc', 'http://127.0.0.1:9'];
  const got = await ran(dead, { dir, sleep: async () => {} });
  assert.equal(got.code, 4, got.out);
  assert.match(got.out, /Cannot reach 127\.0\.0\.1:9/);
  assert.match(got.out, /Nothing could be checked: 127\.0\.0\.1:9 did not answer/);
  assert.doesNotMatch(got.out, /NOT everything|reproduce:send/);
});

test('help is given, and an unknown option leaves no folder behind', async (t) => {
  const dir = temp(t);
  const help = await ran(['--help'], { dir });
  assert.equal(help.code, 0);
  assert.match(help.out, /--rpc <url>[\s\S]*--only <name>/);
  const wrong = await ran(['--send', '--only', 'nothing-like-it'], { dir });
  assert.equal(wrong.code, 2, wrong.out);
  assert.deepEqual(readdirSync(join(dir, 'reproduce')), []);
});

test('flags that only apply to sending are refused without it', async (t) => {
  const { code, out } = await ran(['--yes'], { dir: temp(t) });
  assert.equal(code, 2);
  assert.match(out, /--yes only applies with --send/);
});

test('the live size reproduces the boundaries pack 08 was made from, and fails with the block and the numbers if they moved', async () => {
  // size-challenge-run1 is recorded chain data: the same call, at an earlier block, same boundaries.
  const rpc = replayRpc(loadFixture('size-challenge-run1'));
  const cli = (argv: string[], out: (text: string) => void) =>
    run(argv, { out, err: out, env: {}, color: false, rpc });
  const context = { io: { out: () => {}, env: {} }, rpc, cli } as unknown as Context;
  const item = sizeItem(context, undefined, '34327190');
  assert.equal(item.item, 'size scenarios/challenge-sponsor-size.yaml');
  let out = '';
  assert.equal(
    await item.run((text) => {
      out += text;
    }),
    0,
    out,
  );
  assert.match(out, /willPay approves from 33957, the call succeeds from 34266, advice 36866/);
  assert.deepEqual(savedSizing(), {
    lowestApproved: '33957',
    lowestSuccess: '34266',
    advice: '36866',
  });

  // The chain "moved": the saved boundaries are not what the node says.
  const moved = sizeItem(
    context,
    () => ({ lowestApproved: '33957', lowestSuccess: '34300', advice: '36866' }),
    '34327190',
  );
  out = '';
  assert.equal(
    await moved.run((text) => {
      out += text;
    }),
    1,
  );
  assert.match(out, /The chain has moved or the answer changed: at block \d+, status sized/);
  assert.match(out, /the call succeeds from 34266 \(saved 34300\)/);
});

test('the full run asks for the live size, and the quick run does not', async (t) => {
  const { code, out } = await ran(['--quick'], { dir: temp(t), ...recordings() });
  assert.equal(code, 0, out);
  assert.doesNotMatch(out, /size scenarios\/challenge-sponsor-size\.yaml/);
  for (const pack of [
    '08a-sizing-advice',
    '08b-sizing-boundary',
    '08c-sizing-out-of-gas',
    '08d-sizing-refused',
  ]) {
    assert.doesNotMatch(out, new RegExp(`verify evidence/challenge/${pack}`));
  }
});

// ---- the two items of the full run that ask the node again: the monitor window and explain --why

const contextOn = (fixture: string) => {
  const rpc = replayRpc(loadFixture(fixture));
  return { io: { out: () => {}, env: {} }, rpc, cli: async () => 0 } as unknown as Context;
};

async function runItem(item: { run: (out: (text: string) => void) => Promise<number> }) {
  let out = '';
  const code = await item.run((text) => {
    out += text;
  });
  return { code, out };
}

test('the full run asks the node for the monitor window again and compares it with the saved file', async () => {
  // monitor-window-challenge is recorded chain data: the same 69 reads.
  const item = windowItem(contextOn('monitor-window-challenge'));
  assert.equal(item.item, `monitor window ${WINDOW_FILE}`);
  const got = await runItem(item);
  assert.equal(got.code, 0, got.out);
  assert.match(
    got.out,
    /22 windows, the vault fell 616589000000000 wei \(ours 239828000000000, the rest 376761000000000\)/,
  );

  // Constructed: the saved file says one window fell by one wei more than the chain gives.
  const saved = JSON.parse(readFileSync(WINDOW_FILE, 'utf8'));
  saved.windows[0].fall = (BigInt(saved.windows[0].fall) + 1n).toString();
  const moved = await runItem(windowItem(contextOn('monitor-window-challenge'), () => saved));
  assert.equal(moved.code, 1);
  assert.match(
    moved.out,
    /The chain does not give what evidence\/challenge\/monitor-window\.json says: blocks 34312425 to 34313425/,
  );
});

test('the full run asks explain --why again for five of the eleven transactions, one per kind of answer', async () => {
  assert.equal(WHY_IN_FULL.length, 5);
  const saved = JSON.parse(readFileSync(WHY_FILE, 'utf8'));
  const kinds = new Set(
    WHY_IN_FULL.map(
      ([pack, step]) =>
        saved.entries.find(
          (e: { pack: string; step: number }) => e.pack === pack && e.step === step,
        ).named,
    ),
  );
  assert.deepEqual([...kinds].sort(), [
    'app-revert:ZeroInput',
    'call-out-of-gas',
    'sponsor-refused:InsufficientBudget',
    'sponsor-refused:WrongSelector',
    'will-pay-out-of-gas',
  ]);
  const fixtures = new Map(DECLARED.map((d) => [`${d.pack}:${d.step}`, d.fixture]));
  for (const [i, [pack, step]] of WHY_IN_FULL.entries()) {
    const fixture = fixtures.get(`${pack}:${step}`) as string;
    const [item] = whyItems(contextOn(fixture)).slice(i, i + 1);
    assert.equal(item?.item, `explain --why ${pack} step ${step}`);
    const got = await runItem(item as never);
    assert.equal(got.code, 0, got.out);
  }
  // Constructed: the saved entry names another cause than the node gives.
  const wrong = structuredClone(saved);
  wrong.entries.find((e: { pack: string }) => e.pack === '05-gas').named = 'call-out-of-gas';
  const [, , gas] = whyItems(contextOn('why-challenge-gas-refused'), () => wrong);
  const bad = await runItem(gas as never);
  assert.equal(bad.code, 1);
  assert.match(
    bad.out,
    /Saved .*"named":"call-out-of-gas"[\s\S]*Now .*"named":"will-pay-out-of-gas"/,
  );
});

test('the quick run leaves the monitor window and explain --why out', async (t) => {
  const { out } = await ran(['--quick'], { dir: temp(t), ...recordings() });
  assert.doesNotMatch(out, /monitor window|explain --why/);
});
