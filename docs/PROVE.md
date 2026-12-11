# Proving a scenario on chain

`check` asks the node what it would do. `prove` sends the requests, after publishing what it expects,
and keeps the evidence. `verify` lets anyone re-derive that evidence without a key.

## A first run

Commands here are run in a clone of the repository, after `npm ci` and `npm run build`.

```
node dist/cli/main.js key new          # writes .env, prints only the address
```

Send that address testnet PROS from one of the [faucets](#funds) (an account that never received
anything cannot send), then:

```
node dist/cli/main.js prove scenarios/faucet-direct-calls.yaml --key user=WONTPAY_PRIVATE_KEY
```

It ends with the command that verifies the pack it made. Use your own scenario file the same way.
`npm run reproduce:send` does all of this for the bundled proofs ([below](#the-bundled-proofs-in-one-command)).
If you ran that first and have no `.env`, the command above reads its key file, `.env.reproduce`,
and says so. `key new` never overwrites a file: with a `.env` already there, skip it or add
`--key-file <another file>`.

## Funds

| Faucet | |
|---|---|
| https://port.pharos.xyz/faucet/ | official |
| https://faucets.chain.link/pharos-atlantic-testnet | |
| https://zan.top/faucet/pharos | gave us 0.01 PROS |

All three proofs of `reproduce:send` cost one of our accounts 0.00024 PROS. Do not read that as a
limit: the command shows the most it could cost before asking, and its [spend cap](#the-spend-cap),
0.001 PROS by default, is a guard, not a guarantee.

## The bundled FaucetSponsor file

The bundled FaucetSponsor files name the burn address as `user`, so that `check` does not depend on
anyone's remaining allowance. With `--key user=...` your account takes its place.

Its last step shows the node rejecting an account that does not exist, so it takes a second key that
is **never funded and new for every run**:

```
node dist/cli/main.js key new --key-file .env.funded --name FUNDED_KEY             # fund this one
node dist/cli/main.js key new --key-file .env.unfunded --name UNFUNDED_KEY      # never fund this one
node dist/cli/main.js prove scenarios/faucet-sponsor.yaml --allow-charged --key-file .env.funded --key-file .env.unfunded --key user=FUNDED_KEY --key unfunded=UNFUNDED_KEY
```

Two steps are refusals the funded account pays for. In our run the whole thing cost it
0.000084 PROS. The signed transaction of the rejected step stays in the run folder; it would become
valid if that address were ever funded.

For another run, make another never-funded key (under a new file name). Signing is deterministic: the
same key, nonce and request give the same bytes, so a reused key sends an old transaction again.
`prove` refuses, before anything is paid, to sign bytes recorded in a pack under `evidence/`. It does
not know about packs of yours that are elsewhere.

## The bundled proofs in one command

```
npm ci
npm run reproduce:send
```

It makes your key if it is not there (`.env.reproduce`, ignored by git) and a never-funded key for
this run alone (in the run's folder under `.wontpay/reproduce/`). It stops before sending anything if
your account is unfunded (it prints the address and the faucets) or if today's FaucetSponsor
allowance is too low. It shows what you are likely to pay and the most you could, asks once for `yes`, proves the
three FaucetSponsor files and verifies each pack it made. Packs go under `.wontpay/reproduce/`;
the committed ones are not touched.

Flags go to the script itself (this form works in every shell):

```
node scripts/reproduce.ts --send --only faucet-sponsor --only faucet-direct-calls
node scripts/reproduce.ts --send --key-file .env --key-name WONTPAY_PRIVATE_KEY
```

`--only` picks files. `--yes` does not ask. `--max-spend` (default 0.001 PROS) is a
[spend cap](#the-spend-cap).
`faucet-quota-order` needs 0.006 of the 0.01 PROS daily allowance, so one account can prove all
three once a day.

## Direct calls

```
node dist/cli/main.js prove scenarios/faucet-direct-calls.yaml --key user=WONTPAY_PRIVATE_KEY
```

Two ordinary transactions: the account claims its own request, which spends its own allowance, then
another account's, which must not. Both are paid by the sender, about 0.00005 PROS each. They are
committed to like every step. Before signing, the node is asked again, and the step is not signed if
the outcome **or** the simulated answer differs from what was committed. What can be asserted on
chain is in [SCENARIOS.md](SCENARIOS.md#a-direct-call-to-willpay).

## Keys

- `--key <account>=<VARIABLE>` says which variable holds the key of a scenario account. Scenario
  files never name keys. The account's address becomes the key's address, whatever the file says:
  the bundled files hold a placeholder for exactly that.
- `--pin` turns that off, for a file whose addresses are the accounts you mean. Every address the
  file writes is kept, `--account` and `WONTPAY_ACCOUNT_<NAME>` are refused, a key for an account
  with no address in the file is refused, and `prove` stops before it asks the chain anything if
  any key does not belong to its account. The message names the two public addresses, never a key.
  Without `--pin` the same refusal applies to a key whose address was supplied by `--account` or the
  environment and differs. Use it when one swapped variable would spend another account's quota.
- `--key-file <path>` says where those variables are; repeat it for several files; default `.env`.
- On Linux and macOS, `key new` writes the file with mode 600, and a file readable by group or
  others is refused.
- **On Windows neither can be done:** the system does not report who can read a file. wontpay says
  so in one line and uses the file. It inherits the permissions of its folder, so keep it somewhere
  only you can read, such as inside your user folder.
- The flag is not called `--env-file` because Node treats that argument as its own, even after the
  script name: it stops on a missing file and applies `NODE_OPTIONS` found inside.
- Of the commands only `prove` reads a key, as do `npm run reproduce:send`, which runs it, and the
  example script. A key is never printed, and none of them writes it anywhere.

## What happens

1. `check` runs. Unless every step passes with a definite expectation, nothing is sent. With
   `--step <n>` (repeatable) only those steps of one file are planned and sent.
2. Steps expected to be refused charge their sender, so they need `--allow-charged`. Steps expected
   to move a watched account's quota (`expect.moves`) spend it, so they need `--allow-moves`.
   When the file declares no quota view, `prove` finds the sponsor's getter as `check` does and uses
   it for the plan and the evidence, so what the pack records is what was read.
3. The plan shows, per step, an estimate of what the sender pays and the most it could pay, then
   asks for `yes` (or takes `--yes`). The estimates come from the node's gas estimates, which have
   run above what was then charged. An estimate is shown to nine significant digits; an upper bound
   (the "at most" column and the worst cases under the table) is rounded up to the same nine, never
   down; what was paid is never rounded. So 534770000000001 wei is an estimate of 0.00053477 PROS and
   a bound of 0.000534770001 PROS. Only chain 688689 is accepted. An account that cannot pay for its
   step is named, with the faucets, and nothing is signed. Under the table, a step whose gas limit is
   the cause of its prediction, or whose approved call reverts (`app-revert`: the sponsor is charged
   and the quota used anyway), is named with the sentence `check` gives for it, so a refusal
   that is only a gas limit is not sent by mistake.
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
node refuses it. `rejected` says what happened **during the run**: no block up to its end holds the
transaction, and the sender's nonce and balance did not move. A node may go on listing a refused
transaction as pending for a while; that is printed as a note. An account that exists could still see
such a transaction included later, so read the note.

### The spend cap

`--max-spend "0.001 PROS"`: before each transaction, what the senders have paid in this run plus the
estimate for that step must stay within it, or the run stops. It is a guard, not a guarantee, since
the charge can differ from the estimate. The most the senders could pay is the "at most" column of the
plan.

### Dry run

`npm run wontpay -- prove <file> --dry-run [--committer <name>] [--allow-charged] [--allow-moves] [--max-spend <amount>]`
does everything `prove` does before it asks, with **no key**, and then stops. It checks the same
things in the same order and refuses for the same reasons: another chain, a file that judges each step
on its own (`order: independent`), a step that does not pass `check` or has no definite expectation,
refused steps without `--allow-charged`, moving steps without `--allow-moves`, an account that cannot
pay for the commitment, an unfinished earlier run. It then prints the plan table `prove` would print
and, with `--max-spend`, the spend cap row by row: before the commitment its limit times its max fee,
before each step what the senders have paid by then (the commitment at its limit and the base fee,
steps at their estimates) plus that step's estimate, with the row where `prove` would stop (exit 5).

The addresses are the ones written in the file, as with `--pin`: the file must write one for every
account, and `--account`, `WONTPAY_ACCOUNT_<NAME>` and any key are refused (`--key`, `--key-file`,
`--yes`, `--pack`, `--resume`, `--rebroadcast` too, exit 2). Nothing is signed or sent in any case:
the library function `dryRun(rpc, suite, options)` takes no signer and no ledger, writes no run
folder, and returns `sent: false`. What it cannot do is what needs a key or a later state: that the
key of each account is its address, the nonces at the time of sending, the state each step is
asked again in, and whether a transaction is one already published. `prove` still checks those.
`--json` prints `{ dryRun: true, runs: [{ sent: false, committer, plan, commitment, steps, cap }] }`.

## Interruptions

The run is stored in `.wontpay/runs/<run>/`. It holds signed transactions, which anyone could
broadcast, so it is ignored by git and, on Linux and macOS, readable only by you (on Windows it has
the permissions of the folder you run in).

Pressing Ctrl-C prints the command that continues the run, and a new run beside an unfinished one
says so before asking. The general form:

```
node dist/cli/main.js prove --resume .wontpay/runs/<run> --key user=WONTPAY_PRIVATE_KEY
```

Add `--key-file` if the key is not in `.env` (or `.env.reproduce` when there is no `.env`). Before
asking for `yes`, resume lists the open steps, what is still to be signed and the most it can cost.

A step that was already signed is looked up by its hash. Nothing new is ever signed for it. If the
chain does not have it, `--rebroadcast` sends the stored bytes again, after naming the transaction
and asking once more (`--yes` answers both questions). The bytes are not simulated again first. While a run has a transaction
of unknown fate, a new run for the same account is refused.

## The guard and requests sent together

Two keys in a scenario file turn one run into the race of [the guard](GUARD.md), with the same
requests:

```yaml
guard: true            # top level: judge every step with the guard before sending
steps:
  - name: the same request again
    together: true     # send right after the step before, without waiting for its inclusion
    expect: { outcome: held, payer: sender, quota: unchanged }   # with guard: the guard holds it
```

- `together: true` signs and sends the step right after the one before, then waits for both. The
  plan says so ("sent right after the step before"), and the chain decides the order.
- `guard: true` puts the guard in front of every step. A step it sends is signed by `prove` with its
  own key, as always; a step it holds is judged and **never signed or sent**. `outcome: held` is
  written for such a step with the payer and quota **the chain would have shown**, and the plan
  table says "held by the guard, nothing sent". A held step costs nothing and is not counted among
  the transactions. If the guard says send where the file says held, the run stops before sending
  it, after observing what was already sent.
- `together` and `guard` do not mix, `held` needs `guard: true`, and a direct call cannot be held.
- Without these keys nothing changes: the plan, the pack and every committed pack are byte for byte
  what they were, and a test regenerates each of them.

A guarded run is **one burst**. `prove` reads the head once, before the first send, and the guard
judges every step at that block, with the steps already sent held in its ledger as in flight there,
however soon the chain includes them (blocks are about 0.9 s apart, and a judgement takes tens of
seconds: [timing](GUARD.md#timing-the-window-is-about-one-block)). A step is held for one of two
reasons, and the pack says which: **the ledger** (the allowance read at the block covers the request
alone, and what is in flight leaves too little), or **the allowance** (the allowance read at the block
was already below what the request needs, so a preflight alone would refuse it; the step is still
not sent). In the second case the output, `verify` and `attribution.md` say: "the hold came from the
allowance read; the ledger's in-flight subtraction was not what decided it".

A guarded pack adds `guard.json` (the decisions with the inputs they were made from, the block of the burst, the cause of each hold, and whether each earlier step was in flight at that block) and its
`pack.json` says `held` for the step. `verify` reads the decision again, from the chain: that the block precedes the block that holds the request the guard sent, whether each earlier step was in flight or included at it, the allowance at the
recorded block, that each request in flight is a step of the pack with no receipt by then and a nonce
still unused, the bound, and then the decision itself, which must come out the same. For a held step
it also checks that the sender's nonce did not move, that the allowance at the end of the run was
still below what the step needed, and that the sender's balance is the balance before the commitment
less what the commitment and the sender-paid steps cost. A held step sent later by someone is a note,
not a failure. A pack with a `guard` plan and no `guard.json`, or the reverse, differs.

The guarded hold depends on the first step not being included at the head the guard reads: a hold is
a statement about that block.

The two files [`scenarios/race/faucet-race-unguarded.yaml`](../scenarios/race/faucet-race-unguarded.yaml)
and [`scenarios/race/faucet-race-guarded.yaml`](../scenarios/race/faucet-race-guarded.yaml) are the
same two requests without and with `guard: true`; their packs are
[`faucet-race-unguarded`](../evidence/rehearsal/faucet-race-unguarded/attribution.md) (the second
request refused, its sender paid) and
[`faucet-race-guarded`](../evidence/rehearsal/faucet-race-guarded/attribution.md) (the second held, nothing
sent, the hold from the ledger). Each needs the account's whole daily allowance (0.01 PROS, 0.006 PROS
per request), so they were run on different UTC days; `check` is not run on them, because it would read
today's allowance of that account. The result is in [GUARD.md](GUARD.md#proving-the-guard-prove).

### Steps included in one block

Steps sent together may be included in one block, or in consecutive blocks; the chain decides. A
step's quota, its sender's balance and the vault are read at the block before its own and at its own
block. For two steps in one block those two readings are the same for both, so what one step changed
cannot be told from what the other did. `prove` and `verify` therefore judge such steps **together**:

- The quota change of an account over the block is compared with the **sum** of the changes the
  steps naming that account committed to (the same for a watched account, when no step takes part in
  it). The sender's balance change over the block is compared with what the receipts of its steps
  account for: the fees of the steps whose sender paid, and the value of the ones that succeeded.
- Each step's own outcome, payer and sponsor events still come from its own receipt and are compared
  one step at a time, and a mismatch there names the step.
- The order of two transactions from one sender is fixed by their nonces. It is checked from the
  receipts' transaction positions in the block, and a pack that says otherwise differs.
- It is said in the output of `prove` and `verify`, and in `attribution.md`: "Steps 1 and 2 were
  included in one block: their quota and balance were checked together." The write-up then adds a
  section with the combined figures, and marks each shared reading in the step's own section.
  `verify --json` has them under `sameBlock`.

Steps in consecutive blocks are judged step by step as always, and so is a pack in which no two steps
share a block: its `verify` output, JSON and write-up are what they were. The bundled packs have no
such steps.

### The second send while the first is pending

A step sent `together` is sent while the one before it is not yet included. What the node answers to
that send is **not known**: this has not been run on the real chain (UNVERIFIED). `prove` records
whatever it answers, in the step's `send` field and as the write-up says it: either accepted, or
the node's error as it was, with the reading of [`describeSendError`](PREFLIGHT.md#when-the-node-answers-with-an-error)
as a note ("What the error means:"). If the node lists the transaction as pending after an error, the
step may still be included, and is looked up by its hash as for any step; if it does not, the step
is `rejected`, nothing of it is on chain, and the run stops as for any step that did not match its
prediction. `verify` reads either case from the chain and from the pack's own record of the answer.
The offline tests run all three on a constructed chain (accepted, an error that is not listed, an
error that is listed and included in the block of the first), and they are marked as constructed.

## The evidence pack (schema version 1)

| File | Content |
|---|---|
| `pack.json` | run id, endpoint host, complete or stopped, and which step files exist |
| `plan.json` | the committed requests, expectations and predictions |
| `snapshot-before.json` | sponsor, vault and account state at the planning block |
| `commitment.json` | the hash and the transaction that published it |
| `steps/NN.json` | transaction, signed bytes, receipt, sender balance and vault before and after, quota, verdict; for a direct call also the sponsor's log count and the simulated answer; with `watch`, each watched quota at both blocks; optionally `notes`, what `prove` noticed about the step and saved as it said it (the node listing refused bytes as pending, and what it listed at the end of the run). Packs made before this lack the field |
| `snapshot-after.json` | the same state after the run |
| `guard.json` | only for a [guarded](GUARD.md) run: the guard's decisions, their inputs, and its settings |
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

A step that was not included is judged against the run's own window, up to the block of the pack's
final snapshot. A transaction included in that window fails the pack. If the node lists the same
bytes as pending when you verify, or a later block holds them, that is reported under **After the
run** and does not change the verdict. What `prove` saved in a step's `notes` is shown apart, under
**Recorded by prove during the run**, as written (among them "What the error means:", the node's error
to a send said in words, see [the table of errors](PREFLIGHT.md#when-the-node-answers-with-an-error)): `verify` does not derive it again, and the write-up
must still match it, so an edited note fails the pack.

With [`watch`](SCENARIOS.md#watching-other-accounts) the watched quotas are read again at every
step, and a step on which one moved did not go as committed.

An endpoint that serves the wrong old state, or cannot say something the pack records (whether an
empty account exists, the vault's price limit), gets no verdict (exit 3), never `FAILED`.

Exit codes: 0 the pack matches and every step went as committed; 1 the pack differs from the chain,
or a step missed its prediction; 3 not every planned step was run, or it cannot be judged.

A direct call is checked the same way: the signed bytes against the plan (including whose request it
claims), status, logs, quota, and the simulation of its answer on the previous block, repeated.

The packs in [evidence/rehearsal](../evidence/rehearsal/) and [evidence/challenge](../evidence/challenge/) are
real runs. The second holds our run on the organizers' ChallengeSponsor, one pack per question, and
[SUBMISSION_PROOF.md](../SUBMISSION_PROOF.md) tabulates it.
