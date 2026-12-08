# Contracts

## QuotaSponsor.sol, the reference policy

**Tested, not audited.** Do not put funds you care about in it.

Sponsors a request only if all of this holds:

- the caller of `willPay` is the sender in the context;
- the chain id is right and there is exactly one call;
- the sender has a quota, the target and function are allowed, and no value is sent;
- the gas limit is within the per call cap;
- `gasLimit x maxFeePerGas` fits what is left of the sender's quota for the period.

That amount is reserved when `willPay` approves, and **not** given back when less gas is used. A
sender can spend their own quota by calling `willPay` directly; nobody else's.

`preview(ctx)` returns the refusal reason and the remaining quota, and `remaining(account)` the quota
alone. The owner configures with `setLimit`, `setAllowed` and `setGasCap` (each logged), and moves
funds with `lock`, `setMaxGasPrice`, `requestWithdraw` and `claim`, which go to the SponsorRegistry.
The registry accepts a withdrawal only of the **full** locked balance, which a claim can take 256
blocks later (**observed** on Atlantic).

To sponsor anything on chain a deployment needs the vault funded above the chain's water level and a
maximum gas price set. We have not done that: the level is far beyond faucet amounts.

### What was tested

| What | How |
|---|---|
| Scenarios in [scenarios/reference-policy](../scenarios/reference-policy/) | `check`, node simulation on a copy |
| Caller check, owner only functions, rule removal, call shape, ERC-165 | `test/QuotaSponsorChecks.sol` (in the repository), run on the node: [below](#run-the-contract-checks) |
| A real deployment behaves as the copy did | [evidence/overlay-validation](../evidence/overlay-validation/) |
| `lock`, `requestWithdraw`, `claim` with real funds | same folder |

Not tested: a sponsored transaction paid by this contract.

### Run the contract checks

In a clone, after `npm ci`:

```
npm run check:contracts
```

Read only, no key. It compiles the check contract and `QuotaSponsor`, lays the check contract over
an empty address for one `eth_call` on the node, where it deploys the policy and exercises it, and
prints how many checks failed. Nothing is deployed and nothing is sent. Exit code 0 only if every
check passed. `npm run reproduce` runs it too.

## Other files

| File | What it is |
|---|---|
| `SequenceDriver.sol`, `SetupDriver.sol` | never deployed; laid over addresses for one `eth_call`. Their bytes are embedded in the library and a test checks they match |
| `mutant/` | deliberately wrong policies, **do not deploy**: see [FIELD-ORDER.md](../docs/FIELD-ORDER.md) and [IDENTITY.md](../docs/IDENTITY.md) |
| `test/` | contracts run only to check things |
