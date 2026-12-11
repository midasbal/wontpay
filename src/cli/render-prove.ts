import {
  type DryRun,
  formatAmount,
  formatRounded,
  formatRoundedUp,
  type LedgerState,
  MEANING_NOTE,
  type PlanSummary,
  type ProveEvent,
  type ProveResult,
  stepCost,
} from '../core/index.ts';
import { bold } from './format.ts';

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

const signedRounded = (wei: bigint): string => `${wei > 0n ? '+' : ''}${formatRounded(wei)}`;

/** An account the proof needs to stay unknown to the chain must never be sent anything. */
function neverFund(summary: PlanSummary, name: string): string {
  const own = summary.plan.steps.filter((step) => step.from === name);
  const absent = summary.report.accounts[name]?.exists === false;
  return absent && own.length > 0 && own.every((step) => step.prediction.outcome === 'rejected')
    ? '  DO NOT FUND: the proof needs an account that does not exist'
    : '';
}

/**
 * What the confirmation asks. A step the plan expects the guard to hold is judged and never signed
 * or sent, whatever the guard says (a different answer stops the run), so it is not counted.
 */
export function confirmQuestion(summary: PlanSummary): string {
  const held = summary.plan.steps.filter((step) => step.held);
  const sent = summary.plan.steps.length - held.length + 1;
  const noun = sent === 1 ? 'transaction' : 'transactions';
  if (held.length === 0) return `Type yes to send ${sent} ${noun}: `;
  const which = held.map((step) => step.index).join(', ');
  const steps = held.length === 1 ? `step ${which} is` : `steps ${which} are`;
  return `Type yes to send ${sent} ${noun} (${steps} judged by the guard and held: never signed or sent): `;
}

export function renderPlan(
  summary: PlanSummary,
  cap: bigint | undefined,
  color: boolean,
  command = 'wontpay',
): string {
  const { plan, report } = summary;
  const addresses = Object.entries(plan.accounts);
  const rows = plan.steps.map((step, i) => {
    const cost = summary.steps[i];
    const quota = step.prediction.quotaChange;
    return [
      `${step.index}`,
      step.name,
      step.from,
      step.held
        ? `held by the guard, nothing sent (the chain would say ${step.prediction.outcome}, ${step.prediction.payer})`
        : `${step.prediction.outcome}, ${step.prediction.payer}`,
      formatRounded(cost?.expected ?? 0n),
      formatRoundedUp(cost?.senderWorst ?? 0n),
      formatRoundedUp(cost?.sponsorWorst ?? 0n),
      quota === null ? '' : quota === '0' ? 'unchanged' : signedRounded(BigInt(quota)),
    ];
  });
  const header = [
    '#',
    'step',
    'from',
    'predicted',
    'sender, estimated',
    'sender at most',
    'sponsor at most',
    'quota',
  ];
  const check = `${command} check ${report.source} ${addresses.map(([n, a]) => `--account ${n}=${a}`).join(' ')}`;
  const marks = report.steps.some((s) => s.feeFormsDisagree)
    ? [
        'The node answers some steps differently by fee form (gasPrice or maxFeePerGas). Details:',
        `  ${check}`,
      ]
    : [];
  // What the check found about the gas limit or an approved call that reverts, step by step.
  for (const [i, checked] of report.steps.entries()) {
    const said = [
      checked.gas.finding?.summary,
      checked.caveats.find((caveat) => caveat.startsWith('app-revert:')),
    ];
    for (const text of said) if (text) marks.push(`Step ${i + 1}: ${text}`);
  }
  const direct = plan.steps.filter((s) => s.willPay).map((s) => s.index);
  if (direct.length > 0) {
    marks.push(
      `Step(s) ${direct.join(', ')}: direct calls to willPay, ordinary transactions that their sender pays for.`,
    );
  }
  if (plan.watch) {
    marks.push(`Watched, their quota must not move on others' steps: ${plan.watch.join(', ')}.`);
  }
  const together = plan.steps.filter((s) => s.together).map((s) => s.index);
  if (together.length > 0) {
    marks.push(
      `Step(s) ${together.join(', ')}: sent right after the step before, without waiting for it to be included.`,
    );
  }
  if (plan.guard) {
    marks.push(
      'Guarded: each step is judged by the guard before it is sent, assuming the worst order. A step marked held is judged and never signed or sent.',
    );
  }
  const lines = [
    bold(`${plan.name}: what would be sent`, color),
    `sponsor ${plan.sponsor}, chain ${plan.chainId}, predicted at block ${plan.predictedAtBlock}`,
    ...addresses.map(([name, address]) => `${name} ${address}${neverFund(summary, name)}`),
    '',
    ...table([header, ...rows]),
    '',
    `First, a commitment: ${plan.committer} sends itself one plain transaction carrying the hash of this plan, estimated at ${formatRounded(summary.commitment.expected)}.`,
    `Transactions: ${plan.steps.filter((s) => !s.held).length + 1}. Estimated cost to the senders in all: ${formatRounded(summary.expected)}${cap === undefined ? '' : `, spend cap ${formatAmount(cap)}`}.`,
    "Estimates come from the node's gas estimates, which have run above what was then charged.",
    `At most, if every fee limit were reached: ${Object.entries(summary.worst)
      .map(([name, amount]) => `${name} ${formatRoundedUp(amount)}`)
      .join(', ')}, sponsor vault ${formatRoundedUp(summary.sponsorWorst)}.`,
    ...marks,
    '',
  ];
  return `${lines.join('\n')}\n`;
}

