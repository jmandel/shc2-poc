# `ips-full` FHIR Mapping

> Standing: Normative · FHIR mapping

This document specifies the deterministic mapping from the `ips-full` input model ([`model.d.ts`](model.d.ts)) to CODEC-ABI v0.2 card contents JSON and HL7 FHIR R4 IPS (`hl7.fhir.uv.ips#2.0.1`) Document Bundles, directly matching [`rust/core/src/bundle.rs`](rust/core/src/bundle.rs).

## 1. Codec Metadata (`shc_info`)

`ips-full.wasm` exports static `shc_info()` metadata:

- `abi`: `"0.2"`
- `name`: `"ips-full"`
- `fhirVersion`: `"4.0.1"`
- `bundleType`: `"document"`
- `canonical`: `true`
- `profileHints`: `["http://hl7.org/fhir/uv/ips/StructureDefinition/Bundle-uv-ips"]`
- `hasEncode`: `true`

## 2. Top-Level Output Shapes (`shc_decode`)

Output is minified UTF-8 JSON with fixed key order:

| `has_clinical` | `has_shlink` | Emitted JSON |
|---|---|---|
| `true` | `false` | Bare FHIR R4 IPS Document `Bundle` |
| `true` | `true` | `{"bundle":<Bundle>,"shlink":{...}}` |
| `false` | `true` | `{"shlink":{...}}` |

Embedded link JSON (`shlink`) is emitted by `shc2_codec_kit::shlink::emit_shlink_json`: `{"url":"...","key":"<43-char-base64url>"[,"exp":...][,"flag":"..."][,"label":"..."]}`.

## 3. Bundle Envelope & Sequential `resource:N` Addressing

Every entry in `Bundle.entry[]` receives a sequential absolute `fullUrl` of `"resource:" + index` (`resource:0`, `resource:1`, …) and a matching `resource.id` of `String(index)`. Every internal `Reference.reference` uses `"resource:" + targetIndex` (except contained medication references `"#med"`).

### Bundle Root
- `resourceType`: `"Bundle"`
- `meta.profile`: `["http://hl7.org/fhir/uv/ips/StructureDefinition/Bundle-uv-ips"]`
- `type`: `"document"`
- `timestamp`: `model.date` expanded to an RFC 3339 instant (`YYYY` → `YYYY-01-01T00:00:00Z`, `YYYY-MM` → `YYYY-MM-01T00:00:00Z`, `YYYY-MM-DD` → `YYYY-MM-DDT00:00:00Z`, raw date without `T` appends `T00:00:00Z`).

### Entry Index Allocation Order

| Index | Resource | Profile (`http://hl7.org/fhir/uv/ips/StructureDefinition/...`) |
|---|---|---|
| `resource:0` | `Composition` | `Composition-uv-ips` |
| `resource:1` | `Patient` | `Patient-uv-ips` |
| `resource:2` | `Organization` (author) | `Organization-uv-ips` |
| `resource:3` (if `custodian` present) | `Organization` (custodian) | `Organization-uv-ips` |
| Next `allergies.length` | `AllergyIntolerance` | `AllergyIntolerance-uv-ips` |
| Next `medications.length` | `MedicationStatement` | `MedicationStatement-uv-ips` |
| Next `problems.length` | `Condition` | `Condition-uv-ips` |
| Next `immunizations.length` | `Immunization` | `Immunization-uv-ips` |
| Next `procedures.length` | `Procedure` | `Procedure-uv-ips` |
| Next `results.length` | `Observation` | `Observation-results-laboratory-pathology-uv-ips`, `Observation-results-radiology-uv-ips`, or `Observation-results-uv-ips` |
| Next `vitalSigns.length` | `Observation` | *(none)* |
| Next `2 * devices.length` | Pairs of (`Device`, `DeviceUseStatement`) | `Device-uv-ips`, `DeviceUseStatement-uv-ips` |
| Next `socialHistory.length` | `Observation` | *(none)* |
| Next `pregnancy.length` | `Observation` | *(none)* |
| Next `advanceDirectives.length` | `Consent` | *(none)* |
| Next `alerts.length` | `Flag` | `Flag-alert-uv-ips` |

