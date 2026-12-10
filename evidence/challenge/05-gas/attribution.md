# Attribution: M4 5: a gas limit that is too low, then the same call at the kit size

Chain 688689, sponsor `0xfa219F1493D5ee63cEbC266327E40F0A299D431B`, scenario `files/challenge/05-gas.yaml`.

The plan and the starting state hash to `0x0dd295bcaf63afb10d47e408e62f8d84c1663c7de8c4763e20ca8a20b6c1003e`. That hash was published in transaction `0x9e3d0384e46cc39b65fb836e837c03257dc4f9dca2aeaed6f7667d8d272f6641` (block 34314364), before any step below was sent.

| # | Step | Predicted | On chain | Matches |
|---|---|---|---|---|
| 1 | A: run(1) at a gas limit too low for willPay | refused, sender pays | refused, sender pays | yes |
| 2 | A: the same call at the starter kit size | success, sponsor pays | success, sponsor pays | yes |

## 1. A: run(1) at a gas limit too low for willPay

- Transaction `0x8717bcd2dca63ac15398170d3090883af2971146aa8a2780917f5f69aa20ce82`
- Block 34314373, status 0, 0 log(s), gas used 30000
- Receipt `payer` field: `0xfa219F1493D5ee63cEbC266327E40F0A299D431B` (it repeats the transaction and does not show who paid)
- Sender balance: -0.00003 PROS
- Sponsor vault: unchanged (block reconciliation: matches; the vault is shared, so this alone attributes nothing)
- Sender quota: unchanged
- Watched `a` (`0xbC90048754D1De57D46b6A74dab2D39E4d68Fe37`), taking part in this step so not asserted here: quota unchanged
- Watched `b` (`0xB04977D980649AF3Ee1C53171980Bbfa281b3900`), must not move: quota unchanged
- Verdict decided by: balances

## 2. A: the same call at the starter kit size

- Transaction `0x2ac7960e1aa3b775008e074a90d06348e751c979daccd4b2f4a6ed82c5ba3f99`
- Block 34314384, status 1, 1 log(s), gas used 34266
- Receipt `payer` field: `0xfa219F1493D5ee63cEbC266327E40F0A299D431B` (it repeats the transaction and does not show who paid)
- Sender balance: unchanged
- Sponsor vault: -0.000034266 PROS (block reconciliation: matches; the vault is shared, so this alone attributes nothing)
- Sender quota: -0.00053477 PROS
- Watched `a` (`0xbC90048754D1De57D46b6A74dab2D39E4d68Fe37`), taking part in this step so not asserted here: quota -0.00053477 PROS
- Watched `b` (`0xB04977D980649AF3Ee1C53171980Bbfa281b3900`), must not move: quota unchanged
- Verdict decided by: receipt

## What this does not show

- The commitment shows that this plan existed before these transactions. It does not show that no other run was made and left out.
- The node answers recorded just before each signature are not part of the commitment.
- A watched quota is compared between two blocks: another transaction in the same block that touches it would count against the step, and a change undone within the block would not show.
