# `dental-chart` — Adult Periodontal & Restorative Dental Exam Codec

> Standing: Explanation · Codec overview

`dental-chart` is a hash-addressed, canonical WebAssembly codec conforming to CODEC-ABI v0.2. It encodes a complete 32-tooth adult periodontal and restorative dental examination — including 6-site probing depths, 6-site gingival margins, 6-site bleeding on probing (BOP), Miller mobility grades, furcation grades, active caries surfaces, and restorative/endodontic findings — into a compact QR code and expands it deterministically into a FHIR R4 `collection` `Bundle` with SNOMED CT, ISO 3950 FDI, and ADA Universal tooth codings.

- **Input model:** [`model.d.ts`](./model.d.ts)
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
| SHA-256 | `b33955577e51fd178813277f29b7ccd7ae13045ede104edc611923008a8e0f1c` |
| Module size | `76,235` B (`35,162` B brotli) |
| Exports | `memory`, `shc_alloc`, `shc_decode`, `shc_encode`, `shc_info` |
| Declared max memory | `256` pages (`16` MiB) |
| Canonical | `true` |
| FHIR version / Bundle type | `4.0.1` / `collection` |
| ABI | `0.2` (codec version `0.2.0`) |
| Samples | `4` |
<!-- /gen -->

The Rust core (`dental_chart_core`) is `#![no_std]` and `#![forbid(unsafe_code)]`, with zero floating-point instructions, zero host imports, and a link-time zero-panic guard.

## Scope & Design Notes

- **2D spatial arch differential coding:** Probing depths (`0..15` mm) and gingival margins (`-10..+10` mm) traverse anatomically contiguous arch sweeps (maxillary buccal/lingual and mandibular buccal/lingual), coding deltas in exact truncated legal ranges conditioned on interproximal/mid-surface transitions.
- **Depth- and space-conditioned BOP:** Bleeding on probing bits follow the same continuous arch walk, conditioned on the site's probing-depth bucket (`<=3`, `4–5`, `>=6` mm) and the immediately preceding site's BOP bit.
- **Anatomy-aware adaptive models:** Tooth status splits wisdom vs. non-wisdom contexts; furcation splits single- vs. multi-rooted teeth; restoration kinds condition on tooth status (e.g., pontics on missing teeth); surface bitmasks omit the final surface bit when the first four bits are zero.
- **Shared clinical string pool:** All free-text metadata (`patient.family`, `patient.given[]`, `provider.name`, and `note`) is packed through `shc2-codec-kit::strpool` (`Deflate8k`).

## Showcase Samples & Measurements

Four clinical showcase records live in [`examples/`](./examples/):

- `stage3-periodontitis`: Advanced periodontal disease with deep pockets, recession, widespread BOP, mobility, and furcation involvement.
- `restorative-implants`: Mixed restorative dentition including implants, crowns, pontics, root canals, and multi-surface fillings.
- `caries-recall`: Recall exam with active multi-surface caries and prior restorations.
- `healthy-adult`: Complete 32-tooth exam with healthy periodontal probing contours.

<!-- gen:sizes:dental-chart -->
| Sample | Entries | FHIR JSON (B) | Raw DEFLATE (B) | DEFLATE QR L | Payload (B) | Card (B) | Ratio | QR (viewer) L / M |
|---|---:|---:|---:|---|---:|---:|---:|---|
| `stage3-periodontitis` | 72 | 193,875 | 5,077 | > Version 40 | 206 | 241 | 804.5× | Version 11-L / Version 12-M |
| `restorative-implants` | 75 | 183,125 | 4,789 | > Version 40 | 154 | 189 | 968.9× | Version 9-L / Version 11-M |
| `caries-recall` | 74 | 143,839 | 4,189 | > Version 40 | 141 | 176 | 817.3× | Version 9-L / Version 11-M |
| `healthy-adult` | 66 | 135,488 | 3,862 | > Version 40 | 107 | 142 | 954.1× | Version 8-L / Version 10-M |
<!-- /gen -->

## Build & Test

```bash
# Rebuild dental-chart.wasm (requires rustup stable + wasm32-unknown-unknown target; uses wasm-opt if on PATH)
bash codecs/dental-chart/rust/build.sh

# Run full audit, round-trip, canonicality, fuzz, and benchmark suite
bun test codecs/dental-chart/dental-chart.test.ts
```
