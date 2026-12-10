// Sizing: the search, the margin and fee rules, the gain reading, and whole runs replayed from
// recordings made on the Atlantic node (size-challenge-run1, size-challenge-run0, size-faucet).
// Constructed answers are marked "constructed"; readings that are not chain data say "synthetic".
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { toFunctionSelector } from 'viem';
import { renderSize } from '../../src/cli/render-size.ts';
import { run } from '../../src/cli/run.ts';
import {
  feeRule,
  type Gain,
  type GainReading,
  MARGIN_FLOOR,
  marginRule,
  readGain,
  type SizingReport,
  type SizingRequest,
  sizeGas,
} from '../../src/core/index.ts';
import { lowestPassing, readSpots } from '../../src/core/size/search.ts';
import { loadFixture, loadSuite, replayRpc, root } from '../helpers/fixtures.ts';

const GWEI = 1_000_000_000n;
const A = '0xbC90048754D1De57D46b6A74dab2D39E4d68Fe37';
const APP = '0x8C8bd92385A2945b1C9Dc3e6E33b4b24E09c0983';
const CHALLENGE = '0xfa219F1493D5ee63cEbC266327E40F0A299D431B';
const RUN = (n: number) => `0xa444f5e9${n.toString(16).padStart(64, '0')}` as const;

// ---- search, on an in-test node: a threshold, and how many questions it takes

test('bisection finds the threshold in about log2 of the range questions', async () => {
  for (const threshold of [21_510n, 21_511n, 34_266n, 44_564n, 44_565n]) {
    let asked = 0;
    const found = await lowestPassing(
      async (gas) => {
        asked++;
        return gas >= threshold;
      },
      21_509n,
      44_565n,
    );
    assert.equal(found, threshold);
    assert.ok(asked <= 16, `asked ${asked} times for ${threshold}`);
  }
});

test('a threshold at the top of the range costs nothing extra', async () => {
  assert.equal(await lowestPassing(async (gas) => gas >= 100n, 99n, 100n), 100n);
});

test('a failure below a success is a hole; a run of failures at the top is a ceiling', () => {
  const at = (gas: bigint, passed: boolean) => ({ gas, passed });
  // Constructed.
  const hole = readSpots([at(34_266n, true), at(36_866n, false), at(55_299n, true)]);
  assert.equal(hole.hole?.gas, 36_866n);
  assert.equal(hole.ceiling, null);
  const cap = readSpots([at(34_266n, true), at(55_299n, true), at(300_001n, false)]);
  assert.equal(cap.hole, null);
  assert.equal(cap.ceiling, 300_001n);
  const clean = readSpots([at(34_266n, true), at(55_299n, true)]);
  assert.deepEqual([clean.hole, clean.ceiling], [null, null]);
});

// ---- margin

const reading = (spread: bigint) => ({ name: 'x', boundary: null, spread, note: '' });

test('the margin is the larger of the measured spread and the floor of 2,600', () => {
  assert.equal(MARGIN_FLOOR, 2_600n);
  assert.deepEqual(marginRule([reading(0n), reading(0n)]), {
    observed: 0n,
    floor: 2_600n,
    applied: 2_600n,
    source: 'floor',
  });
  assert.equal(marginRule([reading(0n), reading(2_600n)]).source, 'floor');
  const more = marginRule([reading(100n), reading(3_100n)]);
  assert.equal(more.applied, 3_100n);
  assert.equal(more.source, 'observed');
  assert.equal(marginRule([reading(5_000n)], { given: 0n }).applied, 0n);
  assert.equal(marginRule([reading(5_000n)], { given: 0n }).source, 'given');
});

// ---- fee rule

test('the max fee is twice the base fee, rounded up to a whole gwei', () => {
  assert.equal(feeRule({ baseFee: GWEI, vaultCap: 20n * GWEI }).maxFeePerGas, 2n * GWEI);
  assert.equal(feeRule({ baseFee: 1_300_000_000n, vaultCap: 20n * GWEI }).maxFeePerGas, 3n * GWEI);
  assert.equal(feeRule({ baseFee: 1_500_000_000n, vaultCap: null }).maxFeePerGas, 3n * GWEI);
  assert.equal(feeRule({ baseFee: GWEI, vaultCap: 20n * GWEI }).rule, 'twice-base-fee');
});

