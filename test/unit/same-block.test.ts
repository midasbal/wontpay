// Steps of one run that the chain includes in ONE block, and in consecutive blocks, and what `prove`
// records when the node answers a second send while the first is pending. All on a CONSTRUCTED chain
// (test/helpers/chain.ts, option `queue`; `includeTogether` mines the pool into one block). No answer
// of the real node is recorded here: what the real node does is UNVERIFIED (notes/guard-01.md).
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { formatUnits } from 'viem';
import { blockGroups, type Observation, type PackStep, type Plan } from '../../src/core/index.ts';
import { constructedChain, SPONSOR } from '../helpers/chain.ts';
import { FUNDED, STRANGER, USER, workspace } from '../helpers/run.ts';

const SCENARIO = `version: 1
sponsor: { address: ${SPONSOR} }
quota:
  view: allowanceOf(address) returns (uint256 remaining, uint256 period)
accounts:
  user: ${USER}
  stranger: ${STRANGER}
name: constructed race
steps:
  - { name: first request, from: user, to: user, gas: 60000, expect: { outcome: success, payer: sponsor, quota: reserved } }
  - { name: the same request again, from: user, to: user, gas: 60000, together: true, expect: { outcome: refused, payer: sender, quota: unchanged } }
`;

const json = (path: string) => JSON.parse(readFileSync(path, 'utf8'));
type Chain = ReturnType<typeof constructedChain>;

interface Setup {
  /** Called on the nth send (1 is the commitment), before the node answers. */
  onSend?: (n: number, chain: Chain) => void;
  /** Called after the commitment is included, in a block of its own that it may change. */
  afterCommitment?: (chain: Chain) => void;
  /** One block for everything in the pool, or one block each. */
  oneBlock: boolean;
}

async function run(t: Parameters<typeof workspace>[0], setup: Setup) {
  const space = workspace(t);
  const file = join(space.dir, 'race.yaml');
  writeFileSync(file, SCENARIO);
  let sends = 0;
  const holder: { chain?: Chain } = {};
  const chain = constructedChain(FUNDED, {
    queue: true,
    onSend: () => {
      sends += 1;
      if (holder.chain) setup.onSend?.(sends, holder.chain);
      return undefined;
    },
  });
  holder.chain = chain;
  let waits = 0;
  const sleep = async () => {
    waits += 1;
    await (setup.oneBlock && waits > 1 ? chain.includeTogether() : chain.include());
    if (waits === 1) setup.afterCommitment?.(chain);
  };
  const argv = ['prove', file, ...space.keys, '--allow-charged', '--pack', space.pack, '--yes'];
  const ran = await space.cli(argv, chain.rpc, 'yes', { sleep });
  return { ...space, chain, ran };
}

const SAME_BLOCK =
  'Steps 1 and 2 were included in one block: their quota and balance were checked together.';

