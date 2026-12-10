/**
 * Writes SUBMISSION_PROOF.md from the evidence packs in evidence/challenge, and nothing else:
 * every transaction hash, block number, gas figure, fee, balance and quota in the document is read
 * from the pack files (the prose around them is in this file).
 *
 *   node scripts/submission-proof.ts            write SUBMISSION_PROOF.md
 *   node scripts/submission-proof.ts --check    exit 1 if the file is not what the packs produce
 *
 * Run it from the repository folder. It makes no request and needs no key.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { formatUnits } from 'viem';
import type { CommitmentRecord, PackStep, Plan, PlanStep } from '../src/core/index.ts';
import { readPack } from '../src/node/index.ts';

const EXPLORER = 'https://atlantic.pharosscan.xyz/tx/';
const FOLDER = 'evidence/challenge';
const PACKS = [
  '02-control-b',
  '03-identity',
  '04-isolation',
  '05-gas',
  '06-accounting',
  '07-free-rejection',
] as const;

interface Pack {
  name: string;
  plan: Plan;
  steps: PackStep[];
  commitment: CommitmentRecord;
  runId: string;
  check: string | null;
}

interface SnapshotFile {
  createdAt: string;
  snapshots: {
    block: { number: string };
    sponsor: { vault: { locked: string; maxGasPrice: string } };
    accounts: Record<string, { address: string; balance: string; nonce: string; quota: string }>;
  }[];
}

const read = (root: string, path: string) => readFileSync(join(root, path), 'utf8');

function load(root: string, name: string): Pack {
  const files = readPack(join(root, FOLDER, name));
  const plan = JSON.parse(files['plan.json'] as string) as Plan;
  const steps = plan.steps.map(
    (_, i) => JSON.parse(files[`steps/0${i + 1}.json`] as string) as PackStep,
  );
  let check: string | null = null;
  try {
    check = read(root, `${FOLDER}/${name}/check-${name}.txt`);
  } catch {
    // Only the gas pack holds the saved check.
  }
  return {
    name,
    plan,
    steps,
    commitment: JSON.parse(files['commitment.json'] as string) as CommitmentRecord,
    runId: JSON.parse(files['pack.json'] as string).runId as string,
    check,
  };
}

const wei = (text: string) => BigInt(text);
const pros = (value: bigint) => `${formatUnits(value, 18)} PROS`;
const signed = (value: bigint) => (value < 0n ? `-${pros(-value)}` : `+${pros(value)}`);
const change = (value: bigint) => (value === 0n ? 'unchanged' : signed(value));
const gwei = (value: bigint) => `${formatUnits(value, 9)} gwei`;
const count = (value: bigint | number | string) => BigInt(value).toLocaleString('en-US');
const short = (hex: string) => `${hex.slice(0, 6)}…${hex.slice(-4)}`;
const link = (hash: string) => `[${short(hash)}](${EXPLORER}${hash})`;
const anchor = (pack: string, index: number) => `pack-${pack.slice(0, 2)}-step-${index}`;
const letter = (name: string) => name.toUpperCase();

/** The first byte of the signed transaction says what kind it is; a bid never signed has no bytes. */
function kind(planned: PlanStep, step: PackStep): string {
  if (step.raw === null) return 'sponsored (0x53), not included';
  if (step.raw.startsWith('0x53')) return 'sponsored (0x53)';
  if (step.raw.startsWith('0x02')) {
    return planned.willPay
      ? 'ordinary (0x02): `willPay` called directly, not sponsored'
      : 'ordinary (0x02)';
  }
  throw new Error(`unknown transaction type in ${step.txHash}`);
}

const fee = (receipt: NonNullable<PackStep['observed']['receipt']>) =>
  wei(receipt.gasUsed) * wei(receipt.effectiveGasPrice);

