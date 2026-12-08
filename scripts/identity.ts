/**
 * The payer data identity demonstration (docs/IDENTITY.md): npm run demo:identity
 *
 * Read only. Exit code 0 when it reproduces: the same scenario passes for the reference policy and
 * fails for the deliberately flawed one, naming the watched account whose quota moved.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  check,
  createRpc,
  formatAmount,
  parseSuite,
  type Rpc,
  type Suite,
  WontpayError,
} from '../src/core/index.ts';
import { loadPolicy } from '../src/node/policy.ts';

export const SCENARIO = 'scenarios/identity/mutant.yaml';
const REFERENCE = '../../contracts/QuotaSponsor.sol';
const root = join(import.meta.dirname, '..');

async function judge(rpc: Rpc, suite: Suite) {
  const policy = loadPolicy(suite.policy as NonNullable<Suite['policy']>, join(root, suite.source));
  const report = await check(rpc, suite, { policy });
  const step = report.steps[0];
  if (!step?.watched) throw new Error('the scenario has no watched step');
  return { report, step, watched: step.watched };
}

export async function demonstrate(rpc: Rpc, print: (line: string) => void): Promise<boolean> {
  const suite = parseSuite(readFileSync(join(root, SCENARIO), 'utf8'), { source: SCENARIO });
  const sound = await judge(rpc, {
    ...suite,
    policy: { ...(suite.policy as NonNullable<Suite['policy']>), source: REFERENCE },
  });
  const flawed = await judge(rpc, suite);

  print('A stranger sends a request that names the user in payerData.');
  print("Expected: refused, and the user's quota, which is watched, does not move.");
  for (const [title, { report, step, watched }] of [
    ['Reference policy (contracts/QuotaSponsor.sol)', sound],
    ['Deliberately flawed policy, DO NOT DEPLOY (contracts/mutant/PayerDataIdentity.sol)', flawed],
  ] as const) {
    print('');
    print(`${title}, block ${report.block.number}, overlay`);
    print(`  ${step.result.toUpperCase()}  ${step.outcome}, ${step.payer} pays`);
    for (const { name, change } of watched) {
      const moved =
        change === null
          ? 'unreadable'
          : change === 0n
            ? 'unmoved'
            : `MOVED by ${change < 0n ? '-' : '+'}${formatAmount(change < 0n ? -change : change)}`;
      print(`  watched ${name}: ${moved}`);
    }
    for (const mismatch of step.mismatches) print(`  mismatch: ${mismatch}`);
  }

  const reproduced =
    sound.step.result === 'pass' &&
    flawed.step.result === 'fail' &&
    flawed.watched.some((w) => w.name === 'user' && w.change !== null && w.change < 0n);
  const { host, checks } = flawed.report.selfTest;
  print('');
  print(
    reproduced
      ? "Reproduced: the stranger spends the user's quota under the flawed policy only."
      : 'NOT reproduced.',
  );
  print(
    `Endpoint ${host} passed ${checks.length} self-test checks: ${checks.map((c) => c.name).join('; ')}.`,
  );
  print('Simulation only: nothing was sent.');
  return reproduced;
}

if (import.meta.main) {
  const url = process.env.WONTPAY_RPC_URL;
  const rpc = createRpc({
    ...(url === undefined ? {} : { url }),
    onWait: (_ms, why) => process.stderr.write(`${why}\n`),
  });
  try {
    const ok = await demonstrate(rpc, (line) => process.stdout.write(`${line}\n`));
    process.exitCode = ok ? 0 : 1;
  } catch (error) {
    if (!(error instanceof WontpayError)) throw error;
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 4;
  }
}
