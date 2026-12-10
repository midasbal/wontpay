# Submission proof: wontpay on the ChallengeSponsor

**Track 2, Preflight Guard.** On the organizers' ChallengeSponsor, our accounts A, B and C sent 12 transactions in 6 runs, each after publishing a hash of its plan on chain; 11 are on chain, 1 was turned away by the node, and `verify` re-derives every result from the chain without a key. The headline: at 30,000 gas the sponsor's own preview said Approved, wontpay said before sending that `willPay` runs out of gas and the sender pays, and the chain agreed (status 0, all 30,000 gas used, A's balance down 0.00003 PROS, A's quota unchanged). B's control was sponsored cleanly, and the refusals, the app revert, the reservation and the bid above the vault cap behaved as described below; nothing here is claimed as a vulnerability.

Nothing in this file is typed in by hand: `scripts/submission-proof.ts` in the repository writes it from the evidence packs in [`evidence/challenge`](evidence/challenge/), and a test fails if the file and the packs disagree. Network: Pharos Atlantic testnet, chain 688689; blocks 34313232 to 34315259.

| | Address |
|---|---|
| **Account B**, the control (it sends one transaction in all) | `0xB04977D980649AF3Ee1C53171980Bbfa281b3900` |
| ChallengeSponsor, the organizers' sponsor | `0xfa219F1493D5ee63cEbC266327E40F0A299D431B` |
| ReferenceApp, the call target | `0x8C8bd92385A2945b1C9Dc3e6E33b4b24E09c0983` |
| Account A, the account that is tried | `0xbC90048754D1De57D46b6A74dab2D39E4d68Fe37` |
| Account C, no budget; it also sends every commitment | `0xc4A8bd7E88F27C4d1DF214BDC3464e2dDf00A56a` |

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

## Expected behaviour and discrepancies

**Expected protocol behaviour.** Each of these is how the protocol and this sponsor are meant to work, and the packs show it:

