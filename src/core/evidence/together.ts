/**
 * Steps of one run that were included in the same block.
 *
 * Their quota and balance are read at the block before and at the block itself, so those two
 * readings are shared by every step in it: what one step changed cannot be told from what the
 * others changed. The steps are then judged together. The combined change is compared with the
 * sum of what each step committed to. What each step's own receipt shows (outcome, payer, events)
 * is still compared one step at a time. The order of two transactions from one sender is fixed by
 * their nonces, and that is checked from the receipts' transaction positions.
 *
 * A pack without two steps in one block has no group, and is judged exactly as it always was.
 */
import type { Observation, Plan, PlanStep } from './types.ts';

export interface BlockMember {
  index: number;
  sender: string;
  nonce: string;
  /** Position in the block, from the receipt. */
  position: number;
}

export interface BlockGroup {
  block: string;
  /** In the order the block holds them. */
  members: BlockMember[];
  /** Quota of an account: the sum of the committed changes of the steps that name it, and what the block did. */
  quota: { account: string; predicted: bigint; onChain: bigint | null }[];
  /** Quota of a watched account that no step of the group takes part in. */
  watched: { name: string; account: string; predicted: bigint; onChain: bigint | null }[];
  /** A sender's balance: what the receipts of its steps in the block account for, and what happened. */
  balance: { account: string; expected: bigint; onChain: bigint; steps: number[] }[];
  /** Where the group does not add up, in wei. */
  differences: string[];
}

const low = (value: string) => value.toLowerCase();

/** "step 1", "steps 1 and 2", "steps 1, 2 and 3". */
export function stepsText(indices: readonly number[]): string {
  if (indices.length === 1) return `step ${indices[0]}`;
  const head = indices.slice(0, -1).join(', ');
  return `steps ${head} and ${indices[indices.length - 1]}`;
}

const delta = (pair: { before: string; after: string }) => BigInt(pair.after) - BigInt(pair.before);

/**
 * The groups of two or more steps included in one block, from what was observed of each step.
 * `observed` is by plan index; steps that were not included have no block and are never grouped.
 */
export function blockGroups(plan: Plan, observed: ReadonlyMap<number, Observation>): BlockGroup[] {
  const byBlock = new Map<string, BlockMember[]>();
  for (const step of plan.steps) {
    const seen = observed.get(step.index);
    if (!seen?.included || !seen.receipt) continue;
    const list = byBlock.get(seen.receipt.blockNumber) ?? [];
    list.push({
      index: step.index,
      sender: step.sender,
      nonce: step.nonce,
      position: seen.receipt.transactionIndex,
    });
    byBlock.set(seen.receipt.blockNumber, list);
  }
  const groups: BlockGroup[] = [];
  for (const [block, found] of byBlock) {
    if (found.length < 2) continue;
    const members = [...found].sort((a, b) => a.position - b.position);
    groups.push(judge(plan, block, members, observed));
  }
  return groups.sort((a, b) => (a.members[0]?.index ?? 0) - (b.members[0]?.index ?? 0));
}

