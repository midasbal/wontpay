// `monitor`: whole runs replayed from recordings made on the Atlantic node (test/fixtures/monitor-*.json,
// recorded by scripts/record-fixtures.ts from the command line each fixture holds), and constructed
// cases, which are marked "constructed": an answer or a file written for the test, not chain data.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { build, FIXTURE, render } from '../../scripts/monitor-window.ts';
import { run } from '../../src/cli/run.ts';
import {
  type Baseline,
  baselineText,
  compareBaseline,
  createRpc,
  jsonLines,
  MONITOR_EXIT,
  monitor,
  monitorWindow,
  parseBaseline,
  planRun,
  planWindow,
  type RpcResponse,
  reservationOf,
  runway,
  SHARED_SLOPE,
  windowLines,
} from '../../src/core/index.ts';
import { boundaries, boundariesBack, QUOTA_RESERVED } from '../../src/core/monitor/series.ts';
import { loadFixture, replayTransport, root } from '../helpers/fixtures.ts';

const CHALLENGE = '0xfa219F1493D5ee63cEbC266327E40F0A299D431B';
const OWNER_SELECTOR = '0x8da5cb5b';
const GWEI = 1_000_000_000n;
type Tamper = (method: string, params: readonly unknown[]) => RpcResponse | undefined;

/** The recorded exchanges, counting every request that reaches the transport. */
function counted(name: string, tamper?: Tamper) {
  const transport = replayTransport(loadFixture(name), tamper);
  let sent = 0;
  return {
    rpc: createRpc({
      transport: {
        host: transport.host,
        send: (method, params) => {
          sent += 1;
          return transport.send(method, params);
        },
      },
    }),
    sent: () => sent,
  };
}

/** The command line a fixture holds, with {root} and {tmp} filled in, plus `extra`. */
async function cli(
  name: string,
  extra: string[] = [],
  tamper?: Tamper,
  tmp = join(root, 'no-such-folder'),
) {
  const argv = (loadFixture(name).subject.argv as string[]).map((a) =>
    a.replaceAll('{root}', root).replaceAll('{tmp}', tmp),
  );
  const { rpc, sent } = counted(name, tamper);
  let out = '';
  let err = '';
  const code = await run([...argv, ...extra, '--no-color'], {
    out: (t) => {
      out += t;
    },
    err: (t) => {
      err += t;
    },
    env: {},
    color: false,
    rpc,
  });
  return { code, out, err, requests: sent() };
}

/** A command line given whole, against the recorded exchanges of `name`. */
async function bare(argv: string[], name = 'monitor-refused') {
  const { rpc, sent } = counted(name);
  let err = '';
  const code = await run([...argv, '--no-color'], {
    out: () => undefined,
    err: (t) => {
      err += t;
    },
    env: {},
    color: false,
    rpc,
  });
  return { code, err, requests: sent() };
}

const jsonOf = (out: string) =>
  out
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l) as Record<string, unknown>);
const ownerIs =
  (address: string): Tamper =>
  (method, params) => {
    const call = params[0] as { to?: string; data?: string } | undefined;
    return method === 'eth_call' &&
      call?.to?.toLowerCase() === CHALLENGE.toLowerCase() &&
      call.data === OWNER_SELECTOR
      ? { result: `0x${'00'.repeat(12)}${address.slice(2)}` }
      : undefined;
  };
const refuse =
  (code: number): Tamper =>
  (method, params) => {
    const call = params[0] as { type?: string } | undefined;
    return method === 'eth_call' && call?.type === '0x53'
      ? {
          error: {
            code: -32600,
            message: `invalid request; errcode: ${code}, errmsg: CONSTRUCTED`,
          },
        }
      : undefined;
  };

// ---- the recorded run on ChallengeSponsor: what it reads, what it says, what it costs

test('a full run on ChallengeSponsor: 38 requests, planned and counted, the sum of its parts', async () => {
  const human = await cli('monitor-challenge');
  const lines = jsonOf((await cli('monitor-challenge', ['--json'])).out);
  const summary = lines.at(-1) as Record<string, number | string>;
  assert.equal(human.requests, 38);
  assert.equal(summary.requests, 38);
  assert.equal(summary.planned, 38);
  // endpoint 2, settings 14, quota 3, probe 2, forecast 17, and the vault came with vaultStatus().
  const parts = lines.filter((l) => l.requests !== undefined && l.check !== 'summary');
  assert.deepEqual(
    parts.map((l) => [l.check, l.requests]),
    [
      ['endpoint', 2],
      ['settings', 14],
      ['admission', 2],
      ['vault', 0],
      ['quota', 3],
      ['forecast', 17],
    ],
  );
  assert.equal(
    parts.reduce((sum, l) => sum + (l.requests as number), 0),
    38,
  );
  assert.match(human.out, /^Requests 38\./m);
  assert.match(
    human.err,
    /planned 38 requests \(endpoint 2, settings 14, vault 0, quota 3, probe 2, forecast 17\), before reading/,
  );
  // The same run, without history, is the 21 requests of the design.
  assert.equal((await cli('monitor-challenge', ['--json'])).requests, 38);
});

