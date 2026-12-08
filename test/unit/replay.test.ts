// Constructed inputs and responses: every recorded transaction was first in its block.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRpc, fromRpcTransaction, replay } from '../../src/core/index.ts';
import { loadFixture, recordedResult } from '../helpers/fixtures.ts';

const json = recordedResult(loadFixture('E2'), 'eth_getTransactionByHash') as Record<
  string,
  unknown
>;
const tx = fromRpcTransaction(json);
const sender = '0xdDB104E537a4A5Ed29d302E55a3ABE7F9Ff8f479';
const rpc = createRpc({
  transport: { host: 'constructed.invalid', send: async () => ({ result: '0x' }) },
});
const input = {
  senderBalance: 10n ** 18n,
  tx,
  sender,
  blockNumber: 10n,
  index: 0,
  effectiveGasPrice: tx.maxFeePerGas,
} as const;
const caveats = async (over: object) =>
  (await replay(rpc, { ...input, ...over })).caveats.join(' ');

test('replay is flagged inexact only when earlier transactions ran in the block', async () => {
  assert.doesNotMatch(await caveats({}), /inexact/);
  assert.match(await caveats({ index: 2 }), /inexact: 2 transaction\(s\) ran earlier/);
});

test('replay warns about a lower maxFeePerGas and about contract creation', async () => {
  assert.match(await caveats({ effectiveGasPrice: 1n }), /lower maxFeePerGas/);
  assert.match(await caveats({ tx: { ...tx, to: null } }), /contract creation is unreliable/);
});
