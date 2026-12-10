/**
 * What the chain shows about one planned step. `prove` records it and `verify` derives it again
 * with this same code.
 */
import { type Hex, numberToHex } from 'viem';
import { CannotJudgeError } from '../errors.ts';
import { attribute, loadSponsored } from '../outcome/attribute.ts';
import { readCall } from '../rpc/call.ts';
import { address, array, hex, object, quantity } from '../rpc/parse.ts';
import type { Rpc } from '../rpc/rpc.ts';
import { checkHistory } from '../rpc/self-test.ts';
import { readQuota } from '../suite/quota.ts';
import { mustHold } from '../suite/watch.ts';
import type { Observation, Plan, PlanStep } from './types.ts';

async function quotaAt(rpc: Rpc, plan: Plan, step: PlanStep, before: bigint, after: bigint) {
  if (!plan.quota) return null;
  const account = step.willPay?.sender ?? step.sender;
  const was = await readQuota(rpc, plan.quota, account, numberToHex(before));
  const is = await readQuota(rpc, plan.quota, account, numberToHex(after));
  return was === null || is === null
    ? ('unreadable' as const)
    : { before: `${was}`, after: `${is}` };
}

/** The accounts of `watch` that this step may not move. */
export function guardedBy(plan: Plan, step: PlanStep): string[] {
  const parties = {
    requester: step.sender,
    claimed: step.willPay?.sender ?? step.sender,
    quotaStated: step.expect.quota !== null,
  };
  return (plan.watch ?? []).filter((name) => {
    const account = plan.accounts[name];
    return account !== undefined && mustHold(account, parties);
  });
}

/** Nothing at all for a plan without `watch`, so that its observations are as they always were. */
async function watchedAt(
  rpc: Rpc,
  plan: Plan,
  step: PlanStep,
  before: bigint,
  after: bigint,
): Promise<Pick<Observation, 'watched'>> {
  if (!plan.watch || !plan.quota) return {};
  const guarded = guardedBy(plan, step);
  const watched: NonNullable<Observation['watched']> = [];
  for (const name of plan.watch) {
    const account = plan.accounts[name];
    if (!account) throw new CannotJudgeError(`The plan watches "${name}", which has no address.`);
    const was = await readQuota(rpc, plan.quota, account, numberToHex(before));
    const is = await readQuota(rpc, plan.quota, account, numberToHex(after));
    watched.push({
      name,
      account,
      mustHold: guarded.includes(name),
      quota: was === null || is === null ? 'unreadable' : { before: `${was}`, after: `${is}` },
    });
  }
  return { watched };
}

export async function observeIncluded(
  rpc: Rpc,
  plan: Plan,
  step: PlanStep,
  hash: Hex,
): Promise<Observation> {
  const loaded = await loadSponsored(rpc, hash);
  const { number, receipt, subject } = loaded;
  const history = await checkHistory(rpc, {
    account: subject.from,
    blockNumber: number - 1n,
    nonce: loaded.tx.nonce - BigInt(loaded.earlierBySender),
  });
  const { balance, vault, vaultCheck, verdict } = await attribute(rpc, loaded, history.passed);
  return {
    included: true,
    outcome: verdict.outcome,
    paidBy: verdict.paidBy,
    decidedBy: verdict.method,
    blocks: { before: `${number - 1n}`, after: `${number}` },
    receipt: {
      blockNumber: `${number}`,
      blockHash: receipt.blockHash as Hex,
      transactionIndex: subject.index,
      status: subject.status,
      gasUsed: `${subject.gasUsed}`,
      effectiveGasPrice: `${subject.price}`,
      payer: address(receipt.payer, 'receipt payer'),
      logs: subject.logCount,
    },
    senderBalance: balance ? { before: `${balance.before}`, after: `${balance.after}` } : null,
    vault:
      vault && vaultCheck
        ? { before: `${vault.before}`, after: `${vault.after}`, reconciliation: vaultCheck.status }
        : null,
    quota: await quotaAt(rpc, plan, step, number - 1n, number),
    ...(await watchedAt(rpc, plan, step, number - 1n, number)),
  };
}

