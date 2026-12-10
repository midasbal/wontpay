// A guarded run judges its steps in a burst: at one block, read before the first send, with the
// steps sent a moment ago still in flight there, however fast the chain includes them. On a
// CONSTRUCTED chain (test/helpers/chain.ts): its first request is included in the very next block, as
// on Pharos where blocks come about 0.9 s apart, so a judgement at the head would see it included.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { sign } from 'viem/accounts';
import {
  createGuard,
  type GuardFile,
  memoryGuardLedger,
  type Signer,
  signSponsoredTx,
} from '../../src/core/index.ts';
import { constructedChain, SPONSOR } from '../helpers/chain.ts';
import { FUNDED, KEYS, STRANGER, USER, workspace } from '../helpers/run.ts';

const HEAD = `version: 1
sponsor: { address: ${SPONSOR} }
quota:
  view: allowanceOf(address) returns (uint256 remaining, uint256 period)
accounts:
  user: ${USER}
  stranger: ${STRANGER}
guard: true
`;
const FIRST =
  '  - { name: first request, from: user, to: user, gas: 60000, expect: { outcome: success, payer: sponsor, quota: reserved } }';
/** 60,000 gas reserves 600,000 of the 1,000,000 wei: the second does not fit behind the first. */
const BEHIND = `${HEAD}name: constructed burst, held by the ledger
steps:
${FIRST}
  - { name: the same request again, from: user, to: user, gas: 60000, expect: { outcome: held, payer: sender, quota: unchanged } }
`;
/** 110,000 gas needs 1,100,000: more than the whole allowance, so the allowance alone refuses it. */
const ALONE = `${HEAD}name: constructed burst, held by the allowance
steps:
${FIRST}
  - { name: a request above the allowance, from: user, to: user, gas: 110000, expect: { outcome: held, payer: sender, quota: unchanged } }
`;
const json = (path: string) => JSON.parse(readFileSync(path, 'utf8'));

async function run(t: Parameters<typeof workspace>[0], text: string) {
  const space = workspace(t);
  const file = join(space.dir, 'burst.yaml');
  writeFileSync(file, text);
  // No queue: a sent request is included in the next block, at once.
  const chain = constructedChain(FUNDED);
  const argv = ['prove', file, ...space.keys, '--allow-charged', '--pack', space.pack, '--yes'];
  const ran = await space.cli(argv, chain.rpc, 'yes');
  return { ...space, chain, ran };
}

