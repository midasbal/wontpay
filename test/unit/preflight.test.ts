// `preflight` on recorded chain data. It asks a subset of what the recorded `check` of
// scenarios/faucet-sponsor.yaml asked, so no recording of its own is needed.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Address } from 'viem';
import { check, type PreflightRequest, preflight } from '../../src/core/index.ts';
import { recordedCheck, replayRpc } from '../helpers/fixtures.ts';

const { fixture, suite, options } = recordedCheck('check-faucet');
const stepRequest = (i: number): PreflightRequest => {
  const step = suite.steps[i] as (typeof suite.steps)[number];
  const from = suite.accounts[step.from] as Address;
  return {
    from,
    to: step.to,
    payer: suite.sponsor.address,
    gas: step.gas,
    maxPriorityFeePerGas:
      step.maxPriorityFeePerGas === 'base' || step.maxPriorityFeePerGas === 'gasPrice'
        ? 1_000_000_000n
        : step.maxPriorityFeePerGas,
  };
};

test('preflight answers each request as check answers the same step', async () => {
  const report = await check(replayRpc(fixture), suite, options);
  for (const i of [0, 1, 3]) {
    const got = await preflight(replayRpc(fixture), stepRequest(i), {
      ...options,
      detectQuota: false,
    });
    const step = report.steps[i] as (typeof report.steps)[number];
    assert.deepEqual(
      [got.outcome, got.payer, got.method, got.feeFormsDisagree, got.reservation],
      [step.outcome, step.payer, step.method, step.feeFormsDisagree, step.gas.reservation],
      step.name,
    );
    assert.deepEqual(got.admission, step.admission);
    assert.equal(got.gasEstimate, step.gas.estimate);
  }
});

test('an approved request comes back ready to sign, with what is not known', async () => {
  const got = await preflight(replayRpc(fixture), stepRequest(0), {
    ...options,
    detectQuota: false,
  });
  assert.deepEqual([got.outcome, got.payer], ['success', 'sponsor']);
  assert.ok(got.gasEstimate !== null && got.gasEstimate <= got.transaction.gas);
  assert.equal(got.reservation, 100_000n * got.block.baseFee);
  assert.deepEqual(
    [got.transaction.nonce, got.transaction.maxFeePerGas, got.transaction.chainId],
    [got.sender.nonce, got.block.baseFee, 688689n],
  );
  assert.equal(got.quota, null);
  assert.match(got.caveats.join('\n'), /state can change before a real send/);
  assert.match(got.caveats.join('\n'), /water level/);
});

test('a request the maxFee form approves and the node refuses is not a success', async () => {
  const got = await preflight(replayRpc(fixture), stepRequest(1), {
    ...options,
    detectQuota: false,
  });
  assert.deepEqual([got.outcome, got.payer], ['refused', 'sender']);
  assert.equal(got.feeFormsDisagree, true);
  assert.deepEqual([got.forms.maxFee.outcome, got.forms.gasPrice.outcome], ['success', 'refused']);
  // 12,000,000 gas is refused; at a limit the node can run the request at, it approves.
  assert.equal(got.gasEstimate, 75_542n);
  assert.match(got.caveats.join('\n'), /depends on how the fee is written: success/);
});

test('a malformed request is refused before the node is asked', async () => {
  const silent = replayRpc(fixture, () => {
    throw new Error('asked the node');
  });
  const request = stepRequest(0);
  await assert.rejects(preflight(silent, { ...request, gas: 20_000n }), /gas must be/);
  await assert.rejects(preflight(silent, { ...request, to: '0x12' }), /to must be an address/);
  await assert.rejects(preflight(silent, { ...request, data: '0x1' }), /data must be 0x bytes/);
  await assert.rejects(
    preflight(silent, request, { quota: { view: 'allowanceOf() returns (uint256)' } }),
    /quota.view must look like/,
  );
});
