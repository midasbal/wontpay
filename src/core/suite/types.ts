import type { Abi, Address, Hex } from 'viem';
import type { WaterLevel } from '../admission/checks.ts';
import type { Call } from '../context/payment-context.ts';
import type { Outcome, Payer } from '../outcome/types.ts';
import type { PolicySpec } from '../setup/types.ts';

/** `base`: the base fee of the block the check runs at. Otherwise wei. */
/** `gasPrice`: the node's own eth_gasPrice, which the organizers' starter kit signs. */
export type Fee = 'base' | 'gasPrice' | bigint;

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

/** A sponsor's read-only preview of its decision (suite/preview.ts). */
export interface PreviewView {
  /** Contract asked, normally the sponsor. */
  target: Address;
  functionName: string;
  /** Names of the decision numbers; index 0 approves. */
  decisions: readonly string[];
  /** True when it was not declared in the file but recognised by the shape of the sponsor. */
  found?: boolean;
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
  /** Sign and send right after the previous step, without waiting for its inclusion. */
  together?: boolean;
  /**
   * The guard is expected to hold this step: nothing is signed or sent for it. Written
   * `outcome: held`; `expect.outcome` then says what the chain would do if it were sent.
   */
  held?: boolean;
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
  /** Declared in the file; where it is absent and the sponsor has the kit's shape, it is found. */
  preview?: PreviewView | null;
  /** Account names whose quota must not move on a step that is not theirs (suite/watch.ts). */
  watch: string[];
  accounts: Record<string, Address>;
  /** Each step is judged by the guard before it is sent (`guard: true`). */
  guard?: boolean;
  steps: SuiteStep[];
}
