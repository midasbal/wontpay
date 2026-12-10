import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import {
  type Baseline,
  baselineOf,
  baselineText,
  type CheckReport,
  check,
  checkGuardLedger,
  createGuard,
  createRpc,
  DEFAULT_MAX_REQUESTS,
  declaredQuota,
  declaredView,
  dryRun,
  type ErrorKind,
  explain,
  guardStatus,
  InputError,
  jsonLines,
  type MonitorAccount,
  type MonitorSize,
  memoryGuardLedger,
  monitor,
  monitorWindow,
  type ProveResult,
  parseAmount,
  parseBaseline,
  parseSuite,
  parseWindow,
  planWindow,
  probe,
  prove,
  RefusedError,
  type Rpc,
  type RunOptions,
  resume,
  type Signer,
  type SizingRequest,
  type Snapshot,
  type Suite,
  sizeGas,
  snapshot,
  spent,
  verify,
  WontpayError,
  why,
  windowLines,
} from '../core/index.ts';
import {
  createKeyFile,
  DEFAULT_KEY_NAME,
  envSigners,
  fileLedger,
  loadPolicy,
  newRunId,
  openRuns,
  RUNS_DIR,
  readGuardLedger,
  readPack,
  readText,
  recordedTransactions,
  unfinishedRuns,
  writeNewFile,
  writePack,
} from '../node/index.ts';
import { renderExplanation } from './render.ts';
import { renderCheck, renderSnapshot } from './render-check.ts';
import { renderBaseline, renderMonitor, renderWindow } from './render-monitor.ts';
import { renderProbe, type Written } from './render-probe.ts';
import {
  renderDryRun,
  renderEvent,
  renderPlan,
  renderResult,
  renderResume,
} from './render-prove.ts';
import { type Current, renderSize } from './render-size.ts';
import { renderVerify, verdictOf } from './render-verify.ts';
import { renderWhy } from './render-why.ts';

const REPRODUCE_KEYS = '.env.reproduce';

export const EXIT = {
  ok: 0,
  failed: 1,
  usage: 2,
  cannotJudge: 3,
  rpc: 4,
  refused: 5,
} as const;

const EXIT_FOR: Record<ErrorKind, number> = {
  input: EXIT.usage,
  'cannot-judge': EXIT.cannotJudge,
  rpc: EXIT.rpc,
  refused: EXIT.refused,
};

const HELP = `wontpay: willPay? Find out before you do.

Usage
  wontpay explain <txHash>        what happened to a sponsored transaction, and who paid;
                                  with --why, the cause of a refusal or failure
  wontpay check <file>...         judge scenario steps against their expectations (sends nothing);
                                  the sponsor may be deployed, or a policy that is not yet
  wontpay probe <file>            change one thing at a time in a request the file expects to be
                                  approved, and find where each limit is (sends nothing)
  wontpay size <file> | --from ..  the lowest gas limit at which the node says a request succeeds,
                                  and the max fee to go with it: what it reserves (sends nothing)
  wontpay monitor <sponsor|file>  read-only checks of a sponsor and its vault: settings against a
                                  pinned baseline, what the node admits, the vault against your
                                  floor, quota and runway, and a forecast (sends nothing, no key)
  wontpay guard status <ledger>   what a guard ledger holds, and what the chain says of it now
                                  (read only, no key)
  wontpay snapshot <file>...      record the starting state of the accounts and the sponsor
  wontpay prove <file>...         commit to the predictions on chain, send, and keep the evidence
  wontpay verify <packDir>        re-derive an evidence pack from the chain (no key)
  wontpay key new                 make a testnet key in a new env file

Options
  --rpc <url>             endpoint (or WONTPAY_RPC_URL); default: the public Pharos Atlantic RPC
  --account <name=0x..>   address for a scenario account (or WONTPAY_ACCOUNT_<NAME>); repeatable
  --payer <address>       funded sponsor the endpoint self-test borrows; default FaucetSponsor
  --block <number>        check: at a past block
  --why                   explain: replay the request at the block before it and name the cause
  --out <file>            snapshot: write the JSON document to a new file
                          probe: write the lines as a new scenario file
  --json                  one JSON document on stdout
  --no-color              plain text
  --help, --version

probe
  --step <n>              which request of the file; default: the only one expected to succeed
  --account third=0x..    the account that takes no part; default 0x2222..2222

size
  --step <n>              which request of the file; default: the only one, or the only one
                          expected to succeed
  --from <address> --to <address> --sponsor <address>
                          the request, instead of a file; also --data <0x..>, --value <amount>,
                          --payer-data <0x..>
  --max-fee <amount>      replace the fee rule (twice the base fee, within the vault's cap), such
                          as "2 gwei"; a value below 1.25 times the base fee prints a warning
  --margin <gas>          replace the margin rule (the larger of the measured spread and 2,600)
  --no-window             do not look for where willPay starts to approve (14 requests fewer)
  --block <number>        size at this block, which every question of the search names

monitor
  --write-baseline <file> pin what the sponsor is now into a new file, and stop
  --baseline <file>       compare the pins of that file with what is read now (exit 10 if they differ)
  --floor <amount>        the vault must hold at least this, such as "400 PROS" (exit 12 below it)
  --gas <n> --max-fee <amount>
                          the request to probe and to count the runway of; or --from-size <file>
                          (the output of size --json), or a scenario file and --step
  --probe-from <name>     the account the probe is sent from; without a sender the probe is not run
  --min-runway <n>        exit 13 when an account can send fewer requests of that size
  --history <blocks>      forecast from this many blocks of history (windows of 1,000), against
                          --floor; prints its request cost before reading
  --warn-within <time>    exit 14 when the fastest end of the forecast is within it: 90m, 36h, 3d
  --max-requests <n>      refuse to start a run planned above this; default 300
  --view <name()>         also pin this getter (repeatable); --quota "<view>" declares a quota view
  --window A..B           the vault over a past span, from pinned reads (no probe)
  Exit codes: 0 passed, 10 setting changed, 11 not admitted, 12 vault, 13 runway, 14 forecast,
  3 could not read, 4 endpoint failed, 2 usage. Docs: docs/MONITOR.md.

prove
  --key <name=VARIABLE>   which env variable holds the key of a scenario account; repeatable
  --key-file <path>       where those variables are; repeatable; default .env, or .env.reproduce
                          (the key npm run reproduce:send made) if there is no .env
  --allow-charged         send steps expected to be refused, whose sender pays
  --allow-moves           send steps expected to move a watched account's quota
  --step <n>              send only this step of the file; repeatable
  --max-spend <amount>    stop if what was paid plus the next estimate would pass this, such
                          as "0.001 PROS" (PHRS, the former name, is accepted); a guard, not a guarantee
  --committer <name>      account that sends the commitment; default: the first able sender
  --pin                   every account with a key must have its address written in the file, and
                          --account / WONTPAY_ACCOUNT_<NAME> are refused: a swapped key cannot
                          take another account's place
  --pack <dir>            where to put the evidence pack; default inside the run folder
  --yes                   do not ask before sending
  --dry-run               build the plan and apply every check and refusal prove makes before
                          signing, for the addresses pinned in the file (implies --pin), with no
                          key; print the plan and the spend cap row by row; sign and send nothing
  --resume <runDir>       continue a stored run; never signs a step twice
  --rebroadcast           with --resume: send stored bytes the chain does not have; asks first

key new
  --key-file <path>       new file to write, mode 600 where the system has modes; default .env
  --name <VARIABLE>       default ${DEFAULT_KEY_NAME}

Only prove reads a key or sends anything.

Exit codes: 0 done and all as expected, 1 an expectation or verification failed, 2 usage or input
error, 3 cannot judge, 4 RPC failure, 5 refused to send. Scenario format: docs/SCENARIOS.md.
`;

