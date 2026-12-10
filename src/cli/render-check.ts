import {
  type CheckReport,
  formatAmount,
  OVERLAY_LABEL,
  type OverlayReport,
  type Snapshot,
  type StepReport,
} from '../core/index.ts';
import { bold, count, gwei, signed } from './format.ts';

const METHOD: Record<StepReport['method'], string> = {
  'sponsored-gas-price': 'node (gasPrice)',
  'gas-finding': 'asked again at a higher limit',
  'direct-will-pay': 'direct willPay',
  'ordered-will-pay': 'ordered willPay',
  'direct-call': 'self-paid call',
  admission: 'admission rules',
};

const RESULT = { pass: 'PASS', fail: 'FAIL', undetermined: '????' };

const verdict = (outcome: string, payer: string | null) =>
  payer === null || payer === outcome ? outcome : `${outcome}, ${payer}`;

function markers(step: StepReport): string {
  const found = [
    step.feeFormsDisagree ? 'fee forms disagree' : '',
    step.order === 'depends' ? 'depends on earlier steps' : '',
    step.order === 'unknown' ? 'order unknown' : '',
  ].filter(Boolean);
  return found.length > 0 ? `! ${found.join(', ')}` : '';
}

function table(steps: StepReport[], overlay: boolean): string[] {
  const rows = steps.map((step, i) => [
    RESULT[step.result],
    `${i + 1}. ${step.name}`,
    verdict(step.expect.outcome, step.expect.payer),
    verdict(step.outcome, step.payer),
    overlay ? `${METHOD[step.method]}, overlay` : METHOD[step.method],
    markers(step),
  ]);
  const header = ['', 'step', 'expected', 'verdict', 'method', ''];
  const widths = header.map((title, column) =>
    Math.max(title.length, ...rows.map((row) => String(row[column]).length)),
  );
  return [header, ...rows].map((row) =>
    row
      .map((cell, column) => cell.padEnd(widths[column] as number))
      .join('  ')
      .trimEnd(),
  );
}

