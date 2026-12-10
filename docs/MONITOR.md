# Watching a sponsor: `monitor`

`monitor` reads a sponsor and its vault and says what it found: whether the sponsor's settings are
the ones you pinned, whether the node still admits a request of yours, what the vault holds against
a floor you chose, how many more requests each account's quota covers, and, with history, how long
the vault would last at the rates it has been seen to fall. It sends nothing, needs no key, and is
made to run from cron or CI: output for people, or one JSON object a line, and an exit code per kind
of finding.

```
node dist/cli/main.js monitor 0xfa219F1493D5ee63cEbC266327E40F0A299D431B \
  --account a=0xbC90048754D1De57D46b6A74dab2D39E4d68Fe37 \
  --gas 36866 --max-fee "2 gwei" --probe-from a --floor "400 PROS"
```

This is ChallengeSponsor, account A, and the request [`size`](SIZING.md) advised for `run(1)`. It
makes 10 requests to the public endpoint. On 2026-12-10, at block 34,341,015, it printed (the
amounts move with the chain, and the exit code changes if the vault falls below your floor):

```
Endpoint   read at block 34,341,015 from atlantic.dplabs-internal.com, chain 688689
Settings   not run: give --baseline (write one with --write-baseline)
Admission  admitted between blocks 34,341,015 and 34,341,017: the node's funding checks passed for an empty call from a to itself (36,866 gas, 2 gwei). That is not your request: only its gas and fee were given. Admission is judged before willPay, so this holds for the vault's funding checks at that gas and fee, and for nothing more. This says nothing about the next block, and nothing about whether willPay approves your request (use check).
Vault      409.997157045 PROS locked at block 34,341,015, 9.997157045 PROS above your floor of 400 PROS; maximum gas price 20 gwei; no withdrawal pending
           The chain does not let anyone read the water level, so no distance to it is stated.
Quota      a 0.016684896 PROS: 226 more requests of 0.000073732 PROS (36,866 gas x 2 gwei, rounded down)
Forecast   Forecast: not run (give --history).

Requests 10, planned up to 11.
Exit 0: every check that ran passed. A check marked "not run" did not run, and its line says why.
```

(The run plans up to 11 because without a baseline it looks for the quota view, trying the known ones
in turn; the first answered.) The sections below say what each line rests on, and what it does not say.

## What it reads, and what it cannot

All of it is read-only: `eth_call`, `eth_getProof`, `eth_getStorageAt`, `eth_getLogs`, block
headers, and one sponsored `eth_call` for the probe. Measured on the public endpoint on
2026-12-10 (block 34,338,410):

| What | How | Reads |
|---|---|---|
| Locked balance of the sponsor's vault | the registry's `lockedBalanceOf(address)`, or the sponsor's own `vaultStatus()` | 1 |
| A pending withdrawal and its ready block | the registry's `withdrawalOf(address)` (two words: the amount, and the block it can be claimed from), or `vaultStatus()` | 0 or 1 |
| The vault's maximum gas price | no getter: read from the storage slot after the locked balance, which an access list names, and checked against the locked balance (so a changed layout reads as unknown) | 3 |
| The registry's own pause flag, code and implementation | `paused()`, code hashes, the EIP-1967 slot | 4 |
| The sponsor's settings | the getters in [the table](#the-getters-it-knows), pinned as raw return values | 1 each |
| Per-account quota | the sponsor's quota view (`remainingBudgetWei`, `allowanceOf`, or the one you declare) | 1 each |
| The node's answer to a request | one sponsored `eth_call` at the head | 1, and the head again |
| History | `lockedBalanceOf` at a block, `eth_getLogs` (at most 1,000 blocks a call), block times | 2 per window, and 1 |

How far back reads go: `lockedBalanceOf` answered at 3,000,000 blocks back (about 31 days), the
furthest asked, with no pruning seen. A day of history is 96 windows of 1,000 blocks, so about 190
requests.

