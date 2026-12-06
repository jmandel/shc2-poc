# `oncology-mcode` FHIR R4 Mapping

> Standing: Normative · FHIR mapping

This document specifies the deterministic FHIR R4 `Bundle` and optional embedded-link card contents emitted by `oncology-mcode`'s `shc_decode` (source: `rust/core/src/bundle.rs`, `tables.rs`).

## 1. Output Contract

`shc_decode` emits minified UTF-8 JSON with fixed key order and zero floating-point formatting:

- **Without `shlink`:** a bare FHIR R4 `Bundle` (`{"resourceType":"Bundle","type":"collection","entry":[...]}`).
- **With `shlink`:** a card contents object `{"bundle":<Bundle>,"shlink":{"url":...,"key":...[,"exp":...][,"flag":...][,"label":...]}}`.

Every entry in `Bundle.entry[]` uses sequential `fullUrl: "resource:N"` (`N = 0, 1, ...`), `resource.id = "<N>"`, and every internal reference uses `"resource:N"`. Relative `Type/id` references are never emitted.

## 2. Bundle Entry Order

Resources are emitted in strict sequential order:

| Order | Resource | Profile / Semantics | `codec-derived` tag? |
|---:|---|---|---|
| 1 | `Patient` (`resource:0`) | `mcode-cancer-patient` | No |
| 2 *(opt.)* | `Practitioner` | Oncologist (`oncologist.name`) | No |
| 3 *(opt.)* | `Organization` | Cancer center (`oncologist.centerName` / `phone`) | No |
| 4 | `Condition` (`primaryIdx`) | `mcode-primary-cancer-condition` | No |
| 5 *(opt.)* | `Observation` (`primaryIdx + 1`) | `mcode-tnm-stage-group` (`LOINC#21908-9` / `21902-2`) | No |
| 6 *(0..8)* | `Condition` | `mcode-secondary-cancer-condition` (`SNOMED#128462008`) | No |
| 7 *(opt.)* | `Observation` | `mcode-ecog-performance-status` (`LOINC#89247-1`) | No |
| 8 *(opt.)* | `Observation` | `mcode-karnofsky-performance-status` (`LOINC#89243-0`) | No |
| 9 *(0..24)* | `Observation` | `mcode-tumor-marker-test` (biomarkers & somatic variants) | No |
| 10 *(0..12)* | `MedicationStatement` | `mcode-cancer-related-medication-statement` | No |
| 10b *(cond.)* | `Flag` *(after regimen)* | Emergency immune checkpoint inhibitor irAE alert | **Yes** |
| 11 *(0..6)* | `Procedure` | `mcode-radiotherapy-course-summary` (`SNOMED#1287742003`) | No |
| 12 *(0..6)* | `Procedure` | `mcode-cancer-related-surgical-procedure` (`SNOMED#387713003`) | No |

## 3. Resource Details

### 3.1 `Patient` (`resource:0`) & Optional `Practitioner` / `Organization`

- `Patient`: `id: "0"`, `meta.profile: ["http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-cancer-patient"]`, `name: [{ family, given }]`, optional `gender`, `birthDate`.
- `Practitioner` (emitted when `oncologist.name` is present): `name: [{ text: name }]`, plus `telecom: [{ system: "phone", value: phone }]` when `phone` is present and `centerName` is absent.
- `Organization` (emitted when `oncologist.centerName` is present, or when `phone` is present without `name`): optional `name: centerName`, optional `telecom: [{ system: "phone", value: phone }]`.
- `recorderRef` points to `Practitioner` if present, otherwise `Organization` if present.

### 3.2 Primary Cancer `Condition` (`primaryIdx`)

