# `ecg-strip` — Lossless Clinical ECG Rhythm Strip Codec

> Standing: Explanation · Codec overview

`ecg-strip` is a hash-addressed, canonical WebAssembly codec conforming to CODEC-ABI v0.2. It accepts closed FHIR R4 card contents (`{ "bundle"?: Shc2EcgStripBundle, "shlink"?: ShlInput }`), packs bit-exact lossless clinical ECG rhythm strips — including 10-second strips at 250–360 Hz and multi-lead strips of up to 12 simultaneous leads — into a single QR code, and decodes them deterministically into `{ "bundle": Shc2EcgStripBundle }`, `{ "bundle": Shc2EcgStripBundle, "shlink": ShlInput }`, or `{ "shlink": ShlInput }` with bit-for-bit idempotence (`shc_encode(shc_decode(wire)) === wire`).

- **Card-contents contract & JSON Schema:** [`model.d.ts`](./model.d.ts) · [`model.schema.json`](./model.schema.json)
- **Closed FHIR R4 profiles:** [`profiles/`](./profiles/) (`Shc2EcgStripBundle`, `Shc2EcgStripPatient`, `Shc2EcgStripDevice`, `Shc2EcgStripLeadObservation`, `Shc2EcgStripDerivedLeadObservation`, `CodeSystem/codec-provenance`)
- **Wire format (normative):** [`FORMAT.md`](./FORMAT.md)
- **FHIR R4 mapping (normative):** [`MAPPING.md`](./MAPPING.md)
- **Sample records:** [`examples/`](./examples/)
- **Checked test vectors:** [`vectors/`](./vectors/)

## Codec Identity

<!-- gen:codec-identity:ecg-strip -->
| Field | Value |
|---|---|
| Name | `ecg-strip` |
| Addressing | hash-addressed (`0x00 || sha256`) |
| Module | `codecs/ecg-strip/ecg-strip.wasm` |
| SHA-256 | `f688cb6fe0889c232f243992688a6b3adf977e7dbeac75ea089241a24943c922` |
| Module size | `106,099` B (`44,344` B brotli) |
| Exports | `memory`, `shc_alloc`, `shc_decode`, `shc_encode`, `shc_info` |
| Declared max memory | `256` pages (`16` MiB) |
| Canonical | `true` |
| FHIR version / Bundle type | `4.0.1` / `collection` |
| ABI | `0.2` (codec version `0.2.0`) |
| Samples | `9` |
<!-- /gen -->

The Rust core (`ecg_strip_core`) is `#![no_std]` and `#![forbid(unsafe_code)]`, with zero floating-point instructions, zero host imports, and a link-time zero-panic guard.

## Scope & Design Notes

- **Closed FHIR R4 in & out:** `shc_encode` validates closed FHIR R4 `Bundle` inputs directly against the `shc2-ecg-strip-*` profiles inside WASM (rejecting unknown keys, duplicate keys, `contained`, extensions, primitive extensions, `entered-in-error` statuses, dangling references, and mismatched lead metadata), and `shc_decode` emits canonical `{ "bundle"?: ..., "shlink"?: ... }` card contents tagged with `shc2-ecg-strip-*` profile URLs.
- **Exact sample fidelity:** Every ADC integer sample (`-32768..=32767`) round-trips bit-for-bit into `Observation.valueSampledData.data` with zero quantization or smoothing.
- **Per-lead predictive entropy coding:** Each lead is tested against four integer predictors (1st-order delta, 2nd-order linear, damped AR(2), and 3-tap integer delta-LMS) paired with a 6-context activity-adaptive range coder; the strictly shortest predictor is selected canonically.
- **Shared clinical string pool:** Free-text metadata (patient name, device source, rhythm interpretation, attribution note, and non-UTC timestamps) is packed through `shc2-codec-kit::strpool` (`Deflate8k`).
- **6-lead wearable limb reconstruction (`codec-derived`):** When a Bundle contains simultaneous direct leads `I` and `II` alongside all four `codec-derived` limb leads (`III`, `aVR`, `aVL`, `aVF` with `derivedFrom` links to `I` and `II`), `shc_encode` mathematically verifies every sample against exact integer Einthoven/Goldberger equations and stores only `I` and `II` on the wire; `shc_decode` deterministically reconstructs all four derived `Observation`s bit-for-bit.
- **Standardized lead coding:** Supports the 12 standard leads (`I`–`V6`), modified limb leads (`MLII`, `MLIII`) mapped to ISO/IEEE 11073-10101 MDC codes, and custom FHIR `CodeableConcept` lead escapes.

## Showcase Measurements