export interface Io {
  out: (text: string) => void;
  err: (text: string) => void;
  env: Record<string, string | undefined>;
  color: boolean;
  /** Tests inject a recorded endpoint here. */
  rpc?: Rpc;
  /** One line of input, for the confirmation before sending. Empty when there is none. */
  ask?: () => Promise<string>;
  /** Where run folders go; default `.wontpay/runs`. */
  runsDir?: string;
  /** Where published packs are, whose transactions are never signed again. */
  evidenceDir?: string;
  /** How this CLI was started, for the commands it prints; default `wontpay`. */
  command?: string;
  sleep?: (ms: number) => Promise<void>;
  /** Registers what to say if the user interrupts. Returns how to take it back. */
  onInterrupt?: (say: () => string) => () => void;
  /** Tests: which files exist, for the default key file. */
  exists?: (path: string) => boolean;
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
        key: { type: 'string', multiple: true },
        'key-file': { type: 'string', multiple: true },
        'allow-charged': { type: 'boolean' },
        'allow-moves': { type: 'boolean' },
        step: { type: 'string', multiple: true },
        'max-spend': { type: 'string' },
        committer: { type: 'string' },
        pin: { type: 'boolean' },
        pack: { type: 'string' },
        yes: { type: 'boolean' },
        'dry-run': { type: 'boolean' },
        resume: { type: 'string' },
        rebroadcast: { type: 'boolean' },
        name: { type: 'string' },
        from: { type: 'string' },
        to: { type: 'string' },
        data: { type: 'string' },
        sponsor: { type: 'string' },
        value: { type: 'string' },
        'payer-data': { type: 'string' },
        'max-fee': { type: 'string' },
        margin: { type: 'string' },
        'no-window': { type: 'boolean' },
        why: { type: 'boolean' },
        baseline: { type: 'string' },
        'write-baseline': { type: 'string' },
        floor: { type: 'string' },
        gas: { type: 'string' },
        'from-size': { type: 'string' },
        'min-runway': { type: 'string' },
        'probe-from': { type: 'string' },
        history: { type: 'string' },
        'warn-within': { type: 'string' },
        view: { type: 'string', multiple: true },
        quota: { type: 'string' },
        'max-requests': { type: 'string' },
        window: { type: 'string' },
        json: { type: 'boolean' },
        'no-color': { type: 'boolean' },
        help: { type: 'boolean' },
        version: { type: 'boolean' },
      },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'invalid arguments';
    // Node goes on with advice about passing a value that starts with a dash.
    throw new InputError(`${message.split('. To specify')[0]?.replace(/\.$/, '')}. See --help.`);
  }
}

type Values = ReturnType<typeof parse>['values'];

const FLAGS_FOR = {
  explain: ['payer', 'why'],
  guard: [],
  check: ['payer', 'account', 'block'],
  size: [
    'payer',
    'account',
    'block',
    'step',
    'from',
    'to',
    'data',
    'sponsor',
    'value',
    'payer-data',
    'max-fee',
    'margin',
    'no-window',
  ],
  monitor: [
    'account',
    'step',
    'to',
    'data',
    'max-fee',
    'baseline',
    'write-baseline',
    'floor',
    'gas',
    'from-size',
    'min-runway',
    'probe-from',
    'history',
    'warn-within',
    'view',
    'quota',
    'max-requests',
    'window',
  ],
  snapshot: ['account', 'out'],
  probe: ['payer', 'account', 'step', 'out'],
  prove: [
    'payer',
    'account',
    'key',
    'key-file',
    'allow-charged',
    'allow-moves',
    'step',
    'max-spend',
    'committer',
    'pin',
    'pack',
    'yes',
    'dry-run',
    'resume',
    'rebroadcast',
  ],
  verify: [],
  key: ['key-file', 'name'],
} as const;

const GLOBAL_FLAGS = new Set(['rpc', 'json', 'no-color', 'help', 'version']);

