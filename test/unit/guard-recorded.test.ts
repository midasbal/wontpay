// The guard on REAL chain data: the two judgements behind the proof case, recorded on 2026-12-10 by
// scripts/record-fixtures.ts (`guard-faucet-alone`, `guard-faucet-behind`). Every chain read is the
// node's own answer for the rehearsal account (0.01 PROS of allowance, nonce 33). The ledger of the
// second is CONSTRUCTED: it says one request of the same size was sent and not included, which no
// transaction ever was; the node's answers are the real ones to the question "this request, behind that".
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getAddress } from 'viem';
import {
  ATLANTIC,
  createGuard,
  emptyGuardLedger,
  memoryGuardLedger,
} from '../../src/core/index.ts';
import { loadFixture, replayRpc } from '../helpers/fixtures.ts';
import { constructedInFlight } from '../helpers/guard.ts';

async function judge(name: string) {
  const fixture = loadFixture(name);
  const spec = fixture.subject.guard as NonNullable<typeof fixture.subject.guard>;
  const from = getAddress(spec.from);
  const sponsor = getAddress(ATLANTIC.faucetSponsor);
  const state = emptyGuardLedger(ATLANTIC.chainId, sponsor, spec.now);
  const gas = BigInt(spec.gas);
  for (let i = 0; i < spec.inFlight; i += 1) {
    state.entries.push(
      constructedInFlight(
        state,
        from,
        gas,
        1_000_000_000n,
        BigInt(spec.nonce) + BigInt(i),
        spec.now,
      ),
    );
  }
  const guard = createGuard({
    rpc: replayRpc(fixture),
    sponsor,
    ledger: memoryGuardLedger(state),
    now: () => Date.parse(spec.now),
    sleep: async () => {},
  });
  return {
    decision: await guard.judge({ from, to: from, gas, maxFeePerGas: 1_000_000_000n }),
    spec,
  };
}

const PROS = 10n ** 18n;

test('recorded: a first request of 6,000,000 gas with nothing in flight is sent, at the full allowance', async () => {
  const { decision, spec } = await judge('guard-faucet-alone');
  assert.equal(decision.action, 'send');
  assert.equal(decision.inFlight, 0);
  assert.equal(decision.alone, 'success');
  assert.deepEqual(decision.numbers, {
    quota: PROS / 100n,
    reservedInFlight: 0n,
    thisReservation: (6n * PROS) / 1000n,
    available: PROS / 100n,
    after: (4n * PROS) / 1000n,
  });
  assert.equal(decision.transaction?.nonce, BigInt(spec.nonce));
  assert.equal(decision.requests, 25);
  const text = decision.text.join(' ');
  assert.match(text, /the account has 0\.01 PROS and this request would reserve 0\.006 PROS/);
  assert.match(text, /First look at this account/);
});

test('recorded: the same request behind one in flight is held: 0.01 PROS less 0.006 PROS leaves 0.004 PROS, it needs 0.006 PROS', async () => {
  const { decision } = await judge('guard-faucet-behind');
  assert.equal(decision.action, 'hold');
  assert.equal(decision.action === 'hold' && decision.reason, 'in-flight');
  assert.equal(decision.inFlight, 1);
  assert.equal(decision.alone, 'success', 'alone it would be approved');
  assert.equal(
    decision.ordered,
    'refused',
    'the ordered replay agrees: behind the first it is refused',
  );
  assert.deepEqual(decision.numbers, {
    quota: PROS / 100n,
    reservedInFlight: (6n * PROS) / 1000n,
    thisReservation: (6n * PROS) / 1000n,
    available: (4n * PROS) / 1000n,
    after: -((2n * PROS) / 1000n),
  });
  assert.equal(decision.transaction, null, 'nothing to sign');
  assert.equal(decision.requests, 36);
  const text = decision.text.join(' ');
  assert.match(
    text,
    /the request in flight may reserve up to 0\.006 PROS, which leaves 0\.004 PROS; this request needs 0\.006 PROS\. Alone it would be approved\./,
  );
  assert.match(text, /Replayed behind it the node says refused/);
  assert.match(text, /Other senders and other processes are not seen\./);
});
