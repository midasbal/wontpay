/**
 * `monitor`: one run of read-only checks on a sponsor and its vault, in this order: the endpoint,
 * the settings against a pinned baseline, the admission probe, the vault against the user's floor,
 * the accounts' quota and runway, and the forecast. Nothing here signs or sends, and nothing here
 * states a distance to the water level: the chain does not let anyone read it.
 */
import type { Address, Hex } from 'viem';
import {
  IMPLEMENTATION_SLOT,
  readAccount,
  readVault,
  type VaultState,
} from '../admission/state.ts';
import { ATLANTIC } from '../chain.ts';
import { CannotJudgeError, InputError } from '../errors.ts';
import { formatAmount } from '../explain.ts';
import { object, quantity } from '../rpc/parse.ts';
import type { Rpc } from '../rpc/rpc.ts';
import { gwei } from '../size/fee.ts';
import { KNOWN_VIEWS, quotaView, readQuota } from '../suite/quota.ts';
import type { QuotaView } from '../suite/types.ts';
import { type Admission, admissionProbe } from './admission.ts';
import { type Baseline, compareBaseline, type Drift, showPin } from './baseline.ts';
import { type Forecast, forecast, spanText, WINDOW_BLOCKS } from './forecast.ts';
import { KNOWN_GETTERS, type KnownGetter, readView, VAULT_STATUS } from './known.ts';
import { type Meter, metered } from './meter.ts';
import { blockTime, boundariesBack, readSeries } from './series.ts';

export type { Baseline } from './baseline.ts';

/** The exit code a run ends with. 3 and 4 are the CLI's: could not judge, endpoint failed. */
export const MONITOR_EXIT = {
  ok: 0,
  usage: 2,
  cannotJudge: 3,
  rpc: 4,
  settingsChanged: 10,
  notAdmitted: 11,
  vault: 12,
  runway: 13,
  forecast: 14,
} as const;

export type MonitorCheckName =
  | 'endpoint'
  | 'settings'
  | 'admission'
  | 'vault'
  | 'quota'
  | 'forecast';
export type CheckStatus = 'ok' | 'alert' | 'unknown' | 'not-run';

const ALERT_CODE: Record<MonitorCheckName, number> = {
  endpoint: MONITOR_EXIT.cannotJudge,
  settings: MONITOR_EXIT.settingsChanged,
  admission: MONITOR_EXIT.notAdmitted,
  vault: MONITOR_EXIT.vault,
  quota: MONITOR_EXIT.runway,
  forecast: MONITOR_EXIT.forecast,
};

export interface MonitorAccount {
  name: string;
  address: Address;
}

/** The request the probe and the runway are about. */
export interface MonitorSize {
  gas: bigint;
  maxFeePerGas: bigint;
  /** Where it came from, for the output. */
  label: string;
  /** Sends the probe when given. */
  sender?: MonitorAccount;
  /** Default the sender, with no data. */
  to?: Address;
  data?: Hex;
  /**
   * True when `to` and `data` are the user's own request (a scenario step, or `--to` and `--data`
   * both given). Otherwise the probe is a stand-in with this gas and fee, and says so.
   */
  yours?: boolean;
}

export interface MonitorOptions {
  sponsor: Address;
  baseline?: Baseline;
  /** Getters declared with `--view`. */
  views?: readonly KnownGetter[];
  /** A quota view declared with `--quota`. */
  quota?: { view: string; field?: string };
  /** A quota view a scenario file declares, already built. It is used, and not written to a baseline. */
  quotaView?: QuotaView;
  accounts?: readonly MonitorAccount[];
  /** Wei. Without it the vault is read and the floor and the forecast are not run. */
  floor?: bigint;
  size?: MonitorSize;
  /** Alert when an account can send fewer requests of the size than this. */
  minRunway?: bigint;
  /** Windows of 1,000 blocks of history; needs a floor. */
  history?: number;
  /** Seconds: alert when the fastest end of the forecast is within this. */
  warnWithin?: bigint;
  /** Refuse to start a run planned above this many requests. Default 300. */
  maxRequests?: number;
  /** Told the plan before anything is read. */
  onPlan?: (plan: MonitorPlan) => void;
}

export const DEFAULT_MAX_REQUESTS = 300;

