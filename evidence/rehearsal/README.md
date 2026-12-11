# Rehearsal runs

Real `prove` runs against FaucetSponsor on Pharos Atlantic with our own test accounts: the first four on
2026-12-08, the two race packs on 2026-12-10 and 2026-12-11. Check any of them without a key:

```
npm ci
npm run build
node dist/cli/main.js verify evidence/rehearsal/faucet-sponsor
node dist/cli/main.js verify evidence/rehearsal/faucet-quota-order
node dist/cli/main.js verify evidence/rehearsal/faucet-direct-calls
node dist/cli/main.js verify evidence/rehearsal/faucet-direct-calls-watch
node dist/cli/main.js verify evidence/rehearsal/faucet-race-unguarded
node dist/cli/main.js verify evidence/rehearsal/faucet-race-guarded
```

| Pack | Scenario | What it shows |
|---|---|---|
| `faucet-sponsor` | `scenarios/faucet-sponsor.yaml` | an approval; two refusals the sender paid for, one that the node's `maxFeePerGas` simulation approves; a never-funded sender rejected by the node |
| `faucet-quota-order` | `scenarios/faucet-quota-order.yaml` | two identical requests, each fine alone: the second is refused after the first used the quota |
| `faucet-direct-calls` | `scenarios/faucet-direct-calls.yaml`, before it had `watch` | `willPay` called directly: with the caller's own request it used 0.0002 PHRS of allowance and sponsored nothing; with another account's it changed nothing |
| `faucet-race-unguarded` | `scenarios/race/faucet-race-unguarded.yaml` | two requests of one account, each fine alone and together over its daily allowance, the second sent while the first is in flight: the first is sponsored, the second is included and refused, and its sender pays |
| `faucet-race-guarded` | `scenarios/race/faucet-race-guarded.yaml` | the same two requests with `guard: true`, on another UTC day: the first is sponsored, the second is held by the guard while the first is in flight, and nothing is signed or sent for it; `guard.json` holds the decision and `verify` reads it again |
| `faucet-direct-calls-watch` | `scenarios/faucet-direct-calls.yaml` as it is now, with `watch: [other]` | the same two calls, with the other account's allowance read at the block before and the block of each: asserted unmoved on the first, and judged by the step's own expectation on the second, where it is the claimed account |

The two race packs name the scenario path they were run from on our machine
(`/root/pharos-gasless/m4/guard/...`), because they were run from a folder outside this repository; the same
files are in `scenarios/race/`. They are not checked by `check` or `reproduce`: each ran once on a day when its
account had the whole allowance, and a check now would read today's. See
[the race in SUBMISSION_PROOF.md](../../SUBMISSION_PROOF.md#the-race).

The scenario files now name the burn address as their sender, so that `check` does not depend on
anyone's allowance. The first two runs used the test wallet the files named then; each pack holds
the accounts it was run with, and `verify` reads those.

**Step 4 of `faucet-sponsor` was sent a second time.** Later on 2026-12-08 another run of ours used
the same never-funded key, which signed the same bytes. The node refused them again, then listed them
as pending by hash for several minutes; no block holds them and the address still did not exist. The
pack's claim is about its own run. Should a node list them, or a block ever hold them, `verify` says so
under "After the run". `prove` now refuses to sign bytes that these packs record.

These are rehearsals on a public sponsor. They are not the challenge's isolation cases.
