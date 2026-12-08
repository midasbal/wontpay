/**
 * Runs an undeployed policy's real constructor and setup calls in one read-only call on a borrowed
 * address (contracts/SetupDriver.sol), then builds what to lay over that address. The same call
 * asks willPay for every request while the complete storage is there: if the copy answers
 * differently later, the copy is missing something and the verdict is withheld.
 */
import {
  type Abi,
  type AbiFunction,
  type Address,
  concatHex,
  decodeErrorResult,
  decodeFunctionResult,
  encodeAbiParameters,
  encodeFunctionData,
  getAddress,
  type Hex,
  keccak256,
  numberToHex,
  parseAbi,
  toFunctionSelector,
} from 'viem';
import { type PaymentContext, sponsorAbi, willPayCalldata } from '../context/payment-context.ts';
import { CannotJudgeError, InputError } from '../errors.ts';
import { readCall } from '../rpc/call.ts';
import { quantity } from '../rpc/parse.ts';
import type { Rpc } from '../rpc/rpc.ts';
import { MAX_AUTHORIZATION_GAS } from '../simulate/calls.ts';
import { parseAmount } from '../suite/amount.ts';
import { encodeArg, type Seen } from './args.ts';
import { candidateSlots, emptyKeys, keyKind, locate, tooLong } from './layout.ts';
import type { Overlay } from './overlay.ts';
import { SETUP_DRIVER_CODE } from './setup-driver-code.ts';
import type { ArgValue, OverlayReport, PolicyArtifact, PolicySpec } from './types.ts';

export const setupDriverAbi = parseAbi([
  'struct Write { bytes32 slot; bytes32 value; bytes32 mask; }',
  'struct Ask { address sender; bytes data; uint256 gas; }',
  'struct Output { uint256 failedAt; bytes reason; bytes runtime; bytes32[] values; bool[] approved; uint8[3] interfaces; }',
  'function wontpaySetup(address creation, bytes[] calls, Write[] writes, Ask[] asks, bytes32[] slots) returns (Output)',
]);

/** Holds the creation code for the length of the one call. */
const CREATION: Address = '0x00000000000000000000000000000000776f6e74';
/** Enough for a large constructor, many setup calls and one full authorization. */
const SETUP_GAS = 20_000_000n;

/** A request to put to willPay while the complete storage is there. */
export interface SetupAsk {
  context: PaymentContext;
  /** Set for a direct call: who calls, and the gas limit of that ordinary transaction. */
  call?: { from: Address; gas: bigint };
}

export interface SetupInput {
  source: string;
  policy: PolicyArtifact;
  spec: PolicySpec;
  borrow: Address;
  /** Every address of the scenario, and the selectors it calls: possible mapping keys. */
  addresses: Address[];
  selectors: Hex[];
  asks: SetupAsk[];
  block: { number: bigint; baseFee: bigint; timestamp: bigint };
}

export interface SetupResult {
  overlay: Overlay;
  report: OverlayReport;
  /** willPay's answer for each request, asked against the complete storage. */
  approved: boolean[];
}

const fail =
  (source: string, line: number, what: string) =>
  (message: string): never => {
    throw new InputError(`${source}:${line}: ${what}: ${message}`);
  };

const functions = (abi: Abi) => abi.filter((item): item is AbiFunction => item.type === 'function');

