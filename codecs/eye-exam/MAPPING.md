# `eye-exam` FHIR R4 Mapping

> Standing: Normative · FHIR mapping

This document specifies the deterministic FHIR R4 `Bundle` (and optional embedded link wrapper) emitted by `eye-exam`'s `shc_decode` (source: `rust/core/src/bundle.rs`).

## 1. Output Contract

- When `shlink` is **absent**, `shc_decode` emits a bare, minified UTF-8 JSON FHIR R4 `Bundle` (`resourceType: "Bundle"`, `type: "collection"`).
- When `shlink` is **present**, `shc_decode` emits a CODEC-ABI v0.2 card contents object `{"bundle": <Bundle>, "shlink": <EmbeddedLink>}`.

Every `Bundle.entry[N]` uses sequential `fullUrl: "resource:N"` and `resource.id: "<N>"` (`N = 0, 1, ...`), and every internal reference uses `"resource:N"`. Fixed key order and exact pure-integer decimal formatting (no trailing fractional zeros, zero floats) are guaranteed.

## 2. Bundle Entry Order

Entries are emitted in strict sequential order:

1. **`Patient` (`resource:0`, always):**
   - `resourceType: "Patient"`, `id: "0"`
   - Optional `name`: `[{"family": ..., "given": [...]}]`
   - Optional `gender`: `"male" | "female" | "other" | "unknown"`
   - Optional `birthDate`: `"YYYY-MM-DD"`
2. **`Practitioner` (optional, top-level `clinician`):** Emitted when `clinician` has `name`, `npi`, or (`phone` without `clinicName`). Records `clinicianPracIdx` (used as fallback `VisionPrescription.prescriber` and `Observation.performer`).
   - Optional `identifier`: `[{"system":"http://hl7.org/fhir/sid/us-npi","value":"<10-digit NPI>"}]`
   - Optional `name`: `[{"text": clinician.name}]`
   - Optional `telecom` (when `clinicName` is absent and `phone` is present): `[{"system":"phone","value": clinician.phone}]`
3. **`Organization` (optional):** Emitted when `clinician.clinicName` is present. Used as `Observation.performer` when no top-level `Practitioner` was emitted (never referenced by `VisionPrescription.prescriber`).
   - `name`: `clinician.clinicName`
   - Optional `telecom` (when `phone` is present): `[{"system":"phone","value": clinician.phone}]`
4. **`Condition` (optional):** Emitted when `glaucomaDiagnosis` is present.
   - `category`: `problem-list-item` (`http://terminology.hl7.org/CodeSystem/condition-category`)
   - `subject`: `{"reference":"resource:0"}`
   - `clinicalStatus`, `verificationStatus`, and SNOMED CT `code`:
     - `"none"`: omits `clinicalStatus` (FHIR R4 `con-3`), `verificationStatus = refuted`, `SNOMED#23986001` (*Glaucoma*, `text: "No glaucoma"`)
     - `"suspect"`: `clinicalStatus = active`, `verificationStatus = provisional`, `SNOMED#373413006` (*Glaucoma suspect*)
     - `"poag"`: `clinicalStatus = active`, `verificationStatus = confirmed`, `SNOMED#77075001` (*Primary open angle glaucoma*)
     - `"pacg"`: `clinicalStatus = active`, `verificationStatus = confirmed`, `SNOMED#392289008` (*Primary angle-closure glaucoma*)
     - `"ntg"`: `clinicalStatus = active`, `verificationStatus = confirmed`, `SNOMED#50485007` (*Low tension glaucoma*)
     - `"secondary"`: `clinicalStatus = active`, `verificationStatus = confirmed`, `SNOMED#95717004` (*Secondary glaucoma*)
     - `"ocular-hypertension"`: `clinicalStatus = active`, `verificationStatus = confirmed`, `SNOMED#4210003` (*Ocular hypertension*)
     - `CodeableConcept` escape: `clinicalStatus = active`, `verificationStatus = confirmed`, `code` emits the caller-supplied `CodeableConcept` verbatim (`coding[]` and/or `text`, zero synthetic URIs)
5. **`MedicationStatement` (optional):** Emitted when `dropRegimen` is present.
   - `status: "active"`, `medicationCodeableConcept: {"text": dropRegimen}`, `subject: {"reference":"resource:0"}`, `dosage: [{"route":{"coding":[{"system":"http://snomed.info/sct","code":"54485002","display":"Ophthalmic route"}]}}]`
6. **Target IOP `Goal`(s) (optional, OD then OS):** Emitted for `targetIopOdMmHg` and/or `targetIopOsMmHg`.
   - `lifecycleStatus: "active"`, `description.text: "Target intraocular pressure (OD - Right eye)"` (or `OS - Left eye`), `subject: {"reference":"resource:0"}`
   - `target[0].measure`: `LOINC#79892-6` (OD) or `LOINC#79893-4` (OS); `target[0].detailRange.high`: whole integer mmHg, UCUM `mm[Hg]`
