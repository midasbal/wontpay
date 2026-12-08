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
| `maxFeePerGas` | default: the base fee of the block judged |
| `maxPriorityFeePerGas` | default: 0 |

Options: `quota: { view, field?, to? }` as in a [scenario](SCENARIOS.md), `usesNonce`, `waterLevel`,
`block`, `chainId`, `selfTestPayer`. Access lists and contract creation are not supported.

## The answer

| Field | |
|---|---|
| `outcome` | `success`, `app-revert`, `refused`, `rejected` or `undetermined` |
| `payer` | `sponsor`, `sender`, `nobody` or `undetermined`. `refused` means the **sender** pays |
| `method`, `detail` | how the answer was reached, in words |
| `block` | number, base fee, timestamp |
| `transaction` | the fields that were judged, ready for `signSponsoredTx` |
| `gasEstimate` | `eth_estimateGas` with the payer; `null` unless the outcome is success |
| `reservation` | gas x `maxFeePerGas`: the most a policy that reserves quota would set aside |
| `forms`, `feeFormsDisagree` | the node's answer for each way of writing the fee, and the call alone |
| `direct` | `willPay` asked directly, when the forms cannot decide; else `null` |
| `admission` | each inclusion rule: `pass`, `fail` or `unknown`, with a reason |
| `sender` | whether the account exists, its balance, nonce and code hash |
| `quota` | with `options.quota`: before, after and change; else `null` |
| `caveats` | everything the answer does not cover, as sentences |
| `selfTest` | the checks the endpoint passed first |

An endpoint that fails the self-test, or cannot be read, gives an error, not an answer. A call costs
about 17 requests. With `block`, the node's funding answers are about the vault as it is now, and are
treated as in [`check --block`](SCENARIOS.md#a-past-block).

## A send

[examples/send-sponsored.ts](../examples/send-sponsored.ts) is a script to copy: preflight, stop
unless the prediction is a success the sponsor pays for, sign what was judged, send once, wait, and
work out from the chain who paid.

```
npm ci
npm run build
node dist/cli/main.js key new                       # writes .env; skip if you have one
# send the address it prints testnet PHRS: see docs/PROVE.md, "Funds"
node examples/send-sponsored.ts --key-file .env
node examples/send-sponsored.ts --key-file .env --gas 12000000    # over the allowance: not sent
```

It uses FaucetSponsor by default (`--sponsor` for another) and sends a call from your account to
itself. Replace `to` and `data` with your own. Exit codes: 0 sent and the sponsor paid; 1 not sent,
or the chain says otherwise; 3 sent and no receipt yet (do not resend: `node dist/cli/main.js explain <hash>`).

It has no retry, no reservation of quota across requests in flight and no gas adjustment: each
would promise more than a prediction can.
