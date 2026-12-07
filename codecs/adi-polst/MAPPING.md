# `adi-polst` FHIR R4 Mapping

> Standing: Normative · FHIR mapping

This document specifies the deterministic HL7 FHIR R4 Document `Bundle` card-contents contract encoded by `shc_encode` and emitted by `shc_decode` for `adi-polst` (source: `rust/core/src/bundle.rs`, `json.rs`, and `profiles/input/fsh/*.fsh`).

## 1. Input & Output Envelope Contract

- `shc_encode` accepts ONLY the canonical CODEC-ABI v0.2 card contents object `{"bundle": <Shc2AdiPolstBundle>}` or `{"bundle": <Shc2AdiPolstBundle>, "shlink": <ShlInput>}`. Bare `Bundle` objects, empty `{}`, link-only `{"shlink": ...}`, unknown keys, duplicate keys, `contained` resources, `modifierExtension`s, unrepresented extensions, primitive extensions (`_*`), `entered-in-error` clinical statuses, and dangling references are strictly rejected. Only the two natively modeled PACIO ADI 2.0 extensions — `adi-document-revoke-status` (on `Composition`) and `adi-enclosedPrecondition-extension` (on preference `Observation` or `Goal.description`) — are permitted.
- `shc_decode` ALWAYS emits a canonical minified UTF-8 JSON card contents object: `{"bundle":{...}}` when `shlink` is absent, or `{"bundle":{...},"shlink":{...}}` when `shlink` is present (via `shc2_codec_kit::fhir_bundle::emit_card_contents_with_shl`).
- `Bundle` and every resource entry are tagged with their closed profile URL under `https://lab.smarthealth.cards/StructureDefinition/shc2-adi-polst-*` (deriving directly from `hl7.fhir.us.pacio-adi#2.0.0-ballot` and `hl7.fhir.us.core#8.0.0`).
- Every decoded bundle entry uses sequential `fullUrl: "resource:N"` (`N = 0, 1, ...`) with matching `resource.id: "N"`. Every internal reference uses `"resource:N"`. On `shc_encode`, `resource:N`, `urn:uuid:...`, and relative `ResourceType/id` internal references are resolved interchangeably.

## 2. Sequential Bundle Entry Layout

| Order | Resource | Closed Profile (`shc2-adi-polst-*`) | Upstream Parent | Presence |
|---|---|---|---|---|
| `resource:0` | `Composition` | `shc2-adi-polst-composition` | `Composition` | Always (`entry[0]`) |
| `resource:1` | `Patient` | `shc2-adi-polst-patient` | `us-core-patient` (`8.0.0`) | Always |
| next `0..=4` | `RelatedPerson` (Healthcare Agents, priority `1..=4`) | `shc2-adi-polst-proxy` | `ADI-HealthcareAgentParticipant` (`2.0.0-ballot`) | One per proxy |
| next `1` | `Consent` (Advance Directive / POLST authority) | `shc2-adi-polst-consent` | `Consent` | Always |
| next `0..=7` | `ServiceRequest` (Portable Medical Orders) | `shc2-adi-polst-order` | `ServiceRequest` | When orders present (`1..=7`) |
| next `0..=5` | `Observation` / `Goal` (Care Preferences & Goals) | `shc2-adi-polst-preference-observation` / `shc2-adi-polst-goal` | `ADI-CareExperiencePreference` / `ADI-PersonalGoal` (`2.0.0-ballot`) | When preferences/goal present (`1..=5`) |
| next `0..=1` | `Practitioner` (Signing Clinician) | `shc2-adi-polst-practitioner` | `Practitioner` | When clinician identity present |
| next `0..=1` | `Provenance` (Attestation, Witnesses & Notarization) | `shc2-adi-polst-provenance` | `Provenance` | When attestation present |

## 3. Resource Mappings

### 3.1 `Bundle` & `Composition` (`resource:0`)

