import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  createRpc,
  parseSuite,
  type Rpc,
  type RpcResponse,
  type Suite,
  type Transport,
} from '../../src/core/index.ts';

export const root = join(import.meta.dirname, '..', '..');
const directory = join(root, 'test', 'fixtures');

export interface Fixture {
  label: string;
  chainId: number;
  endpointHost: string;
  retrievedAt: string;
  blocks: { number: string; hash: string }[];
  /** `txHash` for `explain`, `scenario` for `check` and `snapshot`, `pack`, or `contract`. */
  subject: {
    name: string;
    txHash: string;
    scenario?: string;
    block?: string;
    step?: string;
    pack?: string;
    contract?: string;
    /** `explain --why` and not `explain`. */
    why?: boolean;
    /** `monitor`: the command line, with {root} and {tmp}. */
    argv?: string[];
    /** `guard`: see scripts/record-fixtures.ts. */
    guard?: { from: string; gas: string; now: string; nonce: string; inFlight: number };
  };
  exchanges: { method: string; params: unknown[]; response: RpcResponse }[];
}

export const fixtureNames: string[] = readdirSync(directory)
  .filter((file) => file.endsWith('.json'))
  .map((file) => file.slice(0, -5))
  .sort();

export function loadFixture(name: string): Fixture {
  return JSON.parse(readFileSync(join(directory, `${name}.json`), 'utf8')) as Fixture;
}

export const transactionFixtures: string[] = fixtureNames.filter(
  (name) =>
    !/^(check|snapshot|verify|contract|demo|probe|size|why|monitor|guard)-|^ordinary-tx$/.test(
      name,
    ),
);

export function loadSuite(path: string): Suite {
  return parseSuite(readFileSync(join(root, path), 'utf8'), { source: path });
}

/** A recorded `check`: its endpoint, scenario and options. */
export function recordedCheck(name: string) {
  const fixture = loadFixture(name);
  const { scenario, block } = fixture.subject;
  return {
    fixture,
    suite: loadSuite(scenario as string),
    options: block ? { block: BigInt(block) } : {},
  };
}

export function recordedResult(fixture: Fixture, method: string): unknown {
  const exchange = fixture.exchanges.find((e) => e.method === method);
  if (!exchange || !('result' in exchange.response)) throw new Error(`no recorded ${method}`);
  return exchange.response.result;
}

/**
 * Answers only what was recorded; anything else fails the test.
 * `tamper` builds failure cases: whatever it returns is constructed, not chain data.
 */
export function replayTransport(
  fixture: Fixture,
  tamper?: (method: string, params: readonly unknown[]) => RpcResponse | undefined,
): Transport {
  const key = (method: string, params: readonly unknown[]) => JSON.stringify([method, params]);
  const recorded = new Map(fixture.exchanges.map((e) => [key(e.method, e.params), e.response]));
  return {
    host: fixture.endpointHost,
    async send(method, params) {
      const response = tamper?.(method, params) ?? recorded.get(key(method, params));
      if (!response) throw new Error(`unrecorded request: ${key(method, params)}`);
      return response;
    },
  };
}

export const replayRpc = (...args: Parameters<typeof replayTransport>): Rpc =>
  createRpc({ transport: replayTransport(...args) });
