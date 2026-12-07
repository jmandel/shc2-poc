# `oncology-mcode` FHIR R4 Mapping

> Standing: Normative · FHIR mapping

This document specifies the deterministic closed FHIR R4 `Bundle` and optional embedded SMART Health Link card contents accepted by `shc_encode` and emitted by `shc_decode` for `oncology-mcode` (source: `rust/core/src/bundle.rs`, `json.rs`, `tables.rs`, and `profiles/input/fsh/`).

## 1. Input & Output Contract

- **`shc_encode` input:** Strictly closed UTF-8 JSON object `{"bundle":<Shc2OncologyMcodeBundle>}` or `{"bundle":<Shc2OncologyMcodeBundle>,"shlink":<ShlInput>}`. Bare `Bundle` objects, empty `{}`, link-only envelopes, unknown keys, duplicate keys, `contained` resources, primitive extensions, unauthorized extensions, `entered-in-error` statuses, dangling references, and unsupported resource types are rejected with `MALFORMED`.
- **`shc_decode` output:** Always minified UTF-8 JSON with fixed key order and zero floating-point formatting:
  - Without `shlink`: `{"bundle":<Bundle>}`
  - With `shlink`: `{"bundle":<Bundle>,"shlink":{"url":...,"key":...[,"exp":...][,"flag":...][,"label":...]}}`
- **Bit-for-bit idempotence:** For every valid wire payload `w`, `shc_encode(shc_decode(w)) === w`.
- **Entry addressing:** `shc_encode` accepts `resource:N`, `urn:uuid:...`, and `Type/id` internal references and optional `Bundle.identifier` / `Bundle.timestamp` (folded cleanly on decode). `shc_decode` emits sequential `fullUrl: "resource:N"` (`N = 0, 1, ...`), `resource.id = "<N>"`, and `"resource:N"` references throughout.

## 2. Bundle Entry Order & Closed Profiles

Every decoded resource declares its closed derivative `meta.profile` URL (`https://lab.smarthealth.cards/StructureDefinition/shc2-oncology-mcode-*`), whose `Parent` is the corresponding **HL7 US mCODE STU4** (`hl7.fhir.us.mcode#4.0.0`) or FHIR R4 profile. Resources are emitted in strict sequential order:

| Order | Resource | Closed Profile (`shc2-oncology-mcode-*`) | Upstream Base (`hl7.fhir.us.mcode#4.0.0` / R4) | `codec-derived` tag? |
|---:|---|---|---|---|
| 1 | `Patient` (`resource:0`) | `shc2-oncology-mcode-patient` | `mcode-cancer-patient` (`us-core-patient#6.1.0`) | No |
| 2 *(opt.)* | `Practitioner` | `shc2-oncology-mcode-practitioner` | `Practitioner` | No |
| 3 *(opt.)* | `Organization` | `shc2-oncology-mcode-organization` | `Organization` | No |
| 4 | `Condition` (`primaryIdx`) | `shc2-oncology-mcode-primary-cancer-condition` | `mcode-primary-cancer-condition` | No |
| 5 *(opt.)* | `Observation` | `shc2-oncology-mcode-tnm-stage-group` OR `shc2-oncology-mcode-cancer-stage` | `mcode-tnm-stage-group` / `mcode-cancer-stage` | No |
| 5a *(opt.)* | `Observation` | `shc2-oncology-mcode-tnm-primary-tumor` | `mcode-tnm-primary-tumor-category` | No |
| 5b *(opt.)* | `Observation` | `shc2-oncology-mcode-tnm-regional-nodes` | `mcode-tnm-regional-nodes-category` | No |
| 5c *(opt.)* | `Observation` | `shc2-oncology-mcode-tnm-distant-metastases` | `mcode-tnm-distant-metastases-category` | No |
| 6 *(0..8)* | `Condition` | `shc2-oncology-mcode-secondary-cancer-condition` | `mcode-secondary-cancer-condition` | No |
| 6b *(opt.)* | `Observation` | `shc2-oncology-mcode-cancer-disease-status` | `mcode-cancer-disease-status` | No |
| 7 *(opt.)* | `Observation` | `shc2-oncology-mcode-ecog-performance-status` | `mcode-ecog-performance-status` | No |
| 8 *(opt.)* | `Observation` | `shc2-oncology-mcode-karnofsky-performance-status` | `mcode-karnofsky-performance-status` | No |
| 9 *(0..24)* | `Observation` | `shc2-oncology-mcode-genomic-variant` / `tumor-marker-test` | `mcode-genomic-variant` / `mcode-tumor-marker-test` | No |
| 10 *(0..12)* | `MedicationStatement` | `shc2-oncology-mcode-medication-statement` | `MedicationStatement` + `mcode-procedure-intent` | No |
| 10b *(cond.)* | `Flag` *(after regimen)* | `shc2-oncology-mcode-immunotherapy-flag` | `Flag` | **Yes** |
| 11a *(0..6)* | `BodyStructure` | `shc2-oncology-mcode-radiotherapy-volume` | `mcode-radiotherapy-volume` | No |
| 11b *(0..6)* | `Procedure` | `shc2-oncology-mcode-radiotherapy-course-summary` | `mcode-radiotherapy-course-summary` | No |
| 12 *(0..6)* | `Procedure` | `shc2-oncology-mcode-surgical-procedure` | `mcode-cancer-related-surgical-procedure` | No |

