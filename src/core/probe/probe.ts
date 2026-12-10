/**
 * Takes one request a scenario expects to be approved, changes one thing at a time, and records what
 * the node answers. It says what the policy reacts to and where its limits are; it does not say
 * whether that is right. Everything is simulation at one block: nothing is sent.
 *
 * Every line it reports is a step of the scenario it writes, and is judged by the same code that
 * `check` runs on that file.
 */
import { type Address, getAddress, type Hex, pad } from 'viem';
import type { PaymentContext } from '../context/payment-context.ts';
import { CannotJudgeError, InputError } from '../errors.ts';
import type { Outcome, Payer } from '../outcome/types.ts';
import { createRpc, type Rpc } from '../rpc/rpc.ts';
import type { RpcResponse } from '../rpc/transport.ts';
import type { PolicyArtifact } from '../setup/types.ts';
import { runSequence, type SequenceStep } from '../simulate/sequence.ts';
import { type CheckReport, check, prepare, type StepReport } from '../suite/check.ts';
import { resolveFee } from '../suite/fee.ts';
import { parseSuite } from '../suite/parse.ts';
import type { Fee, Suite, SuiteStep } from '../suite/types.ts';
import { type Draft, type Expected, type Spec, writeScenario } from './scenario.ts';
import { type Axis, search } from './search.ts';

export interface ProbeOptions {
  /** Which step of the file, from 1; default: the only one expected to succeed. */
  step?: number;
  /** A second account, who takes no part in the request. */
  third?: Address;
  policy?: PolicyArtifact;
  /** The policy's path as the written file should name it. */
  policyPath?: string;
  selfTestPayer?: Address;
}

export type FieldName = 'gas' | 'maxFeePerGas' | 'maxPriorityFeePerGas' | 'value';

export interface ProbeLine {
  /** Number of the step in the written file; null if it could not be written there. */
  step: number | null;
  label: string;
  kind: 'sponsored' | 'claim';
  outcome: Outcome;
  payer: Payer;
  /** willPay's answer, for a direct call. */
  returns: boolean | null;
  /** Accounts that take no part in this step, with what their quota would change by. */
  bystanders: { name: string; change: bigint | null }[];
  /** What eth_call says in the two fee forms; null for a direct call. */
  forms: { maxFee: Outcome; gasPrice: Outcome } | null;
}

export interface Boundary {
  field: FieldName;
  approved: { from: bigint; to: bigint }[];
  ceiling: bigint;
  settled: boolean;
  /** The steps at the edges of the approved values. */
  edges: (ProbeLine & { value: bigint })[];
}

export interface ProbeReport {
  source: string;
  step: { index: number; name: string };
  sponsor: Address;
  /** Set when the sponsor is a policy that is not deployed. */
  contract: string | null;
  block: bigint;
  baseFee: bigint;
  account: { name: string; address: Address; quota: bigint | 'unreadable' | null };
  third: { name: string; address: Address };
  /** false: nothing can be concluded, and `reason` says why. */
  concluded: boolean;
  reason: string | null;
  /** The request as written, and the change it makes to the account's own quota. */
  request: (ProbeLine & { quotaChange: bigint | null }) | null;
  variants: ProbeLine[];
  claims: ProbeLine[];
  boundaries: Boundary[];
  /** A third account claims the request, then the account sends it. */
  sequence: ProbeLine[];
  /** Facts that follow from the lines above. */
  notes: string[];
  cannotKnow: string[];
  /** The generated files; null when nothing was concluded. */
  scenario: string | null;
  claimScenario: string | null;
}

const THIRD: Address = '0x2222222222222222222222222222222222222222';
const SPARE: Address = '0x5555555555555555555555555555555555555555';
const OTHER_TARGET: Address = '0x4444444444444444444444444444444444444444';
const NEXT_TARGET: Address = '0x3333333333333333333333333333333333333333';
const MAX_UINT64 = 2n ** 64n - 1n;
const MAX_FEE = 2n ** 96n;
/** Above this a sponsored request might not fit a block, so the value is only claimed. */
const MAX_SENT_GAS = 15_000_000n;
/** The search's eth_call stays about this large. */
const SEARCH_CALL_GAS = 19_000_000n;

