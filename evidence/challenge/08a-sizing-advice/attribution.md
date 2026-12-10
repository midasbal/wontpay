# Attribution: M4 8a: sizing, row 1 of 4, at the advice

Chain 688689, sponsor `0xfa219F1493D5ee63cEbC266327E40F0A299D431B`, scenario `files/challenge/08a-sizing-advice.yaml`.

The plan and the starting state hash to `0x001de6cc0c047e4ca01d1712fc87b7c103796d3283b6e6699ab2bee58a810783`. That hash was published in transaction `0x9ab8427baab55ea0c8ca9284a3722cd154f85d1d3d1f4286622fd2d00bc60de1` (block 34332038), before any step below was sent.

| # | Step | Predicted | On chain | Matches |
|---|---|---|---|---|
| 1 | A: at the advice of wontpay size | success, sponsor pays | success, sponsor pays | yes |

## 1. A: at the advice of wontpay size

- Transaction `0x0c6216241547c0bbff15f5ff882a7635d23ff864b859ee75190a6d544c2109b9`
- Block 34332048, status 1, 1 log(s), gas used 34266
- Receipt `payer` field: `0xfa219F1493D5ee63cEbC266327E40F0A299D431B` (it repeats the transaction and does not show who paid)
- Sender balance: unchanged
- Sponsor vault: -0.000034266 PROS (block reconciliation: matches; the vault is shared, so this alone attributes nothing)
- Sender quota: -0.000073732 PROS
- Watched `a` (`0xbC90048754D1De57D46b6A74dab2D39E4d68Fe37`), taking part in this step so not asserted here: quota -0.000073732 PROS
- Watched `b` (`0xB04977D980649AF3Ee1C53171980Bbfa281b3900`), must not move: quota unchanged
- Verdict decided by: receipt

## What this does not show

- The commitment shows that this plan existed before these transactions. It does not show that no other run was made and left out.
- The node answers recorded just before each signature are not part of the commitment.
- A watched quota is compared between two blocks: another transaction in the same block that touches it would count against the step, and a change undone within the block would not show.