**What cannot be read: the water level.** The sponsor's vault must hold a water level, the largest
amount the chain could charge in one block: the most transactions a block holds, times the gas cap
of one transaction, times the vault's maximum gas price. The chain configuration has the first (1,000)
and the third is readable, but **no gas cap per transaction is in it**, so the product cannot be
computed and `monitor` never states a distance to it. Its only signal is the node's own answer to the
probe, and it says what the node answered, at which block, and nothing more:

- `admitted at block N`: the node's funding checks passed, at the head, for the request the line names.
- `NOT admitted at block N: 165`: the max fee is above the vault's maximum gas price, or the payer has no
  funded vault. `164`: the vault is below the water level. `166`: a withdrawal is pending.

The probe judges the vault as it is now, whatever block it names. It says nothing about the next
block and nothing about whether `willPay` approves the request: that is the question of
[`check`](SCENARIOS.md). It needs an account that exists, and a gas and a fee: from `--from-size` (a
saved `size --json`), from a scenario file's step, or from `--gas`, `--max-fee` and `--probe-from`.
Without a sender it is "not run", which is not an alert.

**The line names what was probed.** A scenario file's step is the user's own request, and the line
calls it `a's request (a call to 0x... with 36 bytes of data; 53,477 gas, 2 gwei)`. So is a request
with both `--to` and `--data` given. A saved size report holds a sender, a gas and a fee but not
the target or the data, and `--gas` and `--max-fee` give no target either, so there the probe is
`an empty call from a to itself`, and the line says: *That is not your request: only its gas and
fee were given. Admission is judged before willPay, so this holds for the vault's funding checks at
that gas and fee, and for nothing more.* The same note follows a refusal. With only one of `--to` and
`--data` the line names the call it sent (`a call from a to 0x... with no data`) and carries the same
note. The JSON line has `probed`: `from`, `to`, `dataBytes` and `yours`. Whether admission depends on
the target at all was not tested beyond two targets (an empty call to the sender, and the requests of
our packs, both admitted by the same vault), so the line does not claim that it does not. 164 and 166 have been seen by us only in a simulation
on a vault built for the purpose ([PREFLIGHT.md](PREFLIGHT.md)); no public sponsor is in either state.

## The checks, in order

1. **Endpoint.** The head block (every state read names it) and the chain id. Another chain stops
   the run (exit 3).
2. **Admission probe.** Done first, so that "at block N" is true to within a block or two: it says
   "at block N", or "between blocks N and M" when the head moved while it ran.
3. **Settings against the baseline** (`--baseline`). Code hashes and implementation of the sponsor
   and the registry, the registry's pause flag, each getter the baseline lists, and the vault's
   maximum gas price. A difference is `CHANGED: owner() was 0x..., now 0x...` and exit 10. Without a
   baseline: "not run".
4. **The vault against your floor** (`--floor`). The locked balance, the pending withdrawal, and
   the vault's maximum gas price against the request's max fee. Exit 12 when the vault is below
   the floor, when a withdrawal is pending (we saw the node answer 166 for one only in a simulation on a vault
   built for it), or when the request's max fee is above the cap. The floor is yours: the chain's is not readable.
5. **Quota and runway** (`--account`). Each account's remaining quota, and how many requests of the
   probe's size it covers: the quota over the reservation, which is gas limit times max fee (the
   sponsor sets that aside and does not return it, [SIZING.md](SIZING.md)), rounded down. Exit 13 below
   `--min-runway`.
6. **Forecast** (`--history` with `--floor`), below.

## The baseline

`--write-baseline <file>` reads one block and writes a JSON file, and stops. It refuses to overwrite
a file. The keys are sorted, so the file is one to commit and to review as a diff:

```
node dist/cli/main.js monitor 0xfa219F1493D5ee63cEbC266327E40F0A299D431B --write-baseline sponsor.baseline.json \
  --account a=0xbC90048754D1De57D46b6A74dab2D39E4d68Fe37
```

