// The gas limit guard. Chain answers are recorded (check-faucet-gas on the live FaucetSponsor,
// check-ref-gas on the reference policy overlaid on the same funded address); where no recording
// can reach a path, the test says the answers are constructed.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Hex } from 'viem';
import {
  type CheckReport,
  check,
  createRpc,
  intrinsicGas,
  type PreflightRequest,
  preflight,
  type RpcResponse,
} from '../../src/core/index.ts';
import { diagnoseGas, ESTIMATE_CEILINGS, FALLBACK_GAS } from '../../src/core/simulate/gas.ts';
import { loadPolicy } from '../../src/node/policy.ts';
import { loadFixture, loadSuite, recordedCheck, replayRpc, root } from '../helpers/fixtures.ts';
import { workspace } from '../helpers/run.ts';

const faucet = () => recordedCheck('check-faucet-gas');

async function reference(tamper?: Parameters<typeof replayRpc>[1]): Promise<CheckReport> {
  const fixture = loadFixture('check-ref-gas');
  const suite = loadSuite(fixture.subject.scenario as string);
  const policy = loadPolicy(
    suite.policy as NonNullable<typeof suite.policy>,
    join(root, suite.source),
  );
  return check(replayRpc(fixture, tamper), suite, { policy });
}

const data = (bytes: number, byte: string) => `0x${byte.repeat(bytes)}` as Hex;

test('the intrinsic cost matches where the node stops answering "out of gas"', () => {
  // The first six rows are limits where the node's answer changed, read on 2026-12-10: one gas
  // below, "out of gas"; at the value, not. The last is computed by the same rule: the node refused
  // 21,500 there.
  const observed: [string, Hex, Hex, bigint][] = [
    ['nothing', '0x', '0x', 21_000n],
    ['100 nonzero bytes of data: the floor of 10 gas a token', data(100, '01'), '0x', 25_000n],
    ['100 zero bytes of data: the floor again', data(100, '00'), '0x', 22_000n],
    ['2 nonzero bytes of payerData: the usual rate, no floor', '0x', data(2, '01'), 21_032n],
    ['100 nonzero bytes of payerData: no floor', '0x', data(100, '01'), 22_600n],
    [
      '100 bytes of data and 10 of payerData: the larger, not the sum',
      data(100, '01'),
      data(10, '01'),
      25_000n,
    ],
    [
      'getEthBalance(address)',
      '0x4d2301cc000000000000000000000000000000000000000000000000000000000000dead',
      '0x',
      21_540n,
    ],
  ];
  for (const [what, d, p, want] of observed) assert.equal(intrinsicGas(d, p).required, want, what);
  // The usual rates alone would let 21,500 through.
  assert.equal(intrinsicGas(observed[6]?.[1] as Hex, '0x').standard, 21_216n);
});

test('case a: below the intrinsic cost it cannot be sent, nobody is charged, and a limit is named', async () => {
  const { fixture, suite, options } = faucet();
  const [step] = (await check(replayRpc(fixture), suite, options)).steps;
  assert.deepEqual([step?.outcome, step?.payer], ['rejected', 'nobody']);
  assert.equal(
    step?.admission.find((c) => c.name === 'gas covers the intrinsic cost')?.status,
    'fail',
  );
  assert.deepEqual(
    [step?.gas.finding?.cause, step?.gas.finding?.intrinsic, step?.gas.finding?.suggestedGas],
    ['below-intrinsic', 21_540n, 83_979n],
  );
  const text = step?.gas.finding?.summary ?? '';
  assert.match(text, /below 21,540, what this request costs before anything runs/);
  assert.match(text, /invalid, so it cannot be included and nobody is charged/);
  // What was not observed is not claimed.
  assert.match(text, /how the node answers a real send was not observed/);
  assert.match(
    text,
    /Asked again at 83,979, the node says the sponsor approves and the call succeeds/,
  );
});

