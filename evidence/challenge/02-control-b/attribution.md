# Attribution: M4 2: the control, B is served

Chain 688689, sponsor `0xfa219F1493D5ee63cEbC266327E40F0A299D431B`, scenario `files/challenge/02-control-b.yaml`.

The plan and the starting state hash to `0x3c9e4b2fe7829db11748ae7889cf7cde4e54f643124948e08cd0b6e9912a9568`. That hash was published in transaction `0x8daf24f728d988bc903d2262e4bb6214374d936c6bc8c534ac2f58b02456d793` (block 34313232), before any step below was sent.

| # | Step | Predicted | On chain | Matches |
|---|---|---|---|---|
| 1 | B: a successful call at the starter kit size | success, sponsor pays | success, sponsor pays | yes |

## 1. B: a successful call at the starter kit size

- Transaction `0x05f02b1c154be03e7c59815c2dc332bc3d21e24153dcb1370077ee4cb141529c`
- Block 34313241, status 1, 1 log(s), gas used 34266
- Receipt `payer` field: `0xfa219F1493D5ee63cEbC266327E40F0A299D431B` (it repeats the transaction and does not show who paid)
- Sender balance: unchanged
- Sponsor vault: -0.000034266 PROS (block reconciliation: matches; the vault is shared, so this alone attributes nothing)
- Sender quota: -0.00053477 PROS
- Watched `a` (`0xbC90048754D1De57D46b6A74dab2D39E4d68Fe37`), must not move: quota unchanged
- Watched `b` (`0xB04977D980649AF3Ee1C53171980Bbfa281b3900`), taking part in this step so not asserted here: quota -0.00053477 PROS
- Verdict decided by: receipt

## What this does not show

- The commitment shows that this plan existed before these transactions. It does not show that no other run was made and left out.
- The node answers recorded just before each signature are not part of the commitment.
- A watched quota is compared between two blocks: another transaction in the same block that touches it would count against the step, and a change undone within the block would not show.
