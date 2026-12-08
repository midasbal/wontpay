# Rehearsal runs

Two real `wontpay prove` runs against FaucetSponsor on Pharos Atlantic, 2026-12-08, with our own
test accounts. Check either without a key:

```
npm ci && npm run build
node dist/cli/main.js verify evidence/rehearsal/faucet-sponsor
node dist/cli/main.js verify evidence/rehearsal/faucet-quota-order
```

| Pack | Scenario | What it shows |
|---|---|---|
| `faucet-sponsor` | `scenarios/faucet-sponsor.yaml` | an approval; two refusals the sender paid for, one that the node's `maxFeePerGas` simulation approves; a never-funded sender rejected by the node |
| `faucet-quota-order` | `scenarios/faucet-quota-order.yaml` | two identical requests, each fine alone: the second is refused after the first used the quota |

These are rehearsals on a public sponsor. They are not the challenge's isolation cases.
