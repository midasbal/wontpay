# wontpay architecture

Status: built are `explain` (and `explain --why`), `check` (deployed sponsors and undeployed policies), `probe`,
`size`, `monitor`, `snapshot`, `prove`, `verify` and `key new`.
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
src/node/       Node adapters: files, keys, ledgers (prove's and the guard's), compiler
src/cli/        argument parsing, rendering, exit codes
test/unit/      offline
test/live/      read-only calls to a real endpoint, opt in
test/fixtures/  recorded chain data
test/baselines/ the monitor baselines the recorded runs read
test/helpers/   fixture loading and replay
test/scenarios/ scenario files used only by tests
scenarios/      bundled scenario files
examples/       scripts to copy, importing the built package
evidence/       evidence packs of real runs
contracts/      the two drivers, the reference policy and its mutant
scripts/        fixture recorder, driver compiler, demonstration, deployment comparison
docs/
```

Added when needed: `site/`, which imports the built core.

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
| `simulate` | sponsored calls in both fee forms, direct and body-only checks, judging, ordered replay | M1, M2 |
| `admission` | the rules that decide inclusion, and the state they read | M2 |
| `suite` | scenario files: parse, validate, check, snapshot | M2 |
| `prove` | plan, commitment, send loop against injected signer and ledger | M3 |
| `evidence` | pack format and verification | M3 |
| `setup` | run a policy's real constructor and setup calls, build the overlay | M5 |
| `probe` | change one thing at a time in an approved request, search limits, write scenario files | M7 |
| `size` | the lowest gas limit at which the node says a request succeeds, the margin, the max fee, the gain, what is not covered | Phase 2 |
| `monitor` | read-only checks of a sponsor and its vault: the baseline and its drift, the admission probe, the vault against a floor, quota and runway, the history of the vault in windows and the forecast from it, the request count of a run | Phase 4 |

A **direct call** step (an ordinary transaction to `willPay`) goes through the same `suite`, `prove`
and `evidence` modules. For ordering, it is a driver step whose stand-in sponsor always approves and
whose body is the `willPay` call, so the driver contract is the same for both kinds.

## Library API

Plain functions over an `Rpc` value, so a browser bundle keeps only what it imports. All results
are plain data. Chain quantities are `bigint`.

```ts
import { createRpc, explain, why, parseSuite, check, preflight, probe, snapshot, prove, resume, verify } from 'wontpay';

const rpc = createRpc({ url });
const story = await explain(rpc, txHash);
const cause = await why(rpc, txHash); // the same, and the cause of a refusal or failure
const suite = parseSuite(yamlText, { accounts });
const report = await check(rpc, suite, { selfTestPayer, block });
const before = await snapshot(rpc, suite);
// For an undeployed policy, pass its compiled artifact: check(rpc, suite, { policy })
// probe takes the file's text too, which the files it writes copy from: probe(rpc, text, suite)
// One request, no file (docs/PREFLIGHT.md): preflight(rpc, { from, to, payer, gas })
// The lowest limit that succeeds, with margin and max fee (docs/SIZING.md): sizeGas(rpc, request, options)
// A sponsor and its vault, read only (docs/MONITOR.md): monitor(rpc, { sponsor, baseline, accounts, floor, size, history })
// Hold what would be refused behind what is in flight (docs/GUARD.md): createGuard({ rpc, sponsor, ledger }).judge / submit / settle / recover

