# cycle-log

Standing: Explanation · Codec overview

Canonical dense-QR codec for menstrual-cycle and longitudinal health tracking (uniform `{ date, ... }[]` entry arrays, readable built-in keywords, FHIR R4 `CodeableConcept` escapes with optional offline `display`/`text`, natural decimal temperatures/doses/quantities, and optional times of day, spanning up to 10,000 days).

## Codec identity

<!-- gen:codec-identity:cycle-log -->
| Field | Value |
|---|---|
| Name | `cycle-log` |
| Addressing | hash-addressed (`0x00 || sha256`) |
| Module | `codecs/cycle-log/cycle-log.wasm` |
| SHA-256 | `31663a3a87ee5b58a30517be6aea44d1882fbb73591a51891fe937bdd9d19f42` |
| Module size | `385,371` B (`119,994` B brotli) |
| Exports | `memory`, `shc_alloc`, `shc_decode`, `shc_encode`, `shc_info` |
| Declared max memory | `1,024` pages (`64` MiB) |
| Canonical | `true` |
| FHIR version / Bundle type | `4.0.1` / `collection` |
| ABI | `0.2` (codec version `0.2.0`) |
| Samples | `20` |
<!-- /gen -->

## Documentation

| Document | Standing | Covers |
|---|---|---|
| [model.d.ts](model.d.ts) | Normative · Input model | TypeScript definition of `CycleLog` (source of truth for `model.schema.json`) |
| [FORMAT.md](FORMAT.md) | Normative · Wire format | Leading `shc2-codec-kit::strpool` (`Deflate32k`) section + adaptive range-coder walk |
| [MAPPING.md](MAPPING.md) | Normative · FHIR mapping | Canonical FHIR R4 collection Bundle, entry order, verified codes, closed profiles |
| [NOTES.md](NOTES.md) | Explanation · Design evidence | Clinical modeling rationale, app-export expressiveness audit, honest boundaries |
| [vectors/](vectors/) | Normative · Test vectors | Checked wire vectors verified by `bun run docs:check` |

## Architecture and encoder contract

- **`cycle-log.wasm`** is the hash-addressed (`0x00 || sha256`) canonical codec (exports `memory`, `shc_alloc`, `shc_decode`, `shc_encode`, `shc_info` per CODEC-ABI v0.2, zero imports, zero floats, link-time zero-panic).
- **`cycle-log-tools.wasm`** adds diagnostic exports (`cy_trace`, `cy_cost`, `cy_sizes`, `cy_encode_mode`) for bit-attribution analysis and testing; it is not a card-decoding codec module.
- **`rust/`** is the Rust workspace (`core/` under `#![no_std]` and `#![forbid(unsafe_code)]`; `shim.rs` holds the allocator and ABI entry points; `codec/` and `tools/` are the cdylib targets). Its only crate dependency is the in-repo `shc2-codec-kit` (`crates/shc2-codec-kit`, `dict-32k` feature) — no external crates and no network access are needed to build.
- **`shc_encode`** takes model JSON and rejects exactly what `validateJson` in `model.ts` rejects (`MALFORMED`), normalizing accepted non-canonical input automatically. The only other refusal is `LIMIT` when the encoded payload exceeds 4,096 bytes.
- **`shc_decode`** decodes, normalizes, and re-encodes canonically to verify exact byte-for-byte canonicality before rendering the FHIR R4 Bundle.

## Build and test

```bash
# Rebuild cycle-log.wasm and cycle-log-tools.wasm (requires rustup stable + wasm32-unknown-unknown)
codecs/cycle-log/rust/build.sh

# Run model, schema, and importer tests
bun test codecs/cycle-log/cycle-log.test.ts codecs/cycle-log/model-schema.test.ts codecs/cycle-log/import-ics.test.ts

# Run full codec + fuzz test suite
bun test codecs/cycle-log/codec.test.ts

# Native Rust tests
cargo test --release --manifest-path codecs/cycle-log/rust/Cargo.toml -p cycle_log_v2_core

# Refresh golden hashes after intentional model or sample changes
bun codecs/cycle-log/golden.ts --write

# Print detailed category breakdown and sensitivity report
bun codecs/cycle-log/sizes.ts
```

