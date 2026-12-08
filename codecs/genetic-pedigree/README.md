# `genetic-pedigree` — Multi-Generation Family Health History & Genetic Pedigree Codec

> Standing: Explanation · Codec overview

`genetic-pedigree` is a hash-addressed, canonical WebAssembly codec conforming to CODEC-ABI v0.2. It encodes a closed FHIR R4 `collection` `Bundle` representing a 3- to 4-generation family health history and genetic pedigree adjacency graph (`1..=48` individuals, with index `0` as the proband) inside the canonical card-contents envelope `{ "bundle": Shc2GeneticPedigreeBundle, "shlink"?: ShlInput }`, and decodes deterministically back into `{ "bundle": <Bundle> }` or `{ "bundle": <Bundle>, "shlink": <ShLink> }` with bit-for-bit idempotence (`shc_encode(shc_decode(wire)) === wire`).

Every emitted Bundle and resource asserts a closed FHIR R4 `StructureDefinition` profile under `https://lab.smarthealth.cards/StructureDefinition/shc2-genetic-pedigree-*` (covering `Patient`, `Group`, `FamilyMemberHistory`, proband `Condition`, proband genetic variant `Observation` / LOINC `69548-6`, and optional `Practitioner` and `Organization`). Both the encoder and decoder strictly enforce parent-graph acyclicity (DAG validation), FHIR R4 `fhs-1` (`born` vs `age` exclusivity), `age-1` (`1..=120` yr), closed extension allowlists, and byte-level canonicality.

- **Input/output model:** [`model.d.ts`](./model.d.ts) / [`model.schema.json`](./model.schema.json)
- **Closed FHIR R4 profiles:** [`profiles/`](./profiles/)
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
| SHA-256 | `cf0cc6d2bab85f07cab3faed409574d18b4d23ee99c9588aa2515bb0a628712a` |
| Module size | `2,408,563` B (`1,728,888` B brotli) |
| Exports | `memory`, `shc_alloc`, `shc_decode`, `shc_encode`, `shc_info` |
| Declared max memory | unbounded |
| Canonical | `false` |
| FHIR version / Bundle type | `4.0.1` / `collection` |
| ABI | `0.2` (codec version `3.0.0`) |
| Preserve original IDs | `true` (baseline opt-out exception) |
| Samples | `4` |
<!-- /gen -->

The Rust core (`genetic_pedigree_core`) is `#![no_std]` and `#![forbid(unsafe_code)]`, with zero floating-point instructions, zero host imports, zero `table.*` opcodes, and a link-time zero-panic guard.

## Embedded Clinical Tables

- **23 `v3-RoleCode` relationships (`5` bits + `CodeableConcept` escape):** `ONESELF` (proband only), `MTH`, `FTH`, `SIS`, `BRO`, `DAUC`, `SONC`, `MGRMTH`, `MGRFTH`, `PGRMTH`, `PGRFTH`, `MAUNT`, `MUNCLE`, `PAUNT`, `PUNCLE`, `MCOUSN`, `PCOUSN`, `NIECE`, `NEPHEW`, `HSIS`, `HBRO`, `SIGOTHR`, and `FAMMEMB`. Default display labels (e.g., `"Mother"`, `"Maternal Grandmother"`) elide to 2 bits without consuming string-pool space.
- **28 hereditary & chronic conditions (`5` bits + `CodeableConcept` escape):** 27 high-frequency hereditary cancer, cardiogenetic, metabolic, neurogenetic, and Mendelian disorders mapped to exact SNOMED CT (`http://snomed.info/sct`) codes, plus a text-only custom slot and full lossless `CodeableConcept` escapes (ICD-10-CM, MONDO, OMIM, etc.).
- **31 ACMG hereditary genes (`5` bits + escape):** `BRCA1`, `BRCA2`, `PALB2`, `CHEK2`, `ATM`, `TP53`, `PTEN`, `CDH1`, `MLH1`, `MSH2`, `MSH6`, `PMS2`, `EPCAM`, `APC`, `MUTYH`, `MYBPC3`, `MYH7`, `TNNT2`, `LMNA`, `SCN5A`, `KCNQ1`, `KCNH2`, `FBN1`, `LDLR`, `APOB`, `PCSK9`, `HTT`, `CFTR`, `HBB`, `APOE`, and `STK11` hydrate exact HGNC (`http://www.genenames.org/geneId`) identifiers on decode; any other gene symbol escapes losslessly into the string pool.
- **Familial variant deduplication & `Deflate8k` string pool:** Repeated familial HGVS strings (such as `c.5266dupC` segregated across 8 relatives) compress to a single 1-bit back-reference, and all remaining text strings pack through `shc2-codec-kit::strpool` (`PoolProfile::Deflate8k`).

## Showcase Samples & Measurements

Four sample card-contents files live in [`examples/`](./examples/):

- `brca1-hboc-3gen`: 18-member, 3-generation hereditary breast and ovarian cancer pedigree with `BRCA1 c.5266dupC` segregation, monozygotic twin sister, negative-tested brother, obligate-carrier maternal grandmother, and an embedded SMART Health Link.
- `lynch-syndrome-4gen`: 22-member, 4-generation Lynch syndrome (`MSH2 c.942+3A>T`) colorectal and endometrial cancer pedigree spanning great-grandparents through proband/niece/nephew, including an adopted cousin and half-sister.
- `hcm-cardiomyopathy-family`: 14-member, 3-generation hypertrophic cardiomyopathy (`MYBPC3 p.Arg502Trp`) and sudden cardiac death family with dizygotic twins, custom text-only conditions, and an escape gene (`FLNC` VUS).
- `minimal-nuclear-trio`: Minimal 3-member proband + mother + father nuclear family health history.

<!-- gen:sizes:genetic-pedigree -->
| Sample | Entries | FHIR JSON (B) | Raw DEFLATE (B) | DEFLATE QR L | Payload (B) | Card (B) | Ratio | QR (viewer) L / M |
|---|---:|---:|---:|---|---:|---:|---:|---|
| `brca1-hboc-3gen` | 24 | 32,040 | 2,903 | > Version 40 | 661 | 696 | 46.0× | Version 19-L / Version 22-M |
| `lynch-syndrome-4gen` | 28 | 36,542 | 2,888 | > Version 40 | 568 | 603 | 60.6× | Version 18-L / Version 20-M |
| `hcm-cardiomyopathy-family` | 19 | 24,794 | 2,424 | Version 37-L | 459 | 494 | 50.2× | Version 16-L / Version 18-M |
| `minimal-nuclear-trio` | 4 | 4,238 | 848 | Version 21-L | 103 | 138 | 30.7× | Version 8-L / Version 9-M |
<!-- /gen -->

## Build & Test

```bash
# Rebuild genetic-pedigree.wasm (requires rustup stable + wasm32-unknown-unknown target)
bash codecs/genetic-pedigree/rust/build.sh

# Run full audit, round-trip, closed FHIR profile, graph-cycle, canonicality, vector, and fuzz suites
bun test codecs/genetic-pedigree/
```
