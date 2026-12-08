/**
 * Records real chain data as test fixtures. This is the only way a fixture is created.
 *
 *   node scripts/record-fixtures.ts <name>=<txHash> [...]
 *
 * It runs `explain` against the endpoint and stores every request and response, with provenance.
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { numberToHex } from 'viem';
import { ATLANTIC, createRpc, explain, httpTransport, type Transport } from '../src/core/index.ts';

interface Exchange {
  method: string;
  params: readonly unknown[];
  response: unknown;
}

const url = process.env.WONTPAY_RPC_URL ?? ATLANTIC.rpcUrl;
const directory = join(import.meta.dirname, '..', 'test', 'fixtures');
const live = httpTransport(url);
const plain = createRpc({ transport: live });

async function blockProvenance(number: bigint) {
  const block = (await plain.result('eth_getBlockByNumber', [numberToHex(number), false])) as {
    hash: string;
  };
  return { number: number.toString(), hash: block.hash };
}

for (const argument of process.argv.slice(2)) {
  const [name, txHash] = argument.split('=');
  if (!name || !txHash) throw new Error(`expected <name>=<txHash>, got ${argument}`);

  const exchanges: Exchange[] = [];
  const recording: Transport = {
    host: live.host,
    async send(method, params) {
      const response = await live.send(method, params);
      exchanges.push({ method, params, response });
      return response;
    },
  };
  const retrievedAt = new Date().toISOString();
  let note: string;
  try {
    const story = await explain(createRpc({ transport: recording }), txHash);
    note = `${story.outcome}, paid by ${story.paidBy}`;
  } catch (error) {
    note = `no verdict: ${error instanceof Error ? error.message : String(error)}`;
  }

  // Every block the exchanges read: the transaction's, the one before it, and the self-test's.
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

  const fixture = {
    label: 'recorded chain data',
    chainId: Number(ATLANTIC.chainId),
    endpointHost: live.host,
    retrievedAt,
    blocks,
    subject: { name, txHash },
    exchanges,
  };
  writeFileSync(join(directory, `${name}.json`), `${JSON.stringify(fixture, null, 1)}\n`);
  process.stdout.write(`${name}: ${exchanges.length} exchanges, ${note}\n`);
}
