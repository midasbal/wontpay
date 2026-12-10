# Sizing a request

`wontpay size` finds the lowest gas limit at which the node says a sponsored request succeeds and
the sponsor pays, adds a margin, picks the max fee that goes with it, and prints what that reserves
of the sender's quota next to what the starter kit would reserve. It asks the node questions and
sends nothing. It never says a send is safe: it says what the node answered at one block, and what
it did not cover.

```
node dist/cli/main.js size scenarios/challenge-sponsor-size.yaml
node dist/cli/main.js size --from 0xbC90...Fe37 --to 0x8C8b...0983 --sponsor 0xfa21...431B \
    --data 0xa444f5e9...01
```

From a scenario file it takes the one sponsored step of the file, or the one expected to succeed, or
the step named by `--step <n>`. From flags it takes `--from`, `--to`, `--sponsor` and optionally
`--data`, `--value` and `--payer-data`. Other options: `--max-fee <amount>`, `--margin <gas>`,
`--no-window`, `--block <number>`, `--json`. The output ends with a fragment to paste into the step:

```
    gas: 36866
    maxFeePerGas: "2 gwei"
```

Exit codes: 0 sized, 1 no limit shown to work, or the answer is not a threshold in the limit, or the
sponsor does not reserve by the limit (no advice), 2 usage, 3 cannot judge (the base fee is above the
vault's cap, the sender does not exist, the node turns the request away at every limit, the endpoint
fails the self-test), 4 the endpoint failed.

## What it asks

The predicate is the node's sponsored simulation (`eth_call`, type `0x53`, the `maxFeePerGas` form
with the request's own fee), at one pinned block, with a gas limit under test. "Succeeds" means the
call answers success; for a request that reverts in the app at every limit (`run(0)` on the reference
app), it means the app's own revert, which is what the sponsor is charged for.

