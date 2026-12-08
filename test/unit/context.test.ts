import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decodeFunctionData } from 'viem';
import {
  contextFromTransaction,
  fromRpcTransaction,
  sponsorAbi,
  willPayCalldata,
} from '../../src/core/index.ts';
import { loadFixture, recordedResult } from '../helpers/fixtures.ts';

const json = recordedResult(loadFixture('E2'), 'eth_getTransactionByHash') as Record<
  string,
  unknown
>;
const tx = fromRpcTransaction(json);
const sender = '0xdDB104E537a4A5Ed29d302E55a3ABE7F9Ff8f479';

test('willPay calldata has the specification selector and field order', () => {
  const data = willPayCalldata(contextFromTransaction(tx, sender));
  assert.equal(data.slice(0, 10), '0x1e0cf379');
  const word = (i: number) => BigInt(`0x${data.slice(10 + 64 * i, 74 + 64 * i)}`);
  // Word 0 is the offset of the tuple; its head follows.
  assert.equal(word(1), tx.chainId);
  assert.equal(word(2), BigInt(sender));
  assert.equal(word(3), tx.nonce);
  assert.equal(word(4), tx.gas);
  assert.equal(word(5), tx.maxFeePerGas);
  assert.equal(word(6), tx.maxPriorityFeePerGas);
  const [decoded] = decodeFunctionData({ abi: sponsorAbi, data }).args;
  assert.equal(decoded.calls.length, 1);
  assert.equal(decoded.payerData, '0x');
});

test('contract creation uses the zero address as destination (constructed input)', () => {
  const context = contextFromTransaction({ ...tx, to: null }, sender);
  assert.equal(context.calls[0]?.to, '0x0000000000000000000000000000000000000000');
});