test('case b: enough for the transaction, not for willPay: refused, the sender pays, and it works higher', async () => {
  const { fixture, suite, options } = faucet();
  const step = (await check(replayRpc(fixture), suite, options)).steps[1];
  assert.deepEqual([step?.outcome, step?.payer], ['refused', 'sender']);
  assert.deepEqual(
    [step?.gas.finding?.cause, step?.gas.finding?.suggestedGas],
    ['sponsor-check', 83_979n],
  );
  const text = step?.gas.finding?.summary ?? '';
  assert.match(text, /covers the transaction itself \(21,540\) but not the sponsor's willPay/);
  assert.match(
    text,
    /the request is refused and the sender pays, although the sponsor approves at a higher limit/,
  );
});

test('case c: enough for willPay, not for the call: the sponsor is charged and the quota used', async () => {
  const { fixture, suite, options } = faucet();
  const step = (await check(replayRpc(fixture), suite, options)).steps[2];
  // Not claimed as an app-revert: the node's answer is "out of gas", so the outcome stays open.
  assert.deepEqual([step?.outcome, step?.payer], ['undetermined', 'undetermined']);
  assert.deepEqual([step?.gas.finding?.cause, step?.gas.finding?.suggestedGas], ['call', 131_205n]);
  const text = step?.gas.finding?.summary ?? '';
  assert.match(text, /covers the sponsor's willPay but not the call/);
  assert.match(text, /answers "out of gas" here, and a revert when willPay itself fails/);
  assert.match(text, /the transaction is included, the sponsor is charged and the quota is used/);
});

test('case d: far above what is needed, the quota set aside is shown with its numbers', async () => {
  const { fixture, suite, options } = faucet();
  const report = await check(replayRpc(fixture), suite, options);
  // A high limit that is approved: the quota falls by the limit, not by the gas the call needs.
  const high = report.steps[4];
  assert.equal(high?.outcome, 'success');
  assert.equal(high?.gas.finding, null);
  const note = high?.caveats.find((c) => c.includes('more than twice')) ?? '';
  assert.match(note, /gas limit 5,000,000 is more than twice the node's estimate of 75,542/);
  assert.match(note, /0\.005 PROS here against 0\.000075542 PROS at the estimate/);
  assert.match(note, /not given back/);
  // A request that gives no reason to warn gets no warning.
  assert.ok(!report.steps[3]?.caveats.some((c) => c.includes('more than twice')));
  // A limit the sponsor refuses and approves lower: said with both quotas.
  const refused = report.steps[5];
  assert.deepEqual([refused?.outcome, refused?.gas.finding?.cause], ['refused', 'too-high']);
  assert.match(
    refused?.gas.finding?.summary ?? '',
    /refuses the gas limit 15,000,000 and approves 83,096\..*0\.015 PROS at 15,000,000 and 0\.000083096 PROS at 83,096/,
  );
});

test('a success needs no second question', async () => {
  const { fixture, suite, options } = faucet();
  const step = (await check(replayRpc(fixture), suite, options)).steps[3];
  assert.deepEqual([step?.outcome, step?.gas.finding], ['success', null]);
});

test('the note about the node estimate no longer waits for a success', async () => {
  const { fixture, suite, options } = faucet();
  // Constructed: the node says "no" at the limit asked again, so gas is not shown to be the cause.
  const tamper = (method: string, params: readonly unknown[]): RpcResponse | undefined => {
    const call = params[0] as { gas?: string; payer?: string };
    return method === 'eth_call' && call.payer && call.gas === '0x1480b'
      ? { error: { code: 3, message: 'execution reverted' } }
      : undefined;
  };
  const step = (await check(replayRpc(fixture, tamper), suite, options)).steps[1];
  // willPay approves when asked directly with ample gas, the call alone succeeds, the node's
  // simulation reverts, and asking again at a higher limit did not show gas to be the cause: the
  // verdict is not guessed.
  assert.equal(step?.outcome, 'undetermined');
  assert.match(step?.detail ?? '', /too little gas\?/);
  assert.equal(step?.gas.finding, null);
  assert.ok(
    step?.caveats.includes("The gas limit is below the node's sponsored estimate of 76345."),
    step?.caveats.join('\n'),
  );
});

test('preflight returns the cause and a limit that works as data', async () => {
  const { fixture, suite } = faucet();
  const step = suite.steps[1] as (typeof suite.steps)[number];
  const request: PreflightRequest = {
    from: suite.accounts.user as `0x${string}`,
    to: step.to,
    payer: suite.sponsor.address,
    data: step.data,
    gas: step.gas,
  };
  const got = await preflight(replayRpc(fixture), request, { detectQuota: false });
  assert.equal(got.outcome, 'refused');
  assert.deepEqual(
    [got.gasFinding?.cause, got.gasFinding?.suggestedGas, got.gasFinding?.limit],
    ['sponsor-check', 83_979n, 30_000n],
  );
  assert.equal(got.gasEstimate, 76_345n);
  // The text is among the notes too, for a caller that prints them.
  assert.ok(got.caveats.includes(got.gasFinding?.summary as string));
  // A request that is fine says nothing of gas.
  const fine = suite.steps[3] as (typeof suite.steps)[number];
  const ok = await preflight(
    replayRpc(fixture),
    { ...request, data: fine.data, gas: fine.gas },
    { detectQuota: false },
  );
  assert.deepEqual([ok.outcome, ok.gasFinding], ['success', null]);
});

test('on the reference policy overlay, gas is checked before storage is blamed', async () => {
  const [short, enough, revert, cap] = (await reference()).steps;
  assert.deepEqual([short?.outcome, short?.gas.finding?.cause], ['refused', 'sponsor-check']);
  const all = short?.caveats.join('\n') ?? '';
  assert.match(all, /The setup run approved: it asks willPay inside one call and needs less gas/);
  assert.doesNotMatch(all, /storage the tool cannot discover/);
  assert.equal(enough?.outcome, 'success');
  assert.deepEqual([revert?.outcome, cap?.gas.finding?.cause], ['app-revert', 'too-high']);
});

test('app-revert is said in one sentence, and why both node forms read undetermined', async () => {
  const revert = (await reference()).steps[2];
  assert.equal(revert?.outcome, 'app-revert');
  assert.deepEqual(
    [revert?.forms?.maxFee.outcome, revert?.forms?.gasPrice.outcome],
    ['undetermined', 'undetermined'],
  );
  const caveats = revert?.caveats ?? [];
  assert.ok(
    caveats.includes(
      "app-revert: the sponsor approves, the call reverts, the transaction is included, the sponsor is charged and the quota is used anyway, because willPay's writes are kept when the call fails.",
    ),
  );
  assert.ok(
    caveats.some((c) =>
      c.startsWith(
        "Both node forms read undetermined because the node's sponsored simulation cannot tell an app revert from a refusal",
      ),
    ),
  );
  // Said of nothing else.
  const others = (await reference()).steps.filter((_, i) => i !== 2);
  assert.ok(!others.some((s) => s.caveats.some((c) => c.startsWith('app-revert:'))));
});

test('the report shows the finding under the verdict, and the new words', async (t) => {
  const { cli } = workspace(t);
  const fixture = loadFixture('check-faucet-gas');
  const got = await cli(
    ['check', join(root, 'scenarios', 'faucet-gas-limits.yaml')],
    replayRpc(fixture),
  );
  assert.equal(got.code, 0, got.out + got.err);
  assert.match(
    got.out,
    /\n {3}verdict: willPay runs out of gas at 30,000 gas: .*\n {3}The gas limit 30,000 covers/,
  );
  assert.doesNotMatch(got.out, /note: The gas limit 30,000 covers/);
  for (const word of ['app-revert:', 'intrinsic cost:', 'asked again:']) {
    assert.ok(got.out.includes(`  - ${word}`), word);
  }
});

// Constructed: a node that answers only what each case needs, to reach paths no recording does.
function node(answers: { estimate?: bigint; callAt?: Record<string, 'ok' | 'revert'> }) {
  const asked: string[] = [];
  const rpc = createRpc({
    transport: {
      host: 'constructed.invalid',
      async send(method, params) {
        const { gas } = params[0] as { gas?: string };
        asked.push(`${method} ${gas}`);
        if (method === 'eth_estimateGas') {
          return answers.estimate === undefined
            ? { error: { code: 3, message: 'execution reverted' } }
            : { result: `0x${answers.estimate.toString(16)}` };
        }
        return answers.callAt?.[gas as string] === 'ok'
          ? { result: '0x' }
          : { error: { code: 3, message: 'execution reverted' } };
      },
    },
  });
  return { rpc, asked };
}

const input = (gas: bigint, over: Partial<Parameters<typeof diagnoseGas>[1]> = {}) => ({
  request: {
    from: '0x000000000000000000000000000000000000dEaD' as const,
    to: '0x000000000000000000000000000000000000dEaD' as const,
    data: '0x' as const,
    value: 0n,
    gas,
    payer: '0x0873E89858D3B08da1B7Bd63a8846a12FfdB1356' as const,
    payerData: '0x' as const,
  },
  context: {
    chainId: 688689n,
    sender: '0x000000000000000000000000000000000000dEaD' as const,
    nonce: 0n,
    gasLimit: gas,
    maxFeePerGas: 1_000_000_000n,
    maxPriorityFeePerGas: 0n,
    calls: [],
    payerData: '0x' as const,
  },
  payer: '0x0873E89858D3B08da1B7Bd63a8846a12FfdB1356' as const,
  effectivePrice: 1_000_000_000n,
  maxFeePerGas: 1_000_000_000n,
  senderBalance: 0n,
  at: '0x1' as const,
  intrinsic: intrinsicGas('0x', '0x'),
  sponsored: { kind: 'revert' as const },
  body: { kind: 'ok' as const, data: '0x' as const },
  direct: 'unknown' as const,
  directDecides: false,
  ...over,
});

test('when the node gives no estimate, a documented limit is asked instead', async () => {
  const { rpc, asked } = node({ callAt: { [`0x${FALLBACK_GAS.toString(16)}`]: 'ok' } });
  const got = await diagnoseGas(rpc, input(30_000n));
  assert.deepEqual(
    [got.finding?.cause, got.finding?.suggestedGas],
    ['sponsor-check', FALLBACK_GAS],
  );
  assert.equal(got.estimate, null);
  // Both ceilings were tried for an estimate first, then the fallback once.
  assert.equal(
    asked.filter((a) => a.startsWith('eth_estimateGas')).length,
    ESTIMATE_CEILINGS.length,
  );
});

test('a refusal at full gas costs one question, and a call that reverts none', async () => {
  const refused = node({});
  const one = await diagnoseGas(refused.rpc, input(120_000n, { direct: 'refused' }));
  assert.equal(one.finding, null);
  assert.equal(refused.asked.length, 1);

  const reverts = node({});
  const none = await diagnoseGas(reverts.rpc, input(30_000n, { body: { kind: 'revert' } }));
  assert.equal(none.finding, null);
  assert.equal(reverts.asked.length, 0);
});

test('the limit asked again is the estimate with a margin of one tenth', async () => {
  const { rpc } = node({ estimate: 50_000n, callAt: { '0xd6d8': 'ok' } });
  const got = await diagnoseGas(rpc, input(30_000n));
  assert.equal(got.finding?.suggestedGas, 55_000n);
  assert.equal(got.askedAt, 55_000n);
});
