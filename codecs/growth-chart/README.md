# `growth-chart` — Pediatric Growth Curves & Child Health Passport Codec

> Standing: Explanation · Codec overview

`growth-chart` is a hash-addressed, canonical WebAssembly codec conforming to CODEC-ABI v0.2. It encodes and decodes a closed FHIR R4 `collection` `Bundle` card-contents envelope (`{ "bundle": Shc2GrowthChartBundle, "shlink"?: ShlInput }`) representing a longitudinal pediatric anthropometric curve (`1..=128` well-child and specialty visits from birth through age 21), aligned with FHIR R4 Vital Signs (`bodyheight`, `bodyweight`, `bmi`, `headcircum`) plus Gestational Age at Birth, Mid-Parental Target Height, and Greulich-Pyle radiographic Bone Age.

`growth-chart` supports **summary-with-link** cards via an optional embedded SMART Health Link (`shlink`), always returning `{"bundle":<Bundle>}` or `{"bundle":<Bundle>,"shlink":<ShLink>}` with bit-for-bit round-trip idempotence (`shc_encode(shc_decode(wire)) === wire`).

- **Input & output contract:** [`model.d.ts`](./model.d.ts) and [`model.schema.json`](./model.schema.json)
- **Closed FHIR R4 profiles:** [`profiles/`](./profiles/)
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
| SHA-256 | `724612d5a94b394a8e55e5c37c2208e51e469b83c937eca3c342a79e7b8f4631` |
| Module size | `2,376,187` B (`1,717,379` B brotli) |
| Exports | `memory`, `shc_alloc`, `shc_decode`, `shc_encode`, `shc_info` |
| Declared max memory | unbounded |
| Canonical | `false` |
| FHIR version / Bundle type | `4.0.1` / `collection` |
| ABI | `0.2` (codec version `3.0.0`) |
| Preserve original IDs | `true` (baseline opt-out exception) |
| Samples | `4` |
<!-- /gen -->

The Rust core (`growth_chart_core`) is `#![no_std]` and `#![forbid(unsafe_code)]`, with zero floating-point instructions, zero host imports, and a link-time zero-panic guard.

## Scope & Design Notes

- **Closed FHIR R4 profiles:** `shc_encode` directly validates `{ "bundle": Shc2GrowthChartBundle, "shlink"?: ShlInput }` against the closed `shc2-growth-chart-*` profile family (`Patient`, optional `Practitioner` / `Organization`, optional `gestational-age`, optional coded `mid-parental-height`, dual-coded recumbent length `[LOINC#8302-2, LOINC#8306-3]`, standing height `LOINC#8302-2`, weight `LOINC#29463-7`, head circumference `LOINC#9843-4`, radiographic bone age `LOINC#85151-9`, per-observation `note[]`, and optional `codec-derived` BMI `LOINC#39156-5`).
- **Clinical anthropometric precision:** Exact JSON decimal quantities in UCUM units — height/recumbent length (`20.0..=230.0` cm, `0.1` cm precision), body weight (`0.30..=250.00` kg, `0.01` kg precision), head occipital-frontal circumference (`20.0..=70.0` cm, `0.1` cm precision), mid-parental target height (`120.0..=210.0` cm, `0.1` cm precision), gestational age (`22..=44` wk or `154..=314` d), and Greulich-Pyle radiographic bone age (`0..=240` mo) across `1..=128` distinct visit dates (`0..=7670` days from `Patient.birthDate`).
- **Zero-byte derived BMI (`>= 24` months):** Whenever a visit at age `>= 730` days records both height and weight, `shc_decode` deterministically synthesizes a BMI `Observation` (`LOINC#39156-5`, `kg/m2` to 1 decimal place) using pure 64-bit integer math, links it via `derivedFrom`, and tags it `codec-derived`. Optional on `shc_encode` input; when present, strictly verified against the exact formula and `derivedFrom` links.
- **Longitudinal delta + zigzag coding & shared clinical string pool:** Age-in-days deltas use ULEB128; consecutive height, weight, head-circumference, and bone-age deltas use zigzag-encoded ULEB128. Free-text names, clinic metadata, per-observation notes, and embedded link text are compressed through `shc2-codec-kit::strpool` (`Deflate8k`), while the 32-byte link decryption key remains outside the pool.

## Showcase Samples & Measurements

All showcase records in [`examples/`](./examples/) use fictional patient identities:

- `full-childhood-0-to-18y`: 30 well-child visits from birth through age 18 (full length/height, weight, head circumference 0–3 years, and 19 derived BMI observations tracking the ~60th percentile).
- `preterm-catchup-0-to-3y`: Preterm infant born at 31w4d gestation (`221` days) with 14 infant/toddler catch-up visits, clinical notes, and an embedded SMART Health Link to a NICU discharge summary.
- `short-stature-endocrine-workup`: 10 visits from ages 2 to 11 showing height velocity deceleration, delayed radiographic bone age (`LOINC#85151-9`), coded mid-parental target height, and per-observation endocrinology notes.
- `minimal-newborn-6m`: Minimal 4-visit newborn-to-6-month curve with no optional provider or link metadata.

<!-- gen:sizes:growth-chart -->
| Sample | Entries | FHIR JSON (B) | Raw DEFLATE (B) | DEFLATE QR L | Payload (B) | Card (B) | Ratio | QR (viewer) L / M |
|---|---:|---:|---:|---|---:|---:|---:|---|
| `full-childhood-0-to-18y` | 98 | 69,325 | 2,638 | Version 39-L | 223 | 258 | 268.7× | Version 11-L / Version 13-M |
| `preterm-catchup-0-to-3y` | 48 | 33,206 | 1,956 | Version 33-L | 451 | 486 | 68.3× | Version 16-L / Version 18-M |
| `short-stature-endocrine-workup` | 39 | 27,162 | 1,770 | Version 31-L | 297 | 332 | 81.8× | Version 13-L / Version 15-M |
| `minimal-newborn-6m` | 13 | 8,044 | 731 | Version 19-L | 97 | 132 | 60.9× | Version 8-L / Version 9-M |
<!-- /gen -->

## Build & Test

```bash
# Rebuild growth-chart.wasm (requires rustup stable + wasm32-unknown-unknown target)
bash codecs/growth-chart/rust/build.sh

# Run full audit, round-trip, BMI math, embedded-link, canonicality, budget, vector, profile, and fuzz suites
bun test codecs/growth-chart/
```
