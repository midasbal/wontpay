/** The JSON lines of a run, one object each, and the common fields every line carries. */
import type { MonitorReport } from './monitor.ts';
import type { WindowReport } from './window.ts';

const replacer = (_: string, value: unknown) =>
  typeof value === 'bigint' ? value.toString() : value;

export function jsonLines(report: MonitorReport): string[] {
  const common = {
    schema: 1,
    block: report.block.toString(),
    sponsor: report.sponsor,
    host: report.host,
  };
  const lines: string[] = [];
  for (const check of report.checks) {
    // The check's requests are on its first line, so that the lines add up to the run's.
    for (const [i, record] of check.records.entries()) {
      lines.push(
        JSON.stringify(
          {
            ...common,
            check: check.check,
            ...record,
            ...(i === 0 ? { requests: check.requests } : {}),
          },
          replacer,
        ),
      );
    }
  }
  lines.push(
    JSON.stringify(
      {
        ...common,
        check: 'summary',
        exit: report.exit,
        alerts: report.alerts,
        unknown: report.unknown,
        requests: report.requests,
        planned: report.planned,
        plannedAtMost: report.plannedAtMost,
      },
      replacer,
    ),
  );
  return lines;
}

/** One line per window and a last line with the totals. */
export function windowLines(report: WindowReport): string[] {
  const common = { schema: 1, check: 'window', sponsor: report.sponsor, host: report.host };
  const lines = report.windows.map((w) =>
    JSON.stringify(
      {
        ...common,
        start: w.start,
        end: w.end,
        lockedStart: w.lockedStart,
        lockedEnd: w.lockedEnd,
        fall: w.lockedStart - w.lockedEnd,
        registryEvents: w.events.map((e) => ({ block: e.block, topic0: e.topic0 })),
        sponsorEvents: w.sponsor,
      },
      replacer,
    ),
  );
  const first = report.windows[0];
  const last = report.windows[report.windows.length - 1];
  lines.push(
    JSON.stringify(
      {
        ...common,
        check: 'summary',
        from: report.from,
        to: report.to,
        windows: report.windows.length,
        fall: first && last ? first.lockedStart - last.lockedEnd : 0n,
        otherSenders: report.otherSenders,
        requests: report.requests,
      },
      replacer,
    ),
  );
  return lines;
}