/** Rejects what the method cannot reproduce faithfully, instead of guessing. */
export function checkShape(policy: PolicyArtifact): { warnings: string[] } {
  const { contract, abi, creationCode, storageLayout } = policy;
  const reject = (message: string): never => {
    throw new InputError(`${contract}: ${message}`);
  };
  const names = functions(abi).map((f) => f.name);
  const proxied =
    names.find((name) =>
      /^(initialize|reinitialize|upgradeTo|upgradeToAndCall|proxiableUUID|diamondCut)$/.test(name),
    ) ?? storageLayout.storage.find((e) => /^_(initialized|initializing)$/.test(e.label))?.label;
  if (proxied) {
    reject(
      `looks like a proxy implementation or uses an initializer (found "${proxied}"). wontpay runs the constructor and owner calls of a directly deployed policy; it does not support proxy or initializer setups.`,
    );
  }
  if (creationCode.includes('__')) {
    reject('has unlinked libraries, which are not supported.');
  }
  const wanted = toFunctionSelector(sponsorAbi[0]);
  const willPay = functions(abi).find((f) => toFunctionSelector(f) === wanted);
  if (!willPay) {
    reject(`has no willPay with the specification's signature (selector ${wanted}).`);
  }

  // Same types in another order keep the selector, so only the names can betray it.
  const spec = sponsorAbi[0].inputs[0].components;
  const input = willPay?.inputs[0];
  const own = input && 'components' in input ? input.components : [];
  const differing = spec.flatMap((field, i) =>
    own[i]?.name && own[i].name !== field.name
      ? [`field ${i + 1} is "${own[i].name}", the node puts ${field.name} there`]
      : [],
  );
  return {
    warnings:
      differing.length === 0
        ? []
        : [
            `willPay's context struct is not named as in the specification: ${differing.join('; ')}.`,
          ],
  };
}

/** `name` when it is unambiguous, or a full signature. */
function setupFunction(abi: Abi, call: string, args: number, fail_: (m: string) => never) {
  const all = functions(abi);
  const matching = call.includes('(')
    ? all.filter((f) => toFunctionSelector(f) === safeSelector(call))
    : all.filter((f) => f.name === call && f.inputs.length === args);
  if (matching.length === 1) return matching[0] as AbiFunction;
  if (matching.length > 1) return fail_('is overloaded: write the full signature');
  return fail_(
    all.some((f) => f.name === call)
      ? `takes another number of arguments than ${args}`
      : 'is not a function of the policy',
  );
}

function safeSelector(signature: string): Hex | null {
  try {
    return toFunctionSelector(signature);
  } catch {
    return null;
  }
}

const describe = (value: ArgValue): string =>
  Array.isArray(value) ? `[${value.map(describe).join(', ')}]` : value;

function revertText(abi: Abi, data: Hex): string {
  if (data === '0x') return 'without a reason';
  try {
    const errors = parseAbi(['error Error(string)', 'error Panic(uint256)']);
    const { errorName, args } = decodeErrorResult({ abi: [...abi, ...errors], data });
    return `with ${errorName}(${(args ?? []).map(String).join(', ')})`;
  } catch {
    return `with ${data.slice(0, 74)}`;
  }
}

/** A preset value: an amount, an address, true or false, or a time such as `now / 86400 - 1`. */
function presetValue(text: string, label: string, timestamp: bigint): bigint | null {
  const time = /^now(?:\s*\/\s*(\d+))?(?:\s*([+-])\s*(\d+))?$/.exec(text);
  if (time) {
    const base = time[1] ? timestamp / BigInt(time[1]) : timestamp;
    const shift = BigInt(time[3] ?? 0);
    return time[2] === '-' ? base - shift : base + shift;
  }
  if (text === 'true' || text === 'false') return text === 'true' ? 1n : 0n;
  if (keyKind(label) === 'address') {
    return /^0x[0-9a-fA-F]{40}$/.test(text) ? BigInt(text) : null;
  }
  return /^0x[0-9a-fA-F]+$/.test(text) ? BigInt(text) : parseAmount(text);
}