Target features are pinned in `rust/.cargo/config.toml`: `target-cpu=mvp` with `mutable-globals`, `sign-ext`, `bulk-memory`, and `multivalue`, built at `opt-level = "s"` with LTO and `--max-memory=67108864` (1,024 pages = 64 MiB). The panic handler calls an undefined external symbol so any surviving panic fails linking.

## Measured sizes

Generated from `cycle-log.wasm` across all 20 sample records (`bun run docs:gen`):

<!-- gen:sizes:cycle-log -->
| Sample | Entries | FHIR JSON (B) | Raw DEFLATE (B) | DEFLATE QR L | Payload (B) | Card (B) | Ratio | QR (viewer) L / M |
|---|---:|---:|---:|---|---:|---:|---:|---|
| `power-tracker` | 2,840 | 1,133,578 | 29,045 | > Version 40 | 1,254 | 1,289 | 879.4× | Version 26-L / Version 30-M |
| `copper-iud` | 694 | 251,242 | 6,427 | > Version 40 | 318 | 353 | 711.7× | Version 13-L / Version 15-M |
| `pcos` | 494 | 160,599 | 5,081 | > Version 40 | 296 | 331 | 485.2× | Version 13-L / Version 15-M |
| `minimal` | 61 | 19,208 | 721 | Version 19-L | 32 | 67 | 286.7× | Version 6-L / Version 7-M |
| `perimenopause` | 1,434 | 494,321 | 13,106 | > Version 40 | 712 | 747 | 661.7× | Version 20-L / Version 23-M |
| `combined-pill` | 630 | 213,274 | 5,894 | > Version 40 | 258 | 293 | 727.9× | Version 12-L / Version 14-M |
| `near-empty` | 9 | 3,051 | 455 | Version 15-L | 15 | 50 | 61.0× | Version 5-L / Version 6-M |
| `own-vocabulary` | 2,225 | 844,774 | 23,666 | > Version 40 | 1,637 | 1,672 | 505.2× | Version 30-L / Version 35-M |
| `wellness-diary` | 2,416 | 762,708 | 24,270 | > Version 40 | 1,884 | 1,919 | 397.5× | Version 33-L / Version 37-M |
| `calendar-only` | 69 | 24,834 | 1,031 | Version 23-L | 51 | 86 | 288.8× | Version 6-L / Version 8-M |
| `smart-cup-hmb` | 818 | 282,224 | 7,490 | > Version 40 | 341 | 376 | 750.6× | Version 13-L / Version 16-M |
| `wearable` | 744 | 280,518 | 7,474 | > Version 40 | 699 | 734 | 382.2× | Version 19-L / Version 23-M |
| `post-ablation` | 615 | 235,807 | 6,426 | > Version 40 | 471 | 506 | 466.0× | Version 16-L / Version 18-M |
| `vitals-follow-up` | 1,045 | 485,898 | 12,619 | > Version 40 | 727 | 762 | 637.7× | Version 20-L / Version 23-M |
| `timestamped` | 1,285 | 553,480 | 18,225 | > Version 40 | 1,970 | 2,005 | 276.0× | Version 33-L / Version 38-M |
| `bp-twice-daily` | 1,323 | 728,991 | 19,921 | > Version 40 | 1,828 | 1,863 | 391.3× | Version 32-L / Version 37-M |
| `med-doses` | 1,213 | 497,106 | 13,485 | > Version 40 | 1,256 | 1,291 | 385.1× | Version 26-L / Version 30-M |
| `bbt-exclusions-and-fever` | 709 | 301,391 | 8,046 | > Version 40 | 612 | 647 | 465.8× | Version 18-L / Version 21-M |
| `text-tags` | 2,187 | 739,015 | 22,254 | > Version 40 | 1,422 | 1,457 | 507.2× | Version 28-L / Version 32-M |
| `offline-displays` | 1,037 | 490,415 | 12,462 | > Version 40 | 720 | 755 | 649.6× | Version 20-L / Version 23-M |
<!-- /gen -->

`power-tracker`, `copper-iud`, and `combined-pill` were looked at during model design; the remaining 17 sample records are held out, including `text-tags` (text-only `{ text }` concepts without synthetic app URIs) and `offline-displays` (standard SNOMED CT / RxNorm escape concepts with inline `display` and `text`).
