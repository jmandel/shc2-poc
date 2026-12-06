# `cgm-agp` — Lossless CGM History & Deterministic AGP Summary Codec

> Standing: Explanation · Codec overview

`cgm-agp` is a hash-addressed, canonical WebAssembly codec conforming to CODEC-ABI v0.2. It packs lossless Continuous Glucose Monitoring (CGM) reading histories into a single QR code and decodes them deterministically into an HL7 FHIR R4 CGM Implementation Guide `collection` `Bundle` — including seven deterministically computed CGM Summary / Ambulatory Glucose Profile (AGP) `Observation` resources at zero extra QR bytes.

`cgm-agp` also supports **summary-with-link** cards via an optional embedded SMART Health Link (`shlink`), returning `{ bundle, shlink }` card contents when a link is present and a bare `Bundle` when absent. Its `shc_info()` export reports ABI `0.2` and declares the HL7 CGM IG profile hint `http://hl7.org/fhir/uv/cgm/StructureDefinition/cgm-summary`.

- **Input model:** [`model.d.ts`](./model.d.ts)
- **Wire format (normative):** [`FORMAT.md`](./FORMAT.md)
- **FHIR R4 mapping (normative):** [`MAPPING.md`](./MAPPING.md)
- **Sample records:** [`examples/`](./examples/)
- **Checked test vectors:** [`vectors/`](./vectors/)

## Codec Identity

<!-- gen:codec-identity:cgm-agp -->
| Field | Value |
|---|---|
| Name | `cgm-agp` |
| Addressing | hash-addressed (`0x00 || sha256`) |
| Module | `codecs/cgm-agp/cgm-agp.wasm` |
| SHA-256 | `7e24a33c5b4ab376636421e9193d4d658df28b8f200bc7a59150e682f1e76e43` |
| Module size | `63,962` B (`28,854` B brotli) |
| Exports | `memory`, `shc_alloc`, `shc_decode`, `shc_encode`, `shc_info` |
| Declared max memory | `512` pages (`32` MiB) |
| Canonical | `true` |
| FHIR version / Bundle type | `4.0.1` / `collection` |
| ABI | `0.2` (codec version `1.1.0`) |
| Samples | `5` |
<!-- /gen -->

The Rust core (`cgm_agp_core`) is `#![no_std]` and `#![forbid(unsafe_code)]`, with zero floating-point instructions, zero host imports, and a link-time zero-panic guard.

## Scope & Design Notes

- **Exact reading round-trip:** Preserves every chronological timestamp (`minute` or `second` precision with fixed UTC offset) and exact integer interstitial glucose value (`20..600` mg/dL) for up to `16,384` readings.
- **Zero-byte AGP summary synthesis:** Computes Mean Glucose, 5-band Time in Ranges, Bergenstal GMI, Coefficient of Variation (using exact 128-bit integer square root), Days of Wear, and Sensor Active Percentage deterministically during decode and tags every derived summary `Observation` with `codec-derived`.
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
| `libre-14d` | 4,028 | 2,335,042 | 48,849 | > Version 40 | 1,849 | 1,884 | 1239.4× | Version 32-L / Version 37-M |
| `libre-7d-exact` | 2,025 | 1,180,115 | 26,826 | > Version 40 | 1,546 | 1,581 | 746.4× | Version 30-L / Version 34-M |
| `t1d-variable-14d` | 3,801 | 2,204,480 | 50,471 | > Version 40 | 1,539 | 1,574 | 1400.6× | Version 30-L / Version 34-M |
| `clinic-3d-compact` | 873 | 506,525 | 11,896 | > Version 40 | 474 | 509 | 995.1× | Version 16-L / Version 18-M |
| `clinic-3d-hybrid-shl` | 873 | 506,770 | 12,125 | > Version 40 | 593 | 628 | 807.0× | Version 18-L / Version 21-M |
<!-- /gen -->

## Build & Test

```bash
# Rebuild cgm-agp.wasm (requires rustup stable + wasm32-unknown-unknown target)
bash codecs/cgm-agp/rust/build.sh

# Run full audit, round-trip, summary math, embedded-link, canonicality, fuzz, and benchmark suite
bun test codecs/cgm-agp/cgm-agp.test.ts
```