export interface MonitorPlan {
  requests: number;
  parts: Record<string, number>;
  /** true: a part is an upper bound (the quota view is not known and is looked for). */
  atMost: boolean;
}

const hasImplementation = (baseline: Baseline | undefined, who: 'sponsor' | 'registry') =>
  baseline !== undefined && !/^0x0*$/.test(baseline.pins[`${who}.implementation`] ?? '0x0');

/** What a run will ask of the endpoint, from the options and the baseline, before it reads. */
export function planRun(options: MonitorOptions): MonitorPlan {
  const { baseline } = options;
  const parts: Record<string, number> = { endpoint: 2 };
  let atMost = false;
  const viaStatus = baseline?.views.includes(VAULT_STATUS) === true;
  if (baseline) {
    parts.settings =
      2 +
      (hasImplementation(baseline, 'sponsor') ? 1 : 0) +
      (2 + (hasImplementation(baseline, 'registry') ? 1 : 0) + 1) +
      baseline.views.length;
  }
  parts.vault = viaStatus ? 0 : 5;
  const accounts = options.accounts?.length ?? 0;
  if (accounts > 0) {
    const known =
      options.quota !== undefined || options.quotaView !== undefined || baseline?.quotaView != null;
    parts.quota = accounts + (known ? 0 : KNOWN_VIEWS.length - 1);
    if (!known) atMost = true;
  }
  if (options.size?.sender) parts.probe = 2;
  if (options.history !== undefined && options.floor !== undefined) {
    parts.forecast = 2 * options.history + 1;
  }
  return { requests: Object.values(parts).reduce((a, b) => a + b, 0), parts, atMost };
}

export interface MonitorCheckResult {
  check: MonitorCheckName;
  status: CheckStatus;
  /** One sentence or more, as printed. */
  text: string[];
  /** One JSON line each; the report adds the common fields. */
  records: Record<string, unknown>[];
  requests: number;
}

export interface MonitorReport {
  schemaVersion: 1;
  host: string;
  sponsor: Address;
  /** The block every state read names. */
  block: bigint;
  checks: MonitorCheckResult[];
  alerts: { check: MonitorCheckName; code: number; text: string }[];
  unknown: { check: MonitorCheckName; text: string }[];
  exit: number;
  requests: number;
  planned: number;
  /** The plan was an upper bound (the quota view was looked for). */
  plannedAtMost: boolean;
}

const count = (n: bigint | number) => n.toLocaleString('en-US');

/** The address in an EIP-1967 implementation slot, or null for none. */
async function implementationOf(rpc: Rpc, who: Address, at: Hex): Promise<Hex | null> {
  const value = quantity(
    await rpc.result('eth_getStorageAt', [who, IMPLEMENTATION_SLOT, at]),
    'implementation slot',
  );
  return value === 0n ? null : (`0x${value.toString(16).padStart(40, '0').slice(-40)}` as Hex);
}

/** The code hash of a contract, and of what it forwards to when it is a proxy. */
async function readCode(
  rpc: Rpc,
  who: Address,
  name: string,
  at: Hex,
): Promise<Record<string, string>> {
  const pins: Record<string, string> = {
    [`${name}.codeHash`]: (await readAccount(rpc, who, at)).codeHash,
  };
  const implementation = await implementationOf(rpc, who, at);
  pins[`${name}.implementation`] = implementation ?? `0x${'0'.repeat(40)}`;
  if (implementation !== null) {
    pins[`${name}.implementationCodeHash`] = (await readAccount(rpc, implementation, at)).codeHash;
  }
  return pins;
}

export async function readPins(
  rpc: Rpc,
  sponsor: Address,
  at: Hex,
): Promise<Record<string, string>> {
  const pins = await readCode(rpc, sponsor, 'sponsor', at);
  Object.assign(pins, await readCode(rpc, ATLANTIC.sponsorRegistry, 'registry', at));
  pins['registry.paused'] =
    (await readView(rpc, ATLANTIC.sponsorRegistry, 'paused()', at)) ?? 'unreadable';
  return pins;
}

async function readHead(rpc: Rpc) {
  const head = object(await rpc.result('eth_getBlockByNumber', ['latest', false]), 'head block');
  return {
    number: quantity(head.number, 'block number'),
    time: quantity(head.timestamp, 'block time'),
  };
}

