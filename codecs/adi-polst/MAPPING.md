# `adi-polst` FHIR R4 Mapping

> Standing: Normative · FHIR mapping

This document specifies the deterministic HL7 FHIR R4 Document `Bundle` (and optional card contents wrapper when `shlink` is present) emitted by `adi-polst`'s `shc_decode` (source: `rust/core/src/bundle.rs`).

## 1. Output Contract

- When `shlink` is **absent**, `shc_decode` emits a bare, minified UTF-8 JSON FHIR R4 `Bundle` (`resourceType: "Bundle"`, `type: "document"`).
- When `shlink` is **present**, `shc_decode` emits a card contents object `{"bundle":{...},"shlink":{...}}` conforming to CODEC-ABI v0.2.
- Every bundle entry uses sequential `fullUrl: "resource:N"` (`N = 0, 1, ...`) with matching `resource.id: "N"`. Every internal reference uses `"resource:N"`; relative `Type/id` references are never emitted.

## 2. Sequential Bundle Entry Layout

| Order | Resource | Presence |
|---|---|---|
| `resource:0` | `Composition` | Always |
| `resource:1` | `Patient` | Always |
| next `0..=4` | `RelatedPerson` (Healthcare Agents, priority `1..=4`) | One per item in `proxies[]` |
| next `1` | `Consent` (Advance Directive / POLST authority) | Always |
| next `0..=7` | `ServiceRequest` (Portable Medical Orders) | When `orders` is present (`2..=7` resources) |
| next `0..=5` | `Observation` / `Goal` (Care Experience Preferences) | When `preferences` is present (`1..=5` resources) |
| next `0..=1` | `Practitioner` (Signing Clinician) | When `attestation` has any clinician identity field (`clinicianName`, `clinicianRole`, `clinicianNpi`, or `clinicianPhone`) |
| next `0..=1` | `Provenance` (Signatures, Witnesses & Notarization) | When `attestation` is present |

## 3. Resource Mappings

### 3.1 `Bundle` & `Composition` (`resource:0`)

- `Bundle.type`: `"document"`, `Bundle.timestamp`: `"<effectiveDate>T00:00:00Z"`.
- `Composition.status`: `"final"`, `subject`: `{"reference":"resource:1"}`, `date`: `"<effectiveDate>T00:00:00Z"`.
- `Composition.author`: `[{"reference":"resource:<practitionerId>"}]` when `Practitioner` is emitted; otherwise `[{"reference":"resource:1"}]`.
- `Composition.type` and `title`:
  - `"polst"`: `LOINC 100821-8` (*National POLST form: portable medical order*), title `"Portable Medical Orders (POLST)"`.
  - `"advance-directive"`: `LOINC 42348-3` (*Advance healthcare directives*), title `"Advance Healthcare Directive"`.
  - `"combined"`: both `LOINC 100821-8` and `LOINC 42348-3`, `text: "Advance Directive and Portable Medical Orders (POLST)"`, title `"Advance Healthcare Directive and Portable Medical Orders (POLST)"`.
  - `CodeableConcept` escape: emitted verbatim as `Composition.type`; `Composition.title` uses `text`, falling back to `coding[0].display`, `coding[0].code`, or `coding[0].system`.
- `Composition.category`: `LOINC 42348-3`.
- Optional `Composition.attester[]`:
  - `mode: "personal"`, `time: "<patientSignedDate>T00:00:00Z"`, `party: resource:1` when `attestation.patientSignedDate` is present.
  - `mode: "professional"`, `time: "<clinicianSignedDate>T00:00:00Z"`, `party: resource:<practitionerId>` when both `clinicianSignedDate` and `Practitioner` are present.
- `Composition.section[]` (each with generated XHTML `text` and `entry[]` references):
  1. `"Portable Medical Orders"` (`LOINC 93037-0`) — emitted when `orders` is present; references all order `ServiceRequest`s.
  2. `"Healthcare Agents"` (`LOINC 81335-2`) — emitted when `proxies.length > 0`; references all `RelatedPerson`s.
  3. `"Care Experience Preferences and Goals"` (`LOINC 81334-5`) — emitted when `preferences` is present; references all preference `Observation`s and `Goal`.
  4. `"Advance Directive Consent and Authority"` (`LOINC 42348-3`) — always emitted; references `Consent` (and `Provenance` when `attestation` is present).

### 3.2 `Patient` (`resource:1`)

- `name`: `[{"family": patient.family, "given": patient.given}]`
- Optional `gender`: `patient.gender`
- `birthDate`: `patient.birthDate`
- Optional `address`: `[{"text": patient.addressCityState}]`

