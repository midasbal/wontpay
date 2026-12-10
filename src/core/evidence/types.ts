/**
 * The documents of a run. They are plain JSON: every integer is a decimal string, so that what is
 * hashed, stored and compared is the same thing everywhere.
 */
import type { Address, Hex } from 'viem';
import type { Outcome, Payer } from '../outcome/types.ts';
import type { CheckMethod } from '../suite/check.ts';
import type { QuotaView } from '../suite/types.ts';

export type Dec = string;

export interface Prediction {
  outcome: Outcome;
  payer: Payer;
  method: CheckMethod;
  /** null when the scenario has no quota view or the change could not be established. */
  quotaChange: Dec | null;
}

export interface PlanStep {
  index: number;
  name: string;
  from: string;
  sender: Address;
  to: Address;
  value: Dec;
  data: Hex;
  payerData: Hex;
  gas: Dec;
  maxFeePerGas: Dec;
  maxPriorityFeePerGas: Dec;
  nonce: Dec;
  expect: {
    outcome: Outcome;
    payer: Payer | null;
    quota: Dec | null;
    /** Watched accounts expected to move, in wei. Present only if the step declares any. */
    moves?: Record<string, Dec>;
  };
  prediction: Prediction;
  /** Present only if the step is sent right after the previous one, without waiting for it. */
  together?: true;
  /** Present only if the guard is expected to hold this step: it is never signed or sent. */
  held?: true;
  /**
   * Present only for a direct call: an ordinary transaction to the sponsor whose `data` is a
   * `willPay` call claiming a request of `sender`. `to` is then the sponsor.
   */
  willPay?: {
    sender: Address;
    /** Expected and predicted answers. Simulations only: the chain keeps no return value. */
    expectReturns: boolean | null;
    predictedReturns: boolean | null;
    /** Expected number of logs the sponsor emits. */
    expectEvents: number | null;
  };
}

/** What is committed on chain, together with the snapshot taken at the same block. */
export interface Plan {
  schemaVersion: 1;
  kind: 'wontpay-plan';
  /** Present only for a run whose steps were judged by the guard before they were sent. */
  guard?: true;
  name: string;
  source: string;
  chainId: Dec;
  sponsor: Address;
  usesNonce: boolean;
  quota: QuotaView | null;
  /** Present only if the scenario watches accounts: their quota must not move (suite/watch.ts). */
  watch?: string[];
  waterLevel: { maxTxPerBlock: Dec; maxTxGas: Dec } | null;
  accounts: Record<string, Address>;
  committer: Address;
  committerNonce: Dec;
  predictedAtBlock: Dec;
  steps: PlanStep[];
}

export interface PlainSnapshot {
  block: { number: Dec; hash: Hex; timestamp: Dec; baseFee: Dec };
  [key: string]: unknown;
}

export interface Observation {
  included: boolean;
  outcome: Outcome;
  paidBy: Payer;
  decidedBy: 'receipt' | 'balances' | 'not-included';
  /** The blocks the "before" and "after" values were read at: N-1 and N when included. */
  blocks: { before: Dec; after: Dec };
  receipt: {
    blockNumber: Dec;
    blockHash: Hex;
    transactionIndex: number;
    status: number;
    gasUsed: Dec;
    effectiveGasPrice: Dec;
    /** Sponsored only. Repeats the transaction; it is not who was charged. */
    payer?: Address;
    logs: number;
  } | null;
  senderBalance: { before: Dec; after: Dec } | null;
  /** The sponsor's locked balance. null when nothing was sponsored or included. */
  vault: { before: Dec; after: Dec; reconciliation: string } | null;
  /** For a direct call, the quota of the claimed sender. */
  quota: { before: Dec; after: Dec } | 'unreadable' | null;
  /** Present only if the plan watches accounts: every one of them, at the same two blocks. */
  watched?: {
    name: string;
    account: Address;
    /** Whether this step may not move it; false for the accounts taking part. */
    mustHold: boolean;
    quota: { before: Dec; after: Dec } | 'unreadable';
  }[];
  /** Present only for an included direct call. */
  willPay?: {
    /** Logs emitted by the sponsor in this transaction. */
    events: number;
    /** NOT a chain fact: the same call simulated on the state of the block before. */
    simulatedReturns: boolean | null;
  };
}

export interface Send {
  /** null when the answer never arrived, so the transaction may or may not have been sent. */
  accepted: boolean | null;
  error: string | null;
}

export interface CommitmentRecord {
  /** keccak256 of the canonical JSON of the plan and the snapshot. */
  hash: Hex;
  txHash: Hex;
  raw: Hex;
  blockNumber: Dec;
  transactionIndex: number;
  gasUsed: Dec;
  effectiveGasPrice: Dec;
}

export interface PackStep {
  index: number;
  txHash: Hex;
  /** Only for included transactions: signed bytes that are not on chain could still be sent. */
  raw: Hex | null;
  /** The node's answer right before signing. Not part of the commitment. */
  beforeSigning: { block: Dec; outcome: Outcome; method: CheckMethod; detail: string };
  send: Send;
  observed: Observation;
  differences: string[];
  /**
   * What `prove` noticed about this step while it ran and saved as it said it, for example that
   * the node refused the bytes but still listed them as pending. Optional: packs made before it
   * existed lack it. `verify` shows it as recorded and never derives it again.
   */
  notes?: string[];
}

export interface PackIndex {
  schemaVersion: 1;
  kind: 'wontpay-evidence';
  runId: string;
  endpointHost: string;
  status: 'complete' | 'stopped';
  stoppedBecause: string | null;
  steps: {
    index: number;
    file: string | null;
    result: 'confirmed' | 'mismatch' | 'not-run' | 'held';
  }[];
}
