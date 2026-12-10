import type { VerifyReport } from '../core/index.ts';
import { bold } from './format.ts';
import { table } from './render-prove.ts';

export function verdictOf(report: VerifyReport): 'differs' | 'missed' | 'incomplete' | 'ok' {
  if (report.differences.length > 0) return 'differs';
  if (report.steps.some((s) => s.asPredicted === false)) return 'missed';
  return report.steps.some((s) => s.asPredicted === null) ? 'incomplete' : 'ok';
}

const HEADLINE = {
  differs: 'FAILED: the pack does not match the chain.',
  missed: 'The pack matches the chain. At least one step did NOT go as predicted.',
  incomplete: 'The pack matches the chain. Not every planned step was run.',
  ok: 'VERIFIED: the pack matches the chain, and every step went as committed beforehand.',
};

export function renderVerify(report: VerifyReport, color: boolean): string {
  const rows = report.steps.map((s) => [
    `${s.index}`,
    s.name,
    s.predicted,
    s.observed ?? 'not run',
    s.asPredicted === null ? '' : s.asPredicted ? 'as predicted' : 'NOT as predicted',
  ]);
  const lines = [
    bold(HEADLINE[verdictOf(report)], color),
    `${report.name}, run ${report.runId}, sponsor ${report.sponsor}`,
    `commitment ${report.commitment.txHash} in block ${report.commitment.block}, hash ${report.commitment.hash}`,
    ...(report.stoppedBecause ? [`The run stopped: ${report.stoppedBecause}`] : []),
    '',
    ...table([['#', 'step', 'committed', 'on chain', ''], ...rows]),
    '',
  ];
  if (report.sameBlock && report.sameBlock.length > 0) {
    lines.push('Steps included in one block');
    lines.push(...report.sameBlock.map((l) => `  - ${l}`), '');
  }
  if (report.holds && report.holds.length > 0) {
    lines.push('Held by the guard');
    lines.push(...report.holds.map((l) => `  - ${l}`), '');
  }
  if (report.differences.length > 0) {
    lines.push(`Differences (${report.differences.length})`);
    lines.push(...report.differences.map((d) => `  - ${d}`), '');
  }
  if (report.later.length > 0) {
    lines.push('After the run (not part of the verdict)');
    lines.push(...report.later.map((l) => `  - ${l}`), '');
  }
  if (report.recorded.length > 0) {
    lines.push('Recorded by prove during the run (as saved in the pack; not derived again)');
    lines.push(...report.recorded.map((l) => `  - ${l}`), '');
  }
  lines.push('What this cannot show', ...report.notes.map((n) => `  - ${n}`));
  return `${lines.join('\n')}\n`;
}
