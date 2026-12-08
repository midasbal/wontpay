/**
 * Is the copy faithful? Compares the recorded overlay runs of the reference policy with a real
 * deployment of it carrying the same configuration, at the same blocks. Read only.
 *
 *   node scripts/compare-deployed.ts <deployedAddress> <deploymentBlock>
 *
 * The deployed policy is not funded, so the node's sponsored path will not run it. The comparison is
 * with `willPay` called directly on it, as the sender, with the same context.
 *
 * The overlay side is NOT run here: it is replayed from test/fixtures/check-ref-*.json, recorded from
 * the same endpoint. Everything about the deployment is asked live.
 */
import { join } from 'node:path';
import {
  type Address,
  concatHex,
  decodeFunctionData,
  decodeFunctionResult,
  encodeFunctionData,
  getAddress,
  type Hex,
  numberToHex,
  parseAbi,
} from 'viem';
import { readVault } from '../src/core/admission/state.ts';
import {
  check,
  createRpc,
  directWillPay,
  formatAmount,
  type PaymentContext,
  readCall,
} from '../src/core/index.ts';
import { mappingSlot } from '../src/core/setup/layout.ts';
import { setupDriverAbi } from '../src/core/setup/run.ts';
import { compileSource, loadPolicy } from '../src/node/policy.ts';
import { loadFixture, loadSuite, replayRpc, root } from '../test/helpers/fixtures.ts';

const REASONS = [
  'OK',
  'WRONG_CHAIN',
  'CALL_COUNT',
  'NO_QUOTA',
  'TARGET',
  'SELECTOR',
  'VALUE',
  'GAS_CAP',
  'QUOTA_EXCEEDED',
];
const previewAbi = parseAbi([
  'struct Call { address to; uint256 value; bytes data; }',
  'struct PaymentContext { uint256 chainId; address sender; uint64 nonce; uint64 gasLimit; uint256 maxFeePerGas; uint256 maxPriorityFeePerGas; Call[] calls; bytes payerData; }',
  'function preview(PaymentContext ctx) view returns (uint8 reason, uint256 left)',
]);

const [given, deploymentBlock] = process.argv.slice(2);
if (!given || !deploymentBlock) throw new Error('usage: <deployedAddress> <deploymentBlock>');
const deployed = getAddress(given);
const url = process.env.WONTPAY_RPC_URL;
const live = createRpc(url === undefined ? {} : { url });
const out = (line = '') => process.stdout.write(`${line}\n`);

/** The recorded check, and what it laid over the borrowed address. */
async function recorded(name: string) {
  const fixture = loadFixture(`check-ref-${name}`);
  const suite = loadSuite(fixture.subject.scenario as string);
  const policy = loadPolicy(
    suite.policy as NonNullable<typeof suite.policy>,
    join(root, suite.source),
  );
  const report = await check(replayRpc(fixture), suite, { policy });
  type Params = [{ data?: Hex }, Hex, Record<string, { code: Hex; state: Record<Hex, Hex> }>?];
  const calls = fixture.exchanges.filter((e) => e.method === 'eth_call');
  const laid = calls
    .map((e) => (e.params as Params)[2]?.[suite.sponsor.address])
    .find((o) => o?.state && Object.keys(o.state).length > 0);
  const setup = calls
    .map((e) => (e.params as Params)[0].data)
    .find((data) => data?.startsWith('0x') && isSetup(data));
  return { suite, report, overlay: laid, setup: setup as Hex };
}

function isSetup(data: Hex): boolean {
  try {
    return decodeFunctionData({ abi: setupDriverAbi, data }).functionName === 'wontpaySetup';
  } catch {
    return false;
  }
}

const rules = await recorded('rules');
if (!rules.overlay) throw new Error('the recording holds no overlay');

// 1. The code, byte for byte.
const code = (await live.result('eth_getCode', [deployed, 'latest'])) as Hex;
const sameCode = code === rules.overlay.code;
out(`Deployed ${deployed}`);
out(
  `Overlay side: replayed from test/fixtures/check-ref-*.json (block ${rules.report.block.number}). Deployed side: asked of ${live.host} now.`,
);
out();
out(
  `Runtime code: ${sameCode ? 'identical' : 'DIFFERENT'} (${(code.length - 2) / 2} bytes deployed, ${(rules.overlay.code.length - 2) / 2} laid over).`,
);

// 2. Every slot the setup run read back, at the block of the recorded check.
const slots = decodeFunctionData({ abi: setupDriverAbi, data: rules.setup }).args[4] as Hex[];
const readerPath = join(root, 'contracts/test/SlotReader.sol');
const reader = compileSource(readerPath).contracts?.[readerPath]?.SlotReader?.evm?.deployedBytecode
  ?.object as string;
