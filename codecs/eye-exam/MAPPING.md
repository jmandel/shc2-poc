# `eye-exam` FHIR R4 Mapping

> Standing: Normative · FHIR mapping

This document specifies the closed FHIR R4 `collection` `Bundle` contract accepted by `shc_encode` and emitted by `shc_decode` for `eye-exam` (source: `rust/core/src/bundle.rs`, `rust/core/src/json.rs`, and `profiles/input/fsh/*.fsh`).

## 1. Input & Output Contract

- `shc_encode` strictly accepts ONLY the canonical CODEC-ABI v0.2 card-contents envelope `{"bundle": <Shc2EyeExamBundle>}` or `{"bundle": <Shc2EyeExamBundle>, "shlink": <ShlInput>}`. Bare `Bundle` objects, empty `{}`, link-only `{"shlink": ...}`, unknown keys, duplicate keys, `contained` resources, primitive extensions (`_*`), `meta.tag`, unauthorized extensions, `entered-in-error` statuses, and dangling references are strictly rejected.
- `shc_decode` ALWAYS emits canonical minified card-contents JSON: `{"bundle": <Shc2EyeExamBundle>}` (or `{"bundle": <Shc2EyeExamBundle>, "shlink": <ShlInput>}` when an embedded link is present).
- Every decoded `Bundle` and resource carries its canonical `meta.profile` URL under `https://lab.smarthealth.cards/StructureDefinition/shc2-eye-exam-*`. Every `Bundle.entry[N]` uses sequential `fullUrl: "resource:N"` and `resource.id: "<N>"` (`N = 0, 1, ...`), and every internal reference uses `"resource:N"`.
- `shc_encode(shc_decode(wire)) === wire` is guaranteed bit-for-bit.

## 2. Bundle Entry Order

Decoded entries are emitted in strict sequential order:

1. **`Patient` (`resource:0`, `shc2-eye-exam-patient`, always):**
   - Optional `name`: `[{"family": ..., "given": [...]}]`
   - Optional `gender`: `"male" | "female" | "other" | "unknown"`
   - Optional `birthDate`: `"YYYY-MM-DD"`
2. **`Practitioner` (`0..=5`, `shc2-eye-exam-practitioner`):** Deduplicated practitioner table in canonical first-use order (exam performer first if a `Practitioner`, then `VisionPrescription.prescriber` entries in prescription order).
   - Optional `identifier`: `[{"system":"http://hl7.org/fhir/sid/us-npi","value":"<10-digit NPI>"}]`
   - Optional `name`: `[{"text": ...}]`
   - Optional `telecom`: `[{"system":"phone","value": ...}]`
3. **`Organization` (`0..1`, `shc2-eye-exam-organization`):** Independent eye clinic resource (never conflated with `Practitioner`).
   - Required `name` (`1..=96` UTF-8 bytes)
   - Optional `telecom`: `[{"system":"phone","value": ...}]`
4. **`BodyStructure` (`0..2`, `shc2-eye-exam-body-structure`, derived from `hl7.fhir.uv.eyecare#0.1.0` `body-structure-eye`):** Deterministic OD and/or OS stubs emitted at 0 wire bytes whenever any OD or OS pachymetry or visit observation is present.
   - `location`: `SNOMED#244486005` (*Entire eye*), `locationQualifier`: `SNOMED#24028007` (*Right*) or `SNOMED#7771000` (*Left*), `patient`: `{"reference":"resource:0"}`.
5. **`Condition` (`0..1`, `shc2-eye-exam-condition`, derived from `hl7.fhir.uv.eyecare#0.1.0` `condition-base`):**
   - `category`: `problem-list-item` (`http://terminology.hl7.org/CodeSystem/condition-category`)
   - `subject`: `{"reference":"resource:0"}`
   - `clinicalStatus`, `verificationStatus` (`confirmed | provisional | unconfirmed | refuted`; excludes `entered-in-error`), and `code`:
     - Refuted glaucoma: omits `clinicalStatus` (FHIR R4 `con-3`), `verificationStatus = refuted`, `SNOMED#23986001` (*Glaucoma*, `text: "No glaucoma"`)
     - Glaucoma suspect: `clinicalStatus = active`, `verificationStatus = provisional`, `SNOMED#833278008` (*Glaucoma suspect*)
     - POAG / PACG / NTG / Secondary glaucoma / Ocular hypertension / Custom `CodeableConcept` escape: `clinicalStatus = active`, `verificationStatus = confirmed` or `unconfirmed` (1-bit `dx_unconfirmed`), SNOMED/custom `code`
