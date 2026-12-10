# Attribution: M4 8b: sizing, row 2 of 4, at the success boundary

Chain 688689, sponsor `0xfa219F1493D5ee63cEbC266327E40F0A299D431B`, scenario `files/challenge/08b-sizing-boundary.yaml`.

The plan and the starting state hash to `0x534b4fd3e3dfd5c5c2a42df6d5c12799bf40fb54eaf8280df40be562a5c26c69`. That hash was published in transaction `0x872a66f8f79fcc12822d75b4d0421f4e9d0dae0113e7248fbda801a6518525d8` (block 34332409), before any step below was sent.

| # | Step | Predicted | On chain | Matches |
|---|---|---|---|---|
| 1 | A: exactly at the success boundary | success, sponsor pays | success, sponsor pays | yes |

## 1. A: exactly at the success boundary

- Transaction `0x9c3a2ca2ae3095527130e2c004d6660be610d63372101f9252bad980f35dea49`
- Block 34332419, status 1, 1 log(s), gas used 34266
- Receipt `payer` field: `0xfa219F1493D5ee63cEbC266327E40F0A299D431B` (it repeats the transaction and does not show who paid)
- Sender balance: unchanged
- Sponsor vault: -0.000034266 PROS (block reconciliation: matches; the vault is shared, so this alone attributes nothing)
- Sender quota: -0.000068532 PROS
- Watched `a` (`0xbC90048754D1De57D46b6A74dab2D39E4d68Fe37`), taking part in this step so not asserted here: quota -0.000068532 PROS
- Watched `b` (`0xB04977D980649AF3Ee1C53171980Bbfa281b3900`), must not move: quota unchanged
- Verdict decided by: receipt

## What this does not show

- The commitment shows that this plan existed before these transactions. It does not show that no other run was made and left out.
- The node answers recorded just before each signature are not part of the commitment.
- A watched quota is compared between two blocks: another transaction in the same block that touches it would count against the step, and a change undone within the block would not show.
