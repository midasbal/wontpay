# Scenario files

A scenario says what you expect a sponsor to do with a list of requests. `check` asks the
node and compares. Nothing is sent and no key is involved.

In a clone of the repository, after `npm ci` and `npm run build`:

```
node dist/cli/main.js check scenarios/faucet-sponsor.yaml
node dist/cli/main.js snapshot scenarios/faucet-sponsor.yaml --out before.json
```

## Format (version 1)

```yaml
version: 1
name: My sponsor checks
chainId: 688689                # optional, this is the default

sponsor:
  address: 0x0873E89858D3B08da1B7Bd63a8846a12FfdB1356
  usesNonce: false             # optional; true if willPay reads ctx.nonce

quota:                         # optional, and found when left out: see below
  view: allowanceOf(address) returns (uint256 remaining, uint256 period)
  field: remaining             # optional; default: the first value returned
  # to: <address>              # optional; default: the sponsor

preview:                       # optional: the sponsor's own read-only preview, see below
  function: checkPayment       # default
  # to: <address>              # default: the sponsor
  # decisions: [Approved, Paused, ...]   # names for the numbers it returns; default: the kit's

watch: [stranger]              # optional; accounts whose quota must not move on others' steps

waterLevel:                    # optional; only if you know the chain's constants
  maxTxPerBlock: 1000          # M
  maxTxGas: 10000000           # G

accounts:                      # names, with addresses. Never keys.
  user: 0x000000000000000000000000000000000000dEaD
  stranger:                    # no default: must be supplied when the file is run

steps:                         # in the order you would send them
  - name: a request within the allowance
    from: user                 # an account name
    to: user                   # an account name or an address
    value: 0                   # optional
    data: 0x                   # optional
    payerData: 0x              # optional
    gas: 100_000
    maxFeePerGas: base         # optional; default: the base fee of the block checked.
                               # `gasPrice` is the node's eth_gasPrice, what the starter kit signs
    maxPriorityFeePerGas: 0    # optional; default: 0
    expect:
      outcome: success         # success, app-revert, call-out-of-gas, refused, rejected, undetermined
      payer: sponsor           # optional: sponsor, sender, nobody, undetermined
      quota: reserved          # optional: unchanged, reserved, or a change such as -5 gwei
```

- Amounts are wei, `<n> gwei` or `<n> PROS` (PHRS, the token's former name for the same unit, is
  accepted too, and wontpay prints PROS). `base` and `gasPrice` are accepted for the two fee fields. `gas`,
  `nonce`, `chainId`, `events` and the water level's two constants are plain whole numbers.
- `sponsor.address` is an address, or the name of an account, so that it can be supplied at run time.
- In `data` and `payerData` (also under `willPay`), `{name}` stands for the 20 bytes of that
  account's address, whether it is in the file or supplied. Padding is written out: an ABI encoded
  address is `"0x000000000000000000000000{user}"`. Quote the value inside `{ ... }`.
- `refused` means included after `willPay` said no: **the sender pays**. `rejected` means not
  included while the run lasted: nobody paid.
- `reserved` means the quota falls by exactly `gas x maxFeePerGas`. A policy that reserves at the
  effective price reserves less when `maxFeePerGas` is above the base fee; give the number then.
- An unknown key is an error. Every problem is reported as `file:line:column: message`.
- `order: independent` (top level, default `sequential`) judges every step from the same starting
  state, like separate tests. `prove` does not accept such a file as a whole; `prove --step <n>`
  (repeatable) sends chosen steps of any file, in the file's order, each predicted after the one
  before it.