7. **Pachymetry / Central Corneal Thickness `Observation`(s) (optional, OD then OS):** Emitted for `pachymetryOdUm` and/or `pachymetryOsUm`.
   - `status: "final"`, `category: exam`, `code: LOINC#79825-6` (OD) or `LOINC#79826-4` (OS), `subject: resource:0`, optional `performer`, `bodySite: SNOMED#24028007` (OD) or `SNOMED#7771000` (OS), `valueQuantity` in UCUM `um`
8. **Per-Visit, Per-Eye Lateralized `Observation`s (when `visits` is non-empty):** For each visit `i = 0..nvisits-1` (OD then OS), every present field emits one `Observation` (`status: "final"`, `category: exam`, `subject: resource:0`, optional `performer` referencing `Practitioner` if present else `Organization`, `bodySite: SNOMED#24028007` Right eye / `SNOMED#7771000` Left eye):
   - `effectiveDateTime`: `"YYYY-MM-DD"` when `timeHhMm` is omitted, or `"YYYY-MM-DDTHH:MM:00Z"` when `timeHhMm` is present (clinic wall-clock time formatted as a valid FHIR R4 `dateTime`).
   - `visit.note`, when present, is attached as `note: [{"text": visit.note}]` on the first `Observation` emitted for that visit.
   - Per-eye `Observation` emission order:
     1. **IOP (`iopMmHgTenths`):** `code = [LOINC#79892-6 (OD) / LOINC#79893-4 (OS), SNOMED#41633001]`, `valueQuantity` in tenths of mmHg (`mm[Hg]`), optional `method` (`tonometryMethod`: built-in SNOMED CT `CodeableConcept`, `{"text":"Other tonometry method"}` for `"other"`, or caller-supplied custom `CodeableConcept` escape).
     2. **Uncorrected Visual Acuity (`vaUncorrectedLogMarHundredths`):** `code = LOINC#79882-7 (OD) / LOINC#79883-5 (OS)`, `valueQuantity` in hundredths of LogMAR (`{LogMAR}`), plus derived Snellen `component` (`Snellen equivalent (derived)`).
     3. **Best-Corrected Visual Acuity (`vaCorrectedLogMarHundredths`):** `code = LOINC#79880-1 (OD) / LOINC#79881-9 (OS)`, `valueQuantity` in hundredths of LogMAR (`{LogMAR}`), plus derived Snellen `component`.
     4. **Vertical Cup-to-Disc Ratio (`cupToDiscTenths`):** `code = LOINC#71485-7 (OD) / LOINC#71484-0 (OS)`, `valueQuantity` in tenths (`{ratio}`).
     5. **Visual Field Mean Deviation (`vfMdTenthsDb`):** `code = https://lab.smarthealth.cards/CodeSystem/eye-exam#vf-mean-deviation`, `valueQuantity` in tenths of `dB`.
     6. **Visual Field Pattern Standard Deviation (`vfPsdTenthsDb`):** `code = https://lab.smarthealth.cards/CodeSystem/eye-exam#vf-pattern-std-dev`, `valueQuantity` in tenths of `dB`.
     7. **OCT RNFL Average Thickness (`rnflAvgUm`):** `code = https://lab.smarthealth.cards/CodeSystem/eye-exam#oct-rnfl-avg-thickness`, `valueQuantity` in whole `um`.
