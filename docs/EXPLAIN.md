# Explaining a refusal: `explain --why`

`explain <txHash>` says what happened to a sponsored transaction and who paid. `explain <txHash>
--why` adds the cause: from the hash alone it names why a request was refused or failed, or says
that it cannot tell. It asks the node questions and sends nothing, and needs no key.

```
node dist/cli/main.js explain 0x4729761c30193b80c30d20891d739fa78bf557e592e003e329d6feb65baab384 --why
```

That transaction is step 1 of [pack 08d](../evidence/challenge/08d-sizing-refused). The answer begins:

```
Cause: The gas limit 33,956 covers the transaction but not the sponsor's willPay, which ran out of
gas and so refused (replayed at block 34333238), although the sponsor's own preview says Approved:
a preview is a view and cannot know how much gas willPay needs. The sender paid and no quota was used.
```

It continues with what the cause rests on, and then the ordinary explanation, unchanged. Without
`--why`, `explain` prints exactly what it printed before. `--json` adds the cause, the replay and
the comparison to the document. The library function is `why(rpc, txHash)` and returns the
ordinary `Explanation` inside it.

## What it does

1. **Rebuilds the request from the mined transaction** (type 0x53 and its fields: sender, target,
   data, value, gas limit, fee fields, payer and payer data) and checks that the endpoint's fields
   reproduce the hash and recover the sender.
2. **Reads the state at the block before it** (N-1) and judges the request there with the same
   reasoning `check` uses: the sponsor's decision (`willPay` asked directly with ample gas), the
   node's sponsored simulation with the transaction's own fee fields, the gas diagnosis (asking
   again at a sufficient limit), the sponsor's own preview where it has one, the sender's quota,
   and `paused()`.
3. **Reads the chain's side**: status, gas used, and who was charged by the balances. Never the
   receipt's `payer` field, which repeats the transaction.
4. **Compares the two.** If the replay and the chain disagree (a different outcome, a different
   payer, or an out-of-gas cause that did not use the whole limit) the answer is undetermined and
   says what disagreed. A simulation is never the verdict; the receipt is, and the replay only
   says why.
5. **Names one cause**, always with the block it was replayed at.

| Cause | When | Who paid on chain |
|---|---|---|
| `none` | it succeeded: nothing to explain | the sponsor |
| `sponsor-refused:<Decision>` | `willPay` said no and the sponsor's own preview names the decision (ChallengeSponsor: `InsufficientBudget`, `WrongTarget`, `WrongSelector`, `NonZeroValue`, `GasLimitTooHigh`, `SenderMismatch`, `NotSingleCall`, `WrongChain`, `Paused`); also `Paused` when `paused()` is true | the sender |
| `sponsor-refused` | `willPay` said no and nothing readable names the decision (a sponsor with no preview) | the sender |
| `will-pay-out-of-gas` | `willPay` approves with ample gas and runs out of it at the transaction's limit, so the request is refused; the sponsor's preview may still say Approved | the sender, the whole limit |
| `app-revert:<Error>` | the sponsor approved and the app reverted; the error is named where it is known (`ZeroInput`, `Error(string)` with its message, `Panic` with its code) or printed as its 4-byte selector | the sponsor, and the quota is used |
| `call-out-of-gas` | the sponsor approved, `willPay` fitted, and the call ran out of gas | the sponsor, the whole limit, the quota is used |
| `undetermined` | the replay and the chain disagree, or the chain data does not show what happened | |

The preview is read next to the node's answer and never in place of it. It is a view, so it cannot
know that `willPay` runs out of gas at a low limit: the gas diagnosis comes first, and the preview
names the decision only when gas is not the cause.

## Earlier transactions in the same block

The replay is the state at the end of block N-1, which is the state transaction N ran on only if
no earlier transaction of block N changed it. So `--why` lists the transactions that ran before
this one in its block, and marks the ones that touch the sender, the sponsor or the sponsor registry
that holds the vaults (as sender, recipient or payer, or by logging from them). If there are such
transactions the cause is still named, with the mark **possibly affected**, and the output says the
earlier transactions were not replayed: `eth_call` cannot apply what they did exactly. If the replay
then disagrees with the chain, the answer is undetermined and says the earlier transactions may
explain the difference. It never states a cause as certain when an earlier transaction could have
changed the state.

Our own eleven transactions each ran alone in their block, except 04.2, which ran after another
account's ordinary transfer that touches none of ours.

## What it cannot know

- **State changed by earlier transactions in the block**, as above.
- **The state at N-1 is a replay**, not the state the node used: `willPay` sees that block's number
  and time and the node's sponsored simulation passes nonce 0. The base fee is the one of block N-1,
  not N.
- **Sponsors without a preview.** Then `--why` can say that `willPay` refused (and whether gas is the
  cause) but not which rule. It does not guess a rule from the request.
- **An app error it has no name for** is printed as its selector. A selector does not name an error;
  the list of names is `KNOWN_ERRORS` in the library.
- **A node that does not serve historical state.** The self-test stops the answer, as for `check`.
- **An access list** on the transaction is not passed to the replay (it says so).
- **Contract creation** is not replayed.
- It is evidence about one transaction, not a test of the sponsor.

## Cost

About 31 to 35 requests per transaction on the public endpoint (measured on our eleven), more when
the endpoint answers "too fast" and the library asks again. The answers pinned to a block are not
asked twice within one `--why`.

## Proof

[`evidence/challenge/why.json`](../evidence/challenge/why.json) holds what `--why` named for the
eleven transactions of our run, from the hash alone, next to the cause each scenario step was
written to provoke. They agree on all eleven. The file is written by `scripts/why.ts` from recorded
node answers (`test/fixtures/why-*.json`), and the table is repeated in
[SUBMISSION_PROOF.md](../SUBMISSION_PROOF.md#why-each-refusal-happened-from-the-hash-alone).
The full `npm run reproduce` asks the node again for five of the eleven (one of each kind of cause: the
sponsor's own refusal, a `willPay` that runs out of gas while the preview says Approved, an app revert, a
call that runs out of gas, and a block that holds another transaction first) and fails if the cause named,
its certainty, the block replayed at or the receipt differs from the file. The other six are replayed
from the recordings in the tests; all eleven would have taken the full run past 2,000 requests.