- `Bundle.meta.profile`: `["https://lab.smarthealth.cards/StructureDefinition/shc2-adi-polst-bundle"]`.
- `Bundle.identifier` (`bdl-9`): explicit `{ "system", "value" }` if supplied, or deterministically derived `{ "system": "urn:ietf:rfc:3986", "value": "urn:uuid:<uuid-v5>" }` from `SHA-256(wire)` when omitted (folded back to 0 extra wire bytes on re-encode).
- `Bundle.type`: `"document"`.
- `Bundle.timestamp` (`bdl-10`): explicit FHIR R4 `instant` if distinct from `<effectiveDate>T00:00:00Z`, else `"<effectiveDate>T00:00:00Z"`.
- `Composition.status`: `"final"`, `subject`: `{"reference":"resource:1"}`, `date`: `"<effectiveDate>T00:00:00Z"`.
- `Composition.author`: `[{"reference":"resource:<practitionerId>"}]` when `Practitioner` is emitted; otherwise `[{"reference":"resource:1"}]`.
- `Composition.type` and `title`:
  - POLST: `LOINC 100821-8` (*National POLST form: portable medical order panel*), title `"Portable Medical Orders (POLST)"`.
  - Advance Directive: `LOINC 42348-3` (*Advance Healthcare Directives*), title `"Advance Healthcare Directive"`.
  - Combined: `LOINC 100821-8` + `LOINC 42348-3`, `text: "Advance Directive and Portable Medical Orders (POLST)"`, title `"Advance Healthcare Directive and Portable Medical Orders (POLST)"`.
  - `CodeableConcept` escape: emitted verbatim as `Composition.type`; `Composition.title` uses `text`, falling back to `coding[0].display`, `coding[0].code`, or `coding[0].system`.
- `Composition.category`: `LOINC 42348-3` (*Advance Healthcare Directives*).
- Optional `Composition.attester[]`:
  - `mode: "personal"`, `time: "<patientSignedDate>T00:00:00Z"`, `party: resource:1` when patient signed.
  - `mode: "professional"`, `time: "<clinicianSignedDate>T00:00:00Z"`, `party: resource:<practitionerId>` when both clinician signature date and `Practitioner` are present.
- `Composition.section[]` (each with generated XHTML `text` and `entry[]` references):
  1. `"Portable Medical Orders"` (`LOINC 93037-0`, *Portable Medical Order Form*) — when orders present; references all order `ServiceRequest`s.
  2. `"Healthcare Agents"` (`LOINC 81335-2`, *Patient Healthcare agent*) — when proxies present; references all `RelatedPerson`s.
  3. `"Care Experience Preferences and Goals"` (`LOINC 81337-8`, *Patient Goals, preferences, and priorities upon death*) — when preferences/goal present; references all preference `Observation`s and `Goal`.
  4. `"Advance Directive Consent and Authority"` (`LOINC 42348-3`, *Advance Healthcare Directives*) — always emitted; references `Consent` (and `Provenance` when attestation present).

### 3.2 `Patient` (`resource:1`)

- `identifier`: `[{"system": ..., "value": ...}]` (US Core 8.0.0 `1..1`; deterministically derived RFC 4122 UUID v5 under `urn:ietf:rfc:3986` when omitted, folded to 0 extra wire bytes)
- `name`: `[{"family": ..., "given": [...]}]` (`1..=4` given names)
- Optional `gender`: `"male" | "female" | "other" | "unknown"`
- `birthDate`: `YYYY-MM-DD`
- Optional `address`: `[{"text": "..."}]`

### 3.3 `RelatedPerson` (Healthcare Proxies)

Emitted in priority order (`1..=4`, derived from PACIO `ADI-HealthcareAgentParticipant`):

- `text`: generated XHTML narrative (`status: "generated"`)
- `active`: `true`, `patient`: `{"reference":"resource:1"}`
- `relationship[0]`: `v3-RoleCode|HPOWATT` (*healthcare power of attorney*) with `text: "Priority <N>: <scope label or custom summary>"`
- `relationship[1]`: family/legal relationship (`v3-RoleCode`: `SPS`, `CHILD`, `PRN`, `SIB`, `DOMPART`, `FRND`, `POWATT`, `GUARD`; `v3-NullFlavor|OTH` for other; or custom `CodeableConcept` emitted verbatim)
- `name`: `[{"text": "..."}]`
- `telecom`: optional primary `phone` (`use: "mobile"`, `rank: 1`), optional alternate `phone` (`use: "home"`, `rank: 2`), optional `email` (at least one `phone` or `email` required — Rule A supports email-only proxies without fabricating phone numbers)

### 3.4 `Consent`

- `status`: `"active"`, `scope`: `consentscope|adr` (*Advanced Care Directive*)
- `category`: `LOINC 42348-3` (plus `LOINC 100821-8` for POLST / combined, or a second `category` entry carrying the custom `documentType` `CodeableConcept` verbatim)
- `patient`: `{"reference":"resource:1"}`, `dateTime`: `"<effectiveDate>"`
- Optional `performer`: `[{"reference":"resource:1"}]` when patient signed
- Required `policyRule` (`ppc-1`): `{"text": "<jurisdiction>"}` when jurisdiction is encoded, else `{"text": "Unspecified jurisdiction"}`
- `provision`: `type: "permit"`, `period: {"start": effectiveDate[, "end": reviewDate]}`, optional `actor[]` linking each proxy `RelatedPerson` in priority order with role `v3-RoleCode|HPOWATT` + scope text (or custom `scope` `CodeableConcept` verbatim)

