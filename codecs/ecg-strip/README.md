# `ecg-strip` — Lossless Clinical ECG Rhythm Strip Codec (v3)

> Standing: Explanation · Codec overview

`ecg-strip` v3 is a hash-addressed WebAssembly codec conforming to CODEC-ABI v0.2, built as a thin **3-Hook Pocket Card** on top of `shc2-fhir-engine`. It packs bit-exact lossless clinical ECG rhythm strips — including 10-second strips at 250–360 Hz, 6-lead wearable limb strips, and 12-lead ECGs — into a single QR code with **dual-mode support**:

- **Closed-profile mode** (`Bundle.meta.profile` declares `https://lab.smarthealth.cards/StructureDefinition/shc2-ecg-strip-bundle`): Enforces strict in-WASM validation against the closed `shc2-ecg-strip-*` profiles, mathematically verifies & elides `codec-derived` Einthoven/Goldberger limb leads (`III`, `aVR`, `aVL`, `aVF`, rejecting any tampered sample with `MALFORMED`), and guarantees bit-for-bit idempotence `shc_encode(shc_decode(wire)) === wire`.
- **Open-world zero-coercion mode** (`Bundle.meta.profile` does **not** declare `shc2-ecg-strip-bundle`): Carries arbitrary upstream 1-lead, 6-lead, and 12-lead ECG FHIR Bundles **100% losslessly** (including measured noisy limb leads, patient `telecom`, extra clinical resources, and extensions) while still applying the 15-LOC `EinthovenLeadHook` cross-lead predictor automatically!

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
| SHA-256 | `9ffcfc7ced231b8ab81957cd95717aa86d41273560a57a144999a984f56eb937` |
| Module size | `2,348,581` B (`1,709,910` B brotli) |
| Exports | `memory`, `shc_alloc`, `shc_decode`, `shc_encode`, `shc_info` |
| Declared max memory | unbounded |
| Canonical | `false` |
| FHIR version / Bundle type | `4.0.1` / `collection` |
| ABI | `0.2` (codec version `3.0.0`) |
| Preserve original IDs | `true` (baseline opt-out exception) |
| Samples | `9` |
<!-- /gen -->

The Rust core (`ecg_strip_core`) is `#![no_std]` + `alloc` and `#![forbid(unsafe_code)]`, with zero host imports and zero SIMD.

## Scope & Design Notes

- **Hook 1 (`EcgInvariantHook`):** Pure FHIR-to-FHIR dual-mode strip/hydrate for closed `Shc2EcgStripBundle` (strict validation, verified `codec-derived` Einthoven/Goldberger limb-lead elision/hydration, built-in MDC lead compaction, and custom `CodeableConcept` escapes) plus 100% open-world zero-coercion pass-through.
- **Hook 2 (`EcgTermHook`):** Tier-1 HL7 Core + THO 7.5.0 stacked behind a ~35-code ECG MDC/LOINC/SNOMED/UCUM local `TPK2` pack.
- **Hook 3 (`EinthovenLeadHook` + `Act6F-Rng`):** 15-LOC cross-lead integer predictor (`III = II - I`, `aVR = -(I+II)/2`, `aVL = (2*I-II)/2`, `aVF = (2*II-I)/2`, exact integer residuals) paired with `shc2-fhir-engine`'s `damped-d2` / `ar2-lms` + `Act6F-Rng` — **beating monolithic v2 by `-74 B (-6.5%)` on `wearable-6lead-limb` (`1,069 B`, `V24-L`)** and `-3 B` on `av-block` (`1,737 B`, `V31-L`)!
- **Exact sample fidelity:** Every ADC integer sample round-trips bit-for-bit into `Observation.valueSampledData.data` with zero quantization or smoothing.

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
| `nsr` | 3 | 16,063 | 4,080 | > Version 40 | 1,800 | 1,835 | 8.8× | Version 32-L / Version 36-M |
| `afib` | 3 | 15,970 | 4,141 | > Version 40 | 1,754 | 1,789 | 8.9× | Version 32-L / Version 36-M |
| `bigeminy` | 3 | 15,859 | 4,948 | > Version 40 | 1,955 | 1,990 | 8.0× | Version 33-L / Version 38-M |
| `lbbb` | 3 | 17,106 | 5,445 | > Version 40 | 1,984 | 2,019 | 8.5× | Version 34-L / Version 38-M |
| `paced` | 3 | 17,087 | 6,030 | > Version 40 | 2,058 | 2,093 | 8.2× | Version 34-L / Version 39-M |
| `vtach` | 3 | 15,353 | 5,468 | > Version 40 | 1,909 | 1,944 | 7.9× | Version 33-L / Version 38-M |
| `av-block` | 3 | 15,830 | 4,312 | > Version 40 | 1,737 | 1,772 | 8.9× | Version 31-L / Version 36-M |
| `stemi` | 3 | 11,702 | 2,940 | > Version 40 | 1,321 | 1,356 | 8.6× | Version 27-L / Version 31-M |
| `wearable-6lead-limb` | 8 | 44,418 | 6,028 | > Version 40 | 1,069 | 1,104 | 40.2× | Version 24-L / Version 28-M |
<!-- /gen -->

## Build & Test

```bash
# Re-fetch and verify the PhysioNet sample strips into examples/
bun codecs/ecg-strip/scripts/fetch-physionet.ts

# Rebuild ecg-strip.wasm (requires rustup stable + wasm32-unknown-unknown target)
CARGO_TARGET_DIR=/tmp/shc2-cargo-target bash codecs/ecg-strip/rust/build.sh

# Run full audit, lossless round-trip, open-world 12-lead, fuzz, and profile CI suites
bun test codecs/ecg-strip/
```