- A refused request is included and its sender pays, the quota untouched: 6 of them, 03.1, 04.1 to 04.4 and 05.1.
- An approved call that reverts is charged to the sponsor and still uses the quota: [06.1](#pack-06-step-1).
- The reservation, gas limit times max fee, is not returned: [02.1](#pack-02-step-1), and [fee attribution](#fee-attribution).
- A direct `willPay` call is an ordinary transaction that its sender pays, and it still uses the caller's own quota: [06.2](#pack-06-step-2).
- A request naming another account in `payerData` is refused and the named account's quota does not move: [03.1](#pack-03-step-1).
- A request above the vault's maximum gas price is turned away by the node and costs nobody anything: [07.1](#pack-07-step-1).

**Not as expected, or not as one would expect.** None of these is a protocol or security issue, and none is claimed as one:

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

1. **The explorer shows a fee on B's control but not who paid it.** This is what the explorer's page for the transaction showed when it was opened; the page is not recorded in the pack. The pack settles it: B's balance is 0.019979 PROS before and after, and the vault fell by 0.000034266 PROS, the gas used 34,266 x the price charged 1 gwei. The sponsor paid.
2. **B's quota was charged 0.00053477 PROS, which is 53,477 x 10 gwei, while the vault paid 0.000034266 PROS, which is gas used x the price charged.** Read after the transaction, at block 34313241, the quota is still down by the whole reservation, 15.6 times what the sponsor paid. The app revert in [06.1](#pack-06-step-1) and the direct call in [06.2](#pack-06-step-2) show the same.
3. **The receipt's `payer` field names the sponsor on all 10 receipts of sponsored-type transactions, including the 6 refused steps, where the sender paid.** Example: [05.1](#pack-05-step-1), [0x8717…ce82](https://atlantic.pharosscan.xyz/tx/0x8717bcd2dca63ac15398170d3090883af2971146aa8a2780917f5f69aa20ce82), receipt `payer` 0xfa219F1493D5ee63cEbC266327E40F0A299D431B, while A's balance went from 0.01986793 PROS to 0.01983793 PROS. So attribution rests on the sender's balance and the vault readings, and `decidedBy` says which ("balances" for a refusal, "receipt" where a receipt settles it); the field is recorded as the node gives it.

<a id="pack-07-notes"></a>

## Pack 07: a request the node turns away

[Pack 07](#pack-07-step-1) sends C's request with a max fee of 21 gwei, above the vault's maximum gas price of 20 gwei (the pack's words for the check before signing: "maxFeePerGas 21 gwei, vault maximum 20 gwei"). The pack recorded the node's answer to the send, verbatim:

> `{"code":-32600,"message":"errcode: 165, errmsg: TX_SPONSOR_GASPRICE_TOO_HIGH"}`

The transaction was never included (its receipt is null, and its signed bytes are not kept because they are not on chain). Nobody paid: C's balance is 0.01981637 PROS before and after, its quota is unchanged, and A and B held. `verify` says of this row: "For a step that was not included, the chain shows only that nothing happened. The node message in the pack cannot be re-derived."

Not in the pack: when the bid was sent, `prove` reported in the terminal that the node still listed the transaction as pending, and that line was not saved (packs made by `prove` from now on keep such notes in the step). When `verify` looked the hash up afterwards, on 2026-12-10, the node answered null (recorded in `test/fixtures/verify-challenge-free-rejection.json`). Neither changes the result: no block holds the transaction and no balance moved. This run is last because C sends every commitment: a bid held pending would otherwise have blocked C's nonce for the runs after it.

## Snapshots, and what the senders paid

Initial snapshot at block 34312425 (2026-12-10T10:51:13.343Z), final at block 34315703 (2026-12-10T11:51:10.459Z), from [`initial.json`](evidence/challenge/initial.json) and [`final.json`](evidence/challenge/final.json):

| Account | Address | Quota at the start | Quota at the end | Change | Balance at the start | Balance at the end | Change |
|---|---|---|---|---|---|---|---|
| A | `0xbC90048754D1De57D46b6A74dab2D39E4d68Fe37` | 0.02 PROS | 0.01689569 PROS | -0.00310431 PROS | 0.019979 PROS | 0.019801065 PROS | -0.000177935 PROS |
| B | `0xB04977D980649AF3Ee1C53171980Bbfa281b3900` | 0.01 PROS | 0.00946523 PROS | -0.00053477 PROS | 0.019979 PROS | 0.019979 PROS | unchanged |
| C | `0xc4A8bd7E88F27C4d1DF214BDC3464e2dDf00A56a` | 0 PROS | 0 PROS | unchanged | 0.019979 PROS | 0.01981637 PROS | -0.00016263 PROS |

The sponsor's vault held 409.997842133 PROS at the start and 409.997533838 PROS at the end: it fell by 0.000308295 PROS, of which 0.000137031 PROS is the fees of the sponsor-paid transactions above. The vault is shared with everyone who uses the sponsor, so the rest is most likely other users (our reading), and the fall attributes nothing by itself.

**Total paid by the senders: 0.000340565 PROS.** A paid 0.000177935 PROS in 6 steps (the refusals and the direct call), B paid nothing (it sent no commitment), and C paid 0.00016263 PROS: 6 commitments and 1 refused step. These are summed from the receipts and equal the balance differences of the two snapshots, to the wei. The quota used by sponsored transactions was 0.00310431 PROS of A's and 0.00053477 PROS of B's; quota is not money the senders held.

## The fee decision

Every sponsored request is signed with an explicit max fee per gas of 10 gwei, the kit's figure, and a tip of 0; the scenario files write it out, so the node's gas price when sending cannot change it. The gas limits are the kit's: 53,477 for `run(1)` (the node's estimate 44,564 times 1.2, rounded up) and 150,000 for the reverting `run(0)`. The kit's fee rule (the larger of 1 gwei and the node's gas price, which was 10 gwei) is from its source, read and not run, and not in the packs. The one exception is the bid of [pack 07](#pack-07-step-1) at 21 gwei, meant to be refused.

## Reproduce without a key

Nothing below needs a key or funds, and nothing is sent. From a fresh clone: `npm ci`, `npm run build`, then

```
node dist/cli/main.js verify evidence/challenge/02-control-b
node dist/cli/main.js verify evidence/challenge/03-identity
node dist/cli/main.js verify evidence/challenge/04-isolation
node dist/cli/main.js verify evidence/challenge/05-gas
node dist/cli/main.js verify evidence/challenge/06-accounting
node dist/cli/main.js verify evidence/challenge/07-free-rejection
node dist/cli/main.js check scenarios/challenge-sponsor.yaml
node dist/cli/main.js check scenarios/challenge-sponsor-gas.yaml
npm run reproduce
```

`npm run reproduce` does all of this for every pack and bundled file in one run; `npm run reproduce -- --quick` runs the rehearsal packs, the demos, and packs 02 and 05.

## What is and is not in this repository

No private key, token or environment value is in this repository. The packs hold signed transactions, hashes and public readings only. The owner's leak check, run over the whole working tree before publication, is what confirms it; its result is not part of this file. A pack shows that its plan existed before its transactions, not that no other run was made.