## 4. `Composition` (`resource:0`)

- `status`: `"final"`
- `type`: LOINC `60591-5` (*"Patient summary Document"*)
- `subject`: `{"reference":"resource:1"}`
- `date`: same formatted timestamp as `Bundle.timestamp`
- `author`: `[{"reference":"resource:2"}]`
- `title`: `"International Patient Summary"`
- `custodian`: `{"reference":"resource:3"}` if `custodian` is present, else `{"reference":"resource:2"}`

### Composition Sections

Sections are emitted in fixed order. The first three sections are mandatory; when empty, each emits generated XHTML narrative (`"No known allergies"`, `"No known medications"`, `"No known problems"`) and `emptyReason` (`http://terminology.hl7.org/CodeSystem/list-empty-reason` / `nilknown` / `"Nil Known"`). Sections 4–12 are emitted only when non-empty. Non-empty sections generate an XHTML `<ul><li>...</li></ul>` listing each item's label (`text` → first coding `display` → first coding `code` → `"Unspecified"`) and `entry[]` references to each corresponding `resource:N` (for Medical Devices, references point to each `DeviceUseStatement`).

| Order | Mandatory? | Title | LOINC Code | LOINC Display | Referenced Resource |
|---:|---|---|---|---|---|
| 1 | Yes | `Allergies and Intolerances` | `48765-2` | `Allergies and adverse reactions Document` | `AllergyIntolerance` |
| 2 | Yes | `Medication List` | `10160-0` | `History of Medication use Narrative` | `MedicationStatement` |
| 3 | Yes | `Problem List` | `11450-4` | `Problem list - Reported` | `Condition` |
| 4 | No | `Immunizations` | `11369-6` | `History of Immunization Narrative` | `Immunization` |
| 5 | No | `History of Procedures` | `47519-4` | `History of Procedures Document` | `Procedure` |
| 6 | No | `Diagnostic Results` | `30954-2` | `Relevant diagnostic tests/laboratory data Narrative` | `Observation` |
| 7 | No | `Vital Signs` | `8716-3` | `Vital signs` | `Observation` |
| 8 | No | `Medical Devices` | `46264-8` | `History of medical device use` | `DeviceUseStatement` |
| 9 | No | `Social History` | `29762-2` | `Social history Narrative` | `Observation` |
| 10 | No | `History of Pregnancy` | `10162-6` | `History of pregnancies Narrative` | `Observation` |
| 11 | No | `Advance Directives` | `42348-3` | `Advance directives` | `Consent` |
| 12 | No | `Alerts` | `104605-1` | `Alert` | `Flag` |

## 5. Resource Field Mappings

### 5.1 Shared Types
- **`CodeableConcept`:** Emits `coding` (if non-empty, each with present `system`, `code`, `display`; in-pack codings always hydrate official `TPK1` `display` unless overridden) and optional `text`.
- **`Quantity`:** Emits `{"value":<exact decimal>,"unit":"<u>","system":"http://unitsofmeasure.org","code":"<u>"}`.
- **Dates:** Emitted verbatim at recorded precision (`YYYY`, `YYYY-MM`, `YYYY-MM-DD`, or raw ISO string).

### 5.2 `Patient` (`resource:1`) & `Organization` (`resource:2`, optional `resource:3`)
- `Patient`: optional `identifier: [{"value": identifier}]`, `name: [{"family": family, "given": given}]`, `gender`, `birthDate`.
- `Organization`: `name`, optional `address: [{"country": country}]`.

### 5.3 Clinical Resources
- **`AllergyIntolerance`:** optional `clinicalStatus` (`allergyintolerance-clinical`), optional `category: [cat]`, optional `criticality`, `code`, `patient: resource:1`, optional `onsetDateTime`, optional `reaction: [{ manifestation?: [reaction], severity?: "mild"|"moderate"|"severe" }]`.
- **`MedicationStatement`:**
  - If `doseForm` is present: embeds a contained `Medication` (`id: "med"`, profile `Medication-uv-ips`, `code`, `form: doseForm`) and sets `medicationReference: {"reference":"#med"}`.
  - Otherwise: sets `medicationCodeableConcept: code`.
  - Always emits `status` (full FHIR R4 `medication-statement-status`: `"active"` default, `"completed"`, `"entered-in-error"`, `"intended"`, `"stopped"`, `"on-hold"`, `"unknown"`, `"not-taken"`), `subject: resource:1`; optional `effectivePeriod.start`, `note: [{"text": note}]`, and `dosage: [{ text?: frequency, route?, doseAndRate?: [{ doseQuantity: dose }] }]`.
