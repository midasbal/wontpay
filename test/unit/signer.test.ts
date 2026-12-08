import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type Address, parseTransaction } from 'viem';
import { signPlainTx, signSponsoredTx } from '../../src/core/index.ts';
import { envSigners } from '../../src/node/index.ts';
import { KEYS, USER, workspace } from '../helpers/run.ts';

// The specification's vector and public test key. Not chain data.
const payerData =
  '0x8db884349cab407ff72e20e2210dce9c197fb20972669e5229c63b6797a9786813be0756a50d40116344bea784813e3edc06c12297b69c28bb517609c3da324f00';
const signed =
  '0x53f8aa82053980010a82c3508080826000c0941563915e194d8cfba1943570603f7606a3115508b8418db884349cab407ff72e20e2210dce9c197fb20972669e5229c63b6797a9786813be0756a50d40116344bea784813e3edc06c12297b69c28bb517609c3da324f0001a095792930f25103b264d0214d94b1474761e60ac682fcf4fb872025f7fc0464d0a04ada0eb20f64b5be56c19f9c34fcf026079129a9393da5d5171ab398a1d441eb';

test('a signer from an env file reproduces the specification vector byte for byte', async (t) => {
  const { envFile } = workspace(t);
  const { user } = envSigners([envFile], { user: 'USER_KEY' });
  assert.ok(user);
  const got = await signSponsoredTx(
    {
      chainId: 1337n,
      nonce: 0n,
      maxPriorityFeePerGas: 1n,
      maxFeePerGas: 10n,
      gas: 50_000n,
      to: null,
      value: 0n,
      data: '0x6000',
      accessList: [],
      payer: '0x1563915e194d8cfba1943570603f7606a3115508' as Address,
      payerData,
    },
    user,
  );
  assert.equal(got.raw, signed);
  assert.equal(got.hash, '0xc66e09ea428485b2dbf61a7c74b39acaf302aa8670b3dd7d4f212c06709607fe');
  // Nothing on the signer carries the key.
  assert.ok(!JSON.stringify(user).includes(KEYS.user.slice(2)));
  assert.deepEqual(Object.keys(user).sort(), ['address', 'signHash']);
});

test('the commitment is a type 2 transaction to the signer with no value', async (t) => {
  const { envFile } = workspace(t);
  const { user } = envSigners([envFile], { user: 'USER_KEY' });
  assert.ok(user);
  const data = `0x${'ab'.repeat(32)}` as const;
  const { raw } = await signPlainTx(
    {
      chainId: 688689n,
      nonce: 3n,
      maxFeePerGas: 2n,
      maxPriorityFeePerGas: 0n,
      gas: 30_000n,
      to: USER,
      data,
    },
    user,
  );
  const tx = parseTransaction(raw);
  assert.equal(tx.type, 'eip1559');
  assert.equal(tx.data, data);
  assert.equal(tx.value, undefined);
});
