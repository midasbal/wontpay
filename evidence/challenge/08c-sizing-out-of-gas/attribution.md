# Attribution: M4 8c: sizing, row 3 of 4, one gas below the success boundary

Chain 688689, sponsor `0xfa219F1493D5ee63cEbC266327E40F0A299D431B`, scenario `files/challenge/08c-sizing-out-of-gas.yaml`.

The plan and the starting state hash to `0xc26166cd46d6772d66a3ea45ac26588ec8ce666fc188bd10be21116041a210fb`. That hash was published in transaction `0x87669551ecf20a17f8622fc7537547654b0944e1a68a9ee0573a8c285a45fdbb` (block 34332880), before any step below was sent.

| # | Step | Predicted | On chain | Matches |
|---|---|---|---|---|
| 1 | A: one gas below it, where willPay approves and the call runs out of gas | call-out-of-gas, sponsor pays | call-out-of-gas, sponsor pays | yes |

## 1. A: one gas below it, where willPay approves and the call runs out of gas

- Transaction `0x0ee46b6fd7f3316c5bcc6124797bff8adf559a60d9c8a2d62aff17bbdc1a9e8a`
- Block 34332890, status 0, 1 log(s), gas used 34265
- Receipt `payer` field: `0xfa219F1493D5ee63cEbC266327E40F0A299D431B` (it repeats the transaction and does not show who paid)
- Sender balance: unchanged
- Sponsor vault: -0.000034265 PROS (block reconciliation: matches; the vault is shared, so this alone attributes nothing)
- Sender quota: -0.00006853 PROS
- Watched `a` (`0xbC90048754D1De57D46b6A74dab2D39E4d68Fe37`), taking part in this step so not asserted here: quota -0.00006853 PROS
- Watched `b` (`0xB04977D980649AF3Ee1C53171980Bbfa281b3900`), must not move: quota unchanged
- Verdict decided by: receipt

## What this does not show

- The commitment shows that this plan existed before these transactions. It does not show that no other run was made and left out.
- The node answers recorded just before each signature are not part of the commitment.
- A watched quota is compared between two blocks: another transaction in the same block that touches it would count against the step, and a change undone within the block would not show.
