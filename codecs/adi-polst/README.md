# `adi-polst` — Advance Directives, Healthcare Proxy & Portable Medical Orders (ADI / POLST) Codec

> Standing: Explanation · Codec overview

`adi-polst` (v3) is a hash-addressed, composable 3-Hook Pocket Card WebAssembly codec built on `shc2-fhir-engine` conforming to CODEC-ABI v0.2. It supports a **dual-mode contract** for `{ "bundle"?: Bundle, "shlink"?: ShlInput }`:

- **Closed-Profile Mode** (`Bundle.meta.profile` declares `https://lab.smarthealth.cards/StructureDefinition/shc2-adi-polst-bundle`): Enforces strict closed-profile validation aligned with HL7 PACIO ADI 2.0 (`hl7.fhir.us.pacio-adi#2.0.0-ballot`) and National POLST (`LOINC 100821-8`), rejecting invalid statuses, unauthorized extensions, contained resources, dangling references, or missing `Consent.policyRule` (`ppc-1`), while stripping profile invariants and projecting contiguous standard POLST `ServiceRequest` orders into a single canonical flat-tuple table.
- **Open-World Lossless Mode** (`Bundle.meta.profile` does not declare `shc2-adi-polst-bundle`): Runs 100% zero-coercion lossless FHIR encoding/decoding for real upstream PACIO ADI 2.0 PACP/PMO bundles — preserving `adi-document-revoke-status`, `adi-enclosedPrecondition-extension`, custom narratives, and arbitrary resources bit-for-bit while still leveraging the PACIO ADI Tier-3 `TPK2` Domain Pack.

- **Input & output contract:** [`model.d.ts`](./model.d.ts) ([`model.schema.json`](./model.schema.json))
- **Closed FHIR R4 profiles:** [`profiles/`](./profiles/) (`Shc2AdiPolstBundle` and 14 closed resource/datatype StructureDefinitions)
- **Wire format (normative):** [`FORMAT.md`](./FORMAT.md)
- **FHIR R4 mapping (normative):** [`MAPPING.md`](./MAPPING.md)
- **Sample records:** [`examples/`](./examples/)
- **Checked test vectors:** [`vectors/`](./vectors/)

## Codec Identity

<!-- gen:codec-identity:adi-polst -->
| Field | Value |
|---|---|
| Name | `adi-polst` |
| Addressing | hash-addressed (`0x00 || sha256`) |
| Module | `codecs/adi-polst/adi-polst.wasm` |
| SHA-256 | `a06975d28a33e2395b8e606796206d40d173ab8f4d5e503a09956486ca2c9658` |
| Module size | `2,370,714` B (`1,717,583` B brotli) |
| Exports | `memory`, `shc_alloc`, `shc_decode`, `shc_encode`, `shc_info` |
| Declared max memory | `1,024` pages (`64` MiB) |
| Canonical | `false` |
| FHIR version / Bundle type | `4.0.1` / `document` |
| ABI | `0.2` (codec version `3.0.0`) |
| Preserve original IDs | `true` (baseline opt-out exception) |
| Samples | `5` |
<!-- /gen -->

The Rust core (`adi_polst_core`) is `#![no_std]` + `alloc` and `#![forbid(unsafe_code)]`, with zero host imports, zero SIMD, and bounded 64 MiB linear memory.

## Scope & Design Notes

- **Zero custom binary formats (v3 3-Hook Architecture):** Replaces monolithic bitpacking with a thin wrapper over `shc2-fhir-engine`:
  - **Hook 1 (`AdiInvariantHook`):** Exact-match FHIR-to-FHIR `strip()`/`hydrate()` for profile-fixed statuses, profiles, deterministic `Composition.section` & XHTML narratives, plus Canonical Flat-Tuple Projection collapsing contiguous standard POLST `ServiceRequest` entries into one `orderDetail[]` table (with 100% open-world fallback for custom orders/extensions).
  - **Hook 2 (`AdiTermHook`):** ~1.3 KiB Br11 Tier-3 PACIO ADI / POLST `TPK2` Domain Pack (59 concepts at 1-byte ordinals `0..58`) + `adi-*` extension URIs stacked ahead of Tier-1 HL7 Core + THO 7.5.0.