const FIELDS: FieldName[] = ['gas', 'maxFeePerGas', 'maxPriorityFeePerGas', 'value'];
const FIELD_WORDS: Record<FieldName, string> = {
  gas: 'gas limit',
  maxFeePerGas: 'maxFeePerGas',
  maxPriorityFeePerGas: 'tip',
  value: 'value',
};

/** Remembers every answer, so one block is seen throughout and nothing is asked twice. */
function pinned(rpc: Rpc): Rpc {
  const known = new Map<string, RpcResponse>();
  return createRpc({
    // The wrapped Rpc already paces and retries.
    budget: { requests: Number.MAX_SAFE_INTEGER, windowMs: 1 },
    retries: 0,
    transport: {
      host: rpc.host,
      async send(method, params) {
        const key = JSON.stringify([method, params]);
        const found = known.get(key) ?? (await rpc.request(method, params));
        known.set(key, found);
        return found;
      },
    },
  });
}

function chooseStep(suite: Suite, wanted: number | undefined): number {
  const expected = suite.steps.flatMap((s, i) =>
    s.expect.outcome === 'success' && !s.willPay ? [i + 1] : [],
  );
  const index = wanted ?? (expected.length === 1 ? (expected[0] as number) : undefined);
  if (index === undefined) {
    throw new InputError(
      `${suite.source}: name the request to probe with --step. Sponsored steps expected to succeed: ${expected.join(', ') || 'none'}.`,
    );
  }
  const step = suite.steps[index - 1];
  if (!step) throw new InputError(`--step must be 1 to ${suite.steps.length}.`);
  if (step.willPay) throw new InputError(`Step ${index} is a direct call; probe a sponsored one.`);
  return index;
}

function worded(field: FieldName, value: bigint): string {
  if (field === 'gas') return value.toLocaleString('en-US');
  if (value !== 0n && value % 1_000_000_000n === 0n) return `${value / 1_000_000_000n} gwei`;
  return `${value.toLocaleString('en-US')} wei`;
}

const included = (outcome: Outcome) =>
  outcome === 'success' || outcome === 'app-revert' || outcome === 'call-out-of-gas';

function line(spec: Spec, got: StepReport, step: number | null): ProbeLine {
  return {
    step,
    label: spec.label,
    kind: spec.claim ? 'claim' : 'sponsored',
    outcome: got.outcome,
    payer: got.payer,
    returns: got.willPay?.returns ?? null,
    bystanders: (got.watched ?? []).map(({ name, change }) => ({ name, change })),
    forms: got.forms
      ? { maxFee: got.forms.maxFee.outcome, gasPrice: got.forms.gasPrice.outcome }
      : null,
  };
}

/** A line can go into the file only if the node's answer, and every bystander's, is known. */
const definite = (got: StepReport) =>
  got.outcome !== 'undetermined' && (got.watched ?? []).every((w) => w.change !== null);

const expectedOf = (got: StepReport): Expected => ({
  outcome: got.outcome,
  payer: got.payer,
  returns: got.willPay?.returns ?? null,
  moves: Object.fromEntries(
    (got.watched ?? []).flatMap((w) => (w.change ? [[w.name, w.change]] : [])),
  ),
});

