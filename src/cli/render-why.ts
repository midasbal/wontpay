import { type Explanation, formatAmount, summarize, type Why } from '../core/index.ts';
import { bold, count } from './format.ts';
import { renderExplanation } from './render.ts';

const CERTAINTY = {
  replayed: (at: bigint) => `replayed at block ${at}`,
  'possibly-affected': (at: bigint) =>
    `replayed at block ${at}, possibly affected by earlier transactions in the block`,
  undetermined: (at: bigint) => `replayed at block ${at}, which does not settle it`,
};

const quotaLine = (answer: Why): string => {
  const { quotaBefore, preview } = answer.replay;
  const read =
    quotaBefore === null
      ? 'not read: this sponsor has no quota getter wontpay knows'
      : quotaBefore === 'unreadable'
        ? 'unreadable'
        : `${formatAmount(quotaBefore)} remaining for the sender`;
  const reserve =
    preview?.approved === true
      ? `, the sponsor would set aside ${formatAmount(preview.reserve)}`
      : '';
  return `${read}${reserve}`;
};

function earlierLines(answer: Why): string[] {
  const { before, touching } = answer.earlier;
  if (before === 0) return ['  earlier in block   none: it was the first transaction of its block'];
  if (touching.length === 0) {
    return [
      `  earlier in block   ${before} transaction(s), none touching the sender, the sponsor or the vault registry`,
    ];
  }
  return [
    `  earlier in block   ${before} transaction(s), ${touching.length} touching the sender, the sponsor or the vault registry:`,
    ...touching.map((t) => `                     index ${t.index} ${t.hash}: ${t.why}`),
  ];
}

function replayLines(answer: Why): string[] {
  const { replay, replayedAt: at } = answer;
  const direct =
    replay.direct === null
      ? "not asked: the node's own simulation was enough"
      : replay.direct === 'approved'
        ? 'willPay approves, asked directly with ample gas'
        : replay.direct === 'refused'
          ? 'willPay refuses, asked directly with ample gas'
          : 'willPay could not be read';
  const preview = replay.preview
    ? `${replay.preview.name}${replay.preview.approved ? '' : ' (refuses)'}`
    : 'none: this sponsor has no preview wontpay knows';
  const gas = replay.finding ? replay.finding.summary : 'gas is not shown to be the cause';
  return [
    `Replay at block ${at}, the block before this one (a simulation of what the request would have been told)`,
    `  sponsor decision   ${direct}`,
    `  simulation         ${replay.outcome}: ${replay.detail}`,
    `  gas                ${gas}`,
    `  sponsor preview    ${preview}`,
    ...(replay.paused === null ? [] : [`  paused             ${replay.paused ? 'yes' : 'no'}`]),
    `  quota              ${quotaLine(answer)}`,
    ...(replay.appError ? [`  the app            ${replay.appError.text}`] : []),
  ];
}

function receiptLines(answer: Why, story: Explanation): string[] {
  const { receipt } = answer;
  const who =
    receipt.paidBy === 'undetermined'
      ? 'not determined'
      : `${receipt.paidBy} paid ${formatAmount(story.fee.amount)}, by the balances`;
  return [
    'The chain',
    `  receipt            status ${receipt.status}, ${count(receipt.gasUsed)} of ${count(receipt.gasLimit)} gas used, ${receipt.outcome}`,
    `  who paid           ${who}`,
    `  replay and chain   ${answer.agreement.agrees ? 'agree' : `DISAGREE: ${answer.agreement.differences.join('; ')}`}`,
    ...earlierLines(answer),
  ];
}

/** `explain --why`: the cause first, then what it rests on, then the ordinary explanation. */
export function renderWhy(answer: Why, color: boolean): string {
  const { cause, certainty, replayedAt } = answer;
  const head = [
    bold(`Cause: ${cause.sentence}`, color),
    ...(certainty === 'replayed' ? [] : [`(${CERTAINTY[certainty](replayedAt)})`]),
    '',
    ...replayLines(answer),
    '',
    ...receiptLines(answer, answer.explanation),
    '',
    ...(answer.caveats.length > 0
      ? ['Caveats for the cause', ...answer.caveats.map((c) => `  - ${c}`), '']
      : []),
    'The ordinary explanation follows.',
    '',
  ];
  return `${head.join('\n')}${renderExplanation(answer.explanation, color)}`;
}

export const summaryOf = (answer: Why): string =>
  `${summarize(answer.explanation)} ${answer.cause.sentence}`;
