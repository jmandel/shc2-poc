# `fhir-generic`

> Standing: Explanation · Codec overview

`fhir-generic` v2 is the baseline, FHIR-version-agnostic (**R4 / R4B / R5 / R6**) codec for arbitrary FHIR `Bundle` resources and optional embedded SMART Health Links. It pairs pure-Rust **Brotli-11 (RFC 7932)** compression against a trained 112 KiB multi-version FHIR dictionary (`fhir112k.dict`) with automatic schema-agnostic **`ColFHIR-v2`** predictive columnar coding (for timeseries, multi-component observations, and `SampledData` waveforms) and a deep `resource:N` reference rewrite engine (`prepare.ts`).

Because `fhir-generic` accepts any valid FHIR `Bundle` across Flat Brotli, `ColFHIR-v2`, or raw uncompressed JSON, it is declared **non-canonical** (`canonical: false`) and acts as the universal fallback when no domain-specific canonical codec applies.

## Codec Identity

<!-- gen:codec-identity:fhir-generic -->
| Field | Value |
|---|---|
| Name | `fhir-generic` |
| Addressing | registered (id `1`) |
| Module | `codecs/fhir-generic/fhir-generic.wasm` |
| SHA-256 | `9052b3145dfa019c56f15940327dfb2c86db30b27eec7f7cd52ca3e0d73fc734` |
| Module size | `1,106,751` B (`518,498` B brotli) |
| Exports | `memory`, `shc_alloc`, `shc_decode`, `shc_encode`, `shc_info` |
| Declared max memory | `1,024` pages (`64` MiB) |
| Canonical | `false` |
| FHIR version / Bundle type | `any` / `any` |
| ABI | `0.2` (codec version `2.0.0`) |
| Preserve original IDs | `true` (baseline opt-out exception) |
| Samples | `6` |
<!-- /gen -->

## Scope & Design

- **Arbitrary FHIR Bundles across R4, R4B, R5, and R6:** Accepts any `Bundle.type` (`collection`, `document`, `transaction`, `searchset`, etc.) without restricting resource types or profiles.
- **Card contents:** Encodes and decodes the universal card-contents JSON envelope: a FHIR `Bundle` (`{ "bundle": ... }`), a link-only card (`{ "shlink": ... }`), or a summary with link (`{ "bundle": ..., "shlink": ... }`). Bare top-level `Bundle` objects are rejected with `MALFORMED`.
- **Three automatic wire modes for Bundles (`shc_encode` picks the strictly smallest):**
  - **Flat JSON + Brotli-11 + dictionary (`flags & 0x0C == 0x00`):** Compresses minified FHIR JSON against `fhir112k.dict` (112 KiB, trained on held-out R4/R5 FHIR packages with zero overlap against this repository's samples). Best for heterogeneous clinical summaries and small bundles.
  - **`ColFHIR-v2` predictive columnar + Brotli-11 + dictionary (`flags & 0x0C == 0x08`):** Schema-agnostic DAG subtree interning + columnar transposition + per-column predictive coding (`raw`, `d1`, `d2`, `damped-d2`, `stride-2`, `stride-3`) across scaled numbers, ISO-8601 timestamps, prefix+counter IDs, and `SampledData.data` waveforms. Pulls repetitive timeseries bundles (3-day & 5-day CGM, 30-day SMBP, 10s ECG `SampledData`, 14-day rich cycle logs) straight into the usable QR range (`<= V25-L` to `V33-L`) with 100% lossless round-trip.
  - **Uncompressed UTF-8 JSON (`flags & 0x0C == 0x04`):** Sets `raw_uncompressed` for tiny inputs or zero-dependency emitters.
- **Deep `resource:N` rewriting & generated-narrative stripping (`prepare.ts`):** Enabled by default (`preserveIds: false`) to replace verbose UUIDs, server base URLs, and top-level `resource.id` values with compact `resource:0`, `resource:1`, … internal references, with optional `stripGeneratedNarratives: true` removing `status: "generated"` and `"extensions"` narratives while preserving `"additional"` prose. Callers that must keep original server URLs or IDs intact can opt out via `preserveIds: true` (declared to hosts via `preserveOriginalIds: true` in `shc_info()`).
- **100% pure-Rust encode + decode WASM module:** `fhir-generic.wasm` exports `shc_encode`, `shc_decode`, and `shc_info` (`hasEncode: true`), embedding `fhir112k.dict` with zero host imports and zero C dependencies. Call `encodeCodec` / `runCodec` from [`src/host.ts`](../../src/host.ts) directly against `fhir-generic.wasm`, pairing with [`prepare.ts`](prepare.ts).

## Documentation & Files

- **Card-contents TypeScript contract & JSON Schema:** [`model.d.ts`](model.d.ts) · [`model.schema.json`](model.schema.json)
- **Normative wire format:** [`FORMAT.md`](FORMAT.md)
- **Normative FHIR mapping & `prepareBundle` rules:** [`MAPPING.md`](MAPPING.md)
- **Checked test vectors:** [`vectors/`](vectors/)
- **Sample inputs:** [`examples/`](examples/)
- **Reference rewriter & WASM host:** [`prepare.ts`](prepare.ts), [`src/host.ts`](../../src/host.ts) (`encodeCodec` / `runCodec`)
- **Pure-Rust encoder/decoder source:** [`rust/core/src/lib.rs`](rust/core/src/lib.rs), [`rust/core/src/colfhir.rs`](rust/core/src/colfhir.rs), [`rust/wasm/src/lib.rs`](rust/wasm/src/lib.rs)

## Measured Sample Sizes

<!-- gen:sizes:fhir-generic -->
| Sample | Orig JSON (B) | Prepared JSON (B) | Payload (`resource:N`, B) | Payload (`preserveIds`, B) | Raw DEFLATE (B) | Card (B) | QR (viewer) L / M | Entries |
|---|---:|---:|---:|---:|---:|---:|---|---:|
| `childhood-immunizations-2020` | 19,911 | 15,425 | 827 | 1,030 | 1,512 | 830 | Version 21-L / Version 24-M | 43 |
| `immunization-4doses` | 2,508 | 1,781 | 315 | 423 | 657 | 318 | Version 12-L / Version 14-M | 5 |
| `lab-bmp-cbc` | 6,016 | 5,037 | 393 | 472 | 886 | 396 | Version 14-L / Version 16-M | 9 |
| `r5-medication-summary` | 2,445 | 1,895 | 258 | 357 | 783 | 261 | Version 11-L / Version 13-M | 5 |
| `ips-with-urls` | 4,210 | 3,481 | 570 | 672 | 1,217 | 573 | Version 17-L / Version 19-M | 6 |
| `shlink-only` | 206 | 206 | 130 | 130 | 181 | 133 | Version 8-L / Version 9-M | 0 |
<!-- /gen -->

## Build & Test

```bash
# 1. (Optional) Retrain the 112 KiB multi-version FHIR dictionary
SHC2_FHIR_PACKAGES_DIR="$HOME/.fhir/packages" bun tools/train-fhir-dict.ts

# 2. Build pure-Rust fhir-generic.wasm (keeps target/ out of repo via CARGO_TARGET_DIR)
CARGO_TARGET_DIR=/tmp/shc2-cargo-target bash codecs/fhir-generic/rust/build.sh

# 3. Run ABI audit, shc_info, prepareBundle, sample round-trips, ColFHIR-v2, and fuzz suite
bun test codecs/fhir-generic/fhir-generic.test.ts
```
