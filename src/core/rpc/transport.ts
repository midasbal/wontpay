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

/** Why a connection failed, in words. Only codes are read: a message can contain the full URL. */
function unreachable(error: unknown, timeoutMs: number): string {
  const { name, cause } = error as { name?: string; cause?: { code?: string; message?: string } };
  if (name === 'TimeoutError') return `no answer within ${timeoutMs / 1000} s`;
  if (cause?.message === 'bad port') return 'Node refuses to connect to that port';
  const code = cause?.code ?? '';
  if (code === 'ECONNREFUSED') return 'connection refused';
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return 'the host name does not resolve';
  if (code === 'ECONNRESET' || code === 'UND_ERR_SOCKET') return 'the connection was dropped';
  if (code === 'ETIMEDOUT' || code === 'UND_ERR_CONNECT_TIMEOUT') return 'the connection timed out';
  if (code.includes('CERT')) return `the TLS certificate was not accepted (${code})`;
  return `no connection (${code || name || 'unknown error'})`;
}

/**
 * What the endpoint itself said, on one line, without any part of its URL: a message may echo the
 * request, and the URL may hold an API key.
 */
function ownWords(url: URL, text: string, body: RpcResponse | undefined): string {
  const said = body && 'error' in body ? String(body.error.message) : text;
  const secret = [url.href, ...url.pathname.split('/'), ...url.searchParams.values()];
  return secret
    .filter((part) => part.length >= 12)
    .reduce((left, part) => left.split(part).join('...'), said)
    .replace(/<[^>]*>|\s+/g, ' ')
    .trim()
    .slice(0, 120);
}

export function httpTransport(url: string, options: HttpOptions = {}): Transport {
  const parsed = new URL(url);
  const { host } = parsed;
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
        const why = unreachable(error, timeoutMs);
        throw new RpcError(`Cannot reach ${host}: ${why} (asking ${method}).`, true);
      }
      const body = parseBody(text);
      if (status === 429 || (status !== 200 && !body && limitText(text))) {
        const seconds = Number(retryAfter ?? Number.NaN);
        throw new RateLimitError(
          ownWords(parsed, text, body) || `HTTP ${status}`,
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
