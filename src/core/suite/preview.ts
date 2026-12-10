/**
 * A sponsor's own read-only preview of its decision. The organizers' ChallengeSponsor has one:
 * `checkPayment(ctx)` returns a decision (0 approves, the others name the reason), the quota that
 * would be set aside, and what remains. It is a `view`, so it skips what `willPay` does when it
 * approves, and cannot know that `willPay` runs out of gas at a low limit. It therefore never
 * replaces the node's answer: it is read next to it, and any disagreement is said.
 */
import { type Address, decodeAbiParameters, encodeFunctionData, type Hex } from 'viem';
import type { PaymentContext } from '../context/payment-context.ts';
import type { Outcome } from '../outcome/types.ts';
import { readCall } from '../rpc/call.ts';
import type { Rpc } from '../rpc/rpc.ts';
import type { GasFinding } from '../simulate/gas.ts';
import type { PreviewView } from './types.ts';

/** ChallengeSponsor's `Decision` enum, in order. Index 0 is the only approval. */
export const KIT_DECISIONS = [
  'Approved',
  'Paused',
  'WrongChain',
  'SenderMismatch',
  'NotSingleCall',
  'WrongTarget',
  'NonZeroValue',
  'WrongSelector',
  'GasLimitTooHigh',
  'InsufficientBudget',
] as const;

const previewAbi = (name: string) =>
  [
    {
      type: 'function',
      name,
      stateMutability: 'view',
      inputs: [
        {
          name: 'ctx',
          type: 'tuple',
          components: [
            { name: 'chainId', type: 'uint256' },
            { name: 'sender', type: 'address' },
            { name: 'nonce', type: 'uint64' },
            { name: 'gasLimit', type: 'uint64' },
            { name: 'maxFeePerGas', type: 'uint256' },
            { name: 'effectivePriorityFeePerGas', type: 'uint256' },
            {
              name: 'calls',
              type: 'tuple[]',
              components: [
                { name: 'to', type: 'address' },
                { name: 'value', type: 'uint256' },
                { name: 'data', type: 'bytes' },
              ],
            },
            { name: 'payerData', type: 'bytes' },
          ],
        },
      ],
      outputs: [
        { name: 'decision', type: 'uint8' },
        { name: 'reserveWei', type: 'uint256' },
        { name: 'remainingWei', type: 'uint256' },
      ],
    },
  ] as const;

export interface SponsorPreview {
  /** The decision number the sponsor returned. */
  decision: number;
  /** Its name, from the scenario's `preview.decisions` or the kit's list; the number if unnamed. */
  name: string;
  approved: boolean;
  /** What the sponsor says it would set aside, and what would remain. */
  reserve: bigint;
  remaining: bigint;
  /** Against the node's verdict: `unclear` where the node gave none to compare. */
  agrees: 'agree' | 'disagree' | 'unclear';
  /** One plain sentence. */
  note: string;
}

/** The raw answer of the preview for one request; null if the sponsor does not answer like this. */
export async function readPreview(
  rpc: Rpc,
  view: PreviewView,
  context: PaymentContext,
  at: Hex,
): Promise<{ decision: number; reserve: bigint; remaining: bigint } | null> {
  const abi = previewAbi(view.functionName);
  const data = encodeFunctionData({
    abi,
    functionName: view.functionName,
    args: [{ ...context, effectivePriorityFeePerGas: context.maxPriorityFeePerGas }],
  });
  const got = readCall(await rpc.request('eth_call', [{ to: view.target, data }, at]));
  if (got.kind !== 'ok' || got.data.length !== 2 + 64 * 3) return null;
  const [decision, reserve, remaining] = decodeAbiParameters(
    [{ type: 'uint256' }, { type: 'uint256' }, { type: 'uint256' }],
    got.data,
  );
  if (decision > 255n) return null;
  return { decision: Number(decision), reserve, remaining };
}

/**
 * Puts the preview next to the node's verdict. `refusedByNode`: the node's sponsored simulation
 * says the sponsor does not approve; `approvedByNode`: it approves (the call may still revert).
 */
export function comparePreview(
  raw: { decision: number; reserve: bigint; remaining: bigint },
  view: PreviewView,
  node: { outcome: Outcome; detail: string; finding: GasFinding | null },
  format: (wei: bigint) => string,
): SponsorPreview {
  const name = view.decisions[raw.decision] ?? `decision ${raw.decision}`;
  const approved = raw.decision === 0;
  const says = approved
    ? `The sponsor's own preview says ${name}, reserving ${format(raw.reserve)}`
    : `The sponsor's own preview says ${name}`;
  const approvedByNode =
    node.outcome === 'success' ||
    node.outcome === 'app-revert' ||
    node.outcome === 'call-out-of-gas';
  const refusedByNode = node.outcome === 'refused';
  let agrees: SponsorPreview['agrees'] = 'unclear';
  let note: string;
  if (approvedByNode) {
    agrees = approved ? 'agree' : 'disagree';
    note = approved
      ? `${says}, and the node agrees: the sponsor approves.`
      : `${says}, but the node's simulation says the sponsor approves.`;
  } else if (refusedByNode) {
    agrees = approved ? 'disagree' : 'agree';
    if (!approved) note = `${says}, and the node agrees: the request is refused.`;
    else if (node.finding?.cause === 'sponsor-check') {
      note = `${says}, but on the node willPay runs out of gas at this limit: the request would be refused and the sender pays.`;
    } else {
      note = `${says}, but the node's simulation refuses it: ${node.detail}.`;
    }
  } else if (node.outcome === 'rejected') {
    agrees = 'unclear';
    note = `${says}, but the node would not take this transaction at all, so there is no sponsor decision to compare: ${node.detail}.`;
  } else {
    note = `${says}; the node gave no verdict to compare it with.`;
  }
  return {
    decision: raw.decision,
    name,
    approved,
    reserve: raw.reserve,
    remaining: raw.remaining,
    agrees,
    note,
  };
}

/** Where a preview is read: the declared `preview` section, or the kit's shape found by its quota getter. */
export const kitPreview = (target: Address): PreviewView => ({
  target,
  functionName: 'checkPayment',
  decisions: KIT_DECISIONS,
  found: true,
});
