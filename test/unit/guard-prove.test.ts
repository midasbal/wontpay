// `together` and `guard` in prove and verify, on a CONSTRUCTED chain with a pool (test/helpers/chain.ts,
// option `queue`), and the proof that a run without them is what it was: the committed packs come
// back byte for byte through the same code, and files without the new keys parse to what they did.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { sign } from 'viem/accounts';
import {
  createGuard,
  type GuardFile,
  type GuardRecord,
  type PackFiles,
  type PackStep,
  type Plan,
  packFiles,
  parseSuite,
  type Signer,
  signSponsoredTx,
} from '../../src/core/index.ts';
import { fileGuardLedger, readPack } from '../../src/node/index.ts';
import { constructedChain, SPONSOR } from '../helpers/chain.ts';
import { root } from '../helpers/fixtures.ts';
import { FUNDED, KEYS, STRANGER, USER, workspace } from '../helpers/run.ts';

const userSigner: Signer = {
  address: USER,
  async signHash(hash) {
    const signature = await sign({ hash, privateKey: KEYS.user });
    return {
      r: BigInt(signature.r),
      s: BigInt(signature.s),
      yParity: signature.yParity === 1 ? 1 : 0,
    };
  },
};

const HEAD = `version: 1
sponsor: { address: ${SPONSOR} }
quota:
  view: allowanceOf(address) returns (uint256 remaining, uint256 period)
accounts:
  user: ${USER}
  stranger: ${STRANGER}
`;
const FIRST =
  '  - { name: first request, from: user, to: user, gas: 60000, expect: { outcome: success, payer: sponsor, quota: reserved } }';
/** The same request twice, as in the race: 60,000 gas is 600,000 of 1,000,000 wei at the constructed price. */
const UNGUARDED = `${HEAD}name: constructed race, unguarded
steps:
${FIRST}
  - { name: the same request again, from: user, to: user, gas: 60000, together: true, expect: { outcome: refused, payer: sender, quota: unchanged } }
`;
const GUARDED = `${HEAD}name: constructed race, guarded
guard: true
steps:
${FIRST}
  - { name: the same request again, from: user, to: user, gas: 60000, expect: { outcome: held, payer: sender, quota: unchanged } }
`;

const json = (path: string) => JSON.parse(readFileSync(path, 'utf8'));

async function run(t: Parameters<typeof workspace>[0], text: string, name: string) {
  const space = workspace(t);
  const file = join(space.dir, `${name}.yaml`);
  writeFileSync(file, text);
  const chain = constructedChain(FUNDED, { queue: true });
  const argv = ['prove', file, ...space.keys, '--allow-charged', '--pack', space.pack, '--yes'];
  const more = { sleep: async () => chain.include() };
  const ran = await space.cli(argv, chain.rpc, 'yes', more);
  return { ...space, chain, ran, file };
}

test('constructed: two requests sent together; the second is refused and its sender pays', async (t) => {
  const { chain, ran, pack, cli } = await run(t, UNGUARDED, 'unguarded');
  assert.equal(ran.code, 0, ran.out + ran.err);
  assert.match(ran.out, /All 2 steps matched their committed predictions/);
  assert.equal(chain.sent.length, 3, 'the commitment and both requests');
  const plan = json(join(pack, 'plan.json')) as Plan;
  assert.equal(plan.steps[1]?.together, true);
  assert.equal(plan.steps[0]?.together, undefined);
  assert.equal(plan.guard, undefined);
  assert.equal(json(join(pack, 'steps/01.json')).observed.paidBy, 'sponsor');
  assert.equal(json(join(pack, 'steps/02.json')).observed.paidBy, 'sender');
  assert.equal(json(join(pack, 'steps/02.json')).observed.outcome, 'refused');
  assert.throws(() => readFileSync(join(pack, 'guard.json')), /ENOENT/);
  const checked = await cli(['verify', pack], chain.rpc);
  assert.equal(checked.code, 0, checked.out);
  assert.match(checked.out, /^VERIFIED/);
});

