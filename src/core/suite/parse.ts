/** Scenario files (docs/SCENARIOS.md). Every problem is reported with its line and column. */
import { type Address, getAddress, type Hex, isHex } from 'viem';
import { isMap, isScalar, isSeq, LineCounter, type Node, parseDocument } from 'yaml';
import { ATLANTIC } from '../chain.ts';
import { InputError } from '../errors.ts';
import type { Outcome, Payer } from '../outcome/types.ts';
import type { ArgValue, PolicySpec } from '../setup/types.ts';
import { parseAmount } from './amount.ts';
import { KIT_DECISIONS } from './preview.ts';
import { quotaView } from './quota.ts';
import type {
  ClaimedRequest,
  Fee,
  PreviewView,
  QuotaExpectation,
  QuotaView,
  Suite,
  SuiteStep,
} from './types.ts';
import { mustHold } from './watch.ts';

const OUTCOMES: Outcome[] = [
  'success',
  'app-revert',
  'call-out-of-gas',
  'refused',
  'rejected',
  'undetermined',
];
const PAYERS: Payer[] = ['sponsor', 'sender', 'nobody', 'undetermined'];
const NAME = /^[A-Za-z][A-Za-z0-9_]*$/;
const ZERO = '0x0000000000000000000000000000000000000000';

export interface ParseOptions {
  /** Shown in messages. */
  source?: string;
  /** Addresses that override or fill the file's accounts. */
  accounts?: Record<string, string> | ((name: string) => string | undefined);
}

type Fields = Map<string, Node | null>;

class Reader {
  readonly problems: string[] = [];
  /** Set once the accounts are read, for `{name}` inside bytes. */
  accounts: Record<string, Address> = {};
  declared: ReadonlySet<string> = new Set();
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

  /** Hex bytes, in which `{name}` stands for the 20 bytes of that account's address. */
  bytes(node: Node | null | undefined, what: string): Hex {
    const written = this.text(node, what);
    if (written === undefined) return '0x';
    let missing = false;
    const text = written.replace(/\{([^{}]*)\}/g, (_all, name: string) => {
      const account = this.accounts[name];
      if (account !== undefined) return account.slice(2).toLowerCase();
      missing = true;
      this.fail(
        node,
        this.declared.has(name)
          ? `${what}: account "${name}" has no address: pass --account ${name}=0x... or set WONTPAY_ACCOUNT_${name.toUpperCase()}`
          : `${what}: "{${name}}" is not an account of this file`,
      );
      return '';
    });
    if (missing) return '0x';
    if (isHex(text) && text.length % 2 === 0) return text;
    this.fail(node, `${what} must be 0x followed by whole bytes`);
    return '0x';
  }

