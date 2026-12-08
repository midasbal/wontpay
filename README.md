# wontpay

willPay? Find out before you do.

See what the Pharos node would decide for your sponsor policy before you deploy or fund it. For
funded sponsors, prove the verdicts on-chain.

**Work in progress.** These commands work. The first four need no key and send nothing:

```
npm ci && npm run build
node dist/cli/main.js explain <txHash>                          # what happened, and who paid
node dist/cli/main.js check scenarios/faucet-sponsor.yaml       # would the node accept this?
node dist/cli/main.js snapshot scenarios/faucet-sponsor.yaml    # starting state of accounts and sponsor
node dist/cli/main.js verify evidence/rehearsal/faucet-sponsor  # re-derive a real run from the chain
```

`prove` sends, with your own testnet key, after publishing on chain what it expects:

```
node dist/cli/main.js key new
node dist/cli/main.js prove <scenario.yaml> --key <account>=WONTPAY_PRIVATE_KEY
```

Scenario files: [docs/SCENARIOS.md](docs/SCENARIOS.md). Sending and evidence:
[docs/PROVE.md](docs/PROVE.md).

Licence: Apache-2.0.
