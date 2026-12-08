import { RateLimitError, RpcError } from '../errors.ts';
import { limitText } from './limit.ts';

export interface RpcErrorBody {
  code: number;
  message: string;
  data?: unknown;
}

export type RpcResponse = { result: unknown } | { error: RpcErrorBody };

export interface Transport {
  /** Host only: endpoint URLs may embed API keys. */
  readonly host: string;
  send(method: string, params: readonly unknown[]): Promise<RpcResponse>;
}

export interface HttpOptions {
  timeoutMs?: number;
}

export function httpTransport(url: string, options: HttpOptions = {}): Transport {
  const { host } = new URL(url);
  const timeoutMs = options.timeoutMs ?? 30_000;
  let id = 0;

  return {
    host,
    async send(method, params) {
      id += 1;
      let status: number;
      let text: string;
      let retryAfter: string | null;
      try {
        const response = await fetch(url, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
          signal: AbortSignal.timeout(timeoutMs),
        });
        status = response.status;
        retryAfter = response.headers.get('retry-after');
        text = await response.text();
      } catch (error) {
        // The underlying message can contain the full URL, so only its name is kept.
        const reason = error instanceof Error ? error.name : 'unknown error';
        throw new RpcError(`${method} to ${host} failed: ${reason}`, true);
      }
      const body = parseBody(text);
      if (status === 429 || (status !== 200 && !body && limitText(text))) {
        const seconds = Number(retryAfter ?? Number.NaN);
        throw new RateLimitError(
          `HTTP ${status}`,
          Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : null,
        );
      }
      if (status >= 500) {
        throw new RpcError(`${method} to ${host} failed: HTTP ${status}`, true);
      }
      if (body) return body;
      throw new RpcError(`${method} to ${host} returned no JSON-RPC response (HTTP ${status})`);
    },
  };
}

function parseBody(text: string): RpcResponse | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof value !== 'object' || value === null) return undefined;
  if ('error' in value && value.error) return { error: value.error as RpcErrorBody };
  if ('result' in value) return { result: value.result };
  return undefined;
}
