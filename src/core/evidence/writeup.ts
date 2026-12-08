/** The attribution write-up, generated from the pack's data and nothing else. */
import { formatUnits } from 'viem';
import { ATLANTIC } from '../chain.ts';
import type { CommitmentRecord, PackStep, Plan } from './types.ts';

const amount = (wei: bigint) => `${formatUnits(wei, 18)} ${ATLANTIC.symbol}`;

const change = (pair: { before: string; after: string }) => {
  const delta = BigInt(pair.after) - BigInt(pair.before);
  return delta === 0n ? 'unchanged' : `${delta > 0n ? '+' : ''}${amount(delta)}`;
};

function evidence(step: PackStep): string[] {
  const { observed } = step;
  const { receipt, quota } = observed;
  const lines = [`- Transaction \`${step.txHash}\``];
  if (receipt) {
    lines.push(
      `- Block ${receipt.blockNumber}, status ${receipt.status}, ${receipt.logs} log(s), gas used ${receipt.gasUsed}`,
      `- Receipt \`payer\` field: \`${receipt.payer}\` (it repeats the transaction and does not show who paid)`,
    );
  } else {
    lines.push(
      '- Not included. Nobody paid: the sender nonce was not used and its balance did not move.',
      `- The node answered the send with: ${step.send.error ?? 'no error'} (a rejection leaves no record on chain, so this line cannot be re-derived)`,
    );
  }
  if (observed.senderBalance) lines.push(`- Sender balance: ${change(observed.senderBalance)}`);
  if (observed.vault) {
    lines.push(
      `- Sponsor vault: ${change(observed.vault)} (block reconciliation: ${observed.vault.reconciliation}; the vault is shared, so this alone attributes nothing)`,
    );
  }
  if (quota === 'unreadable') lines.push('- Quota: unreadable');
  else if (quota) lines.push(`- Sender quota: ${change(quota)}`);
  lines.push(`- Verdict decided by: ${observed.decidedBy}`);
  return lines;
}

export function writeup(plan: Plan, commitment: CommitmentRecord, steps: PackStep[]): string {
  const found = new Map(steps.map((step) => [step.index, step]));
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
      const observed = step ? `${step.observed.outcome}, ${step.observed.paidBy} pays` : 'not run';
      const matches = step ? (step.differences.length === 0 ? 'yes' : '**no**') : '';
      return `| ${planned.index} | ${planned.name} | ${predicted} | ${observed} | ${matches} |`;
    }),
  ];
  for (const planned of plan.steps) {
    const step = found.get(planned.index);
    if (!step) continue;
    lines.push('', `## ${planned.index}. ${planned.name}`, '', ...evidence(step));
    for (const difference of step.differences) lines.push(`- **Mismatch:** ${difference}`);
  }
  lines.push(
    '',
    '## What this does not show',
    '',
    '- The commitment shows that this plan existed before these transactions. It does not show that no other run was made and left out.',
    '- The node answers recorded just before each signature are not part of the commitment.',
    '',
  );
  return lines.join('\n');
}