async function requireChain(rpc: Rpc, expected: bigint | null): Promise<void> {
  const id = quantity(await rpc.result('eth_chainId', []), 'chain id');
  if (id !== ATLANTIC.chainId || (expected !== null && id !== expected)) {
    throw new CannotJudgeError(
      `${rpc.host} is chain ${id}, not Pharos Atlantic (${ATLANTIC.chainId}${expected !== null && expected !== ATLANTIC.chainId ? `, nor the baseline's ${expected}` : ''}).`,
    );
  }
}

/** The four words of `vaultStatus()`, or null when it is not that. */
function vaultStatusOf(raw: Hex | null | undefined): VaultState | null {
  if (!raw || raw.length !== 2 + 64 * 4) return null;
  const words = raw
    .slice(2)
    .match(/.{64}/g)
    ?.map((w) => BigInt(`0x${w}`));
  if (words?.length !== 4) return null;
  return {
    payer: '0x0000000000000000000000000000000000000000',
    locked: words[0] as bigint,
    maxGasPrice: words[1] as bigint,
    pendingWithdrawal: { amount: words[2] as bigint, claimableAtBlock: words[3] as bigint },
  };
}

export interface QuotaFound {
  view: QuotaView;
  /** As `quotaView` reads it, for the baseline. */
  source: { view: string; field?: string } | null;
  /** The value read for the first account while looking, so it is not asked twice. */
  first: bigint | null;
}

function quotaFrom(source: { view: string; field?: string }, target: Address): QuotaView {
  const made = quotaView(source.view, source.field, target);
  if (made === 'shape' || made === 'field') {
    throw new InputError(
      `The quota view "${source.view}" is not written as name(address) returns (uint256 remaining, ...).`,
    );
  }
  return made;
}

/** Declared, then the baseline's, then the known getters one by one against the first account. */
async function quotaViewFor(
  rpc: Rpc,
  options: {
    sponsor: Address;
    quota?: { view: string; field?: string };
    quotaView?: QuotaView;
    baseline?: Baseline;
  },
  first: Address | undefined,
  at: Hex,
): Promise<QuotaFound | null> {
  if (options.quotaView) return { view: options.quotaView, source: null, first: null };
  const given = options.quota ?? options.baseline?.quotaView ?? undefined;
  if (given) return { view: quotaFrom(given, options.sponsor), source: given, first: null };
  if (first === undefined) return null;
  for (const candidate of KNOWN_VIEWS) {
    const view = quotaView(candidate.view, candidate.field, options.sponsor);
    if (view === 'shape' || view === 'field') continue;
    const value = await readQuota(rpc, view, first, at);
    if (value !== null) {
      return {
        view,
        source: { view: candidate.view, ...(candidate.field ? { field: candidate.field } : {}) },
        first: value,
      };
    }
  }
  return null;
}

/** `--quota`, checked before any request: a view written as name(address) returns (uint256 ...). */
export function declaredQuota(view: string): { view: string } {
  quotaFrom({ view }, ATLANTIC.faucetSponsor);
  return { view: view.trim() };
}

export const reservationOf = (size: Pick<MonitorSize, 'gas' | 'maxFeePerGas'>): bigint =>
  size.gas * size.maxFeePerGas;

/** Whole requests of that reservation the quota covers. Rounded down; null for a zero reservation. */
export function runway(quota: bigint, reservation: bigint): bigint | null {
  return reservation <= 0n ? null : quota / reservation;
}

export interface BaselineResult {
  baseline: Baseline;
  /** Getters tried that did not answer, so are not in the baseline. */
  absent: string[];
  requests: number;
  notes: string[];
}