- **`Condition`:** optional `clinicalStatus` (full FHIR R4 `condition-clinical`: `"active"`, `"recurrence"`, `"relapse"`, `"inactive"`, `"remission"`, `"resolved"`), optional `verificationStatus` (full FHIR R4 `condition-ver-status`: `"unconfirmed"`, `"provisional"`, `"differential"`, `"confirmed"`, `"refuted"`, `"entered-in-error"`), fixed `category` (LOINC `75326-9` *"Problem"*), optional `severity` (fast-path `"mild"`/`"moderate"`/`"severe"` hydrated to SNOMED `255604002` Mild / `6736007` Moderate / `24484000` Severe, or arbitrary `CodeableConcept` emitted verbatim), `code`, `subject: resource:1`, optional `onsetDateTime`.
- **`Immunization`:** `status` (full FHIR R4 `immunization-status`: `"completed"` default, `"entered-in-error"`, `"not-done"`), `vaccineCode`, `patient: resource:1`, `occurrenceDateTime`, optional `lotNumber`.
- **`Procedure`:** `status` (full FHIR R4 `event-status`: `"completed"` default, `"preparation"`, `"in-progress"`, `"not-done"`, `"on-hold"`, `"stopped"`, `"entered-in-error"`, `"unknown"`), `code`, `subject: resource:1`, `performedDateTime`.
- **`Observation` (`results`, `vitalSigns`, `socialHistory`, `pregnancy`):**
  - `status`: `"final"`, `subject: resource:1`, `effectiveDateTime: date`, `code`.
  - `category`:
    - `results` with `category: "imaging"` → `observation-category` `imaging` (*"Imaging"*), profile `Observation-results-radiology-uv-ips`.
    - `results` with `category` as a custom `CodeableConcept` → emitted verbatim as `category: [<CodeableConcept>]`, profile `Observation-results-uv-ips`.
    - `results` with `category: "laboratory"` or omitted → `observation-category` `laboratory` (*"Laboratory"*), profile `Observation-results-laboratory-pathology-uv-ips`.
    - `vitalSigns` → `observation-category` `vital-signs` (*"Vital Signs"*).
    - `socialHistory` → `observation-category` `social-history` (*"Social History"*).
    - `pregnancy` → `observation-category` `exam` (*"Exam"*).
  - Value: one of `valueQuantity`, `valueCodeableConcept`, `valueString`, or none.
  - Optional `interpretation`: fast-path `v3-ObservationInterpretation` keywords (`N` Normal, `H` High, `L` Low, `HH` Critical high, `LL` Critical low, `A` Abnormal) or arbitrary `CodeableConcept` emitted verbatim as `interpretation: [<CodeableConcept>]`.
- **`Device` + `DeviceUseStatement`:**
  - `Device` (`resource:<did>`): `type: code`, `patient: resource:1`.
  - `DeviceUseStatement` (`resource:<did+1>`): `status` (full FHIR R4 `device-statement-status`: `"active"` default, `"completed"`, `"entered-in-error"`, `"intended"`, `"stopped"`, `"on-hold"`), `subject: resource:1`, optional `timingPeriod.start`, `device: {"reference":"resource:<did>"}`.
- **`Consent` (`advanceDirectives`):** `status` (full FHIR R4 `consent-state-codes`: `"active"` default, `"draft"`, `"proposed"`, `"rejected"`, `"inactive"`, `"entered-in-error"`), `scope` (`consentscope` / `adr` *"Advanced Care Directive"*), `category: [code]`, `patient: resource:1`, optional `dateTime`, optional `policyRule: {"text": note}`.
- **`Flag` (`alerts`):** `status` (full FHIR R4 `flag-status`: `"active"` default, `"inactive"`, `"entered-in-error"`), `code`, `subject: resource:1`, optional `period.start`.
