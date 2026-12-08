/** Scenario files (docs/SCENARIOS.md). Every problem is reported with its line and column. */
import { type Address, getAddress, type Hex, isHex, parseAbiItem, parseUnits } from 'viem';
import { isMap, isScalar, isSeq, LineCounter, type Node, parseDocument } from 'yaml';
import { ATLANTIC } from '../chain.ts';
import { InputError } from '../errors.ts';
import type { Outcome, Payer } from '../outcome/types.ts';
import type { Fee, QuotaExpectation, QuotaView, Suite, SuiteStep } from './types.ts';

const OUTCOMES: Outcome[] = ['success', 'app-revert', 'refused', 'rejected', 'undetermined'];
const PAYERS: Payer[] = ['sponsor', 'sender', 'nobody', 'undetermined'];
const NAME = /^[A-Za-z][A-Za-z0-9_]*$/;

export interface ParseOptions {
  /** Shown in messages. */
  source?: string;
  /** Addresses that override or fill the file's accounts. */
  accounts?: Record<string, string> | ((name: string) => string | undefined);
}

type Fields = Map<string, Node | null>;

/** wei, "<n> gwei" or "<n> PHRS", in wei; null when the text is none of these. */
export function parseAmount(text: string): bigint | null {
  const match = /^(\d[\d_]*)(\.\d+)?\s*(wei|gwei|PHRS)?$/.exec(text);
  const unit = match?.[3] ?? 'wei';
  if (!match || (unit === 'wei' && match[2])) return null;
  const number = `${match[1]?.replaceAll('_', '')}${match[2] ?? ''}`;
  return parseUnits(number, unit === 'wei' ? 0 : unit === 'gwei' ? 9 : 18);
}

class Reader {
  readonly problems: string[] = [];
  private readonly source: string;
  private readonly lines: LineCounter;

  constructor(source: string, lines: LineCounter) {
    this.source = source;
    this.lines = lines;
  }

  line(node: Node | null | undefined): number {
    return node?.range ? this.lines.linePos(node.range[0]).line : 1;
  }

  fail(node: Node | null | undefined, message: string): undefined {
    const { line, col } = node?.range ? this.lines.linePos(node.range[0]) : { line: 1, col: 1 };
    this.problems.push(`${this.source}:${line}:${col}: ${message}`);
    return undefined;
  }

  /** A mapping with only the allowed keys. */
  map(node: Node | null | undefined, what: string, allowed: readonly string[] | null): Fields {
    const fields: Fields = new Map();
    if (!isMap(node)) {
      this.fail(node, `${what} must be a mapping`);
      return fields;
    }
    for (const pair of node.items) {
      const key = pair.key as Node;
      const name = isScalar(key) ? String(key.value) : '';
      if (allowed && !allowed.includes(name)) {
        this.fail(key, `unknown key "${name}" in ${what} (allowed: ${allowed.join(', ')})`);
      } else {
        fields.set(name, (pair.value as Node | null) ?? key);
      }
    }
    return fields;
  }

  require(fields: Fields, key: string, parent: Node | null | undefined, what: string) {
    return fields.get(key) ?? this.fail(parent, `${what} needs "${key}"`);
  }

  /** The text as written, so that an unquoted 0x value is not turned into a number. */
  text(node: Node | null | undefined, what: string): string | undefined {
    if (!node) return undefined;
    if (isScalar(node) && node.value !== null) return node.source ?? String(node.value);
    return this.fail(node, `${what} must be a single value`);
  }

  address(node: Node | null | undefined, what: string): Address | undefined {
    const text = this.text(node, what);
    if (text === undefined) return undefined;
    return /^0x[0-9a-fA-F]{40}$/.test(text)
      ? getAddress(text.toLowerCase())
      : this.fail(node, `${what} must be a 20-byte address`);
  }

  bytes(node: Node | null | undefined, what: string): Hex {
    const text = this.text(node, what);
    if (text === undefined) return '0x';
    if (isHex(text) && text.length % 2 === 0) return text;
    this.fail(node, `${what} must be 0x followed by whole bytes`);
    return '0x';
  }

  amount(node: Node | null | undefined, what: string, text = this.text(node, what)) {
    if (text === undefined) return undefined;
    return (
      parseAmount(text) ??
      this.fail(node, `${what} must be wei, "<n> gwei" or "<n> ${ATLANTIC.symbol}"`)
    );
  }

  fee(node: Node | null | undefined, what: string, fallback: Fee): Fee {
    if (!node) return fallback;
    const text = this.text(node, what);
    if (text === 'base') return 'base';
    return this.amount(node, `${what} (or "base")`, text) ?? fallback;
  }

  oneOf<T extends string>(node: Node | null | undefined, what: string, values: readonly T[]) {
    const text = this.text(node, what);
    if (text === undefined) return undefined;
    return values.includes(text as T)
      ? (text as T)
      : this.fail(node, `${what} must be one of: ${values.join(', ')}`);
  }
}