### 3.5 Portable Medical Orders (`ServiceRequest`)

All order `ServiceRequest` entries (`1..=7` independently optional slots — Rule C supports partial PACIO ADI 2.0 PMO order sets such as CPR-only) share `status: "active"`, `intent: "order" | "directive"`, `category` including `LOINC 93037-0` (*Portable Medical Order Form*), `subject: resource:1`, `authoredOn: effectiveDate`, and optional `requester: resource:<practitionerId>`:

1. **CPR Order** (optional): category `LOINC 100822-6` (*Cardiopulmonary resuscitation orders*); attempt CPR -> `SNOMED CT 304252001` (*For resuscitation*, `doNotPerform: false`); DNR -> `SNOMED CT 304253006` (*Not for resuscitation*, `doNotPerform: true`); or custom `CodeableConcept` verbatim (e.g., PACIO ADI 2.0 PMO `LOINC LA33470-8`) with optional `doNotPerform: true | false`.
2. **Medical Interventions Order** (optional): category `LOINC 100823-4` (*Initial portable medical treatment orders*); full treatment -> `LOINC LA33473-2` (*Full treatments*) + `SNOMED CT 304252001`; selective treatment -> `LOINC LA33474-0` (*Selective treatments*); comfort-focused -> `LOINC LA33475-7` (*Comfort-focused treatments*) + `SNOMED CT 133918004` (*Comfort measures*); or custom `CodeableConcept` verbatim. Carries optional `note: [{"text": "..."}]`.
3. **Intubation** (optional): `SNOMED CT 112798008` (*Insertion of endotracheal tube*), `orderDetail[0]` (`"allowed"` / `"trial-only"` / `"do-not-intubate"` with `doNotPerform: true` iff `"do-not-intubate"`, or custom `CodeableConcept` verbatim with `doNotPerform` omitted).
4. **Artificially Administered Nutrition** (optional): category `LOINC 100825-9` (*Medically assisted nutrition orders*), `SNOMED CT 229912004` (*Enteral feeding*), `orderDetail[0]` (`"long-term"` / `"trial-only"` / `"none"` with `doNotPerform: true` iff `"none"`, or custom `CodeableConcept` verbatim with `doNotPerform` omitted).
5. **IV Fluids** (optional): `SNOMED CT 281800008` (*Intravenous fluid replacement*), `orderDetail[0]` (`"allowed"` / `"comfort-only"` / `"none"` with `doNotPerform: true` iff `"none"`, or custom `CodeableConcept` verbatim with `doNotPerform` omitted).
6. **Antibiotics** (optional): `SNOMED CT 281789004` (*Antibiotic therapy*), `orderDetail[0]` (`"full"` / `"comfort-only"` / `"none"` with `doNotPerform: true` iff `"none"`, or custom `CodeableConcept` verbatim with `doNotPerform` omitted).
7. **Hospital Transfer** (optional): `SNOMED CT 19712007` (*Patient transfer, to another health care facility*), `orderDetail[0]` (`"transfer-if-needed"` / `"comfort-only-transfer"` / `"do-not-transfer"` with `doNotPerform: true` iff `"do-not-transfer"`, or custom `CodeableConcept` verbatim with `doNotPerform` omitted).

### 3.6 Care Experience Preferences & Personal Goals (`Observation` & `Goal`)

All preference `Observation` entries derive from PACIO `ADI-CareExperiencePreference`, carry generated `text`, `category` codings `ADIPreferenceCategoryCS#care-experience-preference` + `LOINC 81337-8`, and optional `extension[adi-enclosedPrecondition-extension]`:

