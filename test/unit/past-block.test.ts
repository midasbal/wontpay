// The node judges a sponsor's funds as they are now, whatever block is named. Everything here runs
// on a CONSTRUCTED chain whose node fails the funding check while its registry says the vault could
// pay at the block asked.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { check, parseSuite, replay, type SponsoredTx } from '../../src/core/index.ts';
import { constructedChain, SPONSOR } from '../helpers/chain.ts';
import { FUNDED, SCENARIO, STRANGER, USER } from '../helpers/run.ts';

const suite = parseSuite(SCENARIO, {
  accounts: (name) => (name === 'user' ? USER : STRANGER),
});

test('at the latest block the node funding answer stands', async () => {
  const report = await check(constructedChain(FUNDED, { nodeFunding: 166 }).rpc, suite);
  assert.equal(report.steps[0]?.outcome, 'rejected');
});

test('at a past block it is not taken for that block, and this is said', async () => {
  for (const nodeFunding of [165, 166] as const) {
    const chain = constructedChain(FUNDED, { nodeFunding });
    const report = await check(chain.rpc, suite, { block: 100n });
    const first = report.steps[0];
    assert.equal(first?.outcome, 'success', first?.detail);
    assert.equal(first?.method, 'direct-will-pay');
    assert.equal(first?.forms?.maxFee.outcome, 'undetermined');
    assert.equal(first?.forms?.gasPrice.outcome, 'undetermined');
    assert.equal(first?.feeFormsDisagree, false);
    assert.match(first?.caveats.join(' ') ?? '', /not as it was at block 100/);
    const level = first?.admission.find((c) => c.name === 'water level');
    assert.equal(level?.status, 'unknown');
    assert.match(level?.detail ?? '', /unknown at block 100 without M and G/);
  }
});

test('a past water level that cannot be computed leaves the step undetermined', async () => {
  const chain = constructedChain(FUNDED, { nodeFunding: 164 });
  const report = await check(chain.rpc, suite, { block: 100n });
  assert.equal(report.steps[0]?.outcome, 'undetermined');
  assert.match(report.steps[0]?.detail ?? '', /below the water level now; for block 100/);
});

test('a replay never reports an included transaction as rejected for funds', async () => {
  const tx: SponsoredTx = {
    chainId: 688689n,
    nonce: 0n,
    maxPriorityFeePerGas: 0n,
    maxFeePerGas: 10n,
    gas: 60_000n,
    to: USER,
    value: 0n,
    data: '0x',
    accessList: [],
    payer: SPONSOR,
    payerData: '0x',
  };
  const got = await replay(constructedChain(FUNDED, { nodeFunding: 165 }).rpc, {
    tx,
    sender: USER,
    blockNumber: 101n,
    index: 0,
    effectiveGasPrice: 10n,
    senderBalance: 10n ** 9n,
  });
  assert.equal(got.maxFee.outcome, 'undetermined');
  assert.deepEqual([got.gasPrice.outcome, got.gasPrice.method], ['success', 'direct-will-pay']);
  assert.match(got.caveats.join(' '), /the transaction was included, so they passed then/);
});