test('constructed: the guard holds the second request, nothing is signed for it, and the pack verifies', async (t) => {
  const { chain, ran, pack, cli } = await run(t, GUARDED, 'guarded');
  assert.equal(ran.code, 0, ran.out + ran.err);
  assert.match(
    ran.out,
    /2\. the same request again: held by the guard, nothing was signed or sent/,
  );
  assert.match(ran.out, /In flight: 1, assuming the worst order/);
  assert.equal(chain.sent.length, 2, 'the commitment and the first request only');
  assert.throws(() => readFileSync(join(pack, 'steps/02.json')), /ENOENT/);
  const index = json(join(pack, 'pack.json'));
  assert.deepEqual(
    index.steps.map((s: { result: string }) => s.result),
    ['confirmed', 'held'],
  );
  assert.equal(index.status, 'complete');
  const file = json(join(pack, 'guard.json'));
  assert.equal(file.kind, 'wontpay-guard-decisions');
  assert.deepEqual(
    file.decisions.map((d: { step: number; action: string }) => [d.step, d.action]),
    [
      [1, 'send'],
      [2, 'hold'],
    ],
  );
  assert.deepEqual(file.decisions[1].numbers, {
    quota: '1000000',
    reservedInFlight: '600000',
    thisReservation: '600000',
    available: '400000',
    after: '-200000',
  });
  assert.deepEqual(file.settings, { maxInFlight: 4, settleAfter: 2, quarantine: 600 });
  const checked = await cli(['verify', pack], chain.rpc);
  assert.equal(checked.code, 0, checked.out);
  assert.match(checked.out, /^VERIFIED/);
  assert.match(checked.out, /held by the guard, nothing sent/);
});

test('constructed: the confirmation counts what can be sent, and names the step the guard holds', async (t) => {
  const space = workspace(t);
  const file = join(space.dir, 'guarded.yaml');
  writeFileSync(file, GUARDED);
  const chain = constructedChain(FUNDED, { queue: true });
  const asked = await space.cli(
    ['prove', file, ...space.keys, '--allow-charged', '--pack', space.pack],
    chain.rpc,
    'no',
  );
  assert.equal(asked.code, 5, asked.out);
  assert.match(asked.out, /Transactions: 2\./);
  assert.match(
    asked.out,
    /Type yes to send 2 transactions \(step 2 is judged by the guard and held: never signed or sent\): /,
  );
  assert.doesNotMatch(asked.out, /send 3 transactions/);
  assert.equal(chain.sent.length, 0);
  // Without a held step the count is the commitment and every step, as before.
  const plain = join(space.dir, 'unguarded.yaml');
  writeFileSync(plain, UNGUARDED);
  const other = await space.cli(
    ['prove', plain, ...space.keys, '--allow-charged', '--pack', space.pack],
    chain.rpc,
    'no',
  );
  assert.match(other.out, /Type yes to send 3 transactions: /);
});

test('constructed: verify reads the guard decisions again, and an edit of any of them fails the pack', async (t) => {
  const { chain, pack, cli } = await run(t, GUARDED, 'guarded');
  const path = join(pack, 'guard.json');
  const original = readFileSync(path, 'utf8');
  const decisions = (edit: (d: GuardRecord[]) => void) => {
    const file = JSON.parse(original) as { decisions: GuardRecord[] };
    edit(file.decisions);
    return `${JSON.stringify(file, null, 2)}\n`;
  };
  const head = (await chain.rpc.result('eth_blockNumber', [])) as string;
  const edits: [string, string | null, RegExp][] = [
    [
      'a hold written as a send',
      decisions((d) => {
        (d[1] as GuardRecord).action = 'send';
      }),
      /decided again|expects a hold/,
    ],
    [
      'a different quota',
      decisions((d) => {
        (d[1] as GuardRecord).inputs.quota = '2000000';
      }),
      /quota at block/,
    ],
    [
      'a changed number',
      decisions((d) => {
        (d[1] as GuardRecord).numbers.after = '5';
      }),
      /decided again/,
    ],
    [
      'the request in flight left out',
      decisions((d) => {
        (d[1] as GuardRecord).inputs.inFlight = [];
      }),
      /does not count it|decided again/,
    ],
    [
      'a decision after the first was included',
      decisions((d) => {
        (d[1] as GuardRecord).block = `${BigInt(head)}`;
      }),
      /quota at block|was included at block/,
    ],
    [
      'a wrong reservation',
      decisions((d) => {
        (d[1] as GuardRecord).inputs.thisReservation = '1';
      }),
      /reservation/,
    ],
    ['the file removed', null, /no guard\.json/],
  ];
  for (const [name, text, expected] of edits) {
    if (text === null) {
      const files = readPack(pack);
      delete files['guard.json'];
      const { verify } = await import('../../src/core/index.ts');
      const report = await verify(chain.rpc, files);
      assert.match(report.differences.join('\n'), expected, name);
      continue;
    }
    writeFileSync(path, text);
    const got = await cli(['verify', pack], chain.rpc);
    assert.equal(got.code, 1, `${name}\n${got.out}`);
    assert.match(got.out, expected, name);
    writeFileSync(path, original);
  }
  assert.equal((await cli(['verify', pack], chain.rpc)).code, 0, 'restored, it verifies again');
});

