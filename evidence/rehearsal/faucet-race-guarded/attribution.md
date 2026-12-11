# Attribution: FaucetSponsor race, two requests in flight, with the guard

Chain 688689, sponsor `0x0873E89858D3B08da1B7Bd63a8846a12FfdB1356`, scenario `/root/pharos-gasless/m4/guard/faucet-race-guarded.yaml`.

The plan and the starting state hash to `0x38fcbfb08f9ef237e14e0df1d71f9cf201161e38382aaa48ffb8457e1c1e7acb`. That hash was published in transaction `0x0f73cc8d4833f9ebcc715ead56f46bbb183f7ad7ea2c198dbc7c394cf3f17c64` (block 34395944), before any step below was sent.

| # | Step | Predicted | On chain | Matches |
|---|---|---|---|---|
| 1 | first request | success, sponsor pays | success, sponsor pays | yes |
| 2 | the same request, held by the guard | refused, sender pays | held by the guard, nothing sent |  |

## 1. first request

- Transaction `0x83a8f16b956fbdcba99f7168a80565bdbebace60d39eee57732510dc948a39b3`
- Block 34395968, status 1, 1 log(s), gas used 41630
- Receipt `payer` field: `0x0873E89858D3B08da1B7Bd63a8846a12FfdB1356` (it repeats the transaction and does not show who paid)
- Sender balance: unchanged
- Sponsor vault: -0.00004163 PROS (block reconciliation: matches; the vault is shared, so this alone attributes nothing)
- Sender quota: -0.006 PROS
- Verdict decided by: receipt

## 2. the same request, held by the guard (held by the guard)

- Nothing was signed or sent: no transaction exists for this step.
- Judged at block 34395946, read once before the first send of the run (a burst); the guard said hold (in-flight), assuming the worst order.
- Step 1 (`0x83a8f16b956fbdcba99f7168a80565bdbebace60d39eee57732510dc948a39b3`) was in flight at that block.
- The hold came from the ledger: at block 34395946 the allowance read was 0.01 PROS, which covers this request alone (it needs 0.006 PROS), but step 1, not yet included at that block, may reserve up to 0.006 PROS, which leaves 0.004 PROS.

## What this does not show

- The commitment shows that this plan existed before these transactions. It does not show that no other run was made and left out.
- The node answers recorded just before each signature are not part of the commitment.
- A step the guard held leaves no transaction, and a missing transaction proves nothing alone. `guard.json` records what the guard read and decided; `verify` reads it again from the chain. Nothing here shows that no other run was made.
