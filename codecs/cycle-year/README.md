# cycle-year

A year of menstrual-cycle tracking in one dense QR code.
- The model, its FHIR mapping, the samples and the entropy targets are described in `MODEL.md`, `MAPPING.md` and `EXPRESSIVENESS.md`.
- The codec is a Rust crate compiled to WebAssembly. Its wire format is in `FORMAT.md`; the measurements are below.

## Codec files

| file | what |
|---|---|
| `cycle-year.wasm` | the codec. Exports `memory`, `shc_alloc`, `shc_decode` (card → canonical Bundle JSON) and `shc_encode` (model JSON → card), per CODEC-ABI.md v0.1. |
| `cycle-year-tools.wasm` | the same codec plus `cy_trace` (where the bits go), `cy_sizes` (modelled and plain sizes), `cy_encode_mode` (a forced, possibly non-canonical mode) and `cy_encode_p` / `cy_decode_p` (alternative model constants). Not a registry module. |
| `rust/` | the crate. `core/` holds everything, under `#![no_std]` and `#![forbid(unsafe_code)]`. `shim.rs` is the only `unsafe` code: the allocator and the ABI entry points. `codec/` and `tools/` are the two cdylibs. |
| `FORMAT.md` | the wire format, precise enough for an independent implementation |
| `codec.test.ts` | the codec tests (75; about 4 minutes) |
| `codec-host.ts`, `codec-fixtures.ts` | the ABI host used by the tests, and the test inputs (with verbatim copies of the generator in `cycle-year.test.ts`, checked against it) |
| `sizes.ts` | the measurement tables |
| `wasm-count.ts` | counts executed WebAssembly instructions (the ABI's 100 M budget) |
| `node-decode.mjs` | decodes with Node's V8, for the second-engine check |

## Build

```
rust/build.sh
```

- The build needs the rustup `stable` toolchain with the `wasm32-unknown-unknown` standard library. On this machine that is 1.99.1 in `~/.rustup`; the system `rustc` 1.100 has no wasm32 std.
- It has no dependencies and needs no network.
- Build output goes to `$CARGO_TARGET_DIR`, by default `~/hobby/.agent-scratch/cycle-year-rust/target`. The script copies both modules here and prints their SHA-256.
- Target features are pinned in `rust/.cargo/config.toml`: `target-cpu=mvp` plus mutable-globals, sign-ext, bulk-memory and multivalue.

The panic handler refers to an undefined symbol. If any panic path survives optimisation, linking fails, so a module that builds has no reachable panic.

## Test and regenerate

```
bun test codec.test.ts      # the codec
bun test                    # also the model tests
bun sizes.ts                # measurements (markdown)
```

The tests decode each sample and check it against `golden.json`. After the model or the samples change, regenerate that file with `bun golden.ts --write`, then rebuild and rerun the tests. A change to the wire format is a new codec id.

For quicker development:

```
CY_FIX=<dir of model/bundle json> cargo test --release -p cycle_year_core --test native
```

## Measurements

From `bun sizes.ts`, built against the regenerated model:
- Patient as `resource:0`.
- MedicationStatement and Procedure resources.
- The CodeSystem `https://shc2-poc.smarthealth.cards/CodeSystem/cycle-year`.

QR versions are for 1 codec-reference byte plus the card. The owner's lines are Version 25-L (1,250 bytes) and 30-L (1,703 bytes).

| sample | set | estimate B | card B | QR L / M | line |
|---|---|---:|---:|---|---|
| power-tracker | tuning | 1,231 | 1,127 | 24 / 28 | ≤ 25-L |
| copper-iud (named) | tuning | 340 | 289 | 11 / 13 | ≤ 25-L |
| combined-pill | tuning | 242 | 232 | 10 / 11 | ≤ 25-L |
| pcos | held out | 276 | 271 | 11 / 12 | ≤ 25-L |
| minimal | held out | 34 | 32 | 3 / 3 | ≤ 25-L |
| perimenopause | held out | 676 | 687 | 18 / 21 | ≤ 25-L |
| near-empty | held out | 19 | 15 | 2 / 2 | ≤ 25-L |
| own-vocabulary (named) | held out | 2,010 | 1,624 | 30 / 34 | ≤ 30-L |
| wellness-diary | held out | 2,497 | 1,870 | 32 / 36 | over 30-L |

The full tables, with the per-category breakdown, random and adversarial models, and the sensitivity of every model constant, are printed by `bun sizes.ts`.
