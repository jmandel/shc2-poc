# `pgx-cpic` — Pharmacogenomics Diplotype Panel & CPIC Therapeutic Implication Codec

> Standing: Explanation · Codec overview

`pgx-cpic` is a hash-addressed, canonical WebAssembly codec conforming to CODEC-ABI v0.2 and **HL7 FHIR Genomics Reporting STU3 (`hl7.fhir.uv.genomics-reporting#3.0.0`)**. It encodes a patient's closed FHIR R4 pharmacogenomics card contents (`{ "bundle": Shc2PgxCpicBundle, "shlink"?: ShlInput }`) into a compact QR code and expands them deterministically — using an immutable embedded CPIC 2026-03 clinical knowledge table — into a closed FHIR R4 Genomics Reporting `collection` `Bundle` (`shc2-pgx-cpic-bundle`) with predicted phenotype (`LOINC#53040-2`) and actionable CPIC `therapeutic-implication` (`tbd-codes-cs#therapeutic-implication`) `Observation` resources at zero extra QR bytes.

`pgx-cpic` always emits the canonical card-contents envelope `{"bundle":<Bundle>}` (or `{"bundle":<Bundle>,"shlink":<ShLink>}` for summary-with-link cards) and guarantees bit-for-bit idempotence (`shc_encode(shc_decode(wire)) === wire`). Optional `codec-derived` phenotype and therapeutic-implication Observations may be omitted on primary-only inputs or included verbatim on decoded re-encode (where they are verified against the deterministic CPIC 2026-03 table).

- **Input/output contract:** [`model.d.ts`](./model.d.ts) and [`model.schema.json`](./model.schema.json)
- **Closed FHIR R4 profiles:** [`profiles/`](./profiles/) (`hl7.fhir.uv.genomics-reporting#3.0.0` derivatives)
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
| SHA-256 | `de560212c360ca16c2ace218dee4c70bbd75eeb7d667a86b0b51d821f0b94650` |
| Module size | `2,378,952` B (`1,719,224` B brotli) |
| Exports | `memory`, `shc_alloc`, `shc_decode`, `shc_encode`, `shc_info` |
| Declared max memory | unbounded |
| Canonical | `false` |
| FHIR version / Bundle type | `4.0.1` / `collection` |
| ABI | `0.2` (codec version `3.0.0`) |
| Preserve original IDs | `true` (baseline opt-out exception) |
| Samples | `5` |
<!-- /gen -->

The Rust core (`pgx_cpic_core`) is `#![no_std]` and `#![forbid(unsafe_code)]`, with zero floating-point instructions, zero host imports, and a link-time zero-panic guard.

## Embedded 14-Gene CPIC Clinical Table

| # | Gene | HGNC ID | Bit Width | Clinical Drugs Covered (RxNorm) |
|---:|---|---|---|---|
| 0 | `CYP2C19` | `HGNC:2621` | 4 bits (15 + escape) | clopidogrel (`32968`), voriconazole (`121243`), citalopram (`2556`), escitalopram (`321988`), sertraline (`36437`), omeprazole (`7646`) |
| 1 | `CYP2D6` | `HGNC:2625` | 5 bits (31 + escape) | codeine (`2670`), tramadol (`10689`), tamoxifen (`10324`), ondansetron (`26225`), amitriptyline (`704`) |
| 2 | `CYP2C9` | `HGNC:2623` | 4 bits (15 + escape) | warfarin (`11289`), phenytoin (`8183`), celecoxib (`140587`), siponimod (`2121085`) |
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
| 13 | `G6PD` | `HGNC:4057` | 2 bits (3 + escape) | rasburicase (`283821`), primaquine (`8687`) — acute hemolytic anemia |

Any diplotype outside a gene's built-in table (or any custom pharmacogene `CodeableConcept`, up to 16 per panel) is preserved losslessly through the escape path and the shared clinical string pool (`shc2-codec-kit::strpool`, `Deflate8k`), decoding to phenotype `Indeterminate` (`LOINC#LA11884-6`) with zero speculative therapeutic implications. Every synthesized phenotype and therapeutic-implication `Observation` carries the `codec-derived` provenance tag.

## Showcase Samples & Measurements

Five showcase panels live in [`examples/`](./examples/):

- `high-risk-multi`: 5-gene high-risk panel expanding 16 actionable CPIC therapeutic implications.
- `cardio-warfarin`: 4-gene cardiovascular/anticoagulation panel (`CYP2C19`, `CYP2C9`, `VKORC1`, `SLCO1B1`).
- `oncology-immuno`: 5-gene oncology/immunosuppressant panel (`DPYD`, `TPMT`, `NUDT15`, `UGT1A1`, `CYP3A5`).
- `all-normal-14`: Complete 14-gene normal panel expanding zero actionable therapeutic implications.
- `high-risk-hybrid-shl`: 14-gene high-risk panel carrying an embedded SMART Health Link (summary-with-link card) pointing to a full remote report.

<!-- gen:sizes:pgx-cpic -->
| Sample | Entries | FHIR JSON (B) | Raw DEFLATE (B) | DEFLATE QR L | Payload (B) | Card (B) | Ratio | QR (viewer) L / M |
|---|---:|---:|---:|---|---:|---:|---:|---|
| `high-risk-multi` | 29 | 54,670 | 4,061 | > Version 40 | 82 | 117 | 467.3× | Version 8-L / Version 9-M |
| `cardio-warfarin` | 22 | 38,860 | 3,102 | > Version 40 | 83 | 118 | 329.3× | Version 8-L / Version 9-M |
| `oncology-immuno` | 23 | 38,717 | 2,916 | > Version 40 | 84 | 119 | 325.4× | Version 8-L / Version 9-M |
| `all-normal-14` | 31 | 36,849 | 1,993 | Version 33-L | 100 | 135 | 273.0× | Version 8-L / Version 9-M |
| `high-risk-hybrid-shl` | 62 | 114,968 | 6,994 | > Version 40 | 235 | 270 | 425.8× | Version 11-L / Version 13-M |
<!-- /gen -->

## Build & Test

```bash
# Rebuild pgx-cpic.wasm (requires rustup stable + wasm32-unknown-unknown target)
bash codecs/pgx-cpic/rust/build.sh

# Run full audit, round-trip, clinical expansion, embedded-link, anti-tamper, canonicality, fuzz, and benchmark suite
bun test codecs/pgx-cpic/
```