test('the plan is the sum of its parts, from the options and the baseline', () => {
  const baseline = parseBaseline(
    readFileSync(join(root, 'test/baselines/baseline-challenge.json'), 'utf8'),
    'baseline',
  );
  const accounts = ['a', 'b', 'c'].map((name) => ({ name, address: CHALLENGE as `0x${string}` }));
  const size = {
    gas: 36_866n,
    maxFeePerGas: 2n * GWEI,
    label: 'test',
    sender: accounts[0] as { name: string; address: `0x${string}` },
  };
  const plan = planRun({ sponsor: CHALLENGE, baseline, accounts, size });
  assert.deepEqual(plan.parts, { endpoint: 2, settings: 14, vault: 0, quota: 3, probe: 2 });
  assert.equal(plan.requests, 21);
  assert.equal(plan.atMost, false);
  assert.equal(
    planRun({ sponsor: CHALLENGE, baseline, accounts, size, floor: 1n, history: 8 }).requests,
    38,
  );
  // No history without a floor: nothing would be read.
  assert.equal(planRun({ sponsor: CHALLENGE, baseline, accounts, size, history: 8 }).requests, 21);
  // No baseline: no settings, the vault through the registry (5), and the quota view looked for.
  const bare = planRun({ sponsor: CHALLENGE, accounts, size });
  assert.deepEqual(bare.parts, { endpoint: 2, vault: 5, quota: 4, probe: 2 });
  assert.equal(bare.atMost, true);
});

test('the output says what was read at which block, and never "safe", a bare OK or a distance', async () => {
  const { out } = await cli('monitor-challenge', []);
  assert.match(out, /^Sponsor 0xfa219F1493D5ee63cEbC266327E40F0A299D431B$/m);
  assert.match(
    out,
    /^Endpoint {3}read at block 34,341,078 from atlantic\.dplabs-internal\.com, chain 688689$/m,
  );
  assert.match(
    out,
    /^Settings {3}same as the baseline of block 34341061 \(2026-12-10\): 14 pinned, read at block 34,341,078$/m,
  );
  assert.match(
    out,
    /^Admission {2}admitted at block 34,341,078: the node's funding checks passed for an empty call from a to itself \(36,866 gas, 2 gwei\)\. That is not your request: only its gas and fee were given\. Admission is judged before willPay, so this holds for the vault's funding checks at that gas and fee, and for nothing more\. This says nothing about the next block, and nothing about whether willPay approves your request \(use check\)\.$/m,
  );
  assert.match(
    out,
    /409\.997157045 PROS locked at block 34,341,078, 9\.997157045 PROS above your floor of 400 PROS; maximum gas price 20 gwei; no withdrawal pending/,
  );
  assert.match(
    out,
    /a 0\.016684896 PROS: 226 more requests of 0\.000073732 PROS \(36,866 gas x 2 gwei, rounded down\)/,
  );
  assert.match(out, /^Exit 0:/m);
  assert.doesNotMatch(out, /\bsafe\b|\bOK\b/i);
  assert.ok(!out.includes(String.fromCharCode(0x2014)));
  // The only sentence about the water level says it cannot be read.
  const water = out.split('\n').filter((l) => /water level/i.test(l));
  assert.equal(water.length, 1);
  assert.match(
    water[0] as string,
    /does not let anyone read the water level, so no distance to it is stated/,
  );
  // Every forecast line carries the shared-vault sentence.
  const forecast = out.split('\n').filter((l) => l.startsWith('Forecast'));
  assert.equal(forecast.length, 1);
  assert.ok((forecast[0] as string).endsWith(SHARED_SLOPE));
});

test('exit 13 when an account can send fewer requests than the minimum, and the line says which', async () => {
  const r = await cli('monitor-challenge', ['--min-runway', '100']);
  assert.equal(r.code, MONITOR_EXIT.runway);
  assert.match(
    r.out,
    /c 0 PROS: 0 more requests of 0\.000073732 PROS .*; ALERT: fewer than your minimum of 100/,
  );
  assert.match(r.out, /^Exit 13:/m);
});

