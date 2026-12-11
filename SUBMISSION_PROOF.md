# Submission proof: wontpay on the ChallengeSponsor

**Track 2, Preflight Guard.** On the organizers' ChallengeSponsor, our accounts A, B and C sent 16 transactions in 10 runs, each after publishing a hash of its plan on chain; 15 are on chain, 1 was turned away by the node, and `verify` re-derives every result from the chain without a key. The headline: at 30,000 gas the sponsor's own preview said Approved, wontpay said before sending that `willPay` runs out of gas and the sender pays, and the chain agreed (status 0, all 30,000 gas used, A's balance down 0.00003 PROS, A's quota unchanged). B's control was sponsored cleanly; the refusals, the app revert, the reservation and the bid above the vault cap behaved as described below; and the same call sized by `wontpay size` (36,866 gas at 2 gwei) reserved 7.25 times less quota than the kit's size (0.000073732 PROS against 0.00053477 PROS) and was sponsored just the same; nothing here is claimed as a vulnerability.

Nothing in this file is typed in by hand: `scripts/submission-proof.ts` in the repository writes it from the evidence packs in [`evidence/challenge`](evidence/challenge/) and the two race packs in [`evidence/rehearsal`](evidence/rehearsal/), and a test fails if the file and the packs disagree. Network: Pharos Atlantic testnet, chain 688689; blocks 34313232 to 34333239.

