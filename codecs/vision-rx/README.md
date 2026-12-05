# `vision-rx` — FHIR R4 `VisionPrescription` SHA-256 Extension Codec

A content-addressed (`0x00 || sha256(wasm)`) WebAssembly codec (Codec ABI v0.1) for eyeglasses and contact lens prescriptions. Encodes a constrained optical prescription JSON model (`VisionRx`) into a canonical, bit-packed binary payload and decodes it deterministically into a minified FHIR R4 `Bundle`.

- **Module:** `vision-rx.wasm` (**29,823 bytes**)
- **SHA-256:** `7e6ae21f82b4f2bc5c9046d0416d2870bdbbf869401b90a645577e5aac3f9cd0`
- **Audit:** `auditWasm(wasm)` = **0 violations** (0 imports, no start section, no floats, no SIMD/threads, declared max memory 16,384 pages, link-time zero-panic proof, `#![no_std]` + `#![forbid(unsafe_code)]` in `core`)
- **Exports:** `memory`, `shc_alloc`, `shc_decode`, `shc_encode`

## Benchmark Summary (4 Showcase Samples)

Card size includes the 33-byte content-addressed codec header (`0x00 || sha256(wasm)`) and 2-byte SHA-256 card check (`35` bytes of framing around the wire payload).

| Sample | FHIR R4 JSON | Raw DEFLATE-9 | Wire Payload | SHA-256 Card | QR Digits | QR Symbol (EC-L) | vs FHIR JSON | vs DEFLATE |
|---|---:|---:|---:|---:|---:|---|---:|---:|
| `progressive-prism` | 2,158 B | 788 B | 116 B | **151 B** | 367 | V8-L (`49x49`) | 14.3x | 5.2x |
| `toric-contacts` | 1,595 B | 629 B | 109 B | **144 B** | 350 | V7-L (`45x45`) | 11.1x | 4.4x |
| `simple-myopia` | 1,420 B | 537 B | 35 B | **70 B** | 170 | V5-L (`37x37`) | 20.3x | 7.7x |
| `glasses-plus-contacts` | 2,546 B | 819 B | 165 B | **200 B** | 486 | V9-L (`53x53`) | 12.7x | 4.1x |

## Input Model (`model.d.ts`)

- **`patient`** (`family`, `given[1..4]`, `birthDate` `YYYY-MM-DD`; `{}` allowed for anonymous prescriptions)
- **`prescriber`** (optional: `family`, `given[1..4]`, `qualification`, 10-digit US `npi`)
- **`dateWritten`** (`YYYY-MM-DD`, `1900-01-01..2155-12-31`)
- **`expires`** (optional `YYYY-MM-DD`, `1..4095` days after `dateWritten`)
- **`pdMm`** (`45.0..80.0` mm, exact `0.5` mm step), **`pdRightMm`** / **`pdLeftMm`** (`20.0..45.0` mm, exact `0.5` mm step)
- **`lensSpecifications`** (`1..4` specs):
  - `product`: `"lens" | "contact"`
  - `eye`: `"right" | "left"`
  - `sphere`: `-25.00..+25.00` D (`0.25` D step)
  - `cylinder`: `-12.00..+12.00` D (`0.25` D step)
  - `axis`: integer `1..180` degrees
  - `add`: `+0.25..+5.00` D (`0.25` D step)
  - `prism`: `1..2` entries of `{ amount: 0.25..20.00 (0.25 step), base: "up" | "down" | "in" | "out" }`
  - `power`: `-25.00..+25.00` D (`0.25` D step)
  - `backCurve`: `6.00..11.00` mm (`0.01` mm step)
  - `diameter`: `8.0..18.0` mm (`0.1` mm step)
  - `duration`: `{ value: 1..365, unit: "d" | "wk" | "mo" }`
  - `color` (`<= 32` UTF-8 B), `brand` (`<= 64` UTF-8 B), `note` (`<= 128` UTF-8 B)

`shc_encode` uses pure integer fixed-point decimal parsing (zero floats) and rejects any out-of-range value, inexact step, unknown field, duplicate key, or control character with status `1` (`MALFORMED`).

## Canonical Bit-Packed Wire Format (v1)

MSB-first bitstream, zero-padded to the final byte boundary (non-zero padding bits and trailing bytes are rejected as `MALFORMED`):

1. **Header (8 bits):** 4-bit version (`1`; `0` => `MALFORMED`, `2..15` => `UNSUPPORTED`) + 4 presence bits (`has_patient`, `has_prescriber`, `has_expires`, `has_pd`).
2. **Dates:** `dateWritten` as 17-bit days since `1900-01-01`; optional `expires` as 12-bit offset (`1..4095` days).
3. **Patient (if present):** presence bits + length-prefixed UTF-8 strings (`6`-bit length `1..64`) + optional 17-bit `birthDate`.
4. **Prescriber (if present):** presence bits + 2-bit qualification tag (`0`=none, `1`=`"OD"`, `2`=`"MD"`, `3`=custom UTF-8 string excluding `"OD"`/`"MD"`) + optional 34-bit US NPI integer.
5. **Pupillary Distance (if present):** 3 presence bits + 7-bit binocular PD + 6-bit right/left monocular PD (exact half-millimeter integers).
6. **Lens Specifications (`2`-bit count `1..4`):** per spec: `product` (1b), `eye` (1b), 13-bit presence/prism-count mask, compact fixed-point integer fields, and canonical 1-bit deduplication of `color`/`brand`/`note` against the immediately preceding lens specification when identical (non-canonical literal duplicates are rejected).

## FHIR R4 Output (`shc_decode`)

Emits a deterministic, minified FHIR R4 `Bundle` (`type: "collection"`):

- `resource:0` — `Patient` (`id: "0"`, `name`, `birthDate`)
- `resource:1` (optional) — `Practitioner` (`id: "1"`, `identifier` with `http://hl7.org/fhir/sid/us-npi`, `name`, `qualification`)
- `resource:2` (or `resource:1` if no prescriber) — `VisionPrescription` (`status: "active"`, `created`, `dateWritten`, `patient: { reference: "Patient/0" }`, optional `prescriber: { reference: "Practitioner/1" }`, optional `expires` extension, and `lensSpecification[]` using `http://terminology.hl7.org/CodeSystem/ex-visionprescriptionproduct` and UCUM durations)
- `resource:3` (optional, when any PD is present) — `Observation` (LOINC `79886-8` *Pupillary distance*, `valueQuantity` in `mm` for binocular PD, and right/left monocular PD `component[]`)

## Worst-Case Bounds

- **Max wire size:** `< 1,700` bytes (well under the 4,096-byte QR ceiling)
- **Max FHIR JSON output:** `< 12` KiB
- **WASM memory:** `<= 2` pages (`128` KiB) on all valid inputs; zero recursion (`O(1)` stack)

## Build & Test

```bash
# Build vision-rx.wasm (requires rustup stable + wasm32-unknown-unknown target)
bash codecs/vision-rx/rust/build.sh

# Run full audit, round-trip, fuzz, and benchmark test suite
bun test codecs/vision-rx/vision-rx.test.ts
```
