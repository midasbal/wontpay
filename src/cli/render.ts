import { type Explanation, formatAmount, type ReplayLine, summarize } from '../core/index.ts';
import { bold, count, gwei, signed } from './format.ts';

const VAULT = {
  matches: 'matches the receipts',
  differs: 'DIFFERS',
  'not-comparable': 'not compared',
};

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
  // Said where the answer is willPay's own and not the node's simulation of that fee form.
  const name = line.method === 'direct-will-pay' ? 'willPay directly' : label;
  return `  ${name.padEnd(19)}${line.outcome.padEnd(14)}${line.detail}${note}`;
}

function balanceLines(story: Explanation): string[] {
  const { block, senderBalance, vault } = story;
  if (!senderBalance) {
    return ['  balances         not used: the endpoint did not serve historical state correctly'];
  }
  return [
    `  sender balance   ${signed(senderBalance.after - senderBalance.before)} from block ${block.number - 1n} to ${block.number}`,
    vault
      ? `  sponsor vault    ${signed(vault.after - vault.before)}, ${VAULT[vault.check.status]}: ${vault.check.reason}`
      : '  sponsor vault    not read',
  ];
}

function replayLines(story: Explanation): string[] {
  const { replay } = story;
  if (!replay) return [`Replay omitted: ${story.replayOmitted}`];
  return [
    `Replay at block ${replay.atBlock} (a simulation, not the verdict)`,
    '  The node is asked with the fee written both ways, and the call is run without a sponsor.',
    replayRow('maxFeePerGas form', replay.maxFee, story),
    replayRow('gasPrice form', replay.gasPrice, story),
    replayRow('call alone', replay.bodyOnly, story),
  ];
}

function decidedBy(story: Explanation): string {
  if (story.decidedBy === 'balances') {
    return story.senderBalance ? 'the sender balance change' : 'nothing: the receipt is not enough';
  }
  return story.senderBalance
    ? 'the receipt, checked against the sender balance'
    : 'the receipt alone';
}

function selfTestLine({ selfTest }: Explanation): string {
  const failed = selfTest.checks.filter((check) => !check.passed).length;
  return failed === 0
    ? `Endpoint ${selfTest.host} passed ${selfTest.checks.length} self-test checks.`
    : `Endpoint ${selfTest.host} failed ${failed} of ${selfTest.checks.length} self-test checks.`;
}

export function renderExplanation(story: Explanation, color: boolean): string {
  const { block, fee } = story;
  const lines = [
    bold(summarize(story), color),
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
    `  fee              ${count(fee.gasUsed)} gas x ${gwei(fee.gasPrice)} = ${formatAmount(fee.amount)}`,
    ...balanceLines(story),
    '',
    ...replayLines(story),
    '',
    ...(story.caveats.length > 0
      ? ['Caveats', ...story.caveats.map((caveat) => `  - ${caveat}`), '']
      : []),
    `Decided by ${decidedBy(story)}.`,
    selfTestLine(story),
  ];
  return `${lines.join('\n')}\n`;
}