/**
 * An included direct call. Status, logs and quota are chain facts. What `willPay` returned is not
 * kept by the chain: it is simulated on the state of the previous block, which lacks whatever
 * earlier transactions of the same block wrote.
 */
export async function observeDirect(
  rpc: Rpc,
  plan: Plan,
  step: PlanStep,
  hash: Hex,
): Promise<Observation> {
  const tx = object(await rpc.result('eth_getTransactionByHash', [hash]), 'transaction');
  const number = quantity(tx.blockNumber, 'block number');
  const at = numberToHex(number);
  const previous = numberToHex(number - 1n);
  const receipt = object(await rpc.result('eth_getTransactionReceipt', [hash]), 'receipt');
  const header = object(await rpc.result('eth_getBlockByNumber', [at, true]), 'block');
  if (header.hash !== receipt.blockHash) {
    throw new CannotJudgeError('The block changed while it was being read. Try again.');
  }
  const from = address(tx.from, 'from');
  const index = Number(quantity(receipt.transactionIndex, 'index'));
  const earlier = array(header.transactions, 'transactions').filter((entry) => {
    const other = object(entry, 'transaction');
    return (
      address(other.from, 'from') === from && quantity(other.transactionIndex, 'index') < index
    );
  }).length;
  const history = await checkHistory(rpc, {
    account: from,
    blockNumber: number - 1n,
    nonce: quantity(tx.nonce, 'nonce') - BigInt(earlier),
  });
  if (!history.passed) {
    throw new CannotJudgeError(
      `The endpoint does not serve old state correctly: ${history.detail}.`,
    );
  }
  const balanceAt = async (block: Hex) =>
    quantity(await rpc.result('eth_getBalance', [from, block]), 'balance');
  const status = Number(quantity(receipt.status, 'status'));
  const price = quantity(receipt.effectiveGasPrice, 'gas price');
  const logs = array(receipt.logs, 'logs');
  const sponsor = plan.sponsor.toLowerCase();
  const call = {
    from,
    to: address(tx.to, 'to'),
    data: hex(tx.input, 'input'),
    gas: numberToHex(quantity(tx.gas, 'gas')),
    gasPrice: numberToHex(price),
  };
  const answer = readCall(await rpc.request('eth_call', [call, previous]));
  return {
    included: true,
    outcome: status === 1 ? 'success' : 'app-revert',
    // An ordinary transaction: its sender pays, whatever willPay answered.
    paidBy: 'sender',
    decidedBy: 'receipt',
    blocks: { before: `${number - 1n}`, after: `${number}` },
    receipt: {
      blockNumber: `${number}`,
      blockHash: receipt.blockHash as Hex,
      transactionIndex: index,
      status,
      gasUsed: `${quantity(receipt.gasUsed, 'gas used')}`,
      effectiveGasPrice: `${price}`,
      logs: logs.length,
    },
    senderBalance: { before: `${await balanceAt(previous)}`, after: `${await balanceAt(at)}` },
    vault: null,
    quota: await quotaAt(rpc, plan, step, number - 1n, number),
    ...(await watchedAt(rpc, plan, step, number - 1n, number)),
    willPay: {
      events: logs.filter((log) => String(object(log, 'log').address).toLowerCase() === sponsor)
        .length,
      simulatedReturns:
        answer.kind === 'ok' ? answer.data.length === 66 && BigInt(answer.data) === 1n : null,
    },
  };
}

/** What the node says about the same signed bytes now. Not an observation: it can change. */
export interface Listed {
  /** The block that holds them, or null while they are pending. */
  block: bigint | null;
}

