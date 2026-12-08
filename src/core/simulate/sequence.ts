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

/**
 * Code that answers `true`, laid over a spare address. A direct call is then a driver step whose
 * "sponsor" always approves and whose body is the call to `willPay`: it runs as an ordinary call,
 * so what it writes stays even when it returns false. The driver itself is unchanged.
 */
const APPROVE_ALL: { address: Address; code: Hex } = {
  address: '0x77706179000000000000000000000000000000d1',
  code: '0x600160005260206000f3',
};

export interface SequenceStep {
  request: SimRequest & { to: Address };
  context: PaymentContext;
  quota: { target: Address; data: Hex } | null;
  /** Run `willPay` as an ordinary call, not as the authorization of a sponsored request. */
  direct?: boolean;
  /** Gas this step needs beyond the usual margin, for a larger quota view. */
  extraGas?: bigint;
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
  const gas = steps.reduce(
    (sum, step) => sum + capped(step.request.gas) + 200_000n + (step.extraGas ?? 0n),
    1_000_000n,
  );
  const data = encodeFunctionData({
    abi: driverAbi,
    functionName: 'run',
    args: [
      steps.map(({ request, context, quota, direct }) => ({
        sender: request.from,
        sponsor: direct ? APPROVE_ALL.address : request.payer,
        willPay: willPayCalldata(context),
        to: direct ? request.payer : request.to,
        value: direct ? 0n : request.value,
        data: direct ? willPayCalldata(context) : request.data,
        gas: capped(request.gas),
        quotaTarget: quota?.target ?? ZERO,
        quotaCall: quota?.data ?? '0x',
      })),
      options.carry,
    ],
  });
  const overrides: Record<string, { code: Hex; balance?: Hex }> = {};
  for (const sender of senders) overrides[sender] = { code: DRIVER_CODE };
  if (steps.some((step) => step.direct)) {
    overrides[APPROVE_ALL.address] = { code: APPROVE_ALL.code };
  }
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
