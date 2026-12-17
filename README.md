<p align="center">
  <img src="docs/assets/banner.svg" alt="wontpay. The tagline reads: willPay? Find out before you do. Below it, the four stages of a sponsored request: request, preview, guard, then send or hold." width="100%">
</p>

# wontpay

**Find out whether the sponsor or the sender pays, before you send.**

**On Pharos, a sponsored transaction that the sponsor refuses is still included, and its sender pays. wontpay asks the node what would happen, tells you who pays, and holds the request that would be refused. A run leaves an evidence pack that anyone can re-check against the chain without a key.** It is a TypeScript library and command line tool for Pharos Atlantic testnet (chain 688689), built for Track 2 (Preflight Guard) of the Build Gasless on Pharos challenge.

[![ci](https://github.com/midasbal/wontpay/actions/workflows/ci.yml/badge.svg)](https://github.com/midasbal/wontpay/actions/workflows/ci.yml)
![Pharos Atlantic testnet](https://img.shields.io/badge/Pharos-Atlantic%20testnet-0b0f14?labelColor=0b0f14&color=ffc531)
![Track 2, Preflight Guard](https://img.shields.io/badge/Track%202-Preflight%20Guard-0b0f14?labelColor=0b0f14&color=ffc531)
![16 evidence packs verified against the chain](https://img.shields.io/badge/evidence%20packs%20verified-16-0b0f14?labelColor=0b0f14&color=3ddc97)
![43 of 43 reproduce items pass](https://img.shields.io/badge/reproduce-43%20of%2043%20pass-0b0f14?labelColor=0b0f14&color=3ddc97)
![CI runs on Node 24.2.0, 24 and 26](https://img.shields.io/badge/node-24.2%2B%20%7C%20CI%2024%20and%2026-0b0f14?labelColor=0b0f14&color=8ab4f8)
![License Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-0b0f14?labelColor=0b0f14&color=8ab4f8)

**Verified on chain:** 16 evidence packs, 10 from runs on the organizers' ChallengeSponsor and 6 from runs on FaucetSponsor. Each pack's plan was published on chain before its transactions were sent, and `verify` re-derives every result from the chain with no key:

```
node dist/cli/main.js verify evidence/rehearsal/faucet-race-guarded
```

**Fastest check of everything:** `npm ci`, then `npm run reproduce -- --quick`: 8 items, 402 requests in 193 s, no key, nothing sent ([how it was measured](#reproduce)).

[The race](#the-race-the-same-two-requests-without-the-guard-and-with-it) · [Other findings](#other-findings) · [Commands](#what-wontpay-gives-you) · [Claims and evidence](#claims-and-the-evidence-for-each) · [Reproduce](#reproduce) · [Build and run](#build-from-source-and-run) · [Limits](#design-decisions-and-limits) · [Challenge facts](#challenge-facts) · [Layout](#repository-layout)

## The problem

A sponsored transaction on Pharos names a sponsor contract. The node asks the sponsor's `willPay` whether it will cover the fee. If it says yes, the sponsor pays from its vault. If it says no, **the transaction is still included, and the sender pays**. The sponsor's allowance for an account is set aside when a request is included, not when it is sent.

So a request can look fine and still cost its sender money:

- The sponsor's own preview says `Approved`, but at a low gas limit `willPay` runs out of gas and the node refuses the request ([below](#the-preview-says-approved-and-the-request-is-refused)).
- Two requests are each approved alone, are sent together, and the second is included behind the first, finds the allowance spent, and is refused ([the race](#the-race-the-same-two-requests-without-the-guard-and-with-it)).
- The receipt's `payer` field names the sponsor even when the sender paid, so the receipt cannot tell you who paid ([below](#the-receipts-payer-field-names-the-sponsor-when-the-sender-paid)).

wontpay asks the node the question before the money moves, puts the sponsor's own answer next to the node's and never in its place, and checks what happened afterwards from balances and the vault, not from the receipt's `payer` field.

```mermaid
flowchart TD
  A["Your app or agent builds a request"] --> B["wontpay asks the node: who would pay?"]
  B -->|"the sponsor pays"| C{"Does it fit with the requests already in flight?"}
  B -->|"refused, the sender would pay"| X["Do not send"]
  C -->|"yes"| D["Sign and send"]
  C -->|"no"| H["Hold: nothing is signed or sent"]
  D --> E["On chain, the sponsor's willPay decides"]
  E -->|"approved"| F["Included, the sponsor pays, quota is used"]
  E -->|"refused"| G["Included, the sender pays"]
  F --> V["explain and verify: who paid, from the chain"]
  G --> V
```

*Where wontpay sits in the life of a sponsored request: it answers before sending (the preview and the guard) and after (explain and verify).*

## The race: the same two requests, without the guard and with it

FaucetSponsor gives an account 0.01 PROS of allowance a day and sets aside gas limit times max fee for each request it sponsors. The request here, a sponsored transaction from our rehearsal account to itself at 6,000,000 gas and 1 gwei, sets aside 0.006 PROS. One fits. Two do not. A preview of the second request, asked alone, says it is approved.

We sent the same two requests twice, on two different days, each time with the whole allowance available:

```mermaid
sequenceDiagram
  autonumber
  participant A as Your app
  participant G as wontpay guard
  participant N as Pharos node
  participant S as FaucetSponsor
  alt Without the guard, 2026-12-10
    A->>N: Step 1: 6,000,000 gas at 1 gwei. The preview says approved
    A->>N: Step 2: the same request, sent before step 1 is included. The preview says approved
    N->>S: Block 34352951: willPay for step 1
    S-->>N: Approved. The allowance falls from 0.01 to 0.004 PROS
    N->>S: Block 34352956: willPay for step 2
    S-->>N: Refused. 0.004 is left and 0.006 is needed
    Note over A,S: Step 2 is included and refused. Its sender pays 0.000034872 PROS
  else With the guard, 2026-12-11
    A->>G: Step 1
    G->>N: The preview says approved. Send step 1
    A->>G: Step 2, the same request
    Note over G: Block 34395946: allowance 0.01, step 1 may reserve 0.006, leaves 0.004
    G->>G: Step 2 needs 0.006, so it is held
    G-->>A: Hold. Nothing is signed or sent for step 2
    N->>S: Block 34395968: step 1 is included, the sponsor pays
    Note over A,S: Step 2 never existed on chain. The sender paid nothing for it
  end
```

*The same two requests without the guard (steps 1 to 6) and with it (steps 7 to 12). The blocks and amounts are from the two packs below.*

| | Without the guard | With the guard |
|---|---|---|
| Pack | [`faucet-race-unguarded`](evidence/rehearsal/faucet-race-unguarded/attribution.md), run 2026-12-10 | [`faucet-race-guarded`](evidence/rehearsal/faucet-race-guarded/attribution.md), run 2026-12-11 |
| Plan published on chain | [0xcfe0…0507](https://atlantic.pharosscan.xyz/tx/0xcfe035b1b7d98cc8aa52e3ebacf3b7baad966367c46151a09c4dc2a045f70507), block 34352943 | [0x0f73…7c64](https://atlantic.pharosscan.xyz/tx/0x0f73cc8d4833f9ebcc715ead56f46bbb183f7ad7ea2c198dbc7c394cf3f17c64), block 34395944 |
| Step 1 | [0xbf39…dda1](https://atlantic.pharosscan.xyz/tx/0xbf39fc4bce5190862a751470688c80ce9781283b76771e624831c5778a46dda1), block 34352951: **sponsored**, the sender paid nothing, the allowance fell by 0.006 PROS | [0x83a8…39b3](https://atlantic.pharosscan.xyz/tx/0x83a8f16b956fbdcba99f7168a80565bdbebace60d39eee57732510dc948a39b3), block 34395968: **sponsored**, the sender paid nothing, the allowance fell by 0.006 PROS |
| Step 2, the same request | [0xae8b…c6ec](https://atlantic.pharosscan.xyz/tx/0xae8b696d57340eb4564f64ec1b6182ce1f86fc49a5b884294351607cd496c6ec), block 34352956: **refused, the sender paid 0.000034872 PROS** | **held by the guard** at block 34395946: nothing signed or sent, no transaction exists |
| Paid by the sender in the run | 0.000057152 PROS (the plan's transaction, 0.00002228, and the refused request) | 0.00002228 PROS (the plan's transaction only) |

**Why the guard held it.** At block 34395946 the allowance read 0.01 PROS. The second request needs 0.006 PROS, and asked alone the node approves it. But the first request had been sent and was not yet included (it was included at block 34395968), and the guard counts a request in flight as reserving its full bound (gas limit times max fee), which is 0.006 PROS for step 1. That leaves 0.004 PROS, below the 0.006 PROS the second request needs, so the guard held it. The hold came from the guard's ledger of what is in flight, not from the allowance read, which alone would have let the request through. `verify` reads the allowance, the receipts and the nonces at those blocks again from the chain and decides again; the decision is in [`guard.json`](evidence/rehearsal/faucet-race-guarded/guard.json).

<p align="center">
  <img src="docs/assets/verify-guarded.svg" alt="A terminal recording of the command node dist/cli/main.js verify evidence/rehearsal/faucet-race-guarded. After about 20 seconds of reads from the public endpoint it prints VERIFIED, a table with step 1 sponsored and step 2 held by the guard, nothing sent, and the section Held by the guard: at block 34395946 the allowance read was 0.01 PROS, which covers the request alone, but step 1, not yet included, may reserve up to 0.006 PROS, which leaves 0.004 PROS." width="100%">
</p>

*A real run of `verify` against the public endpoint, no key. The 17 seconds the command spends waiting for the node are shortened to 8 in the recording. The terminal is 168 columns wide because the table is, so the main lines follow as text. The cast and the script that made it are in [docs/assets](docs/assets/README.md).*

```
$ node dist/cli/main.js verify evidence/rehearsal/faucet-race-guarded
VERIFIED: the pack matches the chain, and every step went as committed beforehand.
FaucetSponsor race, two requests in flight, with the guard, run 2026-12-11T08-18-07-103Z-0bd1, sponsor 0x0873E89858D3B08da1B7Bd63a8846a12FfdB1356

#  step                                 committed                                                                   on chain
1  first request                        success, sponsor pays                                                       success, sponsor pays            as predicted
2  the same request, held by the guard  held by the guard, nothing sent (the chain would say refused, sender pays)  held by the guard, nothing sent  as predicted

Held by the guard
  - Step 2: The hold came from the ledger: at block 34395946 the allowance read was 0.01 PROS, which covers this request alone (it needs 0.006 PROS), but step 1, not yet included at that block, may reserve up to 0.006 PROS, which leaves 0.004 PROS.
```

**What this shows.** The request the node approves alone, sent behind one in flight, was refused on chain and cost its sender 0.000034872 PROS. Given the same two requests, the guard said so before sending, and spent nothing on the second.

**What it does not show.** It is one pair of runs on two days, with a gas limit chosen so that the two collide (`wontpay size` advises far less for this request). Blocks on Pharos Atlantic come less than a second apart (0.81 s over 200 headers on 2026-12-10), so a request is in flight for about one block: the race the guard prevents is a burst of sends, not requests spaced seconds apart ([timing and what it means for an app](docs/GUARD.md#timing-the-window-is-about-one-block)). The guard cannot see requests of other senders. The full table with every cost is in [SUBMISSION_PROOF.md](SUBMISSION_PROOF.md#the-race-the-same-two-requests-without-the-guard-and-with-it); the guard itself is described in [docs/GUARD.md](docs/GUARD.md).

## Other findings

All on the organizers' ChallengeSponsor with our accounts A, B and C. Every transaction is in [SUBMISSION_PROOF.md](SUBMISSION_PROOF.md) with the command that re-checks it.

### The preview says Approved, and the request is refused

The same call, `run(1)` by A, at two gas limits ([pack 05](evidence/challenge/05-gas/attribution.md)):

| | 30,000 gas | 53,477 gas (the starter kit's size) |
|---|---|---|
| The sponsor's own preview, before sending | Approved, reserving 0.0003 PROS | Approved, reserving 0.00053477 PROS |
| The node, before sending | refused, the sender pays | success, the sponsor pays |
| On chain | [0x8717…ce82](https://atlantic.pharosscan.xyz/tx/0x8717bcd2dca63ac15398170d3090883af2971146aa8a2780917f5f69aa20ce82): status 0, all 30,000 gas used, **the sender paid 0.00003 PROS**, A's quota unchanged | [0x2ac7…3f99](https://atlantic.pharosscan.xyz/tx/0x2ac7960e1aa3b775008e074a90d06348e751c979daccd4b2f4a6ed82c5ba3f99): status 1, gas used 34,266, **the sponsor paid**, A's quota fell by 0.00053477 PROS |

The preview is a `view` call and cannot know that `willPay` runs out of gas at 30,000. wontpay printed this before sending anything: "The sponsor's own preview says Approved, reserving 0.0003 PROS, but on the node willPay runs out of gas at this limit: the request would be refused and the sender pays." ([the saved check](evidence/challenge/05-gas/check-05-gas.txt), [the case in detail](SUBMISSION_PROOF.md#the-30000-gas-case)). Re-check: `node dist/cli/main.js check scenarios/challenge-sponsor-gas.yaml`.

### Gas limit zones for one call

<p align="center">
  <img src="docs/assets/gas-zones.svg" alt="A bar chart of gas limits from 20,000 to 56,000 for run(1) on ChallengeSponsor. Below 21,510 the transaction is not valid. From 21,510 to 33,956 willPay runs out of gas and the request is refused, the sender pays. From 33,957 to 34,265 willPay approves and the call runs out of gas, so the sponsor pays and the whole reservation is used. From 34,266 up the call succeeds and the sponsor pays. Marked rows: 30,000 refused, 33,956 refused, 34,265 out of gas, 34,266 success, 36,866 what wontpay size advises, 53,477 the starter kit's size." width="100%">
</p>

Each marked limit is a transaction: 30,000 is [0x8717…ce82](https://atlantic.pharosscan.xyz/tx/0x8717bcd2dca63ac15398170d3090883af2971146aa8a2780917f5f69aa20ce82); 33,956 is [0x4729…b384](https://atlantic.pharosscan.xyz/tx/0x4729761c30193b80c30d20891d739fa78bf557e592e003e329d6feb65baab384); 34,265 is [0x0ee4…9e8a](https://atlantic.pharosscan.xyz/tx/0x0ee46b6fd7f3316c5bcc6124797bff8adf559a60d9c8a2d62aff17bbdc1a9e8a); 34,266 is [0x9c3a…ea49](https://atlantic.pharosscan.xyz/tx/0x9c3a2ca2ae3095527130e2c004d6660be610d63372101f9252bad980f35dea49); 36,866 is [0x0c62…09b9](https://atlantic.pharosscan.xyz/tx/0x0c6216241547c0bbff15f5ff882a7635d23ff864b859ee75190a6d544c2109b9); 53,477 is [0x2ac7…3f99](https://atlantic.pharosscan.xyz/tx/0x2ac7960e1aa3b775008e074a90d06348e751c979daccd4b2f4a6ed82c5ba3f99). The boundaries (33,957 and 34,266) are what the node answered before anything was sent, and the packs show the rows on either side of them ([sizing the reservation](SUBMISSION_PROOF.md#sizing-the-reservation)). The 309 gas between them is the expensive zone: `willPay` approves, the call fails, and the sponsor pays for a call that did nothing.

### Sizing: 7.25 times less quota for the same call

The same call by the same account, sponsored both times, with the same gas used (34,266) and the same cost to the vault (0.000034266 PROS):

| | Gas limit | Max fee | Reserved from A's quota | Transaction |
|---|---|---|---|---|
| The starter kit's size | 53,477 | 10 gwei | 0.00053477 PROS | [0x2ac7…3f99](https://atlantic.pharosscan.xyz/tx/0x2ac7960e1aa3b775008e074a90d06348e751c979daccd4b2f4a6ed82c5ba3f99) |
| What `wontpay size` advises | 36,866 | 2 gwei | 0.000073732 PROS | [0x0c62…09b9](https://atlantic.pharosscan.xyz/tx/0x0c6216241547c0bbff15f5ff882a7635d23ff864b859ee75190a6d544c2109b9) |

53,477 x 10 gwei divided by 36,866 x 2 gwei is 7.25. The factor is 1.45 for the gas limit and 5 for the max fee; the price charged was 1 gwei in both. The boundary was measured for this one call at one block, so run `size` for your own request ([docs/SIZING.md](docs/SIZING.md)).

### The receipt's payer field names the sponsor when the sender paid

On all 14 receipts of sponsored-type transactions in the ten challenge packs, including the 7 refused steps where the sender paid, `payer` is the sponsor. Example: [0x8717…ce82](https://atlantic.pharosscan.xyz/tx/0x8717bcd2dca63ac15398170d3090883af2971146aa8a2780917f5f69aa20ce82) has `payer` = ChallengeSponsor while A's balance fell by 0.00003 PROS. The two race packs show the same on the refused second request. wontpay decides who paid from the sender's balance and the vault, and records which it used (`decidedBy`) ([fee attribution](SUBMISSION_PROOF.md#fee-attribution)).

### The reservation is never returned

B's control, [0x05f0…529c](https://atlantic.pharosscan.xyz/tx/0x05f02b1c154be03e7c59815c2dc332bc3d21e24153dcb1370077ee4cb141529c), used 34,266 gas at a price of 1 gwei, so the vault paid 0.000034266 PROS. B's quota fell by 0.00053477 PROS, the whole reservation (53,477 gas x 10 gwei), which is 15.6 times what the sponsor paid. Pack 06 shows the same for the app revert ([0x4942…8f55](https://atlantic.pharosscan.xyz/tx/0x4942e1d9270fc267d7e4e51cbbd5bbda806e1a70c0f403afb792442d487e8f55)): 0.000034233 PROS paid, 0.0015 PROS of quota used. A request sized larger than it needs spends quota it does not use.

## What wontpay gives you

| Command | The question it answers | A real example | Doc |
|---|---|---|---|
| `check <file>` | Would the node accept each request in this file, and who would pay? | `check scenarios/challenge-sponsor-gas.yaml`: at 30,000 gas the preview says Approved and the node says `willPay` runs out of gas | [SCENARIOS](docs/SCENARIOS.md), [PREFLIGHT](docs/PREFLIGHT.md) |
| `explain <hash> --why` | What happened to this transaction, who paid, and why? | `explain` of [0x4729…b384](https://atlantic.pharosscan.xyz/tx/0x4729761c30193b80c30d20891d739fa78bf557e592e003e329d6feb65baab384) names `willPay` out of gas at 33,956 and who paid; it named the declared cause for all eleven transactions of our run | [EXPLAIN](docs/EXPLAIN.md) |
| `size <file>` | What gas limit and max fee should this request carry? | `size scenarios/challenge-sponsor-size.yaml`: the call succeeds from 34,266 gas; it advises 36,866 gas at 2 gwei | [SIZING](docs/SIZING.md) |
| `monitor <sponsor>` | Does my sponsor still admit my request, and how much vault and quota is left? | 10 requests, no key, an exit code per kind of finding | [MONITOR](docs/MONITOR.md) |
| `createGuard`, `guard status <ledger>` | Would this request be refused behind the ones I have in flight? | the second request of [the race](#the-race-the-same-two-requests-without-the-guard-and-with-it) | [GUARD](docs/GUARD.md) |
| `probe <file>` | What does this policy react to? | `probe scenarios/probe/identity.yaml` shows an identity flaw on one line | [PROBE](docs/PROBE.md) |
| `prove <file>`, `verify <pack>` | Send with the plan published on chain first, then re-derive every result from the chain | `verify evidence/challenge/05-gas` | [PROVE](docs/PROVE.md) |
| `npm run reproduce` | Does every claim in this repository still hold on the chain today? | 43 items, no key | [Reproduce](#reproduce) |
| `preflight(rpc, request)` | The same question for one request, from your own code | [examples/send-sponsored.ts](examples/send-sponsored.ts) | [PREFLIGHT](docs/PREFLIGHT.md) |

`node dist/cli/main.js --help` lists every option. Exit codes: 0 all as expected, 1 an expectation or verification failed, 2 usage or input, 3 cannot judge, 4 the endpoint failed, 5 refused to send.

## Claims and the evidence for each

Each row names the pack, the transaction, and the command that re-checks it without a key. A pack is checked with `node dist/cli/main.js verify <pack>`; every transaction link is `https://atlantic.pharosscan.xyz/tx/<hash>`.

| Claim | Pack | Transaction | Re-check |
|---|---|---|---|
| Two requests, each approved alone: the second is refused and its sender pays 0.000034872 PROS | [faucet-race-unguarded](evidence/rehearsal/faucet-race-unguarded/attribution.md) | [0xae8b…c6ec](https://atlantic.pharosscan.xyz/tx/0xae8b696d57340eb4564f64ec1b6182ce1f86fc49a5b884294351607cd496c6ec) | `verify evidence/rehearsal/faucet-race-unguarded` |
| The guard holds the second request while the first is in flight; nothing is signed or sent | [faucet-race-guarded](evidence/rehearsal/faucet-race-guarded/attribution.md) | none for step 2; step 1 is [0x83a8…39b3](https://atlantic.pharosscan.xyz/tx/0x83a8f16b956fbdcba99f7168a80565bdbebace60d39eee57732510dc948a39b3) | `verify evidence/rehearsal/faucet-race-guarded` |
| The sponsor's own preview says Approved at 30,000 gas; the node says `willPay` runs out of gas; the chain refuses and charges the sender | [05-gas](evidence/challenge/05-gas/attribution.md) | [0x8717…ce82](https://atlantic.pharosscan.xyz/tx/0x8717bcd2dca63ac15398170d3090883af2971146aa8a2780917f5f69aa20ce82) | `check scenarios/challenge-sponsor-gas.yaml` |
| The same call at 53,477 gas is sponsored | [05-gas](evidence/challenge/05-gas/attribution.md) | [0x2ac7…3f99](https://atlantic.pharosscan.xyz/tx/0x2ac7960e1aa3b775008e074a90d06348e751c979daccd4b2f4a6ed82c5ba3f99) | `verify evidence/challenge/05-gas` |
| B, who has a quota, is served: the sponsor pays, B's balance does not move | [02-control-b](evidence/challenge/02-control-b/attribution.md) | [0x05f0…529c](https://atlantic.pharosscan.xyz/tx/0x05f02b1c154be03e7c59815c2dc332bc3d21e24153dcb1370077ee4cb141529c) | `verify evidence/challenge/02-control-b` |
| An account that names another in `payerData` is refused, and the sender pays; the named account's quota does not move | [03-identity](evidence/challenge/03-identity/attribution.md) | [0xbd1c…f131](https://atlantic.pharosscan.xyz/tx/0xbd1cef113bf61af31306deb36e3fe0680a161535d507397a6bbce29b82def131) | `verify evidence/challenge/03-identity` |
| A target, a function, a value or a gas limit outside the grant (300,001 gas against a cap of 300,000) is refused, the sender pays, no quota is used | [04-isolation](evidence/challenge/04-isolation/attribution.md) | [0xaf50…04d9](https://atlantic.pharosscan.xyz/tx/0xaf5041ee7e8a9c9ed51d06c7732a57feeaec8586bcd16b59eb18103aa29e04d9), [0x0b42…98db](https://atlantic.pharosscan.xyz/tx/0x0b424635f03ec6341a6ae356f3a25b2fad237295d1c3bdb75eafda24c4c998db), [0x5f36…3645](https://atlantic.pharosscan.xyz/tx/0x5f36a6058fe65fdfe7eeab66de8a2a28b96a581d7a5220708aa4bd9083243645), [0x405a…a724](https://atlantic.pharosscan.xyz/tx/0x405a54900a0b13e731903b5450678309b32434cf0fcc96a2c1d425577c92a724) | `verify evidence/challenge/04-isolation` |
| An app revert is paid by the sponsor and still uses the quota; a direct `willPay` call costs the caller gas and uses the quota | [06-accounting](evidence/challenge/06-accounting/attribution.md) | [0x4942…8f55](https://atlantic.pharosscan.xyz/tx/0x4942e1d9270fc267d7e4e51cbbd5bbda806e1a70c0f403afb792442d487e8f55), [0x5d25…3b3b](https://atlantic.pharosscan.xyz/tx/0x5d25772d38a6ee48fc81ea5672fe65d482bfd0676aaeab038a0149efdc4d3b3b) | `verify evidence/challenge/06-accounting` |
| A request above the sponsor's maximum gas price is turned away by the node (error 165) and costs nobody anything | [07-free-rejection](evidence/challenge/07-free-rejection/attribution.md) | [0x9a28…74e0](https://atlantic.pharosscan.xyz/tx/0x9a28bf1d2919a163384be036f6dd32db44c5798a2e6aab880c894071d8af74e0) (never included) | `verify evidence/challenge/07-free-rejection` |
| The advised size (36,866 gas, 2 gwei) is sponsored and reserves 7.25 times less quota than the kit's | [08a](evidence/challenge/08a-sizing-advice/attribution.md) | [0x0c62…09b9](https://atlantic.pharosscan.xyz/tx/0x0c6216241547c0bbff15f5ff882a7635d23ff864b859ee75190a6d544c2109b9) | `verify evidence/challenge/08a-sizing-advice` |
| At 34,266 gas the call succeeds; at 34,265 `willPay` approves, the call runs out of gas, the sponsor pays and the quota is used | [08b](evidence/challenge/08b-sizing-boundary/attribution.md), [08c](evidence/challenge/08c-sizing-out-of-gas/attribution.md) | [0x9c3a…ea49](https://atlantic.pharosscan.xyz/tx/0x9c3a2ca2ae3095527130e2c004d6660be610d63372101f9252bad980f35dea49), [0x0ee4…9e8a](https://atlantic.pharosscan.xyz/tx/0x0ee46b6fd7f3316c5bcc6124797bff8adf559a60d9c8a2d62aff17bbdc1a9e8a) | `verify evidence/challenge/08c-sizing-out-of-gas` |
| Below where `willPay` approves (33,956 gas) the request is refused, the sender pays, the quota is unchanged | [08d](evidence/challenge/08d-sizing-refused/attribution.md) | [0x4729…b384](https://atlantic.pharosscan.xyz/tx/0x4729761c30193b80c30d20891d739fa78bf557e592e003e329d6feb65baab384) | `verify evidence/challenge/08d-sizing-refused` |
| The receipt's `payer` names the sponsor on all 14 sponsored-type receipts, including the 7 refused ones | [fee attribution](SUBMISSION_PROOF.md#fee-attribution) | [0x8717…ce82](https://atlantic.pharosscan.xyz/tx/0x8717bcd2dca63ac15398170d3090883af2971146aa8a2780917f5f69aa20ce82) among them | `verify evidence/challenge/05-gas` |
| `explain --why` names the declared cause for all eleven transactions of our run, from the hash alone | [why.json](evidence/challenge/why.json) | all eleven | `node scripts/why.ts --check` (against the saved recordings) |
| Over the span of our packs the vault fell 0.000616589 PROS: our seven sponsor-paid fees are 0.000239828 PROS of it, and the rest fell in windows where the sponsor's own events show 11 reservations by 10 other senders | [monitor-window.json](evidence/challenge/monitor-window.json) | none | `node scripts/monitor-window.ts --check` (against the saved recording and the packs) |
| An approved request on FaucetSponsor is paid by the sponsor; a refused one is paid by its sender; a sender the chain does not know is rejected and nobody pays | [faucet-sponsor](evidence/rehearsal/faucet-sponsor/attribution.md) | steps 1 to 4 | `verify evidence/rehearsal/faucet-sponsor` |

## Reproduce

In a clone of this repository, with Node 24.2 or later ([setup](#build-from-source-and-run)). **No key, no funds, nothing is sent**, in either run.

```
npm ci
npm run reproduce -- --quick
```

The quick run checks the two [race packs](evidence/rehearsal/), two other rehearsal packs, packs 02 and 05 of the [challenge evidence](evidence/challenge/) and the demos against the chain: 8 items, 402 requests in 193 s, about 3 minutes, without a pause (our measurement, 2026-12-11, Node v26.14.0, no request logger).

```
npm run reproduce
```

The full run verifies every evidence pack, runs both demos, checks the bundled scenarios and the contract checks, and asks the node again for three things we saved: the boundaries of [`scenarios/challenge-sponsor-size.yaml`](scenarios/challenge-sponsor-size.yaml), the vault's fall over the span of our packs ([`monitor-window.json`](evidence/challenge/monitor-window.json)) and the cause `explain --why` names for five of our eleven transactions (one of each kind). A moved number fails with the block and what the node says now. It ends with one table of what passed and what each item shows. The exit code is non-zero if anything did not hold. One row reads `PASS (fails as designed)`: a deliberately flawed policy has to fail there.

The full run is 43 items, 1,834 requests in 1,223 s, about 20 minutes, of which about 9 are the four pauses it takes to stay inside the endpoint's limit (our measurement, 2026-12-11, Node v26.14.0, no request logger). The public endpoint allows 500 requests per 5 minutes, and if a run reaches that it says so, waits a couple of minutes and goes on.

The headline numbers in this README (the pack count, the item counts, the race costs and blocks, 7.25, the gas-zone boundaries) are checked against the packs and the code by `test/unit/readme-facts.test.ts`, so the file cannot drift from the evidence unnoticed.

### Endpoints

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

**Rate limits.** The public endpoint allows 500 requests per 5 minutes, and also limits how fast they come. One `check` or `verify` of a bundled file takes some tens. `npm run reproduce` keeps all it does inside one window. **Separate commands each pace only themselves**, so many run back to back can pass the limit together. wontpay then shows what the endpoint said, waits, and gives up after about six minutes. A send is never repeated.

**One battery on each endpoint.** Seven read-only commands, run with the endpoint in `WONTPAY_RPC_URL` (exit code and time; "not run" means nobody has run it there yet):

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

To use another endpoint, set `WONTPAY_RPC_URL`. Prefer that to `--rpc` for a URL with an API key in it, which would end up in your shell history. Reports and evidence packs record the host only. Other endpoints have not been tried: `check` and `prove` test one first and stop, naming what is missing, rather than answer; `verify` gives no verdict if old state or a recorded fact cannot be read.

## Build from source and run

**Node 24.2 or later**, with the `npm` that comes with it. Nothing else.

| System | How it is covered |
|---|---|
| Linux | developed and run by hand; CI on Node 24.2.0, 24 and 26 |
| macOS | CI only (Node 24), not tried by a person |
| Windows | CI only (Node 24 and 26), not tried by a person. [Key file permissions cannot be checked there](docs/PROVE.md#keys) |

On macOS and Windows, use the installer from [nodejs.org](https://nodejs.org/en/download). On Linux x64, this puts Node 24 in your home folder without root, and checks the download:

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

**Node 26 on a minimal Linux:** its official binary needs `libatomic.so.1`, which the Ubuntu 24.04 server we reviewed on did not have (`node -v` then says so). On Ubuntu or Debian, install it with `sudo apt-get install libatomic1`, or use Node 24, which does not need it.

```
npm ci
npm run build
npm run lint
npm test                    # offline: tests replay recorded chain data
npm run test:live           # read only, asks the public endpoint
```

The package is **not published to npm**. Everything is run from a clone, and the library is installed by path (below). Things to try first, all keyless:

```
node dist/cli/main.js explain 0xdd2aea0a44432a63107145f0564b77591e64a7a71dd486b53ffee969a76055ea
node dist/cli/main.js explain 0x4729761c30193b80c30d20891d739fa78bf557e592e003e329d6feb65baab384 --why
node dist/cli/main.js check scenarios/challenge-sponsor-gas.yaml
node dist/cli/main.js size scenarios/challenge-sponsor-size.yaml
node dist/cli/main.js verify evidence/rehearsal/faucet-race-unguarded
node dist/cli/main.js monitor 0xfa219F1493D5ee63cEbC266327E40F0A299D431B --account a=0xbC90048754D1De57D46b6A74dab2D39E4d68Fe37 --gas 36866 --max-fee "2 gwei" --probe-from a --floor "400 PROS"
```

The first explains step 2 of the [faucet-sponsor pack](evidence/rehearsal/faucet-sponsor/attribution.md), a request over the allowance: it was refused, and the sender paid 0.000031 PROS. More commands and options: [docs/SCENARIOS.md](docs/SCENARIOS.md), [docs/PROBE.md](docs/PROBE.md), [docs/PROVE.md](docs/PROVE.md).

### Use it from your own code

Build the clone, then install it into your project by path, here a folder beside the clone:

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

`wontpay` is the library, with no Node imports; `wontpay/node` adds keys, files and the compiler. `preflight` answers for one request: [docs/PREFLIGHT.md](docs/PREFLIGHT.md). [examples/send-sponsored.ts](examples/send-sponsored.ts) sends only what the node predicts the sponsor will pay for, and says which gas limit to try when the limit is what stopped it. The guard, `createGuard`, judges every request against the ones in flight and holds the one that would not fit; it holds no key, writes a ledger before each effect and says what it cannot see: [docs/GUARD.md](docs/GUARD.md).

### Send your own proofs

```
npm run reproduce:send
```

With a testnet account of your own. The first run makes the key, prints **your** address and the faucets, and stops. Fund it and run the command again: it shows the likely cost and the most it could cost, asks once for `yes`, sends 11 transactions, and verifies the evidence it made. It also makes a second key for an account that must **never** be funded; that address is printed with `DO NOT FUND`.

| Faucet | |
|---|---|
| https://port.pharos.xyz/faucet/ | official |
| https://faucets.chain.link/pharos-atlantic-testnet | |
| https://zan.top/faucet/pharos | gave us 0.01 PROS |

One of our accounts paid 0.00024 PROS for all three proofs, and the command shows the most it could cost before asking. Its spend cap, 0.001 PROS by default, is a [guard, not a guarantee](docs/PROVE.md#the-spend-cap). One account can run all three proofs once a day (a public sponsor's daily allowance limits it). Details: [docs/PROVE.md](docs/PROVE.md#the-bundled-proofs-in-one-command). To send a scenario of your own: `node dist/cli/main.js key new`, then `node dist/cli/main.js prove <file> --key user=WONTPAY_PRIVATE_KEY`; it shows the plan and the cost and asks for `yes`, and interrupted runs are resumed, never signed twice.

### Keys

- Only `prove`, `reproduce:send` and the example read a key. Reading and checking need none.
- A key lives in an env file and is named by variable (`--key user=VARIABLE`). It is never given on a command line, and never printed.
- **Testnet keys only.** Never put a key that holds real value in these files.
- On Linux and macOS a key file others can read is refused (`chmod 600`). On Windows this cannot be checked, and wontpay says so.
- `.env`, `.env.*` and `.wontpay/` are ignored by git. `.wontpay/` holds signed transactions, which anyone who has them could broadcast.
- An account marked `DO NOT FUND` must stay unknown to the chain.

## Design decisions and limits

### What is proven how

Three kinds of statement, which wontpay keeps apart.

- **Chain facts.** Read from receipts, balances and quotas on Atlantic. `verify` derives them again from the chain, without a key, and fails if a pack says anything else. These are the packs in [evidence/](evidence/), tabulated in [SUBMISSION_PROOF.md](SUBMISSION_PROOF.md).
- **Node simulations.** What the Pharos node answers about a request, at a block, in a read-only call. Nothing is on chain. `check`, `probe`, `preflight` and `size` use the node's sponsored simulation, and `willPay` asked directly where that cannot express the request. The same questions about a policy that is **not deployed** are put to the node with the policy's code and storage laid over a funded sponsor's address and vault (the overlay). A sponsor's own preview (`checkPayment`) is printed next to the node's answer, never in its place.
- **Recordings.** The offline tests replay recorded chain answers, labelled as such. The constructed chain used for the guard's crash and error tests is labelled constructed.

**How far the overlay can be trusted** was checked once against a real deployment of the reference policy: runtime code identical, 43 of 43 storage slots equal, and 16 of 16 cases answered alike ([overlay-validation](evidence/overlay-validation/README.md)). An overlay differs from a deployment in ways no check removes: its address, its balance and its vault are the borrowed sponsor's or empty ([details](docs/SCENARIOS.md#how-it-works-and-what-the-answer-is-worth)).

### Limits

- **A refusal is charged to the sender.** Sending to find out costs money.
- **A prediction is not a guarantee.** It holds for one block; state can change before inclusion. At a past block the node still judges the sponsor's funds as they are now; `check --block` and `explain` say so [instead of reporting it as history](docs/SCENARIOS.md#a-past-block).
- **A pack shows that its plan existed before its transactions, not that no other run was made.**
- **The guard sees only what it was given.** It cannot see other senders' requests, and with blocks under a second apart its window is about one block. The race packs are one pair of runs, with a gas limit chosen to collide.
- **Sizing is for one call.** The boundary was measured for `run(1)` on ChallengeSponsor at one block, with a spread of 0 gas over two conditions; another call or another state can have another boundary.
- **The 30,000-gas explanation rests on the sponsor's source.** The packs show that `willPay` did not approve at 30,000 gas; that its storage write and event are what it cannot afford in the 8,490 gas left is inferred, not measured.
- **No sponsored transaction has been paid by our own policy.** A vault must hold the chain's water level, which is far beyond faucet amounts.
- **Not covered:** EOA payers (wontpay is about contract sponsors); several senders racing for one quota; policies behind a proxy or with an initializer, and setups needing several callers, in the overlay; Hardhat artifacts (read from the documented format, never tried); any chain other than Atlantic (wontpay refuses to send elsewhere).
- **The two race packs name a path on the machine they were run from.** They were run from a folder outside this repository, so their `plan.json`, snapshots and attribution write the scenario path of that folder. That text is part of what the plan hash commits to, so it was not edited; the same scenario files are in [`scenarios/race/`](scenarios/race/).

### Left out on purpose

- **No second sponsored simulation behind `check`'s gas suggestion.** The limit `check` suggests when a request fails for gas is confirmed with the node's simulation of the call; for a sponsor judged by the direct `willPay` answer the confirmation is that call, not a second sponsored simulation. For a limit confirmed by sponsored simulations, use `wontpay size`.
- **No account-history command.** Each run is an evidence pack that `verify` re-derives from the chain, SUBMISSION_PROOF.md is regenerated from the packs and checked, and the sponsor's vault is read by `monitor --window`. A range scan would repeat those and still could not see other senders' refused transactions, which leave no log.
- **There is no drop-in adapter for the starter kit's guard template:** the differences that matter are documented ([SIZING.md](docs/SIZING.md), [FIELD-ORDER.md](docs/FIELD-ORDER.md), [GUARD.md](docs/GUARD.md)), [`examples/send-sponsored.ts`](examples/send-sponsored.ts) shows the preflight, send and explain flow, and a wrapper around an ethers wallet could not be tested here because the repository depends on viem only.

## Challenge facts

- **Challenge:** Build Gasless on Pharos, Track 2, Preflight Guard. Network: Pharos Atlantic testnet, chain 688689. Units: the chain's native token is called PROS by the organizers; PHRS was its former name and is the same 18-decimal unit. wontpay prints PROS; amounts, `--max-spend` and scenario files accept either name, and evidence packs written under the old name still verify unchanged.
- **First commit:** `3479f79`, 2026-12-08 08:41:19 +0100,.
- **Libraries behind the claims** (exact versions, from `package.json` and the lockfile): [viem](https://viem.sh) 2.58.10, [yaml](https://eemeli.org/yaml/) 2.9.1, [solc](https://docs.soliditylang.org) 0.8.39 (the only three dependencies). Development only: TypeScript 7.0.2, Biome 2.6.10, `@types/node` 24.19.4.
- **Keys in this repository: none.** No `.env` file is committed (`.env`, `.env.*` and `.wontpay/` are in `.gitignore`), the evidence packs hold signed transactions, hashes and public readings only, and reports record the endpoint's host, never a URL with a key. The owner runs a leak check over the working tree and a scan of staged files for keys before publishing; their results are not part of this repository.
- **AI-assisted code:** parts of the code were written with AI coding assistants and reviewed by the author.
- **License:** Apache-2.0, see [LICENSE](LICENSE).

## Repository layout

| Path | What is in it |
|---|---|
| `src/core` | the library: preflight, check, explain, size, monitor, guard, prove and verify (`wontpay`; no Node imports) |
| `src/node` | what needs Node: key files, the run ledger, the guard ledger, packs on disk, the compiler (`wontpay/node`) |
| `src/cli` | the command line |
| [`scenarios`](scenarios) | scenario files: the bundled checks, the challenge runs, the race (`scenarios/race`), the reference policy |
| [`evidence`](evidence) | the 16 packs ([challenge](evidence/challenge), [rehearsal](evidence/rehearsal)), saved readings, [endpoint results](evidence/endpoints) |
| [`contracts`](contracts) | the reference policy and the contracts the checks use ([README](contracts/README.md)) |
| [`docs`](docs) | one page per command and the [architecture](docs/ARCHITECTURE.md); [assets](docs/assets) holds the images in this README |
| [`examples`](examples) | [send-sponsored.ts](examples/send-sponsored.ts) |
| `scripts` | `reproduce`, the proof generator, the fixture recorder, the demos |
| `test` | offline tests over recorded chain data, and a constructed chain where the tests say so |
| [`SUBMISSION_PROOF.md`](SUBMISSION_PROOF.md) | every transaction of the challenge runs and the race, written from the packs |

## What could come next

Possibilities, not promises.

- A run on mainnet if and when gas sponsorship is available there. wontpay refuses to send outside Atlantic today.
- More sponsors in the scenario set, so that the same questions are put to more policies than FaucetSponsor, ChallengeSponsor and the reference policy.
- Publishing the library to npm, once its interface has been used by someone other than us.
- Alerts in `monitor`: today it prints and sets an exit code, which a scheduler can act on.
- A larger number of race runs, with the gas limit sized by `wontpay size` rather than chosen to collide, to say how often the second request is refused in ordinary use.