export async function runSetup(rpc: Rpc, input: SetupInput): Promise<SetupResult> {
  const { source, policy, spec, borrow, block } = input;
  const { warnings } = checkShape(policy);
  const at = numberToHex(block.number);

  const keys = emptyKeys();
  const seen: Seen = (type, value) => {
    const kind = keyKind(type);
    keys[kind].add(value);
  };
  for (const address of [spec.owner, borrow, ...input.addresses]) keys.address.add(address);
  for (const selector of input.selectors) keys.bytes4.add(selector);

  const declared = policy.abi.find((item) => item.type === 'constructor');
  const inputs = declared?.inputs ?? [];
  const wrong = fail(source, spec.line, `constructor of ${policy.contract}`);
  if (inputs.length !== spec.constructorArgs.length) {
    wrong(`takes ${inputs.length} arguments, ${spec.constructorArgs.length} given`);
  }
  const constructorValues = inputs.map((p, i) =>
    encodeArg(p, spec.constructorArgs[i] as ArgValue, wrong, seen),
  );
  const creation = concatHex([
    policy.creationCode,
    inputs.length > 0 ? encodeAbiParameters(inputs, constructorValues) : '0x',
  ]);

  const calls = spec.setup.map(({ call, args, line }) => {
    const bad = fail(source, line, `setup call ${call}`);
    const target = setupFunction(policy.abi, call, args.length, bad);
    const values = target.inputs.map((p, i) => encodeArg(p, args[i] as ArgValue, bad, seen));
    const text = `${target.name}(${args.map(describe).join(', ')})`;
    return { data: encodeFunctionData({ abi: [target], args: values }), text, line };
  });

  const preset = spec.storage.map(({ target, value, line }) => {
    const bad = fail(source, line, `storage ${target}`);
    if (target.startsWith('0x')) {
      if (!/^0x[0-9a-fA-F]{1,64}$/.test(target) || !/^0x[0-9a-fA-F]{1,64}$/.test(value)) {
        bad('a raw slot needs a hex slot and a hex value');
      }
      const word = (hex: string) => numberToHex(BigInt(hex), { size: 32 });
      return {
        write: { slot: word(target), value: word(value), mask: numberToHex(2n ** 256n - 1n) },
        text: `slot ${target} = ${value}`,
      };
    }
    const place = locate(policy.storageLayout, target, (key) => {
      if (/^0x[0-9a-fA-F]{40}$/.test(key)) keys.address.add(getAddress(key.toLowerCase()));
      return key;
    });
    if (typeof place === 'string') return bad(place);
    const number = presetValue(value, place.label, block.timestamp);
    const bits = BigInt(place.size * 8);
    if (number === null || number < 0n || number >= 1n << bits) {
      return bad(`"${value}" is not a ${place.label}`);
    }
    const shift = BigInt(place.offset * 8);
    return {
      write: {
        slot: numberToHex(place.slot, { size: 32 }),
        value: numberToHex(number << shift, { size: 32 }),
        mask: numberToHex(((1n << bits) - 1n) << shift, { size: 32 }),
      },
      text: `${target} = ${value}${value.startsWith('now') ? ` (${number})` : ''}`,
    };
  });

  const { candidates, notCopied, lengths } = candidateSlots(policy.storageLayout, keys);
  const wanted = [
    ...candidates.map((c) => c.slot),
    ...preset.map((p) => BigInt(p.write.slot)),
    ...spec.extraSlots.map((slot) => BigInt(slot)),
  ];
  const slots = [...new Set(wanted)];

  // What the node would hand willPay: the gas limit less the intrinsic cost.
  const asks = input.asks.map(({ context, call }) => {
    const data = willPayCalldata(context);
    // A direct call carries the willPay calldata itself; a sponsored one the request's data.
    const bytes = call
      ? data.slice(2)
      : `${context.calls[0]?.data.slice(2) ?? ''}${context.payerData.slice(2)}`;
    const zeros = (bytes.match(/../g) ?? []).filter((byte) => byte === '00').length;
    const intrinsic = 21_000n + BigInt(4 * zeros + 16 * (bytes.length / 2 - zeros));
    const limit = call?.gas ?? context.gasLimit;
    const left = limit > intrinsic ? limit - intrinsic : 0n;
    return {
      sender: call?.from ?? context.sender,
      data,
      gas: left < MAX_AUTHORIZATION_GAS ? left : MAX_AUTHORIZATION_GAS,
    };
  });
  const senders = new Set(asks.map((a) => a.sender));
  if (senders.has(borrow) || spec.owner === borrow) {
    throw new InputError(`${source}: the borrowed address cannot also be the owner or a sender.`);
  }

  // biome-ignore lint/complexity/useMathMinMax: these are bigint, which Math.max rejects.
  const gas = SETUP_GAS + asks.reduce((max, a) => (a.gas > max ? a.gas : max), 0n);
  const balance = quantity(await rpc.result('eth_getBalance', [spec.owner, at]), 'balance');
  const overrides: Record<string, { code?: Hex; state?: object; balance?: Hex }> = {
    [borrow]: { code: SETUP_DRIVER_CODE, state: {}, balance: '0x0' },
    [CREATION]: { code: creation },
  };
  for (const sender of senders) overrides[sender] = { code: SETUP_DRIVER_CODE };
  // The node takes gas x price from the caller first; adding it keeps the real balance visible.
  overrides[spec.owner] = {
    ...overrides[spec.owner],
    balance: numberToHex(balance + gas * block.baseFee),
  };

  const data = encodeFunctionData({
    abi: setupDriverAbi,
    functionName: 'wontpaySetup',
    args: [CREATION, calls.map((c) => c.data), preset.map((p) => p.write), asks, slots.map(word)],
  });
  const call = {
    from: spec.owner,
    to: borrow,
    data,
    gas: numberToHex(gas),
    gasPrice: numberToHex(block.baseFee),
  };
  const got = readCall(await rpc.request('eth_call', [call, at, overrides]));
  if (got.kind !== 'ok') {
    const why = got.kind === 'unknown' ? got.message : `the call was ${got.kind}`;
    throw new CannotJudgeError(`The setup could not be run on this endpoint: ${why}.`);
  }
  const out = decodeFunctionResult({
    abi: setupDriverAbi,
    functionName: 'wontpaySetup',
    data: got.data,
  });

  if (out.failedAt === 1n) {
    throw new InputError(
      `${source}:${spec.line}: the constructor of ${policy.contract} reverted ${revertText(policy.abi, out.reason)}.`,
    );
  }
  if (out.failedAt === 2n) {
    throw new InputError(
      `${source}:${spec.line}: the runtime code of ${policy.contract} cannot be deployed (it may exceed the size limit).`,
    );
  }
  if (out.failedAt > 2n) {
    const failed = calls[Number(out.failedAt - 3n)];
    throw new InputError(
      `${source}:${failed?.line}: setup call ${failed?.text} reverted ${revertText(policy.abi, out.reason)}. All setup calls come from the owner ${spec.owner}; setups that need several callers are not supported.`,
    );
  }

  const read = new Map(slots.map((slot, i) => [slot, BigInt(out.values[i] ?? 0)]));
  const value = (slot: bigint) => read.get(slot) ?? 0n;
  const state: Overlay['state'] = {};
  for (const [slot, held] of read) {
    if (held !== 0n) state[word(slot)] = word(held);
  }
  const variables = policy.storageLayout.storage.map((entry) => {
    const own = candidates.filter((c) => c.variable === entry.label);
    return {
      name: entry.label,
      type: policy.storageLayout.types?.[entry.type]?.label ?? entry.type,
      read: own.length,
      set: own.filter((c) => value(c.slot) !== 0n).length,
    };
  });
  const [erc165, none, sponsor] = out.interfaces;
  // An empty mapping may be truly empty, or keyed by something that cannot be guessed.
  const empty = variables
    .filter((v) => v.set === 0 && v.type.startsWith('mapping') && calls.length > 0)
    .map(
      (v) => `${v.name}: nothing under any key tried (empty, or keyed by something unguessable)`,
    );

  return {
    overlay: { address: borrow, code: out.runtime, state },
    approved: [...out.approved],
    report: {
      contract: policy.contract,
      borrowed: borrow,
      owner: spec.owner,
      runtimeBytes: (out.runtime.length - 2) / 2,
      codeHash: keccak256(out.runtime),
      setupCalls: calls.map((c) => c.text),
      preset: preset.map((p) => p.text),
      variables,
      notCopied: [...notCopied, ...tooLong(lengths, value), ...empty],
      passesDepositProbes: erc165 === 2 && none === 1 && sponsor === 2,
      warnings,
    },
  };
}

const word = (n: bigint): Hex => numberToHex(n, { size: 32 });