function details(
  step: StepReport,
  index: number,
  shared: Set<string>,
  block: CheckReport['block'],
): string[] {
  const baseFee = block.baseFee;
  const { forms, gas, quota } = step;
  const lines = [`${index + 1}. ${step.name}  (line ${step.line}, from ${step.from.name})`];
  const add = (text: string) => lines.push(`   ${text}`);
  for (const mismatch of step.mismatches) add(`mismatch: ${mismatch}`);
  add(`verdict: ${step.detail}`);
  // What a person must not miss, said right under the verdict instead of among the notes.
  const said = new Set<string>();
  for (const caveat of step.caveats) {
    if (caveat === gas.finding?.summary || caveat.startsWith('app-revert:')) {
      add(caveat);
      said.add(caveat);
    }
  }
  // The sponsor's own preview, next to the node's verdict and never in place of it.
  if (step.preview) add(step.preview.note);
  if (forms) {
    add(
      `${step.order === 'unaffected' ? '' : 'on its own: '}maxFeePerGas form ${forms.maxFee.outcome}; gasPrice form ${forms.gasPrice.outcome}; call alone ${forms.bodyOnly.outcome}` +
        (step.direct ? `; willPay asked directly: ${step.direct}` : ''),
    );
  }
  if (step.willPay) {
    const { context, returns } = step.willPay;
    add(
      `direct call to willPay, claiming a request of ${context.sender === step.from.address ? 'its own' : context.sender} with gas ${count(context.gasLimit)}; returns ${returns ?? 'unknown'} (simulated, never visible on chain)`,
    );
  }
  if (step.feeFormsDisagree) {
    add('The node answers differently depending on how the fee is written in the request.');
    // Said only where it holds: a base fee, zero tip request that can be included at all.
    const usual = gas.maxPriorityFeePerGas === 0n && gas.maxFeePerGas === baseFee;
    if (usual && step.alone.outcome === forms?.gasPrice.outcome) {
      add('For a send at the base fee with no tip the gasPrice form has matched the chain.');
    }
  }
  const estimate = gas.estimate === null ? '' : ` (node estimate ${count(gas.estimate)})`;
  add(
    `gas ${count(gas.limit)}${estimate}; maxFeePerGas ${gwei(gas.maxFeePerGas)}, tip ${gwei(gas.maxPriorityFeePerGas)}; ${step.willPay ? 'the claim would reserve' : 'reserves at most'} ${formatAmount(gas.reservation)}`,
  );
  // The organizers' starter kit signs the node's gas price, not the base fee: say what that changes.
  const { gasPrice } = block;
  if (
    quota !== null &&
    gasPrice !== null &&
    !step.willPay &&
    gas.maxFeePerGas !== gasPrice &&
    (step.outcome === 'success' ||
      step.outcome === 'app-revert' ||
      step.outcome === 'call-out-of-gas')
  ) {
    add(
      `fee: maxFeePerGas ${gwei(gas.maxFeePerGas)} is not the node's gas price of ${gwei(gasPrice)}, which the starter kit signs. A policy that reserves gas x maxFeePerGas sets aside ${formatAmount(gas.reservation)} here and ${formatAmount(gas.limit * gasPrice)} at ${gwei(gasPrice)}.`,
    );
  }
  if (quota === 'unreadable') add('quota: unreadable');
  else if (quota) {
    add(
      quota.change === 0n
        ? `quota ${formatAmount(quota.before)}, unchanged`
        : `quota ${formatAmount(quota.before)} to ${formatAmount(quota.after)} (${signed(quota.change)})`,
    );
  }
  if (step.watched) {
    const text = step.watched.map(({ name, change }) =>
      change === null
        ? `${name} unreadable`
        : change === 0n
          ? `${name} unmoved`
          : change === step.expect.moves?.[name]
            ? `${name} moved by ${signed(change)}, as the file expects`
            : `${name} MOVED by ${signed(change)}`,
    );
    add(`watched: ${text.join(', ') || 'none to hold on this step'}`);
  }
  const open = step.admission.filter((c) => c.status !== 'pass' && !shared.has(c.detail));
  if (open.length === 0) add('admission: no rule fails');
  for (const c of open) {
    add(`admission ${c.status === 'fail' ? 'FAILS' : 'unknown'} (${c.name}): ${c.detail}`);
  }
  for (const caveat of step.caveats) if (!said.has(caveat)) add(`note: ${caveat}`);
  return lines;
}

/** The words the report cannot do without. */
const WORDS = [
  '  - vault: what the sponsor has locked in the SponsorRegistry to pay fees with.',
  '  - fee forms: the same request put to the node with gasPrice, or with maxFeePerGas.',
  '  - call alone: the same call without a sponsor.',
  '  - app-revert: the sponsor approves and the call reverts. The transaction is included, the sponsor is charged and the quota is used.',
  '  - call-out-of-gas: the sponsor approves and the call runs out of gas at the limit. Included with status 0, the sponsor is charged and the quota is used.',
  '  - intrinsic cost: what a transaction costs before anything in it runs: 21,000 plus its data.',
  '  - asked again: the same request put to the node at another gas limit, to see whether the limit changes the answer.',
];

const PREVIEW_WORD =
  "  - the sponsor's own preview: a read-only function of the sponsor that says what it would decide. It is read next to the node's answer, never in place of it.";

/** What is unknown in the same way for every step is said once. */
function sharedUnknowns(steps: StepReport[]): Set<string> {
  const unknown = (step: StepReport) =>
    step.admission.filter((c) => c.status === 'unknown').map((c) => c.detail);
  // A direct call to willPay is an ordinary transaction, judged by other rules: it has no say in
  // what every sponsored step has in common.
  const sponsored = steps.filter((step) => step.forms !== null);
  const [first, ...rest] = (sponsored.length > 0 ? sponsored : steps).map(unknown);
  return new Set(first?.filter((detail) => rest.every((other) => other.includes(detail))));
}

