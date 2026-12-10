# Preflight one request

`preflight` asks the node what it would do with one sponsored request, now. It needs no scenario
file, signs nothing and sends nothing. It is `check` on a scenario of one step, so the answer comes
from the same simulation, admission rules, fee form comparison and direct `willPay` check.

The package is not published yet: [use it from a clone](../README.md#use-it-from-your-own-code).

**It never says a send is safe.** It reports a prediction at one block. Another transaction, a new
quota period or a changed vault can alter the answer before yours is included, and a refused sender
pays.

```ts
import { createRpc, preflight } from 'wontpay';

const predicted = await preflight(createRpc(), {
  from: '0x...',
  to: '0x...',
  data: '0x',
  gas: 100_000n,
  payer: '0x0873E89858D3B08da1B7Bd63a8846a12FfdB1356',   // the sponsor
});
if (predicted.outcome === 'success' && predicted.payer === 'sponsor') {
  // sign predicted.transaction, which is exactly what was judged
}
```

## The request

| Field | |
|---|---|
| `from`, `to`, `payer`, `gas` | required |
| `data`, `value`, `payerData` | default: empty, 0, empty |
| `maxFeePerGas` | default: the base fee of the block judged. `'gasPrice'` is the node's `eth_gasPrice`, which the starter kit signs (10 gwei when we looked, against a base fee of 1 gwei) |
| `maxPriorityFeePerGas` | default: 0 |

Options: `quota: { view, field?, to? }` as in a [scenario](SCENARIOS.md), `usesNonce`, `waterLevel`,
`block`, `chainId`, `selfTestPayer`, and `detectQuota` (default on, see below). Access lists and contract creation are not supported.

## The answer

| Field | |
|---|---|
| `outcome` | `success`, `app-revert`, `call-out-of-gas`, `refused`, `rejected` or `undetermined` |
| `payer` | `sponsor`, `sender`, `nobody` or `undetermined`. `refused` means the **sender** pays |
| `method`, `detail` | how the answer was reached, in words |
| `block` | number, base fee, timestamp |
| `transaction` | the fields that were judged, ready for `signSponsoredTx` |
| `gasEstimate` | `eth_estimateGas` with the payer. After a success it is asked at your limit. Otherwise it is asked at a limit that lets the request run (200,000, then 2,000,000), and `null` means the node gave none |
| `gasFinding` | set when asking the node again at another gas limit showed the limit to be the cause: `cause`, `summary` in words, `limit`, `intrinsic`, and `suggestedGas`, a limit at which the node approves. `null` means gas was not shown to be the cause, not that it is sound |
| `reservation` | gas x `maxFeePerGas`: the most a policy that reserves quota would set aside |
| `forms`, `feeFormsDisagree` | the node's answer for each way of writing the fee, and the call alone |
| `direct` | `willPay` asked directly, when the forms cannot decide; else `null` |
| `admission` | each inclusion rule: `pass`, `fail` or `unknown`, with a reason |
| `sender` | whether the account exists, its balance, nonce and code hash |
| `quota` | before, after and change, from `options.quota` or from the getter wontpay found; else `null` |
| `quotaFound` | `true` when no view was given and the sponsor answered `remainingBudgetWei(address)` (or `allowanceOf(address)`), so wontpay used it. One request each, and `detectQuota: false` turns it off |
| `preview` | the sponsor's own read-only preview, when it has one (`checkPayment`, the ChallengeSponsor shape): its `decision` and `name`, `reserve`, `remaining`, `agrees` (`agree`, `disagree` or `unclear`) and a `note` in words. One more request. It never replaces the node's answer, and `null` means there is none to read |
| `nodeGasPrice` | the node's `eth_gasPrice`, read when a quota exists or the fee is `'gasPrice'`; else `null` |
| `caveats` | everything the answer does not cover, as sentences |
| `selfTest` | the checks the endpoint passed first |

An endpoint that fails the self-test, or cannot be read, gives an error, not an answer. A call costs
about 17 requests, and 1 to 3 more when the outcome is not a clean success (see the next section).
With `block`, the node's funding answers are about the vault as it is now, and are
treated as in [`check --block`](SCENARIOS.md#a-past-block).

## The gas limit

A request that is not a clean success is asked about again, at a limit that should be enough: the
node's estimate, found at 200,000 or else 2,000,000, plus a tenth. If the answer changes, the gas
limit was the cause, `gasFinding` says which of four, and `suggestedGas` is a limit at which the node
approved it. The least limit is not searched for here: the node's estimate has run well above it (59,500
passed where it said 75,542). `wontpay size` searches for it, and advises a limit with a margin
([SIZING.md](SIZING.md)).

| `cause` | What happens | What wontpay says |
|---|---|---|
| `below-intrinsic` | The limit is under what the request costs before anything runs: 21,000 plus its data. | `outcome` is `rejected`, payer `nobody`. The specification makes such a transaction invalid, so it cannot be included and nobody is charged. How the node answers a real send was **not observed**: wontpay sends nothing. |
| `sponsor-check` | Enough for that, not for the sponsor's `willPay`. Its check runs out of gas, the node's simulation reverts, and the call alone succeeds. | `outcome` is `refused`, `payer` is the sender and the quota does not change, at any fee: the sender pays, although the sponsor approves at a higher limit. An out-of-gas inside `willPay` rolls back its writes, so it cannot have reserved anything, and the answer is read from the finding and not from a quota that this step never changed. That is the prediction; no such transaction was sent. |
| `call` | Enough for `willPay`, not for the call. The node answers "out of gas", where a failing `willPay` makes it answer with a revert. | `outcome` is `call-out-of-gas`, payer `sponsor`: the sponsor approves, the call runs out of gas, the transaction is included with status 0, the sponsor is charged and the quota is used (limit times `maxFeePerGas`). **Predicted from the node's answer and the specification, and seen on chain once: ChallengeSponsor, `run(1)` at 34,265 gas, [pack 08c](../evidence/challenge/08c-sizing-out-of-gas/attribution.md) (status 0, all 34,265 gas used, the sponsor's vault paid 0.000034265 PROS, the sender's balance unchanged, the quota down 0.00006853 PROS).** On chain it shows as status 0 with the whole gas limit used, the sponsor's vault paying, and the quota reserved; `verify` reads exactly that, and a different result is recorded as a mismatch. For another sponsor it stays the node's reading. |
| `too-high` | The sponsor refuses the limit itself and approves a lower one. | `outcome` is `refused`, with the quota each limit would set aside at gas times `maxFeePerGas`. |

**What counts as the intrinsic cost** was read from the node, one limit below and at the value: 21,000;
plus 4 gas per zero byte and 16 per nonzero byte of `data` and of `payerData`; and the data counts
against a floor of 21,000 plus 10 gas per token too, a zero byte being 1 token and a nonzero byte 4.
The larger of the two applies, and `payerData` is not part of the floor. So a call to
`getEthBalance(address)` fails at 21,500, though the usual rates alone (21,216) would allow it.

**A high limit** (`too-high`, and the note on a success whose limit is more than twice the estimate):
what was established is this. The sponsor's vault is charged for the gas used, not for the limit
(specification, "Gas accounting"; on chain, FaucetSponsor's vault paid 0.00004163 PROS for a request
of 100,000 gas that used 41,630, in [the first rehearsal pack](../evidence/rehearsal/faucet-sponsor/attribution.md)).
The same request took 0.0001 PROS from the sender's quota, the limit times 1 gwei, and nothing in the
transaction gives it back. The reference policy does the same, and also refuses any limit above
its cap ([QuotaSponsor.sol](../contracts/QuotaSponsor.sol)). The water level is `M * G * P` with the chain's
`G`, not your limit, and funding checks reserve nothing per transaction, so a high limit changes
neither. wontpay therefore warns about a high limit only where the check shows the quota falling by
the limit, and says nothing of the vault.

**Cost.** A success asks nothing more. For anything else: 0 requests when the call alone reverts
(more gas will not fix a revert), 1 when `willPay` refuses at full gas and the node cannot run the
request at any limit, otherwise 2 or 3: an estimate (a second one only if the first failed) and the
request again. When the node gives no estimate, the request is asked again at 200,000. `check` does the
same for each such step, `probe` only for the request it was given, and `prove` shows the result in
its plan. Pass `diagnoseGas: false` to `check` to skip it.

## When the node answers with an error

`describeSendError(rpc, error, options)` says what a node error means for this request. The error is
the node's `{ code, message }` (or the library's own `RateLimitError` and `CapabilityError`); the options
are the hash of the signed transaction, the sponsor, the request's max fee, the base fee of its block
and whether it was a send or a simulation. It returns the kind, who pays, a fix with numbers, and what the node says about the hash.

