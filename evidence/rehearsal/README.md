# Rehearsal runs

Real `wontpay prove` runs against FaucetSponsor on Pharos Atlantic, 2026-12-08, with our own test
accounts. Check any of them without a key:

```
npm ci && npm run build
node dist/cli/main.js verify evidence/rehearsal/faucet-sponsor
node dist/cli/main.js verify evidence/rehearsal/faucet-quota-order
node dist/cli/main.js verify evidence/rehearsal/faucet-direct-calls
node dist/cli/main.js verify evidence/rehearsal/faucet-direct-calls-watch
```

| Pack | Scenario | What it shows |
|---|---|---|
| `faucet-sponsor` | `scenarios/faucet-sponsor.yaml` | an approval; two refusals the sender paid for, one that the node's `maxFeePerGas` simulation approves; a never-funded sender rejected by the node |
| `faucet-quota-order` | `scenarios/faucet-quota-order.yaml` | two identical requests, each fine alone: the second is refused after the first used the quota |
| `faucet-direct-calls` | `scenarios/faucet-direct-calls.yaml` | `willPay` called directly: with the caller's own request it used 0.0002 PHRS of allowance and sponsored nothing; with another account's it changed nothing |
| `faucet-direct-calls-watch` | the same file with `watch: [other]` | the same two calls, with the other account's allowance read at the block before and the block of each: asserted unmoved on the first, and judged by the step's own expectation on the second, where it is the claimed account |

The scenario files now name the burn address as their sender, so that `check` does not depend on
anyone's allowance. The first two runs used the test wallet the files named then; each pack holds
the accounts it was run with, and `verify` reads those.

These are rehearsals on a public sponsor. They are not the challenge's isolation cases.
