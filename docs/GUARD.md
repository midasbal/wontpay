# Holding a request that would be refused: the guard

A sponsor's allowance is reserved when a request is **included**, not when it is sent. Two requests
of one account that are each approved alone can both be approved by a preflight, be sent back to
back, and then the second one is included behind the first, finds too little allowance left, and is
refused. A refused request is still included, and its sender pays for it. `check` shows this for a
file you give it ([the ordered simulation](ARCHITECTURE.md#what-the-ordered-simulation-cannot-judge)).
The guard does it for the requests your program is about to send.

It is a library for **applications and agents** that sign sponsored requests for themselves or for
their users. It is not a relayer: it holds no key, it submits nothing for anybody else, and it knows
only the requests it was given. See [why](#why-for-apps-and-agents-and-not-for-relayers).

```ts
import { createGuard, signSponsoredTx } from 'wontpay';
import { fileGuardLedger, guardLedgerPath } from 'wontpay/node';

const guard = createGuard({
  rpc,
  sponsor: '0x0873E89858D3B08da1B7Bd63a8846a12FfdB1356',
  ledger: fileGuardLedger(guardLedgerPath(sponsor, 688689n)),
  quota: { view: 'allowanceOf(address) returns (uint256 remaining, uint256 period)', field: 'remaining' },
});

const answer = await guard.judge({ from, to, gas: 6_000_000n, maxFeePerGas: 1_000_000_000n }); // sends nothing
const sent = await guard.submit(request, { sign: (tx) => signSponsoredTx(tx, signer) });       // judges, then signs and sends
await guard.settle();    // what the chain says of every entry now
await guard.recover();   // after a crash: finds what was signed and not recorded, never signs
```

`judge` returns `{ action: 'send' | 'hold' | 'refuse', reason, inFlight, numbers, text, notSeen,
transaction, requests }`. `submit` judges again, and only on `send` writes the entry, asks **your**
`sign` callback for the bytes, checks they are the judged request, and sends them. The guard never
holds a key: `sign` is yours, and the bytes it returns are refused if they differ from the request
that was judged, or were signed by another account. `waitFor` holds a request, judges it again as
the ones in flight settle, and sends it when it fits. The CLI reads a ledger:

```
node dist/cli/main.js guard status .wontpay/guard/<sponsor>-688689.json
```

It prints the ledger in words and what the chain says of it now, and writes nothing.

## What it reads

Everything of one judgement is read at **one block**, the head `N` when it starts (`preflight` and
`check` are run with that block, and the reads they share are asked once):

- the request alone: would the node accept it, and would `willPay` approve it? If not, it is
  **refused** whatever is in flight (`refused-alone`, `rejected`, `undetermined`);
- the account's allowance at `N` through the quota view you gave, or one of the views it knows;
- the account's transaction count at `N`;
- what the ledger holds in flight for the same account, and what the chain says of each entry;
- the same request replayed **behind** the ones in flight (the ordered simulation of `check`).

A first look costs about 25 requests, and a judgement behind one request in flight about 36 (both
recorded, see below). On the public endpoint, which this project kept to 450 requests in 5 minutes,
that is about 12 to 18 judgements in 5 minutes. A program that judges many requests a second needs
its own endpoint.

## The worst order

An answer assumes the worst order: every request in flight, of the same account, is taken to run
**before** this one and to reserve its full **bound**, which is the larger of its gas limit times its
max fee and what a simulation said it reserves. So

```
available = allowance at N - the sum of the bounds in flight
send when this request's reservation <= available and the ordered replay says success
```

The sum is of the requests of the **same account**: the allowance is the account's. Requests of
other accounts are not subtracted.

| Action | When | Reasons |
|---|---|---|
| send | nothing in flight, or it still fits behind what is | |
| hold | it would be approved alone, but not behind what is in flight | `in-flight` (it fits when they settle), `nonce-held` (a send with an error that may still be in the pool), `unknown-in-flight` (the node lists pending transactions of the account that the ledger did not send), `too-many` (`maxInFlight` reached) |
| refuse | it would not be approved even alone, or the allowance is already below it | `refused-alone`, `refused-after-in-flight`, `rejected`, `undetermined` |

A hold is a statement about a moment. `waitFor` asks again, and the same request becomes a send when
the ones in flight are included and the allowance read at the new head says it fits.

## Timing: the window is about one block

Blocks on Pharos come about 0.9 s apart (read from 200 headers on 2026-12-10: 0.81 s). A judgement
costs 25 to 36 requests, which is tens of seconds at the pace of the public endpoint. So a request
sent before a judgement starts is, most likely, **already included** by the time the judgement
reads the head: its reservation is then in the allowance the judgement reads, and the ledger has
nothing to subtract. The in-flight window on this chain is about one block.

What that means for an application:

- Requests spaced further apart than a block or two do not need the ledger to see each other: a
  preflight at the head already counts the earlier one. The guard answers `refuse` (`refused-alone`,
  the allowance read is below what the request reserves) and says so (`cause: allowance`), which any
  preflight would have said. It adds nothing there beyond what the ledger gives for the nonce, for a
  crash between signing and sending, for sends that were answered with an error, and for
  transactions it did not send.
- The race the guard prevents is **a burst of sends within a block**: an agent or a loop that
  produces several requests together. Judge a burst at one block, read once before the first send,
  with the requests already sent in the ledger as in flight:

  ```ts
  const header = await rpc.result('eth_getBlockByNumber', ['latest', false]);
  const block = BigInt((header as { number: string }).number);
  for (const request of burst) {
    await guard.submit(request, { sign: (tx) => signSponsoredTx(tx, signer), block });
  }
  ```

  At that block the first request is not included (it was sent after the read), so it is in flight
  however fast the chain includes it, and the second is held by the ledger: the allowance read
  covers it alone, and the first, assumed to reserve its full bound, leaves too little. A decision at
  `block` is a statement about that block, as every answer says; the longer the burst takes to judge,
  the older it is.
- `prove` runs a guarded scenario as such a burst, and records in `guard.json` the block, the
  decision's cause (`ledger`, or `allowance`) and, for each earlier step, whether it was in flight at
  that block. `verify` reads these from the chain. A hold that the allowance read decided, because an
  earlier step was already included at that block, is reported as it is: "the hold came from the
  allowance read; the ledger's in-flight subtraction was not what decided it". Such a pack shows a
  request that was not sent, not the ledger preventing a race.

## The ledger and recovery

`fileGuardLedger` keeps one JSON file per sponsor and chain, in `.wontpay/guard/`, with mode 600, a
lock file beside it (a second process on the same ledger is refused, and a lock whose process is
gone is taken over), and every write is made by writing a temporary file, syncing it and renaming
it. An entry is written **before** each effect, so a crash leaves a record of what may have happened:

| State | Meaning | Closed by |
|---|---|---|
| `intent` | judged, nothing signed yet | no bytes: `not-sent` |
| `signed` | bytes exist, the send was not recorded | `recover`: the chain is asked for the hash; found: `sent` or `included`; not found: `signed-unknown` |
| `sent` | the node accepted it | included, then `settled` after `settleAfter` blocks |
| `send-error` | the node answered with an error | see below |
| `signed-unknown` | bytes may exist and it is not known to be on chain | never closed by time, only by the chain |
| `included`, `settled` | a receipt at a block at or before the head read | `settled` is final for the guard |
| `not-sent`, `dropped`, `replaced` | closed | |

A send **error** is read with `describeSendError`. If the node lists the transaction as pending or
included, the entry stays in flight: it holds its reservation and its nonce (`nonce-held`). If the
node does not list it, the entry is **quarantined**: it holds for `quarantine` seconds, because a
node can answer with an error to a transaction it later includes, and only then, if the nonce is
still free, is it `dropped`. If the nonce was used by another hash it is `replaced`.

An entry **included** at or before the head read is not subtracted any more: the allowance read at
that block already holds its reservation, and subtracting it again would count it twice.

The next nonce is `max(the transaction count at N, the highest nonce in flight + 1)`. It is never the
node's pending count: that count does not say whether a sponsored transaction is in it
(UNVERIFIED), and a nonce the guard did not send is `unknown-in-flight`, not an assumption.

A lost ledger is a first look: the guard finds the account with nothing in flight and says so in
every answer (`First look at this account`). What a lost ledger sent and never recorded is invisible
unless the node still lists it as pending.

## What every answer says

Every answer states how many requests are in flight, that the worst order was assumed, and that
other senders and other processes are not seen. These are the two recorded judgements of the
rehearsal account (0.01 PROS of allowance, two requests of 6,000,000 gas at 1 gwei, which reserve
0.006 PROS each):

```
Send. In flight: 0, assuming the worst order (every request in flight is taken to run before this
one and to reserve its full bound). Predicted approved at block 34,348,465: the account has 0.01 PROS
and this request would reserve 0.006 PROS. A prediction at one block, not a guarantee.
Other senders and other processes are not seen.
First look at this account: anything in flight that this ledger did not send is invisible unless it
is still pending.

Hold. In flight: 1, assuming the worst order (every request in flight is taken to run before this
one and to reserve its full bound). Not sent. At block 34,348,482 the account has 0.01 PROS; the
request in flight may reserve up to 0.006 PROS, which leaves 0.004 PROS; this request needs 0.006
PROS. Alone it would be approved. It is judged again when the one in flight settles. Replayed behind
it the node says refused.
Waiting for: 0x582f...85fd (nonce 33).
Other senders and other processes are not seen.
```

(Wrapped here; the library returns the lines as written. The second ledger entry is constructed:
no transaction exists for it, only the node's answers to the question are real.)

## What it cannot know

- **Other senders and other processes.** Another program signing for the same account is not in the
  ledger. If the node lists its transaction as pending it is `unknown-in-flight` and holds; if it is
  already included, the allowance read at `N` contains it; if it is neither, it is invisible.
- **The future.** A `send` is a prediction at one block. Between the judgement and the inclusion the
  allowance can renew (00:00 UTC for FaucetSponsor), be spent by another sender, or change by a
  governance action.
- **What is in the pool.** `txpool_status` is not served by the public endpoint, and the pending
  count does not say whether it includes sponsored transactions (UNVERIFIED).
- **A second send while the first is pending.** What the node answers is UNVERIFIED, and so is
  whether two sponsored transactions of one sender can share a block.
- **Admission.** The guard says nothing about whether a node admits a request into its pool:
  a sponsored `eth_call` answers `0x` whatever the quota, so a probe says nothing about it.
- **Sponsors whose quota it cannot read.** Without a quota view the allowance is `null`: the ordered
  replay decides alone, and the answer says so.

## Chosen values

`maxInFlight` 4, `settleAfter` 2 blocks and `quarantine` 10 minutes are **chosen**, not measured.
They are the defaults of `GUARD_DEFAULTS` and each can be given to `createGuard`. Nothing here
established how long a node takes to list or include a sent transaction.

## Why for apps and agents, and not for relayers

A judgement costs 25 to 36 requests, a block's worth of consistency and a ledger. For one account
sending a request now and then, that is cheap next to a refused request that the sender pays for. A
relayer sending for many accounts would pay the cost for every request, would hold every account's
allowance in view, and still could not see the other relayers. The guard is for the program that
**owns** the account and so owns the ledger; a program that signs for others needs a design of its
own.

## Proving the guard: `prove`

[`prove`](PROVE.md#the-guard-and-requests-sent-together) can send the two requests together, and send
the same two with the guard, so that both runs are on chain with their evidence: the first shows the
refusal, the second shows the hold, and `verify` reads the guard's decision again.

Both runs were made, on FaucetSponsor with our own rehearsal account and the same two requests (6,000,000
gas at 1 gwei each, which reserve 0.006 PROS of the account's 0.01 PROS daily allowance, so one fits
and two do not):

| | [Without the guard](../evidence/rehearsal/faucet-race-unguarded/attribution.md), 2026-12-10 | [With the guard](../evidence/rehearsal/faucet-race-guarded/attribution.md), 2026-12-11 |
|---|---|---|
| Step 1 | sponsored, the allowance falls by 0.006 PROS | sponsored, the allowance falls by 0.006 PROS |
| Step 2 | sent while step 1 was in flight, included, **refused, its sender paid 0.000034872 PROS** | **held** at block 34,395,946 while step 1 was in flight (included at block 34,395,968): nothing signed or sent, no transaction |
| Paid by the sender in all | 0.000057152 PROS (commitment and the refused request) | 0.00002228 PROS (the commitment) |

The hold came from the ledger: at block 34,395,946 the allowance read 0.01 PROS, which covers the
request alone, but step 1, in flight at that block, may reserve 0.006 PROS, which leaves 0.004 PROS
and the request needs 0.006 PROS. Asked alone, the node approves it. The allowance read did not
decide the hold; the ledger's subtraction did, which is the case `guard.json` and `verify` tell apart
from a hold the allowance alone would have caused. Check both without a key:

```
node dist/cli/main.js verify evidence/rehearsal/faucet-race-unguarded
node dist/cli/main.js verify evidence/rehearsal/faucet-race-guarded
```

This is one pair of runs, with a gas limit chosen to collide (`wontpay size` advises far less for this
request), on two different days. It shows the guard stopping a refusal that a preflight of the second
request alone would not have predicted; it does not measure how often that happens. The side by side
is also in [SUBMISSION_PROOF.md](../SUBMISSION_PROOF.md#the-race).

## How it was checked

The offline tests cover: the decision as a pure function (monotone in what is in flight), every
ledger state and transition, a crash after the intent, after the signature, and after the send, a
send error that stays pending, a send error that never lists, a nonce the guard did not send, a lost
ledger, a ledger of another chain or sponsor, and the request count of a judgement. The two
judgements above are recorded by `scripts/record-fixtures.ts` (`guard-faucet-alone`,
`guard-faucet-behind`) and replayed. The rest runs against a constructed chain that queues sends and
can fail them; its answers are constructed and the tests say so. The guard was not sent to a real
chain in its build round; the two race packs above are its runs on one, and `verify` re-derives
both from the chain.
