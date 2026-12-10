/**
 * Writes a probe's steps as a scenario file. The sponsor, quota and water level sections are copied
 * from the input as written; accounts and steps are written out with resolved addresses.
 */
import { type Address, formatUnits, type Hex } from 'viem';
import { isMap, isScalar, parseDocument } from 'yaml';
import { ATLANTIC } from '../chain.ts';
import type { Call } from '../context/payment-context.ts';
import type { Outcome, Payer } from '../outcome/types.ts';
import type { Fee } from '../suite/types.ts';

/** One request to put to the node: sponsored, or a direct call to willPay claiming it. */
export interface Spec {
  label: string;
  from: string;
  to: Address;
  value: bigint;
  data: Hex;
  payerData: Hex;
  gas: bigint;
  maxFeePerGas: Fee;
  maxPriorityFeePerGas: Fee;
  /** Set for a direct call: what differs from the request above. */
  claim?: {
    sender?: string;
    /** Gas limit of the ordinary transaction that carries the claim. */
    txGas: bigint;
    chainId?: bigint;
    nonce?: bigint;
    calls?: Call[];
  };
}

export interface Expected {
  outcome: Outcome;
  payer: Payer;
  returns: boolean | null;
  /** Watched accounts the node says would move. */
  moves: Record<string, bigint>;
}

export interface Draft {
  comment: string[];
  name: string;
  order: 'independent' | 'sequential';
  watch: string[];
  accounts: Record<string, Address>;
  steps: Spec[];
  /** In the order of `steps`; without it, placeholders that expect success. */
  expected?: Expected[];
}

const GWEI = 1_000_000_000n;

const fee = (value: Fee): string => (typeof value === 'bigint' ? amount(value) : value);

const amount = (wei: bigint): string =>
  wei !== 0n && wei % GWEI === 0n ? `${formatUnits(wei, 9)} gwei` : `${wei}`;

/** The input's own sections, with the policy path rewritten for where the file will live. */
function sections(input: string, policyPath: string | null) {
  const document = parseDocument(input, { intAsBigInt: true });
  const root = document.contents;
  const out = new Map<string, string>();
  if (!isMap(root)) return out;
  for (const pair of root.items) {
    const key = pair.key;
    const value = pair.value;
    if (!isScalar(key) || !key.range) continue;
    const name = String(key.value);
    if (!['chainId', 'sponsor', 'quota', 'waterLevel'].includes(name)) continue;
    const end = (value as { range?: [number, number, number] } | null)?.range?.[2];
    if (end === undefined) continue;
    let text = input.slice(key.range[0], end);
    if (name === 'sponsor' && policyPath !== null) {
      const policy = isMap(value) ? value.get('policy', true) : undefined;
      const path = isMap(policy)
        ? (policy.get('source', true) ?? policy.get('artifact', true))
        : undefined;
      if (isScalar(path) && path.range) {
        const [from, to] = path.range;
        text = input.slice(key.range[0], from) + JSON.stringify(policyPath) + input.slice(to, end);
      }
    }
    // Whole line comments belong to the input file, not to this one.
    const kept = text.split('\n').filter((line) => !/^\s*(#|$)/.test(line));
    out.set(name, kept.join('\n'));
  }
  return out;
}

export function writeScenario(input: string, policyPath: string | null, draft: Draft): string {
  const copied = sections(input, policyPath);
  const nameOf = (address: Address) =>
    Object.entries(draft.accounts).find(([, a]) => a === address)?.[0] ?? address;

  const step = (spec: Spec, i: number): string[] => {
    const lines = [`  - name: ${JSON.stringify(spec.label)}`, `    from: ${spec.from}`];
    const fees = [
      ...(spec.maxFeePerGas === 'base' ? [] : [['maxFeePerGas', fee(spec.maxFeePerGas)]]),
      ...(spec.maxPriorityFeePerGas === 'base' ||
      spec.maxPriorityFeePerGas === 'gasPrice' ||
      spec.maxPriorityFeePerGas !== 0n
        ? [['maxPriorityFeePerGas', fee(spec.maxPriorityFeePerGas)]]
        : []),
    ] as [string, string][];
    const { claim } = spec;
    if (!claim) {
      lines.push(`    to: ${nameOf(spec.to)}`);
      if (spec.value !== 0n) lines.push(`    value: ${amount(spec.value)}`);
      if (spec.data !== '0x') lines.push(`    data: ${spec.data}`);
      if (spec.payerData !== '0x') lines.push(`    payerData: ${spec.payerData}`);
      lines.push(`    gas: ${spec.gas}`, ...fees.map(([k, v]) => `    ${k}: ${v}`));
    } else {
      // The transaction's own fees are the base fee; the claim carries the fees probed.
      lines.push(`    gas: ${claim.txGas}`, '    willPay:');
      if (claim.sender !== undefined) lines.push(`      sender: ${claim.sender}`);
      if (claim.calls) {
        const calls = claim.calls.map(
          (c) => `{ to: ${nameOf(c.to)}, value: ${amount(c.value)}, data: ${c.data} }`,
        );
        lines.push(`      calls: [${calls.join(', ')}]`);
      } else {
        lines.push(`      to: ${nameOf(spec.to)}`);
        if (spec.value !== 0n) lines.push(`      value: ${amount(spec.value)}`);
        if (spec.data !== '0x') lines.push(`      data: ${spec.data}`);
      }
      if (spec.payerData !== '0x') lines.push(`      payerData: ${spec.payerData}`);
      lines.push(`      gas: ${spec.gas}`, ...fees.map(([k, v]) => `      ${k}: ${v}`));
      if (claim.chainId !== undefined) lines.push(`      chainId: ${claim.chainId}`);
      if (claim.nonce !== undefined) lines.push(`      nonce: ${claim.nonce}`);
    }
    const expected = draft.expected?.[i];
    const parts = [`outcome: ${expected?.outcome ?? 'success'}`];
    if (expected) {
      parts.push(`payer: ${expected.payer}`);
      if (claim && expected.returns !== null) parts.push(`returns: ${expected.returns}`);
      const moves = Object.entries(expected.moves).map(([name, wei]) => {
        const size = wei < 0n ? -wei : wei;
        return `${name}: "${wei < 0n ? '-' : ''}${formatUnits(size, 18)} ${ATLANTIC.symbol}"`;
      });
      if (moves.length > 0) parts.push(`moves: { ${moves.join(', ')} }`);
    }
    lines.push(`    expect: { ${parts.join(', ')} }`);
    return lines;
  };

  const lines = [
    ...draft.comment.map((line) => `# ${line}`),
    'version: 1',
    `name: ${JSON.stringify(draft.name)}`,
    ...(copied.has('chainId') ? [copied.get('chainId') as string] : []),
    copied.get('sponsor') ?? '',
    `order: ${draft.order}`,
    ...(copied.has('waterLevel') ? [copied.get('waterLevel') as string] : []),
    ...(copied.has('quota') ? [copied.get('quota') as string] : []),
    ...(draft.watch.length > 0 ? [`watch: [${draft.watch.join(', ')}]`] : []),
    'accounts:',
    ...Object.entries(draft.accounts).map(([name, address]) => `  ${name}: ${address}`),
    'steps:',
    ...draft.steps.flatMap(step),
  ];
  return `${lines.join('\n')}\n`;
}
