// The direct willPay call is asked "does the policy approve this context", with a fixed generous
// gas. Whether the request fits in its own gas limit is read from the node's sponsored simulation.
// The recording (check-gas-zones) is chain data: ChallengeSponsor, A calls run(1), eight gas limits
// at two max fees, one block (34325416). Constructed answers are marked.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  type CallResult,
  check,
  directWillPay,
  judge,
  type Outcome,
  type Rpc,
  readCall,
} from '../../src/core/index.ts';
import { MAX_AUTHORIZATION_GAS } from '../../src/core/simulate/calls.ts';
import { loadFixture, recordedCheck, replayRpc } from '../helpers/fixtures.ts';

const WILL_PAY = '0x1e0cf379';

test('a direct willPay call gets a fixed gas, whatever the transaction asks for', async () => {
  const seen: { gas: string; balance: string }[] = [];
  // Constructed: an answer that approves, to see what was asked.
  const rpc = {
    request: async (_method: string, params: readonly unknown[]) => {
      const call = params[0] as { gas: string; from: string };
      const override = params[2] as Record<string, { balance: string }>;
      seen.push({ gas: call.gas, balance: (override[call.from] as { balance: string }).balance });
      return { result: `0x${'0'.repeat(63)}1` };
    },
  } as unknown as Rpc;
  const sender = '0xbC90048754D1De57D46b6A74dab2D39E4d68Fe37';
  for (const gasLimit of [21_000n, 34_265n, 300_001n, 30_000_000n]) {
    const got = await directWillPay(
      rpc,
      {
        context: {
          chainId: 688689n,
          sender,
          nonce: 0n,
          gasLimit,
          maxFeePerGas: 2_000_000_000n,
          maxPriorityFeePerGas: 0n,
          calls: [],
          payerData: '0x',
        },
        payer: '0xfa219F1493D5ee63cEbC266327E40F0A299D431B',
        gasPrice: 1_000_000_000n,
        senderBalance: 5n,
      },
      '0x1',
    );
    assert.equal(got, 'approved');
  }
  const fixed = `0x${MAX_AUTHORIZATION_GAS.toString(16)}`;
  const balance = `0x${(5n + MAX_AUTHORIZATION_GAS * 1_000_000_000n).toString(16)}`;
  assert.deepEqual(
    seen,
    [0, 1, 2, 3].map(() => ({ gas: fixed, balance })),
  );
});

test('the recording holds no direct willPay call asked at the transaction limit', () => {
  const fixture = loadFixture('check-gas-zones');
  const direct = fixture.exchanges.filter((e) => {
    const call = e.params[0] as { data?: string; gasPrice?: string } | undefined;
    return e.method === 'eth_call' && call?.data?.startsWith(WILL_PAY) && call.gasPrice;
  });
  assert.ok(direct.length >= 8, `${direct.length} direct calls recorded`);
  for (const e of direct) {
    assert.equal((e.params[0] as { gas: string }).gas, `0x${MAX_AUTHORIZATION_GAS.toString(16)}`);
  }
});

type Row = [gas: number, outcome: Outcome, payer: string, method: string, cause: string | null];
// What wontpay now concludes, per zone, at 2 and at 10 gwei (the same at both).
const ZONES: Row[] = [
  [21_000, 'rejected', 'nobody', 'admission', 'below-intrinsic'],
  [30_000, 'refused', 'sender', 'gas-finding', 'sponsor-check'],
  [33_956, 'refused', 'sender', 'gas-finding', 'sponsor-check'],
  // Inside the window: willPay approves, the call runs out of gas. Its own outcome, not app-revert.
  [34_265, 'call-out-of-gas', 'sponsor', 'direct-will-pay', 'call'],
  [34_266, 'success', 'sponsor', 'direct-will-pay', null],
  [35_000, 'success', 'sponsor', 'direct-will-pay', null],
  [36_866, 'success', 'sponsor', 'direct-will-pay', null],
  [300_001, 'refused', 'sender', 'direct-will-pay', 'too-high'],
];

test('every gas zone of run(1) on ChallengeSponsor reads right, at 2 and at 10 gwei', async () => {
  const { fixture, suite, options } = recordedCheck('check-gas-zones');
  const report = await check(replayRpc(fixture), suite, options);
  assert.equal(report.steps.length, ZONES.length * 2);
  report.steps.forEach((step, i) => {
    const [gas, outcome, payer, method, cause] = ZONES[i % ZONES.length] as Row;
    const where = `${gas} gas at ${i < ZONES.length ? 2 : 10} gwei`;
    assert.deepEqual(
      [step.outcome, step.payer, step.method, step.gas.finding?.cause ?? null],
      [outcome, payer, method, cause],
      where,
    );
    assert.equal(step.result, 'pass', where);
  });
});

test('35,000 gas, where the node simulates success, is not called refused (the old reading)', async () => {
  const { fixture, suite, options } = recordedCheck('check-gas-zones');
  const report = await check(replayRpc(fixture), suite, options);
  for (const index of [5, 13]) {
    const step = report.steps[index];
    assert.equal(step?.gas.limit, 35_000n);
    assert.equal(step?.outcome, 'success');
    assert.equal(step?.payer, 'sponsor');
    assert.equal(step?.gas.finding, null);
    assert.equal(step?.direct, 'approved');
    // The node's own simulation with the request's fee fields agrees.
    assert.equal(step?.forms?.maxFee.outcome, 'success');
  }
});