## 3. Resource Details

### 3.1 `Patient`, `Practitioner`, and `Organization`

- **`Patient` (`resource:0`):** `identifier[0]` (`system` + `value`, required by `us-core-patient#6.1.0`), `name[0]` (`family` + `given[1..6]`), `gender` (`male` | `female` | `other` | `unknown`, required by `us-core-patient#6.1.0`), `birthDate`, and optional `managingOrganization` pointing to `Organization` when present.
- **`Practitioner` (optional, separate resource):** `name[0].text` and optional `telecom[0]` (`system: "phone"`).
- **`Organization` (optional, separate resource):** `name` and optional `telecom[0]` (`system: "phone"`).
- **`Condition.recorder`:** Points ONLY to `Practitioner` (FHIR R4 restricts `Condition.recorder` to `Practitioner | PractitionerRole | Patient | RelatedPerson` and forbids `Organization`). `Flag.author` points to `Practitioner` if present, otherwise `Organization` if present.

### 3.2 Primary Cancer `Condition` (`primaryIdx`)

- `extension`: optional `mcode-histology-morphology-behavior` (`0..1`, `valueCodeableConcept`, e.g. `SNOMED#82711006` *Infiltrating duct carcinoma*).
- `clinicalStatus`: `http://terminology.hl7.org/CodeSystem/condition-clinical` (`active` | `recurrence` | `relapse` | `inactive` | `remission` | `resolved`).
- `verificationStatus`: `confirmed`; `category`: `problem-list-item`.
- `code`: Built-in site SNOMED CT + ICD-10-CM codings with histology/default text, or verbatim `CodeableConcept` escape (`1..=4` codings and/or `text`).
- `bodySite`: Built-in SNOMED CT body structure or verbatim `CodeableConcept` escape, with optional `mcode-laterality-qualifier` extension bound to `mcode-laterality-qualifier-vs` (`7771000` Left, `24028007` Right, `51440002` Right and left, `399488007` Midline).
- `onsetDateTime`: `diagnosisDate`; optional `recorder` -> `Practitioner`; optional `stage[0]` (`summary` + `assessment[0]` -> TNM Stage Group OR non-TNM Cancer Stage Observation).

### 3.3 TNM Stage Group (`hasMember[]`) & Non-TNM Cancer Stage `Observation`s

- **Stage Group (`mcode-tnm-stage-group`):** `status: "final"`, `code`: `SNOMED#399537006` (clinical) or `SNOMED#399588009` (pathologic), `subject: resource:0`, `focus[0]: resource:<primaryIdx>`, optional `effectiveDateTime`, `valueCodeableConcept` (AJCC SNOMED `descendent-of 1222592004` or verbatim `CodeableConcept`), `method` (`SNOMED#897275008` *American Joint Committee on Cancer, Cancer Staging Manual, 8th edition neoplasm staging system* or custom `CodeableConcept`), and `hasMember[]` referencing the individual T, N, and M category Observations. `Observation.component[]` is forbidden on TNM observations.
- **Primary Tumor (`mcode-tnm-primary-tumor-category`):** `SNOMED#399504009` (clinical) or `384625004` (pathologic), `valueCodeableConcept` (`cT*`/`pT*` SNOMED or text), `method`.
- **Regional Nodes (`mcode-tnm-regional-nodes-category`):** `SNOMED#399534004` (clinical) or `371494008` (pathologic), `valueCodeableConcept` (`cN*`/`pN*`), `method`.
- **Distant Metastases (`mcode-tnm-distant-metastases-category`):** `SNOMED#399387003` (clinical) or `371497001` (pathologic), `valueCodeableConcept` (`cM*`/`pM*`), `method`.
- **Non-TNM Cancer Stage (`mcode-cancer-stage`, mutually exclusive with TNM):** `status: "final"`, `category`: `observation-category#exam`, `code` (non-TNM staging code such as FIGO/Ann Arbor/Rai/Binet/ISS), `subject: resource:0`, `focus[0]: resource:<primaryIdx>`, optional `effectiveDateTime`, `valueCodeableConcept`, optional `method`.