test('JSON lines: one object a line, common fields, bigints as strings, a summary last', async () => {
  const r = await cli('monitor-challenge', ['--json']);
  assert.equal(r.code, 0);
  const lines = jsonOf(r.out);
  assert.deepEqual(
    lines.map((l) => l.check),
    [
      'endpoint',
      'settings',
      'admission',
      'vault',
      'quota',
      'quota',
      'quota',
      'forecast',
      'summary',
    ],
  );
  for (const l of lines) {
    assert.equal(l.schema, 1);
    assert.equal(l.sponsor, CHALLENGE);
    assert.equal(l.host, 'atlantic.dplabs-internal.com');
    assert.equal(l.block, '34341078');
  }
  const vault = lines.find((l) => l.check === 'vault') as Record<string, unknown>;
  assert.equal(vault.locked, '409997157045000000000');
  assert.equal(vault.waterLevel, 'not readable');
  const a = lines.find((l) => l.account === 'a') as Record<string, unknown>;
  assert.deepEqual(
    [a.remaining, a.reservation, a.runway],
    ['16684896000000000', '73732000000000', 226],
  );
  const admission = lines.find((l) => l.check === 'admission') as Record<string, unknown>;
  assert.match(String(admission.text), /^admitted at block 34,341,078:/);
  assert.equal(admission.answer, 'admitted');
  assert.deepEqual((lines.at(-1) as Record<string, unknown>).alerts, []);
  assert.equal(r.out.split('\n').filter(Boolean).length, lines.length);
});

test('with a baseline that differs, exit 10 names each pin: was, now (constructed owner)', async () => {
  const stranger = `0x${'ab'.repeat(20)}`;
  const r = await cli('monitor-challenge', [], ownerIs(stranger));
  assert.equal(r.code, MONITOR_EXIT.settingsChanged);
  assert.match(
    r.out,
    /1 of 14 pinned differ from the baseline of block 34341061 \(2026-12-10\), read at block 34,341,078:/,
  );
  assert.match(
    r.out,
    /CHANGED: owner\(\) was 0x281bb93bcc7d529d792ac557f4fe3f36813f2dd7, now 0xabababababababababababababababababababab/,
  );
  assert.match(r.out, /^Exit 10:/m);
});

test('a changed code hash is a drift too, and a proxy that appears is one (constructed)', async () => {
  const tamper: Tamper = (method, params) =>
    method === 'eth_getProof' && String(params[0]).toLowerCase() === CHALLENGE.toLowerCase()
      ? { result: { balance: '0x0', nonce: '0x0', codeHash: `0x${'11'.repeat(32)}` } }
      : undefined;
  const r = await cli('monitor-challenge', [], tamper);
  assert.equal(r.code, 10);
  assert.match(
    r.out,
    /CHANGED: sponsor\.codeHash was 0xf40898d6\.\.\.52692e, now 0x11111111\.\.\.111111/,
  );
  const baseline = parseBaseline(
    readFileSync(join(root, 'test/baselines/baseline-challenge.json'), 'utf8'),
    'b',
  );
  const drift = compareBaseline(baseline, {
    ...baseline.pins,
    'sponsor.implementationCodeHash': '0x01',
  });
  assert.deepEqual(drift, [{ pin: 'sponsor.implementationCodeHash', was: null, now: '0x01' }]);
});

test("the vault against the floor: below it is exit 12 (the floor is the user's, not the chain's)", async () => {
  const r = await cli('monitor-challenge', ['--floor', '500 PROS', '--history', '8000']);
  assert.equal(r.code, MONITOR_EXIT.vault);
  assert.match(
    r.out,
    /ALERT: the vault holds 409\.997157045 PROS, 90\.002842955 PROS below your floor of 500 PROS/,
  );
  // Below the floor there is no forecast to give.
  assert.match(
    r.out,
    /Forecast: not given, the vault \(409\.997157045 PROS\) is not above your floor of 500 PROS\./,
  );
});

test('a pending withdrawal is an alert whatever the floor, with its ready block (constructed vaultStatus)', async () => {
  const tamper: Tamper = (method, params) => {
    const call = params[0] as { to?: string; data?: string } | undefined;
    if (method !== 'eth_call' || call?.data !== '0x24a8166e') return undefined;
    const word = (n: bigint) => n.toString(16).padStart(64, '0');
    return {
      result: `0x${word(409_997_157_045_000_000_000n)}${word(20n * GWEI)}${word(3n * 10n ** 18n)}${word(34_342_000n)}`,
    };
  };
  const r = await cli('monitor-challenge', [], tamper);
  assert.equal(r.code, 12);
  assert.match(r.out, /ALERT: a withdrawal of 3 PROS is pending, claimable from block 34,342,000/);
});