- `meta.profile`: `["http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-primary-cancer-condition"]`
- `clinicalStatus`: `http://terminology.hl7.org/CodeSystem/condition-clinical` (`active` | `recurrence` | `relapse` | `inactive` | `remission` | `resolved`)
- `verificationStatus`: `confirmed`; `category`: `problem-list-item`
- `code`:
  - Built-in `site`: `coding[0]` SNOMED CT (`http://snomed.info/sct`, `snomedCode` override or built-in site default), optional `coding[1]` ICD-10-CM (`http://hl7.org/fhir/sid/icd-10-cm`, `icd10Code` override or built-in default), and `text` (`histology` or site's default clinical display).
  - `CodeableConcept` escape `site`: preserves all supplied `coding[]` entries verbatim (plus any optional `snomedCode`/`icd10Code` overrides) and `text` (`histology` if present, otherwise `site.text`); text-only `{ text }` emits no `coding` array.
- `bodySite`:
  - When explicit `bodySite` (`CodeableConcept`) is present: emits `bodySite[0]` with its `coding[]` and/or `text` verbatim, plus `mcode-laterality-qualifier` extension when `laterality` is set.
  - Otherwise (when built-in site has a body structure or `laterality` is set): emits built-in SNOMED CT body structure coding plus optional `http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-laterality-qualifier` extension (SNOMED `7771000` Left, `24028007` Right, `51440002` Bilateral, `260528009` Midline, or verbatim `CodeableConcept` escape).
- `subject`: `{"reference":"resource:0"}`, `onsetDateTime`: `diagnosisDate`, optional `recorder`: `{"reference":"resource:<recorderRef>"}`
- `stage` *(when `staging` is present)*: `summary` with SNOMED CT stage coding + text `"Stage <stageGroup> (<T> <N> <M>)"` (or the `stageGroup` `CodeableConcept` escape's `coding[]` and label/text with optional TNM suffix), and `assessment: [{"reference":"resource:<primaryIdx + 1>"}]`

### 3.3 TNM Stage Group `Observation` (`primaryIdx + 1`)

- `meta.profile`: `["http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-tnm-stage-group"]`
- `status`: `"final"`, `category`: `exam`
- `code`:
  - `stagingKind: "clinical"` -> LOINC `21908-9` (*Stage group.clinical Cancer*), with T/N/M components LOINC `21905-5`, `21906-3`, `21907-1`
  - `stagingKind: "pathologic"` -> LOINC `21902-2` (*Stage group.pathology Cancer*), with T/N/M components LOINC `21899-0`, `21900-6`, `21901-4`
- `subject`: `{"reference":"resource:0"}`, `focus`: `[{"reference":"resource:<primaryIdx>"}]`, optional `effectiveDateTime`: `stagingDate`
- `valueCodeableConcept`: built-in SNOMED CT stage coding + `text: "<stageGroup>"`, or verbatim `CodeableConcept` escape (e.g., `IA1`/`IA2`/`IA3`, Ann Arbor/Lugano, R-ISS, FIGO, SCLC Limited/Extensive, or `{ text }`).

### 3.4 Secondary / Metastatic `Condition`s

One entry per item in `primaryCancer.metastaticSites[]`:

- `meta.profile`: `["http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-secondary-cancer-condition"]`
- `extension`: `condition-related` pointing to `resource:<primaryIdx>`
- `code`: SNOMED CT `128462008` (*Secondary malignant neoplastic disease*) + built-in ICD-10-CM secondary code (`C79.x` / `C78.x`) when built-in, `text: "Metastatic neoplasm of <site>"`
- `bodySite`: built-in SNOMED CT body structure (when built-in) + `text: "<site>"`

### 3.5 Performance Status `Observation`s (ECOG & Karnofsky)

- **ECOG:** `mcode-ecog-performance-status`, `category`: `survey`, `code`: LOINC `89247-1`, `valueInteger`: `0..=4`, `interpretation`: LOINC Answer `LA9622-7`..`LA9626-8`, optional `effectiveDateTime`: `ecogDate`.
- **Karnofsky:** `mcode-karnofsky-performance-status`, `category`: `survey`, `code`: LOINC `89243-0`, `valueInteger`: `10..=100`, optional `effectiveDateTime`: `ecogDate`.

### 3.6 Tumor Marker / Somatic Variant `Observation`s

One entry per item in `biomarkers[]`:

- `meta.profile`: `["http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-tumor-marker-test"]`
- `status`: `"final"`, `category`: `[laboratory (observation-category), GE (v2-0074)]`
- `code`: marker-specific LOINC (`85337-4` ER, `85339-0` PR, `48676-1` HER2, `85147-7` PD-L1, `81695-9` MSI, `94076-7` TMB, or `69548-6` Genetic variant assessment for genes and custom markers) + `text: "<geneOrMarker>"`
- `subject`: `{"reference":"resource:0"}`, `focus`: `[{"reference":"resource:<primaryIdx>"}]`, optional `effectiveDateTime`: `testDate`
- `valueCodeableConcept`: built-in LOINC/SNOMED/NCIt status coding (`positive`, `negative`, `amplified`, `mutated`, `fusion`, `high`, `low`, `equivocal`, `not-detected`, `wild-type`, `methylated`, `unmethylated`, `mss`, `dmmr`, `pmmr`) + `text: "<status>"`, or verbatim `CodeableConcept` escape.
- `component[]`:
  - Built-in genes with HGNC IDs emit LOINC `48018-6` (*Gene studied [ID]*) with `http://www.genenames.org/geneId` (`HGNC:*`)
  - Present `variantOrValue` emits LOINC `48005-3` with `valueString: "<variantOrValue>"`

### 3.7 Systemic Therapy `MedicationStatement` & Emergency Immunotherapy `Flag`

- `MedicationStatement`: `mcode-cancer-related-medication-statement`, `mcode-procedure-intent` extension (built-in SNOMED CT intent or verbatim `CodeableConcept` escape), `status` (full FHIR R4 `medication-statement-status`: `active` | `completed` | `entered-in-error` | `intended` | `stopped` | `on-hold` | `unknown` | `not-taken`), optional `statusReason[0]` (`SNOMED#281647001` `toxicity`, `SNOMED#271299001` `progression`, `SNOMED#182895007` `patient-preference`, `SNOMED#182992009` `completed-protocol`, `SNOMED#385655000` `surgical-pause`, or verbatim `CodeableConcept` escape), `medicationCodeableConcept.text`, `effectivePeriod`, `reasonReference` -> `resource:<primaryIdx>`, and `note[]` for cycles and cumulative cardiotoxic exposure.
- **Derived Emergency `Flag` (emitted immediately after any regimen with `immunotherapyAlert: true`):**
  - `meta.tag`: `[{"system":"https://lab.smarthealth.cards/CodeSystem/codec-provenance","code":"codec-derived","display":"Synthesized by deterministic WASM codec for immune checkpoint inhibitor safety"}]`
  - `status`: `"active"`, `category`: `drug` (`flag-category`), `code`: SNOMED `76334006` (*Immunological therapy*) with emergency irAE triage text naming the regimen, `subject`: `resource:0`, `period`: regimen dates, optional `author`: `resource:<recorderRef>`.

### 3.8 Radiation Courses & Cancer Surgeries (`Procedure`)

- **Radiation (`mcode-radiotherapy-course-summary`):** `status`: `"completed"` (when `endDate` present) or `"in-progress"`, `category`: SNOMED `108290001`, `code`: SNOMED `1287742003`, extensions `mcode-radiotherapy-sessions` (`fractions`), `mcode-radiotherapy-dose-delivered-to-volume` (`totalDoseCgy` in `UCUM#cGy`), and `mcode-radiotherapy-modality-and-technique` (built-in SNOMED modality or verbatim `CodeableConcept` escape), `performedPeriod`, `reasonReference` -> `resource:<primaryIdx>`, `bodySite[0].text`, and `note[0].text` with exact decimal `Gy` (zero-float formatting).
- **Surgery (`mcode-cancer-related-surgical-procedure`):** `status`: `"completed"`, `category`: SNOMED `387713003`, `code.text`: `procedure`, `performedDateTime`: `date`, `reasonReference` -> `resource:<primaryIdx>`, optional `outcome` (SNOMED `55182004` `r0-clear`, `55183009` `r1-microscopic`, `396494001` `r2-macroscopic`, `261665006` `unknown`, or verbatim `CodeableConcept` escape).

## 4. Derived-Artifact Provenance

Only emergency immune checkpoint inhibitor `Flag` resources carry `meta.tag` with `system: "https://lab.smarthealth.cards/CodeSystem/codec-provenance"` and `code: "codec-derived"`. All patient-recorded diagnoses, staging, biomarkers, regimens, radiation courses, and surgeries are emitted without `codec-derived` tags.