test('constructed: a held step sent after the run is a note, not a change to the pack', async (t) => {
  const { chain, pack, cli, ran } = await run(t, GUARDED, 'guarded');
  assert.equal(ran.code, 0);
  const plan = json(join(pack, 'plan.json')) as Plan;
  const held = plan.steps[1] as Plan['steps'][number];
  const latest = () => chain.rpc.result('eth_getTransactionCount', [held.sender, 'latest']);
  assert.equal(
    BigInt((await latest()) as string),
    2n,
    'its nonce is free: the held step left no trace',
  );
  assert.doesNotMatch((await cli(['verify', pack], chain.rpc)).out, /has used nonce/);

  const { raw } = await signSponsoredTx(
    {
      chainId: BigInt(plan.chainId),
      nonce: BigInt(held.nonce),
      maxPriorityFeePerGas: BigInt(held.maxPriorityFeePerGas),
      maxFeePerGas: BigInt(held.maxFeePerGas),
      gas: BigInt(held.gas),
      to: held.to,
      value: BigInt(held.value),
      data: held.data,
      accessList: [],
      payer: plan.sponsor,
      payerData: held.payerData,
    },
    userSigner,
  );
  await chain.rpc.request('eth_sendRawTransaction', [raw]);
  await chain.include();
  const after = await cli(['verify', pack], chain.rpc);
  assert.equal(after.code, 0, 'the pack speaks about the blocks of the run');
  assert.match(after.out, /has used nonce 2 on chain since the run ended/);
});

test('constructed: the guard says send where the plan expects a hold: the run stops and nothing more is signed', async (t) => {
  const space = workspace(t);
  const file = join(space.dir, 'guarded.yaml');
  writeFileSync(file, GUARDED);
  const chain = constructedChain(FUNDED, { queue: true });
  let slept = 0;
  const ran = await space.cli(
    ['prove', file, ...space.keys, '--allow-charged', '--pack', space.pack, '--yes'],
    chain.rpc,
    'yes',
    {
      // After the plan was made and before the first request: the sponsor's quota grows.
      sleep: async () => {
        if (slept++ === 0) chain.setQuota(USER, 10_000_000n);
        await chain.include();
      },
    },
  );
  assert.equal(ran.code, 1, ran.out + ran.err);
  assert.match(ran.out, /the guard says send, not hold as the plan expects/);
  assert.equal(
    chain.sent.length,
    2,
    'the commitment and the first request: nothing was signed for the second',
  );
  const index = json(join(space.pack, 'pack.json'));
  assert.equal(index.status, 'stopped');
  assert.deepEqual(
    index.steps.map((s: { result: string }) => s.result),
    ['confirmed', 'not-run'],
  );
});

