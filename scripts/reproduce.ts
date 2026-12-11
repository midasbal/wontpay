/**
 * What this repository claims, re-run on your machine.
 *
 *   npm run reproduce          no key, no funds, nothing is sent
 *   npm run reproduce:send     your own testnet account sends the bundled proofs
 *
 *   node scripts/reproduce.ts --help                   the options
 *
 * One process, so one request window covers everything and a passed endpoint test is not repeated.
 * Run it from the repository folder.
 */
import { mkdirSync, readdirSync, readFileSync, rmdirSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { type Io, run } from '../src/cli/run.ts';
import {
  ATLANTIC,
  createRpc,
  httpTransport,
  type Rpc,
  WontpayError,
  why,
} from '../src/core/index.ts';
import { keepSelfTests } from '../src/core/rpc/self-test.ts';
import { CHECKS, contractChecks } from './contract-check.ts';
import { demonstrate as fieldOrder } from './field-order.ts';
import { demonstrate as identity } from './identity.ts';
import { compareWindow, measure } from './monitor-window.ts';
import { COMMAND, send } from './reproduce-send.ts';

export interface ReproduceIo {
  out: (text: string) => void;
  env: Record<string, string | undefined>;
  ask?: () => Promise<string>;
  onInterrupt?: Io['onInterrupt'];
  /** Tests: the endpoint, where output goes, the clock, and what stage 2 sends. */
  rpc?: Rpc;
  dir?: string;
  sleep?: (ms: number) => Promise<void>;
  proofs?: Proof[];
  onItem?: (name: string) => void;
}

/** A scenario stage 2 can prove, with our recorded run of it for the likely cost. */
export interface Proof {
  name: string;
  file: string;
  recorded: string | null;
  proves: string;
}

export interface Row {
  item: string;
  result: string;
  shows: string;
}

/** What a stage is given: the shared endpoint and the CLI, run in process. */
export interface Context {
  io: ReproduceIo;
  rpc: Rpc;
  /** Where this run's output and packs go. */
  folder: string;
  runsDir: string;
  cli: (argv: string[], out: (text: string) => void) => Promise<number>;
  requests: () => number;
}

/** Files that must FAIL check: they run a deliberately flawed policy and expect a sound one. */
const MUST_FAIL = new Set(['scenarios/probe/field-order.yaml']);
/** The demos run these two, and check more than their exit code. */
const IN_DEMOS = new Set(['scenarios/field-order/mutant.yaml', 'scenarios/identity/mutant.yaml']);

/**
 * Packs that `--quick` leaves out. The quick run has to stay inside one request window (450) so
 * that it never pauses. It carries the two race packs (the headline, 90 recorded requests), the
 * control and the gas pack of the challenge evidence, the rehearsal pack with the approval and the
 * paid refusals, and the demos: about 380 recorded requests. Each other pack costs 45 to 90, so
 * any one of them would push it over. The quota-order pack (the second equal request refused) is
 * what the unguarded race pack shows with the second request in flight, and the first
 * direct-calls pack is what the watch pack shows with one reading more.
 */
const NOT_IN_QUICK = new Set([
  ...[
    '03-identity',
    '04-isolation',
    '06-accounting',
    '07-free-rejection',
    '08a-sizing-advice',
    '08b-sizing-boundary',
    '08c-sizing-out-of-gas',
    '08d-sizing-refused',
  ].map((name) => `evidence/challenge/${name}`),
  'evidence/rehearsal/faucet-quota-order',
  'evidence/rehearsal/faucet-direct-calls',
]);
/**
 * The files the packs were run from. Each ran once and its pack is the evidence: a check now would
 * test today's chain (and, for the race files, today's allowance of one account), not that run.
 * `challenge-sponsor.yaml` and `challenge-sponsor-gas.yaml` already test the chain.
 */
const RUN_ONCE = ['scenarios/challenge/', 'scenarios/race/'];

/** The sizing of run(1) that pack 08 was made from, saved before anything was sent. */
export const SIZING_EVIDENCE = 'evidence/challenge/size-before-08.json';
export const SIZING_SCENARIO = 'scenarios/challenge-sponsor-size.yaml';

export interface Sizing {
  lowestApproved: string;
  lowestSuccess: string;
  advice: string;
}

interface SizeDocument {
  report: {
    status: string;
    block: { number: string };
    boundary: { lowestApproved: string | null; lowestSuccess: string | null };
    advice: { gasLimit: number | string } | null;
  };
}

/** What the saved size report said, to be reproduced. */
export function savedSizing(file = SIZING_EVIDENCE): Sizing {
  const { report } = JSON.parse(readFileSync(file, 'utf8')) as {
    report: {
      boundary: { lowestApproved: string; lowestSuccess: string };
      advice: { gasLimit: number | string };
    };
  };
  return {
    lowestApproved: `${report.boundary.lowestApproved}`,
    lowestSuccess: `${report.boundary.lowestSuccess}`,
    advice: `${report.advice.gasLimit}`,
  };
}

/** Null when the node's answer is the saved one; otherwise what it says now, with the block. */
export function compareSizing(document: SizeDocument, expected: Sizing): string | null {
  const { report } = document;
  const now = {
    lowestApproved: `${report.boundary.lowestApproved}`,
    lowestSuccess: `${report.boundary.lowestSuccess}`,
    advice: report.advice === null ? 'none' : `${report.advice.gasLimit}`,
  };
  const names: [keyof Sizing, string][] = [
    ['lowestApproved', 'willPay approves from'],
    ['lowestSuccess', 'the call succeeds from'],
    ['advice', 'the advice'],
  ];
  const moved = names.filter(([key]) => now[key] !== expected[key]);
  if (moved.length === 0 && report.status === 'sized') return null;
  const said = (key: keyof Sizing) => `${now[key]} (saved ${expected[key]})`;
  return `The chain has moved or the answer changed: at block ${report.block.number}, status ${report.status}: ${names.map(([key, text]) => `${text} ${said(key)}`).join('; ')}. The sizing packs were made from ${SIZING_EVIDENCE}.`;
}

/** The live size of the bundled scenario: it must give the boundaries pack 08 was made from. */
/** `at` pins the question (a test replaying a recording); a live run asks at the head. */
export function sizeItem(
  context: Context,
  expected: () => Sizing = savedSizing,
  at?: string,
): Item {
  return {
    item: `size ${SIZING_SCENARIO}`,
    shows: 'the boundaries pack 08 was sized from are still what the node answers',
    want: 0,
    run: async (out) => {
      let text = '';
      const code = await context.cli(
        ['size', SIZING_SCENARIO, '--json', ...(at ? ['--block', at] : [])],
        (t) => {
          text += t;
        },
      );
      if (code !== 0) {
        out(text);
        return code;
      }
      const document = JSON.parse(text) as SizeDocument;
      const wrong = compareSizing(document, expected());
      const { boundary, advice, block } = document.report;
      out(
        `block ${block.number}: willPay approves from ${boundary.lowestApproved}, the call succeeds from ${boundary.lowestSuccess}, advice ${advice?.gasLimit ?? 'none'}\n`,
      );
      if (wrong === null) return 0;
      out(`${wrong}\n`);
      return 1;
    },
  };
}

/**
 * The vault's fall over the span of our packs, window by window, asked of the node again: it must
 * be the file `evidence/challenge/monitor-window.json`. Pinned reads only, so it gives the same
 * answer on any day; 69 requests. Full run only.
 */
export const WINDOW_FILE = 'evidence/challenge/monitor-window.json';
export function windowItem(
  context: Context,
  saved: () => object = () => JSON.parse(readFileSync(WINDOW_FILE, 'utf8')),
): Item {
  return {
    item: `monitor window ${WINDOW_FILE}`,
    shows: "the vault's fall over our packs, and the events in it, are what the chain says",
    want: 0,
    run: async (out) => {
      try {
        const live = await measure(context.rpc);
        const wrong = compareWindow(live, saved());
        const t = live.totals;
        out(
          `blocks ${live.from} to ${live.to}: ${t.windows} windows, the vault fell ${t.fall} wei (ours ${t.ourFees}, the rest ${t.rest}), ${t.reservations} reservations, ${t.registryEvents} registry events\n`,
        );
        if (wrong === null) return 0;
        out(`The chain does not give what ${WINDOW_FILE} says: ${wrong}\n`);
        return 1;
      } catch (error) {
        if (!(error instanceof WontpayError)) throw error;
        out(`${error.message}\n`);
        return error.kind === 'rpc' ? 4 : 3;
      }
    },
  };
}

/**
 * `explain --why` on five of the eleven transactions of `evidence/challenge/why.json`, asked of the
 * node again. One per kind of answer: the sponsor's own refusal, a willPay that runs out of gas
 * (the preview says Approved), an app revert, a call that runs out of gas, and a block that holds
 * another transaction first. About 35 requests each; the other six are replayed from recordings in
 * the tests and would take the full run past 2,000 requests. Full run only.
 */
export const WHY_FILE = 'evidence/challenge/why.json';
export const WHY_IN_FULL: [pack: string, step: number][] = [
  ['03-identity', 1],
  ['04-isolation', 2],
  ['05-gas', 1],
  ['06-accounting', 1],
  ['08c-sizing-out-of-gas', 1],
];

interface WhySaved {
  entries: {
    pack: string;
    step: number;
    hash: string;
    named: string;
    certainty: string;
    replayedAt: string;
    receipt: { status: number; gasUsed: string; gasLimit: string; paidBy: string };
    earlierInBlock: number;
  }[];
}

export function whyItems(
  context: Context,
  saved: () => WhySaved = () => JSON.parse(readFileSync(WHY_FILE, 'utf8')),
): Item[] {
  return WHY_IN_FULL.map(([pack, step]) => ({
    item: `explain --why ${pack} step ${step}`,
    shows: 'the cause named from the hash alone is the one saved in evidence/challenge/why.json',
    want: 0,
    run: async (out) => {
      const entry = saved().entries.find((e) => e.pack === pack && e.step === step);
      if (!entry) {
        out(`${WHY_FILE} has no entry for ${pack} step ${step}\n`);
        return 1;
      }
      try {
        const got = await why(context.rpc, entry.hash as `0x${string}`);
        const now = {
          named: got.code,
          certainty: got.certainty,
          replayedAt: got.replayedAt.toString(),
          receipt: {
            status: got.receipt.status,
            gasUsed: got.receipt.gasUsed.toString(),
            gasLimit: got.receipt.gasLimit.toString(),
            paidBy: got.receipt.paidBy,
          },
          earlierInBlock: got.earlier.before,
        };
        out(`${entry.hash}: ${got.code} (${got.certainty}, replayed at block ${now.replayedAt})\n`);
        const was = {
          named: entry.named,
          certainty: entry.certainty,
          replayedAt: entry.replayedAt,
          receipt: entry.receipt,
          earlierInBlock: entry.earlierInBlock,
        };
        if (JSON.stringify(now) === JSON.stringify(was)) return 0;
        out(`Saved ${JSON.stringify(was)}\nNow   ${JSON.stringify(now)}\n`);
        return 1;
      } catch (error) {
        if (!(error instanceof WontpayError)) throw error;
        out(`${error.message}\n`);
        return error.kind === 'rpc' ? 4 : 3;
      }
    },
  }));
}

const SHOWS: Record<string, string> = {
  'evidence/challenge/02-control-b':
    "our run on the organizers' sponsor: B, the control, is served",
  'evidence/challenge/03-identity': 'our run: C names A in payerData and is refused',
  'evidence/challenge/04-isolation':
    'our run: a target, function, value and gas limit outside the grant are refused',
  'evidence/challenge/05-gas':
    'our run: 30,000 gas is refused although the sponsor previews Approved; the kit size is approved',
  'evidence/challenge/06-accounting':
    "our run: an app revert and a direct willPay call use A's quota; who paid each",
  'evidence/challenge/07-free-rejection':
    'our run: a 21 gwei bid is turned away by the node and costs nobody anything',
  'evidence/challenge/08a-sizing-advice':
    'our run: the gas limit and max fee wontpay size advises are sponsored, 7.25 times less quota than the kit size',
  'evidence/challenge/08b-sizing-boundary':
    'our run: the lowest limit at which the node says the call succeeds does succeed',
  'evidence/challenge/08c-sizing-out-of-gas':
    'our run: one gas below it the call runs out of gas, the sponsor pays and the quota is used',
  'evidence/challenge/08d-sizing-refused':
    'our run: below where willPay approves the request is refused and the sender pays',
  'evidence/rehearsal/faucet-sponsor': 'our run: approval, paid refusals, no account',
  'evidence/rehearsal/faucet-quota-order': 'our run: the second equal request is refused',
  'evidence/rehearsal/faucet-race-unguarded':
    'our run: two requests in flight, the second is refused and its sender pays',
  'evidence/rehearsal/faucet-race-guarded':
    'our run: the guard holds the second request, nothing is signed or sent for it',
  'evidence/rehearsal/faucet-direct-calls': 'our run: calling willPay spends your quota',
  'evidence/rehearsal/faucet-direct-calls-watch': "our run: another account's quota did not move",
  'scenarios/faucet-sponsor.yaml': 'approval, refusals, a missing account predicted',
  'scenarios/faucet-quota-order.yaml': 'request order changes the verdict',
  'scenarios/faucet-direct-calls.yaml': 'direct willPay calls on a live sponsor',
  'scenarios/faucet-gas-limits.yaml':
    'a gas limit that is too low is caught, and the limit that works named',
  'scenarios/challenge-sponsor.yaml':
    "the organizers' sponsor: B served, C refused, an app revert, tampering refused",
  'scenarios/challenge-sponsor-gas.yaml':
    "the sponsor's own preview next to the node, and a limit that is too low caught",
  'scenarios/reference-policy/rules.yaml': 'the reference policy keeps its rules',
  'scenarios/reference-policy/shared-quota.yaml': "one account's use leaves the other's quota",
  'scenarios/reference-policy/direct-calls.yaml': 'what direct calls leave in the policy',
  'scenarios/reference-policy/gas-limits.yaml':
    'a too-low gas limit and an app revert, on the reference policy',
  'scenarios/reference-policy/spent-today.yaml': 'a mostly used quota refuses a large request',
  'scenarios/reference-policy/spent-yesterday.yaml': "last period's use no longer counts",
  'scenarios/reference-policy/unconfigured.yaml': 'an unconfigured policy sponsors nothing',
  'scenarios/probe/identity.yaml': 'the identity flaw passes an ordinary request',
  'scenarios/probe/field-order.yaml': 'the flawed policy refuses a request that should pass',
};

const walk = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = `${dir}/${entry.name}`;
    return entry.isDirectory() ? walk(path) : [path];
  });

