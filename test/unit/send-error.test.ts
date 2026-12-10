// What a node error means, said from the strings we recorded; the sponsor's pause and vault in check.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  ATLANTIC,
  check,
  createRpc,
  describeSendError,
  lookupNodeError,
  NODE_ERRORS,
  parseNodeError,
  RateLimitError,
  type Rpc,
  type RpcResponse,
} from '../../src/core/index.ts';
import { constructedChain, SPONSOR } from '../helpers/chain.ts';
import { fixtureNames, loadFixture, loadSuite, root } from '../helpers/fixtures.ts';
import { FUNDED, SCENARIO } from '../helpers/run.ts';

const text = (path: string) => readFileSync(join(root, path), 'utf8');
const json = (path: string) => JSON.parse(text(path));

const word = (n: bigint) => n.toString(16).padStart(64, '0');
const GWEI = 1_000_000_000n;
const SLOT = 7n;

/**
 * A node that has a vault for the sponsor: `locked` and the cap in the slot after it, which is how
 * wontpay finds the cap. `listing` is what eth_getTransactionByHash says; `asked` counts requests.
 */
function node(
  vault: { locked: bigint; cap: bigint; waiting?: bigint },
  listing?: 'pending' | null,
) {
  const asked: string[] = [];
  const transport = {
    host: 'constructed.invalid',
    async send(method: string, params: readonly unknown[]): Promise<RpcResponse> {
      asked.push(method);
      const ok = (result: unknown): RpcResponse => ({ result }) as RpcResponse;
      if (method === 'eth_call') {
        const data = (params[0] as { data: string }).data;
        if (data.startsWith('0x59355736')) return ok(`0x${word(vault.locked)}`);
        return ok(`0x${word(vault.waiting ?? 0n)}${word(vault.waiting ? 500n : 0n)}`);
      }
      if (method === 'eth_createAccessList') {
        const slot = `0x${word(SLOT)}`;
        return ok({ accessList: [{ address: ATLANTIC.sponsorRegistry, storageKeys: [slot] }] });
      }
      if (method === 'eth_getStorageAt') {
        const key = BigInt(params[1] as string);
        return ok(`0x${word(key === SLOT ? vault.locked : vault.cap)}`);
      }
      if (method === 'eth_getTransactionByHash') {
        return ok(listing === 'pending' ? { hash: params[0], blockNumber: null } : null);
      }
      throw new Error(`no ${method}`);
    },
  };
  return { rpc: createRpc({ transport }) as Rpc, asked };
}

const PROS = 10n ** 18n;
const FUNDED_VAULT = { locked: 409n * PROS, cap: 20n * GWEI };

