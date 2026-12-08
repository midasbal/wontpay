import {
  formatAmount,
  type PlanSummary,
  type ProveEvent,
  type ProveResult,
} from '../core/index.ts';
import { bold, signed } from './format.ts';

export function table(rows: string[][]): string[] {
  const widths = (rows[0] ?? []).map((_, column) =>
    Math.max(...rows.map((row) => (row[column] ?? '').length)),
  );
  return rows.map((row) =>
    row
      .map((cell, column) => cell.padEnd(widths[column] ?? 0))
      .join('  ')
      .trimEnd(),
  );
}

export function renderPlan(
  summary: PlanSummary,
  cap: bigint | undefined,
  color: boolean,
  command = 'wontpay',
): string {
  const { plan, report } = summary;
  const rows = plan.steps.map((step, i) => {
    const cost = summary.steps[i];
    const quota = step.prediction.quotaChange;
    return [
      `${step.index}`,
      step.name,
      step.from,
      `${step.prediction.outcome}, ${step.prediction.payer}`,
      formatAmount(cost?.expected ?? 0n),
      formatAmount(cost?.senderWorst ?? 0n),
      formatAmount(cost?.sponsorWorst ?? 0n),
      quota === null ? '' : quota === '0' ? 'unchanged' : signed(BigInt(quota)),
    ];
  });
  const header = [
    '#',
    'step',
    'from',
    'predicted',
    'sender likely pays',
    'sender at most',
    'sponsor at most',
    'quota',
  ];
  const marks = report.steps.some((s) => s.feeFormsDisagree)
    ? [
        `Run \`${command} check\` for the details: the node answers some steps differently by fee form.`,
      ]
    : [];
  const direct = plan.steps.filter((s) => s.willPay).map((s) => s.index);
  if (direct.length > 0) {
    marks.push(
      `Step(s) ${direct.join(', ')}: direct calls to willPay, ordinary transactions that their sender pays for.`,
    );
  }
  if (plan.watch) {
    marks.push(`Watched, their quota must not move on others' steps: ${plan.watch.join(', ')}.`);
  }
  const lines = [
    bold(`${plan.name}: what would be sent`, color),
    `sponsor ${plan.sponsor}, chain ${plan.chainId}, predicted at block ${plan.predictedAtBlock}`,
    ...Object.entries(plan.accounts).map(([name, address]) => `${name} ${address}`),
    '',
    ...table([header, ...rows]),
    '',
    `First, a commitment: ${plan.committer} sends itself one plain transaction carrying the hash of this plan, about ${formatAmount(summary.commitment.expected)}.`,
    `Transactions: ${plan.steps.length + 1}. Likely cost to the senders in all: ${formatAmount(summary.expected)}${cap === undefined ? '' : `, spend cap ${formatAmount(cap)}`}.`,
    `At most, if every fee limit were reached: ${Object.entries(summary.worst)
      .map(([name, amount]) => `${name} ${formatAmount(amount)}`)
      .join(', ')}, sponsor vault ${formatAmount(summary.sponsorWorst)}.`,
    ...marks,
    '',
  ];
  return `${lines.join('\n')}\n`;
}

export function renderEvent(event: ProveEvent): string {
  if (event.kind === 'commitment') {
    return `commitment  block ${event.block}  ${event.txHash}\n`;
  }
  const { observed, differences } = event;
  const where = observed.receipt ? `block ${observed.receipt.blockNumber}` : 'not included';
  const logs = observed.willPay ? `, ${observed.willPay.events} sponsor event(s)` : '';
  const held = observed.watched?.filter((w) => w.mustHold);
  const watched = held?.length ? `, ${held.length} watched account(s) checked` : '';
  const head = `${event.index}. ${event.name}: ${observed.outcome}, ${observed.paidBy} pays${logs}${watched} (${differences.length === 0 ? 'as predicted' : 'NOT as predicted'})  ${where}  ${event.txHash}`;
  const note = event.note === undefined ? [] : [`   note: ${event.note}`];
  return `${[head, ...differences.map((d) => `   ${d}`), ...note].join('\n')}\n`;
}

export function renderResult(
  result: ProveResult,
  paid: bigint,
  where: { pack: string | null; run: string },
  color: boolean,
  command = 'wontpay',
): string {
  const { stopped, state } = result;
  const lines = [''];
  for (const [i, entry] of state.steps.entries()) {
    if (entry?.observed && !entry.observed.included && entry.send?.error) {
      lines.push(`Step ${i + 1}, the node's answer to the send: ${entry.send.error}`);
    }
  }
  lines.push(
    bold(
      stopped === null
        ? `All ${state.plan.steps.length} steps matched their committed predictions.`
        : `Stopped: ${stopped.reason}`,
      color,
    ),
    `Paid by the senders in this run: ${formatAmount(paid)}`,
  );
  if (where.pack) {
    lines.push(
      `Evidence pack: ${where.pack}`,
      `Check it without a key: ${command} verify ${where.pack}`,
    );
  }
  if (stopped && stopped.kind !== 'mismatch') {
    lines.push(
      `Resume: ${command} prove --resume ${where.run} (and the same --key and --key-file)`,
    );
  }
  return `${lines.join('\n')}\n`;
}
