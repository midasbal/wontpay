/**
 * Runs ordered requests inside one read-only call, so that what one request writes is seen by the
 * next. See contracts/SequenceDriver.sol for what this is and is not.
 */
import {
  type Address,
  decodeFunctionResult,
  encodeFunctionData,
  type Hex,
  numberToHex,
  parseAbi,
} from 'viem';
import { type PaymentContext, willPayCalldata } from '../context/payment-context.ts';
import type { Outcome } from '../outcome/types.ts';
import { readCall } from '../rpc/call.ts';
import type { Rpc } from '../rpc/rpc.ts';
import { MAX_AUTHORIZATION_GAS, type SimRequest } from './calls.ts';
import { DRIVER_CODE } from './driver-code.ts';

export const driverAbi = parseAbi([
  'struct Step { address sender; address sponsor; bytes willPay; address to; uint256 value; bytes data; uint256 gas; address quotaTarget; bytes quotaCall; }',
  'struct Result { bool approved; bool bodyOk; bytes quotaBefore; bytes quotaAfter; }',
  'function run(Step[] steps, bool carry) returns (Result[])',
]);

const ZERO: Address = '0x0000000000000000000000000000000000000000';

export interface SequenceStep {
  request: SimRequest & { to: Address };
  context: PaymentContext;
  quota: { target: Address; data: Hex } | null;
}

export interface SequenceOutcome {
  outcome: Extract<Outcome, 'success' | 'app-revert' | 'refused'>;
  quotaBefore: Hex;
  quotaAfter: Hex;
}

export interface SequenceOptions {
  carry: boolean;
  gasPrice: bigint;
  /** Balance of the first sender, which also pays for this simulated call. */
  rootBalance: bigint;
}

export type SequenceRun = { ran: SequenceOutcome[] } | { unavailable: string };

export async function runSequence(
  rpc: Rpc,
  steps: readonly SequenceStep[],
  options: SequenceOptions,
  at: Hex,
): Promise<SequenceRun> {
  const root = steps[0]?.request.from;
  if (root === undefined) return { ran: [] };
  const senders = new Set(steps.map((step) => step.request.from));
  if (steps.some((step) => senders.has(step.request.payer))) {
    return { unavailable: 'a sender is also the sponsor' };
  }

  const capped = (gas: bigint) => (gas < MAX_AUTHORIZATION_GAS ? gas : MAX_AUTHORIZATION_GAS);
  const gas = steps.reduce((sum, step) => sum + capped(step.request.gas) + 200_000n, 1_000_000n);
  const data = encodeFunctionData({
    abi: driverAbi,
    functionName: 'run',
    args: [
      steps.map(({ request, context, quota }) => ({
        sender: request.from,
        sponsor: request.payer,
        willPay: willPayCalldata(context),
        to: request.to,
        value: request.value,
        data: request.data,
        gas: capped(request.gas),
        quotaTarget: quota?.target ?? ZERO,
        quotaCall: quota?.data ?? '0x',
      })),
      options.carry,
    ],
  });
  const overrides: Record<string, { code: Hex; balance?: Hex }> = {};
  for (const sender of senders) overrides[sender] = { code: DRIVER_CODE };
  overrides[root] = {
    code: DRIVER_CODE,
    balance: numberToHex(options.rootBalance + gas * options.gasPrice),
  };

  const call = {
    from: root,
    to: root,
    data,
    gas: numberToHex(gas),
    gasPrice: numberToHex(options.gasPrice),
  };
  const got = readCall(await rpc.request('eth_call', [call, at, overrides]));
  if (got.kind !== 'ok') {
    return { unavailable: got.kind === 'unknown' ? got.message : `the call ${got.kind}ed` };
  }
  const results = decodeFunctionResult({ abi: driverAbi, functionName: 'run', data: got.data });
  return {
    ran: results.map((r) => ({
      outcome: !r.approved ? 'refused' : r.bodyOk ? 'success' : 'app-revert',
      quotaBefore: r.quotaBefore,
      quotaAfter: r.quotaAfter,
    })),
  };
}
