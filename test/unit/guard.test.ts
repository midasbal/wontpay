// The guard against a CONSTRUCTED chain that can hold sends in a pool (test/helpers/chain.ts, option
// `queue`). Everything here marked "constructed" is arithmetic and bookkeeping on invented state,
// not chain data: it shows what the code does, not what Pharos does.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sign } from 'viem/accounts';
import {
  createGuard,
  type Guard,
  type GuardEntry,
  type GuardLedger,
  type GuardLedgerState,
  type GuardRequest,
  memoryGuardLedger,
  type Signer,
  type SponsoredTx,
  signSponsoredTx,
} from '../../src/core/index.ts';
import { constructedChain, SPONSOR } from '../helpers/chain.ts';
import { FUNDED, KEYS, USER } from '../helpers/run.ts';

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
const signIt = (tx: SponsoredTx) => signSponsoredTx(tx, signer);

/** The constructed sponsor reserves gas x 10 wei: 60,000 gas is 600,000 wei of a 1,000,000 quota. */
const request = (gas: bigint): GuardRequest => ({ from: USER, to: USER, gas });
const T0 = Date.parse('2026-12-10T12:00:00Z');

function setup(
  options: Parameters<typeof constructedChain>[1] = {},
  ledger?: GuardLedger,
  guarding: Partial<Parameters<typeof createGuard>[0]> = {},
) {
  const chain = constructedChain(FUNDED, { queue: true, ...options });
  const store = ledger ?? memoryGuardLedger();
  const clock = { now: T0 };
  const guard = createGuard({
    rpc: chain.rpc,
    sponsor: SPONSOR,
    ledger: store,
    now: () => clock.now,
    sleep: async () => {},
    ...guarding,
  });
  return { chain, store, clock, guard };
}

const said = (d: { text: string[] }) => d.text.join(' ');

test('constructed: two requests, quota for one: send, hold, then refuse once the first is included', async () => {
  const { chain, guard } = setup();
  const first = await guard.submit(request(60_000n), { sign: signIt });
  assert.equal(first.decision.action, 'send');
  assert.equal(first.decision.inFlight, 0);
  assert.equal(first.entry?.state, 'sent');
  assert.deepEqual(chain.pool(), [first.entry?.hash]);

  const second = await guard.judge(request(60_000n));
  assert.equal(second.action, 'hold');
  assert.equal(second.action === 'hold' && second.reason, 'in-flight');
  assert.equal(second.inFlight, 1);
  assert.deepEqual(second.numbers, {
    quota: 1_000_000n,
    reservedInFlight: 600_000n,
    thisReservation: 600_000n,
    available: 400_000n,
    after: -200_000n,
  });
  assert.equal(second.alone, 'success');
  assert.equal(second.transaction, null);
  assert.match(said(second), /^Hold\. In flight: 1, assuming the worst order/);
  assert.match(
    said(second),
    /may reserve up to 0\.0000000000006 PROS, which leaves 0\.0000000000004 PROS/,
  );
  assert.match(said(second), /Alone it would be approved/);
  assert.match(said(second), /Other senders and other processes are not seen\./);
  assert.equal(chain.sent.length, 1, 'nothing was sent for the held request');

  await chain.include();
  const third = await guard.judge(request(60_000n));
  assert.equal(third.action, 'refuse');
  assert.equal(third.action === 'refuse' && third.reason, 'refused-alone');
  assert.equal(third.inFlight, 0);
  assert.equal(third.numbers.quota, 400_000n);
  assert.match(said(third), /^Refuse\. In flight: 0, assuming the worst order/);
  assert.match(said(third), /The sponsor would refuse it and the sender would pay/);
});

test('constructed: a send says it is a prediction and not a guarantee, with the block', async () => {
  const { guard } = setup();
  const decision = await guard.judge(request(60_000n));
  assert.equal(decision.action, 'send');
  assert.match(said(decision), /^Send\. In flight: 0, assuming the worst order/);
  assert.match(said(decision), /Predicted approved at block 1\d\d:/);
  assert.match(said(decision), /A prediction at one block, not a guarantee\./);
  assert.equal(decision.transaction?.nonce, 0n);
});

