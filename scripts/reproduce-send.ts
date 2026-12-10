/**
 * Stage 2 of `reproduce`: the bundled FaucetSponsor files, proven with the reviewer's own account.
 * It stops before sending anything if the account, today's allowance or the spend cap would not
 * carry the whole run, and asks once, with the cost, before the first transaction.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { type Address, numberToHex } from 'viem';
import { type AccountState, readAccount } from '../src/core/admission/state.ts';
import {
  ATLANTIC,
  formatAmount,
  InputError,
  parseAmount,
  parseSuite,
  type Suite,
} from '../src/core/index.ts';
import { object, quantity } from '../src/core/rpc/parse.ts';
import { readQuota } from '../src/core/suite/quota.ts';
import type { Fee } from '../src/core/suite/types.ts';
import { createKeyFile, DEFAULT_KEY_NAME, envSigners, readText } from '../src/node/index.ts';
import type { Context, Options, Proof, Row } from './reproduce.ts';

export const COMMAND = 'node dist/cli/main.js';

export const FAUCETS: readonly string[] = ATLANTIC.faucets;

/** In the order sent: the one that needs most of the day's allowance is last. */
export const PROOFS: Proof[] = [
  {
    name: 'faucet-sponsor',
    file: 'scenarios/faucet-sponsor.yaml',
    recorded: 'evidence/rehearsal/faucet-sponsor',
    proves: 'sponsored, two refusals you pay, a missing account rejected',
  },
  {
    name: 'faucet-direct-calls',
    file: 'scenarios/faucet-direct-calls.yaml',
    recorded: 'evidence/rehearsal/faucet-direct-calls-watch',
    proves: "calling willPay yourself spends your allowance, not another's",
  },
  {
    name: 'faucet-quota-order',
    file: 'scenarios/faucet-quota-order.yaml',
    recorded: 'evidence/rehearsal/faucet-quota-order',
    proves: 'the same request twice: sponsored, then refused',
  },
];

const DEFAULT_CAP = '0.001 PROS';
/** An account needs this much gas, at the base fee, beyond what it is likely to pay. */
const HEADROOM_GAS = 200_000n;
/** Gas limit times price of one commitment, in units of the base fee. */
const COMMITMENT_WORST = 60_000n;

interface Planned {
  proof: Proof;
  suite: Suite;
  /** What our recorded run of this file charged its sender, at today's base fee. */
  likely: bigint | null;
  worst: bigint;
  allowance: bigint;
}

/** What a pack shows was sent and included, and what the committing account paid for it. */
export function sentBy(pack: string) {
  const read = (path: string) => JSON.parse(readFileSync(join(pack, path), 'utf8'));
  const commitment = read('commitment.json');
  let gas = BigInt(commitment.gasUsed);
  let paid = gas * BigInt(commitment.effectiveGasPrice);
  const steps = readdirSync(join(pack, 'steps'));
  let included = 1;
  for (const file of steps) {
    const { observed } = read(`steps/${file}`);
    if (observed.included) included += 1;
    if (observed.paidBy !== 'sender') continue;
    gas += BigInt(observed.receipt.gasUsed);
    paid += BigInt(observed.receipt.gasUsed) * BigInt(observed.receipt.effectiveGasPrice);
  }
  return { transactions: steps.length + 1, included, gas, paid };
}

function plan(proof: Proof, suite: Suite, baseFee: bigint): Planned {
  // The three proofs sign at the base fee or a written fee; a proof that asked for the node's gas
  // price would need a read this plan does not make.
  const price = (fee: Fee) => {
    if (fee === 'gasPrice')
      throw new InputError('A proof file may not use maxFeePerGas: gasPrice.');
    return fee === 'base' ? baseFee : fee;
  };
  const own = suite.steps.filter((step) => step.from === 'user');
  const sum = (values: bigint[]) => values.reduce((a, b) => a + b, 0n);
  return {
    proof,
    suite,
    likely: proof.recorded === null ? null : sentBy(proof.recorded).gas * baseFee,
    worst: sum([
      COMMITMENT_WORST * baseFee,
      ...own.map((step) => step.gas * price(step.maxFeePerGas)),
    ]),
    allowance: sum(
      own
        .filter((step) => step.expect.quota === 'reserved')
        .map(
          (step) =>
            (step.willPay?.gas ?? step.gas) *
            price(step.willPay?.maxFeePerGas ?? step.maxFeePerGas),
        ),
    ),
  };
}

const total = (planned: Planned[], of: (p: Planned) => bigint) =>
  planned.reduce((sum, p) => sum + of(p), 0n);

