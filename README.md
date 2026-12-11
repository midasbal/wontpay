# wontpay

willPay? Find out before you do.

See what the Pharos node would decide for your sponsor policy before you deploy or fund it. For
funded sponsors, prove the verdicts on-chain.

A sponsored transaction on Pharos names a sponsor contract, whose `willPay` decides who pays. When it
says no, the transaction is still included and **the sender pays**. wontpay is a TypeScript library
and command line tool that asks the node what would happen, and for a funded sponsor commits to the
answer on chain, sends, and keeps evidence that anyone can check again without a key. It runs against
Pharos Atlantic testnet (chain 688689).

**Submission, Track 2 (Preflight Guard):** [SUBMISSION_PROOF.md](SUBMISSION_PROOF.md) holds the
on-chain proofs on the organizers' ChallengeSponsor with our accounts A, B and C: B's control, the
boundaries, and the preflight decision, each with its transaction and how to check it without a key.

**Work in progress.** The package is not published yet: everything here is run from a clone.

**Units.** The chain's native token is called PROS by the organizers; PHRS was its former name, and
it is the same 18-decimal unit. wontpay prints PROS. Amounts, `--max-spend` and scenario files accept
either name, and evidence packs written under the old name still verify unchanged.

Contents: [Prerequisites](#prerequisites) · [Reproduce our claims](#reproduce-our-claims) ·
[What is proven how](#what-is-proven-how) · [Limits](#limits) · [Commands](#commands) ·
[Library](#use-it-from-your-own-code) · [Keys](#keys) · [Endpoints](#endpoints) ·
[Development](#development)

## Prerequisites

**Node 24.2 or later**, with the `npm` that comes with it. Nothing else.

| System | How it is covered |
|---|---|
| Linux | developed and run by hand; CI on Node 24.2.0, 24 and 26 |
| macOS | CI only (Node 24), not tried by a person |
| Windows | CI only (Node 24 and 26), not tried by a person. [Key file permissions cannot be checked there](docs/PROVE.md#keys) |

On macOS and Windows, use the installer from [nodejs.org](https://nodejs.org/en/download). On Linux
x64, this puts Node 24 in your home folder without root, and checks the download:

```
cd ~
VERSION=v24.23.0
curl -fsSLO https://nodejs.org/dist/$VERSION/node-$VERSION-linux-x64.tar.xz
curl -fsSLO https://nodejs.org/dist/$VERSION/SHASUMS256.txt
grep " node-$VERSION-linux-x64.tar.xz\$" SHASUMS256.txt | sha256sum -c -
mkdir -p ~/node && tar -xJf node-$VERSION-linux-x64.tar.xz -C ~/node --strip-components=1
export PATH="$HOME/node/bin:$PATH"
node -v
```

**Node 26 on a minimal Linux:** its official binary needs `libatomic.so.1`, which the Ubuntu 24.04
server we reviewed on did not have (`node -v` then says so). On Ubuntu or Debian, install it with
`sudo apt-get install libatomic1`, or use Node 24, which does not need it.

## Reproduce our claims

In a clone of this repository. **Start with the quick run**, which a reviewer can do in one sitting:

```
npm ci
npm run reproduce -- --quick
```

It checks the two [race packs](evidence/rehearsal/), two other rehearsal packs, packs 02 and 05 of the
[challenge evidence](evidence/challenge/) and the demos against the chain: 8 items, 380 requests by the
recordings the tests replay. Its time and live request count are to be measured by the owner (the run
before the race packs, with other packs, was 407 requests in 331 s without a pause).

Then, as the complete check:

```
npm run reproduce
```

It verifies every evidence pack, runs both demos, checks the bundled scenarios and the contract
checks, and asks the node again for three things we saved: the boundaries of
[`scenarios/challenge-sponsor-size.yaml`](scenarios/challenge-sponsor-size.yaml), the vault's fall over
the span of our packs ([`monitor-window.json`](evidence/challenge/monitor-window.json)) and the cause
`explain --why` names for five of our eleven transactions (one of each kind). A moved number fails
with the block and what the node says now. It ends with one table of what passed and what each item
shows. The exit code is non-zero if anything did not hold. One row reads `PASS (fails as designed)`: a
deliberately flawed policy has to fail there.

The full run is 43 items. Its request count and time are to be measured by the owner (the run with 41
items, before the race packs, measured 1,741 requests in 1,405 s, about 23 and a half minutes, with no pause
needed). Both earlier times were measured through a request logger of ours that waits 0.8 s between
requests; we did not time a run without it. The public endpoint allows 500 requests per 5 minutes, and if
a run reaches that it says so, waits a couple of minutes and goes on.

**No key, no funds, nothing is sent**, in either run.

### Send the proofs yourself

```
npm run reproduce:send
```

With a testnet account of your own. The first run makes the key, prints **your** address and the
faucets, and stops. Fund it and run the command again: it shows the likely cost and the most it could
cost, asks once for `yes`, sends 11 transactions, and verifies the evidence it made. It also makes a
second key for an account that must **never** be funded; that address is printed with `DO NOT FUND`.

| Faucet | |
|---|---|
| https://port.pharos.xyz/faucet/ | official |
| https://faucets.chain.link/pharos-atlantic-testnet | |
| https://zan.top/faucet/pharos | gave us 0.01 PROS |

One of our accounts paid 0.00024 PROS for all three proofs, and the command shows the most it could
cost before asking. Its spend cap, 0.001 PROS by default, is a
[guard, not a guarantee](docs/PROVE.md#the-spend-cap). One account can run all three proofs once a day
(a public sponsor's daily allowance limits it). Details:
[docs/PROVE.md](docs/PROVE.md#the-bundled-proofs-in-one-command).

## What is proven how

Three different kinds of statement, which wontpay keeps apart.

### Chain facts

Read from receipts, balances and quotas on Atlantic. `verify` derives them again from the chain,
without a key, and fails if a pack says anything else. Each pack's plan was published on chain before
its transactions were sent.

| Fact | Evidence |
|---|---|
| An approved request is paid by the sponsor | [faucet-sponsor](evidence/rehearsal/faucet-sponsor/attribution.md), step 1 |
| A refused request is included, and the sender pays | same pack, steps 2 and 3 |
| A sender that never received anything is rejected, and nobody pays | same pack, step 4 |
| Two equal requests, each fine alone: the second is refused | [faucet-quota-order](evidence/rehearsal/faucet-quota-order/attribution.md) |
| Calling `willPay` yourself spends your allowance and sponsors nothing; claiming another account's request changes nothing | [faucet-direct-calls](evidence/rehearsal/faucet-direct-calls/attribution.md), and [watched](evidence/rehearsal/faucet-direct-calls-watch/attribution.md) |
| B, who has a quota, is served: the sponsor pays, B's balance does not move, B's quota falls by gas limit x max fee (ChallengeSponsor) | [challenge pack 02](evidence/challenge/02-control-b/attribution.md) |
| An account that names another in `payerData` is refused, and the sender pays; the named account's quota does not move | [pack 03](evidence/challenge/03-identity/attribution.md) |
| A target, a function, a value or a gas limit outside the sponsor's grant (300,001 gas against its cap of 300,000) is refused, the sender pays, and no quota is used | [pack 04](evidence/challenge/04-isolation/attribution.md) |
| At 30,000 gas the sponsor's own preview says `Approved`, the node says `willPay` runs out of gas, and the chain refuses and charges the sender; the same call at 53,477 gas is sponsored | [pack 05](evidence/challenge/05-gas/attribution.md), and [the case in detail](SUBMISSION_PROOF.md#the-30000-gas-case) |
| An app revert is paid by the sponsor and still uses the quota; a direct `willPay` call costs the caller gas and uses the quota | [pack 06](evidence/challenge/06-accounting/attribution.md) |
| A request above the sponsor's maximum gas price is turned away by the node (error 165) and costs nobody anything | [pack 07](evidence/challenge/07-free-rejection/attribution.md) |
| The same call at the gas limit and max fee `wontpay size` advises (36,866 gas, 2 gwei) is sponsored like the kit's size (53,477 gas, 10 gwei) and reserves 7.25 times less quota (0.000073732 against 0.00053477 PROS) | [pack 08a](evidence/challenge/08a-sizing-advice/attribution.md), [SUBMISSION_PROOF.md](SUBMISSION_PROOF.md#sizing-the-reservation) |
| At the lowest limit at which the node says the call succeeds (34,266 gas) it does succeed; one gas below (34,265) `willPay` approves, the call runs out of gas, the transaction is included with status 0, the sponsor pays and the quota is used (`call-out-of-gas`) | [08b](evidence/challenge/08b-sizing-boundary/attribution.md), [08c](evidence/challenge/08c-sizing-out-of-gas/attribution.md) |
| Below where `willPay` approves (33,956 gas) the request is refused, the sender pays and the quota is unchanged | [08d](evidence/challenge/08d-sizing-refused/attribution.md) |
| Over the span of our packs ChallengeSponsor's vault fell 0.000616589 PROS: our seven sponsor-paid fees are 0.000239828 PROS of it, the rest fell in 4 of 22 windows of 1,000 blocks, where the sponsor's own events show 11 reservations by 10 other senders; the registry logged no event for the sponsor | [monitor-window.json](evidence/challenge/monitor-window.json), and [Watching the pool](SUBMISSION_PROOF.md#watching-the-pool); reproduced by the full run |
| Our reference policy deploys and is configured, and its funds can be locked and withdrawn | transactions listed in [overlay-validation](evidence/overlay-validation/README.md#the-funds-path-on-the-deployment) |

The rehearsal runs used a public sponsor and our own test accounts: [evidence/rehearsal](evidence/rehearsal/).
The challenge runs used the organizers' ChallengeSponsor and its ReferenceApp with three accounts of
ours: [evidence/challenge](evidence/challenge/), tabulated with every transaction in
[SUBMISSION_PROOF.md](SUBMISSION_PROOF.md). Each pack is checked without a key:

```
node dist/cli/main.js verify evidence/challenge/05-gas
```

### Node simulations

What the Pharos node answers about a request, at a block, in a read-only call. Nothing is on chain.

| What | Answered by |
|---|---|
| `check`, `probe`, `preflight` on a deployed sponsor | the node's sponsored simulation, and `willPay` asked directly where that cannot express the request |
| The same on a policy that is **not deployed** | the node, with the policy's code and storage laid over a funded sponsor's address and vault (the *overlay*) |
| The [field order](docs/FIELD-ORDER.md) and [identity](docs/IDENTITY.md) demos, and the [reference policy](contracts/README.md)'s scenarios | the overlay |
| The [contract checks](contracts/README.md#run-the-contract-checks) | one `eth_call` that deploys and exercises the policy |
| `explain --why`: the cause of a refusal or failure, from a hash alone ([docs/EXPLAIN.md](docs/EXPLAIN.md)) | the request rebuilt from the mined transaction and judged at the block before it, compared with the receipt and the balances; it named the declared cause for all eleven transactions of our run ([why.json](evidence/challenge/why.json)), and says "possibly affected" when an earlier transaction of the block touches the same accounts |
| `monitor`: a sponsor and its vault, read without a key ([docs/MONITOR.md](docs/MONITOR.md)) | registry and sponsor getters and storage at one block; the node's own answer to one sponsored `eth_call` at the head (what it admitted, at which block); the vault's fall over a past span by window, with the registry's and the sponsor's own events. It states no distance to the water level, which the chain does not let anyone read |
| A sponsor's **own preview** (`checkPayment`) and quota getter, where it has them | one read-only `eth_call` each, printed next to the node's answer, never in its place |

**How far the overlay can be trusted** was checked once against a real deployment of the reference
policy: runtime code identical, 43 of 43 storage slots equal, and 16 of 16 cases answered alike. The
comparison is between the node's sponsored answer on the overlay and `willPay` called directly on the
deployment, because the node would not run its sponsored path for a vault that small. The overlay
side of that comparison is replayed from a recording; see
[overlay-validation](evidence/overlay-validation/README.md#what-is-asked-live-and-what-is-replayed).
An overlay differs from a deployment in ways no check removes: its address, its balance and its vault
are the borrowed sponsor's or empty ([details](docs/SCENARIOS.md#how-it-works-and-what-the-answer-is-worth)).

### Not covered

- **No sponsored transaction has been paid by our own policy.** A vault must hold the chain's water
  level, which is far beyond faucet amounts.
- EOA payers (an ordinary account that signs as payer). wontpay is about contract sponsors.
- Many requests in flight at once, or several senders racing for one quota. `prove` sends one at a
  time.
- Policies behind a proxy or with an initializer, and setups needing several callers, in the overlay.
- Hardhat artifacts (read from the documented format, never tried).
- Any chain other than Atlantic. wontpay refuses to send elsewhere.

## Limits

- **A refusal is charged to the sender.** Sending to find out costs money.
- **A prediction is not a guarantee.** It holds for one block; state can change before inclusion.
- **At a past block** the node still judges the sponsor's funds as they are now. `check --block` and
  `explain` say so [instead of reporting it as history](docs/SCENARIOS.md#a-past-block).

## Commands

In a clone, after `npm ci`. First:

```
npm run build
```

These need no key and send nothing. The first explains step 2 of the
[faucet-sponsor pack](evidence/rehearsal/faucet-sponsor/attribution.md), a request over the allowance:
it was refused, and the sender paid 0.000031 PROS.

```
node dist/cli/main.js explain 0xdd2aea0a44432a63107145f0564b77591e64a7a71dd486b53ffee969a76055ea
node dist/cli/main.js explain 0x4729761c30193b80c30d20891d739fa78bf557e592e003e329d6feb65baab384 --why   # and why: the cause, from the hash alone
node dist/cli/main.js monitor 0xfa219F1493D5ee63cEbC266327E40F0A299D431B --account a=0xbC90048754D1De57D46b6A74dab2D39E4d68Fe37 --gas 36866 --max-fee "2 gwei" --probe-from a --floor "400 PROS"   # watch a sponsor: settings, what the node admits, the vault, quota (10 requests)
node dist/cli/main.js check scenarios/faucet-sponsor.yaml       # would the node accept this?
node dist/cli/main.js snapshot scenarios/faucet-sponsor.yaml    # starting state of accounts and sponsor
node dist/cli/main.js verify evidence/rehearsal/faucet-sponsor  # re-derive a real run from the chain
```

**Is the gas limit the problem?** A request that does not come out as a clean success is asked again
at a limit that should be enough. If the answer changes, `check` says so under the verdict, and which
limit worked: below the intrinsic cost, too little for the sponsor's `willPay`, too little for the
call, or so high that the sponsor refuses it. The same is returned by `preflight`, and printed
in the `prove` plan. This file shows each case against the live FaucetSponsor:

```
node dist/cli/main.js check scenarios/faucet-gas-limits.yaml
```

**The organizers' ChallengeSponsor, with no key.** Two bundled files run the sponsor's public sandbox
accounts A, B and C and its ReferenceApp: a clean run, a refusal for the account with no budget, the
app revert, the 300,000 / 300,001 gas pair, and a limit of 30,000 gas, where the sponsor's own
`checkPayment` preview says `Approved` and the node says `willPay` runs out of gas (the request would
be refused and the sender pays). `check` reads that preview next to the node's answer, and never lets
it replace the answer. It also finds `remainingBudgetWei(address)` by itself when a file declares no
quota view, and says what a request reserves at its own fee and at the node's gas price.

```
node dist/cli/main.js check scenarios/challenge-sponsor.yaml
node dist/cli/main.js check scenarios/challenge-sponsor-gas.yaml
```

The same sandbox, run on chain with our accounts, is in [evidence/challenge](evidence/challenge/):
see [SUBMISSION_PROOF.md](SUBMISSION_PROOF.md).

An approved call that reverts is called `app-revert`: the sponsor is charged and the quota used anyway.
See [docs/PREFLIGHT.md](docs/PREFLIGHT.md#the-gas-limit).

**What gas limit and max fee should a request carry?** `size` asks the node, at one block, for the
lowest limit at which the sponsored request succeeds, adds a margin and picks the max fee, and prints
what that reserves next to what the starter kit would. It sends nothing, and it prints what it did not
cover. Run on the organizers' sandbox it finds 34,266 for `run(1)` and advises 36,866 gas at 2 gwei:
[docs/SIZING.md](docs/SIZING.md).

```
node dist/cli/main.js size scenarios/challenge-sponsor-size.yaml
node dist/cli/main.js size scenarios/faucet-sponsor-size.yaml
```

**Test a policy before you deploy it.** Give the contract and its setup calls; the node judges it:

```
node dist/cli/main.js check scenarios/reference-policy/rules.yaml
npm run demo:field-order    # a bug a unit test passes and the node does not
npm run demo:identity       # a flawed policy that lets a stranger spend a user's quota
npm run check:contracts     # what a scenario file cannot say about the reference policy
```

See [docs/SCENARIOS.md](docs/SCENARIOS.md#a-policy-that-is-not-deployed).

**Find out what a policy reacts to.** Give one request it approves; `probe` changes one thing at a
time, searches each limit, and can write every line as a scenario for `check` and `prove`:

```
node dist/cli/main.js probe scenarios/probe/identity.yaml     # a flaw, shown on one line
node dist/cli/main.js probe scenarios/faucet-sponsor.yaml --step 1 --out limits.yaml
```

`--out` writes new files and never overwrites. See [docs/PROBE.md](docs/PROBE.md). A scenario can also
describe [a direct call to willPay](docs/SCENARIOS.md#a-direct-call-to-willpay), which spends quota
without sponsoring anything ([example](scenarios/faucet-direct-calls.yaml)).

**Hold a request that would be refused.** An application or agent that signs sponsored requests for
itself can send two that are each approved alone and are refused together: the second is included
behind the first, finds the allowance spent, and its sender pays. `createGuard` judges every request
against the ones it has in flight, assuming the worst order, and holds the one that would not fit. It
holds no key, writes a ledger before each effect and says what it cannot see. It is for the program
that owns the account, not for relayers: [docs/GUARD.md](docs/GUARD.md) says why. A ledger is read with

```
node dist/cli/main.js guard status .wontpay/guard/<sponsor>-688689.json
```

**Send, and keep the evidence.** `prove` publishes on chain what it expects, then sends, with your own
testnet key:

```
node dist/cli/main.js key new          # writes .env, prints only the address: fund it (faucets above)
node dist/cli/main.js prove scenarios/faucet-direct-calls.yaml --key user=WONTPAY_PRIVATE_KEY
```

It shows the plan and the cost and asks for `yes`. If you have already run `reproduce:send` and have
no `.env`, skip `key new`: `prove` reads `.env.reproduce` and says so. Interrupted runs are resumed,
never signed twice. With several accounts of your own, `--pin` makes the addresses written in the file the
only ones, so a swapped key is refused before anything is signed ([docs/PROVE.md](docs/PROVE.md#keys)). See
[docs/PROVE.md](docs/PROVE.md).

`node dist/cli/main.js --help` lists every option. Exit codes: 0 all as expected, 1 an expectation or
verification failed, 2 usage or input, 3 cannot judge, 4 the endpoint failed, 5 refused to send.

## Use it from your own code

The package is **not published to npm**. Build the clone, then install it into your project by path,
here a folder beside the clone:

```
npm ci
npm run build
mkdir ../my-app
cd ../my-app
npm init -y
npm install ../wontpay
```

Save this as `preflight.mjs` there and run `node preflight.mjs`:

```js
import { createRpc, preflight } from 'wontpay';

const answer = await preflight(createRpc(), {
  from: '0x000000000000000000000000000000000000dEaD',
  to: '0x000000000000000000000000000000000000dEaD',
  payer: '0x0873E89858D3B08da1B7Bd63a8846a12FfdB1356', // the sponsor: FaucetSponsor
  gas: 100_000n,
});
console.log(answer.outcome, answer.payer, answer.detail);
// answer.gasFinding: when the gas limit is the cause, what is wrong and a limit that works
```

`wontpay` is the library, with no Node imports; `wontpay/node` adds keys, files and the compiler.
`preflight` answers for one request: [docs/PREFLIGHT.md](docs/PREFLIGHT.md).
[examples/send-sponsored.ts](examples/send-sponsored.ts) sends only what the node predicts the
sponsor will pay for, and says which gas limit to try when the limit is what stopped it.

## Keys

- Only `prove`, `reproduce:send` and the example read a key. Reading and checking need none.
- A key lives in an env file and is named by variable (`--key user=VARIABLE`). It is never given on a
  command line, and never printed.
- **Testnet keys only.** Never put a key that holds real value in these files.
- On Linux and macOS a key file others can read is refused (`chmod 600`). On Windows this cannot be
  checked, and wontpay says so.
- `.env`, `.env.*` and `.wontpay/` are ignored by git. `.wontpay/` holds signed transactions, which
  anyone who has them could broadcast.
- An account marked `DO NOT FUND` must stay unknown to the chain.

## Endpoints

The default is the public endpoint, with nothing to set up. Tested on Pharos Atlantic, 2026-12-08:

| What wontpay needs | `atlantic.dplabs-internal.com` (default) | Alchemy (`pharos-atlantic.g.alchemy.com`) |
|---|---|---|
| `payer` with code overrides in `eth_call`, both fee forms | works | works |
| storage replaced by `state` (undeployed policies) | works | works |
| state at old blocks (tried 2.4 million blocks back) | works | works |
| `eth_getProof` saying whether an account exists | works | works |
| `eth_estimateGas` with `payer` | works | works |
| `eth_getBlockReceipts`, `eth_createAccessList` | works | works |
| `eth_gasPrice`, and the sponsor's read-only getters (`remainingBudgetWei`, `checkPayment`) by `eth_call` | works | not tried |
| `explain`, `check`, `snapshot`, `verify` | works | works |
| `prove` (sending) | works | not tried |

**Rate limits.** The public endpoint allows 500 requests per 5 minutes, and also limits how fast they
come. One `check` or `verify` of a bundled file takes some tens. `npm run reproduce` keeps all it does
inside one window. **Separate commands each pace only themselves**, so many run back to back can pass
the limit together. wontpay then shows what the endpoint said, waits, and gives up after about six
minutes. A send is never repeated.

**One battery on each endpoint.** Seven read-only commands, run with the endpoint in `WONTPAY_RPC_URL`
(exit code and time; "not run" means nobody has run it there yet):

| Command | `atlantic.dplabs-internal.com` (public, 2026-12-10) | Alchemy | ZAN |
|---|---|---|---|
| the endpoint self-test (run by every command below, here on its own) | exit 0, 6 s | exit 0, 2 s | not run |
| `node dist/cli/main.js verify evidence/challenge/02-control-b` | exit 0, 41 s | exit 0, 7 s | not run |
| `node dist/cli/main.js verify evidence/challenge/05-gas` | exit 0, 53 s | exit 0, 8 s | not run |
| `node dist/cli/main.js check scenarios/challenge-sponsor-gas.yaml` | exit 0, 52 s | exit 0, 14 s | not run |
| `node dist/cli/main.js explain 0x8717bcd2dca63ac15398170d3090883af2971146aa8a2780917f5f69aa20ce82 --why` (pack 05, step 1: the cause saved in `evidence/challenge/why.json`) | exit 0, 33 s | exit 0, 7 s | not run |
| `node dist/cli/main.js size scenarios/challenge-sponsor-size.yaml` (the boundaries pack 08 was made from) | exit 0, 47 s | exit 0, 13 s | not run |
| `node dist/cli/main.js monitor 0xfa219F1493D5ee63cEbC266327E40F0A299D431B --floor "400 PROS"` | exit 0, 6 s | exit 0, 2 s | not run |

Times include the endpoint's own pacing and are one run each, so they compare endpoints only roughly. The Alchemy column is one run on 2026-12-10, 7 of 7 as expected; its output, which holds the host only, is [evidence/endpoints](evidence/endpoints/pharos-atlantic.g.alchemy.com-20261210T211604Z.txt).

To use another endpoint, set `WONTPAY_RPC_URL`. Prefer that to `--rpc` for a URL with an API key in
it, which would end up in your shell history. Reports and evidence packs record the host only. Other
endpoints have not been tried: `check` and `prove` test one first and stop, naming what is missing,
rather than answer; `verify` gives no verdict if old state or a recorded fact cannot be read.

## Development

```
npm ci
npm run build
npm run lint
npm test                    # offline: tests replay recorded chain data
npm run test:live           # read only, asks the public endpoint
```

Layout and design: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). Licence: Apache-2.0.
