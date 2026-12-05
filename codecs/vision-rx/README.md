# `vision-rx` — Eyeglasses & Contact Lens Prescription Codec

> Standing: Explanation · Codec overview

`vision-rx` is a hash-addressed, canonical WebAssembly codec conforming to CODEC-ABI v0.2. It packs structured eyeglasses and contact lens prescriptions (`VisionRx`) — including sphere, cylinder, axis, reading add, dual prisms, contact lens base curve/diameter/replacement duration, pupillary distance, and prescriber NPI — into a compact QR code and decodes them deterministically into a FHIR R4 `collection` `Bundle` containing `VisionPrescription` and optional pupillary distance `Observation` resources.

- **Input model:** [`model.d.ts`](./model.d.ts)
- **Wire format (normative):** [`FORMAT.md`](./FORMAT.md)
- **FHIR R4 mapping (normative):** [`MAPPING.md`](./MAPPING.md)
- **Sample records:** [`examples/`](./examples/)
- **Checked test vectors:** [`vectors/`](./vectors/)

## Codec Identity

<!-- gen:codec-identity:vision-rx -->
| Field | Value |
|---|---|
| Name | `vision-rx` |
| Addressing | hash-addressed (`0x00 || sha256`) |
| Module | `codecs/vision-rx/vision-rx.wasm` |
| SHA-256 | `42ebb241ca1984c040321ba4204bd929c30c480c4658793c84f7e986eaad5250` |
| Module size | `46,480` B (`22,890` B brotli) |
| Exports | `memory`, `shc_alloc`, `shc_decode`, `shc_encode`, `shc_info` |
| Declared max memory | `256` pages (`16` MiB) |
| Canonical | `true` |
| FHIR version / Bundle type | `4.0.1` / `collection` |
| ABI | `0.2` (codec version `0.2.0`) |
| Samples | `4` |
<!-- /gen -->

The Rust core (`vision_rx_core`) is `#![no_std]` and `#![forbid(unsafe_code)]`, with zero floating-point instructions, zero host imports, and a link-time zero-panic guard.

## Scope & Design Notes

- **Exact optical fixed-point arithmetic:** All optical powers (`0.25` D steps), base curves (`0.01` mm steps), diameters (`0.1` mm steps), and pupillary distances (`0.5` mm steps) are parsed, bit-packed, and formatted in pure integer arithmetic; out-of-range values or non-step decimals are rejected rather than rounded.
- **Shared clinical string pool & lens deduplication:** Patient/prescriber names, custom qualifications, and lens `color`/`brand`/`note` strings are compressed through `shc2-codec-kit::strpool` (`Deflate8k`), with canonical 1-bit deduplication across adjacent lens specifications.
- **Prescriber & expiration support:** Supports optional 10-digit US NPI (`http://hl7.org/fhir/sid/us-npi`), shorthand `OD`/`MD` qualifications, and relative prescription expiration dates.

## Showcase Samples & Measurements

Four showcase prescriptions live in [`examples/`](./examples/):

- `progressive-prism`: Bifocal/progressive eyeglasses prescription with reading add, dual prism corrections, monocular pupillary distances, and lens notes.
- `toric-contacts`: Bilateral toric contact lens prescription with base curve, diameter, replacement schedule, and brand.
- `glasses-plus-contacts`: Combined prescription carrying both eyeglasses and contact lens specifications in one card.
- `simple-myopia`: Minimal bilateral single-vision myopia prescription with binocular PD.

<!-- gen:sizes:vision-rx -->
| Sample | Entries | FHIR JSON (B) | Raw DEFLATE (B) | DEFLATE QR L | Payload (B) | Card (B) | Ratio | QR (viewer) L / M |
|---|---:|---:|---:|---|---:|---:|---:|---|
| `progressive-prism` | 4 | 2,152 | 778 | Version 20-L | 90 | 125 | 17.2× | Version 8-L / Version 9-M |
| `toric-contacts` | 3 | 1,588 | 620 | Version 18-L | 84 | 119 | 13.3× | Version 8-L / Version 9-M |
| `glasses-plus-contacts` | 4 | 2,540 | 812 | Version 21-L | 124 | 159 | 16.0× | Version 9-L / Version 10-M |
| `simple-myopia` | 4 | 1,418 | 533 | Version 16-L | 30 | 65 | 21.8× | Version 5-L / Version 6-M |
<!-- /gen -->

## Build & Test

```bash
# Rebuild vision-rx.wasm (requires rustup stable + wasm32-unknown-unknown target)
bash codecs/vision-rx/rust/build.sh

# Run full audit, round-trip, canonicality, fuzz, and benchmark suite
bun test codecs/vision-rx/vision-rx.test.ts
```
