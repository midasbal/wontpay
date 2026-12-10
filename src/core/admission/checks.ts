/**
 * The rules that decide inclusion. The node's simulation enforces only some of them (vault price,
 * water level, value balance), so they are checked here. All are in the specification except that
 * the sender must exist: the node rejected a never-funded sender on a real send with
 * `errcode: 80004 INVALID_ACCOUNT_ADDRESS` (evidence/rehearsal/faucet-sponsor, step 4).
 */
import { formatUnits } from 'viem';
import { ATLANTIC } from '../chain.ts';
import type { AccountState, VaultState } from './state.ts';

export type CheckName =
  | 'sender account exists'
  | 'fee floor'
  | 'gas covers the intrinsic cost'
  | 'vault max gas price'
  | 'no pending withdrawal'
  | 'locked balance'
  | 'water level'
  | 'sender covers the fee';

export interface AdmissionCheck {
  name: CheckName;
  status: 'pass' | 'fail' | 'unknown';
  detail: string;
}

export interface WaterLevel {
  /** M: most transactions per block. */
  maxTxPerBlock: bigint;
  /** G: most gas per transaction. */
  maxTxGas: bigint;
}

export interface AdmissionInput {
  sender: AccountState;
  vault: VaultState;
  baseFee: bigint;
  maxFeePerGas: bigint;
  maxPriorityFeePerGas: bigint;
  waterLevel: WaterLevel | null;
  /** The node's sponsored simulation answered "below the water level". */
  nodeSaysBelowWaterLevel: boolean;
  /** Set when a past block is judged: then the node's answer is about another vault state. */
  pastBlock?: bigint;
  /** The gas limit, and what the request costs before anything runs. Left out: not checked. */
  gas?: { limit: bigint; intrinsic: bigint };
}

/** What the water level is, said wherever it is reported. */
const LEVEL =
  'the least a vault must hold: M, transactions per block, x G, gas per transaction, x its max gas price';
const gwei = (wei: bigint) => `${formatUnits(wei, 9)} gwei`;
const coins = (wei: bigint) => `${formatUnits(wei, 18)} ${ATLANTIC.symbol}`;

/** The rules for an ordinary transaction, which a direct `willPay` call is. */
export function ordinaryChecks(input: {
  sender: AccountState;
  baseFee: bigint;
  gas: bigint;
  maxFeePerGas: bigint;
  maxPriorityFeePerGas: bigint;
}): AdmissionCheck[] {
  const { sender, baseFee, gas, maxFeePerGas, maxPriorityFeePerGas } = input;
  const floor = maxFeePerGas >= baseFee && maxFeePerGas >= maxPriorityFeePerGas;
  const need = gas * maxFeePerGas;
  return [
    {
      name: 'fee floor',
      status: floor ? 'pass' : 'fail',
      detail: `maxFeePerGas ${gwei(maxFeePerGas)}, tip ${gwei(maxPriorityFeePerGas)}, base fee ${gwei(baseFee)}`,
    },
    {
      name: 'sender covers the fee',
      status: sender.balance >= need ? 'pass' : 'fail',
      detail: `needs ${coins(need)}, holds ${coins(sender.balance)}`,
    },
  ];
}

export function admissionChecks(input: AdmissionInput): AdmissionCheck[] {
  const { sender, vault, baseFee, maxFeePerGas, maxPriorityFeePerGas, waterLevel } = input;
  const checks: AdmissionCheck[] = [];
  const add = (name: CheckName, ok: boolean | null, detail: string) =>
    checks.push({ name, status: ok === null ? 'unknown' : ok ? 'pass' : 'fail', detail });

  add(
    'sender account exists',
    sender.exists,
    sender.exists === false
      ? 'the account has never received anything'
      : sender.exists === null
        ? 'this endpoint does not say whether an empty account exists'
        : 'the account is in state',
  );
  add(
    'fee floor',
    maxFeePerGas >= baseFee && maxFeePerGas >= maxPriorityFeePerGas,
    maxFeePerGas < baseFee
      ? `maxFeePerGas ${gwei(maxFeePerGas)} is below the base fee ${gwei(baseFee)}`
      : maxFeePerGas < maxPriorityFeePerGas
        ? 'maxPriorityFeePerGas is above maxFeePerGas'
        : `maxFeePerGas ${gwei(maxFeePerGas)}, base fee ${gwei(baseFee)}`,
  );
  if (input.gas) {
    const { limit, intrinsic } = input.gas;
    add(
      'gas covers the intrinsic cost',
      limit >= intrinsic,
      limit < intrinsic
        ? `the gas limit ${limit} is below ${intrinsic}, what the request costs before anything runs: the specification makes such a transaction invalid`
        : `the gas limit ${limit}, the request costs ${intrinsic} before anything runs`,
    );
  }
  const price = vault.maxGasPrice;
  add(
    'vault max gas price',
    price === null ? null : maxFeePerGas <= price,
    price === null
      ? 'the vault maximum could not be read'
      : `maxFeePerGas ${gwei(maxFeePerGas)}, vault maximum ${gwei(price)}`,
  );
  const { amount, claimableAtBlock } = vault.pendingWithdrawal;
  add(
    'no pending withdrawal',
    amount === 0n,
    amount === 0n
      ? 'none'
      : `${coins(amount)} is being withdrawn (claimable at block ${claimableAtBlock})`,
  );
  add('locked balance', vault.locked > 0n, `${coins(vault.locked)} locked`);

  if (waterLevel && price !== null) {
    const level = waterLevel.maxTxPerBlock * waterLevel.maxTxGas * price;
    add('water level', vault.locked >= level, `needs ${coins(level)} with the supplied M and G`);
  } else if (input.pastBlock !== undefined) {
    add(
      'water level',
      null,
      `water level (${LEVEL}) unknown at block ${input.pastBlock} without M and G: the node answers it only for the vault as it is now`,
    );
  } else if (input.nodeSaysBelowWaterLevel) {
    add(
      'water level',
      false,
      `the node's simulation says the vault is below the water level; it holds ${coins(vault.locked)}`,
    );
  } else {
    add(
      'water level',
      null,
      `water level (${LEVEL}) not computed without M and G; the node's simulation raised no water level error`,
    );
  }
  return checks;
}
