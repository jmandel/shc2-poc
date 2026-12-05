# `eye-exam` — Comprehensive Eye Care Exam & Vision Prescription Codec

> Standing: Explanation · Codec overview

`eye-exam` is a hash-addressed, canonical WebAssembly codec conforming to CODEC-ABI v0.2 and aligned with HL7 Eyes on FHIR (`HL7/fhir-eyecare-ig`). It packs comprehensive eye-care records (`EyeExamRecord`) — longitudinal glaucoma and ophthalmic exam visits (`0..=64` visits across OD and OS with diurnal intraocular pressure, tonometry method with custom `CodeableConcept` escape, uncorrected and best-corrected LogMAR visual acuity, vertical cup-to-disc ratio, Humphrey/Octopus visual field MD and PSD, OCT peripapillary RNFL thickness, baseline pachymetry, target IOP goals, glaucoma diagnosis, and topical drop regimen), optical eyeglasses and contact lens prescriptions (`0..=4` `VisionPrescription`s with sphere, cylinder, axis, add, prism, contact lens base curve/diameter/duration, expiration date, and binocular/monocular pupillary distance), and an optional embedded SMART Health Link (`shlink`) — into a compact QR code and decodes them deterministically into a FHIR R4 `collection` `Bundle`.

- **Input model:** [`model.d.ts`](./model.d.ts)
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
| SHA-256 | `4ceaf10ab134e740db128fc5f06b2edfb2730569ca72e40549be83848939db3b` |
| Module size | `109,847` B (`41,593` B brotli) |
| Exports | `memory`, `shc_alloc`, `shc_decode`, `shc_encode`, `shc_info` |
| Declared max memory | `256` pages (`16` MiB) |
| Canonical | `true` |
| FHIR version / Bundle type | `4.0.1` / `collection` |
| ABI | `0.2` (codec version `0.1.0`) |
| Samples | `5` |
<!-- /gen -->

The Rust core (`eye_exam_core`) is `#![no_std]` and `#![forbid(unsafe_code)]`, with zero floating-point instructions, zero host imports, zero `table.*` opcodes, and a link-time zero-panic guard.

## Scope & Design Notes

- **Unified Eyes on FHIR record (exams, prescriptions, or both):** A single card can carry longitudinal exam visits, standalone eyeglasses/contact lens `VisionPrescription`s (`visits: []`), or a complete longitudinal eye-care trajectory paired with active optical prescriptions and an embedded SMART Health Link to full OCT/perimetry PDFs.
- **Longitudinal delta compression across OD and OS:** Each eye maintains an independent last-seen predictor state across visits. Unchanged follow-up measurements compress to 1 bit; small clinical shifts (`|delta| <= 16` fixed-point units) pack into 7 bits via canonical zigzag coding; visit dates use tiered day-delta coding (2 bits for same-day diurnal IOP curves, 9 bits for 1–128 day follow-up intervals).
- **Exact pure-integer clinical & optical arithmetic:** All IOP readings (`0.1` mmHg), LogMAR visual acuities (`0.01` LogMAR, with deterministic integer Snellen equivalents `20/20`–`NLP`), C/D ratios (`0.1`), VF MD/PSD (`0.1` dB), OCT RNFL / pachymetry (`1` µm), optical powers & prism (`0.25` D), axis (`1°`), base curve (`0.01` mm), diameter (`0.1` mm), and pupillary distance (`0.5` mm) are stored and formatted in pure integer arithmetic with zero floating-point instructions.
- **Natural escape hatch & shared clinical string pool:** `tonometryMethod` packs 6 standard SNOMED CT techniques + `"other"` into 3 bits while supporting a lossless FHIR `CodeableConcept` escape for any other instrument. Patient/clinician names, drop regimens, visit notes, adjacent-deduplicated lens brands/notes, custom methods, and optional `shlink` URL/label strings compress jointly via `shc2-codec-kit::strpool` (`Deflate8k`).

## Showcase Samples & Measurements

Five sample records live in [`examples/`](./examples/):

- `poag-glaucoma-3yr`: 12-visit, 3-year primary open-angle glaucoma trajectory with diurnal IOP curve, Goldmann/iCare tonometry, pachymetry, C/D progression, Humphrey VF MD/PSD, OCT RNFL, target IOP 15/16 mmHg, drop regimen, active progressive eyeglasses `VisionPrescription` with prism & binocular PD (`64.5` mm), and an embedded SMART Health Link to full OCT and VF PDFs.
- `normal-tension-glaucoma`: 6-visit bilateral normal-tension glaucoma record with thin corneas (`486`/`491` µm), low target IOP (`11` mmHg OU), Goldmann/Perkins tonometry, VF MD/PSD, OCT RNFL stabilization, and updated progressive eyeglasses Rx written by a separate optometrist.
- `post-cataract-va-recovery`: 4-visit cataract surgery recovery trajectory tracking visual acuity improvement from `20/80` (`0.60` LogMAR) to `20/20` (`0.00` LogMAR) alongside stable IOP and post-op reading/computer progressive glasses Rx.
- `glasses-and-contacts-rx`: Pure optical prescription card (`visits: []`) carrying progressive eyeglasses with astigmatism, vertical prism, and monocular PD (`31.5`/`32` mm) plus a 1-year daily toric contact lens prescription.
- `minimal-screening`: Single bilateral screening visit carrying iCare rebound IOP and `20/20` best-corrected visual acuity.

<!-- gen:sizes:eye-exam -->
| Sample | Entries | FHIR JSON (B) | Raw DEFLATE (B) | DEFLATE QR L | Payload (B) | Card (B) | Ratio | QR (viewer) L / M |
|---|---:|---:|---:|---|---:|---:|---:|---|
| `poag-glaucoma-3yr` | 111 | 81,663 | 3,881 | > Version 40 | 560 | 595 | 137.2× | Version 17-L / Version 20-M |
| `normal-tension-glaucoma` | 68 | 47,432 | 2,831 | Version 40-L | 362 | 397 | 119.5× | Version 14-L / Version 16-M |
| `post-cataract-va-recovery` | 28 | 19,923 | 1,776 | Version 31-L | 320 | 355 | 56.1× | Version 13-L / Version 15-M |
| `glasses-and-contacts-rx` | 6 | 3,502 | 988 | Version 23-L | 196 | 231 | 15.2× | Version 11-L / Version 12-M |
| `minimal-screening` | 5 | 3,329 | 649 | Version 18-L | 27 | 62 | 53.7× | Version 5-L / Version 6-M |
<!-- /gen -->

Baseline comparison against `fhir-generic` (`id: 1`, Zstd-19 + `fhir112k.dict` + `resource:N`): `poag-glaucoma-3yr` shrinks from `2,555` B (Version 38-L) to `595` B (Version 17-L, **4.3×** smaller); `normal-tension-glaucoma` from `1,792` B (Version 32-L) to `397` B (Version 14-L, **4.5×**); `post-cataract-va-recovery` from `1,105` B (Version 24-L) to `355` B (Version 13-L, **3.1×**); `glasses-and-contacts-rx` from `535` B (Version 16-L) to `231` B (Version 11-L, **2.3×**); and `minimal-screening` from `290` B (Version 12-L) to `62` B (Version 5-L, **4.7×**).

## Build & Test

```bash
# Rebuild eye-exam.wasm (requires rustup stable + wasm32-unknown-unknown target)
bash codecs/eye-exam/rust/build.sh

# Run full audit, round-trip, canonicality, fuzz, vector, and benchmark suite
bun test codecs/eye-exam/eye-exam.test.ts
```
