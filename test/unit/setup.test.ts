// Overlays of undeployed policies. Chain answers are recorded; shape and layout tests use plain
// inputs and local compilation, with no chain data.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { encodeErrorResult, encodeFunctionResult, parseAbi, toFunctionSelector } from 'viem';
import { run } from '../../src/cli/run.ts';
import {
  check,
  checkShape,
  type PolicyArtifact,
  parseSuite,
  prove,
  snapshot,
} from '../../src/core/index.ts';
import { candidateSlots, emptyKeys, locate, tooLong } from '../../src/core/setup/layout.ts';
import { setupDriverAbi } from '../../src/core/setup/run.ts';
import { compileSource, loadPolicy } from '../../src/node/policy.ts';
import { loadFixture, loadSuite, replayRpc, root } from '../helpers/fixtures.ts';

async function recorded(name: string) {
  const fixture = loadFixture(name);
  const suite = loadSuite(fixture.subject.scenario as string);
  const policy = loadPolicy(
    suite.policy as NonNullable<typeof suite.policy>,
    join(root, suite.source),
  );
  return check(replayRpc(fixture), suite, { policy });
}

test('the reference policy passes its scenarios, among them the spike 16', async () => {
  const names = ['rules', 'spent-today', 'spent-yesterday', 'unconfigured', 'shared-quota'];
  const ids: string[] = [];
  for (const name of names) {
    const report = await recorded(`check-ref-${name}`);
    assert.equal(report.passed, report.steps.length, name);
    assert.ok(report.overlay?.passesDepositProbes, name);
    assert.deepEqual(report.overlay.warnings, [], name);
    assert.match(report.caveats[0] ?? '', /borrowed address and vault.*nonce 0, no receipt/);
    ids.push(...report.steps.flatMap((s) => s.name.match(/^S\d\d/) ?? []));
  }
  assert.deepEqual(
    ids.sort(),
    Array.from({ length: 16 }, (_, i) => `S${String(i + 1).padStart(2, '0')}`),
  );
});

test('a raw storage preset is reported as one', async () => {
  const report = await recorded('check-ref-spent-today');
  assert.equal(report.overlay?.preset.length, 2);
  assert.match(
    report.overlay.preset.join('\n'),
    /accounts\[0x\w{40}\]\.period = now \/ 86400 \(\d+\)/,
  );
});

test('a copy that misses storage gives no verdict, and an extra slot repairs it', async () => {
  const missing = await recorded('check-hashed-key');
  assert.equal(missing.steps[0]?.outcome, 'undetermined');
  assert.match(
    missing.steps[0].detail,
    /does not answer like the setup run, where willPay approved/,
  );
  assert.match(
    missing.overlay?.notCopied.join('\n') ?? '',
    /^members: nothing under any key tried/,
  );

  const given = await recorded('check-hashed-key-extra');
  assert.equal(given.steps[0]?.result, 'pass');
});

