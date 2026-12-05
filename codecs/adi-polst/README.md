# `adi-polst` — Advance Directives, Healthcare Proxy & Portable Medical Orders (ADI / POLST) Codec

> Standing: Explanation · Codec overview

`adi-polst` is a hash-addressed, canonical WebAssembly codec conforming to CODEC-ABI v0.2. It packs emergency-ready, offline-readable Advance Directives, Healthcare Agent / Proxy designations, Portable Medical Orders (POLST), care experience goals, attestation metadata, and an optional embedded SMART Health Link (`shlink`) to a wet-signed PDF into a compact QR code, and decodes them deterministically into a FHIR R4 `document` `Bundle` aligned with PACIO ADI (`hl7.fhir.us.pacio-adi`), National POLST (`LOINC 100821-8`), and Universal Realm ADI (`PSS-2835`).

- **Input model:** [`model.d.ts`](./model.d.ts)
- **Wire format (normative):** [`FORMAT.md`](./FORMAT.md)
- **FHIR R4 mapping (normative):** [`MAPPING.md`](./MAPPING.md)
- **Sample records:** [`examples/`](./examples/)
- **Checked test vectors:** [`vectors/`](./vectors/)

## Codec Identity

<!-- gen:codec-identity:adi-polst -->
| Field | Value |
|---|---|
| Name | `adi-polst` |
| Addressing | hash-addressed (`0x00 || sha256`) |
| Module | `codecs/adi-polst/adi-polst.wasm` |
| SHA-256 | `252967d67fc75efc3db521820ec0a7c47e061719819e0c0ed35e499518e09719` |
| Module size | `85,829` B (`34,545` B brotli) |
| Exports | `memory`, `shc_alloc`, `shc_decode`, `shc_encode`, `shc_info` |
| Declared max memory | `256` pages (`16` MiB) |
| Canonical | `true` |
| FHIR version / Bundle type | `4.0.1` / `document` |
| ABI | `0.2` (codec version `0.1.0`) |
| Samples | `4` |
<!-- /gen -->

The Rust core (`adi_polst_core`) is `#![no_std]` and `#![forbid(unsafe_code)]`, with zero floating-point instructions, zero host imports, zero `table.*` opcodes, and a link-time zero-panic guard.

## Scope & Design Notes

- **Emergency-ready structured orders in 14 bits:** All 7 discrete POLST medical order decisions (CPR, medical interventions level, intubation, artificial nutrition, IV fluids, antibiotics, and hospital transfer) pack into 14 bits alongside a shared `shc2-codec-kit::strpool` (`Deflate8k`) string pool for names, phone numbers, instructions, and personal values.
- **Ordered healthcare proxies & legal authority:** Up to 4 prioritized healthcare agents (`RelatedPerson` with `v3-RoleCode|HPOWATT` and family relationship coding), issuing jurisdiction, effective/review dates, clinician NPI (`34` bits), witnesses, and notarization status map deterministically into a `Composition`-headed FHIR R4 Document `Bundle` with `Consent`, `ServiceRequest`, `Observation`, `Goal`, `Practitioner`, and `Provenance` resources.
- **Optional embedded link to wet-signed PDF:** Supports an optional embedded SMART Health Link (`shlink`) via `shc2-codec-kit::shlink` so first responders can read critical DNR/DNI and proxy phone numbers offline while hospitals can fetch the full signed scan online.

## Showcase Samples & Measurements

Four sample records live in [`examples/`](./examples/):

- `dnr-comfort-polst`: Combined hospice/comfort-focused DNR/DNI POLST with primary and alternate healthcare proxies, care preferences, religious note, personal values, clinician NPI + witnesses, and an embedded SMART Health Link to the wet-signed PDF.
- `selective-treatment-polst`: Selective-treatment DNR POLST permitting IV fluids, full antibiotics, and hospital transfer while prohibiting ICU intubation.
- `full-code-advance-directive`: Healthy adult advance directive specifying full treatment, primary and alternate proxies, organ donation, notarized witness attestation, and personal care values.
- `minimal-proxy-only`: Minimal healthcare proxy card carrying patient identity and a single primary healthcare agent with phone number.

<!-- gen:sizes:adi-polst -->
| Sample | Entries | FHIR JSON (B) | Raw DEFLATE (B) | DEFLATE QR L | Payload (B) | Card (B) | Ratio | QR (viewer) L / M |
|---|---:|---:|---:|---|---:|---:|---:|---|
| `dnr-comfort-polst` | 19 | 14,422 | 2,854 | Version 40-L | 426 | 461 | 31.3× | Version 15-L / Version 18-M |
| `selective-treatment-polst` | 13 | 9,344 | 2,033 | Version 34-L | 184 | 219 | 42.7× | Version 10-L / Version 12-M |
| `full-code-advance-directive` | 17 | 11,873 | 2,310 | Version 36-L | 216 | 251 | 47.3× | Version 11-L / Version 13-M |
| `minimal-proxy-only` | 4 | 2,598 | 788 | Version 20-L | 43 | 78 | 33.3× | Version 6-L / Version 7-M |
<!-- /gen -->

## Build & Test

```bash
# Rebuild adi-polst.wasm (requires rustup stable + wasm32-unknown-unknown target)
bash codecs/adi-polst/rust/build.sh

# Run full audit, round-trip, canonicality, validation, and fuzz test suite
bun test codecs/adi-polst/adi-polst.test.ts
```