test('inside the window the verdict is case c: the sponsor approves, the call runs out of gas', async () => {
  const { fixture, suite, options } = recordedCheck('check-gas-zones');
  const report = await check(replayRpc(fixture), suite, options);
  for (const index of [3, 11]) {
    const step = report.steps[index];
    assert.equal(step?.gas.limit, 34_265n);
    assert.equal(step?.outcome, 'call-out-of-gas');
    assert.equal(step?.payer, 'sponsor');
    assert.equal(step?.gas.finding?.cause, 'call');
    assert.match(step?.gas.finding?.summary ?? '', /covers the sponsor's willPay but not the call/);
    // Not the sponsor-check reading, where the sender pays and willPay's writes are rolled back.
    assert.doesNotMatch(step?.detail ?? '', /sender pays|willPay runs out of gas at/);
    assert.match(
      step?.detail ?? '',
      /willPay approves, and the node answers that the call runs out of gas/,
    );
    // The quota that goes is the limit times the max fee: 34,265 x 2 gwei, or x 10 gwei.
    const fee = index === 3 ? 2n : 10n;
    assert.equal(
      typeof step?.quota === 'object' && step.quota !== null ? step.quota.change : null,
      -34_265n * fee * 1_000_000_000n,
    );
  }
});

// The answers the node gave for run(0), which reverts inside the app (rpc-sizing.jsonl, block
// 34324118): empty data when willPay runs out of gas, the app's error otherwise.
const NODE_OOG = { error: { code: -32015, message: 'The execution has run out of gas.' } };
const NODE_EMPTY_REVERT = { error: { code: 3, data: '0x', message: 'execution reverted: ' } };
const NODE_APP_REVERT = { error: { code: 3, data: '0xaf458c07', message: 'execution reverted: ' } };

test('a revert keeps what the node returned with it', () => {
  assert.deepEqual(readCall(NODE_EMPTY_REVERT), { kind: 'revert', data: '0x' });
  assert.deepEqual(readCall(NODE_APP_REVERT), { kind: 'revert', data: '0xaf458c07' });
  assert.deepEqual(readCall({ error: { code: 3, message: 'execution reverted' } }), {
    kind: 'revert',
  });
  assert.equal(readCall(NODE_OOG).kind, 'unknown');
});

const ok: CallResult = { kind: 'ok', data: '0x' };
const bare: CallResult = { kind: 'revert' };
const empty = readCall(NODE_EMPTY_REVERT);
const app = readCall(NODE_APP_REVERT);
const oog = readCall(NODE_OOG);
const rejected: CallResult = { kind: 'rejected', reason: 'no' };

// Constructed combinations, direct answer approved with ample gas, the max fee above the base fee.
type Fit = [fit: CallResult | undefined, body: CallResult, outcome: Outcome];
const FITS: Fit[] = [
  [ok, ok, 'success'],
  [oog, ok, 'call-out-of-gas'],
  // Constructed: an unknown answer that is not the node's out-of-gas one stays open.
  [{ kind: 'unknown', message: 'timeout (code -32000)' }, ok, 'undetermined'],
  [empty, ok, 'refused'],
  [bare, ok, 'refused'],
  [app, app, 'app-revert'],
  [bare, bare, 'app-revert'],
  // A willPay out of gas and an app that reverts without a reason look the same.
  [empty, empty, 'undetermined'],
  // The node's simulation cannot be used at this block: the call alone is what is left.
  [undefined, ok, 'success'],
  [undefined, bare, 'app-revert'],
  [rejected, ok, 'success'],
];

test('with the direct answer approving, the node simulation reads whether the limit fits', () => {
  FITS.forEach(([fit, body, outcome], i) => {
    const got = judge({
      sponsored: ok,
      body,
      direct: 'approved',
      directDecides: true,
      ...(fit ? { fit } : {}),
    });
    assert.equal(got.outcome, outcome, `row ${i + 1}`);
  });
  // A refusing policy is refused whatever the simulation says.
  assert.equal(
    judge({ sponsored: ok, body: ok, direct: 'refused', directDecides: true, fit: ok }).outcome,
    'refused',
  );
});

test('at the exact success boundary the quota is read from willPay, and the report says how', async () => {
  const { fixture, suite, options } = recordedCheck('check-gas-zones');
  const report = await check(replayRpc(fixture), suite, options);
  // The driver spends a few gas of its own and sees the call fail at 34,266, where the node succeeds.
  for (const [index, fee] of [
    [4, 2n],
    [12, 10n],
  ] as const) {
    const step = report.steps[index];
    assert.equal(step?.gas.limit, 34_266n);
    assert.deepEqual([step?.outcome, step?.payer], ['success', 'sponsor']);
    assert.equal(
      typeof step?.quota === 'object' && step.quota !== null ? step.quota.change : null,
      -34_266n * fee * 1_000_000_000n,
    );
    assert.ok(step?.caveats.some((c) => c.startsWith('The sequence driver spends a few gas')));
  }
  // Said of nothing else: 35,000 gas has room, and the driver agrees with the node there.
  assert.ok(
    !report.steps[5]?.caveats.some((c) => c.startsWith('The sequence driver spends a few gas')),
  );
});
