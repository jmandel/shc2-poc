# `growth-chart` — Pediatric Growth Curves & Child Health Passport Codec

> Standing: Explanation · Codec overview

`growth-chart` is a hash-addressed, canonical WebAssembly codec conforming to CODEC-ABI v0.2. It packs a complete longitudinal pediatric anthropometric curve (`1..=128` well-child and specialty visits from birth through age 21) into a compact QR code and decodes it deterministically into a FHIR R4 `collection` `Bundle` aligned with US Core Pediatric Vital Signs (Body Height / Recumbent Length, Body Weight, Head Occipital-Frontal Circumference, and pure-integer `codec-derived` BMI-for-Age from 24 months onward), plus optional Gestational Age at Birth, Mid-Parental Target Height, and Greulich-Pyle radiographic Bone Age.

`growth-chart` also supports **summary-with-link** cards via an optional embedded SMART Health Link (`shlink`), returning `{ bundle, shlink }` card contents when a link is present and a bare `Bundle` when absent. Its `shc_info()` export reports ABI `0.2` and declares US Core Pediatric Vital Signs profile hints.

- **Input model:** [`model.d.ts`](./model.d.ts)
- **Wire format (normative):** [`FORMAT.md`](./FORMAT.md)
- **FHIR R4 mapping (normative):** [`MAPPING.md`](./MAPPING.md)
- **Sample records:** [`examples/`](./examples/)
- **Checked test vectors:** [`vectors/`](./vectors/)

## Codec Identity

<!-- gen:codec-identity:growth-chart -->
| Field | Value |
|---|---|
| Name | `growth-chart` |
| Addressing | hash-addressed (`0x00 || sha256`) |
| Module | `codecs/growth-chart/growth-chart.wasm` |
| SHA-256 | `0f382060cb007c805a5a59c14232f3a9e8b4b527205e6446e83fad5e4e4ed9ba` |
| Module size | `64,439` B (`27,306` B brotli) |
| Exports | `memory`, `shc_alloc`, `shc_decode`, `shc_encode`, `shc_info` |
| Declared max memory | `256` pages (`16` MiB) |
| Canonical | `true` |
| FHIR version / Bundle type | `4.0.1` / `collection` |
| ABI | `0.2` (codec version `0.1.0`) |
| Samples | `4` |
<!-- /gen -->

The Rust core (`growth_chart_core`) is `#![no_std]` and `#![forbid(unsafe_code)]`, with zero floating-point instructions, zero host imports, and a link-time zero-panic guard.

## Scope & Design Notes

- **Clinical anthropometric precision:** Encodes height/recumbent length (`200..=2300` mm, `0.1 cm` resolution), body weight (`30..=25000` decagrams, `0.01 kg` / `10 g` resolution), head occipital-frontal circumference (`200..=700` mm, `0.1 cm` resolution), and Greulich-Pyle radiographic bone age (`0..=240` months) across up to `128` chronological visits (`0..=7670` days from `patient.birthDate`).
- **Preterm & genetic growth context:** Captures `patient.sex` (required for WHO/CDC sex-specific curves), optional `gestationalAgeWeeks` (`22..=44`) + `gestationalAgeDays` (`0..=6`) for preterm corrected-age curves, and optional `midParentalHeightMm` (`1200..=2100` mm) for endocrinology workups.
- **Zero-byte derived BMI (`>= 24` months):** Whenever a visit at age `>= 730` days records both `heightMm` and `weightDecagrams`, `shc_decode` deterministically synthesizes a BMI `Observation` (`LOINC#39156-5`, `kg/m2` to 1 decimal place) using pure 64-bit integer math, links it via `derivedFrom`, and tags it `codec-derived`.
- **Longitudinal delta + zigzag coding & shared clinical string pool:** Age-in-days deltas use ULEB128; consecutive height, weight, head-circumference, and bone-age deltas use zigzag-encoded ULEB128 (handling neonatal weight loss and 24-month recumbent-to-standing drops cleanly). Free-text names, clinic metadata, visit notes, and embedded link text are compressed through `shc2-codec-kit::strpool` (`Deflate8k`), while the 32-byte link decryption key remains outside the pool.

## Showcase Samples & Measurements

All showcase records in [`examples/`](./examples/) use fictional patient identities:

- `full-childhood-0-to-18y`: 30 well-child visits from birth through age 18 (full length/height, weight, head circumference 0–3 years, and 19 derived BMI observations tracking the ~60th percentile).
- `preterm-catchup-0-to-3y`: Preterm infant born at 31w4d gestation (`221` days) with 14 infant/toddler catch-up visits, clinical notes, and an embedded SMART Health Link to a NICU discharge summary.
- `short-stature-endocrine-workup`: 10 visits from ages 2 to 11 showing height velocity deceleration, delayed radiographic bone age (`LOINC#85151-9`), mid-parental target height, and endocrinology follow-up notes.
- `minimal-newborn-6m`: Minimal 4-visit newborn-to-6-month curve with no optional provider or link metadata.

<!-- gen:sizes:growth-chart -->
| Sample | Entries | FHIR JSON (B) | Raw DEFLATE (B) | DEFLATE QR L | Payload (B) | Card (B) | Ratio | QR (viewer) L / M |
|---|---:|---:|---:|---|---:|---:|---:|---|
| `full-childhood-0-to-18y` | 98 | 58,721 | 2,385 | Version 37-L | 214 | 249 | 235.8× | Version 11-L / Version 13-M |
| `preterm-catchup-0-to-3y` | 48 | 27,398 | 1,801 | Version 32-L | 361 | 396 | 69.2× | Version 14-L / Version 16-M |
| `short-stature-endocrine-workup` | 39 | 23,152 | 1,608 | Version 30-L | 269 | 304 | 76.2× | Version 12-L / Version 14-M |
| `minimal-newborn-6m` | 13 | 6,332 | 622 | Version 18-L | 40 | 75 | 84.4× | Version 6-L / Version 7-M |
<!-- /gen -->

## Build & Test

```bash
# Rebuild growth-chart.wasm (requires rustup stable + wasm32-unknown-unknown target)
bash codecs/growth-chart/rust/build.sh

# Run full audit, round-trip, BMI math, embedded-link, canonicality, vector, and fuzz suite
bun test codecs/growth-chart/growth-chart.test.ts
```
