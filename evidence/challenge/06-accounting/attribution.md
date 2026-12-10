# Attribution: M4 6: who pays, and what uses the quota of A

Chain 688689, sponsor `0xfa219F1493D5ee63cEbC266327E40F0A299D431B`, scenario `files/challenge/06-accounting.yaml`.

The plan and the starting state hash to `0x44276e301103f4c1b9e849ff35b1ed5a71bd593fd902736c03215a3db070ba9e`. That hash was published in transaction `0xb97da783f7850bc635c025f6d835ca81db379947ccdde054ef8b7a5e7dbcc043` (block 34314852), before any step below was sent.

| # | Step | Predicted | On chain | Matches |
|---|---|---|---|---|
| 1 | A: the app reverts (0), the sponsor still pays | app-revert, sponsor pays | app-revert, sponsor pays | yes |
| 2 | A: asks willPay directly about its own request, in an ordinary transaction | success, sender pays | success, sender pays | yes |
| 3 | A: a successful call | success, sponsor pays | success, sponsor pays | yes |

## 1. A: the app reverts (0), the sponsor still pays

- Transaction `0x4942e1d9270fc267d7e4e51cbbd5bbda806e1a70c0f403afb792442d487e8f55`
- Block 34314861, status 0, 1 log(s), gas used 34233
- Receipt `payer` field: `0xfa219F1493D5ee63cEbC266327E40F0A299D431B` (it repeats the transaction and does not show who paid)
- Sender balance: unchanged
- Sponsor vault: -0.000034233 PROS (block reconciliation: matches; the vault is shared, so this alone attributes nothing)
- Sender quota: -0.0015 PROS
- Watched `a` (`0xbC90048754D1De57D46b6A74dab2D39E4d68Fe37`), taking part in this step so not asserted here: quota -0.0015 PROS
- Watched `b` (`0xB04977D980649AF3Ee1C53171980Bbfa281b3900`), must not move: quota unchanged
- Verdict decided by: receipt

## 2. A: asks willPay directly about its own request, in an ordinary transaction

- Transaction `0x5d25772d38a6ee48fc81ea5672fe65d482bfd0676aaeab038a0149efdc4d3b3b`
- A direct call: an ordinary transaction to the sponsor's `willPay`, claiming a request of `0xbC90048754D1De57D46b6A74dab2D39E4d68Fe37`. Nothing is sponsored.
- Block 34314875, status 1, 1 log(s), gas used 36865
- Sender balance: -0.000036865 PROS
- Quota of the claimed sender: -0.00053477 PROS
- Watched `a` (`0xbC90048754D1De57D46b6A74dab2D39E4d68Fe37`), taking part in this step so not asserted here: quota -0.00053477 PROS
- Watched `b` (`0xB04977D980649AF3Ee1C53171980Bbfa281b3900`), must not move: quota unchanged
- Logs emitted by the sponsor: 1
- `willPay` returned (SIMULATED on the state of block 34314874; the chain keeps no return value): true
- Verdict decided by: receipt

## 3. A: a successful call

- Transaction `0x8db355a3c05427ce7af45eaa7d87dacaa7a6a182a51e117e3db757499bb9d355`
- Block 34314890, status 1, 1 log(s), gas used 34266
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
- What `willPay` returned in a direct call. Only its effects are on chain.
- A watched quota is compared between two blocks: another transaction in the same block that touches it would count against the step, and a change undone within the block would not show.
