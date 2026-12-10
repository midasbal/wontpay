// `prove` and `verify` end to end against a CONSTRUCTED chain (test/helpers/chain.ts).
import assert from 'node:assert/strict';
import { cpSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { renderPlan } from '../../src/cli/render-prove.ts';
import type { PlanSummary } from '../../src/core/index.ts';
import { constructedChain } from '../helpers/chain.ts';
import { FUNDED, KEYS, STRANGER, USER, workspace } from '../helpers/run.ts';

const json = (path: string) => JSON.parse(readFileSync(path, 'utf8'));

test('a run commits, sends, attributes and exports a pack that verifies', async (t) => {
  const { prove, pack, cli, written } = workspace(t);
  const chain = constructedChain(FUNDED);
  const ran = await cli(prove, chain.rpc, 'yes');
  assert.equal(ran.code, 0, ran.out + ran.err);
  assert.match(ran.out, /All 3 steps matched their committed predictions/);
  // Commitment first, then one transaction per step.
  assert.equal(chain.sent.length, 4);
  assert.ok(chain.sent[0]?.startsWith('0x02'));

  const third = json(join(pack, 'steps/03.json'));
  assert.equal(third.observed.outcome, 'rejected');
  assert.equal(third.raw, null, 'signed bytes that are not on chain are not published');
  assert.equal(json(join(pack, 'steps/02.json')).observed.paidBy, 'sender');

  const checked = await cli(['verify', pack], chain.rpc);
  assert.equal(checked.code, 0, checked.out);
  assert.match(checked.out, /^VERIFIED/);

  for (const text of [ran.out, ran.err, checked.out, ...written()]) {
    for (const key of Object.values(KEYS)) assert.ok(!text.includes(key.slice(2)));
  }
});

test('verify fails when a pack is edited, wherever it is edited', async (t) => {
  const { prove, pack, cli } = workspace(t);
  const chain = constructedChain(FUNDED);
  assert.equal((await cli(prove, chain.rpc, 'yes')).code, 0);

  const edits: [string, (text: string) => string, RegExp][] = [
    ['steps/02.json', (s) => s.replace('"paidBy": "sender"', '"paidBy": "sponsor"'), /paidBy/],
    ['plan.json', (s) => s.replace('"gas": "60001"', '"gas": "60002"'), /hash to 0x/],
    ['snapshot-before.json', (s) => s.replace(/"balance": "\d+"/, '"balance": "1"'), /balance/],
    ['attribution.md', (s) => s.replace('sender pays', 'sponsor pays'), /attribution\.md/],
    ['pack.json', (s) => s.replace('"confirmed"', '"mismatch"'), /pack\.json/],
    [
      'steps/01.json',
      (s) => s.replace(/"txHash": "0x[0-9a-f]{64}"/, `"txHash": "0x${'9'.repeat(64)}"`),
      /has no sponsored transaction/,
    ],
  ];
  for (const [file, edit, expected] of edits) {
    const path = join(pack, file);
    const original = readFileSync(path, 'utf8');
    const edited = edit(original);
    assert.notEqual(edited, original, file);
    writeFileSync(path, edited);
    const got = await cli(['verify', pack], chain.rpc);
    assert.equal(got.code, 1, `${file}\n${got.out}`);
    assert.match(got.out, /^FAILED/);
    assert.match(got.out, expected);
    writeFileSync(path, original);
  }
});

test('nothing is signed without a confirmation, or for charged steps without the flag', async (t) => {
  const { prove, runsDir, cli } = workspace(t);
  const chain = constructedChain(FUNDED);
  const declined = await cli(prove, chain.rpc, 'no');
  assert.equal(declined.code, 5);
  assert.match(declined.out, /sender at most/);

  const without = await cli(
    prove.filter((a) => a !== '--allow-charged'),
    chain.rpc,
    'yes',
  );
  assert.equal(without.code, 5);
  assert.match(without.err, /--allow-charged/);
  assert.equal(chain.sent.length, 0);
  assert.throws(() => readdirSync(runsDir), /ENOENT/);
});

test('another chain is refused', async (t) => {
  const { prove, cli } = workspace(t);
  const chain = constructedChain(FUNDED, { chainId: 1672n });
  const got = await cli([...prove, '--yes'], chain.rpc);
  assert.equal(got.code, 3);
  assert.equal(chain.sent.length, 0);
});

test('the spend cap stops before a send that could exceed it', async (t) => {
  const { prove, cli } = workspace(t);
  const chain = constructedChain(FUNDED);
  // Enough for the commitment (at most 720,000 wei), not for the refused step after it
  // (about 1,000,000 wei more).
  const got = await cli([...prove, '--yes', '--max-spend', '800_000'], chain.rpc);
  assert.equal(got.code, 5, got.out);
  assert.match(got.out, /spend cap would be exceeded/);
  assert.equal(chain.sent.length, 2, 'commitment and the sponsored step only');
});

/** The run folder a first, interrupted attempt left behind. */
const runOf = (runsDir: string) => join(runsDir, readdirSync(runsDir)[0] as string);

for (const where of ['lost-before', 'lost-after'] as const) {
  test(`constructed interruption ${where} the broadcast: no step is signed twice`, async (t) => {
    const { prove, runsDir, keys, pack, cli } = workspace(t);
    let sends = 0;
    // The third send is step 2.
    const chain = constructedChain(FUNDED, {
      onSend: () => (++sends === 3 ? where : undefined),
    });
    await assert.rejects(cli([...prove, '--yes'], chain.rpc), /constructed interruption/);
    const runDir = runOf(runsDir);
    const stored = json(join(runDir, 'ledger.json')).steps[1];
    assert.ok(stored.raw, 'the signed transaction was stored before the broadcast');
    assert.equal(stored.send, null);

    const resume = ['prove', '--resume', runDir, '--yes', ...keys, '--pack', pack];
    if (where === 'lost-before') {
      // A new run must not start beside it, and resume alone sends nothing.
      const fresh = await cli([...prove, '--yes'], chain.rpc);
      assert.equal(fresh.code, 5);
      assert.match(fresh.err, /fate is unknown/);
      assert.ok(fresh.err.includes(`prove --resume ${runDir} --key-file `), fresh.err);
      const waiting = await cli(resume, chain.rpc);
      assert.equal(waiting.code, 3, waiting.out);
      assert.match(waiting.out, /--rebroadcast/);
      assert.equal(chain.sent.length, 2);
      resume.push('--rebroadcast');
    }
    const done = await cli(resume, chain.rpc);
    assert.equal(done.code, 0, done.out + done.err);
    // The commitment and three steps, each sent once, and step 2 with the bytes stored first.
    assert.equal(chain.sent.length, 4);
    assert.equal(new Set(chain.sent).size, 4);
    assert.equal(chain.sent[2], stored.raw);
    assert.equal(json(join(pack, 'steps/02.json')).txHash, stored.txHash);
    assert.equal((await cli(['verify', pack], chain.rpc)).code, 0);
  });
}

test('stored bytes are sent again only on a second yes, or with --yes', async (t) => {
  const { prove, runsDir, keys, pack, cli } = workspace(t);
  let sends = 0;
  const chain = constructedChain(FUNDED, {
    onSend: () => (++sends === 3 ? 'lost-before' : undefined),
  });
  await assert.rejects(cli([...prove, '--yes'], chain.rpc), /constructed interruption/);
  const resume = ['prove', '--resume', runOf(runsDir), ...keys, '--pack', pack, '--rebroadcast'];

  const declined = await cli(resume, chain.rpc, ['yes', 'no']);
  assert.equal(declined.code, 5, declined.out + declined.err);
  assert.match(declined.out, /\(step 2, signed earlier\).*Send those stored bytes now/);
  assert.match(declined.out, /step 2: not confirmed, so the stored bytes of 0x\w+ were not sent/);
  assert.equal(chain.sent.length, 2);

  const agreed = await cli(resume, chain.rpc, ['yes', 'yes']);
  assert.equal(agreed.code, 0, agreed.out + agreed.err);
  assert.equal(chain.sent.length, 4);
});

test('a mismatch stops the run and is kept in the pack', async (t) => {
  const { prove, pack, cli } = workspace(t);
  const chain = constructedChain(FUNDED, {
    // Constructed: the sponsor's quota is gone by the time step 1 is included.
    onSend: (raw) => {
      if (raw.startsWith('0x53')) chain.drain();
      return undefined;
    },
  });
  const got = await cli([...prove, '--yes'], chain.rpc);
  assert.equal(got.code, 1, got.out);
  assert.match(
    got.out,
    /did not match its prediction: outcome: predicted success, on chain refused/,
  );
  assert.equal(chain.sent.length, 2, 'nothing after the mismatch');
  assert.equal(json(join(pack, 'pack.json')).status, 'stopped');

  const checked = await cli(['verify', pack], chain.rpc);
  assert.equal(checked.code, 1);
  assert.match(checked.out, /matches the chain\. At least one step did NOT go as predicted/);
});

test('an account with a key takes the address of the key, whatever the file says', async (t) => {
  const { prove, scenario, pack, cli } = workspace(t);
  const burn = '0x000000000000000000000000000000000000dEaD';
  const text = readFileSync(scenario, 'utf8').replace('  user:\n', `  user: ${burn}\n`);
  assert.match(text, /user: 0x0+dEaD/);
  writeFileSync(scenario, text);
  const ran = await cli(prove, constructedChain(FUNDED).rpc, 'yes');
  assert.equal(ran.code, 0, ran.out + ran.err);
  assert.equal(json(join(pack, 'plan.json')).accounts.user, USER);
});

test('the commitment can come from an account that takes part in no step', async (t) => {
  const { prove, scenario, pack, cli } = workspace(t);
  const text = readFileSync(scenario, 'utf8');
  // The stranger's step is the only one of theirs; without it the stranger only commits.
  writeFileSync(scenario, text.replace(/ {2}- \{ name: nobody.*\n/, ''));
  const chain = constructedChain({ ...FUNDED, [STRANGER]: { balance: 10n ** 9n, quota: 0n } });
  const ran = await cli([...prove, '--committer', 'stranger'], chain.rpc, 'yes');
  assert.equal(ran.code, 0, ran.out + ran.err);
  const plan = json(join(pack, 'plan.json'));
  assert.equal(plan.committer, STRANGER);
  assert.deepEqual(
    plan.steps.map((step: { sender: string }) => step.sender),
    [USER, USER],
  );
  assert.equal((await cli(['verify', pack], chain.rpc)).code, 0);
});

test('a refused transaction the node goes on listing is still rejected, and said to be listed', async (t) => {
  const { prove, pack, cli } = workspace(t);
  const chain = constructedChain(FUNDED, { listsRefused: true });
  const ran = await cli(prove, chain.rpc, 'yes');
  assert.equal(ran.code, 0, ran.out + ran.err);
  assert.match(ran.out, /note: the node refused it but still lists it as pending/);
  assert.equal(json(join(pack, 'steps/03.json')).observed.outcome, 'rejected');
  const checked = await cli(['verify', pack], chain.rpc);
  assert.equal(checked.code, 0, checked.out);
  assert.match(checked.out, /After the run \(not part of the verdict\)/);
});

test('bytes already in a published pack are not signed again, and nothing is paid first', async (t) => {
  const { prove, pack, evidenceDir, cli } = workspace(t);
  const first = constructedChain(FUNDED);
  assert.equal((await cli(prove, first.rpc, 'yes')).code, 0);
  // The same keys, file and chain state sign the same bytes: only the rejected step is left here,
  // the one a second run could really repeat.
  cpSync(join(pack, 'steps/03.json'), join(evidenceDir, 'earlier/steps/03.json'));

  const second = constructedChain(FUNDED);
  const again = await cli(prove.slice(0, -2), second.rpc, 'yes');
  assert.equal(again.code, 5, again.out + again.err);
  assert.match(again.out, /step 3: it would sign exactly the bytes of 0x[0-9a-f]{64}/);
  assert.match(again.out, /published\/earlier\/steps\/03\.json\. Use a new key for stranger/);
  assert.equal(second.sent.length, 0, 'not even the commitment');
});

test('an account without funds is told so, with the faucets', async (t) => {
  const { prove, runsDir, cli } = workspace(t);
  const chain = constructedChain({});
  const got = await cli(prove, chain.rpc, 'yes');
  assert.equal(got.code, 5, got.out + got.err);
  assert.match(got.err, /user \(0x[0-9a-fA-F]{40}\) holds 0 PHRS and does not exist on chain yet/);
  assert.match(got.err, /Nothing was signed or sent\.\nSend it testnet PHRS/);
  assert.match(got.err, /port\.pharos\.xyz\/faucet/);
  assert.match(got.err, /A spend cap \(--max-spend\) is a guard, not a guarantee\./);
  assert.doesNotMatch(got.err, /is enough/);
  assert.equal(chain.sent.length, 0);
  assert.throws(() => readdirSync(runsDir), /ENOENT/);
});

test('an unfinished run is mentioned before a new one, and resume shows what is left', async (t) => {
  const { prove, runsDir, keys, cli } = workspace(t);
  const chain = constructedChain(FUNDED);
  // Stops after the commitment and step 1: the cap does not allow step 2.
  const first = await cli([...prove, '--yes', '--max-spend', '800_000'], chain.rpc);
  assert.equal(first.code, 5, first.out);
  const runDir = runOf(runsDir);
  const command = `wontpay prove --resume ${runDir} ${keys.slice(0, 2).join(' ')} --key user=USER_KEY --key stranger=STRANGER_KEY`;
  assert.ok(first.out.includes(`Resume: ${command}\n`), first.out);

  // A second constructed chain, so that the file passes its check again: the run folder is what counts.
  const again = await cli(prove, constructedChain(FUNDED).rpc, 'no');
  assert.match(again.out, /An earlier run is not finished \(2 of 3 steps open\)/);
  assert.ok(again.out.includes(command), again.out);

  const shown = await cli(['prove', '--resume', runDir, ...keys], chain.rpc, 'no');
  assert.equal(shown.code, 5);
  assert.match(shown.out, /2 of 3 steps are open/);
  assert.match(shown.out, /over +user +refused, sender +to sign/);
  assert.match(shown.out, /To sign and send: 2 transaction\(s\)\. At most [\d.]+ PHRS more/);
  assert.equal(chain.sent.length, 2, 'looking sends nothing');
});

test('constructed Ctrl-C: the resume command is printed, and nothing before the yes', async (t) => {
  const { prove, runsDir, cli } = workspace(t);
  let interrupt: (() => string) | null = null;
  const said: string[] = [];
  const onInterrupt = (say: () => string) => {
    interrupt = say;
    return () => {};
  };
  let sends = 0;
  const chain = constructedChain(FUNDED, {
    onSend: () => {
      if (++sends === 2) said.push((interrupt as unknown as () => string)());
      return sends === 2 ? 'lost-after' : undefined;
    },
  });
  const early = await cli(prove, chain.rpc, [], {
    onInterrupt,
    ask: async () => {
      said.push((interrupt as unknown as () => string)());
      return 'no';
    },
  });
  assert.equal(early.code, 5);
  assert.equal(said.pop(), '\nInterrupted. Nothing was signed or sent.\n');

  await assert.rejects(cli([...prove, '--yes'], chain.rpc, '', { onInterrupt }), /constructed/);
  assert.match(said[0] as string, /Interrupted\. To continue this run/);
  assert.ok((said[0] as string).includes(`prove --resume ${runOf(runsDir)} --key-file `));
});

test('without .env, the key file reproduce:send made is read, and this is said', async (t) => {
  const { dir, envFile, scenario, cli } = workspace(t);
  const before = process.cwd();
  renameSync(envFile, join(dir, '.env.reproduce'));
  const argv = ['prove', scenario, '--allow-charged'];
  const keys = ['--key', 'user=USER_KEY', '--key', 'stranger=STRANGER_KEY'];
  // Back out before the test ends, not in a hook: `after` hooks run in the order they were added,
  // so the folder would be removed first, and Windows will not remove the current folder.
  process.chdir(dir);
  const got = await cli([...argv, ...keys], constructedChain(FUNDED).rpc, 'no').finally(() =>
    process.chdir(before),
  );
  assert.equal(got.code, 5, got.out + got.err);
  assert.match(got.err, /No \.env here: reading \.env\.reproduce/);
  assert.match(got.out, /sender at most/);
});

// Constructed summary: only what the closing hint is made of.
test('the check command a plan points to names the file and the accounts, so it runs as printed', () => {
  const summary = {
    plan: { name: 'x', accounts: { user: USER }, steps: [], committer: 'user' },
    report: {
      source: 'scenarios/x.yaml',
      steps: [{ feeFormsDisagree: true, gas: { finding: null }, caveats: [] }],
      accounts: {},
    },
    steps: [],
    commitment: { expected: 0n },
    expected: 0n,
    worst: {},
    sponsorWorst: 0n,
  } as unknown as PlanSummary;
  const shown = renderPlan(summary, undefined, false, 'node dist/cli/main.js');
  assert.ok(
    shown.includes(`\n  node dist/cli/main.js check scenarios/x.yaml --account user=${USER}\n`),
    shown,
  );
});

test('the plan says where a step fails on its gas limit or on an approved call that reverts', () => {
  const summary = {
    plan: { name: 'x', accounts: { user: USER }, steps: [], committer: 'user' },
    report: {
      source: 'scenarios/x.yaml',
      accounts: {},
      steps: [
        {
          feeFormsDisagree: false,
          gas: { finding: { summary: 'The gas limit 30,000 is short.' } },
          caveats: [],
        },
        {
          feeFormsDisagree: false,
          gas: { finding: null },
          caveats: ['app-revert: the sponsor approves, the call reverts.', 'other'],
        },
      ],
    },
    steps: [],
    commitment: { expected: 0n },
    expected: 0n,
    worst: {},
    sponsorWorst: 0n,
  } as unknown as PlanSummary;
  const shown = renderPlan(summary, undefined, false);
  assert.match(shown, /\nStep 1: The gas limit 30,000 is short\.\n/);
  assert.match(shown, /\nStep 2: app-revert: the sponsor approves, the call reverts\.\n/);
  assert.doesNotMatch(shown, /other/);
});
