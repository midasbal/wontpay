import { ATLANTIC } from '../chain.ts';
import { CapabilityError, RpcError } from '../errors.ts';
import { httpTransport, type RpcResponse, type Transport } from './transport.ts';

export interface Rpc {
  readonly host: string;
  /** Node errors come back as data. */
  request(method: string, params: readonly unknown[]): Promise<RpcResponse>;
  /** For plain reads: a node error is a failure. */
  result(method: string, params: readonly unknown[]): Promise<unknown>;
}

export interface RpcOptions {
  url?: string;
  transport?: Transport;
  /** Sliding window. The public endpoint allows 500 requests per 5 minutes. */
  budget?: { requests: number; windowMs: number };
  retries?: number;
  onWait?: (ms: number) => void;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

const NEVER_RETRIED = new Set(['eth_sendRawTransaction', 'eth_sendTransaction']);
const NOT_OFFERED = new Set([-32012, -32601]);

export function createRpc(options: RpcOptions = {}): Rpc {
  const transport = options.transport ?? httpTransport(options.url ?? ATLANTIC.rpcUrl);
  const budget = options.budget ?? { requests: 450, windowMs: 300_000 };
  const retries = options.retries ?? 3;
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const sentAt: number[] = [];
  let queue: Promise<unknown> = Promise.resolve();

  async function waitForSlot(): Promise<void> {
    for (;;) {
      const time = now();
      while (sentAt.length > 0 && (sentAt[0] as number) <= time - budget.windowMs) sentAt.shift();
      if (sentAt.length < budget.requests) {
        sentAt.push(time);
        return;
      }
      const wait = (sentAt[0] as number) + budget.windowMs - time;
      options.onWait?.(wait);
      await sleep(wait);
    }
  }

  /** One queue, so concurrent callers cannot overshoot the window together. */
  function takeSlot(): Promise<void> {
    const slot = queue.then(waitForSlot);
    queue = slot.catch(() => undefined);
    return slot;
  }

  async function request(method: string, params: readonly unknown[]): Promise<RpcResponse> {
    const attempts = NEVER_RETRIED.has(method) ? 1 : retries + 1;
    for (let attempt = 1; ; attempt += 1) {
      await takeSlot();
      try {
        const response = await transport.send(method, params);
        if ('error' in response && NOT_OFFERED.has(response.error.code)) {
          throw new CapabilityError(method);
        }
        return response;
      } catch (error) {
        const retry = error instanceof RpcError && error.retryable && attempt < attempts;
        if (!retry) throw error;
        await sleep(500 * 2 ** (attempt - 1));
      }
    }
  }

  return {
    host: transport.host,
    request,
    async result(method, params) {
      const response = await request(method, params);
      if ('result' in response) return response.result;
      const { code, message } = response.error;
      throw new RpcError(`${method} failed: ${message} (code ${code})`);
    },
  };
}
