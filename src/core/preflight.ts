/**
 * What the node predicts, now, for one sponsored request. It is `check` on a scenario of one step
 * built in memory, so the judging is the same code. Nothing is signed or sent, and nothing here
 * says a send is safe: state can change before a transaction is included.
 */
import { type Address, getAddress, type Hex } from 'viem';
import type { AdmissionCheck, WaterLevel } from './admission/checks.ts';
import type { AccountState } from './admission/state.ts';
import { ATLANTIC } from './chain.ts';
import { InputError } from './errors.ts';
import type { Outcome, Payer } from './outcome/types.ts';
import type { Rpc } from './rpc/rpc.ts';
import type { SelfTestReport } from './rpc/self-test.ts';
import type { Authorization } from './simulate/calls.ts';
import type { GasFinding } from './simulate/gas.ts';
import { type CheckMethod, type CheckReport, check, type StepReport } from './suite/check.ts';
import { quotaView } from './suite/quota.ts';
import type { Suite } from './suite/types.ts';
import type { SponsoredTx } from './tx/sponsored.ts';

export interface PreflightRequest {
  from: Address;
  to: Address;
  /** The sponsor named as payer. */
  payer: Address;
  gas: bigint;
  data?: Hex;
  value?: bigint;
  payerData?: Hex;
  /** Default: the base fee of the block judged. */
  maxFeePerGas?: bigint;
  /** Default: 0. */
  maxPriorityFeePerGas?: bigint;
}

export interface PreflightOptions {
  /** A view of the sender's remaining quota, to see what the request would do to it. */
  quota?: { view: string; field?: string; to?: Address };
  /** Set if the policy's `willPay` reads `ctx.nonce`. */
  usesNonce?: boolean;
  /** The chain's constants, if known: then the vault's water level is checked too. */
  waterLevel?: WaterLevel;
  /** Judge at this past block instead of the latest. */
  block?: bigint;
  chainId?: bigint;
  selfTestPayer?: Address;
}

export interface Preflight {
  /** The node's prediction at `block`. */
  outcome: Outcome;
  payer: Payer;
  method: CheckMethod;
  detail: string;
  block: CheckReport['block'];
  /** Exactly what was judged: sign these fields, or judge again. */
  transaction: SponsoredTx;
  /**
   * `eth_estimateGas` with the payer. When the prediction is not a success it is asked at a limit
   * that lets the request run, and null means the node gave none.
   */
  gasEstimate: bigint | null;
  /**
   * Set when asking the node again at another gas limit showed the limit to be the cause of what
   * is predicted: what is wrong, and `suggestedGas`, a limit at which the node approves. Null
   * means gas was not shown to be the cause, not that it is sound.
   */
  gasFinding: GasFinding | null;
  /** gas x maxFeePerGas: the most a policy that reserves quota would set aside. */
  reservation: bigint;
  /** The node's simulation by fee form, and the call without a sponsor. */
  forms: NonNullable<StepReport['forms']>;
  feeFormsDisagree: boolean;
  /** `willPay` asked directly, where the node's forms cannot decide; otherwise null. */
  direct: Authorization | null;
  /** The rules that decide inclusion, each passed, failed or unknown. */
  admission: AdmissionCheck[];
  sender: AccountState;
  /** Present with `options.quota`. */
  quota: StepReport['quota'];
  caveats: string[];
  selfTest: SelfTestReport;
}

function address(value: string, what: string): Address {
  if (!/^0x[0-9a-fA-F]{40}$/.test(value)) throw new InputError(`${what} must be an address.`);
  return getAddress(value.toLowerCase());
}

function bytes(value: string, what: string): Hex {
  if (!/^0x([0-9a-fA-F]{2})*$/.test(value)) throw new InputError(`${what} must be 0x bytes.`);
  return value.toLowerCase() as Hex;
}

function amount(value: bigint, what: string, least = 0n): bigint {
  if (typeof value !== 'bigint' || value < least) {
    throw new InputError(`${what} must be a bigint of at least ${least}.`);
  }
  return value;
}

