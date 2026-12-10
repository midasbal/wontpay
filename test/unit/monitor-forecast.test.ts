// The forecast is a pure function of the series it is given. Every series here is constructed
// (numbers chosen so the answer can be worked out by hand), except the last test, which reads the
// recorded windows of our own packs (test/fixtures/monitor-window-challenge.json).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  type Forecast,
  forecast,
  MINIMUM_CLEAN_WINDOWS,
  monitorWindow,
  SHARED_SLOPE,
  spanText,
  type WindowRead,
} from '../../src/core/index.ts';
import { loadFixture, replayRpc } from '../helpers/fixtures.ts';

const PROS = 10n ** 18n;
const BASE = 10_000_000n;
const TOPIC = `0xd4665e30${'0'.repeat(56)}` as const;

/** Windows of 1,000 blocks that fall by `falls` (in PROS), ending at `end` PROS. */
function series(falls: number[], end: bigint, events: Record<number, string> = {}): WindowRead[] {
  let after = end;
  const rows: WindowRead[] = [];
  for (let i = falls.length - 1; i >= 0; i--) {
    const before = after + BigInt(Math.round((falls[i] as number) * 1000)) * (PROS / 1000n);
    rows.unshift({
      start: BASE + BigInt(i) * 1000n,
      end: BASE + BigInt(i + 1) * 1000n,
      lockedStart: before,
      lockedEnd: after,
      events: events[i]
        ? [{ block: BASE + BigInt(i) * 1000n + 5n, topic0: events[i] as string }]
        : [],
    });
    after = before;
  }
  return rows;
}

/** One second a block. */
const input = (windows: WindowRead[], floor: bigint) => ({
  windows,
  floor,
  startTime: 0n,
  endTime: BigInt(windows.length) * 1000n,
});

function kind<K extends Forecast['kind']>(f: Forecast, k: K): Extract<Forecast, { kind: K }> {
  assert.equal(f.kind, k, f.text);
  return f as Extract<Forecast, { kind: K }>;
}

test('a range from the fastest and the slowest window, against the floor, rounded down (constructed)', () => {
  // 8 windows, each falling by 1 or 2 PROS; 1,000 PROS above the floor; one second a block.
  const f = kind(
    forecast(input(series([1, 1, 2, 1, 2, 1, 1, 2], 1100n * PROS), 100n * PROS)),
    'range',
  );
  assert.equal(f.fastest, 2n * PROS);
  assert.equal(f.slowest, 1n * PROS);
  assert.equal(f.clean, 8);
  assert.equal(f.fell, 8);
  // 1,000 PROS at 2 PROS per 1,000 blocks is 500,000 blocks, 500,000 s: 5.78 days, rounded down.
  assert.equal(f.shortestSeconds, 500_000n);
  assert.equal(f.longestSeconds, 1_000_000n);
  assert.match(
    f.text,
    /^Forecast, from 8 windows of 1,000 blocks \(blocks 10,000,000 to 10,008,000, about 2 hours\):/,
  );
  assert.match(
    f.text,
    /the vault fell in every one, by 2 PROS at most and 1 PROS at least per window\./,
  );
  assert.match(
    f.text,
    /Against your floor of 100 PROS \(1000 PROS away\), at those rates it lasts between 5 days and 11 days\./,
  );
  assert.ok(f.text.endsWith(SHARED_SLOPE));
});

test('when a window did not fall there is no upper bound, and it says so (constructed)', () => {
  const f = kind(
    forecast(input(series([0, 0, 2, 0, 1, 0, 0, 0], 1100n * PROS), 100n * PROS)),
    'range',
  );
  assert.equal(f.fell, 2);
  assert.equal(f.slowest, 0n);
  assert.equal(f.longestSeconds, null);
  assert.match(
    f.text,
    /the vault fell in 2 of them, by 2 PROS at most and 0 at least per window\./,
  );
  assert.match(
    f.text,
    /at the fastest rate it lasts at least 5 days; there is no upper bound, because the vault did not fall in every window\./,
  );
  assert.ok(f.text.endsWith(SHARED_SLOPE));
});

