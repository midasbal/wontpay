/**
 * A CONSTRUCTED chain, for the send loop and its failure cases. None of this is chain data.
 *
 * It models only what `prove` and `verify` ask: one sponsor with a quota per sender that reserves
 * gas x price and only lets a sender claim its own request, a refused sender charged 31,000 gas,
 * a direct `willPay` call that behaves the same way, and a node that rejects a sender that does not
 * exist. One block per transaction.
 */
import {
  type Address,
  decodeFunctionData,
  encodeFunctionResult,
  getAddress,
  type Hex,
  keccak256,
  numberToHex,
  pad,
  parseAbi,
  parseTransaction,
  recoverTransactionAddress,
  stringToHex,
  type TransactionSerialized,
  toFunctionSelector,
} from 'viem';
import {
  createRpc,
  parseSponsoredTx,
  type RpcResponse,
  recoverSender,
  sponsorAbi,
  type Transport,
} from '../../src/core/index.ts';
import { DRIVER_CODE } from '../../src/core/simulate/driver-code.ts';
import { driverAbi } from '../../src/core/simulate/sequence.ts';

const PAUSED = '0x5c975abb';
export const SPONSOR: Address = '0x2222222222222222222222222222222222222222';
const REGISTRY = '0x6971878d08a820dcd2ac83a879752788ade4f6c5';
const BASE_FEE = 10n;
const REFUSAL_GAS = 31_000n;
const quotaAbi = parseAbi(['function allowanceOf(address) view returns (uint256, uint256)']);

interface Account {
  balance: bigint;
  nonce: bigint;
  quota: bigint;
}

interface State {
  accounts: Map<string, Account>;
  vault: bigint;
}

interface Mined {
  tx: Record<string, unknown>;
  receipt: Record<string, unknown>;
}

const word = (value: bigint) => pad(numberToHex(value));
const WILL_PAY = '0x1e0cf379';
const ALLOWANCE_OF = toFunctionSelector('allowanceOf(address)');
const claimOf = (data: Hex) => decodeFunctionData({ abi: sponsorAbi, data }).args[0];

/** What the constructed sponsor's willPay does with a request, as `caller`. */
function authorizes(ctx: ReturnType<typeof claimOf>, caller: string, quota: bigint): boolean {
  return ctx.sender.toLowerCase() === caller.toLowerCase() && ctx.gasLimit * BASE_FEE <= quota;
}
const reverted: RpcResponse = { error: { code: 3, message: 'execution reverted' } };
const ok = (result: unknown): RpcResponse => ({ result });
const multicallAbi = parseAbi([
  'struct Call3 { address target; bool allowFailure; bytes callData; }',
  'struct Answer { bool success; bytes returnData; }',
  'function aggregate3(Call3[] calls) payable returns (Answer[])',
]);
const MULTICALL = '0xcA11bde05977b3631167028862bE2a173976CA11';
const copy = (state: State): State => ({
  vault: state.vault,
  accounts: new Map([...state.accounts].map(([k, v]) => [k, { ...v }])),
});

export interface Options {
  chainId?: bigint;
  /** Called on every send. 'lost-before' and 'lost-after' simulate the process dying there. */
  onSend?: (raw: Hex) => 'lost-before' | 'lost-after' | undefined;
  /**
   * A policy that also takes from a bystander whenever it approves, on chain only or in the
   * simulation as well.
   */
  leak?: { account: string; in: 'chain' | 'both'; evenWhenRefusing?: boolean };
  /** A node that goes on listing a transaction it refused, as pending. */
  listsRefused?: boolean;
  /** An endpoint whose eth_getProof does not say whether an account exists. */
  noIsExist?: boolean;
  /**
   * A node that takes a send into its pool and includes nothing until `include()` is called, so
   * that several requests of one sender can be in flight at once. Only the guard's tests use it.
   */
  queue?: boolean;
  /** The node's funding check of the sponsor fails with this errcode, whatever block is asked. */
  nodeFunding?: 164 | 165 | 166;
  /**
   * Gas the constructed willPay uses. A sponsored request with less than 21,000 and this reverts,
   * as the node's simulation does when willPay runs out of gas.
   */
  willPayGas?: bigint;
  /** The call itself always reverts, whoever sends it. */
  bodyReverts?: boolean;
  /** The node's eth_gasPrice. Default: the base fee. */
  gasPrice?: bigint;
  /** What the sponsor's paused() returns. Left out, the sponsor has no such getter. */
  paused?: boolean;
}

