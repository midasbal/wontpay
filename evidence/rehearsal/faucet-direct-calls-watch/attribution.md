# Attribution: FaucetSponsor direct willPay calls

Chain 688689, sponsor `0x0873E89858D3B08da1B7Bd63a8846a12FfdB1356`, scenario `scenarios/faucet-direct-calls.yaml`.

The plan and the starting state hash to `0xe34bd46f71055ee21693f83e5694f2b6dea98f400f90ded9bd4b042aa0662a2f`. That hash was published in transaction `0x7b6961ede68bdbe74355edbcd3134f471d36e979ecef3fc591118d29d2aa0d1f` (block 34187256), before any step below was sent.

| # | Step | Predicted | On chain | Matches |
|---|---|---|---|---|
| 1 | own context, called directly | success, sender pays | success, sender pays | yes |
| 2 | context of another account | success, sender pays | success, sender pays | yes |

## 1. own context, called directly

- Transaction `0x2da43e4df11386eeff447908bdb2b1d1a108117b47b926c99ac6ea7837965a9f`
- A direct call: an ordinary transaction to the sponsor's `willPay`, claiming a request of `0xdDB104E537a4A5Ed29d302E55a3ABE7F9Ff8f479`. Nothing is sponsored.
- Block 34187263, status 1, 1 log(s), gas used 44791
- Sender balance: -0.000044791 PHRS
- Quota of the claimed sender: -0.0002 PHRS
- Watched `other` (`0x2222222222222222222222222222222222222222`), must not move: quota unchanged
- Logs emitted by the sponsor: 1
- `willPay` returned (SIMULATED on the state of block 34187262; the chain keeps no return value): true
- Verdict decided by: receipt

## 2. context of another account

- Transaction `0x443f788092c19777e15c2e8cfd2ff858f342a8539a1565d1e055a3d625418e59`
- A direct call: an ordinary transaction to the sponsor's `willPay`, claiming a request of `0x2222222222222222222222222222222222222222`. Nothing is sponsored.
- Block 34187274, status 1, 0 log(s), gas used 32283
- Sender balance: -0.000032283 PHRS
- Quota of the claimed sender: unchanged
- Watched `other` (`0x2222222222222222222222222222222222222222`), taking part in this step so not asserted here: quota unchanged
- Logs emitted by the sponsor: 0
- `willPay` returned (SIMULATED on the state of block 34187273; the chain keeps no return value): false
- Verdict decided by: receipt

## What this does not show

- The commitment shows that this plan existed before these transactions. It does not show that no other run was made and left out.
- The node answers recorded just before each signature are not part of the commitment.
- What `willPay` returned in a direct call. Only its effects are on chain.
- A watched quota is compared between two blocks: another transaction in the same block that touches it would count against the step, and a change undone within the block would not show.
