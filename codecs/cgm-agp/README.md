# `cgm-agp` — Lossless CGM History & Deterministic AGP Summary Codec

> Standing: Explanation · Codec overview

`cgm-agp` is a hash-addressed, canonical WebAssembly codec conforming to CODEC-ABI v0.2. It packs lossless Continuous Glucose Monitoring (CGM) reading histories into a single QR code and decodes them deterministically into an **HL7 FHIR R4 CGM Implementation Guide 1.0.0** (`hl7.fhir.uv.cgm#1.0.0`) `collection` `Bundle` — including seven deterministically computed CGM Summary / Ambulatory Glucose Profile (AGP) `Observation` resources at zero extra QR bytes.

`cgm-agp` also supports **summary-with-link** cards via an optional embedded SMART Health Link (`shlink`), returning `{ bundle, shlink }` card contents when a link is present and a bare `Bundle` when absent. Its `shc_info()` export reports ABI `0.2` and declares the closed Bundle profile `https://lab.smarthealth.cards/StructureDefinition/shc2-cgm-agp-bundle` alongside `http://hl7.org/fhir/uv/cgm/StructureDefinition/cgm-summary`.

- **Input model:** [`model.d.ts`](./model.d.ts) ([JSON Schema](./model.schema.json))
- **Wire format (normative):** [`FORMAT.md`](./FORMAT.md)
- **FHIR R4 mapping (normative):** [`MAPPING.md`](./MAPPING.md)
- **Closed FHIR R4 profiles (FSH/SUSHI):** [`profiles/`](./profiles/)
- **Sample records:** [`examples/`](./examples/)
- **Checked test vectors:** [`vectors/`](./vectors/)

## Codec Identity

<!-- gen:codec-identity:cgm-agp -->
| Field | Value |
|---|---|
| Name | `cgm-agp` |
| Addressing | hash-addressed (`0x00 || sha256`) |
| Module | `codecs/cgm-agp/cgm-agp.wasm` |
| SHA-256 | `186b18a2782607a4f8c7d66bf36498508f7eb01287a55acb26adf3fb13568763` |
| Module size | `77,689` B (`32,752` B brotli) |
| Exports | `memory`, `shc_alloc`, `shc_decode`, `shc_encode`, `shc_info` |
| Declared max memory | `512` pages (`32` MiB) |
| Canonical | `true` |
| FHIR version / Bundle type | `4.0.1` / `collection` |
| ABI | `0.2` (codec version `1.1.0`) |
| Samples | `5` |
<!-- /gen -->

The Rust core (`cgm_agp_core`) is `#![no_std]` and `#![forbid(unsafe_code)]`, with zero floating-point instructions, zero host imports, and a link-time zero-panic guard.

## Scope & Design Notes

- **Exact reading round-trip:** Preserves every chronological timestamp (`minute` or `second` precision with fixed UTC offset, always decoded as valid FHIR R4 `dateTime` with explicit `:SS` seconds) and exact integer interstitial glucose value (`20..600` mg/dL) for up to `16,384` readings.
- **Zero-byte AGP summary synthesis:** Computes Mean Glucose (`LOINC#97507-8`), 5-band Time in Ranges (`LOINC#106793-3`), Bergenstal GMI (`LOINC#97506-0`), Coefficient of Variation (`LOINC#104638-2`, using exact 128-bit integer square root), Days of Wear (`LOINC#104636-6`), and Sensor Active Percentage (`LOINC#104637-4`) deterministically during decode and tags every derived summary `Observation` with `codec-derived`.
- **Closed FHIR R4 profiles & Hybrid strict projection:** [`profiles/`](./profiles/) defines 17 strictly closed derivative StructureDefinitions on top of `hl7.fhir.uv.cgm#1.0.0`, paired with Hybrid strict opt-in in [`from-bundle.ts`](./from-bundle.ts).
- **Shared clinical string pool & embedded link:** Free-text metadata and embedded link text (`url`, custom `flag`, `label`) are compressed through `shc2-codec-kit::strpool` (`Deflate8k`), while the 32-byte random decryption key stays outside the pool in the structured header.
- **Predictive range coding:** Evaluates both 1st-order and damped 2nd-order glucose predictors with a 5-context activity-adaptive binary range coder; regular-interval timestamps are elided completely with a single header flag.

## Showcase Samples & Measurements

All showcase records in [`examples/`](./examples/) use fictional patient identities (source script: [`scripts/fetch-cgm.ts`](./scripts/fetch-cgm.ts)):

- `libre-14d`: 14-day FreeStyle Libre trace at minute precision.
- `libre-7d-exact`: 7-day FreeStyle Libre trace preserving exact 1-second timestamps.
- `t1d-variable-14d`: 14-day Type 1 Diabetes trace exercising all five Time-in-Range bands, sensor gaps, and high glycemic variability.
- `clinic-3d-compact`: 3-day FreeStyle Libre trace sized for a compact QR symbol.
- `clinic-3d-hybrid-shl`: 3-day FreeStyle Libre trace carrying an embedded SMART Health Link (summary-with-link card) pointing to a fuller remote record.

<!-- gen:sizes:cgm-agp -->
| Sample | Entries | FHIR JSON (B) | Raw DEFLATE (B) | DEFLATE QR L | Payload (B) | Card (B) | Ratio | QR (viewer) L / M |
|---|---:|---:|---:|---|---:|---:|---:|---|
| `libre-14d` | 4,028 | 2,753,532 | 49,628 | > Version 40 | 1,873 | 1,908 | 1443.2× | Version 33-L / Version 37-M |
| `libre-7d-exact` | 2,025 | 1,384,203 | 27,290 | > Version 40 | 1,569 | 1,604 | 863.0× | Version 30-L / Version 34-M |
| `t1d-variable-14d` | 3,801 | 2,599,365 | 50,952 | > Version 40 | 1,565 | 1,600 | 1624.6× | Version 30-L / Version 34-M |
| `clinic-3d-compact` | 873 | 596,895 | 12,027 | > Version 40 | 498 | 533 | 1119.9× | Version 16-L / Version 19-M |
| `clinic-3d-hybrid-shl` | 873 | 597,140 | 12,250 | > Version 40 | 614 | 649 | 920.1× | Version 18-L / Version 21-M |
<!-- /gen -->

## Build & Test

```bash
# Rebuild cgm-agp.wasm (requires rustup stable + wasm32-unknown-unknown target)
bash codecs/cgm-agp/rust/build.sh

# Run full audit, round-trip, summary math, embedded-link, canonicality, fuzz, profile, and benchmark suites
bun test codecs/cgm-agp/
```