export const bundledPacks = (): string[] =>
  walk('evidence')
    .filter((path) => basename(path) === 'pack.json')
    .map(dirname)
    .sort();

export const bundledScenarios = (): string[] =>
  walk('scenarios')
    .filter((path) => path.endsWith('.yaml'))
    .sort();

interface Item {
  item: string;
  shows: string;
  /** The exit code that means the claim holds. */
  want: 0 | 1;
  run: (out: (text: string) => void) => Promise<number>;
}

function items(context: Context, quick: boolean): Item[] {
  const { rpc, cli } = context;
  const demo = (item: string, shows: string, demonstrate: typeof contractChecks): Item => ({
    item,
    shows,
    want: 0,
    run: async (out) => {
      try {
        return (await demonstrate(rpc, (line) => out(`${line}\n`))) ? 0 : 1;
      } catch (error) {
        if (!(error instanceof WontpayError)) throw error;
        out(`${error.message}\n`);
        return error.kind === 'rpc' ? 4 : 3;
      }
    },
  });
  const packs: Item[] = bundledPacks()
    .filter((dir) => !(quick && NOT_IN_QUICK.has(dir)))
    .map((dir) => ({
      item: `verify ${dir}`,
      shows: SHOWS[dir] ?? 'the pack is what the chain says',
      want: 0,
      run: (out) => cli(['verify', dir], out),
    }));
  const demos = [
    demo('demo:field-order', 'a unit test passes what the node refuses', fieldOrder),
    demo('demo:identity', "a flaw lets a stranger spend a user's quota", identity),
  ];
  const checks: Item[] = bundledScenarios()
    .filter((file) => !IN_DEMOS.has(file) && !RUN_ONCE.some((folder) => file.startsWith(folder)))
    .map((file) => ({
      item: `check ${file}`,
      shows: SHOWS[file] ?? 'the node answers as the file expects',
      want: MUST_FAIL.has(file) ? 1 : 0,
      run: (out) => cli(['check', file], out),
    }));
  const contracts = demo(CHECKS, 'caller, owner only, rule removal, ERC-165', contractChecks);
  return quick
    ? [...packs, ...demos]
    : [
        ...packs,
        ...demos,
        ...checks,
        sizeItem(context),
        windowItem(context),
        ...whyItems(context),
        contracts,
      ];
}

