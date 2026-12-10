import type { Hex } from 'viem';
import type { Dec, Observation, PackStep, PlainSnapshot, Plan, Send } from '../evidence/types.ts';
import type { GuardRecord } from '../guard/record.ts';
import type { GuardLedgerState } from '../guard/types.ts';
import type { Signer } from '../tx/signer.ts';

/** A signed transaction, stored before it is broadcast. */
interface SentTx {
  txHash: Hex;
  raw: Hex;
  /** null until the answer to the broadcast is stored. */
  send: Send | null;
}

export interface LedgerCommitment extends SentTx {
  included: {
    blockNumber: Dec;
    transactionIndex: number;
    status: number;
    gasUsed: Dec;
    effectiveGasPrice: Dec;
  } | null;
}

export interface LedgerStep extends SentTx {
  beforeSigning: PackStep['beforeSigning'];
  observed: Observation | null;
  differences: string[];
  /** Saved into the pack as `notes`. */
  notes?: string[];
}

export interface LedgerState {
  schemaVersion: 1;
  kind: 'wontpay-ledger';
  runId: string;
  endpointHost: string;
  plan: Plan;
  snapshot: PlainSnapshot;
  hash: Hex;
  commitmentFees: { gas: Dec; maxFeePerGas: Dec };
  /** Per step, the gas its sender is likely to pay for (a refusal or a direct call), or null. */
  refusedGas: (Dec | null)[];
  commitment: LedgerCommitment | null;
  steps: (LedgerStep | null)[];
  /** Only for a guarded run: the guard's own ledger, kept in this one so that one lock covers both. */
  guard?: GuardLedgerState;
  /** Only for a guarded run: what the guard decided for each step, in the order it decided. */
  decisions?: GuardRecord[];
}

/** Durable storage of one run. `save` must not return before the data would survive a crash. */
export interface Ledger {
  load(): LedgerState;
  save(state: LedgerState): void;
}

/**
 * Why a run did not finish. `mismatch`: the chain disagreed with a prediction. `refused`: sending
 * more was not safe. `pending`: something signed has not shown up on chain.
 */
export interface Stop {
  kind: 'mismatch' | 'refused' | 'pending';
  reason: string;
}

export type ProveEvent =
  | { kind: 'commitment'; txHash: Hex; block: Dec }
  /** The guard held a step, as the plan expected: nothing was signed or sent for it. */
  | { kind: 'held'; index: number; name: string; text: string[] }
  /** Steps the chain included in one block, which were checked together. */
  | { kind: 'block'; text: string[] }
  | {
      kind: 'step';
      index: number;
      name: string;
      txHash: Hex;
      observed: Observation;
      differences: string[];
      /** Something the node said that the observation does not hold. */
      note?: string;
    };

export interface RunOptions {
  /** By account name. */
  signers: Record<string, Signer>;
  ledger: Ledger;
  /** Send stored bytes again when the chain does not have them. Never signs anything new. */
  rebroadcast?: boolean;
  /** Asked before each such send; false stops the run with nothing sent. */
  confirmRebroadcast?: (stored: { what: string; txHash: Hex }) => Promise<boolean>;
  /** Stop before a send that could take what the senders have paid in this run above this. */
  maxSpend?: bigint;
  /** Transactions of published evidence, by hash, with where. None of them is signed again. */
  recorded?: ReadonlyMap<Hex, string>;
  report?: (event: ProveEvent) => void;
  sleep?: (ms: number) => Promise<void>;
}