  /** A count: gas, a nonce, a number of events. Money units make no sense, so they are refused. */
  count(node: Node | null | undefined, what: string, text = this.text(node, what)) {
    if (text === undefined) return undefined;
    if (/^\d[\d_]*$/.test(text)) return BigInt(text.replaceAll('_', ''));
    this.fail(node, `${what} must be a whole number such as 100_000, with no unit`);
    return undefined;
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
    if (text === 'gasPrice') return 'gasPrice';
    return this.amount(node, `${what} (or "base" or "gasPrice")`, text) ?? fallback;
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
  const wanted = reader.text(fields.get('field'), 'quota.field');
  const read = quotaView(view, wanted, sponsor);
  if (read === 'shape') {
    reader.fail(
      viewNode,
      'quota.view must look like "name(address) returns (uint256 remaining, ...)"',
    );
    return null;
  }
  if (read === 'field') {
    reader.fail(fields.get('field'), `quota.view returns nothing named "${wanted}"`);
    return null;
  }
  return { ...read, target: reader.address(fields.get('to'), 'quota.to') ?? sponsor };
}

/** `preview`: the sponsor's read-only view of its own decision (suite/preview.ts). */
function readPreviewView(reader: Reader, node: Node, sponsor: Address): PreviewView | null {
  const fields = reader.map(node, 'preview', ['function', 'to', 'decisions']);
  const name = reader.text(fields.get('function'), 'preview.function') ?? 'checkPayment';
  if (!NAME.test(name)) {
    reader.fail(fields.get('function'), 'preview.function must be a function name');
    return null;
  }
  const listed = fields.get('decisions');
  let decisions: readonly string[] = KIT_DECISIONS;
  if (listed) {
    if (!isSeq(listed) || listed.items.length === 0) {
      reader.fail(listed, 'preview.decisions must be a list of names, the first for approval');
      return null;
    }
    decisions = (listed.items as Node[]).map(
      (item) => reader.text(item, 'a decision name') ?? 'unnamed',
    );
  }
  return {
    target: reader.address(fields.get('to'), 'preview.to') ?? sponsor,
    functionName: name,
    decisions,
  };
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

function readWatch(reader: Reader, node: Node, declared: Set<string>): string[] {
  if (!isSeq(node) || node.items.length === 0) {
    reader.fail(node, 'watch must be a list of account names');
    return [];
  }
  const names: string[] = [];
  for (const item of node.items as Node[]) {
    const name = reader.text(item, 'a watched account');
    if (name === undefined) continue;
    if (!declared.has(name)) reader.fail(item, `watch: "${name}" is not an account of this file`);
    else if (names.includes(name)) reader.fail(item, `watch: "${name}" is listed twice`);
    else names.push(name);
  }
  return names;
}

/** Arguments as written, with account names replaced by their addresses. */
function readArgs(
  reader: Reader,
  node: Node | null | undefined,
  what: string,
  accounts: Record<string, Address>,
): ArgValue[] {
  if (!node) return [];
  if (!isSeq(node)) {
    reader.fail(node, `${what} must be a list`);
    return [];
  }
  return node.items.map((item) => {
    const child = item as Node;
    if (isSeq(child)) return readArgs(reader, child, what, accounts);
    const text = reader.text(child, `each of ${what}`) ?? '';
    return accounts[text] ?? text;
  });
}

function list(reader: Reader, node: Node | null | undefined, what: string): Node[] {
  if (!node) return [];
  if (isSeq(node)) return node.items as Node[];
  reader.fail(node, `${what} must be a list`);
  return [];
}

function readPolicy(
  reader: Reader,
  node: Node,
  accounts: Record<string, Address>,
): PolicySpec | null {
  if (!isMap(node)) {
    reader.fail(node, 'sponsor.policy must be a mapping');
    return null;
  }
  const fields = reader.map(node, 'sponsor.policy', [
    'source',
    'artifact',
    'contract',
    'owner',
    'constructor',
    'setup',
    'storage',
    'extraSlots',
  ]);
  const optional = (key: string) => reader.text(fields.get(key), `policy.${key}`) ?? null;
  const source = optional('source');
  const artifact = optional('artifact');
  if ((source === null) === (artifact === null)) {
    reader.fail(node, 'sponsor.policy needs exactly one of "source" and "artifact"');
  }
  const ownerNode = reader.require(fields, 'owner', node, 'sponsor.policy');
  const ownerText = reader.text(ownerNode, 'policy.owner');
  const owner =
    ownerText !== undefined && accounts[ownerText]
      ? accounts[ownerText]
      : reader.address(ownerNode, 'policy.owner (an account name or an address)');

  const setup = list(reader, fields.get('setup'), 'policy.setup').map((item) => {
    // Said by name, because it is the natural thing to try.
    if (isMap(item) && item.has('from')) {
      reader.fail(
        item,
        'setup calls all come from policy.owner; setups that need several callers are not supported',
      );
    }
    if (isMap(item) && item.has('value')) {
      reader.fail(item, 'setup calls that send value are not supported');
    }
    const call = reader.map(item, 'setup call', ['call', 'args', 'from', 'value']);
    const name = reader.require(call, 'call', item, 'setup call');
    return {
      call: reader.text(name, 'setup.call') ?? '',
      args: readArgs(reader, call.get('args'), 'setup.args', accounts),
      line: reader.line(item),
    };
  });

  const storage = list(reader, fields.get('storage'), 'policy.storage').map((item) => {
    const write = reader.map(item, 'storage write', ['set', 'to']);
    const part = (key: string) =>
      reader.text(reader.require(write, key, item, 'storage write'), `storage.${key}`) ?? '';
    // Account names inside brackets stand for their addresses.
    const target = part('set').replace(/\[\s*([A-Za-z]\w*)\s*\]/g, (all, name: string) =>
      accounts[name] ? `[${accounts[name]}]` : all,
    );
    const to = part('to');
    return { target, value: accounts[to] ?? to, line: reader.line(item) };
  });

  const extraSlots = list(reader, fields.get('extraSlots'), 'policy.extraSlots').map((item) => {
    const text = reader.text(item, 'extraSlots') ?? '';
    if (/^0x[0-9a-fA-F]{1,64}$/.test(text)) return text as Hex;
    reader.fail(item, 'each extra slot must be a hex number');
    return '0x0' as Hex;
  });

  return {
    source,
    artifact,
    contract: optional('contract'),
    owner: owner ?? '0x0000000000000000000000000000000000000000',
    constructorArgs: readArgs(reader, fields.get('constructor'), 'policy.constructor', accounts),
    setup,
    storage,
    extraSlots,
    line: reader.line(node),
  };
}

/** Fills `claim.returns` and `claim.events` for a direct call. */
function readExpect(
  reader: Reader,
  node: Node | null,
  hasQuota: boolean,
  claim: ClaimedRequest | null,
): SuiteStep['expect'] & { held?: true } {
  const expect: SuiteStep['expect'] & { held?: true } = {
    outcome: 'undetermined',
    payer: null,
    quota: null,
  };
  if (!node) return expect;
  const fields = reader.map(node, 'expect', [
    'outcome',
    'payer',
    'quota',
    'returns',
    'events',
    'moves',
  ]);
  const outcome = reader.require(fields, 'outcome', node, 'expect');
  if (outcome && reader.text(outcome, 'expect.outcome') === 'held') {
    // The guard holds the step, so nothing is sent; the outcome is what the chain would do if it were.
    expect.outcome = 'refused';
    expect.held = true;
  } else {
    expect.outcome = reader.oneOf(outcome, 'expect.outcome', OUTCOMES) ?? 'undetermined';
  }
  expect.payer = reader.oneOf(fields.get('payer'), 'expect.payer', PAYERS) ?? null;

  for (const key of ['returns', 'events']) {
    if (!claim && fields.has(key)) {
      reader.fail(fields.get(key), `expect.${key} only applies to a step with "willPay"`);
    }
  }
  if (claim) {
    // Words that describe sponsorship would mislead here: nothing is sponsored.
    if (expect.outcome === 'refused') {
      reader.fail(
        outcome,
        'a direct call is an ordinary transaction and is never "refused": use "outcome: success" with "returns: false"',
      );
    }
    if (expect.payer === 'sponsor') {
      reader.fail(fields.get('payer'), 'a direct call is paid by its sender, never by the sponsor');
    }
    const returns = reader.oneOf(fields.get('returns'), 'expect.returns', ['true', 'false']);
    claim.returns = returns === undefined ? null : returns === 'true';
    const events = reader.count(fields.get('events'), 'expect.events');
    claim.events = events === undefined ? null : Number(events);
  }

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
    'willPay',
    'together',
    'expect',
  ]);
  const direct = fields.get('willPay');
  if (direct) {
    for (const key of ['to', 'value', 'data', 'payerData']) {
      if (fields.has(key)) {
        reader.fail(
          fields.get(key),
          `a direct call goes to the sponsor; put "${key}" under "willPay" to claim it`,
        );
      }
    }
  }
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

