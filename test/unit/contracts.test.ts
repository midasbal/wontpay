// The check contracts, replayed against what the node answered when they were recorded. A changed
// contract compiles to other bytes, which the recording does not have, so it fails here.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { runContract } from '../../scripts/contract-check.ts';
import { demonstrate } from '../../scripts/field-order.ts';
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
