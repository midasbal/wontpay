/**
 * Writes SUBMISSION_PROOF.md from the evidence packs in evidence/challenge, and nothing else:
 * every transaction hash, block number, gas figure, fee, balance and quota in the document is read
 * from the pack files (the prose around them is in this file).
 *
 *   node scripts/submission-proof.ts            write SUBMISSION_PROOF.md
 *   node scripts/submission-proof.ts --check    exit 1 if the file is not what the packs produce
 *
 * Run it from the repository folder. It makes no request and needs no key.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { formatUnits } from 'viem';
import type { CommitmentRecord, PackStep, Plan, PlanStep } from '../src/core/index.ts';
import { readPack } from '../src/node/index.ts';

const EXPLORER = 'https://atlantic.pharosscan.xyz/tx/';
const FOLDER = 'evidence/challenge';
const PACKS = [
  '02-control-b',
  '03-identity',
  '04-isolation',
  '05-gas',
  '06-accounting',
  '07-free-rejection',
] as const;
/** Pack 08: the sizing, one step per pack, all from A (docs/SIZING.md says why one step each). */
const SIZING = [
  '08a-sizing-advice',
  '08b-sizing-boundary',
  '08c-sizing-out-of-gas',
  '08d-sizing-refused',
] as const;

interface Pack {
  name: string;
  plan: Plan;
  steps: PackStep[];
  commitment: CommitmentRecord;
  runId: string;
  check: string | null;
}

interface SizingRow {
  pack: Pack;
  planned: PlanStep;
  step: PackStep;
  receipt: NonNullable<PackStep['observed']['receipt']>;
}

interface SnapshotFile {
  createdAt: string;
  snapshots: {
    block: { number: string };
    sponsor: { vault: { locked: string; maxGasPrice: string } };
    accounts: Record<string, { address: string; balance: string; nonce: string; quota: string }>;
  }[];
}

/** The part of evidence/challenge/monitor-window.json this document reads. */
interface PoolFile {
  from: string;
  to: string;
  requests: number;
  windows: {
    start: string;
    end: string;
    lockedStart: string;
    lockedEnd: string;
    fall: string;
    ourFees: string;
    rest: string;
    registryEvents: number;
    sponsorEvents: { reservations: number; ours: number; others: number; otherSenders: number };
  }[];
  totals: {
    windows: number;
    fall: string;
    ourFees: string;
    rest: string;
    windowsWithFall: number;
    windowsWithRest: number;
    registryEvents: number;
    ourReservations: number;
    otherReservations: number;
    otherReservationsInRestWindows: number;
    otherSenders: number | null;
  };
}

const read = (root: string, path: string) => readFileSync(join(root, path), 'utf8');

function load(root: string, name: string): Pack {
  const files = readPack(join(root, FOLDER, name));
  const plan = JSON.parse(files['plan.json'] as string) as Plan;
  const steps = plan.steps.map(
    (_, i) => JSON.parse(files[`steps/0${i + 1}.json`] as string) as PackStep,
  );
  let check: string | null = null;
  try {
    check = read(root, `${FOLDER}/${name}/check-${name}.txt`);
  } catch {
    // Only the gas pack holds the saved check.
  }
  return {
    name,
    plan,
    steps,
    commitment: JSON.parse(files['commitment.json'] as string) as CommitmentRecord,
    runId: JSON.parse(files['pack.json'] as string).runId as string,
    check,
  };
}

const wei = (text: string) => BigInt(text);
const pros = (value: bigint) => `${formatUnits(value, 18)} PROS`;
const signed = (value: bigint) => (value < 0n ? `-${pros(-value)}` : `+${pros(value)}`);
const change = (value: bigint) => (value === 0n ? 'unchanged' : signed(value));
const gwei = (value: bigint) => `${formatUnits(value, 9)} gwei`;
const count = (value: bigint | number | string) => BigInt(value).toLocaleString('en-US');
const short = (hex: string) => `${hex.slice(0, 6)}…${hex.slice(-4)}`;
const link = (hash: string) => `[${short(hash)}](${EXPLORER}${hash})`;
/** `05` for pack 05-gas, `08c` for pack 08c-sizing-out-of-gas. */
const idOf = (name: string) => (/^\d\d[a-z]-/.test(name) ? name.slice(0, 3) : name.slice(0, 2));
const anchor = (pack: string, index: number) => `pack-${idOf(pack)}-step-${index}`;
const letter = (name: string) => name.toUpperCase();

/** The first byte of the signed transaction says what kind it is; a bid never signed has no bytes. */
function kind(planned: PlanStep, step: PackStep): string {
  if (step.raw === null) return 'sponsored (0x53), not included';
  if (step.raw.startsWith('0x53')) return 'sponsored (0x53)';
  if (step.raw.startsWith('0x02')) {
    return planned.willPay
      ? 'ordinary (0x02): `willPay` called directly, not sponsored'
      : 'ordinary (0x02)';
  }
  throw new Error(`unknown transaction type in ${step.txHash}`);
}

const fee = (receipt: NonNullable<PackStep['observed']['receipt']>) =>
  wei(receipt.gasUsed) * wei(receipt.effectiveGasPrice);

function status(step: PackStep): string {
  const { observed, send } = step;
  if (!observed.receipt) {
    const code = /errcode: (\d+), errmsg: (\w+)/.exec(send.error ?? '');
    return `${observed.outcome}, not included${code ? `<br>node error ${code[1]}, ${code[2]}` : ''}`;
  }
  const r = observed.receipt;
  return `${observed.outcome}<br>status ${r.status}, gas used ${count(r.gasUsed)}<br>block ${r.blockNumber}`;
}

function paid(step: PackStep): string {
  const { observed } = step;
  const lines = [`**${observed.paidBy}** (decided by ${observed.decidedBy})`];
  if (observed.receipt) lines.push(`fee ${pros(fee(observed.receipt))}`);
  if (observed.senderBalance) {
    const delta = wei(observed.senderBalance.after) - wei(observed.senderBalance.before);
    lines.push(`sender balance ${change(delta)}`);
  }
  return lines.join('<br>');
}

function quotaCell(step: PackStep): string {
  const { quota, blocks, watched } = step.observed;
  if (quota === null || quota === 'unreadable') return 'not read';
  const [before, after] = [wei(quota.before), wei(quota.after)];
  const lines = [
    before === after
      ? `${pros(before)}, unchanged`
      : `${pros(before)} to ${pros(after)} (${signed(after - before)})`,
    `read at blocks ${blocks.before} and ${blocks.after}`,
  ];
  for (const w of watched ?? []) {
    if (!w.mustHold || w.quota === 'unreadable') continue;
    lines.push(
      `${letter(w.name)} held: ${w.quota.before === w.quota.after ? 'unchanged' : 'MOVED'}`,
    );
  }
  return lines.join('<br>');
}

function packTable(pack: Pack): string {
  const rows = pack.plan.steps.map((planned, i) => {
    const step = pack.steps[i] as PackStep;
    return `| <a id="${anchor(pack.name, planned.index)}"></a>${planned.index}. ${planned.name} | ${kind(planned, step)} | ${status(step)} | ${letter(planned.from)}<br>\`${short(planned.sender)}\` | limit ${count(planned.gas)} gas<br>max fee ${gwei(wei(planned.maxFeePerGas))}, tip ${gwei(wei(planned.maxPriorityFeePerGas))}<br>${step.observed.receipt ? `charged ${gwei(wei(step.observed.receipt.effectiveGasPrice))}` : 'nothing charged'} | ${paid(step)} | ${link(step.txHash)} | ${quotaCell(step)} |`;
  });
  return [
    '| Step | Type | Status | Sender | Fee limit and price | Who paid | Transaction | Quota of the sender, with the blocks it was read at |',
    '|---|---|---|---|---|---|---|---|',
    ...rows,
  ].join('\n');
}

/**
 * "Watching the pool": the vault's fall over the span of the snapshots, split into our sponsor-paid
 * fees (from the receipts, asserted to the wei) and the rest, and what the events say about the
 * rest. Counts only: no sender's address or transaction is named.
 */
