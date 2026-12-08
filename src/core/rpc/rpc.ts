import { ATLANTIC } from '../chain.ts';
import { CapabilityError, RateLimitError, RpcError } from '../errors.ts';
import { limitError } from './limit.ts';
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
  /** Told before every wait, for the request budget or because the endpoint limited us. */
  onWait?: (ms: number, why: string) => void;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

const NEVER_RETRIED = new Set(['eth_sendRawTransaction', 'eth_sendTransaction']);
const NOT_OFFERED = new Set([-32012, -32601]);
/**
 * Waits after "too many requests", the last one repeating. Short at first, for a limit per second;
 * together they pass the public endpoint's five minute window before giving up.
 */
const LIMIT_WAITS = [2_000, 5_000, 15_000, 30_000, 60_000, 120_000];
const LIMIT_GIVE_UP = 360_000;
/** Both limits of the public endpoint, said only when its own words do not name one. */
const PUBLIC_LIMIT = 'the public endpoint limits requests per second, and to 500 per 5 minutes';
const PER_SECOND = /per[ -]second|too fast|\bqps\b/i;

export function createRpc(options: RpcOptions = {}): Rpc {
  const transport = options.transport ?? httpTransport(options.url ?? ATLANTIC.rpcUrl);
  const budget = options.budget ?? { requests: 450, windowMs: 300_000 };
  const retries = options.retries ?? 3;
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const sentAt: number[] = [];
  let queue: Promise<unknown> = Promise.resolve();
  const seconds = (ms: number) => Math.ceil(ms / 1000);
  const known = transport.host === new URL(ATLANTIC.rpcUrl).host ? PUBLIC_LIMIT : null;
  // One wait at a time however many requests were limited, counted until one gets through.
  let limitWaits = 0;
  let limitWaited = 0;
  let paused: Promise<void> | null = null;
  let pauses = 0;

  /** `sentAfter`: how many waits had begun when the limited request set out. */
  async function backOff(error: RateLimitError, sentAfter: number): Promise<void> {
    // One that began since covers this request too.
    if (paused || pauses !== sentAfter) return paused ?? undefined;
    const planned = LIMIT_WAITS[Math.min(limitWaits, LIMIT_WAITS.length - 1)] as number;
    const wait = Math.max(planned, error.retryAfterMs ?? 0);
    // The endpoint's own words decide what is said about the limit.
    const answer = `"${error.message.slice(0, 120)}"`;
    const fast = PER_SECOND.test(error.message);
    const about = fast || !known ? '' : ` (${known})`;
    if (limitWaited + wait > LIMIT_GIVE_UP) {
      throw new RateLimitError(
        `${transport.host} ${limitWaited > 0 ? `was still limiting requests after ${seconds(limitWaited)} s of waiting` : `asks for a longer wait than ${seconds(LIMIT_GIVE_UP)} s`}: ${answer}${about}. Wait a few minutes and run it again, or set WONTPAY_RPC_URL to another endpoint.`,
      );
    }
    pauses += 1;
    limitWaits += 1;
    limitWaited += wait;
    options.onWait?.(
      wait,
      `${transport.host} ${fast ? 'says requests come too fast (a limit per second)' : 'says too many requests'}: ${answer}${about}. Waiting ${seconds(wait)} s (${seconds(limitWaited)} s so far; gives up after ${seconds(LIMIT_GIVE_UP)} s).`,
    );
    paused = sleep(wait).finally(() => {
      paused = null;
    });
    return paused;
  }

  async function waitForSlot(): Promise<void> {
    for (;;) {
      const time = now();
      while (sentAt.length > 0 && (sentAt[0] as number) <= time - budget.windowMs) sentAt.shift();
      if (sentAt.length < budget.requests) {
        sentAt.push(time);
        return;
      }
      const wait = (sentAt[0] as number) + budget.windowMs - time;
      options.onWait?.(wait, `waiting ${seconds(wait)} s for the request budget`);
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
    const send = NEVER_RETRIED.has(method);
    for (let attempt = 1; ; ) {
      if (paused) await paused;
      const sentAfter = pauses;
      await takeSlot();
      try {
        const response = await transport.send(method, params);
        if ('error' in response) {
          if (NOT_OFFERED.has(response.error.code)) throw new CapabilityError(method);
          if (limitError(response.error)) throw new RateLimitError(response.error.message);
        }
        limitWaits = 0;
        limitWaited = 0;
        return response;
      } catch (error) {
        if (error instanceof RateLimitError) {
          if (send) {
            throw new RateLimitError(
              `${transport.host} limited ${method}, which is never sent again: whether it arrived cannot be known.`,
            );
          }
          await backOff(error, sentAfter);
          continue;
        }
        const retry = !send && error instanceof RpcError && error.retryable && attempt <= retries;
        if (!retry) throw error;
        await sleep(500 * 2 ** (attempt - 1));
        attempt += 1;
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
