# Attribution: M4 7: a request the node turns away, which costs nothing

Chain 688689, sponsor `0xfa219F1493D5ee63cEbC266327E40F0A299D431B`, scenario `files/challenge/07-free-rejection.yaml`.

The plan and the starting state hash to `0x04d1f9d6772625ede7d152124ee1aae3fc62d3f6d2317ea9b949ed3149d10744`. That hash was published in transaction `0xbc603c030dc00eff586668bea3dd6e8781a4660eb57607184061b867cc6669f7` (block 34315241), before any step below was sent.

| # | Step | Predicted | On chain | Matches |
|---|---|---|---|---|
| 1 | C: bids above the sponsor max gas price | rejected, nobody pays | rejected, nobody pays | yes |

## 1. C: bids above the sponsor max gas price

- Transaction `0x9a28bf1d2919a163384be036f6dd32db44c5798a2e6aab880c894071d8af74e0`
- Not included. Nobody paid: the sender nonce was not used and its balance did not move.
- The node answered the send with: {"code":-32600,"message":"errcode: 165, errmsg: TX_SPONSOR_GASPRICE_TOO_HIGH"} (a rejection leaves no record on chain, so this line cannot be re-derived)
- Sender balance: unchanged
- Sender quota: unchanged
- Watched `a` (`0xbC90048754D1De57D46b6A74dab2D39E4d68Fe37`), must not move: quota unchanged
- Watched `b` (`0xB04977D980649AF3Ee1C53171980Bbfa281b3900`), must not move: quota unchanged
- Verdict decided by: not-included

## What this does not show

- The commitment shows that this plan existed before these transactions. It does not show that no other run was made and left out.
- The node answers recorded just before each signature are not part of the commitment.
- A watched quota is compared between two blocks: another transaction in the same block that touches it would count against the step, and a change undone within the block would not show.