const NOT_AS_CLAIMED: Record<number, string> = {
  0: 'FAIL',
  1: 'FAIL',
  3: 'NO VERDICT',
  4: 'RPC FAILURE',
};

async function readOnly(context: Context, quick: boolean): Promise<Row[]> {
  const { io, folder } = context;
  const list = items(context, quick);
  const rows: Row[] = [];
  let unreachable = false;
  io.out(`${list.length} items, read only: no key is read and nothing is sent.\n\n`);
  for (const [i, { item, shows, want, run: attempt }] of list.entries()) {
    if (unreachable) {
      rows.push({ item, result: 'NOT RUN', shows });
      continue;
    }
    io.onItem?.(item);
    io.out(`[${i + 1}/${list.length}] ${item}\n`);
    let output = '';
    const [began, before] = [Date.now(), context.requests()];
    const code = await attempt((text) => {
      output += text;
    });
    const passed = want === 1 ? 'PASS (fails as designed)' : 'PASS';
    const result = code === want ? passed : (NOT_AS_CLAIMED[code] ?? 'FAIL');
    const log = join(folder, `${String(i + 1).padStart(2, '0')}.txt`);
    writeFileSync(log, `${item}\n\n${output}`);
    const spentTime = Math.round((Date.now() - began) / 1000);
    io.out(`        ${result}, ${context.requests() - before} requests, ${spentTime} s\n`);
    if (code !== want) io.out(`${output.trimEnd().split('\n').slice(-12).join('\n')}\n`);
    rows.push({ item, result, shows });
    unreachable = code === 4;
  }
  return rows;
}

