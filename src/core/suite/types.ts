import type { Abi, Address, Hex } from 'viem';
import type { WaterLevel } from '../admission/checks.ts';
import type { Outcome, Payer } from '../outcome/types.ts';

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
  expect: { outcome: Outcome; payer: Payer | null; quota: QuotaExpectation | null };
}

export interface Suite {
  /** Where it was read from, for messages and snapshots. */
  source: string;
  name: string;
  chainId: bigint;
  sponsor: { address: Address; usesNonce: boolean };
  waterLevel: WaterLevel | null;
  quota: QuotaView | null;
  accounts: Record<string, Address>;
  steps: SuiteStep[];
}
