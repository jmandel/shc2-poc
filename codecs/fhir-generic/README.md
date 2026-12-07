# `fhir-generic`

> Standing: Explanation · Codec overview

`fhir-generic` is the baseline, FHIR-version-agnostic (**R4 / R4B / R5 / R6**) codec for arbitrary FHIR `Bundle` resources and optional embedded SMART Health Links. It pairs **Zstandard (RFC 8878)** compression against a trained 112 KiB multi-version FHIR dictionary (`fhir112k.dict`) with a deep `resource:N` reference rewrite engine (`prepare.ts`).

Because `fhir-generic` accepts any valid FHIR `Bundle` (and any valid Zstd level or raw uncompressed JSON), it is declared **non-canonical** (`canonical: false`) and acts as the universal fallback when no domain-specific canonical codec applies.

## Codec Identity

<!-- gen:codec-identity:fhir-generic -->
| Field | Value |
|---|---|
| Name | `fhir-generic` |
| Addressing | registered (id `1`) |
| Module | `codecs/fhir-generic/fhir-generic.wasm` |
| SHA-256 | `960c3fa2bb55bc3aed5c823a82d8c5dc2608bf87fe6769b1a90a709535cb321c` |
| Module size | `303,888` B (`97,878` B brotli) |
| Exports | `memory`, `shc_alloc`, `shc_decode`, `shc_encode`, `shc_info` |
| Declared max memory | `512` pages (`32` MiB) |
| Canonical | `false` |
| FHIR version / Bundle type | `any` / `any` |
| ABI | `0.2` (codec version `1.0.0`) |
| Preserve original IDs | `true` (baseline opt-out exception) |
| Samples | `6` |
<!-- /gen -->

## Scope & Design

- **Arbitrary FHIR Bundles across R4, R4B, R5, and R6:** Accepts any `Bundle.type` (`collection`, `document`, `transaction`, `searchset`, etc.) without restricting resource types or profiles.
- **Card contents:** Encodes and decodes the universal card-contents JSON envelope: a FHIR `Bundle` (`{ "bundle": ... }`), a link-only card (`{ "shlink": ... }`), or a summary with link (`{ "bundle": ..., "shlink": ... }`). Bare top-level `Bundle` objects are rejected with `MALFORMED`.
- **Two wire modes for Bundles:**
  - **Zstd + dictionary (default):** Uses `fhir112k.dict` (112 KiB, trained on held-out R4/R5 FHIR packages with zero overlap against this repository's samples) and minimal Zstd framing (`dictIDFlag=0`, `checksumFlag=0`, `contentSizeFlag=0`).
  - **Uncompressed UTF-8 JSON (`compress: "none"`):** Sets the `raw_uncompressed` flag so browsers and constrained issuers can encode cards with zero compression dependencies.
- **Deep `resource:N` rewriting (`prepare.ts`):** Enabled by default (`preserveIds: false`) to replace verbose UUIDs, server base URLs, and top-level `resource.id` values with compact `resource:0`, `resource:1`, … internal references. Callers that must keep original server URLs or IDs intact can opt out via `preserveIds: true` (declared to hosts via `preserveOriginalIds: true` in `shc_info()`).
- **Self-contained encode + decode WASM module:** `fhir-generic.wasm` exports `shc_encode`, `shc_decode`, and `shc_info` (`hasEncode: true`), reusing the embedded 112 KiB `fhir112k.dict` for both live Zstd-19 encoding and decoding with zero host imports. Call `encodeCodec` / `runCodec` from [`src/host.ts`](../../src/host.ts) directly against `fhir-generic.wasm`, pairing with [`prepare.ts`](prepare.ts) for optional `resource:N` rewriting.

## Documentation & Files

- **Card-contents TypeScript contract & JSON Schema:** [`model.d.ts`](model.d.ts) · [`model.schema.json`](model.schema.json)
- **Normative wire format:** [`FORMAT.md`](FORMAT.md)
- **Normative FHIR mapping & `prepareBundle` rules:** [`MAPPING.md`](MAPPING.md)
- **Checked test vectors:** [`vectors/`](vectors/)
- **Sample inputs:** [`examples/`](examples/)
- **Reference rewriter & WASM host:** [`prepare.ts`](prepare.ts), [`src/host.ts`](../../src/host.ts) (`encodeCodec` / `runCodec`)
- **Rust encoder/decoder source:** [`rust/core/src/lib.rs`](rust/core/src/lib.rs), [`rust/wasm/src/lib.rs`](rust/wasm/src/lib.rs)

## Measured Sample Sizes

<!-- gen:sizes:fhir-generic -->
| Sample | Orig JSON (B) | Prepared JSON (B) | Payload (`resource:N`, B) | Payload (`preserveIds`, B) | Raw DEFLATE (B) | Card (B) | QR (viewer) L / M | Entries |
|---|---:|---:|---:|---:|---:|---:|---|---:|
| `childhood-immunizations-2020` | 19,911 | 15,425 | 931 | 1,110 | 1,512 | 934 | Version 22-L / Version 25-M | 43 |
| `immunization-4doses` | 2,508 | 1,781 | 293 | 403 | 657 | 296 | Version 12-L / Version 14-M | 5 |
| `lab-bmp-cbc` | 6,016 | 5,037 | 407 | 499 | 886 | 410 | Version 14-L / Version 17-M | 9 |
| `r5-medication-summary` | 2,445 | 1,895 | 238 | 330 | 783 | 241 | Version 11-L / Version 12-M | 5 |
| `ips-with-urls` | 4,210 | 3,481 | 545 | 652 | 1,217 | 548 | Version 17-L / Version 19-M | 6 |
| `shlink-only` | 206 | 206 | 130 | 130 | 181 | 133 | Version 8-L / Version 9-M | 0 |
<!-- /gen -->

## Build & Test

```bash
# 1. (Optional) Retrain the 112 KiB multi-version FHIR Zstd dictionary
SHC2_FHIR_PACKAGES_DIR="$HOME/.fhir/packages" bun tools/train-fhir-dict.ts

# 2. Build fhir-generic.wasm (keeps target/ out of repo via CARGO_TARGET_DIR)
CARGO_TARGET_DIR=/tmp/shc2-fhir-generic-target bash codecs/fhir-generic/rust/build.sh
rm -rf /tmp/shc2-fhir-generic-target

# 3. Run ABI audit, shc_info, prepareBundle, sample round-trips, and fuzz suite
bun test codecs/fhir-generic/fhir-generic.test.ts
```
