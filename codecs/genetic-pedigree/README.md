# `genetic-pedigree` — Multi-Generation Family Health History & Genetic Pedigree Codec

> Standing: Explanation · Codec overview

`genetic-pedigree` is a hash-addressed, canonical WebAssembly codec conforming to CODEC-ABI v0.2. It encodes a 3- to 4-generation family health history and genetic pedigree adjacency graph (`1..=48` individuals, with index `0` as the proband) into a compact QR code and decodes deterministically into a FHIR R4 `collection` `Bundle` composed of `Patient`, `Group`, `FamilyMemberHistory`, proband `Condition` and genetic variant `Observation` resources, plus optional `Practitioner` and `Organization` entries.

`genetic-pedigree` also supports **summary-with-link** cards via an optional embedded SMART Health Link (`shlink`), returning `{ bundle, shlink }` card contents when a link is present and a bare `Bundle` when absent. Both the encoder and decoder strictly enforce parent-graph acyclicity (DAG validation), member bounds, and byte-level canonicality.

- **Input model:** [`model.d.ts`](./model.d.ts)
- **Wire format (normative):** [`FORMAT.md`](./FORMAT.md)
- **FHIR R4 mapping (normative):** [`MAPPING.md`](./MAPPING.md)
- **Sample records:** [`examples/`](./examples/)
- **Checked test vectors:** [`vectors/`](./vectors/)

## Codec Identity

<!-- gen:codec-identity:genetic-pedigree -->
| Field | Value |
|---|---|
| Name | `genetic-pedigree` |
| Addressing | hash-addressed (`0x00 || sha256`) |
| Module | `codecs/genetic-pedigree/genetic-pedigree.wasm` |
| SHA-256 | `c31f9f1804476ba529eb37283614d53a20da19f2707d455dcc00adb32ee49300` |
| Module size | `88,970` B (`37,005` B brotli) |
| Exports | `memory`, `shc_alloc`, `shc_decode`, `shc_encode`, `shc_info` |
| Declared max memory | `256` pages (`16` MiB) |
| Canonical | `true` |
| FHIR version / Bundle type | `4.0.1` / `collection` |
| ABI | `0.2` (codec version `0.1.0`) |
| Samples | `4` |
<!-- /gen -->

The Rust core (`genetic_pedigree_core`) is `#![no_std]` and `#![forbid(unsafe_code)]`, with zero floating-point instructions, zero host imports, zero `table.*` opcodes, and a link-time zero-panic guard.

## Embedded Clinical Tables

- **23 `v3-RoleCode` relationships (`5` bits):** `self`, `mother`, `father`, `sister`, `brother`, `daughter`, `son`, `maternal-grandmother`, `maternal-grandfather`, `paternal-grandmother`, `paternal-grandfather`, `maternal-aunt`, `maternal-uncle`, `paternal-aunt`, `paternal-uncle`, `maternal-cousin`, `paternal-cousin`, `niece`, `nephew`, `half-sister`, `half-brother`, `partner`, and `other`. Default relation labels (e.g., `"Mother"`, `"Maternal Grandmother"`) elide to 2 bits without consuming string-pool space.
- **28 hereditary & chronic conditions (`5` bits):** 27 high-frequency hereditary cancer, cardiogenetic, metabolic, neurogenetic, and Mendelian disorders mapped to exact SNOMED CT (`http://snomed.info/sct`) codes, plus `"other"` for arbitrary custom conditions and optional `customLabel` subtypes.
- **31 ACMG hereditary genes (`5` bits + escape):** `BRCA1`, `BRCA2`, `PALB2`, `CHEK2`, `ATM`, `TP53`, `PTEN`, `CDH1`, `MLH1`, `MSH2`, `MSH6`, `PMS2`, `EPCAM`, `APC`, `MUTYH`, `MYBPC3`, `MYH7`, `TNNT2`, `LMNA`, `SCN5A`, `KCNQ1`, `KCNH2`, `FBN1`, `LDLR`, `APOB`, `PCSK9`, `HTT`, `CFTR`, `HBB`, `APOE`, and `STK11` hydrate exact HGNC (`http://www.genenames.org/geneId`) identifiers on decode; any other gene symbol escapes losslessly into the string pool.
- **Familial variant deduplication & `Deflate8k` string pool:** Repeated familial HGVS strings (such as `c.5266dupC` segregated across 8 relatives) compress to a single 1-bit back-reference, and all remaining text strings pack through `shc2-codec-kit::strpool` (`PoolProfile::Deflate8k`).

## Showcase Samples & Measurements

Four sample records live in [`examples/`](./examples/):

- `brca1-hboc-3gen`: 18-member, 3-generation hereditary breast and ovarian cancer pedigree with `BRCA1 c.5266dupC` segregation, monozygotic twin sister, negative-tested brother, obligate-carrier maternal grandmother, and an embedded SMART Health Link.
- `lynch-syndrome-4gen`: 22-member, 4-generation Lynch syndrome (`MSH2 c.942+3A>T`) colorectal and endometrial cancer pedigree spanning great-grandparents through proband/niece/nephew, including an adopted cousin and half-sister.
- `hcm-cardiomyopathy-family`: 14-member, 3-generation hypertrophic cardiomyopathy (`MYBPC3 p.Arg502Trp`) and sudden cardiac death family with dizygotic twins, custom `"other"` conditions, and an escape gene (`FLNC` VUS).
- `minimal-nuclear-trio`: Minimal 3-member proband + mother + father nuclear family health history.

<!-- gen:sizes:genetic-pedigree -->
| Sample | Entries | FHIR JSON (B) | Raw DEFLATE (B) | DEFLATE QR L | Payload (B) | Card (B) | Ratio | QR (viewer) L / M |
|---|---:|---:|---:|---|---:|---:|---:|---|
| `brca1-hboc-3gen` | 24 | 33,548 | 3,002 | > Version 40 | 540 | 575 | 58.3× | Version 17-L / Version 19-M |
| `lynch-syndrome-4gen` | 28 | 38,121 | 2,992 | > Version 40 | 505 | 540 | 70.6× | Version 16-L / Version 19-M |
| `hcm-cardiomyopathy-family` | 19 | 25,642 | 2,488 | Version 37-L | 408 | 443 | 57.9× | Version 15-L / Version 17-M |
| `minimal-nuclear-trio` | 4 | 4,128 | 826 | Version 21-L | 64 | 99 | 41.7× | Version 7-L / Version 8-M |
<!-- /gen -->

## Build & Test

```bash
# Rebuild genetic-pedigree.wasm (requires rustup stable + wasm32-unknown-unknown target)
bash codecs/genetic-pedigree/rust/build.sh

# Run full audit, round-trip, graph-cycle rejection, canonicality, vector, and fuzz suite
bun test codecs/genetic-pedigree/genetic-pedigree.test.ts
```