### 3.3 `RelatedPerson` (Healthcare Proxies)

Emitted in priority order (`1..=4`):

- `active`: `true`, `patient`: `{"reference":"resource:1"}`
- `relationship[0]`: `v3-RoleCode|HPOWATT` (*healthcare power of attorney*) with `text: "Priority <N>: <scope label or custom summary>"`
- `relationship[1]`: family/legal relationship (`v3-RoleCode`: `SPS`, `CHILD`, `PRN`, `SIB`, `DOMPART`, `FRND`, `POWATT`, `GUARD`; `v3-NullFlavor|OTH` for `"other"`; or the custom `CodeableConcept` emitted verbatim)
- `name`: `[{"text": proxy.name}]`
- `telecom`: primary `phone` (`use: "mobile"`, `rank: 1`), optional `alternatePhone` (`use: "home"`, `rank: 2`), optional `email`

### 3.4 `Consent`

- `status`: `"active"`, `scope`: `consentscope|adr` (*Advanced Care Directive*)
- `category`: `LOINC 42348-3` (plus `LOINC 100821-8` when `documentType` is `"polst"` or `"combined"`, or a second `category` entry carrying the custom `documentType` `CodeableConcept` verbatim)
- `patient`: `{"reference":"resource:1"}`, `dateTime`: `"<effectiveDate>"`
- Optional `performer`: `[{"reference":"resource:1"}]` when `attestation.patientSignedDate` is present
- Optional `policyRule`: `{"text": jurisdiction}`
- `provision`: `type: "permit"`, `period: {"start": effectiveDate[, "end": reviewDate]}`, optional `actor[]` linking each proxy `RelatedPerson` with role `v3-RoleCode|HPOWATT` and scope text (or the custom `scope` `CodeableConcept` verbatim)

### 3.5 Portable Medical Orders (`ServiceRequest`)

All order `ServiceRequest` entries share `status: "active"`, `intent: "order"`, `category` including `LOINC 93037-0`, `subject: resource:1`, `authoredOn: effectiveDate`, and optional `requester: resource:<practitionerId>`:

1. **CPR Order** (always emitted when `orders` present): category `LOINC 75773-2`; `"attempt-cpr"` → SNOMED CT `304252001` (`doNotPerform: false`), `"dnr"` → SNOMED CT `304253006` (`doNotPerform: true`), or custom `CodeableConcept` emitted verbatim as `ServiceRequest.code` (`doNotPerform` omitted).
2. **Medical Interventions Order** (always emitted when `orders` present): category `LOINC 75774-0`; `"full-treatment"` → `LOINC LA22460-2` + SNOMED CT `304252001`; `"selective-treatment"` → `LOINC LA22461-0`; `"comfort-focused"` → `LOINC LA22462-8` + SNOMED CT `133918004`; or custom `CodeableConcept` emitted verbatim as `ServiceRequest.code`. Carries optional `note: [{"text": orders.additionalOrderText}]`.
3. **Intubation** (optional): SNOMED CT `112798008` (*Insertion of endotracheal tube*), `orderDetail[0]` (`{"text": "<keyword>"}` with `doNotPerform: true` iff `"do-not-intubate"`, or custom `CodeableConcept` emitted verbatim as `orderDetail[0]` with `doNotPerform` omitted).
4. **Artificially Administered Nutrition** (optional): category `LOINC 75775-7`, SNOMED CT `61420007` (*Tube feeding of patient*), `orderDetail[0]` (built-in keyword with `doNotPerform: true` iff `"none"`, or custom `CodeableConcept` verbatim with `doNotPerform` omitted).
5. **IV Fluids** (optional): SNOMED CT `430894005` (*Intravenous fluid therapy*), `orderDetail[0]` (built-in keyword with `doNotPerform: true` iff `"none"`, or custom `CodeableConcept` verbatim with `doNotPerform` omitted).
6. **Antibiotics** (optional): SNOMED CT `281789004` (*Antibiotic therapy*), `orderDetail[0]` (built-in keyword with `doNotPerform: true` iff `"none"`, or custom `CodeableConcept` verbatim with `doNotPerform` omitted).
7. **Hospital Transfer** (optional): SNOMED CT `19712007` (*Patient transfer, to another health care facility*), `orderDetail[0]` (built-in keyword with `doNotPerform: true` iff `"do-not-transfer"`, or custom `CodeableConcept` verbatim with `doNotPerform` omitted).

### 3.6 Care Experience & Personal Goals (`Observation` & `Goal`)

Emitted when `preferences` is present (all categorized under `LOINC 81334-5`):

