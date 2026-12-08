/** An undeployed policy: what a scenario declares, and the compiled contract it names. */
import type { Abi, Address, Hex } from 'viem';

export interface StorageEntry {
  label: string;
  slot: string;
  offset: number;
  type: string;
}

export interface StorageType {
  encoding: 'inplace' | 'mapping' | 'dynamic_array' | 'bytes';
  label: string;
  numberOfBytes: string;
  key?: string;
  value?: string;
  base?: string;
  members?: StorageEntry[];
}

/** The `storageLayout` output of the Solidity compiler. */
export interface StorageLayout {
  storage: StorageEntry[];
  types: Record<string, StorageType> | null;
}

export interface PolicyArtifact {
  contract: string;
  abi: Abi;
  creationCode: Hex;
  storageLayout: StorageLayout;
}

/** An argument as written in the file, with account names already replaced by addresses. */
export type ArgValue = string | ArgValue[];

export interface PolicySpec {
  /** Exactly one of the two, relative to the scenario file. */
  source: string | null;
  artifact: string | null;
  contract: string | null;
  /** Runs the constructor and every setup call. */
  owner: Address;
  constructorArgs: ArgValue[];
  setup: { call: string; args: ArgValue[]; line: number }[];
  /** Raw writes made after setup, for states that only time or past use would produce. */
  storage: { target: string; value: string; line: number }[];
  /** Further slots to copy, for storage the compiler's layout does not describe. */
  extraSlots: Hex[];
  line: number;
}

export interface CopiedVariable {
  name: string;
  type: string;
  /** Slots read back, and how many of them hold something. */
  read: number;
  set: number;
}

export interface OverlayReport {
  contract: string;
  /** Funded sponsor whose address and vault are borrowed. */
  borrowed: Address;
  owner: Address;
  runtimeBytes: number;
  codeHash: Hex;
  setupCalls: string[];
  /** Raw storage writes, spelled out: these are not something the owner functions did. */
  preset: string[];
  variables: CopiedVariable[];
  /** What is known to be missing from the copy. */
  notCopied: string[];
  /** Whether the registry's ERC-165 probes would pass, so that funds could be locked. */
  passesDepositProbes: boolean;
  warnings: string[];
}
