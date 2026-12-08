/**
 * The field order demonstration (docs/FIELD-ORDER.md): npm run demo:field-order
 *
 * Read only. Exit code 0 when it reproduces: the mutant passes its own unit check, the node refuses
 * its ordinary request, and sponsors the same request for the correct policy.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  check,
  createRpc,
  parseSuite,
  type Rpc,
  type Suite,
  WontpayError,
} from '../src/core/index.ts';
import { loadPolicy } from '../src/node/policy.ts';
import { runContract } from './contract-check.ts';

const SCENARIO = 'scenarios/field-order/mutant.yaml';
const root = join(import.meta.dirname, '..');

async function verdict(rpc: Rpc, suite: Suite) {
  const policy = loadPolicy(suite.policy as NonNullable<Suite['policy']>, join(root, suite.source));
  const report = await check(rpc, suite, { policy });
  const step = report.steps[0];
  if (!step || !report.overlay) throw new Error('the scenario has no overlay step');
  return { step, report, overlay: report.overlay };
}

export async function demonstrate(rpc: Rpc, print: (line: string) => void): Promise<boolean> {
  const [approved, refused] = (await runContract(
    rpc,
    'contracts/mutant/UnitCheck.sol',
    'UnitCheck',
  )) as [boolean, boolean];
  const pass = (ok: boolean) => (ok ? 'PASS' : 'FAIL');

  print("1. The mutant's own unit check, built on the same wrong struct");
  print(`   ${pass(approved)}  an ordinary request (120,000 gas) is approved`);
  print(`   ${pass(refused)}  a request over the 200,000 gas cap is refused`);

  const suite = parseSuite(readFileSync(join(root, SCENARIO), 'utf8'), { source: SCENARIO });
  const mutant = await verdict(rpc, suite);
  const correct = await verdict(rpc, {
    ...suite,
    policy: {
      ...(suite.policy as NonNullable<Suite['policy']>),
      source: '../../contracts/QuotaSponsor.sol',
    },
  });

  print('');
  print(`2. The Pharos node, same ordinary request (block ${mutant.report.block.number}, overlay)`);
  print(`   mutant          ${mutant.step.outcome}, ${mutant.step.payer} pays`);
  print(`   correct policy  ${correct.step.outcome}, ${correct.step.payer} pays`);
  print('');
  print('3. Why: same selector, other decoding');
  for (const warning of mutant.overlay.warnings) print(`   ${warning}`);

  const reproduced =
    approved && refused && mutant.step.outcome === 'refused' && correct.step.outcome === 'success';
  print('');
  print(
    reproduced
      ? 'Reproduced: the unit check passes, and the node refuses the request it passed on.'
      : 'NOT reproduced.',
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
