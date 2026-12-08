# wontpay

willPay? Find out before you do.

See what the Pharos node would decide for your sponsor policy before you deploy or fund it. For
funded sponsors, prove the verdicts on-chain.

**Work in progress.** These commands work. They need no key and send nothing:

```
npm ci && npm run build
node dist/cli/main.js explain <txHash>                          # what happened, and who paid
node dist/cli/main.js check scenarios/faucet-sponsor.yaml       # would the node accept this?
node dist/cli/main.js snapshot scenarios/faucet-sponsor.yaml    # starting state of accounts and sponsor
```

Scenario files are described in [docs/SCENARIOS.md](docs/SCENARIOS.md).

Licence: Apache-2.0.
