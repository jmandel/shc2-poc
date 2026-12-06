# `pgx-cpic` — Pharmacogenomics Diplotype Panel & CPIC Alert Codec

> Standing: Explanation · Codec overview

`pgx-cpic` is a hash-addressed, canonical WebAssembly codec conforming to CODEC-ABI v0.2. It encodes a patient's tested pharmacogenes and exact diplotypes into a compact QR code and expands them deterministically — using an immutable embedded CPIC clinical knowledge table — into a FHIR R4 Genomics Reporting `collection` `Bundle` with actionable CPIC `DetectedIssue` drug-gene safety alerts at zero extra QR bytes.

`pgx-cpic` also supports **summary-with-link** cards via an optional embedded SMART Health Link (`shlink`), returning `{ bundle, shlink }` card contents when a link is present and a bare `Bundle` when absent. Its `shc_info()` export reports ABI `0.2` and declares the Genomics Reporting IG profile hint `http://hl7.org/fhir/uv/genomics-reporting/StructureDefinition/genomics-report`.

- **Input model:** [`model.d.ts`](./model.d.ts)
- **Wire format (normative):** [`FORMAT.md`](./FORMAT.md)
- **FHIR R4 mapping (normative):** [`MAPPING.md`](./MAPPING.md)
- **Sample records:** [`examples/`](./examples/)
- **Checked test vectors:** [`vectors/`](./vectors/)

## Codec Identity

<!-- gen:codec-identity:pgx-cpic -->
| Field | Value |
|---|---|
| Name | `pgx-cpic` |
| Addressing | hash-addressed (`0x00 || sha256`) |
| Module | `codecs/pgx-cpic/pgx-cpic.wasm` |
| SHA-256 | `c907033bc1dd851e9cf8dd1addc47b6ff66aab59418181192418e6763d720708` |
| Module size | `85,235` B (`35,067` B brotli) |
| Exports | `memory`, `shc_alloc`, `shc_decode`, `shc_encode`, `shc_info` |
| Declared max memory | `256` pages (`16` MiB) |
| Canonical | `true` |
| FHIR version / Bundle type | `4.0.1` / `collection` |
| ABI | `0.2` (codec version `1.1.0`) |
| Samples | `5` |
<!-- /gen -->

The Rust core (`pgx_cpic_core`) is `#![no_std]` and `#![forbid(unsafe_code)]`, with zero floating-point instructions, zero host imports, and a link-time zero-panic guard.

## Embedded 14-Gene CPIC Clinical Table

| # | Gene | HGNC ID | Bit Width | Clinical Drugs Covered (RxNorm) |
|---:|---|---|---|---|
| 0 | `CYP2C19` | `HGNC:2621` | 4 bits (15 + escape) | clopidogrel (`32968`), voriconazole (`121243`), citalopram (`2556`), escitalopram (`321988`), sertraline (`36437`), omeprazole (`7646`) |
| 1 | `CYP2D6` | `HGNC:2625` | 5 bits (31 + escape) | codeine (`2670`), tramadol (`10689`), tamoxifen (`10324`), ondansetron (`26225`), amitriptyline (`704`) |
| 2 | `CYP2C9` | `HGNC:2623` | 4 bits (15 + escape) | warfarin (`11289`), phenytoin (`8183`), celecoxib (`140587`), siponimod (`2123111`) |
| 3 | `VKORC1` | `HGNC:23663` | 2 bits (3 + escape) | warfarin (`11289`) — `-1639G>A` (`G/G`, `G/A`, `A/A`) |
| 4 | `SLCO1B1` | `HGNC:10959` | 4 bits (15 + escape) | simvastatin (`36567`), atorvastatin (`83367`), rosuvastatin (`301542`) |
| 5 | `DPYD` | `HGNC:3012` | 4 bits (15 + escape) | fluorouracil (`4492`), capecitabine (`194000`) |
| 6 | `TPMT` | `HGNC:12014` | 4 bits (15 + escape) | azathioprine (`1256`), mercaptopurine (`103`), thioguanine (`10485`) |
| 7 | `NUDT15` | `HGNC:23063` | 3 bits (7 + escape) | azathioprine (`1256`), mercaptopurine (`103`) |
| 8 | `UGT1A1` | `HGNC:12530` | 3 bits (7 + escape) | irinotecan (`51499`), atazanavir (`343047`) |
| 9 | `CYP3A5` | `HGNC:2638` | 3 bits (7 + escape) | tacrolimus (`42316`) |
| 10 | `HLA-B*57:01` | `HGNC:4932` | 2 bits (2 + escape) | abacavir (`190521`) — hypersensitivity reaction |
| 11 | `HLA-B*58:01` | `HGNC:4932` | 2 bits (2 + escape) | allopurinol (`519`) — SJS/TEN |
| 12 | `HLA-B*15:02` | `HGNC:4932` | 2 bits (2 + escape) | carbamazepine (`2002`), oxcarbazepine (`32624`) — SJS/TEN |
| 13 | `G6PD` | `HGNC:4057` | 2 bits (3 + escape) | rasburicase (`283810`), primaquine (`8686`) — acute hemolytic anemia |

