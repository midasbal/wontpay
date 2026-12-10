/** The attribution write-up, generated from the pack's data and nothing else. */
import { formatUnits } from 'viem';
import { ATLANTIC } from '../chain.ts';
import { causeOfRecord, type GuardFile, holdSentence, isHeld } from '../guard/record.ts';
import { type BlockGroup, blockGroups, groupSentences, indicesOf, stepsText } from './together.ts';
import type { CommitmentRecord, PackStep, Plan, PlanStep } from './types.ts';

/** The unit name used while one write-up is being composed (it is composed in one synchronous run). */
let unit: string = ATLANTIC.symbol;
const amount = (wei: bigint) => `${formatUnits(wei, 18)} ${unit}`;

const signed = (delta: bigint) =>
  delta === 0n ? 'unchanged' : `${delta > 0n ? '+' : ''}${amount(delta)}`;
const change = (pair: { before: string; after: string }) =>
  signed(BigInt(pair.after) - BigInt(pair.before));

function evidence(planned: PlanStep, step: PackStep, group?: BlockGroup): string[] {
  const { observed } = step;
  // Readings over a block that holds other steps too are not this step's alone.
  const others = group ? indicesOf(group).filter((i) => i !== planned.index) : [];
  const over = group
    ? ` (over block ${group.block}, which holds ${stepsText(others)} too: checked together, see below)`
    : '';
  const { receipt, quota } = observed;
  const lines = [`- Transaction \`${step.txHash}\``];
  if (planned.willPay) {
    lines.push(
      `- A direct call: an ordinary transaction to the sponsor's \`willPay\`, claiming a request of \`${planned.willPay.sender}\`. Nothing is sponsored.`,
    );
  }
  if (receipt) {
    lines.push(
      `- Block ${receipt.blockNumber}, status ${receipt.status}, ${receipt.logs} log(s), gas used ${receipt.gasUsed}`,
    );
    if (receipt.payer !== undefined) {
      lines.push(
        `- Receipt \`payer\` field: \`${receipt.payer}\` (it repeats the transaction and does not show who paid)`,
      );
    }
  } else {
    lines.push(
      '- Not included. Nobody paid: the sender nonce was not used and its balance did not move.',
      `- The node answered the send with: ${step.send.error ?? 'no error'} (a rejection leaves no record on chain, so this line cannot be re-derived)`,
    );
  }
  if (observed.senderBalance)
    lines.push(`- Sender balance: ${change(observed.senderBalance)}${over}`);
  if (observed.vault) {
    lines.push(
      `- Sponsor vault: ${change(observed.vault)} (block reconciliation: ${observed.vault.reconciliation}; the vault is shared, so this alone attributes nothing)${over}`,
    );
  }
  const whose = planned.willPay ? 'Quota of the claimed sender' : 'Sender quota';
  if (quota === 'unreadable') lines.push('- Quota: unreadable');
  else if (quota) lines.push(`- ${whose}: ${change(quota)}${over}`);
  for (const { name, account, mustHold, quota: seen } of observed.watched ?? []) {
    const what = seen === 'unreadable' ? 'unreadable' : change(seen);
    const declared = planned.expect.moves?.[name];
    const asserted =
      declared === undefined ? 'must not move' : `expected to change by ${declared} wei`;
    lines.push(
      mustHold
        ? `- Watched \`${name}\` (\`${account}\`), ${asserted}: quota ${what}${over}`
        : `- Watched \`${name}\` (\`${account}\`), taking part in this step so not asserted here: quota ${what}`,
    );
  }
  if (observed.willPay) {
    const { events, simulatedReturns } = observed.willPay;
    lines.push(
      `- Logs emitted by the sponsor: ${events}`,
      `- \`willPay\` returned (SIMULATED on the state of block ${observed.blocks.before}; the chain keeps no return value): ${simulatedReturns ?? 'no answer'}`,
    );
  }
  lines.push(`- Verdict decided by: ${observed.decidedBy}`);
  return lines;
}

/**
 * `symbol` is the unit name in the text: PROS now. Packs made while the token was still called PHRS
 * hold that name, and `verify` asks for it too, so they verify unchanged.
 */
export function writeup(
  plan: Plan,
  commitment: CommitmentRecord,
  steps: PackStep[],
  symbol: string = ATLANTIC.symbol,
  guard: GuardFile | null = null,
): string {
  unit = symbol;
  try {
    return compose(plan, commitment, steps, guard);
  } finally {
    unit = ATLANTIC.symbol;
  }
}