### 3.4 Secondary / Metastatic `Condition`s (`0..8`) & Cancer Disease Status (`0..1`)

- **Secondary Cancer (`mcode-secondary-cancer-condition`):** `extension`: `http://hl7.org/fhir/StructureDefinition/condition-related` pointing to `resource:<primaryIdx>`; `clinicalStatus`: full `condition-clinical` ValueSet (`active` | `recurrence` | `relapse` | `inactive` | `remission` | `resolved`); `code`: `SNOMED#128462008` (*Metastatic malignant neoplasm*) + built-in secondary ICD-10-CM (`C78.x`/`C79.x`) when built-in; `bodySite[0]` with SNOMED CT body structure + site text.
- **Cancer Disease Status (`mcode-cancer-disease-status`):** `status: "final"`, optional `0..4` `mcode-cancer-disease-status-evidence-type` extensions, `code`: `LOINC#97509-4` (*Cancer Disease Progression*), `subject: resource:0`, `focus[0]: resource:<primaryIdx>`, optional `effectiveDateTime`, `valueCodeableConcept` (`mcode-condition-status-trend-vs`: `SNOMED#268910001` improved, `359746009` stable, `271299001` worsened, `709137006` undetermined, or verbatim `CodeableConcept`).

### 3.5 Performance Status `Observation`s (ECOG & Karnofsky)

- **ECOG (`mcode-ecog-performance-status`):** `status: "final"`, `category`: `observation-category#exam` (satisfying `us-core-clinical-result-observation-category#6.1.0`), `code`: `LOINC#89247-1`, `valueInteger`: `0..=4`, `interpretation[0]`: exact `LOINC#LA9622-7`..`LA9626-8` (`http://loinc.org/vs/LL529-9`), optional `effectiveDateTime`.
- **Karnofsky (`mcode-karnofsky-performance-status`):** `status: "final"`, `category`: `observation-category#exam`, `code`: `LOINC#89243-0`, `valueInteger`: `10..=100` (step `10`), optional `effectiveDateTime`.

### 3.6 Genomic Variant vs Tumor Marker `Observation`s (`0..24` combined)

- **Genomic Variant (`mcode-genomic-variant`):** `status: "final"`, `category`: `laboratory`, `code`: `LOINC#69548-6` (*Genetic variant assessment*) + `text: "<gene>"`, `focus[0]`: `resource:<primaryIdx>`, `valueCodeableConcept`: required `http://loinc.org/vs/LL1971-2` (`LA9633-4` Present, `LA9634-2` Absent, `LA11884-6` Indeterminate, `LA18198-4` No call) + optional status text, `component[gene-studied]` (`LOINC#48018-6`, `http://www.genenames.org` `HGNC:*`), optional `note[0].text` (variant/HGVS detail).
- **Tumor Marker Test (`mcode-tumor-marker-test`):** `status: "final"`, `category`: `laboratory`, `code`: specific `mcode-tumor-marker-test-vs` LOINC (`85337-4` ER, `85339-0` PR, `48676-1` HER2, `85147-7` PD-L1, `81695-9` MSI, `94076-7` TMB, or custom `CodeableConcept`), `focus[0]`: `resource:<primaryIdx>`, `valueCodeableConcept` (verified LOINC/SNOMED/NCIt coding or verbatim `CodeableConcept`) **OR** exact-decimal `valueQuantity` (`Shc2OncologyMcodeQuantity`, e.g. Oncotype DX recurrence score, TMB mut/Mb, PSA), optional `interpretation[0]` (`CodeableConcept`), optional `note[0].text`.

### 3.7 Systemic Therapy `MedicationStatement` & Emergency Immunotherapy `Flag`

