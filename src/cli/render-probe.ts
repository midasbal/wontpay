/** One screen: what the node answered to each change, and where the approved values end. */
import { formatAmount, type ProbeLine, type ProbeReport } from '../core/index.ts';
import { bold, count, gwei, signed } from './format.ts';
import { table } from './render-prove.ts';

type Boundary = ProbeReport['boundaries'][number];

const NAMES: Record<Boundary['field'], string> = {
  gas: 'gas limit',
  maxFeePerGas: 'maxFeePerGas',
  maxPriorityFeePerGas: 'tip',
  value: 'value',
};

const answer = (line: ProbeLine): string =>
  line.kind === 'claim' && line.returns !== null
    ? `willPay ${line.returns}`
    : line.payer === line.outcome
      ? line.outcome
      : `${line.outcome}, ${line.payer} pays`;

/** Only what happened to accounts that take no part in the line. */
const watched = (line: ProbeLine): string =>
  line.bystanders
    .map(({ name, change }) =>
      change === null
        ? `${name} unreadable`
        : change === 0n
          ? `${name} unmoved`
          : `${name} MOVED ${signed(change)}`,
    )
    .join(', ');

const rows = (lines: ProbeLine[]): string[] =>
  table(
    lines.map((line) => [
      line.step === null ? '  -' : String(line.step).padStart(3),
      line.label,
      answer(line),
      watched(line),
    ]),
  );

function amount(field: Boundary['field'], value: bigint): string {
  if (field === 'gas') return count(value);
  if (field === 'value') return formatAmount(value);
  return value !== 0n && value < 1_000_000n ? `${count(value)} wei` : gwei(value);
}

function range(boundary: Boundary): string {
  const { field, approved, ceiling } = boundary;
  const tried = field === 'gas' ? '2^64' : '2^96';
  if (approved.length === 0) return 'none found';
  const parts = approved.map(({ from, to }) => {
    if (from === 0n && to === ceiling) return `any (tried up to ${tried})`;
    if (to === ceiling) return `${amount(field, from)} and above (tried up to ${tried})`;
    if (from === to) return `${amount(field, from)} only`;
    if (from === 0n) return `up to ${amount(field, to)}`;
    return `${amount(field, from)} to ${amount(field, to)}`;
  });
  return `${parts.join('; ')}${boundary.settled ? '' : ' (changes too often to be a threshold)'}`;
}

export interface Written {
  scenario: string;
  claim: string | null;
}

export function renderProbe(
  report: ProbeReport,
  files: Written | null,
  color: boolean,
  command = 'wontpay',
): string {
  const { account, third, request } = report;
  const quota = typeof account.quota === 'bigint' ? `, quota ${formatAmount(account.quota)}` : '';
  const lines = [
    bold(`Probe of "${report.step.name}" (${report.source}, step ${report.step.index})`, color),
    `sponsor ${report.contract ? `${report.contract}, not deployed, overlaid` : report.sponsor}; block ${report.block}, base fee ${gwei(report.baseFee)}. Simulation only: nothing is sent.`,
    `${account.name} ${account.address}${quota}`,
    `${third.name} ${third.address}`,
    '',
  ];
  if (!report.concluded || !request) {
    lines.push(bold('Nothing can be concluded.', color), report.reason ?? '');
    return `${lines.join('\n')}\n`;
  }
  const own =
    request.quotaChange === null
      ? ''
      : `, own quota ${request.quotaChange === 0n ? 'unchanged' : signed(request.quotaChange)}`;
  lines.push(bold(`As written: ${answer(request)}${own}`, color));
  if (request.outcome === 'refused') {
    lines.push(
      'Not approved as written, so no single change is tried: only where approval begins.',
    );
  }
  if (report.variants.length > 0) {
    lines.push('', 'One change, sent as a sponsored transaction', ...rows(report.variants));
  }
  if (report.claims.length > 0) {
    lines.push(
      '',
      'Claimed in a direct call to willPay (only it can carry another chain ID, nonce or call list)',
      ...rows(report.claims),
    );
  }
  if (report.boundaries.length > 0) {
    lines.push(
      '',
      'willPay approves these values of one field, the others as written',
      ...table(
        report.boundaries.map((b) => {
          const steps = b.edges.flatMap((e) => (e.step === null ? [] : [e.step]));
          return [
            `  ${NAMES[b.field]}`,
            range(b),
            steps.length === 0 ? '' : `step${steps.length > 1 ? 's' : ''} ${steps.join(', ')}`,
          ];
        }),
      ),
    );
  }
  if (report.sequence.length > 0) {
    const [claim, send] = report.sequence as [ProbeLine, ProbeLine];
    lines.push(
      '',
      `In order: ${third.name} claims the request (${answer(claim)}${watched(claim) ? `, ${watched(claim)}` : ''}), then ${account.name} sends it (${answer(send)}).`,
    );
  }
  // The line that shows a flaw is pointed at, not left to be found in the table.
  const moved = [...report.variants, ...report.claims].flatMap((line) =>
    line.bystanders
      .filter(({ change }) => change !== null && change !== 0n)
      .map(
        ({ name }) =>
          `Step ${line.step ?? '-'} (${line.label}): the quota of ${name} moves although ${name} takes no part.`,
      ),
  );
  const notes = [...moved, ...report.notes];
  if (notes.length > 0) lines.push('', ...notes.map((note) => `! ${note}`));
  lines.push('', 'Cannot know', ...report.cannotKnow.map((limit) => `  - ${limit}`), '');
  lines.push(
    files
      ? [
          `Written: ${files.scenario}${files.claim ? ` and ${files.claim}` : ''}.`,
          `Judge every line:  ${command} check ${files.scenario}${files.claim ? ` ${files.claim}` : ''}`,
          `Send one line:     ${command} prove ${files.scenario} --step <number> --key <account>=<VARIABLE>`,
        ].join('\n')
      : 'Add --out <file.yaml> to keep every line as a scenario for check and prove.',
  );
  return `${lines.join('\n')}\n`;
}
