# wontpay architecture

Status: M1 is built (`explain` and what it needs). For anything later, read "will do".
Protocol statements come from read-only experiments on Pharos Atlantic (chain 688689); anything not
yet confirmed is marked **unverified**.

## Rules the design follows

1. **Real node, real chain.** No emulated node and no invented data.
2. **Every verdict says how it was obtained.**
3. **Never silently wrong.** The endpoint is tested before it is trusted.
4. **Never guess.** If the evidence does not decide, the answer is `undetermined`.
5. **Sending is the exception.** Only `prove` loads a key or broadcasts.

## Repository layout

```
src/core/       library, browser safe
src/node/       Node adapters: files, keys, ledger, compiler
src/cli/        argument parsing, rendering, exit codes
test/unit/      offline
test/live/      read-only calls to a real endpoint, opt in
test/fixtures/  recorded chain data
test/helpers/   fixture loading and replay
scripts/        fixture recorder
docs/
```

Added when needed: `scenarios/` (M2), `contracts/` (M5),
`evidence/` (published packs, M4), `site/` (M7, imports the built core).

## Module boundaries

Dependencies point one way: `cli` to `node` to `core`.

| Layer | May use | Must not |
|---|---|---|
| `core` | ES and web standard APIs, `viem` utilities | import Node modules, read files or env, print, see a private key |
| `node` | `core`, Node APIs | parse command lines or print results |
| `cli` | `core`, `node` | hold product logic |

Browser safety is enforced twice: `src/core` compiles without Node types, and the linter rejects
Node imports and `console` there.

Core modules (folders appear with their first code):

| Module | Responsibility | Milestone |
|---|---|---|
| `rpc` | transport, request budget, error classes, endpoint self-test | M1 |
| `tx` | `0x53` encoding, decoding, hashing, sender recovery | M1 |
| `context` | `PaymentContext` and `willPay` calldata (selector `0x1e0cf379`) | M1 |
| `outcome` | what happened to a transaction and who paid | M1 |
| `simulate` | sponsored calls in both fee forms, direct and body-only checks | M1 (replay), M2 |
| `admission` | checks the simulation skips | M2 |
| `suite` | scenario files: parse, validate, assert | M2 |
| `prove` | plan, commitment, send loop against injected signer and ledger | M3 |
| `evidence` | pack format and verification | M3 |
| `setup` | run a policy's real constructor and setters, build the overlay | M5 |

## Library API

Plain functions over an `Rpc` value, so a browser bundle keeps only what it imports. All results
are plain data. Chain quantities are `bigint`.

```ts
import { createRpc, explain, parseSuite, check, snapshot, verify } from 'wontpay';

const rpc = createRpc({ url });
const story = await explain(rpc, txHash);
const suite = parseSuite(yamlText, { accounts });
const report = await check(rpc, suite);

// Node only, from M3
import { envSigners, fileLedger } from 'wontpay/node';
await prove(rpc, suite, { signers: envSigners(envFile), ledger: fileLedger(runDir), confirm });
```

One vocabulary for predicted and observed results:

```ts
type Outcome = 'success' | 'app-revert' | 'refused' | 'rejected' | 'undetermined';
type Payer = 'sponsor' | 'sender' | 'nobody' | 'undetermined';
```

`refused` means included on chain after `willPay` said no. `rejected` means never included. Each
judgement carries the observations behind it, its method (`sponsored-gas-price`,
`sponsored-max-fee`, `direct-will-pay`, `body-only`, `receipt`, `balances`) and its caveats.

`wontpay/node` is added to `exports` when it has content. The CLI is reached through `bin` only and
is not an importable API.

## CLI

```
wontpay explain <txHash>
wontpay check <suite>...
wontpay snapshot <suite>... [--out <file>]
wontpay prove <suite>... [--allow-charged] [--yes] [--env-file <path>] [--resume <runDir>]
wontpay verify <packDir>
wontpay key new [--env-file <path>]
```