1. **Organ Donation** (`Observation`, when `organDonation != "unspecified"`): `LOINC 75781-5`; `valueCodeableConcept` SNOMED CT `105461009` (*Organ donor*) for `"yes-any"` / `"yes-specified"`, SNOMED CT `160654005` (*Refuses organ donation*) for `"no"`, or custom `CodeableConcept` emitted verbatim (recommended when naming specific organs or tissues).
2. **Autopsy** (`Observation`, when `autopsy != "unspecified"`): `LOINC 75782-3`; `valueString` `"Allowed"` / `"Not wanted"` for built-in keywords, or `valueCodeableConcept` emitted verbatim for a custom `CodeableConcept`.
3. **Preferred Place of Care** (`Observation`, when `preferredPlaceOfCare != "no-preference"`): `LOINC 81365-9`; `valueString` `"Home"` / `"Hospice"` / `"Hospital"` for built-in keywords, or `valueCodeableConcept` emitted verbatim for a custom `CodeableConcept`.
4. **Religious or Cultural Note** (`Observation`, when `religiousOrCulturalNote` is present): `LOINC 81336-0`; `valueString`.
5. **What Matters Most** (`Goal`, when `whatMattersMost` is present): `lifecycleStatus: "active"`, `description.text`, `subject: resource:1`, `expressedBy: resource:1`.

### 3.7 `Practitioner` & `Provenance` (Attestation)

- **`Practitioner`** (emitted when any of `clinicianName`, `clinicianRole`, `clinicianNpi`, `clinicianPhone` is present): optional `identifier` (`http://hl7.org/fhir/sid/us-npi`, zero-padded 10-digit NPI), optional `name[0].text`, optional `telecom[0]` (`phone`), optional `qualification[0].code` (`v2-0360`: `MD`, `NP`, or `PA`, or custom `CodeableConcept` emitted verbatim).
- **`Provenance`** (emitted when `attestation` is present): `target: [resource:0]`, `recorded` (`clinicianSignedDate`, else `patientSignedDate`, else `effectiveDate` at `T00:00:00Z`), `activity` (`v3-ActCode|NOTARIZE` when `notarized == true`), `agent[]` (`author` patient, `verifier` clinician, `attester` witnesses), and optional `signature[]` (ASTM `1.2.840.10065.1.12.1.1` patient author signature and `1.2.840.10065.1.12.1.5` clinician verification signature).

## 4. Terminology Bindings

| System | URI | Usage |
|---|---|---|
| LOINC | `http://loinc.org` | Document types (`100821-8`, `42348-3`), sections & orders (`93037-0`, `75773-2`, `75774-0`, `75775-7`, `81335-2`, `81334-5`, `81336-0`, `75781-5`, `75782-3`, `81365-9`), treatment levels (`LA22460-2`, `LA22461-0`, `LA22462-8`) |
| SNOMED CT | `http://snomed.info/sct` | Resuscitation (`304252001`, `304253006`), comfort (`133918004`), interventions (`112798008`, `61420007`, `430894005`, `281789004`, `19712007`), organ donation (`105461009`, `160654005`) |
| HL7 v3 RoleCode | `http://terminology.hl7.org/CodeSystem/v3-RoleCode` | `HPOWATT`, `SPS`, `CHILD`, `PRN`, `SIB`, `DOMPART`, `FRND`, `POWATT`, `GUARD` |
| HL7 v3 NullFlavor | `http://terminology.hl7.org/CodeSystem/v3-NullFlavor` | `OTH` (other proxy relationship) |
| HL7 Consent Scope | `http://terminology.hl7.org/CodeSystem/consentscope` | `adr` (*Advanced Care Directive*) |
| HL7 v2 Degree/License | `http://terminology.hl7.org/CodeSystem/v2-0360` | `MD`, `NP`, `PA` |
| HL7 v3 ActCode | `http://terminology.hl7.org/CodeSystem/v3-ActCode` | `NOTARIZE` |
| HL7 Provenance Participant | `http://terminology.hl7.org/CodeSystem/provenance-participant-type` | `author`, `verifier`, `attester` |
| ISO/ASTM Signature Type | `urn:iso-astm:E1762-95:2013` | `1.2.840.10065.1.12.1.1`, `1.2.840.10065.1.12.1.5` |
| US NPI | `http://hl7.org/fhir/sid/us-npi` | Signing clinician 10-digit NPI |

## 5. Derived-Artifact Provenance

`adi-polst` emits only direct structured advance directive, healthcare proxy, medical order, care preference, and attestation resources; it does not synthesize derived clinical resources or `codec-derived` tags.
