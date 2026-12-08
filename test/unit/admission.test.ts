// Constructed states for the paths the chain cannot show without M and G. Not chain data.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type AccountState, admissionChecks, type VaultState } from '../../src/core/index.ts';

const sender: AccountState = {
  address: '0x1111111111111111111111111111111111111111',
  exists: true,
  balance: 1n,
  nonce: 0n,
  codeHash: '0x',
};
const vault: VaultState = {
  payer: '0x2222222222222222222222222222222222222222',
  locked: 1000n,
  maxGasPrice: 10n,
  pendingWithdrawal: { amount: 0n, claimableAtBlock: 0n },
};
const input = {
  sender,
  vault,
  baseFee: 1n,
  maxFeePerGas: 1n,
  maxPriorityFeePerGas: 0n,
  waterLevel: null,
  nodeSaysBelowWaterLevel: false,
};
const status = (over: object, name: string) =>
  admissionChecks({ ...input, ...over }).find((c) => c.name === name)?.status;

test('the water level is unknown without M and G, and computed with them', () => {
  assert.equal(status({}, 'water level'), 'unknown');
  const level = (maxTxGas: bigint) => ({ waterLevel: { maxTxPerBlock: 10n, maxTxGas } });
  assert.equal(status(level(10n), 'water level'), 'pass'); // 10 x 10 x 10 = 1000
  assert.equal(status(level(11n), 'water level'), 'fail');
});

test('what cannot be read is unknown, not passed', () => {
  assert.equal(status({ sender: { ...sender, exists: null } }, 'sender account exists'), 'unknown');
  assert.equal(
    status({ vault: { ...vault, maxGasPrice: null } }, 'vault max gas price'),
    'unknown',
  );
  assert.equal(status({ maxPriorityFeePerGas: 2n }, 'fee floor'), 'fail');
});
