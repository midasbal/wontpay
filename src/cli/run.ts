import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import {
  createRpc,
  type ErrorKind,
  explain,
  InputError,
  type Rpc,
  WontpayError,
} from '../core/index.ts';
import { renderExplanation } from './render.ts';

export const EXIT = { ok: 0, failed: 1, usage: 2, cannotJudge: 3, rpc: 4 } as const;

const EXIT_FOR: Record<ErrorKind, number> = {
  input: EXIT.usage,
  'cannot-judge': EXIT.cannotJudge,
  rpc: EXIT.rpc,
};

const HELP = `wontpay: willPay? Find out before you do.

Usage
  wontpay explain <txHash>   what happened to a sponsored transaction, and who paid

Options
  --rpc <url>   endpoint (or WONTPAY_RPC_URL); default: the public Pharos Atlantic RPC
  --json        one JSON document on stdout
  --no-color    plain text
  --help, --version

Exit codes: 0 explained, 2 usage or input error, 3 cannot judge, 4 RPC failure.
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
    if (command !== 'explain') throw new InputError(`Unknown command "${command}". See --help.`);
    const [txHash, ...extra] = args;
    if (txHash === undefined || extra.length > 0) {
      throw new InputError('Usage: wontpay explain <txHash>');
    }

    const url = values.rpc ?? io.env.WONTPAY_RPC_URL;
    if (url !== undefined && !URL.canParse(url)) throw new InputError('The RPC URL is not valid.');
    const rpc =
      io.rpc ??
      createRpc({
        ...(url === undefined ? {} : { url }),
        onWait: (ms) => io.err(`waiting ${Math.ceil(ms / 1000)} s for the request budget\n`),
      });
    const story = await explain(rpc, txHash);
    io.out(
      values.json
        ? toJson({ schemaVersion: 1, command, endpointHost: rpc.host, ...story })
        : renderExplanation(story, io.color && !values['no-color']),
    );
    return story.outcome === 'undetermined' ? EXIT.cannotJudge : EXIT.ok;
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