test('constructed: the worst order subtracts the sum of the bounds of everything in flight', async () => {
  const { guard, chain } = setup();
  // 100,000 gas is 1,000,000 wei at the constructed price; the quota is raised to three of them.
  chain.setQuota(USER, 3_000_000n);
  const reserved: (bigint | null)[] = [];
  for (let i = 0; i < 3; i += 1) {
    const sent = await guard.submit(request(100_000n), { sign: signIt });
    assert.equal(sent.decision.action, 'send', `request ${i + 1}`);
    reserved.push(sent.decision.numbers.reservedInFlight);
  }
  assert.deepEqual(reserved, [0n, 1_000_000n, 2_000_000n]);
  const fourth = await guard.judge(request(100_000n));
  assert.equal(fourth.action, 'hold');
  assert.equal(fourth.inFlight, 3);
  assert.equal(fourth.numbers.reservedInFlight, 3_000_000n);
  assert.equal(fourth.numbers.available, 0n);
  assert.equal(chain.pool().length, 3);
});

test('constructed: a hold becomes a send when the request in flight is refused on chain', async () => {
  const { guard, chain } = setup();
  chain.setQuota(USER, 1_200_000n);
  const big = await guard.submit(request(100_000n), { sign: signIt });
  assert.equal(big.decision.action, 'send');
  const small = await guard.judge(request(50_000n));
  assert.equal(small.action, 'hold', 'behind 1,000,000 wei in flight, 200,000 are left');
  // Another sender takes the quota before the first request is included: it is refused on chain.
  chain.setQuota(USER, 700_000n);
  await chain.include();
  const again = await guard.judge(request(50_000n));
  assert.equal(again.action, 'send', 'the refused request reserved nothing');
  assert.equal(again.inFlight, 0);
  const state = guard.state();
  assert.equal(state.entries[0]?.state, 'included');
  assert.equal(state.entries[0]?.included?.status, 0);
});

test('constructed: a send error that the node still lists holds the nonce, and a late inclusion is reported', async () => {
  const { guard, chain, clock } = setup();
  chain.failNext({
    code: -32600,
    message: 'errcode: 165, errmsg: GAS_PRICE_ABOVE_CAP',
    listed: true,
  });
  const sent = await guard.submit(request(60_000n), { sign: signIt });
  assert.equal(sent.entry?.state, 'send-error');
  assert.equal(sent.entry?.send?.listed, true);
  assert.equal(sent.story?.nonceMayBeHeld, true);

  const next = await guard.judge(request(21_000n));
  assert.equal(next.action, 'hold');
  assert.equal(next.action === 'hold' && next.reason, 'nonce-held');
  assert.match(said(next), /nonce 0\) failed to send/);
  assert.match(said(next), /the node still lists it as pending/);
  assert.match(said(next), /does not cancel it/);
  assert.equal(next.inFlight, 1);

  clock.now += 60_000;
  await chain.include();
  const settled = await guard.settle();
  assert.match(
    settled.changes.join('\n'),
    /the node had answered the send with an error, and the transaction was included anyway/,
  );
  assert.equal(guard.state().entries[0]?.state, 'included');
});

test('constructed: a send error the node does not list is quarantined, then the nonce is reused and the old entry closes', async () => {
  const { guard, chain, clock } = setup();
  chain.failNext({
    code: -32600,
    message: 'errcode: 165, errmsg: GAS_PRICE_ABOVE_CAP',
    listed: false,
  });
  const sent = await guard.submit(request(60_000n), { sign: signIt });
  assert.equal(sent.entry?.state, 'send-error');
  assert.equal(sent.entry?.send?.listed, false);

  const during = await guard.judge(request(60_000n));
  assert.equal(during.action, 'hold');
  assert.equal(during.action === 'hold' && during.reason, 'nonce-held');
  assert.match(said(during), /does not list it, but it may still be included/);

  clock.now += 601_000;
  const after = await guard.settle();
  assert.equal(guard.state().entries[0]?.state, 'dropped');
  assert.match(after.changes.join('\n'), /closed as dropped/);

  // The nonce is free again and is used again: the guard never counts the pending count.
  const reused = await guard.submit(request(60_000n), { sign: signIt });
  assert.equal(reused.decision.action, 'send');
  assert.equal(reused.entry?.nonce, '0');
  await chain.include();
  await guard.settle();
  assert.equal(guard.state().entries[1]?.state, 'included');
});