/** What `--write-baseline` writes: one block, every known getter tried once. */
export async function baselineOf(
  rpc: Rpc,
  options: {
    sponsor: Address;
    madeAt: string;
    accounts?: readonly MonitorAccount[];
    views?: readonly KnownGetter[];
    quota?: { view: string; field?: string };
    quotaView?: QuotaView;
  },
): Promise<BaselineResult> {
  const meter = metered(rpc);
  const r = meter.rpc;
  const { sponsor } = options;
  const head = await readHead(r);
  await requireChain(r, null);
  const at = `0x${head.number.toString(16)}` as Hex;
  const pins = await readPins(r, sponsor, at);
  const wanted = [...KNOWN_GETTERS, ...(options.views ?? [])];
  const views: string[] = [];
  const absent: string[] = [];
  const raw = new Map<string, Hex>();
  for (const getter of wanted) {
    const value = await readView(r, sponsor, getter.signature, at);
    if (value === null) {
      absent.push(getter.signature);
      continue;
    }
    views.push(getter.signature);
    raw.set(getter.signature, value);
    if (getter.pinned) pins[`view.${getter.signature}`] = value;
  }
  const notes: string[] = [];
  const status = vaultStatusOf(raw.get(VAULT_STATUS));
  let vault: VaultState | null = status;
  if (vault === null) {
    vault = await readVault(r, sponsor, at).catch(() => null);
  }
  if (vault?.maxGasPrice != null) pins['vault.maxGasPrice'] = vault.maxGasPrice.toString();
  else notes.push("The vault's maximum gas price could not be read, so it is not pinned.");
  const quotaInfo: Record<string, string> = {};
  const accounts = options.accounts ?? [];
  const found = await quotaViewFor(
    r,
    {
      sponsor,
      ...(options.quota ? { quota: options.quota } : {}),
      ...(options.quotaView ? { quotaView: options.quotaView } : {}),
    },
    accounts[0]?.address,
    at,
  );
  if (accounts.length > 0 && found === null) {
    notes.push('No quota view answered, so no quota is recorded.');
  }
  if (found) {
    for (const [i, account] of accounts.entries()) {
      const value =
        i === 0 && found.first !== null
          ? found.first
          : await readQuota(r, found.view, account.address, at);
      if (value !== null) quotaInfo[account.address.toLowerCase()] = value.toString();
    }
  }
  return {
    baseline: {
      schemaVersion: 1,
      madeAt: options.madeAt,
      block: head.number.toString(),
      chainId: ATLANTIC.chainId.toString(),
      sponsor,
      pins,
      views,
      quotaView: found?.source ?? null,
      information: { locked: vault?.locked.toString() ?? '', quota: quotaInfo },
    },
    absent,
    requests: meter.total(),
    notes,
  };
}

const sumTo = (m: Meter, name: string) => m.counts()[name] ?? 0;