const columns = (rows: string[][]) => {
  const widths = (rows[0] as string[]).map((_, i) =>
    Math.max(...rows.map((r) => r[i]?.length ?? 0)),
  );
  return rows.map((r) =>
    r
      .map((cell, i) => cell.padEnd(widths[i] ?? 0))
      .join('  ')
      .trimEnd(),
  );
};

function chosen(all: Proof[], only: string[] | undefined): Proof[] {
  if (!only) return all;
  const unknown = only.find((name) => !all.some((proof) => proof.name === name));
  if (unknown !== undefined) {
    throw new InputError(`--only must be one of: ${all.map((p) => p.name).join(', ')}.`);
  }
  return all.filter((proof) => only.includes(proof.name));
}

const RESULTS: Record<number, string> = {
  0: 'PASS',
  1: 'FAIL',
  3: 'NOT FINISHED',
  4: 'RPC FAILURE',
  5: 'REFUSED',
};

/** Returns no rows when it stopped before sending, having said why. */
export async function send(context: Context, values: Options): Promise<Row[]> {
  const { io, rpc, folder, cli } = context;
  const say = (text: string) => io.out(`${text}\n`);
  const proofs = chosen(io.proofs ?? PROOFS, values.only);
  const cap = parseAmount(values['max-spend'] ?? DEFAULT_CAP);
  if (cap === null)
    throw new InputError('--max-spend must be wei, "<n> gwei" or "<n> PROS" (or PHRS).');

  const parse = (file: string, accounts: Record<string, string>) =>
    parseSuite(readText(file), { source: file, accounts });
  // Placeholders: only which accounts a file declares is read here, before any key exists.
  const nobody = `0x${'0'.repeat(40)}`;
  const needsEmpty = proofs.some(
    (proof) =>
      parse(proof.file, { user: nobody, unfunded: nobody }).accounts.unfunded !== undefined,
  );
  const funded = {
    file: values['key-file'] ?? '.env.reproduce',
    name: values['key-name'] ?? DEFAULT_KEY_NAME,
  };
  // New for every run. A key used before would sign the same bytes again, and the account has to
  // be one the chain has never seen.
  const empty = { file: join(folder, 'never-funded.env'), name: 'UNFUNDED_KEY' };
  const notice = (line: string) => say(line);
  for (const [key, wanted] of [
    [funded, true],
    [empty, needsEmpty],
  ] as const) {
    if (!wanted || existsSync(key.file)) continue;
    const address = createKeyFile(key.file, key.name, { notice });
    say(`New testnet key written to ${key.file}, not printed.`);
    say(
      key === empty
        ? `  DO NOT FUND ${address}: one proof needs an account that does not exist.`
        : `  YOUR account, the one to fund: ${address}`,
    );
  }
  const files = [funded.file, ...(needsEmpty ? [empty.file] : [])];
  const signers = envSigners(
    files,
    { user: funded.name, ...(needsEmpty ? { unfunded: empty.name } : {}) },
    { notice },
  );
  const user = signers.user?.address as Address;
  const unfunded = signers.unfunded?.address;

  const header = object(await rpc.result('eth_getBlockByNumber', ['latest', false]), 'block');
  const at = numberToHex(quantity(header.number, 'block number'));
  const baseFee = quantity(header.baseFeePerGas, 'base fee');
  const me: AccountState = await readAccount(rpc, user, at);
  const accounts = { user, ...(unfunded ? { unfunded } : {}) };
  const planned = proofs.map((proof) => plan(proof, parse(proof.file, accounts), baseFee));

  const likely = total(planned, (p) => p.likely ?? 0n);
  const needed = likely + HEADROOM_GAS * baseFee;
  if (me.exists === false || me.balance < needed) {
    say(
      `\nYour account holds ${formatAmount(me.balance)}, and these proofs need ${formatAmount(needed)}.`,
    );
    say(`Fund YOUR account: ${user}`);
    say('Send it testnet PROS from one of these faucets, then run this again:');
    for (const faucet of FAUCETS) say(`  ${faucet}`);
    say('Our run of all three proofs cost one account 0.00024 PROS; yours may cost more.');
    say('Before asking, this command shows the most it could cost.');
    say(`Its spend cap, ${formatAmount(cap)}, is a guard, not a guarantee.`);
    say('Nothing was sent.');
    return [];
  }
  const view = planned[0]?.suite.quota ?? null;
  const left = view === null ? null : await readQuota(rpc, view, user, at);
  const reserved = total(planned, (p) => p.allowance);
  if (view !== null && (left === null || left < reserved)) {
    say(
      left === null
        ? `\nWhat is left of today's FaucetSponsor allowance of ${user} cannot be read. Nothing was sent.`
        : `\nToday's FaucetSponsor allowance of your account has ${formatAmount(left)} left, and these proofs reserve ${formatAmount(reserved)}. Nothing was sent.`,
    );
    const midnight = 86_400n - (quantity(header.timestamp, 'timestamp') % 86_400n);
    say(`The allowance renews daily at 00:00 UTC, in about ${(midnight + 3599n) / 3600n} h.`);
    let room = left ?? 0n;
    const fit = planned.filter((p) => {
      if (p.allowance > room) return false;
      room -= p.allowance;
      return true;
    });
    if (fit.length > 0) {
      say(
        `These fit today: node scripts/reproduce.ts --send ${fit.map((p) => `--only ${p.proof.name}`).join(' ')}`,
      );
    }
    return [];
  }
  if (likely > cap) {
    say(
      `\nThe proofs are likely to cost ${formatAmount(likely)}, above the cap of ${formatAmount(cap)}. Nothing was sent.`,
    );
    return [];
  }

  const transactions = planned.reduce((n, p) => n + p.suite.steps.length + 1, 0);
  say(`\nAccount ${user} holds ${formatAmount(me.balance)}.`);
  if (left !== null) say(`Its FaucetSponsor allowance for today: ${formatAmount(left)}.`);
  say('');
  for (const line of columns([
    ['proof', 'transactions', 'you likely pay', 'you pay at most', 'reserves of the allowance'],
    ...planned.map((p) => [
      p.proof.name,
      `${p.suite.steps.length + 1}`,
      p.likely === null ? 'unknown' : formatAmount(p.likely),
      formatAmount(p.worst),
      formatAmount(p.allowance),
    ]),
  ])) {
    say(line);
  }
  say('\nRefused requests, direct calls and one commitment per proof are charged to your account.');
  say(
    '"Likely" is what our recorded runs of these files paid, at today\'s base fee. Each proof then',
  );
  say('shows the node\'s gas estimates, which run higher. "At most" is every gas limit charged in');
  say('full, which we have not seen happen.');
  say(
    `Spend cap ${formatAmount(cap)}: before each transaction, what you have paid plus that step's`,
  );
  say('estimate must stay within it. That is a guard, not a guarantee: the most you could pay is');
  say('the "at most" column.');
  if (!values.yes) {
    io.out(`\nType yes to send up to ${transactions} transactions: `);
    if ((await io.ask?.())?.trim() !== 'yes') {
      say('Not confirmed. Nothing was signed or sent.');
      return [];
    }
  }

  const rows: Row[] = [];
  let paid = 0n;
  let sent = 0;
  let included = 0;
  let stopped = false;
  for (const { proof, suite } of planned) {
    const item = `prove ${proof.file}`;
    if (stopped) {
      rows.push({ item, result: 'NOT RUN', shows: proof.proves });
      continue;
    }
    io.onItem?.(item);
    const pack = join(folder, proof.name);
    const keys = [
      ...['--key-file', funded.file, '--key', `user=${funded.name}`],
      ...(suite.accounts.unfunded === undefined
        ? []
        : ['--key-file', empty.file, '--key', `unfunded=${empty.name}`]),
    ];
    const charged = suite.steps.some((step) => step.expect.outcome === 'refused');
    say(`\n== ${item}`);
    const code = await cli(
      [
        ...['prove', proof.file, '--yes', '--pack', pack, '--max-spend', `${cap - paid}`],
        ...keys,
        ...(charged ? ['--allow-charged'] : []),
      ],
      io.out,
    );
    // Only a run that reached the chain leaves a pack.
    const done = existsSync(join(pack, 'pack.json')) ? sentBy(pack) : null;
    paid += done?.paid ?? 0n;
    sent += done?.transactions ?? 0;
    included += done?.included ?? 0;
    rows.push({
      item,
      result: RESULTS[code] ?? 'FAIL',
      shows: done
        ? `${proof.proves} (${done.transactions} sent, ${done.included} on chain, you paid ${formatAmount(done.paid)})`
        : proof.proves,
    });
    if (done) {
      io.onItem?.(`verify ${proof.name}`);
      let output = '';
      const verified = await cli(['verify', pack], (text) => {
        output += text;
      });
      if (verified !== 0) io.out(output);
      rows.push({
        item: `verify ${pack.split('\\').join('/')}`,
        result: RESULTS[verified] ?? 'FAIL',
        shows: 'your pack matches the chain, every step as committed',
      });
    }
    stopped = code !== 0;
  }
  say(
    `\nYour account paid ${formatAmount(paid)}. ${sent} transactions sent, ${included} on chain.`,
  );
  if (sent > 0) say(`Packs: ${folder} (check one again: ${COMMAND} verify <folder>/<name>)`);
  return rows;
}