export function table(rows: Row[]): string {
  const width = (key: 'item' | 'result', title: string) =>
    Math.max(title.length, ...rows.map((row) => row[key].length));
  const [item, result] = [width('item', 'item'), width('result', 'result')];
  const line = (a: string, b: string, c: string) => `${a.padEnd(item)}  ${b.padEnd(result)}  ${c}`;
  return `${[line('item', 'result', 'what it shows'), ...rows.map((r) => line(r.item, r.result, r.shows))].join('\n')}\n`;
}

/** 0 as claimed, 1 something failed, 3 not established, 4 endpoint failed, 5 refused to send. */
export function exitCode(rows: Row[]): number {
  const some = (start: string) => rows.some((row) => row.result.startsWith(start));
  if (some('FAIL')) return 1;
  if (some('REFUSED')) return 5;
  if (some('RPC FAILURE')) return 4;
  return rows.every((row) => row.result.startsWith('PASS')) ? 0 : 3;
}

/** The last line of the read-only stage. An endpoint that failed says nothing about the claims. */
function closing(rows: Row[], code: number, host: string): string {
  if (code === 0) return 'Everything as claimed.';
  if (code === 1) return 'NOT everything as claimed.';
  if (code !== 4) return 'Not everything could be established: see the rows that are not PASS.';
  return rows.some((row) => row.result.startsWith('PASS'))
    ? `Not finished: ${host} failed, so the rest was not checked.`
    : `Nothing could be checked: ${host} did not answer. This says nothing about the claims.`;
}