function judge(
  plan: Plan,
  block: string,
  members: BlockMember[],
  observed: ReadonlyMap<number, Observation>,
): BlockGroup {
  const rows = members.map((member) => ({
    member,
    step: plan.steps[member.index - 1] as PlanStep,
    seen: observed.get(member.index) as Observation,
  }));
  const where = `${stepsText(members.map((m) => m.index).sort((a, b) => a - b))} (one block, ${block})`;
  const differences: string[] = [];
  const group: BlockGroup = { block, members, quota: [], watched: [], balance: [], differences };

  // The order of one sender's transactions is its nonce order. A pack that says otherwise is wrong.
  for (const sender of new Set(rows.map((r) => low(r.step.sender)))) {
    const own = rows.filter((r) => low(r.step.sender) === sender);
    for (let i = 1; i < own.length; i += 1) {
      const [a, b] = [own[i - 1], own[i]] as [(typeof own)[0], (typeof own)[0]];
      if (BigInt(b.member.nonce) <= BigInt(a.member.nonce)) {
        differences.push(
          `${where}: step ${a.member.index} (nonce ${a.member.nonce}) is in the block before step ${b.member.index} (nonce ${b.member.nonce}), and the nonces of one sender fix the order`,
        );
      }
    }
  }

  // Quota of the account each step claims, over the block.
  for (const account of new Set(rows.map((r) => low(r.step.willPay?.sender ?? r.step.sender)))) {
    const named = rows.filter((r) => low(r.step.willPay?.sender ?? r.step.sender) === account);
    const pairs = named.map((r) => r.seen.quota);
    if (pairs.some((q) => q === null || q === undefined)) continue;
    if (named.some((r) => r.step.prediction.quotaChange === null)) continue;
    const predicted = named.reduce(
      (sum, r) => sum + BigInt(r.step.prediction.quotaChange ?? 0),
      0n,
    );
    const first = pairs[0];
    const onChain = first && first !== 'unreadable' ? delta(first) : null;
    const name = named[0]?.step.willPay?.sender ?? named[0]?.step.sender ?? account;
    group.quota.push({ account: name, predicted, onChain });
    if (onChain === null) {
      differences.push(`${where}: quota of ${name} is unreadable`);
    } else if (onChain !== predicted) {
      differences.push(
        `${where}: quota change of ${name} over the block in wei: the committed changes of these steps add up to ${predicted}, on chain ${onChain}`,
      );
    }
  }

  // Watched accounts that no step takes part in must have moved by what the steps said, together.
  for (const name of plan.watch ?? []) {
    const entries = rows.map((r) => r.seen.watched?.find((w) => w.name === name));
    if (entries.some((w) => w === undefined || !w.mustHold)) continue;
    const predicted = rows.reduce((sum, r) => sum + BigInt(r.step.expect.moves?.[name] ?? 0), 0n);
    const first = entries[0];
    if (!first) continue;
    const onChain = first.quota === 'unreadable' ? null : delta(first.quota);
    group.watched.push({ name, account: first.account, predicted, onChain });
    differences.push(
      ...(onChain === predicted
        ? []
        : [
            `${where}: quota of watched account ${name} over the block in wei: the steps said ${predicted}, on chain ${onChain ?? 'unreadable'}`,
          ]),
    );
  }

  // What each sender's balance should have lost, from the receipts of its steps.
  for (const sender of new Set(rows.map((r) => low(r.step.sender)))) {
    const own = rows.filter((r) => low(r.step.sender) === sender);
    const pair = own[0]?.seen.senderBalance;
    if (!pair) continue;
    if (own.some((r) => r.seen.paidBy === 'undetermined' || !r.seen.receipt)) continue;
    let expected = 0n;
    for (const r of own) {
      const receipt = r.seen.receipt;
      if (!receipt) continue;
      if (r.seen.paidBy === 'sender') {
        expected -= BigInt(receipt.gasUsed) * BigInt(receipt.effectiveGasPrice);
      }
      if (r.seen.outcome === 'success' && low(r.step.to) !== sender) {
        expected -= BigInt(r.step.value);
      }
    }
    const onChain = delta(pair);
    const steps = own.map((r) => r.member.index).sort((a, b) => a - b);
    group.balance.push({ account: own[0]?.step.sender ?? sender, expected, onChain, steps });
    if (onChain !== expected) {
      differences.push(
        `${where}: balance change of ${own[0]?.step.sender} over the block in wei: the receipts of ${stepsText(steps)} account for ${expected}, on chain ${onChain}`,
      );
    }
  }
  return group;
}

/** The steps that share their block with another one. */
export const sharedSteps = (groups: readonly BlockGroup[]): Set<number> =>
  new Set(groups.flatMap((g) => g.members.map((m) => m.index)));

export const indicesOf = (group: BlockGroup): number[] =>
  group.members.map((m) => m.index).sort((a, b) => a - b);

/** What a reader is told about a group, in one place, for `prove`, `verify` and the write-up. */
export function groupSentences(group: BlockGroup): string[] {
  const text = stepsText(indicesOf(group));
  const order = group.members
    .map((m) => `step ${m.index} (nonce ${m.nonce}) is transaction ${m.position}`)
    .join(', ');
  return [
    `${text.charAt(0).toUpperCase()}${text.slice(1)} were included in one block: their quota and balance were checked together.`,
    `Block ${group.block}: ${order}. The order of two transactions from one sender is fixed by their nonces, and the receipts' transaction positions are checked against it.`,
    'The outcome and payer of each step still come from its own receipt and are checked one by one.',
  ];
}
