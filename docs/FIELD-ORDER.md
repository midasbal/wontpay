# A field order your unit tests cannot catch

`willPay` receives one struct. Its selector, `0x1e0cf379`, depends only on the **types** of the
fields, not on their names or meaning. The order in the specification is:

```
chainId, sender, nonce, gasLimit, maxFeePerGas, maxPriorityFeePerGas, calls, payerData
```

The challenge starter kit declares:

```
chainId, sender, nonce, contextFlags, gasLimit, maxFeePerGas, calls, payerData
```

The types line up one for one, so a policy written against the second compiles, keeps the right
selector and passes every test that builds the context from the same declaration. On chain the node
fills the specification's order, so the policy reads the gas limit as `contextFlags`, the **fee per
gas as the gas limit**, and the tip as the fee.

## Reproduce it

From a clone of the repository:

```
npm ci
npm run demo:field-order
```

Read only: no key, nothing sent. It does three things:

1. Runs the unit check its author would write
   ([contracts/mutant/UnitCheck.sol](../contracts/mutant/UnitCheck.sol)), built on the same wrong
   struct. It passes.
2. Asks the Pharos node about the same ordinary request for the mutant and for the correct policy.
   The mutant's is refused, and on chain the **sender would pay** for that refusal.
3. Names the fields that differ.

The mutant is [QuotaSponsor.sol](../contracts/QuotaSponsor.sol) with only the struct changed (three
lines, checked by a test). The full report for it:

```
npm run build
node dist/cli/main.js check scenarios/field-order/mutant.yaml     # exits 1: the policy fails
```

`scenarios/probe/field-order.yaml` is one request to the same mutant, written as the sound policy
should answer it, for [`probe`](PROBE.md). Checked, it fails as designed, and `npm run reproduce`
counts that failure as a pass.

## Limits

The node's answer here is a simulation of a policy that is not deployed (see
[SCENARIOS.md](SCENARIOS.md)). `check` warns when a policy's struct fields are named differently
from the specification, but names are only a hint: a policy could rename them correctly, or keep the
right names in the wrong order. Asking the node is what settles it.
