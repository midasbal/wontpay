/** The starting state of a scenario, in a form a later run can be compared with. */
import { type Address, type Hex, numberToHex } from 'viem';
import {
  type AccountState,
  IMPLEMENTATION_SLOT,
  readAccount,
  readVault,
  type VaultState,
} from '../admission/state.ts';
import { CannotJudgeError, InputError } from '../errors.ts';
import { hex, object, quantity } from '../rpc/parse.ts';
import type { Rpc } from '../rpc/rpc.ts';
import { findQuotaView, readQuota } from './quota.ts';
import type { Suite } from './types.ts';

export interface Snapshot {
  source: string;
  name: string;
  chainId: bigint;
  block: { number: bigint; hash: Hex; timestamp: bigint; baseFee: bigint };
  sponsor: {
    address: Address;
    codeHash: Hex;
    /** EIP-1967 implementation word; zero when the sponsor is not such a proxy. */
    implementation: Hex;
    vault: VaultState;
  };
  accounts: Record<string, AccountState & { quota: bigint | 'unreadable' | null }>;
}

export async function snapshot(
  rpc: Rpc,
  given: Suite,
  options: { block?: bigint; detectQuota?: boolean } = {},
): Promise<Snapshot> {
  let suite = given;
  if (suite.policy) {
    throw new InputError(
      'A snapshot needs a deployed sponsor; this file describes one that is not.',
    );
  }
  const chainId = quantity(await rpc.result('eth_chainId', []), 'chain id');
  if (chainId !== suite.chainId) {
    throw new CannotJudgeError(
      `The endpoint is on chain ${chainId}; the scenario is for ${suite.chainId}.`,
    );
  }
  const tag = options.block === undefined ? 'latest' : numberToHex(options.block);
  const header = object(await rpc.result('eth_getBlockByNumber', [tag, false]), 'block');
  const block = {
    number: quantity(header.number, 'block number'),
    hash: hex(header.hash, 'block hash'),
    timestamp: quantity(header.timestamp, 'timestamp'),
    baseFee: quantity(header.baseFeePerGas, 'base fee'),
  };
  const at = numberToHex(block.number);
  const address = suite.sponsor.address;
  const sponsorAccount = await readAccount(rpc, address, at);
  const implementation = hex(
    await rpc.result('eth_getStorageAt', [address, IMPLEMENTATION_SLOT, at]),
    'implementation slot',
  );
  const vault = await readVault(rpc, address, at);

  // `verify` takes a pack's own plan and must read exactly what the pack read, so only the
  // commands that look at a scenario as written ask the sponsor for a quota getter.
  const first = Object.values(suite.accounts)[0];
  if (options.detectQuota === true && !suite.quota && first) {
    const found = await findQuotaView(rpc, address, first, at);
    if (found) suite = { ...suite, quota: found };
  }

  const accounts: Snapshot['accounts'] = {};
  for (const [name, account] of Object.entries(suite.accounts)) {
    const state = await readAccount(rpc, account, at);
    const quota = suite.quota
      ? ((await readQuota(rpc, suite.quota, account, at)) ?? 'unreadable')
      : null;
    accounts[name] = { ...state, quota };
  }
  return {
    source: suite.source,
    name: suite.name,
    chainId,
    block,
    sponsor: { address, codeHash: sponsorAccount.codeHash, implementation, vault },
    accounts,
  };
}