const values = (await live.result('eth_call', [
  { to: deployed, data: concatHex(slots) },
  numberToHex(rules.report.block.number),
  { [deployed]: { code: `0x${reader}` } },
])) as Hex;
const word = (i: number) => `0x${values.slice(2 + 64 * i, 66 + 64 * i)}`;
const state = rules.overlay.state;
const zero = numberToHex(0n, { size: 32 });
const unequal = slots.filter((slot, i) => word(i) !== (state[slot] ?? zero));
out(
  `Storage: ${slots.length - unequal.length} of ${slots.length} slots equal (${Object.keys(state).length} of them hold a value), at block ${rules.report.block.number}.`,
);
for (const slot of unequal) out(`  differs: ${slot}`);

// 3. The verdicts.
out();
out(
  '| Scenario | Overlay, node | Deployed, direct willPay | Quota left, overlay / deployed (wei) | Deployed reason | Agree |',
);
out('|---|---|---|---|---|---|');
let disagreements = 0;
for (const name of ['rules', 'spent-today', 'spent-yesterday', 'unconfigured']) {
  const run = name === 'rules' ? rules : await recorded(name);
  const { suite, report } = run;
  // Before the two configuration transactions the deployment had the unconfigured state.
  const at = numberToHex(name === 'unconfigured' ? BigInt(deploymentBlock) : report.block.number);
  const preset: Record<string, { stateDiff: Record<Hex, Hex> }> = {};
  if (suite.policy?.storage.length) {
    // The same raw preset, as an override on the deployed contract: the user's account struct.
    const user = suite.accounts.user as Address;
    const first = mappingSlot('address', user, 1n);
    const stateDiff: Record<Hex, Hex> = {};
    for (const slot of [first, first + 1n].map((s) => numberToHex(s, { size: 32 }))) {
      stateDiff[slot] = run.overlay?.state[slot] ?? zero;
    }
    preset[deployed] = { stateDiff };
  }
  const rpc = createRpc({
    ...(url === undefined ? {} : { url }),
    transport: {
      host: live.host,
      send: (method, params) => {
        const [call, block, overrides] = params as [unknown, unknown, object | undefined];
        return live.request(method, [call, block, { ...overrides, ...preset }]);
      },
    },
  });

  for (const [i, step] of report.steps.entries()) {
    const planned = suite.steps[i] as (typeof suite.steps)[number];
    const account = report.accounts[planned.from] as (typeof report.accounts)[string];
    const context: PaymentContext = {
      chainId: suite.chainId,
      sender: account.address,
      nonce: account.nonce,
      gasLimit: planned.gas,
      maxFeePerGas: step.gas.maxFeePerGas,
      maxPriorityFeePerGas: step.gas.maxPriorityFeePerGas,
      calls: [{ to: planned.to, value: planned.value, data: planned.data }],
      payerData: planned.payerData,
    };
    const direct = await directWillPay(
      rpc,
      { context, payer: deployed, gasPrice: report.block.baseFee, senderBalance: account.balance },
      at,
    );
    const data = encodeFunctionData({ abi: previewAbi, functionName: 'preview', args: [context] });
    const seen = readCall(await rpc.request('eth_call', [{ to: deployed, data }, at]));
    const [reason, left] =
      seen.kind === 'ok'
        ? decodeFunctionResult({ abi: previewAbi, functionName: 'preview', data: seen.data })
        : [null, null];
    const overlaySays = step.outcome === 'refused' ? 'refused' : 'approved';
    const quota = typeof step.quota === 'object' && step.quota ? step.quota.before : null;
    const agree = step.outcome !== 'undetermined' && overlaySays === direct && quota === left;
    if (!agree) disagreements += 1;
    out(
      `| ${step.name} | ${step.outcome} | ${direct} | ${quota} / ${left} | ${reason === null ? '?' : REASONS[reason]} | ${agree ? 'yes' : '**NO**'} |`,
    );
  }
}

// 4. Why the sponsored path could not be used for this.
const probe = readCall(
  await live.request('eth_call', [
    {
      from: rules.report.accounts.user?.address,
      to: rules.report.accounts.user?.address,
      data: '0x',
      value: '0x0',
      gas: '0x186a0',
      payer: deployed,
      type: '0x53',
      gasPrice: numberToHex(rules.report.block.baseFee),
    },
    numberToHex(rules.report.block.number),
  ]),
);
const then = await readVault(live, deployed, numberToHex(rules.report.block.number));
out();
out(
  `The node's sponsored path with the deployed contract as payer: ${probe.kind === 'rejected' ? `rejected, ${probe.reason}` : probe.kind}.`,
);
out(
  `That answer is about the vault as it is now: the node ignores the block for it. At block ${rules.report.block.number} the vault held ${formatAmount(then.locked)} with ${formatAmount(then.pendingWithdrawal.amount)} being withdrawn.`,
);
out(`Disagreements: ${disagreements}.`);
process.exitCode = sameCode && unequal.length === 0 && disagreements === 0 ? 0 : 1;
