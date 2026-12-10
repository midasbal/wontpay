/** A ledger in words, for `guard status`: every account, every open entry and how old it is. */
import { formatAmount } from '../explain.ts';
import { type GuardEntry, type GuardLedgerState, IN_FLIGHT } from './types.ts';
import { NOT_SEEN } from './wording.ts';

const short = (hash: string | null) =>
  hash === null ? 'not signed' : `${hash.slice(0, 6)}...${hash.slice(-4)}`;

function age(entry: GuardEntry, nowMs: number): string {
  const seconds = Math.max(0, Math.round((nowMs - Date.parse(entry.createdAt)) / 1000));
  return seconds < 120 ? `${seconds} s` : `${Math.round(seconds / 60)} min`;
}

export function guardStatus(state: GuardLedgerState, nowMs: number): string[] {
  const open = state.entries.filter((entry) => IN_FLIGHT.has(entry.state));
  const lines = [
    `Guard ledger for sponsor ${state.sponsor} on chain ${state.chainId}, created ${state.createdAt}.`,
    state.quota
      ? `Quota read with ${state.quota.view}.`
      : 'No quota view is known: the guard cannot subtract reservations.',
    `In flight: ${open.length}, assuming the worst order. ${state.entries.length} entries in all.`,
  ];
  for (const [address, account] of Object.entries(state.accounts)) {
    lines.push(
      account.seen
        ? `Account ${address}: last seen at block ${account.seen.block}, latest nonce ${account.seen.latest}, pending ${account.seen.pending}.`
        : `Account ${address}: never read.`,
    );
  }
  for (const entry of state.entries) {
    const bound = formatAmount(BigInt(entry.bound));
    lines.push(
      `${entry.id} ${entry.state}${IN_FLIGHT.has(entry.state) ? ' (in flight)' : ''}: ${short(entry.hash)} from ${entry.from} nonce ${entry.nonce}, ${entry.gas} gas, may reserve up to ${bound}, age ${age(entry, nowMs)}.`,
    );
    if (entry.included) {
      lines.push(
        `  included in block ${entry.included.block}, status ${entry.included.status}, gas used ${entry.included.gasUsed}.`,
      );
    }
    for (const event of entry.events.slice(-3)) lines.push(`  ${event.at}: ${event.note}`);
  }
  lines.push(NOT_SEEN);
  return lines;
}