// Node only
import { envSigners, fileLedger, loadPolicy, readPack, writePack } from 'wontpay/node';
const signers = envSigners(['.env'], { user: 'WONTPAY_PRIVATE_KEY' });
const result = await prove(rpc, suite, { signers, ledger: fileLedger(runDir), runId, confirm });
const proven = await verify(rpc, readPack(packDir));
```

One vocabulary for predicted and observed results:

```ts
type Outcome = 'success' | 'app-revert' | 'call-out-of-gas' | 'refused' | 'rejected' | 'undetermined';
type Payer = 'sponsor' | 'sender' | 'nobody' | 'undetermined';
```

`refused` means included on chain after `willPay` said no. `rejected` means not included while the run lasted. `call-out-of-gas` means `willPay` approved and the call ran out of gas: included with status 0, the sponsor charged and the quota used. `check` predicts it from the node's "out of gas" answer, and the observation reads it from the chain as status 0 with the whole gas limit used and the sponsor paying (`withOutOfGas`, `outcome/attribute.ts`). Each
judgement carries the observations behind it, its method (`sponsored-gas-price`,
`sponsored-max-fee`, `direct-will-pay`, `ordered-will-pay`, `admission`, `body-only`, `receipt`,
`balances`) and its caveats.

The CLI is reached through `bin` only and
is not an importable API.

## CLI

```
node dist/cli/main.js explain <txHash> [--why] [--payer <address>]
node dist/cli/main.js check <suite>... [--account <name=address>]... [--block <number>] [--payer <address>]
node dist/cli/main.js probe <suite> [--step <n>] [--account <name=address>]... [--out <file>] [--payer <address>]
node dist/cli/main.js size <suite> [--step <n>] | --from <a> --to <a> --sponsor <a> [--data <hex>]
    [--max-fee <amount>] [--margin <gas>] [--no-window] [--block <number>]
node dist/cli/main.js monitor <sponsor | suite> [--baseline <file> | --write-baseline <file>] [--account <name=address>]...
    [--floor <amount>] [--gas <n> --max-fee <amount> | --from-size <file>] [--probe-from <name>]
    [--min-runway <n>] [--history <blocks>] [--warn-within <time>] [--max-requests <n>]
    [--view <getter>]... [--quota <view>] | --window <from>..<to>
node dist/cli/main.js snapshot <suite>... [--account <name=address>]... [--out <file>]
node dist/cli/main.js prove <suite>... [--key <name=VARIABLE>]... [--key-file <path>]... [--allow-charged]
    [--allow-moves] [--step <n>]... [--max-spend <amount>] [--committer <name>]
    [--pack <dir>] [--yes]