/** A ledger that stops the process (throws) around the save of one state, as a crash would. */
function crashing(
  store: GuardLedger,
  when: (state: GuardLedgerState) => boolean,
  before = false,
): GuardLedger {
  return {
    load: () => store.load(),
    save(state) {
      if (before && when(state)) throw new Error('constructed crash');
      store.save(state);
      if (!before && when(state)) throw new Error('constructed crash');
    },
  };
}
const has = (state: GuardLedgerState, name: GuardEntry['state']) =>
  state.entries.some((e) => e.state === name);

test('constructed: a crash after the intent leaves nothing signed, and recover closes it as never sent', async () => {
  const store = memoryGuardLedger();
  const first = setup(
    {},
    crashing(store, (s) => has(s, 'intent')),
  );
  await assert.rejects(first.guard.submit(request(60_000n), { sign: signIt }), /constructed crash/);
  assert.equal(first.chain.sent.length, 0);
  assert.equal(store.load()?.entries[0]?.state, 'intent');

  const restarted = setup({}, store);
  const report = await restarted.guard.recover();
  assert.equal(store.load()?.entries[0]?.state, 'not-sent');
  assert.match(report.changes.join('\n'), /it was never signed, so nothing reached the node/);
  // Nothing is left in flight, so the same request is judged as new.
  assert.equal((await restarted.guard.judge(request(60_000n))).inFlight, 0);
});

test('constructed: a crash between signed and sent keeps the bytes; recover says so and sends them again only when asked', async () => {
  const store = memoryGuardLedger();
  const first = setup(
    {},
    crashing(store, (s) => has(s, 'signed')),
  );
  await assert.rejects(first.guard.submit(request(60_000n), { sign: signIt }), /constructed crash/);
  assert.equal(first.chain.sent.length, 0, 'the crash came before the send');
  const entry = store.load()?.entries[0];
  assert.equal(entry?.state, 'signed');
  assert.match(entry?.raw ?? '', /^0x53/);

  const restarted = setup({}, store);
  const looked = await restarted.guard.recover();
  assert.equal(store.load()?.entries[0]?.state, 'signed-unknown');
  assert.equal(looked.unknown.length, 1);
  assert.equal(restarted.chain.sent.length, 0, 'recover alone sends nothing');
  // It still counts as in flight: a second request is held behind it, not sent on top of it.
  const meanwhile = await restarted.guard.judge(request(60_000n));
  assert.equal(meanwhile.action, 'hold');
  assert.equal(meanwhile.inFlight, 1);

  const sent = await restarted.guard.recover({ rebroadcast: true });
  assert.equal(sent.rebroadcast.length, 1);
  assert.equal(restarted.chain.sent.length, 1);
  assert.equal(restarted.chain.sent[0], entry?.raw, 'the stored bytes, never new ones');
  assert.equal(store.load()?.entries[0]?.state, 'sent');
});

test('constructed: a crash after the send but before it was recorded is found again by its hash', async () => {
  const store = memoryGuardLedger();
  const first = setup(
    {},
    crashing(store, (s) => has(s, 'sent'), true),
  );
  await assert.rejects(first.guard.submit(request(60_000n), { sign: signIt }), /constructed crash/);
  assert.equal(first.chain.sent.length, 1, 'the node has it');
  assert.equal(store.load()?.entries[0]?.state, 'signed', 'the disk does not know it was sent');

  const restarted = setup({}, store);
  // A second chain object has an empty pool, so give it the same transaction: the node lists it.
  const raw = store.load()?.entries[0]?.raw as `0x${string}`;
  await restarted.chain.rpc.request('eth_sendRawTransaction', [raw]);
  await restarted.guard.recover();
  assert.equal(store.load()?.entries[0]?.state, 'sent');
  assert.match(
    JSON.stringify(store.load()?.entries[0]?.events),
    /the node lists it: the send reached the node/,
  );
});

