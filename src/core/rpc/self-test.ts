import { type Address, type Hex, numberToHex } from 'viem';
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

export async function requireSelfTest(
  rpc: Rpc,
  options: SelfTestOptions = {},
): Promise<SelfTestReport> {
  const report = await selfTest(rpc, options);
  if (report.passed) return report;
  const failed = report.checks
    .filter((check) => !check.passed)
    .map((check) => `${check.name}: ${check.detail}`);
  throw new CannotJudgeError(
    `Endpoint ${report.host} failed the self-test, so no verdict is given. ${failed.join('; ')}`,
  );
}