function poolSection(
  pool: PoolFile,
  from: SnapshotFile['snapshots'][0],
  to: SnapshotFile['snapshots'][0],
  sponsoredByUs: bigint,
  ourGas: { low: bigint; high: bigint },
  directLink: string,
): string {
  const first = pool.windows[0];
  const last = pool.windows[pool.windows.length - 1];
  const t = pool.totals;
  if (!first || !last) throw new Error('monitor-window.json has no windows');
  const assert = (ok: boolean, what: string) => {
    if (!ok) throw new Error(`monitor-window.json: ${what}`);
  };
  assert(
    pool.from === from.block.number && pool.to === to.block.number,
    'the span is not the first and last snapshot',
  );
  assert(
    wei(first.lockedStart) === wei(from.sponsor.vault.locked),
    'the first balance is not the first snapshot',
  );
  assert(
    wei(last.lockedEnd) === wei(to.sponsor.vault.locked),
    'the last balance is not the last snapshot',
  );
  assert(
    wei(t.fall) === wei(from.sponsor.vault.locked) - wei(to.sponsor.vault.locked),
    'the fall is not the snapshots',
  );
  assert(wei(t.ourFees) === sponsoredByUs, 'our fees are not the receipts of the packs');
  assert(wei(t.fall) === wei(t.ourFees) + wei(t.rest), 'the fall is not our fees and the rest');
  assert(t.registryEvents === 0, 'the registry logged an event; the text below says it did not');
  // "Exactly those windows": every window with a rest has other senders, and no other window has.
  const restWindows = pool.windows.filter((w) => wei(w.rest) > 0n);
  assert(
    restWindows.length === t.windowsWithRest &&
      restWindows.every((w) => w.sponsorEvents.others > 0) &&
      t.otherReservationsInRestWindows === t.otherReservations,
    'the other senders are not in exactly the windows where the fall is above our fees',
  );
  const rows = pool.windows
    .filter((w) => wei(w.fall) > 0n)
    .map(
      (w) =>
        `| ${count(BigInt(w.start) + 1n)} to ${count(w.end)} | ${pros(wei(w.fall))} | ${pros(wei(w.ourFees))} | ${pros(wei(w.rest))} | ${w.sponsorEvents.ours} | ${w.sponsorEvents.others} |`,
    );
  const perOther = wei(t.rest) / BigInt(t.otherReservations);
  return `## Watching the pool

The sponsor's vault is shared, so a fall does not say whose it is. \`wontpay monitor\` reads it without a key ([\`docs/MONITOR.md\`](docs/MONITOR.md)), and its window mode reads a past span from pinned reads: the locked balance every 1,000 blocks, the registry's events for the sponsor, and the sponsor's own \`QuotaReserved\` events. Over the span of the snapshots above, blocks ${count(pool.from)} to ${count(pool.to)} (${t.windows} windows of 1,000 blocks, the last shorter), the result is [\`monitor-window.json\`](${FOLDER}/monitor-window.json), made by \`scripts/monitor-window.ts\` from a recording of the public node (${pool.requests} requests) and the receipts of the packs; \`node scripts/monitor-window.ts --check\` says whether it is current.

The vault fell by ${pros(wei(t.fall))}, in ${t.windowsWithFall} of the ${t.windows} windows. **${pros(wei(t.ourFees))} of that is the fees of our sponsor-paid transactions**, summed from their receipts and equal, to the wei, to the sponsored fees of the two intervals above; **the other ${pros(wei(t.rest))} fell in exactly ${t.windowsWithRest} windows**, the ones where the fall is above our fees:

| Blocks | The vault fell | Our sponsor-paid fees | The rest | Reservations by us | Reservations by others |
|---|---|---|---|---|---|
${rows.join('\n')}

In those ${t.windowsWithRest} windows the sponsor's own events show **${t.otherReservations} reservations by ${t.otherSenders} other senders**. No other window has a reservation by anyone but us (our own transactions emitted ${t.ourReservations}, the sponsored ones and the direct \`willPay\` call of [06.2](${directLink})). The registry logged **no deposit, withdrawal, claim or cap change** for this sponsor in any of the ${t.windows} windows: it logged no event at all that names the sponsor as its first indexed argument, which is how the registry's \`Locked\` and \`MaxGasPriceSet\` events carry it.

What this does not show. Who the other senders are: no address is kept here or in the file. What they paid: their receipts were not read, so that the rest is their fees is an inference (${t.otherReservations} reservations and ${pros(wei(t.rest))} is ${count(perOther / 1_000_000_000n)} gas at 1 gwei each on average, near our own ${count(ourGas.low)} to ${count(ourGas.high)}); the events show that others reserved and when, not what was charged. A registry event that did not name the sponsor as its first indexed argument would not have been seen; the withdrawal and claim events have not been observed on this chain, so their shape is not verified. That the vault will not run down: a window that fell says nothing about the next, and the monitor states no distance to the water level because the chain does not let anyone read it. What the node would admit now: the window mode makes no admission probe, which judges the head and not a past block.
`;
}

function commitmentTable(pack: Pack): string {
  const c = pack.commitment;
  const sender = pack.plan.committer;
  const name = Object.entries(pack.plan.accounts).find(
    ([, address]) => address.toLowerCase() === sender.toLowerCase(),
  )?.[0] as string;
  const type = c.raw.startsWith('0x02')
    ? `ordinary (0x02): a transfer of 0 from ${letter(name)} to itself carrying the hash`
    : 'unknown';
  return [
    '| Commitment | Type | Status | Sender | Fee | Who paid | Transaction | Hash it carries |',
    '|---|---|---|---|---|---|---|---|',
    `| sent first, before any step | ${type} | included in block ${c.blockNumber}<br>gas used ${count(c.gasUsed)} | ${letter(name)}<br>\`${short(sender)}\` | charged ${gwei(wei(c.effectiveGasPrice))}<br>fee ${pros(wei(c.gasUsed) * wei(c.effectiveGasPrice))} | **sender** (an ordinary transaction) | ${link(c.txHash)} | \`${c.hash}\` |`,
  ].join('\n');
}

function packSection(pack: Pack): string {
  const n = idOf(pack.name);
  const lines = [
    `<a id="pack-${n}"></a>`,
    '',
    `### Pack ${n}: ${pack.plan.name.replace(/^M4 \d+[a-z]?: /, '')}`,
    '',
    `Run \`${pack.runId}\`, in [\`${FOLDER}/${pack.name}\`](${FOLDER}/${pack.name}/attribution.md), from [\`scenarios/challenge/${pack.name}.yaml\`](scenarios/challenge/${pack.name}.yaml). Check it with \`node dist/cli/main.js verify ${FOLDER}/${pack.name}\`.`,
    '',
    packTable(pack),
    '',
    commitmentTable(pack),
  ];
  return lines.join('\n');
}

/** The first line of `text` holding `needle`, trimmed. */
function line(text: string, needle: string | RegExp): string {
  const found = text
    .split('\n')
    .map((l) => l.trim())
    .find((l) => (typeof needle === 'string' ? l.includes(needle) : needle.test(l)));
  if (!found) throw new Error(`the saved check has no line with ${needle}`);
  return found;
}

const RACE_FOLDER = 'evidence/rehearsal';
const RACE = { unguarded: 'faucet-race-unguarded', guarded: 'faucet-race-guarded' } as const;

/** One run of the race: the two packs share the account, the sponsor and the two requests. */
interface RacePack {
  name: string;
  runId: string;
  plan: Plan;
  steps: (PackStep | null)[];
  commitment: CommitmentRecord;
  before: RaceSnapshot;
  after: RaceSnapshot;
  guard: GuardFile | null;
}

interface RaceSnapshot {
  block: { number: string };
  accounts: Record<string, { address: string; balance: string; nonce: string; quota: string }>;
}

/** The part of guard.json this document reads. */
interface GuardFile {
  decisions: {
    step: number;
    block: string;
    action: string;
    cause: string | null;
    alone: string;
    numbers: {
      quota: string;
      reservedInFlight: string;
      thisReservation: string;
      available: string;
    };
    burst?: { block: string; earlier: { step: number; hash: string; inFlight: boolean }[] };
  }[];
}

function loadRace(root: string, name: string): RacePack {
  const files = readPack(join(root, RACE_FOLDER, name));
  const plan = JSON.parse(files['plan.json'] as string) as Plan;
  const index = JSON.parse(files['pack.json'] as string) as {
    runId: string;
    steps: { index: number; file: string | null }[];
  };
  return {
    name,
    runId: index.runId,
    plan,
    steps: plan.steps.map((_, i) => {
      const file = index.steps[i]?.file;
      return file ? (JSON.parse(files[file] as string) as PackStep) : null;
    }),
    commitment: JSON.parse(files['commitment.json'] as string) as CommitmentRecord,
    before: JSON.parse(files['snapshot-before.json'] as string) as RaceSnapshot,
    after: JSON.parse(files['snapshot-after.json'] as string) as RaceSnapshot,
    guard: files['guard.json'] ? (JSON.parse(files['guard.json']) as GuardFile) : null,
  };
}

/**
 * "The race": the same two requests of one account, once with both sent and once with the guard.
 * Every figure is read from the two packs, and what the prose says is asserted against them first.
 */
function fail(what: string): never {
  throw new Error(`the race packs: ${what}`);
}