node dist/cli/main.js prove --resume <runDir> [--rebroadcast]
node dist/cli/main.js verify <packDir>
node dist/cli/main.js guard status <ledger file>
node dist/cli/main.js key new [--key-file <path>] [--name <VARIABLE>]
```

Global: `--rpc <url>` (or `WONTPAY_RPC_URL`), `--json`, `--no-color`, `--help`, `--version`.
Arguments are parsed with `node:util` `parseArgs`. `--payer` chooses the funded sponsor the
endpoint self-test borrows. Scenario files are described in [SCENARIOS.md](SCENARIOS.md), sending
and evidence in [PROVE.md](PROVE.md).

## Data flow

**explain**

1. Fetch transaction, receipt, the full block and its receipts. Check that the returned fields
   reproduce the hash and recover the sender, then self-test the endpoint. **The self-test never
   withholds the verdict.** A failed simulation check omits the replay. A failed historical-state
   check also stops balances from being used, because wrong old balances would give a wrong verdict:
   the receipt then decides, or the answer is `undetermined`.
2. Classify from status and logs, checked against the sender balance at N-1 and N. A failed
   transaction without logs is settled by that balance: other transactions of the sender in the
   block are subtracted, and if more than one reading fits, the answer is `undetermined`. An
   unchanged balance also proves nothing when the sender could not have afforded the fee.
3. Reconcile the payer's vault change across the block with that block's receipts (observed to
   match for a block with three sponsored transactions). Not compared when the registry logged an
   event for that payer in the block.
4. Replay at N-1 in both fee forms and a body-only call. Say so when replay is inexact because the
   transaction was not first in its block. When the `gasPrice` form and the body-only call both
   revert, `willPay` is asked directly to tell an app revert from a refusal.

**explain --why** ([EXPLAIN.md](EXPLAIN.md))

1. Load the transaction once and run `explain` on it.
2. Build a one-step suite from the mined transaction (its own fee fields, payer data and gas
   limit) and run `check` on it at block N-1: the same reasoning, with the sponsor's preview, the
   quota and the gas diagnosis. The app's revert data is read once, where the sponsor approved and
   the call reverted.
3. Compare the replay with the receipt and the balances. Disagreement gives `undetermined`, with
   what disagreed. Agreement names one cause (`why.ts`, `nameCause`).
4. List the earlier transactions of the block that touch the sender, the sponsor or the registry;
   if any, the cause is "possibly affected". They are not replayed.

**monitor** ([MONITOR.md](MONITOR.md))

1. Plan the run from the options and the baseline (`planRun`) and refuse a plan above
   `--max-requests`. Every request goes through a counting wrapper that names the part of the run
   that made it, so the count printed is the sum of what was asked.
2. Read the head and the chain id; pin one block for every state read. Send the probe next, one
   sponsored `eth_call` at `latest`, and read the head again.
3. Settings: code hashes and implementation slots of the sponsor and the registry, `paused()`,
   each getter the baseline lists (raw return values). Compare with the pins (`compareBaseline`).
4. Vault: `vaultStatus()` when the sponsor answers four words, else `readVault` (the registry,
   and `max_gasprice` by the access list). Quota: the view the baseline, the options or the known
   getters give, one request per account.
5. With `--history` and `--floor`: the locked balance at each window boundary, the registry's
   events naming the sponsor in each window (`eth_getLogs`, at most 1,000 blocks), two block times.
   `forecast` is a pure function of that series.
6. Each check returns its sentences and its JSON records; the exit code is the lowest alert code, or
   3 when something could not be read, or 0.

**check**

1. Parse and validate the suite, all files before any request. Self-test the endpoint: here a
   failure means no verdict at all. Pin one block.
2. Read each sender (`eth_getProof`: existence, balance, nonce, code), the quota view and the
   sponsor's vault. `max_gasprice` has no getter: it is read from the slot after the locked balance,
   found through `eth_createAccessList`, and used only if the first slot equals the locked balance.
3. Per step: sponsored call in the `maxFee` form and the `gasPrice` form (authoritative for
   base-fee, zero-tip sends), and a body-only call. Disagreement between the forms is a finding.
4. Admission rules: sender exists, fee floor, the gas limit covers the intrinsic cost, vault
   `max_gasprice`, pending withdrawal, locked balance, water level. Any failure means `rejected`,
   whatever the simulation said.
5. `willPay` asked directly, with the exact context including the nonce, when a sponsored form
   reverts, when `maxFee` exceeds the base fee, or when the policy is declared to use the nonce. In
   the last two cases the direct answer rules **for the policy**. With `gasPrice` set the node
   reports the real base fee in such a call (**observed**); the sender balance is raised by
   `gas x gasPrice` so that the policy sees the real balance.

   **The direct call gets a fixed gas of 20,000,000 (`MAX_AUTHORIZATION_GAS`), not the
   transaction's gas limit.** It answers "does the policy approve this context"; whether the
   request fits in its gas limit is the sponsored simulation's question. The two differ: a direct
   call is an ordinary transaction to the sponsor with 580 bytes of calldata, and on ChallengeSponsor
   it approves from 36,841 gas, 2,575 more than the whole sponsored request needs (34,266,
   **observed**, block 34324118). Given the transaction's limit it answered "out of gas" at limits
   the node simulates to success, and the verdict read 35,000 gas as "refused, the sender pays".
   The fit is read from the node's simulation with the request's own fee fields (the `maxFee` form,
   already asked): success means it fits, a revert means willPay ran out of gas, "out of gas" means
   the call did (`judge`, `fit`), and a revert of the call alone is an app revert only if the node
   returned the app's error with it (empty data is what a willPay out of gas returns). The constant
   is not the sponsor's own cap (`maxGasLimitPerTx` on ChallengeSponsor): there is no getter every
   sponsor shares, so reading it would cost a request that only some sponsors could answer.
   Where the node's simulation cannot be used at the block (funding judged as of now), the call
   alone is what is left and the fit is not tested.
6. Gas (`core/simulate/gas.ts`). A success gets the node's estimate with `payer`. A step that is not
   a clean success, and could be mended by gas (not a revert of the call alone), is asked again at the
   node's estimate plus a tenth, the estimate being taken at 200,000 or else 2,000,000 because the
   node estimates only what already runs. If it then succeeds, gas is the cause, and which of four
   comes from where it failed: below the intrinsic cost (computed here, observed against the node),
   a sponsored revert (`willPay` out of gas), a sponsored "out of gas" (the call), or a refusal at a
   limit that is approved lower. A copy that disagrees with the setup run is checked this way before
   storage is blamed. 2 or 3 requests, and none for a success. When the finding is `sponsor-check`
   the step is judged from the finding (`method` `gas-finding`): `refused`, payer the sender, quota
   unchanged, at any fee, because an out-of-gas inside `willPay` rolls back its writes. The step is
   then not given to the ordering driver, which would otherwise see it as a sponsored success.
   When the verdict rests on the direct answer, the limit asked again is confirmed by a direct call
   (ample gas) and the call alone, not by a second sponsored simulation: the limit is the node's own
   sponsored estimate plus a tenth, so the sponsored request has already run at that gas. A request
   asked at another limit than that one is judged by its own sponsored simulation, as above.
6a. Quota and preview (`core/suite/quota.ts`, `preview.ts`, `fee.ts`). With no `quota` section,
   `findQuotaView` asks the first account's `remainingBudgetWei(address)`, then `allowanceOf(address)`,
   one request each, in `check`, `preflight` and `prove` (the `snapshot` that `verify` runs asks
   nothing it did not ask when the pack was made, so old packs verify unchanged). When the view
   is `remainingBudgetWei` on the sponsor, the ChallengeSponsor shape, or the file declares `preview:`,
   `readPreview` asks `checkPayment` once per sponsored step and `comparePreview` puts its reason next
   to the node's verdict as `agree`, `disagree` or `unclear`. The preview is never an input to the
   verdict. `maxFeePerGas: gasPrice` is resolved by `resolveFee` from `eth_gasPrice`, read once per
   check when a quota exists or a fee asks for it.
7. Order (below), compare with expectations. A step the sponsor approves whose call reverts says,
   in one sentence, what that costs: included, sponsor charged, quota used.

With `watch` (`core/suite/watch.ts`) the quota view the ordering driver reads is a Multicall3
`aggregate3` of the claimed account and the watched ones, so the driver is unchanged and a file
without `watch` asks exactly what it did before. The plan, the observations and the pack gain their
`watch` fields only when the file has one.

### What the ordered simulation cannot judge

The ordering driver runs every step of a `sequential` file inside one `eth_call`, which is one
transaction for the node. Storage that an earlier step touched is therefore likely already warm for the
next (INFERRED from EVM semantics; not isolated by an experiment), and a call can cost a little less
there than as a transaction of its own, where everything starts cold. For steps whose gas limits sit
within about a hundred gas of a boundary that is enough to flip the answer. Observed on
`ChallengeSponsor.run(1)` (pack 08, prepared 2026-12-10): after rows at 36,866 and 34,266 gas, the
ordered simulation saw 34,265 gas succeed, where the same request alone runs out of gas, and `check`
failed the row ("depends on earlier steps"). The driver also spends a few gas of its own, so at the
exact limit where a call just succeeds it can see it fail (85 gas short at 34,266). Such steps cannot be
judged in one sequential file. The workaround is one step per pack: each is judged from its own state,
`prove` asks the node again before signing it, and `prove --dry-run` shows the plan without a key. Pack
08 does this. Steps whose limits are far from a boundary, as in packs 02 to 07, are not affected.

**An undeployed policy** (`core/setup`). Between steps 2 and 3:

1. Refuse shapes that cannot be reproduced (proxy, initializer, unlinked libraries, no `willPay`).
2. List candidate slots from `storageLayout`; mapping keys are the values in the setup and the file.
3. One `eth_call`: `contracts/SetupDriver.sol`, with empty storage, over the borrowed sponsor's
   address. It runs the creation code by `delegatecall` (so the constructor writes there and returns
   the runtime code with immutables), runs each setup call as the owner, applies raw presets, reads
   the slots, and asks `willPay` for every request. A creation call alone returns nothing on this
   node, and no method here reports which slots were written.
4. Every later `eth_call` and `eth_estimateGas` overlays that code and storage on the borrowed
   address (both honour overrides, **observed**).
5. A verdict that disagrees with the answer from step 3 becomes `undetermined`.

The compiler lives in `src/node/policy.ts` and is loaded only when a `.sol` file is named.

**Order of steps.** Every simulation starts from the same chain state, so step N does not see what
steps before it would have written. Options considered:

| Option | Why not, or why |
|---|---|
| Judge steps independently and flag later ones | honest, but cannot answer the question a quota scenario asks |
| Carry state forward with storage overrides | the slots a live sponsor writes cannot be discovered on this endpoint |
| **Replay the order in one call** | works with any deployed sponsor and needs no knowledge of its storage |

`contracts/SequenceDriver.sol` is laid over the sender addresses for one `eth_call`, calls `willPay`
for each step from the right sender, keeps the writes of approved steps and rolls back refused
ones. It is not the node's authorization path, so it is run twice: once with every step from the
same state, once carrying state. Its carried answer is used only while the isolated answers match
the node on every step so far. Where they do not, or the call fails, a step after a possible write
is `undetermined`. A step that differs from its stand-alone answer is marked as depending on order.

**probe** (details in [PROBE.md](PROBE.md))

1. Pin one block (every answer is remembered) and judge the request alone with `check`.
2. Search the four numeric fields: `willPay` asked through the ordering driver, state not carried,
   about forty to eighty values per call. The search is believed only if it answers the request as
   written the way the node does.
3. Write the single changes, direct claims and both sides of every limit as scenario text, parse it
   and run `check` on it. Fill the expectations from the answers and run `check` on the written file
   again, which asks nothing new. So a line of the report is a step of the file, judged by one code
   path.

**preflight** (details in [PREFLIGHT.md](PREFLIGHT.md)): `check` on a one step scenario built in
memory, its report reshaped; the gas finding is returned as data (`gasFinding`). The ordering driver is not asked for a single step without a quota view.

**size** (details in [SIZING.md](SIZING.md)): `prepare` as `check` does it (self-test, pinned block, the
sender and the vault, the quota view), then questions the `size` module asks of the node's sponsored
simulation in the request's own fee form, all at the pinned block: the node's estimate, a bisection for
the lowest limit that succeeds, a second for where `willPay` starts to approve, the boundary again under
the access list the node builds and at a later block (the spread), spot checks above, and one ordered
simulation at two limits for the quota that goes (the gain). The margin, fee, search and gain rules are
pure functions in `size/margin.ts`, `fee.ts`, `search.ts` and `gain.ts`, tested without a node.

**prove** (details in [PROVE.md](PROVE.md))

1. Run `check` and take the snapshot at the same block. Reads pinned to a block are remembered, so
   the two do not ask twice. Refuse unless every step passes; refuse charged steps without a flag.
2. Build the plan: resolved fees and nonces, expectations and predictions. Show likely and maximum
   cost, ask.
3. Commitment: the committer (first sender that can) sends itself a type 2 transaction, value 0,
   data = keccak256 of the canonical JSON (sorted keys, integers as decimal strings) of the plan
   and snapshot.
4. For each step: simulate again (with `watch`, also what the step would do to the accounts it
   must not move: refuse to sign if one would), check the nonce and the spend cap, sign,
   **store, then** broadcast, wait, observe, compare. Stop on the first mismatch.
5. Export the pack, also after a stop.

A stored signed step is only ever looked up by hash. `--rebroadcast` sends the stored bytes; nothing
is signed again. One lock file per run; a new run is refused while an earlier one for the same
account has a transaction of unknown fate.

**verify**

Recompute the commitment hash and compare it with the transaction's data; require it to be mined
before every step; decode each step's bytes and compare with the plan; run the same observation
code `prove` ran, and the same snapshot code, at the same blocks; regenerate the write-up. Report
every difference. Where the endpoint cannot answer something the pack records, there is no verdict
rather than a difference. Needs no key. Because the write-up is compared character for character (line
endings aside), changing it needs a new pack schema version.

## The guard

`src/core/guard/` is browser safe: `decide.ts` is a pure function of its inputs (the request alone,
the allowance at one block, the bounds in flight, the ordered replay), `settle.ts` is the pure
transition of one ledger entry given what the chain says, `ledger.ts` holds the state, its checks and
an in-memory ledger, `wording.ts` writes the answer from the decision, and `guard.ts` reads the chain
at one head block (through the same memoised `Rpc`, so the reads `preflight` and `check` share are
asked once) and calls them. `src/node/guard-ledger.ts` is the file ledger (mode 600, lock, temporary
file and rename, written before each effect). Signing is never in core: `submit` calls the caller's
`sign`. `prove` can run a scenario through the guard (`guard: true`), keeping the guard's ledger
inside its own run ledger, so a resumed run does not judge a step again; the pack gains `guard.json`
and `verify` decides again from it. See [GUARD.md](GUARD.md).

Steps of one run that the chain includes in one block are judged together by `evidence/together.ts`
(`blockGroups`), used by `prove`, `verify` and the write-up alike; see [PROVE.md](PROVE.md#steps-included-in-one-block).

## RPC: pacing and errors

The public endpoint allows 500 requests per 5 minutes. One queue per `Rpc` keeps a sliding window
below that (default 450), configurable for a dedicated endpoint. The window is in memory: separate
processes do not know of each other, so the endpoint's own answer is handled too.

**Too many requests** (HTTP 429, or an error whose message says so; never a revert): reads wait
2, 5, 15, 30, 60, then 120 s at a time, honouring a longer `Retry-After`, and give up once the next
wait would pass 360 s without one request getting through. `onWait` is told before each wait. Requests
limited together share one wait. A send is not repeated, and its fate is reported as unknown. The
public gateway was **observed** to answer code -32011, "cu limit exceeded; Request too fast per
second". What it answers over the five minute limit has **not** been observed. The endpoint's own
words are shown, read from the body of the 429 too, and decide the wording: a limit per second is not
reported as the five minute one.

| Response | Meaning | Handling |
|---|---|---|
| code 3, empty revert | refusal, `willPay` out of gas, or body revert | data; disambiguate, then ask again at a higher gas limit |
| code -32015, out of gas | below the intrinsic cost, or the call out of gas after `willPay` approved | `undetermined`, unless the intrinsic cost decides; then ask again |
| code -32600, `errcode: 165` | gas price above the vault maximum, or unfunded payer | data: `rejected` |
| code -32600, `errcode: 164` | vault below the water level | data: `rejected` |
| code -32600, `errcode: 166` | the vault has a pending withdrawal | data: `rejected` |
| code -32029 | sender cannot cover `value` | data: `rejected` |
| code -32012 or -32601 | method not offered | capability error, name the method |
| HTTP 429, or a message saying too many requests | limited | wait and say so, see above |
| HTTP 5xx, timeout | transport | retry reads up to 3 times with backoff |
| anything else | unknown | `undetermined`, show the raw message |

An unknown error is never reported as a refusal. What each error means, and whether we saw it
ourselves or comes from the specification, is in [PREFLIGHT.md](PREFLIGHT.md#when-the-node-answers-with-an-error). `eth_sendRawTransaction` is never retried
automatically.

Errcodes 164, 165 and 166 are **about the vault as it is now**, whatever block the call names
(observed). At a past block they are not that block's answer: see
[SCENARIOS.md](SCENARIOS.md#a-past-block).

**Self-test, before any simulated verdict:** check the chain ID; then with `payer` set, overlay "always
false" code on the payer and require a revert, and "always true" and require success, in both fee
forms. An endpoint that ignores `payer` or the override would otherwise approve everything. Before an
undeployed policy is judged, a probe on the sponsor registry (a proxy) must also show that `state`
replaces storage instead of adding to it. A failure names what is missing. The
overlay needs a payer with a real funded vault (default FaucetSponsor, `--payer`). When `explain`
reads old state, the sender's nonce at N-1 must equal what the block data implies; when `check` is
given a past block, a call there must report that block number. An endpoint that silently serves
newer state is caught.

## Keys

- A private key is read only by one module in `src/node`, called only by `prove`. `key new` writes
  one without reading any. Only the variables named by `--key` are kept from a file.
- `core` receives a `Signer` (`address`, `signHash`) and never the key.
- Keys are never printed, logged, put in errors, ledgers, packs or fixtures.
- Key files readable by group or others are refused, except on Windows, which does not report this:
  there one line says it was not checked. The flag is `--key-file`: Node intercepts
  `--env-file` even after the script name (**observed** on 26.14.0).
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
| 3 | cannot judge: result undetermined or pending, or `check` could not trust the endpoint |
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
  "subject": { "name": "...", "txHash": "0x..." },   // or "scenario", "block"; or "pack" for verify
  "exchanges": [{ "method": "...", "params": [], "response": {} }]
}
```