```ts
const sent = await rpc.request('eth_sendRawTransaction', [raw]);
if ('error' in sent) {
  const story = await describeSendError(rpc, sent.error, { hash, sponsor, maxFeePerGas });
  console.log(story.summary, story.fix);
  if (story.nonceMayBeHeld) { /* do not send another transaction from this account yet */ }
}
```

- **Who pays.** An error at a send means the transaction was not included, so `whoPays` is `nobody`. It
  is `unknown` when the error does not say (a limit on requests) or when the node lists the hash after
  all.
- **The hash is looked up** with `eth_getTransactionByHash` after a send error, when you give it. A node
  has answered a send with an error and still listed the transaction as pending (pack 07); `listed` says
  `pending`, `included`, `not-listed` or `unreadable`, and `nonceMayBeHeld` is true for `pending`.
- **165 has two meanings**, a max fee above the vault's maximum gas price and a payer with no vault (its
  maximum is 0). Given the sponsor, the vault is read (5 requests) and the answer is `fee-above-vault-cap`
  with the cap in the fix, or `payer-without-vault`. Where the vault cannot tell, the kind stays
  `gas-price-above-cap-or-no-vault` and the summary says both. 164 and 166 read the vault the same way.
- **An error that is not in the table** is `unrecognised`, with the node's words and no cause. A message
  that merely mentions a code is not that code.