test('the field order mutant fails its scenario, and says why', async () => {
  const fixture = loadFixture('demo-field-order');
  let out = '';
  const code = await run(['check', 'scenarios/field-order/mutant.yaml', '--no-color'], {
    out: (text) => {
      out += text;
    },
    err: () => {},
    env: {},
    color: false,
    rpc: replayRpc(fixture),
  });
  assert.equal(code, 1);
  assert.match(out, /^OVERLAY, QuotaSponsor is not deployed:/m);
  assert.match(out, /FAIL {2}1\. an ordinary request +success, sponsor +refused, sender/);
  assert.match(out, /WARNING willPay's context struct is not named as in the specification/);
});

test('a sponsor that is not deployed cannot be sent to or snapshotted', async () => {
  const suite = loadSuite('scenarios/field-order/mutant.yaml');
  const never = replayRpc({ ...loadFixture('demo-field-order'), exchanges: [] });
  await assert.rejects(
    prove(never, suite, { signers: {}, runId: 'x', confirm: async () => true } as never),
    /not deployed/,
  );
  await assert.rejects(snapshot(never, suite), /needs a deployed sponsor/);
});

const SCENARIO = (policy: string) => `version: 1
name: n
sponsor:
${policy}
accounts:
  user: 0xdDB104E537a4A5Ed29d302E55a3ABE7F9Ff8f479
steps:
  - { name: s, from: user, to: user, gas: 100000, expect: { outcome: success } }
`;

test('setups the method cannot reproduce are refused in the file, with the line', () => {
  const bad = (policy: string, message: RegExp) =>
    assert.throws(() => parseSuite(SCENARIO(policy), { source: 'f.yaml' }), message);
  const base = '  policy:\n    source: a.sol\n    owner: user\n    setup:\n';
  bad(`${base}      - { call: add, from: user }`, /f\.yaml:8:\d+: setup calls all come from/);
  bad(`${base}      - { call: add, value: 1 }`, /that send value are not supported/);
  bad('  policy: { source: a.sol, artifact: a.json, owner: user }', /exactly one of/);
  bad(
    '  address: 0x0873E89858D3B08da1B7Bd63a8846a12FfdB1356\n  policy: { source: a.sol, owner: user }',
    /either deployed \(address\) or not \(policy\)/,
  );
});

test('proxy, initializer, unlinked and non-sponsor contracts are refused by shape', () => {
  const good = loadPolicy(
    loadSuite('scenarios/field-order/mutant.yaml').policy as never,
    join(root, 'scenarios/field-order/mutant.yaml'),
  );
  const fn = (name: string) =>
    ({ type: 'function', name, inputs: [], outputs: [], stateMutability: 'nonpayable' }) as const;
  const shaped = (change: Partial<PolicyArtifact>) => () => checkShape({ ...good, ...change });
  assert.throws(shaped({ abi: [...good.abi, fn('initialize')] }), /proxy.*found "initialize"/);
  assert.throws(shaped({ abi: [...good.abi, fn('upgradeToAndCall')] }), /does not support proxy/);
  assert.throws(
    shaped({
      storageLayout: {
        types: good.storageLayout.types,
        storage: [{ label: '_initialized', slot: '0', offset: 0, type: 't_uint8' }],
      },
    }),
    /found "_initialized"/,
  );
  assert.throws(shaped({ creationCode: '0x6000__$abc$__' }), /unlinked libraries/);
  assert.throws(shaped({ abi: [fn('willPay')] }), /no willPay with the specification's signature/);
});

const shapes = join(root, 'test/contracts/Shapes.sol');
const layout = compileSource(shapes).contracts?.[shapes]?.Shapes?.storageLayout as never;

test('what cannot be copied is named', () => {
  const keys = emptyKeys();
  keys.address.add('0xdDB104E537a4A5Ed29d302E55a3ABE7F9Ff8f479');
  const found = candidateSlots(layout, keys);
  assert.match(found.notCopied.join('\n'), /nested\[0x\w{40}\]: no bytes4 key appears/);
  assert.match(found.notCopied.join('\n'), /byName: no string key appears/);
  // Long arrays and strings are only known to be long once their length has been read.
  const long = tooLong(found.lengths, (slot) => (slot === found.lengths[0]?.slot ? 40n : 601n));
  assert.deepEqual(long, [
    'list: 40 elements, only the first 32 are copied',
    'label: 300 bytes, only the first 256 are copied',
  ]);
});

test('a packed field is located by name', () => {
  const place = locate(layout, 'pair.high', (key) => key);
  assert.deepEqual(typeof place === 'string' ? place : [place.slot, place.offset, place.size], [
    0n,
    16,
    16,
  ]);
  assert.match(String(locate(layout, 'pair', (k) => k)), /name one of its parts/);
  assert.match(String(locate(layout, 'nothing', (k) => k)), /no variable "nothing"/);
});

test('artifacts load like sources, and one without a storage layout is refused', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'wontpay-artifact-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(root, 'contracts/QuotaSponsor.sol');
  const compiled = compileSource(path).contracts?.[path]?.QuotaSponsor;
  const spec = { source: null, contract: null } as never as Parameters<typeof loadPolicy>[0];
  const load = (file: string, json: unknown) => {
    writeFileSync(join(dir, file), JSON.stringify(json));
    return loadPolicy({ ...spec, artifact: file }, join(dir, 'scenario.yaml'));
  };
  const bytecode = { object: `0x${compiled?.evm?.bytecode?.object}` };
  const { abi, storageLayout } = compiled ?? {};
  const foundry = load('QuotaSponsor.json', { abi, bytecode, storageLayout });
  const buildInfo = load('info.json', {
    output: { contracts: { 'src/QuotaSponsor.sol': { QuotaSponsor: compiled } } },
  });
  assert.equal(foundry.contract, 'QuotaSponsor');
  assert.equal(foundry.creationCode, buildInfo.creationCode);
  assert.throws(
    () => load('plain.json', { contractName: 'QuotaSponsor', abi, bytecode: bytecode.object }),
    /no storageLayout.*--extra-output storageLayout/,
  );
});

// Constructed: a recorded run whose answer to the setup call is replaced by a failure report.
test('a reverting setup call is reported with its line and reason', async () => {
  const fixture = loadFixture('check-hashed-key');
  const suite = loadSuite(fixture.subject.scenario as string);
  const policy = loadPolicy(
    suite.policy as NonNullable<typeof suite.policy>,
    join(root, suite.source),
  );
  const reason = encodeErrorResult({
    abi: parseAbi(['error Error(string)']),
    errorName: 'Error',
    args: ['not the admin'],
  });
  const failed = encodeFunctionResult({
    abi: setupDriverAbi,
    functionName: 'wontpaySetup',
    result: {
      failedAt: 3n,
      reason,
      runtime: '0x',
      values: [],
      approved: [],
      interfaces: [0, 0, 0],
    },
  });
  const exchanges = fixture.exchanges.map((e) => {
    const data = (e.params[0] as { data?: string } | undefined)?.data;
    return data?.startsWith(toFunctionSelector(setupDriverAbi[0]))
      ? { ...e, response: { result: failed } }
      : e;
  });
  await assert.rejects(
    check(replayRpc({ ...fixture, exchanges }), suite, { policy }),
    /hashed-key\.yaml:\d+: setup call add\(0x\w{40}\) reverted with Error\(not the admin\)\..*several callers are not supported/,
  );
});
