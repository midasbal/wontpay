import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createRpc, type Rpc, type RpcResponse, type Transport } from '../../src/core/index.ts';

const directory = join(import.meta.dirname, '..', 'fixtures');

export interface Fixture {
  label: string;
  chainId: number;
  endpointHost: string;
  retrievedAt: string;
  blocks: { number: string; hash: string }[];
  subject: { name: string; txHash: string };
  exchanges: { method: string; params: unknown[]; response: RpcResponse }[];
}

export const fixtureNames: string[] = readdirSync(directory)
  .filter((file) => file.endsWith('.json'))
  .map((file) => file.slice(0, -5))
  .sort();

export function loadFixture(name: string): Fixture {
  return JSON.parse(readFileSync(join(directory, `${name}.json`), 'utf8')) as Fixture;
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