test('time left is rounded down, never up (constructed)', () => {
  // 1 PROS a window and one second a block: H PROS above the floor lasts H x 1,000 seconds.
  const lasts = (milliPros: bigint) => {
    const shift = milliPros * (PROS / 1000n);
    const rows = series([1, 1, 1, 1, 1, 1, 1, 1], 1n * PROS).map((w) => ({
      ...w,
      lockedStart: w.lockedStart + shift,
      lockedEnd: w.lockedEnd + shift,
    }));
    const f = kind(forecast(input(rows, 1n * PROS)), 'range');
    assert.ok(f.text.includes(`between ${spanText(f.shortestSeconds)} and`), f.text);
    return spanText(f.shortestSeconds);
  };
  assert.equal(lasts(172_799n), '47 hours');
  assert.equal(lasts(172_800n), '2 days');
  assert.equal(lasts(7_199n), '119 minutes');
  assert.equal(lasts(7_200n), '2 hours');
  assert.equal(lasts(59n), 'less than a minute');
  assert.equal(lasts(60n), '1 minute');
});

test('spanText: minutes below two hours, hours below 48, else days; always down', () => {
  const cases: [bigint, string][] = [
    [0n, 'less than a minute'],
    [59n, 'less than a minute'],
    [60n, '1 minute'],
    [7199n, '119 minutes'],
    [7200n, '2 hours'],
    [172_799n, '47 hours'],
    [172_800n, '2 days'],
    [86_400n * 3n - 1n, '2 days'],
    [86_400n * 2800n, '2,800 days'],
  ];
  for (const [seconds, text] of cases) assert.equal(spanText(seconds), text);
});

test('fewer than 8 clean windows is "not enough history", and says why (constructed)', () => {
  assert.equal(MINIMUM_CLEAN_WINDOWS, 8);
  const seven = kind(
    forecast(input(series([1, 1, 1, 1, 1, 1, 1], 1100n * PROS), 100n * PROS)),
    'not-enough',
  );
  assert.equal(seven.clean, 7);
  assert.match(
    seven.text,
    /^Not enough history: 7 clean windows of 1,000 blocks read, 8 are needed\. No forecast\.$/,
  );
  // Eight windows read, one holds a registry event: seven are clean, and the event is listed.
  const withEvent = kind(
    forecast(input(series([1, 1, 1, 1, 1, 1, 1, 1], 1100n * PROS, { 3: TOPIC }), 100n * PROS)),
    'not-enough',
  );
  assert.equal(withEvent.clean, 7);
  assert.match(
    withEvent.text,
    /\(1 excluded: a registry event in blocks 10,003,001 to 10,004,000 \(topic 0xd4665e30\.\.\.\)\)/,
  );
  // The event excludes the window even though the balance fell in it.
  assert.equal(withEvent.excluded[0]?.reason, 'event');
});

test('a window where the balance rose with no event is excluded too (constructed)', () => {
  const rows = series([1, 1, 1, 1, 1, 1, 1, 1, 1], 1100n * PROS);
  const w = rows[4] as WindowRead;
  rows[4] = { ...w, lockedEnd: w.lockedStart + 5n };
  const f = kind(forecast(input(rows, 100n * PROS)), 'range');
  assert.equal(f.clean, 8);
  assert.equal(f.windows, 9);
  const few = kind(forecast(input(rows.slice(0, 8), 100n * PROS)), 'not-enough');
  assert.match(few.text, /the balance rose in blocks 10,004,001 to 10,005,000 with no event/);
});