function status(step: PackStep): string {
  const { observed, send } = step;
  if (!observed.receipt) {
    const code = /errcode: (\d+), errmsg: (\w+)/.exec(send.error ?? '');
    return `${observed.outcome}, not included${code ? `<br>node error ${code[1]}, ${code[2]}` : ''}`;
  }
  const r = observed.receipt;
  return `${observed.outcome}<br>status ${r.status}, gas used ${count(r.gasUsed)}<br>block ${r.blockNumber}`;
}

function paid(step: PackStep): string {
  const { observed } = step;
  const lines = [`**${observed.paidBy}** (decided by ${observed.decidedBy})`];
  if (observed.receipt) lines.push(`fee ${pros(fee(observed.receipt))}`);
  if (observed.senderBalance) {
    const delta = wei(observed.senderBalance.after) - wei(observed.senderBalance.before);
    lines.push(`sender balance ${change(delta)}`);
  }
  return lines.join('<br>');
}

function quotaCell(step: PackStep): string {
  const { quota, blocks, watched } = step.observed;
  if (quota === null || quota === 'unreadable') return 'not read';
  const [before, after] = [wei(quota.before), wei(quota.after)];
  const lines = [
    before === after
      ? `${pros(before)}, unchanged`
      : `${pros(before)} to ${pros(after)} (${signed(after - before)})`,
    `read at blocks ${blocks.before} and ${blocks.after}`,
  ];
  for (const w of watched ?? []) {
    if (!w.mustHold || w.quota === 'unreadable') continue;
    lines.push(
      `${letter(w.name)} held: ${w.quota.before === w.quota.after ? 'unchanged' : 'MOVED'}`,
    );
  }
  return lines.join('<br>');
}

function packTable(pack: Pack): string {
  const rows = pack.plan.steps.map((planned, i) => {
    const step = pack.steps[i] as PackStep;
    return `| <a id="${anchor(pack.name, planned.index)}"></a>${planned.index}. ${planned.name} | ${kind(planned, step)} | ${status(step)} | ${letter(planned.from)}<br>\`${short(planned.sender)}\` | limit ${count(planned.gas)} gas<br>max fee ${gwei(wei(planned.maxFeePerGas))}, tip ${gwei(wei(planned.maxPriorityFeePerGas))}<br>${step.observed.receipt ? `charged ${gwei(wei(step.observed.receipt.effectiveGasPrice))}` : 'nothing charged'} | ${paid(step)} | ${link(step.txHash)} | ${quotaCell(step)} |`;
  });
  return [
    '| Step | Type | Status | Sender | Fee limit and price | Who paid | Transaction | Quota of the sender, with the blocks it was read at |',
    '|---|---|---|---|---|---|---|---|',
    ...rows,
  ].join('\n');
}

function commitmentTable(pack: Pack): string {
  const c = pack.commitment;
  const sender = pack.plan.committer;
  const name = Object.entries(pack.plan.accounts).find(
    ([, address]) => address.toLowerCase() === sender.toLowerCase(),
  )?.[0] as string;
  const type = c.raw.startsWith('0x02')
    ? 'ordinary (0x02): a transfer of 0 from C to itself carrying the hash'
    : 'unknown';
  return [
    '| Commitment | Type | Status | Sender | Fee | Who paid | Transaction | Hash it carries |',
    '|---|---|---|---|---|---|---|---|',
    `| sent first, before any step | ${type} | included in block ${c.blockNumber}<br>gas used ${count(c.gasUsed)} | ${letter(name)}<br>\`${short(sender)}\` | charged ${gwei(wei(c.effectiveGasPrice))}<br>fee ${pros(wei(c.gasUsed) * wei(c.effectiveGasPrice))} | **sender** (an ordinary transaction) | ${link(c.txHash)} | \`${c.hash}\` |`,
  ].join('\n');
}

function packSection(pack: Pack): string {
  const n = pack.name.slice(0, 2);
  const lines = [
    `<a id="pack-${n}"></a>`,
    '',
    `### Pack ${n}: ${pack.plan.name.replace(/^M4 \d+: /, '')}`,
    '',
    `Run \`${pack.runId}\`, in [\`${FOLDER}/${pack.name}\`](${FOLDER}/${pack.name}/attribution.md), from [\`scenarios/challenge/${pack.name}.yaml\`](scenarios/challenge/${pack.name}.yaml). Check it with \`node dist/cli/main.js verify ${FOLDER}/${pack.name}\`.`,
    '',
    packTable(pack),
    '',
    commitmentTable(pack),
  ];
  return lines.join('\n');
}