test('165 at pack 07: the vault shows the fee is above the cap, with the numbers', async () => {
  const pack = json('evidence/challenge/07-free-rejection/steps/01.json');
  const error = parseNodeError(pack.send.error);
  assert.ok(error);
  const { rpc } = node(FUNDED_VAULT, null);
  const story = await describeSendError(rpc, error, {
    sponsor: ATLANTIC.sponsorRegistry,
    maxFeePerGas: 21n * GWEI,
    hash: pack.txHash,
  });
  assert.equal(story.kind, 'fee-above-vault-cap');
  assert.equal(story.mark, 'observed');
  assert.equal(story.whoPays, 'nobody');
  assert.match(story.summary, /max fee is above the vault's maximum gas price of 20 gwei/);
  assert.match(story.summary, /The request's max fee was 21 gwei/);
  assert.equal(story.fix, 'Sign with a max fee of at most 20 gwei.');
  assert.deepEqual(story.listed, { state: 'not-listed' });
  assert.equal(story.nonceMayBeHeld, false);
});

test('a node that errors and still lists the transaction: the nonce may be held', async () => {
  const error = { code: -32600, message: 'errcode: 165, errmsg: TX_SPONSOR_GASPRICE_TOO_HIGH' };
  const hash = `0x${'ab'.repeat(32)}` as const;
  const { rpc, asked } = node(FUNDED_VAULT, 'pending');
  const story = await describeSendError(rpc, error, {
    sponsor: ATLANTIC.sponsorRegistry,
    maxFeePerGas: 21n * GWEI,
    hash,
  });
  assert.deepEqual(story.listed, { state: 'pending' });
  assert.equal(story.nonceMayBeHeld, true);
  assert.equal(story.whoPays, 'unknown');
  assert.match(story.summary, /still lists 0xabab.* as pending: the sender's nonce may be held/);
  // Five requests for the vault, one for the hash.
  assert.equal(asked.filter((m) => m === 'eth_getTransactionByHash').length, 1);
  assert.equal(asked.length, 6);
});

test('165 has two meanings: a payer without a vault is told from a fee above the cap', async () => {
  const error = { code: -32600, message: 'errcode: 165, errmsg: TX_SPONSOR_GASPRICE_TOO_HIGH' };
  const none = await describeSendError(node({ locked: 0n, cap: 0n }).rpc, error, {
    sponsor: ATLANTIC.sponsorRegistry,
    maxFeePerGas: 1n * GWEI,
  });
  assert.equal(none.kind, 'payer-without-vault');
  assert.match(none.summary, /no funded vault: 0 PROS locked and a maximum gas price of 0 gwei/);
  assert.match(none.fix as string, /lock funds for this payer/);
  // The same fee against a vault with a cap of 20 gwei says nothing of a missing vault.
  const high = await describeSendError(node(FUNDED_VAULT).rpc, error, {
    sponsor: ATLANTIC.sponsorRegistry,
    maxFeePerGas: 100n * GWEI,
  });
  assert.equal(high.kind, 'fee-above-vault-cap');
  // Without the sponsor, or with a fee the vault accepts, it says what it cannot tell.
  const blind = await describeSendError(node(FUNDED_VAULT).rpc, error);
  assert.equal(blind.kind, 'gas-price-above-cap-or-no-vault');
  assert.match(blind.summary, /this error says both\. Give the sponsor/);
  const odd = await describeSendError(node(FUNDED_VAULT).rpc, error, {
    sponsor: ATLANTIC.sponsorRegistry,
    maxFeePerGas: 5n * GWEI,
  });
  assert.equal(odd.kind, 'gas-price-above-cap-or-no-vault');
  assert.equal(odd.fix, null);
  assert.match(odd.summary, /is not above the vault's maximum 20 gwei now/);
});

test('164 and 166: from the recorded strings, with the vault read', async () => {
  const recorded = loadFixture('check-admission-withdrawal').exchanges.find(
    (e) => 'error' in e.response && /errcode: 164/.test(e.response.error.message),
  );
  assert.ok(recorded && 'error' in recorded.response);
  const low = await describeSendError(
    node({ locked: (65n * PROS) / 1000n, cap: 20n * GWEI, waiting: (65n * PROS) / 1000n }).rpc,
    recorded.response.error,
    { sponsor: ATLANTIC.sponsorRegistry, at: 'simulation' },
  );
  assert.equal(low.kind, 'vault-below-water-level');
  assert.equal(low.mark, 'observed');
  assert.match(low.summary, /^Nothing was sent\./);
  assert.match(low.summary, /holds 0\.065 PROS; the water level itself cannot be read/);
  assert.match(low.summary, /withdrawal of 0\.065 PROS is waiting to be claimed/);
  // At a send we never saw it, and the summary says so.
  const sent = await describeSendError(node(FUNDED_VAULT).rpc, recorded.response.error);
  assert.match(sent.summary, /seen by us only in a simulation, not at a send/);

  // 166 is observed in the overlay validation, whose README holds the string it saw.
  assert.match(
    text('evidence/overlay-validation/README.md'),
    /errcode: 166 TX_SPONSOR_WITHDRAW_PENDING/,
  );
  const pending = await describeSendError(
    node({ locked: (65n * PROS) / 1000n, cap: 20n * GWEI, waiting: (65n * PROS) / 1000n }).rpc,
    { code: -32600, message: 'errcode: 166, errmsg: TX_SPONSOR_WITHDRAW_PENDING' },
    { sponsor: ATLANTIC.sponsorRegistry },
  );
  assert.equal(pending.kind, 'withdrawal-pending');
  assert.match(pending.summary, /0\.065 PROS is waiting to be claimed \(from block 500\)/);
  // A withdrawal already claimed is said to be gone, not invented.
  const gone = await describeSendError(
    node(FUNDED_VAULT).rpc,
    { code: -32600, message: 'errcode: 166, errmsg: TX_SPONSOR_WITHDRAW_PENDING' },
    { sponsor: ATLANTIC.sponsorRegistry },
  );
  assert.match(gone.summary, /shows no withdrawal waiting now/);
});

test('80004 from the rehearsal pack: the sender does not exist, nobody paid', async () => {
  const sent = json('evidence/rehearsal/faucet-sponsor/steps/04.json').send.error;
  const error = parseNodeError(sent);
  assert.ok(error);
  assert.equal(error.code, -32600);
  const story = await describeSendError(node(FUNDED_VAULT).rpc, error);
  assert.equal(story.kind, 'sender-not-found');
  assert.equal(story.mark, 'observed');
  assert.equal(story.whoPays, 'nobody');
  assert.match(story.fix as string, /Send the account some PROS/);
});

test('-32011 is read from the library error and from a node answer; a send is not assumed lost', async () => {
  const limited = 'cu limit exceeded; Request too fast per second.';
  assert.match(text('test/unit/rpc.test.ts'), new RegExp(limited.replace(/[.;]/g, '\\$&')));
  const { rpc } = node(FUNDED_VAULT);
  const fromNode = await describeSendError(rpc, { code: -32011, message: limited });
  assert.equal(fromNode.kind, 'rate-limited');
  // Without a hash there is no telling whether the send got through.
  assert.equal(fromNode.whoPays, 'unknown');
  const fromLibrary = await describeSendError(rpc, new RateLimitError(limited));
  assert.equal(fromLibrary.kind, 'rate-limited');
  // With the hash, the node says it does not know it, so nothing is in flight.
  const hash = `0x${'cd'.repeat(32)}` as const;
  const looked = await describeSendError(rpc, { code: -32011, message: limited }, { hash });
  assert.equal(looked.whoPays, 'nobody');
  assert.deepEqual(looked.listed, { state: 'not-listed' });
  // A simulation sent nothing, whatever it was told.
  const simulated = await describeSendError(
    rpc,
    { code: -32011, message: limited },
    { at: 'simulation' },
  );
  assert.match(simulated.summary, /Nothing was sent/);
});

test('-32015, -32029, -32013 and -32012 are in the table with the strings we recorded', async () => {
  const { rpc } = node(FUNDED_VAULT);
  const gas = fixtureNames
    .flatMap((name) => loadFixture(name).exchanges)
    .find((e) => 'error' in e.response && e.response.error.code === -32015);
  assert.ok(gas && 'error' in gas.response);
  const outOfGas = await describeSendError(rpc, gas.response.error, { at: 'simulation' });
  assert.equal(outOfGas.kind, 'out-of-gas');
  assert.match(outOfGas.fix as string, /Raise the gas limit/);
  const value = await describeSendError(rpc, {
    code: -32029,
    message: 'The caller does not have enough funds for value transfer.',
  });
  assert.equal(value.kind, 'value-not-covered');
  const generic = loadFixture('check-admission-fees').exchanges.find(
    (e) => 'error' in e.response && e.response.error.code === -32013,
  );
  assert.ok(generic && 'error' in generic.response);
  const failure = await describeSendError(rpc, generic.response.error, { at: 'simulation' });
  assert.equal(failure.kind, 'generic-execution-failure');
  // The text is observed; the cause is a reading, and the summary says so.
  assert.match(
    failure.summary,
    /that is our reading of when it appeared, not something the node says/,
  );
  const gone = await describeSendError(rpc, {
    code: -32012,
    message: 'Method "debug_traceTransaction" is not available on this public endpoint.',
  });
  assert.equal(gone.kind, 'method-unavailable');
});

test('a fee below the base fee is named from the specification, matched on the request', async () => {
  const { rpc } = node(FUNDED_VAULT, null);
  // An error text we have never seen: the table does not know it, so only the request can decide.
  const error = { code: -32600, message: 'some text of the node we have not seen' };
  const named = await describeSendError(rpc, error, {
    maxFeePerGas: 1n * GWEI,
    baseFee: 2n * GWEI,
  });
  assert.equal(named.kind, 'fee-below-base-fee');
  assert.equal(named.mark, 'specification');
  assert.match(named.summary, /below the base fee 2 gwei of the block it was meant for/);
  assert.match(
    named.summary,
    /This is from the specification: the node's error for it is not in our table/,
  );
  assert.match(named.summary, /its exact text for this rule has not been seen by us/);
  assert.equal(named.fix, 'Sign with a max fee of at least 2 gwei, with room for it to rise.');
  // Words alone do not make it so, and neither does a fee at or above the base fee.
  const words = { code: -32600, message: 'the fee is too low' };
  assert.equal((await describeSendError(rpc, words)).kind, 'unrecognised');
  const fine = await describeSendError(rpc, error, { maxFeePerGas: 3n * GWEI, baseFee: 2n * GWEI });
  assert.equal(fine.kind, 'unrecognised');
  // An error the table knows is never overridden by it.
  const known = { code: -32600, message: 'errcode: 165, errmsg: TX_SPONSOR_GASPRICE_TOO_HIGH' };
  const kept = await describeSendError(rpc, known, { maxFeePerGas: 1n * GWEI, baseFee: 2n * GWEI });
  assert.equal(kept.kind, 'gas-price-above-cap-or-no-vault');
});

test('an error that is not in the table is not guessed at', async () => {
  const { rpc } = node(FUNDED_VAULT);
  const unknown = await describeSendError(rpc, { code: -32000, message: 'nonce too low' });
  assert.equal(unknown.kind, 'unrecognised');
  assert.equal(unknown.mark, 'none');
  assert.match(unknown.summary, /not in the table: nonce too low/);
  assert.equal(unknown.fix, null);
  // A message that merely mentions a code is not that code.
  assert.equal(lookupNodeError({ code: -32000, message: 'errcode: 165' }), null);
});

test('the table in docs/PREFLIGHT.md names every code with its mark', () => {
  const doc = text('docs/PREFLIGHT.md');
  for (const entry of NODE_ERRORS) {
    const row = doc
      .split('\n')
      .find((line) => line.startsWith('|') && line.includes(`\`${entry.kind}\``));
    assert.ok(row, `no row for ${entry.kind}`);
    assert.ok(
      row.includes(String(entry.code)),
      `${entry.kind}: code ${entry.code} missing from its row`,
    );
    assert.ok(
      entry.seen.every((s) => s.mark === 'observed'),
      `${entry.kind}: the table holds only what we saw`,
    );
    assert.match(row, /seen by us/, `${entry.kind} is observed`);
  }
  // The rule from the specification has no text to match: its row says where it comes from.
  const spec = doc.split('\n').find((line) => line.startsWith('| `fee-below-base-fee`'));
  assert.ok(spec);
  assert.match(spec, /from the specification; the node's exact error text not seen by us/);
});

const refused = `version: 1
name: pause
sponsor: { address: ${SPONSOR} }
quota:
  view: allowanceOf(address) returns (uint256 remaining, uint256 period)
accounts:
  user:
steps:
  - { name: one, from: user, to: user, gas: 100001, expect: { outcome: refused, payer: sender, quota: unchanged } }
  - { name: two, from: user, to: user, gas: 120000, expect: { outcome: refused, payer: sender, quota: unchanged } }
`;

test('check asks paused() once for the file, and names a pause on the steps it explains', async () => {
  const { parseSuite } = await import('../../src/core/index.ts');
  const { USER } = await import('../helpers/run.ts');
  const suite = parseSuite(refused, { accounts: { user: USER } });
  const chain = constructedChain(FUNDED, { paused: true });
  const report = await check(chain.rpc, suite);
  assert.equal(report.sponsorState.paused, true);
  assert.equal(chain.asked().paused, 1);
  for (const step of report.steps) {
    assert.equal(step.outcome, 'refused');
    assert.match(
      step.detail,
      /the sponsor is paused \(paused\(\) returns true\), which refuses every request$/,
    );
  }
  // Nothing about how the steps were judged changes: they are refused either way.
  const open = constructedChain(FUNDED, { paused: false });
  const after = await check(open.rpc, suite);
  assert.equal(after.sponsorState.paused, false);
  assert.doesNotMatch(after.steps[0]?.detail as string, /paused/);
  assert.deepEqual(
    after.steps.map((s) => [s.outcome, s.result]),
    report.steps.map((s) => [s.outcome, s.result]),
  );
});

test('a sponsor without paused() and a file with only successes cost nothing more', async () => {
  const { parseSuite } = await import('../../src/core/index.ts');
  const { USER, STRANGER } = await import('../helpers/run.ts');
  const none = constructedChain(FUNDED);
  const refusedReport = await check(none.rpc, parseSuite(refused, { accounts: { user: USER } }));
  assert.equal(refusedReport.sponsorState.paused, null);
  assert.equal(none.asked().paused, 1);

  const fine = `${SCENARIO.split('  - { name: over')[0]}`;
  const clean = constructedChain(FUNDED, { paused: true });
  const cleanReport = await check(
    clean.rpc,
    parseSuite(fine, { accounts: { user: USER, stranger: STRANGER } }),
  );
  assert.equal(
    cleanReport.steps.every((s) => s.outcome === 'success'),
    true,
  );
  assert.equal(cleanReport.sponsorState.paused, null);
  assert.equal(clean.asked().paused, 0);
});

test('a node rejection on the vault names the vault, and the outcome stays rejected', async () => {
  const { parseSuite } = await import('../../src/core/index.ts');
  const { USER } = await import('../helpers/run.ts');
  const one = `version: 1
name: vault
sponsor: { address: ${SPONSOR} }
quota:
  view: allowanceOf(address) returns (uint256 remaining, uint256 period)
accounts:
  user:
steps:
  - { name: only, from: user, to: user, gas: 60000, expect: { outcome: rejected, payer: nobody, quota: unchanged } }
`;
  const suite = parseSuite(one, { accounts: { user: USER } });
  const for165 = await check(constructedChain(FUNDED, { nodeFunding: 165 }).rpc, suite);
  assert.equal(for165.steps[0]?.outcome, 'rejected');
  // The constructed vault holds 1,000 PROS and has no readable cap, so the node's words stay first.
  assert.match(
    for165.steps[0]?.detail as string,
    /^gas price above the sponsor vault maximum, or the payer has no funded vault\. The vault holds 1000 PROS but its maximum gas price could not be read/,
  );
  const for166 = await check(constructedChain(FUNDED, { nodeFunding: 166 }).rpc, suite);
  assert.equal(for166.steps[0]?.outcome, 'rejected');
  assert.match(for166.steps[0]?.detail as string, /^The registry shows no withdrawal waiting now/);
});

test('the bundled sponsor file still says what it said', () => {
  // The scenario files are unchanged by this: they parse as before.
  assert.equal(loadSuite('scenarios/challenge-sponsor.yaml').steps.length > 0, true);
});

test('a send that got no answer at all is not taken for a rejection', async () => {
  const { rpc } = node(FUNDED_VAULT, 'pending');
  const hash = `0x${'ef'.repeat(32)}` as const;
  const story = await describeSendError(rpc, new Error('the connection was dropped'), { hash });
  assert.equal(story.kind, 'no-answer');
  assert.equal(story.whoPays, 'unknown');
  assert.match(story.summary, /It may have been sent: do not resend\./);
  assert.equal(story.nonceMayBeHeld, true);
  // Asked in a simulation, nothing was sent.
  const asked = await describeSendError(rpc, new Error('timeout'), { at: 'simulation' });
  assert.equal(asked.whoPays, 'nobody');
  assert.match(asked.summary, /Nothing was sent\./);
});