- `blocks` lists every block the exchanges read, with its hash.
- A `monitor` fixture holds the whole command line in `subject.argv` (`{root}` and `{tmp}` are filled in by the test and the recorder). The recorder writes a baseline that a `--write-baseline` run makes to `test/baselines/`, and the later runs read it from there.
- The replay transport matches method and parameters exactly and fails on anything unrecorded.
- A test rejects fixtures without provenance.
- `test/fixtures/` is excluded from the formatter, so recorded data is never rewritten.
- When a newer version asks for something a fixture lacks, the recorder's `--extend` keeps what was
  recorded and fetches only the missing requests, noting `extendedAt`, and `extendedFrom` if they
  came from another host.
- A case the chain has not produced is not fabricated as a fixture. Pure functions are tested with
  plain inputs that are clearly not chain data.
- The send loop and its interruptions are tested against a small constructed chain in
  `test/helpers/chain.ts`, which says so; recorded data cannot accept a transaction.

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
| `viem` 2.58.10 | runtime | keccak, RLP, ABI, signature recovery. It has **no `0x53` type**: the 14-field layout, both signing digests, canonical-form and signature range checks are our own code on top. Signing reproduces the specification vector byte for byte and the node accepted the signatures | now |
| `yaml` 2.9.1 | runtime | scenario files, with line and column for every error; works in a browser | now |
| `solc` 0.8.39 | runtime, loaded only to compile | `check` accepts a `.sol` policy; a test proves the embedded driver bytes come from their source. Its `tmp` dependency is overridden to 0.2.7 (advisory in 0.2.6) | now |

