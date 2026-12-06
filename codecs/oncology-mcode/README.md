# `oncology-mcode` — Cancer Treatment, Biomarker & Survivorship Passport Codec

> Standing: Explanation · Codec overview

`oncology-mcode` is a hash-addressed, canonical WebAssembly codec conforming to CODEC-ABI v0.2. It encodes a portable oncology summary — primary cancer diagnosis, AJCC TNM staging, metastatic sites, performance status (ECOG/Karnofsky), somatic and molecular biomarkers, systemic therapy regimens (including cumulative cardiotoxic notes and immune checkpoint inhibitor alerts), radiation therapy courses, and cancer surgeries — into a compact QR code and expands it deterministically into a FHIR R4 `collection` `Bundle` aligned with HL7 mCODE (`hl7.fhir.us.mcode`), CodeX Radiation Therapy, and the HL7 Genomics Reporting Implementation Guide.

`oncology-mcode` also supports **summary-with-link** cards via an optional embedded SMART Health Link (`shlink`), returning `{ bundle, shlink }` card contents when a link is present and a bare `Bundle` when absent. Whenever a systemic therapy regimen sets `immunotherapyAlert: true`, `shc_decode` deterministically synthesizes an active emergency FHIR `Flag` resource for immune-related adverse event (irAE) triage tagged `codec-derived`.

- **Input model:** [`model.d.ts`](./model.d.ts)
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
| SHA-256 | `a250c9b4b37240f222d9d6beee4fce49b98a56f4d88b38a9ce52d445551544af` |
| Module size | `111,367` B (`44,328` B brotli) |
| Exports | `memory`, `shc_alloc`, `shc_decode`, `shc_encode`, `shc_info` |
| Declared max memory | `256` pages (`16` MiB) |
| Canonical | `true` |
| FHIR version / Bundle type | `4.0.1` / `collection` |
| ABI | `0.2` (codec version `0.1.0`) |
| Samples | `4` |
<!-- /gen -->

The Rust core (`oncology_mcode_core`) is `#![no_std]` and `#![forbid(unsafe_code)]`, with zero floating-point instructions, zero host imports, and a link-time zero-panic guard.

## Embedded Clinical Tables

- **24 Primary Cancer Sites + `CodeableConcept` Escape** (`5`-bit code): 23 major solid and hematologic malignancies (`breast`, `lung-nsclc`, `lung-sclc`, `colorectal`, `prostate`, `melanoma`, `pancreatic`, `ovarian`, `endometrial`, `bladder`, `renal`, `thyroid`, `lymphoma-dlbcl`, `lymphoma-hodgkin`, `leukemia-aml`, `leukemia-cll`, `myeloma`, `glioblastoma`, `head-neck`, `gastric`, `esophageal`, `hepatocellular`, `sarcoma`), `"other"`, or a lossless FHIR R4 `CodeableConcept` escape (`site` + optional `bodySite`), hydrating default SNOMED CT, ICD-10-CM, and body-structure codes automatically unless overridden.
- **Complete FHIR R4 Required ValueSets & `CodeableConcept` Escapes:** Covers all 6 `condition-clinical` statuses (`active`, `recurrence`, `relapse`, `inactive`, `remission`, `resolved`), all 8 `medication-statement-status` codes (`active`, `completed`, `entered-in-error`, `intended`, `stopped`, `on-hold`, `unknown`, `not-taken`) paired with `statusReason`, 15 biomarker statuses (including `wild-type`, `methylated`, `unmethylated`, `mss`, `dmmr`, `pmmr`), and lossless `CodeableConcept` escapes (`{ coding?, text? }`) on `site`, `bodySite`, `laterality`, `stageGroup`, `biomarkers[].status`, `regimens[].intent`, `regimens[].statusReason`, `radiation[].modality`, and `surgeries[].margins`.
- **20 Somatic & Molecular Biomarkers** (`5`-bit code + custom escape): `EGFR`, `ALK`, `KRAS`, `BRAF`, `BRCA1`, `BRCA2`, `ERBB2/HER2`, `ER`, `PR`, `PD-L1`, `MSI`, `TMB`, `NTRK`, `ROS1`, `RET`, `MET`, `PIK3CA`, `TP53`, `IDH1`, and `MGMT`, hydrating HGNC gene identifiers and biomarker-specific LOINC codes (`69548-6`, `85337-4`, `85339-0`, `48676-1`, `85147-7`, `81695-9`, `94076-7`).
- **9 Built-in Metastatic Sites** (`4`-bit code + custom escape): `bone`, `liver`, `brain`, `lung`, `adrenal`, `lymph-node`, `pleura`, `peritoneum`, and `skin`, hydrating secondary neoplasm ICD-10-CM and SNOMED CT body-site codings.
- **Exact Integer Radiation Dosimetry:** Radiation total doses are stored as exact integer centigray (`1..=50000` cGy) and formatted deterministically into `Gy` without floating-point arithmetic.

## Showcase Samples & Measurements

Four showcase sample records live in [`examples/`](./examples/):

- `nsclc-egfr-targeted`: Stage IVA EGFR `p.L858R` lung adenocarcinoma with brain/bone metastases, active osimertinib, prior chemo-immunotherapy (synthesizing an emergency irAE `Flag`), cranial SBRT (`27 Gy` / 3 fx), and an embedded SMART Health Link to the full NGS genomics panel and tumor board packet.
- `breast-cancer-survivorship`: Stage IIA ER+/PR+/HER2- invasive ductal carcinoma in remission, left lumpectomy (`R0`), completed AC-T with cumulative doxorubicin `240 mg/m2` cardiotoxicity note, whole-breast IMRT (`50 Gy` / 25 fx), and active adjuvant letrozole.
- `colorectal-msi-h-immunotherapy`: Stage IIIB MSI-H / BRAF `p.V600E` right-sided colon adenocarcinoma, laparoscopic right hemicolectomy (`R0`), prior FOLFOX stopped for toxicity, and active pembrolizumab with an emergency irAE `Flag`.
- `minimal-early-prostate`: Minimal Stage IA prostate adenocarcinoma (`cT1c cN0 cM0`) with ECOG 0 on active surveillance.

<!-- gen:sizes:oncology-mcode -->
| Sample | Entries | FHIR JSON (B) | Raw DEFLATE (B) | DEFLATE QR L | Payload (B) | Card (B) | Ratio | QR (viewer) L / M |
|---|---:|---:|---:|---|---:|---:|---:|---|
| `nsclc-egfr-targeted` | 18 | 16,429 | 2,940 | > Version 40 | 371 | 406 | 40.5× | Version 14-L / Version 16-M |
| `breast-cancer-survivorship` | 15 | 13,425 | 2,481 | Version 37-L | 356 | 391 | 34.3× | Version 14-L / Version 16-M |
| `colorectal-msi-h-immunotherapy` | 14 | 11,226 | 2,352 | Version 36-L | 284 | 319 | 35.2× | Version 12-L / Version 14-M |
| `minimal-early-prostate` | 4 | 3,474 | 983 | Version 23-L | 76 | 111 | 31.3× | Version 7-L / Version 8-M |
<!-- /gen -->

## Build & Test

```bash
# Rebuild oncology-mcode.wasm (requires rustup stable + wasm32-unknown-unknown target)
bash codecs/oncology-mcode/rust/build.sh

# Run full audit, round-trip, clinical mapping, embedded-link, canonicality, vector, and fuzz suite
bun test codecs/oncology-mcode/oncology-mcode.test.ts

# Strict TypeScript check on the normative model definition
bunx tsc --noEmit --skipLibCheck --strict codecs/oncology-mcode/model.d.ts
```
