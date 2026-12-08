# Attribution: FaucetSponsor direct willPay calls

Chain 688689, sponsor `0x0873E89858D3B08da1B7Bd63a8846a12FfdB1356`, scenario `scenarios/faucet-direct-calls.yaml`.

The plan and the starting state hash to `0xf6e49ff3136bd4959372f52459b603c92c128c59ca54d7444e3e4f77b6c56827`. That hash was published in transaction `0xd0cb5e269cf24bb0d411ff9767559512c7df96a2545174028a0069eb195f7fb3` (block 34184679), before any step below was sent.

| # | Step | Predicted | On chain | Matches |
|---|---|---|---|---|
| 1 | own context, called directly | success, sender pays | success, sender pays | yes |
| 2 | context of another account | success, sender pays | success, sender pays | yes |

## 1. own context, called directly

- Transaction `0x1368177f7b7190a650d2b15ae220491bc7dfaa43a84c5ef8702dff14a8fdb761`
- A direct call: an ordinary transaction to the sponsor's `willPay`, claiming a request of `0xdDB104E537a4A5Ed29d302E55a3ABE7F9Ff8f479`. Nothing is sponsored.
- Block 34184686, status 1, 1 log(s), gas used 44791
- Sender balance: -0.000044791 PHRS
- Quota of the claimed sender: -0.0002 PHRS
- Logs emitted by the sponsor: 1
- `willPay` returned (SIMULATED on the state of block 34184685; the chain keeps no return value): true
- Verdict decided by: receipt

## 2. context of another account

- Transaction `0xf2babc46844785b1c43015a30da9af1b259e367767300e980c00eb8f1142a5b2`
- A direct call: an ordinary transaction to the sponsor's `willPay`, claiming a request of `0x2222222222222222222222222222222222222222`. Nothing is sponsored.
- Block 34184697, status 1, 0 log(s), gas used 32283
- Sender balance: -0.000032283 PHRS
- Quota of the claimed sender: unchanged
- Logs emitted by the sponsor: 0
- `willPay` returned (SIMULATED on the state of block 34184696; the chain keeps no return value): false
- Verdict decided by: receipt

## What this does not show

- The commitment shows that this plan existed before these transactions. It does not show that no other run was made and left out.
- The node answers recorded just before each signature are not part of the commitment.
- What `willPay` returned in a direct call. Only its effects are on chain.