- **Entropy & Schema Engine:** Runs `shc2-fhir-engine` `encode_best()` across FHIR R4/R5 schema streams, `Hybrid-B` templates, `minLen >= 8` nested columnarization, and `Brotli-11` / `LZMA1(lc=0) + SpecDict-2M`.
- **Optional embedded link to wet-signed PDF:** Supports an optional embedded SMART Health Link (`shlink`) via `shc2-codec-kit::shlink` so first responders can read critical DNR/DNI and proxy phone numbers offline while hospitals can fetch the full signed scan online.

## Showcase Samples & Measurements

Five sample records live in [`examples/`](./examples/):

- `pacio-adi-pmo-hybrid-shl`: PACIO ADI 2.0 Portable Medical Orders (Betsy Smith-Johnson) with `adi-document-revoke-status` and an embedded SMART Health Link to the full PMO and wet-signed PDF.
- `dnr-comfort-polst`: Combined hospice/comfort-focused DNR/DNI POLST with primary and alternate healthcare proxies, care preferences, religious note, personal values, clinician NPI + witnesses, and an embedded SMART Health Link to the wet-signed PDF.
- `selective-treatment-polst`: Selective-treatment DNR POLST permitting IV fluids, full antibiotics, and hospital transfer while prohibiting ICU intubation.
- `full-code-advance-directive`: Healthy adult advance directive specifying full treatment, primary and alternate proxies, organ donation, notarized witness attestation (`v3-DocumentCompletion#LA`), and personal care values.
- `minimal-proxy-only`: Minimal healthcare proxy card carrying patient identity and a single primary healthcare agent with phone number.

<!-- gen:sizes:adi-polst -->
| Sample | Entries | FHIR JSON (B) | Raw DEFLATE (B) | DEFLATE QR L | Payload (B) | Card (B) | Ratio | QR (viewer) L / M |
|---|---:|---:|---:|---|---:|---:|---:|---|
| `pacio-adi-pmo-hybrid-shl` | 7 | 5,730 | 1,568 | Version 29-L | 424 | 459 | 12.5× | Version 15-L / Version 17-M |
| `dnr-comfort-polst` | 19 | 18,098 | 3,178 | > Version 40 | 687 | 722 | 25.1× | Version 19-L / Version 22-M |
| `selective-treatment-polst` | 13 | 11,136 | 2,283 | Version 36-L | 400 | 435 | 25.6× | Version 15-L / Version 17-M |
| `full-code-advance-directive` | 17 | 15,209 | 2,722 | Version 39-L | 465 | 500 | 30.4× | Version 16-L / Version 18-M |
| `minimal-proxy-only` | 4 | 3,444 | 1,006 | Version 23-L | 151 | 186 | 18.5× | Version 9-L / Version 11-M |
<!-- /gen -->

## Build & Test

```bash
# Regenerate Tier-3 PACIO ADI TPK2 domain pack (optional; checked into rust/core/assets/)
bun codecs/adi-polst/rust/gen-domain-pack.ts

# Rebuild adi-polst.wasm (requires rustup stable + wasm32-unknown-unknown target)
CARGO_TARGET_DIR=/tmp/shc2-cargo-target bash codecs/adi-polst/rust/build.sh

# Run Rust core unit tests
CARGO_TARGET_DIR=/tmp/shc2-cargo-target cargo test --manifest-path codecs/adi-polst/rust/Cargo.toml -p adi_polst_core

# Run full audit, round-trip, closed-profile, open-world, viewer, and fuzz test suite
bun test codecs/adi-polst/

# Run HL7 FHIR Validator >= 7.0 gate
FHIR_VALIDATOR_JAR=/path/to/validator_cli.jar bun tools/check-profiles.ts adi-polst
```