test('constructed: a guarded run that stopped while the first request was pending resumes without judging the held step again', async (t) => {
  const space = workspace(t);
  const file = join(space.dir, 'guarded.yaml');
  writeFileSync(file, GUARDED);
  const chain = constructedChain(FUNDED, { queue: true });
  let slept = 0;
  const first = await space.cli(
    ['prove', file, ...space.keys, '--allow-charged', '--pack', space.pack, '--yes'],
    chain.rpc,
    'yes',
    {
      // Only the commitment is included; the first request stays in the pool for the whole wait.
      sleep: async () => {
        if (slept++ === 0) await chain.include(1);
      },
    },
  );
  assert.equal(first.code, 3, first.out + first.err);
  assert.match(first.out, /is not included after a minute/);
  assert.equal(chain.sent.length, 2);
  const runDir = join(space.runsDir, readdirSync(space.runsDir)[0] as string);
  assert.equal(json(join(runDir, 'ledger.json')).decisions.length, 2);

  const resumed = await space.cli(
    ['prove', '--resume', runDir, '--yes', ...space.keys, '--pack', space.pack],
    chain.rpc,
    'yes',
    { sleep: async () => chain.include() },
  );
  assert.equal(resumed.code, 0, resumed.out + resumed.err);
  assert.equal(chain.sent.length, 2, 'nothing was sent again, and nothing for the held step');
  assert.equal(
    json(join(space.pack, 'guard.json')).decisions.length,
    2,
    'the hold was not judged twice',
  );
  const checked = await space.cli(['verify', space.pack], chain.rpc);
  assert.equal(checked.code, 0, checked.out);
});

test('constructed: --dry-run shows the held step, nothing sent for it, and counts the transactions', async (t) => {
  const space = workspace(t);
  const guarded = join(space.dir, 'guarded.yaml');
  const unguarded = join(space.dir, 'unguarded.yaml');
  writeFileSync(guarded, GUARDED);
  writeFileSync(unguarded, UNGUARDED);
  const chain = constructedChain(FUNDED, { queue: true });
  const dry = (file: string) =>
    space.cli(
      ['prove', file, '--allow-charged', '--dry-run', '--max-spend', '1_000_000'],
      chain.rpc,
    );
  const g = await dry(guarded);
  assert.equal(g.code, 0, g.out + g.err);
  assert.match(g.out, /held by the guard, nothing sent \(the chain would say refused, sender\)/);
  assert.match(g.out, /Transactions: 2\./);
  assert.match(g.out, /Guarded: each step is judged by the guard/);
  const u = await dry(unguarded);
  assert.equal(u.code, 0, u.out + u.err);
  assert.match(u.out, /refused, sender/);
  assert.match(u.out, /Transactions: 3\./);
  assert.match(u.out, /Step\(s\) 2: sent right after the step before/);
  assert.equal(chain.sent.length, 0);
});

test('scenario files: held needs guard, together needs a step before it, and the two do not mix', () => {
  const bad = (text: string, message: RegExp) =>
    assert.throws(
      () => parseSuite(text, { source: 'x.yaml', accounts: { user: SPONSOR } }),
      message,
    );
  bad(GUARDED.replace('guard: true\n', ''), /"outcome: held" needs "guard: true"/);
  bad(
    UNGUARDED.replace(
      'first request, from: user, to: user, gas: 60000,',
      'first request, from: user, to: user, gas: 60000, together: true,',
    ),
    /"together" needs a step before it/,
  );
  bad(
    GUARDED.replace(
      'gas: 60000, expect: { outcome: held',
      'gas: 60000, together: true, expect: { outcome: held',
    ),
    /do not go in one file/,
  );
});

test('without the new keys, a scenario parses to what it did: no guard, together or held anywhere', () => {
  for (const directory of ['scenarios', join('test', 'scenarios')]) {
    for (const name of readdirSync(join(root, directory))) {
      if (!name.endsWith('.yaml')) continue;
      const text = readFileSync(join(root, directory, name), 'utf8');
      if (/^\s*(guard|together):|outcome: held/m.test(text)) continue;
      const suite = parseSuite(text, {
        source: name,
        accounts: (n: string) =>
          `0x${(n.length + 1).toString(16).padStart(40, '1')}` as `0x${string}`,
      });
      assert.ok(!('guard' in suite), name);
      for (const step of suite.steps) {
        assert.ok(!('together' in step) && !('held' in step), `${name}: ${step.name}`);
      }
    }
  }
});

/** Every committed pack: a folder with a pack.json under evidence/. */
const packDirs = (): string[] =>
  readdirSync(join(root, 'evidence'), { recursive: true, encoding: 'utf8' })
    .filter((entry) => entry.endsWith('pack.json'))
    .map((entry) => join(root, 'evidence', dirname(entry)))
    .sort();