test('a window shorter than 1,000 blocks is never counted as one (constructed)', () => {
  const rows = series([1, 1, 1, 1, 1, 1, 1, 1], 1100n * PROS);
  const last = rows[7] as WindowRead;
  rows[7] = { ...last, end: last.start + 262n };
  const f = kind(forecast(input(rows, 100n * PROS)), 'not-enough');
  assert.equal(f.clean, 7);
  assert.match(f.text, /are fewer than 1,000/);
});

test('a vault that did not fall says so and gives no rate (constructed)', () => {
  const f = kind(
    forecast(input(series([0, 0, 0, 0, 0, 0, 0, 0], 1100n * PROS), 100n * PROS)),
    'no-fall',
  );
  assert.match(
    f.text,
    /^The vault did not fall in any of 8 clean windows \(blocks 10,000,000 to 10,008,000, about 2 hours\)\. There is no rate to forecast from, and that says nothing about the future\./,
  );
  assert.ok(f.text.endsWith(SHARED_SLOPE));
});

test('a vault at or below the floor gets no forecast (constructed)', () => {
  const f = kind(
    forecast(input(series([1, 1, 1, 1, 1, 1, 1, 1], 100n * PROS), 100n * PROS)),
    'below-floor',
  );
  assert.match(f.text, /not above your floor of 100 PROS/);
  assert.equal(forecast(input([], 1n)).kind, 'not-run');
});

test('a burst gives a wide range, not a point (constructed)', () => {
  // One window 70 times the others, as FaucetSponsor's series showed over 10,000 blocks.
  const f = kind(
    forecast(input(series([1, 1, 1, 70, 1, 1, 1, 1], 1100n * PROS), 100n * PROS)),
    'range',
  );
  assert.equal(f.fastest, 70n * PROS);
  assert.equal(f.slowest, 1n * PROS);
  assert.ok(f.longestSeconds !== null && f.longestSeconds / f.shortestSeconds === 70n);
});

test('no forecast sentence gives a date, a percentage, "safe" or a distance to the water level', () => {
  const all = [
    forecast(input(series([1, 2, 1, 1, 2, 1, 1, 2], 1100n * PROS), 100n * PROS)),
    forecast(input(series([0, 0, 0, 0, 0, 0, 0, 0], 1100n * PROS), 100n * PROS)),
    forecast(input(series([1, 1, 1], 1100n * PROS), 100n * PROS)),
    forecast(input(series([1, 1, 1, 1, 1, 1, 1, 1], 100n * PROS), 100n * PROS)),
  ];
  for (const f of all) {
    assert.doesNotMatch(f.text, /%|\d{4}-\d{2}-\d{2}|\bUTC\b|\bsafe\b|\bOK\b|water level/i, f.text);
    assert.ok(!f.text.includes(String.fromCharCode(0x2014)));
  }
  // The ones that give a rate or a time end with the shared-vault sentence.
  for (const f of all.filter((x) => x.kind === 'range' || x.kind === 'no-fall')) {
    assert.ok(f.text.endsWith(SHARED_SLOPE), f.text);
  }
});

test('on the recorded windows of our own packs: the fastest window is 0.000239763 PROS, the slowest 0', async () => {
  const report = await monitorWindow(replayRpc(loadFixture('monitor-window-challenge')), {
    sponsor: '0xfa219F1493D5ee63cEbC266327E40F0A299D431B',
    from: 34312425n,
    to: 34333687n,
  });
  // 21 whole windows, then one of 262 blocks.
  const whole = report.windows.slice(0, 21);
  const f = kind(
    forecast({
      windows: whole,
      floor: 400n * PROS,
      startTime: report.times.from,
      endTime: report.times.from + 21_000n,
    }),
    'range',
  );
  assert.equal(f.fastest, 239_763_000_000_000n);
  assert.equal(f.slowest, 0n);
  assert.equal(f.fell, 8);
  assert.match(f.text, /by 0\.000239763 PROS at most and 0 at least per window/);
  assert.match(f.text, /it lasts at least \d{3} days; there is no upper bound/);
});
