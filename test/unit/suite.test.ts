import assert from 'node:assert/strict';
import { test } from 'node:test';
import { InputError, parseSuite } from '../../src/core/index.ts';
import { loadSuite } from '../helpers/fixtures.ts';

const file = `version: 1
name: example
sponsor:
  address: 0x0873E89858D3B08da1B7Bd63a8846a12FfdB1356
accounts:
  a:
  b: 0x1111111111111111111111111111111111111111
steps:
  - name: one
    from: a
    to: b
    gas: 50000
    value: 1.5 gwei
    maxFeePerGas: 2 gwei
    maxPriorityFeePerGas: base
    expect: { outcome: success }
`;
const given = { a: '0x2222222222222222222222222222222222222222' };

const problems = (text: string, accounts: Record<string, string> = given): string => {
  try {
    parseSuite(text, { source: 'f.yaml', accounts });
    return '';
  } catch (error) {
    assert.ok(error instanceof InputError);
    return error.message;
  }
};

test('a valid file', () => {
  const suite = parseSuite(file, { accounts: given });
  const [step] = suite.steps;
  assert.equal(suite.accounts.a, given.a);
  assert.equal(step?.value, 1_500_000_000n);
  assert.equal(step?.maxFeePerGas, 2_000_000_000n);
  assert.equal(step?.maxPriorityFeePerGas, 'base');
  assert.equal(step?.to, '0x1111111111111111111111111111111111111111');
  assert.equal(suite.chainId, 688689n);
});

test('the bundled files parse', () => {
  for (const path of [
    'scenarios/faucet-sponsor.yaml',
    'scenarios/faucet-quota-order.yaml',
    'test/scenarios/admission-fees.yaml',
  ]) {
    assert.ok(loadSuite(path).steps.length > 0, path);
  }
});

test('problems name their line and column', () => {
  const cases: [string, string, RegExp][] = [
    ['gas: 50000', 'gas: lots', /f\.yaml:12:10: step\.gas must be a whole number/],
    ['gas: 50000', 'gas: 100', /f\.yaml:12:10: step\.gas must be at least 21000/],
    ['to: b', 'to: nobody', /f\.yaml:11:9: step\.to .* must be a 20-byte address/],
    ['from: a', 'from: z', /f\.yaml:10:11: step\.from must name an account/],
    ['outcome: success', 'outcome: ok', /f\.yaml:16:24: expect\.outcome must be one of/],
    [
      '{ outcome: success }',
      '{ outcome: success, quota: reserved }',
      /f\.yaml:16:.*needs a "quota"/,
    ],
    ['version: 1', 'version: 2', /f\.yaml:1:10: only "version: 1"/],
    ['name: example', 'nmae: example', /f\.yaml:2:1: unknown key "nmae"/],
    ['  address:', '  policy: x\n  address:', /f\.yaml:4:11: sponsor\.policy must be a mapping/],
    ['value: 1.5 gwei', 'value: 1.5', /f\.yaml:13:12: step\.value must be wei/],
  ];
  for (const [from, to, expected] of cases) {
    assert.match(problems(file.replace(from, to)), expected, to);
  }
});

test('syntax errors, missing keys and missing addresses are reported', () => {
  assert.match(problems('version: 1\nname: [oops\n'), /f\.yaml:\d+:\d+: /);
  assert.match(problems(file.replace(/ {4}gas: 50000\n/, '')), /f\.yaml:9:5: step needs "gas"/);
  assert.match(problems(file, {}), /account "a" has no address: pass --account a=0x\.\.\./);
  const two = problems(file.replace('gas: 50000', 'gas: x').replace('to: b', 'to: y'));
  assert.equal(two.split('\n').length, 2);
});

test('the sponsor and parts of data and payerData can be accounts supplied at run time', () => {
  const slotted = file
    .replace('address: 0x0873E89858D3B08da1B7Bd63a8846a12FfdB1356', 'address: s')
    .replace('accounts:\n', 'accounts:\n  s:\n')
    .replace(
      'to: b\n',
      'to: b\n    payerData: 0x000000000000000000000000{a}\n    data: "0xaabbccdd{b}"\n',
    );
  const sponsor = '0x0873E89858D3B08da1B7Bd63a8846a12FfdB1356';
  const suite = parseSuite(slotted, { accounts: { ...given, s: sponsor } });
  assert.equal(suite.sponsor.address, sponsor);
  assert.equal(suite.steps[0]?.payerData, `0x${'0'.repeat(24)}${given.a.slice(2)}`);
  assert.equal(suite.steps[0]?.data, `0xaabbccdd${'11'.repeat(20)}`);

  assert.match(problems(slotted), /account "s" has no address: pass --account s=0x/);
  const unnamed = slotted.replace('{b}', '{z}');
  assert.match(problems(unnamed, { ...given, s: sponsor }), /"\{z\}" is not an account/);
  const empty = slotted.replace('accounts:\n', 'accounts:\n  c:\n').replace('{b}', '{c}');
  assert.match(problems(empty, { ...given, s: sponsor }), /account "c" has no address/);
});