export async function monitor(rpc: Rpc, options: MonitorOptions): Promise<MonitorReport> {
  const { sponsor, baseline } = options;
  if (baseline && baseline.sponsor.toLowerCase() !== sponsor.toLowerCase()) {
    throw new InputError(`The baseline is for ${baseline.sponsor}, not ${sponsor}.`);
  }
  const plan = planRun(options);
  const cap = options.maxRequests ?? DEFAULT_MAX_REQUESTS;
  if (plan.requests > cap) {
    throw new InputError(
      `This run is planned at ${plan.atMost ? 'up to ' : ''}${plan.requests} requests, above --max-requests ${cap}. Raise it, or ask for less history.`,
    );
  }
  options.onPlan?.(plan);
  const meter = metered(rpc);
  const r = meter.rpc;
  const declared = options.views ?? [];

  // --- Endpoint: the head every state read names, and the chain.
  meter.section('endpoint');
  const head = await readHead(r);
  await requireChain(r, baseline ? BigInt(baseline.chainId) : null);
  const N = head.number;
  const at = `0x${N.toString(16)}` as Hex;

  // --- Probe first, while the head is the one just read: at the head, then the head again, so that
  // "at block" is true to within a block or two and not to within the length of the run.
  meter.section('probe');
  let admission: Admission | null = null;
  let probeBlocks: { before: bigint; after: bigint } | null = null;
  const size = options.size;
  if (size?.sender) {
    admission = await admissionProbe(r, {
      sender: size.sender.address,
      to: size.to ?? size.sender.address,
      data: size.data ?? '0x',
      gas: size.gas,
      maxFeePerGas: size.maxFeePerGas,
      sponsor,
    });
    probeBlocks = { before: N, after: (await readHead(r)).number };
  }

  // --- Reads. Settings: the pins and the getters the baseline lists.
  let pins: Record<string, string> = {};
  const views = new Map<string, Hex | null>();
  if (baseline) {
    meter.section('settings');
    pins = await readPins(r, sponsor, at);
    for (const signature of baseline.views)
      views.set(signature, await readView(r, sponsor, signature, at));
    for (const [signature, raw] of views) {
      if (raw !== null && baseline.pins[`view.${signature}`] !== undefined)
        pins[`view.${signature}`] = raw;
    }
  }

  // --- Vault: through vaultStatus() when it answers, else the registry.
  meter.section('vault');
  let vault: VaultState | null = vaultStatusOf(views.get(VAULT_STATUS));
  let vaultFailure: string | null = null;
  if (vault === null) {
    try {
      vault = await readVault(r, sponsor, at);
    } catch (error) {
      if (!(error instanceof CannotJudgeError)) throw error;
      vaultFailure = error.message;
    }
  }
  if (baseline && vault?.maxGasPrice != null)
    pins['vault.maxGasPrice'] = vault.maxGasPrice.toString();

  // --- Quota.
  meter.section('quota');
  const accounts = options.accounts ?? [];
  const found =
    accounts.length > 0
      ? await quotaViewFor(
          r,
          {
            sponsor,
            ...(options.quota ? { quota: options.quota } : {}),
            ...(options.quotaView ? { quotaView: options.quotaView } : {}),
            ...(baseline ? { baseline } : {}),
          },
          accounts[0]?.address,
          at,
        )
      : null;
  const quotas: { account: MonitorAccount; remaining: bigint | null }[] = [];
  for (const [i, account] of accounts.entries()) {
    const remaining = !found
      ? null
      : i === 0 && found.first !== null
        ? found.first
        : await readQuota(r, found.view, account.address, at);
    quotas.push({ account, remaining });
  }

  // --- History for the forecast.
  meter.section('forecast');
  let result: Forecast | null = null;
  let historyNote: string | null = null;
  const registryChanged =
    baseline !== undefined &&
    Object.keys(pins).some(
      (k) => k.startsWith('registry.') && k !== 'registry.paused' && pins[k] !== baseline.pins[k],
    );
  if (options.history !== undefined && options.floor !== undefined && vault && !registryChanged) {
    const bounds = boundariesBack(N, options.history);
    const series = await readSeries(r, {
      payer: sponsor,
      bounds,
      known: new Map([[N, vault.locked]]),
    });
    const startTime = await blockTime(r, bounds[0] as bigint);
    result = forecast({
      windows: series.windows,
      floor: options.floor,
      startTime,
      endTime: head.time,
    });
  } else if (options.history !== undefined) {
    historyNote = registryChanged
      ? 'Forecast: not run (the registry changed since the baseline, so its events may differ).'
      : options.floor === undefined
        ? 'Forecast: not run (give --floor).'
        : 'Forecast: not run (the vault could not be read).';
  }

  // --- Build the checks, in the order they are reported.
  const checks: MonitorCheckResult[] = [];
  const host = rpc.host;
  const add = (c: Omit<MonitorCheckResult, 'requests'>) =>
    checks.push({
      ...c,
      requests: sumTo(meter, c.check) + (c.check === 'admission' ? sumTo(meter, 'probe') : 0),
    });

  const read = `read at block ${count(N)} from ${host}, chain ${ATLANTIC.chainId}`;
  add({
    check: 'endpoint',
    status: 'ok',
    text: [read],
    records: [{ status: 'ok', chainId: ATLANTIC.chainId.toString(), text: read }],
  });
  add(settingsCheck(baseline, pins, declared, N));
  add(admissionCheck(admission, probeBlocks, size, vault));
  add(vaultCheck(vault, vaultFailure, options.floor, size, N, baseline));
  add(quotaCheck(quotas, found, size, options.minRunway));
  add(forecastCheck(result, historyNote, options));

  const alerts: MonitorReport['alerts'] = [];
  const unknown: MonitorReport['unknown'] = [];
  for (const c of checks) {
    for (const rec of c.records) {
      const text = String(rec.text ?? c.text[0] ?? '');
      if (rec.status === 'alert') alerts.push({ check: c.check, code: ALERT_CODE[c.check], text });
      else if (rec.status === 'unknown') unknown.push({ check: c.check, text });
    }
  }
  const exit =
    alerts.length > 0
      ? Math.min(...alerts.map((a) => a.code))
      : unknown.length > 0
        ? MONITOR_EXIT.cannotJudge
        : MONITOR_EXIT.ok;
  return {
    schemaVersion: 1,
    host,
    sponsor,
    block: N,
    checks,
    alerts,
    unknown,
    exit,
    requests: meter.total(),
    planned: plan.requests,
    plannedAtMost: plan.atMost,
  };
}

