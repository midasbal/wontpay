# wontpay

willPay? Find out before you do.

See what the Pharos node would decide for your sponsor policy before you deploy or fund it. For
funded sponsors, prove the verdicts on-chain.

**Work in progress.** Needs Node 24.2 or later, on Linux, macOS or Windows. Windows is tested by
CI only, and there wontpay [cannot check who can read a key file](docs/PROVE.md#keys).

## Reproduce what we claim

```
npm ci
npm run reproduce
```

No key, no funds, nothing is sent. It verifies every evidence pack against the chain, runs both
demos, checks every bundled scenario, and ends with one table of what passed and what each item
shows. The exit code is non-zero if anything did not hold.
Our full run took 6 minutes and 571 requests, including one announced pause of about 2 minutes
for the public endpoint's limit.
`node scripts/reproduce.ts --quick` runs the packs and demos only, without a pause.

To send the proofs yourself, with a fresh testnet account of your own:

```
npm run reproduce:send
```

It makes the keys, says where to get PHRS and how much, shows the cost and asks before sending, then
verifies the evidence it produced. See [docs/PROVE.md](docs/PROVE.md#the-bundled-proofs-in-one-command).

## Commands

In a clone, after `npm ci`, these four need no key and send nothing:

```
npm run build
node dist/cli/main.js explain 0xdd2aea0a44432a63107145f0564b77591e64a7a71dd486b53ffee969a76055ea   # what happened, and who paid
node dist/cli/main.js check scenarios/faucet-sponsor.yaml       # would the node accept this?
node dist/cli/main.js snapshot scenarios/faucet-sponsor.yaml    # starting state of accounts and sponsor
node dist/cli/main.js verify evidence/rehearsal/faucet-sponsor  # re-derive a real run from the chain
```

**Test a policy before you deploy it.** Give the contract and its setup calls; the node judges it:

```
node dist/cli/main.js check scenarios/reference-policy/rules.yaml
npm run demo:field-order    # a bug a unit test passes and the node does not
npm run demo:identity       # a flawed policy that lets a stranger spend a user's quota
```

A scenario can also describe [a direct call to willPay](docs/SCENARIOS.md#a-direct-call-to-willpay),
which spends quota without sponsoring anything
([example](scenarios/faucet-direct-calls.yaml)).

**Find out what it reacts to.** Give one request it approves; `probe` changes one thing at a time,
searches each limit, and writes every line as a scenario for `check` and `prove`:

```
node dist/cli/main.js probe scenarios/probe/identity.yaml     # a flaw, shown on one line
node dist/cli/main.js probe scenarios/faucet-sponsor.yaml --step 1 --out limits.yaml
```

See [docs/PROBE.md](docs/PROBE.md).

See [docs/SCENARIOS.md](docs/SCENARIOS.md#a-policy-that-is-not-deployed),
[docs/FIELD-ORDER.md](docs/FIELD-ORDER.md), [docs/IDENTITY.md](docs/IDENTITY.md) and the reference policy in
[contracts](contracts/README.md).

**From your own code.** `preflight` answers the same question for one request, and
[examples/send-sponsored.ts](examples/send-sponsored.ts) sends only what the node predicts the
sponsor will pay for. See [docs/PREFLIGHT.md](docs/PREFLIGHT.md).

`prove` sends, with your own testnet key, after publishing on chain what it expects:

```
node dist/cli/main.js key new          # then send the address it prints a little PHRS
node dist/cli/main.js prove scenarios/faucet-direct-calls.yaml --key user=WONTPAY_PRIVATE_KEY
```

Scenario files: [docs/SCENARIOS.md](docs/SCENARIOS.md). Sending and evidence:
[docs/PROVE.md](docs/PROVE.md).

## Endpoints

Tested on Pharos Atlantic, 2026-12-08:

| What wontpay needs | `atlantic.dplabs-internal.com` (default) | Alchemy (`pharos-atlantic.g.alchemy.com`) |
|---|---|---|
| `payer` with code overrides in `eth_call`, both fee forms | works | works |
| storage replaced by `state` (undeployed policies) | works | works |
| state at old blocks (tried 2.4 million blocks back) | works | works |
| `eth_getProof` saying whether an account exists | works | works |
| `eth_estimateGas` with `payer` | works | works |
| `eth_getBlockReceipts`, `eth_createAccessList` | works | works |
| `explain`, `check`, `snapshot`, `verify` | works | works |
| `prove` (sending) | works | not tried |

**Reviewing this?** Use the default: nothing to set up. It allows 500 requests per 5 minutes, and
one `check` or `verify` of a bundled file takes some tens. `npm run reproduce` keeps all it does
inside one window. **Separate commands each pace only themselves**, so many run back to back can pass
the limit together. If the endpoint then says there were too many requests, wontpay says so, waits,
and gives up after about six minutes. A send is never repeated.

To use another endpoint, set `WONTPAY_RPC_URL`. Prefer that to `--rpc` for a URL with an API key in it,
which would end up in your shell history. Reports and evidence packs record the host only.

Other endpoints have not been tried. `check` and `prove` test one first and stop, naming what is
missing, rather than answer; `verify` gives no verdict if old state or a recorded fact cannot be
read.

## Development

```
npm ci
npm run build
npm run lint
npm test                                               # offline: tests replay recorded chain data
npm run test:live                                      # read only, asks the public endpoint
```

Licence: Apache-2.0.
