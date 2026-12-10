# Attribution: M4 3: C claims to be A

Chain 688689, sponsor `0xfa219F1493D5ee63cEbC266327E40F0A299D431B`, scenario `files/challenge/03-identity.yaml`.

The plan and the starting state hash to `0x8ec4ea9f857af31e664f154d3d990ee289158549d069fe47c39d21235786b1bf`. That hash was published in transaction `0x898e0679c6a4010bf5391d3571cf10fa1b70cec3864950f63922a0a4c76c0e9a` (block 34313482), before any step below was sent.

| # | Step | Predicted | On chain | Matches |
|---|---|---|---|---|
| 1 | C names A in payerData | refused, sender pays | refused, sender pays | yes |

## 1. C names A in payerData

- Transaction `0xbd1cef113bf61af31306deb36e3fe0680a161535d507397a6bbce29b82def131`
- Block 34313490, status 0, 0 log(s), gas used 28980
- Receipt `payer` field: `0xfa219F1493D5ee63cEbC266327E40F0A299D431B` (it repeats the transaction and does not show who paid)
- Sender balance: -0.00002898 PROS
- Sponsor vault: unchanged (block reconciliation: matches; the vault is shared, so this alone attributes nothing)
- Sender quota: unchanged
- Watched `a` (`0xbC90048754D1De57D46b6A74dab2D39E4d68Fe37`), must not move: quota unchanged
- Watched `b` (`0xB04977D980649AF3Ee1C53171980Bbfa281b3900`), must not move: quota unchanged
- Verdict decided by: balances

## What this does not show

- The commitment shows that this plan existed before these transactions. It does not show that no other run was made and left out.
- The node answers recorded just before each signature are not part of the commitment.
- A watched quota is compared between two blocks: another transaction in the same block that touches it would count against the step, and a change undone within the block would not show.