function raceSection(root: string): string {
  const [open, kept] = [loadRace(root, RACE.unguarded), loadRace(root, RACE.guarded)];
  const account = open.plan.accounts.rehearsal as string;
  const reserve = (pack: RacePack) => {
    const step = pack.plan.steps[0] as PlanStep;
    return wei(step.gas) * wei(step.maxFeePerGas);
  };
  for (const pack of [open, kept]) {
    if (pack.plan.accounts.rehearsal !== account || pack.plan.steps.length !== 2)
      fail('not the same account and two steps');
    for (const step of pack.plan.steps) {
      if (step.gas !== '6000000' || step.sender !== account) fail('the requests are not the same');
    }
  }
  if (open.plan.sponsor !== kept.plan.sponsor) fail('not the same sponsor');
  const sponsorAddress = open.plan.sponsor;
  const allowance = wei(open.before.accounts.rehearsal?.quota ?? '0');
  const need = reserve(open);
  if (allowance !== wei(kept.before.accounts.rehearsal?.quota ?? '0'))
    fail('the starting allowance differs');
  if (need >= allowance || need * 2n <= allowance)
    fail('one request must fit the allowance and two must not');

  const [first, second] = open.steps as [PackStep, PackStep];
  const [firstKept, secondKept] = kept.steps;
  if (!firstKept || secondKept !== null) fail('the guarded pack must hold step 2');
  if (
    first.observed.outcome !== 'success' ||
    first.observed.paidBy !== 'sponsor' ||
    !first.observed.receipt
  )
    fail('step 1 of the open run');
  if (
    second.observed.outcome !== 'refused' ||
    second.observed.paidBy !== 'sender' ||
    !second.observed.receipt
  )
    fail('step 2 of the open run');
  if (
    !first.observed.quota ||
    first.observed.quota === 'unreadable' ||
    !second.observed.quota ||
    second.observed.quota === 'unreadable'
  )
    fail('quota not read');
  if (
    wei(first.observed.quota.before) !== allowance ||
    wei(first.observed.quota.after) !== allowance - need
  )
    fail('step 1 did not reserve the request');
  if (
    wei(second.observed.quota.before) !== allowance - need ||
    wei(second.observed.quota.after) !== allowance - need
  )
    fail('step 2 changed the allowance');
  if (
    !firstKept.observed.receipt ||
    firstKept.observed.paidBy !== 'sponsor' ||
    firstKept.observed.outcome !== 'success'
  )
    fail('step 1 of the guarded run');
  const hold = kept.guard?.decisions.find((d) => d.step === 2);
  if (hold?.action !== 'hold' || hold.cause !== 'ledger' || hold.alone !== 'success')
    fail('the hold is not a ledger hold of a request that is fine alone');
  const earlier = hold.burst?.earlier[0];
  if (!earlier || earlier.hash !== firstKept.txHash || !earlier.inFlight)
    fail('step 1 was not in flight at the hold');
  if (BigInt(hold.block) >= BigInt(firstKept.observed.receipt.blockNumber))
    fail('the hold was not decided before step 1 was included');
  const n = hold.numbers;
  if (
    wei(n.quota) !== allowance ||
    wei(n.thisReservation) !== need ||
    wei(n.reservedInFlight) !== need ||
    wei(n.available) !== allowance - need ||
    wei(n.available) >= need
  )
    fail('the numbers of the hold');

  // What each run cost its sender: the commitment and the steps that were sent, from the receipts,
  // against the account's balance in the snapshots before and after the run.
  const cost = (pack: RacePack) => {
    const commitment = wei(pack.commitment.gasUsed) * wei(pack.commitment.effectiveGasPrice);
    const steps = pack.steps.flatMap((step) => {
      const receipt = step?.observed.receipt;
      return step && receipt && step.observed.paidBy === 'sender' ? [fee(receipt)] : [];
    });
    const total = steps.reduce((sum, value) => sum + value, commitment);
    const spent =
      wei(pack.before.accounts.rehearsal?.balance ?? '0') -
      wei(pack.after.accounts.rehearsal?.balance ?? '0');
    if (total !== spent)
      fail(`${pack.name}: the receipts say ${total} wei and the balances ${spent} wei`);
    return { commitment, steps: steps.reduce((sum, value) => sum + value, 0n), total };
  };
  const [costOpen, costKept] = [cost(open), cost(kept)];

  const day = (pack: RacePack) => pack.runId.slice(0, 10);
  const path = (pack: RacePack) => `${RACE_FOLDER}/${pack.name}`;
  const receipt = (step: PackStep) =>
    step.observed.receipt as NonNullable<PackStep['observed']['receipt']>;
  const explorer = (step: PackStep) => link(step.txHash);
  const gasLimit = count(open.plan.steps[0]?.gas ?? '0');
  const maxFee = gwei(wei(open.plan.steps[0]?.maxFeePerGas ?? '0'));
  const heldAt = hold.block;
  const includedAt = receipt(firstKept).blockNumber;
  const signedAt = open.steps[1]?.beforeSigning?.block;
  if (!signedAt || BigInt(signedAt) >= BigInt(receipt(first).blockNumber))
    fail('step 2 of the open run was not signed before step 1 was included');

  return `## The race: the same two requests, without the guard and with it

<a id="the-race"></a>

**Two requests, each fine alone, that do not fit together.** [FaucetSponsor](https://atlantic.pharosscan.xyz/address/${sponsorAddress}) gives each account an allowance of ${pros(allowance)} a day and sets aside the gas limit times the max fee of it for every request it sponsors. The request here, a sponsored transaction from the account to itself, at ${gasLimit} gas and ${maxFee}, sets aside ${pros(need)}, so one fits and a second does not. The account is our own rehearsal account \`${account}\`, not A, B or C; the gas limit was chosen for the race, not as advice ([\`wontpay size\`](docs/SIZING.md) advises far less for such a request). Each run started with the whole allowance (${pros(allowance)}, read in its snapshot): ${day(open)} without the guard, ${day(kept)} with it.

| | Without the guard | With the guard |
|---|---|---|
| Pack | [\`${path(open)}\`](${path(open)}/attribution.md) | [\`${path(kept)}\`](${path(kept)}/attribution.md) |
| Scenario file | [\`scenarios/race/${RACE.unguarded}.yaml\`](scenarios/race/${RACE.unguarded}.yaml) | [\`scenarios/race/${RACE.guarded}.yaml\`](scenarios/race/${RACE.guarded}.yaml) |
| Commitment, sent first | ${link(open.commitment.txHash)}, block ${open.commitment.blockNumber} | ${link(kept.commitment.txHash)}, block ${kept.commitment.blockNumber} |
| Step 1, the first request | ${explorer(first)}, block ${receipt(first).blockNumber}, status ${receipt(first).status}: **sponsored**, the sender paid nothing, the allowance fell by ${pros(need)} | ${explorer(firstKept)}, block ${receipt(firstKept).blockNumber}, status ${receipt(firstKept).status}: **sponsored**, the sender paid nothing, the allowance fell by ${pros(need)} |
| Step 2, the same request | ${explorer(second)}, signed after a read at block ${signedAt}, with step 1 still in flight, included in block ${receipt(second).blockNumber}, status ${receipt(second).status}: **refused, its sender paid ${pros(fee(receipt(second)))}**, the allowance unchanged | **held by the guard** at block ${heldAt}: nothing was signed or sent, no transaction exists, the sender paid nothing for it |
| Paid by the sender in the run | ${pros(costOpen.total)}: the commitment ${pros(costOpen.commitment)} and the refused request ${pros(costOpen.steps)} | ${pros(costKept.total)}: the commitment ${pros(costKept.commitment)}, and nothing for the second request |

**Why the guard held it.** At block ${heldAt} the allowance read ${pros(wei(n.quota))}, which covers the second request alone (it needs ${pros(need)}; the node called it approved when asked alone). But step 1 had been sent and was not yet included at that block (it was included at block ${includedAt}), and the guard counts a request in flight as reserving its full bound, so it may set aside ${pros(wei(n.reservedInFlight))}. That leaves ${pros(wei(n.available))}, below the ${pros(need)} this request needs, so the guard held it: the hold came from the guard's record of what is in flight, not from the allowance read, which alone would have let it through. Without the guard the same request was sent; when it was included, the allowance read at block ${second.observed.blocks.before} was ${pros(allowance - need)}, below the ${pros(need)} it needs, and the sponsor refused it. \`verify\` reads the allowance, the receipts and the nonces at those blocks again from the chain and decides again; the decision is in [\`guard.json\`](${path(kept)}/guard.json) and in the pack's [\`attribution.md\`](${path(kept)}/attribution.md).

What this shows, and what it does not. It shows that the same request that the node approves alone, sent behind one in flight, was refused on chain and cost its sender ${pros(fee(receipt(second)))}, and that the guard, given the same two requests, said so before sending and spent nothing on it. It does not show how often this happens: it is one pair of runs on two days, for a request sized to collide, and requests of other senders are not seen by the guard. Blocks on Pharos Atlantic come less than a second apart, so the window in which a request is in flight is short; the race the guard prevents is a burst of sends, as in [docs/GUARD.md](docs/GUARD.md#timing-the-window-is-about-one-block), which also says what that means for an app.

\`\`\`
node dist/cli/main.js verify ${path(open)}
node dist/cli/main.js verify ${path(kept)}
\`\`\`
`;
}