- **`MedicationStatement`:** `mcode-procedure-intent` extension (SNOMED CT intent or verbatim `CodeableConcept`), `status` constrained by `@profile-fixed` ValueSet `Shc2OncologyMcodeTherapyStatusVS` (`active` | `completed` | `intended` | `stopped` | `on-hold` | `unknown` | `not-taken` — **explicitly excluding `entered-in-error`** so erroneous systemic therapy entries are never carried on a patient emergency card), optional `statusReason[0]` (`SNOMED#407563006` `toxicity`, `271299001` `progression`, `182895007` `patient-preference`, `182992009` `completed-protocol`, `385655000` `surgical-pause`, or verbatim `CodeableConcept`), `medicationCodeableConcept`, `effectivePeriod`, `reasonReference` -> `resource:<primaryIdx>`, and `note[]` for cycle counts (`Cycles completed: ...`) and cumulative cardiotoxic exposure (`Cardiotoxic cumulative dose: ...`).
- **Derived Emergency `Flag` (emitted immediately after each regimen with an active irAE alert):**
  - `meta.tag`: `[{"system":"https://lab.smarthealth.cards/CodeSystem/codec-provenance","code":"codec-derived","display":"Synthesized by deterministic WASM codec for immune checkpoint inhibitor safety"}]`
  - `status: "active"`, `category`: `drug` (`flag-category`), `code`: `SNOMED#76334006` (*Immunological therapy*) with emergency irAE triage text naming the regimen, `subject: resource:0`, `period`: regimen dates, optional `author` -> `Practitioner` or `Organization`.
  - On `shc_encode`, any supplied `codec-derived` `Flag` is strictly verified against the corresponding regimen (exact subject, author, period, code, and alert text); tampered `Flag`s are rejected with `MALFORMED`.

### 3.8 Radiotherapy Courses (`BodyStructure` + `Procedure`) & Cancer Surgeries (`Procedure`)

- **Radiotherapy Volume (`mcode-radiotherapy-volume`, `BodyStructure`):** Emitted immediately before each radiotherapy course (`patient: resource:0`, `location: { coding: [{ system: SNOMED, code: "123037004" }], text: "<targetSite>" }`, `description: "<targetSite>"`).
- **Radiotherapy Course Summary (`mcode-radiotherapy-course-summary`, `Procedure`):**
  - `status`: constrained by `@profile-fixed` ValueSet `Shc2OncologyMcodeRadiotherapyStatusVS` (`completed` when `performedPeriod.end` is present; `in-progress` when `performedPeriod.end` is omitted; erroneous/cancelled/unperformed courses are excluded from patient summary cards).
  - `category`: `SNOMED#108290001` (*Radiation oncology AND/OR radiotherapy*); `code`: `SNOMED#1217123003` (*Radiotherapy course of treatment (regime/therapy)*).
  - `extension`:
    1. `http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-radiotherapy-sessions` (`valueUnsignedInt`: `1..=100`).
    2. `http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-radiotherapy-dose-delivered-to-volume` with required `volume` (`valueReference` -> `BodyStructure`) and `totalDoseDelivered` (`valueQuantity` in `UCUM#cGy` per `hl7.fhir.us.mcode#4.0.0`'s `patternQuantity`).
    3. `http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-radiotherapy-modality-and-technique` with full canonical sub-extension URLs (`.../mcode-radiotherapy-modality` and `.../mcode-radiotherapy-technique`).
  - `performedPeriod`, `reasonReference` -> `resource:<primaryIdx>`, `bodySite[0].text`, and `note[0].text` formatting the exact decimal `Gy` dose alongside `cGy` without floating-point arithmetic (e.g., `50 Gy (5000 cGy) in 25 fractions ...`).
- **Surgical `Procedure` (`mcode-cancer-related-surgical-procedure`):** `status: "completed"`, `category`: `SNOMED#387713003`, `code` (text or `CodeableConcept`), `performedDateTime`, `reasonReference` -> `resource:<primaryIdx>`, optional `outcome` (`SNOMED#55182004` `r0-clear`, `SNOMED#1222639002` `r1-microscopic`, `SNOMED#1222640000` `r2-macroscopic`, `SNOMED#261665006` `unknown`, or verbatim `CodeableConcept`).

## 4. Derived-Artifact Provenance

Only emergency immune checkpoint inhibitor `Flag` resources carry `meta.tag` with `system: "https://lab.smarthealth.cards/CodeSystem/codec-provenance"` and `code: "codec-derived"`. All clinical diagnoses, staging, biomarkers, variants, regimens, radiotherapy volumes/courses, and surgeries are emitted without `codec-derived` tags.
