/** `monitor` for people. The sentences come from the library, so the JSON lines say the same. */
import {
  type BaselineResult,
  formatAmount,
  MONITOR_EXIT,
  type MonitorReport,
  showPin,
  type WindowReport,
} from '../core/index.ts';
import { bold, count } from './format.ts';

const LABEL: Record<string, string> = {
  endpoint: 'Endpoint',
  settings: 'Settings',
  admission: 'Admission',
  vault: 'Vault',
  quota: 'Quota',
  forecast: 'Forecast',
};

const MEANING: Record<number, string> = {
  [MONITOR_EXIT.settingsChanged]: 'a pinned setting differs from the baseline',
  [MONITOR_EXIT.notAdmitted]: 'the node did not admit the probe request',
  [MONITOR_EXIT.vault]:
    'the vault is below the floor, has a withdrawal pending, or caps the price below the request',
  [MONITOR_EXIT.runway]: 'an account can send fewer requests than the minimum',
  [MONITOR_EXIT.forecast]: 'the fastest end of the forecast is within the warning time',
  [MONITOR_EXIT.cannotJudge]: 'something asked for could not be read',
};

export function renderMonitor(report: MonitorReport, color: boolean): string {
  const out: string[] = [];
  const width = Math.max(...Object.values(LABEL).map((l) => l.length)) + 2;
  out.push(`${bold('Sponsor', color)} ${report.sponsor}`);
  for (const check of report.checks) {
    const label = (LABEL[check.check] ?? check.check).padEnd(width);
    check.text.forEach((line, i) => {
      out.push(`${i === 0 ? bold(label, color) : ' '.repeat(width)}${line}`);
    });
  }
  out.push('');
  const planned =
    report.planned === report.requests
      ? ''
      : `, planned ${report.plannedAtMost ? 'up to ' : ''}${report.planned}`;
  out.push(`Requests ${report.requests}${planned}.`);
  out.push(
    report.exit === MONITOR_EXIT.ok
      ? 'Exit 0: every check that ran passed. A check marked "not run" did not run, and its line says why.'
      : `Exit ${report.exit}: ${MEANING[report.exit] ?? 'see above'}.`,
  );
  return `${out.join('\n')}\n`;
}

export function renderBaseline(result: BaselineResult, path: string, color: boolean): string {
  const { baseline } = result;
  const out = [
    `${bold('Baseline', color)} written to ${path}, read at block ${count(BigInt(baseline.block))} (${baseline.madeAt}).`,
    `Pinned (${Object.keys(baseline.pins).length}): a later run alerts when any of these differs.`,
  ];
  for (const [pin, value] of Object.entries(baseline.pins)) {
    out.push(`  ${pin.replace(/^view\./, '').padEnd(34)}${showPin(pin, value)}`);
  }
  out.push(
    `Getters read on every run: ${baseline.views.join(', ') || 'none'}.`,
    result.absent.length > 0
      ? `Did not answer, so not read: ${result.absent.join(', ')}.`
      : 'Every known getter answered.',
    baseline.quotaView
      ? `Quota view: ${baseline.quotaView.view}.`
      : 'Quota view: none recorded (give --account and a sponsor that has one, or --quota).',
    ...result.notes,
    `Written from ${result.requests} requests.`,
  );
  return `${out.join('\n')}\n`;
}

export function renderWindow(report: WindowReport, color: boolean): string {
  const first = report.windows[0];
  const last = report.windows[report.windows.length - 1];
  const out = [
    `${bold('Sponsor', color)} ${report.sponsor}, blocks ${count(report.from)} to ${count(report.to)}, ${report.windows.length} windows of up to ${count(report.windowBlocks)} blocks.`,
  ];
  if (first && last) {
    out.push(
      `Vault ${formatAmount(first.lockedStart)} at block ${count(first.start)}, ${formatAmount(last.lockedEnd)} at block ${count(last.end)}: ${first.lockedStart >= last.lockedEnd ? `fell ${formatAmount(first.lockedStart - last.lockedEnd)}` : `rose ${formatAmount(last.lockedEnd - first.lockedStart)}`}.`,
    );
  }
  out.push(
    '',
    'Blocks (after, up to)      Fall                    Registry events  Reservations (others, senders)',
  );
  for (const w of report.windows) {
    const fall = w.lockedStart - w.lockedEnd;
    const own = w.sponsor
      ? `${w.sponsor.reservations} (${w.sponsor.others}, ${w.sponsor.otherSenders})`
      : 'not read';
    out.push(
      `${`${count(w.start)} to ${count(w.end)}`.padEnd(27)}${(fall >= 0n ? formatAmount(fall) : `rose ${formatAmount(-fall)}`).padEnd(24)}${String(w.events.length).padEnd(17)}${own}`,
    );
  }
  out.push(
    '',
    `Requests ${report.requests}. Pinned reads only: no probe, so nothing here says what the node would admit now.`,
  );
  return `${out.join('\n')}\n`;
}