test('constructed: transactions pending that the guard did not send are a hold, and say so', async () => {
  const { guard, chain } = setup();
  chain.strangers(USER, 2);
  const held = await guard.judge(request(60_000n));
  assert.equal(held.action, 'hold');
  assert.equal(held.action === 'hold' && held.reason, 'unknown-in-flight');
  assert.match(said(held), /In flight: unknown, assuming the worst order/);
  assert.match(
    said(held),
    /2 transaction\(s\) pending that this guard did not send \(latest 0, pending 2, ledger expects 0\)/,
  );
  assert.match(said(held), /one guard per account/);
});

test('constructed: the first look at an account is said, and a transaction included that the guard did not send is reported', async () => {
  const { guard, chain } = setup();
  const first = await guard.judge(request(60_000n));
  assert.match(first.notSeen.join(' '), /First look at this account/);
  const second = await guard.judge(request(60_000n));
  assert.doesNotMatch(second.notSeen.join(' '), /First look/);

  // Someone else sends the same account's request, outside this guard, and it is included.
  const transaction = second.transaction as SponsoredTx;
  const { raw } = await signSponsoredTx(transaction, signer);
  await chain.rpc.request('eth_sendRawTransaction', [raw]);
  await chain.include();
  const third = await guard.judge(request(21_000n));
  assert.match(
    third.notSeen.join(' '),
    /1 transaction\(s\) of this account were included since this ledger last saw it that this guard did not send/,
  );
  assert.equal(third.transaction?.nonce, 1n);
});

test('constructed: a lost ledger starts with a first look and forgets what was in flight', async () => {
  const { guard, chain } = setup();
  await guard.submit(request(60_000n), { sign: signIt });
  const lost = createGuard({
    rpc: chain.rpc,
    sponsor: SPONSOR,
    ledger: memoryGuardLedger(),
    now: () => T0,
  });
  const decision = await lost.judge(request(60_000n));
  assert.match(decision.notSeen.join(' '), /First look at this account/);
  // The pending transaction is visible only as a count, which is why the first look says so.
  assert.equal(decision.action, 'hold');
  assert.equal(decision.action === 'hold' && decision.reason, 'unknown-in-flight');
});

test('constructed: a ledger of another chain or sponsor is refused with its name', async () => {
  const { store, guard } = setup();
  await guard.judge(request(60_000n));
  const saved = store.load() as GuardLedgerState;
  for (const [changed, message] of [
    [{ ...saved, chainId: '1672' }, /is for chain 1672, not chain 688689/],
    [
      { ...saved, sponsor: '0x3333333333333333333333333333333333333333' as const },
      /is for the sponsor 0x3333/,
    ],
    [
      { ...saved, kind: 'wontpay-ledger' } as unknown as GuardLedgerState,
      /not a wontpay guard ledger/,
    ],
    [{ ...saved, entries: 'none' } as unknown as GuardLedgerState, /damaged/],
  ] as const) {
    const other = setup({}, memoryGuardLedger(changed));
    await assert.rejects(other.guard.judge(request(60_000n)), message);
  }
});

