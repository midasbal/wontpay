// The pure parts of `explain --why`: the app's error, the comparison with the receipt, the cause,
// and the earlier transactions of a block. Cases built here are constructed and say so; the cases
// from recorded chain data are in why.test.ts.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { encodeAbiParameters, toFunctionSelector } from 'viem';
import { ATLANTIC } from '../../src/core/index.ts';
import type { Loaded } from '../../src/core/outcome/attribute.ts';
import type { BlockTx } from '../../src/core/outcome/types.ts';
import type { SponsorPreview } from '../../src/core/suite/preview.ts';
import {
  causeCode,
  compareWithReceipt,
  decodeAppError,
  earlierInBlock,
  nameCause,
  type ReceiptSide,
  type ReplaySide,
} from '../../src/core/why.ts';

const AT = 100n;
const receipt = (over: Partial<ReceiptSide> = {}): ReceiptSide => ({
  outcome: 'refused',
  paidBy: 'sender',
  status: 0,
  gasUsed: 27_370n,
  gasLimit: 53_477n,
  ...over,
});
const replay = (over: Partial<ReplaySide> = {}): ReplaySide => ({
  outcome: 'refused',
  payer: 'sender',
  detail: 'willPay refuses when asked directly',
  finding: null,
  preview: null,
  paused: null,
  appError: null,
  ...over,
});
const preview = (name: string, approved = false): SponsorPreview => ({
  decision: approved ? 0 : 5,
  name,
  approved,
  reserve: 1n,
  remaining: 2n,
  agrees: 'agree',
  note: '',
});

test('the app error: ZeroInput is named by its selector, which is the one observed on chain', () => {
  // 0xaf458c07 was observed as the revert data of run(0) (evidence pack 06, notes/p0-01.md).
  assert.equal(toFunctionSelector('ZeroInput()'), '0xaf458c07');
  const error = decodeAppError('0xaf458c07');
  assert.equal(error.name, 'ZeroInput');
  assert.match(error.text, /ZeroInput\(\) \(0xaf458c07\)/);
});

test('the app error: Error(string), Panic, no data, and a selector wontpay has no name for', () => {
  const message = encodeAbiParameters([{ type: 'string' }], ['too small']);
  assert.equal(
    decodeAppError(`0x08c379a0${message.slice(2)}`).text,
    'reverted with the message "too small"',
  );
  const code = encodeAbiParameters([{ type: 'uint256' }], [17n]);
  assert.equal(decodeAppError(`0x4e487b71${code.slice(2)}`).text, 'reverted with panic code 17');
  assert.equal(decodeAppError(undefined).text, 'reverted with no data');
  assert.equal(decodeAppError('0x').selector, null);
  const unknown = decodeAppError('0xdeadbeef');
  assert.equal(unknown.name, null);
  assert.match(unknown.text, /0xdeadbeef, which wontpay has no name for/);
  // The selector alone names the error: data after it is not ZeroInput.
  assert.equal(decodeAppError('0xaf458c070000').name, null);
});

test('cause codes: the kind, and the reason after a colon where chain data names one', () => {
  const cause = nameCause(receipt(), replay({ preview: preview('WrongTarget') }), AT);
  assert.equal(causeCode(cause), 'sponsor-refused:WrongTarget');
  assert.match(cause.sentence, /replayed at block 100/);
  assert.equal(
    causeCode(
      nameCause(
        receipt({ outcome: 'success', paidBy: 'sponsor', status: 1 }),
        replay({ outcome: 'success', payer: 'sponsor' }),
        AT,
      ),
    ),
    'none',
  );
});

test('every cause says where it was replayed', () => {
  const sponsorCheck = {
    cause: 'sponsor-check' as const,
    summary: '',
    limit: 30_000n,
    intrinsic: 21_000n,
    suggestedGas: 36_000n,
  };
  const cases = [
    nameCause(receipt(), replay({ preview: preview('WrongTarget') }), AT),
    nameCause(
      receipt({ gasUsed: 30_000n, gasLimit: 30_000n }),
      replay({ finding: sponsorCheck, preview: preview('Approved', true) }),
      AT,
    ),
    nameCause(
      receipt({ outcome: 'app-revert', paidBy: 'sponsor' }),
      replay({ outcome: 'app-revert', payer: 'sponsor', appError: decodeAppError('0xaf458c07') }),
      AT,
    ),
    nameCause(
      receipt({ outcome: 'call-out-of-gas', paidBy: 'sponsor' }),
      replay({ outcome: 'call-out-of-gas', payer: 'sponsor' }),
      AT,
    ),
    nameCause(receipt(), replay(), AT),
    nameCause(receipt(), replay({ paused: true }), AT),
  ];
  for (const cause of cases) assert.match(cause.sentence, /replayed at block 100/, cause.sentence);
  assert.deepEqual(cases.map(causeCode), [
    'sponsor-refused:WrongTarget',
    'will-pay-out-of-gas',
    'app-revert:ZeroInput',
    'call-out-of-gas',
    'sponsor-refused',
    'sponsor-refused:Paused',
  ]);
});

