/**
 * Records real chain data as test fixtures. This is the only way a fixture is created.
 *
 *   node scripts/record-fixtures.ts <name>=<txHash> [...]          one `explain`
 *   node scripts/record-fixtures.ts why-<name>=<txHash> [...]       one `explain --why`
 *   node scripts/record-fixtures.ts <name>=<scenario.yaml>[@block]  one `check`
 *   node scripts/record-fixtures.ts snapshot-<name>=<scenario.yaml> one `snapshot`
 *   node scripts/record-fixtures.ts verify-<name>=<packDir>         one `verify`, printed as the CLI does
 *   node scripts/record-fixtures.ts contract-<name>=<file.sol>:<Contract>   one check contract
 *   node scripts/record-fixtures.ts demo-field-order=demo           a demonstration (or demo-identity)
 *   node scripts/record-fixtures.ts probe-<name>=<scenario.yaml>[#step]  one `probe`
 *   node scripts/record-fixtures.ts monitor-<name>='["monitor", ...]'  one `monitor` run (argv as JSON)
 *   node scripts/record-fixtures.ts guard-<name>='{"from":"0x..","gas":"6000000","inFlight":1}'
 *       one guard judgement of a FaucetSponsor request, behind `inFlight` requests of the same size
 *       that the ledger holds as sent (CONSTRUCTED ledger entries; every chain read is real)
 *   node scripts/record-fixtures.ts --extend <name> [...]           add requests a newer version makes
 *
 * It runs the command against the endpoint and stores every request and response, with provenance.
 * Extending keeps what was recorded and asks the endpoint only for what is missing. Probes recorded
 * in one invocation also share answers, so they see one block and ask for common things once.
 */
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getAddress, numberToHex } from 'viem';
import { run } from '../src/cli/run.ts';
import {
  ATLANTIC,
  check,
  createGuard,
  createRpc,
  emptyGuardLedger,
  explain,
  httpTransport,
  memoryGuardLedger,
  parseSuite,
  type RpcResponse,
  snapshot,
  type Transport,
  why,
} from '../src/core/index.ts';
import { limitError } from '../src/core/rpc/limit.ts';
import { quantity } from '../src/core/rpc/parse.ts';
import { loadPolicy } from '../src/node/policy.ts';
import { constructedInFlight } from '../test/helpers/guard.ts';
import { runContract } from './contract-check.ts';
import { demonstrate as fieldOrder } from './field-order.ts';
import { SCENARIO as IDENTITY, demonstrate as identity } from './identity.ts';

interface Exchange {
  method: string;
  params: readonly unknown[];
  response: RpcResponse;
}

interface Subject {
  name: string;
  txHash?: string;
  scenario?: string;
  block?: string;
  step?: string;
  pack?: string;
  contract?: string;
  /** `explain --why` and not `explain`. */
  why?: boolean;
  /** `monitor`: the whole command line; {root} and {tmp} are replaced. */
  argv?: string[];
  /** `guard`: the request, the requests the (constructed) ledger holds as in flight, and the clock. */
  guard?: GuardSubject;
}

interface GuardSubject {
  from: string;
  gas: string;
  /** Set by the recorder: the clock the judgement ran at. */
  now?: string;
  /** Set by the recorder: the sender's nonce when it was recorded; the in-flight entries use it and the ones after. */
  nonce?: string;
  inFlight: number;
}

const root = join(import.meta.dirname, '..');
const DEMOS: Record<string, { demonstrate: typeof fieldOrder; scenario: string }> = {
  'demo-field-order': { demonstrate: fieldOrder, scenario: 'scenarios/field-order/mutant.yaml' },
  'demo-identity': { demonstrate: identity, scenario: IDENTITY },
};
const url = process.env.WONTPAY_RPC_URL ?? ATLANTIC.rpcUrl;
const directory = join(root, 'test', 'fixtures');
const live = httpTransport(url);
const plain = createRpc({ transport: live });

async function blockProvenance(number: bigint) {
  const block = (await plain.result('eth_getBlockByNumber', [numberToHex(number), false])) as {
    hash: string;
  };
  return { number: number.toString(), hash: block.hash };
}

/**
 * One guard judgement of a request of FaucetSponsor. The ledger is built here and says the requests
 * "in flight" were sent: they are constructed entries, no transaction exists for them. Every chain
 * read the judgement makes is real, so what it says about the quota is the node's own.
 */
