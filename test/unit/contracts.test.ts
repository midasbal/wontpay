// The check contracts, replayed against what the node answered when they were recorded. A changed
// contract compiles to other bytes, which the recording does not have, so it fails here.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { runContract } from '../../scripts/contract-check.ts';
import { demonstrate } from '../../scripts/field-order.ts';
import { demonstrate as identity } from '../../scripts/identity.ts';
import { loadFixture, replayRpc, root } from '../helpers/fixtures.ts';

test('QuotaSponsor: caller, owner only, rule removal, call shape and ERC-165', async () => {
  const fixture = loadFixture('contract-quota-sponsor');
  const [file, name] = (fixture.subject.contract as string).split(':') as [string, string];
  const [checks, failed] = (await runContract(replayRpc(fixture), file, name)) as [
    bigint,
    string[],
  ];
  assert.equal(checks, 19n);
  assert.deepEqual(failed, []);
});

test('the field order demonstration reproduces', async () => {
  const lines: string[] = [];
  const ok = await demonstrate(replayRpc(loadFixture('demo-field-order')), (l) => lines.push(l));
  assert.ok(ok);
  assert.match(lines.join('\n'), /PASS {2}an ordinary request[\s\S]*mutant +refused, sender pays/);
});

test('the mutant differs from the reference policy only in the struct', () => {
  const lines = (path: string) =>
    readFileSync(join(root, 'contracts', path), 'utf8')
      .split('\n')
      .filter((line) => !line.startsWith('//'));
  const reference = lines('QuotaSponsor.sol');
  const mutant = lines('mutant/QuotaSponsorStarterOrder.sol');
  assert.equal(mutant.length, reference.length);
  const changed = mutant.flatMap((line, i) =>
    line === reference[i] ? [] : [`${reference[i]?.trim()} -> ${line.trim()}`],
  );
  assert.deepEqual(changed, [
    'uint64 gasLimit; -> uint64 contextFlags;',
    'uint256 maxFeePerGas; -> uint256 gasLimit;',
    'uint256 maxPriorityFeePerGas; -> uint256 maxFeePerGas;',
  ]);
});

test('on the node, a bystander moves under the flawed policy and not under the reference', async () => {
  const lines: string[] = [];
  const ok = await identity(replayRpc(loadFixture('demo-identity')), (l) => lines.push(l));
  assert.ok(ok);
  const text = lines.join('\n');
  assert.match(
    text,
    /Reference policy.*\n {2}PASS {2}refused, sender pays\n {2}watched user: unmoved/,
  );
  assert.match(text, /DO NOT DEPLOY.*\n {2}FAIL {2}success, sponsor pays\n {2}watched user: MOVED/);
  assert.match(
    text,
    /quota of watched account user: expected unchanged, got a change of -150000000/,
  );
});

test('the flawed identity policy differs from the reference only in whom it charges', () => {
  const lines = (path: string) =>
    readFileSync(join(root, 'contracts', path), 'utf8')
      .replace(/ {4}\/\/\/ THE FLAW[\s\S]*?\n {4}}\n\n/, '')
      .split('\n')
      .filter((line) => !line.startsWith('//') && line !== '');
  const reference = lines('QuotaSponsor.sol');
  const flawed = lines('mutant/PayerDataIdentity.sol');
  assert.equal(flawed.length, reference.length);
  const changed = flawed.flatMap((line, i) => (line === reference[i] ? [] : [line.trim()]));
  assert.deepEqual(changed, [
    'contract PayerDataIdentity {',
    'Account storage account = accounts[identity(ctx)];',
    'emit Sponsored(identity(ctx), period, cost, left - cost);',
    'left = remaining(identity(ctx));',
    'if (accounts[identity(ctx)].limit == 0) return (Reason.NO_QUOTA, left);',
  ]);
});
