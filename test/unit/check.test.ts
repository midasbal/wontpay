// `check` replayed over recorded chain data. Tampered responses are constructed and marked.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type CheckName, check, type StepReport } from '../../src/core/index.ts';
import { DRIVER_CODE } from '../../src/core/simulate/driver-code.ts';
import { recordedCheck, replayRpc } from '../helpers/fixtures.ts';

async function recorded(name: string) {
  const { fixture, suite, options } = recordedCheck(name);
  return check(replayRpc(fixture), suite, options);
}

const summary = (step: StepReport) => [step.result, step.outcome, step.payer, step.method];

test('the bundled FaucetSponsor file passes, with the fee form trap reported', async () => {
  const report = await recorded('check-faucet');
  assert.deepEqual(report.steps.map(summary), [
    ['pass', 'success', 'sponsor', 'sponsored-gas-price'],
    ['pass', 'refused', 'sender', 'sponsored-gas-price'],
    ['pass', 'refused', 'sender', 'sponsored-gas-price'],
    ['pass', 'rejected', 'nobody', 'admission'],
  ]);
  const trap = report.steps[1] as StepReport;
  assert.equal(trap.feeFormsDisagree, true);
  assert.deepEqual(
    [trap.forms?.maxFee.outcome, trap.forms?.gasPrice.outcome],
    ['success', 'refused'],
  );
  assert.equal(trap.direct, 'refused');
  assert.equal(report.steps[2]?.feeFormsDisagree, false);
  // The simulation alone approves a sender that does not exist.
  assert.equal(report.steps[3]?.forms?.gasPrice.outcome, 'success');
});

test('direct calls on the live sponsor: own claim reserves, another claim is refused', async () => {
  const report = await recorded('check-direct');
  assert.equal(report.passed, 2);
  const [own, other] = report.steps as [StepReport, StepReport];
  assert.deepEqual([own.outcome, own.payer, own.willPay?.returns], ['success', 'sender', true]);
  assert.equal(own.quota !== 'unreadable' && own.quota?.change, -own.gas.reservation);
  assert.deepEqual([other.outcome, other.willPay?.returns], ['success', false]);
  assert.equal(other.quota !== 'unreadable' && other.quota?.change, 0n);
  assert.notEqual(other.willPay?.context.sender, other.from.address);
  // The bystander is read on the step it takes no part in; on the other it is the claimed account.
  assert.deepEqual(
    own.watched?.map((w) => [w.name, w.change]),
    [['other', 0n]],
  );
  assert.deepEqual(other.watched, []);
});

test('an ordered file: the second request depends on the first', async () => {
  const report = await recorded('check-order');
  const [first, second] = report.steps as [StepReport, StepReport];
  assert.deepEqual(summary(first), ['pass', 'success', 'sponsor', 'sponsored-gas-price']);
  assert.deepEqual(summary(second), ['pass', 'refused', 'sender', 'ordered-will-pay']);
  assert.equal(second.order, 'depends');
  assert.equal(second.alone.outcome, 'success');
  assert.ok(first.quota && first.quota !== 'unreadable');
  assert.equal(first.quota.change, -first.gas.reservation);
});

test('when the order cannot be simulated the later step is undetermined', async () => {
  const { fixture, suite } = recordedCheck('check-order');
  // Constructed error, not chain data: the endpoint refuses the sequence call.
  const rpc = replayRpc(fixture, (method, params) => {
    const overrides = params[2] as Record<string, { code?: string }> | undefined;
    const driven = Object.values(overrides ?? {}).some((o) => o.code === DRIVER_CODE);
    return method === 'eth_call' && driven
      ? { error: { code: -32000, message: 'out of gas' } }
      : undefined;
  });
  const [first, second] = (await check(rpc, suite)).steps as [StepReport, StepReport];
  assert.deepEqual([first.outcome, first.result], ['success', 'undetermined']);
  assert.equal(first.quota, 'unreadable');
  assert.deepEqual(
    [second.outcome, second.result, second.order],
    ['undetermined', 'undetermined', 'unknown'],
  );
});

test('a wrong outcome fails even when the quota cannot be read', async () => {
  const { fixture, suite } = recordedCheck('check-order');
  const [step] = suite.steps;
  assert.ok(step);
  step.expect = { ...step.expect, outcome: 'refused' };
  // Constructed error, not chain data: the sequence call is not served.
  const rpc = replayRpc(fixture, (method, params) => {
    const overrides = params[2] as Record<string, { code?: string }> | undefined;
    const driven = Object.values(overrides ?? {}).some((o) => o.code === DRIVER_CODE);
    return method === 'eth_call' && driven
      ? { error: { code: -32000, message: 'out of gas' } }
      : undefined;
  });
  assert.equal((await check(rpc, suite)).steps[0]?.result, 'fail');
});

test('each admission rule fails on a real bad input', async () => {
  const failing = async (name: string, step = 0) => {
    const report = await recorded(name);
    const found = report.steps[step] as StepReport;
    assert.deepEqual([found.result, found.outcome, found.payer], ['pass', 'rejected', 'nobody']);
    return found.admission.filter((c) => c.status === 'fail').map((c) => c.name);
  };
  const expected: [string, number, CheckName[]][] = [
    ['check-faucet', 3, ['sender account exists']],
    ['check-admission-fees', 0, ['fee floor']],
    ['check-admission-fees', 1, ['vault max gas price']],
    // Its water level answer was recorded later and is about the vault then: not used.
    ['check-admission-withdrawal', 0, ['no pending withdrawal']],
    ['check-admission-unfunded', 0, ['vault max gas price', 'locked balance']],
  ];
  for (const [name, step, rules] of expected) {
    assert.deepEqual(await failing(name, step), rules, `${name} step ${step + 1}`);
  }
});