1. **Range.** From the intrinsic cost of the request (21,000 plus its data, [PREFLIGHT.md](PREFLIGHT.md#the-gas-limit))
   up to the node's own estimate; if the estimate does not succeed, twice that. Where the sender's
   quota allows fewer gas than that, up to what it allows.
2. **Bisection.** The invariant is "the limit below fails, the limit above succeeds", about 15
   questions for the range of `run(1)`.
3. **Window.** The lowest limit at which `willPay` approves, which can be below the lowest limit at
   which the call succeeds: between the two the node answers "out of gas" (the sponsor approved and the
   call ran out of gas), below the first it answers a revert with no reason. About 14 more questions;
   `--no-window` skips them, and the cost of a limit that is too low is then bounded by the success
   boundary instead.
4. **Spread.** The boundary is asked again with the access list the node itself builds for the call
   (warm accounts) and at a later block. The largest difference is the observed spread.
5. **Spot checks** above the boundary: the advised limit, 1.5 times and twice it, and the sponsor's
   own cap when it has one (`maxGasLimitPerTx()`). A failure below a success is a hole: the answer is
   not a threshold in the limit, status `not-monotone`, and no limit is advised. A run of failures that
   reaches the top is a cap, not a hole, and is reported as one.
6. **Gain.** The sponsor's quota is simulated before and after the same request at two limits, in one
   call. If it moves in proportion to the limit, a smaller limit saves quota (`yes`), at the rate the
   report names. If it is the same at both limits, a smaller limit saves nothing and only adds the
   risk of a refusal: the advice is replaced by that sentence (`no gain`). If the quota cannot be read
   or does not scale, nothing is claimed (`unknown`).

About 60 requests with the window search, 45 without it. The spot checks and the gain reading are a
sample of the limits above the boundary, not a proof about all of them.

## The margin

`margin = max(observed spread, 2,600 gas)`; `--margin <gas>` replaces the rule and the output says so.

The observed spread was **0 gas** on ChallengeSponsor and on FaucetSponsor in every condition tried
while the rule was designed (measured at block 34,324,118, see `notes/sizing-design-01.md`): fees of
1, 2, 10 and 20 gwei, a different sender, a fresh sender, a zero balance, a quota equal to the
reservation, one above it and 2^200, a warm access list, and blocks 1, 1,000 and 20,000 before the pinned
one and a later one. The boundary moves only with the call data (+372 gas for `run(2^256-1)` over `run(1)`) and the
payer data (+1,040 for 65 bytes), 16 gas for each non-zero byte.

The floor is not a measurement. 2,600 gas is one cold account access under the usual EVM schedule, the
largest single step a path that does not write could gain between simulation and inclusion. Its cost
is small next to a refusal: 2,600 gas at 2 gwei reserves 0.0000052 PROS of quota, while a limit one
gas below the approval boundary costs the sender 0.000033956 PROS of its own balance and the call.

## The max fee

`maxFeePerGas = min(2 x base fee, the vault's maximum gas price)`, rounded up to a whole gwei;
`maxPriorityFeePerGas` is the step's own (0). The price charged is the base fee, so a higher max fee
costs the sponsor nothing; it keeps the transaction includable if the base fee rises before inclusion.
It does set aside more quota where the sponsor reserves by the max fee (ChallengeSponsor does).

- A base fee above the vault's cap: the node turns the request away at any limit, so there is no advice.
- A max fee given with `--max-fee` below 1.25 times the base fee: a warning with the numbers. Below the
  base fee the transaction cannot be included until the base fee falls, and while it waits it holds the
  sender's nonce. How this node treats such a transaction was not observed, and its simulation does not
  warn: a max fee of 0.5 gwei and of 1 wei both simulated as success.
- A max fee above the vault's cap: the node turns the request away (errcode 165); a warning.
- A sender whose quota is below the reservation: the report says so and gives the largest limit the
  quota allows (quota divided by the max fee).

## What it found

ChallengeSponsor, `run(1)` from A, base fee 1 gwei, block 34,327,190 (a live run through the request
logger, `notes/sizing-01.md`):

| Limit | The node answers |
|---|---|
| below 33,957 | a revert with no reason: `willPay` runs out of gas, the request is refused and the sender pays |
| 33,957 to 34,265 | "out of gas": `willPay` approves, the call does not finish |
| 34,266 and up | success; the same up to the sponsor's cap of 300,000, and 300,001 is refused |

Advice: `gas: 36866` (34,266 plus 2,600) at `maxFeePerGas: "2 gwei"`, reserving 0.000073732 PROS. The
starter kit's own sizing of the same request is 53,477 gas (the estimate, 44,564, plus a fifth) at the
node's gas price of 10 gwei, reserving 0.00053477 PROS: 7.25 times more, 1.45 from the limit and 5 from
the fee. On chain the request used 34,266 gas (packs 02, 05 and 06 under `evidence/challenge/`).

FaucetSponsor, a transfer to itself: succeeds from 59,209 gas, with no window (every lower limit is a
revert with no reason), advice 61,809 gas at 2 gwei. The simulated quota there follows the limit times
the **price charged** (the base fee), not the max fee, so the same sizing reserves 0.000061809 PROS and
the kit's would reserve about 1.47 times as much, not 7.25. Whether the sponsor does the same on
chain with a max fee above the base fee has not been seen, and the report says so: the larger figure,
limit times max fee, is the most it could set aside.

## What the output does not cover

Each of these is printed with the result.

- **The floor is not a measurement.** The spread measured was 0; the margin is 2,600 because a
  precaution is cheap, not because 2,600 was observed.
- **A first write to an empty storage slot** costs 20,000 gas under the usual schedule. If another
  transaction can cause that before this one is included, the boundary can move by that much.
- **A different input** has its own boundary: `run(0)` and `run(1)` differ by 33 gas, and the data and
  payer data move it by 16 gas a non-zero byte.
- **A sponsor or app that changes** after the pinned block is not seen.
- **Simulation only.** Nothing was sent. The node's reading of the stretch between approval and success
  ("out of gas", included and failed, quota reserved) was not seen on chain.
- **Other transactions** that land first, and the order at inclusion, are not modelled.
- **Where `willPay` starts to approve** is inferred from the answers, not read from the sponsor.

## The cost of being wrong

For `run(1)`, at 1 gwei charged and 2 gwei max fee:

- **Too low, below 33,957:** refused. The sender pays up to 33,956 gas x 1 gwei = 0.000033956 PROS
  from its own balance; the call does not run; the quota is unchanged.
- **Just low, 33,957 to 34,265:** the sponsor approves and the call runs out of gas. By the node's
  reading the request is included and failed, the quota reserved is up to 0.00006853 PROS, and the
  sponsor pays up to 0.000034265 PROS for nothing done. Inferred, not seen on chain.
- **Too high:** nothing fails. Each 1,000 gas above the need sets aside 0.000002 PROS more of the quota
  at 2 gwei, and it is not returned.

## Library

```ts
import { createRpc, sizeGas } from 'wontpay';

const report = await sizeGas(createRpc(), { from, to, data, value: 0n, payer: sponsor }, {
  block, maxFeePerGas, margin, window: true,
});
report.status;                  // 'sized' | 'no-limit-works' | 'not-monotone' | 'unavailable'
report.boundary;                // intrinsic, lowestApproved, lowestSuccess, callKind, estimate
report.margin;                  // observed, floor, applied, source, conditions
report.advice;                  // gasLimit, maxFeePerGas, maxPriorityFeePerGas, reservation, or null
report.reference;               // the kit's sizing of the same request, and the ratio
report.gain;                    // kind 'yes' | 'no' | 'unknown', rate and basis when yes
report.costOfError, report.notes, report.requests;
```

Also exported: `feeRule`, `marginRule`, `MARGIN_FLOOR`, `readGain`. The modules are under
`src/core/size/`; the text output is `src/cli/render-size.ts`.

## Checking the rows of a sizing

`check` predicts the rows around the boundary, so that `prove` can send them and `verify` can read them
back: at the advice and at the boundary `success`, one gas below it `call-out-of-gas` (the sponsor
approves, the call runs out of gas, status 0, the sponsor pays, the quota is used), and below where
`willPay` approves `refused`. The `call-out-of-gas` prediction comes from the node's "out of gas"
answer and the specification. It was not seen on chain when it was written: the first send of such a
row is the test, and a chain that disagrees (status 1, a different payer, no quota reserved, less than
the whole limit used) is recorded as a mismatch, never edited away.

At the exact success boundary the ordered simulation spends a few gas of its own and sees the call run
out of gas where the node does not. For a step on its own (`order: independent`, or a single step) the
quota of that step is then read from what `willPay` wrote, and the report says so in a note; in a
`sequential` file with several steps the step stays undetermined.

**Why the rows of a sizing are not one sequential file.** `prove` sends only `order: sequential`
files, and the ordered simulation runs every step inside one `eth_call`. That is one transaction for
the node, so a storage slot or account an earlier step touched is already warm for the next, and a
call at its exact limit can come out cheaper than as a separate transaction. Observed on
`ChallengeSponsor.run(1)`: asked after the rows at 36,866 and 34,266 gas, the ordered simulation saw
34,265 gas succeed, where the same request on its own runs out of gas (the verdict then reads
"depends on earlier steps" and does not match). The cause (warm access) is inferred, not isolated.
Measuring the driver's own shortfall at 34,266 and making it up (85 gas there) fixed that one row but
not this one, so it was not kept. A sizing pack is therefore four packs of one step each, every
one judged from its own state and re-checked by `prove` before it is signed.
