# Scenario files

A scenario says what you expect a sponsor to do with a list of requests. `wontpay check` asks the
node and compares. Nothing is sent and no key is involved.

```
wontpay check scenarios/faucet-sponsor.yaml
wontpay snapshot scenarios/faucet-sponsor.yaml --out before.json
```

## Format (version 1)

```yaml
version: 1
name: My sponsor checks
chainId: 688689                # optional, this is the default

sponsor:
  address: 0x0873E89858D3B08da1B7Bd63a8846a12FfdB1356
  usesNonce: false             # optional; true if willPay reads ctx.nonce

quota:                         # optional
  view: allowanceOf(address) returns (uint256 remaining, uint256 period)
  field: remaining             # optional; default: the first value returned
  # to: <address>              # optional; default: the sponsor

waterLevel:                    # optional; only if you know the chain's constants
  maxTxPerBlock: 1000          # M
  maxTxGas: 10000000           # G

accounts:                      # names, with addresses. Never keys.
  user: 0xdDB104E537a4A5Ed29d302E55a3ABE7F9Ff8f479
  stranger:                    # no default: must be supplied when the file is run

steps:                         # in the order you would send them
  - name: a request within the allowance
    from: user                 # an account name
    to: user                   # an account name or an address
    value: 0                   # optional
    data: 0x                   # optional
    payerData: 0x              # optional
    gas: 100_000
    maxFeePerGas: base         # optional; default: the base fee of the block checked
    maxPriorityFeePerGas: 0    # optional; default: 0
    expect:
      outcome: success         # success, app-revert, refused, rejected, undetermined
      payer: sponsor           # optional: sponsor, sender, nobody, undetermined
      quota: reserved          # optional: unchanged, reserved, or a change such as -5 gwei
```

- Amounts are wei, `<n> gwei` or `<n> PHRS`. `base` is accepted for the two fee fields.
- `refused` means included after `willPay` said no: **the sender pays**. `rejected` means never
  included: nobody pays.
- `reserved` means the quota falls by exactly `gas x maxFeePerGas`. A policy that reserves at the
  effective price reserves less when `maxFeePerGas` is above the base fee; give the number then.
- An unknown key is an error. Every problem is reported as `file:line:column: message`.
- `order: independent` (top level, default `sequential`) judges every step from the same starting
  state, like separate tests. `prove` does not accept such a file.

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
        args: [[user, control], 0.003 PHRS]
      - call: setAllowed
        args: [[[app, "getEthBalance(address)"]], true]
    # storage:                              # raw preset, for states only time or past use produce
    #   - { set: "accounts[user].used", to: 0.0029 PHRS }
    #   - { set: "accounts[user].period", to: now / 86400 }
    # extraSlots: ["0x..."]                 # storage the compiler's layout does not describe
  # borrow: 0x0873...                       # funded sponsor to borrow; default FaucetSponsor
```

- Paths are relative to the scenario file. A source is compiled with solc 0.8.39, optimizer on,
  `cancun`. For other settings pass an artifact with creation bytecode and `storageLayout`: a
  Foundry one built with `--extra-output storageLayout`, or a Hardhat build-info file.
- Arguments are written plainly: account names, addresses, numbers or `<n> gwei` / `<n> PHRS`,
  lists for arrays and structs. A `bytes4` may be a function signature.
- A `storage` entry names a variable, a mapping entry or a struct member (or a hex slot with a hex
  value). Values may be `now`, `now / N`, `now / N - K`. Reports call these out as raw writes.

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
`WONTPAY_ACCOUNT_<NAME>`, then the file. Only 20-byte addresses are accepted, and a supplied value
is never printed back.

## Reading the result

| Column or mark | Meaning |
|---|---|
| `node (gasPrice)` | the node's sponsored simulation, `gasPrice` form |
| `direct willPay` | `willPay` asked directly with the exact context (see below) |
| `ordered willPay` | the answer depends on earlier steps and comes from replaying the order |
| `admission rules` | the request would never be included |
| `fee forms disagree` | the node says different things for the two ways of writing the fee |
| `depends on earlier steps` | sent on its own, this step would get another answer |
| `order unknown` | earlier steps may change the answer and it could not be established |
| `????` | undetermined: not a pass and not a failure |

`willPay` is asked directly when the sponsored simulation reverts, when `maxFeePerGas` is above the
base fee, and when `usesNonce` is true.

Exit codes: 0 all as expected, 1 at least one failed, 3 none failed but something is undetermined,
2 bad file or arguments, 4 RPC failure.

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

The water level itself (`M x G x max_gasprice`) is shown only if you supply `M` and `G`.

## Snapshot

`snapshot --out file.json` records the block, the sponsor's code hash, implementation slot and
vault, and for every account its existence, balance, nonce and quota. Integers are decimal strings.
An existing file is never overwritten.
