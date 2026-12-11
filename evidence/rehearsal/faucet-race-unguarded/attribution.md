# Attribution: FaucetSponsor race, two requests in flight, no guard

Chain 688689, sponsor `0x0873E89858D3B08da1B7Bd63a8846a12FfdB1356`, scenario `/root/pharos-gasless/m4/guard/faucet-race-unguarded.yaml`.

The plan and the starting state hash to `0xb265e68bb23e700f472b2b840be265fb6aab8d6ce5638cdd2ed5462ff077b297`. That hash was published in transaction `0xcfe035b1b7d98cc8aa52e3ebacf3b7baad966367c46151a09c4dc2a045f70507` (block 34352943), before any step below was sent.

| # | Step | Predicted | On chain | Matches |
|---|---|---|---|---|
| 1 | first request | success, sponsor pays | success, sponsor pays | yes |
| 2 | the same request, in flight with the first | refused, sender pays | refused, sender pays | yes |

## 1. first request

- Transaction `0xbf39fc4bce5190862a751470688c80ce9781283b76771e624831c5778a46dda1`
- Block 34352951, status 1, 1 log(s), gas used 41630
- Receipt `payer` field: `0x0873E89858D3B08da1B7Bd63a8846a12FfdB1356` (it repeats the transaction and does not show who paid)
- Sender balance: unchanged
- Sponsor vault: -0.00004163 PROS (block reconciliation: matches; the vault is shared, so this alone attributes nothing)
- Sender quota: -0.006 PROS
- Verdict decided by: receipt

## 2. the same request, in flight with the first

- Transaction `0xae8b696d57340eb4564f64ec1b6182ce1f86fc49a5b884294351607cd496c6ec`
- Block 34352956, status 0, 0 log(s), gas used 34872
- Receipt `payer` field: `0x0873E89858D3B08da1B7Bd63a8846a12FfdB1356` (it repeats the transaction and does not show who paid)
- Sender balance: -0.000034872 PROS
- Sponsor vault: unchanged (block reconciliation: matches; the vault is shared, so this alone attributes nothing)
- Sender quota: unchanged
- Verdict decided by: balances

## What this does not show

- The commitment shows that this plan existed before these transactions. It does not show that no other run was made and left out.
- The node answers recorded just before each signature are not part of the commitment.
