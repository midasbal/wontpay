# Attribution: FaucetSponsor quota across ordered requests

Chain 688689, sponsor `0x0873E89858D3B08da1B7Bd63a8846a12FfdB1356`, scenario `scenarios/faucet-quota-order.yaml`.

The plan and the starting state hash to `0x06942636eba9117592818c02b480617785de70f54dea80a38c1b9e533569619a`. That hash was published in transaction `0x13caaf954c71595dd3c6d6db8622ad4d0a69c8ae14dd88af2e80328552aa3e1f` (block 34181525), before any step below was sent.

| # | Step | Predicted | On chain | Matches |
|---|---|---|---|---|
| 1 | first large request | success, sponsor pays | success, sponsor pays | yes |
| 2 | the same request again | refused, sender pays | refused, sender pays | yes |

## 1. first large request

- Transaction `0xa2b226acacc049e225084cf456b40cc6c3bea14945be50710a8c4a8fb9632322`
- Block 34181535, status 1, 1 log(s), gas used 41995
- Receipt `payer` field: `0x0873E89858D3B08da1B7Bd63a8846a12FfdB1356` (it repeats the transaction and does not show who paid)
- Sender balance: unchanged
- Sponsor vault: -0.000041995 PHRS (block reconciliation: matches; the vault is shared, so this alone attributes nothing)
- Sender quota: -0.006 PHRS
- Verdict decided by: receipt

## 2. the same request again

- Transaction `0xfc3f9b47c74daac1b161875e20f28a42b78c8619c65ab5431af1e1c62d7a9029`
- Block 34181546, status 0, 0 log(s), gas used 34872
- Receipt `payer` field: `0x0873E89858D3B08da1B7Bd63a8846a12FfdB1356` (it repeats the transaction and does not show who paid)
- Sender balance: -0.000034872 PHRS
- Sponsor vault: unchanged (block reconciliation: matches; the vault is shared, so this alone attributes nothing)
- Sender quota: unchanged
- Verdict decided by: balances

## What this does not show

- The commitment shows that this plan existed before these transactions. It does not show that no other run was made and left out.
- The node answers recorded just before each signature are not part of the commitment.