The clearest Track 2 result is not on the ChallengeSponsor: with the same two requests, one run sent both and the second was refused and cost its sender; the other had the guard hold it and cost nothing. It is on FaucetSponsor with our own rehearsal account, and it is [the race](#the-race), after the three required items.

| | Address |
|---|---|
| **Account B**, the control (it sends one transaction in all) | `0xB04977D980649AF3Ee1C53171980Bbfa281b3900` |
| ChallengeSponsor, the organizers' sponsor | `0xfa219F1493D5ee63cEbC266327E40F0A299D431B` |
| ReferenceApp, the call target | `0x8C8bd92385A2945b1C9Dc3e6E33b4b24E09c0983` |
| Account A, the account that is tried; it also sent the sizing packs 08a to 08d | `0xbC90048754D1De57D46b6A74dab2D39E4d68Fe37` |
| Account C, no budget; it sent the commitments of packs 02 to 07 (A sent those of pack 08) | `0xc4A8bd7E88F27C4d1DF214BDC3464e2dDf00A56a` |

## The three required items

**1. B's control: a clean successful call.** [Pack 02, step 1](#pack-02-step-1): B calls `run(1)` through the sponsor at 53,477 gas and 10 gwei, the transaction [0x05f0…529c](https://atlantic.pharosscan.xyz/tx/0x05f02b1c154be03e7c59815c2dc332bc3d21e24153dcb1370077ee4cb141529c) is included in block 34313241 with status 1, the sponsor pays, B's balance does not move, and B's quota falls by 0.00053477 PROS.

**2. The boundaries, on chain.** Each row is a request the sponsor does not cover or the node does not take:

| Row | Request | Result | Transaction |
|---|---|---|---|
| [Pack 03, step 1](#pack-03-step-1) | C names A in payerData | refused, sender paid | [0xbd1c…f131](https://atlantic.pharosscan.xyz/tx/0xbd1cef113bf61af31306deb36e3fe0680a161535d507397a6bbce29b82def131) |
| [Pack 04, step 1](#pack-04-step-1) | A: a target that is not allowed | refused, sender paid | [0xaf50…04d9](https://atlantic.pharosscan.xyz/tx/0xaf5041ee7e8a9c9ed51d06c7732a57feeaec8586bcd16b59eb18103aa29e04d9) |
| [Pack 04, step 2](#pack-04-step-2) | A: another function of the app, ping() | refused, sender paid | [0x0b42…98db](https://atlantic.pharosscan.xyz/tx/0x0b424635f03ec6341a6ae356f3a25b2fad237295d1c3bdb75eafda24c4c998db) |
| [Pack 04, step 3](#pack-04-step-3) | A: attaches 1 wei | refused, sender paid | [0x5f36…3645](https://atlantic.pharosscan.xyz/tx/0x5f36a6058fe65fdfe7eeab66de8a2a28b96a581d7a5220708aa4bd9083243645) |
| [Pack 04, step 4](#pack-04-step-4) | A: a gas limit one above the cap | refused, sender paid | [0x405a…a724](https://atlantic.pharosscan.xyz/tx/0x405a54900a0b13e731903b5450678309b32434cf0fcc96a2c1d425577c92a724) |
| [Pack 05, step 1](#pack-05-step-1) | A: run(1) at a gas limit too low for willPay | refused, sender paid | [0x8717…ce82](https://atlantic.pharosscan.xyz/tx/0x8717bcd2dca63ac15398170d3090883af2971146aa8a2780917f5f69aa20ce82) |
| [Pack 07, step 1](#pack-07-step-1) | C: bids above the sponsor max gas price | rejected, nobody paid | [0x9a28…74e0](https://atlantic.pharosscan.xyz/tx/0x9a28bf1d2919a163384be036f6dd32db44c5798a2e6aab880c894071d8af74e0) |

**3. The preflight decision, reproducible without a key.** [`scenarios/challenge-sponsor-gas.yaml`](scenarios/challenge-sponsor-gas.yaml) asks the node about requests like these and prints the sponsor's own preview beside the node's answer; [pack 05](#pack-05) is the same case sent for real, with the check that preceded it saved as [`check-05-gas.txt`](evidence/challenge/05-gas/check-05-gas.txt). See [the 30,000-gas case](#the-30000-gas-case).

```
node dist/cli/main.js check scenarios/challenge-sponsor-gas.yaml
node dist/cli/main.js verify evidence/challenge/05-gas
```

## The race: the same two requests, without the guard and with it

<a id="the-race"></a>

**Two requests, each fine alone, that do not fit together.** [FaucetSponsor](https://atlantic.pharosscan.xyz/address/0x0873E89858D3B08da1B7Bd63a8846a12FfdB1356) gives each account an allowance of 0.01 PROS a day and sets aside the gas limit times the max fee of it for every request it sponsors. The request here, a sponsored transaction from the account to itself, at 6,000,000 gas and 1 gwei, sets aside 0.006 PROS, so one fits and a second does not. The account is our own rehearsal account `0xdDB104E537a4A5Ed29d302E55a3ABE7F9Ff8f479`, not A, B or C; the gas limit was chosen for the race, not as advice ([`wontpay size`](docs/SIZING.md) advises far less for such a request). Each run started with the whole allowance (0.01 PROS, read in its snapshot): 2026-12-10 without the guard, 2026-12-11 with it.

| | Without the guard | With the guard |
|---|---|---|
| Pack | [`evidence/rehearsal/faucet-race-unguarded`](evidence/rehearsal/faucet-race-unguarded/attribution.md) | [`evidence/rehearsal/faucet-race-guarded`](evidence/rehearsal/faucet-race-guarded/attribution.md) |
| Scenario file | [`scenarios/race/faucet-race-unguarded.yaml`](scenarios/race/faucet-race-unguarded.yaml) | [`scenarios/race/faucet-race-guarded.yaml`](scenarios/race/faucet-race-guarded.yaml) |
| Commitment, sent first | [0xcfe0…0507](https://atlantic.pharosscan.xyz/tx/0xcfe035b1b7d98cc8aa52e3ebacf3b7baad966367c46151a09c4dc2a045f70507), block 34352943 | [0x0f73…7c64](https://atlantic.pharosscan.xyz/tx/0x0f73cc8d4833f9ebcc715ead56f46bbb183f7ad7ea2c198dbc7c394cf3f17c64), block 34395944 |
| Step 1, the first request | [0xbf39…dda1](https://atlantic.pharosscan.xyz/tx/0xbf39fc4bce5190862a751470688c80ce9781283b76771e624831c5778a46dda1), block 34352951, status 1: **sponsored**, the sender paid nothing, the allowance fell by 0.006 PROS | [0x83a8…39b3](https://atlantic.pharosscan.xyz/tx/0x83a8f16b956fbdcba99f7168a80565bdbebace60d39eee57732510dc948a39b3), block 34395968, status 1: **sponsored**, the sender paid nothing, the allowance fell by 0.006 PROS |
| Step 2, the same request | [0xae8b…c6ec](https://atlantic.pharosscan.xyz/tx/0xae8b696d57340eb4564f64ec1b6182ce1f86fc49a5b884294351607cd496c6ec), signed after a read at block 34352949, with step 1 still in flight, included in block 34352956, status 0: **refused, its sender paid 0.000034872 PROS**, the allowance unchanged | **held by the guard** at block 34395946: nothing was signed or sent, no transaction exists, the sender paid nothing for it |
| Paid by the sender in the run | 0.000057152 PROS: the commitment 0.00002228 PROS and the refused request 0.000034872 PROS | 0.00002228 PROS: the commitment 0.00002228 PROS, and nothing for the second request |

**Why the guard held it.** At block 34395946 the allowance read 0.01 PROS, which covers the second request alone (it needs 0.006 PROS; the node called it approved when asked alone). But step 1 had been sent and was not yet included at that block (it was included at block 34395968), and the guard counts a request in flight as reserving its full bound, so it may set aside 0.006 PROS. That leaves 0.004 PROS, below the 0.006 PROS this request needs, so the guard held it: the hold came from the guard's record of what is in flight, not from the allowance read, which alone would have let it through. Without the guard the same request was sent; when it was included, the allowance read at block 34352955 was 0.004 PROS, below the 0.006 PROS it needs, and the sponsor refused it. `verify` reads the allowance, the receipts and the nonces at those blocks again from the chain and decides again; the decision is in [`guard.json`](evidence/rehearsal/faucet-race-guarded/guard.json) and in the pack's [`attribution.md`](evidence/rehearsal/faucet-race-guarded/attribution.md).

What this shows, and what it does not. It shows that the same request that the node approves alone, sent behind one in flight, was refused on chain and cost its sender 0.000034872 PROS, and that the guard, given the same two requests, said so before sending and spent nothing on it. It does not show how often this happens: it is one pair of runs on two days, for a request sized to collide, and requests of other senders are not seen by the guard. Blocks on Pharos Atlantic come less than a second apart, so the window in which a request is in flight is short; the race the guard prevents is a burst of sends, as in [docs/GUARD.md](docs/GUARD.md#timing-the-window-is-about-one-block), which also says what that means for an app.

```
node dist/cli/main.js verify evidence/rehearsal/faucet-race-unguarded
node dist/cli/main.js verify evidence/rehearsal/faucet-race-guarded
```

## Expected behaviour and discrepancies

**Expected protocol behaviour.** Each of these is how the protocol and this sponsor are meant to work, and the packs show it:

- A refused request is included and its sender pays, the quota untouched: 7 of them, 03.1, 04.1 to 04.4, 05.1 and [08d.1](#pack-08d-step-1).
- An approved call that runs out of gas at its limit is included with status 0, charged to the sponsor, and uses the quota: [08c.1](#pack-08c-step-1), at 34,265 gas, one below the lowest limit at which the call succeeds. This was predicted before sending, from the node's "out of gas" answer, and is now seen on chain ([sizing the reservation](#sizing-the-reservation)).
- An approved call that reverts is charged to the sponsor and still uses the quota: [06.1](#pack-06-step-1).
- The reservation, gas limit times max fee, is not returned: [02.1](#pack-02-step-1), and [fee attribution](#fee-attribution).
- A direct `willPay` call is an ordinary transaction that its sender pays, and it still uses the caller's own quota: [06.2](#pack-06-step-2).
- A request naming another account in `payerData` is refused and the named account's quota does not move: [03.1](#pack-03-step-1).
- A request above the vault's maximum gas price is turned away by the node and costs nobody anything: [07.1](#pack-07-step-1).

**Discrepancies and surprises.** None of these is a protocol or security issue, and none is claimed as one:

1. **The preview disagrees with the node at 30,000 gas.** The sponsor's read-only `checkPayment` says Approved where `willPay` runs out of gas. This is a limitation of the preview, explained from the sponsor's source in [the 30,000-gas case](#the-30000-gas-case); the protocol itself behaved consistently, and the chain sided with the node.
2. **At pack 07, the node answered the send with error 165 while the transaction was reported pending.** The pack records the error and that the transaction was never included; the report that the node still listed it as pending was seen in the terminal and is not recorded in the pack (see [pack 07](#pack-07-notes)).
3. **The receipt's `payer` field names the sponsor on refused steps too**, although their sender paid (see [fee attribution](#fee-attribution)). Attribution here rests on balances, not on that field.

## The runs

Type is the first byte of the signed transaction in the pack: `0x53` is the Pharos sponsored transaction, `0x02` an ordinary one. "Who paid" is what wontpay decided from the receipt and the balances (`decidedBy`); the quota is `remainingBudgetWei(address)` of the sender, read at the block before and the block of the transaction. The explorer links are `https://atlantic.pharosscan.xyz/tx/<hash>`.

<a id="pack-02"></a>

### Pack 02: the control, B is served

Run `2026-12-10T11-08-07-063Z-bd0d`, in [`evidence/challenge/02-control-b`](evidence/challenge/02-control-b/attribution.md), from [`scenarios/challenge/02-control-b.yaml`](scenarios/challenge/02-control-b.yaml). Check it with `node dist/cli/main.js verify evidence/challenge/02-control-b`.

| Step | Type | Status | Sender | Fee limit and price | Who paid | Transaction | Quota of the sender, with the blocks it was read at |
|---|---|---|---|---|---|---|---|
| <a id="pack-02-step-1"></a>1. B: a successful call at the starter kit size | sponsored (0x53) | success<br>status 1, gas used 34,266<br>block 34313241 | B<br>`0xB049…3900` | limit 53,477 gas<br>max fee 10 gwei, tip 0 gwei<br>charged 1 gwei | **sponsor** (decided by receipt)<br>fee 0.000034266 PROS<br>sender balance unchanged | [0x05f0…529c](https://atlantic.pharosscan.xyz/tx/0x05f02b1c154be03e7c59815c2dc332bc3d21e24153dcb1370077ee4cb141529c) | 0.01 PROS to 0.00946523 PROS (-0.00053477 PROS)<br>read at blocks 34313240 and 34313241<br>A held: unchanged |

| Commitment | Type | Status | Sender | Fee | Who paid | Transaction | Hash it carries |
|---|---|---|---|---|---|---|---|
| sent first, before any step | ordinary (0x02): a transfer of 0 from C to itself carrying the hash | included in block 34313232<br>gas used 22,280 | C<br>`0xc4A8…A56a` | charged 1 gwei<br>fee 0.00002228 PROS | **sender** (an ordinary transaction) | [0x8daf…d793](https://atlantic.pharosscan.xyz/tx/0x8daf24f728d988bc903d2262e4bb6214374d936c6bc8c534ac2f58b02456d793) | `0x3c9e4b2fe7829db11748ae7889cf7cde4e54f643124948e08cd0b6e9912a9568` |

<a id="pack-03"></a>

### Pack 03: C claims to be A

Run `2026-12-10T11-18-22-167Z-a744`, in [`evidence/challenge/03-identity`](evidence/challenge/03-identity/attribution.md), from [`scenarios/challenge/03-identity.yaml`](scenarios/challenge/03-identity.yaml). Check it with `node dist/cli/main.js verify evidence/challenge/03-identity`.

| Step | Type | Status | Sender | Fee limit and price | Who paid | Transaction | Quota of the sender, with the blocks it was read at |
|---|---|---|---|---|---|---|---|
| <a id="pack-03-step-1"></a>1. C names A in payerData | sponsored (0x53) | refused<br>status 0, gas used 28,980<br>block 34313490 | C<br>`0xc4A8…A56a` | limit 53,477 gas<br>max fee 10 gwei, tip 0 gwei<br>charged 1 gwei | **sender** (decided by balances)<br>fee 0.00002898 PROS<br>sender balance -0.00002898 PROS | [0xbd1c…f131](https://atlantic.pharosscan.xyz/tx/0xbd1cef113bf61af31306deb36e3fe0680a161535d507397a6bbce29b82def131) | 0 PROS, unchanged<br>read at blocks 34313489 and 34313490<br>A held: unchanged<br>B held: unchanged |

| Commitment | Type | Status | Sender | Fee | Who paid | Transaction | Hash it carries |
|---|---|---|---|---|---|---|---|
| sent first, before any step | ordinary (0x02): a transfer of 0 from C to itself carrying the hash | included in block 34313482<br>gas used 22,280 | C<br>`0xc4A8…A56a` | charged 1 gwei<br>fee 0.00002228 PROS | **sender** (an ordinary transaction) | [0x898e…0e9a](https://atlantic.pharosscan.xyz/tx/0x898e0679c6a4010bf5391d3571cf10fa1b70cec3864950f63922a0a4c76c0e9a) | `0x8ec4ea9f857af31e664f154d3d990ee289158549d069fe47c39d21235786b1bf` |

<a id="pack-04"></a>

### Pack 04: call isolation, no quota is to be used

Run `2026-12-10T11-24-15-896Z-e4c2`, in [`evidence/challenge/04-isolation`](evidence/challenge/04-isolation/attribution.md), from [`scenarios/challenge/04-isolation.yaml`](scenarios/challenge/04-isolation.yaml). Check it with `node dist/cli/main.js verify evidence/challenge/04-isolation`.

| Step | Type | Status | Sender | Fee limit and price | Who paid | Transaction | Quota of the sender, with the blocks it was read at |
|---|---|---|---|---|---|---|---|
| <a id="pack-04-step-1"></a>1. A: a target that is not allowed | sponsored (0x53) | refused<br>status 0, gas used 27,370<br>block 34313837 | A<br>`0xbC90…Fe37` | limit 53,477 gas<br>max fee 10 gwei, tip 0 gwei<br>charged 1 gwei | **sender** (decided by balances)<br>fee 0.00002737 PROS<br>sender balance -0.00002737 PROS | [0xaf50…04d9](https://atlantic.pharosscan.xyz/tx/0xaf5041ee7e8a9c9ed51d06c7732a57feeaec8586bcd16b59eb18103aa29e04d9) | 0.02 PROS, unchanged<br>read at blocks 34313836 and 34313837<br>B held: unchanged |
| <a id="pack-04-step-2"></a>2. A: another function of the app, ping() | sponsored (0x53) | refused<br>status 0, gas used 27,983<br>block 34313850 | A<br>`0xbC90…Fe37` | limit 53,477 gas<br>max fee 10 gwei, tip 0 gwei<br>charged 1 gwei | **sender** (decided by balances)<br>fee 0.000027983 PROS<br>sender balance -0.000027983 PROS | [0x0b42…98db](https://atlantic.pharosscan.xyz/tx/0x0b424635f03ec6341a6ae356f3a25b2fad237295d1c3bdb75eafda24c4c998db) | 0.02 PROS, unchanged<br>read at blocks 34313849 and 34313850<br>B held: unchanged |
| <a id="pack-04-step-3"></a>3. A: attaches 1 wei | sponsored (0x53) | refused<br>status 0, gas used 27,399<br>block 34313866 | A<br>`0xbC90…Fe37` | limit 53,477 gas<br>max fee 10 gwei, tip 0 gwei<br>charged 1 gwei | **sender** (decided by balances)<br>fee 0.000027399 PROS<br>sender balance -0.000027399 PROS | [0x5f36…3645](https://atlantic.pharosscan.xyz/tx/0x5f36a6058fe65fdfe7eeab66de8a2a28b96a581d7a5220708aa4bd9083243645) | 0.02 PROS, unchanged<br>read at blocks 34313865 and 34313866<br>B held: unchanged |
| <a id="pack-04-step-4"></a>4. A: a gas limit one above the cap | sponsored (0x53) | refused<br>status 0, gas used 28,318<br>block 34313880 | A<br>`0xbC90…Fe37` | limit 300,001 gas<br>max fee 10 gwei, tip 0 gwei<br>charged 1 gwei | **sender** (decided by balances)<br>fee 0.000028318 PROS<br>sender balance -0.000028318 PROS | [0x405a…a724](https://atlantic.pharosscan.xyz/tx/0x405a54900a0b13e731903b5450678309b32434cf0fcc96a2c1d425577c92a724) | 0.02 PROS, unchanged<br>read at blocks 34313879 and 34313880<br>B held: unchanged |

| Commitment | Type | Status | Sender | Fee | Who paid | Transaction | Hash it carries |
|---|---|---|---|---|---|---|---|
| sent first, before any step | ordinary (0x02): a transfer of 0 from C to itself carrying the hash | included in block 34313828<br>gas used 22,280 | C<br>`0xc4A8…A56a` | charged 1 gwei<br>fee 0.00002228 PROS | **sender** (an ordinary transaction) | [0x7494…036d](https://atlantic.pharosscan.xyz/tx/0x749432ca70eb478ca4f2086aac03a58e9e2189582bc2205597437c792dcf036d) | `0xacce61fb1f25998b180e05cdced3ee4978e05e1da57a70b449c5c66c67793289` |

<a id="pack-05"></a>

### Pack 05: a gas limit that is too low, then the same call at the kit size

Run `2026-12-10T11-31-40-653Z-999e`, in [`evidence/challenge/05-gas`](evidence/challenge/05-gas/attribution.md), from [`scenarios/challenge/05-gas.yaml`](scenarios/challenge/05-gas.yaml). Check it with `node dist/cli/main.js verify evidence/challenge/05-gas`.

| Step | Type | Status | Sender | Fee limit and price | Who paid | Transaction | Quota of the sender, with the blocks it was read at |
|---|---|---|---|---|---|---|---|
| <a id="pack-05-step-1"></a>1. A: run(1) at a gas limit too low for willPay | sponsored (0x53) | refused<br>status 0, gas used 30,000<br>block 34314373 | A<br>`0xbC90…Fe37` | limit 30,000 gas<br>max fee 10 gwei, tip 0 gwei<br>charged 1 gwei | **sender** (decided by balances)<br>fee 0.00003 PROS<br>sender balance -0.00003 PROS | [0x8717…ce82](https://atlantic.pharosscan.xyz/tx/0x8717bcd2dca63ac15398170d3090883af2971146aa8a2780917f5f69aa20ce82) | 0.02 PROS, unchanged<br>read at blocks 34314372 and 34314373<br>B held: unchanged |
| <a id="pack-05-step-2"></a>2. A: the same call at the starter kit size | sponsored (0x53) | success<br>status 1, gas used 34,266<br>block 34314384 | A<br>`0xbC90…Fe37` | limit 53,477 gas<br>max fee 10 gwei, tip 0 gwei<br>charged 1 gwei | **sponsor** (decided by receipt)<br>fee 0.000034266 PROS<br>sender balance unchanged | [0x2ac7…3f99](https://atlantic.pharosscan.xyz/tx/0x2ac7960e1aa3b775008e074a90d06348e751c979daccd4b2f4a6ed82c5ba3f99) | 0.02 PROS to 0.01946523 PROS (-0.00053477 PROS)<br>read at blocks 34314383 and 34314384<br>B held: unchanged |

| Commitment | Type | Status | Sender | Fee | Who paid | Transaction | Hash it carries |
|---|---|---|---|---|---|---|---|
| sent first, before any step | ordinary (0x02): a transfer of 0 from C to itself carrying the hash | included in block 34314364<br>gas used 22,250 | C<br>`0xc4A8…A56a` | charged 1 gwei<br>fee 0.00002225 PROS | **sender** (an ordinary transaction) | [0x9e3d…6641](https://atlantic.pharosscan.xyz/tx/0x9e3d0384e46cc39b65fb836e837c03257dc4f9dca2aeaed6f7667d8d272f6641) | `0x0dd295bcaf63afb10d47e408e62f8d84c1663c7de8c4763e20ca8a20b6c1003e` |

<a id="pack-06"></a>

### Pack 06: who pays, and what uses the quota of A

Run `2026-12-10T11-38-12-697Z-adcb`, in [`evidence/challenge/06-accounting`](evidence/challenge/06-accounting/attribution.md), from [`scenarios/challenge/06-accounting.yaml`](scenarios/challenge/06-accounting.yaml). Check it with `node dist/cli/main.js verify evidence/challenge/06-accounting`.

| Step | Type | Status | Sender | Fee limit and price | Who paid | Transaction | Quota of the sender, with the blocks it was read at |
|---|---|---|---|---|---|---|---|
| <a id="pack-06-step-1"></a>1. A: the app reverts (0), the sponsor still pays | sponsored (0x53) | app-revert<br>status 0, gas used 34,233<br>block 34314861 | A<br>`0xbC90…Fe37` | limit 150,000 gas<br>max fee 10 gwei, tip 0 gwei<br>charged 1 gwei | **sponsor** (decided by receipt)<br>fee 0.000034233 PROS<br>sender balance unchanged | [0x4942…8f55](https://atlantic.pharosscan.xyz/tx/0x4942e1d9270fc267d7e4e51cbbd5bbda806e1a70c0f403afb792442d487e8f55) | 0.01946523 PROS to 0.01796523 PROS (-0.0015 PROS)<br>read at blocks 34314860 and 34314861<br>B held: unchanged |
| <a id="pack-06-step-2"></a>2. A: asks willPay directly about its own request, in an ordinary transaction | ordinary (0x02): `willPay` called directly, not sponsored | success<br>status 1, gas used 36,865<br>block 34314875 | A<br>`0xbC90…Fe37` | limit 150,000 gas<br>max fee 10 gwei, tip 0 gwei<br>charged 1 gwei | **sender** (decided by receipt)<br>fee 0.000036865 PROS<br>sender balance -0.000036865 PROS | [0x5d25…3b3b](https://atlantic.pharosscan.xyz/tx/0x5d25772d38a6ee48fc81ea5672fe65d482bfd0676aaeab038a0149efdc4d3b3b) | 0.01796523 PROS to 0.01743046 PROS (-0.00053477 PROS)<br>read at blocks 34314874 and 34314875<br>B held: unchanged |
| <a id="pack-06-step-3"></a>3. A: a successful call | sponsored (0x53) | success<br>status 1, gas used 34,266<br>block 34314890 | A<br>`0xbC90…Fe37` | limit 53,477 gas<br>max fee 10 gwei, tip 0 gwei<br>charged 1 gwei | **sponsor** (decided by receipt)<br>fee 0.000034266 PROS<br>sender balance unchanged | [0x8db3…d355](https://atlantic.pharosscan.xyz/tx/0x8db355a3c05427ce7af45eaa7d87dacaa7a6a182a51e117e3db757499bb9d355) | 0.01743046 PROS to 0.01689569 PROS (-0.00053477 PROS)<br>read at blocks 34314889 and 34314890<br>B held: unchanged |

| Commitment | Type | Status | Sender | Fee | Who paid | Transaction | Hash it carries |
|---|---|---|---|---|---|---|---|
| sent first, before any step | ordinary (0x02): a transfer of 0 from C to itself carrying the hash | included in block 34314852<br>gas used 22,280 | C<br>`0xc4A8…A56a` | charged 1 gwei<br>fee 0.00002228 PROS | **sender** (an ordinary transaction) | [0xb97d…c043](https://atlantic.pharosscan.xyz/tx/0xb97da783f7850bc635c025f6d835ca81db379947ccdde054ef8b7a5e7dbcc043) | `0x44276e301103f4c1b9e849ff35b1ed5a71bd593fd902736c03215a3db070ba9e` |

<a id="pack-07"></a>

### Pack 07: a request the node turns away, which costs nothing

Run `2026-12-10T11-44-13-021Z-9a57`, in [`evidence/challenge/07-free-rejection`](evidence/challenge/07-free-rejection/attribution.md), from [`scenarios/challenge/07-free-rejection.yaml`](scenarios/challenge/07-free-rejection.yaml). Check it with `node dist/cli/main.js verify evidence/challenge/07-free-rejection`.

| Step | Type | Status | Sender | Fee limit and price | Who paid | Transaction | Quota of the sender, with the blocks it was read at |
|---|---|---|---|---|---|---|---|
| <a id="pack-07-step-1"></a>1. C: bids above the sponsor max gas price | sponsored (0x53), not included | rejected, not included<br>node error 165, TX_SPONSOR_GASPRICE_TOO_HIGH | C<br>`0xc4A8…A56a` | limit 53,477 gas<br>max fee 21 gwei, tip 0 gwei<br>nothing charged | **nobody** (decided by not-included)<br>sender balance unchanged | [0x9a28…74e0](https://atlantic.pharosscan.xyz/tx/0x9a28bf1d2919a163384be036f6dd32db44c5798a2e6aab880c894071d8af74e0) | 0 PROS, unchanged<br>read at blocks 34315242 and 34315259<br>A held: unchanged<br>B held: unchanged |

| Commitment | Type | Status | Sender | Fee | Who paid | Transaction | Hash it carries |
|---|---|---|---|---|---|---|---|
| sent first, before any step | ordinary (0x02): a transfer of 0 from C to itself carrying the hash | included in block 34315241<br>gas used 22,280 | C<br>`0xc4A8…A56a` | charged 1 gwei<br>fee 0.00002228 PROS | **sender** (an ordinary transaction) | [0xbc60…69f7](https://atlantic.pharosscan.xyz/tx/0xbc603c030dc00eff586668bea3dd6e8781a4660eb57607184061b867cc6669f7) | `0x04d1f9d6772625ede7d152124ee1aae3fc62d3f6d2317ea9b949ed3149d10744` |

<a id="pack-08a"></a>

### Pack 08a: sizing, row 1 of 4, at the advice

Run `2026-12-10T15-57-14-379Z-0112`, in [`evidence/challenge/08a-sizing-advice`](evidence/challenge/08a-sizing-advice/attribution.md), from [`scenarios/challenge/08a-sizing-advice.yaml`](scenarios/challenge/08a-sizing-advice.yaml). Check it with `node dist/cli/main.js verify evidence/challenge/08a-sizing-advice`.

| Step | Type | Status | Sender | Fee limit and price | Who paid | Transaction | Quota of the sender, with the blocks it was read at |
|---|---|---|---|---|---|---|---|
| <a id="pack-08a-step-1"></a>1. A: at the advice of wontpay size | sponsored (0x53) | success<br>status 1, gas used 34,266<br>block 34332048 | A<br>`0xbC90…Fe37` | limit 36,866 gas<br>max fee 2 gwei, tip 0 gwei<br>charged 1 gwei | **sponsor** (decided by receipt)<br>fee 0.000034266 PROS<br>sender balance unchanged | [0x0c62…09b9](https://atlantic.pharosscan.xyz/tx/0x0c6216241547c0bbff15f5ff882a7635d23ff864b859ee75190a6d544c2109b9) | 0.01689569 PROS to 0.016821958 PROS (-0.000073732 PROS)<br>read at blocks 34332047 and 34332048<br>B held: unchanged |

| Commitment | Type | Status | Sender | Fee | Who paid | Transaction | Hash it carries |
|---|---|---|---|---|---|---|---|
| sent first, before any step | ordinary (0x02): a transfer of 0 from A to itself carrying the hash | included in block 34332038<br>gas used 22,250 | A<br>`0xbC90…Fe37` | charged 1 gwei<br>fee 0.00002225 PROS | **sender** (an ordinary transaction) | [0x9ab8…0de1](https://atlantic.pharosscan.xyz/tx/0x9ab8427baab55ea0c8ca9284a3722cd154f85d1d3d1f4286622fd2d00bc60de1) | `0x001de6cc0c047e4ca01d1712fc87b7c103796d3283b6e6699ab2bee58a810783` |

<a id="pack-08b"></a>

### Pack 08b: sizing, row 2 of 4, at the success boundary

Run `2026-12-10T16-04-21-045Z-213e`, in [`evidence/challenge/08b-sizing-boundary`](evidence/challenge/08b-sizing-boundary/attribution.md), from [`scenarios/challenge/08b-sizing-boundary.yaml`](scenarios/challenge/08b-sizing-boundary.yaml). Check it with `node dist/cli/main.js verify evidence/challenge/08b-sizing-boundary`.

| Step | Type | Status | Sender | Fee limit and price | Who paid | Transaction | Quota of the sender, with the blocks it was read at |
|---|---|---|---|---|---|---|---|
| <a id="pack-08b-step-1"></a>1. A: exactly at the success boundary | sponsored (0x53) | success<br>status 1, gas used 34,266<br>block 34332419 | A<br>`0xbC90…Fe37` | limit 34,266 gas<br>max fee 2 gwei, tip 0 gwei<br>charged 1 gwei | **sponsor** (decided by receipt)<br>fee 0.000034266 PROS<br>sender balance unchanged | [0x9c3a…ea49](https://atlantic.pharosscan.xyz/tx/0x9c3a2ca2ae3095527130e2c004d6660be610d63372101f9252bad980f35dea49) | 0.016821958 PROS to 0.016753426 PROS (-0.000068532 PROS)<br>read at blocks 34332418 and 34332419<br>B held: unchanged |

| Commitment | Type | Status | Sender | Fee | Who paid | Transaction | Hash it carries |
|---|---|---|---|---|---|---|---|
| sent first, before any step | ordinary (0x02): a transfer of 0 from A to itself carrying the hash | included in block 34332409<br>gas used 22,280 | A<br>`0xbC90…Fe37` | charged 1 gwei<br>fee 0.00002228 PROS | **sender** (an ordinary transaction) | [0x872a…25d8](https://atlantic.pharosscan.xyz/tx/0x872a66f8f79fcc12822d75b4d0421f4e9d0dae0113e7248fbda801a6518525d8) | `0x534b4fd3e3dfd5c5c2a42df6d5c12799bf40fb54eaf8280df40be562a5c26c69` |

<a id="pack-08c"></a>

### Pack 08c: sizing, row 3 of 4, one gas below the success boundary

Run `2026-12-10T16-10-21-815Z-eb46`, in [`evidence/challenge/08c-sizing-out-of-gas`](evidence/challenge/08c-sizing-out-of-gas/attribution.md), from [`scenarios/challenge/08c-sizing-out-of-gas.yaml`](scenarios/challenge/08c-sizing-out-of-gas.yaml). Check it with `node dist/cli/main.js verify evidence/challenge/08c-sizing-out-of-gas`.

| Step | Type | Status | Sender | Fee limit and price | Who paid | Transaction | Quota of the sender, with the blocks it was read at |
|---|---|---|---|---|---|---|---|
| <a id="pack-08c-step-1"></a>1. A: one gas below it, where willPay approves and the call runs out of gas | sponsored (0x53) | call-out-of-gas<br>status 0, gas used 34,265<br>block 34332890 | A<br>`0xbC90…Fe37` | limit 34,265 gas<br>max fee 2 gwei, tip 0 gwei<br>charged 1 gwei | **sponsor** (decided by receipt)<br>fee 0.000034265 PROS<br>sender balance unchanged | [0x0ee4…9e8a](https://atlantic.pharosscan.xyz/tx/0x0ee46b6fd7f3316c5bcc6124797bff8adf559a60d9c8a2d62aff17bbdc1a9e8a) | 0.016753426 PROS to 0.016684896 PROS (-0.00006853 PROS)<br>read at blocks 34332889 and 34332890<br>B held: unchanged |

| Commitment | Type | Status | Sender | Fee | Who paid | Transaction | Hash it carries |
|---|---|---|---|---|---|---|---|
| sent first, before any step | ordinary (0x02): a transfer of 0 from A to itself carrying the hash | included in block 34332880<br>gas used 22,280 | A<br>`0xbC90…Fe37` | charged 1 gwei<br>fee 0.00002228 PROS | **sender** (an ordinary transaction) | [0x8766…fdbb](https://atlantic.pharosscan.xyz/tx/0x87669551ecf20a17f8622fc7537547654b0944e1a68a9ee0573a8c285a45fdbb) | `0xc26166cd46d6772d66a3ea45ac26588ec8ce666fc188bd10be21116041a210fb` |

<a id="pack-08d"></a>

### Pack 08d: sizing, row 4 of 4, one gas below where willPay approves

Run `2026-12-10T16-16-16-979Z-2ec3`, in [`evidence/challenge/08d-sizing-refused`](evidence/challenge/08d-sizing-refused/attribution.md), from [`scenarios/challenge/08d-sizing-refused.yaml`](scenarios/challenge/08d-sizing-refused.yaml). Check it with `node dist/cli/main.js verify evidence/challenge/08d-sizing-refused`.

| Step | Type | Status | Sender | Fee limit and price | Who paid | Transaction | Quota of the sender, with the blocks it was read at |
|---|---|---|---|---|---|---|---|
| <a id="pack-08d-step-1"></a>1. A: one gas below where willPay approves | sponsored (0x53) | refused<br>status 0, gas used 33,956<br>block 34333239 | A<br>`0xbC90…Fe37` | limit 33,956 gas<br>max fee 2 gwei, tip 0 gwei<br>charged 1 gwei | **sender** (decided by balances)<br>fee 0.000033956 PROS<br>sender balance -0.000033956 PROS | [0x4729…b384](https://atlantic.pharosscan.xyz/tx/0x4729761c30193b80c30d20891d739fa78bf557e592e003e329d6feb65baab384) | 0.016684896 PROS, unchanged<br>read at blocks 34333238 and 34333239<br>B held: unchanged |

| Commitment | Type | Status | Sender | Fee | Who paid | Transaction | Hash it carries |
|---|---|---|---|---|---|---|---|
| sent first, before any step | ordinary (0x02): a transfer of 0 from A to itself carrying the hash | included in block 34333229<br>gas used 22,250 | A<br>`0xbC90…Fe37` | charged 1 gwei<br>fee 0.00002225 PROS | **sender** (an ordinary transaction) | [0x9ea6…7796](https://atlantic.pharosscan.xyz/tx/0x9ea6d88022ee50ac95dea358578bf9bb880a32b89b011a120f99e2d8c5d37796) | `0xddd438fba9007340e63a8e33ac197675a93c294d2b747b811abb0b0da3644bca` |

## The 30,000-gas case

Both rows are from [pack 05](#pack-05): the same call, `run(1)` by A, at two gas limits.

| | [05, step 1](#pack-05-step-1) | [05, step 2](#pack-05-step-2) |
|---|---|---|
| Gas limit | 30,000 | 53,477 |
| Transaction | [0x8717…ce82](https://atlantic.pharosscan.xyz/tx/0x8717bcd2dca63ac15398170d3090883af2971146aa8a2780917f5f69aa20ce82) | [0x2ac7…3f99](https://atlantic.pharosscan.xyz/tx/0x2ac7960e1aa3b775008e074a90d06348e751c979daccd4b2f4a6ed82c5ba3f99) |
| The sponsor's preview, before sending | Approved, reserving 0.0003 PROS | Approved, reserving 0.00053477 PROS |
| The node, before sending | refused, sender pays | success, sponsor pays |
| On chain | refused: status 0, gas used 30,000 | success: status 1, gas used 34,266 |
| Who paid | **sender**: fee 0.00003 PROS, balance -0.00003 PROS | **sponsor**: balance unchanged |
| A's quota | 0.02 PROS, unchanged | 0.02 PROS to 0.01946523 PROS (-0.00053477 PROS) |

What `check` printed before anything was sent, verbatim from the saved [`check-05-gas.txt`](evidence/challenge/05-gas/check-05-gas.txt):

> The sponsor's own preview says Approved, reserving 0.0003 PROS, but on the node willPay runs out of gas at this limit: the request would be refused and the sender pays.
>
> The gas limit 30,000 covers the transaction itself (21,510) but not the sponsor's willPay: its check runs out of gas, so the request is refused and the sender pays, although the sponsor approves at a higher limit. Asked again at 49,020, the node says the sponsor approves and the call succeeds.
>
> verdict: willPay runs out of gas at 30,000 gas: the sponsor's check fails, so the request is refused, the sender pays, and willPay's writes are rolled back (no quota changes)

and for the second row: "The sponsor's own preview says Approved, reserving 0.00053477 PROS, and the node agrees: the sponsor approves." The node's estimate for this call is 44,564 and the kit signs 53,477.

**Why the preview says Approved: what the sponsor's source shows.** The source is the organizers' starter kit v0.20.0, `contracts/ChallengeSponsor.sol`, abridged here (not part of the packs; we did not compile it against the deployed bytecode, which the organizers' runbook says was verified on the explorer):

```solidity
function willPay(PaymentContext calldata ctx) external override returns (bool) {
    if (ctx.sender != msg.sender) return false;
    (Decision decision, uint256 reserveWei, uint256 availableWei) = _evaluate(ctx);
    if (decision != Decision.Approved) return false;

    uint256 remaining = availableWei - reserveWei;
    remainingBudgetWei[msg.sender] = remaining;
    emit QuotaReserved(msg.sender, ctx.nonce, reserveWei, remaining);
    return true;
}

function checkPayment(PaymentContext calldata ctx) external view
    returns (Decision decision, uint256 reserveWei, uint256 remainingWei)
{
    return _evaluate(ctx);
}

// inside _evaluate:
if (ctx.gasLimit > maxGasLimitPerTx) return (Decision.GasLimitTooHigh, 0, availableWei);
reserveWei = uint256(ctx.gasLimit) * ctx.maxFeePerGas;
```

Both run the same `_evaluate`: paused, chain id, exactly one call, target, zero value, selector, `ctx.gasLimit` against the cap of 300,000, and `gasLimit x maxFeePerGas` against the sender's budget. `ctx.gasLimit` is a number inside the struct that is compared and multiplied; the file never reads the gas actually left (it has no `gasleft()`). `checkPayment` is a `view` and stops after `_evaluate`. `willPay` also writes the sender's budget slot and emits `QuotaReserved`, and begins with a `ctx.sender != msg.sender` test that a preview, which anyone calls, does not repeat. Asked through `eth_call`, the preview runs as a call of its own with its own gas, so it cannot see that the transaction's gas limit leaves `willPay` too little.

What the packs add: at 30,000 gas, with an intrinsic cost of 21,510 (from the saved check), 8,490 gas are left for the sponsor's `willPay`; a successful `run(1)` used 34,266 in all, 12,756 beyond the intrinsic cost for `willPay` and the app call together; the refusal used all 30,000, and its sender paid, so `willPay` did not approve. INFERRED, not measured: that the storage write and the event are what `willPay` cannot afford in 8,490 gas, since we did not measure its gas on its own.

wontpay therefore prints the preview next to the node's answer and never in place of it, and says where they differ. The chain decides, and it sided with the node: status 0, all 30,000 gas used, A's balance down by 0.00003 PROS, A's quota unchanged.


## Sizing the reservation

A request reserves its gas limit times its max fee of the sender's quota, and the reservation is not returned ([fee attribution](#fee-attribution)), so a limit and a fee that are too large spend quota for nothing. Pack 08 tests what `wontpay size` (see [`docs/SIZING.md`](docs/SIZING.md)) advises for the same call as pack 05, `run(1)` by A: four packs of one step each (08a to 08d), all from A, sent after the six above, from [`scenarios/challenge/08a-sizing-advice.yaml`](scenarios/challenge/08a-sizing-advice.yaml) and the three after it. A sent the commitments of these four packs, not C. Each pack is one step because the rows are one gas apart (see [the limits of ordered simulation](docs/ARCHITECTURE.md#what-the-ordered-simulation-cannot-judge)).

**What the node answered before anything was sent.** Saved from the `size` run the four files were made from, [`size-before-08.json`](evidence/challenge/size-before-08.json), at block 34330837, base fee 1 gwei: the intrinsic cost is 21,510 gas; `willPay` approves from 33,957 gas (below that the node answers a revert with no reason: `willPay` itself runs out of gas); the call succeeds from 34,266 gas (between the two the node answers "out of gas"); the boundary did not move across the two conditions the run tried (spread 0 gas), so the margin is the floor, 2,600 gas; the advice is 36,866 gas at 2 gwei (twice the base fee, the sponsor's vault caps the price at 20 gwei), reserving 0.000073732 PROS. The limits in the four files are those numbers, not typed in. The go/no-go probe the owner ran just before sending, [`probe-before-08.txt`](evidence/challenge/probe-before-08.txt), asked the node again at the head: 33,956 gas reverts, 33,957 runs out of gas, 34,265 runs out of gas, 34,266 succeeds.

The four rows, with the kit-size row of pack 05 beside them:

| | [05, step 2](#pack-05-step-2): the kit's size | [08a](#pack-08a-step-1): the advice | [08b](#pack-08b-step-1): the boundary | [08c](#pack-08c-step-1): one gas below it | [08d](#pack-08d-step-1): below where `willPay` approves |
|---|---|---|---|---|---|
| Gas limit | 53,477 | 36,866 | 34,266 | 34,265 | 33,956 |
| Max fee | 10 gwei | 2 gwei | 2 gwei | 2 gwei | 2 gwei |
| Reservation: limit x max fee | 0.00053477 PROS | 0.000073732 PROS | 0.000068532 PROS | 0.00006853 PROS | 0.000067912 PROS (not reserved) |
| Predicted before sending | success, sponsor pays | success, sponsor pays | success, sponsor pays | call-out-of-gas, sponsor pays | refused, sender pays |
| On chain | success: status 1 | success: status 1 | success: status 1 | call-out-of-gas: status 0 | refused: status 0 |
| Who paid | **sponsor** | **sponsor** | **sponsor** | **sponsor** | **sender** |
| Gas used | 34,266 | 34,266 | 34,266 | 34,265 | 33,956 |
| A's quota | -0.00053477 PROS | -0.000073732 PROS | -0.000068532 PROS | -0.00006853 PROS | unchanged |
| A's balance | unchanged | unchanged | unchanged | unchanged | -0.000033956 PROS |
| The vault paid | 0.000034266 PROS | 0.000034266 PROS | 0.000034266 PROS | 0.000034265 PROS | 0 PROS |
| Transaction | [0x2ac7…3f99](https://atlantic.pharosscan.xyz/tx/0x2ac7960e1aa3b775008e074a90d06348e751c979daccd4b2f4a6ed82c5ba3f99) | [0x0c62…09b9](https://atlantic.pharosscan.xyz/tx/0x0c6216241547c0bbff15f5ff882a7635d23ff864b859ee75190a6d544c2109b9) | [0x9c3a…ea49](https://atlantic.pharosscan.xyz/tx/0x9c3a2ca2ae3095527130e2c004d6660be610d63372101f9252bad980f35dea49) | [0x0ee4…9e8a](https://atlantic.pharosscan.xyz/tx/0x0ee46b6fd7f3316c5bcc6124797bff8adf559a60d9c8a2d62aff17bbdc1a9e8a) | [0x4729…b384](https://atlantic.pharosscan.xyz/tx/0x4729761c30193b80c30d20891d739fa78bf557e592e003e329d6feb65baab384) |

**7.25 times less quota for the same call.** Pack 05 step 2 and 08a are the same call by the same account, sponsored, with the same gas used (34,266) and the same cost to the vault (0.000034266 PROS). The kit's size reserved 0.00053477 PROS (53,477 x 10 gwei), the advice 0.000073732 PROS (36,866 x 2 gwei). The factor splits into the limit, 53,477 / 36,866 = 1.45, and the fee, 10 gwei / 2 gwei = 5: 1.45 x 5 = 7.25 (the figures are the `reference` block of the size report, which `wontpay size` printed before anything was sent). Most of it is the fee: the price charged was 1 gwei in both, so a max fee of 2 gwei buys the same transaction as 10 gwei. Row 08b shows that the boundary the node reported is the boundary the chain has: 34,266 gas, the lowest limit at which the call succeeds, succeeded and used 34,266.

**One gas below the boundary: the sponsor pays and the quota is used, for a call that fails.** At 34,265 gas `willPay` approved and the call ran out of gas. The transaction was included with status 0, used all 34,265 gas, the sponsor paid 0.000034265 PROS (A's balance did not move), and A's quota fell by 0.00006853 PROS, the whole reservation, 34,265 x 2 gwei. The receipt has 1 log; the only thing that emits before the call is `willPay` (INFERRED: the pack records the count of logs, not their addresses). The node had said so before sending: it answered "out of gas" at that limit while `willPay` approved, and wontpay's check read that as a new outcome, `call-out-of-gas`, with the sponsor paying and the quota used; the pack recorded no difference from that prediction. So a limit that is a little too low is not a harmless refusal: it costs the sponsor's gas and the sender's quota, and the call does nothing. That is why the advice is the boundary plus a margin (2,600 gas here, the floor, since the boundary did not move between the conditions measured) and not the boundary itself. Below where `willPay` approves, the request is refused as in pack 05: at 33,956 gas A paid 0.000033956 PROS (33,956 x 1 gwei) and the quota was unchanged.

What this does not show: the boundary was measured for this one call on this sponsor at one time, with a spread of 0 gas over two conditions; another call or another state can have another boundary, which is why `size` is run for the request and why `prove` asks the node again before it signs. The four rows are one run each.


## Why each refusal happened, from the hash alone

`explain --why` ([`docs/EXPLAIN.md`](docs/EXPLAIN.md)) is given only a transaction hash. It rebuilds the request from the mined transaction, reads the state at the block before it, and asks what the sponsor would have said: willPay asked directly, the node's sponsored simulation with the transaction's own fee fields, the sponsor's own preview where it has one (ChallengeSponsor's `checkPayment` names the decision), the gas diagnosis, the sender's quota, and the app's revert reason. It then compares that with the receipt and with who paid by the balances, and names one cause, or says undetermined with what disagreed. Run on the 11 transactions of this run, it named each cause below, and the cause the scenario was written to provoke is the one it named. The table is [`why.json`](evidence/challenge/why.json), written by `scripts/why.ts` from recorded node answers (`test/fixtures/why-*.json`); this file's generator stops if any row disagrees. Every row was replayed at the block before the transaction's, and no other transaction shared a block with these except one ordinary transfer by another account before 04.2, which touches none of our accounts.

| Step | Transaction | What the scenario provokes | `explain --why` named | Expected (written before the run) | Agree |
|---|---|---|---|---|---|
| [02.1](#pack-02-step-1) | [0x05f0…529c](https://atlantic.pharosscan.xyz/tx/0x05f02b1c154be03e7c59815c2dc332bc3d21e24153dcb1370077ee4cb141529c) | B, the control: served | `none` | `none` | yes |
| [03.1](#pack-03-step-1) | [0xbd1c…f131](https://atlantic.pharosscan.xyz/tx/0xbd1cef113bf61af31306deb36e3fe0680a161535d507397a6bbce29b82def131) | C has no budget, and the payerData naming A changes nothing | `sponsor-refused:InsufficientBudget` | `sponsor-refused:InsufficientBudget` | yes |
| [04.1](#pack-04-step-1) | [0xaf50…04d9](https://atlantic.pharosscan.xyz/tx/0xaf5041ee7e8a9c9ed51d06c7732a57feeaec8586bcd16b59eb18103aa29e04d9) | a target that is not allowed | `sponsor-refused:WrongTarget` | `sponsor-refused:WrongTarget` | yes |
| [04.2](#pack-04-step-2) | [0x0b42…98db](https://atlantic.pharosscan.xyz/tx/0x0b424635f03ec6341a6ae356f3a25b2fad237295d1c3bdb75eafda24c4c998db) | another function of the app | `sponsor-refused:WrongSelector` | `sponsor-refused:WrongSelector` | yes |
| [04.3](#pack-04-step-3) | [0x5f36…3645](https://atlantic.pharosscan.xyz/tx/0x5f36a6058fe65fdfe7eeab66de8a2a28b96a581d7a5220708aa4bd9083243645) | attaches 1 wei | `sponsor-refused:NonZeroValue` | `sponsor-refused:NonZeroValue` | yes |
| [04.4](#pack-04-step-4) | [0x405a…a724](https://atlantic.pharosscan.xyz/tx/0x405a54900a0b13e731903b5450678309b32434cf0fcc96a2c1d425577c92a724) | a gas limit one above the cap | `sponsor-refused:GasLimitTooHigh` | `sponsor-refused:GasLimitTooHigh` | yes |
| [05.1](#pack-05-step-1) | [0x8717…ce82](https://atlantic.pharosscan.xyz/tx/0x8717bcd2dca63ac15398170d3090883af2971146aa8a2780917f5f69aa20ce82) | willPay runs out of gas at 30,000 | `will-pay-out-of-gas` | `will-pay-out-of-gas` | yes |
| [06.1](#pack-06-step-1) | [0x4942…8f55](https://atlantic.pharosscan.xyz/tx/0x4942e1d9270fc267d7e4e51cbbd5bbda806e1a70c0f403afb792442d487e8f55) | the app reverts (ZeroInput) | `app-revert:ZeroInput` | `app-revert:ZeroInput` | yes |
| [08c.1](#pack-08c-step-1) | [0x0ee4…9e8a](https://atlantic.pharosscan.xyz/tx/0x0ee46b6fd7f3316c5bcc6124797bff8adf559a60d9c8a2d62aff17bbdc1a9e8a) | one gas below where the call succeeds | `call-out-of-gas` | `call-out-of-gas` | yes |
| [08d.1](#pack-08d-step-1) | [0x4729…b384](https://atlantic.pharosscan.xyz/tx/0x4729761c30193b80c30d20891d739fa78bf557e592e003e329d6feb65baab384) | below where willPay approves | `will-pay-out-of-gas` | `will-pay-out-of-gas` | yes |
| [08a.1](#pack-08a-step-1) | [0x0c62…09b9](https://atlantic.pharosscan.xyz/tx/0x0c6216241547c0bbff15f5ff882a7635d23ff864b859ee75190a6d544c2109b9) | at the advice of wontpay size: succeeds | `none` | `none` | yes |

What this does not show: that `--why` is right about a transaction whose block holds earlier transactions of the same sender or sponsor (it then says "possibly affected" and does not replay them), or about a sponsor with no preview (it then says only that willPay refused). The declared causes were written down before the runs were explained; they are in `scripts/why.ts`.

## Fee attribution

Every included transaction, from the pack's receipts and readings. The reservation is the request's gas limit times its max fee per gas.

| Step | Outcome, who paid | Gas used x price charged = fee | Sender balance | Vault (sponsor) | Sender's quota | Reservation: limit x max fee | Transaction |
|---|---|---|---|---|---|---|---|
| 02.1 | success, **sponsor** | 34,266 x 1 gwei = 0.000034266 PROS | unchanged | -0.000034266 PROS | -0.00053477 PROS | 53,477 x 10 gwei = 0.00053477 PROS | [0x05f0…529c](https://atlantic.pharosscan.xyz/tx/0x05f02b1c154be03e7c59815c2dc332bc3d21e24153dcb1370077ee4cb141529c) |
| 03.1 | refused, **sender** | 28,980 x 1 gwei = 0.00002898 PROS | -0.00002898 PROS | unchanged | unchanged | 53,477 x 10 gwei = 0.00053477 PROS | [0xbd1c…f131](https://atlantic.pharosscan.xyz/tx/0xbd1cef113bf61af31306deb36e3fe0680a161535d507397a6bbce29b82def131) |
| 04.1 | refused, **sender** | 27,370 x 1 gwei = 0.00002737 PROS | -0.00002737 PROS | unchanged | unchanged | 53,477 x 10 gwei = 0.00053477 PROS | [0xaf50…04d9](https://atlantic.pharosscan.xyz/tx/0xaf5041ee7e8a9c9ed51d06c7732a57feeaec8586bcd16b59eb18103aa29e04d9) |
| 04.2 | refused, **sender** | 27,983 x 1 gwei = 0.000027983 PROS | -0.000027983 PROS | unchanged | unchanged | 53,477 x 10 gwei = 0.00053477 PROS | [0x0b42…98db](https://atlantic.pharosscan.xyz/tx/0x0b424635f03ec6341a6ae356f3a25b2fad237295d1c3bdb75eafda24c4c998db) |
| 04.3 | refused, **sender** | 27,399 x 1 gwei = 0.000027399 PROS | -0.000027399 PROS | unchanged | unchanged | 53,477 x 10 gwei = 0.00053477 PROS | [0x5f36…3645](https://atlantic.pharosscan.xyz/tx/0x5f36a6058fe65fdfe7eeab66de8a2a28b96a581d7a5220708aa4bd9083243645) |
| 04.4 | refused, **sender** | 28,318 x 1 gwei = 0.000028318 PROS | -0.000028318 PROS | unchanged | unchanged | 300,001 x 10 gwei = 0.00300001 PROS | [0x405a…a724](https://atlantic.pharosscan.xyz/tx/0x405a54900a0b13e731903b5450678309b32434cf0fcc96a2c1d425577c92a724) |
| 05.1 | refused, **sender** | 30,000 x 1 gwei = 0.00003 PROS | -0.00003 PROS | unchanged | unchanged | 30,000 x 10 gwei = 0.0003 PROS | [0x8717…ce82](https://atlantic.pharosscan.xyz/tx/0x8717bcd2dca63ac15398170d3090883af2971146aa8a2780917f5f69aa20ce82) |
| 05.2 | success, **sponsor** | 34,266 x 1 gwei = 0.000034266 PROS | unchanged | -0.000034266 PROS | -0.00053477 PROS | 53,477 x 10 gwei = 0.00053477 PROS | [0x2ac7…3f99](https://atlantic.pharosscan.xyz/tx/0x2ac7960e1aa3b775008e074a90d06348e751c979daccd4b2f4a6ed82c5ba3f99) |
| 06.1 | app-revert, **sponsor** | 34,233 x 1 gwei = 0.000034233 PROS | unchanged | -0.000034233 PROS | -0.0015 PROS | 150,000 x 10 gwei = 0.0015 PROS | [0x4942…8f55](https://atlantic.pharosscan.xyz/tx/0x4942e1d9270fc267d7e4e51cbbd5bbda806e1a70c0f403afb792442d487e8f55) |
| 06.2 | success, **sender** | 36,865 x 1 gwei = 0.000036865 PROS | -0.000036865 PROS | not read (nothing sponsored) | -0.00053477 PROS | 150,000 x 10 gwei = 0.0015 PROS | [0x5d25…3b3b](https://atlantic.pharosscan.xyz/tx/0x5d25772d38a6ee48fc81ea5672fe65d482bfd0676aaeab038a0149efdc4d3b3b) |
| 06.3 | success, **sponsor** | 34,266 x 1 gwei = 0.000034266 PROS | unchanged | -0.000034266 PROS | -0.00053477 PROS | 53,477 x 10 gwei = 0.00053477 PROS | [0x8db3…d355](https://atlantic.pharosscan.xyz/tx/0x8db355a3c05427ce7af45eaa7d87dacaa7a6a182a51e117e3db757499bb9d355) |
| 08a.1 | success, **sponsor** | 34,266 x 1 gwei = 0.000034266 PROS | unchanged | -0.000034266 PROS | -0.000073732 PROS | 36,866 x 2 gwei = 0.000073732 PROS | [0x0c62…09b9](https://atlantic.pharosscan.xyz/tx/0x0c6216241547c0bbff15f5ff882a7635d23ff864b859ee75190a6d544c2109b9) |
| 08b.1 | success, **sponsor** | 34,266 x 1 gwei = 0.000034266 PROS | unchanged | -0.000034266 PROS | -0.000068532 PROS | 34,266 x 2 gwei = 0.000068532 PROS | [0x9c3a…ea49](https://atlantic.pharosscan.xyz/tx/0x9c3a2ca2ae3095527130e2c004d6660be610d63372101f9252bad980f35dea49) |
| 08c.1 | call-out-of-gas, **sponsor** | 34,265 x 1 gwei = 0.000034265 PROS | unchanged | -0.000034265 PROS | -0.00006853 PROS | 34,265 x 2 gwei = 0.00006853 PROS | [0x0ee4…9e8a](https://atlantic.pharosscan.xyz/tx/0x0ee46b6fd7f3316c5bcc6124797bff8adf559a60d9c8a2d62aff17bbdc1a9e8a) |
| 08d.1 | refused, **sender** | 33,956 x 1 gwei = 0.000033956 PROS | -0.000033956 PROS | unchanged | unchanged | 33,956 x 2 gwei = 0.000067912 PROS | [0x4729…b384](https://atlantic.pharosscan.xyz/tx/0x4729761c30193b80c30d20891d739fa78bf557e592e003e329d6feb65baab384) |

1. **The explorer shows a fee on B's control but not who paid it.** This is what the explorer's page for the transaction showed when it was opened; the page is not recorded in the pack. The pack settles it: B's balance is 0.019979 PROS before and after, and the vault fell by 0.000034266 PROS, the gas used 34,266 x the price charged 1 gwei. The sponsor paid.
2. **B's quota was charged 0.00053477 PROS, which is 53,477 x 10 gwei, while the vault paid 0.000034266 PROS, which is gas used x the price charged.** Read after the transaction, at block 34313241, the quota is still down by the whole reservation, 15.6 times what the sponsor paid. The app revert in [06.1](#pack-06-step-1) and the direct call in [06.2](#pack-06-step-2) show the same.
3. **The receipt's `payer` field names the sponsor on all 14 receipts of sponsored-type transactions, including the 7 refused steps, where the sender paid.** Example: [05.1](#pack-05-step-1), [0x8717…ce82](https://atlantic.pharosscan.xyz/tx/0x8717bcd2dca63ac15398170d3090883af2971146aa8a2780917f5f69aa20ce82), receipt `payer` 0xfa219F1493D5ee63cEbC266327E40F0A299D431B, while A's balance went from 0.01986793 PROS to 0.01983793 PROS. So attribution rests on the sender's balance and the vault readings, and `decidedBy` says which ("balances" for a refusal, "receipt" where a receipt settles it); the field is recorded as the node gives it.

<a id="pack-07-notes"></a>

## Pack 07: a request the node turns away

[Pack 07](#pack-07-step-1) sends C's request with a max fee of 21 gwei, above the vault's maximum gas price of 20 gwei (the pack's words for the check before signing: "maxFeePerGas 21 gwei, vault maximum 20 gwei"). The pack recorded the node's answer to the send, verbatim:

> `{"code":-32600,"message":"errcode: 165, errmsg: TX_SPONSOR_GASPRICE_TOO_HIGH"}`

The transaction was never included (its receipt is null, and its signed bytes are not kept because they are not on chain). Nobody paid: C's balance is 0.01981637 PROS before and after, its quota is unchanged, and A and B held. `verify` says of this row: "For a step that was not included, the chain shows only that nothing happened. The node message in the pack cannot be re-derived."

Not in the pack: when the bid was sent, `prove` reported in the terminal that the node still listed the transaction as pending, and that line was not saved (packs made by `prove` from now on keep such notes in the step). When `verify` looked the hash up afterwards, on 2026-12-10, the node answered null (recorded in `test/fixtures/verify-challenge-free-rejection.json`). Neither changes the result: no block holds the transaction and no balance moved. This run is last because C sends every commitment: a bid held pending would otherwise have blocked C's nonce for the runs after it.

## Snapshots, and what the senders paid

Three snapshots of the accounts and the sponsor: at block 34312425 (2026-12-10T10:51:13.343Z), before the first run, from [`initial.json`](evidence/challenge/initial.json); at block 34315703 (2026-12-10T11:51:10.459Z), after packs 02 to 07, from [`final.json`](evidence/challenge/final.json); and at block 34333687 (2026-12-10T16:23:19.992Z), after pack 08, from [`after-08.json`](evidence/challenge/after-08.json).

| Account | Address | Quota at the start | After packs 02 to 07 | After pack 08 | Change in all |
|---|---|---|---|---|---|
| A | `0xbC90048754D1De57D46b6A74dab2D39E4d68Fe37` | 0.02 PROS | 0.01689569 PROS | 0.016684896 PROS | -0.003315104 PROS |
| B | `0xB04977D980649AF3Ee1C53171980Bbfa281b3900` | 0.01 PROS | 0.00946523 PROS | 0.00946523 PROS | -0.00053477 PROS |
| C | `0xc4A8bd7E88F27C4d1DF214BDC3464e2dDf00A56a` | 0 PROS | 0 PROS | 0 PROS | unchanged |

| Account | Balance at the start | After packs 02 to 07 | After pack 08 | Change in all |
|---|---|---|---|---|
| A | 0.019979 PROS | 0.019801065 PROS | 0.019678049 PROS | -0.000300951 PROS |
| B | 0.019979 PROS | 0.019979 PROS | 0.019979 PROS | unchanged |
| C | 0.019979 PROS | 0.01981637 PROS | 0.01981637 PROS | -0.00016263 PROS |

The sponsor's vault held 409.997842133 PROS at the start, 409.997533838 PROS after packs 02 to 07 and 409.997225544 PROS after pack 08. It fell by 0.000308295 PROS in the first interval, of which 0.000137031 PROS is the fees of the sponsor-paid transactions above, and by 0.000308294 PROS in the second, of which 0.000102797 PROS is the fees of the three sponsor-paid transactions of pack 08. The vault is shared with everyone who uses the sponsor, and a fall attributes nothing by itself: the sponsor's own events show that the rest of the whole fall came in windows where other senders reserved quota ([Watching the pool](#watching-the-pool)), and what those senders paid stays inferred.

**Total paid by the senders: 0.000463581 PROS.** In packs 02 to 07, A paid 0.000177935 PROS in 6 steps (the refusals and the direct call), B paid nothing (it sent no commitment), and C paid 0.00016263 PROS: 6 commitments and 1 refused step. In pack 08, A paid 0.000123016 PROS: 4 commitments (A sent them, not C) and the refused step 08d.1; B and C paid nothing. These are summed from the receipts and equal the balance differences of the snapshots, to the wei. B sent one transaction in all, its control, and no commitment. The quota used by sponsored transactions was 0.00310431 PROS of A's and 0.00053477 PROS of B's in packs 02 to 07, and 0.000210794 PROS of A's in pack 08 (the three sponsored rows' reservations); quota is not money the senders held.

## Watching the pool

The sponsor's vault is shared, so a fall does not say whose it is. `wontpay monitor` reads it without a key ([`docs/MONITOR.md`](docs/MONITOR.md)), and its window mode reads a past span from pinned reads: the locked balance every 1,000 blocks, the registry's events for the sponsor, and the sponsor's own `QuotaReserved` events. Over the span of the snapshots above, blocks 34,312,425 to 34,333,687 (22 windows of 1,000 blocks, the last shorter), the result is [`monitor-window.json`](evidence/challenge/monitor-window.json), made by `scripts/monitor-window.ts` from a recording of the public node (69 requests) and the receipts of the packs; `node scripts/monitor-window.ts --check` says whether it is current.

The vault fell by 0.000616589 PROS, in 8 of the 22 windows. **0.000239828 PROS of that is the fees of our sponsor-paid transactions**, summed from their receipts and equal, to the wei, to the sponsored fees of the two intervals above; **the other 0.000376761 PROS fell in exactly 4 windows**, the ones where the fall is above our fees:

| Blocks | The vault fell | Our sponsor-paid fees | The rest | Reservations by us | Reservations by others |
|---|---|---|---|---|---|
| 34,312,426 to 34,313,425 | 0.000034266 PROS | 0.000034266 PROS | 0 PROS | 1 | 0 |
| 34,313,426 to 34,314,425 | 0.000034266 PROS | 0.000034266 PROS | 0 PROS | 1 | 0 |
| 34,314,426 to 34,315,425 | 0.000239763 PROS | 0.000068499 PROS | 0.000171264 PROS | 3 | 5 |
| 34,317,426 to 34,318,425 | 0.000068499 PROS | 0 PROS | 0.000068499 PROS | 0 | 2 |
| 34,318,426 to 34,319,425 | 0.000068499 PROS | 0 PROS | 0.000068499 PROS | 0 | 2 |
| 34,325,426 to 34,326,425 | 0.000068499 PROS | 0 PROS | 0.000068499 PROS | 0 | 2 |
| 34,331,426 to 34,332,425 | 0.000068532 PROS | 0.000068532 PROS | 0 PROS | 2 | 0 |
| 34,332,426 to 34,333,425 | 0.000034265 PROS | 0.000034265 PROS | 0 PROS | 1 | 0 |

In those 4 windows the sponsor's own events show **11 reservations by 10 other senders**. No other window has a reservation by anyone but us (our own transactions emitted 8, the sponsored ones and the direct `willPay` call of [06.2](#pack-06-step-2)). The registry logged **no deposit, withdrawal, claim or cap change** for this sponsor in any of the 22 windows: it logged no event at all that names the sponsor as its first indexed argument, which is how the registry's `Locked` and `MaxGasPriceSet` events carry it.

What this does not show. Who the other senders are: no address is kept here or in the file. What they paid: their receipts were not read, so that the rest is their fees is an inference (11 reservations and 0.000376761 PROS is 34,251 gas at 1 gwei each on average, near our own 34,233 to 34,266); the events show that others reserved and when, not what was charged. A registry event that did not name the sponsor as its first indexed argument would not have been seen; the withdrawal and claim events have not been observed on this chain, so their shape is not verified. That the vault will not run down: a window that fell says nothing about the next, and the monitor states no distance to the water level because the chain does not let anyone read it. What the node would admit now: the window mode makes no admission probe, which judges the head and not a past block.


## The fee decision

Every sponsored request is signed with an explicit max fee per gas of 10 gwei, the kit's figure, and a tip of 0; the scenario files write it out, so the node's gas price when sending cannot change it. The gas limits are the kit's: 53,477 for `run(1)` (the node's estimate 44,564 times 1.2, rounded up) and 150,000 for the reverting `run(0)`. The kit's fee rule (the larger of 1 gwei and the node's gas price, which was 10 gwei) is from its source, read and not run, and not in the packs. The one exception among packs 02 to 07 is the bid of [pack 07](#pack-07-step-1) at 21 gwei, meant to be refused. The four sizing packs of pack 08 are the other exception, on purpose: their limits are what `wontpay size` advised and its boundaries (36,866, 34,266, 34,265 and 33,956 gas), and their max fee is 2 gwei, the rule `size` applies (twice the base fee, in whole gwei), with a tip of 0.

## Reproduce without a key

Nothing below needs a key or funds, and nothing is sent. From a fresh clone: `npm ci`, `npm run build`, then

```
node dist/cli/main.js verify evidence/challenge/02-control-b
node dist/cli/main.js verify evidence/challenge/03-identity
node dist/cli/main.js verify evidence/challenge/04-isolation
node dist/cli/main.js verify evidence/challenge/05-gas
node dist/cli/main.js verify evidence/challenge/06-accounting
node dist/cli/main.js verify evidence/challenge/07-free-rejection
node dist/cli/main.js verify evidence/challenge/08a-sizing-advice
node dist/cli/main.js verify evidence/challenge/08b-sizing-boundary
node dist/cli/main.js verify evidence/challenge/08c-sizing-out-of-gas
node dist/cli/main.js verify evidence/challenge/08d-sizing-refused
node dist/cli/main.js verify evidence/rehearsal/faucet-race-unguarded
node dist/cli/main.js verify evidence/rehearsal/faucet-race-guarded
node dist/cli/main.js check scenarios/challenge-sponsor.yaml
node dist/cli/main.js check scenarios/challenge-sponsor-gas.yaml
npm run reproduce
```

`npm run reproduce` does all of this for every pack and bundled file in one run, and asks the node for the boundaries of [`scenarios/challenge-sponsor-size.yaml`](scenarios/challenge-sponsor-size.yaml) again, failing with the block and the numbers if the chain has moved; `npm run reproduce -- --quick` runs the two race packs, two other rehearsal packs, the demos, and packs 02 and 05.

## What is and is not in this repository

No private key, token or environment value is in this repository. The packs hold signed transactions, hashes and public readings only. The owner's leak check, run over the whole working tree before publication, is what confirms it; its result is not part of this file. A pack shows that its plan existed before its transactions, not that no other run was made.