function readQuota(reader: Reader, node: Node, sponsor: Address): QuotaView | null {
  const fields = reader.map(node, 'quota', ['view', 'field', 'to']);
  const viewNode = reader.require(fields, 'view', node, 'quota');
  const view = reader.text(viewNode, 'quota.view');
  if (view === undefined) return null;
  const bad = () => {
    reader.fail(
      viewNode,
      'quota.view must look like "name(address) returns (uint256 remaining, ...)"',
    );
    return null;
  };
  const match = /^(\w+)\(address(?: \w+)?\) returns \(([^()]+)\)$/.exec(view.trim());
  if (!match) return bad();
  const outputs = String(match[2])
    .split(',')
    .map((part) => part.trim().split(/\s+/));
  if (!outputs.every(([type]) => /^uint(\d+)?$/.test(String(type)))) return bad();

  const wanted = reader.text(fields.get('field'), 'quota.field');
  const field = wanted === undefined ? 0 : outputs.findIndex(([, name]) => name === wanted);
  if (field < 0) {
    reader.fail(fields.get('field'), `quota.view returns nothing named "${wanted}"`);
    return null;
  }
  try {
    const item = parseAbiItem(`function ${view.replace(' returns', ' view returns')}`);
    const target = reader.address(fields.get('to'), 'quota.to') ?? sponsor;
    return { target, abi: [item], functionName: String(match[1]), field, words: outputs.length };
  } catch {
    return bad();
  }
}

function readAccounts(
  reader: Reader,
  node: Node | null,
  given: (name: string) => string | undefined,
): { accounts: Record<string, Address>; declared: Set<string> } {
  const accounts: Record<string, Address> = {};
  const declared = new Set<string>();
  if (!node) return { accounts, declared };
  for (const [name, value] of reader.map(node, 'accounts', null)) {
    declared.add(name);
    if (!NAME.test(name)) {
      reader.fail(value, `account name "${name}" must be letters, digits and underscores`);
      continue;
    }
    const override = given(name);
    if (override !== undefined) {
      // The supplied text is never echoed: it could be a private key pasted by mistake.
      if (/^0x[0-9a-fA-F]{40}$/.test(override)) {
        accounts[name] = getAddress(override.toLowerCase());
      } else {
        reader.fail(
          value,
          `the value supplied for account "${name}" is not a 20-byte address (only addresses are accepted, never keys)`,
        );
      }
      continue;
    }
    // `name:` with nothing after it: the address must be supplied.
    if (isScalar(value) && (value.value === null || value.value === name)) continue;
    const address = reader.address(value, `account "${name}"`);
    if (address) accounts[name] = address;
  }
  return { accounts, declared };
}

function readExpect(reader: Reader, node: Node | null, hasQuota: boolean): SuiteStep['expect'] {
  const expect: SuiteStep['expect'] = { outcome: 'undetermined', payer: null, quota: null };
  if (!node) return expect;
  const fields = reader.map(node, 'expect', ['outcome', 'payer', 'quota']);
  const outcome = reader.require(fields, 'outcome', node, 'expect');
  expect.outcome = reader.oneOf(outcome, 'expect.outcome', OUTCOMES) ?? 'undetermined';
  expect.payer = reader.oneOf(fields.get('payer'), 'expect.payer', PAYERS) ?? null;

  const quotaNode = fields.get('quota');
  if (!quotaNode) return expect;
  if (!hasQuota) reader.fail(quotaNode, 'expect.quota needs a "quota" section in the file');
  const text = reader.text(quotaNode, 'expect.quota');
  let quota: QuotaExpectation | null = null;
  if (text === 'unchanged' || text === 'reserved') {
    quota = text;
  } else if (text !== undefined) {
    const negative = text.startsWith('-');
    const size = reader.amount(
      quotaNode,
      'expect.quota (or "unchanged", "reserved")',
      negative ? text.slice(1) : text,
    );
    if (size !== undefined) quota = negative ? -size : size;
  }
  expect.quota = quota;
  return expect;
}

