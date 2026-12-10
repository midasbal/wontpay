# Whose quota? Identity taken from payerData

`payerData` is a field of the request that its sender fills in as they like. A policy that reads
"which account is this for" from it lets anyone spend anyone's quota. The sender check does not help:
the node really does call `willPay` as the sender, who is simply not the account charged.

[contracts/mutant/PayerDataIdentity.sol](../contracts/mutant/PayerDataIdentity.sol) is
**deliberately flawed, do not deploy it**. It is [the reference policy](../contracts/QuotaSponsor.sol)
with the account to charge read from `payerData` (a test checks that nothing else differs). Requests
without `payerData` behave as before, so tests that never set it pass.

## Reproduce it

From a clone of the repository:

```
npm ci
npm run demo:identity
```

Read only: no key, nothing sent. A stranger sends a request naming the user, once against the
reference policy and once against the flawed one:

| Policy | Request | The user's quota |
|---|---|---|
| reference | refused, the sender pays | unmoved |
| flawed | sponsored | falls by 0.00015 PROS, what the stranger's request reserves |

The full report for the flawed one:

```
npm run build
node dist/cli/main.js check scenarios/identity/mutant.yaml     # exits 1: the policy fails
```

## What found it

The scenario has [`watch: [user]`](SCENARIOS.md#watching-other-accounts). The user takes no part in
the request, so its quota must not move, and `check` names it when it does.

Here the outcome is wrong too: a stranger with no quota gets sponsored, which an expectation of
`refused` already catches. `watch` says **whose** quota paid. `expect.quota` cannot: it reads the
sender's own quota, which stays unchanged under both policies.

## Limits

The node's answer is a simulation of a policy that is not deployed (see
[SCENARIOS.md](SCENARIOS.md#a-policy-that-is-not-deployed)). It shows this one flaw on this one
request. It is not an audit, and `watch` only looks at the accounts you list.
