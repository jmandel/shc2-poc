# `oncology-mcode` — Cancer Treatment, Biomarker & Survivorship Passport Codec

> Standing: Explanation · Codec overview

`oncology-mcode` is a hash-addressed, canonical WebAssembly codec conforming to CODEC-ABI v0.2 with direct closed FHIR R4 input and output. `shc_encode` accepts a closed `{ "bundle": Shc2OncologyMcodeBundle, "shlink"?: ShlInput }` envelope — encoding a portable oncology summary covering primary cancer diagnosis, AJCC TNM staging (`hasMember[]` T/N/M Observations), metastatic sites, performance status (ECOG/Karnofsky), somatic genomic variants and tumor markers, systemic therapy regimens (with cumulative cardiotoxic notes and immune checkpoint inhibitor alerts), radiation therapy courses (with `BodyStructure` target volumes), and cancer surgeries — and `shc_decode` deterministically expands the compact binary wire payload back into `{"bundle":<Bundle>}` or `{"bundle":<Bundle>,"shlink":<ShLink>}` conforming to **HL7 US mCODE STU4** (`hl7.fhir.us.mcode#4.0.0`), **HL7 US Core 6.1.0**, **HL7 Genomics Reporting 2.0.0**, and the closed derivative profile `https://lab.smarthealth.cards/StructureDefinition/shc2-oncology-mcode-bundle`, guaranteeing bit-for-bit idempotence (`shc_encode(shc_decode(wire)) === wire`).

Whenever a systemic therapy regimen carries an active immune checkpoint inhibitor alert, `shc_decode` deterministically emits an emergency FHIR `Flag` resource for immune-related adverse event (irAE) triage tagged `codec-derived`.

- **Input/output model:** [`model.d.ts`](./model.d.ts) ([`model.schema.json`](./model.schema.json))
- **Closed FHIR R4 profiles (FSH + compiled IG):** [`profiles/`](./profiles/)
- **Wire format (normative):** [`FORMAT.md`](./FORMAT.md)
- **FHIR R4 mapping (normative):** [`MAPPING.md`](./MAPPING.md)
- **Sample records:** [`examples/`](./examples/)
- **Checked test vectors:** [`vectors/`](./vectors/)

## Codec Identity

<!-- gen:codec-identity:oncology-mcode -->
| Field | Value |
|---|---|
| Name | `oncology-mcode` |
| Addressing | hash-addressed (`0x00 || sha256`) |
| Module | `codecs/oncology-mcode/oncology-mcode.wasm` |
| SHA-256 | `888a7699fdb4c13c173ea9f4749b56841dd3c18e9f3f3c2d765caabb9daedd48` |
| Module size | `2,431,628` B (`1,736,356` B brotli) |
| Exports | `memory`, `shc_alloc`, `shc_decode`, `shc_encode`, `shc_info` |
| Declared max memory | unbounded |
| Canonical | `false` |
| FHIR version / Bundle type | `4.0.1` / `collection` |
| ABI | `0.2` (codec version `3.0.0`) |
| Preserve original IDs | `true` (baseline opt-out exception) |
| Samples | `5` |
<!-- /gen -->

The Rust core (`oncology_mcode_core`) is `#![no_std]` and `#![forbid(unsafe_code)]`, with zero floating-point instructions, zero host imports, and a link-time zero-panic guard.

## Embedded Clinical Tables

