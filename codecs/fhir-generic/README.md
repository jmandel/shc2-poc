# `fhir-generic`

> Standing: Explanation · Codec overview

`fhir-generic` v3 is the universal, FHIR-version-agnostic (**R4 / R4B / R5 / R6**) Tier-1 baseline codec for arbitrary FHIR `Bundle` resources and optional embedded SMART Health Links. It is a thin pure-Rust WASM wrapper over [`crates/shc2-fhir-engine/`](../../crates/shc2-fhir-engine/) with strictly **Tier-1 Pure-Spec** assets (official HL7 R4/R5 Core Schema `FSHM` v1, HL7 Terminology THO 7.5.0 `TPK2` v2, and pure-spec `SpecDict-2M` — zero IG scraping, zero example-trained dictionaries), combining schema-typed columnar coding (`Hybrid-B` templates + nested `minLen >= 8` BackboneElement columnarization), `Act6F-Rng` adaptive signal coding, and deterministic smallest-candidate selection across **Brotli-11 (RFC 7932)** and **`LZMA1(lc=0, lp=0, pb=0)`** with `SpecDict-2M`.

Because `fhir-generic` accepts any valid FHIR `Bundle` across Schemaless Raw, Flat Brotli, or Schema-typed R4/R5 modes, it is declared **non-canonical** (`canonical: false`) and acts as the universal fallback when no domain-specific Pocket Card applies.

## Codec Identity

<!-- gen:codec-identity:fhir-generic -->
| Field | Value |
|---|---|
| Name | `fhir-generic` |
| Addressing | registered (id `2`) |
| Module | `codecs/fhir-generic/fhir-generic.wasm` |
| SHA-256 | `61c602146bd721e3101d8922d3c10d5293d590dde09c35e2e31926512888069e` |
| Module size | `2,296,993` B (`1,691,114` B brotli) |
| Exports | `memory`, `shc_alloc`, `shc_decode`, `shc_encode`, `shc_info` |
| Declared max memory | unbounded (host-policy bounded) |
| Canonical | `false` |
| FHIR version / Bundle type | `any` / `any` |
| ABI | `0.2` (codec version `3.0.0`) |
| Preserve original IDs | `true` (baseline opt-out exception) |
| Samples | `6` |
<!-- /gen -->

## Scope & Design

- **Arbitrary FHIR Bundles across R4, R4B, R5, and R6:** Accepts any `Bundle.type` (`collection`, `document`, `transaction`, `searchset`, etc.) without restricting resource types or profiles; unknown or custom fields round-trip losslessly via the schema escape hatch.
- **Strictly Tier-1 Pure-Spec (Zero Overfit):** Embeds only official HL7 FHIR R4 + R5 delta schema (`fhir-schema.bin.br`), HL7 THO 7.5.0 (`tho-7.5.0.tpk.br`, 62,508 concepts / 1,254 CodeSystems), and `SpecDict-2M` (`spec-dict-2m.br`). Zero IG-scraped URIs and zero example-trained dictionaries.
- **Card contents:** Encodes and decodes the universal card-contents JSON envelope: a FHIR `Bundle` (`{ "bundle": ... }`), a link-only card (`{ "shlink": ... }`), or a summary with link (`{ "bundle": ..., "shlink": ... }`). Bare top-level `Bundle` objects are rejected with `MALFORMED`.
- **Deterministic `encode_best()` auto-selection (`shc_encode` picks the strictly smallest):**
  - **Schema-typed R4/R5 Core + `Hybrid-B` Templates + Nested Backbone (`minLen >= 8`) + `Act6F-Rng`:** Evaluates `{has_templates ∈ {0,1}, has_nested_col ∈ {0,1}, has_act6f ∈ {0,1}} × {Brotli-11 + SpecDict-2M, LZMA1(lc=0) + SpecDict-2M}` with L2 binary UUIDs, L3 `Reference.display` back-refs, L4 `CodeableConcept.text` matching, L5 typed primitive extensions, and `TPK2` THO display hydration.
  - **Flat JSON + Brotli-11 + `SpecDict-2M` (`flags == 0x04`):** Fallback for non-standard or tiny bundles.
  - **Uncompressed UTF-8 JSON (`flags == 0x00`):** Fallback for tiny inputs or zero-dependency emitters.
