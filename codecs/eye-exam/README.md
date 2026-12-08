# `eye-exam` — Comprehensive Eye Care Exam & Vision Prescription Codec

> Standing: Explanation · Codec overview

`eye-exam` is a hash-addressed, canonical, closed-FHIR WebAssembly codec conforming to CODEC-ABI v0.2 and base FHIR R4 (`4.0.1`). It encodes closed FHIR R4 card contents (`{ "bundle": Shc2EyeExamBundle, "shlink"?: ShlInput }`) — longitudinal glaucoma and ophthalmic exam visits (`0..=64` visits across OD and OS with clinic timezone-offset diurnal intraocular pressure, tonometry method with custom `CodeableConcept` escape, uncorrected and best-corrected LogMAR visual acuity with derived Snellen equivalents, vertical cup-to-disc ratio, automated perimetry visual field MD/PSD, OCT peripapillary RNFL thickness, baseline pachymetry, target IOP goals, ophthalmic diagnosis, and topical drop regimen), optical eyeglasses and contact lens prescriptions (`0..=4` `VisionPrescription`s with `1..1` `prescriber`, `shc2-eye-exam-rx-expiration`, sphere/cylinder/axis/add/prism, contact lens base curve/diameter/duration, and `LOINC#8639-7` pupillary distance), and an optional embedded SMART Health Link (`shlink`) — into a compact QR code with bit-for-bit idempotent decoding (`shc_encode(shc_decode(wire)) === wire`).

- **Input & output contract:** [`model.d.ts`](./model.d.ts) ([`model.schema.json`](./model.schema.json))
- **Closed FHIR R4 profiles:** [`profiles/`](./profiles/) (`https://lab.smarthealth.cards/StructureDefinition/shc2-eye-exam-bundle`)
- **Wire format (normative):** [`FORMAT.md`](./FORMAT.md)
- **FHIR R4 mapping (normative):** [`MAPPING.md`](./MAPPING.md)
- **Sample records:** [`examples/`](./examples/)
- **Checked test vectors:** [`vectors/`](./vectors/)

## Codec Identity

<!-- gen:codec-identity:eye-exam -->
| Field | Value |
|---|---|
| Name | `eye-exam` |
| Addressing | hash-addressed (`0x00 || sha256`) |
| Module | `codecs/eye-exam/eye-exam.wasm` |
| SHA-256 | `ad0d46a54a528b7abe57053139c50125ce610f622d8e633543c1d0a1c2b36c93` |
| Module size | `2,430,503` B (`1,736,158` B brotli) |
| Exports | `memory`, `shc_alloc`, `shc_decode`, `shc_encode`, `shc_info` |
| Declared max memory | unbounded |
| Canonical | `false` |
| FHIR version / Bundle type | `4.0.1` / `collection` |
| ABI | `0.2` (codec version `3.0.0`) |
| Preserve original IDs | `true` (baseline opt-out exception) |
| Samples | `6` |
<!-- /gen -->

The Rust core (`eye_exam_core`) is `#![no_std]` and `#![forbid(unsafe_code)]`, with zero floating-point instructions, zero host imports, zero `table.*` opcodes, and a link-time zero-panic guard.

## Scope & Design Notes

- **Closed FHIR R4 in & out:** `shc_encode` directly parses closed FHIR R4 `Shc2EyeExamCardContents` (`{ "bundle": Shc2EyeExamBundle, "shlink"?: ShlInput }`) using `shc2-codec-kit::fhir_bundle`, enforcing every closed profile rule (`1..1` `VisionPrescription.prescriber`, authorized `shc2-eye-exam-rx-expiration` extension, explicit clinic UTC offsets on timed visits, separate `Practitioner` and `Organization` resources, zero `contained` resources, zero `entered-in-error` statuses, zero dangling references) and guaranteeing `shc_encode(shc_decode(wire)) === wire` bit-for-bit.
- **Longitudinal delta compression across OD and OS:** Each eye maintains an independent last-seen predictor state across visits. Unchanged follow-up measurements compress to 1 bit; small clinical shifts (`|delta| <= 16` fixed-point units) pack into 7 bits via canonical zigzag coding; visit dates use tiered day-delta coding and timed visits predict 15-minute clinic UTC offsets in 1 bit when unchanged.
- **Exact pure-integer clinical & optical arithmetic:** All IOP readings (`0.1` mmHg), LogMAR visual acuities (`0.01` LogMAR, with deterministic integer Snellen equivalents `20/10`–`NLP`), C/D ratios (`0.1`), VF MD/PSD (`0.1` dB), OCT RNFL / pachymetry (`1` um), optical powers & prism (`0.25` D), axis (`1` deg), base curve (`0.01` mm), diameter (`0.1` mm), and pupillary distance (`0.5` mm) are parsed, packed, and formatted in pure integer arithmetic with zero floating-point instructions.
- **Natural escape hatches & shared clinical string pool:** `Condition.code`, IOP `Observation.method`, and `VisionPrescription.lensSpecification.product` pack common SNOMED CT / HL7 concepts into compact codes while preserving lossless custom FHIR `CodeableConcept` escapes. Strings compress jointly via `shc2-codec-kit::strpool` (`Deflate8k`).