export async function probe(
  rpc: Rpc,
  input: string,
  suite: Suite,
  options: ProbeOptions = {},
): Promise<ProbeReport> {
  const index = chooseStep(suite, options.step);
  const base = suite.steps[index - 1] as SuiteStep;
  const account = suite.accounts[base.from] as Address;

  const thirdAddress =
    options.third ??
    suite.accounts.third ??
    (account === THIRD || suite.sponsor.address === THIRD ? SPARE : THIRD);
  if (thirdAddress === account) throw new InputError('The third account must be another account.');
  const third = { name: 'third', address: getAddress(thirdAddress) };
  const accounts = { ...suite.accounts, third: third.address };
  const watch = suite.quota ? [...new Set([...suite.watch, base.from])] : [];

  const reads = pinned(rpc);
  // The file's own quota view is what a probe watches: it asks the sponsor for none besides.
  const checkOptions = {
    detectQuota: false,
    ...(options.policy ? { policy: options.policy } : {}),
    ...(options.selfTestPayer ? { selfTestPayer: options.selfTestPayer } : {}),
  };
  const comment = (block: bigint, baseFee: bigint) => [
    `Generated by wontpay's probe command from ${suite.source}, step ${index}, at block ${block} (base fee ${baseFee} wei).`,
    'Every expectation is what the node answered then. A limit that depends on a quota holds for',
    "that period and the account's remaining quota.",
    'A "moves" entry is a bystander whose quota DID move. Delete it to make check fail on it.',
  ];
  let heading: string[] = [];
  const draft = (steps: Spec[], order: Draft['order'], expected?: Expected[]): string =>
    writeScenario(input, options.policyPath ?? null, {
      comment: heading,
      name: `Probe of "${base.name}"${order === 'sequential' ? ': claimed by a third, then sent' : ''}`,
      order,
      watch,
      accounts,
      steps,
      ...(expected ? { expected } : {}),
    });
  const parsed = (text: string) => parseSuite(text, { source: suite.source });
  // Variants are judged without asking about gas again: the search itself moves the gas limit.
  const judge = (text: string, diagnoseGas = false) =>
    check(reads, parsed(text), { ...checkOptions, diagnoseGas });

  const request: Spec = {
    label: 'unchanged',
    from: base.from,
    to: base.to,
    value: base.value,
    data: base.data,
    payerData: base.payerData,
    gas: base.gas,
    maxFeePerGas: base.maxFeePerGas,
    maxPriorityFeePerGas: base.maxPriorityFeePerGas,
  };

  // The request alone first: nothing else is asked if it cannot even be included.
  const alone = await judge(draft([request], 'independent'), true);
  const first = alone.steps[0] as StepReport;
  const { block } = alone;
  heading = comment(block.number, block.baseFee);
  const sender = alone.accounts[base.from] as CheckReport['accounts'][string];

  const report: ProbeReport = {
    source: suite.source,
    step: { index, name: base.name },
    sponsor: suite.sponsor.address,
    contract: alone.overlay?.contract ?? null,
    block: block.number,
    baseFee: block.baseFee,
    account: { name: base.from, address: account, quota: sender.quota },
    third,
    concluded: false,
    reason: null,
    request: null,
    variants: [],
    claims: [],
    boundaries: [],
    sequence: [],
    notes: [],
    cannotKnow: [
      'One field was changed at a time: combinations were not tried.',
      'Between two values tried with the same answer nothing is known: one threshold per change is assumed.',
      'Targets, selectors, accounts and payerData the probe was not given stay unknown: it cannot discover an allowlist.',
      "Limits that depend on time or earlier use hold for this block and this account's remaining quota.",
      ...(suite.quota ? [] : ['The file has no quota view, so no account was watched.']),
    ],
    scenario: null,
    claimScenario: null,
  };
  if (first.gas.finding !== null) {
    report.reason = `The request itself fails because of its gas limit, so probing its other fields would say nothing: ${first.gas.finding.summary}`;
    return report;
  }
  if (first.outcome === 'rejected' || first.outcome === 'undetermined') {
    report.reason = `The request itself gets no answer from the policy: ${first.outcome}, ${first.detail}.`;
    return report;
  }
  const approved = included(first.outcome);

  // ---------- the numeric fields, searched with willPay ----------
  const stage = await prepare(reads, parsed(draft([request], 'independent')), checkOptions);
  const resolve = (fee: Fee) => resolveFee(fee, block);
  const context: PaymentContext = {
    chainId: suite.chainId,
    sender: account,
    nonce: sender.nonce,
    gasLimit: base.gas,
    maxFeePerGas: resolve(base.maxFeePerGas),
    maxPriorityFeePerGas: resolve(base.maxPriorityFeePerGas),
    calls: [{ to: base.to, value: base.value, data: base.data }],
    payerData: base.payerData,
  };
  const withField = (field: FieldName, value: bigint): PaymentContext => {
    if (field === 'gas') return { ...context, gasLimit: value };
    if (field === 'value') {
      return { ...context, calls: [{ to: base.to, value, data: base.data }] };
    }
    return { ...context, [field]: value };
  };
  const axes: Axis[] = FIELDS.map((field) => ({
    base:
      field === 'gas'
        ? context.gasLimit
        : field === 'value'
          ? base.value
          : (context[field] as bigint),
    ceiling: field === 'gas' ? MAX_UINT64 : MAX_FEE,
  }));
  const executionGas = base.gas < 300_000n ? base.gas : 300_000n;
  // tx.gasprice of the request as written. A value that would change it is re-checked as a step.
  const tipped = block.baseFee + context.maxPriorityFeePerGas;
  // biome-ignore lint/complexity/useMathMinMax: these are bigint, which Math.min rejects.
  const gasPrice = context.maxFeePerGas < tipped ? context.maxFeePerGas : tipped;
  const batch = Number(SEARCH_CALL_GAS / (executionGas + 200_000n));

  const found = await search(
    axes,
    async (questions) => {
      const steps: SequenceStep[] = questions.map(({ axis, value }) => ({
        // Only willPay's answer matters here: the call that would follow is left empty.
        request: {
          from: account,
          to: account,
          data: '0x',
          value: 0n,
          gas: executionGas,
          payer: suite.sponsor.address,
          payerData: '0x',
        },
        context: withField(FIELDS[axis] as FieldName, value),
        quota: null,
      }));
      const ran = await runSequence(
        stage.sim,
        steps,
        { carry: false, gasPrice, rootBalance: sender.balance },
        stage.at,
      );
      if (!('ran' in ran)) {
        throw new CannotJudgeError(
          `The search could not run on this endpoint: ${ran.unavailable}.`,
        );
      }
      return ran.ran.map((r) => r.outcome !== 'refused');
    },
    batch,
  );

  // The search asks willPay in its own way. It is believed only if it agrees with the node.
  const faithful = found.every((f) => f.atBase === approved);
  if (!faithful) {
    report.notes.push(
      "No limits are given: asked the search's way, willPay does not answer the unchanged request as the node does.",
    );
  }
  // Approving only a zero (no gas, no fee) is approving nothing.
  const some = found.some((f) => f.approved.some((r) => r.to > 0n));
  if (!approved && (!faithful || !some)) {
    report.reason = `The policy approved nothing the probe tried for ${base.from}. Probe with an account it serves.`;
    return report;
  }

  // ---------- one change at a time ----------
  const named = (address: Address): Hex => pad(address.toLowerCase() as Hex);
  const target = base.to === OTHER_TARGET ? NEXT_TARGET : OTHER_TARGET;
  const selector = base.data.startsWith('0xdeadbeef') ? 'feedface' : 'deadbeef';
  const variants: Spec[] = approved
    ? [
        { ...request, label: 'another target', to: target },
        {
          ...request,
          label: 'another selector',
          data: `0x${selector}${base.data.slice(10)}` as Hex,
        },
        { ...request, label: 'payerData names third', payerData: named(third.address) },
        { ...request, label: 'sent by third', from: 'third' },
        {
          ...request,
          label: `sent by third, payerData names ${base.from}`,
          from: 'third',
          payerData: named(account),
        },
      ]
    : [];

  const txGas = base.gas > 200_000n ? base.gas : 200_000n;
  const claim = (label: string, extra: Partial<NonNullable<Spec['claim']>> = {}): Spec => ({
    ...request,
    label,
    claim: { txGas, ...extra },
  });
  const call = { to: base.to, value: base.value, data: base.data };
  const claimedByThird: Spec = {
    ...claim('claimed by third', { sender: base.from }),
    from: 'third',
  };
  const claims: Spec[] = approved
    ? [
        claim('claimed unchanged'),
        claim('claimed with chain ID 1', { chainId: 1n }),
        claim(`claimed with nonce ${sender.nonce + 1000n}`, { nonce: sender.nonce + 1000n }),
        claim('claimed with no call', { calls: [] }),
        claim('claimed with two calls', { calls: [call, call] }),
        claimedByThird,
      ]
    : [];

  // ---------- the edges of the approved values, as steps of their own ----------
  const sendable = (field: FieldName, value: bigint): boolean => {
    if (field === 'gas') return value >= 21_000n && value <= MAX_SENT_GAS;
    if (field === 'value') return value <= sender.balance;
    if (field === 'maxFeePerGas') {
      const maximum = alone.vault.maxGasPrice;
      return (
        value >= block.baseFee &&
        value >= context.maxPriorityFeePerGas &&
        (maximum === null || value <= maximum)
      );
    }
    // A tip changes the effective price, which would make quota changes incomparable.
    return value === 0n;
  };
  const edgeSpecs: { field: number; value: bigint; spec: Spec }[] = [];
  for (const [i, field] of FIELDS.entries()) {
    const ranges = found[i];
    const axis = axes[i] as Axis;
    if (!faithful || !ranges?.settled) continue;
    const values = ranges.approved.flatMap(({ from, to }) => [
      ...(from > 0n ? [from - 1n, from] : []),
      ...(to < axis.ceiling ? [to, to + 1n] : []),
    ]);
    for (const value of new Set(values)) {
      if (value === axis.base) continue;
      const changed: Spec = {
        ...request,
        label: `${FIELD_WORDS[field]} ${worded(field, value)}`,
        [field]: value,
      };
      const spec: Spec = sendable(field, value)
        ? changed
        : { ...changed, label: `claimed with ${changed.label}`, claim: { txGas } };
      edgeSpecs.push({ field: i, value, spec });
    }
  }

  const specs = [request, ...variants, ...claims, ...edgeSpecs.map((e) => e.spec)];
  const all = await judge(draft(specs, 'independent'));
  const kept = specs.filter((_, i) => definite(all.steps[i] as StepReport));
  const numberOf = new Map(kept.map((spec, i) => [spec, i + 1]));
  const lineOf = (spec: Spec) =>
    line(spec, all.steps[specs.indexOf(spec)] as StepReport, numberOf.get(spec) ?? null);

  const written = async (steps: Spec[], got: StepReport[], order: Draft['order']) => {
    const text = draft(
      steps,
      order,
      got.map((g) => expectedOf(g)),
    );
    // The file as written must pass: the same questions, so nothing new is asked.
    const again = await judge(text);
    if (again.passed !== again.steps.length) {
      const wrong = again.steps.filter((s) => s.result !== 'pass');
      throw new CannotJudgeError(
        `The generated file does not reproduce the probe: ${wrong.map((s) => `"${s.name}": ${s.mismatches.join('; ')}`).join(' | ')}`,
      );
    }
    return text;
  };
  report.scenario = await written(
    kept,
    kept.map((spec) => all.steps[specs.indexOf(spec)] as StepReport),
    'independent',
  );

  const own = (all.steps[0] as StepReport).quota;
  report.concluded = true;
  report.request = {
    ...lineOf(request),
    quotaChange: own === null || own === 'unreadable' ? null : own.change,
  };
  report.variants = variants.map(lineOf);
  report.claims = claims.map(lineOf);
  report.boundaries = FIELDS.flatMap((field, i) => {
    const ranges = found[i];
    if (!faithful || !ranges) return [];
    return [
      {
        field,
        approved: ranges.approved,
        ceiling: (axes[i] as Axis).ceiling,
        settled: ranges.settled,
        edges: edgeSpecs
          .filter((e) => e.field === i)
          .map((e) => ({ ...lineOf(e.spec), value: e.value })),
      },
    ];
  });

  // ---------- a third claims the request, then the account sends it ----------
  if (approved) {
    const pair = [claimedByThird, request];
    const ran = await judge(draft(pair, 'sequential'));
    if (ran.steps.every(definite)) {
      report.claimScenario = await written(pair, ran.steps, 'sequential');
      report.sequence = pair.map((spec, i) => line(spec, ran.steps[i] as StepReport, i + 1));
    } else {
      report.notes.push('What happens after a third claims the request could not be established.');
    }
  }

  report.notes.push(...facts(report, approved));
  return report;
}

