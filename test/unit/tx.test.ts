import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type Hex, toRlp } from 'viem';
import {
  fromRpcTransaction,
  InputError,
  parseSponsoredTx,
  payerDigest,
  recoverEoaPayer,
  recoverSender,
  senderDigest,
  serializeSponsoredTx,
  sponsoredTxHash,
} from '../../src/core/index.ts';
import { fixtureNames, loadFixture, recordedResult } from '../helpers/fixtures.ts';

const sponsored = fixtureNames.filter((name) => name !== 'ordinary-tx');

test('the 13 known transactions re-encode to their hashes and recover their senders', async () => {
  assert.equal(sponsored.length, 13);
  for (const name of sponsored) {
    const fixture = loadFixture(name);
    const json = recordedResult(fixture, 'eth_getTransactionByHash') as Record<string, unknown>;
    const tx = fromRpcTransaction(json);
    assert.equal(sponsoredTxHash(tx), fixture.subject.txHash, name);
    assert.equal((await recoverSender(tx)).toLowerCase(), json.from, name);
    assert.deepEqual(parseSponsoredTx(serializeSponsoredTx(tx)), tx, name);
  }
});

// Test vector from the specification (public test keys). Not chain data: no EOA-payer
// transaction has been observed on chain.
const vector = {
  signed:
    '0x53f8aa82053980010a82c3508080826000c0941563915e194d8cfba1943570603f7606a3115508b8418db884349cab407ff72e20e2210dce9c197fb20972669e5229c63b6797a9786813be0756a50d40116344bea784813e3edc06c12297b69c28bb517609c3da324f0001a095792930f25103b264d0214d94b1474761e60ac682fcf4fb872025f7fc0464d0a04ada0eb20f64b5be56c19f9c34fcf026079129a9393da5d5171ab398a1d441eb',
  hash: '0xc66e09ea428485b2dbf61a7c74b39acaf302aa8670b3dd7d4f212c06709607fe',
  senderDigest: '0xbcdd6a47eb61aebd0bf0c10495715e0b79117e7574f9c29232a13c1dd469e761',
  payerDigest: '0xa869aff4d1e5e7842591555af8f4d4ae957f4f16ce67846dae43ce4917401143',
  sender: '0x19e7e376e7c213b7e7e7e46cc70a5dd086daff2a',
  payer: '0x1563915e194d8cfba1943570603f7606a3115508',
} as const;

test('specification vector: digests, hash, sender and EOA payer', async () => {
  const tx = parseSponsoredTx(vector.signed);
  assert.equal(tx.to, null);
  assert.equal(sponsoredTxHash(tx), vector.hash);
  assert.equal(senderDigest(tx), vector.senderDigest);
  const sender = await recoverSender(tx);
  assert.equal(sender.toLowerCase(), vector.sender);
  assert.equal(payerDigest(tx, sender), vector.payerDigest);
  assert.equal((await recoverEoaPayer(tx, sender)).toLowerCase(), vector.payer);
});

test('malformed envelopes are rejected (constructed inputs)', () => {
  const tx = parseSponsoredTx(vector.signed);
  const wrongType: Hex = `0x02${vector.signed.slice(4)}`;
  assert.throws(() => parseSponsoredTx(wrongType), InputError);
  assert.throws(() => parseSponsoredTx(`0x53${toRlp(Array(13).fill('0x')).slice(2)}`), InputError);
  const n = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
  assert.throws(() => parseSponsoredTx(serializeSponsoredTx({ ...tx, s: n - tx.s })), InputError);
});
