import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fixtureNames, loadFixture } from '../helpers/fixtures.ts';

test('every fixture is recorded chain data with provenance', () => {
  assert.equal(fixtureNames.length, 83);
  for (const name of fixtureNames) {
    const fixture = loadFixture(name);
    assert.equal(fixture.label, 'recorded chain data', name);
    assert.equal(fixture.chainId, 688689, name);
    assert.ok(fixture.endpointHost && !fixture.endpointHost.includes('/'), name);
    assert.ok(!Number.isNaN(Date.parse(fixture.retrievedAt)), name);
    assert.ok(fixture.blocks.length > 0 || name === 'ordinary-tx', name);
    for (const block of fixture.blocks) assert.match(block.hash, /^0x[0-9a-f]{64}$/, name);
    const { txHash, scenario, pack, contract, argv, guard } = fixture.subject;
    if (guard) {
      assert.match(name, /^guard-/);
      assert.ok(guard.from && guard.now && guard.nonce, name);
    } else if (argv) {
      assert.match(name, /^monitor-/);
      assert.equal(argv[0], 'monitor', name);
    } else if (contract) assert.match(contract, /^contracts\/.+\.sol:\w+$/, name);
    else if (pack) assert.match(pack, /^evidence\//, name);
    else assert.ok(scenario ? scenario.endsWith('.yaml') : /^0x[0-9a-f]{64}$/.test(txHash), name);
    assert.ok(fixture.exchanges.length > 0, name);
  }
});