**Pinned** (a later difference is an alert): the chain id; the code hash and implementation address
of the sponsor and of the registry (and their implementations' code hashes); the registry's pause
flag; the vault's maximum gas price; and each getter that answered, as the raw return value (no ABI
is needed to compare it). **Recorded but never an alert**: the locked balance and each account's
quota when it was written, which a later run prints next to what it reads. A pending withdrawal is a
condition and not a pin: it is always an alert. There is no `--update`: to change what is pinned,
write a new file next to the old one and review the difference.

A baseline says what the sponsor looked like when it was written, not that it was right. A sponsor
that changed and changed back between two runs is not seen, so the output says "same as the baseline
of block N", not "has not changed".

### The getters it knows

A sponsor answers some of these and not others (FaucetSponsor has no `paused()`, ChallengeSponsor has
no `allowanceOf`), so the baseline is written by trying each once and listing the ones that answered;
a run reads exactly those. They are pinned as raw values and interpreted only to be shown.

| Getter | Pinned | Used as |
|---|---|---|
| `paused()`, `owner()`, `operator()`, `registry()` | yes | settings |
| `maxGasLimitPerTx()`, `allowedTarget()`, `allowedSelector()` | yes | settings |
| `vaultStatus()` (locked, maximum gas price, pending amount, ready block) | no | the vault read, in one request, when it answers four words |

`--view "feeBps()"` pins any other getter that takes no arguments (repeatable). `--quota "name(address)
returns (uint256 remaining, ...)"` declares a quota view; a scenario file's `quota:` is used too.
A getter the baseline lists that later reverts is a change, not an error.

## Exit codes

| Code | Meaning |
|---|---|
| 0 | every check that ran passed; those marked "not run" were not asked for |
| 10 | a pinned setting differs from the baseline |
| 11 | the node did not admit the probe (164, 165 or 166), which is your request only when the line says so |
| 12 | the vault is below `--floor`, has a withdrawal pending, or caps the price below the request |
| 13 | an account can send fewer requests than `--min-runway` |
| 14 | the fastest end of the forecast is within `--warn-within` |
| 3 | something asked for could not be read (the probe answered something else, a getter the file lists could not be decoded, the chain is another); never hides an alert |
| 4 | the endpoint failed or limited requests for longer than the run waits |
| 2 | usage: a flag, a file or a baseline that cannot be used; nothing was read |

With several alerts the run exits with the lowest of 10 to 14 and lists every alert in the output
and the JSON lines. An alert and an unreadable check exit with the alert's code. "Not enough history"
is an answer and not an alert, so it exits 0.

## JSON lines

`--json` writes one object a line on standard output and nothing else: one line per check (one per
account for quota), then a `summary`. Every line has `schema`, `block` (the block the state was
read at), `sponsor`, `host`, `check` and `status` (`ok`, `alert`, `unknown` or `not-run`); `text` is
the sentence the people's output prints; amounts are strings of wei; the first line of each check
has its `requests`. This is the recorded run of the tests, from block 34,341,078:

```
{"schema":1,"block":"34341078","sponsor":"0xfa21...431B","host":"atlantic.dplabs-internal.com","check":"endpoint","status":"ok","chainId":"688689","text":"read at block 34,341,078 from atlantic.dplabs-internal.com, chain 688689","requests":2}
{"schema":1,...,"check":"settings","status":"ok","pinned":14,"changed":[],"text":"same as the baseline of block 34341061 (2026-12-10): 14 pinned, read at block 34,341,078","requests":14}
{"schema":1,...,"check":"admission","status":"ok","probedFrom":"34341078","probedTo":"34341078","sender":"0xbC90...Fe37","probed":{"from":"0xbC90...Fe37","to":"0xbC90...Fe37","dataBytes":0,"yours":false},"gas":"36866","maxFeePerGas":"2000000000","answer":"admitted","code":null,"text":"admitted at block 34,341,078: ...","requests":2}
{"schema":1,...,"check":"vault","status":"ok","locked":"409997157045000000000","floor":"400000000000000000000","maxGasPrice":"20000000000","pending":"0","claimableAtBlock":"0","waterLevel":"not readable","text":"...","requests":0}
{"schema":1,...,"check":"quota","status":"ok","account":"a","remaining":"16684896000000000","reservation":"73732000000000","runway":226,"text":"...","requests":3}
{"schema":1,...,"check":"quota","status":"alert","account":"c","remaining":"0","reservation":"73732000000000","runway":0,"text":"c 0 PROS: 0 more requests ...; ALERT: fewer than your minimum of 20"}
{"schema":1,...,"check":"forecast","status":"ok","kind":"range","windows":8,"clean":8,"fell":1,"fastestPerWindow":"68499000000000","slowestPerWindow":"0","shortestSeconds":"127356153","longestSeconds":null,"requests":17}
{"schema":1,...,"check":"summary","exit":13,"alerts":[{"check":"quota","code":13,"text":"c 0 PROS: ..."}],"unknown":[],"requests":38,"planned":38,"plannedAtMost":false}
```

## The forecast

`--history <blocks> --floor <amount>` reads the vault's last blocks, in windows of 1,000 blocks (what
`eth_getLogs` answers on the public endpoint), and gives a range for how long the vault would last
above the floor. It is a range and not a date: from the fastest window to the slowest.

- **A window is clean** when the registry logged no event with the sponsor as its first indexed
  argument in it (the shape of `Locked` and `MaxGasPriceSet`; the withdrawal and claim events have not
  been seen on this chain, so their shape is unverified) and the balance did not rise. The balance
  rule catches a deposit whose event has another shape; a withdrawal or a claim whose event has
  another shape is not caught by either rule, and a fall from it would be read as spending.
  Anything else is listed as excluded, with its blocks and topic, and counted neither as spending nor
  as recovery. A window of fewer than 1,000 blocks is excluded too.
- **Eight clean windows are needed** (8,000 blocks, about two hours). That is a number chosen, not a
  statistic: with fewer, the fastest and the slowest window are a transaction or two. Below it the
  output is `Not enough history: 5 clean windows of 1,000 blocks read, 8 are needed (3 excluded: ...).
  No forecast.`
- **The range**: for each clean window, the fall; the fastest and the slowest give the two ends of
  the time left (the headroom above the floor over each), converted to time with the block time
  measured across the history, and **rounded down** in one unit (minutes below two hours, hours below
  48, else days).
- **It says nothing** (and exits 0) when `--history` or `--floor` is not given; when the vault is not
  above the floor (the alert says so); when fewer than eight windows are clean; and when none fell:
  `The vault did not fall in any of 8 clean windows ... There is no rate to forecast from, and that
  says nothing about the future.` It never prints a date, a percentage, or a distance to the water level.

