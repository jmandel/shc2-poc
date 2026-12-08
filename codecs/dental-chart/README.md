# `dental-chart` — Adult Periodontal & Restorative Dental Exam Codec

> Standing: Explanation · Codec overview

`dental-chart` is a hash-addressed, canonical WebAssembly codec conforming to CODEC-ABI v0.2. It encodes a closed FHIR R4 `collection` `Bundle` representing a complete 32-tooth adult periodontal and restorative dental examination — including 6-site probing depths, 6-site gingival margins, 6-site bleeding on probing (BOP), Miller mobility grades, furcation grades, active caries surfaces, and restorative/endodontic findings — into a compact QR code and expands it deterministically back into a closed FHIR R4 `collection` `Bundle` with SNOMED CT, HL7 THO `ex-tooth` (FDI), and HL7 THO `ADAUniversalToothDesignationSystem` tooth codings plus a `codec-derived` `perio-summary` `Observation`.

- **Card-contents contract:** [`model.d.ts`](./model.d.ts) ([`model.schema.json`](./model.schema.json))
- **Closed FHIR R4 profiles:** [`profiles/`](./profiles/)
- **Wire format (normative):** [`FORMAT.md`](./FORMAT.md)
- **FHIR R4 mapping (normative):** [`MAPPING.md`](./MAPPING.md)
- **Sample records:** [`examples/`](./examples/)
- **Checked test vectors:** [`vectors/`](./vectors/)

## Codec Identity

<!-- gen:codec-identity:dental-chart -->
| Field | Value |
|---|---|
| Name | `dental-chart` |
| Addressing | hash-addressed (`0x00 || sha256`) |
| Module | `codecs/dental-chart/dental-chart.wasm` |
| SHA-256 | `038de3fd4b24f0029e73b65905902a64c6406cef0e7cdedde80c921da75148e3` |
| Module size | `2,375,769` B (`1,720,529` B brotli) |
| Exports | `memory`, `shc_alloc`, `shc_decode`, `shc_encode`, `shc_info` |
| Declared max memory | unbounded |
| Canonical | `false` |
| FHIR version / Bundle type | `4.0.1` / `collection` |
| ABI | `0.2` (codec version `3.0.0`) |
| Preserve original IDs | `true` (baseline opt-out exception) |
| Samples | `4` |
<!-- /gen -->

The Rust core (`dental_chart_core`) is `#![no_std]` and `#![forbid(unsafe_code)]`, with zero floating-point instructions, zero host imports, and a link-time zero-panic guard.

## Scope & Design Notes

- **Direct closed FHIR R4 input & output:** `shc_encode` accepts ONLY `{ "bundle": Shc2DentalChartBundle, "shlink"?: ShlInput }` or link-only `{ "shlink": ShlInput }`, enforcing the closed `shc2-dental-chart-*` FHIR R4 profile family directly in WASM with bit-for-bit idempotence (`shc_encode(shc_decode(wire)) === wire`).
- **2D spatial arch differential coding:** Probing depths (`0..15` mm) and gingival margins (`-10..+10` mm) traverse anatomically contiguous arch sweeps (maxillary buccal/lingual and mandibular buccal/lingual), coding deltas in exact truncated legal ranges conditioned on interproximal/mid-surface transitions.
- **Depth- and space-conditioned BOP:** Bleeding on probing bits follow the same continuous arch walk, conditioned on the site's probing-depth bucket (`<=3`, `4–5`, `>=6` mm) and the immediately preceding site's BOP bit.
- **Anatomy-aware adaptive models:** Tooth status splits wisdom vs. non-wisdom contexts; furcation splits single- vs. multi-rooted teeth; restoration kinds condition on tooth status (e.g., pontics on missing teeth); surface bitmasks omit the final surface bit when the first four bits are zero.
- **Verified `codec-derived` summary:** `perio-summary` (`meta.tag`: `codec-provenance#codec-derived`) is optional on `shc_encode` input when at least one tooth `Observation` is present and no exam `note` is recorded; whenever present, all 9 derived metrics are mathematically verified against the charted tooth `Observation`s.
- **Shared clinical string pool:** All free-text metadata (`Patient.name`, `Practitioner.name`, `perio-summary.note`, custom `CodeableConcept` strings, and `shlink` text) is packed through `shc2-codec-kit::strpool` (`Deflate8k`).

## Showcase Samples & Measurements

Four clinical showcase records live in [`examples/`](./examples/):

- `stage3-periodontitis`: Advanced periodontal disease with deep pockets, recession, widespread BOP, mobility, and furcation involvement.
- `restorative-implants`: Mixed restorative dentition including implants, crowns, pontics, root canals, and multi-surface fillings.
- `caries-recall`: Recall exam with active multi-surface caries and prior restorations.
- `healthy-adult`: Complete 32-tooth exam with healthy periodontal probing contours.

<!-- gen:sizes:dental-chart -->
| Sample | Entries | FHIR JSON (B) | Raw DEFLATE (B) | DEFLATE QR L | Payload (B) | Card (B) | Ratio | QR (viewer) L / M |
|---|---:|---:|---:|---|---:|---:|---:|---|
| `stage3-periodontitis` | 72 | 205,430 | 5,442 | > Version 40 | 406 | 441 | 465.8× | Version 15-L / Version 17-M |
| `restorative-implants` | 75 | 195,200 | 5,092 | > Version 40 | 289 | 324 | 602.5× | Version 12-L / Version 15-M |
| `caries-recall` | 74 | 155,711 | 4,515 | > Version 40 | 269 | 304 | 512.2× | Version 12-L / Version 14-M |
| `healthy-adult` | 66 | 146,110 | 4,159 | > Version 40 | 199 | 234 | 624.4× | Version 11-L / Version 12-M |
<!-- /gen -->

## Build & Test

```bash
# Rebuild dental-chart.wasm (requires rustup stable + wasm32-unknown-unknown target; uses wasm-opt if on PATH)
bash codecs/dental-chart/rust/build.sh

# Run full audit, round-trip, canonicality, fuzz, and benchmark suite
bun test codecs/dental-chart/

# Run SUSHI + HL7 FHIR Validator & tx.fhir.org profile conformance check
FHIR_VALIDATOR_JAR=/path/to/validator_cli.jar bun tools/check-profiles.ts dental-chart --compile --tx online
```