test('constructed: two requests included in one block, both as predicted: checked together and verified', async (t) => {
  const { chain, ran, pack, cli } = await run(t, { oneBlock: true });
  assert.equal(ran.code, 0, ran.out + ran.err);
  const [one, two] = [json(join(pack, 'steps/01.json')), json(join(pack, 'steps/02.json'))] as [
    PackStep,
    PackStep,
  ];
  assert.equal(one.observed.receipt?.blockNumber, two.observed.receipt?.blockNumber, 'one block');
  assert.deepEqual(
    [one.observed.receipt?.transactionIndex, two.observed.receipt?.transactionIndex],
    [0, 1],
  );
  // Each step's own outcome and payer come from its own receipt.
  assert.deepEqual([one.observed.outcome, one.observed.paidBy], ['success', 'sponsor']);
  assert.deepEqual([two.observed.outcome, two.observed.paidBy], ['refused', 'sender']);
  assert.deepEqual([one.differences, two.differences], [[], []]);
  // The two steps read the same two blocks, so each carries the whole block's change.
  assert.deepEqual(one.observed.quota, two.observed.quota);
  assert.equal(
    BigInt((one.observed.quota as { after: string }).after) -
      BigInt((one.observed.quota as { before: string }).before),
    -600_000n,
  );
  assert.match(ran.out, new RegExp(SAME_BLOCK.replaceAll('.', '\\.')));

  const verified = await cli(['verify', pack], chain.rpc);
  assert.equal(verified.code, 0, verified.out);
  assert.match(verified.out, /^VERIFIED/);
  assert.match(verified.out, /Steps included in one block/);
  assert.ok(verified.out.includes(SAME_BLOCK));
  assert.match(verified.out, /fixed by their nonces/);

  const text = readFileSync(join(pack, 'attribution.md'), 'utf8');
  assert.ok(text.includes(SAME_BLOCK));
  assert.match(text, /## steps 1 and 2: included in one block/);
  assert.match(
    text,
    /Quota of `0x[0-9a-fA-F]{40}` over the block: -0\.0000000000006 PROS\. The committed changes of steps 1 and 2 add up to -0\.0000000000006 PROS/,
  );
  const fee =
    BigInt((two.observed.receipt as { gasUsed: string }).gasUsed) *
    BigInt((two.observed.receipt as { effectiveGasPrice: string }).effectiveGasPrice);
  assert.ok(
    text.includes(
      `over the block: -${formatUnits(fee, 18)} PROS. The receipts of steps 1 and 2 account for -${formatUnits(fee, 18)} PROS.`,
    ),
  );
  assert.match(
    text,
    /Sender quota: -0\.0000000000006 PROS \(over block \d+, which holds step 2 too: checked together, see below\)/,
  );
});

test('constructed: in one block, the second request is approved where refusal was committed: the mismatch names step 2 and the block', async (t) => {
  // The allowance grows after the plan is made, so that both requests are approved.
  const { chain, ran, pack, cli } = await run(t, {
    oneBlock: true,
    afterCommitment: (c) => {
      c.mineEmpty(1);
      c.setQuota(USER, 2_000_000n);
    },
  });
  assert.equal(ran.code, 1, ran.out + ran.err);
  assert.match(ran.out, /2\. the same request again: success, sponsor pays \(NOT as predicted\)/);
  assert.match(ran.out, /outcome: predicted refused, on chain success/);
  assert.match(ran.out, /payer: predicted sender, on chain sponsor/);
  assert.match(
    ran.out,
    /steps 1 and 2 \(one block, \d+\): quota change of 0x[0-9a-fA-F]{40} over the block in wei: the committed changes of these steps add up to -600000, on chain -1200000/,
  );
  // Step 1 itself was as predicted: only the whole block is off.
  const [one, two] = [json(join(pack, 'steps/01.json')), json(join(pack, 'steps/02.json'))] as [
    PackStep,
    PackStep,
  ];
  assert.ok(one.differences.every((d) => d.startsWith('steps 1 and 2 (one block')));
  assert.ok(two.differences.some((d) => d.startsWith('outcome:')));
  const verified = await cli(['verify', pack], chain.rpc);
  assert.equal(verified.code, 1, verified.out);
  assert.match(
    verified.out,
    /^The pack matches the chain\. At least one step did NOT go as predicted\./,
  );
  assert.match(verified.out, /NOT as predicted/);
  assert.match(
    readFileSync(join(pack, 'attribution.md'), 'utf8'),
    /\*\*Mismatch:\*\* outcome: predicted refused, on chain success/,
  );
});

test('constructed: two consecutive blocks are judged step by step, as before', async (t) => {
  const { chain, ran, pack, cli } = await run(t, { oneBlock: false });
  assert.equal(ran.code, 0, ran.out + ran.err);
  const [one, two] = [json(join(pack, 'steps/01.json')), json(join(pack, 'steps/02.json'))] as [
    PackStep,
    PackStep,
  ];
  assert.equal(
    BigInt(two.observed.receipt?.blockNumber ?? 0) - BigInt(one.observed.receipt?.blockNumber ?? 0),
    1n,
  );
  assert.ok(!ran.out.includes('included in one block'));
  const verified = await cli(['verify', pack], chain.rpc);
  assert.equal(verified.code, 0, verified.out);
  assert.ok(!verified.out.includes('included in one block'));
  assert.ok(!readFileSync(join(pack, 'attribution.md'), 'utf8').includes('included in one block'));
  assert.equal(
    JSON.parse((await cli(['verify', pack, '--json'], chain.rpc)).out).sameBlock,
    undefined,
  );
  // Step 2's own quota reading is its own: unchanged.
  const q = two.observed.quota as { before: string; after: string };
  assert.equal(q.before, q.after);
});

test('constructed: the node answers the second send with an error and does not list it: nothing of step 2 is on chain, and the answer is recorded', async (t) => {
  const { chain, ran, pack, cli } = await run(t, {
    oneBlock: true,
    onSend: (n, c) => {
      if (n === 3)
        c.failNext({ code: -32600, message: 'errcode: 165, errmsg: CONSTRUCTED', listed: false });
    },
  });
  assert.equal(ran.code, 1, ran.out + ran.err);
  const two = json(join(pack, 'steps/02.json')) as PackStep;
  assert.equal(two.send.accepted, false);
  assert.match(String(two.send.error), /errcode: 165/);
  assert.equal(two.observed.included, false);
  assert.equal(two.observed.outcome, 'rejected');
  assert.ok(
    (two.notes ?? []).some((n) => n.startsWith('What the error means:')),
    JSON.stringify(two.notes),
  );
  assert.match(ran.out, /Step 2, the node's answer to the send: .*errcode: 165/);
  assert.equal(json(join(pack, 'steps/01.json')).observed.outcome, 'success');
  const verified = await cli(['verify', pack], chain.rpc);
  assert.equal(verified.code, 1, verified.out);
  assert.match(
    verified.out,
    /^The pack matches the chain\. At least one step did NOT go as predicted\./,
  );
  assert.match(verified.out, /rejected, nobody pays/);
  assert.ok(!verified.out.includes('included in one block'), 'one step is on chain: no group');
});

test('constructed: the node answers the second send with an error but lists it, and it is included with the first, in one block', async (t) => {
  const { chain, ran, pack, cli } = await run(t, {
    oneBlock: true,
    onSend: (n, c) => {
      if (n === 3)
        c.failNext({ code: -32600, message: 'errcode: 165, errmsg: CONSTRUCTED', listed: true });
    },
  });
  assert.equal(ran.code, 0, ran.out + ran.err);
  const [one, two] = [json(join(pack, 'steps/01.json')), json(join(pack, 'steps/02.json'))] as [
    PackStep,
    PackStep,
  ];
  // The send was answered with an error, and that answer is what the pack says, though it is on chain.
  assert.equal(two.send.accepted, false);
  assert.match(String(two.send.error), /errcode: 165/);
  assert.equal(two.observed.included, true);
  assert.equal(one.observed.receipt?.blockNumber, two.observed.receipt?.blockNumber);
  assert.ok((two.notes ?? []).some((n) => n.startsWith('What the error means:')));
  const verified = await cli(['verify', pack], chain.rpc);
  assert.equal(verified.code, 0, verified.out);
  assert.match(verified.out, /^VERIFIED/);
  assert.ok(verified.out.includes(SAME_BLOCK));
});

/** The group of the first test, from its own pack data, then changed one thing at a time. */
test('constructed: the combined check names what does not add up: quota, balance, the order of one sender', async (t) => {
  const { pack } = await run(t, { oneBlock: true });
  const plan = json(join(pack, 'plan.json')) as Plan;
  const seen = () =>
    new Map<number, Observation>(
      [1, 2].map((i) => [i, (json(join(pack, `steps/0${i}.json`)) as PackStep).observed]),
    );
  const [group] = blockGroups(plan, seen());
  assert.deepEqual(group?.differences, []);
  assert.deepEqual(
    group?.members.map((m) => [m.index, m.position]),
    [
      [1, 0],
      [2, 1],
    ],
  );

  const quota = seen();
  (quota.get(2)?.quota as { after: string }).after = '1';
  (quota.get(1)?.quota as { after: string }).after = '1';
  assert.match(
    blockGroups(plan, quota)[0]?.differences[0] ?? '',
    /quota change of .* over the block in wei: .* add up to -600000, on chain -999999/,
  );

  const balance = seen();
  (balance.get(1)?.senderBalance as { after: string }).after = '5';
  (balance.get(2)?.senderBalance as { after: string }).after = '5';
  assert.match(
    blockGroups(plan, balance)[0]?.differences[0] ?? '',
    /balance change of .* over the block in wei: the receipts of steps 1 and 2 account for -/,
  );

  const order = seen();
  (order.get(1)?.receipt as { transactionIndex: number }).transactionIndex = 1;
  (order.get(2)?.receipt as { transactionIndex: number }).transactionIndex = 0;
  assert.match(
    blockGroups(plan, order)[0]?.differences[0] ?? '',
    /step 2 \(nonce \d+\) is in the block before step 1 \(nonce \d+\), and the nonces of one sender fix the order/,
  );

  // One step alone in a block, or steps in different blocks: no group.
  const apart = seen();
  (apart.get(2)?.receipt as { blockNumber: string }).blockNumber = '1';
  assert.deepEqual(blockGroups(plan, apart), []);
});
