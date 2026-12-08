// The bundled evidence under rewritten line endings, as a checkout or archive tool might leave it.
// Chain answers are the recordings. On Windows CI this file also runs on a checkout that git
// itself converted (WONTPAY_EXPECT_CRLF).
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { type PackFiles, verify } from '../../src/core/index.ts';
import { readPack } from '../../src/node/index.ts';
import { loadFixture, replayRpc, root } from '../helpers/fixtures.ts';

const PACKS = [
  ['faucet-sponsor', 'verify-faucet'],
  ['faucet-quota-order', 'verify-order'],
  ['faucet-direct-calls', 'verify-direct'],
  ['faucet-direct-calls-watch', 'verify-watch'],
] as const;

const converted = (files: PackFiles): PackFiles =>
  Object.fromEntries(
    Object.entries(files).map(([path, text]) => [
      path,
      text.replaceAll('\r\n', '\n').replaceAll('\n', '\r\n'),
    ]),
  );

for (const [pack, fixture] of PACKS) {
  test(`${pack} verifies whatever its line endings`, async () => {
    const onDisk = readPack(join(root, 'evidence', 'rehearsal', pack));
    if (process.env.WONTPAY_EXPECT_CRLF) {
      assert.ok(onDisk['attribution.md']?.includes('\r\n'), 'the checkout was not converted');
    }
    for (const files of [onDisk, converted(onDisk)]) {
      const report = await verify(replayRpc(loadFixture(fixture)), files);
      assert.deepEqual(report.differences, []);
    }
    // Line endings are all that is forgiven.
    const edited = converted(onDisk);
    edited['attribution.md'] = `${edited['attribution.md']}one more line\r\n`;
    const report = await verify(replayRpc(loadFixture(fixture)), edited);
    assert.deepEqual(report.differences, [
      'attribution.md is not what the data in the pack produces',
    ]);
  });
}
