# Attribution: FaucetSponsor pre-send checks

Chain 688689, sponsor `0x0873E89858D3B08da1B7Bd63a8846a12FfdB1356`, scenario `scenarios/faucet-sponsor.yaml`.

The plan and the starting state hash to `0xab59eecdf8260c69f31341ac2e4fea00b44284b1b55460b6d5c7f5f3371836bd`. That hash was published in transaction `0x6f5e6c7bb963afd61bf54ffa5705331deae4987b2b986d42c90cd49da86c16f2` (block 34181378), before any step below was sent.

| # | Step | Predicted | On chain | Matches |
|---|---|---|---|---|
| 1 | within the allowance | success, sponsor pays | success, sponsor pays | yes |
| 2 | over the allowance, no tip | refused, sender pays | refused, sender pays | yes |
| 3 | over the allowance at any price | refused, sender pays | refused, sender pays | yes |
| 4 | sender that does not exist | rejected, nobody pays | rejected, nobody pays | yes |

## 1. within the allowance

- Transaction `0x6f68b8be2d6879935edc5c67fec976442027aad793f98b9881d91fc790f12f0e`
- Block 34181389, status 1, 1 log(s), gas used 41630
- Receipt `payer` field: `0x0873E89858D3B08da1B7Bd63a8846a12FfdB1356` (it repeats the transaction and does not show who paid)
- Sender balance: unchanged
- Sponsor vault: -0.00004163 PHRS (block reconciliation: matches; the vault is shared, so this alone attributes nothing)
- Sender quota: -0.0001 PHRS
- Verdict decided by: receipt

## 2. over the allowance, no tip

- Transaction `0xdd2aea0a44432a63107145f0564b77591e64a7a71dd486b53ffee969a76055ea`
- Block 34181405, status 0, 0 log(s), gas used 31000
- Receipt `payer` field: `0x0873E89858D3B08da1B7Bd63a8846a12FfdB1356` (it repeats the transaction and does not show who paid)
- Sender balance: -0.000031 PHRS
- Sponsor vault: unchanged (block reconciliation: matches; the vault is shared, so this alone attributes nothing)
- Sender quota: unchanged
- Verdict decided by: balances

## 3. over the allowance at any price

- Transaction `0x6c75598f3a54afdd23bdcbbf7471a7c7e23873e10787c2b9a7ea32a5862325d9`
- Block 34181418, status 0, 0 log(s), gas used 31000
- Receipt `payer` field: `0x0873E89858D3B08da1B7Bd63a8846a12FfdB1356` (it repeats the transaction and does not show who paid)
- Sender balance: -0.000031 PHRS
- Sponsor vault: unchanged (block reconciliation: matches; the vault is shared, so this alone attributes nothing)
- Sender quota: unchanged
- Verdict decided by: balances

## 4. sender that does not exist

- Transaction `0x75d435521e979f5ac0ff2a167fa29949d5aa3e6b21af1755cb1b52850277dcf4`
- Not included. Nobody paid: the sender nonce was not used and its balance did not move.
- The node answered the send with: {"code":-32600,"message":"errcode: 80004, errmsg: INVALID_ACCOUNT_ADDRESS"} (a rejection leaves no record on chain, so this line cannot be re-derived)
- Sender balance: unchanged
- Sender quota: unchanged
- Verdict decided by: not-included

## What this does not show

- The commitment shows that this plan existed before these transactions. It does not show that no other run was made and left out.
- The node answers recorded just before each signature are not part of the commitment.