test('the vault cap bounds the max fee, and a base fee above it gives no advice', () => {
  const capped = feeRule({ baseFee: 15n * GWEI, vaultCap: 20n * GWEI });
  assert.equal(capped.maxFeePerGas, 20n * GWEI);
  assert.equal(capped.rule, 'vault-cap');
  assert.equal(capped.withheld, null);
  assert.match(capped.warnings.join(' '), /less headroom than the usual two/);
  const above = feeRule({ baseFee: 25n * GWEI, vaultCap: 20n * GWEI });
  assert.match(above.withheld ?? '', /above the vault's maximum gas price/);
});

test('a given max fee below 1.25 times the base fee warns with the numbers', () => {
  const near = feeRule({ baseFee: GWEI, vaultCap: 20n * GWEI, given: 1_100_000_000n });
  assert.equal(near.rule, 'given');
  assert.equal(near.maxFeePerGas, 1_100_000_000n);
  assert.match(
    near.warnings[0] ?? '',
    /1\.1 times the base fee 1 gwei, below 1\.25 times \(1\.25 gwei\)/,
  );
  const below = feeRule({ baseFee: GWEI, vaultCap: 20n * GWEI, given: 500_000_000n });
  assert.match(below.warnings[0] ?? '', /below the base fee/);
  assert.deepEqual(feeRule({ baseFee: GWEI, vaultCap: 20n * GWEI, given: 2n * GWEI }).warnings, []);
  assert.match(
    feeRule({ baseFee: GWEI, vaultCap: 20n * GWEI, given: 30n * GWEI }).warnings[0] ?? '',
    /above the vault's maximum gas price/,
  );
});

// ---- gain

const fees = (maxFeePerGas: bigint, priceCharged = GWEI) => ({ maxFeePerGas, priceCharged });
const at = (gas: bigint, change: bigint | null): GainReading => ({ gas, change });

test('gain from the two real readings: the quota that goes is limit x max fee', () => {
  // Recorded in the design round: ChallengeSponsor at 2 gwei, 40,000 and 80,000 gas.
  const challenge = readGain(
    [at(40_000n, 80_000n * GWEI), at(80_000n, 160_000n * GWEI)],
    fees(2n * GWEI),
  );
  assert.equal(challenge.kind, 'yes');
  assert.equal(challenge.kind === 'yes' && challenge.basis, 'max-fee');
  // FaucetSponsor at 1 gwei, 100,000 and 200,000 gas: max fee and price charged are the same number.
  const faucet = readGain(
    [at(100_000n, 100_000n * GWEI), at(200_000n, 200_000n * GWEI)],
    fees(GWEI),
  );
  assert.equal(faucet.kind, 'yes');
});

test('gain on FaucetSponsor at a max fee above the base fee: the price charged, said so', () => {
  // Recorded in this round (size-faucet): 61,809 and 123,618 gas at a max fee of 2 gwei.
  const g = readGain([at(61_809n, 61_809n * GWEI), at(123_618n, 123_618n * GWEI)], fees(2n * GWEI));
  assert.equal(g.kind === 'yes' && g.basis, 'price-charged');
  assert.match(g.why, /not the max fee/);
});

test('gain: the same quota at two limits is "no"; a reading that does not scale is "unknown"', () => {
  // Synthetic: no sponsor measured so far behaves like this.
  const no = readGain([at(40_000n, 5n * GWEI), at(80_000n, 5n * GWEI)], fees(2n * GWEI));
  assert.equal(no.kind, 'no');
  // Synthetic.
  const odd = readGain([at(40_000n, 7n), at(80_000n, 90n)], fees(2n * GWEI));
  assert.equal(odd.kind, 'unknown');
  // Synthetic: unreadable at one limit.
  const unread: Gain = readGain([at(40_000n, null), at(80_000n, 1n)], fees(2n * GWEI));
  assert.equal(unread.kind, 'unknown');
  assert.match(unread.why, /could not be read/);
});

// ---- whole runs, replayed from the recordings

const challenge = (data: `0x${string}`): SizingRequest => ({
  from: A,
  to: APP,
  data,
  value: 0n,
  payer: CHALLENGE,
  payerData: '0x',
});

async function replayed(name: string, request: SizingRequest, options = {}) {
  const fixture = loadFixture(name);
  const suite = loadSuite(fixture.subject.scenario as string);
  return sizeGas(replayRpc(fixture), request, {
    block: BigInt(fixture.subject.block as string),
    ...(suite.quota ? { quota: suite.quota } : {}),
    ...options,
  });
}

let run1: SizingReport;
test('ChallengeSponsor run(1): 33,957, 34,266, advice 36,866 at 2 gwei', async () => {
  run1 = await replayed('size-challenge-run1', challenge(RUN(1)));
  assert.equal(run1.status, 'sized');
  assert.equal(run1.boundary.intrinsic, 21_510n);
  assert.equal(run1.boundary.lowestApproved, 33_957n);
  assert.equal(run1.boundary.lowestSuccess, 34_266n);
  assert.equal(run1.boundary.callKind, 'success');
  assert.equal(run1.margin?.observed, 0n);
  assert.equal(run1.margin?.applied, 2_600n);
  assert.equal(run1.margin?.source, 'floor');
  assert.deepEqual(
    run1.margin?.conditions.map((c) => c.spread),
    [0n, 0n],
  );
  assert.equal(run1.advice?.gasLimit, 36_866n);
  assert.equal(run1.advice?.maxFeePerGas, 2n * GWEI);
  assert.equal(run1.advice?.maxPriorityFeePerGas, 0n);
  assert.equal(run1.advice?.reservation, 73_732_000_000_000n);
  assert.ok(run1.requests <= 65, `${run1.requests} requests`);
});

test('run(1): the kit sizes it at 53,477 gas and 10 gwei, 7.25 times the reservation', () => {
  assert.equal(run1.reference?.gasLimit, 53_477n);
  assert.equal(run1.reference?.maxFeePerGas, 10n * GWEI);
  assert.equal(run1.reference?.reservation, 534_770_000_000_000n);
  assert.equal(run1.reference?.ratio, 7.25);
  assert.equal(run1.reference?.limitFactor, 1.45);
  assert.equal(run1.reference?.feeFactor, 5);
  assert.equal(run1.gain.kind, 'yes');
});

test('run(1): spot checks pass up to the sponsor cap, and the cost of being wrong is stated', () => {
  assert.equal(run1.sponsorGasCap, 300_000n);
  assert.deepEqual(
    run1.spot.map((s) => [s.gas, s.answer]),
    [
      [36_866n, 'success'],
      [55_299n, 'success'],
      [73_732n, 'success'],
      [300_000n, 'success'],
    ],
  );
  assert.equal(run1.costOfError.tooLow?.upTo, 33_956n);
  assert.equal(run1.costOfError.tooLow?.senderPays, 33_956n * GWEI);
  assert.equal(run1.costOfError.inWindow?.from, 33_957n);
  assert.equal(run1.costOfError.inWindow?.to, 34_265n);
  assert.equal(run1.costOfError.tooHigh?.perThousandGas, 2_000n * GWEI);
});

test('run(1) without the window search asks fewer questions and finds the same boundary', async () => {
  const fewer = await replayed('size-challenge-run1', challenge(RUN(1)), { window: false });
  assert.equal(fewer.boundary.lowestSuccess, 34_266n);
  assert.equal(fewer.boundary.lowestApproved, null);
  assert.ok(fewer.requests < run1.requests);
  assert.match(fewer.notes.join('\n'), /was not looked for \(--no-window\)/);
});

test("run(0), which reverts in the app at every limit, is sized on the app's own revert", async () => {
  const r = await replayed('size-challenge-run0', challenge(RUN(0)));
  assert.equal(r.status, 'sized');
  assert.equal(r.boundary.callKind, 'app-revert');
  assert.equal(r.boundary.lowestApproved, 33_945n);
  assert.equal(r.boundary.lowestSuccess, 34_233n);
  assert.equal(r.advice?.gasLimit, 36_833n);
});

test('FaucetSponsor: 59,209 with no window, and the quota follows the price charged', async () => {
  const faucet = loadSuite('scenarios/faucet-sponsor-size.yaml');
  const step = faucet.steps[0];
  assert.ok(step);
  const user = faucet.accounts.user as `0x${string}`;
  const r = await replayed('size-faucet', {
    from: user,
    to: user,
    data: '0x',
    value: 0n,
    payer: faucet.sponsor.address,
    payerData: '0x',
  });
  assert.equal(r.status, 'sized');
  assert.equal(r.boundary.lowestApproved, null);
  assert.equal(r.boundary.lowestSuccess, 59_209n);
  assert.equal(r.advice?.gasLimit, 61_809n);
  assert.equal(r.gain.kind === 'yes' && r.gain.basis, 'price-charged');
  // Not 7 times: the simulation sets aside the price charged, the same for the kit's fee.
  assert.equal(r.advice?.reservation, 61_809n * GWEI);
  assert.equal(r.reference?.feeFactor, 1);
  assert.match(r.notes.join('\n'), /has not been seen for this sponsor/);
});

/**
 * Constructed, not chain data: sponsored questions answered by a threshold in the gas limit (the
 * shape measured for ChallengeSponsor run(1)), and the driver call that reads the quota refused.
 */
const thresholdNode = (quotaWei: bigint) => {
  const selector = toFunctionSelector('remainingBudgetWei(address)');
  return (method: string, params: readonly unknown[]) => {
    const call = params[0] as
      | { to?: string; data?: string; gas?: string; type?: string; payer?: string }
      | undefined;
    // The self-test's own sponsored calls (a payer it deploys) stay recorded.
    if (method === 'eth_call' && call?.type === '0x53' && call.payer === CHALLENGE) {
      const gas = BigInt(call.gas as string);
      if (gas >= 34_266n) return { result: '0x' };
      if (gas >= 33_957n) return { error: { code: -32015, message: 'out of gas' } };
      return { error: { code: 3, message: 'execution reverted: ', data: '0x' } };
    }
    if (method === 'eth_call' && call?.data?.startsWith(selector)) {
      return { result: `0x${quotaWei.toString(16).padStart(64, '0')}` };
    }
    if (method === 'eth_call' && call?.data?.startsWith('0x21e909e0')) {
      return { error: { code: -32000, message: 'constructed: the driver is not available' } };
    }
    return undefined;
  };
};

test('a quota below the reservation gives the largest limit it allows', async () => {
  const rpc = replayRpc(loadFixture('size-challenge-run1'), thresholdNode(36_000n * 2n * GWEI));
  const r = await sizeGas(rpc, challenge(RUN(1)), { block: 34_327_190n });
  assert.equal(r.quota.largestLimit, 36_000n);
  assert.equal(r.status, 'sized');
  assert.equal(r.boundary.lowestSuccess, 34_266n);
  // 34,266 + 2,600 is 36,866: more than the quota allows, so the limit is what the quota allows.
  assert.equal(r.advice?.gasLimit, 36_000n);
  assert.match(r.notes.join('\n'), /allows at most 36000 gas at 2000000000 wei a gas/);
  assert.ok(r.spot.every((s) => s.gas <= 36_000n));
  assert.equal(r.gain.kind, 'unknown');
});

test('a quota that cannot pay for the transaction before anything runs: no limit works', async () => {
  const rpc = replayRpc(loadFixture('size-challenge-run1'), thresholdNode(21_000n * 2n * GWEI));
  const r = await sizeGas(rpc, challenge(RUN(1)), { block: 34_327_190n });
  assert.equal(r.status, 'no-limit-works');
  assert.equal(r.advice, null);
  assert.match(r.withheld ?? '', /below what the request costs before anything runs \(21510\)/);
});

test('a base fee above the vault cap gives no advice and asks no probe', async () => {
  const fixture = loadFixture('size-challenge-run1');
  const real = fixture.exchanges.find(
    (e) => e.method === 'eth_getBlockByNumber' && e.params[0] === '0x20bca96',
  );
  // Constructed: the pinned block's base fee reads 25 gwei.
  const rpc = replayRpc(fixture, (method, params) =>
    method === 'eth_getBlockByNumber' && params[0] === '0x20bca96'
      ? {
          result: {
            ...(real as { response: { result: object } }).response.result,
            baseFeePerGas: `0x${(25n * GWEI).toString(16)}`,
          },
        }
      : undefined,
  );
  const r = await sizeGas(rpc, challenge(RUN(1)), { block: 34_327_190n });
  assert.equal(r.status, 'unavailable');
  assert.equal(r.advice, null);
  assert.match(r.withheld ?? '', /above the vault's maximum gas price/);
  assert.equal(r.boundary.lowestSuccess, null);
});

// ---- render and CLI

test('the text ends with a YAML fragment, says what was not covered and never says "safe"', () => {
  const text = renderSize(run1, false);
  assert.match(text, /below 33,957 +refused: willPay runs out of gas/);
  assert.match(text, /33,957 to 34,265 +willPay approves, the call runs out of gas/);
  assert.match(text, /34,266 and up +the call succeeds and the sponsor pays/);
  assert.match(text, /7\.25 times more \(1\.45 times from the limit, 5 times from the fee\)/);
  assert.match(text, /What this did not cover/);
  assert.match(text, /not a measurement/);
  assert.doesNotMatch(text, /\bsafe/i);
  assert.match(text, /To paste into the step\n {4}gas: 36866\n {4}maxFeePerGas: "2 gwei"\n$/);
});

async function cli(argv: string[], fixture = 'size-challenge-run1') {
  let out = '';
  let err = '';
  const code = await run(argv, {
    out: (t) => {
      out += t;
    },
    err: (t) => {
      err += t;
    },
    env: {},
    color: false,
    rpc: replayRpc(loadFixture(fixture)),
  });
  return { code, out, err };
}

test('size from a scenario file, and --json, exit 0', async () => {
  const file = `${root}/scenarios/challenge-sponsor-size.yaml`;
  const text = await cli(['size', file, '--block', '34327190']);
  assert.equal(text.code, 0);
  assert.match(text.out, /gas: 36866/);
  const json = await cli(['size', file, '--block', '34327190', '--json']);
  const doc = JSON.parse(json.out);
  assert.equal(doc.command, 'size');
  assert.equal(doc.report.status, 'sized');
  assert.equal(doc.report.advice.gasLimit, '36866');
  assert.equal(doc.report.boundary.lowestSuccess, '34266');
});

test('size from flags gives the same boundary', async () => {
  const r = await cli([
    'size',
    '--from',
    A,
    '--to',
    APP,
    '--sponsor',
    CHALLENGE,
    '--data',
    RUN(1),
    '--block',
    '34327190',
    '--no-window',
  ]);
  assert.equal(r.code, 0);
  assert.match(r.out, /34,266 and up/);
});

test('size usage errors exit 2', async () => {
  assert.equal((await cli(['size'])).code, 2);
  assert.equal((await cli(['size', '--from', A])).code, 2);
  assert.equal(
    (await cli(['size', '--from', 'nope', '--to', APP, '--sponsor', CHALLENGE])).code,
    2,
  );
  assert.equal(
    (await cli(['size', `${root}/scenarios/challenge-sponsor-size.yaml`, '--from', A])).code,
    2,
  );
  assert.equal(
    (await cli(['size', `${root}/scenarios/challenge-sponsor-size.yaml`, '--max-fee', 'x'])).code,
    2,
  );
  assert.equal(
    (await cli(['size', `${root}/scenarios/challenge-sponsor-size.yaml`, '--margin', '-1'])).code,
    2,
  );
  assert.equal(
    (await cli(['check', `${root}/scenarios/challenge-sponsor-size.yaml`, '--margin', '3'])).code,
    2,
  );
});