function readStep(
  reader: Reader,
  node: Node,
  accounts: Record<string, Address>,
  declared: Set<string>,
  hasQuota: boolean,
): SuiteStep {
  const fields = reader.map(node, 'step', [
    'name',
    'from',
    'to',
    'value',
    'data',
    'payerData',
    'gas',
    'maxFeePerGas',
    'maxPriorityFeePerGas',
    'expect',
  ]);
  const need = (key: string) => reader.require(fields, key, node, 'step') ?? null;
  const name = reader.text(need('name'), 'step.name') ?? 'unnamed';

  const fromNode = need('from');
  const from = reader.text(fromNode, 'step.from') ?? '';
  if (fromNode && !declared.has(from)) {
    reader.fail(fromNode, `step.from must name an account declared under "accounts"`);
  } else if (fromNode && !accounts[from]) {
    reader.fail(
      fromNode,
      `account "${from}" has no address: pass --account ${from}=0x... or set WONTPAY_ACCOUNT_${from.toUpperCase()}`,
    );
  }

  const toNode = need('to');
  const toText = reader.text(toNode, 'step.to');
  const to =
    toText !== undefined && declared.has(toText)
      ? accounts[toText]
      : reader.address(toNode, 'step.to (an account name or an address)');

  const gasNode = need('gas');
  const gas = reader.amount(gasNode, 'step.gas');
  if (gas !== undefined && gas < 21_000n) reader.fail(gasNode, 'step.gas must be at least 21000');

  return {
    name,
    line: reader.line(node),
    from,
    to: to ?? '0x0000000000000000000000000000000000000000',
    value: reader.amount(fields.get('value'), 'step.value') ?? 0n,
    data: reader.bytes(fields.get('data'), 'step.data'),
    payerData: reader.bytes(fields.get('payerData'), 'step.payerData'),
    gas: gas ?? 0n,
    maxFeePerGas: reader.fee(fields.get('maxFeePerGas'), 'step.maxFeePerGas', 'base'),
    maxPriorityFeePerGas: reader.fee(
      fields.get('maxPriorityFeePerGas'),
      'step.maxPriorityFeePerGas',
      0n,
    ),
    expect: readExpect(reader, need('expect'), hasQuota),
  };
}

export function parseSuite(text: string, options: ParseOptions = {}): Suite {
  const source = options.source ?? 'scenario';
  const lineCounter = new LineCounter();
  const document = parseDocument(text, { lineCounter, intAsBigInt: true, prettyErrors: false });
  const reader = new Reader(source, lineCounter);
  for (const error of document.errors) {
    const { line, col } = lineCounter.linePos(error.pos[0]);
    reader.problems.push(`${source}:${line}:${col}: ${error.message}`);
  }
  const stop = () => {
    if (reader.problems.length > 0) throw new InputError(reader.problems.join('\n'));
  };
  stop();

  const root = document.contents as Node | null;
  const top = reader.map(root, 'the file', [
    'version',
    'name',
    'chainId',
    'sponsor',
    'waterLevel',
    'quota',
    'accounts',
    'steps',
  ]);
  stop();
  const need = (key: string) => reader.require(top, key, root, 'the file') ?? null;

  const version = need('version');
  if (version && reader.text(version, 'version') !== '1') {
    reader.fail(version, 'only "version: 1" is supported');
  }
  const name = reader.text(need('name'), 'name') ?? source;
  const chainNode = top.get('chainId');
  const chainId = reader.amount(chainNode, 'chainId') ?? ATLANTIC.chainId;

  const sponsorNode = need('sponsor');
  const sponsorFields = sponsorNode
    ? reader.map(sponsorNode, 'sponsor', ['address', 'usesNonce', 'policy'])
    : new Map();
  const policy = sponsorFields.get('policy');
  if (policy) {
    reader.fail(policy, 'sponsor.policy (a sponsor that is not deployed) is not supported yet');
  }
  const sponsor =
    reader.address(
      sponsorNode ? reader.require(sponsorFields, 'address', sponsorNode, 'sponsor') : null,
      'sponsor.address',
    ) ?? '0x0000000000000000000000000000000000000000';
  const usesNonce =
    reader.oneOf(sponsorFields.get('usesNonce'), 'sponsor.usesNonce', ['true', 'false']) === 'true';

  let waterLevel: Suite['waterLevel'] = null;
  const water = top.get('waterLevel');
  if (water) {
    const fields = reader.map(water, 'waterLevel', ['maxTxPerBlock', 'maxTxGas']);
    const part = (key: string) =>
      reader.amount(reader.require(fields, key, water, 'waterLevel'), `waterLevel.${key}`) ?? 0n;
    waterLevel = { maxTxPerBlock: part('maxTxPerBlock'), maxTxGas: part('maxTxGas') };
  }

  const quotaNode = top.get('quota');
  const quota = quotaNode ? readQuota(reader, quotaNode, sponsor) : null;
  const given = options.accounts ?? {};
  const { accounts, declared } = readAccounts(
    reader,
    need('accounts'),
    typeof given === 'function' ? given : (name) => given[name],
  );

  const stepsNode = need('steps');
  let steps: SuiteStep[] = [];
  if (stepsNode && (!isSeq(stepsNode) || stepsNode.items.length === 0)) {
    reader.fail(stepsNode, 'steps must be a list with at least one step');
  } else if (isSeq(stepsNode)) {
    steps = stepsNode.items.map((item) =>
      readStep(reader, item as Node, accounts, declared, quotaNode !== undefined),
    );
  }
  stop();
  return {
    source,
    name,
    chainId,
    sponsor: { address: sponsor, usesNonce },
    waterLevel,
    quota,
    accounts,
    steps,
  };
}