1. **Organ Donation** (`Observation`): `LOINC 75781-5` (*Thoughts on organ and tissue donations Narrative - Reported*); `valueCodeableConcept` `SNOMED CT 105461009` (*Organ donor*) for yes-any / yes-specified, `SNOMED CT 161034004` (*Not willing to be a donor*) for no, or custom `CodeableConcept` verbatim.
2. **Autopsy** (`Observation`): `LOINC 75782-3` (*Thoughts regarding autopsy Narrative - Reported*); `valueString` `"Allowed"` / `"Not wanted"`, or `valueCodeableConcept` verbatim for custom escape.
3. **Preferred Location of Care** (`Observation`): `LOINC 75780-7` (*Preferred location to spend final days if possible to choose Narrative - Reported*); `valueString` `"Home"` / `"Hospice"` / `"Hospital"`, or `valueCodeableConcept` verbatim for custom escape.
4. **Religious or Cultural Beliefs** (`Observation`): `LOINC 81364-2` (*Religious or cultural beliefs Narrative - Reported*); `valueString`.
5. **What Matters Most** (`Goal`, derived from PACIO `ADI-PersonalGoal`): generated `text`, `lifecycleStatus` (`proposed | planned | accepted | active | on-hold | completed | cancelled | rejected`, Rule B), `category: [LOINC 87528-6]` (*Personal health goal*), `description.text` + optional `description.extension[adi-enclosedPrecondition-extension]`, `subject: resource:1`, `expressedBy: resource:1`.

### 3.7 `Practitioner` & `Provenance` (Attestation)

- **`Practitioner`** (emitted when any clinician identity field is present; requires `Provenance`): optional `identifier` (`http://hl7.org/fhir/sid/us-npi`, 10-digit NPI), optional `name[0].text`, optional `telecom[0]` (`phone`), optional `qualification[0].code` (`v2-0360`: `MD`, `NP`, or `PA`, or custom `CodeableConcept` verbatim).
- **`Provenance`** (emitted when attestation is present): `target: [resource:0]`, `recorded` (`clinicianSignedDate`, else `patientSignedDate`, else `effectiveDate` at `T00:00:00Z`), `activity` (`v3-DocumentCompletion#LA` *legally authenticated* when notarized; `v3-DataOperation#CREATE` *create* otherwise), `agent[]` (`author` patient, `verifier` clinician, `attester` witnesses), and optional `signature[]` (ASTM `1.2.840.10065.1.12.1.1` patient author signature and `1.2.840.10065.1.12.1.5` clinician verification signature).

## 4. Terminology Bindings (Verified against `tx.fhir.org`)

| System | URI | Usage |
|---|---|---|
| LOINC | `http://loinc.org` | Document types (`100821-8`, `42348-3`), National POLST orders (`93037-0`, `100822-6`, `100823-4`, `100825-9`, `LA33473-2`, `LA33474-0`, `LA33475-7`), sections & preferences (`81335-2`, `81337-8`, `75781-5`, `75782-3`, `75780-7`, `81364-2`, `87528-6`) |
| SNOMED CT | `http://snomed.info/sct` | Resuscitation (`304252001`, `304253006`), comfort (`133918004`), interventions (`112798008`, `229912004`, `281800008`, `281789004`, `19712007`), organ donation (`105461009`, `161034004`) |
| HL7 v3 RoleCode | `http://terminology.hl7.org/CodeSystem/v3-RoleCode` | `HPOWATT`, `SPS`, `CHILD`, `PRN`, `SIB`, `DOMPART`, `FRND`, `POWATT`, `GUARD` |
| HL7 v3 NullFlavor | `http://terminology.hl7.org/CodeSystem/v3-NullFlavor` | `OTH` (other proxy relationship) |
| HL7 Consent Scope | `http://terminology.hl7.org/CodeSystem/consentscope` | `adr` (*Advanced Care Directive*) |
| HL7 v2 Degree/License | `http://terminology.hl7.org/CodeSystem/v2-0360` | `MD`, `NP`, `PA` |
| HL7 v3 DocumentCompletion | `http://terminology.hl7.org/CodeSystem/v3-DocumentCompletion` | `LA` (*legally authenticated* — notarized attestation) |
| HL7 v3 DataOperation | `http://terminology.hl7.org/CodeSystem/v3-DataOperation` | `CREATE` (*create* — non-notarized attestation) |
| HL7 Provenance Participant | `http://terminology.hl7.org/CodeSystem/provenance-participant-type` | `author`, `verifier`, `attester` |
| ISO/ASTM Signature Type | `urn:iso-astm:E1762-95:2013` | `1.2.840.10065.1.12.1.1`, `1.2.840.10065.1.12.1.5` |
| US NPI | `http://hl7.org/fhir/sid/us-npi` | Signing clinician 10-digit NPI |

## 5. Derived-Artifact Provenance

`adi-polst` emits only direct structured advance directive, healthcare proxy, medical order, care preference, and attestation resources; it does not synthesize derived clinical resources or `codec-derived` tags.
