/** Runs the CLI in process, in a temporary folder with test keys. */
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { privateKeyToAccount } from 'viem/accounts';
import { type Io, run } from '../../src/cli/run.ts';
import type { Rpc } from '../../src/core/index.ts';
import { SPONSOR } from './chain.ts';

// Throwaway keys that exist only in tests. 0x11.. is the specification's public test key.
export const KEYS = { user: `0x${'11'.repeat(32)}`, stranger: `0x${'33'.repeat(32)}` } as const;
export const USER = privateKeyToAccount(KEYS.user).address;
export const STRANGER = privateKeyToAccount(KEYS.stranger).address;

/** Quota 1,000,000 wei at a gas price of 10: 100,000 gas in all. */
export const SCENARIO = `version: 1
name: constructed scenario
sponsor: { address: ${SPONSOR} }
quota:
  view: allowanceOf(address) returns (uint256 remaining, uint256 period)
accounts:
  user:
  stranger:
steps:
  - { name: within, from: user, to: user, gas: 60000, expect: { outcome: success, payer: sponsor, quota: reserved } }
  - { name: over, from: user, to: user, gas: 60001, expect: { outcome: refused, payer: sender, quota: unchanged } }
  - { name: nobody, from: stranger, to: stranger, gas: 60000, expect: { outcome: rejected, payer: nobody, quota: unchanged } }
`;

export const FUNDED = { [USER]: { balance: 10n ** 9n, quota: 1_000_000n } };

export function workspace(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'wontpay-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const envFile = join(dir, 'keys.env');
  writeFileSync(envFile, `USER_KEY=${KEYS.user}\nSTRANGER_KEY=${KEYS.stranger}\n`, { mode: 0o600 });
  const scenario = join(dir, 'scenario.yaml');
  writeFileSync(scenario, SCENARIO);
  const runsDir = join(dir, 'runs');
  const pack = join(dir, 'pack');
  const keys = ['--key-file', envFile, '--key', 'user=USER_KEY', '--key', 'stranger=STRANGER_KEY'];

  /** Packs counted as published, none unless a test puts one there. */
  const evidenceDir = join(dir, 'published');
  async function cli(
    argv: string[],
    rpc?: Rpc,
    answer: string | string[] = '',
    more: Partial<Io> = {},
  ) {
    let out = '';
    let err = '';
    const code = await run(argv, {
      out: (text) => {
        out += text;
      },
      err: (text) => {
        err += text;
      },
      env: {},
      color: false,
      ask: async () => (Array.isArray(answer) ? (answer.shift() ?? '') : answer),
      runsDir,
      evidenceDir,
      sleep: async () => {},
      ...(rpc ? { rpc } : {}),
      ...more,
    });
    return { code, out, err };
  }

  const prove = ['prove', scenario, ...keys, '--allow-charged', '--pack', pack];
  /** Every file below the folder except the key file. */
  const written = (from = dir): string[] =>
    readdirSync(from, { withFileTypes: true }).flatMap((entry) => {
      const path = join(from, entry.name);
      if (entry.isDirectory()) return written(path);
      return path === envFile ? [] : [readFileSync(path, 'utf8')];
    });
  return { dir, envFile, scenario, runsDir, pack, evidenceDir, keys, prove, cli, written };
}
