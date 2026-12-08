// Read-only calls against a real endpoint. Not run by `npm test`.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { type Hex, keccak256, numberToHex } from 'viem';
import {
  ATLANTIC,
  check,
  createRpc,
  explain,
  type PaymentContext,
  parseSuite,
  readCall,
  selfTest,
  willPayCalldata,
} from '../../src/core/index.ts';

const url = process.env.WONTPAY_RPC_URL;
const rpc = createRpc(url ? { url } : {});

test('the endpoint passes the self-test', async () => {
  const report = await selfTest(rpc);
  assert.equal(report.passed, true, JSON.stringify(report.checks));
});

/** Runtime code that approves only if the calldata it receives hashes to `expected`. */
const approvesOnly = (expected: Hex): Hex => `0x365f5f37365f207f${expected.slice(2)}145f5260205ff3`;

test('the context builder produces byte for byte what the node passes to willPay', async () => {
  const head = (await rpc.result('eth_getBlockByNumber', ['latest', false])) as {
    baseFeePerGas: Hex;
  };
  const baseFee = BigInt(head.baseFeePerGas);
  const sender = '0x0000000000000000000000000000000077706179';
  const to = '0x3333333333333333333333333333333333333333';
  const context: PaymentContext = {
    chainId: ATLANTIC.chainId,
    sender,
    nonce: 0n, // the node passes 0 in simulation
    gasLimit: 120_000n,
    maxFeePerGas: 2n * baseFee,
    maxPriorityFeePerGas: baseFee,
    calls: [{ to, value: 0n, data: '0xaabbccdd' }],
    payerData: '0xc0ffee',
  };
  const verdict = async (expected: PaymentContext, fees: Record<string, Hex>) => {
    const call = {
      from: sender,
      to,
      data: '0xaabbccdd',
      value: '0x0',
      gas: numberToHex(context.gasLimit),
      payer: ATLANTIC.faucetSponsor,
      type: '0x53',
      payerData: '0xc0ffee',
      ...fees,
    };
    const code = approvesOnly(keccak256(willPayCalldata(expected)));
    const params = [call, 'latest', { [ATLANTIC.faucetSponsor]: { code } }];
    return readCall(await rpc.request('eth_call', params)).kind;
  };
  const gasPrice = { gasPrice: numberToHex(2n * baseFee) };
  const maxFee = {
    maxFeePerGas: numberToHex(2n * baseFee),
    maxPriorityFeePerGas: numberToHex(baseFee),
  };
  assert.equal(await verdict(context, gasPrice), 'ok');
  assert.equal(await verdict(context, maxFee), 'ok');
  assert.equal(await verdict({ ...context, nonce: 1n }, gasPrice), 'revert');
});

test('explain works end to end on a refused transaction', async () => {
  const story = await explain(
    rpc,
    '0xeadb61214406162630a6ce02033790edd4e816b1f3676a3d70ffa7d3c218082a',
  );
  assert.equal(story.outcome, 'refused');
  assert.equal(story.paidBy, 'sender');
});

test('the bundled FaucetSponsor scenario passes', async () => {
  const path = join(import.meta.dirname, '..', '..', 'scenarios', 'faucet-sponsor.yaml');
  const report = await check(rpc, parseSuite(readFileSync(path, 'utf8')));
  const verdicts = report.steps.map((step) => `${step.result} ${step.outcome}`);
  assert.deepEqual(verdicts, ['pass success', 'pass refused', 'pass refused', 'pass rejected']);
  assert.equal(report.steps[1]?.feeFormsDisagree, true);
});