9. **Per-Prescription `VisionPrescription` (+ optional `Practitioner` & Pupillary Distance `Observation`):** For each prescription `k = 0..nprescriptions-1`:
   - **Optional per-prescription `Practitioner`:** Emitted immediately before its `VisionPrescription` when `rx.prescriber` is present (`identifier` US NPI if `npi` present; `name: [{"text": rx.prescriber.name}]` if `name` present). When `rx.prescriber` is omitted, `VisionPrescription.prescriber` falls back to the top-level clinician `Practitioner` (`clinicianPracIdx`) if present, or is omitted.
   - **`VisionPrescription`:**
     - `resourceType: "VisionPrescription"`, `id: "<idx>"`
     - Optional `extension` (when `expires` is present): `[{"url":"http://hl7.org/fhir/StructureDefinition/visionprescription-expirationDate","valueDate":"<expires>"}]`
     - `status: "active"`, `created: "<dateWritten>"`, `patient: {"reference":"resource:0"}`, `dateWritten: "<dateWritten>"`
     - Optional `prescriber`: `{"reference":"resource:<rxPrescriberIdx>"}`
     - `lensSpecification[]` (in exact input order):
       - `product`: `{"coding":[{"system":"http://terminology.hl7.org/CodeSystem/ex-visionprescriptionproduct","code":"lens","display":"Lens"}]}` (`"lens"`), `code: "contact", display: "Contact Lens"` (`"contact"`), or the caller-supplied `CodeableConcept` escape verbatim
       - `eye`: `"right"` or `"left"`
       - Optional fixed-point decimals (exact integer formatting with minimal trailing fractional zeros): `sphere`, `cylinder`, `add`, `power` (quarter-diopters), `axis` (integer `1..180`), `prism[]` (`amount` quarter-diopters + `base: "up"|"down"|"in"|"out"`), `backCurve` (hundredths of mm), `diameter` (tenths of mm)
       - Optional `duration`: `{"value": <1..365>, "unit": "<d|wk|mo|a>", "system": "http://unitsofmeasure.org", "code": "<d|wk|mo|a>"}`
       - Optional `color`, `brand`, and `note: [{"text": spec.note}]`
   - **Optional Pupillary Distance `Observation` (`LOINC#79886-8`):** Emitted immediately after its `VisionPrescription` when at least one of `pdMm`, `pdRightMm`, or `pdLeftMm` is present:
     - `resourceType: "Observation"`, `id: "<idx>"`, `status: "final"`, `category: exam`
     - `code`: `{"coding":[{"system":"http://loinc.org","code":"79886-8","display":"Pupillary distance"}]}`
     - `subject`: `{"reference":"resource:0"}`, `effectiveDateTime`: `"<dateWritten>"`, optional `performer` (`rxPrescriberIdx ?? perfIdx`)
     - Optional `valueQuantity` (when `pdMm` is present): half-mm decimal (`63`, `64.5`), UCUM `mm`
     - Optional `component[]` (when `pdRightMm` and/or `pdLeftMm` is present):
       - Right: `{"code":{"text":"Right monocular pupillary distance"},"valueQuantity":{... mm}}`
       - Left: `{"code":{"text":"Left monocular pupillary distance"},"valueQuantity":{... mm}}`

## 3. Terminology Bindings

| System | URI | Codes Used |
|---|---|---|
| LOINC | `http://loinc.org` | `79825-6` / `79826-4` (CCT OD/OS), `79892-6` / `79893-4` (IOP OD/OS), `79882-7` / `79883-5` (VA uncorrected OD/OS), `79880-1` / `79881-9` (VA best corrected OD/OS), `71485-7` / `71484-0` (C/D ratio OD/OS), `79886-8` (Pupillary distance) |
| SNOMED CT | `http://snomed.info/sct` | `24028007` (Right eye), `7771000` (Left eye), `41633001` (IOP), `389152008` (Goldmann), `1286870002` (Rebound), `252803002` (Applanation / Tono-Pen), `389150000` (Non-contact), `252804008` (Pneumatic), `389151001` (Perkins), `23986001` / `373413006` / `77075001` / `392289008` / `50485007` / `95717004` / `4210003` (Glaucoma diagnoses), `54485002` (Ophthalmic route) |
| Vision Prescription Product | `http://terminology.hl7.org/CodeSystem/ex-visionprescriptionproduct` | `lens`, `contact` |
| Vision Prescription Expiration Extension | `http://hl7.org/fhir/StructureDefinition/visionprescription-expirationDate` | Optional `valueDate` on `VisionPrescription` |
| Eye Exam Local CodeSystem | `https://lab.smarthealth.cards/CodeSystem/eye-exam` | `vf-mean-deviation`, `vf-pattern-std-dev`, `oct-rnfl-avg-thickness` |
| US NPI | `http://hl7.org/fhir/sid/us-npi` | Clinician / prescriber 10-digit NPI |
| Observation Category | `http://terminology.hl7.org/CodeSystem/observation-category` | `exam` |
| Condition Status / Category | `http://terminology.hl7.org/CodeSystem/condition-{clinical,ver-status,category}` | `active`, `confirmed` / `provisional` / `refuted`, `problem-list-item` |
| UCUM | `http://unitsofmeasure.org` | `mm[Hg]`, `{LogMAR}`, `{ratio}`, `dB`, `um`, `mm`, `d`, `wk`, `mo`, `a` |

## 4. Derived-Artifact Provenance

Visual acuity `Observation`s include a deterministic `component` (`code.text: "Snellen equivalent (derived)"`) computed in pure integer arithmetic from exact LogMAR hundredths (matching standard ETDRS/Snellen landmarks such as `0` → `20/20`, `30` → `20/40`, `60` → `20/80`, `100` → `20/200`, `180..=214` → `CF`, `215..=254` → `HM`, `255..=289` → `LP`, `290..=300` → `NLP`, and `round(20 * 10^(LogMAR))` for intermediate hundredths). No standalone `codec-derived` resources are synthesized.