## Showcase Samples & Measurements

Five sample records live in [`examples/`](./examples/):

- `poag-glaucoma-3yr`: 12-visit, 3-year primary open-angle glaucoma trajectory with Pacific Time diurnal IOP curve, Goldmann/iCare tonometry, pachymetry, C/D progression, Humphrey VF MD/PSD, OCT RNFL, target IOP 15/16 mmHg, drop regimen, active progressive eyeglasses `VisionPrescription` with prism & binocular PD (`64.5` mm), and an embedded SMART Health Link to full OCT and VF PDFs.
- `normal-tension-glaucoma`: 6-visit bilateral normal-tension glaucoma record with thin corneas (`486`/`491` um), low target IOP (`11` mmHg OU), Goldmann/Perkins tonometry, VF MD/PSD, OCT RNFL stabilization, and updated progressive eyeglasses Rx written by a separate optometrist.
- `post-cataract-va-recovery`: 4-visit cataract surgery recovery trajectory tracking visual acuity improvement from `20/80` (`0.60` LogMAR) to `20/20` (`0.00` LogMAR) alongside refuted glaucoma `Condition`, stable IOP, and post-op reading/computer progressive glasses Rx.
- `glasses-and-contacts-rx`: Pure optical prescription card carrying progressive eyeglasses with astigmatism, vertical prism, and monocular PD (`31.5`/`32` mm, `LOINC#8639-7`) plus a 1-year daily toric contact lens prescription.
- `minimal-screening`: Single bilateral screening visit carrying iCare rebound IOP and `20/20` best-corrected visual acuity.

<!-- gen:sizes:eye-exam -->
| Sample | Entries | FHIR JSON (B) | Raw DEFLATE (B) | DEFLATE QR L | Payload (B) | Card (B) | Ratio | QR (viewer) L / M |
|---|---:|---:|---:|---|---:|---:|---:|---|
| `eyecare-glaucoma-hybrid-shl` | 18 | 16,684 | 1,614 | Version 30-L | 297 | 332 | 50.3× | Version 13-L / Version 15-M |
| `poag-glaucoma-3yr` | 113 | 108,812 | 4,345 | > Version 40 | 714 | 749 | 145.3× | Version 20-L / Version 23-M |
| `normal-tension-glaucoma` | 70 | 63,734 | 3,151 | > Version 40 | 472 | 507 | 125.7× | Version 16-L / Version 18-M |
| `post-cataract-va-recovery` | 30 | 26,971 | 2,109 | Version 34-L | 391 | 426 | 63.3× | Version 15-L / Version 17-M |
| `glasses-and-contacts-rx` | 6 | 4,231 | 1,074 | Version 24-L | 269 | 304 | 13.9× | Version 12-L / Version 14-M |
| `minimal-screening` | 7 | 5,357 | 897 | Version 22-L | 64 | 99 | 54.1× | Version 7-L / Version 8-M |
<!-- /gen -->

## Build & Test

```bash
# Rebuild eye-exam.wasm (requires rustup stable + wasm32-unknown-unknown target)
bash codecs/eye-exam/rust/build.sh

# Run full audit, round-trip, canonicality, fuzz, vector, budget, and profile tests
bun test codecs/eye-exam/

# Compile FSH profiles and run SUSHI + HL7 FHIR Validator + tx.fhir.org conformance checks
FHIR_VALIDATOR_JAR=/path/to/validator_cli.jar bun tools/check-profiles.ts eye-exam --compile --tx online
```