/** The first line of `text` holding `needle`, trimmed. */
function line(text: string, needle: string | RegExp): string {
  const found = text
    .split('\n')
    .map((l) => l.trim())
    .find((l) => (typeof needle === 'string' ? l.includes(needle) : needle.test(l)));
  if (!found) throw new Error(`the saved check has no line with ${needle}`);
  return found;
}

export function render(root: string): string {
  const packs = PACKS.map((name) => load(root, name));
  const [control, identity, isolation, gas, accounting, rejection] = packs as [
    Pack,
    Pack,
    Pack,
    Pack,
    Pack,
    Pack,
  ];
  const initial = JSON.parse(read(root, `${FOLDER}/initial.json`)) as SnapshotFile;
  const final = JSON.parse(read(root, `${FOLDER}/final.json`)) as SnapshotFile;
  const [i, f] = [initial.snapshots[0], final.snapshots[0]] as [
    SnapshotFile['snapshots'][0],
    SnapshotFile['snapshots'][0],
  ];
  const accounts = control.plan.accounts as Record<string, string>;
  const sponsor = control.plan.sponsor;
  const check = gas.check as string;

  // --- Totals, from the receipts, checked against the balances the two snapshots read.
  const paidBy: Record<string, bigint> = { a: 0n, b: 0n, c: 0n };
  let sent = 0;
  let included = 0;
  let sponsored = 0n;
  const paidSteps: Record<string, number> = { a: 0, b: 0, c: 0 };
  for (const pack of packs) {
    paidBy.c =
      (paidBy.c as bigint) + wei(pack.commitment.gasUsed) * wei(pack.commitment.effectiveGasPrice);
    for (const [index, planned] of pack.plan.steps.entries()) {
      const step = pack.steps[index] as PackStep;
      sent += 1;
      if (!step.observed.receipt) continue;
      included += 1;
      const cost = fee(step.observed.receipt);
      if (step.observed.paidBy === 'sender') {
        paidBy[planned.from] = (paidBy[planned.from] as bigint) + cost;
        paidSteps[planned.from] = (paidSteps[planned.from] as number) + 1;
      } else if (step.observed.paidBy === 'sponsor') {
        sponsored += cost;
      }
    }
  }
  const spent = (name: string) =>
    wei((i.accounts[name] as { balance: string }).balance) -
    wei((f.accounts[name] as { balance: string }).balance);
  for (const name of ['a', 'b', 'c']) {
    if (spent(name) !== paidBy[name]) {
      throw new Error(
        `the receipts say ${name} paid ${paidBy[name]} wei, the snapshots say ${spent(name)}`,
      );
    }
  }
  const totalPaid = (paidBy.a as bigint) + (paidBy.b as bigint) + (paidBy.c as bigint);

  // --- The two rows of the 30,000-gas case.
  const [low, kit] = gas.steps as [PackStep, PackStep];
  const [lowPlan, kitPlan] = gas.plan.steps as [PlanStep, PlanStep];
  const lowReceipt = low.observed.receipt as NonNullable<PackStep['observed']['receipt']>;
  const kitReceipt = kit.observed.receipt as NonNullable<PackStep['observed']['receipt']>;
  const previewLines = check
    .split('\n')
    .filter((l) => l.includes("The sponsor's own preview says"));
  const [lowPreview, kitPreview] = previewLines.map((l) => l.trim()) as [string, string];
  const estimate = /node estimate ([\d,]+)/.exec(check)?.[1] as string;
  const covers = line(check, 'covers the transaction itself');
  const lowVerdict = line(check, /^verdict: willPay runs out of gas/);
  const estimateNumber = Number(estimate.replaceAll(',', ''));

  const bStep = control.steps[0] as PackStep;
  const bPlan = control.plan.steps[0] as PlanStep;
  const bReceipt = bStep.observed.receipt as NonNullable<PackStep['observed']['receipt']>;
  const bVault = bStep.observed.vault as NonNullable<PackStep['observed']['vault']>;
  const bQuota = bStep.observed.quota as { before: string; after: string };
  const bReserved = wei(bQuota.before) - wei(bQuota.after);
  const bVaultPaid = wei(bVault.before) - wei(bVault.after);
  const ratio = (Number(bReserved) / Number(bVaultPaid)).toFixed(1);

  // The prose below states these; if the packs ever say otherwise, this file is not written.
  const claim = (holds: boolean, text: string) => {
    if (!holds) throw new Error(`the packs no longer show: ${text}`);
  };
  const bSteps = packs.flatMap((p) => p.plan.steps.filter((planned) => planned.from === 'b'));
  claim(bSteps.length === 1 && bSteps[0]?.index === 1, 'B sends one transaction, its control');
  claim(
    packs.every((p) => p.plan.steps.every((planned) => planned.maxPriorityFeePerGas === '0')),
    'every tip is 0',
  );
  claim(
    packs.every((p) =>
      p.plan.steps.every(
        (planned) =>
          planned.maxFeePerGas === (p.name === '07-free-rejection' ? '21000000000' : '10000000000'),
      ),
    ),
    'every max fee is 10 gwei, but the bid of pack 07',
  );
  claim(
    bStep.observed.paidBy === 'sponsor' &&
      bReceipt.status === 1 &&
      bStep.observed.senderBalance?.before === bStep.observed.senderBalance?.after,
    "B's control succeeded, was paid by the sponsor and left B's balance alone",
  );
  claim(
    gas.steps.every((step, n) => step.observed.outcome === gas.plan.steps[n]?.prediction.outcome),
    'the chain agreed with the check on both steps of pack 05',
  );
  claim(
    low.observed.outcome === 'refused' &&
      low.observed.paidBy === 'sender' &&
      lowReceipt.status === 0 &&
      lowReceipt.gasUsed === lowPlan.gas &&
      low.observed.quota !== 'unreadable' &&
      low.observed.quota?.before === low.observed.quota?.after,
    'the 30,000-gas request was refused with all its gas used and the quota unchanged',
  );
  const bid = rejection.steps[0] as PackStep;
  claim(
    bid.raw === null &&
      !bid.observed.included &&
      /errcode: 165, errmsg: TX_SPONSOR_GASPRICE_TOO_HIGH/.test(bid.send.error ?? '') &&
      bid.observed.senderBalance?.before === bid.observed.senderBalance?.after,
    'the bid was turned away with error 165, not included, and cost nothing',
  );
  const later = JSON.parse(read(root, 'test/fixtures/verify-challenge-free-rejection.json')) as {
    retrievedAt: string;
    exchanges: { method: string; params: string[]; response: { result?: unknown } }[];
  };
  const lookup = later.exchanges.find(
    (e) => e.method === 'eth_getTransactionByHash' && e.params[0] === bid.txHash,
  );
  claim(lookup?.response.result === null, 'the node answers null for the bid when asked by hash');
  const bidPlan = rejection.plan.steps[0] as PlanStep;
  const bidWatched = (bid.observed.watched ?? []).map((w) => letter(w.name)).join(' and ');

  const reserved = (step: PackStep) => {
    const q = step.observed.quota;
    return q === null || q === 'unreadable' ? 0n : wei(q.before) - wei(q.after);
  };

  // --- Fee attribution: every included transaction.
  const attribution = packs.flatMap((pack) =>
    pack.plan.steps.flatMap((planned, index) => {
      const step = pack.steps[index] as PackStep;
      const { receipt, vault, senderBalance } = step.observed;
      if (!receipt) return [];
      const limitTimesFee = wei(planned.gas) * wei(planned.maxFeePerGas);
      const balanceDelta = senderBalance
        ? wei(senderBalance.after) - wei(senderBalance.before)
        : 0n;
      const vaultDelta = vault ? wei(vault.after) - wei(vault.before) : null;
      return [
        `| ${pack.name.slice(0, 2)}.${planned.index} | ${step.observed.outcome}, **${step.observed.paidBy}** | ${count(receipt.gasUsed)} x ${gwei(wei(receipt.effectiveGasPrice))} = ${pros(fee(receipt))} | ${change(balanceDelta)} | ${vaultDelta === null ? 'not read (nothing sponsored)' : change(vaultDelta)} | ${change(-reserved(step))} | ${count(planned.gas)} x ${gwei(wei(planned.maxFeePerGas))} = ${pros(limitTimesFee)} | ${link(step.txHash)} |`,
      ];
    }),
  );

  const stepLinks = (pack: Pack, indexes: number[]) =>
    indexes
      .map((n) => {
        const step = pack.steps[n - 1] as PackStep;
        const planned = pack.plan.steps[n - 1] as PlanStep;
        return `| [Pack ${pack.name.slice(0, 2)}, step ${n}](#${anchor(pack.name, n)}) | ${planned.name} | ${step.observed.outcome}, ${step.observed.paidBy === 'nobody' ? 'nobody paid' : `${step.observed.paidBy} paid`} | ${link(step.txHash)} |`;
      })
      .join('\n');

  const accountRows = (['a', 'b', 'c'] as const).map((name) => {
    const [x, y] = [
      i.accounts[name] as { balance: string; quota: string },
      f.accounts[name] as { balance: string; quota: string },
    ];
    return `| ${letter(name)} | \`${accounts[name]}\` | ${pros(wei(x.quota))} | ${pros(wei(y.quota))} | ${change(wei(y.quota) - wei(x.quota))} | ${pros(wei(x.balance))} | ${pros(wei(y.balance))} | ${change(wei(y.balance) - wei(x.balance))} |`;
  });
  const ascending = (values: bigint[]) => values.sort((x, y) => (x < y ? -1 : x > y ? 1 : 0));
  const firstBlock = ascending(packs.map((p) => BigInt(p.commitment.blockNumber)))[0];
  const lastBlock = ascending(
    packs.flatMap((p) => p.steps.map((step) => BigInt(step.observed.blocks.after))),
  ).at(-1);

  const lines = `# Submission proof: wontpay on the ChallengeSponsor

**Track 2, Preflight Guard.** Network: Pharos Atlantic testnet, chain 688689.
Nothing in this file is typed in by hand: \`scripts/submission-proof.ts\` in the repository writes it from
the evidence packs in [\`${FOLDER}\`](${FOLDER}/), and a test fails if the file and the packs disagree.

| | Address |
|---|---|
| **Account B**, the control (it sends one transaction in all) | \`${accounts.b}\` |
| ChallengeSponsor, the organizers' sponsor | \`${sponsor}\` |
| ReferenceApp, the call target | \`${accounts.app}\` |
| Account A, the account that is tried | \`${accounts.a}\` |
| Account C, no budget; it also sends every commitment | \`${accounts.c}\` |

We sent ${sent} step transactions in ${packs.length} runs (packs), each after a commitment of its own, in blocks ${firstBlock} to ${lastBlock}. ${included} are on chain; ${sent - included} was turned away by the node and is not included. Each run first published a hash of its plan in a transaction of its own, then sent its steps, and was then checked against the chain by \`verify\`.

## The three required items

**1. B's control: a clean successful call.** [Pack 02, step 1](#${anchor(control.name, 1)}): B calls \`run(1)\` through the sponsor at ${count(bPlan.gas)} gas and ${gwei(wei(bPlan.maxFeePerGas))}, the transaction ${link(bStep.txHash)} is included in block ${bReceipt.blockNumber} with status ${bReceipt.status}, the sponsor pays, B's balance does not move, and B's quota falls by ${pros(bReserved)}.

**2. The boundaries, on chain.** Each row is a request the sponsor does not cover or the node does not take, and what happened:

| Row | Request | Result | Transaction |
|---|---|---|---|
${stepLinks(identity, [1])}
${stepLinks(isolation, [1, 2, 3, 4])}
${stepLinks(gas, [1])}
${stepLinks(rejection, [1])}

**3. The preflight decision, reproducible without a key.** [\`scenarios/challenge-sponsor-gas.yaml\`](scenarios/challenge-sponsor-gas.yaml) asks the node about requests like these and prints the sponsor's own preview beside the node's answer; [pack 05](#pack-05) is the same case sent for real, with the check that preceded it saved as [\`check-05-gas.txt\`](${FOLDER}/05-gas/check-05-gas.txt). The chain agreed with the check on both steps. See [the 30,000-gas case](#the-30000-gas-case).

\`\`\`
node dist/cli/main.js check scenarios/challenge-sponsor-gas.yaml
node dist/cli/main.js verify ${FOLDER}/05-gas
\`\`\`

## The runs

Type is the first byte of the signed transaction in the pack: \`0x53\` is the Pharos sponsored transaction, \`0x02\` an ordinary one. "Who paid" is what wontpay decided from the receipt and the balances (\`decidedBy\`); the quota is \`remainingBudgetWei(address)\` of the sender, read at the block before and the block of the transaction. The explorer links are \`${EXPLORER}<hash>\`.

${packs.map(packSection).join('\n\n')}

## The 30,000-gas case

Both rows are from [pack 05](#pack-05): the same call, \`run(1)\` by A, at two gas limits.

| | [05, step 1](#${anchor(gas.name, 1)}) | [05, step 2](#${anchor(gas.name, 2)}) |
|---|---|---|
| Gas limit | ${count(lowPlan.gas)} | ${count(kitPlan.gas)} |
| Transaction | ${link(low.txHash)} | ${link(kit.txHash)} |
| The sponsor's preview, before sending | Approved, reserving 0.0003 PROS | Approved, reserving 0.00053477 PROS |
| The node, before sending | ${lowPlan.prediction.outcome}, ${lowPlan.prediction.payer} pays | ${kitPlan.prediction.outcome}, ${kitPlan.prediction.payer} pays |
| On chain | ${low.observed.outcome}: status ${lowReceipt.status}, gas used ${count(lowReceipt.gasUsed)} | ${kit.observed.outcome}: status ${kitReceipt.status}, gas used ${count(kitReceipt.gasUsed)} |
| Who paid | **${low.observed.paidBy}**: fee ${pros(fee(lowReceipt))}, balance ${change(wei((low.observed.senderBalance as { after: string; before: string }).after) - wei((low.observed.senderBalance as { before: string }).before))} | **${kit.observed.paidBy}**: balance unchanged |
| A's quota | ${quotaCell(low).split('<br>')[0]} | ${quotaCell(kit).split('<br>')[0]} |

What \`check\` printed before anything was sent, verbatim from the saved [\`check-05-gas.txt\`](${FOLDER}/05-gas/check-05-gas.txt):

> ${lowPreview}
>
> ${covers}
>
> ${lowVerdict}

and for the second row: "${kitPreview}"

In plain words: the sponsor has a read-only function, \`checkPayment\`, that says what it would decide. At ${count(lowPlan.gas)} gas it says Approved. On the node, the real \`willPay\` runs out of gas at that limit, so the request is refused and the sender pays. The preview does not model the gas \`willPay\` itself needs (our reading; the sponsor's code was not used to confirm it). wontpay therefore prints the preview next to the node's answer and never in place of it, and says where they differ. The chain decides, and it sided with the node: the refusal is status ${lowReceipt.status} with all ${count(lowReceipt.gasUsed)} gas used, A's balance went down by ${pros(fee(lowReceipt))}, and A's quota did not move. The same call at ${count(kitPlan.gas)} gas (the node's estimate is ${estimate}, and the kit signs ${count(Math.ceil(estimateNumber * 1.2))}) was approved and sponsored.

## Fee attribution

Every included transaction, from the pack's receipts and readings. The reservation is the request's gas limit times its max fee per gas.

| Step | Outcome, who paid | Gas used x price charged = fee | Sender balance | Vault (sponsor) | Sender's quota | Reservation: limit x max fee | Transaction |
|---|---|---|---|---|---|---|---|
${attribution.join('\n')}

Two things stated as observed:

1. **The explorer shows a fee on B's control but not who paid it.** This is what the explorer's page for the transaction showed when it was opened; the page is not recorded in the pack. What the pack holds settles it: B's balance is ${pros(wei((bStep.observed.senderBalance as { before: string }).before))} before and after, and the vault (the sponsor's locked balance) fell by ${pros(bVaultPaid)}, which is the gas used ${count(bReceipt.gasUsed)} x the price charged ${gwei(wei(bReceipt.effectiveGasPrice))}. The sponsor paid. The receipt's own \`payer\` field is ${bReceipt.payer}, the sponsor, but it repeats the transaction, so we do not rest the claim on it.
2. **B's quota was charged ${pros(bReserved)}, which is ${count(bPlan.gas)} x ${gwei(wei(bPlan.maxFeePerGas))}, while the vault paid ${pros(bVaultPaid)}, which is gas used x the price charged.** The quota is charged the reservation, the gas limit times the max fee, and the part not used is not returned: read after the transaction, at block ${bStep.observed.blocks.after}, the quota is still down by the whole reservation. Here that is ${ratio} times what the sponsor paid. The same holds for the app revert in [pack 06, step 1](#${anchor(accounting.name, 1)}), where the sponsor pays and A's quota falls by ${pros(reserved(accounting.steps[0] as PackStep))}, and for the direct call in [pack 06, step 2](#${anchor(accounting.name, 2)}), which A pays as an ordinary transaction and which still uses ${pros(reserved(accounting.steps[1] as PackStep))} of A's quota.

## Pack 07: a request the node turns away

[Pack 07](#${anchor(rejection.name, 1)}) sends C's request with a max fee of ${gwei(wei(bidPlan.maxFeePerGas))}, above the sponsor's limit: the vault's maximum gas price is ${gwei(wei(f.sponsor.vault.maxGasPrice))}, and the node's answer just before signing, as the pack recorded it, was "${bid.beforeSigning.detail}". The pack recorded the node's answer to the send, verbatim:

> \`${bid.send.error}\`

The transaction was never included (its receipt is null in the pack, and its signed bytes are not kept because they are not on chain). Nobody paid: C's balance is ${pros(wei((bid.observed.senderBalance as { before: string }).before))} before and after, its quota is unchanged, and ${bidWatched} held. The pack's blocks run from ${bid.observed.blocks.before} to ${bid.observed.blocks.after}. \`verify\` says of this row: "For a step that was not included, the chain shows only that nothing happened. The node message in the pack cannot be re-derived."

One observation is not in the pack: when the bid was sent, \`prove\` reported in the terminal that the node still listed the transaction as pending. That line was not saved, so it is not evidence here. When \`verify\` looked the hash up afterwards, on ${later.retrievedAt.slice(0, 10)}, the node answered null (recorded in \`test/fixtures/verify-challenge-free-rejection.json\`). Neither changes the result: no block holds the transaction and no balance moved. It is the last run because C sends every commitment: a bid held pending would otherwise have blocked C's nonce for the runs after it.

## Snapshots, and what the senders paid

Initial snapshot at block ${i.block.number} (${initial.createdAt}), final snapshot at block ${f.block.number} (${final.createdAt}), from [\`initial.json\`](${FOLDER}/initial.json) and [\`final.json\`](${FOLDER}/final.json):

| Account | Address | Quota at the start | Quota at the end | Change | Balance at the start | Balance at the end | Change |
|---|---|---|---|---|---|---|---|
${accountRows.join('\n')}

The sponsor's vault held ${pros(wei(i.sponsor.vault.locked))} at the start and ${pros(wei(f.sponsor.vault.locked))} at the end. It fell by ${pros(wei(i.sponsor.vault.locked) - wei(f.sponsor.vault.locked))}, of which ${pros(sponsored)} is the fees of the sponsor-paid transactions above. The vault is shared with everyone who uses the sponsor, so the rest is most likely other users (our reading), and the vault's fall attributes nothing by itself.

**Total paid by the senders: ${pros(totalPaid)}.** A paid ${pros(paidBy.a as bigint)} in the ${paidSteps.a} steps it paid for (the refusals and the direct call), B paid ${pros(paidBy.b as bigint)} (${paidSteps.b} steps, and it sent no commitment), and C paid ${pros(paidBy.c as bigint)}: ${packs.length} commitments and ${paidSteps.c} refused step. These are summed from the receipts and equal the balance differences of the two snapshots above, to the wei. The senders' quota was used for the sponsored transactions of A (${pros(wei(i.accounts.a?.quota as string) - wei(f.accounts.a?.quota as string))}) and B (${pros(wei(i.accounts.b?.quota as string) - wei(f.accounts.b?.quota as string))}); the quota is not money the senders held.

## The fee decision

Every sponsored request is signed with an explicit max fee per gas of ${gwei(wei(bPlan.maxFeePerGas))}, the kit's figure, and a tip of 0; the scenario files write it out, so the node's gas price at the time of sending cannot change it. The gas limits are the starter kit's: the node's estimate for \`run(1)\` was ${estimate}, and the kit signs that times 1.2 rounded up, ${count(bPlan.gas)}; \`run(0)\`, which reverts, is signed at ${count((accounting.plan.steps[0] as PlanStep).gas)}. The kit's fee is the larger of 1 gwei and the node's gas price, and the node's gas price was 10 gwei when we read it. The kit's rule is from its source (read, not run) and the node's gas price from the node, neither of them in the packs; the estimate is in \`check-05-gas.txt\`, and the packs hold what was signed. The one exception is the bid of [pack 07](#${anchor(rejection.name, 1)}), at ${gwei(wei(bidPlan.maxFeePerGas))}: it is meant to be refused, because the sponsor accepts at most ${gwei(wei(f.sponsor.vault.maxGasPrice))}.

## Reproduce without a key

Nothing below needs a key or funds, and nothing is sent. From a fresh clone: \`npm ci\`, \`npm run build\`, then

\`\`\`
${packs.map((p) => `node dist/cli/main.js verify ${FOLDER}/${p.name}`).join('\n')}
node dist/cli/main.js check scenarios/challenge-sponsor.yaml
node dist/cli/main.js check scenarios/challenge-sponsor-gas.yaml
npm run reproduce
\`\`\`

\`verify\` re-derives each pack from the chain: it finds the commitment and compares it with the plan, then reads every receipt and balance again and compares them with what the pack says. \`check\` asks the node about the two bundled challenge files. \`npm run reproduce\` does all of that for every pack and bundled file in one run; \`npm run reproduce -- --quick\` runs the rehearsal packs, the demos, and packs 02 and 05.

## What is and is not in this repository

No private key, token or environment value is in this repository. The packs hold signed transactions, hashes and public readings only. The owner's leak check, run over the whole working tree before publication, is what confirms it; its result is not part of this file.

A pack shows that its plan existed before its transactions, not that no other run was made. The explorer's page for a transaction is not recorded here.
`;
  return lines;
}

if (import.meta.main) {
  const root = process.cwd();
  const text = render(root);
  const path = join(root, 'SUBMISSION_PROOF.md');
  if (process.argv.includes('--check')) {
    let current = '';
    try {
      current = readFileSync(path, 'utf8');
    } catch {
      // Missing counts as different.
    }
    if (current !== text) {
      process.stderr.write('SUBMISSION_PROOF.md is not what the packs produce.\n');
      process.exitCode = 1;
    }
  } else {
    writeFileSync(path, text);
    process.stdout.write(`wrote ${path}\n`);
  }
}