  const target = (node: Node | null, what: string) => {
    const text = reader.text(node, what);
    return text !== undefined && declared.has(text)
      ? accounts[text]
      : reader.address(node, `${what} (an account name or an address)`);
  };
  const to = direct ? undefined : target(need('to'), 'step.to');

  const gasNode = need('gas');
  const gas = reader.count(gasNode, 'step.gas');
  if (gas !== undefined && gas < 21_000n) reader.fail(gasNode, 'step.gas must be at least 21000');

  const maxFeePerGas = reader.fee(fields.get('maxFeePerGas'), 'step.maxFeePerGas', 'base');
  const maxPriorityFeePerGas = reader.fee(
    fields.get('maxPriorityFeePerGas'),
    'step.maxPriorityFeePerGas',
    0n,
  );

  let willPay: ClaimedRequest | null = null;
  if (direct) {
    const claimed = reader.map(direct, 'willPay', [
      'sender',
      'to',
      'value',
      'data',
      'payerData',
      'gas',
      'maxFeePerGas',
      'maxPriorityFeePerGas',
      'chainId',
      'nonce',
      'calls',
    ]);
    const senderNode = claimed.get('sender');
    const sender = reader.text(senderNode, 'willPay.sender') ?? from;
    if (senderNode && !accounts[sender]) {
      reader.fail(senderNode, 'willPay.sender must name an account that has an address');
    }
    const toNode = claimed.get('to');
    const callsNode = claimed.get('calls');
    let calls: ClaimedRequest['calls'] = null;
    if (callsNode) {
      for (const key of ['to', 'value', 'data']) {
        if (claimed.has(key)) {
          reader.fail(claimed.get(key), `"${key}" cannot be given together with "calls"`);
        }
      }
      calls = list(reader, callsNode, 'willPay.calls').map((item) => {
        const call = reader.map(item, 'a claimed call', ['to', 'value', 'data']);
        return {
          to: target(reader.require(call, 'to', item, 'a claimed call') ?? null, 'to') ?? ZERO,
          value: reader.amount(call.get('value'), 'value') ?? 0n,
          data: reader.bytes(call.get('data'), 'data'),
        };
      });
    }
    const first = calls?.[0];
    willPay = {
      sender,
      to: first?.to ?? (toNode ? target(toNode, 'willPay.to') : accounts[sender]) ?? ZERO,
      value: first?.value ?? reader.amount(claimed.get('value'), 'willPay.value') ?? 0n,
      data: first?.data ?? reader.bytes(claimed.get('data'), 'willPay.data'),
      payerData: reader.bytes(claimed.get('payerData'), 'willPay.payerData'),
      gas: reader.count(claimed.get('gas'), 'willPay.gas') ?? gas ?? 0n,
      maxFeePerGas: reader.fee(claimed.get('maxFeePerGas'), 'willPay.maxFeePerGas', maxFeePerGas),
      maxPriorityFeePerGas: reader.fee(
        claimed.get('maxPriorityFeePerGas'),
        'willPay.maxPriorityFeePerGas',
        maxPriorityFeePerGas,
      ),
      nonce: reader.count(claimed.get('nonce'), 'willPay.nonce') ?? null,
      chainId: reader.count(claimed.get('chainId'), 'willPay.chainId') ?? null,
      calls,
      returns: null,
      events: null,
    };
  }

