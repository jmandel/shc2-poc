# `ecg-strip` — Lossless Clinical ECG Rhythm Strip Codec

> Standing: Explanation · Codec overview

`ecg-strip` is a hash-addressed, canonical WebAssembly codec conforming to CODEC-ABI v0.2. It packs bit-exact lossless clinical ECG rhythm strips — including 10-second strips at 250–360 Hz and multi-lead strips of up to 12 simultaneous leads — into a single QR code and decodes them deterministically into a FHIR R4 `collection` `Bundle` of `Observation` resources with `valueSampledData`.

- **Input model:** [`model.d.ts`](./model.d.ts)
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
| SHA-256 | `d68adc427eb1d47424c3acf1d5130fa08af2ecd0ea35cc15f403b188609c47ec` |
| Module size | `87,034` B (`36,280` B brotli) |
| Exports | `memory`, `shc_alloc`, `shc_decode`, `shc_encode`, `shc_info` |
| Declared max memory | `256` pages (`16` MiB) |
| Canonical | `true` |
| FHIR version / Bundle type | `4.0.1` / `collection` |
| ABI | `0.2` (codec version `0.2.0`) |
| Samples | `9` |
<!-- /gen -->

The Rust core (`ecg_strip_core`) is `#![no_std]` and `#![forbid(unsafe_code)]`, with zero floating-point instructions, zero host imports, and a link-time zero-panic guard.

## Scope & Design Notes

- **Exact sample fidelity:** Every ADC integer sample (`-32768..32767`) round-trips bit-for-bit into `Observation.valueSampledData.data` with zero quantization or smoothing.
- **Per-lead predictive entropy coding:** Each lead is tested against four integer predictors (1st-order delta, 2nd-order linear, damped AR(2), and 3-tap integer delta-LMS) paired with a 6-context activity-adaptive range coder; the strictly shortest predictor is selected canonically.
- **Shared clinical string pool:** Free-text metadata (patient name, device source, rhythm interpretation, attribution note, and non-UTC timestamps) is packed through `shc2-codec-kit::strpool` (`Deflate8k`).
- **6-lead wearable limb reconstruction (`deriveLimbLeads: true`):** For simultaneous 2-channel limb wearables (e.g., KardiaMobile 6L), stores only leads `I` and `II` losslessly on the wire and deterministically reconstructs `III`, `aVR`, `aVL`, and `aVF` via pure-integer Einthoven/Goldberger equations during `shc_decode`, tagging all four synthesized `Observation`s with `codec-derived` and `derivedFrom` links to `I` and `II`.
- **Standardized lead coding:** Supports the 12 standard leads (`I`–`V6`), modified limb leads (`MLII`, `MLIII`) mapped to ISO/IEEE 11073-10101 MDC codes, and custom FHIR `CodeableConcept` lead escapes.

## Showcase Measurements

All 8 showcase strips in [`examples/`](./examples/) are real human ECG recordings fetched from [PhysioNet](https://physionet.org/) under the Open Data Commons Attribution License v1.0 (ODC-By 1.0), verified against cardiologist `.atr` annotations (`scripts/fetch-physionet.ts`), with fictional patient demographics:

- `nsr` (`mitdb/100` @ 00:10, `MLII`, 360 Hz): Normal sinus rhythm
- `afib` (`mitdb/201` @ 00:10, `MLII`, 360 Hz): Atrial fibrillation
- `bigeminy` (`mitdb/106` @ 12:30, `MLII`, 360 Hz): Ventricular bigeminy
- `lbbb` (`mitdb/109` @ 00:00, `MLII`, 360 Hz): Left bundle branch block
- `paced` (`mitdb/107` @ 00:00, `MLII`, 360 Hz): Ventricular paced rhythm
- `vtach` (`mitdb/207` @ 00:38, `MLII`, 360 Hz): Ventricular tachycardia / flutter
- `av-block` (`mitdb/231` @ 01:38, `MLII`, 360 Hz): Second-degree AV block (Mobitz II)
- `stemi` (`edb/e0103` @ 16:15, `MLIII`, 250 Hz): Acute ST-elevation
- `wearable-6lead-limb` (10 s @ 250 Hz, 10 µV/LSB, `I + II` with `deriveLimbLeads: true`): 6-lead wearable limb ECG (`I, II` lossless on wire + `III, aVR, aVL, aVF` deterministically reconstructed and tagged `codec-derived`)

<!-- gen:sizes:ecg-strip -->
| Sample | Entries | FHIR JSON (B) | Raw DEFLATE (B) | DEFLATE QR L | Payload (B) | Card (B) | Ratio | QR (viewer) L / M |
|---|---:|---:|---:|---|---:|---:|---:|---|
| `nsr` | 3 | 15,656 | 3,978 | > Version 40 | 1,769 | 1,804 | 8.7× | Version 32-L / Version 36-M |
| `afib` | 3 | 15,568 | 4,044 | > Version 40 | 1,736 | 1,771 | 8.8× | Version 31-L / Version 36-M |
| `bigeminy` | 3 | 15,457 | 4,850 | > Version 40 | 1,935 | 1,970 | 7.8× | Version 33-L / Version 38-M |
| `lbbb` | 3 | 16,685 | 5,331 | > Version 40 | 1,965 | 2,000 | 8.3× | Version 33-L / Version 38-M |
| `paced` | 3 | 16,685 | 5,926 | > Version 40 | 2,026 | 2,061 | 8.1× | Version 34-L / Version 39-M |
| `vtach` | 3 | 14,951 | 5,369 | > Version 40 | 1,894 | 1,929 | 7.8× | Version 33-L / Version 38-M |
| `av-block` | 3 | 15,428 | 4,216 | > Version 40 | 1,740 | 1,775 | 8.7× | Version 31-L / Version 36-M |
| `stemi` | 3 | 11,308 | 2,842 | Version 40-L | 1,300 | 1,335 | 8.5× | Version 27-L / Version 31-M |
| `wearable-6lead-limb` | 8 | 43,465 | 5,936 | > Version 40 | 1,142 | 1,177 | 36.9× | Version 25-L / Version 29-M |
<!-- /gen -->

## Build & Test

```bash
# Re-fetch and verify the PhysioNet sample strips into examples/
bun codecs/ecg-strip/scripts/fetch-physionet.ts

# Rebuild ecg-strip.wasm (requires rustup stable + wasm32-unknown-unknown target)
bash codecs/ecg-strip/rust/build.sh

# Run full audit, lossless round-trip, canonicality, fuzz, and benchmark suite
bun test codecs/ecg-strip/ecg-strip.test.ts
```

## PhysioNet Attribution

- **MIT-BIH Arrhythmia Database** (`mitdb`, records `100`, `106`, `107`, `109`, `201`, `207`, `231`): Moody GB, Mark RG. *The impact of the MIT-BIH Arrhythmia Database.* IEEE Eng in Med and Biol 20(3):45–50 (May–June 2001). DOI: `10.13026/C2F305` (ODC-By 1.0).
- **European ST-T Database** (`edb`, record `e0103`): Taddei A, Distante G, Emdin M, Pisani P, Moody GB, Zeelenberg C, Marchesi C. *The European ST-T Database: standard for evaluating systems for the analysis of ST-T changes in ambulatory electrocardiography.* European Heart Journal 13:1164–1172 (1992). DOI: `10.13026/C2D59Z` (ODC-By 1.0).