/**
 * A transaction that was not included while the run lasted, which ended at block `until`. Nobody
 * paid if no block up to there holds it, the sender's nonce was not used and its balance did not
 * move. A node may go on listing bytes it refused, and a later block may hold them: that says
 * nothing about the run, so it is returned apart as `listed`.
 */
/** What the node says about these bytes now, or null when it does not list them. */
export async function listingOf(rpc: Rpc, hash: Hex): Promise<Listed | null> {
  const found = await rpc.result('eth_getTransactionByHash', [hash]);
  if (found === null) return null;
  const holding = object(found, 'transaction').blockNumber;
  return { block: holding == null ? null : quantity(holding, 'block number') };
}

export async function observeAbsent(
  rpc: Rpc,
  plan: Plan,
  step: PlanStep,
  hash: Hex,
  blocks: { before: bigint; after: bigint },
  until: bigint = blocks.after,
): Promise<{ observed: Observation; listed: Listed | null }> {
  const listed = await listingOf(rpc, hash);
  const duringRun = listed !== null && listed.block !== null && listed.block <= until;
  const nonce = quantity(
    await rpc.result('eth_getTransactionCount', [step.sender, numberToHex(blocks.after)]),
    'nonce',
  );
  const balanceAt = async (block: bigint) =>
    quantity(await rpc.result('eth_getBalance', [step.sender, numberToHex(block)]), 'balance');
  const before = await balanceAt(blocks.before);
  const after = await balanceAt(blocks.after);
  const rejected = !duringRun && nonce === BigInt(step.nonce) && before === after;
  const observed: Observation = {
    included: false,
    outcome: rejected ? 'rejected' : 'undetermined',
    paidBy: rejected ? 'nobody' : 'undetermined',
    decidedBy: 'not-included',
    blocks: { before: `${blocks.before}`, after: `${blocks.after}` },
    receipt: null,
    senderBalance: { before: `${before}`, after: `${after}` },
    vault: null,
    quota: await quotaAt(rpc, plan, step, blocks.before, blocks.after),
    ...(await watchedAt(rpc, plan, step, blocks.before, blocks.after)),
  };
  return { observed, listed };
}

/**
 * Where the chain disagrees with the committed prediction. With `shared`, the step was included in
 * the same block as another step of the run: the quota readings over that block hold both, so they
 * are judged for the whole block (`blockGroups`) and not here. Outcome, payer and events still are.
 */
export function missed(step: PlanStep, observed: Observation, shared = false): string[] {
  const { prediction } = step;
  const out: string[] = [];
  const compare = (what: string, predicted: string, got: string) => {
    if (predicted !== got) out.push(`${what}: predicted ${predicted}, on chain ${got}`);
  };
  compare('outcome', prediction.outcome, observed.outcome);
  compare('payer', prediction.payer, observed.paidBy);
  const events = step.willPay?.expectEvents;
  if (events !== undefined && events !== null) {
    compare('sponsor events', `${events}`, `${observed.willPay?.events ?? 0}`);
  }
  if (prediction.quotaChange !== null && !shared) {
    const { quota } = observed;
    compare(
      'quota change in wei',
      prediction.quotaChange,
      quota === null || quota === 'unreadable'
        ? 'unreadable'
        : `${BigInt(quota.after) - BigInt(quota.before)}`,
    );
  }
  for (const { name, mustHold: held, quota } of observed.watched ?? []) {
    if (!held || shared) continue;
    const moved = quota === 'unreadable' ? null : BigInt(quota.after) - BigInt(quota.before);
    const declared = step.expect.moves?.[name];
    if (moved === BigInt(declared ?? 0)) continue;
    const wanted =
      declared === undefined ? 'must not move' : `expected to change by ${declared} wei`;
    out.push(
      `quota of watched account ${name}: ${wanted}, on chain ${moved === null ? 'unreadable' : `changed by ${moved} wei`}`,
    );
  }
  return out;
}