/** The shared endpoint: counted, paced by the library, and loud while it waits. */
function sharedRpc(io: ReproduceIo, url: string | undefined) {
  let requests = 0;
  const inner = io.rpc ?? null;
  const transport = inner ? null : httpTransport(url ?? ATLANTIC.rpcUrl);
  const wait = io.sleep ?? ((ms: number) => delay(ms));
  const rpc = createRpc({
    transport: {
      host: inner?.host ?? (transport as NonNullable<typeof transport>).host,
      send: (method, params) => {
        requests += 1;
        return inner
          ? inner.request(method, params)
          : (transport as NonNullable<typeof transport>).send(method, params);
      },
    },
    onWait: (ms, why) => {
      // A full window frees one slot at a time; only real pauses are worth a line.
      if (ms < 5000) return;
      io.out(
        why.includes('request budget')
          ? `\nPausing ${Math.ceil(ms / 1000)} s. Nothing is stuck: the public endpoint allows 500 requests per 5 minutes, and this run keeps below that.\n`
          : `\n${why}\n`,
      );
    },
    sleep: async (ms) => {
      for (let left = ms; left > 0; left -= 15_000) {
        await wait(Math.min(left, 15_000));
        if (left > 15_000) io.out(`        ... ${Math.ceil((left - 15_000) / 1000)} s left\n`);
      }
    },
  });
  keepSelfTests(rpc);
  return { rpc, requests: () => requests };
}

