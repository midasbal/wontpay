// SUBMISSION_PROOF.md is written from the evidence packs (scripts/submission-proof.ts). These
// tests keep it from drifting: it is what the packs produce, every transaction hash in it is in a
// pack, every transaction in a pack is in it, and every path and command in it exists.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { render } from '../../scripts/submission-proof.ts';
import { recordedTransactions } from '../../src/node/index.ts';
import { root } from '../helpers/fixtures.ts';

const document = readFileSync(join(root, 'SUBMISSION_PROOF.md'), 'utf8');
const challenge = [...recordedTransactions()].filter(([, file]) =>
  file.startsWith('evidence/challenge/'),
);
/** The two race packs: a commitment each, and three steps sent in all (the guarded second was never sent). */
const race = [...recordedTransactions()].filter(([, file]) =>
  file.startsWith('evidence/rehearsal/faucet-race-'),
);

test('SUBMISSION_PROOF.md is what the evidence packs produce', () => {
  assert.equal(render(root), document);
});

test('every transaction in the ten packs is in the document, and nothing else looks like one', () => {
  // Ten commitments and sixteen steps.
  assert.equal(challenge.length, 26);
  for (const [hash] of challenge) assert.ok(document.includes(hash), hash);
  assert.equal(race.length, 5);
  for (const [hash] of race) assert.ok(document.includes(hash), hash);
  const known = new Set([...challenge, ...race].map(([hash]) => hash));
  // The only other 32-byte values in the document are the plan hashes the commitments carry.
  for (const [, file] of [...challenge, ...race].filter(([, f]) => f.endsWith('commitment.json'))) {
    const { hash } = JSON.parse(readFileSync(join(root, file), 'utf8')) as { hash: string };
    known.add(hash as `0x${string}`);
  }
  const found = document.match(/0x[0-9a-fA-F]{64}(?![0-9a-fA-F])/g) ?? [];
  assert.ok(found.length >= 31);
  for (const hash of found) assert.ok(known.has(hash as `0x${string}`), `${hash} is in no pack`);
});

test('every explorer link is for a transaction in a pack', () => {
  const known = new Set([...challenge, ...race].map(([hash]) => hash as string));
  const links = [
    ...document.matchAll(/https:\/\/atlantic\.pharosscan\.xyz\/tx\/(0x[0-9a-f]{64})/g),
  ];
  assert.ok(links.length > 26);
  for (const [, hash] of links) assert.ok(known.has(hash as string), hash);
});

test('every file and folder the document points to exists, and so does each command it gives', () => {
  const paths = [
    ...document.matchAll(/\]\(((?:evidence|scenarios|scripts)\/[^)#\s]+)\)/g),
    ...document.matchAll(/node dist\/cli\/main\.js (?:verify|check) ([^\s`]+)/g),
  ].map((m) => m[1] as string);
  assert.ok(paths.length > 30);
  for (const path of paths) assert.ok(existsSync(join(root, path)), path);
});

test('the race section comes before the runs and says what the two packs show', () => {
  const at = document.indexOf('## The race:');
  assert.ok(at > document.indexOf('## The three required items'));
  assert.ok(at < document.indexOf('## Expected behaviour') && at < document.indexOf('## The runs'));
  const section = document.slice(at, document.indexOf('## Expected behaviour'));
  for (const text of [
    'refused, its sender paid 0.000034872 PROS',
    '**held by the guard** at block 34395946',
    'nothing was signed or sent, no transaction exists',
    "the hold came from the guard's record of what is in flight, not from the allowance read",
    'node dist/cli/main.js verify evidence/rehearsal/faucet-race-guarded',
  ]) {
    assert.ok(section.includes(text), text);
  }
});

test('the document says what it needs to say at the top', () => {
  const top = document.slice(0, document.indexOf('## The runs'));
  for (const text of [
    'Track 2',
    '0xB04977D980649AF3Ee1C53171980Bbfa281b3900',
    '0xfa219F1493D5ee63cEbC266327E40F0A299D431B',
    '0x8C8bd92385A2945b1C9Dc3e6E33b4b24E09c0983',
    "B's control",
    'scenarios/challenge-sponsor-gas.yaml',
    '(#pack-05)',
    '(#the-race)',
  ]) {
    assert.ok(top.includes(text), text);
  }
  assert.doesNotMatch(document, /\u2014/);
});