Every code, with what we know of it. **Seen by us** means we saw the error ourselves, with where.
**From the specification** means the rule is the specification's and the node's own error text for it
has not been seen by us; the summary says so each time it states that cause.

| Kind | Code and node text | Meaning | Mark |
|---|---|---|---|
| `sender-not-found` | -32600, `errcode: 80004`, INVALID_ACCOUNT_ADDRESS | the sender account does not exist on chain | seen by us at a send ([rehearsal pack](../evidence/rehearsal/faucet-sponsor/attribution.md), step 4) |
| `vault-below-water-level` | -32600, `errcode: 164`, TX_SPONSOR_BELOW_WATER_LEVEL | the sponsor's vault holds less than the water level, which cannot be read from the chain | seen by us in a simulation ([overlay validation](../evidence/overlay-validation/README.md)); not seen at a send |
| `gas-price-above-cap-or-no-vault`, resolved to `fee-above-vault-cap` or `payer-without-vault` | -32600, `errcode: 165`, TX_SPONSOR_GASPRICE_TOO_HIGH | the max fee is above the vault's maximum gas price, or the payer has no vault | seen by us at a send ([pack 07](../evidence/challenge/07-free-rejection/), 21 gwei against 20) and, for no vault, in a simulation |
| `withdrawal-pending` | -32600, `errcode: 166`, TX_SPONSOR_WITHDRAW_PENDING | the vault has a withdrawal waiting to be claimed | seen by us in a simulation ([overlay validation](../evidence/overlay-validation/README.md)) |
| `fee-below-base-fee` | none known: matched on the request, not on a text | the max fee is below the block's base fee, which the specification makes invalid ("`max_fee_per_gas` MUST be at least ... the block base fee", admission rule 5) | from the specification; the node's exact error text not seen by us. Said only when an error the table does not know comes with a max fee and a base fee you give (`baseFee`) and the fee is below it |
| `rate-limited` | -32011, `cu limit exceeded; Request too fast per second` | the endpoint limits requests per second | seen by us, on a receipt poll of the public endpoint |
| `out-of-gas` | -32015, `The execution has run out of gas.` | the gas limit ran out | seen by us in a simulation; not at a send |
| `value-not-covered` | -32029, `The caller does not have enough funds for value transfer.` | the sender cannot cover the value | seen by us in a simulation |
| `generic-execution-failure` | -32013, `Generic execution failure.` | no reason given; in our runs, a call whose caller could not afford its own gas | the text seen by us in a simulation; the cause is our reading |
| `method-unavailable` | -32012 | the endpoint does not offer the method (`debug_traceTransaction`) | seen by us |
| `revert` | 3, `execution reverted` | in a simulation: `willPay` refused, ran out of gas, or the call reverted; the node answers all three alike | seen by us in a simulation; never at a send |

`prove` uses it: when the node refuses a send, the step's `notes` in the pack hold "What the error means:"
with the summary and the fix, next to the node's own answer. `examples/send-sponsored.ts` uses it for
a send that fails. In `check` and `preflight`, a request the node rejects on the vault (165, 164 or 166)
gets a verdict that says what the vault holds, its cap or its withdrawal, and not only the node's
words.

## The sponsor's own state

`check` and `preflight` read the vault of the sponsor already (locked balance, maximum gas price,
pending withdrawal). They also ask the sponsor `paused()`, once for the whole file and only when a step is
refused or cannot be judged, since a paused sponsor refuses every request and the node's answer does not
say so. A sponsor that says it is paused is named in the header and on each step it explains
("the sponsor is paused (paused() returns true), which refuses every request"); nothing is judged
differently. A sponsor without the getter (FaucetSponsor has none) is not named, and a file whose steps
all succeed costs no extra request. The result is `sponsorState.paused`: `true`, `false` or `null`
(not asked, or no getter).

## A send

[examples/send-sponsored.ts](../examples/send-sponsored.ts) is a script to copy: preflight, stop
unless the prediction is a success the sponsor pays for, sign what was judged, send once, wait, and
work out from the chain who paid. It also stops, with the reason, when `gasFinding` is set (and prints
`suggestedGas` as a `--gas` to try) and when the outcome is `app-revert`.

```
npm ci
npm run build
node dist/cli/main.js key new                       # writes .env; skip if you have one
# send the address it prints testnet PROS: see docs/PROVE.md, "Funds"
node examples/send-sponsored.ts --key-file .env
node examples/send-sponsored.ts --key-file .env --gas 12000000    # over the allowance: not sent, a lower limit named
node examples/send-sponsored.ts --key-file .env --gas 30000       # too little for willPay: not sent, a limit named
```

It uses FaucetSponsor by default (`--sponsor` for another) and sends a call from your account to
itself. Replace `to` and `data` with your own. Exit codes: 0 sent and the sponsor paid; 1 not sent,
or the chain says otherwise; 3 sent and no receipt yet (do not resend: `node dist/cli/main.js explain <hash>`).

It has no retry, no reservation of quota across requests in flight and no gas adjustment: each
would promise more than a prediction can.