function settingsCheck(
  baseline: Baseline | undefined,
  pins: Record<string, string>,
  declared: readonly KnownGetter[],
  block: bigint,
): Omit<MonitorCheckResult, 'requests'> {
  if (!baseline) {
    const text = 'not run: give --baseline (write one with --write-baseline)';
    return {
      check: 'settings',
      status: 'not-run',
      text: [text],
      records: [{ status: 'not-run', text }],
    };
  }
  const drift = compareBaseline(baseline, pins);
  const pinned = Object.keys(baseline.pins).length;
  if (drift.length === 0) {
    const text = `same as the baseline of block ${baseline.block} (${baseline.madeAt}): ${pinned} pinned, read at block ${count(block)}`;
    return {
      check: 'settings',
      status: 'ok',
      text: [text],
      records: [{ status: 'ok', block: block.toString(), pinned, changed: [], text }],
    };
  }
  const lines = drift.map(
    (d: Drift) =>
      `CHANGED: ${d.pin.replace(/^view\./, '')} was ${showPin(d.pin, d.was, declared)}, now ${showPin(d.pin, d.now, declared)}`,
  );
  return {
    check: 'settings',
    status: 'alert',
    text: [
      `${drift.length} of ${pinned} pinned differ from the baseline of block ${baseline.block} (${baseline.madeAt}), read at block ${count(block)}:`,
      ...lines,
    ],
    records: [
      {
        status: 'alert',
        block: block.toString(),
        pinned,
        changed: drift.map((d) => ({ pin: d.pin, was: d.was, now: d.now })),
        text: `${drift.length} pinned settings changed: ${lines.join('; ')}`,
      },
    ],
  };
}

const fundingWords: Record<164 | 165 | 166, string> = {
  164: 'the vault is below the water level, which the chain does not let anyone read',
  165: "the request's max fee is above the vault's maximum gas price, or the payer has no funded vault",
  166: 'a withdrawal is pending on the vault',
};

/** What the probe actually sent, in words, and whether that is the user's own request. */
function probedRequest(size: MonitorSize & { sender: MonitorAccount }): {
  text: string;
  yours: boolean;
  record: { from: string; to: string; dataBytes: number; yours: boolean };
} {
  const to = size.to ?? size.sender.address;
  const dataBytes = size.data === undefined ? 0 : (size.data.length - 2) / 2;
  const itself = to.toLowerCase() === size.sender.address.toLowerCase();
  const target = itself ? 'itself' : to;
  const data = dataBytes === 0 ? 'no data' : `${count(BigInt(dataBytes))} bytes of data`;
  const yours = size.yours === true;
  const fee = `${count(size.gas)} gas, ${gwei(size.maxFeePerGas)}`;
  const text = yours
    ? `${size.sender.name}'s request (a call to ${target} with ${data}; ${fee})`
    : dataBytes === 0 && itself
      ? `an empty call from ${size.sender.name} to itself (${fee})`
      : `a call from ${size.sender.name} to ${target} with ${data} (${fee})`;
  return {
    text,
    yours,
    record: { from: size.sender.address, to, dataBytes, yours },
  };
}

const NOT_YOURS =
  "That is not your request: only its gas and fee were given. Admission is judged before willPay, so this holds for the vault's funding checks at that gas and fee, and for nothing more.";

