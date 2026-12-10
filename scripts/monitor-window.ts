/**
 * Writes evidence/challenge/monitor-window.json: the sponsor's vault over the blocks of our own
 * packs, window by window, with the part of its fall that is our sponsor-paid fees (from the packs'
 * receipts) and the rest, and what the registry and the sponsor's own events say about each window.
 *
 *   node scripts/monitor-window.ts           write the file
 *   node scripts/monitor-window.ts --check   say whether the file is what the recording and the packs give
 *
 * The reads are replayed from test/fixtures/monitor-window-challenge.json, recorded from the public
 * node by `node scripts/record-fixtures.ts monitor-window-challenge='["monitor", <sponsor>, "--window",
 * "<from>..<to>"]'` (69 requests). The span is the one between the first and the last snapshot of the
 * packs. Nothing here is typed in: the fees come from the receipts, the balances from the chain.
 */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { monitorWindow, type PackStep, type Plan, type Rpc } from '../src/core/index.ts';
import { readPack } from '../src/node/index.ts';
import { loadFixture, replayRpc } from '../test/helpers/fixtures.ts';

const root = join(import.meta.dirname, '..');
const FOLDER = 'evidence/challenge';
const FILE = join(root, FOLDER, 'monitor-window.json');
export const FIXTURE = 'monitor-window-challenge';

interface Snapshots {
  snapshots: { block: { number: string }; sponsor: { vault: { locked: string } } }[];
}
const snapshot = (name: string) =>
  (JSON.parse(readFileSync(join(root, FOLDER, name), 'utf8')) as Snapshots)
    .snapshots[0] as Snapshots['snapshots'][0];

interface Ours {
  pack: string;
  step: number;
  hash: string;
  block: bigint;
  fee: bigint;
  paidBy: string;
}

/** Every transaction of every pack with a receipt, with what the sponsor was charged for it. */
export function packTransactions(): Ours[] {
  const found: Ours[] = [];
  const packs = readdirSync(join(root, FOLDER), { withFileTypes: true })
    .filter((d) => d.isDirectory() && /^\d\d[a-z]?-/.test(d.name))
    .map((d) => d.name)
    .sort();
  for (const name of packs) {
    const files = readPack(join(root, FOLDER, name));
    const plan = JSON.parse(files['plan.json'] as string) as Plan;
    for (const i of plan.steps.keys()) {
      const step = JSON.parse(files[`steps/0${i + 1}.json`] as string) as PackStep;
      const receipt = step.observed.receipt;
      if (!receipt) continue;
      found.push({
        pack: name,
        step: i + 1,
        hash: step.txHash,
        block: BigInt(receipt.blockNumber),
        fee: BigInt(receipt.gasUsed) * BigInt(receipt.effectiveGasPrice),
        paidBy: step.observed.paidBy,
      });
    }
  }
  return found;
}

/** The sponsor, the span and the packs' own transactions: what any run of the window needs. */
export function packsSpan() {
  const [from, to] = [
    BigInt(snapshot('initial.json').block.number),
    BigInt(snapshot('after-08.json').block.number),
  ];
  const sponsor = (
    JSON.parse(readFileSync(join(root, FOLDER, '02-control-b', 'plan.json'), 'utf8')) as Plan
  ).sponsor as `0x${string}`;
  return { from, to, sponsor, ours: packTransactions() };
}

/**
 * The window over our packs from any node: the recording (to write the file) or the live one (to
 * reproduce it). What it returns is everything the file says that the chain says.
 */
