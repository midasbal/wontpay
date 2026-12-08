import { type Address, type Hex, numberToHex } from 'viem';
import { IMPLEMENTATION_SLOT } from '../admission/state.ts';
import { ATLANTIC } from '../chain.ts';
import { CannotJudgeError } from '../errors.ts';
import { readCall } from './call.ts';
import { object, quantity } from './parse.ts';
import type { Rpc } from './rpc.ts';

/** Runtime code that returns the number of the block it runs in. */
const BLOCK_NUMBER: Hex = '0x4360005260206000f3';
/** Runtime code that returns false, and true, to any call. */
const ALWAYS_FALSE: Hex = '0x600060005260206000f3';
const ALWAYS_TRUE: Hex = '0x600160005260206000f3';
/** Runtime code that returns the EIP-1967 implementation slot, then slot 0xabc. */
const TWO_SLOTS: Hex = `0x7f${IMPLEMENTATION_SLOT.slice(2)}54600052610abc5460205260406000f3`;
const PROBE_SLOT: Hex = `0x${'abc'.padStart(64, '0')}`;
const PROBE_VALUE: Hex = `0x${'2a'.padStart(64, '0')}`;
const PROBE_SENDER: Address = '0x0000000000000000000000000000000077706179';

export interface SelfTestCheck {
  name: string;
  passed: boolean;
  detail: string;
}

export interface SelfTestReport {
  host: string;
  payer: Address;
  passed: boolean;
  checks: SelfTestCheck[];
}

export interface SelfTestOptions {
  chainId?: bigint;
  /** Needs a real funded vault: the node's funding check ignores storage overrides. */
  payer?: Address;
  /** A past block the caller is going to simulate at. */
  atBlock?: bigint;
  /** The caller is going to replace storage, as the overlay of an undeployed policy does. */
  storageOverride?: boolean;
}

export interface History {
  account: Address;
  blockNumber: bigint;
  /** Known from block data. */
  nonce: bigint;
}

/** Confirms that old state is really served and not silently replaced by newer state. */
export async function checkHistory(rpc: Rpc, history: History): Promise<SelfTestCheck> {
  const at = numberToHex(history.blockNumber);
  const nonce = quantity(
    await rpc.result('eth_getTransactionCount', [history.account, at]),
    'nonce',
  );
  return {
    name: 'historical state',
    passed: nonce === history.nonce,
    detail: `nonce at block ${history.blockNumber} is ${nonce}, block data implies ${history.nonce}`,
  };
}

export async function selfTest(rpc: Rpc, options: SelfTestOptions = {}): Promise<SelfTestReport> {
  const payer = options.payer ?? (ATLANTIC.faucetSponsor as Address);
  const checks: SelfTestCheck[] = [];
  const report = (): SelfTestReport => ({
    host: rpc.host,
    payer,
    passed: checks.every((check) => check.passed),
    checks,
  });

  const expectedChain = options.chainId ?? ATLANTIC.chainId;
  const chainId = quantity(await rpc.result('eth_chainId', []), 'chain id');
  checks.push({
    name: 'chain',
    passed: chainId === expectedChain,
    detail: `chain id ${chainId}, expected ${expectedChain}`,
  });
  if (chainId !== expectedChain) return report();

  const head = object(await rpc.result('eth_getBlockByNumber', ['latest', false]), 'block');
  const baseFee = numberToHex(quantity(head.baseFeePerGas, 'base fee'));
  const block = numberToHex(quantity(head.number, 'block number'));
  const forms = {
    'gasPrice form': { gasPrice: baseFee },
    'maxFeePerGas form': { maxFeePerGas: baseFee, maxPriorityFeePerGas: '0x0' },
  };

  // If the node ignored `payer` or the code override, "always false" would not revert.
  for (const [form, fees] of Object.entries(forms)) {
    for (const [stub, code, wanted] of [
      ['refusing', ALWAYS_FALSE, 'revert'],
      ['approving', ALWAYS_TRUE, 'ok'],
    ] as const) {
      const call = {
        from: PROBE_SENDER,
        to: PROBE_SENDER,
        data: '0x',
        value: '0x0',
        gas: '0x186a0',
        payer,
        type: '0x53',
        ...fees,
      };
      const got = readCall(await rpc.request('eth_call', [call, block, { [payer]: { code } }]));
      checks.push({
        name: `${stub} sponsor, ${form}`,
        passed: got.kind === wanted,
        detail: `expected ${wanted}, got ${got.kind === 'unknown' ? got.message : got.kind}`,
      });
    }
  }

  // Without this an overlay would run on the borrowed address's own storage, and a refusal for
  // want of any configuration would look like the policy's. The registry is a proxy, so its
  // implementation slot shows whether `state` replaced the storage or was only added to it.
  if (options.storageOverride) {
    const registry = ATLANTIC.sponsorRegistry;
    const override = { [registry]: { code: TWO_SLOTS, state: { [PROBE_SLOT]: PROBE_VALUE } } };
    const got = readCall(await rpc.request('eth_call', [{ to: registry }, block, override]));
    const wanted = `0x${'0'.repeat(64)}${PROBE_VALUE.slice(2)}`;
    checks.push({
      name: 'storage override',
      passed: got.kind === 'ok' && got.data === wanted,
      detail:
        got.kind === 'ok'
          ? got.data === wanted
            ? 'state replaces storage'
            : `state did not replace storage: read ${got.data}`
          : `got ${got.kind === 'unknown' ? got.message : got.kind}`,
    });
  }

  if (options.atBlock !== undefined) {
    const call = { to: PROBE_SENDER };
    const params = [call, numberToHex(options.atBlock), { [PROBE_SENDER]: { code: BLOCK_NUMBER } }];
    const got = readCall(await rpc.request('eth_call', params));
    const seen = got.kind === 'ok' ? BigInt(got.data) : null;
    checks.push({
      name: 'historical state',
      passed: seen === options.atBlock,
      detail: `a call at block ${options.atBlock} ran in block ${seen ?? 'unknown'}`,
    });
  }
  return report();
}

/** What the endpoint, or the chosen payer, lacks when a check fails. */
function lacking({ name, detail }: SelfTestCheck): string {
  if (detail.endsWith('got rejected')) return 'a self-test payer with a usable vault (--payer)';
  if (name === 'historical state') return 'state at past blocks';
  if (name === 'storage override') return 'storage overrides (`state`) in eth_call';
  if (name === 'chain') return 'the right chain';
  return '`payer` with code overrides in eth_call';
}

const kept = new WeakMap<Rpc, Map<string, SelfTestReport>>();

/**
 * From here on, a self-test this endpoint passed is not run again for the same question. For a
 * process that judges many files in a row; each command on its own always asks.
 */
export function keepSelfTests(rpc: Rpc): void {
  kept.set(rpc, new Map());
}

export async function requireSelfTest(
  rpc: Rpc,
  options: SelfTestOptions = {},
): Promise<SelfTestReport> {
  const known = kept.get(rpc);
  const { chainId, payer, atBlock, storageOverride } = options;
  const asked = [chainId, payer?.toLowerCase(), atBlock, storageOverride === true].join();
  const before = known?.get(asked);
  if (before) return before;
  const report = await selfTest(rpc, options);
  if (report.passed) {
    known?.set(asked, report);
    return report;
  }
  const failed = report.checks.filter((check) => !check.passed);
  const needs = [...new Set(failed.map(lacking))].join('; ');
  throw new CannotJudgeError(
    `Endpoint ${report.host} failed the self-test, so no verdict is given. Missing: ${needs}. (${failed.map((check) => `${check.name}: ${check.detail}`).join('; ')})`,
  );
}
