# Attribution: M4 8d: sizing, row 4 of 4, one gas below where willPay approves

Chain 688689, sponsor `0xfa219F1493D5ee63cEbC266327E40F0A299D431B`, scenario `files/challenge/08d-sizing-refused.yaml`.

The plan and the starting state hash to `0xddd438fba9007340e63a8e33ac197675a93c294d2b747b811abb0b0da3644bca`. That hash was published in transaction `0x9ea6d88022ee50ac95dea358578bf9bb880a32b89b011a120f99e2d8c5d37796` (block 34333229), before any step below was sent.

| # | Step | Predicted | On chain | Matches |
|---|---|---|---|---|
| 1 | A: one gas below where willPay approves | refused, sender pays | refused, sender pays | yes |

## 1. A: one gas below where willPay approves

- Transaction `0x4729761c30193b80c30d20891d739fa78bf557e592e003e329d6feb65baab384`
- Block 34333239, status 0, 0 log(s), gas used 33956
- Receipt `payer` field: `0xfa219F1493D5ee63cEbC266327E40F0A299D431B` (it repeats the transaction and does not show who paid)
- Sender balance: -0.000033956 PROS
- Sponsor vault: unchanged (block reconciliation: matches; the vault is shared, so this alone attributes nothing)
- Sender quota: unchanged
- Watched `a` (`0xbC90048754D1De57D46b6A74dab2D39E4d68Fe37`), taking part in this step so not asserted here: quota unchanged
- Watched `b` (`0xB04977D980649AF3Ee1C53171980Bbfa281b3900`), must not move: quota unchanged
- Verdict decided by: balances

## What this does not show

- The commitment shows that this plan existed before these transactions. It does not show that no other run was made and left out.
- The node answers recorded just before each signature are not part of the commitment.
- A watched quota is compared between two blocks: another transaction in the same block that touches it would count against the step, and a change undone within the block would not show.
