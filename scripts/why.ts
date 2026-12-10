/**
 * Writes evidence/challenge/why.json: what `explain --why` names for each transaction of our own
 * run, from the hash alone, next to the cause the scenario was written to provoke.
 *
 *   node scripts/why.ts           write the file
 *   node scripts/why.ts --check   say whether the file is what the recordings give
 *
 * The answers are replayed from test/fixtures/why-*.json, recorded from the public node by
 * `node scripts/record-fixtures.ts why-<name>=<txHash>`. The hashes and the step names are read from the
 * evidence packs. Nothing here is typed in except the cause each step was written to provoke.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type Why, why } from '../src/core/index.ts';
import { loadFixture, replayRpc } from '../test/helpers/fixtures.ts';

/**
 * The cause each step of the packs was written to provoke, as the scenario names it: `sponsor-refused:X`
 * is the sponsor's own decision X, and the others are the kinds of `explain --why`. Declared before
 * any of the runs was explained.
 */
export const DECLARED = [
  {
    pack: '02-control-b',
    step: 1,
    fixture: 'why-challenge-control-b',
    declared: 'none',
    note: 'B, the control: served',
  },
  {
    pack: '03-identity',
    step: 1,
    fixture: 'why-challenge-identity',
    declared: 'sponsor-refused:InsufficientBudget',
    note: 'C has no budget, and the payerData naming A changes nothing',
  },
  {
    pack: '04-isolation',
    step: 1,
    fixture: 'why-challenge-isolation-target',
    declared: 'sponsor-refused:WrongTarget',
    note: 'a target that is not allowed',
  },
  {
    pack: '04-isolation',
    step: 2,
    fixture: 'why-challenge-isolation-selector',
    declared: 'sponsor-refused:WrongSelector',
    note: 'another function of the app',
  },
  {
    pack: '04-isolation',
    step: 3,
    fixture: 'why-challenge-isolation-value',
    declared: 'sponsor-refused:NonZeroValue',
    note: 'attaches 1 wei',
  },
  {
    pack: '04-isolation',
    step: 4,
    fixture: 'why-challenge-isolation-gas-cap',
    declared: 'sponsor-refused:GasLimitTooHigh',
    note: 'a gas limit one above the cap',
  },
  {
    pack: '05-gas',
    step: 1,
    fixture: 'why-challenge-gas-refused',
    declared: 'will-pay-out-of-gas',
    note: 'willPay runs out of gas at 30,000',
  },
  {
    pack: '06-accounting',
    step: 1,
    fixture: 'why-challenge-accounting-revert',
    declared: 'app-revert:ZeroInput',
    note: 'the app reverts (ZeroInput)',
  },
  {
    pack: '08c-sizing-out-of-gas',
    step: 1,
    fixture: 'why-challenge-sizing-out-of-gas',
    declared: 'call-out-of-gas',
    note: 'one gas below where the call succeeds',
  },
  {
    pack: '08d-sizing-refused',
    step: 1,
    fixture: 'why-challenge-sizing-refused',
    declared: 'will-pay-out-of-gas',
    note: 'below where willPay approves',
  },
  {
    pack: '08a-sizing-advice',
    step: 1,
    fixture: 'why-challenge-sizing-advice',
    declared: 'none',
    note: 'at the advice of wontpay size: succeeds',
  },
] as const;

export interface WhyEntry {
  pack: string;
  step: number;
  /** The step's name in the pack's plan. */
  name: string;
  hash: string;
  block: string;
  replayedAt: string;
  /** What the scenario was written to provoke. */
  declared: string;
  note: string;
  /** What `explain --why` named from the hash alone. */
  named: string;
  certainty: Why['certainty'];
  agree: boolean;
  cause: string;
  receipt: { status: number; gasUsed: string; gasLimit: string; paidBy: string };
  earlierInBlock: number;
  fixture: string;
}

export interface WhyFile {
  schemaVersion: 1;
  generatedBy: string;
  chainId: string;
  endpointHost: string;
  entries: WhyEntry[];
}

const root = join(import.meta.dirname, '..');
export const FILE = join(root, 'evidence', 'challenge', 'why.json');
const json = (path: string) => JSON.parse(readFileSync(join(root, path), 'utf8'));

export async function build(): Promise<WhyFile> {
  const entries: WhyEntry[] = [];
  let host = '';
  let chainId = '';
  for (const item of DECLARED) {
    const dir = `evidence/challenge/${item.pack}`;
    const plan = json(`${dir}/plan.json`);
    const step = json(`${dir}/steps/${String(item.step).padStart(2, '0')}.json`);
    const fixture = loadFixture(item.fixture);
    if (fixture.subject.txHash !== step.txHash) {
      throw new Error(
        `${item.fixture} was recorded for ${fixture.subject.txHash}, the pack has ${step.txHash}`,
      );
    }
    host = fixture.endpointHost;
    chainId = String(fixture.chainId);
    const answer = await why(replayRpc(fixture), step.txHash);
    if (answer.explanation.txHash !== step.txHash)
      throw new Error(`${item.pack}: another transaction was explained`);
    entries.push({
      pack: item.pack,
      step: item.step,
      name: plan.steps[item.step - 1].name,
      hash: step.txHash,
      block: answer.explanation.block.number.toString(),
      replayedAt: answer.replayedAt.toString(),
      declared: item.declared,
      note: item.note,
      named: answer.code,
      certainty: answer.certainty,
      agree: answer.code === item.declared,
      cause: answer.cause.sentence,
      receipt: {
        status: answer.receipt.status,
        gasUsed: answer.receipt.gasUsed.toString(),
        gasLimit: answer.receipt.gasLimit.toString(),
        paidBy: answer.receipt.paidBy,
      },
      earlierInBlock: answer.earlier.before,
      fixture: item.fixture,
    });
  }
  return {
    schemaVersion: 1,
    generatedBy: 'scripts/why.ts, from the recordings test/fixtures/why-*.json',
    chainId,
    endpointHost: host,
    entries,
  };
}

export const render = (file: WhyFile): string => `${JSON.stringify(file, null, 2)}\n`;

if (import.meta.main) {
  const file = await build();
  const text = render(file);
  if (process.argv.includes('--check')) {
    const same = readFileSync(FILE, 'utf8') === text;
    process.stdout.write(
      same ? 'why.json is current\n' : 'why.json is NOT what the recordings give\n',
    );
    process.exitCode = same ? 0 : 1;
  } else {
    writeFileSync(FILE, text);
    const bad = file.entries.filter((e) => !e.agree);
    process.stdout.write(
      `wrote ${FILE}: ${file.entries.length} transactions, ${bad.length} disagree with what the scenario declared\n`,
    );
    for (const e of bad)
      process.stdout.write(
        `  ${e.pack} step ${e.step}: named ${e.named}, declared ${e.declared}\n`,
      );
  }
}