/**
 * What a dry run adds under the plan: the spend cap as prove would apply it, row by row, and that
 * nothing was signed or sent.
 */
export function renderDryRun(dry: DryRun, cap: bigint | undefined, color: boolean): string {
  const rows = (dry.cap ?? []).map((row) => [
    row.what === 'commitment' ? 'commitment, at its limit' : `step ${row.what}, estimated`,
    formatRounded(row.paid),
    formatRounded(row.next),
    row.stops ? 'prove WOULD STOP: over the cap' : 'within the cap',
  ]);
  const stops = (dry.cap ?? []).some((row) => row.stops);
  const lines = [
    bold('Dry run', color),
    `Committer: ${dry.committer} (${dry.summary.plan.committer}), the account that would send the commitment.`,
    ...(cap === undefined
      ? ['No --max-spend was given: prove would apply no cap.']
      : [
          `Spend cap ${formatAmount(cap)}, as prove checks it before each transaction (paid so far plus the next estimate):`,
          ...table([['before', 'paid so far', 'next', ''], ...rows]).map((line) => `  ${line}`),
          stops
            ? 'The cap is too low: prove would stop.'
            : 'The cap holds for every step, if the estimates do.',
        ]),
    'No key was read, and nothing was signed or sent. A dry run cannot do either.',
    '',
  ];
  return `${lines.join('\n')}\n`;
}

/** What a stored run still has to do, shown before asking to continue it. */
export function renderResume(state: LedgerState, paid: bigint, runDir: string): string {
  const { plan, steps, commitment, commitmentFees, refusedGas } = state;
  let toSign = commitment ? 0 : 1;
  let most = commitment?.included
    ? 0n
    : BigInt(commitmentFees.gas) * BigInt(commitmentFees.maxFeePerGas);
  const rows = plan.steps.flatMap((step, i) => {
    const entry = steps[i];
    if (entry?.observed) return [];
    const estimate = refusedGas[i];
    const cost = stepCost(step, estimate ? BigInt(estimate) : null);
    if (!entry && !step.held) toSign += 1;
    most += cost.senderWorst;
    return [
      [
        `${step.index}`,
        step.name,
        step.from,
        `${step.prediction.outcome}, ${step.prediction.payer}`,
        entry ? 'signed, looked up' : step.held ? 'to be judged, never sent' : 'to sign',
        formatRounded(cost.expected),
        formatRoundedUp(cost.senderWorst),
      ],
    ];
  });
  const header = ['#', 'step', 'from', 'predicted', 'now', 'sender, estimated', 'sender at most'];
  const committed = commitment?.included
    ? `on chain in block ${commitment.included.blockNumber}`
    : commitment
      ? 'signed, to be looked up'
      : 'to sign';
  const lines = [
    `Resume "${plan.name}", run ${runDir}: ${rows.length} of ${plan.steps.length} steps are open.`,
    `sponsor ${plan.sponsor}; commitment ${committed}; paid by the senders so far ${formatAmount(paid)}.`,
    '',
    ...table([header, ...rows]),
    '',
    `To sign and send: ${toSign} transaction(s). At most ${formatRoundedUp(most)} more from the senders.`,
    'A signed transaction is never signed again.',
    '',
  ];
  return `${lines.join('\n')}\n`;
}

export function renderEvent(event: ProveEvent): string {
  if (event.kind === 'commitment') {
    return `commitment  block ${event.block}  ${event.txHash}\n`;
  }
  if (event.kind === 'block') {
    return `${event.text.map((line) => `   ${line}`).join('\n')}\n`;
  }
  if (event.kind === 'held') {
    return `${[`${event.index}. ${event.name}: held by the guard, nothing was signed or sent`, ...event.text.map((line) => `   ${line}`)].join('\n')}\n`;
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
  where: { pack: string | null; resume: string },
  color: boolean,
  command = 'wontpay',
): string {
  const { stopped, state } = result;
  const lines = [''];
  for (const [i, entry] of state.steps.entries()) {
    if (entry?.observed && !entry.observed.included && entry.send?.error) {
      lines.push(`Step ${i + 1}, the node's answer to the send: ${entry.send.error}`);
      for (const note of entry.notes ?? []) {
        if (note.startsWith(MEANING_NOTE)) lines.push(`  ${note}`);
      }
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
    lines.push(`Resume: ${where.resume}`);
  }
  return `${lines.join('\n')}\n`;
}