/** Statements that follow from the lines, with no judgement of the policy. */
function facts(report: ProbeReport, approved: boolean): string[] {
  const notes: string[] = [];
  const lines = [
    ...(report.request ? [report.request] : []),
    ...report.variants,
    ...report.boundaries.flatMap((b) => b.edges),
  ];
  const trusting = (form: 'maxFee' | 'gasPrice') =>
    lines.flatMap((l) =>
      l.outcome === 'refused' && l.forms?.[form] === 'success' && l.step !== null ? [l.step] : [],
    );
  for (const [form, words] of [
    ['maxFee', 'maxFeePerGas'],
    ['gasPrice', 'gasPrice'],
  ] as const) {
    const steps = trusting(form);
    if (steps.length > 0) {
      notes.push(
        `Step(s) ${steps.join(', ')}: refused, yet eth_call in the ${words} form says success. A client that trusts that form would send, and a refused sender pays.`,
      );
    }
  }
  if (!approved) {
    for (const [field, floor, what] of [
      ['maxFeePerGas', report.baseFee, `the base fee is ${worded('maxFeePerGas', report.baseFee)}`],
      ['gas', 21_000n, 'a transaction needs at least 21,000'],
    ] as const) {
      const boundary = report.boundaries.find((b) => b.field === field);
      const most = boundary?.approved.at(-1)?.to;
      if (boundary?.settled && most !== undefined && most < floor) {
        notes.push(
          `With the other fields as written, no request the node would include is approved: every approved ${FIELD_WORDS[field]} found is at most ${worded(field, most)}, and ${what}.`,
        );
      }
    }
  }
  for (const boundary of report.boundaries) {
    for (const edge of boundary.edges) {
      const said =
        edge.kind === 'claim'
          ? edge.returns
          : included(edge.outcome)
            ? true
            : edge.outcome === 'refused'
              ? false
              : null;
      const searched = boundary.approved.some((r) => r.from <= edge.value && edge.value <= r.to);
      if (said === null || said === searched) continue;
      notes.push(
        `Step ${edge.step ?? '-'}: the node ${said ? 'approves' : 'refuses'} ${FIELD_WORDS[boundary.field]} ${edge.value} and the search found the opposite. Trust the step.`,
      );
    }
  }
  const thirds = [...report.variants, ...report.claims].filter((l) => l.label.includes('by third'));
  if (thirds.some((l) => l.outcome === 'rejected')) {
    notes.push(
      `The lines ${report.third.name} sends are rejected before the policy is asked (it must exist on chain and be able to pay): they say nothing about the policy. Pass --account third=<such an account>.`,
    );
  }
  const [plain, , nonce] = report.claims;
  if (plain && nonce && plain.returns !== nonce.returns) {
    notes.push(
      "willPay's answer depends on the nonce, and the node's sponsored simulation passes 0: set sponsor.usesNonce and probe again.",
    );
  }
  return notes;
}
