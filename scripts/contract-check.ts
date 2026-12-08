/**
 * Compiles one of our check contracts and calls its `run()` in one read-only call.
 *
 *   npm run check:contracts    contracts/test/QuotaSponsorChecks.sol, on the node
 */
import { join } from 'node:path';
import { decodeFunctionResult, encodeFunctionData, type Hex } from 'viem';
import { createRpc, type Rpc, WontpayError } from '../src/core/index.ts';
import { compileSource } from '../src/node/policy.ts';

/** An address with nothing at it, where the check contract is laid for one call. */
const SPARE = '0x00000000000000000000000000000000776f6e74';

export async function runContract(rpc: Rpc, file: string, name: string): Promise<unknown> {
  const path = join(import.meta.dirname, '..', file);
  const contract = compileSource(path).contracts?.[path]?.[name];
  const runtime = contract?.evm?.deployedBytecode?.object;
  if (!contract?.abi || !runtime) throw new Error(`${name} was not compiled`);
  const data = encodeFunctionData({ abi: contract.abi, functionName: 'run' });
  const head = (await rpc.result('eth_getBlockByNumber', ['latest', false])) as { number: Hex };
  const overrides = { [SPARE]: { code: `0x${runtime}` } };
  const params = [{ to: SPARE, data, gas: '0xe4e1c0' }, head.number, overrides];
  const result = (await rpc.result('eth_call', params)) as Hex;
  return decodeFunctionResult({ abi: contract.abi, functionName: 'run', data: result });
}

export const CHECKS = 'contracts/test/QuotaSponsorChecks.sol';

/** What a scenario file cannot say about QuotaSponsor. True when every check passed. */
export async function contractChecks(rpc: Rpc, out: (line: string) => void): Promise<boolean> {
  const [checks, failed] = (await runContract(rpc, CHECKS, 'QuotaSponsorChecks')) as [
    bigint,
    string[],
  ];
  for (const what of failed) out(`FAILED: ${what}`);
  out(
    `QuotaSponsor, run on ${rpc.host} in one read-only call: ${checks} checks, ${failed.length} failed. Nothing was sent.`,
  );
  return checks > 0n && failed.length === 0;
}

if (import.meta.main) {
  const url = process.env.WONTPAY_RPC_URL;
  const say = (line: string) => process.stdout.write(`${line}\n`);
  const rpc = createRpc({ ...(url === undefined ? {} : { url }), onWait: (_ms, why) => say(why) });
  try {
    process.exitCode = (await contractChecks(rpc, say)) ? 0 : 1;
  } catch (error) {
    if (!(error instanceof WontpayError)) throw error;
    say(error.message);
    process.exitCode = error.kind === 'rpc' ? 4 : 3;
  }
}