function admissionCheck(
  admission: Admission | null,
  blocks: { before: bigint; after: bigint } | null,
  size: MonitorSize | undefined,
  vault: VaultState | null,
): Omit<MonitorCheckResult, 'requests'> {
  if (admission === null || blocks === null || !size?.sender) {
    const text = size
      ? 'not run: no sender for the probe (give --probe-from, or a scenario file or --from-size)'
      : 'not run: no request to probe (give --gas and --max-fee with --probe-from, --from-size, or a scenario file)';
    return {
      check: 'admission',
      status: 'not-run',
      text: [text],
      records: [{ status: 'not-run', text }],
    };
  }
  const where =
    blocks.before === blocks.after
      ? `at block ${count(blocks.after)}`
      : `between blocks ${count(blocks.before)} and ${count(blocks.after)}`;
  const probed = probedRequest({ ...size, sender: size.sender });
  const whose = probed.text;
  const base = {
    probedFrom: blocks.before.toString(),
    probedTo: blocks.after.toString(),
    sender: size.sender.address,
    probed: probed.record,
    gas: size.gas.toString(),
    maxFeePerGas: size.maxFeePerGas.toString(),
  };
  const note = probed.yours ? '' : ` ${NOT_YOURS}`;
  if (admission.status === 'admitted') {
    const text = `admitted ${where}: the node's funding checks passed for ${whose}.${note} This says nothing about the next block, and nothing about whether willPay approves ${probed.yours ? 'it' : 'your request'} (use check).`;
    return {
      check: 'admission',
      status: 'ok',
      text: [text],
      records: [{ status: 'ok', ...base, answer: 'admitted', code: null, text }],
    };
  }
  if (admission.status === 'refused') {
    const cap =
      admission.code === 165 && vault?.maxGasPrice != null
        ? ` (the vault's maximum is ${gwei(vault.maxGasPrice)})`
        : '';
    const text = `NOT admitted ${where}: ${admission.code}, ${fundingWords[admission.code]}${cap}, for ${whose}.${note}`;
    return {
      check: 'admission',
      status: 'alert',
      text: [text],
      records: [{ status: 'alert', ...base, answer: 'refused', code: admission.code, text }],
    };
  }
  const text = `could not tell ${where}: the node answered "${admission.message}" for ${whose}.${note}`;
  return {
    check: 'admission',
    status: 'unknown',
    text: [text],
    records: [{ status: 'unknown', ...base, answer: 'unknown', code: null, text }],
  };
}

const NO_DISTANCE =
  'The chain does not let anyone read the water level, so no distance to it is stated.';

function vaultCheck(
  vault: VaultState | null,
  failure: string | null,
  floor: bigint | undefined,
  size: MonitorSize | undefined,
  block: bigint,
  baseline: Baseline | undefined,
): Omit<MonitorCheckResult, 'requests'> {
  if (vault === null) {
    const text = `could not read the vault at block ${count(block)}: ${failure ?? 'unreadable'}`;
    return {
      check: 'vault',
      status: 'unknown',
      text: [text],
      records: [{ status: 'unknown', block: block.toString(), text }],
    };
  }
  const lines: string[] = [];
  const reasons: string[] = [];
  let status: CheckStatus = 'ok';
  const cap = vault.maxGasPrice === null ? 'not read' : gwei(vault.maxGasPrice);
  const pending = vault.pendingWithdrawal;
  let line = `${formatAmount(vault.locked)} locked at block ${count(block)}`;
  if (floor !== undefined) {
    line +=
      vault.locked >= floor
        ? `, ${formatAmount(vault.locked - floor)} above your floor of ${formatAmount(floor)}`
        : '';
    if (vault.locked < floor) {
      status = 'alert';
      reasons.push(
        `the vault holds ${formatAmount(vault.locked)}, ${formatAmount(floor - vault.locked)} below your floor of ${formatAmount(floor)}`,
      );
    }
  }
  line += `; maximum gas price ${cap}`;
  if (pending.amount > 0n) {
    status = 'alert';
    const ready =
      pending.claimableAtBlock <= block
        ? 'claimable now'
        : `claimable from block ${count(pending.claimableAtBlock)}`;
    reasons.push(`a withdrawal of ${formatAmount(pending.amount)} is pending, ${ready}`);
  } else {
    line += '; no withdrawal pending';
  }
  if (size && vault.maxGasPrice !== null && size.maxFeePerGas > vault.maxGasPrice) {
    status = 'alert';
    reasons.push(
      `the request's max fee ${gwei(size.maxFeePerGas)} is above the vault's maximum gas price ${gwei(vault.maxGasPrice)}`,
    );
  }
  lines.push(line, ...reasons.map((r) => `ALERT: ${r}`), NO_DISTANCE);
  if (floor === undefined) lines.push('Floor: not run (give --floor).');
  if (baseline && BigInt(baseline.information.locked || '0') !== vault.locked) {
    lines.push(
      `Since the baseline (block ${baseline.block}) the locked balance changed from ${formatAmount(BigInt(baseline.information.locked || '0'))}; that is not an alert.`,
    );
  }
  return {
    check: 'vault',
    status,
    text: lines,
    records: [
      {
        status,
        block: block.toString(),
        locked: vault.locked.toString(),
        floor: floor?.toString() ?? null,
        maxGasPrice: vault.maxGasPrice?.toString() ?? null,
        pending: pending.amount.toString(),
        claimableAtBlock: pending.claimableAtBlock.toString(),
        waterLevel: 'not readable',
        text: reasons.length > 0 ? reasons.join('; ') : line,
      },
    ],
  };
}

