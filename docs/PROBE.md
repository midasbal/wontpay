# Probing a request

`check` answers "is this what I expected?". `probe` is for before you know what to expect: take one
request your policy approves, change one thing at a time, and see what the node answers and where
each limit is. It sends nothing and needs no key.

In a clone of the repository, after `npm ci` and `npm run build`:

```
node dist/cli/main.js probe scenarios/probe/identity.yaml
node dist/cli/main.js probe scenarios/faucet-sponsor.yaml --step 1 --out limits.yaml
```

| Argument | Meaning |
|---|---|
| `<file>` | a [scenario](SCENARIOS.md): a deployed sponsor, or a policy that is not deployed |
| `--step <n>` | which request; default: the only sponsored step expected to succeed |
| `--account third=0x..` | the account that takes no part; default `0x2222..2222` |
| `--out <file.yaml>` | write every line as a scenario; nothing is overwritten |
| `--json` | everything, including the text of the files |

Exit codes: 0 something was found, 3 nothing can be concluded, 2 bad file or arguments, 4 RPC
failure. A probe of a bundled file takes 30 to 90 requests.

**Use an account your policy serves.** If it gets nothing approved, `probe` says "nothing can be
concluded" and stops: refusing every variant of a request it would refuse anyway shows nothing. It
does the same, and says why, when the request as written fails on its gas limit: the search moves the
limit itself, so it asks about gas only for the request it was given, and not for the variants.

## An example

A [deliberately flawed policy](IDENTITY.md) that reads the account to charge from `payerData`,
probed with the user's ordinary request. The closing list of limits is left out here.

```
Probe of "an ordinary request" (scenarios/probe/identity.yaml, step 1)
sponsor PayerDataIdentity, not deployed, overlaid; block 34188894, base fee 1 gwei. Simulation only: nothing is sent.
user 0xdDB104E537a4A5Ed29d302E55a3ABE7F9Ff8f479, quota 0.003 PHRS
third 0x2222222222222222222222222222222222222222

As written: success, sponsor pays, own quota -0.00015 PHRS

One change, sent as a sponsored transaction
  2  another target                       refused, sender pays
  3  another selector                     refused, sender pays
  4  payerData names third                refused, sender pays
  5  sent by third                        refused, sender pays   user unmoved
  6  sent by third, payerData names user  success, sponsor pays  user MOVED -0.00015 PHRS

Claimed in a direct call to willPay (only it can carry another chain ID, nonce or call list)
  7  claimed unchanged        willPay true
  8  claimed with chain ID 1  willPay false
  9  claimed with nonce 1023  willPay true
 10  claimed with no call     willPay false
 11  claimed with two calls   willPay false
 12  claimed by third         willPay false  user unmoved

willPay approves these values of one field, the others as written
  gas limit     up to 200,000           steps 13, 14
  maxFeePerGas  up to 20 gwei           steps 15, 16
  tip           any (tried up to 2^96)
  value         0 PHRS only             step 17

In order: third claims the request (willPay false, user unmoved), then user sends it (success, sponsor pays).
```

The policy reacts to the target, the selector, the value, the chain ID and the number of calls; its
gas cap is 200,000; and line 6 shows that a stranger who names the user is sponsored out of the
user's quota. `probe` does not call that a finding. It shows what happens to the accounts in
`watch`, and you decide what should happen.

## What is tried

| Part | What |
|---|---|
| single changes, sponsored | another target, another selector, `payerData` naming the third account, the third account sending, the third sending with `payerData` naming you |
| direct calls to `willPay` | the request unchanged, chain ID 1, nonce + 1000, no call, two calls, the third account claiming your request |
| limits | gas limit, `maxFeePerGas`, tip, value: which values are approved, the other fields as written |
| in order | the third account claims your request, then you send it |

The node fills the chain ID, the nonce and the call list from the transaction itself, so only a
direct call can show `willPay` different ones. Such a line tells you what the policy would accept
from [anyone calling it](SCENARIOS.md#a-direct-call-to-willpay), not what a sponsored send can do.

Your account is added to `watch` (with whatever the file already watches), so every line on which it
takes no part says whether its quota moved. That needs a `quota` view in the file.

**Lines marked `!`** state facts that follow from the table:

- a request is refused although `eth_call` in one fee form says success: a client trusting that form
  would send it, and a refused sender pays;
- the request is not approved and every approved fee (or gas limit) found is below what a
  transaction can carry. This is said of that field with the others as written, not of the policy;
- the node and the search disagree about a value: trust the numbered step.

## How limits are found

`willPay` is asked directly, many values in one read-only call: 0, the value as written, the powers
of 256 and the largest value (`2^64-1` for gas, `2^96` for the others), then the gap around every
change of answer until it is exact. The values on both sides of each limit then become steps of the
file and are judged by the same code as `check`: as a sponsored transaction where the node would
include one, otherwise as a direct claim. A field whose answer keeps changing is reported as not
being a threshold.

An approved value need not be sendable: `willPay` may approve a gas limit or fee that no transaction
can carry. A limit "up to 200,000" says nothing about the smallest gas your call needs.

## The files

`--out limits.yaml` writes:

- `limits.yaml`: one step per line of the report, with `order: independent`, since every line starts
  from the same state;
- `limits.claim.yaml`: the two steps in order, if the request was approved.

Both pass `check` as written, at the block they were made and for as long as the answers hold. A
limit that comes from a quota holds for that period and your remaining quota.

**A generated file is a baseline, not a judgement.** Its expectations are what the policy did when it
was probed, as in a snapshot test. A passing `check` means the policy still behaves that way, not
that the behaviour is correct: a file written from a flawed policy passes while the flaw is there.
Read every line, and change the expectations that should be otherwise before you rely on the file as
a test.

Where a watched account did move, the step says so (`expect.moves`), so that the file records what
the policy does today. **To turn it into a test of what it should do, delete the `moves` entry** (and
change `outcome` to `refused`): `check` then fails and names the account.

### Sending a line

`user` is the key in `.env` (`key new`), `third` a second one. Both need a little PHRS.

```
node dist/cli/main.js key new                                            # skip if you have a .env
node dist/cli/main.js key new --key-file .env.third --name THIRD_KEY
node dist/cli/main.js prove limits.claim.yaml --key-file .env --key-file .env.third --key user=WONTPAY_PRIVATE_KEY --key third=THIRD_KEY
node dist/cli/main.js prove limits.yaml --step 6 --key-file .env.third --key third=THIRD_KEY --allow-moves
```

- Probe with the account whose key you hold (`--account user=0x...`, or the address in the file):
  `payerData` names it by address, which a different key later would not change.
- Each sender needs a key: `third` too for the lines it sends.
- Refused lines need `--allow-charged`, lines that move a watched account `--allow-moves`, which
  spends that quota.
- A file about a policy that is not deployed cannot be sent. After deploying, replace `sponsor:` with
  its `address`.

## What it cannot know

- One field is changed at a time. Two changes together may be treated differently.
- Between two values tried with the same answer nothing is known: one threshold per change is
  assumed. A policy that approves one particular number in a refused range is not found.
- Targets, selectors, accounts and `payerData` layouts it was not given stay unknown. It cannot
  discover an allowlist.
- The request is judged on its own, from the state of one block: not after the other steps of your
  file, and not on another day.
- It says what the policy does, never whether that is safe.