test('with several alerts the lowest code wins, and every alert is listed (constructed)', async () => {
  const r = await cli(
    'monitor-challenge',
    ['--json', '--floor', '500 PROS', '--min-runway', '100'],
    ownerIs(`0x${'ab'.repeat(20)}`),
  );
  assert.equal(r.code, 10);
  const summary = jsonOf(r.out).at(-1) as {
    exit: number;
    alerts: { check: string; code: number }[];
  };
  assert.equal(summary.exit, 10);
  assert.deepEqual(
    summary.alerts.map((a) => [a.check, a.code]),
    [
      ['settings', 10],
      ['vault', 12],
      ['quota', 13],
    ],
  );
});

test('an alert outranks something unreadable, and unreadable alone is exit 3 (constructed)', async () => {
  const odd: Tamper = (method, params) =>
    method === 'eth_call' && (params[0] as { type?: string }).type === '0x53'
      ? {
          error: {
            code: -32000,
            message: 'constructed: something the node says that is not a refusal',
          },
        }
      : undefined;
  const alone = await cli('monitor-challenge', [], odd);
  assert.equal(alone.code, MONITOR_EXIT.cannotJudge);
  assert.match(
    alone.out,
    /Admission {2}could not tell at block 34,341,078: the node answered "constructed: something the node says that is not a refusal \(code -32000\)"/,
  );
  const both = await cli('monitor-challenge', ['--floor', '500 PROS'], odd);
  assert.equal(both.code, MONITOR_EXIT.vault);
});

test('a wrong chain stops the run (exit 3, constructed chain id)', async () => {
  const r = await cli('monitor-challenge', [], (m) =>
    m === 'eth_chainId' ? { result: '0x1' } : undefined,
  );
  assert.equal(r.code, 3);
  assert.match(r.err, /atlantic\.dplabs-internal\.com is chain 1, not Pharos Atlantic \(688689\)/);
});

// ---- the probe