function quotaCheck(
  quotas: { account: MonitorAccount; remaining: bigint | null }[],
  found: QuotaFound | null,
  size: MonitorSize | undefined,
  minRunway: bigint | undefined,
): Omit<MonitorCheckResult, 'requests'> {
  if (quotas.length === 0) {
    const text = 'not run: give an account with --account name=0x...';
    return {
      check: 'quota',
      status: 'not-run',
      text: [text],
      records: [{ status: 'not-run', text }],
    };
  }
  const reservation = size ? reservationOf(size) : null;
  const text: string[] = [];
  const records: Record<string, unknown>[] = [];
  for (const { account, remaining } of quotas) {
    if (remaining === null) {
      const why =
        found === null
          ? 'no quota view answered (declare one with --quota)'
          : 'the quota view did not answer';
      const t = `${account.name}: unreadable, ${why}`;
      text.push(t);
      records.push({ status: 'unknown', account: account.name, address: account.address, text: t });
      continue;
    }
    const left = reservation === null ? null : runway(remaining, reservation);
    let status: CheckStatus = 'ok';
    let t = `${account.name} ${formatAmount(remaining)}`;
    if (left !== null && reservation !== null && size) {
      t += `: ${count(left)} more request${left === 1n ? '' : 's'} of ${formatAmount(reservation)} (${count(size.gas)} gas x ${gwei(size.maxFeePerGas)}, rounded down)`;
      if (minRunway !== undefined && left < minRunway) {
        status = 'alert';
        t += `; ALERT: fewer than your minimum of ${count(minRunway)}`;
      }
    } else if (minRunway !== undefined) {
      status = 'unknown';
      t += '; runway not run (give --gas and --max-fee, or --from-size)';
    }
    text.push(t);
    records.push({
      status,
      account: account.name,
      address: account.address,
      remaining: remaining.toString(),
      reservation: reservation?.toString() ?? null,
      runway: left === null ? null : Number(left),
      text: t,
    });
  }
  const status: CheckStatus = records.some((r) => r.status === 'alert')
    ? 'alert'
    : records.some((r) => r.status === 'unknown')
      ? 'unknown'
      : 'ok';
  return { check: 'quota', status, text, records };
}

function forecastCheck(
  result: Forecast | null,
  note: string | null,
  options: MonitorOptions,
): Omit<MonitorCheckResult, 'requests'> {
  if (result === null) {
    const text =
      note ??
      `Forecast: not run (give --history${options.floor === undefined ? ' and --floor' : ''}).`;
    return {
      check: 'forecast',
      status: 'not-run',
      text: [text],
      records: [{ status: 'not-run', text }],
    };
  }
  const base = { windowBlocks: WINDOW_BLOCKS.toString(), kind: result.kind, text: result.text };
  if (result.kind === 'range') {
    const near = options.warnWithin !== undefined && result.shortestSeconds <= options.warnWithin;
    const text = near
      ? `${result.text} ALERT: at the fastest rate that is within your ${spanText(options.warnWithin as bigint)}.`
      : result.text;
    return {
      check: 'forecast',
      status: near ? 'alert' : 'ok',
      text: [text],
      records: [
        {
          status: near ? 'alert' : 'ok',
          ...base,
          text,
          windows: result.windows,
          clean: result.clean,
          fell: result.fell,
          fastestPerWindow: result.fastest.toString(),
          slowestPerWindow: result.slowest.toString(),
          headroom: result.headroom.toString(),
          shortestSeconds: result.shortestSeconds.toString(),
          longestSeconds: result.longestSeconds?.toString() ?? null,
        },
      ],
    };
  }
  return {
    check: 'forecast',
    status: 'not-run',
    text: [result.text],
    records: [
      { status: 'not-run', ...base, ...('clean' in result ? { clean: result.clean } : {}) },
    ],
  };
}