/** What was built in place of a deployed sponsor, and what could not be. */
function overlayLines(overlay: OverlayReport, color: boolean): string[] {
  const copied = overlay.variables.map((v) => `${v.name} ${v.set} of ${v.read}`).join(', ');
  return [
    bold(`OVERLAY, ${overlay.contract} is not deployed: ${OVERLAY_LABEL}.`, color),
    `borrowed ${overlay.borrowed}; constructor and ${overlay.setupCalls.length} setup calls run as ${overlay.owner}`,
    ...overlay.setupCalls.map((call) => `  ${call}`),
    ...overlay.preset.map((write) => `  RAW STORAGE PRESET, not made by any function: ${write}`),
    `slots holding a value, of those read: ${copied || 'the contract declares no storage'}`,
    ...(overlay.notCopied.length === 0
      ? ['not copied: nothing the layout names is known to be missing']
      : overlay.notCopied.map((what) => `NOT COPIED ${what}`)),
    'Mapping entries are found only for keys that appear in the setup and the scenario.',
    overlay.passesDepositProbes
      ? 'ERC-165: the registry probes for a deposit pass.'
      : 'WARNING ERC-165: the probes the specification requires before a deposit would fail.',
    ...overlay.warnings.map((warning) => `WARNING ${warning}`),
  ];
}

export function renderCheck(report: CheckReport, color: boolean): string {
  const total = report.steps.length;
  const shared = sharedUnknowns(report.steps);
  const lines = [
    bold(report.name, color),
    `${report.source}: sponsor ${report.overlay ? `none deployed, ${report.overlay.contract} overlaid` : report.sponsor}`,
    `block ${report.block.number}, base fee ${gwei(report.block.baseFee)}. Simulation only: nothing is sent.`,
    ...(report.sponsorState.paused === true
      ? ['The sponsor says it is paused (paused() returns true): it refuses every request.']
      : []),
    '',
    ...(report.overlay ? [...overlayLines(report.overlay, color), ''] : []),
    ...table(report.steps, report.overlay !== null),
    '',
    bold(
      `${report.passed} of ${total} as expected, ${report.failed} failed, ${report.undetermined} undetermined.`,
      color,
    ),
    '',
    ...report.steps.flatMap((step, i) => [...details(step, i, shared, report.block), '']),
    'Applies to every step',
    ...[...report.caveats, ...shared].map((caveat) => `  - ${caveat}`),
    '',
    ...(report.steps.some((step) => step.forms)
      ? [
          'Words used here',
          ...WORDS,
          ...(report.steps.some((step) => step.preview) ? [PREVIEW_WORD] : []),
          '',
        ]
      : []),
    `Endpoint ${report.selfTest.host} passed ${report.selfTest.checks.length} self-test checks.`,
  ];
  return `${lines.join('\n')}\n`;
}

/** The proxy slot holds a 32 byte word; what it names is an address. */
function implementationOf(word: string): string {
  if (!/^0x0{24}[0-9a-fA-F]{40}$/.test(word)) return word;
  return /^0x0+$/.test(word) ? 'none: not an EIP-1967 proxy' : `0x${word.slice(-40)}`;
}

export function renderSnapshot(snapshot: Snapshot): string {
  const { block, sponsor } = snapshot;
  const { vault } = sponsor;
  const lines = [
    snapshot.name,
    `${snapshot.source}: block ${block.number}, base fee ${gwei(block.baseFee)}`,
    `sponsor ${sponsor.address}`,
    `  vault (locked in the registry to pay fees) ${formatAmount(vault.locked)}, max gas price ${vault.maxGasPrice === null ? 'unknown' : gwei(vault.maxGasPrice)}, pending withdrawal ${formatAmount(vault.pendingWithdrawal.amount)}`,
    `  code hash ${sponsor.codeHash}`,
    `  implementation ${implementationOf(sponsor.implementation)}`,
  ];
  for (const [name, account] of Object.entries(snapshot.accounts)) {
    const quota =
      account.quota === null
        ? ''
        : `, quota ${account.quota === 'unreadable' ? 'unreadable' : formatAmount(account.quota)}`;
    const exists = account.exists === null ? 'unknown' : account.exists ? 'yes' : 'no';
    lines.push(
      `${name} ${account.address}`,
      `  exists ${exists}, balance ${formatAmount(account.balance)}, nonce ${account.nonce}${quota}`,
    );
  }
  return `${lines.join('\n')}\n`;
}
