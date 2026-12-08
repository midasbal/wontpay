// A constructed endpoint, to pin down the ordering rules. None of this is chain data.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { encodeFunctionResult, type Hex, numberToHex, pad } from 'viem';
import { check, createRpc, parseSuite } from '../../src/core/index.ts';
import { DRIVER_CODE } from '../../src/core/simulate/driver-code.ts';
import { driverAbi } from '../../src/core/simulate/sequence.ts';

type Answer = 'yes' | 'no';

const suite = parseSuite(`version: 1
name: three requests
sponsor: { address: 0x2222222222222222222222222222222222222222 }
accounts: { a: 0x1111111111111111111111111111111111111111 }
steps:
  - { name: one, from: a, to: a, gas: 100001, expect: { outcome: success } }
  - { name: two, from: a, to: a, gas: 100002, expect: { outcome: refused } }
  - { name: three, from: a, to: a, gas: 100003, expect: { outcome: success } }
`);

/** `node`: per step. `alone` and `carried`: what the sequence driver answers. */
function endpoint(node: Answer[], alone: Answer[], carried: Answer[] | null) {
  const word = (value: bigint) => pad(numberToHex(value));
  const reverted = { error: { code: 3, message: 'execution reverted' } };
  const results = (answers: Answer[]) =>
    encodeFunctionResult({
      abi: driverAbi,
      functionName: 'run',
      result: answers.map((a) => ({
        approved: a === 'yes',
        bodyOk: a === 'yes',
        quotaBefore: '0x' as const,
        quotaAfter: '0x' as const,
      })),
    });

  return createRpc({
    transport: {
      host: 'constructed.invalid',
      async send(method, params) {
        const call = (params[0] ?? {}) as { data?: Hex; payer?: string; gas?: Hex; to?: string };
        const overrides = params[2] as Record<string, { code?: Hex; balance?: Hex }> | undefined;
        if (method === 'eth_chainId') return { result: '0xa8231' };
        if (method === 'eth_getBlockByNumber') {
          return { result: { number: '0x10', baseFeePerGas: '0x1', timestamp: '0x1' } };
        }
        if (method === 'eth_getProof') {
          return { result: { balance: '0x1', nonce: '0x0', codeHash: pad('0x1'), isExist: true } };
        }
        if (method === 'eth_createAccessList') return { error: { code: -32601, message: 'no' } };
        if (method === 'eth_estimateGas') return { result: '0x5208' };
        const code = Object.values(overrides ?? {})[0]?.code;
        if (code === DRIVER_CODE) {
          const carry = call.data?.slice(10 + 64, 10 + 128).endsWith('1');
          const answers = carry ? carried : alone;
          return answers ? { result: results(answers) } : reverted;
        }
        if (code) return code.startsWith('0x600060') ? reverted : { result: word(1n) };
        if (call.payer) {
          const step = Number(BigInt(call.gas as Hex) - 100_001n);
          return node[step] === 'yes' ? { result: '0x' } : reverted;
        }
        if (overrides) return { result: word(0n) }; // direct willPay: refused
        // Registry: a funded vault with nothing pending. Anything else is the body call.
        if (call.data?.startsWith('0x59355736')) return { result: word(1000n) };
        if (call.data?.startsWith('0x14bf9d2b')) {
          return { result: `${word(0n)}${word(0n).slice(2)}` };
        }
        return { result: '0x' };
      },
    },
  });
}

const run = async (...args: Parameters<typeof endpoint>) =>
  (await check(endpoint(...args), suite)).steps.map((s) => [s.outcome, s.order]);

test('a later step takes the ordered answer when the driver matches the node', async () => {
  assert.deepEqual(await run(['yes', 'no', 'yes'], ['yes', 'no', 'yes'], ['yes', 'no', 'no']), [
    ['success', 'unaffected'],
    ['refused', 'unaffected'],
    ['refused', 'depends'],
  ]);
});

test('one mismatch anywhere earlier spoils the carried state', async () => {
  // The driver approves step two although the node refuses it, so its writes cannot be believed.
  assert.deepEqual(await run(['yes', 'no', 'yes'], ['yes', 'yes', 'yes'], ['yes', 'yes', 'no']), [
    ['success', 'unaffected'],
    ['undetermined', 'unknown'],
    ['undetermined', 'unknown'],
  ]);
});

test('without the sequence call only the first step is certain', async () => {
  assert.deepEqual(await run(['yes', 'no', 'yes'], ['yes', 'no', 'yes'], null), [
    ['success', 'unaffected'],
    ['undetermined', 'unknown'],
    ['undetermined', 'unknown'],
  ]);
});