  // Read in the order the fields are written, so that a file with several mistakes reports them as before.
  let held = false;
  return {
    name,
    line: reader.line(node),
    from,
    to: willPay?.to ?? to ?? ZERO,
    value: willPay?.value ?? reader.amount(fields.get('value'), 'step.value') ?? 0n,
    data: willPay?.data ?? reader.bytes(fields.get('data'), 'step.data'),
    payerData: willPay?.payerData ?? reader.bytes(fields.get('payerData'), 'step.payerData'),
    gas: gas ?? 0n,
    maxFeePerGas,
    maxPriorityFeePerGas,
    willPay,
    ...(reader.oneOf(fields.get('together'), 'step.together', ['true', 'false']) === 'true'
      ? { together: true }
      : {}),
    expect: (() => {
      const { held: asked, ...stated } = readExpect(reader, need('expect'), hasQuota, willPay);
      held = asked === true;
      return stated;
    })(),
    ...(held ? { held: true } : {}),
  };
}

/** `expect.moves`: only for a watched account that the step would otherwise hold still. */
function readMoves(
  reader: Reader,
  node: Node,
  step: SuiteStep,
  watch: string[],
  accounts: Record<string, Address>,
): void {
  const expect = isMap(node) ? node.get('expect', true) : undefined;
  const moves = isMap(expect) ? expect.get('moves', true) : undefined;
  if (!moves) return;
  const found: Record<string, bigint> = {};
  for (const [name, value] of reader.map(moves as Node, 'expect.moves', null)) {
    const account = accounts[name];
    const claimed = step.willPay ? accounts[step.willPay.sender] : accounts[step.from];
    if (!watch.includes(name) || account === undefined) {
      reader.fail(value, `expect.moves: "${name}" is not in "watch"`);
    } else if (
      !mustHold(account, {
        requester: accounts[step.from] ?? ZERO,
        claimed: claimed ?? ZERO,
        quotaStated: step.expect.quota !== null,
      })
    ) {
      reader.fail(value, `expect.moves: "${name}" takes part in this step; use "expect.quota"`);
    } else {
      const text = reader.text(value, `expect.moves.${name}`) ?? '';
      const negative = text.startsWith('-');
      const size = reader.amount(value, `expect.moves.${name}`, negative ? text.slice(1) : text);
      if (size === 0n) reader.fail(value, `expect.moves.${name} must not be zero`);
      else if (size !== undefined) found[name] = negative ? -size : size;
    }
  }
  step.expect.moves = found;
}