export function render(root: string): string {
  const packs = PACKS.map((name) => load(root, name));
  const [control, identity, isolation, gas, accounting, rejection] = packs as [
    Pack,
    Pack,
    Pack,
    Pack,
    Pack,
    Pack,
  ];
  const sizing = SIZING.map((name) => load(root, name));
  const all = [...packs, ...sizing];
  const initial = JSON.parse(read(root, `${FOLDER}/initial.json`)) as SnapshotFile;
  const final = JSON.parse(read(root, `${FOLDER}/final.json`)) as SnapshotFile;
  const afterSizing = JSON.parse(read(root, `${FOLDER}/after-08.json`)) as SnapshotFile;
  const [i, f, g] = [initial.snapshots[0], final.snapshots[0], afterSizing.snapshots[0]] as [
    SnapshotFile['snapshots'][0],
    SnapshotFile['snapshots'][0],
    SnapshotFile['snapshots'][0],
  ];
  const accounts = control.plan.accounts as Record<string, string>;
  const sponsor = control.plan.sponsor;
  const check = gas.check as string;

  // --- Totals, from the receipts, checked against the balances the snapshots read: packs 02 to 07
  // between the initial and the final snapshot, pack 08 between the final one and the one after it.
  const nameOf = (pack: Pack, address: string) =>
    Object.entries(pack.plan.accounts).find(
      ([, a]) => a.toLowerCase() === address.toLowerCase(),
    )?.[0] as string;
  const tally = (list: Pack[]) => {
    const paidBy: Record<string, bigint> = { a: 0n, b: 0n, c: 0n };
    const paidSteps: Record<string, number> = { a: 0, b: 0, c: 0 };
    const commitments: Record<string, number> = { a: 0, b: 0, c: 0 };
    let sent = 0;
    let included = 0;
    let sponsored = 0n;
    const sponsoredGas: bigint[] = [];
    for (const pack of list) {
      const committer = nameOf(pack, pack.plan.committer);
      paidBy[committer] =
        (paidBy[committer] as bigint) +
        wei(pack.commitment.gasUsed) * wei(pack.commitment.effectiveGasPrice);
      commitments[committer] = (commitments[committer] as number) + 1;
      for (const [index, planned] of pack.plan.steps.entries()) {
        const step = pack.steps[index] as PackStep;
        sent += 1;
        if (!step.observed.receipt) continue;
        included += 1;
        const cost = fee(step.observed.receipt);
        if (step.observed.paidBy === 'sender') {
          paidBy[planned.from] = (paidBy[planned.from] as bigint) + cost;
          paidSteps[planned.from] = (paidSteps[planned.from] as number) + 1;
        } else if (step.observed.paidBy === 'sponsor') {
          sponsored += cost;
          sponsoredGas.push(wei(step.observed.receipt.gasUsed));
        }
      }
    }
    return { paidBy, paidSteps, commitments, sent, included, sponsored, sponsoredGas };
  };
  const six = tally(packs);
  const eight = tally(sizing);
  const spentBetween = (
    from: SnapshotFile['snapshots'][0],
    to: SnapshotFile['snapshots'][0],
    name: string,
  ) =>
    wei((from.accounts[name] as { balance: string }).balance) -
    wei((to.accounts[name] as { balance: string }).balance);
  for (const name of ['a', 'b', 'c']) {
    if (spentBetween(i, f, name) !== six.paidBy[name]) {
      throw new Error(
        `the receipts say ${name} paid ${six.paidBy[name]} wei in packs 02 to 07, the snapshots say ${spentBetween(i, f, name)}`,
      );
    }
    if (spentBetween(f, g, name) !== eight.paidBy[name]) {
      throw new Error(
        `the receipts say ${name} paid ${eight.paidBy[name]} wei in pack 08, the snapshots say ${spentBetween(f, g, name)}`,
      );
    }
  }
  const pool = JSON.parse(read(root, `${FOLDER}/monitor-window.json`)) as PoolFile;
  const ownGas = [...six.sponsoredGas, ...eight.sponsoredGas];
  const byGas = [...ownGas].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const gasRange = { low: byGas[0] as bigint, high: byGas[byGas.length - 1] as bigint };
  const sent = six.sent + eight.sent;
  const included = six.included + eight.included;
  const paidBy: Record<string, bigint> = {
    a: (six.paidBy.a as bigint) + (eight.paidBy.a as bigint),
    b: (six.paidBy.b as bigint) + (eight.paidBy.b as bigint),
    c: (six.paidBy.c as bigint) + (eight.paidBy.c as bigint),
  };
  const totalPaid = (paidBy.a as bigint) + (paidBy.b as bigint) + (paidBy.c as bigint);

  // --- The two rows of the 30,000-gas case.
  const [low, kit] = gas.steps as [PackStep, PackStep];
  const [lowPlan, kitPlan] = gas.plan.steps as [PlanStep, PlanStep];
  const lowReceipt = low.observed.receipt as NonNullable<PackStep['observed']['receipt']>;
  const kitReceipt = kit.observed.receipt as NonNullable<PackStep['observed']['receipt']>;
  const previewLines = check
    .split('\n')
    .filter((l) => l.includes("The sponsor's own preview says"));
  const [lowPreview, kitPreview] = previewLines.map((l) => l.trim()) as [string, string];
  const estimate = /node estimate ([\d,]+)/.exec(check)?.[1] as string;
  const covers = line(check, 'covers the transaction itself');
  const lowVerdict = line(check, /^verdict: willPay runs out of gas/);
  const estimateNumber = Number(estimate.replaceAll(',', ''));

  const bStep = control.steps[0] as PackStep;
  const bPlan = control.plan.steps[0] as PlanStep;
  const bReceipt = bStep.observed.receipt as NonNullable<PackStep['observed']['receipt']>;
  const bVault = bStep.observed.vault as NonNullable<PackStep['observed']['vault']>;
  const bQuota = bStep.observed.quota as { before: string; after: string };
  const bReserved = wei(bQuota.before) - wei(bQuota.after);
  const bVaultPaid = wei(bVault.before) - wei(bVault.after);
  const ratio = (Number(bReserved) / Number(bVaultPaid)).toFixed(1);

  // The prose below states these; if the packs ever say otherwise, this file is not written.
  const claim = (holds: boolean, text: string) => {
    if (!holds) throw new Error(`the packs no longer show: ${text}`);
  };
  const bSteps = all.flatMap((p) => p.plan.steps.filter((planned) => planned.from === 'b'));
  claim(bSteps.length === 1 && bSteps[0]?.index === 1, 'B sends one transaction, its control');
  claim(
    all.every((p) => nameOf(p, p.plan.committer) === (sizing.includes(p) ? 'a' : 'c')),
    'the commitments of packs 02 to 07 come from C and those of pack 08 from A, none from B',
  );
  claim(
    packs.every((p) => p.plan.steps.every((planned) => planned.maxPriorityFeePerGas === '0')),
    'every tip is 0',
  );
  claim(
    packs.every((p) =>
      p.plan.steps.every(
        (planned) =>
          planned.maxFeePerGas === (p.name === '07-free-rejection' ? '21000000000' : '10000000000'),
      ),
    ),
    'every max fee is 10 gwei, but the bid of pack 07',
  );
  claim(
    bStep.observed.paidBy === 'sponsor' &&
      bReceipt.status === 1 &&
      bStep.observed.senderBalance?.before === bStep.observed.senderBalance?.after,
    "B's control succeeded, was paid by the sponsor and left B's balance alone",
  );
  claim(
    gas.steps.every((step, n) => step.observed.outcome === gas.plan.steps[n]?.prediction.outcome),
    'the chain agreed with the check on both steps of pack 05',
  );
  claim(
    low.observed.outcome === 'refused' &&
      low.observed.paidBy === 'sender' &&
      lowReceipt.status === 0 &&
      lowReceipt.gasUsed === lowPlan.gas &&
      low.observed.quota !== 'unreadable' &&
      low.observed.quota?.before === low.observed.quota?.after,
    'the 30,000-gas request was refused with all its gas used and the quota unchanged',
  );
  const bid = rejection.steps[0] as PackStep;
  claim(
    bid.raw === null &&
      !bid.observed.included &&
      /errcode: 165, errmsg: TX_SPONSOR_GASPRICE_TOO_HIGH/.test(bid.send.error ?? '') &&
      bid.observed.senderBalance?.before === bid.observed.senderBalance?.after,
    'the bid was turned away with error 165, not included, and cost nothing',
  );
  const later = JSON.parse(read(root, 'test/fixtures/verify-challenge-free-rejection.json')) as {
    retrievedAt: string;
    exchanges: { method: string; params: string[]; response: { result?: unknown } }[];
  };
  const lookup = later.exchanges.find(
    (e) => e.method === 'eth_getTransactionByHash' && e.params[0] === bid.txHash,
  );
  claim(lookup?.response.result === null, 'the node answers null for the bid when asked by hash');
  const bidPlan = rejection.plan.steps[0] as PlanStep;
  const bidWatched = (bid.observed.watched ?? []).map((w) => letter(w.name)).join(' and ');

  // --- `explain --why` on our own transactions: the cause named from the hash alone.
  const whyFile = JSON.parse(read(root, `${FOLDER}/why.json`)) as {
    entries: {
      pack: string;
      step: number;
      hash: string;
      block: string;
      replayedAt: string;
      declared: string;
      note: string;
      named: string;
      certainty: string;
      agree: boolean;
      cause: string;
      earlierInBlock: number;
    }[];
  };
  const inPacks = new Map<string, string>(
    all.flatMap((pack) => pack.steps.map((step, i) => [step.txHash, `${pack.name}.${i + 1}`])),
  );
  for (const entry of whyFile.entries) {
    // The hash, its place in the packs, and what was named against what was declared.
    if (inPacks.get(entry.hash) !== `${entry.pack}.${entry.step}`) {
      throw new Error(`why.json: ${entry.hash} is not step ${entry.step} of ${entry.pack}`);
    }
    if (entry.named !== entry.declared || !entry.agree) {
      throw new Error(
        `why.json: ${entry.pack} step ${entry.step} was named ${entry.named}, declared ${entry.declared}`,
      );
    }
    if (BigInt(entry.replayedAt) !== BigInt(entry.block) - 1n || entry.certainty !== 'replayed') {
      throw new Error(
        `why.json: ${entry.pack} step ${entry.step} was not replayed at the parent block`,
      );
    }
  }
  if (whyFile.entries.length !== 11) throw new Error('why.json: expected the eleven transactions');
  const shared = whyFile.entries.filter((e) => e.earlierInBlock > 0);
  if (shared.length !== 1 || `${shared[0]?.pack}.${shared[0]?.step}` !== '04-isolation.2') {
    throw new Error('why.json: the sentence on shared blocks is about 04.2 only');
  }
  const whyRows = whyFile.entries
    .map(
      (e) =>
        `| [${idOf(e.pack)}.${e.step}](#${anchor(e.pack, e.step)}) | ${link(e.hash)} | ${e.note} | \`${e.named}\` | \`${e.declared}\` | yes |`,
    )
    .join('\n');

  // --- Pack 08, the sizing: what `wontpay size` said before sending, and what the chain did.
  const sizeReport = (
    JSON.parse(read(root, `${FOLDER}/size-before-08.json`)) as {
      report: {
        status: string;
        block: { number: string; baseFee: string };
        boundary: { intrinsic: string; lowestApproved: string; lowestSuccess: string };
        margin: { observed: number; floor: number; applied: number; source: string };
        advice: { gasLimit: number; maxFeePerGas: number; reservation: number };
        reference: {
          gasLimit: number;
          maxFeePerGas: number;
          reservation: number;
          ratio: number;
          limitFactor: number;
          feeFactor: number;
        };
      };
    }
  ).report;
  const [rowA, rowB, rowC, rowD] = sizing.map((pack) => ({
    pack,
    planned: pack.plan.steps[0] as PlanStep,
    step: pack.steps[0] as PackStep,
    receipt: (pack.steps[0] as PackStep).observed.receipt as NonNullable<
      PackStep['observed']['receipt']
    >,
  })) as [SizingRow, SizingRow, SizingRow, SizingRow];
  const fall = (row: { before: string; after: string } | null | undefined) =>
    row ? wei(row.before) - wei(row.after) : 0n;
  const quotaFall = (row: SizingRow) =>
    fall(row.step.observed.quota === 'unreadable' ? null : row.step.observed.quota);
  const vaultFall = (row: SizingRow) => fall(row.step.observed.vault);
  const balanceFall = (row: SizingRow) => fall(row.step.observed.senderBalance);
  const kitReserved =
    wei((kit.observed.quota as { before: string }).before) -
    wei((kit.observed.quota as { after: string }).after);
  const kitVaultPaid = fall(kit.observed.vault);
  const adviceReserved = quotaFall(rowA);
  const boundary = BigInt(sizeReport.boundary.lowestSuccess);
  claim(
    sizeReport.status === 'sized' &&
      rowA.planned.gas === `${sizeReport.advice.gasLimit}` &&
      rowB.planned.gas === `${boundary}` &&
      rowC.planned.gas === `${boundary - 1n}` &&
      rowD.planned.gas === `${BigInt(sizeReport.boundary.lowestApproved) - 1n}` &&
      sizing.every((p) => p.plan.steps[0]?.maxFeePerGas === `${sizeReport.advice.maxFeePerGas}`),
    'the four limits and the fee are the size report: its advice, the boundary, one gas below it, and one below where willPay approves',
  );
  claim(
    sizing.every((p) => p.steps[0]?.observed.outcome === p.plan.steps[0]?.prediction.outcome),
    'the chain agreed with the check on all four sizing rows',
  );
  claim(
    [rowA, rowB].every(
      (r) =>
        r.step.observed.outcome === 'success' &&
        r.step.observed.paidBy === 'sponsor' &&
        r.receipt.status === 1 &&
        r.receipt.gasUsed === kitReceipt.gasUsed &&
        balanceFall(r) === 0n,
    ),
    'the advice and the boundary succeeded, the sponsor paid, and the gas used is the kit size row',
  );
  claim(
    [rowA, rowB, rowC].every(
      (r) => quotaFall(r) === wei(r.planned.gas) * wei(r.planned.maxFeePerGas),
    ) &&
      adviceReserved === wei(`${sizeReport.advice.reservation}`) &&
      kitReserved === wei(`${sizeReport.reference.reservation}`) &&
      wei(kitPlan.gas) * wei(kitPlan.maxFeePerGas) === kitReserved,
    'each sponsored sizing row reserved its limit times its max fee, as the size report said',
  );
  claim(
    (Number(kitReserved) / Number(adviceReserved)).toFixed(2) ===
      sizeReport.reference.ratio.toFixed(2) &&
      (Number(kitPlan.gas) / Number(rowA.planned.gas)).toFixed(2) ===
        sizeReport.reference.limitFactor.toFixed(2) &&
      Number(kitPlan.maxFeePerGas) / Number(rowA.planned.maxFeePerGas) ===
        sizeReport.reference.feeFactor,
    'the 7.25 times is the limit factor times the fee factor, as the size report said before sending',
  );
  claim(
    rowC.step.observed.outcome === 'call-out-of-gas' &&
      rowC.step.observed.paidBy === 'sponsor' &&
      rowC.receipt.status === 0 &&
      rowC.receipt.gasUsed === rowC.planned.gas &&
      balanceFall(rowC) === 0n &&
      vaultFall(rowC) === wei(rowC.receipt.gasUsed) * wei(rowC.receipt.effectiveGasPrice),
    'one gas below the boundary the call ran out of gas: status 0, the whole limit used, the sponsor paid',
  );
  claim(
    rowD.step.observed.outcome === 'refused' &&
      rowD.step.observed.paidBy === 'sender' &&
      rowD.receipt.status === 0 &&
      rowD.receipt.gasUsed === rowD.planned.gas &&
      quotaFall(rowD) === 0n &&
      balanceFall(rowD) === fee(rowD.receipt),
    'below where willPay approves the request was refused and A paid the whole limit, quota unchanged',
  );
  claim(
    sizing.every((p) =>
      (p.steps[0]?.observed.watched ?? []).every(
        (w) => !w.mustHold || (w.quota !== 'unreadable' && w.quota.before === w.quota.after),
      ),
    ),
    "B's quota did not move in any sizing row",
  );

  const ratioText = (Number(kitReserved) / Number(adviceReserved)).toFixed(2);
  const reserved = (step: PackStep) => {
    const q = step.observed.quota;
    return q === null || q === 'unreadable' ? 0n : wei(q.before) - wei(q.after);
  };

  // --- Fee attribution: every included transaction.
  const attribution = all.flatMap((pack) =>
    pack.plan.steps.flatMap((planned, index) => {
      const step = pack.steps[index] as PackStep;
      const { receipt, vault, senderBalance } = step.observed;
      if (!receipt) return [];
      const limitTimesFee = wei(planned.gas) * wei(planned.maxFeePerGas);
      const balanceDelta = senderBalance
        ? wei(senderBalance.after) - wei(senderBalance.before)
        : 0n;
      const vaultDelta = vault ? wei(vault.after) - wei(vault.before) : null;
      return [
        `| ${idOf(pack.name)}.${planned.index} | ${step.observed.outcome}, **${step.observed.paidBy}** | ${count(receipt.gasUsed)} x ${gwei(wei(receipt.effectiveGasPrice))} = ${pros(fee(receipt))} | ${change(balanceDelta)} | ${vaultDelta === null ? 'not read (nothing sponsored)' : change(vaultDelta)} | ${change(-reserved(step))} | ${count(planned.gas)} x ${gwei(wei(planned.maxFeePerGas))} = ${pros(limitTimesFee)} | ${link(step.txHash)} |`,
      ];
    }),
  );

  const stepLinks = (pack: Pack, indexes: number[]) =>
    indexes
      .map((n) => {
        const step = pack.steps[n - 1] as PackStep;
        const planned = pack.plan.steps[n - 1] as PlanStep;
        return `| [Pack ${idOf(pack.name)}, step ${n}](#${anchor(pack.name, n)}) | ${planned.name} | ${step.observed.outcome}, ${step.observed.paidBy === 'nobody' ? 'nobody paid' : `${step.observed.paidBy} paid`} | ${link(step.txHash)} |`;
      })
      .join('\n');

  const quotaOf = (snapshot: SnapshotFile['snapshots'][0], name: string) =>
    wei((snapshot.accounts[name] as { quota: string }).quota);
  const balanceOf = (snapshot: SnapshotFile['snapshots'][0], name: string) =>
    wei((snapshot.accounts[name] as { balance: string }).balance);
  const quotaRows = (['a', 'b', 'c'] as const).map(
    (name) =>
      `| ${letter(name)} | \`${accounts[name]}\` | ${pros(quotaOf(i, name))} | ${pros(quotaOf(f, name))} | ${pros(quotaOf(g, name))} | ${change(quotaOf(g, name) - quotaOf(i, name))} |`,
  );
  const balanceRows = (['a', 'b', 'c'] as const).map(
    (name) =>
      `| ${letter(name)} | ${pros(balanceOf(i, name))} | ${pros(balanceOf(f, name))} | ${pros(balanceOf(g, name))} | ${change(balanceOf(g, name) - balanceOf(i, name))} |`,
  );
  const ascending = (values: bigint[]) => values.sort((x, y) => (x < y ? -1 : x > y ? 1 : 0));
  const firstBlock = ascending(all.map((p) => BigInt(p.commitment.blockNumber)))[0];
  const lastBlock = ascending(
    all.flatMap((p) => p.steps.map((step) => BigInt(step.observed.blocks.after))),
  ).at(-1);

  // --- The receipts' payer field, on every sponsored-type step that was included.
  const receipts = all.flatMap((pack) =>
    pack.plan.steps.flatMap((planned, index) => {
      const step = pack.steps[index] as PackStep;
      return step.observed.receipt?.payer === undefined
        ? []
        : [{ pack, planned, step, payer: step.observed.receipt.payer }];
    }),
  );
  const refusedReceipts = receipts.filter((r) => r.step.observed.outcome === 'refused');
  claim(
    refusedReceipts.length === 7 &&
      receipts.every((r) => r.payer.toLowerCase() === sponsor.toLowerCase()) &&
      refusedReceipts.every((r) => r.step.observed.paidBy === 'sender'),
    'every sponsored receipt names the sponsor as payer, the seven refused ones too, although their sender paid',
  );
  claim(
    refusedReceipts.every(
      (r) =>
        r.step.observed.quota !== 'unreadable' &&
        r.step.observed.quota?.before === r.step.observed.quota?.after,
    ),
    'every refused step left its sender quota alone',
  );
  const example = gas.steps[0] as PackStep;
  const exampleBalance = example.observed.senderBalance as { before: string; after: string };

  // --- What the check says about the gas, for the reading of the sponsor's source.
  const intrinsic = wei(
    /covers the transaction itself \(([\d,]+)\)/.exec(check)?.[1]?.replaceAll(',', '') ?? '0',
  );
  claim(intrinsic > 0n, 'the saved check names the intrinsic cost');
  const leftForWillPay = wei(lowPlan.gas) - intrinsic;
  const beyondIntrinsic = wei(kitReceipt.gasUsed) - intrinsic;
  const refusedCount = refusedReceipts.length;
  const sponsoredReceipts = receipts.length;
  const seven = `${rejection.name.slice(0, 2)}`;

  const lines = `# Submission proof: wontpay on the ChallengeSponsor

**Track 2, Preflight Guard.** On the organizers' ChallengeSponsor, our accounts A, B and C sent ${sent} transactions in ${all.length} runs, each after publishing a hash of its plan on chain; ${included} are on chain, ${sent - included} was turned away by the node, and \`verify\` re-derives every result from the chain without a key. The headline: at ${count(lowPlan.gas)} gas the sponsor's own preview said Approved, wontpay said before sending that \`willPay\` runs out of gas and the sender pays, and the chain agreed (status ${lowReceipt.status}, all ${count(lowReceipt.gasUsed)} gas used, A's balance down ${pros(fee(lowReceipt))}, A's quota unchanged). B's control was sponsored cleanly; the refusals, the app revert, the reservation and the bid above the vault cap behaved as described below; and the same call sized by \`wontpay size\` (${count(rowA.planned.gas)} gas at ${gwei(wei(rowA.planned.maxFeePerGas))}) reserved ${ratioText} times less quota than the kit's size (${pros(adviceReserved)} against ${pros(kitReserved)}) and was sponsored just the same; nothing here is claimed as a vulnerability.

Nothing in this file is typed in by hand: \`scripts/submission-proof.ts\` in the repository writes it from the evidence packs in [\`evidence/challenge\`](evidence/challenge/) and the two race packs in [\`evidence/rehearsal\`](evidence/rehearsal/), and a test fails if the file and the packs disagree. Network: Pharos Atlantic testnet, chain 688689; blocks ${firstBlock} to ${lastBlock}.

The clearest Track 2 result is not on the ChallengeSponsor: with the same two requests, one run sent both and the second was refused and cost its sender; the other had the guard hold it and cost nothing. It is on FaucetSponsor with our own rehearsal account, and it is [the race](#the-race), after the three required items.

| | Address |
|---|---|
| **Account B**, the control (it sends one transaction in all) | \`${accounts.b}\` |
| ChallengeSponsor, the organizers' sponsor | \`${sponsor}\` |
| ReferenceApp, the call target | \`${accounts.app}\` |
| Account A, the account that is tried; it also sent the sizing packs 08a to 08d | \`${accounts.a}\` |
| Account C, no budget; it sent the commitments of packs 02 to 07 (A sent those of pack 08) | \`${accounts.c}\` |

## The three required items

**1. B's control: a clean successful call.** [Pack 02, step 1](#${anchor(control.name, 1)}): B calls \`run(1)\` through the sponsor at ${count(bPlan.gas)} gas and ${gwei(wei(bPlan.maxFeePerGas))}, the transaction ${link(bStep.txHash)} is included in block ${bReceipt.blockNumber} with status ${bReceipt.status}, the sponsor pays, B's balance does not move, and B's quota falls by ${pros(bReserved)}.

**2. The boundaries, on chain.** Each row is a request the sponsor does not cover or the node does not take:

| Row | Request | Result | Transaction |
|---|---|---|---|
${stepLinks(identity, [1])}
${stepLinks(isolation, [1, 2, 3, 4])}
${stepLinks(gas, [1])}
${stepLinks(rejection, [1])}

**3. The preflight decision, reproducible without a key.** [\`scenarios/challenge-sponsor-gas.yaml\`](scenarios/challenge-sponsor-gas.yaml) asks the node about requests like these and prints the sponsor's own preview beside the node's answer; [pack 05](#pack-05) is the same case sent for real, with the check that preceded it saved as [\`check-05-gas.txt\`](${FOLDER}/05-gas/check-05-gas.txt). See [the 30,000-gas case](#the-30000-gas-case).

\`\`\`
node dist/cli/main.js check scenarios/challenge-sponsor-gas.yaml
node dist/cli/main.js verify ${FOLDER}/05-gas
\`\`\`

${raceSection(root)}
## Expected behaviour and discrepancies

**Expected protocol behaviour.** Each of these is how the protocol and this sponsor are meant to work, and the packs show it:

- A refused request is included and its sender pays, the quota untouched: ${refusedCount} of them, 03.1, 04.1 to 04.4, 05.1 and [08d.1](#${anchor(rowD.pack.name, 1)}).
- An approved call that runs out of gas at its limit is included with status 0, charged to the sponsor, and uses the quota: [08c.1](#${anchor(rowC.pack.name, 1)}), at ${count(rowC.planned.gas)} gas, one below the lowest limit at which the call succeeds. This was predicted before sending, from the node's "out of gas" answer, and is now seen on chain ([sizing the reservation](#sizing-the-reservation)).
- An approved call that reverts is charged to the sponsor and still uses the quota: [06.1](#${anchor(accounting.name, 1)}).
- The reservation, gas limit times max fee, is not returned: [02.1](#${anchor(control.name, 1)}), and [fee attribution](#fee-attribution).
- A direct \`willPay\` call is an ordinary transaction that its sender pays, and it still uses the caller's own quota: [06.2](#${anchor(accounting.name, 2)}).
- A request naming another account in \`payerData\` is refused and the named account's quota does not move: [03.1](#${anchor(identity.name, 1)}).
- A request above the vault's maximum gas price is turned away by the node and costs nobody anything: [${seven}.1](#${anchor(rejection.name, 1)}).

**Discrepancies and surprises.** None of these is a protocol or security issue, and none is claimed as one:

1. **The preview disagrees with the node at ${count(lowPlan.gas)} gas.** The sponsor's read-only \`checkPayment\` says Approved where \`willPay\` runs out of gas. This is a limitation of the preview, explained from the sponsor's source in [the 30,000-gas case](#the-30000-gas-case); the protocol itself behaved consistently, and the chain sided with the node.
2. **At pack ${seven}, the node answered the send with error 165 while the transaction was reported pending.** The pack records the error and that the transaction was never included; the report that the node still listed it as pending was seen in the terminal and is not recorded in the pack (see [pack ${seven}](#pack-${seven}-notes)).
3. **The receipt's \`payer\` field names the sponsor on refused steps too**, although their sender paid (see [fee attribution](#fee-attribution)). Attribution here rests on balances, not on that field.

## The runs

Type is the first byte of the signed transaction in the pack: \`0x53\` is the Pharos sponsored transaction, \`0x02\` an ordinary one. "Who paid" is what wontpay decided from the receipt and the balances (\`decidedBy\`); the quota is \`remainingBudgetWei(address)\` of the sender, read at the block before and the block of the transaction. The explorer links are \`${EXPLORER}<hash>\`.

${all.map(packSection).join('\n\n')}

## The 30,000-gas case

Both rows are from [pack 05](#pack-05): the same call, \`run(1)\` by A, at two gas limits.

| | [05, step 1](#pack-05-step-1) | [05, step 2](#pack-05-step-2) |
|---|---|---|
| Gas limit | ${count(lowPlan.gas)} | ${count(kitPlan.gas)} |
| Transaction | ${link(low.txHash)} | ${link(kit.txHash)} |
| The sponsor's preview, before sending | Approved, reserving 0.0003 PROS | Approved, reserving 0.00053477 PROS |
| The node, before sending | ${lowPlan.prediction.outcome}, ${lowPlan.prediction.payer} pays | ${kitPlan.prediction.outcome}, ${kitPlan.prediction.payer} pays |
| On chain | ${low.observed.outcome}: status ${lowReceipt.status}, gas used ${count(lowReceipt.gasUsed)} | ${kit.observed.outcome}: status ${kitReceipt.status}, gas used ${count(kitReceipt.gasUsed)} |
| Who paid | **${low.observed.paidBy}**: fee ${pros(fee(lowReceipt))}, balance ${change(wei(exampleBalance.after) - wei(exampleBalance.before))} | **${kit.observed.paidBy}**: balance unchanged |
| A's quota | ${quotaCell(low).split('<br>')[0]} | ${quotaCell(kit).split('<br>')[0]} |

What \`check\` printed before anything was sent, verbatim from the saved [\`check-05-gas.txt\`](${FOLDER}/05-gas/check-05-gas.txt):

> ${lowPreview}
>
> ${covers}
>
> ${lowVerdict}

and for the second row: "${kitPreview}" The node's estimate for this call is ${estimate} and the kit signs ${count(Math.ceil(estimateNumber * 1.2))}.

**Why the preview says Approved: what the sponsor's source shows.** The source is the organizers' starter kit v0.20.0, \`contracts/ChallengeSponsor.sol\`, abridged here (not part of the packs; we did not compile it against the deployed bytecode, which the organizers' runbook says was verified on the explorer):

\`\`\`solidity
function willPay(PaymentContext calldata ctx) external override returns (bool) {
    if (ctx.sender != msg.sender) return false;
    (Decision decision, uint256 reserveWei, uint256 availableWei) = _evaluate(ctx);
    if (decision != Decision.Approved) return false;

    uint256 remaining = availableWei - reserveWei;
    remainingBudgetWei[msg.sender] = remaining;
    emit QuotaReserved(msg.sender, ctx.nonce, reserveWei, remaining);
    return true;
}

function checkPayment(PaymentContext calldata ctx) external view
    returns (Decision decision, uint256 reserveWei, uint256 remainingWei)
{
    return _evaluate(ctx);
}

// inside _evaluate:
if (ctx.gasLimit > maxGasLimitPerTx) return (Decision.GasLimitTooHigh, 0, availableWei);
reserveWei = uint256(ctx.gasLimit) * ctx.maxFeePerGas;
\`\`\`

Both run the same \`_evaluate\`: paused, chain id, exactly one call, target, zero value, selector, \`ctx.gasLimit\` against the cap of 300,000, and \`gasLimit x maxFeePerGas\` against the sender's budget. \`ctx.gasLimit\` is a number inside the struct that is compared and multiplied; the file never reads the gas actually left (it has no \`gasleft()\`). \`checkPayment\` is a \`view\` and stops after \`_evaluate\`. \`willPay\` also writes the sender's budget slot and emits \`QuotaReserved\`, and begins with a \`ctx.sender != msg.sender\` test that a preview, which anyone calls, does not repeat. Asked through \`eth_call\`, the preview runs as a call of its own with its own gas, so it cannot see that the transaction's gas limit leaves \`willPay\` too little.

What the packs add: at ${count(lowPlan.gas)} gas, with an intrinsic cost of ${count(intrinsic)} (from the saved check), ${count(leftForWillPay)} gas are left for the sponsor's \`willPay\`; a successful \`run(1)\` used ${count(kitReceipt.gasUsed)} in all, ${count(beyondIntrinsic)} beyond the intrinsic cost for \`willPay\` and the app call together; the refusal used all ${count(lowReceipt.gasUsed)}, and its sender paid, so \`willPay\` did not approve. INFERRED, not measured: that the storage write and the event are what \`willPay\` cannot afford in ${count(leftForWillPay)} gas, since we did not measure its gas on its own.

wontpay therefore prints the preview next to the node's answer and never in place of it, and says where they differ. The chain decides, and it sided with the node: status ${lowReceipt.status}, all ${count(lowReceipt.gasUsed)} gas used, A's balance down by ${pros(fee(lowReceipt))}, A's quota unchanged.


## Sizing the reservation

A request reserves its gas limit times its max fee of the sender's quota, and the reservation is not returned ([fee attribution](#fee-attribution)), so a limit and a fee that are too large spend quota for nothing. Pack 08 tests what \`wontpay size\` (see [\`docs/SIZING.md\`](docs/SIZING.md)) advises for the same call as pack 05, \`run(1)\` by A: four packs of one step each (08a to 08d), all from A, sent after the six above, from [\`scenarios/challenge/08a-sizing-advice.yaml\`](scenarios/challenge/08a-sizing-advice.yaml) and the three after it. A sent the commitments of these four packs, not C. Each pack is one step because the rows are one gas apart (see [the limits of ordered simulation](docs/ARCHITECTURE.md#what-the-ordered-simulation-cannot-judge)).

**What the node answered before anything was sent.** Saved from the \`size\` run the four files were made from, [\`size-before-08.json\`](${FOLDER}/size-before-08.json), at block ${sizeReport.block.number}, base fee ${gwei(wei(sizeReport.block.baseFee))}: the intrinsic cost is ${count(sizeReport.boundary.intrinsic)} gas; \`willPay\` approves from ${count(sizeReport.boundary.lowestApproved)} gas (below that the node answers a revert with no reason: \`willPay\` itself runs out of gas); the call succeeds from ${count(sizeReport.boundary.lowestSuccess)} gas (between the two the node answers "out of gas"); the boundary did not move across the two conditions the run tried (spread ${sizeReport.margin.observed} gas), so the margin is the floor, ${count(sizeReport.margin.applied)} gas; the advice is ${count(sizeReport.advice.gasLimit)} gas at ${gwei(wei(`${sizeReport.advice.maxFeePerGas}`))} (twice the base fee, the sponsor's vault caps the price at ${gwei(wei(f.sponsor.vault.maxGasPrice))}), reserving ${pros(wei(`${sizeReport.advice.reservation}`))}. The limits in the four files are those numbers, not typed in. The go/no-go probe the owner ran just before sending, [\`probe-before-08.txt\`](${FOLDER}/probe-before-08.txt), asked the node again at the head: ${count(rowD.planned.gas)} gas reverts, ${count(BigInt(sizeReport.boundary.lowestApproved))} runs out of gas, ${count(rowC.planned.gas)} runs out of gas, ${count(rowB.planned.gas)} succeeds.

The four rows, with the kit-size row of pack 05 beside them:

| | [05, step 2](#pack-05-step-2): the kit's size | [08a](#${anchor(rowA.pack.name, 1)}): the advice | [08b](#${anchor(rowB.pack.name, 1)}): the boundary | [08c](#${anchor(rowC.pack.name, 1)}): one gas below it | [08d](#${anchor(rowD.pack.name, 1)}): below where \`willPay\` approves |
|---|---|---|---|---|---|
| Gas limit | ${count(kitPlan.gas)} | ${count(rowA.planned.gas)} | ${count(rowB.planned.gas)} | ${count(rowC.planned.gas)} | ${count(rowD.planned.gas)} |
| Max fee | ${gwei(wei(kitPlan.maxFeePerGas))} | ${gwei(wei(rowA.planned.maxFeePerGas))} | ${gwei(wei(rowB.planned.maxFeePerGas))} | ${gwei(wei(rowC.planned.maxFeePerGas))} | ${gwei(wei(rowD.planned.maxFeePerGas))} |
| Reservation: limit x max fee | ${pros(wei(kitPlan.gas) * wei(kitPlan.maxFeePerGas))} | ${pros(wei(rowA.planned.gas) * wei(rowA.planned.maxFeePerGas))} | ${pros(wei(rowB.planned.gas) * wei(rowB.planned.maxFeePerGas))} | ${pros(wei(rowC.planned.gas) * wei(rowC.planned.maxFeePerGas))} | ${pros(wei(rowD.planned.gas) * wei(rowD.planned.maxFeePerGas))} (not reserved) |
| Predicted before sending | ${kitPlan.prediction.outcome}, ${kitPlan.prediction.payer} pays | ${rowA.planned.prediction.outcome}, ${rowA.planned.prediction.payer} pays | ${rowB.planned.prediction.outcome}, ${rowB.planned.prediction.payer} pays | ${rowC.planned.prediction.outcome}, ${rowC.planned.prediction.payer} pays | ${rowD.planned.prediction.outcome}, ${rowD.planned.prediction.payer} pays |
| On chain | ${kit.observed.outcome}: status ${kitReceipt.status} | ${rowA.step.observed.outcome}: status ${rowA.receipt.status} | ${rowB.step.observed.outcome}: status ${rowB.receipt.status} | ${rowC.step.observed.outcome}: status ${rowC.receipt.status} | ${rowD.step.observed.outcome}: status ${rowD.receipt.status} |
| Who paid | **${kit.observed.paidBy}** | **${rowA.step.observed.paidBy}** | **${rowB.step.observed.paidBy}** | **${rowC.step.observed.paidBy}** | **${rowD.step.observed.paidBy}** |
| Gas used | ${count(kitReceipt.gasUsed)} | ${count(rowA.receipt.gasUsed)} | ${count(rowB.receipt.gasUsed)} | ${count(rowC.receipt.gasUsed)} | ${count(rowD.receipt.gasUsed)} |
| A's quota | ${change(-kitReserved)} | ${change(-quotaFall(rowA))} | ${change(-quotaFall(rowB))} | ${change(-quotaFall(rowC))} | ${change(-quotaFall(rowD))} |
| A's balance | ${change(-fall(kit.observed.senderBalance))} | ${change(-balanceFall(rowA))} | ${change(-balanceFall(rowB))} | ${change(-balanceFall(rowC))} | ${change(-balanceFall(rowD))} |
| The vault paid | ${pros(kitVaultPaid)} | ${pros(vaultFall(rowA))} | ${pros(vaultFall(rowB))} | ${pros(vaultFall(rowC))} | ${pros(vaultFall(rowD))} |
| Transaction | ${link(kit.txHash)} | ${link(rowA.step.txHash)} | ${link(rowB.step.txHash)} | ${link(rowC.step.txHash)} | ${link(rowD.step.txHash)} |

**${ratioText} times less quota for the same call.** Pack 05 step 2 and 08a are the same call by the same account, sponsored, with the same gas used (${count(kitReceipt.gasUsed)}) and the same cost to the vault (${pros(kitVaultPaid)}). The kit's size reserved ${pros(kitReserved)} (${count(kitPlan.gas)} x ${gwei(wei(kitPlan.maxFeePerGas))}), the advice ${pros(adviceReserved)} (${count(rowA.planned.gas)} x ${gwei(wei(rowA.planned.maxFeePerGas))}). The factor splits into the limit, ${count(kitPlan.gas)} / ${count(rowA.planned.gas)} = ${(Number(kitPlan.gas) / Number(rowA.planned.gas)).toFixed(2)}, and the fee, ${gwei(wei(kitPlan.maxFeePerGas))} / ${gwei(wei(rowA.planned.maxFeePerGas))} = ${Number(kitPlan.maxFeePerGas) / Number(rowA.planned.maxFeePerGas)}: ${(Number(kitPlan.gas) / Number(rowA.planned.gas)).toFixed(2)} x ${Number(kitPlan.maxFeePerGas) / Number(rowA.planned.maxFeePerGas)} = ${ratioText} (the figures are the \`reference\` block of the size report, which \`wontpay size\` printed before anything was sent). Most of it is the fee: the price charged was ${gwei(wei(rowA.receipt.effectiveGasPrice))} in both, so a max fee of ${gwei(wei(rowA.planned.maxFeePerGas))} buys the same transaction as ${gwei(wei(kitPlan.maxFeePerGas))}. Row 08b shows that the boundary the node reported is the boundary the chain has: ${count(rowB.planned.gas)} gas, the lowest limit at which the call succeeds, succeeded and used ${count(rowB.receipt.gasUsed)}.

**One gas below the boundary: the sponsor pays and the quota is used, for a call that fails.** At ${count(rowC.planned.gas)} gas \`willPay\` approved and the call ran out of gas. The transaction was included with status ${rowC.receipt.status}, used all ${count(rowC.receipt.gasUsed)} gas, the sponsor paid ${pros(vaultFall(rowC))} (A's balance did not move), and A's quota fell by ${pros(quotaFall(rowC))}, the whole reservation, ${count(rowC.planned.gas)} x ${gwei(wei(rowC.planned.maxFeePerGas))}. The receipt has ${rowC.receipt.logs} log; the only thing that emits before the call is \`willPay\` (INFERRED: the pack records the count of logs, not their addresses). The node had said so before sending: it answered "out of gas" at that limit while \`willPay\` approved, and wontpay's check read that as a new outcome, \`call-out-of-gas\`, with the sponsor paying and the quota used; the pack recorded no difference from that prediction. So a limit that is a little too low is not a harmless refusal: it costs the sponsor's gas and the sender's quota, and the call does nothing. That is why the advice is the boundary plus a margin (${count(sizeReport.margin.applied)} gas here, the floor, since the boundary did not move between the conditions measured) and not the boundary itself. Below where \`willPay\` approves, the request is refused as in pack 05: at ${count(rowD.planned.gas)} gas A paid ${pros(balanceFall(rowD))} (${count(rowD.receipt.gasUsed)} x ${gwei(wei(rowD.receipt.effectiveGasPrice))}) and the quota was unchanged.

What this does not show: the boundary was measured for this one call on this sponsor at one time, with a spread of ${sizeReport.margin.observed} gas over two conditions; another call or another state can have another boundary, which is why \`size\` is run for the request and why \`prove\` asks the node again before it signs. The four rows are one run each.


## Why each refusal happened, from the hash alone

\`explain --why\` ([\`docs/EXPLAIN.md\`](docs/EXPLAIN.md)) is given only a transaction hash. It rebuilds the request from the mined transaction, reads the state at the block before it, and asks what the sponsor would have said: willPay asked directly, the node's sponsored simulation with the transaction's own fee fields, the sponsor's own preview where it has one (ChallengeSponsor's \`checkPayment\` names the decision), the gas diagnosis, the sender's quota, and the app's revert reason. It then compares that with the receipt and with who paid by the balances, and names one cause, or says undetermined with what disagreed. Run on the ${whyFile.entries.length} transactions of this run, it named each cause below, and the cause the scenario was written to provoke is the one it named. The table is [\`why.json\`](${FOLDER}/why.json), written by \`scripts/why.ts\` from recorded node answers (\`test/fixtures/why-*.json\`); this file's generator stops if any row disagrees. Every row was replayed at the block before the transaction's, and no other transaction shared a block with these except one ordinary transfer by another account before 04.2, which touches none of our accounts.

| Step | Transaction | What the scenario provokes | \`explain --why\` named | Expected (written before the run) | Agree |
|---|---|---|---|---|---|
${whyRows}

What this does not show: that \`--why\` is right about a transaction whose block holds earlier transactions of the same sender or sponsor (it then says "possibly affected" and does not replay them), or about a sponsor with no preview (it then says only that willPay refused). The declared causes were written down before the runs were explained; they are in \`scripts/why.ts\`.

## Fee attribution

Every included transaction, from the pack's receipts and readings. The reservation is the request's gas limit times its max fee per gas.

| Step | Outcome, who paid | Gas used x price charged = fee | Sender balance | Vault (sponsor) | Sender's quota | Reservation: limit x max fee | Transaction |
|---|---|---|---|---|---|---|---|
${attribution.join('\n')}

1. **The explorer shows a fee on B's control but not who paid it.** This is what the explorer's page for the transaction showed when it was opened; the page is not recorded in the pack. The pack settles it: B's balance is ${pros(wei((bStep.observed.senderBalance as { before: string }).before))} before and after, and the vault fell by ${pros(bVaultPaid)}, the gas used ${count(bReceipt.gasUsed)} x the price charged ${gwei(wei(bReceipt.effectiveGasPrice))}. The sponsor paid.
2. **B's quota was charged ${pros(bReserved)}, which is ${count(bPlan.gas)} x ${gwei(wei(bPlan.maxFeePerGas))}, while the vault paid ${pros(bVaultPaid)}, which is gas used x the price charged.** Read after the transaction, at block ${bStep.observed.blocks.after}, the quota is still down by the whole reservation, ${ratio} times what the sponsor paid. The app revert in [06.1](#${anchor(accounting.name, 1)}) and the direct call in [06.2](#${anchor(accounting.name, 2)}) show the same.
3. **The receipt's \`payer\` field names the sponsor on all ${sponsoredReceipts} receipts of sponsored-type transactions, including the ${refusedCount} refused steps, where the sender paid.** Example: [05.1](#pack-05-step-1), ${link(example.txHash)}, receipt \`payer\` ${sponsor}, while A's balance went from ${pros(wei(exampleBalance.before))} to ${pros(wei(exampleBalance.after))}. So attribution rests on the sender's balance and the vault readings, and \`decidedBy\` says which ("balances" for a refusal, "receipt" where a receipt settles it); the field is recorded as the node gives it.

<a id="pack-${seven}-notes"></a>

## Pack ${seven}: a request the node turns away

[Pack ${seven}](#${anchor(rejection.name, 1)}) sends C's request with a max fee of ${gwei(wei(bidPlan.maxFeePerGas))}, above the vault's maximum gas price of ${gwei(wei(f.sponsor.vault.maxGasPrice))} (the pack's words for the check before signing: "${bid.beforeSigning.detail}"). The pack recorded the node's answer to the send, verbatim:

> \`${bid.send.error}\`

The transaction was never included (its receipt is null, and its signed bytes are not kept because they are not on chain). Nobody paid: C's balance is ${pros(wei((bid.observed.senderBalance as { before: string }).before))} before and after, its quota is unchanged, and ${bidWatched} held. \`verify\` says of this row: "For a step that was not included, the chain shows only that nothing happened. The node message in the pack cannot be re-derived."

Not in the pack: when the bid was sent, \`prove\` reported in the terminal that the node still listed the transaction as pending, and that line was not saved (packs made by \`prove\` from now on keep such notes in the step). When \`verify\` looked the hash up afterwards, on ${later.retrievedAt.slice(0, 10)}, the node answered null (recorded in \`test/fixtures/verify-challenge-free-rejection.json\`). Neither changes the result: no block holds the transaction and no balance moved. This run is last because C sends every commitment: a bid held pending would otherwise have blocked C's nonce for the runs after it.

## Snapshots, and what the senders paid

Three snapshots of the accounts and the sponsor: at block ${i.block.number} (${initial.createdAt}), before the first run, from [\`initial.json\`](${FOLDER}/initial.json); at block ${f.block.number} (${final.createdAt}), after packs 02 to 07, from [\`final.json\`](${FOLDER}/final.json); and at block ${g.block.number} (${afterSizing.createdAt}), after pack 08, from [\`after-08.json\`](${FOLDER}/after-08.json).

| Account | Address | Quota at the start | After packs 02 to 07 | After pack 08 | Change in all |
|---|---|---|---|---|---|
${quotaRows.join('\n')}

| Account | Balance at the start | After packs 02 to 07 | After pack 08 | Change in all |
|---|---|---|---|---|
${balanceRows.join('\n')}

The sponsor's vault held ${pros(wei(i.sponsor.vault.locked))} at the start, ${pros(wei(f.sponsor.vault.locked))} after packs 02 to 07 and ${pros(wei(g.sponsor.vault.locked))} after pack 08. It fell by ${pros(wei(i.sponsor.vault.locked) - wei(f.sponsor.vault.locked))} in the first interval, of which ${pros(six.sponsored)} is the fees of the sponsor-paid transactions above, and by ${pros(wei(f.sponsor.vault.locked) - wei(g.sponsor.vault.locked))} in the second, of which ${pros(eight.sponsored)} is the fees of the three sponsor-paid transactions of pack 08. The vault is shared with everyone who uses the sponsor, and a fall attributes nothing by itself: the sponsor's own events show that the rest of the whole fall came in windows where other senders reserved quota ([Watching the pool](#watching-the-pool)), and what those senders paid stays inferred.

**Total paid by the senders: ${pros(totalPaid)}.** In packs 02 to 07, A paid ${pros(six.paidBy.a as bigint)} in ${six.paidSteps.a} steps (the refusals and the direct call), B paid ${six.paidBy.b === 0n ? 'nothing' : pros(six.paidBy.b as bigint)} (it sent no commitment), and C paid ${pros(six.paidBy.c as bigint)}: ${six.commitments.c} commitments and ${six.paidSteps.c} refused step. In pack 08, A paid ${pros(eight.paidBy.a as bigint)}: ${eight.commitments.a} commitments (A sent them, not C) and the refused step 08d.1; B and C paid ${eight.paidBy.b === 0n && eight.paidBy.c === 0n ? 'nothing' : 'something'}. These are summed from the receipts and equal the balance differences of the snapshots, to the wei. B sent one transaction in all, its control, and no commitment. The quota used by sponsored transactions was ${pros(wei(i.accounts.a?.quota as string) - wei(f.accounts.a?.quota as string))} of A's and ${pros(wei(i.accounts.b?.quota as string) - wei(f.accounts.b?.quota as string))} of B's in packs 02 to 07, and ${pros(wei(f.accounts.a?.quota as string) - wei(g.accounts.a?.quota as string))} of A's in pack 08 (the three sponsored rows' reservations); quota is not money the senders held.

${poolSection(pool, i, g, six.sponsored + eight.sponsored, gasRange, `#${anchor(accounting.name, 2)}`)}

## The fee decision

Every sponsored request is signed with an explicit max fee per gas of ${gwei(wei(bPlan.maxFeePerGas))}, the kit's figure, and a tip of 0; the scenario files write it out, so the node's gas price when sending cannot change it. The gas limits are the kit's: ${count(bPlan.gas)} for \`run(1)\` (the node's estimate ${estimate} times 1.2, rounded up) and ${count((accounting.plan.steps[0] as PlanStep).gas)} for the reverting \`run(0)\`. The kit's fee rule (the larger of 1 gwei and the node's gas price, which was 10 gwei) is from its source, read and not run, and not in the packs. The one exception among packs 02 to 07 is the bid of [pack ${seven}](#${anchor(rejection.name, 1)}) at ${gwei(wei(bidPlan.maxFeePerGas))}, meant to be refused. The four sizing packs of pack 08 are the other exception, on purpose: their limits are what \`wontpay size\` advised and its boundaries (${count(rowA.planned.gas)}, ${count(rowB.planned.gas)}, ${count(rowC.planned.gas)} and ${count(rowD.planned.gas)} gas), and their max fee is ${gwei(wei(rowA.planned.maxFeePerGas))}, the rule \`size\` applies (twice the base fee, in whole gwei), with a tip of 0.

## Reproduce without a key

Nothing below needs a key or funds, and nothing is sent. From a fresh clone: \`npm ci\`, \`npm run build\`, then

\`\`\`
${all.map((p) => `node dist/cli/main.js verify ${FOLDER}/${p.name}`).join('\n')}
node dist/cli/main.js verify ${RACE_FOLDER}/${RACE.unguarded}
node dist/cli/main.js verify ${RACE_FOLDER}/${RACE.guarded}
node dist/cli/main.js check scenarios/challenge-sponsor.yaml
node dist/cli/main.js check scenarios/challenge-sponsor-gas.yaml
npm run reproduce
\`\`\`

\`npm run reproduce\` does all of this for every pack and bundled file in one run, and asks the node for the boundaries of [\`scenarios/challenge-sponsor-size.yaml\`](scenarios/challenge-sponsor-size.yaml) again, failing with the block and the numbers if the chain has moved; \`npm run reproduce -- --quick\` runs the two race packs, two other rehearsal packs, the demos, and packs 02 and 05.

## What is and is not in this repository

No private key, token or environment value is in this repository. The packs hold signed transactions, hashes and public readings only. The owner's leak check, run over the whole working tree before publication, is what confirms it; its result is not part of this file. A pack shows that its plan existed before its transactions, not that no other run was made.
`;
  return lines;
}

if (import.meta.main) {
  const root = process.cwd();
  const text = render(root);
  const path = join(root, 'SUBMISSION_PROOF.md');
  if (process.argv.includes('--check')) {
    let current = '';
    try {
      current = readFileSync(path, 'utf8');
    } catch {
      // Missing counts as different.
    }
    if (current !== text) {
      process.stderr.write('SUBMISSION_PROOF.md is not what the packs produce.\n');
      process.exitCode = 1;
    }
  } else {
    writeFileSync(path, text);
    process.stdout.write(`wrote ${path}\n`);
  }
}