- **Steps whose limits sit within about a hundred gas of a boundary cannot be judged in one
  `sequential` file.** The order is simulated inside one call, where what an earlier step touched is
  already warm for the next (inferred, not isolated), so such a step can read differently after the
  others than on its own. Put each in a file of its own, as pack 08 does
  ([why](ARCHITECTURE.md#what-the-ordered-simulation-cannot-judge)).
- [`probe`](PROBE.md) writes such a file from one approved request.

### A quota nobody declared, and the sponsor's own preview

When a file has no `quota` section, `check` asks the sponsor once for `remainingBudgetWei(address)`
(the starter kit's and the ChallengeSponsor's getter) and, if that does not answer, once for
`allowanceOf(address)`. If one answers, quotas are read through it and the report says so; if none does,
nothing is read, as before. A file that declares a view is never asked.

A sponsor shaped like the organizers' ChallengeSponsor also has `checkPayment(...)`, a read-only
preview that names its reason (`Approved`, `WrongSelector`, `GasLimitTooHigh`, `InsufficientBudget`,
and so on). `check` reads it with one request per sponsored step and prints its reason under the
node's verdict. **It never decides anything.** It is the sponsor's claim about what it would do, not
what the node did, and where they differ the report says so: at 30,000 gas the preview says
`Approved`, but on the node `willPay` runs out of gas, so the request would be refused and the sender
pays. A file may declare a preview with `preview:` for a sponsor of another shape. A preview is not
read for a policy laid over an address or for a direct `willPay` step.

**A request's fee.** A request signed at the node's `eth_gasPrice` reserves more of a quota that
takes gas x `maxFeePerGas` than one at the base fee: at the kit's size, 0.00053477 PROS at 10 gwei and
0.000053477 PROS at 1 gwei. When a step's fee is not the node's gas price, the report says what it
reserves at each, so a figure from the kit can be compared with ours.

## Watching other accounts

`expect.quota` looks at the account that asks, or is claimed. `watch` looks at everybody else: that
one user's requests, including hostile ones, leave another user's quota alone. It needs a `quota`
view, so a sponsor with no readable quota cannot be watched.

A listed account must not move on any step it is not the sender of. In a direct call the claimed
account is left to `expect.quota` when the step has one, and held by `watch` when it has none, so a
watched account is never unguarded.

A step may state that a watched bystander **does** move, and by how much, to record what a policy
does today:

```yaml
    expect: { outcome: success, payer: sponsor, moves: { user: "-0.00015 PROS" } }
```

Any other change, including none, then fails. `prove` sends such a step only with `--allow-moves`.

| Command | What is compared | If a watched quota moved |
|---|---|---|
| `check` | before and after each step in the simulation, batched through Multicall3 | the step fails; unreadable means `undetermined` |
| `prove`, `verify` | at the block before and the block of the transaction, for every watched account | the run stops; `verify` exits 1 |

On chain the comparison is between two blocks:

- another transaction in the same block that touches the quota counts against the step, and a change
  undone within the block does not show;
- for a rejected step the two blocks span the whole wait, so anything in that window counts;
- a quota that resets by time, if it resets between the two blocks, shows as a change;
- before signing a step `prove` also simulates what it would do to the watched accounts, and does
  not sign if one would move, or if that cannot be established. State can still change between that
  and the inclusion.

Examples: [faucet-direct-calls.yaml](../scenarios/faucet-direct-calls.yaml) and
[shared-quota.yaml](../scenarios/reference-policy/shared-quota.yaml), whose last step is a stranger
naming another account in `payerData`. [IDENTITY.md](IDENTITY.md) shows the assertion failing on a
flawed policy.

## A direct call to willPay

Anyone can call `willPay` in an ordinary transaction. Nothing is sponsored, but a policy cannot
always tell the difference, so a call can spend a quota. A step with `willPay` describes one:

```yaml
  - name: context of another account
    from: user                 # sends and pays for an ordinary transaction to the sponsor
    gas: 150_000               # its gas limit (the fee fields of the step are its fees too)
    willPay:                   # the request it claims; every key is optional
      sender: other            # default: from
      to: other                # default: the claimed sender
      value: 0
      data: 0x
      payerData: 0x
      gas: 200_000             # claimed gas limit, what a policy reserves on; default: the step's
      maxFeePerGas: base       # claimed; default: the step's
      maxPriorityFeePerGas: 0
      # chainId: 1             # claimed; default: this chain
      # nonce: 7               # claimed; default: the claimed account's own
      # calls: []              # claimed list of {to, value, data}, instead of to, value, data
    expect:
      outcome: success         # of the transaction: success, app-revert, call-out-of-gas, rejected, undetermined
      payer: sender            # sender, nobody
      returns: false           # willPay's answer. Simulation only, see below
      quota: unchanged         # of the claimed sender
      events: 0                # logs the sponsor emits. Checked on chain only
```

The node always passes its own chain ID, the sender's nonce and exactly one call to `willPay` in a
sponsored transaction; a direct call can claim anything. `reserved` means the claimed gas times the
claimed fee. A direct call whose context names the caller as the sender and the allowed app as the
target is approved and reserves the caller's quota in an ordinary transaction.

Bundled examples: [faucet-direct-calls.yaml](../scenarios/faucet-direct-calls.yaml) against a
deployed sponsor, and [direct-calls.yaml](../scenarios/reference-policy/direct-calls.yaml) against a
policy that is not deployed, where a later claim is answered differently because of an earlier one.

**What can be known.** The chain does not keep return values, and a call that returns `false` has
status 1 like any other. So:

| Expectation | `check` | `prove` and `verify` |
|---|---|---|
| `outcome` | simulation | the receipt |
| `quota` | simulation | read at the block before and the block of the transaction |
| `events` | **not simulated** | counted in the receipt |
| `returns` | simulation | **never asserted**: simulated again on the previous block's state and labelled so |

- `refused` is never used for a direct call: that word means a sponsored transaction that was
  included after `willPay` said no.
- A policy that writes and logs nothing when it approves gives a direct call no visible effect at
  all. Then the chain cannot tell `true` from `false`.
- The quota is a difference between two blocks, so another transaction in the same block that
  touches it would show too.
- Unlike a sponsored refusal, which the node rolls back, **what a direct call writes stays** even
  when it returns `false`. `check` models that when ordering steps.

## A policy that is not deployed

Instead of `address`, give the contract and how you would set it up:

```yaml
sponsor:
  policy:
    source: ../contracts/QuotaSponsor.sol   # or  artifact: out/QuotaSponsor.sol/QuotaSponsor.json
    # contract: QuotaSponsor                # needed only if several have a willPay
    owner: owner                            # deploys, and makes every setup call
    constructor: [86400, 200_000]
    setup:
      - call: setLimit                      # a function name, or its full signature
        args: [[user, control], 0.003 PROS]
      - call: setAllowed
        args: [[[app, "getEthBalance(address)"]], true]
    # storage:                              # raw preset, for states only time or past use produce
    #   - { set: "accounts[user].used", to: 0.0029 PROS }
    #   - { set: "accounts[user].period", to: now / 86400 }
    # extraSlots: ["0x..."]                 # storage the compiler's layout does not describe
  # borrow: 0x0873...                       # funded sponsor to borrow; default FaucetSponsor
```

- Paths are relative to the scenario file. A source is compiled with solc 0.8.39, optimizer on,
  `cancun`. For other settings pass an artifact with creation bytecode and `storageLayout`: a
  Foundry artifact ([below](#using-a-foundry-artifact)) or a Hardhat build-info file (not tried).
- Arguments are written plainly: account names, addresses, numbers or `<n> gwei` / `<n> PROS`,
  lists for arrays and structs. A `bytes4` may be a function signature.
- A `storage` entry names a variable, a mapping entry or a struct member (or a hex slot with a hex
  value). Values may be `now`, `now / N`, `now / N - K`. Reports call these out as raw writes.

### Using a Foundry artifact

Add one line to `foundry.toml` (or build with `forge build --extra-output storageLayout`):

```toml
[profile.default]
extra_output = ["storageLayout"]   # required: wontpay copies storage by it
evm_version = "cancun"             # recommended for Pharos
```

then name the artifact: `artifact: out/MySponsor.sol/MySponsor.json`.

- **Tried** with Foundry 1.10.1 on the reference policy. Its default settings (EVM `osaka`, no
  optimizer) also passed on Atlantic for one file, but `cancun` is what we have used throughout.
- With `solc = "0.8.39"`, `optimizer = true`, `optimizer_runs = 200`, `evm_version = "cancun"` and
  `bytecode_hash = "none"` Foundry produces the same bytes wontpay does from source.
- Hardhat is read from the documented formats but has **not** been tried with a Hardhat project.

### How it works, and what the answer is worth

The constructor and setup calls run for real, in one read-only call, on the borrowed address. The
resulting code and storage are then laid over that address in the node's sponsored simulation.
Every verdict is therefore: **node simulation on a borrowed address and vault, storage copied by the
tool, nonce 0, no receipt.**

- **What is copied.** The slots the compiler's `storageLayout` names. Entries of a mapping can only
  be found for keys that appear in the setup, the constructor or the scenario. The report counts
  what was found and lists what it knows is missing.
- **The check against a bad copy.** The setup run also asks `willPay` for every step while the
  complete storage is there. If the copy answers differently, the step is `undetermined`.
- **Not supported**, with an error: proxy and initializer policies, setups needing several callers,
  setup calls that send value, unlinked libraries.
- **Differences from a real deployment** that no check here can remove: `address(this)` is the
  borrowed address (an EIP-712 domain would differ), its own balance is zero, and the vault and its
  price limit are the borrowed sponsor's.

## Account addresses

In order of precedence: `--account name=0x...`, then the environment variable
`WONTPAY_ACCOUNT_<NAME>`, then the file. Only 20-byte addresses are accepted, and a value that is not
one is refused without being repeated, in case a key was pasted.

## Reading the result

| Column or mark | Meaning |
|---|---|
| `node (gasPrice)` | the node's sponsored simulation, `gasPrice` form |
| `direct willPay` | `willPay` asked directly with the exact context (see below) |
| `self-paid call` | the step is a direct call: simulated as the ordinary transaction it is |
| `vault` | what the sponsor has locked in the SponsorRegistry to pay fees with. When the node rejects a request on the vault (165, 164, 166), the verdict names what the vault holds, its cap and any withdrawal |
| the sponsor is paused | `paused()` of the sponsor returned true, read once per file when a step is refused or cannot be judged; said under the header and on the steps it explains ([the sponsor's state](PREFLIGHT.md#the-sponsors-own-state)) |
| `fee forms` | the same request put to the node with `gasPrice`, or with `maxFeePerGas` |
| `call alone` | the same call without a sponsor |
| `app-revert` | the sponsor approves and the call reverts. The transaction is included, the sponsor is charged and the quota is used anyway, because `willPay`'s writes are kept when the call fails. Both node forms read `undetermined` for it: the node's sponsored simulation cannot tell an app revert from a refusal, so `willPay` is asked directly |
| `call-out-of-gas` | the sponsor approves and the call runs out of gas at its limit (the node answers "out of gas", where a failing `willPay` makes it revert). The transaction is included with status 0, the sponsor is charged and the quota is used. A prediction: on chain it is read as status 0, the sponsor paying, and all of the gas limit used, which a call that burns its gas by other means also shows |
| `intrinsic cost` | what a transaction costs before anything in it runs: 21,000 plus its data ([how it is counted](PREFLIGHT.md#the-gas-limit)) |
| `asked again` | the same request put to the node at another gas limit, to see whether the limit changes the answer |
| `ordered willPay` | the answer depends on earlier steps and comes from replaying the order |
| `admission rules` | the request would never be included |
| a line under the verdict about the gas limit | asked again at a limit that should be enough, the node answered differently: [what it says, in four cases](PREFLIGHT.md#the-gas-limit) |
| `fee forms disagree` | the node says different things for the two ways of writing the fee |
| `depends on earlier steps` | sent on its own, this step would get another answer |
| `order unknown` | earlier steps may change the answer and it could not be established |
| `????` | undetermined: not a pass and not a failure |

`willPay` is asked directly when the sponsored simulation reverts, when `maxFeePerGas` is above the
base fee, and when `usesNonce` is true. The direct call answers whether the policy approves the
context, so it is given a fixed generous gas, not the step's `gas`; whether the step fits in its own
`gas` is read from the node's sponsored simulation.

Which endpoints work is in the [README](../README.md#endpoints).

Exit codes: 0 all as expected, 1 at least one failed, 3 none failed but something is undetermined,
2 bad file or arguments, 4 RPC failure.

## Gas limits

A step that is not a clean success is asked again at a limit that should be enough (2 or 3 more
requests, see [the cost](PREFLIGHT.md#the-gas-limit)). When the gas limit is why the sponsor's own
check fails, the step reads `refused`, the sender pays and the quota does not change, at any fee: an
out-of-gas inside `willPay` rolls back everything it wrote, so nothing was reserved. Three bundled
files show what comes of it, read only and keyless:

```
node dist/cli/main.js check scenarios/faucet-gas-limits.yaml
node dist/cli/main.js check scenarios/reference-policy/gas-limits.yaml
node dist/cli/main.js check scenarios/challenge-sponsor-gas.yaml
```

The first runs against the live FaucetSponsor: a limit below the intrinsic cost, one that covers the
transaction and not `willPay`, one that covers `willPay` and not the call, the same call with enough
gas, a limit far above what the call needs, and one the allowance cannot cover. The second lays the
reference policy over a funded address: the same `willPay` shortfall, where the setup run approves and
the copy is checked for gas before it is blamed for missing storage, an approved call that reverts,
and a limit above the policy's cap. The third runs against the organizers' ChallengeSponsor and its
ReferenceApp: its limits at 21,500, 30,000, 300,000 and 300,001 gas and a fee of 21 gwei, with the
sponsor's own preview beside each answer; [challenge-sponsor.yaml](../scenarios/challenge-sponsor.yaml)
adds their public accounts A, B and C. Their expectations are what the node answers, so both pass: the
point is the line each step gets under its verdict.

## Order of steps

Each step is first judged as if it were sent next. When an earlier step could have changed the
sponsor's state, the whole order is also replayed inside one read-only call, using a small driver
([contracts/SequenceDriver.sol](../contracts/SequenceDriver.sol)) laid over the sender addresses.
That is not the node's own authorization path, so its answer is used only if it matches the node on
every step involved, taken alone. Otherwise the step is `undetermined`.

## Admission rules checked

| Rule | Source | Does the node's simulation enforce it? |
|---|---|---|
| the sender account exists | observed on chain: `errcode: 80004` ([rehearsal](../evidence/rehearsal/faucet-sponsor/attribution.md), step 4); not in the specification | no |
| `maxFeePerGas` covers the base fee and the tip | specification | no |
| `maxFeePerGas` within the vault's `max_gasprice` | specification | yes, in the `maxFeePerGas` form |
| no pending withdrawal | specification | yes: `errcode: 166` |
| something locked | specification | yes |
| vault at or above the water level | specification | yes |
| the gas limit covers the intrinsic cost | specification; the amount was read from the node | yes, as "out of gas" |
| the sender holds gas x `maxFeePerGas` (direct calls only) | the rule of an ordinary transaction | no |

The **water level** is the least a vault must hold: `M x G x max_gasprice`, where `M` is the most
transactions in a block and `G` the most gas per transaction. We do not know the chain's values, so
it is computed only if you supply them (`waterLevel: { maxTxPerBlock, maxTxGas }`); otherwise the
node's answer stands for it.

### A past block

`check --block <number>` reads the accounts, the policy and the vault as they were at that block. The
node's three funding checks do not: **it judges a sponsor's funds as they are now**, whatever block
is named ([observed](../evidence/overlay-validation/README.md#the-nodes-funding-checks-ignore-the-block)).
So at a past block:

- the admission rules above are read from the registry at that block, and decide;
- a funding error from the node is not reported as that block's answer: the line reads
  `undetermined`, a note says why, and `willPay` is asked directly at the block;
- without `M` and `G` the water level at that block is `unknown`. If the node says the vault is below
  it today, the step is `undetermined`.

`explain` replays with the same rule.

## Snapshot

`snapshot --out file.json` records the block, the sponsor's code hash, implementation slot and
vault, and for every account its existence, balance, nonce and quota. Integers are decimal strings.
An existing file is never overwritten.