export function parseSuite(text: string, options: ParseOptions = {}): Suite {
  const source = options.source ?? 'scenario';
  const lineCounter = new LineCounter();
  const document = parseDocument(text, { lineCounter, intAsBigInt: true, prettyErrors: false });
  const reader = new Reader(source, lineCounter);
  // One is enough: a file that is not YAML would otherwise bring a page of them.
  const [broken] = document.errors;
  if (broken) {
    const { line, col } = lineCounter.linePos(broken.pos[0]);
    reader.problems.push(
      `${source}:${line}:${col}: not a YAML scenario file: ${broken.message.split('\n')[0]}`,
    );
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
    'order',
    'waterLevel',
    'quota',
    'preview',
    'watch',
    'guard',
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
  const chainId = reader.count(chainNode, 'chainId') ?? ATLANTIC.chainId;

  const given = options.accounts ?? {};
  const { accounts, declared } = readAccounts(
    reader,
    need('accounts'),
    typeof given === 'function' ? given : (name: string) => given[name],
  );
  reader.accounts = accounts;
  reader.declared = declared;

  const sponsorNode = need('sponsor');
  const sponsorFields = sponsorNode
    ? reader.map(sponsorNode, 'sponsor', ['address', 'usesNonce', 'policy', 'borrow'])
    : new Map<string, Node | null>();
  const policyNode = sponsorFields.get('policy');
  const addressNode = sponsorFields.get('address');
  const borrowNode = sponsorFields.get('borrow');
  if (policyNode && addressNode) {
    reader.fail(
      addressNode,
      'a sponsor is either deployed (address) or not (policy); to pick whose vault a policy borrows, use "borrow"',
    );
  }
  if (!policyNode && borrowNode) reader.fail(borrowNode, '"borrow" only applies with "policy"');
  if (sponsorNode && !policyNode && !addressNode) {
    reader.fail(sponsorNode, 'sponsor needs "address" or "policy"');
  }
  const deployed = () => {
    const name = reader.text(addressNode, 'sponsor.address');
    if (name === undefined || !declared.has(name)) {
      return reader.address(addressNode, 'sponsor.address (an address or an account name)');
    }
    return (
      accounts[name] ??
      reader.fail(
        addressNode,
        `account "${name}" has no address: pass --account ${name}=0x... or set WONTPAY_ACCOUNT_${name.toUpperCase()}`,
      )
    );
  };
  const sponsor =
    (policyNode
      ? (reader.address(borrowNode, 'sponsor.borrow') ?? getAddress(ATLANTIC.faucetSponsor))
      : deployed()) ?? '0x0000000000000000000000000000000000000000';
  const usesNonce =
    reader.oneOf(sponsorFields.get('usesNonce'), 'sponsor.usesNonce', ['true', 'false']) === 'true';

  let waterLevel: Suite['waterLevel'] = null;
  const water = top.get('waterLevel');
  if (water) {
    const fields = reader.map(water, 'waterLevel', ['maxTxPerBlock', 'maxTxGas']);
    const part = (key: string) =>
      reader.count(reader.require(fields, key, water, 'waterLevel'), `waterLevel.${key}`) ?? 0n;
    waterLevel = { maxTxPerBlock: part('maxTxPerBlock'), maxTxGas: part('maxTxGas') };
  }

  const quotaNode = top.get('quota');
  const quota = quotaNode ? readQuota(reader, quotaNode, sponsor) : null;

  const previewNode = top.get('preview');
  const preview = previewNode ? readPreviewView(reader, previewNode, sponsor) : null;

  const watchNode = top.get('watch');
  if (watchNode && quotaNode === undefined) {
    reader.fail(watchNode, '"watch" needs a "quota" section: it is the quota that is watched');
  }
  const watch = watchNode ? readWatch(reader, watchNode, declared) : [];

  const policy = policyNode ? readPolicy(reader, policyNode, accounts) : null;
  const order =
    reader.oneOf(top.get('order'), 'order', ['sequential', 'independent']) ?? 'sequential';

  const guardNode = top.get('guard');
  const guard = reader.oneOf(guardNode, 'guard', ['true', 'false']) === 'true';

  const stepsNode = need('steps');
  let steps: SuiteStep[] = [];
  if (stepsNode && (!isSeq(stepsNode) || stepsNode.items.length === 0)) {
    reader.fail(stepsNode, 'steps must be a list with at least one step');
  } else if (isSeq(stepsNode)) {
    steps = stepsNode.items.map((item) =>
      readStep(reader, item as Node, accounts, declared, quotaNode !== undefined),
    );
  }
  if (isSeq(stepsNode)) {
    for (const [i, step] of steps.entries()) {
      readMoves(reader, stepsNode.items[i] as Node, step, watch, accounts);
    }
  }
  if (isSeq(stepsNode)) {
    for (const [i, step] of steps.entries()) {
      const at = stepsNode.items[i] as Node;
      const held = step.held === true;
      if (held && !guard) {
        reader.fail(
          at,
          '"outcome: held" needs "guard: true" in the file: only the guard holds a step',
        );
      }
      if (held && step.willPay) {
        reader.fail(at, 'a direct call cannot be held: it is an ordinary transaction');
      }
      if (step.together && i === 0) {
        reader.fail(at, '"together" needs a step before it: it is sent right after that one');
      }
      if (step.together && guard) {
        reader.fail(
          at,
          '"together" and "guard: true" do not go in one file: a guarded step is sent only when the guard says send',
        );
      }
    }
  }
  stop();
  return {
    source,
    name,
    chainId,
    sponsor: { address: sponsor, usesNonce },
    policy,
    order,
    waterLevel,
    quota,
    ...(preview ? { preview } : {}),
    watch,
    ...(guard ? { guard: true } : {}),
    accounts,
    steps,
  };
}