test('constructed: the first request is included in the next block, and the second is still held by the ledger', async (t) => {
  const { chain, ran, pack, cli } = await run(t, BEHIND);
  assert.equal(ran.code, 0, ran.out + ran.err);
  const file = json(join(pack, 'guard.json')) as GuardFile;
  const [one, two] = file.decisions;
  assert.equal(one?.burst?.block, two?.burst?.block, 'one block for the whole run');
  assert.equal(one?.block, two?.block);
  assert.deepEqual(
    two?.burst?.earlier.map((e) => [e.step, e.inFlight]),
    [[1, true]],
  );
  assert.equal(two?.action, 'hold');
  assert.equal(two?.reason, 'in-flight');
  assert.equal(two?.cause, 'ledger');
  // The first request was already included in the block after the one read, though not at it.
  const included = BigInt(json(join(pack, 'steps/01.json')).observed.receipt.blockNumber);
  assert.ok(BigInt(two?.block ?? 0) < included);
  assert.equal(two?.numbers.quota, '1000000', 'the allowance at the block before the first send');

  const verified = await cli(['verify', pack], chain.rpc);
  assert.equal(verified.code, 0, verified.out);
  assert.match(verified.out, /^VERIFIED/);
  assert.match(
    verified.out,
    /Held by the guard\n {2}- Step 2: The hold came from the ledger: at block \d+ the allowance read was/,
  );
  assert.ok(!verified.out.includes('the hold came from the allowance read'));
  const text = readFileSync(join(pack, 'attribution.md'), 'utf8');
  assert.match(text, /## 2\. the same request again \(held by the guard\)/);
  assert.match(text, /Step 1 \(`0x[0-9a-f]{64}`\) was in flight at that block\./);
  assert.match(text, /The hold came from the ledger/);
  assert.ok(!text.includes("the ledger's in-flight subtraction was not what decided it"));
});

test('constructed: a request the allowance alone refuses is held, and the pack says the ledger did not decide it', async (t) => {
  const { chain, ran, pack, cli } = await run(t, ALONE);
  assert.equal(ran.code, 0, ran.out + ran.err);
  assert.match(
    ran.out,
    /the hold came from the allowance read; the ledger's in-flight subtraction was not what decided it/,
  );
  const file = json(join(pack, 'guard.json')) as GuardFile;
  const two = file.decisions[1];
  assert.equal(two?.action, 'refuse');
  assert.equal(two?.cause, 'allowance');
  const verified = await cli(['verify', pack], chain.rpc);
  assert.equal(verified.code, 0, verified.out);
  assert.match(verified.out, /^VERIFIED/);
  assert.match(
    verified.out,
    /held by the guard, nothing sent \(the hold came from the allowance read; the ledger's in-flight subtraction was not what decided it\)/,
  );
  assert.match(
    verified.out,
    /Step 2: The hold came from the allowance read; the ledger's in-flight subtraction was not what decided it\. At block \d+ the allowance read was 0\.000000000001 PROS, below the 0\.0000000000011 PROS this request needs on its own/,
  );
  const text = readFileSync(join(pack, 'attribution.md'), 'utf8');
  assert.match(
    text,
    /The hold came from the allowance read; the ledger's in-flight subtraction was not what decided it\./,
  );
  assert.match(text, /this step does not show the guard preventing a race/);
});

test('constructed: edits to the burst record, the cause or the block fail the pack', async (t) => {
  const { chain, pack, cli } = await run(t, BEHIND);
  const path = join(pack, 'guard.json');
  const original = readFileSync(path, 'utf8');
  const edits: [string, (file: GuardFile) => void, RegExp][] = [
    [
      'an earlier step recorded as included',
      (f) => {
        (f.decisions[1]?.burst?.earlier[0] as { inFlight: boolean }).inFlight = false;
      },
      /step 1 was in flight at block \d+ on chain, and the record says included/,
    ],
    [
      'the earlier step dropped from the record',
      (f) => {
        (f.decisions[1]?.burst as { earlier: unknown[] }).earlier = [];
      },
      /step 1 was sent before this decision, and the burst record does not have it/,
    ],
    [
      'another cause',
      (f) => {
        (f.decisions[1] as { cause: string }).cause = 'allowance';
      },
      /the record says the cause was allowance, the numbers say ledger/,
    ],
    [
      'another burst block',
      (f) => {
        (f.decisions[1]?.burst as { block: string }).block = '1';
      },
      /judged in a burst at block 1, but the decision says block/,
    ],
  ];
  for (const [what, edit, expected] of edits) {
    const file = JSON.parse(original) as GuardFile;
    edit(file);
    writeFileSync(path, `${JSON.stringify(file, null, 2)}\n`);
    const checked = await cli(['verify', pack], chain.rpc);
    assert.equal(checked.code, 1, `${what}: ${checked.out}`);
    assert.match(checked.out, expected, what);
  }
  writeFileSync(path, original);
  assert.equal((await cli(['verify', pack], chain.rpc)).code, 0);
});

test('constructed: judged at the head, after the first request is included, the guard refuses on the allowance alone', async () => {
  // What a judgement at the head sees on a fast chain, and why a guarded run does not do that.
  const chain = constructedChain(FUNDED);
  const signer: Signer = {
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
  const guard = createGuard({
    rpc: chain.rpc,
    sponsor: SPONSOR,
    ledger: memoryGuardLedger(),
    sleep: async () => {},
  });
  const request = { from: USER, to: USER, gas: 60_000n };
  const first = await guard.submit(request, { sign: (tx) => signSponsoredTx(tx, signer) });
  assert.equal(first.decision.action, 'send');
  const behind = await guard.judge(request);
  assert.equal(behind.action, 'refuse', 'the first is already included at the head');
  assert.equal(behind.record.cause, 'allowance');
  assert.equal(behind.inFlight, 0);
  // Pinned to the block read before the first send, the same request is held by the ledger.
  const pinned = await guard.judge(request, { block: BigInt(first.decision.block) });
  assert.equal(pinned.action, 'hold');
  assert.equal(pinned.record.cause, 'ledger');
  assert.equal(pinned.inFlight, 1);
});
