# Is the copy faithful?

`check` judges an undeployed policy on a copy of its state. This folder compares that copy with a
real deployment of [QuotaSponsor](../../contracts/QuotaSponsor.sol) on Pharos Atlantic, 2026-12-08,
set up with the same constructor arguments and the same two setup calls as
[the scenarios](../../scenarios/reference-policy/).

The deployed contract is below the water level, so the node's sponsored path will not run it. The
comparison is between the node's sponsored verdict on the copy and `willPay` called directly on the
deployment, as the sender, at the same block. The two spent quota cases apply the same raw storage
preset to the deployment as a call override; the unconfigured case reads the block of the deployment.

## What is asked live, and what is replayed

| Side | Where it comes from |
|---|---|
| Overlay: the code laid over the borrowed address, its storage, the node's sponsored verdicts, the quota left | **Replayed** from `test/fixtures/check-ref-*.json`, recorded from the public endpoint at block 34183171 on 2026-12-08 |
| Deployment: its code, 43 storage slots, `willPay` and `preview` on each case, its vault | **Asked live** every time the script runs |

So the script shows that the deployment still matches what the overlay answered. To run the overlay
side live as well: `node dist/cli/main.js check scenarios/reference-policy/rules.yaml` and the other
files there (they run at the latest block).

Reproduce, read only (needs an endpoint that still serves those blocks):

```
node scripts/compare-deployed.ts 0x0a6BaEc9cadB840B58b7eC71A69Ca757Ce9e161c 34183092
```

## Result

Deployed 0x0a6BaEc9cadB840B58b7eC71A69Ca757Ce9e161c
Overlay side: replayed from test/fixtures/check-ref-*.json (block 34183171). Deployed side: asked of atlantic.dplabs-internal.com now.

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

The node's sponsored path with the deployed contract as payer: rejected, gas price above the sponsor vault maximum, or the payer has no funded vault.
That answer is about the vault as it is now: the node ignores the block for it. At block 34183171 the vault held 0.001 PHRS with 0.001 PHRS being withdrawn.
Disagreements: 0.

### The node's funding checks ignore the block

On the first run of this comparison, while the withdrawal was pending, the same call answered
`errcode: 166 TX_SPONSOR_WITHDRAW_PENDING`. After the claim it answers `errcode: 165` for the same
block. The node's three checks of a sponsor's vault (164 water level, 165 max gas price, 166 pending
withdrawal) use the vault as it is when asked, whatever block the call names:

| Asked 2026-12-08, after both withdrawals were claimed | The vault's own state at that block | Node's answer |
|---|---|---|
| `0x7843...ac43`, block 34150000, before it ever locked | nothing locked, max price 0 | 164, as for its vault now |
| `0x7843...ac43`, block 34160100 | 0.065 locked, being withdrawn | 164, not 166 |
| this deployment, block 34183171 | 0.001 locked, being withdrawn | 165, not 166 |

(`0x7843...ac43` is an earlier test sponsor of ours, used by
`test/scenarios/admission-withdrawal.yaml` in the repository.) The
registry's own getters and storage do answer for the block asked, so `check --block` takes the vault
from them and treats the node's funding answer as saying nothing about that block.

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
