# Proving a scenario on chain

`check` asks the node what it would do. `prove` sends the requests, after publishing what it expects,
and keeps the evidence. `verify` lets anyone re-derive that evidence without a key.

## A first run

```
wontpay key new                        # writes .env, prints only the address
# send that address a little PHRS from a faucet: an account that never received anything cannot send
wontpay prove my-scenario.yaml --key user=WONTPAY_PRIVATE_KEY
wontpay verify .wontpay/runs/<run>/pack
```

## The bundled FaucetSponsor file

The bundled FaucetSponsor files name the burn address as `user`, so that `check` does not depend on
anyone's remaining allowance. With `--key user=...` your account takes its place.

Its last step shows the node rejecting an account that does not exist, so it takes a second key that
is **never funded**:

```
wontpay key new                                                   # fund this one
wontpay key new --key-file .env.unfunded --name UNFUNDED_KEY      # never fund this one
wontpay prove scenarios/faucet-sponsor.yaml --allow-charged --key-file .env --key-file .env.unfunded --key user=WONTPAY_PRIVATE_KEY --key unfunded=UNFUNDED_KEY
```

Two steps are refusals the funded account pays for. In our run the whole thing cost it
0.000084 PHRS. The signed transaction of the rejected step stays in the run folder; it would become
valid if that address were ever funded.

## Direct calls

```
wontpay prove scenarios/faucet-direct-calls.yaml --key user=WONTPAY_PRIVATE_KEY
```

Two ordinary transactions: the account claims its own request, which spends its own allowance, then
another account's, which must not. Both are paid by the sender, about 0.00005 PHRS each. They are
committed to like every step. Before signing, the node is asked again, and the step is not signed if
the outcome **or** the simulated answer differs from what was committed. What can be asserted on
chain is in [SCENARIOS.md](SCENARIOS.md#a-direct-call-to-willpay).

## Keys

- `--key <account>=<VARIABLE>` says which variable holds the key of a scenario account. Scenario
  files never name keys. The account's address becomes the key's address, whatever the file says.
- `--key-file <path>` says where those variables are; repeat it for several files; default `.env`.
- On Linux and macOS, `key new` writes the file with mode 600, and a file readable by group or
  others is refused.
- **On Windows neither can be done:** the system does not report who can read a file. wontpay says
  so in one line and uses the file. It inherits the permissions of its folder, so keep it somewhere
  only you can read, such as inside your user folder.
- The flag is not called `--env-file` because Node treats that argument as its own, even after the
  script name: it stops on a missing file and applies `NODE_OPTIONS` found inside.
- Only `prove` reads a key. It is never printed or written anywhere.

## What happens

1. `check` runs. Unless every step passes with a definite expectation, nothing is sent. With
   `--step <n>` (repeatable) only those steps of one file are planned and sent.
2. Steps expected to be refused charge their sender, so they need `--allow-charged`. Steps expected
   to move a watched account's quota (`expect.moves`) spend it, so they need `--allow-moves`.
3. The plan shows, per step, what the sender is likely to pay and the most it could pay, then asks
   for `yes` (or takes `--yes`). Only chain 688689 is accepted.
4. **Commitment.** One account sends itself a plain transaction whose data is the hash of the plan
   (every request with its expectation and prediction) and of the state at the block it was made.
   The sender is the first one able to, or `--committer <account>`: any account of the file with a
   key, also one that takes part in no step, so a tested account pays only for its own requests.
5. One step at a time: ask the node again, sign, store the signed transaction, broadcast, wait,
   work out from the chain who paid, compare with the committed prediction. The first mismatch
   stops the run. With `watch`, asking again includes what the step would do to every watched
   account but its sender: if one would change by anything other than what the plan commits to, or
   that cannot be established, the step is **not signed**, so the quota is still there. Bytes
   already signed and sent again with `--rebroadcast` are not simulated again.
6. The evidence pack is written, also after a stop.

A step predicted `rejected` is sent too: that is how the rejection is shown. It costs nothing if the
node refuses it.

`--max-spend "0.001 PHRS"` stops before a send whose likely cost would take the senders past that.
The likely cost of a refusal is a gas estimate of `willPay`, so this is a guard, not a guarantee:
the guaranteed ceiling is the "at most" column of the plan.

## Interruptions

The run is stored in `.wontpay/runs/<run>/`. It holds signed transactions, which anyone could
broadcast, so it is ignored by git and, on Linux and macOS, readable only by you (on Windows it has
the permissions of the folder you run in).

```
wontpay prove --resume .wontpay/runs/<run> --key user=WONTPAY_PRIVATE_KEY
```

A step that was already signed is looked up by its hash. Nothing new is ever signed for it. If the
chain does not have it, `--rebroadcast` sends the stored bytes again, after naming the transaction
and asking once more (`--yes` answers both questions). The bytes are not simulated again first. While a run has a transaction
of unknown fate, a new run for the same account is refused.

## The evidence pack (schema version 1)

| File | Content |
|---|---|
| `pack.json` | run id, endpoint host, complete or stopped, and which step files exist |
| `plan.json` | the committed requests, expectations and predictions |
| `snapshot-before.json` | sponsor, vault and account state at the planning block |
| `commitment.json` | the hash and the transaction that published it |
| `steps/NN.json` | transaction, signed bytes, receipt, sender balance and vault before and after, quota, verdict; for a direct call also the sponsor's log count and the simulated answer; with `watch`, each watched quota at both blocks |
| `snapshot-after.json` | the same state after the run |
| `attribution.md` | who paid and how we know, generated from the files above |

Signed bytes are included only for transactions that are on chain. Integers are decimal strings.
There is no key material.

## verify

Reads everything again and compares: the commitment hash against the transaction, that it was mined
before every step, that each transaction is the planned one, both snapshots, and each verdict,
balance and quota, using the same code that wrote them. The write-up must be exactly what the data
produces.

It cannot show: that no other run was made and left out; the node's message for a rejected step
(a rejection leaves no record); the node answers recorded just before signing. It needs an endpoint
that still serves state at those blocks.

With [`watch`](SCENARIOS.md#watching-other-accounts) the watched quotas are read again at every
step, and a step on which one moved did not go as committed.

An endpoint that serves the wrong old state, or cannot say something the pack records (whether an
empty account exists, the vault's price limit), gets no verdict (exit 3), never `FAILED`.

Exit codes: 0 the pack matches and every step went as committed; 1 the pack differs from the chain,
or a step missed its prediction; 3 not every planned step was run, or it cannot be judged.

A direct call is checked the same way: the signed bytes against the plan (including whose request it
claims), status, logs, quota, and the simulation of its answer on the previous block, repeated.

The packs in [evidence/rehearsal](../evidence/rehearsal/) are real runs.