/** What the steps of one block show together, in the write-up's own words. */
function together(group: BlockGroup): string[] {
  const lines = ['', `## ${stepsText(indicesOf(group))}: included in one block`, ''];
  lines.push(...groupSentences(group).map((sentence) => sentence));
  lines.push('');
  const ids = indicesOf(group);
  for (const q of group.quota) {
    lines.push(
      `- Quota of \`${q.account}\` over the block: ${q.onChain === null ? 'unreadable' : signed(q.onChain)}. The committed changes of ${stepsText(ids)} add up to ${signed(q.predicted)}.`,
    );
  }
  for (const w of group.watched) {
    lines.push(
      `- Watched \`${w.name}\` (\`${w.account}\`) over the block: ${w.onChain === null ? 'unreadable' : signed(w.onChain)}. The steps said ${signed(w.predicted)}.`,
    );
  }
  for (const b of group.balance) {
    lines.push(
      `- Balance of \`${b.account}\` over the block: ${signed(b.onChain)}. The receipts of ${stepsText(b.steps)} account for ${signed(b.expected)}.`,
    );
  }
  return lines;
}

/** A step the guard held: what it judged, what decided it, and that nothing was signed. */
function held(planned: PlanStep, guard: GuardFile | null): string[] {
  const record = guard?.decisions.find((d) => d.step === planned.index && isHeld(d));
  if (!planned.held || !record) return [];
  const byAllowance = causeOfRecord(record) === 'allowance';
  const earlier = record.burst?.earlier ?? [];
  return [
    '',
    `## ${planned.index}. ${planned.name} (held by the guard)`,
    '',
    '- Nothing was signed or sent: no transaction exists for this step.',
    `- Judged at block ${record.block}${record.burst ? ', read once before the first send of the run (a burst)' : ''}; the guard said ${record.action} (${record.reason ?? 'no reason'}), assuming the worst order.`,
    ...earlier.map(
      (e) =>
        `- Step ${e.step} (\`${e.hash}\`) was ${e.inFlight ? 'in flight' : 'already included'} at that block.`,
    ),
    `- ${holdSentence(record, amount)}`,
    ...(byAllowance
      ? [
          '- The ledger did not decide this: the allowance alone would have stopped it, so this step does not show the guard preventing a race.',
        ]
      : []),
  ];
}

function compose(
  plan: Plan,
  commitment: CommitmentRecord,
  steps: PackStep[],
  guard: GuardFile | null,
): string {
  const found = new Map(steps.map((step) => [step.index, step]));
  const groups = blockGroups(plan, new Map(steps.map((step) => [step.index, step.observed])));
  const groupOf = (index: number) => groups.find((g) => g.members.some((m) => m.index === index));
  const lines = [
    `# Attribution: ${plan.name}`,
    '',
    `Chain ${plan.chainId}, sponsor \`${plan.sponsor}\`, scenario \`${plan.source}\`.`,
    '',
    `The plan and the starting state hash to \`${commitment.hash}\`. That hash was published in transaction \`${commitment.txHash}\` (block ${commitment.blockNumber}), before any step below was sent.`,
    '',
    '| # | Step | Predicted | On chain | Matches |',
    '|---|---|---|---|---|',
    ...plan.steps.map((planned) => {
      const step = found.get(planned.index);
      const predicted = `${planned.prediction.outcome}, ${planned.prediction.payer} pays`;
      const absent = planned.held ? 'held by the guard, nothing sent' : 'not run';
      const observed = step ? `${step.observed.outcome}, ${step.observed.paidBy} pays` : absent;
      const matches = step ? (step.differences.length === 0 ? 'yes' : '**no**') : '';
      return `| ${planned.index} | ${planned.name} | ${predicted} | ${observed} | ${matches} |`;
    }),
  ];
  for (const planned of plan.steps) {
    const step = found.get(planned.index);
    if (!step) continue;
    lines.push(
      '',
      `## ${planned.index}. ${planned.name}`,
      '',
      ...evidence(planned, step, groupOf(planned.index)),
    );
    for (const note of step.notes ?? [])
      lines.push(`- Recorded by \`prove\` during the run: ${note}`);
    for (const difference of step.differences) lines.push(`- **Mismatch:** ${difference}`);
  }
  for (const planned of plan.steps) lines.push(...held(planned, guard));
  for (const group of groups) lines.push(...together(group));
  lines.push(
    '',
    '## What this does not show',
    '',
    '- The commitment shows that this plan existed before these transactions. It does not show that no other run was made and left out.',
    '- The node answers recorded just before each signature are not part of the commitment.',
    ...(plan.steps.some((s) => s.willPay)
      ? ['- What `willPay` returned in a direct call. Only its effects are on chain.']
      : []),
    ...(plan.guard
      ? [
          '- A step the guard held leaves no transaction, and a missing transaction proves nothing alone. `guard.json` records what the guard read and decided; `verify` reads it again from the chain. Nothing here shows that no other run was made.',
        ]
      : []),
    ...(plan.watch
      ? [
          '- A watched quota is compared between two blocks: another transaction in the same block that touches it would count against the step, and a change undone within the block would not show.',
        ]
      : []),
    '',
  );
  return lines.join('\n');
}