Global: `--rpc <url>` (or `WONTPAY_RPC_URL`), `--json`, `--no-color`, `--help`, `--version`.
Arguments are parsed with `node:util` `parseArgs`.

## Data flow

**explain**

1. Fetch transaction, receipt, the full block and its receipts. Check that the returned fields
   reproduce the hash and recover the sender, then self-test the endpoint.
2. Classify from status and logs, checked against the sender balance at N-1 and N. A failed
   transaction without logs is settled by that balance: other transactions of the sender in the
   block are subtracted, and if more than one reading fits, the answer is `undetermined`. An
   unchanged balance also proves nothing when the sender could not have afforded the fee.
3. Reconcile the payer's vault change across the block with that block's receipts (**unverified**
   for blocks with several sponsored transactions). Not compared when the registry logged an event
   for that payer in the block.
4. Replay at N-1 in both fee forms and a body-only call. Say so when replay is inexact because the
   transaction was not first in its block. When a sponsored form and the body-only call both revert,
   that replay line is `undetermined` (the direct `willPay` check arrives with M2).

**check**

1. Parse and validate the suite. Self-test the endpoint.
2. For an undeployed policy: run its constructor and setters in one read-only call, then overlay the
   runtime code and copied storage on a funded payer address.
3. Per step: sponsored call in the `gasPrice` form (authoritative for base-fee, zero-tip sends) and
   in the `maxFee` form; report disagreement. On revert, a body-only call separates app revert from
   refusal. Where `maxFee` exceeds the base fee or the policy uses the nonce, also call `willPay`
   directly (**unverified** that this sees the real base fee).
4. Admission checks: account exists, base fee floor, vault `max_gasprice`, pending withdrawal,
   locked balance. The water level is shown as unknown unless its constants are supplied.
5. Compare with expectations.

**prove**

1. Run `check`. Show worst-case cost and quota reservation, and ask for confirmation.
2. Snapshot accounts and quotas.
3. Send the commitment: a plain self-paid transaction carrying the hash of the canonical JSON
   (sorted keys, integers as decimal strings) of the expectations and snapshot.
4. For each step: simulate again, sign, write the signed transaction to the ledger, broadcast, wait
   for the receipt, attribute, read quotas, compare. Stop on the first mismatch.
5. Export the evidence pack.

Safety: refuses any chain ID but 688689; refuses steps expected to be refused and charged unless
`--allow-charged`. On resume, a signed step is looked up by hash. A new transaction is never signed
for it, and the stored bytes are rebroadcast only on explicit request.

**verify**

1. Load the pack and recompute the commitment hash. Check that the commitment transaction carries
   it and was mined before the first test.
2. Re-derive each transaction's outcome and payer from chain data.
3. Report every difference. Needs no key.

## RPC: pacing and errors

The public endpoint allows 500 requests per 5 minutes. One queue per `Rpc` keeps a sliding window
below that (default 450), configurable for a dedicated endpoint.

| Response | Meaning | Handling |
|---|---|---|
| code 3, empty revert | refusal, out of gas, or body revert | data; disambiguate |
| code -32600, `errcode: 165` | gas price above the vault maximum, or unfunded payer | data: `rejected` |
| code -32029 | sender cannot cover `value` | data: `rejected` |
| code -32012 or -32601 | method not offered | capability error, name the method |
| HTTP 429, 5xx, timeout | transport | retry reads up to 3 times with backoff |
| anything else | unknown | `undetermined`, show the raw message |

An unknown error is never reported as a refusal. `eth_sendRawTransaction` is never retried
automatically.

**Self-test, before any verdict:** check the chain ID; then with `payer` set, overlay "always
false" code on the payer and require a revert, and "always true" and require success, in both fee
forms. An endpoint that ignores `payer` or the override would otherwise approve everything. The
overlay needs a payer with a real funded vault (default FaucetSponsor, configurable in the
library). When an operation reads old state, the sender's nonce at N-1 must equal what the block
data implies, so an endpoint that silently serves newer state is caught.

## Keys

