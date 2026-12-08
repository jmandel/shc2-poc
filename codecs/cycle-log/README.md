# cycle-log

> Standing: Explanation · Codec overview

Canonical dense-QR codec for menstrual-cycle and longitudinal health tracking spanning up to 10,000 days, accepting and emitting the closed FHIR R4 card-contents envelope `{ "bundle"?: Shc2CycleLogBundle, "shlink"?: ShlInput }` with bit-for-bit idempotence (`shc_encode(shc_decode(wire)) === wire`).

## Codec identity

<!-- gen:codec-identity:cycle-log -->
| Field | Value |
|---|---|
| Name | `cycle-log` |
| Addressing | hash-addressed (`0x00 || sha256`) |
| Module | `codecs/cycle-log/cycle-log.wasm` |
| SHA-256 | `834f63d7a31d6e2d6aaec7b7bcb146f9845f342bfc47238cff416ad6c0b5c0c2` |
| Module size | `2,955,832` B (`1,819,941` B brotli) |
| Exports | `memory`, `shc_alloc`, `shc_decode`, `shc_encode`, `shc_info` |
| Declared max memory | unbounded |
| Canonical | `true` |
| FHIR version / Bundle type | `4.0.1` / `collection` |
| ABI | `0.2` (codec version `3.0.0`) |
| Preserve original IDs | `true` (baseline opt-out exception) |
| Samples | `20` |
<!-- /gen -->

## Documentation

| Document | Standing | Covers |
|---|---|---|
| [model.d.ts](model.d.ts) | Normative · Card contents | TypeScript definition of `Shc2CycleLogCardContents` (`{ bundle?, shlink? }`, source of truth for [`model.schema.json`](model.schema.json)) |
| [FORMAT.md](FORMAT.md) | Normative · Wire format | Leading `shc2-codec-kit::strpool` (`Deflate32k`) section + adaptive range-coder walk |
| [MAPPING.md](MAPPING.md) | Normative · FHIR mapping | Canonical FHIR R4 collection Bundle, entry order, verified codes, closed profiles |
| [profiles/](profiles/) | Normative · FHIR profiles | Closed FHIR R4 FSH profiles (`shc2-cycle-log-bundle`) and model-generated profile catalog |
| [NOTES.md](NOTES.md) | Explanation · Design evidence | Clinical modeling rationale, app-export expressiveness audit, honest boundaries |
| [vectors/](vectors/) | Normative · Test vectors | Checked wire vectors verified by `bun run docs:check` |

## Architecture and encoder contract