async function judgeRecorded(rpc: ReturnType<typeof createRpc>, subject: GuardSubject) {
  const from = getAddress(subject.from);
  subject.now = '2026-12-10T12:00:00.000Z';
  const nonce = quantity(await plain.result('eth_getTransactionCount', [from, 'latest']), 'nonce');
  subject.nonce = `${nonce}`;
  const gas = BigInt(subject.gas);
  const price = 1_000_000_000n;
  const sponsor = getAddress(ATLANTIC.faucetSponsor);
  const state = emptyGuardLedger(ATLANTIC.chainId, sponsor, subject.now);
  for (let i = 0; i < subject.inFlight; i += 1) {
    state.entries.push(
      constructedInFlight(state, from, gas, price, nonce + BigInt(i), subject.now),
    );
  }
  const guard = createGuard({
    rpc,
    sponsor,
    ledger: memoryGuardLedger(state),
    now: () => Date.parse(subject.now as string),
    sleep: async () => {},
  });
  const decision = await guard.judge({ from, to: from, gas, maxFeePerGas: price });
  process.stdout.write(`${decision.text.join('\n')}\n`);
  return `guard ${decision.action}${decision.action === 'send' ? '' : ` (${decision.reason})`}, ${decision.requests} requests`;
}

async function perform(subject: Subject, transport: Transport): Promise<string> {
  const rpc = createRpc({ transport });
  try {
    if (subject.contract) {
      const [file, name] = subject.contract.split(':') as [string, string];
      const result = await runContract(rpc, file, name);
      return JSON.stringify(result, (_, v) => (typeof v === 'bigint' ? v.toString() : v));
    }
    const demo = DEMOS[subject.name];
    if (demo) {
      const ok = await demo.demonstrate(rpc, (line) => process.stdout.write(`${line}\n`));
      return ok ? 'reproduced' : 'NOT reproduced';
    }
    if (subject.guard) return await judgeRecorded(rpc, subject.guard);
    if (subject.argv) {
      // The tests run the same command line; {root} is the repository, {tmp} a folder for output.
      const dir = mkdtempSync(join(tmpdir(), 'wontpay-monitor-'));
      try {
        const argv = subject.argv.map((a) => a.replaceAll('{root}', root).replaceAll('{tmp}', dir));
        const code = await run([...argv, '--no-color'], {
          out: (text) => process.stdout.write(text),
          err: (text) => process.stderr.write(text),
          env: {},
          color: false,
          rpc,
        });
        // A baseline written here is the one the run fixtures read.
        const written = join(dir, 'baseline.json');
        if (existsSync(written)) {
          mkdirSync(join(root, 'test', 'baselines'), { recursive: true });
          copyFileSync(written, join(root, 'test', 'baselines', `${subject.name.slice(8)}.json`));
        }
        return `monitor exit ${code}`;
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }
    if (subject.pack) {
      const code = await run(['verify', join(root, subject.pack), '--no-color'], {
        out: (text) => process.stdout.write(text),
        err: (text) => process.stderr.write(text),
        env: {},
        color: false,
        rpc,
      });
      return `verify exit ${code}`;
    }
    if (subject.txHash && subject.why) {
      const answer = await why(rpc, subject.txHash);
      return `${answer.code} (${answer.certainty}), ${answer.agreement.agrees ? 'replay and chain agree' : 'DISAGREE'}`;
    }
    if (subject.txHash) {
      const story = await explain(rpc, subject.txHash);
      return `${story.outcome}, paid by ${story.paidBy}`;
    }
    const file = subject.scenario as string;
    if (subject.name.startsWith('probe-')) {
      const step = subject.step ? ['--step', subject.step] : [];
      const io = {
        out: (text: string) => process.stdout.write(text),
        err: (text: string) => process.stderr.write(text),
        env: {},
        color: false,
        rpc,
      };
      const code = await run(['probe', join(root, file), ...step, '--no-color'], io);
      // The tests also judge each file the probe writes, so what that asks is recorded too.
      const dir = mkdtempSync(join(tmpdir(), 'wontpay-record-'));
      try {
        const quiet = { ...io, out: () => undefined };
        const out = join(dir, 'probe.yaml');
        await run(['probe', join(root, file), ...step, '--out', out, '--json'], quiet);
        for (const written of [out, join(dir, 'probe.claim.yaml')].filter((f) => existsSync(f))) {
          await run(['check', written, '--no-color'], quiet);
        }
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
      return `probe exit ${code}`;
    }
    const suite = parseSuite(readFileSync(join(root, file), 'utf8'), { source: file });
    if (subject.name.startsWith('snapshot-')) {
      return `snapshot at block ${(await snapshot(rpc, suite)).block.number}`;
    }
    const policy = suite.policy ? loadPolicy(suite.policy, join(root, file)) : undefined;
    const report = await check(rpc, suite, {
      ...(subject.block ? { block: BigInt(subject.block) } : {}),
      ...(policy ? { policy } : {}),
    });
    return report.steps.map((step) => `${step.result} ${step.outcome}`).join(' | ');
  } catch (error) {
    return `no verdict: ${error instanceof Error ? error.message : String(error)}`;
  }
}

/** Every block the exchanges read, with its hash. */
async function provenance(exchanges: Exchange[]) {
  const seen = new Map<bigint, string>();
  const numbers = new Set<bigint>();
  for (const { method, response } of exchanges) {
    const result = (
      response as { result?: { blockNumber?: string; number?: string; hash?: string } }
    ).result;
    if (method === 'eth_getTransactionByHash' && result?.blockNumber) {
      numbers.add(BigInt(result.blockNumber) - 1n).add(BigInt(result.blockNumber));
    }
    if (method === 'eth_getBlockByNumber' && result?.number && result.hash) {
      numbers.add(BigInt(result.number));
      seen.set(BigInt(result.number), result.hash);
    }
  }
  const blocks = [];
  for (const number of numbers) {
    const hash = seen.get(number);
    blocks.push(hash ? { number: number.toString(), hash } : await blockProvenance(number));
  }
  return blocks;
}

function subjectOf(argument: string): Subject {
  const split = argument.indexOf('=');
  const [name, target] = [argument.slice(0, split), argument.slice(split + 1)];
  if (!name || !target) throw new Error(`expected <name>=<txHash or scenario>, got ${argument}`);
  if (name.startsWith('monitor-')) return { name, argv: JSON.parse(target) as string[] };
  if (name.startsWith('guard-')) return { name, guard: JSON.parse(target) as GuardSubject };
  if (target.startsWith('0x'))
    return { name, txHash: target, ...(name.startsWith('why-') ? { why: true } : {}) };
  if (name.startsWith('contract-')) return { name, contract: target };
  const demo = DEMOS[name];
  if (demo) return { name, scenario: demo.scenario };
  if (name.startsWith('verify-')) return { name, pack: target };
  if (name.startsWith('probe-')) {
    const [scenario, step] = target.split('#');
    return { name, scenario: scenario as string, ...(step ? { step } : {}) };
  }
  const [scenario, block] = target.split('@');
  return { name, scenario: scenario as string, ...(block ? { block } : {}) };
}

/** Answers shared between the probes of one invocation. */
const shared = new Map<string, RpcResponse>();
const args = process.argv.slice(2);
// `--share <name>`: start from what an earlier probe recording was answered, at its block.
while (args[0] === '--share') {
  const [, name] = args.splice(0, 2);
  const earlier = JSON.parse(readFileSync(join(directory, `${name}.json`), 'utf8'));
  for (const e of earlier.exchanges as Exchange[]) {
    shared.set(JSON.stringify([e.method, e.params]), e.response);
  }
}
const extending = args[0] === '--extend';
for (const argument of extending ? args.slice(1) : args) {
  const previous = extending
    ? JSON.parse(readFileSync(join(directory, `${argument}.json`), 'utf8'))
    : null;
  const subject: Subject = previous ? previous.subject : subjectOf(argument);
  const exchanges: Exchange[] = previous ? [...previous.exchanges] : [];
  const key = (method: string, params: readonly unknown[]) => JSON.stringify([method, params]);
  const known = new Map(exchanges.map((e) => [key(e.method, e.params), e.response]));
  let added = 0;
  const recording: Transport = {
    host: live.host,
    async send(method, params) {
      const asked = key(method, params);
      const old = known.get(asked);
      if (old) return old;
      const probing = subject.name.startsWith('probe-');
      const seen = probing ? shared.get(asked) : undefined;
      const response = seen ?? (await live.send(method, params));
      // "Too fast" says nothing about the chain: the rpc layer waits and asks again, and the
      // answer that is kept is the one that follows.
      if ('error' in response && limitError(response.error)) return response;
      if (probing) shared.set(asked, response);
      exchanges.push({ method, params, response });
      known.set(asked, response);
      added += 1;
      return response;
    },
  };
  const retrievedAt = new Date().toISOString();
  const note = await perform(subject, recording);

  const fixture = {
    label: 'recorded chain data',
    chainId: Number(ATLANTIC.chainId),
    // An extended recording keeps its origin, and says where the rest came from if elsewhere.
    endpointHost: previous?.endpointHost ?? live.host,
    retrievedAt: previous?.retrievedAt ?? retrievedAt,
    ...(previous ? { extendedAt: retrievedAt } : {}),
    ...(previous && live.host !== previous.endpointHost ? { extendedFrom: live.host } : {}),
    blocks: previous?.blocks ?? (await provenance(exchanges)),
    subject,
    exchanges,
  };
  writeFileSync(join(directory, `${subject.name}.json`), `${JSON.stringify(fixture, null, 1)}\n`);
  process.stdout.write(`${subject.name}: ${added} new exchanges, ${note}\n`);
}