/** The one-step scenario `check` is given. Its expectation is not part of the answer. */
function suiteFor(request: PreflightRequest, options: PreflightOptions): Suite {
  const payer = address(request.payer, 'payer');
  let quota: Suite['quota'] = null;
  if (options.quota) {
    const { view, field, to } = options.quota;
    const read = quotaView(view, field, to === undefined ? payer : address(to, 'quota.to'));
    if (read === 'shape') {
      throw new InputError(
        'quota.view must look like "name(address) returns (uint256 remaining, ...)".',
      );
    }
    if (read === 'field') throw new InputError(`quota.view returns nothing named "${field}".`);
    quota = read;
  }
  return {
    source: 'preflight',
    name: 'preflight',
    chainId: options.chainId ?? ATLANTIC.chainId,
    sponsor: { address: payer, usesNonce: options.usesNonce === true },
    policy: null,
    order: 'independent',
    waterLevel: options.waterLevel ?? null,
    quota,
    watch: [],
    accounts: { sender: address(request.from, 'from') },
    steps: [
      {
        name: 'request',
        line: 0,
        from: 'sender',
        to: address(request.to, 'to'),
        value: amount(request.value ?? 0n, 'value'),
        data: bytes(request.data ?? '0x', 'data'),
        payerData: bytes(request.payerData ?? '0x', 'payerData'),
        gas: amount(request.gas, 'gas', 21_000n),
        maxFeePerGas:
          request.maxFeePerGas === undefined
            ? 'base'
            : amount(request.maxFeePerGas, 'maxFeePerGas'),
        maxPriorityFeePerGas: amount(request.maxPriorityFeePerGas ?? 0n, 'maxPriorityFeePerGas'),
        willPay: null,
        expect: { outcome: 'success', payer: null, quota: null },
      },
    ],
  };
}

export async function preflight(
  rpc: Rpc,
  request: PreflightRequest,
  options: PreflightOptions = {},
): Promise<Preflight> {
  const suite = suiteFor(request, options);
  const report = await check(rpc, suite, {
    ...(options.block === undefined ? {} : { block: options.block }),
    ...(options.selfTestPayer === undefined ? {} : { selfTestPayer: options.selfTestPayer }),
  });
  const judged = report.steps[0] as StepReport;
  const step = suite.steps[0] as Suite['steps'][number];
  const forms = judged.forms as Preflight['forms'];
  const { quota: _, ...sender } = report.accounts.sender as CheckReport['accounts'][string];
  return {
    outcome: judged.outcome,
    payer: judged.payer,
    method: judged.method,
    detail: judged.detail,
    block: report.block,
    transaction: {
      chainId: suite.chainId,
      nonce: sender.nonce,
      maxPriorityFeePerGas: judged.gas.maxPriorityFeePerGas,
      maxFeePerGas: judged.gas.maxFeePerGas,
      gas: step.gas,
      to: step.to,
      value: step.value,
      data: step.data,
      accessList: [],
      payer: suite.sponsor.address,
      payerData: step.payerData,
    },
    gasEstimate: judged.gas.estimate,
    gasFinding: judged.gas.finding,
    reservation: judged.gas.reservation,
    forms,
    feeFormsDisagree: judged.feeFormsDisagree,
    direct: judged.direct,
    admission: judged.admission,
    sender,
    quota: judged.quota,
    caveats: [
      ...report.caveats,
      `The nonce is the sender's at block ${report.block.number}: transactions still pending are not counted.`,
      ...(judged.feeFormsDisagree
        ? [
            `The node's answer depends on how the fee is written: ${forms.maxFee.outcome} in the maxFeePerGas form, ${forms.gasPrice.outcome} in the gasPrice form.`,
          ]
        : []),
      ...judged.admission
        .filter((rule) => rule.status === 'unknown')
        .map((rule) =>
          rule.detail.startsWith(rule.name)
            ? `Not checked: ${rule.detail}.`
            : `Not checked, ${rule.name}: ${rule.detail}.`,
        ),
      ...judged.caveats,
    ],
    selfTest: report.selfTest,
  };
}
