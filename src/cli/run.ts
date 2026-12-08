import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import {
  type CheckReport,
  check,
  createRpc,
  type ErrorKind,
  explain,
  InputError,
  parseSuite,
  type Rpc,
  type Snapshot,
  type Suite,
  snapshot,
  WontpayError,
} from '../core/index.ts';
import { readText, writeNewFile } from '../node/files.ts';
import { renderExplanation } from './render.ts';
import { renderCheck, renderSnapshot } from './render-check.ts';

export const EXIT = { ok: 0, failed: 1, usage: 2, cannotJudge: 3, rpc: 4 } as const;

const EXIT_FOR: Record<ErrorKind, number> = {
  input: EXIT.usage,
  'cannot-judge': EXIT.cannotJudge,
  rpc: EXIT.rpc,
};

const HELP = `wontpay: willPay? Find out before you do.

Usage
  wontpay explain <txHash>        what happened to a sponsored transaction, and who paid
  wontpay check <file>...         judge scenario steps against their expectations (sends nothing)
  wontpay snapshot <file>...      record the starting state of the accounts and the sponsor

Options
  --rpc <url>             endpoint (or WONTPAY_RPC_URL); default: the public Pharos Atlantic RPC
  --account <name=0x..>   address for a scenario account (or WONTPAY_ACCOUNT_<NAME>); repeatable
  --block <number>        check at a past block
  --out <file>            snapshot: write the JSON document to a new file
  --payer <address>       funded sponsor the endpoint self-test borrows; default FaucetSponsor
  --json                  one JSON document on stdout
  --no-color              plain text
  --help, --version

Only addresses are ever read. No command here uses a private key or sends a transaction.

Exit codes: 0 done and all expectations met, 1 an expectation failed, 2 usage or input error,
3 cannot judge, 4 RPC failure. Scenario format: docs/SCENARIOS.md.
`;

export interface Io {
  out: (text: string) => void;
  err: (text: string) => void;
  env: Record<string, string | undefined>;
  color: boolean;
  /** Tests inject a recorded endpoint here. */
  rpc?: Rpc;
}

const toJson = (value: unknown): string =>
  `${JSON.stringify(value, (_, v) => (typeof v === 'bigint' ? v.toString() : v), 2)}\n`;

function version(): string {
  const url = new URL('../../package.json', import.meta.url);
  return (JSON.parse(readFileSync(url, 'utf8')) as { version: string }).version;
}

function parse(argv: string[]) {
  try {
    return parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        rpc: { type: 'string' },
        account: { type: 'string', multiple: true },
        block: { type: 'string' },
        out: { type: 'string' },
        payer: { type: 'string' },
        json: { type: 'boolean' },
        'no-color': { type: 'boolean' },
        help: { type: 'boolean' },
        version: { type: 'boolean' },
      },
    });
  } catch (error) {
    throw new InputError(error instanceof Error ? error.message : 'invalid arguments');
  }
}

type Values = ReturnType<typeof parse>['values'];

const FLAGS_FOR: Record<string, readonly string[]> = {
  explain: ['payer'],
  check: ['payer', 'account', 'block'],
  snapshot: ['account', 'out'],
};

function endpoint(values: Values, io: Io): Rpc {
  const url = values.rpc ?? io.env.WONTPAY_RPC_URL;
  if (url !== undefined && !URL.canParse(url)) throw new InputError('The RPC URL is not valid.');
  return (
    io.rpc ??
    createRpc({
      ...(url === undefined ? {} : { url }),
      onWait: (ms) => io.err(`waiting ${Math.ceil(ms / 1000)} s for the request budget\n`),
    })
  );
}

function selfTestPayer(values: Values): { selfTestPayer?: `0x${string}` } {
  const payer = values.payer;
  if (payer === undefined) return {};
  if (!/^0x[0-9a-fA-F]{40}$/.test(payer)) throw new InputError('--payer must be an address.');
  return { selfTestPayer: payer.toLowerCase() as `0x${string}` };
}