- **24 Primary Cancer Sites + `CodeableConcept` Escape** (`5`-bit code): 23 major solid and hematologic malignancies (`breast`, `lung-nsclc`, `lung-sclc`, `colorectal`, `prostate`, `melanoma`, `pancreatic`, `ovarian`, `endometrial`, `bladder`, `renal`, `thyroid`, `lymphoma-dlbcl`, `lymphoma-hodgkin`, `leukemia-aml`, `leukemia-cll`, `myeloma`, `glioblastoma`, `head-neck`, `gastric`, `esophageal`, `hepatocellular`, `sarcoma`), `"other"`, or a lossless FHIR R4 `CodeableConcept` escape, hydrating verified SNOMED CT, ICD-10-CM, and body-structure codes automatically.
- **mCODE 4.0.0 Staging & Clinical ValueSets:** Emits `mcode-tnm-stage-group` with `hasMember[]` referencing individual `mcode-tnm-primary-tumor-category`, `mcode-tnm-regional-nodes-category`, and `mcode-tnm-distant-metastases-category` Observations using AJCC 8th-edition SNOMED CT codes. Covers all 6 `condition-clinical` statuses, all 7 non-erroneous `medication-statement-status` codes (`entered-in-error` excluded by profile), `mcode-laterality-qualifier-vs`, and lossless `CodeableConcept` escapes (`{ coding?, text? }`) on diagnosis, body site, stage group, T/N/M categories, staging method, tumor marker status, therapy intent, status reason, radiotherapy modality/technique, and surgical margins.
- **20 Somatic & Molecular Biomarkers** (`5`-bit code + custom escape): Cleanly partitioned into `mcode-genomic-variant` (`LOINC#69548-6`, `LL1971-2` value, `gene-studied` `LOINC#48018-6` HGNC gene ID, variant annotation in `note[0].text`) for `EGFR`, `ALK`, `KRAS`, `BRAF`, `BRCA1`, `BRCA2`, `NTRK`, `ROS1`, `RET`, `MET`, `PIK3CA`, `TP53`, `IDH1`, `MGMT`, and `mcode-tumor-marker-test` (`LOINC#85337-4` ER, `85339-0` PR, `48676-1` HER2, `85147-7` PD-L1, `81695-9` MSI, `94076-7` TMB).
- **9 Built-in Metastatic Sites** (`4`-bit code + custom escape): `bone`, `liver`, `brain`, `lung`, `adrenal`, `lymph-node`, `pleura`, `peritoneum`, and `skin`, hydrating secondary neoplasm ICD-10-CM and SNOMED CT body-site codings.
- **Exact Integer Radiation Dosimetry:** Radiation total doses are stored as exact integer centigray (`1..=50000` cGy), emitted in `UCUM#cGy` on `mcode-radiotherapy-dose-delivered-to-volume` per `hl7.fhir.us.mcode#4.0.0`'s `patternQuantity`, paired with a `mcode-radiotherapy-volume` `BodyStructure` and formatted deterministically into decimal `Gy` in `Procedure.note` without floating-point arithmetic.

## Showcase Samples & Measurements

Four showcase sample records live in [`examples/`](./examples/) as closed `{ "bundle", "shlink"? }` envelopes:

- `nsclc-egfr-targeted`: Stage IVA EGFR `p.L858R` lung adenocarcinoma with `hasMember[]` clinical TNM staging, brain/bone metastases, active osimertinib, prior chemo-immunotherapy (with emergency irAE `Flag`), cranial SBRT (`27 Gy` / `2700 cGy` in 3 fx + `BodyStructure` volume), and an embedded SMART Health Link to the full NGS genomics panel and tumor board packet.
- `breast-cancer-survivorship`: Stage IIA ER+/PR+/HER2- invasive ductal carcinoma in remission, left lumpectomy (`R0`), completed AC-T with cumulative doxorubicin `240 mg/m2` cardiotoxicity note, whole-breast IMRT (`50 Gy` / `5000 cGy` in 25 fx + `BodyStructure` volume), and active adjuvant letrozole.
- `colorectal-msi-h-immunotherapy`: Stage IIIB MSI-H / BRAF `p.V600E` right-sided colon adenocarcinoma, laparoscopic right hemicolectomy (`R0`), prior FOLFOX stopped for toxicity, and active pembrolizumab with an emergency irAE `Flag`.
- `minimal-early-prostate`: Minimal Stage IA prostate adenocarcinoma (`cT1c cN0 cM0`) with ECOG 0 on active surveillance.

<!-- gen:sizes:oncology-mcode -->
| Sample | Entries | FHIR JSON (B) | Raw DEFLATE (B) | DEFLATE QR L | Payload (B) | Card (B) | Ratio | QR (viewer) L / M |
|---|---:|---:|---:|---|---:|---:|---:|---|
| `mcode-jenny-m-hybrid-shl` | 24 | 20,166 | 3,017 | > Version 40 | 760 | 795 | 25.4× | Version 20-L / Version 23-M |
| `nsclc-egfr-targeted` | 22 | 18,695 | 3,203 | > Version 40 | 610 | 645 | 29.0× | Version 18-L / Version 21-M |
| `breast-cancer-survivorship` | 19 | 15,006 | 2,675 | Version 39-L | 525 | 560 | 26.8× | Version 17-L / Version 19-M |
| `colorectal-msi-h-immunotherapy` | 17 | 13,132 | 2,545 | Version 38-L | 447 | 482 | 27.2× | Version 16-L / Version 18-M |
| `minimal-early-prostate` | 7 | 5,726 | 1,169 | Version 25-L | 155 | 190 | 30.1× | Version 10-L / Version 11-M |
<!-- /gen -->

## Build & Test

```bash
# Rebuild oncology-mcode.wasm (requires rustup stable + wasm32-unknown-unknown target)
bash codecs/oncology-mcode/rust/build.sh

# Run full audit, round-trip, clinical mapping, budget, viewer XSS, vector, profile, and fuzz suites
bun test codecs/oncology-mcode/

# Full HL7 Validator >= 7.0 conformance check (offline closed profiles + online tx.fhir.org mCODE 4.0.0)
FHIR_VALIDATOR_JAR=/path/to/validator_cli.jar bun tools/check-profiles.ts oncology-mcode --compile --tx online
```