test('the node refuses a max fee above the vault cap with 165: exit 11, and the vault alert beside it', async () => {
  const r = await cli('monitor-refused', ['--json']);
  assert.equal(r.code, MONITOR_EXIT.notAdmitted);
  const lines = jsonOf(r.out);
  const admission = lines.find((l) => l.check === 'admission') as Record<string, unknown>;
  assert.equal(admission.code, 165);
  assert.match(
    String(admission.text),
    /^NOT admitted at block 34,340,176: 165, the request's max fee is above the vault's maximum gas price, or the payer has no funded vault \(the vault's maximum is 20 gwei\), for a's request \(a call to 0x8C8bd92385A2945b1C9Dc3e6E33b4b24E09c0983 with 36 bytes of data; 36,866 gas, 21 gwei\)\.$/,
  );
  const summary = lines.at(-1) as { alerts: { code: number }[] };
  assert.deepEqual(
    summary.alerts.map((a) => a.code),
    [11, 12],
  );
  assert.equal(r.requests, 10);
});

test('164 and 166 read as the node says them (constructed answers: no live sponsor is in either state)', async () => {
  const water = await cli('monitor-refused', ['--max-fee', '2 gwei'], refuse(164));
  assert.equal(water.code, 11);
  assert.match(
    water.out,
    /NOT admitted at block 34,340,176: 164, the vault is below the water level, which the chain does not let anyone read, for a's request/,
  );
  const pending = await cli('monitor-refused', ['--max-fee', '2 gwei'], refuse(166));
  assert.match(
    pending.out,
    /NOT admitted at block 34,340,176: 166, a withdrawal is pending on the vault/,
  );
});

test('without a sender the probe is not run, and that is not an alert', async () => {
  const r = await cli('monitor-challenge', ['--probe-from', 'a']);
  assert.equal(r.code, 0);
  const none = await cli('monitor-scenario', ['--json']);
  assert.equal(none.code, 0);
  // A scenario file's step names its sender, so there the probe runs, with the step's request.
  const lines = jsonOf(none.out);
  const admission = lines.find((l) => l.check === 'admission') as Record<string, unknown>;
  assert.equal(admission.answer, 'admitted');
  assert.equal(admission.gas, '53477');
  // A scenario step is the user's own request: the line says what it is, and calls it theirs.
  assert.match(
    String(admission.text),
    /^admitted at block 34,340,534: the node's funding checks passed for A's request \(a call to 0x8C8bd92385A2945b1C9Dc3e6E33b4b24E09c0983 with 36 bytes of data; 53,477 gas, 2 gwei\)\. This says nothing about the next block, and nothing about whether willPay approves it \(use check\)\.$/,
  );
  assert.deepEqual(admission.probed, {
    from: '0xbC90048754D1De57D46b6A74dab2D39E4d68Fe37',
    to: '0x8C8bd92385A2945b1C9Dc3e6E33b4b24E09c0983',
    dataBytes: 36,
    yours: true,
  });
  const bare = await run(['monitor', CHALLENGE, '--gas', '36866', '--max-fee', '2 gwei'], {
    out: () => undefined,
    err: () => undefined,
    env: {},
    color: false,
    rpc: counted('monitor-refused').rpc,
  });
  assert.equal(bare, 0);
});

test('the scenario file gives the sponsor, the senders of its steps and the request of one', async () => {
  const r = await cli('monitor-scenario');
  assert.equal(r.code, 0);
  assert.equal(r.requests, 10);
  assert.match(
    r.out,
    /^Quota {6}A 0\.016684896 PROS: 156 more requests of 0\.000106954 PROS \(53,477 gas x 2 gwei, rounded down\)$/m,
  );
  assert.doesNotMatch(r.out, /\bapp\b.*PROS/);
  assert.match(r.out, /^Settings {3}not run: give --baseline/m);
});

// ---- a sponsor with other getters

test('FaucetSponsor has no paused() or vaultStatus(): the baseline lists what answered, and a run reads only that', async () => {
  const baseline = JSON.parse(
    readFileSync(join(root, 'test/baselines/baseline-faucet.json'), 'utf8'),
  ) as Baseline;
  assert.deepEqual(baseline.views, ['owner()', 'registry()']);
  assert.equal(
    baseline.quotaView?.view,
    'allowanceOf(address) returns (uint256 remaining, uint256 period)',
  );
  const r = await cli('monitor-faucet', ['--json']);
  assert.equal(r.code, 0);
  assert.equal(r.requests, 19);
  const lines = jsonOf(r.out);
  assert.equal((lines.at(-1) as { planned: number }).planned, 19);
  const vault = lines.find((l) => l.check === 'vault') as Record<string, unknown>;
  // Through the registry: its maximum gas price came from the storage slot of the access list.
  assert.equal(vault.maxGasPrice, '20000000000');
  assert.equal((lines.find((l) => l.check === 'settings') as { pinned: number }).pinned, 10);
});

// ---- baselines

test('--write-baseline pins, sorted and byte-stable, and refuses to overwrite', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'wontpay-baseline-'));
  try {
    const first = await cli('monitor-baseline-challenge', [], undefined, tmp);
    assert.equal(first.code, 0);
    assert.equal(first.requests, 19);
    const written = readFileSync(join(tmp, 'baseline.json'), 'utf8');
    const stored = readFileSync(join(root, 'test/baselines/baseline-challenge.json'), 'utf8');
    const day = (t: string) => t.replace(/"madeAt": "[^"]+"/, '"madeAt": "-"');
    assert.equal(day(written), day(stored));
    assert.equal(written, baselineText(parseBaseline(written, 'written')));
    const keys = Object.keys(JSON.parse(written).pins);
    assert.deepEqual(keys, [...keys].sort());
    // A second run asks nothing and leaves the file as it was.
    const second = await cli('monitor-baseline-challenge', [], undefined, tmp);
    assert.equal(second.code, 2);
    assert.match(second.err, /already exists and is not overwritten/);
    assert.equal(second.requests, 0);
    assert.equal(readFileSync(join(tmp, 'baseline.json'), 'utf8'), written);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('a baseline file that is not one, or is for another sponsor, is refused before anything is read (constructed)', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'wontpay-baseline-'));
  try {
    const bad = join(tmp, 'bad.json');
    writeFileSync(bad, '{"schemaVersion": 2}');
    const r = await cli('monitor-challenge', ['--baseline', bad]);
    assert.equal(r.code, 2);
    assert.match(r.err, /is not a monitor baseline: its schemaVersion is not 1/);
    assert.equal(r.requests, 0);
    const other = join(tmp, 'faucet.json');
    writeFileSync(other, readFileSync(join(root, 'test/baselines/baseline-faucet.json')));
    const wrong = await cli('monitor-challenge', ['--baseline', other]);
    assert.equal(wrong.code, 2);
    assert.match(
      wrong.err,
      /The baseline is for 0x0873E89858D3B08da1B7Bd63a8846a12FfdB1356, not 0xfa21/,
    );
    assert.equal(wrong.requests, 0);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('compareBaseline lists a changed, a missing and a new pin in order (constructed)', () => {
  const b = parseBaseline(
    readFileSync(join(root, 'test/baselines/baseline-faucet.json'), 'utf8'),
    'f',
  );
  const now: Record<string, string> = { ...b.pins, 'view.owner()': '0x01' };
  delete now['vault.maxGasPrice'];
  assert.deepEqual(
    compareBaseline(b, now).map((d) => d.pin),
    ['vault.maxGasPrice', 'view.owner()'],
  );
  assert.deepEqual(compareBaseline(b, b.pins), []);
});

// ---- the limits of the command line

test('the cost is printed before reading, and --max-requests refuses a run above it, so cron is never interactive', async () => {
  const over = await cli('monitor-challenge', ['--max-requests', '30']);
  assert.equal(over.code, 2);
  assert.match(over.err, /planned at 38 requests, above --max-requests 30/);
  assert.equal(over.requests, 0);
  // Asked to run without a prompt: nothing is ever asked on standard input.
  const fine = await cli('monitor-challenge', ['--max-requests', '38']);
  assert.equal(fine.code, 0);
  assert.match(fine.err, /^wontpay monitor: planned 38 requests/);
});

test('usage errors are exit 2 and ask nothing of the node', async () => {
  const bad: [string[], RegExp][] = [
    [['--history', '8000', '--floor', '0 PROS'], /--floor must be an amount/],
    [['--history', '8000'], /--history needs --floor/],
    [['--gas', '30000'], /--gas and --max-fee go together/],
    [['--probe-from', 'nobody', '--gas', '1', '--max-fee', '1 gwei'], /names no account/],
    [
      ['--window', '1..2', '--floor', '1 PROS'],
      /--window reads the past and takes none of --floor/,
    ],
    [
      ['--write-baseline', join(tmpdir(), 'wontpay-never-written.json'), '--floor', '1 PROS'],
      /--write-baseline only pins/,
    ],
    [['--warn-within', '3d'], /--warn-within needs --history and --floor/],
    [
      ['--history', '8000', '--floor', '1 PROS', '--warn-within', '3 days'],
      /--warn-within must be a time such as 90m, 36h or 3d/,
    ],
    [['--view', 'feeBps(uint256)'], /--view must be a getter with no arguments/],
    [['--quota', 'allowanceOf(address)'], /is not written as name\(address\) returns/],
    [['--max-requests', '0'], /--max-requests must be a whole number above 0/],
    [['--account', 'a=notanaddress'], /not a 20-byte address/],
    [['--no-such-flag'], /Unknown option/],
  ];
  for (const [extra, message] of bad) {
    const r = await bare(['monitor', CHALLENGE, ...extra]);
    assert.equal(r.code, 2, extra.join(' '));
    assert.match(r.err, message, extra.join(' '));
    assert.equal(r.requests, 0, extra.join(' '));
  }
  assert.equal(existsSync(join(tmpdir(), 'wontpay-never-written.json')), false);
  assert.equal((await bare(['monitor'])).code, 2);
});

test('--warn-within alerts with exit 14 when the fastest end of the forecast is within it', async () => {
  // 1,480 days is the fastest end of the recorded forecast.
  const near = await cli('monitor-challenge', ['--warn-within', '2000d']);
  assert.equal(near.code, MONITOR_EXIT.forecast);
  assert.match(near.out, /ALERT: at the fastest rate that is within your 2,000 days\./);
  const far = await cli('monitor-challenge', ['--warn-within', '100d']);
  assert.equal(far.code, 0);
});

test('--from-size reads the advice of a size report and refuses anything else (constructed files)', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'wontpay-size-'));
  try {
    const file = (name: string, body: unknown) => {
      const path = join(tmp, name);
      writeFileSync(path, JSON.stringify(body));
      return path;
    };
    const sized = (sponsor: string, status = 'sized') => ({
      command: 'size',
      report: {
        status,
        sponsor,
        sender: '0xbC90048754D1De57D46b6A74dab2D39E4d68Fe37',
        block: { number: '1' },
        advice: status === 'sized' ? { gasLimit: '36866', maxFeePerGas: '2000000000' } : null,
      },
    });
    const refused: [string, RegExp][] = [
      [file('other.json', { command: 'check' }), /is not the output of size --json/],
      [file('unsized.json', sized(CHALLENGE, 'no-limit-works')), /holds no sizing advice/],
      [
        file('wrong.json', sized('0x0873E89858D3B08da1B7Bd63a8846a12FfdB1356')),
        /was sized for another sponsor/,
      ],
    ];
    for (const [path, message] of refused) {
      const r = await cli('monitor-challenge', ['--from-size', path]);
      assert.equal(r.code, 2);
      assert.match(r.err, message);
      assert.equal(r.requests, 0);
    }
    const bad = join(tmp, 'not-json.json');
    writeFileSync(bad, 'nope');
    assert.match((await cli('monitor-challenge', ['--from-size', bad])).err, /is not JSON/);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('the real size report of pack 08 gives the probe its sender, gas and fee', async () => {
  const r = await cli('monitor-challenge', ['--json']);
  const admission = jsonOf(r.out).find((l) => l.check === 'admission') as Record<string, unknown>;
  assert.equal(admission.sender, '0xbC90048754D1De57D46b6A74dab2D39E4d68Fe37');
  assert.equal(admission.gas, '36866');
  assert.equal(admission.maxFeePerGas, '2000000000');
});

// ---- the library's small parts

test('runway is whole requests, rounded down, and reservation is gas times max fee', () => {
  assert.equal(reservationOf({ gas: 36_866n, maxFeePerGas: 2n * GWEI }), 73_732_000_000_000n);
  assert.equal(runway(16_684_896_000_000_000n, 73_732_000_000_000n), 226n);
  assert.equal(runway(73_731_999_999_999n, 73_732_000_000_000n), 0n);
  assert.equal(runway(1n, 0n), null);
});

test("the exit codes are the design's", () => {
  assert.deepEqual(MONITOR_EXIT, {
    ok: 0,
    usage: 2,
    cannotJudge: 3,
    rpc: 4,
    settingsChanged: 10,
    notAdmitted: 11,
    vault: 12,
    runway: 13,
    forecast: 14,
  });
});

test('QuotaReserved is the signature the kit emits', () => {
  assert.equal(
    QUOTA_RESERVED,
    '0x4efe7c07b1c032b2c32c584cfba83ea44201aebdfc312825258a9961cceba599',
  );
});

// ---- the past: windows, from pinned reads

test('windows never pass 1,000 blocks, are contiguous, and end exactly where asked', () => {
  const b = boundaries(34_312_425n, 34_333_687n);
  assert.equal(b.length, 23);
  assert.equal(b[0], 34_312_425n);
  assert.equal(b.at(-1), 34_333_687n);
  for (let i = 1; i < b.length; i++) assert.ok((b[i] as bigint) - (b[i - 1] as bigint) <= 1000n);
  assert.deepEqual(boundaries(10n, 1010n), [10n, 1010n]);
  assert.deepEqual(boundaries(10n, 1011n), [10n, 1010n, 1011n]);
  const back = boundariesBack(1_000_000n, 8);
  assert.deepEqual([back[0], back.at(-1), back.length], [992_000n, 1_000_000n, 9]);
  assert.equal(planWindow(34_312_425n, 34_333_687n), 69);
});

test('the window run: 69 requests, the fall by window, and no registry event at all', async () => {
  const r = await cli('monitor-window-challenge', ['--json']);
  assert.equal(r.code, 0);
  assert.equal(r.requests, 69);
  const lines = jsonOf(r.out);
  assert.equal(lines.length, 23);
  const summary = lines.at(-1) as Record<string, unknown>;
  assert.deepEqual([summary.windows, summary.fall, summary.requests], [22, '616589000000000', 69]);
  assert.ok(lines.slice(0, -1).every((l) => (l.registryEvents as unknown[]).length === 0));
  const human = await cli('monitor-window-challenge');
  assert.match(
    human.out,
    /Vault 409\.997842133 PROS at block 34,312,425, 409\.997225544 PROS at block 34,333,687: fell 0\.000616589 PROS\./,
  );
  assert.match(human.out, /no probe, so nothing here says what the node would admit now/);
  assert.doesNotMatch(human.out.replace(CHALLENGE, ''), /0x[0-9a-fA-F]{40}/);
});

test('--window takes a span of two block numbers that ends after it starts', async () => {
  for (const bad of ['34312425', '34333687..34312425', 'a..b']) {
    const r = await cli('monitor-window-challenge', ['--window', bad]);
    assert.equal(r.code, 2, bad);
    assert.match(r.err, /--window must/, bad);
  }
});

test('over our packs: the fall is our fees plus the rest, and the rest is in the windows where others reserved', async () => {
  const file = await build();
  assert.equal(
    render(file),
    readFileSync(join(root, 'evidence/challenge/monitor-window.json'), 'utf8'),
  );
  assert.equal(FIXTURE, 'monitor-window-challenge');
  const t = file.totals;
  assert.equal(t.fall, '616589000000000');
  assert.equal(t.ourFees, '239828000000000');
  assert.equal(t.rest, '376761000000000');
  assert.equal(BigInt(t.fall), BigInt(t.ourFees) + BigInt(t.rest));
  assert.deepEqual(
    [t.windows, t.windowsWithFall, t.windowsWithRest, t.registryEvents],
    [22, 8, 4, 0],
  );
  assert.deepEqual(
    [
      t.reservations,
      t.ourReservations,
      t.otherReservations,
      t.otherReservationsInRestWindows,
      t.otherSenders,
    ],
    [19, 8, 11, 11, 10],
  );
  // Our seven sponsor-paid transactions, from the packs' receipts.
  assert.equal(file.ourTransactions.length, 7);
  assert.equal(
    file.ourTransactions.reduce((s, o) => s + BigInt(o.fee), 0n),
    BigInt(t.ourFees),
  );
  // No window with a rest lacks another sender, and no other window has one.
  for (const w of file.windows) {
    assert.equal(BigInt(w.rest) > 0n, w.sponsorEvents.others > 0, `${w.start} to ${w.end}`);
  }
  // Nothing in the file names an address but the sponsor's: no other sender is kept.
  const addresses = JSON.stringify(file).match(/0x[0-9a-fA-F]{40}(?![0-9a-fA-F])/g) ?? [];
  assert.ok(addresses.every((a) => a.toLowerCase() === file.sponsor.toLowerCase()));
});

test('the library counts its own requests too: windows, and a refused wide range (constructed)', async () => {
  const { rpc, sent } = counted('monitor-window-challenge');
  const report = await monitorWindow(rpc, {
    sponsor: CHALLENGE,
    from: 34_312_425n,
    to: 34_333_687n,
  });
  assert.equal(report.requests, 69);
  assert.equal(sent(), 69);
  assert.equal(windowLines(report).length, 23);
  // The node's own words for a range above 1,000 blocks, as measured 2026-12-10; the run never asks one.
  const refused = createRpc({
    transport: {
      host: 'test',
      async send(method, params) {
        if (method === 'eth_getLogs') {
          const f = params[0] as { fromBlock: string; toBlock: string };
          const width = BigInt(f.toBlock) - BigInt(f.fromBlock) + 1n;
          assert.ok(width <= 1000n, `asked for ${width} blocks`);
        }
        return { result: '0x0' };
      },
    },
  });
  await assert.rejects(monitorWindow(refused, { sponsor: CHALLENGE, from: 1n, to: 2_500n }));
});

test('the library: monitor() on the recorded run equals the CLI, and jsonLines is its lines', async () => {
  const baseline = parseBaseline(
    readFileSync(join(root, 'test/baselines/baseline-challenge.json'), 'utf8'),
    'b',
  );
  const a = '0xbC90048754D1De57D46b6A74dab2D39E4d68Fe37';
  const accounts = [
    { name: 'a', address: a as `0x${string}` },
    { name: 'b', address: '0xB04977D980649AF3Ee1C53171980Bbfa281b3900' as `0x${string}` },
    { name: 'c', address: '0xc4A8bd7E88F27C4d1DF214BDC3464e2dDf00A56a' as `0x${string}` },
  ];
  const { rpc } = counted('monitor-challenge');
  const report = await monitor(rpc, {
    sponsor: CHALLENGE,
    baseline,
    accounts,
    floor: 400n * 10n ** 18n,
    history: 8,
    size: {
      gas: 36_866n,
      maxFeePerGas: 2n * GWEI,
      label: 'test',
      sender: accounts[0] as (typeof accounts)[0],
    },
  });
  assert.equal(report.exit, 0);
  assert.equal(report.requests, 38);
  assert.equal(
    report.checks.reduce((s, c) => s + c.requests, 0),
    38,
  );
  const cli1 = (await cli('monitor-challenge', ['--json'])).out;
  assert.equal(`${jsonLines(report).join('\n')}\n`, cli1);
});

// ---- the admission line says what was probed

test('with --from-size the probe is a stand-in, and the line and the JSON say so', async () => {
  const r = await cli('monitor-challenge', ['--json']);
  const admission = jsonOf(r.out).find((l) => l.check === 'admission') as Record<string, unknown>;
  assert.deepEqual(admission.probed, {
    from: '0xbC90048754D1De57D46b6A74dab2D39E4d68Fe37',
    to: '0xbC90048754D1De57D46b6A74dab2D39E4d68Fe37',
    dataBytes: 0,
    yours: false,
  });
  assert.match(String(admission.text), /an empty call from a to itself \(36,866 gas, 2 gwei\)/);
  assert.match(String(admission.text), /That is not your request/);
  assert.doesNotMatch(String(admission.text), /a's request/);
});

test("a target without data, or data without a target, is still not the user's request", async () => {
  // Constructed command lines over the recorded run, with the node's answer constructed too:
  // only the wording is asked about.
  const app = '0x8C8bd92385A2945b1C9Dc3e6E33b4b24E09c0983';
  const to = await cli('monitor-challenge', ['--to', app], refuse(165));
  assert.match(to.out, new RegExp(`for a call from a to ${app} with no data \\(36,866 gas`));
  assert.match(to.out, /That is not your request/);
  const data = await cli('monitor-challenge', ['--data', '0xa444f5e9'], refuse(165));
  assert.match(data.out, /for a call from a to itself with 4 bytes of data \(36,866 gas/);
  assert.match(data.out, /That is not your request/);
  const both = await cli('monitor-challenge', ['--to', app, '--data', '0xa444f5e9'], refuse(165));
  assert.match(both.out, new RegExp(`for a's request \\(a call to ${app} with 4 bytes of data;`));
  assert.doesNotMatch(both.out, /That is not your request/);
});