6. **`MedicationStatement` (`0..1`, `shc2-eye-exam-medication-statement`):**
   - `status: "active"`, `medicationCodeableConcept: {"text": ...}`, `subject: {"reference":"resource:0"}`, `dosage: [{"route":{"coding":[{"system":"http://snomed.info/sct","code":"54485002","display":"Ophthalmic route"}]}}]`
7. **Target IOP `Goal`s (`0..2`, `shc2-eye-exam-target-iop-goal`, OD then OS):**
   - `lifecycleStatus: "active"`, `description.text`, `subject: {"reference":"resource:0"}`
   - `target[0].measure`: `LOINC#79892-6` (OD) or `LOINC#79893-4` (OS); `target[0].detailRange.high`: integer `5..=40` `mm[Hg]`
8. **Pachymetry `Observation`s (`0..2`, `shc2-eye-exam-pachymetry-obs`, derived from `observation-base`, OD then OS):**
   - `status: "final"`, `category: exam`, `code: LOINC#79825-6` (OD) or `LOINC#79826-4` (OS), `subject: resource:0`, optional `performer`, `bodySite` carrying both `extension[bodySite]` referencing the OD/OS `BodyStructure` and `SNOMED#1290032005` / `1290031003`, `valueQuantity` in integer `um` (`350..=750`)
9. **Per-Visit, Per-Eye Lateralized `Observation`s (`0..=64` visits, OD then OS, derived from `hl7.fhir.uv.eyecare#0.1.0` `observation-iop` / `observation-base`):**
   - `status: "final"`, `category: exam`, `subject: resource:0`, optional `performer`, `bodySite` carrying both `extension[bodySite]` referencing the OD/OS `BodyStructure` and `SNOMED#1290032005` (OD) or `SNOMED#1290031003` (OS).
   - `effectiveDateTime`: date-only `"YYYY-MM-DD"` when untimed, or `"YYYY-MM-DDTHH:MM:00±HH:MM"` with explicit 15-minute UTC offset when timed (never fabricates UTC `Z` on clinic local times).
   - Optional visit `note: [{"text": ...}]` attached to the first `Observation` emitted for that visit.
   - Per-eye emission order:
     1. **IOP (`shc2-eye-exam-iop-obs`, parent `observation-iop`):** `code = [LOINC#79892-6 / 79893-4, SNOMED#41633001]`, `valueQuantity` in `0.1` `mm[Hg]` (`3.0..=80.0`), optional coded `method` (`coding 1..1`).
     2. **Uncorrected VA (`shc2-eye-exam-va-obs`):** `code = LOINC#79882-7 / 79883-5` (`text: "Visual acuity uncorrected (LogMAR)"`), `valueQuantity` in `0.01` `{LogMAR}` (`-0.30..=3.00`), derived Snellen `component`.
     3. **Best-Corrected VA (`shc2-eye-exam-va-obs`):** `code = LOINC#79880-1 / 79881-9` (`text: "Visual acuity best corrected (LogMAR)"`), `valueQuantity` in `0.01` `{LogMAR}` (`-0.30..=3.00`), derived Snellen `component`.
     4. **Habitual / Corrected VA (`shc2-eye-exam-va-obs`):** `code = SNOMED#397536007` (*Corrected visual acuity*, `text: "Visual acuity habitual corrected (LogMAR)"`), `valueQuantity` in `0.01` `{LogMAR}` (`-0.30..=3.00`), derived Snellen `component`.
     5. **Cup-to-Disc Ratio (`shc2-eye-exam-cup-disc-obs`):** `code = LOINC#71485-7 / 71484-0`, `valueQuantity` in `0.1` `{ratio}` (`0.1..=1.0`).
     6. **Visual Field Mean Deviation (`shc2-eye-exam-vf-obs`):** `code = eye-exam#vf-mean-deviation`, `valueQuantity` in `0.1` `dB` (`-35.0..=+10.0`).
     7. **Visual Field Pattern Standard Deviation (`shc2-eye-exam-vf-obs`):** `code = eye-exam#vf-pattern-std-dev`, `valueQuantity` in `0.1` `dB` (`0.0..=20.0`).
     8. **OCT RNFL Average Thickness (`shc2-eye-exam-rnfl-obs`):** `code = eye-exam#oct-rnfl-avg-thickness`, `valueQuantity` in integer `um` (`30..=150`).
     9. **Clinical Refraction (`shc2-eye-exam-refraction-obs`):** `code = SNOMED#251794006` (*Clinical refraction*), `1..3` components: sphere (`SNOMED#251795007`, `[diop]`), cylinder (`SNOMED#251797004`, `[diop]`), axis (`SNOMED#251799001`, `deg`).
