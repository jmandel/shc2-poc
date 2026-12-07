# `adi-polst` — Advance Directives, Healthcare Proxy & Portable Medical Orders (ADI / POLST) Codec

> Standing: Explanation · Codec overview

`adi-polst` is a hash-addressed, canonical WebAssembly codec conforming to CODEC-ABI v0.2. It accepts closed FHIR R4 `document` `Bundle` card contents (`{ "bundle": Shc2AdiPolstBundle, "shlink"?: ShlInput }`) aligned with HL7 PACIO ADI (`hl7.fhir.us.pacio-adi#1.0.0`) and National POLST (`LOINC 100821-8`), packs them into an ultra-compact canonical QR wire payload, and decodes deterministically back into closed FHIR R4 card contents (`{"bundle":...}` or `{"bundle":...,"shlink":...}`) with bit-for-bit idempotence (`shc_encode(shc_decode(wire)) === wire`).

- **Input & output contract:** [`model.d.ts`](./model.d.ts) ([`model.schema.json`](./model.schema.json))
- **Closed FHIR R4 profiles:** [`profiles/`](./profiles/) (`Shc2AdiPolstBundle` and 14 closed resource/datatype StructureDefinitions)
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
| SHA-256 | `5c8d535f9d84ef074287e1e441d92b1f437f1a13291dae8be101ae4b019b4b2a` |
| Module size | `155,777` B (`55,774` B brotli) |
| Exports | `memory`, `shc_alloc`, `shc_decode`, `shc_encode`, `shc_info` |
| Declared max memory | `256` pages (`16` MiB) |
| Canonical | `true` |
| FHIR version / Bundle type | `4.0.1` / `document` |
| ABI | `0.2` (codec version `0.1.0`) |
| Samples | `5` |
<!-- /gen -->

The Rust core (`adi_polst_core`) is `#![no_std]` and `#![forbid(unsafe_code)]`, with zero floating-point instructions, zero host imports, zero `table.*` opcodes, and a link-time zero-panic guard.

## Scope & Design Notes

- **Emergency-ready structured orders in 19 bits:** All 7 discrete National POLST medical order decisions (CPR, initial medical interventions level, intubation, artificially administered nutrition, IV fluids, antibiotics, and hospital transfer) pack into compact bit-fields with inline `CodeableConcept` escapes alongside a shared `shc2-codec-kit::strpool` (`Deflate8k`) string pool for names, phone numbers, instructions, and personal values.
- **Full FHIR R4 conformance & closed profiles:** Deterministically derives an RFC 4122 UUID v5 `Bundle.identifier` from `SHA-256(wire)` (`bdl-9`) when omitted and folds it back to 0 extra wire bytes on re-encode; always emits `Consent.policyRule` (`ppc-1`); uses `tx.fhir.org`-verified National POLST LOINC (`100821-8`, `100822-6`, `100823-4`, `100825-9`, `LA33473-2`/`LA33474-0`/`LA33475-7`), active SNOMED CT (`229912004`, `281800008`, `161034004`), and HL7 THO (`v3-DocumentCompletion#LA`, `v3-DataOperation#CREATE`, `v3-RoleCode#HPOWATT`) codes.
- **Optional embedded link to wet-signed PDF:** Supports an optional embedded SMART Health Link (`shlink`) via `shc2-codec-kit::shlink` so first responders can read critical DNR/DNI and proxy phone numbers offline while hospitals can fetch the full signed scan online.

## Showcase Samples & Measurements

Four sample records live in [`examples/`](./examples/):

- `dnr-comfort-polst`: Combined hospice/comfort-focused DNR/DNI POLST with primary and alternate healthcare proxies, care preferences, religious note, personal values, clinician NPI + witnesses, and an embedded SMART Health Link to the wet-signed PDF.
- `selective-treatment-polst`: Selective-treatment DNR POLST permitting IV fluids, full antibiotics, and hospital transfer while prohibiting ICU intubation.
- `full-code-advance-directive`: Healthy adult advance directive specifying full treatment, primary and alternate proxies, organ donation, notarized witness attestation (`v3-DocumentCompletion#LA`), and personal care values.
- `minimal-proxy-only`: Minimal healthcare proxy card carrying patient identity and a single primary healthcare agent with phone number.

<!-- gen:sizes:adi-polst -->
| Sample | Entries | FHIR JSON (B) | Raw DEFLATE (B) | DEFLATE QR L | Payload (B) | Card (B) | Ratio | QR (viewer) L / M |
|---|---:|---:|---:|---|---:|---:|---:|---|
| `pacio-adi-pmo-hybrid-shl` | 7 | 5,984 | 1,690 | Version 31-L | 412 | 447 | 13.4× | Version 15-L / Version 17-M |
| `dnr-comfort-polst` | 19 | 18,310 | 3,285 | > Version 40 | 430 | 465 | 39.4× | Version 15-L / Version 18-M |
| `selective-treatment-polst` | 13 | 11,147 | 2,266 | Version 36-L | 187 | 222 | 50.2× | Version 10-L / Version 12-M |
| `full-code-advance-directive` | 17 | 15,220 | 2,710 | Version 39-L | 220 | 255 | 59.7× | Version 11-L / Version 13-M |
| `minimal-proxy-only` | 4 | 3,455 | 1,003 | Version 23-L | 44 | 79 | 43.7× | Version 6-L / Version 7-M |
<!-- /gen -->

## Build & Test

```bash
# Rebuild adi-polst.wasm (requires rustup stable + wasm32-unknown-unknown target)
bash codecs/adi-polst/rust/build.sh

# Run full audit, round-trip, canonicality, profile, viewer, and fuzz test suite
bun test codecs/adi-polst/

# Run HL7 FHIR Validator >= 7.0 gate (offline + live tx.fhir.org)
FHIR_VALIDATOR_JAR=/path/to/validator_cli.jar bun tools/check-profiles.ts adi-polst --compile --tx online
```