Every line that gives a rate or a time ends with: *This is the slope of everyone who uses this
sponsor, not of your account; a burst, a deposit or a withdrawal changes it, and it is not a
promise.* The vault is shared, so the slope is everyone's, and a series of quiet windows says nothing
about a busy one: FaucetSponsor's vault fell 0.012458 PROS in one 10,000-block window, about 70 times the next
largest, and not at all in two others (measured 2026-12-10). Where a window did not fall there is no upper bound, and the
output says so ("at least 1,477 days; there is no upper bound, because the vault did not fall in
every window"). The `--warn-within 36h` flag exits 14 when the fast end is within that time.

The cost is `2 x windows + 1` requests, printed to standard error before anything is read.
`--max-requests` (default 300) refuses to start a run planned above it, with exit 2, so a cron run is
never interactive and never surprises the public endpoint's limit of 500 requests in 5 minutes.

## A past span: `--window A..B`

```
node dist/cli/main.js monitor 0xfa219F1493D5ee63cEbC266327E40F0A299D431B --window 34312425..34333687
```

Pinned reads only, so it gives the same answer tomorrow, and no probe (which judges the head, not a
past block). It prints the vault at both ends and, per window, the fall, the registry events, and the
sponsor's own `QuotaReserved` events: how many, by how many different senders, never their addresses.
This span is the one our evidence packs ran in; [`SUBMISSION_PROOF.md`](../SUBMISSION_PROOF.md#watching-the-pool)
splits its fall into our own sponsor-paid fees (from the receipts) and the rest. 69 requests.

## Running it on a schedule

Keep the baseline and the saved size report beside the cron entry, ask for JSON lines, and act on the
exit code. The run asks nothing on standard input, so it never waits.

```
*/15 * * * * cd /srv/wontpay && node dist/cli/main.js monitor 0xfa219F1493D5ee63cEbC266327E40F0A299D431B \
  --baseline sponsor.baseline.json --from-size size.json --account me=0x... \
  --floor "400 PROS" --min-runway 50 --json >> monitor.jsonl; code=$?; \
  [ "$code" -ne 0 ] && echo "monitor exit $code" | mail -s "sponsor" you@example.com
```

A run with a baseline, one account and a probe is 19 requests, so every 15 minutes is 76 an hour. In CI, the same command fails the job on any
non-zero code; use `--json` and read the `summary` line for the alerts.

## What it never says, and the ways it could mislead

| Risk | What the output does |
|---|---|
| A pass read as "safe" | no bare "OK": each line says what was read at which block, and the admission line names the request it probed, says whether it is yours, and says it speaks for the head and not for the next block or for `willPay` |
| A distance to the water level | never stated; the only sentence about it says it cannot be read |
| A shared vault's slope read as yours | every forecast line says the slope is everyone's |
| A linear forecast from a burst | a range from the fastest and the slowest window, never a point; "not a promise" is printed |
| A deposit or withdrawal read as spending or recovery | any registry event for the sponsor, or a rise, excludes its window, listed |
| A change between two runs | the baseline is compared at the run's block only |
| The registry changed under the history | if its code or implementation differs from the baseline, no forecast is run |
| A getter that exists but means something else | pinned raw, interpreted only for the names above |
| A baseline made at a bad moment | it records its block and date; it cannot know the state was healthy |
| Withdrawal and claim events not seen | their shapes are unverified (none has been observed on this chain); the pending-withdrawal alert and the rise rule cover them |
| Rate limits | 19 to 21 requests a run with a baseline, paced by the library; history is priced before it is read |

## Library

```ts
import { monitor, baselineOf, forecast, monitorWindow, admissionProbe, runway, jsonLines } from 'wontpay';
const report = await monitor(rpc, { sponsor, baseline, accounts, floor, size, history: 8 });
report.exit; report.checks; jsonLines(report);
```

`monitor` returns the checks (each with its sentences, its JSON records and its request count), the
alerts, what could not be read, and the exit code; `baselineOf` is what `--write-baseline` writes;
`forecast` is a pure function of a series; `monitorWindow` is the past-span mode; `planRun` and
`planWindow` price a run before it is made. The library counts its requests by part, so the cost in
the output is the sum of what was asked.

## How it was checked

The runs in `test/unit/monitor.test.ts` are replayed from recordings made on the Atlantic node
(`test/fixtures/monitor-*.json`, made by `scripts/record-fixtures.ts` from the command line each
holds); cases a live sponsor cannot be in (164, 166, a pending withdrawal, a changed owner, a wrong
chain) are constructed and marked so in the test. The window result for our packs,
`evidence/challenge/monitor-window.json`, is generated from the recording and the packs' receipts by
`scripts/monitor-window.ts`, which checks that the fall equals our fees plus the rest, to the wei. The full `npm run reproduce` asks the node for the same 69 reads again and fails, naming the first window that differs, if the file is not what the chain says.
