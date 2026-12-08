import type { Abi, Address, Hex } from 'viem';
import type { WaterLevel } from '../admission/checks.ts';
import type { Call } from '../context/payment-context.ts';
import type { Outcome, Payer } from '../outcome/types.ts';
import type { PolicySpec } from '../setup/types.ts';

/** `base`: the base fee of the block the check runs at. Otherwise wei. */
export type Fee = 'base' | bigint;

/** How the quota view must change: not at all, down by gas x maxFeePerGas, or by this much. */
export type QuotaExpectation = 'unchanged' | 'reserved' | bigint;

export interface QuotaView {
  /** Contract asked, normally the sponsor. */
  target: Address;
  abi: Abi;
  functionName: string;
  /** Which returned word is the remaining quota. */
  field: number;
  words: number;
}

/**
 * The request a direct `willPay` call claims to be about. The call itself is an ordinary
 * transaction to the sponsor, paid by `from`; nothing is sponsored.
 */
export interface ClaimedRequest {
  /** Account whose request is claimed; its quota is the one watched. */
  sender: string;
  to: Address;
  value: bigint;
  data: Hex;
  payerData: Hex;
  gas: bigint;
  maxFeePerGas: Fee;
  maxPriorityFeePerGas: Fee;
  /** null: the claimed account's current nonce. */
  nonce: bigint | null;
  /** null: the scenario's chain. The node never claims another; a direct call can. */
  chainId: bigint | null;
  /** null: the one call of `to`, `value` and `data`. The node always passes exactly one. */
  calls: Call[] | null;
  /** willPay's answer. Never visible on chain, so only simulations can be asked. */
  returns: boolean | null;
  /** Logs the sponsor must emit in the receipt. Only the chain can show this. */
  events: number | null;
}

export interface SuiteStep {
  name: string;
  line: number;
  /** Account name. */
  from: string;
  to: Address;
  value: bigint;
  data: Hex;
  payerData: Hex;
  gas: bigint;
  maxFeePerGas: Fee;
  maxPriorityFeePerGas: Fee;
  /** Set for a direct call; then `to`, `value`, `data` and `payerData` are those of the claim. */
  willPay: ClaimedRequest | null;
  expect: {
    outcome: Outcome;
    payer: Payer | null;
    quota: QuotaExpectation | null;
    /** Watched accounts this step is expected to move, by how much in wei. */
    moves?: Record<string, bigint>;
  };
}

export interface Suite {
  /** Where it was read from, for messages and snapshots. */
  source: string;
  name: string;
  chainId: bigint;
  /** For an undeployed policy, `address` is the funded sponsor it borrows. */
  sponsor: { address: Address; usesNonce: boolean };
  policy: PolicySpec | null;
  /** `independent`: each step starts from the same state, as separate tests do. */
  order: 'sequential' | 'independent';
  waterLevel: WaterLevel | null;
  quota: QuotaView | null;
  /** Account names whose quota must not move on a step that is not theirs (suite/watch.ts). */
  watch: string[];
  accounts: Record<string, Address>;
  steps: SuiteStep[];
}