- **`cycle-log.wasm`** is the hash-addressed (`0x00 || sha256`) canonical codec (exports `memory`, `shc_alloc`, `shc_decode`, `shc_encode`, `shc_info` per CODEC-ABI v0.2, zero imports, zero floats, link-time zero-panic).
- **`cycle-log-tools.wasm`** adds diagnostic exports (`cy_trace`, `cy_cost`, `cy_sizes`, `cy_encode_mode`) for bit-attribution analysis and testing; it is not a card-decoding codec module.
- **`rust/`** is the Rust workspace (`core/` under `#![no_std]` and `#![forbid(unsafe_code)]`; `codec/` and `tools/` are the cdylib targets). Its only crate dependency is the in-repo `shc2-codec-kit` (`crates/shc2-codec-kit`, `dict-32k` feature) — no external crates and no network access are needed to build.
- **`shc_encode`** streams closed FHIR R4 card contents `{ "bundle"?: Shc2CycleLogBundle, "shlink"?: ShlInput }` in O(1) per-entry memory, rejecting bare `Bundle` inputs, empty `{}`, unknown/duplicate keys, `contained`, extensions, primitive extensions, `entered-in-error`, dangling references, and out-of-profile fields (`MALFORMED`), and `LIMIT` when the encoded payload exceeds 4,096 bytes.
- **`shc_decode`** decodes, normalizes, and re-encodes canonically to verify exact byte-for-byte canonicality before rendering `{"bundle":<Bundle>}`, `{"bundle":<Bundle>,"shlink":<ShLink>}`, or `{"shlink":<ShLink>}`.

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
```

Target features are pinned in `rust/.cargo/config.toml`: `target-cpu=mvp` with `mutable-globals`, `sign-ext`, `bulk-memory`, and `multivalue`, built at `opt-level = "s"` with LTO and `--max-memory=67108864` (1,024 pages = 64 MiB). The panic handler calls an undefined external symbol so any surviving panic fails linking.

## Measured sizes

Generated from `cycle-log.wasm` across all 20 sample records (`bun run docs:gen`):

<!-- gen:sizes:cycle-log -->
| Sample | Entries | FHIR JSON (B) | Raw DEFLATE (B) | DEFLATE QR L | Payload (B) | Card (B) | Ratio | QR (viewer) L / M |
|---|---:|---:|---:|---|---:|---:|---:|---|
| `power-tracker` | 2,840 | 1,233,452 | 34,732 | > Version 40 | 1,266 | 1,301 | 948.1× | Version 26-L / Version 30-M |
| `copper-iud` | 694 | 261,276 | 6,910 | > Version 40 | 319 | 354 | 738.1× | Version 13-L / Version 15-M |
| `pcos` | 494 | 175,751 | 5,876 | > Version 40 | 319 | 354 | 496.5× | Version 13-L / Version 15-M |
| `minimal` | 61 | 19,208 | 721 | Version 19-L | 32 | 67 | 286.7× | Version 6-L / Version 7-M |
| `perimenopause` | 1,434 | 536,516 | 14,651 | > Version 40 | 720 | 755 | 710.6× | Version 20-L / Version 23-M |
| `combined-pill` | 630 | 243,172 | 6,702 | > Version 40 | 258 | 293 | 829.9× | Version 12-L / Version 14-M |
| `near-empty` | 9 | 3,278 | 530 | Version 16-L | 15 | 50 | 65.6× | Version 5-L / Version 6-M |
| `own-vocabulary` | 2,225 | 893,982 | 26,204 | > Version 40 | 1,705 | 1,740 | 513.8× | Version 31-L / Version 35-M |
| `wellness-diary` | 2,416 | 822,467 | 24,437 | > Version 40 | 1,948 | 1,983 | 414.8× | Version 33-L / Version 38-M |
| `calendar-only` | 69 | 25,110 | 1,102 | Version 24-L | 51 | 86 | 292.0× | Version 6-L / Version 8-M |
| `smart-cup-hmb` | 818 | 302,634 | 7,896 | > Version 40 | 341 | 376 | 804.9× | Version 13-L / Version 16-M |
| `wearable` | 744 | 317,409 | 8,078 | > Version 40 | 699 | 734 | 432.4× | Version 19-L / Version 23-M |
| `post-ablation` | 615 | 249,658 | 6,834 | > Version 40 | 471 | 506 | 493.4× | Version 16-L / Version 18-M |
| `vitals-follow-up` | 1,045 | 535,801 | 14,071 | > Version 40 | 809 | 844 | 634.8× | Version 21-L / Version 24-M |
| `timestamped` | 1,285 | 605,097 | 21,192 | > Version 40 | 1,970 | 2,005 | 301.8× | Version 33-L / Version 38-M |
| `bp-twice-daily` | 1,323 | 824,372 | 21,040 | > Version 40 | 1,901 | 1,936 | 425.8× | Version 33-L / Version 38-M |
| `med-doses` | 1,213 | 544,099 | 15,212 | > Version 40 | 1,279 | 1,314 | 414.1× | Version 27-L / Version 30-M |
| `bbt-exclusions-and-fever` | 709 | 316,399 | 8,784 | > Version 40 | 619 | 654 | 483.8× | Version 18-L / Version 21-M |
| `text-tags` | 2,187 | 784,223 | 24,098 | > Version 40 | 1,423 | 1,458 | 537.9× | Version 28-L / Version 32-M |
| `offline-displays` | 1,037 | 493,607 | 12,951 | > Version 40 | 721 | 756 | 652.9× | Version 20-L / Version 23-M |
<!-- /gen -->

`power-tracker`, `copper-iud`, and `combined-pill` were looked at during model design; the remaining 17 sample records are held out, including `text-tags` (text-only `{ text }` concepts without synthetic app URIs) and `offline-displays` (standard SNOMED CT / RxNorm escape concepts with inline `display` and `text`).