export function constructedChain(
  funded: Record<string, { balance: bigint; quota: bigint }>,
  options: Options = {},
) {
  const start: State = { vault: 10n ** 21n, accounts: new Map() };
  for (const [address, { balance, quota }] of Object.entries(funded)) {
    start.accounts.set(address.toLowerCase(), { balance, quota, nonce: 0n });
  }
  /** State after block n, and the transaction in it. Block 100 is the first. */
  const states: State[] = [start];
  const mined = new Map<number, Mined[]>();
  const byHash = new Map<string, Mined>();
  const sent: Hex[] = [];
  /** The pool of a `queue` node: raw bytes and who sent them, in the order they arrived. */
  const pool: { raw: Hex; hash: Hex; from: string }[] = [];
  /** Transactions of an account that sit in the pool and that nobody here sent. */
  const strangers = new Map<string, number>();
  /** The next send answers with this error and, if `listed`, goes on listing the hash as pending. */
  let failure: { code: number; message: string; listed: boolean } | null = null;
  let pausedAsked = 0;
  /** Set while `includeTogether` mines the pool into one block, and once that block has a transaction. */
  let together = false;
  let opened = false;
  const FIRST = 100;
  const head = () => FIRST + states.length - 1;
  const numberOf = (tag: unknown) =>
    tag === 'latest' || tag === 'pending' ? head() : Number(tag as Hex);
  const stateAt = (tag: unknown) =>
    states[Math.max(0, Math.min(numberOf(tag) - FIRST, states.length - 1))] as State;
  const account = (state: State, address: string): Account =>
    state.accounts.get(address.toLowerCase()) ?? { balance: 0n, nonce: 0n, quota: 10n ** 9n };
  const exists = (state: State, address: string) => state.accounts.has(address.toLowerCase());
  const blockHash = (n: number) => keccak256(stringToHex(`block ${n}`));

  function block(n: number, full: boolean) {
    const list = mined.get(n) ?? [];
    return {
      number: numberToHex(n),
      hash: blockHash(n),
      timestamp: numberToHex(n),
      baseFeePerGas: numberToHex(BASE_FEE),
      transactions: list.map((entry) => (full ? entry.tx : entry.tx.hash)),
    };
  }

  function mine(hash: Hex, from: Address, state: State, tx: object, receipt: object) {
    // While `includeTogether` mines the pool, every transaction after the first joins the block
    // that is open, and the state after the block is the state after the last of them.
    const joined = together && opened;
    const n = joined ? head() : head() + 1;
    const list = mined.get(n) ?? [];
    const common = { blockNumber: numberToHex(n), transactionIndex: numberToHex(list.length) };
    const entry = {
      tx: { ...tx, ...common, hash, from: from.toLowerCase() },
      receipt: { ...receipt, ...common, transactionHash: hash, blockHash: blockHash(n) },
    };
    if (joined) states[states.length - 1] = state;
    else states.push(state);
    list.push(entry);
    mined.set(n, list);
    byHash.set(hash, entry);
    opened = true;
  }

  /** Takes 1,000 wei of the bystander's quota, if this chain leaks there. */
  function leak(state: State, where: 'chain' | 'simulation') {
    const { leak } = options;
    if (!leak || (where === 'simulation' && leak.in === 'chain')) return;
    const bystander = { ...account(state, leak.account) };
    bystander.quota -= 1_000n;
    state.accounts.set(leak.account.toLowerCase(), bystander);
  }

  const quotaWords = (state: State, owner: string) =>
    `${word(account(state, owner).quota)}${word(7n).slice(2)}` as Hex;

  /** The quota view the driver was given: one account, or a Multicall3 batch of them. */
  function view(state: State, target: string, data: Hex): Hex {
    const one = (call: Hex) =>
      quotaWords(state, decodeFunctionData({ abi: quotaAbi, data: call }).args[0] as string);
    if (target !== MULTICALL) return one(data);
    const [calls] = decodeFunctionData({ abi: multicallAbi, data }).args;
    return encodeFunctionResult({
      abi: multicallAbi,
      functionName: 'aggregate3',
      result: calls.map((c) => ({ success: true, returnData: one(c.callData) })),
    });
  }

  async function send(raw: Hex): Promise<RpcResponse> {
    const hash = keccak256(raw);
    const state = copy(stateAt('latest'));
    if (!raw.startsWith('0x53')) {
      const tx = parseTransaction(raw);
      const from = await recoverTransactionAddress({
        serializedTransaction: raw as TransactionSerialized,
      });
      const direct = tx.to === SPONSOR.toLowerCase() && tx.data?.startsWith(WILL_PAY);
      const gasUsed = direct ? 45_000n : 21_512n;
      const sender = { ...account(state, from) };
      sender.balance -= gasUsed * BASE_FEE;
      sender.nonce += 1n;
      state.accounts.set(from.toLowerCase(), sender);
      const logs: object[] = [];
      if (direct) {
        const ctx = claimOf(tx.data as Hex);
        const claimed = { ...account(state, ctx.sender) };
        if (authorizes(ctx, from, claimed.quota)) {
          claimed.quota -= ctx.gasLimit * BASE_FEE;
          state.accounts.set(ctx.sender.toLowerCase(), claimed);
          leak(state, 'chain');
          logs.push({ address: SPONSOR.toLowerCase(), topics: [word(1n)], data: '0x' });
        }
      }
      mine(
        hash,
        from,
        state,
        {
          type: '0x2',
          to: tx.to,
          value: '0x0',
          input: tx.data,
          nonce: numberToHex(tx.nonce ?? 0),
          gas: numberToHex(tx.gas ?? 0n),
        },
        {
          status: '0x1',
          gasUsed: numberToHex(gasUsed),
          effectiveGasPrice: numberToHex(BASE_FEE),
          logs,
        },
      );
      return ok(hash);
    }
    const tx = parseSponsoredTx(raw);
    const from = await recoverSender(tx);
    if (!exists(state, from)) {
      return {
        error: { code: -32600, message: 'errcode: 80004, errmsg: INVALID_ACCOUNT_ADDRESS' },
      };
    }
    const sender = account(state, from);
    const approved = tx.gas * BASE_FEE <= sender.quota;
    const gasUsed = approved ? 40_000n : REFUSAL_GAS;
    sender.nonce += 1n;
    if (approved) {
      sender.quota -= tx.gas * BASE_FEE;
      state.vault -= gasUsed * BASE_FEE;
      leak(state, 'chain');
    } else {
      sender.balance -= gasUsed * BASE_FEE;
    }
    mine(
      hash,
      from,
      state,
      {
        type: '0x53',
        to: tx.to,
        value: numberToHex(tx.value),
        input: tx.data,
        nonce: numberToHex(tx.nonce),
        gas: numberToHex(tx.gas),
        chainId: numberToHex(tx.chainId),
        maxFeePerGas: numberToHex(tx.maxFeePerGas),
        maxPriorityFeePerGas: numberToHex(tx.maxPriorityFeePerGas),
        accessList: [],
        payer: tx.payer,
        payerData: tx.payerData,
        v: numberToHex(tx.yParity),
        r: numberToHex(tx.r),
        s: numberToHex(tx.s),
      },
      {
        status: approved ? '0x1' : '0x0',
        gasUsed: numberToHex(gasUsed),
        effectiveGasPrice: numberToHex(BASE_FEE),
        logs: approved ? [{ address: tx.payer, topics: [word(1n)], data: '0x' }] : [],
        payer: getAddress(tx.payer),
      },
    );
    return ok(hash);
  }

  function driver(data: Hex, tag: unknown): RpcResponse {
    const [steps, carry] = decodeFunctionData({ abi: driverAbi, data }).args;
    let state = copy(stateAt(tag));
    const results = steps.map((step) => {
      const own = carry ? state : copy(stateAt(tag));
      const ctx = claimOf(step.willPay);
      const claimed = { ...account(own, ctx.sender) };
      const read = () =>
        step.quotaCall === '0x' ? ('0x' as Hex) : view(own, step.quotaTarget, step.quotaCall);
      const quotaBefore = read();
      const approved = authorizes(ctx, step.sender, claimed.quota);
      if (approved) claimed.quota -= ctx.gasLimit * BASE_FEE;
      own.accounts.set(ctx.sender.toLowerCase(), claimed);
      if (approved || options.leak?.evenWhenRefusing) leak(own, 'simulation');
      state = own;
      // A direct step goes through a stand-in that always approves; its body is the call.
      const direct = step.to === SPONSOR;
      return {
        approved: direct || approved,
        bodyOk: direct || approved,
        quotaBefore,
        quotaAfter: read(),
      };
    });
    return ok(encodeFunctionResult({ abi: driverAbi, functionName: 'run', result: results }));
  }

  function call(params: readonly unknown[]): RpcResponse {
    const request = params[0] as Record<string, string>;
    const overrides = params[2] as Record<string, { code?: Hex }> | undefined;
    const code = Object.values(overrides ?? {})[0]?.code;
    if (code === DRIVER_CODE) return driver(request.data as Hex, params[1]);
    if (code?.startsWith('0x43')) return ok(word(BigInt(numberOf(params[1]))));
    if (code) return code.startsWith('0x600060') ? reverted : ok(word(1n));
    const state = stateAt(params[1]);
    if (request.payer) {
      if (options.nodeFunding && request.payer.toLowerCase() === SPONSOR) {
        const message = `errcode: ${options.nodeFunding}, errmsg: CONSTRUCTED`;
        return { error: { code: -32600, message } };
      }
      const gas = BigInt(request.gas as Hex);
      if (options.willPayGas !== undefined && gas < 21_000n + options.willPayGas) return reverted;
      if (options.bodyReverts) return reverted;
      // The maxFeePerGas form with no tip runs at price zero, like the real node.
      const price = request.gasPrice ? BASE_FEE : 0n;
      return gas * price <= account(state, request.from as string).quota ? ok('0x') : reverted;
    }
    if (request.to?.toLowerCase() === REGISTRY) {
      return request.data?.startsWith('0x59355736')
        ? ok(word(state.vault))
        : ok(`${word(0n)}${word(0n).slice(2)}`);
    }
    if (request.to === SPONSOR && request.data?.startsWith(WILL_PAY)) {
      const ctx = claimOf(request.data as Hex);
      const approved = authorizes(ctx, request.from as string, account(state, ctx.sender).quota);
      return ok(word(approved ? 1n : 0n));
    }
    if (request.to === SPONSOR && request.data?.startsWith(PAUSED)) {
      pausedAsked += 1;
      return options.paused === undefined ? reverted : ok(word(options.paused ? 1n : 0n));
    }
    if (request.to === SPONSOR) {
      // Only allowanceOf and the multicall are views of this sponsor; any other getter reverts.
      return request.data?.startsWith(ALLOWANCE_OF)
        ? ok(view(state, SPONSOR, request.data as Hex))
        : reverted;
    }
    return options.bodyReverts ? reverted : ok('0x');
  }

  const transport: Transport = {
    host: 'constructed.invalid',
    async send(method, params) {
      const [first, second] = params as [string, unknown];
      switch (method) {
        case 'eth_chainId':
          return ok(numberToHex(options.chainId ?? 688689n));
        case 'eth_gasPrice':
          return ok(numberToHex(options.gasPrice ?? BASE_FEE));
        case 'eth_blockNumber':
          return ok(numberToHex(head()));
        case 'eth_getBlockByNumber':
          return ok(block(numberOf(first), second === true));
        case 'eth_getProof': {
          const state = stateAt(params[2]);
          const { balance, nonce } = account(state, first);
          return ok({
            balance: numberToHex(balance),
            nonce: numberToHex(nonce),
            codeHash: keccak256('0x'),
            ...(options.noIsExist ? {} : { isExist: exists(state, first) }),
          });
        }
        case 'eth_getBalance':
          return ok(numberToHex(account(stateAt(second), first).balance));
        case 'eth_getTransactionCount': {
          const mined = account(stateAt(second), first).nonce;
          if (second !== 'pending') return ok(numberToHex(mined));
          const queued = pool.filter((p) => p.from === first.toLowerCase()).length;
          return ok(
            numberToHex(mined + BigInt(queued + (strangers.get(first.toLowerCase()) ?? 0))),
          );
        }
        case 'eth_getCode':
          return ok('0x');
        case 'eth_getStorageAt':
          return ok(word(0n));
        case 'eth_createAccessList':
          return { error: { code: -32601, message: 'constructed: not offered' } };
        case 'eth_estimateGas': {
          // A large figure for willPay, so that a spend cap can fall between the two.
          const to = (params[0] as { to?: string }).to;
          const sponsored =
            options.willPayGas === undefined ? 30_000n : options.willPayGas + 25_000n;
          return ok(numberToHex(to === SPONSOR ? 100_000n : sponsored));
        }
        case 'eth_call':
          return call(params);
        case 'eth_sendRawTransaction': {
          const raw = first as Hex;
          const lost = options.onSend?.(raw);
          if (lost === 'lost-before') throw new Error('constructed interruption');
          sent.push(raw);
          if (failure) {
            const { code, message, listed } = failure;
            failure = null;
            if (listed) {
              // As observed on Atlantic: the node answers with an error and lists the transaction
              // as pending anyway, and it may be included later.
              const sender = raw.startsWith('0x53')
                ? await recoverSender(parseSponsoredTx(raw))
                : await recoverTransactionAddress({
                    serializedTransaction: raw as TransactionSerialized,
                  });
              pool.push({ raw, hash: keccak256(raw), from: sender.toLowerCase() });
              byHash.set(keccak256(raw), {
                tx: { hash: keccak256(raw), blockNumber: null },
              } as unknown as Mined);
            }
            return { error: { code, message } };
          }
          if (options.queue) {
            const sender = raw.startsWith('0x53')
              ? await recoverSender(parseSponsoredTx(raw))
              : await recoverTransactionAddress({
                  serializedTransaction: raw as TransactionSerialized,
                });
            pool.push({ raw, hash: keccak256(raw), from: sender.toLowerCase() });
            byHash.set(keccak256(raw), {
              tx: { hash: keccak256(raw), blockNumber: null },
            } as unknown as Mined);
            if (lost === 'lost-after') throw new Error('constructed interruption');
            return ok(keccak256(raw));
          }
          const response = await send(raw);
          if (options.listsRefused && 'error' in response) {
            byHash.set(keccak256(raw), {
              tx: { hash: keccak256(raw), blockNumber: null },
            } as unknown as Mined);
          }
          if (lost === 'lost-after') throw new Error('constructed interruption');
          return response;
        }
        case 'eth_getTransactionByHash':
          return ok(byHash.get(first)?.tx ?? null);
        case 'eth_getTransactionReceipt':
          return ok(byHash.get(first)?.receipt ?? null);
        case 'eth_getBlockReceipts': {
          return ok((mined.get(numberOf(first)) ?? []).map((entry) => entry.receipt));
        }
        default:
          throw new Error(`constructed chain has no ${method}`);
      }
    },
  };
  /** Empties every quota in the latest state, as another transaction might. */
  const drain = () => {
    for (const entry of stateAt('latest').accounts.values()) entry.quota = 0n;
  };
  /** Includes what the pool holds, one block per transaction, in the order sent. */
  const include = async (count = pool.length) => {
    for (const { raw, hash } of pool.splice(0, count)) {
      byHash.delete(hash);
      await send(raw);
    }
  };
  /** Includes what the pool holds in ONE block, in the order sent: the transactions share their block. */
  const includeTogether = async (count = pool.length) => {
    together = true;
    opened = false;
    try {
      await include(count);
    } finally {
      together = false;
      opened = false;
    }
  };
  return {
    rpc: createRpc({ transport }),
    sent,
    includeTogether,
    drain,
    asked: () => ({ paused: pausedAsked }),
    include,
    /** The next send is answered with this node error. */
    failNext: (error: { code: number; message: string; listed: boolean }) => {
      failure = error;
    },
    /** Sets the quota of an account in the latest state, as another sender's transaction might. */
    setQuota: (address: string, quota: bigint) => {
      const found = stateAt('latest').accounts.get(address.toLowerCase());
      if (found) found.quota = quota;
    },
    /** The node stops listing a hash it listed as pending. */
    forget: (hash: Hex) => {
      byHash.delete(hash);
      const at = pool.findIndex((p) => p.hash === hash);
      if (at >= 0) pool.splice(at, 1);
    },
    /** Pending transactions of an account that this test's guard did not send. */
    strangers: (address: string, count: number) => {
      strangers.set(address.toLowerCase(), count);
    },
    /** Mines `count` blocks with nothing in them. */
    mineEmpty: (count: number) => {
      for (let i = 0; i < count; i += 1) states.push(copy(stateAt('latest')));
    },
    /** The block the next transaction would be mined in minus one. */
    head: () => head(),
    pool: () => pool.map((p) => p.hash),
  };
}