test('a run without the new flags is what it was: every committed pack comes back byte for byte through the code that writes one', () => {
  const dirs = packDirs();
  assert.ok(dirs.length >= 16, `${dirs.length} packs found`);
  for (const dir of dirs) {
    const files: PackFiles = readPack(dir);
    const read = <T>(path: string) => JSON.parse(files[path] as string) as T;
    const plan = read<Plan>('plan.json');
    // The two race packs are the only ones run with `together` or `guard`; the rest have neither.
    const race = dir.includes('faucet-race-');
    if (!race) {
      assert.equal(files['guard.json'], undefined, dir);
      assert.ok(
        plan.guard === undefined &&
          plan.steps.every((s) => s.together === undefined && s.held === undefined),
        dir,
      );
    } else {
      assert.equal(files['guard.json'] !== undefined, plan.guard === true, dir);
    }
    const steps = Object.keys(files)
      .filter((path) => path.startsWith('steps/'))
      .sort()
      .map((path) => read<PackStep>(path));
    const index = read<{
      runId: string;
      endpointHost: string;
      stoppedBecause: string | null;
      steps: { index: number; result: string }[];
    }>('pack.json');
    const held = index.steps.filter((s) => s.result === 'held').map((s) => s.index);
    const made = packFiles({
      runId: index.runId,
      endpointHost: index.endpointHost,
      plan,
      before: read('snapshot-before.json'),
      after: read('snapshot-after.json'),
      commitment: read('commitment.json'),
      steps,
      stoppedBecause: index.stoppedBecause,
      ...(held.length > 0 ? { held } : {}),
      ...(files['guard.json'] ? { guard: read<GuardFile>('guard.json') } : {}),
    });
    for (const [path, text] of Object.entries(files)) {
      // Packs made while the token was called PHRS keep that name in their write-up.
      if (path === 'attribution.md' && text.includes('PHRS')) continue;
      assert.equal(made[path], text.replaceAll('\r\n', '\n'), `${dir}: ${path}`);
    }
    assert.deepEqual(Object.keys(made).sort(), Object.keys(files).sort(), dir);
  }
});

test('constructed: guard status reads a ledger file, says what the chain says now, and writes nothing', async (t) => {
  const space = workspace(t);
  const chain = constructedChain(FUNDED, { queue: true });
  const file = join(space.dir, 'ledger.json');
  const ledger = fileGuardLedger(file);
  const guard = createGuard({ rpc: chain.rpc, sponsor: SPONSOR, ledger });
  const sent = await guard.submit(
    { from: USER, to: USER, gas: 60_000n },
    { sign: (tx) => signSponsoredTx(tx, userSigner) },
  );
  ledger.close();
  const before = readFileSync(file, 'utf8');

  const open = await space.cli(['guard', 'status', file], chain.rpc);
  assert.equal(open.code, 0, open.out + open.err);
  assert.match(open.out, /In flight: 1, assuming the worst order\./);
  assert.match(open.out, /g-0001 sent \(in flight\)/);
  assert.match(open.out, /Other senders and other processes are not seen\./);
  assert.match(open.out, /nothing was written to /);

  await chain.include();
  const done = await space.cli(['guard', 'status', file], chain.rpc);
  assert.match(done.out, /Now: g-0001: included in block \d+, status 1/);
  assert.equal(readFileSync(file, 'utf8'), before, 'the file is exactly as it was');
  const asJson = JSON.parse((await space.cli(['guard', 'status', file, '--json'], chain.rpc)).out);
  assert.equal(asJson.command, 'guard status');
  assert.equal(asJson.ledger.entries[0].hash, sent.entry?.hash);

  const missing = await space.cli(['guard', 'status', join(space.dir, 'none.json')], chain.rpc);
  assert.equal(missing.code, 2);
  assert.match(missing.err, /does not exist/);
  const usage = await space.cli(['guard'], chain.rpc);
  assert.equal(usage.code, 2);
  assert.match(usage.err, /Usage: wontpay guard status <ledger file>/);
});