test('constructed: a request counts what it asked, by parts, and the sum is what the endpoint saw', async () => {
  const chain = constructedChain(FUNDED, { queue: true });
  let asked = 0;
  const counting = {
    host: chain.rpc.host,
    request: (method: string, params: readonly unknown[]) => {
      asked += 1;
      return chain.rpc.request(method, params);
    },
    result: (method: string, params: readonly unknown[]) => {
      asked += 1;
      return chain.rpc.result(method, params);
    },
  };
  const guard = createGuard({
    rpc: counting,
    sponsor: SPONSOR,
    ledger: memoryGuardLedger(),
    now: () => T0,
  });
  const alone = await guard.judge(request(60_000n));
  assert.equal(alone.requests, asked);
  const before = asked;
  const sent = await guard.submit(request(60_000n), { sign: signIt });
  assert.equal(sent.requests, asked - before);
  const mid = asked;
  const behind = await guard.judge(request(60_000n));
  assert.equal(behind.requests, asked - mid);
  assert.ok(behind.requests > alone.requests, 'the replay behind a request in flight reads more');
});

test('constructed: waitFor holds, settles and judges again, and stops at its timeout', async () => {
  const clock = { now: T0 };
  const holds: number[] = [];
  const first = setup({}, undefined, {
    sleep: async (ms: number) => {
      clock.now += ms;
    },
    now: () => clock.now,
  });
  await first.guard.submit(request(60_000n), { sign: signIt });
  const never = await first.guard.waitFor(request(60_000n), {
    sign: signIt,
    timeoutMs: 10_000,
    pollMs: 4_000,
    onHold: () => holds.push(1),
  });
  assert.equal(never.timedOut, true);
  assert.equal(never.decision.action, 'hold');
  assert.ok(holds.length >= 3);
  assert.equal(first.chain.sent.length, 1, 'nothing was sent while it waited');

  const second = setup({}, undefined, {
    sleep: async () => {
      await second.chain.include();
    },
  });
  await second.guard.submit(request(60_000n), { sign: signIt });
  const later = await second.guard.waitFor(request(60_000n), { sign: signIt, timeoutMs: 60_000 });
  assert.equal(later.timedOut, false);
  assert.equal(
    later.decision.action,
    'refuse',
    'once the first is included the sponsor would refuse it',
  );
});

/** What every answer must carry. */
function rules(d: { text: string[]; action: string }) {
  const text = d.text.join(' ');
  assert.match(text, /In flight: (\d+|unknown)/);
  assert.match(text, /assuming the worst order/);
  assert.match(text, /Other senders and other processes are not seen\./);
  assert.doesNotMatch(text, /\bsafe\b|\bsafely\b/i);
  assert.doesNotMatch(text, /\bok\b/i);
  assert.ok(
    !text.includes(String.fromCharCode(0x2014)) && !text.includes(String.fromCharCode(0x2013)),
  );
  if (d.action === 'send') {
    assert.match(text, /Predicted approved/);
    assert.match(text, /not a guarantee/);
  }
}

test('constructed: every kind of answer carries the fixed sentences and none of the forbidden words', async () => {
  const kinds = new Set<string>();
  const check = (d: Awaited<ReturnType<Guard['judge']>>) => {
    rules(d);
    kinds.add(d.action === 'send' ? 'send' : `${d.action}:${d.reason}`);
  };
  const a = setup({}, undefined, { maxInFlight: 2 });
  a.chain.setQuota(USER, 10_000_000n);
  check(await a.guard.judge(request(60_000n)));
  await a.guard.submit(request(60_000n), { sign: signIt });
  await a.guard.submit(request(60_000n), { sign: signIt });
  check(await a.guard.judge(request(60_000n)));
  const b = setup();
  await b.guard.submit(request(60_000n), { sign: signIt });
  check(await b.guard.judge(request(60_000n)));
  await b.chain.include();
  check(await b.guard.judge(request(60_000n)));
  const c = setup();
  c.chain.strangers(USER, 1);
  check(await c.guard.judge(request(60_000n)));
  const d = setup();
  d.chain.failNext({ code: -32600, message: 'errcode: 165, errmsg: X', listed: true });
  await d.guard.submit(request(60_000n), { sign: signIt });
  check(await d.guard.judge(request(60_000n)));
  assert.deepEqual([...kinds].sort(), [
    'hold:in-flight',
    'hold:nonce-held',
    'hold:too-many',
    'hold:unknown-in-flight',
    'refuse:refused-alone',
    'send',
  ]);
});
