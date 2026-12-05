# `ips-summary` FHIR Mapping

> Standing: Normative · FHIR mapping

This document specifies the deterministic mapping from the `ips-summary` input model ([`model.d.ts`](model.d.ts)) to a minified **HL7 FHIR R4 IPS Document `Bundle`**, directly matching [`rust/core/src/bundle.rs`](rust/core/src/bundle.rs).

## 1. Codec Metadata (`shc_info`)

`ips-summary.wasm` exports static `shc_info()` metadata:

- `abi`: `"0.2"`
- `name`: `"ips-summary"`
- `fhirVersion`: `"4.0.1"`
- `bundleType`: `"document"`
- `canonical`: `true`
- `hasEncode`: `true`

`ips-summary` emits a bare FHIR R4 Document `Bundle` directly (it does not carry an embedded SMART Health Link).

## 2. Bundle Envelope & Sequential `resource:N` Addressing

Every entry in `Bundle.entry[]` receives a sequential absolute `fullUrl` of `"resource:" + index` (`resource:0`, `resource:1`, …) and a matching `resource.id` of `String(index)`. Every internal `Reference.reference` uses `"resource:" + targetIndex` (except contained medication references `"#med"`).

### Bundle Root
- `resourceType`: `"Bundle"`
- `id`: `"ips-summary"`
- `meta.profile`: `["http://hl7.org/fhir/uv/ips/StructureDefinition/Bundle-uv-ips"]`
- `identifier`: `{"system":"urn:ietf:rfc:3986","value":"urn:shc2:ips-summary"}`
- `type`: `"document"`
- `timestamp`: `model.date` expanded to an RFC 3339 instant (`YYYY` → `YYYY-01-01T00:00:00Z`, `YYYY-MM` → `YYYY-MM-01T00:00:00Z`, `YYYY-MM-DD` → `YYYY-MM-DDT00:00:00Z`, raw date without `T` appends `T00:00:00Z`).

### Entry Index Allocation Order

| Index | Resource | Profile (`http://hl7.org/fhir/uv/ips/StructureDefinition/...`) |
|---|---|---|
| `resource:0` | `Composition` | `Composition-uv-ips` |
| `resource:1` | `Patient` | `Patient-uv-ips` |
| `resource:2` | `Organization` (author) | *(none)* |
| `resource:3` (if `custodian` present) | `Organization` (custodian) | *(none)* |
| Next `allergies.length` | `AllergyIntolerance` | `AllergyIntolerance-uv-ips` |
| Next `medications.length` | `MedicationStatement` | `MedicationStatement-uv-ips` |
| Next `problems.length` | `Condition` | `Condition-uv-ips` |
| Next `immunizations.length` | `Immunization` | `Immunization-uv-ips` |
| Next `procedures.length` | `Procedure` | `Procedure-uv-ips` |
| Next `results.length` | `Observation` | `Observation-results-uv-ips` |
| Next `2 * devices.length` | Pairs of (`Device`, `DeviceUseStatement`) | `Device-uv-ips`, `DeviceUseStatement-uv-ips` |

## 3. `Composition` (`resource:0`)

- `status`: `"final"`
- `type`: LOINC `60591-5` (*"Patient summary Document"*)
- `subject`: `{"reference":"resource:1"}`
- `date`: `model.date` at its recorded precision
- `author`: `[{"reference":"resource:2"}]`
- `title`: `"International Patient Summary"`
- `custodian`: `{"reference":"resource:3"}` if `custodian` is present, else `{"reference":"resource:2"}`

### Composition Sections

Sections are emitted in fixed order. The first three sections are mandatory; when empty, each emits generated XHTML narrative (`"No known allergies"`, `"No known medications"`, `"No known problems"`) and `emptyReason` (`http://terminology.hl7.org/CodeSystem/list-empty-reason` / `nilknown` / `"Nil Known"`). Sections 4–7 are emitted only when non-empty. Non-empty sections emit an XHTML `<ul><li>...</li></ul>` narrative (Allergy items append `" (<reaction>)"` when `reaction` is present) and `entry[]` references to each corresponding `resource:N` (for Medical Devices, references point to each `DeviceUseStatement`).