- **Deep `resource:N` rewriting & generated-narrative stripping (`prepare.ts`):** Enabled by default (`preserveIds: false`) to replace verbose UUIDs, server base URLs, and top-level `resource.id` values with compact `resource:0`, `resource:1`, … internal references, with optional `stripGeneratedNarratives: true`. Callers that must keep original server URLs or IDs intact can opt out via `preserveIds: true` (`preserveOriginalIds: true` in `shc_info()`).
- **100% pure-Rust encode + decode WASM module:** `fhir-generic.wasm` exports `shc_encode`, `shc_decode`, and `shc_info` (`hasEncode: true`) with zero host imports, zero SIMD, and zero `auditWasm` violations.

## Documentation & Files

- **Core engine library:** [`crates/shc2-fhir-engine/`](../../crates/shc2-fhir-engine/) (`no_std` + `alloc`, `#![forbid(unsafe_code)]`)
- **Card-contents TypeScript contract & JSON Schema:** [`model.d.ts`](model.d.ts) · [`model.schema.json`](model.schema.json)
- **Normative wire format:** [`FORMAT.md`](FORMAT.md)
- **Normative FHIR mapping & `prepareBundle` rules:** [`MAPPING.md`](MAPPING.md)
- **Checked test vectors:** [`vectors/`](vectors/)
- **Sample inputs:** [`examples/`](examples/)
- **Reference rewriter & WASM host:** [`prepare.ts`](prepare.ts), [`src/host.ts`](../../src/host.ts) (`encodeCodec` / `runCodec`)
- **Pure-Rust WASM wrapper source:** [`rust/core/src/lib.rs`](rust/core/src/lib.rs), [`rust/wasm/src/lib.rs`](rust/wasm/src/lib.rs)

## Measured Sample Sizes

<!-- gen:sizes:fhir-generic -->
| Sample | Orig JSON (B) | Prepared JSON (B) | Payload (`resource:N`, B) | Payload (`preserveIds`, B) | Raw DEFLATE (B) | Card (B) | QR (viewer) L / M | Entries |
|---|---:|---:|---:|---:|---:|---:|---|---:|
| `childhood-immunizations-2020` | 19,911 | 15,425 | 568 | 837 | 1,512 | 571 | Version 17-L / Version 19-M | 43 |
| `immunization-4doses` | 2,508 | 1,781 | 234 | 401 | 657 | 237 | Version 11-L / Version 12-M | 5 |
| `lab-bmp-cbc` | 6,016 | 5,037 | 283 | 380 | 886 | 286 | Version 12-L / Version 13-M | 9 |
| `r5-medication-summary` | 2,445 | 1,895 | 259 | 363 | 783 | 262 | Version 11-L / Version 13-M | 5 |
| `ips-with-urls` | 4,210 | 3,481 | 390 | 530 | 1,217 | 393 | Version 14-L / Version 16-M | 6 |
| `shlink-only` | 206 | 206 | 130 | 130 | 181 | 133 | Version 8-L / Version 9-M | 0 |
<!-- /gen -->

## Build & Test

```bash
# 1. Build pure-Rust fhir-generic.wasm (keeps target/ out of repo via CARGO_TARGET_DIR)
CARGO_TARGET_DIR=/tmp/shc2-cargo-target bash codecs/fhir-generic/rust/build.sh

# 2. Run Rust engine & wrapper unit tests
CARGO_TARGET_DIR=/tmp/shc2-cargo-target cargo test --manifest-path crates/shc2-fhir-engine/Cargo.toml
CARGO_TARGET_DIR=/tmp/shc2-cargo-target cargo test --manifest-path codecs/fhir-generic/rust/core/Cargo.toml

# 3. Run ABI audit, shc_info, prepareBundle, sample round-trips, v3 LZMA1/Act6F/R5, and 250+ fuzz suite
bun test codecs/fhir-generic/fhir-generic.test.ts
```