/** Parses every file before anything is asked of the network. */
function loadSuites(files: string[], values: Values, io: Io): Suite[] {
  if (files.length === 0) throw new InputError('Name at least one scenario file.');
  const flags = new Map<string, string>();
  for (const pair of values.account ?? []) {
    const split = pair.indexOf('=');
    if (split < 1) throw new InputError('--account must look like name=0x...');
    flags.set(pair.slice(0, split), pair.slice(split + 1));
  }
  const declared = new Set<string>();
  const accounts = (name: string) => {
    declared.add(name);
    return flags.get(name) ?? io.env[`WONTPAY_ACCOUNT_${name.toUpperCase()}`];
  };
  const suites = files.map((file) => parseSuite(readText(file), { source: file, accounts }));
  const unused = [...flags.keys()].filter((name) => !declared.has(name));
  if (unused.length > 0) {
    throw new InputError(`No file declares an account named ${unused.join(', ')}.`);
  }
  return suites;
}

async function runExplain(args: string[], values: Values, io: Io): Promise<number> {
  const [txHash, ...extra] = args;
  if (txHash === undefined || extra.length > 0) {
    throw new InputError('Usage: wontpay explain <txHash>');
  }
  const options = selfTestPayer(values);
  const rpc = endpoint(values, io);
  const story = await explain(rpc, txHash, options);
  io.out(
    values.json
      ? toJson({ schemaVersion: 1, command: 'explain', endpointHost: rpc.host, ...story })
      : renderExplanation(story, io.color && !values['no-color']),
  );
  return story.outcome === 'undetermined' ? EXIT.cannotJudge : EXIT.ok;
}

async function runCheck(files: string[], values: Values, io: Io): Promise<number> {
  if (values.block !== undefined && !/^\d+$/.test(values.block)) {
    throw new InputError('--block must be a block number.');
  }
  const options = {
    ...selfTestPayer(values),
    ...(values.block === undefined ? {} : { block: BigInt(values.block) }),
  };
  const suites = loadSuites(files, values, io);
  const rpc = endpoint(values, io);
  const reports: CheckReport[] = [];
  for (const suite of suites) {
    const report = await check(rpc, suite, options);
    reports.push(report);
    if (!values.json) io.out(renderCheck(report, io.color && !values['no-color']));
  }
  if (values.json) {
    io.out(toJson({ schemaVersion: 1, command: 'check', endpointHost: rpc.host, reports }));
  }
  if (reports.some((report) => report.failed > 0)) return EXIT.failed;
  return reports.some((report) => report.undetermined > 0) ? EXIT.cannotJudge : EXIT.ok;
}

async function runSnapshot(files: string[], values: Values, io: Io): Promise<number> {
  const suites = loadSuites(files, values, io);
  const rpc = endpoint(values, io);
  const snapshots: Snapshot[] = [];
  for (const suite of suites) snapshots.push(await snapshot(rpc, suite));
  const document = toJson({
    schemaVersion: 1,
    kind: 'wontpay-snapshot',
    createdAt: new Date().toISOString(),
    endpointHost: rpc.host,
    snapshots,
  });
  if (values.out !== undefined) writeNewFile(values.out, document);
  if (values.json) io.out(document);
  else {
    io.out(snapshots.map(renderSnapshot).join('\n'));
    if (values.out !== undefined) io.out(`\nwritten to ${values.out}\n`);
  }
  return EXIT.ok;
}

const COMMANDS = { explain: runExplain, check: runCheck, snapshot: runSnapshot };

export async function run(argv: string[], io: Io): Promise<number> {
  const json = argv.includes('--json');
  try {
    const { values, positionals } = parse(argv);
    if (values.version) {
      io.out(`${version()}\n`);
      return EXIT.ok;
    }
    const [command, ...args] = positionals;
    if (values.help || command === undefined) {
      io.out(HELP);
      return values.help ? EXIT.ok : EXIT.usage;
    }
    if (!Object.hasOwn(COMMANDS, command)) {
      throw new InputError(`Unknown command "${command}". See --help.`);
    }
    for (const flag of ['payer', 'account', 'block', 'out'] as const) {
      if (values[flag] !== undefined && !FLAGS_FOR[command]?.includes(flag)) {
        throw new InputError(`--${flag} does not apply to ${command}.`);
      }
    }
    return await COMMANDS[command as keyof typeof COMMANDS](args, values, io);
  } catch (error) {
    if (!(error instanceof WontpayError)) throw error;
    if (json) {
      io.out(toJson({ schemaVersion: 1, error: { kind: error.kind, message: error.message } }));
    } else {
      io.err(`wontpay: ${error.message}\n`);
    }
    return EXIT_FOR[error.kind];
  }
}
