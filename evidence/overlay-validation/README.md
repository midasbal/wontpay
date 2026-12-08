# Is the copy faithful?

`check` judges an undeployed policy on a copy of its state. This folder compares that copy with a
real deployment of [QuotaSponsor](../../contracts/QuotaSponsor.sol) on Pharos Atlantic, 2026-12-08,
set up with the same constructor arguments and the same two setup calls as
[the scenarios](../../scenarios/reference-policy/).

The deployed contract is below the water level, so the node's sponsored path will not run it. The
comparison is between the node's sponsored verdict on the copy and `willPay` called directly on the
deployment, as the sender, at the same block. The two spent quota cases apply the same raw storage
preset to the deployment as a call override; the unconfigured case reads the block of the deployment.

Reproduce, read only (needs an endpoint that still serves those blocks):

```
node scripts/compare-deployed.ts 0x0a6BaEc9cadB840B58b7eC71A69Ca757Ce9e161c 34183092
```

## Result

Deployed 0x0a6BaEc9cadB840B58b7eC71A69Ca757Ce9e161c

Runtime code: identical (5228 bytes deployed, 5228 laid over).
Storage: 43 of 43 slots equal (7 of them hold a value), at block 34183171.

| Scenario | Overlay, node | Deployed, direct willPay | Quota left, overlay / deployed (wei) | Deployed reason | Agree |
|---|---|---|---|---|---|
| S01 an allowed call | success | approved | 3000000000000000 / 3000000000000000 | OK | yes |
| S02 the control account, same call | success | approved | 3000000000000000 / 3000000000000000 | OK | yes |
| S03 a sender with no quota | refused | refused | 0 / 0 | NO_QUOTA | yes |
| S04 a target that is not allowed | refused | refused | 3000000000000000 / 3000000000000000 | TARGET | yes |
| S05 a function that is not allowed | refused | refused | 3000000000000000 / 3000000000000000 | SELECTOR | yes |
| S06 a call that sends 1 wei | refused | refused | 3000000000000000 / 3000000000000000 | VALUE | yes |
| S07 gas limit exactly at the cap | success | approved | 3000000000000000 / 3000000000000000 | OK | yes |
| S08 gas limit one above the cap | refused | refused | 3000000000000000 / 3000000000000000 | GAS_CAP | yes |
| S09 reservation equal to the whole quota | success | approved | 3000000000000000 / 3000000000000000 | OK | yes |
| S10 reservation above the quota by one gas | refused | refused | 3000000000000000 / 3000000000000000 | QUOTA_EXCEEDED | yes |
| S13 an allowed contract call | success | approved | 3000000000000000 / 3000000000000000 | OK | yes |
| S14 approved, but the call itself reverts | app-revert | approved | 3000000000000000 / 3000000000000000 | OK | yes |
| S15 empty calldata | refused | refused | 3000000000000000 / 3000000000000000 | SELECTOR | yes |
| S11 the same call is now over the quota | refused | refused | 100000000000000 / 100000000000000 | QUOTA_EXCEEDED | yes |
| S12 the quota has renewed | success | approved | 3000000000000000 / 3000000000000000 | OK | yes |
| S16 nothing is allowed yet | refused | refused | 0 / 0 | NO_QUOTA | yes |

The node's sponsored path with the deployed contract as payer, at that block: rejected, `errcode: 166,
errmsg: TX_SPONSOR_WITHDRAW_PENDING` (a withdrawal was pending, see below).
Disagreements: 0.

## The funds path on the deployment

All six transactions succeeded. The policy is at `0x0a6BaEc9cadB840B58b7eC71A69Ca757Ce9e161c`.

| Transaction | What | Hash | Block | Gas used |
|---|---|---|---|---|
| deploy | constructor(86400, 200000) | `0x0d7512503141b8931c535b7d3f04d02879e4802a10fb39b6c5864bbac120ce8f` | 34183092 | 1,208,990 |
| setLimit | two accounts, 0.003 PHRS | `0x6164b6e5c2b86496cdc99f2dd9e841e86165f6b3a8a00858e2e589d54ecf5c47` | 34183107 | 71,105 |
| setAllowed | two target and function pairs | `0xe5cb84d7b5dcb52967537f5ebc471eb58d8e79108d1b520d359e96f6e895c305` | 34183117 | 119,500 |
| lock | 0.001 PHRS | `0xaf4e102661dafddb7a81c860bafb54c35290ba8c279b177bbdc9152fd20265e0` | 34183138 | 67,425 |
| requestWithdraw | 0.001 PHRS, the full balance | `0x074058dd5764f92e0ed7bc91c8133f64afff2530e07d82a255152c4b8bb5f268` | 34183148 | 318,663 |
| claim | 256 blocks later | `0x3404d45a492ed577865e18b16cfb389e7b1b1e36f00a01d2b86900fb9cd57cc5` | 34183420 | 56,336 |

At the claim block the owner's balance rose by exactly 0.001 PHRS minus the claim's own fee, and the
vault and the policy both held nothing afterwards.

Observed on the way:

- While the withdrawal was pending the node rejected sponsored requests with `errcode: 166
  TX_SPONSOR_WITHDRAW_PENDING`.
- The registry reverts a partial withdrawal: `Withdrawal must be the full balance` (seen in a
  simulated call).