Any diplotype outside a gene's built-in table is preserved losslessly through that gene's escape code and the shared clinical string pool (`shc2-codec-kit::strpool`, `Deflate8k`), decoding to phenotype `Indeterminate` with zero speculative drug alerts. Every synthesized phenotype `Observation` and `DetectedIssue` carries the `codec-derived` provenance tag.

## Showcase Samples & Measurements

Five showcase panels live in [`examples/`](./examples/):

- `high-risk-multi`: 5-gene high-risk panel expanding multiple actionable drug-gene alerts.
- `cardio-warfarin`: 4-gene cardiovascular/anticoagulation panel (`CYP2C19`, `CYP2C9`, `VKORC1`, `SLCO1B1`).
- `oncology-immuno`: 5-gene oncology/immunosuppressant panel (`DPYD`, `TPMT`, `NUDT15`, `UGT1A1`, `CYP3A5`).
- `all-normal-14`: Complete 14-gene normal panel expanding zero actionable alerts.
- `high-risk-hybrid-shl`: High-risk multi-gene panel carrying an embedded SMART Health Link (summary-with-link card) pointing to a full remote report.

<!-- gen:sizes:pgx-cpic -->
| Sample | Entries | FHIR JSON (B) | Raw DEFLATE (B) | DEFLATE QR L | Payload (B) | Card (B) | Ratio | QR (viewer) L / M |
|---|---:|---:|---:|---|---:|---:|---:|---|
| `high-risk-multi` | 29 | 37,925 | 3,876 | > Version 40 | 42 | 77 | 492.5× | Version 6-L / Version 7-M |
| `cardio-warfarin` | 22 | 27,230 | 2,994 | > Version 40 | 40 | 75 | 363.1× | Version 6-L / Version 7-M |
| `oncology-immuno` | 23 | 27,818 | 2,803 | Version 40-L | 41 | 76 | 366.0× | Version 6-L / Version 7-M |
| `all-normal-14` | 31 | 33,836 | 1,873 | Version 32-L | 43 | 78 | 433.8× | Version 6-L / Version 7-M |
| `high-risk-hybrid-shl` | 62 | 82,287 | 6,836 | > Version 40 | 160 | 195 | 422.0× | Version 10-L / Version 11-M |
<!-- /gen -->

## Build & Test

```bash
# Rebuild pgx-cpic.wasm (requires rustup stable + wasm32-unknown-unknown target)
bash codecs/pgx-cpic/rust/build.sh

# Run full audit, round-trip, clinical expansion, embedded-link, canonicality, fuzz, and benchmark suite
bun test codecs/pgx-cpic/pgx-cpic.test.ts
```
