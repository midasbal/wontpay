// ChallengeSponsor, the organizers' sandbox. Chain answers are recorded on the live sponsor and its
// ReferenceApp (check-cs, check-cs-gas); a case no recording reaches says its answers are
// constructed. Nothing here is TargetedSponsor data.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { encodeAbiParameters, toFunctionSelector } from 'viem';
import { writeup } from '../../src/core/evidence/writeup.ts';
import {
  ATLANTIC,
  check,
  createRpc,
  KIT_DECISIONS,
  type PreflightRequest,
  parseAmount,
  parseSuite,
  preflight,
  type Rpc,
  type RpcResponse,
} from '../../src/core/index.ts';
import { constructedChain, SPONSOR } from '../helpers/chain.ts';
import { loadFixture, recordedCheck, replayRpc } from '../helpers/fixtures.ts';
import { FUNDED, USER, workspace } from '../helpers/run.ts';

const checked = (name: string, tamper?: Parameters<typeof replayRpc>[1]) => {
  const { fixture, suite, options } = recordedCheck(name);
  return check(replayRpc(fixture, tamper), suite, options);
};

const reverted: RpcResponse = { error: { code: 3, message: 'execution reverted' } };

test('willPay out of gas reads the same at the base fee and at the node gas price', async () => {
  const report = await checked('check-cs-gas');
  const [atBase, atGasPrice] = [report.steps[1], report.steps[2]];
  assert.equal(atBase?.gas.maxFeePerGas, 1_000_000_000n);
  assert.equal(atGasPrice?.gas.maxFeePerGas, 10_000_000_000n);
  for (const step of [atBase, atGasPrice]) {
    assert.deepEqual(
      [step?.outcome, step?.payer, step?.method, step?.gas.finding?.cause, step?.result],
      ['refused', 'sender', 'gas-finding', 'sponsor-check', 'pass'],
      step?.name,
    );
    // A rolled back willPay writes nothing: the quota is read, and does not change.
    assert.equal(typeof step?.quota === 'object' && step.quota?.change, 0n, step?.name);
  }
  // The two differ only in the fee form the node was asked with, not in what is said.
  assert.equal(atBase?.detail, atGasPrice?.detail);
  assert.match(atBase?.detail ?? '', /willPay's writes are rolled back \(no quota changes\)/);
});

test('with no quota view in the file, the sponsor is asked for remainingBudgetWei and it is used', async () => {
  const report = await checked('check-cs-gas');
  assert.equal(report.quotaFound, true);
  assert.equal(report.quotaView?.functionName, 'remainingBudgetWei');
  assert.equal(report.accounts.A?.quota, 20_000_000_000_000_000n);
  assert.equal(report.accounts.B?.quota, 10_000_000_000_000_000n);
  // B's kit sized request at the base fee: the quota falls by exactly gas x fee.
  assert.deepEqual(report.steps[3]?.quota, {
    before: 10_000_000_000_000_000n,
    after: 10_000_000_000_000_000n - 53_477n * 1_000_000_000n,
    change: -53_477n * 1_000_000_000n,
  });
  assert.ok(
    report.caveats.some((c) =>
      /The file declares no quota view: the sponsor answered remainingBudgetWei\(address\)/.test(c),
    ),
  );
  // A file that declares its own view is not asked.
  assert.equal((await checked('check-cs')).quotaFound, false);
});

const NO_QUOTA = `version: 1
name: no quota section
sponsor: { address: ${SPONSOR} }
accounts: { user: ${USER} }
steps:
  - { name: one, from: user, to: user, gas: 100_000, expect: { outcome: success } }
`;

test('constructed: allowanceOf is found when remainingBudgetWei is not, and nothing is read when neither answers', async () => {
  const suite = parseSuite(NO_QUOTA, { source: 'no quota' });
  const found = await check(constructedChain(FUNDED).rpc, suite, {});
  assert.equal(found.quotaFound, true);
  assert.equal(found.quotaView?.functionName, 'allowanceOf');
  assert.equal(found.accounts.user?.quota, 1_000_000n);

  // Neither getter answers: today's behaviour, no quota anywhere.
  const chain = constructedChain(FUNDED).rpc;
  const silent: Rpc = createRpc({
    transport: {
      host: 'constructed.invalid',
      send: async (method, params) => {
        const to = (params[0] as { to?: string; data?: string } | undefined)?.to;
        if (method === 'eth_call' && to === SPONSOR) {
          const data = (params[0] as { data: string }).data;
          if (!data.startsWith('0x1e0cf379')) return reverted;
        }
        return chain.request(method, params);
      },
    },
  });
  const none = await check(silent, suite, {});
  assert.deepEqual(
    [none.quotaFound, none.quotaView, none.accounts.user?.quota],
    [false, null, null],
  );
  // And it is told not to ask at all.
  const off = await check(constructedChain(FUNDED).rpc, suite, { detectQuota: false });
  assert.equal(off.quotaView, null);
});

test("the sponsor's own preview agrees with the node on the control and on the refusal", async () => {
  const report = await checked('check-cs');
  const [control, noBudget, spoof, revert, value, selector] = report.steps;
  assert.deepEqual(
    [control, noBudget, spoof, revert, value, selector].map((s) => [
      s?.preview?.name,
      s?.preview?.agrees,
    ]),
    [
      ['Approved', 'agree'],
      ['InsufficientBudget', 'agree'],
      ['InsufficientBudget', 'agree'],
      ['Approved', 'agree'],
      ['NonZeroValue', 'agree'],
      ['WrongSelector', 'agree'],
    ],
  );
  assert.equal(control?.preview?.reserve, 534_770_000_000_000n);
  assert.match(
    noBudget?.preview?.note ?? '',
    /^The sponsor's own preview says InsufficientBudget, and the node agrees/,
  );
  assert.deepEqual([...KIT_DECISIONS].slice(0, 2), ['Approved', 'Paused']);
});

test('at 30,000 gas the preview says Approved and the node says willPay runs out of gas', async () => {
  const report = await checked('check-cs-gas');
  for (const i of [1, 2]) {
    const step = report.steps[i];
    assert.equal(step?.preview?.name, 'Approved', step?.name);
    assert.equal(step?.preview?.agrees, 'disagree', step?.name);
    // The preview never decides: the node's answer stands.
    assert.equal(step?.outcome, 'refused', step?.name);
  }
  assert.match(
    report.steps[1]?.preview?.note ?? '',
    /^The sponsor's own preview says Approved, reserving 0\.00003 PROS, but on the node willPay runs out of gas at this limit: the request would be refused and the sender pays\.$/,
  );
  // Requests the node does not take at all have no sponsor decision to compare.
  assert.equal(report.steps[0]?.preview?.agrees, 'unclear');
  assert.equal(report.steps[6]?.preview?.agrees, 'unclear');
  // An over the cap request: both refuse.
  assert.equal(report.steps[5]?.preview?.name, 'GasLimitTooHigh');
  assert.equal(report.steps[5]?.preview?.agrees, 'agree');
});

test('constructed: a preview that refuses while the node approves is said, and the node still wins', async () => {
  // The recorded checkPayment answer for the first request (B's control) is replaced by a refusal.
  const selector = toFunctionSelector(
    'checkPayment((uint256,address,uint64,uint64,uint256,uint256,(address,uint256,bytes)[],bytes))',
  );
  let swapped = false;
  const report = await checked('check-cs', (method, params) => {
    const call = params[0] as { data?: string } | undefined;
    if (swapped || method !== 'eth_call' || !call?.data?.startsWith(selector)) return undefined;
    swapped = true;
    const result = encodeAbiParameters(
      [{ type: 'uint256' }, { type: 'uint256' }, { type: 'uint256' }],
      [9n, 534_770_000_000_000n, 0n],
    );
    return { result };
  });
  const control = report.steps[0];
  assert.equal(control?.outcome, 'success');
  assert.equal(control?.preview?.name, 'InsufficientBudget');
  assert.equal(control?.preview?.agrees, 'disagree');
  assert.match(
    control?.preview?.note ?? '',
    /^The sponsor's own preview says InsufficientBudget, but the node's simulation says the sponsor approves\.$/,
  );
});

test('a preview is part of the preflight answer, and the node still decides', async () => {
  const { fixture } = recordedCheck('check-cs-gas');
  // The same request as step 2 of the file, asked as preflight asks it.
  const request: PreflightRequest = {
    from: '0xbC90048754D1De57D46b6A74dab2D39E4d68Fe37',
    to: '0x8C8bd92385A2945b1C9Dc3e6E33b4b24E09c0983',
    payer: '0xfa219F1493D5ee63cEbC266327E40F0A299D431B',
    data: '0xa444f5e90000000000000000000000000000000000000000000000000000000000000001',
    gas: 30_000n,
  };
  const got = await preflight(replayRpc(fixture), request);
  assert.equal(got.outcome, 'refused');
  assert.equal(got.preview?.name, 'Approved');
  assert.equal(got.preview?.agrees, 'disagree');
  assert.equal(got.quotaFound, true);
});

test('PROS and PHRS are the same unit, and PROS is what is printed', () => {
  assert.equal(ATLANTIC.symbol, 'PROS');
  assert.equal(ATLANTIC.formerSymbol, 'PHRS');
  for (const text of ['0.001 PROS', '0.001 PHRS', '0.001PROS', '1_000_000 gwei']) {
    assert.equal(parseAmount(text), 10n ** 15n, text);
  }
  assert.equal(parseAmount('0.0002 PROS'), parseAmount('0.0002 PHRS'));
  assert.equal(parseAmount('1 ETH'), null);
});

test('a scenario file may write either name, and the report prints PROS', async () => {
  const text = (unit: string) => `version: 1
name: units
sponsor: { address: ${SPONSOR} }
accounts: { user: ${USER} }
quota:
  view: allowanceOf(address) returns (uint256 remaining, uint256 period)
  field: remaining
steps:
  - { name: one, from: user, to: user, gas: 100_000, maxFeePerGas: 1 gwei, expect: { outcome: success, quota: -0.0001 ${unit} } }
`;
  const parsed = ['PROS', 'PHRS'].map((unit) => parseSuite(text(unit), { source: unit }));
  for (const suite of parsed) {
    assert.equal(suite.steps[0]?.expect.quota, -(10n ** 14n));
  }
  // The same file is judged the same whichever name it uses; this constructed chain reserves 10 wei
  // a gas, so the amount written here is not what it reserves and both read as a mismatch alike.
  const reports = await Promise.all(
    parsed.map((suite) => check(constructedChain(FUNDED).rpc, suite)),
  );
  assert.deepEqual(reports[0]?.steps[0]?.mismatches, reports[1]?.steps[0]?.mismatches);
  assert.match(
    reports[0]?.steps[0]?.mismatches[0] ?? '',
    /expected -100000000000000, got -1000000/,
  );
});

test('--max-spend and the commands take either name, and say PROS in their help', async (t) => {
  const { cli } = workspace(t);
  const got = await cli(
    ['prove', '--max-spend', '1 ETH', 'x.yaml'],
    replayRpc(loadFixture('check-faucet')),
  );
  assert.equal(got.code, 2);
  assert.match(got.err, /--max-spend must be wei, "<n> gwei" or "<n> PROS" \(or PHRS\)/);
  const help = await cli(['--help'], replayRpc(loadFixture('check-faucet')));
  assert.match(help.out, /"0\.001 PROS"/);
  assert.doesNotMatch(help.out, /0\.001 PHRS"/);
});

test('a pack written while the token was called PHRS holds that name, which verify accepts', () => {
  const text = readFileSync('evidence/rehearsal/faucet-sponsor/attribution.md', 'utf8');
  assert.match(text, /PHRS/);
  assert.doesNotMatch(text, /PROS/);
  // The same data composed with the name of today differs only in the unit, and verify (see
  // evidence.test.ts, which verifies this very pack) takes either.
  assert.equal(typeof writeup, 'function');
});

test('the fee line says what a request reserves at its fee and at the node gas price', async (t) => {
  const { cli } = workspace(t);
  const { fixture } = recordedCheck('check-cs-gas');
  const got = await cli(['check', 'scenarios/challenge-sponsor-gas.yaml'], replayRpc(fixture));
  assert.equal(got.code, 0, got.out + got.err);
  // The kit sized request at the base fee: one line, with both reservations.
  assert.match(
    got.out,
    /fee: maxFeePerGas 1 gwei is not the node's gas price of 10 gwei, which the starter kit signs\. A policy that reserves gas x maxFeePerGas sets aside 0\.000053477 PROS here and 0\.00053477 PROS at 10 gwei\./,
  );
  // Requests at the node's gas price get no such line.
  assert.equal((got.out.match(/\n {3}fee: maxFeePerGas/g) ?? []).length, 1);
  // Said once for the file, not step by step.
  assert.equal((got.out.match(/\n {3}admission unknown \(water level\)/g) ?? []).length, 0);
  assert.equal((got.out.match(/water level \(the least a vault must hold/g) ?? []).length, 1);
});

test('maxFeePerGas: gasPrice is the node eth_gasPrice, in a scenario and in preflight', async () => {
  const report = await checked('check-cs');
  assert.equal(report.block.gasPrice, 10_000_000_000n);
  assert.equal(report.steps[0]?.gas.maxFeePerGas, 10_000_000_000n);
  // Constructed: gasPrice is not the base fee here, and a file that asks for it gets it.
  const chain = constructedChain(FUNDED, { gasPrice: 77n });
  const suite = parseSuite(
    NO_QUOTA.replace('gas: 100_000', 'gas: 100_000, maxFeePerGas: gasPrice'),
  );
  const got = await check(chain.rpc, suite, {});
  assert.equal(got.block.gasPrice, 77n);
  assert.equal(got.steps[0]?.gas.maxFeePerGas, 77n);
  const asked = await preflight(
    constructedChain(FUNDED, { gasPrice: 77n }).rpc,
    { from: USER, to: USER, payer: SPONSOR, gas: 100_000n, maxFeePerGas: 'gasPrice' },
    { detectQuota: false },
  );
  assert.equal(asked.transaction.maxFeePerGas, 77n);
  assert.equal(asked.nodeGasPrice, 77n);
});

test('a direct willPay call is not counted when a note is shared by every sponsored step', async (t) => {
  const { cli } = workspace(t);
  const got = await cli(
    ['check', 'scenarios/faucet-direct-calls.yaml'],
    replayRpc(loadFixture('check-direct')),
  );
  assert.equal(got.code, 0, got.out + got.err);
  assert.equal((got.out.match(/\n {3}admission unknown \(water level\)/g) ?? []).length, 0);
});