function endpoint(values: Values, io: Io): Rpc {
  const url = values.rpc ?? io.env.WONTPAY_RPC_URL;
  if (url !== undefined && !URL.canParse(url)) throw new InputError('The RPC URL is not valid.');
  return (
    io.rpc ??
    createRpc({
      ...(url === undefined ? {} : { url }),
      onWait: (_ms, why) => io.err(`${why}\n`),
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
function loadSuites(
  files: string[],
  values: Values,
  io: Io,
  signers: Record<string, Signer> = {},
  /** Names a command takes itself, whether or not a file declares them. */
  taken: readonly string[] = [],
  /** `prove --pin`: the file's own addresses are the only ones, and each key must match one. */
  pin = false,
): Suite[] {
  if (files.length === 0) throw new InputError('Name at least one scenario file.');
  const flags = pairs(values.account, '--account must look like name=0x...');
  for (const [name, address] of flags) {
    if (!/^0x[0-9a-fA-F]{40}$/.test(address)) {
      // The value is not repeated: someone may have pasted a key.
      throw new InputError(
        `--account ${name}= is not a 20-byte address (only addresses are accepted, never keys).`,
      );
    }
  }
  const declared = new Set<string>();
  const accounts = (name: string) => {
    declared.add(name);
    if (pin) {
      const supplied = [
        flags.has(name) ? `--account ${name}=` : null,
        io.env[`WONTPAY_ACCOUNT_${name.toUpperCase()}`] === undefined
          ? null
          : `WONTPAY_ACCOUNT_${name.toUpperCase()}`,
      ].filter((text) => text !== null);
      if (supplied.length > 0) {
        throw new InputError(
          `--pin: the file fixes the address of ${name}, so ${supplied.join(' and ')} must not be given.`,
        );
      }
      return undefined;
    }
    // An account with a key is that key's address, whatever the file suggests: the bundled files
    // carry a placeholder. `prove --pin` turns this off, and then the file's address is the pin.
    return (
      flags.get(name) ?? io.env[`WONTPAY_ACCOUNT_${name.toUpperCase()}`] ?? signers[name]?.address
    );
  };
  const suites = files.map((file) => parseSuite(readText(file), { source: file, accounts }));
  if (pin) {
    for (const suite of suites) {
      for (const name of Object.keys(signers)) {
        if (suite.accounts[name] === undefined) {
          throw new InputError(
            `--pin: ${name} has a key, but the file does not write an address for it.`,
          );
        }
      }
    }
  }
  const unused = [...flags.keys(), ...Object.keys(signers)].filter(
    (name) => !declared.has(name) && !taken.includes(name),
  );
  if (unused.length > 0) {
    throw new InputError(`No file declares an account named ${[...new Set(unused)].join(', ')}.`);
  }
  return suites;
}

function pairs(given: string[] | undefined, message: string): Map<string, string> {
  const found = new Map<string, string>();
  for (const pair of given ?? []) {
    const split = pair.indexOf('=');
    if (split < 1) throw new InputError(message);
    found.set(pair.slice(0, split), pair.slice(split + 1));
  }
  return found;
}

async function runExplain(args: string[], values: Values, io: Io): Promise<number> {
  const [txHash, ...extra] = args;
  if (txHash === undefined || extra.length > 0) {
    throw new InputError('Usage: wontpay explain <txHash> [--why]');
  }
  const options = selfTestPayer(values);
  const rpc = endpoint(values, io);
  if (values.why) {
    const answer = await why(rpc, txHash, options);
    io.out(
      values.json
        ? toJson({ schemaVersion: 1, command: 'explain', endpointHost: rpc.host, ...answer })
        : renderWhy(answer, io.color && !values['no-color']),
    );
    return answer.certainty === 'undetermined' ? EXIT.cannotJudge : EXIT.ok;
  }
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
  // Compiled before any request, like the files themselves are parsed.
  const policies = suites.map((s) => (s.policy ? loadPolicy(s.policy, s.source) : undefined));
  const rpc = endpoint(values, io);
  const reports: CheckReport[] = [];
  for (const [i, suite] of suites.entries()) {
    const policy = policies[i];
    const report = await check(rpc, suite, { ...options, ...(policy ? { policy } : {}) });
    reports.push(report);
    if (!values.json) io.out(renderCheck(report, io.color && !values['no-color']));
  }
  if (values.json) {
    io.out(toJson({ schemaVersion: 1, command: 'check', endpointHost: rpc.host, reports }));
  }
  if (reports.some((report) => report.failed > 0)) return EXIT.failed;
  return reports.some((report) => report.undetermined > 0) ? EXIT.cannotJudge : EXIT.ok;
}

async function runProbe(files: string[], values: Values, io: Io): Promise<number> {
  const [file, ...extra] = files;
  if (file === undefined || extra.length > 0) {
    throw new InputError('Usage: wontpay probe <file>');
  }
  const [step, ...more] = values.step ?? [];
  if (more.length > 0) throw new InputError('probe takes one --step.');
  const third = pairs(values.account, '--account must look like name=0x...').get('third');
  if (third !== undefined && !/^0x[0-9a-fA-F]{40}$/.test(third)) {
    throw new InputError('--account third= must be an address.');
  }
  const out = values.out;
  const claimOut = out === undefined ? undefined : `${out.replace(/\.ya?ml$/, '')}.claim.yaml`;
  // Said before anything is asked of the network.
  for (const path of [out, claimOut]) {
    if (path !== undefined && existsSync(path)) {
      throw new InputError(`${path} already exists and is not overwritten.`);
    }
  }
  const [suite] = loadSuites([file], values, io, {}, ['third']) as [Suite];
  const spec = suite.policy;
  const policy = spec ? loadPolicy(spec, suite.source) : undefined;
  const named = spec ? (spec.source ?? spec.artifact) : null;
  const rpc = endpoint(values, io);
  const report = await probe(rpc, readText(file), suite, {
    ...selfTestPayer(values),
    ...(step === undefined ? {} : { step: stepNumber(step, suite) }),
    ...(third === undefined ? {} : { third: third as `0x${string}` }),
    ...(policy ? { policy } : {}),
    // The written file names the policy from where it lives.
    ...(named !== null && out !== undefined
      ? { policyPath: relative(dirname(resolve(out)), resolve(dirname(resolve(file)), named)) }
      : {}),
  });
  let written: Written | null = null;
  if (out !== undefined && report.scenario !== null) {
    writeNewFile(out, report.scenario);
    const claim = report.claimScenario === null ? null : (claimOut as string);
    if (claim !== null) writeNewFile(claim, report.claimScenario as string);
    written = { scenario: out, claim };
  }
  io.out(
    values.json
      ? toJson({ schemaVersion: 1, command: 'probe', endpointHost: rpc.host, report })
      : renderProbe(report, written, io.color && !values['no-color'], io.command),
  );
  return report.concluded ? EXIT.ok : EXIT.cannotJudge;
}

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;

function addressFlag(values: Values, name: 'from' | 'to' | 'sponsor'): `0x${string}` {
  const given = values[name];
  if (given === undefined || !ADDRESS.test(given)) {
    throw new InputError(`--${name} must be an address.`);
  }
  return given as `0x${string}`;
}

function bytesFlag(values: Values, name: 'data' | 'payer-data'): `0x${string}` {
  const given = values[name] ?? '0x';
  if (!/^0x([0-9a-fA-F]{2})*$/.test(given)) throw new InputError(`--${name} must be 0x bytes.`);
  return given as `0x${string}`;
}

async function runSize(files: string[], values: Values, io: Io): Promise<number> {
  const flagged = (['from', 'to', 'data', 'sponsor', 'value', 'payer-data'] as const).some(
    (name) => values[name] !== undefined,
  );
  if (values.block !== undefined && !/^\d+$/.test(values.block)) {
    throw new InputError('--block must be a block number.');
  }
  if (values.margin !== undefined && !/^\d+$/.test(values.margin)) {
    throw new InputError('--margin must be a whole number of gas.');
  }
  let maxFee: bigint | undefined;
  if (values['max-fee'] !== undefined) {
    const parsed = parseAmount(values['max-fee']);
    if (parsed === null || parsed <= 0n) {
      throw new InputError('--max-fee must be an amount such as "2 gwei".');
    }
    maxFee = parsed;
  }
  let request: SizingRequest;
  let current: Current | null = null;
  let quota: 'find' | NonNullable<Suite['quota']> = 'find';
  let usesNonce = false;
  if (files.length > 0) {
    if (flagged) throw new InputError('Give a scenario file or --from --to --sponsor, not both.');
    const [file, ...extra] = files;
    if (file === undefined || extra.length > 0) throw new InputError('Usage: wontpay size <file>');
    const [suite] = loadSuites([file], values, io) as [Suite];
    if (suite.policy) {
      throw new InputError('size needs a deployed sponsor; this file names a policy that is not.');
    }
    const [wanted, ...more] = values.step ?? [];
    if (more.length > 0) throw new InputError('size takes one --step.');
    const sponsored = suite.steps.filter((s) => s.willPay === null);
    const pick =
      wanted !== undefined
        ? suite.steps[stepNumber(wanted, suite) - 1]
        : sponsored.length === 1
          ? sponsored[0]
          : sponsored.filter((s) => s.expect.outcome === 'success').length === 1
            ? sponsored.find((s) => s.expect.outcome === 'success')
            : undefined;
    if (pick === undefined) {
      throw new InputError(
        `${file} has ${suite.steps.length} steps: name one with --step <n> (size takes one request).`,
      );
    }
    if (pick.willPay !== null) {
      throw new InputError('size needs a sponsored request, not a direct call to willPay.');
    }
    const from = suite.accounts[pick.from];
    if (from === undefined) throw new InputError(`Account "${pick.from}" has no address.`);
    request = {
      from,
      to: pick.to,
      data: pick.data,
      value: pick.value,
      payer: suite.sponsor.address,
      payerData: pick.payerData,
    };
    current = {
      gas: pick.gas,
      maxFeePerGas: pick.maxFeePerGas,
      label: `step "${pick.name}" of ${file}`,
    };
    if (suite.quota) quota = suite.quota;
    usesNonce = suite.sponsor.usesNonce;
  } else {
    if (values.step !== undefined) throw new InputError('--step needs a scenario file.');
    if (values.from === undefined || values.to === undefined || values.sponsor === undefined) {
      throw new InputError(
        'Usage: wontpay size <file> | --from <a> --to <a> --sponsor <a> [--data ..]',
      );
    }
    let value = 0n;
    if (values.value !== undefined) {
      const parsed = parseAmount(values.value);
      if (parsed === null) throw new InputError('--value must be an amount such as "1 wei".');
      value = parsed;
    }
    request = {
      from: addressFlag(values, 'from'),
      to: addressFlag(values, 'to'),
      data: bytesFlag(values, 'data'),
      value,
      payer: addressFlag(values, 'sponsor'),
      payerData: bytesFlag(values, 'payer-data'),
    };
  }
  const rpc = endpoint(values, io);
  const report = await sizeGas(rpc, request, {
    ...selfTestPayer(values),
    ...(values.block === undefined ? {} : { block: BigInt(values.block) }),
    ...(maxFee === undefined ? {} : { maxFeePerGas: maxFee }),
    ...(values.margin === undefined ? {} : { margin: BigInt(values.margin) }),
    ...(values['no-window'] ? { window: false } : {}),
    quota,
    ...(usesNonce ? { usesNonce } : {}),
  });
  io.out(
    values.json
      ? toJson({
          schemaVersion: 1,
          command: 'size',
          endpointHost: rpc.host,
          report,
          ...(current === null ? {} : { current }),
        })
      : renderSize(report, io.color && !values['no-color'], current),
  );
  return report.status === 'sized' && report.advice !== null
    ? EXIT.ok
    : report.status === 'unavailable'
      ? EXIT.cannotJudge
      : EXIT.failed;
}

async function runSnapshot(files: string[], values: Values, io: Io): Promise<number> {
  const suites = loadSuites(files, values, io);
  const rpc = endpoint(values, io);
  const snapshots: Snapshot[] = [];
  for (const suite of suites) snapshots.push(await snapshot(rpc, suite, { detectQuota: true }));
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

/** `.env`, or the file `npm run reproduce:send` made when that is the only one there. */
function keyFiles(values: Values, io: Io): string[] {
  const exists = io.exists ?? existsSync;
  return (
    values['key-file'] ?? [!exists('.env') && exists(REPRODUCE_KEYS) ? REPRODUCE_KEYS : '.env']
  );
}

function signersFrom(values: Values, io: Io): Record<string, Signer> {
  const mapping = pairs(values.key, '--key must look like name=VARIABLE.');
  if (mapping.size === 0) return {};
  const files = keyFiles(values, io);
  if (!values['key-file'] && files[0] === REPRODUCE_KEYS) {
    io.err(`No .env here: reading ${REPRODUCE_KEYS}, the key file npm run reproduce:send made.\n`);
  }
  try {
    return envSigners(files, Object.fromEntries(mapping), {
      notice: (line) => io.err(`${line}\n`),
    });
  } catch (error) {
    const other = !values['key-file'] && files[0] === '.env';
    if (!(error instanceof InputError) || !other || !(io.exists ?? existsSync)(REPRODUCE_KEYS)) {
      throw error;
    }
    throw new InputError(
      `${error.message} For the key npm run reproduce:send made, add --key-file ${REPRODUCE_KEYS}.`,
    );
  }
}

/** The command that continues a run. It names variables and files, never a key or an endpoint URL. */
function resumeCommand(runDir: string, values: Values, io: Io): string {
  const mapping = [...pairs(values.key, '--key must look like name=VARIABLE.')];
  return [
    io.command ?? 'wontpay',
    'prove --resume',
    runDir,
    ...(mapping.length === 0 ? [] : keyFiles(values, io).map((file) => `--key-file ${file}`)),
    ...mapping.map(([name, variable]) => `--key ${name}=${variable}`),
    ...(values.rpc === undefined ? [] : ['--rpc <the same endpoint>']),
  ].join(' ');
}

async function confirm(question: string, values: Values, io: Io): Promise<boolean> {
  if (values.yes) return true;
  io.out(question);
  return (await io.ask?.())?.trim() === 'yes';
}

function cap(values: Values): { maxSpend?: bigint } {
  const text = values['max-spend'];
  if (text === undefined) return {};
  const maxSpend = parseAmount(text);
  if (maxSpend === null)
    throw new InputError('--max-spend must be wei, "<n> gwei" or "<n> PROS" (or PHRS).');
  return { maxSpend };
}

const exitFor = (result: ProveResult): number =>
  result.stopped === null
    ? EXIT.ok
    : { mismatch: EXIT.failed, refused: EXIT.refused, pending: EXIT.cannotJudge }[
        result.stopped.kind
      ];

/** The steps named by --step, in the order of the file, as a run of their own. */
function chosenSteps(suite: Suite, given: string[] | undefined): Suite {
  if (given === undefined) return suite;
  const wanted = new Set(given.map((text) => stepNumber(text, suite)));
  const steps = suite.steps.filter((_, i) => wanted.has(i + 1));
  // Sent one after another, whatever the file says about judging them.
  return { ...suite, order: 'sequential', steps };
}

function stepNumber(text: string, suite: Suite): number {
  const n = /^\d+$/.test(text) ? Number(text) : 0;
  if (n >= 1 && n <= suite.steps.length) return n;
  throw new InputError(`--step must be 1 to ${suite.steps.length} for ${suite.source}.`);
}

/** `prove --dry-run`: the plan and every refusal, with no key, and nothing signed or sent. */
async function runDryRun(files: string[], values: Values, io: Io): Promise<number> {
  const taken = ['key', 'key-file', 'yes', 'pack', 'resume', 'rebroadcast', 'account'].filter(
    (flag) => values[flag as keyof Values] !== undefined && values[flag as keyof Values] !== false,
  );
  if (taken.length > 0) {
    throw new InputError(
      `--dry-run reads no key and sends nothing, so it takes no ${taken.map((flag) => `--${flag}`).join(', ')}. The addresses are the ones written in the file.`,
    );
  }
  const color = io.color && !values['no-color'];
  const runsDir = io.runsDir ?? RUNS_DIR;
  const limit = cap(values);
  const suites = loadSuites(files, values, io, {}, [], true).map((s) =>
    chosenSteps(s, values.step),
  );
  const rpc = endpoint(values, io);
  const runs: unknown[] = [];
  let code: number = EXIT.ok;
  for (const suite of suites) {
    const open = unfinishedRuns(runsDir, new Set<string>(Object.values(suite.accounts)));
    if (open.length > 0) {
      throw new RefusedError(
        `An earlier run has a transaction whose fate is unknown. prove would start nothing beside it: ${open.join(', ')}`,
      );
    }
    const dry = await dryRun(rpc, suite, {
      ...selfTestPayer(values),
      ...limit,
      ...(values['allow-charged'] ? { allowCharged: true } : {}),
      ...(values['allow-moves'] ? { allowMoves: true } : {}),
      ...(values.committer === undefined ? {} : { committer: values.committer }),
    });
    if ((dry.cap ?? []).some((row) => row.stops)) code = EXIT.refused;
    runs.push({
      sent: dry.sent,
      committer: dry.committer,
      plan: dry.summary.plan,
      commitment: dry.summary.commitment,
      steps: dry.summary.steps,
      worst: dry.summary.worst,
      cap: dry.cap,
    });
    if (!values.json) {
      io.out(renderPlan(dry.summary, limit.maxSpend, color, io.command));
      io.out(renderDryRun(dry, limit.maxSpend, color));
    }
  }
  if (values.json) io.out(toJson({ schemaVersion: 1, command: 'prove', dryRun: true, runs }));
  return code;
}

async function runProve(files: string[], values: Values, io: Io): Promise<number> {
  if (values['dry-run']) return runDryRun(files, values, io);
  if (values.json && !values.yes) throw new InputError('--json needs --yes: it cannot ask.');
  const color = io.color && !values['no-color'];
  // Progress is not part of the JSON document.
  const say = values.json ? io.err : io.out;
  const runsDir = io.runsDir ?? RUNS_DIR;
  const limit = cap(values);
  const results: unknown[] = [];

  const execute = async (
    runDir: string,
    pack: string,
    start: (options: RunOptions) => Promise<ProveResult>,
    signers: Record<string, Signer>,
  ) => {
    const ledger = fileLedger(runDir);
    const forget = io.onInterrupt?.(() => {
      ledger.close();
      // Nothing is written until the run is confirmed.
      return existsSync(join(runDir, 'ledger.json'))
        ? `\nInterrupted. To continue this run, without signing anything twice:\n  ${resumeCommand(runDir, values, io)}\n`
        : '\nInterrupted. Nothing was signed or sent.\n';
    });
    try {
      const result = await start({
        signers,
        ledger,
        ...limit,
        recorded: recordedTransactions(io.evidenceDir),
        ...(values.rebroadcast
          ? {
              rebroadcast: true,
              confirmRebroadcast: ({ what, txHash }) =>
                confirm(
                  `The chain does not have ${txHash} (${what}, signed earlier). It is not simulated again. Send those stored bytes now? Type yes: `,
                  values,
                  io,
                ),
            }
          : {}),
        ...(io.sleep ? { sleep: io.sleep } : {}),
        report: (event) => say(renderEvent(event)),
      });
      if (result.files) writePack(pack, result.files);
      const where = {
        pack: result.files ? pack : null,
        resume: resumeCommand(runDir, values, io),
      };
      say(renderResult(result, spent(result.state), where, color, io.command));
      results.push({
        runDir,
        packDir: where.pack,
        stopped: result.stopped,
        commitment: result.state.commitment?.txHash ?? null,
        steps: result.state.steps.map((s) => s && { txHash: s.txHash, observed: s.observed }),
      });
      return exitFor(result);
    } finally {
      forget?.();
      ledger.close();
    }
  };

  let code: number = EXIT.ok;
  if (values.resume !== undefined) {
    const given = [
      'account',
      'allow-charged',
      'allow-moves',
      'step',
      'committer',
      'payer',
    ] as const;
    if (files.length > 0 || given.some((flag) => values[flag] !== undefined)) {
      throw new InputError('--resume takes the run as stored: no files and no plan options.');
    }
    const runDir = values.resume;
    const signers = signersFrom(values, io);
    const rpc = endpoint(values, io);
    const ledger = fileLedger(runDir);
    const stored = ledger.load();
    ledger.close();
    say(renderResume(stored, spent(stored), runDir));
    if (!(await confirm('Type yes to continue: ', values, io))) {
      throw new RefusedError('Not confirmed. Nothing was signed or sent.');
    }
    const pack = values.pack ?? join(runDir, 'pack');
    code = await execute(runDir, pack, (options) => resume(rpc, options), signers);
  } else {
    if (values.rebroadcast) throw new InputError('--rebroadcast only applies with --resume.');
    if (values.pack !== undefined && files.length > 1) {
      throw new InputError('--pack takes one scenario file.');
    }
    if (values.step !== undefined && files.length > 1) {
      throw new InputError('--step takes one scenario file.');
    }
    const signers = signersFrom(values, io);
    const suites = loadSuites(files, values, io, signers, [], values.pin === true).map((s) =>
      chosenSteps(s, values.step),
    );
    const rpc = endpoint(values, io);
    for (const suite of suites) {
      const addresses = new Set<string>(Object.values(suite.accounts));
      const open = unfinishedRuns(runsDir, addresses);
      if (open.length > 0) {
        const resume = open.map((dir) => `  ${resumeCommand(dir, values, io)}`).join('\n');
        throw new RefusedError(
          `An earlier run has a transaction whose fate is unknown. Nothing new is started beside it. Resume it, or delete its folder:\n${resume}`,
        );
      }
      const runId = newRunId();
      const runDir = join(runsDir, runId);
      const start = (options: RunOptions) =>
        prove(rpc, suite, {
          ...options,
          runId,
          ...selfTestPayer(values),
          ...(values['allow-charged'] ? { allowCharged: true } : {}),
          ...(values['allow-moves'] ? { allowMoves: true } : {}),
          ...(values.committer === undefined ? {} : { committer: values.committer }),
          confirm: async (summary) => {
            say(renderPlan(summary, limit.maxSpend, color, io.command));
            const senders = new Set<string>(summary.plan.steps.map((step) => step.sender));
            for (const run of openRuns(runsDir, senders)) {
              say(
                `An earlier run is not finished (${run.open} of ${run.total} steps open). Continuing it needs no new commitment:\n  ${resumeCommand(run.dir, values, io)}\n`,
              );
            }
            const question = `Type yes to send ${summary.plan.steps.length + 1} transactions: `;
            const answer = await confirm(question, values, io);
            say('\n');
            return answer;
          },
        });
      code = await execute(runDir, values.pack ?? join(runDir, 'pack'), start, signers);
      if (code !== EXIT.ok) break;
    }
  }
  if (values.json) io.out(toJson({ schemaVersion: 1, command: 'prove', runs: results }));
  return code;
}

async function runVerify(args: string[], values: Values, io: Io): Promise<number> {
  const [dir, ...extra] = args;
  if (dir === undefined || extra.length > 0) {
    throw new InputError('Usage: wontpay verify <packDir>');
  }
  const files = readPack(dir);
  const report = await verify(endpoint(values, io), files);
  io.out(
    values.json
      ? toJson({ schemaVersion: 1, command: 'verify', ...report })
      : renderVerify(report, io.color && !values['no-color']),
  );
  const verdict = verdictOf(report);
  return verdict === 'ok' ? EXIT.ok : verdict === 'incomplete' ? EXIT.cannotJudge : EXIT.failed;
}

async function runKey(args: string[], values: Values, io: Io): Promise<number> {
  if (args.length !== 1 || args[0] !== 'new') throw new InputError('Usage: wontpay key new');
  const [path = '.env', ...more] = values['key-file'] ?? [];
  if (more.length > 0) throw new InputError('key new writes one file.');
  const name = values.name ?? DEFAULT_KEY_NAME;
  const address = createKeyFile(path, name, { notice: (line) => io.err(`${line}\n`) });
  const mode = process.platform === 'win32' ? '' : ' (mode 600)';
  io.out(
    values.json
      ? toJson({ schemaVersion: 1, command: 'key new', address, envFile: path, variable: name })
      : `Address  ${address}\nKey      written to ${path} as ${name}${mode}, not printed\nThe account does not exist on chain until it receives something.\n`,
  );
  return EXIT.ok;
}

const MONITOR_RUN_ONLY = [
  'baseline',
  'floor',
  'gas',
  'from-size',
  'min-runway',
  'probe-from',
  'history',
  'warn-within',
  'max-fee',
  'to',
  'data',
  'step',
] as const;

/** `36h`, `3d`, `90m`: seconds. */
function duration(text: string): bigint {
  const match = /^(\d+)([mhd])$/.exec(text);
  if (!match) throw new InputError('--warn-within must be a time such as 90m, 36h or 3d.');
  const unit = { m: 60n, h: 3600n, d: 86_400n }[match[2] as 'm' | 'h' | 'd'];
  return BigInt(match[1] as string) * unit;
}

const whole = (text: string, flag: string): bigint => {
  if (!/^\d+$/.test(text) || BigInt(text) === 0n) {
    throw new InputError(`--${flag} must be a whole number above 0.`);
  }
  return BigInt(text);
};

function amountFlag(values: Values, name: 'floor' | 'max-fee'): bigint | undefined {
  const given = values[name];
  if (given === undefined) return undefined;
  const parsed = parseAmount(given);
  if (parsed === null || parsed <= 0n) {
    throw new InputError(
      `--${name} must be an amount such as "${name === 'floor' ? '400 PROS' : '2 gwei'}".`,
    );
  }
  return parsed;
}

/** What `size --json` wrote that `monitor` needs: the request's sender, gas limit and max fee. */
function readSizeFile(path: string, sponsor: `0x${string}`) {
  let doc: { command?: string; report?: Record<string, unknown> };
  try {
    doc = JSON.parse(readText(path));
  } catch {
    throw new InputError(`${path} is not JSON.`);
  }
  const report = doc.report as
    | {
        status?: string;
        sponsor?: string;
        sender?: string;
        block?: { number?: string };
        advice?: { gasLimit?: string; maxFeePerGas?: string } | null;
      }
    | undefined;
  if (doc.command !== 'size' || !report)
    throw new InputError(`${path} is not the output of size --json.`);
  if (report.status !== 'sized' || !report.advice?.gasLimit || !report.advice.maxFeePerGas) {
    throw new InputError(`${path} holds no sizing advice (its status is ${report.status}).`);
  }
  if (
    report.sponsor?.toLowerCase() !== sponsor.toLowerCase() ||
    !ADDRESS.test(report.sender ?? '')
  ) {
    throw new InputError(`${path} was sized for another sponsor.`);
  }
  return {
    sender: report.sender as `0x${string}`,
    gas: BigInt(report.advice.gasLimit),
    maxFeePerGas: BigInt(report.advice.maxFeePerGas),
    label: `the advice of ${path}${report.block?.number ? ` (block ${report.block.number})` : ''}`,
  };
}

async function runMonitor(args: string[], values: Values, io: Io): Promise<number> {
  const [target, ...extra] = args;
  if (target === undefined || extra.length > 0) {
    throw new InputError('Usage: wontpay monitor <sponsor address | scenario file> [options]');
  }
  const color = io.color && !values['no-color'];
  // Who and what: an address, or a scenario file (its sponsor, accounts, quota view and a step).
  let sponsor: `0x${string}`;
  let accounts: MonitorAccount[] = [];
  let suite: Suite | undefined;
  if (ADDRESS.test(target)) {
    sponsor = target as `0x${string}`;
    for (const [name, address] of pairs(values.account, '--account must look like name=0x...')) {
      if (!ADDRESS.test(address)) {
        throw new InputError(
          `--account ${name}= is not a 20-byte address (only addresses are accepted, never keys).`,
        );
      }
      accounts.push({ name, address: address as `0x${string}` });
    }
  } else {
    [suite] = loadSuites([target], values, io) as [Suite];
    if (suite.policy)
      throw new InputError(
        'monitor needs a deployed sponsor; this file names a policy that is not.',
      );
    sponsor = suite.sponsor.address;
    // The senders of its steps: the app and other names it lists have no quota of their own.
    const senders = [...new Set(suite.steps.map((step) => step.from))];
    accounts = senders.flatMap((name) => {
      const address = suite?.accounts[name];
      return address === undefined ? [] : [{ name, address }];
    });
  }
  const rpc = endpoint(values, io);
  const cap =
    values['max-requests'] === undefined
      ? undefined
      : Number(whole(values['max-requests'], 'max-requests'));
  const given = (names: readonly string[]) =>
    names.filter((n) => values[n as keyof Values] !== undefined);
  const emit = (lines: string[]) => io.out(`${lines.join('\n')}\n`);

  // --- A past span: pinned reads only.
  if (values.window !== undefined) {
    const clash = given([...MONITOR_RUN_ONLY, 'write-baseline', 'view', 'quota']);
    if (clash.length > 0)
      throw new InputError(`--window reads the past and takes none of --${clash.join(', --')}.`);
    const { from, to } = parseWindow(values.window);
    const planned = planWindow(from, to);
    if (planned > (cap ?? DEFAULT_MAX_REQUESTS)) {
      throw new InputError(
        `This window is planned at ${planned} requests, above --max-requests ${cap ?? DEFAULT_MAX_REQUESTS}. Raise it, or ask for a shorter span.`,
      );
    }
    const report = await monitorWindow(rpc, { sponsor, from, to });
    if (values.json) emit(windowLines(report));
    else io.out(renderWindow(report, color));
    return EXIT.ok;
  }

  const declaredViews = (values.view ?? []).map(declaredView);
  const quota = values.quota === undefined ? undefined : declaredQuota(values.quota);

  // --- A baseline: what is pinned, nothing else.
  if (values['write-baseline'] !== undefined) {
    const clash = given(MONITOR_RUN_ONLY);
    if (clash.length > 0)
      throw new InputError(
        `--write-baseline only pins, and takes none of --${clash.join(', --')}.`,
      );
    const path = values['write-baseline'];
    if (existsSync(path)) throw new InputError(`${path} already exists and is not overwritten.`);
    const result = await baselineOf(rpc, {
      sponsor,
      madeAt: new Date().toISOString().slice(0, 10),
      accounts,
      views: declaredViews,
      ...(quota ? { quota } : {}),
      ...(suite?.quota ? { quotaView: suite.quota } : {}),
    });
    writeNewFile(path, baselineText(result.baseline));
    io.out(
      values.json
        ? toJson({
            schemaVersion: 1,
            command: 'monitor',
            mode: 'write-baseline',
            endpointHost: rpc.host,
            path,
            ...result,
          })
        : renderBaseline(result, path, color),
    );
    return EXIT.ok;
  }

  // --- A run.
  const baseline: Baseline | undefined =
    values.baseline === undefined
      ? undefined
      : parseBaseline(readText(values.baseline), values.baseline);
  const floor = amountFlag(values, 'floor');
  let history: number | undefined;
  if (values.history !== undefined) {
    if (floor === undefined)
      throw new InputError('--history needs --floor: the forecast is against a floor you give.');
    history = Number((whole(values.history, 'history') + 999n) / 1000n);
  }
  if (values['warn-within'] !== undefined && history === undefined) {
    throw new InputError('--warn-within needs --history and --floor.');
  }
  const named = (flag: 'probe-from') => {
    const wanted = values[flag];
    if (wanted === undefined) return undefined;
    const found = accounts.find((a) => a.name === wanted);
    if (!found)
      throw new InputError(`--${flag} names no account: give it with --account ${wanted}=0x...`);
    return found;
  };
  const probeFrom = named('probe-from');
  const flagGas = values.gas === undefined ? undefined : whole(values.gas, 'gas');
  const flagFee = amountFlag(values, 'max-fee');
  let size: MonitorSize | undefined;
  if (values['from-size'] !== undefined) {
    const read = readSizeFile(values['from-size'], sponsor);
    const same = accounts.find((a) => a.address.toLowerCase() === read.sender.toLowerCase());
    size = {
      gas: flagGas ?? read.gas,
      maxFeePerGas: flagFee ?? read.maxFeePerGas,
      label: read.label,
      sender: probeFrom ??
        same ?? {
          name: `${read.sender.slice(0, 6)}...${read.sender.slice(-4)}`,
          address: read.sender,
        },
    };
  } else if (suite) {
    const sponsored = suite.steps.filter((s) => s.willPay === null);
    const [wanted] = values.step ?? [];
    const pick =
      wanted !== undefined
        ? suite.steps[stepNumber(wanted, suite) - 1]
        : sponsored.length === 1
          ? sponsored[0]
          : sponsored.filter((s) => s.expect.outcome === 'success').length === 1
            ? sponsored.find((s) => s.expect.outcome === 'success')
            : undefined;
    if (pick && pick.willPay === null) {
      const fee =
        flagFee ?? (typeof pick.maxFeePerGas === 'bigint' ? pick.maxFeePerGas : undefined);
      const from = accounts.find((a) => a.name === pick.from);
      if (fee !== undefined) {
        size = {
          gas: flagGas ?? pick.gas,
          maxFeePerGas: fee,
          label: `step "${pick.name}" of ${target}`,
          to: pick.to,
          data: pick.data,
          // The step's own request, as long as the probe is sent by the step's own sender.
          yours: probeFrom === undefined || probeFrom.name === pick.from,
          ...((probeFrom ?? from) ? { sender: (probeFrom ?? from) as MonitorAccount } : {}),
        };
      }
    }
  }
  if (size === undefined && flagGas !== undefined && flagFee !== undefined) {
    size = {
      gas: flagGas,
      maxFeePerGas: flagFee,
      label: '--gas and --max-fee',
      ...(probeFrom ? { sender: probeFrom } : {}),
    };
  } else if (size === undefined && (flagGas !== undefined || flagFee !== undefined)) {
    throw new InputError(
      '--gas and --max-fee go together (or give --from-size, or a scenario file).',
    );
  }
  if (size && values.to !== undefined) size.to = addressFlag(values, 'to');
  if (size && values.data !== undefined) size.data = bytesFlag(values, 'data');
  // Given on the command line, the target and the data are the user's own only when both are.
  if (size && (values.to !== undefined || values.data !== undefined)) {
    size.yours = values.to !== undefined && values.data !== undefined;
  }

  const report = await monitor(rpc, {
    sponsor,
    ...(baseline ? { baseline } : {}),
    ...(declaredViews.length > 0 ? { views: declaredViews } : {}),
    ...(quota ? { quota } : {}),
    ...(suite?.quota ? { quotaView: suite.quota } : {}),
    accounts,
    ...(floor === undefined ? {} : { floor }),
    ...(size ? { size } : {}),
    ...(values['min-runway'] === undefined
      ? {}
      : { minRunway: whole(values['min-runway'], 'min-runway') }),
    ...(history === undefined ? {} : { history }),
    ...(values['warn-within'] === undefined ? {} : { warnWithin: duration(values['warn-within']) }),
    ...(cap === undefined ? {} : { maxRequests: cap }),
    onPlan: (plan) => {
      if (history === undefined) return;
      const parts = Object.entries(plan.parts)
        .map(([k, n]) => `${k} ${n}`)
        .join(', ');
      io.err(
        `wontpay monitor: planned ${plan.atMost ? 'up to ' : ''}${plan.requests} requests (${parts}), before reading.\n`,
      );
    },
  });
  if (values.json) emit(jsonLines(report));
  else io.out(renderMonitor(report, color));
  return report.exit;
}

/** `guard status <ledger>`: the ledger in words, with what the chain says now. Writes nothing. */
async function runGuard(args: string[], values: Values, io: Io): Promise<number> {
  const [what, file, ...extra] = args;
  if (what !== 'status' || file === undefined || extra.length > 0) {
    throw new InputError('Usage: wontpay guard status <ledger file>');
  }
  const saved = readGuardLedger(file);
  if (saved === null) throw new InputError(`${file} does not exist.`);
  checkGuardLedger(saved, {}, file);
  // Settled in memory only: the file is not locked, not written and not changed.
  const guard = createGuard({
    rpc: endpoint(values, io),
    sponsor: saved.sponsor,
    chainId: BigInt(saved.chainId),
    ledger: memoryGuardLedger(saved),
  });
  const report = await guard.settle();
  const lines = [
    ...guardStatus(guard.state(), Date.now()),
    `Read at block ${report.block} (${report.requests} requests); nothing was written to ${file}.`,
    ...report.changes.map((change) => `Now: ${change}`),
  ];
  io.out(
    values.json
      ? toJson({
          schemaVersion: 1,
          command: 'guard status',
          block: `${report.block}`,
          requests: report.requests,
          changes: report.changes,
          ledger: guard.state(),
        })
      : `${lines.join('\n')}\n`,
  );
  return EXIT.ok;
}

const COMMANDS = {
  explain: runExplain,
  guard: runGuard,
  check: runCheck,
  probe: runProbe,
  size: runSize,
  monitor: runMonitor,
  snapshot: runSnapshot,
  prove: runProve,
  verify: runVerify,
  key: runKey,
};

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
      io.out(
        io.command === undefined || io.command === 'wontpay'
          ? HELP
          : `${HELP}Here wontpay means: ${io.command}\n`,
      );
      return values.help ? EXIT.ok : EXIT.usage;
    }
    if (!Object.hasOwn(COMMANDS, command)) {
      throw new InputError(`Unknown command "${command}". See --help.`);
    }
    const name = command as keyof typeof COMMANDS;
    const allowed: readonly string[] = FLAGS_FOR[name];
    for (const flag of Object.keys(values)) {
      if (!GLOBAL_FLAGS.has(flag) && !allowed.includes(flag)) {
        throw new InputError(`--${flag} does not apply to ${command}.`);
      }
    }
    return await COMMANDS[name](args, values, io);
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