export async function measure(rpc: Rpc) {
  const { from, to, sponsor, ours } = packsSpan();
  const report = await monitorWindow(rpc, {
    sponsor,
    from,
    to,
    separate: ours.map((o) => o.hash),
  });
  const paid = ours.filter((o) => o.paidBy === 'sponsor');
  let placed = 0;
  const windows = report.windows.map((w) => {
    const mine = paid.filter((o) => o.block > w.start && o.block <= w.end);
    placed += mine.length;
    const fees = mine.reduce((sum, o) => sum + o.fee, 0n);
    const fall = w.lockedStart - w.lockedEnd;
    if (fees > fall)
      throw new Error(`blocks ${w.start} to ${w.end}: our fees ${fees} are above the fall ${fall}`);
    return {
      start: w.start.toString(),
      end: w.end.toString(),
      lockedStart: w.lockedStart.toString(),
      lockedEnd: w.lockedEnd.toString(),
      fall: fall.toString(),
      ourFees: fees.toString(),
      rest: (fall - fees).toString(),
      registryEvents: w.events.length,
      sponsorEvents: {
        events: w.sponsor?.events ?? 0,
        reservations: w.sponsor?.reservations ?? 0,
        ours: w.sponsor?.separate ?? 0,
        others: w.sponsor?.others ?? 0,
        otherSenders: w.sponsor?.otherSenders ?? 0,
      },
    };
  });
  if (placed !== paid.length)
    throw new Error('a sponsor-paid transaction of the packs is outside the span');
  const sum = (pick: (w: (typeof windows)[0]) => bigint) =>
    windows.reduce((s, w) => s + pick(w), 0n);
  const restWindows = windows.filter((w) => BigInt(w.rest) > 0n);
  const totals = {
    windows: windows.length,
    fall: sum((w) => BigInt(w.fall)).toString(),
    ourFees: sum((w) => BigInt(w.ourFees)).toString(),
    rest: sum((w) => BigInt(w.rest)).toString(),
    windowsWithFall: windows.filter((w) => BigInt(w.fall) > 0n).length,
    windowsWithRest: restWindows.length,
    registryEvents: windows.reduce((s, w) => s + w.registryEvents, 0),
    reservations: windows.reduce((s, w) => s + w.sponsorEvents.reservations, 0),
    ourReservations: windows.reduce((s, w) => s + w.sponsorEvents.ours, 0),
    otherReservations: windows.reduce((s, w) => s + w.sponsorEvents.others, 0),
    otherReservationsInRestWindows: restWindows.reduce((s, w) => s + w.sponsorEvents.others, 0),
    otherSenders: report.otherSenders,
  };
  return {
    sponsor,
    from: from.toString(),
    to: to.toString(),
    windowBlocks: report.windowBlocks.toString(),
    times: { from: report.times.from.toString(), to: report.times.to.toString() },
    requests: report.requests,
    ourTransactions: paid.map((o) => ({
      pack: o.pack,
      step: o.step,
      hash: o.hash,
      block: o.block.toString(),
      fee: o.fee.toString(),
    })),
    windows,
    totals,
  };
}

export async function build() {
  const fixture = loadFixture(FIXTURE);
  const measured = await measure(replayRpc(fixture));
  return {
    schemaVersion: 1,
    generatedBy: `scripts/monitor-window.ts, from the recording test/fixtures/${FIXTURE}.json and the receipts of the packs`,
    chainId: String(fixture.chainId),
    endpointHost: fixture.endpointHost,
    retrievedAt: fixture.retrievedAt,
    ...measured,
  };
}

/**
 * Null when the chain says what the saved file says; otherwise the first difference. The saved
 * file's own `requests`, host and date are about the recording and are not compared.
 */
export function compareWindow(
  live: Awaited<ReturnType<typeof measure>>,
  saved: object,
): string | null {
  const file = saved as Partial<Awaited<ReturnType<typeof measure>>>;
  for (const key of [
    'sponsor',
    'from',
    'to',
    'windowBlocks',
    'times',
    'ourTransactions',
  ] as const) {
    if (JSON.stringify(live[key]) !== JSON.stringify(file[key]))
      return `${key}: the chain gives ${JSON.stringify(live[key])}, the file has ${JSON.stringify(file[key])}`;
  }
  const savedWindows = file.windows ?? [];
  for (const [i, w] of live.windows.entries()) {
    if (JSON.stringify(w) !== JSON.stringify(savedWindows[i])) {
      return `blocks ${w.start} to ${w.end}: the chain gives ${JSON.stringify(w)}, the file has ${JSON.stringify(savedWindows[i])}`;
    }
  }
  if (live.windows.length !== savedWindows.length)
    return `${live.windows.length} windows, the file has ${savedWindows.length}`;
  if (JSON.stringify(live.totals) !== JSON.stringify(file.totals))
    return `totals: the chain gives ${JSON.stringify(live.totals)}, the file has ${JSON.stringify(file.totals)}`;
  return null;
}

export type WindowFile = Awaited<ReturnType<typeof build>>;

export const render = (file: WindowFile): string => `${JSON.stringify(file, null, 2)}\n`;

if (import.meta.main) {
  const text = render(await build());
  if (process.argv.includes('--check')) {
    const same = readFileSync(FILE, 'utf8') === text;
    process.stdout.write(
      same
        ? 'monitor-window.json is current\n'
        : 'monitor-window.json is NOT what the recording gives\n',
    );
    process.exitCode = same ? 0 : 1;
  } else {
    writeFileSync(FILE, text);
    process.stdout.write(`wrote ${FILE}\n`);
  }
}