const HELP = `Reproduce what this repository claims. Run it from the repository folder.

  npm run reproduce [-- options]        read only: no key, no funds, nothing is sent
  npm run reproduce:send [-- options]   your own testnet account sends the bundled proofs

  --quick                 evidence packs and demos only: the two race packs, the control and the
                          gas pack of the challenge, two rehearsal packs (not the other packs,
                          the scenario files, nor the live size)
  --rpc <url>             endpoint; or set WONTPAY_RPC_URL, which keeps a URL holding an API key
                          out of your shell history. Default: the public Pharos Atlantic RPC
  --help

With reproduce:send
  --only <name>           faucet-sponsor, faucet-direct-calls or faucet-quota-order; repeatable
  --yes                   do not ask before sending
  --max-spend <amount>    default "0.001 PROS"
  --key-file <path>       default .env.reproduce
  --key-name <VARIABLE>   default WONTPAY_PRIVATE_KEY

Exit codes: 0 all as claimed, 1 something did not hold, 2 usage, 3 not established, 4 the endpoint
failed, 5 refused to send.
`;

function options(argv: string[]) {
  const { values } = parseArgs({
    args: argv,
    options: {
      rpc: { type: 'string' },
      help: { type: 'boolean' },
      send: { type: 'boolean' },
      quick: { type: 'boolean' },
      yes: { type: 'boolean' },
      only: { type: 'string', multiple: true },
      'max-spend': { type: 'string' },
      'key-file': { type: 'string' },
      'key-name': { type: 'string' },
    },
  });
  const sendOnly = ['yes', 'only', 'max-spend', 'key-file', 'key-name'] as const;
  const stray = values.send ? undefined : sendOnly.find((f) => values[f]);
  if (stray) throw new TypeError(`--${stray} only applies with --send.`);
  if (values.send && values.quick) throw new TypeError('--quick does not apply with --send.');
  if (values.rpc !== undefined && !URL.canParse(values.rpc)) {
    throw new TypeError('The RPC URL is not valid.');
  }
  return values;
}

