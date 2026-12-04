# cycle-year

A year of menstrual-cycle tracking in one dense QR code.
- The model, its FHIR mapping, the samples and the entropy targets are described in `MODEL.md`, `MAPPING.md` and `EXPRESSIVENESS.md`.
- The codec is a Rust crate compiled to WebAssembly. Its wire format is in `FORMAT.md`; the measurements are below.

## Codec files

| file | what |
|---|---|
| `cycle-year.wasm` | the codec, registry id 1. Exports `memory`, `shc_alloc`, `shc_decode` (card → canonical Bundle JSON) and `shc_encode` (model JSON → card), per CODEC-ABI.md v0.1. |
| `cycle-year-tools.wasm` | the same codec plus `cy_trace` (where the bits go), `cy_sizes` (modelled and plain sizes), `cy_encode_mode` (a forced, possibly non-canonical mode), `cy_encode_p` / `cy_decode_p` (alternative model constants) and `cy_cost` (decoding cost of a card or model, for warnings; FORMAT.md 5.4). Not a registry module. |
| `rust/` | the crate. `core/` holds everything, under `#![no_std]` and `#![forbid(unsafe_code)]`. `shim.rs` is the only `unsafe` code: the allocator and the ABI entry points. `codec/` and `tools/` are the two cdylibs. |
| `FORMAT.md` | the wire format, precise enough for an independent implementation |
| `codec.test.ts` | the codec tests (about 13 minutes) |
| `codec-host.ts`, `codec-fixtures.ts` | the ABI host used by the tests, and the test inputs (with verbatim copies of the generator in `cycle-year.test.ts`, checked against it) |
| `sizes.ts` | the measurement tables |
| `wasm-count.ts` | counts executed WebAssembly instructions (used for the worst-case figures in FORMAT.md 5.3) |
| `node-decode.mjs` | decodes with Node's V8, for the second-engine check |

## What the encoder accepts

`shc_encode` takes the model as JSON text and refuses exactly what `validateJson` in `model.ts` rejects, with a message that starts with one of the field paths it reports (`@<position>` for a number spelling).
- Any model `validate` accepts is encoded, normalized or not. The encoder applies `normalize` itself, so for example `http://snomed.info/sct|<id>` in a coded slot is taken as the bare id.
- The only other refusal is LIMIT, for a card that would exceed 4,096 bytes. A large Bundle or a slow decode is never refused; `cy_cost` reports them so tools can warn (FORMAT.md 5.3 and 5.4).

## Build

```
rust/build.sh
```

- The build needs the rustup `stable` toolchain with the `wasm32-unknown-unknown` standard library. A distribution's own `rustc` may lack it (for example, Arch's 1.100 has no wasm32 std).
- It has no dependencies and needs no network.
- Build output goes to `$CARGO_TARGET_DIR`, by default `rust/target`, which is git-ignored. The script copies both modules here and prints their SHA-256.
- The crate is built at `opt-level = 3`, the decoder that executes the fewest instructions and stays panic-free (`"z"` leaves a panic path; `"s"` is 39% smaller but executes 15–20% more instructions; 2 is 11% smaller and executes 2–4% more). The codec is about 490 KiB.
- Target features are pinned in `rust/.cargo/config.toml`: `target-cpu=mvp` plus mutable-globals, sign-ext, bulk-memory and multivalue.

The panic handler refers to an undefined symbol. If any panic path survives optimisation, linking fails, so a module that builds has no reachable panic.

## Test and regenerate

```
bun test codec.test.ts      # the codec
bun test                    # also the model tests
bun sizes.ts                # measurements (markdown)
```

The tests decode each sample and check it against `golden.json`. After the model or the samples change, regenerate that file with `bun golden.ts --write`, then rebuild and rerun the tests. Once cards have been shared, a change to the wire format needs a new codec id.

For quicker development:

```
CY_FIX=<dir of model/bundle json> cargo test --release -p cycle_year_core --test native
```

## Measurements

From `bun sizes.ts`.

QR versions are for the codec input plus 3 bytes: the codec reference and the card's 2-byte check. The working lines for a phone screen are Version 25-L (1,250 bytes) and 30-L (1,703 bytes).

| sample | set | estimate B | card B | QR L / M | line |
|---|---|---:|---:|---|---|
| power-tracker | tuning | 1,264 | 1,151 | 25 / 28 | ≤ 25-L |
| copper-iud (named) | tuning | 341 | 290 | 11 / 13 | ≤ 25-L |
| combined-pill | tuning | 243 | 233 | 10 / 11 | ≤ 25-L |
| pcos | held out | 284 | 277 | 11 / 13 | ≤ 25-L |
| minimal | held out | 35 | 31 | 3 / 3 | ≤ 25-L |
| perimenopause | held out | 679 | 690 | 18 / 21 | ≤ 25-L |
| near-empty | held out | 20 | 15 | 2 / 2 | ≤ 25-L |
| own-vocabulary (named) | held out | 1,944 | 1,570 | 29 / 33 | ≤ 30-L |
| wellness-diary | held out | 2,499 | 1,859 | 32 / 36 | over 30-L |
| calendar-only | held out | 63 | 47 | 4 / 4 | ≤ 25-L |
| smart-cup-hmb | held out | 339 | 305 | 11 / 13 | ≤ 25-L |
| wearable | held out | 709 | 673 | 18 / 21 | ≤ 25-L |
| post-ablation | held out | 473 | 455 | 15 / 17 | ≤ 25-L |
| vitals-follow-up | held out | 765 | 698 | 18 / 22 | ≤ 25-L |
| timestamped | held out | 2,400 | 1,934 | 33 / 37 | over 30-L |
| bp-twice-daily | held out | 2,946 | 1,798 | 31 / 36 | over 30-L |

The tuning samples were looked at while designing the model; the others are held out. calendar-only, smart-cup-hmb, wearable and post-ablation, the personas that exercise the source, conditions, completeness statements, answers, measured volume and wearable temperature, were not looked at while modelling those fields. vitals-follow-up (heart rate, weight and blood pressure readings with components) was not looked at while modelling components: they were designed on synthetic readings added to the tuning persona power-tracker. timestamped (a time of day on every entry) was not looked at while modelling times of day, which were designed on synthetic times added to power-tracker (FORMAT.md 4.11); its card is 699 B with only each day's first entry and no times. bp-twice-daily (blood pressure morning and evening) was not looked at while modelling several entries a day, which were designed on synthetic readings added to power-tracker; with only the first reading of each day and no times its card is 706 B.

The full tables, with the per-category breakdown, random and adversarial models, and the sensitivity of every model constant, are printed by `bun sizes.ts`.