No test framework, argument parser or logger: Node covers them.

## Open points

- Development uses Node 26 on Linux. CI runs build and tests on Linux (Node 24.2, the lowest
  supported, 24 and 26), Windows (24 and 26) and macOS (24); lint on Linux only.
- Paths written into files use `/`, and `.gitattributes` keeps every text file LF, because sources
  are compiled and the evidence write-up compared byte for byte (`verify` forgives CRLF).
- A sender that does not exist is rejected at send time with `errcode: 80004
  INVALID_ACCOUNT_ADDRESS` (**observed**, two sends of the same bytes). The specification does not
  state the rule. After the second send the node listed the transaction by hash as pending for at
  least six minutes and had dropped it within twelve (**observed**, once). Why only then is not
  known.
- The challenge's A, B and C roles need several funded senders. Only one funded sender has run
  through `prove` on chain.
- The node's simulation refuses a vault with a pending withdrawal, `errcode: 166
  TX_SPONSOR_WITHDRAW_PENDING` (**observed** once, on our own policy's vault).
- A policy that keeps transient storage would see it carried between steps of an ordered replay.
- Storage copying cannot discover slots: it reads those named by the compiler's `storageLayout` and
  by keys appearing in setup calls and scenarios. Storage it misses is only noticed when it changes
  an answer to one of the file's own requests.
- A copy has been compared with a real deployment for one policy, the reference one
  ([evidence](../evidence/overlay-validation/)).
- Whether a sponsored transaction with non-empty `payerData` behaves on chain as simulated is
  **unverified**.