export type Options = ReturnType<typeof options>;

export async function reproduce(argv: string[], io: ReproduceIo): Promise<number> {
  let values: Options;
  try {
    values = options(argv);
  } catch (error) {
    io.out(`${(error as Error).message.split('. To specify')[0]}\n\n${HELP}`);
    return 2;
  }
  if (values.help) {
    io.out(HELP);
    return 0;
  }
  const began = Date.now();
  const base = io.dir ?? '.wontpay';
  const folder = join(base, 'reproduce', new Date().toISOString().replace(/[:.]/g, '-'));
  mkdirSync(folder, { recursive: true });
  const { rpc, requests } = sharedRpc(io, values.rpc ?? io.env.WONTPAY_RPC_URL);
  const cli: Context['cli'] = (args, out) => {
    const inner: Io = {
      out,
      err: out,
      env: io.env,
      color: false,
      rpc,
      command: COMMAND,
      runsDir: join(base, 'runs'),
      ...(io.sleep ? { sleep: io.sleep } : {}),
      ...(io.onInterrupt ? { onInterrupt: io.onInterrupt } : {}),
    };
    return run(args, inner);
  };
  const context: Context = { io, rpc, folder, runsDir: join(base, 'runs'), cli, requests };

  let rows: Row[];
  try {
    rows = values.send
      ? await send(context, values)
      : await readOnly(context, values.quick === true);
  } catch (error) {
    if (!(error instanceof WontpayError)) throw error;
    io.out(`${error.message}\n`);
    return error.kind === 'input' ? 2 : error.kind === 'refused' ? 5 : error.kind === 'rpc' ? 4 : 3;
  } finally {
    // A run that stopped before writing anything leaves no empty folder behind.
    if (readdirSync(folder).length === 0) rmdirSync(folder);
  }
  if (rows.length > 0) io.out(`\n${table(rows)}`);
  const code = rows.length > 0 ? exitCode(rows) : 5;
  const seconds = Math.round((Date.now() - began) / 1000);
  io.out(`\n${requests()} requests in ${seconds} s.`);
  // Only the read-only stage writes each item's output to the folder. Stage 2 prints it all, and
  // has said above where its packs are.
  io.out(
    values.send
      ? '\n'
      : ` Output of each item: ${folder}\n${closing(rows, code, rpc.host)}${code === 0 && values.quick ? ' Quick run: the scenario files, eight of the ten challenge packs and two rehearsal packs were not checked.' : ''}${code === 0 ? ' To send the proofs with your own account: npm run reproduce:send' : ''}\n`,
  );
  return code;
}

if (import.meta.main) {
  // One reader for the whole run, opened only if something is asked.
  let reader: ReturnType<typeof createInterface> | undefined;
  const ask = async () => {
    reader ??= createInterface({ input: process.stdin });
    const next = await reader[Symbol.asyncIterator]().next();
    return next.done ? '' : next.value;
  };
  process.exitCode = await reproduce(process.argv.slice(2), {
    out: (text) => process.stdout.write(text),
    env: process.env,
    ask,
    onInterrupt: (say) => {
      const stop = () => {
        process.stderr.write(say());
        process.exit(130);
      };
      process.once('SIGINT', stop);
      return () => void process.off('SIGINT', stop);
    },
  });
  reader?.close();
}