All 8 single-lead showcase strips in [`examples/`](./examples/) are real human ECG recordings fetched from [PhysioNet](https://physionet.org/) under the Open Data Commons Attribution License v1.0 (ODC-By 1.0), verified against cardiologist `.atr` annotations (`scripts/fetch-physionet.ts`), with fictional patient demographics:

- `nsr` (`mitdb/100` @ 00:10, `MLII`, 360 Hz): Normal sinus rhythm
- `afib` (`mitdb/201` @ 00:10, `MLII`, 360 Hz): Atrial fibrillation
- `bigeminy` (`mitdb/106` @ 12:30, `MLII`, 360 Hz): Ventricular bigeminy
- `lbbb` (`mitdb/109` @ 00:00, `MLII`, 360 Hz): Left bundle branch block
- `paced` (`mitdb/107` @ 00:00, `MLII`, 360 Hz): Ventricular paced rhythm
- `vtach` (`mitdb/207` @ 00:38, `MLII`, 360 Hz): Ventricular tachycardia / flutter
- `av-block` (`mitdb/231` @ 01:38, `MLII`, 360 Hz): Second-degree AV block (Mobitz II)
- `stemi` (`edb/e0103` @ 16:15, `MLIII`, 250 Hz): Acute ST-elevation
- `wearable-6lead-limb` (10 s @ 250 Hz, 10 µV/LSB, `I + II` + 4 `codec-derived` limb leads): 6-lead wearable limb ECG (`I, II` lossless on wire + `III, aVR, aVL, aVF` deterministically reconstructed and verified via Einthoven/Goldberger equations)

<!-- gen:sizes:ecg-strip -->
| Sample | Entries | FHIR JSON (B) | Raw DEFLATE (B) | DEFLATE QR L | Payload (B) | Card (B) | Ratio | QR (viewer) L / M |
|---|---:|---:|---:|---|---:|---:|---:|---|
| `nsr` | 3 | 16,063 | 4,080 | > Version 40 | 1,771 | 1,806 | 8.9× | Version 32-L / Version 36-M |
| `afib` | 3 | 15,970 | 4,141 | > Version 40 | 1,736 | 1,771 | 9.0× | Version 31-L / Version 36-M |
| `bigeminy` | 3 | 15,859 | 4,948 | > Version 40 | 1,935 | 1,970 | 8.1× | Version 33-L / Version 38-M |
| `lbbb` | 3 | 17,106 | 5,445 | > Version 40 | 1,973 | 2,008 | 8.5× | Version 34-L / Version 38-M |
| `paced` | 3 | 17,087 | 6,030 | > Version 40 | 2,026 | 2,061 | 8.3× | Version 34-L / Version 39-M |
| `vtach` | 3 | 15,353 | 5,468 | > Version 40 | 1,894 | 1,929 | 8.0× | Version 33-L / Version 38-M |
| `av-block` | 3 | 15,830 | 4,312 | > Version 40 | 1,740 | 1,775 | 8.9× | Version 31-L / Version 36-M |
| `stemi` | 3 | 11,702 | 2,940 | > Version 40 | 1,300 | 1,335 | 8.8× | Version 27-L / Version 31-M |
| `wearable-6lead-limb` | 8 | 44,418 | 6,028 | > Version 40 | 1,143 | 1,178 | 37.7× | Version 25-L / Version 29-M |
<!-- /gen -->

## Build & Test

```bash
# Re-fetch and verify the PhysioNet sample strips into examples/
bun codecs/ecg-strip/scripts/fetch-physionet.ts

# Rebuild ecg-strip.wasm (requires rustup stable + wasm32-unknown-unknown target)
bash codecs/ecg-strip/rust/build.sh

# Run full audit, lossless round-trip, canonicality, fuzz, and profile CI suites
bun test codecs/ecg-strip/
```

## PhysioNet Attribution

- **MIT-BIH Arrhythmia Database** (`mitdb`, records `100`, `106`, `107`, `109`, `201`, `207`, `231`): Moody GB, Mark RG. *The impact of the MIT-BIH Arrhythmia Database.* IEEE Eng in Med and Biol 20(3):45–50 (May–June 2001). DOI: `10.13026/C2F305` (ODC-By 1.0).
- **European ST-T Database** (`edb`, record `e0103`): Taddei A, Distante G, Emdin M, Pisani P, Moody GB, Zeelenberg C, Marchesi C. *The European ST-T Database: standard for evaluating systems for the analysis of ST-T changes in ambulatory electrocardiography.* European Heart Journal 13:1164–1172 (1992). DOI: `10.13026/C2D59Z` (ODC-By 1.0).
