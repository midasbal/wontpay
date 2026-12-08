import { formatUnits } from 'viem';
import { type Explanation, formatAmount, type ReplayLine, summarize } from '../core/index.ts';

const VAULT = {
  matches: 'matches the receipts',
  differs: 'DIFFERS',
  'not-comparable': 'not compared',
};

const signed = (wei: bigint): string => `${wei > 0n ? '+' : ''}${formatAmount(wei)}`;

function statusLine({ receipt }: Explanation): string {
  const logs = `${receipt.logs} log(s), ${receipt.logsFromSponsor} from the sponsor`;
  if (receipt.status === 1) return `status 1 (succeeded), so authorization passed; ${logs}`;
  if (receipt.logs > 0) {
    return `status 0 (failed) but ${logs}: logs survive a revert only if authorization passed`;
  }
  return 'status 0 (failed) with no logs: nothing in the receipt shows that willPay approved';
}

/** The gap between the receipt's `payer` field and the account actually charged. */
function payerLines(story: Explanation): string[] {
  const { charged, receiptPayer, sender } = story;
  if (charged === null) {
    return [`Receipt "payer"   ${receiptPayer}  repeats the transaction; not proof of who paid`];
  }
  const who = charged === sender ? 'the sender' : 'the sponsor';
  if (charged === receiptPayer) {
    return [`Charged           ${charged}  ${who}, as the receipt "payer" says`];
  }
  return [`Receipt "payer"   ${receiptPayer}  the sponsor`, `Actually charged  ${charged}  ${who}`];
}

function replayRow(label: string, line: ReplayLine, story: Explanation): string {
  const compared = line.method !== 'body-only' && line.outcome !== 'undetermined';
  const differs = compared && story.outcome !== 'undetermined' && line.outcome !== story.outcome;
  const note = differs ? '  <- not what happened' : '';
  return `  ${label.padEnd(19)}${line.outcome.padEnd(14)}${line.detail}${note}`;
}

export function renderExplanation(story: Explanation, color: boolean): string {
  const { block, fee, senderBalance, vault, replay } = story;
  const headline = summarize(story);
  const lines = [
    color ? `\u001b[1m${headline}\u001b[0m` : headline,
    '',
    `Transaction       ${story.txHash}`,
    `Block             ${block.number}, index ${block.index} (${block.transactions} tx in block)`,
    `Sender            ${story.sender}`,
    `Sponsor           ${story.sponsor}  named in the transaction`,
    '',
    ...payerLines(story),
    '',
    'Evidence',
    `  ${statusLine(story)}`,
    `  fee              ${fee.gasUsed.toLocaleString('en-US')} gas x ${formatUnits(fee.gasPrice, 9)} gwei = ${formatAmount(fee.amount)}`,
    `  sender balance   ${signed(senderBalance.after - senderBalance.before)} from block ${block.number - 1n} to ${block.number}`,
    `  sponsor vault    ${signed(vault.after - vault.before)}, ${VAULT[vault.check.status]}: ${vault.check.reason}`,
    '',
    `Replay at block ${replay.atBlock} (a simulation, not the verdict)`,
    replayRow('maxFeePerGas form', replay.maxFee, story),
    replayRow('gasPrice form', replay.gasPrice, story),
    replayRow('call alone', replay.bodyOnly, story),
    '',
    'Caveats',
    ...story.caveats.map((caveat) => `  - ${caveat}`),
    '',
    `Decided by ${story.decidedBy === 'receipt' ? 'the receipt, checked against the sender balance' : 'the sender balance change'}.`,
    `Endpoint ${story.selfTest.host} passed ${story.selfTest.checks.length} self-test checks.`,
  ];
  return `${lines.join('\n')}\n`;
}