| Order | Mandatory? | Title | LOINC Code | LOINC Display | Referenced Resource |
|---:|---|---|---|---|---|
| 1 | Yes | `Allergies and Intolerances` | `48765-2` | `Allergies and adverse reactions Document` | `AllergyIntolerance` |
| 2 | Yes | `Medication Summary` | `10160-0` | `History of Medication use Narrative` | `MedicationStatement` |
| 3 | Yes | `Problem List` | `11450-4` | `Problem list - Reported` | `Condition` |
| 4 | No | `Immunizations` | `11369-6` | `History of Immunization note` | `Immunization` |
| 5 | No | `History of Procedures` | `47519-4` | `History of Procedures Document` | `Procedure` |
| 6 | No | `Results` | `30954-2` | `Relevant diagnostic tests/laboratory data note` | `Observation` |
| 7 | No | `Medical Devices` | `46264-8` | `History of medical device use` | `DeviceUseStatement` |

## 4. Resource Field Mappings

### 4.1 Shared Types
- **`CodeableConcept`:** Emits `coding` (if non-empty; embedded table hits hydrate official SNOMED CT / EDQM / LOINC / IPS Absent displays unless overridden) and optional `text`.
- **`Quantity`:** Emits `{"value":<exact decimal>,"unit":"<u>","system":"http://unitsofmeasure.org","code":"<u>"}`.
- **Dates:** Emitted at recorded precision (`YYYY`, `YYYY-MM`, `YYYY-MM-DD`, or raw ISO string).

### 4.2 `Patient` (`resource:1`) & `Organization` (`resource:2`, optional `resource:3`)
- `Patient`: optional `identifier: [{"value": identifier}]`, fixed `"active": true`, `name: [{"family": family, "given": given}]`, `gender`, `birthDate`.
- `Organization`: `name`, optional `address: [{"country": country}]`.

### 4.3 Clinical Resources
- **`AllergyIntolerance`:** optional `clinicalStatus` (`allergyintolerance-clinical`), fixed `"type": "allergy"`, optional `category: [cat]`, optional `criticality`, `code`, `patient: resource:1`, optional `onsetDateTime`, optional `reaction: [{ manifestation?: [reaction], severity?: "mild"|"moderate"|"severe" }]`.
- **`MedicationStatement`:**
  - If `doseForm` is present: embeds a contained `Medication` (`id: "med"`, profile `Medication-uv-ips`, `code`, `form: doseForm`) and sets `medicationReference: {"reference":"#med"}`.
  - Otherwise: sets `medicationCodeableConcept: code`.
  - Always emits `status` (`"active"` when omitted or `0`/`1`, else `"completed"`, `"stopped"`, `"intended"`), `subject: resource:1`; optional `effectivePeriod.start`, `note: [{"text": note}]`, and `dosage: [{ text?: frequency, route?, doseAndRate?: [{ doseQuantity: dose }] }]`.
- **`Condition`:** optional `clinicalStatus` (`condition-clinical`), optional `verificationStatus` (`condition-ver-status`), fixed `category` (`http://terminology.hl7.org/CodeSystem/condition-category` / `problem-list-item` *"Problem List Item"*), optional `severity` (SNOMED `255604002` Mild / `6736007` Moderate / `24484000` Severe), `code`, `subject: resource:1`, optional `onsetDateTime`.
- **`Immunization`:** `status` (`"not-done"` if `status == 2`, else `"completed"`), `vaccineCode`, `patient: resource:1`, `occurrenceDateTime`, optional `lotNumber`.
- **`Procedure`:** `status` (`"in-progress"` if `status == 2`, else `"completed"`), `code`, `subject: resource:1`, `performedDateTime`.
- **`Observation` (`results`):**
  - `status`: `"final"`, `subject: resource:1`, `effectiveDateTime: date`, `code`.
  - `category` (`observation-category`): auto-categorized as `vital-signs` (*"Vital Signs"*) when the first coding has system `http://loinc.org` and one of the 16 vital-sign LOINC codes (`85354-9`, `8480-6`, `8462-4`, `8867-4`, `9279-1`, `2708-6`, `59408-5`, `8310-5`, `8331-1`, `8302-2`, `29463-7`, `39156-5`, `9843-4`, `59576-9`, `77606-2`, `8287-5`); otherwise categorized as `laboratory` (*"Laboratory"*).
  - Value: one of `valueQuantity`, `valueCodeableConcept`, `valueString`, or none.
  - Optional `interpretation` (`v3-ObservationInterpretation`): `N` Normal, `H` High, `L` Low, `HH` Critical high, `LL` Critical low, `A` Abnormal.
- **`Device` + `DeviceUseStatement`:**
  - `Device` (`resource:<did>`): `type: code`, `patient: resource:1`.
  - `DeviceUseStatement` (`resource:<did+1>`): `status` (`"completed"` if `status == 2`, else `"active"`), `subject: resource:1`, optional `timingPeriod.start`, `device: {"reference":"resource:<did>"}`.