10. **Per-Prescription `VisionPrescription` (`0..4`, `shc2-eye-exam-vision-prescription`) + Optional Pupillary Distance `Observation` (`shc2-eye-exam-pd-obs`):**
   - `extension` (optional): `[{"url":"https://lab.smarthealth.cards/StructureDefinition/shc2-eye-exam-rx-expiration","valueDate":"<expires>"}]`
   - `status: "active"`, `created: "<dateWritten>"`, `patient: {"reference":"resource:0"}`, `dateWritten: "<dateWritten>"`
   - `prescriber` (`1..1` required in FHIR R4): `{"reference":"resource:<idx>"}` when a `Practitioner` is supplied, or `{"extension":[{"url":"http://hl7.org/fhir/StructureDefinition/data-absent-reason","valueCode":"unknown"}]}` when unknown
   - `lensSpecification[]` (`1..=4` in exact input order)
   - Optional Pupillary Distance `Observation` (`LOINC#8639-7` *Eye Pupillary distance.binocular*, `effectiveDateTime: "<dateWritten>"`, `valueQuantity` and/or right/left monocular components in `0.5` `mm` steps) emitted immediately after its `VisionPrescription`.

## 3. Terminology Bindings (Verified Against Live `tx.fhir.org`)

| System | URI | Codes Used |
|---|---|---|
| LOINC | `http://loinc.org` | `79825-6` / `79826-4` (CCT OD/OS), `79892-6` / `79893-4` (IOP OD/OS), `79882-7` / `79883-5` (VA uncorrected OD/OS), `79880-1` / `79881-9` (VA best corrected OD/OS), `71485-7` / `71484-0` (C/D ratio OD/OS), `8639-7` (Eye Pupillary distance.binocular) |
| SNOMED CT | `http://snomed.info/sct` | `244486005` (*Entire eye*), `24028007` (*Right*), `7771000` (*Left*), `1290032005` (*Structure of right eye proper*), `1290031003` (*Structure of left eye proper*), `41633001` (*Intraocular pressure*), `397536007` (*Corrected visual acuity*), `251794006` (*Clinical refraction*), `251795007` / `251797004` / `251799001` (sphere/cylinder/axis), `389152008` / `1286870002` / `252803002` / `389150000` / `252804008` / `389151001` (tonometry methods), `23986001` / `833278008` / `77075001` / `392288006` / `50485007` / `95717004` / `4210003` (glaucoma diagnoses), `54485002` (*Ophthalmic route*) |
| Vision Prescription Product | `http://terminology.hl7.org/CodeSystem/ex-visionprescriptionproduct` | `lens`, `contact` |
| Prescription Expiration Extension | `https://lab.smarthealth.cards/StructureDefinition/shc2-eye-exam-rx-expiration` | Optional `valueDate` on `VisionPrescription` |
| BodySite Reference Extension | `http://hl7.org/fhir/StructureDefinition/bodySite` | `valueReference` on lateralized `Observation.bodySite` referencing OD/OS `BodyStructure` |
| Data Absent Reason Extension | `http://hl7.org/fhir/StructureDefinition/data-absent-reason` | `valueCode: "unknown"` on `VisionPrescription.prescriber` when unknown |
| Eye Exam Local CodeSystem | `https://lab.smarthealth.cards/CodeSystem/eye-exam` | `vf-mean-deviation`, `vf-pattern-std-dev`, `oct-rnfl-avg-thickness`, `other-tonometry` |
| US NPI | `http://hl7.org/fhir/sid/us-npi` | Practitioner 10-digit NPI |
| Observation Category | `http://terminology.hl7.org/CodeSystem/observation-category` | `exam` |
| Condition Status / Category | `http://terminology.hl7.org/CodeSystem/condition-{clinical,ver-status,category}` | `active`, `confirmed` / `provisional` / `unconfirmed` / `refuted`, `problem-list-item` |
| UCUM | `http://unitsofmeasure.org` | `mm[Hg]`, `{LogMAR}`, `{ratio}`, `dB`, `um`, `[diop]`, `deg`, `mm`, `d`, `wk`, `mo`, `a` |

## 4. Derived-Artifact Provenance

Visual acuity `Observation`s include a deterministic `component` (`code.text: "Snellen equivalent (derived)"`) computed in pure integer arithmetic from exact LogMAR hundredths (matching ETDRS/Snellen landmarks such as `0` -> `20/20`, `30` -> `20/40`, `60` -> `20/80`, `100` -> `20/200`, `180..=214` -> `CF`, `215..=254` -> `HM`, `255..=289` -> `LP`, `290..=300` -> `NLP`, and `round(20 * 10^(LogMAR))` for intermediate hundredths). When supplied on input, `shc_encode` verifies the derived string matches the exact LogMAR value. No standalone `codec-derived` resources are synthesized.