test('a preview that says Approved never names a cause by itself: with willPay refusing and gas not the cause it is undetermined', () => {
  // Constructed: a sponsor whose preview and willPay disagree for a reason wontpay cannot read.
  const cause = nameCause(receipt(), replay({ preview: preview('Approved', true) }), AT);
  assert.equal(cause.kind, 'undetermined');
});

test('the replay against the receipt: an outcome that differs makes it disagree, and says both', () => {
  const said = compareWithReceipt(
    receipt(),
    replay({ outcome: 'success', payer: 'sponsor', detail: 'the node approves' }),
    AT,
  );
  assert.equal(said.agrees, false);
  assert.match(
    said.differences.join(),
    /replayed at block 100 the request is success \(the node approves\); the chain shows refused/,
  );
  assert.equal(compareWithReceipt(receipt(), replay(), AT).agrees, true);
});

test('the replay against the receipt: who paid, and an out-of-gas cause that did not use the whole limit', () => {
  const paid = compareWithReceipt(receipt(), replay({ payer: 'sponsor' }), AT);
  assert.match(paid.differences.join(), /sponsor pays; the chain shows sender/);
  const outOfGas = compareWithReceipt(
    receipt({ outcome: 'call-out-of-gas', paidBy: 'sponsor', gasUsed: 30_000n }),
    replay({ outcome: 'call-out-of-gas', payer: 'sponsor' }),
    AT,
  );
  assert.match(
    outOfGas.differences.join(),
    /uses the whole limit, but the receipt shows 30,000 of 53,477/,
  );
});

test('the replay against the receipt: a receipt that shows nothing is not agreed with', () => {
  const none = compareWithReceipt(
    receipt({ outcome: 'undetermined', paidBy: 'undetermined' }),
    replay(),
    AT,
  );
  assert.equal(none.agrees, false);
});

// Constructed: a block with earlier transactions. The recorded blocks of our run hold one each.
const tx = (index: number, over: Partial<BlockTx> = {}): BlockTx => ({
  hash: `0x${String(index).padStart(64, '0')}`,
  index,
  type: '0x2',
  from: '0x1111111111111111111111111111111111111111',
  to: '0x2222222222222222222222222222222222222222',
  value: 0n,
  status: 1,
  gasUsed: 21_000n,
  price: 1n,
  logCount: 0,
  payer: null,
  ...over,
});
const SENDER = '0xbC90048754D1De57D46b6A74dab2D39E4d68Fe37';
const SPONSOR = '0xfa219F1493D5ee63cEbC266327E40F0A299D431B';
function loadedBlock(block: BlockTx[], logs: Record<string, string[]> = {}): Loaded {
  const subject = block[block.length - 1] as BlockTx;
  return {
    subject: { ...subject, from: SENDER, payer: SPONSOR },
    tx: { payer: SPONSOR },
    block,
    receipts: block.map((t) => ({
      transactionHash: t.hash,
      logs: (logs[t.hash] ?? []).map((address) => ({ address })),
    })),
  } as unknown as Loaded;
}

test('earlier in the block: none, unrelated ones, and ones that touch the sender, the sponsor or the vault registry', () => {
  assert.deepEqual(earlierInBlock(loadedBlock([tx(0)])), { before: 0, touching: [] });
  assert.deepEqual(earlierInBlock(loadedBlock([tx(0), tx(1)])), { before: 1, touching: [] });
  const bySender = earlierInBlock(loadedBlock([tx(0, { from: SENDER }), tx(1)]));
  assert.deepEqual(
    bySender.touching.map((t) => t.index),
    [0],
  );
  const toSponsor = earlierInBlock(loadedBlock([tx(0, { to: SPONSOR }), tx(1)]));
  assert.deepEqual(
    toSponsor.touching.map((t) => t.index),
    [0],
  );
  const sponsored = earlierInBlock(loadedBlock([tx(0, { type: '0x53', payer: SPONSOR }), tx(1)]));
  assert.deepEqual(
    sponsored.touching.map((t) => t.index),
    [0],
  );
  const registry = earlierInBlock(
    loadedBlock([tx(0, { to: ATLANTIC.sponsorRegistry as `0x${string}` }), tx(1)]),
  );
  assert.deepEqual(
    registry.touching.map((t) => t.index),
    [0],
  );
  const logged = earlierInBlock(loadedBlock([tx(0), tx(1)], { [tx(0).hash]: [SPONSOR] }));
  assert.match(logged.touching[0]?.why ?? '', /it logged from/);
  // Later transactions of the block do not matter.
  const after = loadedBlock([tx(0), tx(1), tx(2, { from: SENDER })]);
  assert.deepEqual(
    earlierInBlock({ ...after, subject: { ...tx(1), from: SENDER, payer: SPONSOR } } as Loaded)
      .touching,
    [],
  );
});
