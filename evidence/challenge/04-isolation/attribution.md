# Attribution: M4 4: call isolation, no quota is to be used

Chain 688689, sponsor `0xfa219F1493D5ee63cEbC266327E40F0A299D431B`, scenario `files/challenge/04-isolation.yaml`.

The plan and the starting state hash to `0xacce61fb1f25998b180e05cdced3ee4978e05e1da57a70b449c5c66c67793289`. That hash was published in transaction `0x749432ca70eb478ca4f2086aac03a58e9e2189582bc2205597437c792dcf036d` (block 34313828), before any step below was sent.

| # | Step | Predicted | On chain | Matches |
|---|---|---|---|---|
| 1 | A: a target that is not allowed | refused, sender pays | refused, sender pays | yes |
| 2 | A: another function of the app, ping() | refused, sender pays | refused, sender pays | yes |
| 3 | A: attaches 1 wei | refused, sender pays | refused, sender pays | yes |
| 4 | A: a gas limit one above the cap | refused, sender pays | refused, sender pays | yes |

## 1. A: a target that is not allowed

- Transaction `0xaf5041ee7e8a9c9ed51d06c7732a57feeaec8586bcd16b59eb18103aa29e04d9`
- Block 34313837, status 0, 0 log(s), gas used 27370
- Receipt `payer` field: `0xfa219F1493D5ee63cEbC266327E40F0A299D431B` (it repeats the transaction and does not show who paid)
- Sender balance: -0.00002737 PROS
- Sponsor vault: unchanged (block reconciliation: matches; the vault is shared, so this alone attributes nothing)
- Sender quota: unchanged
- Watched `a` (`0xbC90048754D1De57D46b6A74dab2D39E4d68Fe37`), taking part in this step so not asserted here: quota unchanged
- Watched `b` (`0xB04977D980649AF3Ee1C53171980Bbfa281b3900`), must not move: quota unchanged
- Verdict decided by: balances

## 2. A: another function of the app, ping()

- Transaction `0x0b424635f03ec6341a6ae356f3a25b2fad237295d1c3bdb75eafda24c4c998db`
- Block 34313850, status 0, 0 log(s), gas used 27983
- Receipt `payer` field: `0xfa219F1493D5ee63cEbC266327E40F0A299D431B` (it repeats the transaction and does not show who paid)
- Sender balance: -0.000027983 PROS
- Sponsor vault: unchanged (block reconciliation: matches; the vault is shared, so this alone attributes nothing)
- Sender quota: unchanged
- Watched `a` (`0xbC90048754D1De57D46b6A74dab2D39E4d68Fe37`), taking part in this step so not asserted here: quota unchanged
- Watched `b` (`0xB04977D980649AF3Ee1C53171980Bbfa281b3900`), must not move: quota unchanged
- Verdict decided by: balances

## 3. A: attaches 1 wei

- Transaction `0x5f36a6058fe65fdfe7eeab66de8a2a28b96a581d7a5220708aa4bd9083243645`
- Block 34313866, status 0, 0 log(s), gas used 27399
- Receipt `payer` field: `0xfa219F1493D5ee63cEbC266327E40F0A299D431B` (it repeats the transaction and does not show who paid)
- Sender balance: -0.000027399 PROS
- Sponsor vault: unchanged (block reconciliation: matches; the vault is shared, so this alone attributes nothing)
- Sender quota: unchanged
- Watched `a` (`0xbC90048754D1De57D46b6A74dab2D39E4d68Fe37`), taking part in this step so not asserted here: quota unchanged
- Watched `b` (`0xB04977D980649AF3Ee1C53171980Bbfa281b3900`), must not move: quota unchanged
- Verdict decided by: balances

## 4. A: a gas limit one above the cap

- Transaction `0x405a54900a0b13e731903b5450678309b32434cf0fcc96a2c1d425577c92a724`
- Block 34313880, status 0, 0 log(s), gas used 28318
- Receipt `payer` field: `0xfa219F1493D5ee63cEbC266327E40F0A299D431B` (it repeats the transaction and does not show who paid)
- Sender balance: -0.000028318 PROS
- Sponsor vault: unchanged (block reconciliation: matches; the vault is shared, so this alone attributes nothing)
- Sender quota: unchanged
- Watched `a` (`0xbC90048754D1De57D46b6A74dab2D39E4d68Fe37`), taking part in this step so not asserted here: quota unchanged
- Watched `b` (`0xB04977D980649AF3Ee1C53171980Bbfa281b3900`), must not move: quota unchanged
- Verdict decided by: balances

## What this does not show

- The commitment shows that this plan existed before these transactions. It does not show that no other run was made and left out.
- The node answers recorded just before each signature are not part of the commitment.
- A watched quota is compared between two blocks: another transaction in the same block that touches it would count against the step, and a change undone within the block would not show.