- A private key is read only by one module in `src/node`, called only on the signing path of
  `prove`. `key new` writes one without reading any.
- `core` receives a `Signer` (`address`, `signHash`) and never the key.
- Keys are never printed, logged, put in errors, ledgers, packs or fixtures.
- Env files readable by group or others are refused.
- A signed, unsent transaction can be broadcast by anyone holding it, so ledgers stay in the
  ignored `.wontpay/` folder.
- RPC URLs may embed API keys. Output, fixtures and packs record the host only.

## Output

- **Human** (default): verdict first, then the evidence and the caveats. Overlay results always say:
  node simulation on a borrowed address and vault, storage copied by the tool, nonce 0, no receipt.
- **JSON** (`--json`): one document on stdout with `schemaVersion`; integers as decimal strings;
  progress goes to stderr.
- **Exit codes:**

| Code | Meaning |
|---|---|
| 0 | completed, all expectations met |
| 1 | an expectation or verification failed |
| 2 | usage or input error |
| 3 | cannot judge: self-test failed or result undetermined |
| 4 | RPC or network failure |
| 5 | refused to send for safety |

## Tests

`node:test`, running TypeScript directly through Node's type stripping.

- `npm test`: offline only, seconds.
- `npm run test:live`: a few read-only requests against a real endpoint. Never sends. Not run by
  default.
- No long-running suites.

### Fixtures: recorded chain data

Unit tests replay recorded requests and responses. A fixture is written only by the recorder script,
never by hand:

```json
{
  "label": "recorded chain data",
  "chainId": 688689,
  "endpointHost": "...",
  "retrievedAt": "<ISO 8601>",
  "blocks": [{ "number": "...", "hash": "0x..." }],
  "subject": { "name": "...", "txHash": "0x..." },
  "exchanges": [{ "method": "...", "params": [], "response": {} }]
}
```

- `blocks` lists every block the exchanges read, with its hash.
- The replay transport matches method and parameters exactly and fails on anything unrecorded.
- A test rejects fixtures without provenance.
- `test/fixtures/` is excluded from the formatter, so recorded data is never rewritten.
- A case the chain has not produced is not fabricated as a fixture. Pure functions are tested with
  plain inputs that are clearly not chain data.

## Coding standards

- ESM only, strict TypeScript, `tsc` for builds.
- Erasable syntax only: no `enum`, `namespace` or parameter properties.
- Relative imports end in `.ts`; the compiler rewrites them.
- No `any`. `bigint` for chain quantities. Named exports only.
- Typed errors; no silent catches.
- `skipLibCheck` is on: declarations inside viem's dependencies assume DOM types and fail to check
  in the Node project.
- Comments explain why.
- No em dashes in code, comments or docs (a unit test checks this).
- Dependencies are pinned to exact versions and each is justified below.

## Dependencies

| Dependency | Kind | Why | From |
|---|---|---|---|
| `typescript` 7.0.2 | dev | build and type check | now |
| `@biomejs/biome` 2.6.10 | dev | lint and format in one tool | now |
| `@types/node` 24.19.4 | dev | types for the lowest supported Node, so newer APIs fail to compile | now |
| `viem` 2.58.10 | runtime | keccak, RLP, ABI, signature recovery. It has **no `0x53` type**: the 14-field layout, both signing digests, canonical-form and signature range checks are our own code on top. Signing (M3) is **unverified** | now |
| `yaml` | runtime | scenario files | M2 |
| `solc` 0.8.39 | runtime, loaded only to compile | compiling `.sol` input; Foundry and Hardhat artifacts are also accepted | M5 |

No test framework, argument parser or logger: Node covers them.

## Open points

- Support for Node 24 is declared but **unverified**; development uses Node 26.
- Storage copying cannot discover slots: it reads those named by the compiler's `storageLayout` and
  by keys appearing in setup calls and scenarios. It must report what it could not copy.
- Whether a sponsored transaction with non-empty `payerData` behaves on chain as simulated is
  **unverified**.
