# `ips-full` FHIR Mapping

> Standing: Normative · FHIR mapping

This document specifies the deterministic mapping from the `ips-full` input model ([`model.d.ts`](model.d.ts)) to CODEC-ABI v0.2 card contents JSON and HL7 FHIR R4 IPS (`hl7.fhir.uv.ips#2.0.1`) Document Bundles conforming to the strictly closed `Shc2IpsBundle` derivative profile suite ([`profiles/`](profiles/README.md)), directly matching [`rust/core/src/bundle.rs`](rust/core/src/bundle.rs).

## 1. Codec Metadata (`shc_info`)

`ips-full.wasm` exports static `shc_info()` metadata:

- `abi`: `"0.2"`
- `name`: `"ips-full"`
- `version`: `"1.0.0"`
- `fhirVersion`: `"4.0.1"`
- `bundleType`: `"document"`
- `canonical`: `true`
- `profileHints`: `["https://lab.smarthealth.cards/StructureDefinition/shc2-ips-bundle", "http://hl7.org/fhir/uv/ips/StructureDefinition/Bundle-uv-ips"]`
- `maxMemoryPages`: `512`
- `hasEncode`: `true`

## 2. Top-Level Output Shapes (`shc_decode`)

Output is minified UTF-8 JSON with fixed key order:

| `has_clinical` | `has_shlink` | Emitted JSON |
|---|---|---|
| `true` | `false` | Bare FHIR R4 IPS Document `Bundle` |
| `true` | `true` | `{"bundle":<Bundle>,"shlink":{...}}` |
| `false` | `true` | `{"shlink":{...}}` |

Embedded link JSON (`shlink`) is emitted by `shc2_codec_kit::shlink::emit_shlink_json`: `{"url":"...","key":"<43-char-base64url>"[,"exp":...][,"flag":"..."][,"label":"..."]}`.

## 3. Closed Derivative Profiles & FHIR Model Alignment

Every decoded clinical Bundle conforms simultaneously to:
1. **`Shc2IpsBundle`** (`https://lab.smarthealth.cards/StructureDefinition/shc2-ips-bundle`) — the root of **28 strictly closed derivative profiles** (`23` resource profiles + `5` closed datatype profiles: `Shc2IpsCoding`, `Shc2IpsCodeableConcept`, `Shc2IpsQuantity`, `Shc2IpsSimpleQuantity`, `Shc2IpsPeriod`) and **11 closed ValueSets** compiled from FSH in [`profiles/`](profiles/README.md).
2. **Upstream HL7 IPS 2.0.1** (`http://hl7.org/fhir/uv/ips/StructureDefinition/Bundle-uv-ips`, `hl7.fhir.uv.ips#2.0.1`), which is `Shc2IpsBundle`'s `baseDefinition`.

> **Golden Principle:** *"Omit from `model.d.ts` only what is totally implied and non-variable, or where user-supplied input adds no clarity. Map everything else directly and symmetrically to FHIR unless there is a strong, documented reason not to."*

Every resource field name, reusable datatype (`Identifier`, `HumanName`, `Address`, `Period`, `SimpleQuantity`, `Quantity`, `Coding`, `CodeableConcept`, `Annotation`, `Dosage`, `ObservationReferenceRange`, `ObservationComponent`, `AllergyReaction`, `MedicationResource`, `DeviceResource`), and FHIR array shape in [`model.d.ts`](model.d.ts) mirrors FHIR R4 / IPS 2.0.1 1:1. Only three structural simplifications are taken in `model.d.ts`, each strictly justified:

1. **Document envelope and graph boilerplate omitted:** `Bundle.entry[]`, `fullUrl`, `id`, `subject`/`patient` references, `Composition.section` wrappers, constant `resourceType` (except the `MedicationStatement`/`MedicationRequest` discriminator), and generated section narratives (while optional `Bundle.identifier`, optional `Bundle.timestamp`, top-level `Medication` via `medication: { code, form? }`, and top-level `Device` via `device: { type }` remain directly expressible and symmetric with FHIR).
2. **Fixed profile constants omitted:** `Flag.status = "active"`, `Condition.category = condition-category|problem-list-item`, `Consent.scope = consentscope|adr`, and fixed `Observation.status = "final"` / `Observation.category` on `vitalSigns`, `socialHistory`, and `pregnancy`.
3. **Required-ValueSet single-coding status `CodeableConcept`s represented as string union enums:** `Condition.clinicalStatus`, `Condition.verificationStatus`, `AllergyIntolerance.clinicalStatus`, `AllergyIntolerance.verificationStatus`, and `emptyReasons` use `@code`-bound string union enums so TypeScript and JSON Schema enforce the exact closed ValueSet codes directly.

## 4. Bundle Envelope & Sequential `resource:N` Addressing

Every entry in `Bundle.entry[]` receives a sequential absolute `fullUrl` of `"resource:" + index` (`resource:0`, `resource:1`, …) and a matching `resource.id` of `String(index)`. Every internal `Reference.reference` uses `"resource:" + targetIndex`. Contained resources are forbidden (`contained 0..0` IG-wide and `shc2-bdl-no-contained`).

### Bundle Root
- `resourceType`: `"Bundle"`
- `meta.profile`: `["https://lab.smarthealth.cards/StructureDefinition/shc2-ips-bundle"]`
- `identifier`: `model.identifier` verbatim when present (`{ system?, value }`); when omitted, deterministically derived as `{"system":"urn:ietf:rfc:3986","value":"urn:uuid:<uuid>"}` where `<uuid>` is an RFC 4122 version-5 UUID from `SHA-256(wirePayload)` (1 wire bit).
- `type`: `"document"`
- `timestamp`: `model.timestamp` when present, or `model.date` when omitted, expanded to an RFC 3339 instant (`YYYY` → `YYYY-01-01T00:00:00Z`, `YYYY-MM` → `YYYY-MM-01T00:00:00Z`, `YYYY-MM-DD` → `YYYY-MM-DDT00:00:00Z`, raw date without `T` appends `T00:00:00Z`).

### Entry Index Allocation & Profile URLs

All profile URLs use the prefix `https://lab.smarthealth.cards/StructureDefinition/` (each derived directly from its upstream `hl7.fhir.uv.ips#2.0.1` or FHIR R4 parent):

| Index | Resource | Closed Profile ID (`shc2-ips-*`) | Upstream Base Profile |
|---|---|---|---|
| `resource:0` | `Composition` | `shc2-ips-composition` | `Composition-uv-ips` |
| `resource:1` | `Patient` | `shc2-ips-patient` | `Patient-uv-ips` |
| `resource:2` | `Organization` (author) | `shc2-ips-organization` | `Organization-uv-ips` |
| `resource:3` (if `custodian` present) | `Organization` (custodian) | `shc2-ips-organization` | `Organization-uv-ips` |
| Next `allergies.length` | `AllergyIntolerance` | `shc2-ips-allergy-intolerance` | `AllergyIntolerance-uv-ips` |
| Next medication entries (1 or 2 per item) | `MedicationStatement` or `MedicationRequest` (+ hoisted `Medication`) | `shc2-ips-medication-statement`, `shc2-ips-medication-request`, `shc2-ips-medication` | `MedicationStatement-uv-ips`, `MedicationRequest-uv-ips`, `Medication-uv-ips` |
| Next `problems.length` | `Condition` | `shc2-ips-condition` | `Condition-uv-ips` |
| Next `immunizations.length` | `Immunization` | `shc2-ips-immunization` | `Immunization-uv-ips` |
| Next `procedures.length` | `Procedure` | `shc2-ips-procedure` | `Procedure-uv-ips` |
| Next `results.length` | `Observation` | `shc2-ips-observation-lab` or `shc2-ips-observation-radiology` | `Observation-results-laboratory-pathology-uv-ips` / `Observation-results-radiology-uv-ips` |
| Next `vitalSigns.length` | `Observation` | `shc2-ips-observation-vital-sign` | FHIR R4 `vitalsigns` |
| Next `2 * devices.length` | Pairs of (`Device`, `DeviceUseStatement`) | `shc2-ips-device`, `shc2-ips-device-use-statement` | `Device-uv-ips`, `DeviceUseStatement-uv-ips` |
| Next `socialHistory.length` | `Observation` | `shc2-ips-observation-tobacco-use` or `shc2-ips-observation-alcohol-use` | `Observation-tobaccouse-uv-ips` / `Observation-alcoholuse-uv-ips` |
| Next `pregnancy.length` | `Observation` | `shc2-ips-observation-pregnancy-status`, `shc2-ips-observation-pregnancy-edd`, or `shc2-ips-observation-pregnancy-outcome` | `Observation-pregnancy-{status,edd,outcome}-uv-ips` |
| Next `advanceDirectives.length` | `Consent` | `shc2-ips-consent` | FHIR R4 `Consent` |
| Next `alerts.length` | `Flag` | `shc2-ips-flag` | `Flag-alert-uv-ips` |

## 5. `Composition` (`resource:0`)

- `status`: `"final"`
- `type`: LOINC `60591-5` (*"Patient summary Document"*)
- `subject`: `{"reference":"resource:1"}`
- `date`: `model.date` expanded to an RFC 3339 instant (same expansion rule as `Bundle.timestamp`)
- `author`: `[{"reference":"resource:2"}]`
- `title`: `"International Patient Summary"`
- `custodian`: `{"reference":"resource:3"}` if `custodian` is present, else `{"reference":"resource:2"}`

### Composition Sections

Sections are emitted in fixed order. The first three sections are mandatory; when a mandatory section has zero entries, it emits a generated XHTML narrative and an `emptyReason` from `http://terminology.hl7.org/CodeSystem/list-empty-reason`:

| `emptyReasons.<section>` | Code | Display | Generated Narrative (`<div>...</div>`) |
|---|---|---|---|
| `"nilknown"` *(default)* | `nilknown` | `Nil Known` | `No known <kind>` |
| `"unavailable"` | `unavailable` | `Unavailable` | `Information unavailable: <kind>` |
| `"notasked"` | `notasked` | `Not Asked` | `Not asked: <kind>` |
| `"closed"` | `closed` | `Closed` | `List closed: <kind>` |

Sections 4–12 are emitted only when non-empty. Non-empty sections generate an XHTML `<ul><li>...</li></ul>` listing each item's label (`text` → first coding `display` → first coding `code` → `"Unspecified"`) and `entry[]` references to each corresponding `resource:N`:
- For **Medication List**, each `section.entry[]` references the `MedicationStatement` or `MedicationRequest` (not the hoisted `Medication` entry).
- For **Medical Devices**, each `section.entry[]` references the `DeviceUseStatement` (`resource:<did+1>`).
- For **History of Pregnancy**, when at least one Pregnancy Status (`82810-3`) entry is present, Pregnancy EDD entries (`11778-8`/`11779-6`/`11780-4`) are linked via `PregnancyStatus.hasMember` (pairing the $k$-th status with the $k$-th EDD) and omitted from `section.entry[]` per `Composition-uv-ips`.

| Order | Mandatory? | Title | LOINC Code | Official LOINC Display | Referenced Resource(s) |
|---:|---|---|---|---|---|
| 1 | Yes | `Allergies and Intolerances` | `48765-2` | `Allergies and adverse reactions Document` | `AllergyIntolerance` |
| 2 | Yes | `Medication List` | `10160-0` | `History of Medication use Narrative` | `MedicationStatement` / `MedicationRequest` |
| 3 | Yes | `Problem List` | `11450-4` | `Problem list - Reported` | `Condition` |
| 4 | No | `Immunizations` | `11369-6` | `History of Immunization note` | `Immunization` |
| 5 | No | `History of Procedures` | `47519-4` | `History of Procedures Document` | `Procedure` |
| 6 | No | `Diagnostic Results` | `30954-2` | `Relevant diagnostic tests/laboratory data note` | `Observation` |
| 7 | No | `Vital Signs` | `8716-3` | `Vital signs note` | `Observation` |
| 8 | No | `Medical Devices` | `46264-8` | `History of medical device use` | `DeviceUseStatement` |
| 9 | No | `Social History` | `29762-2` | `Social history note` | `Observation` |
| 10 | No | `History of Pregnancy` | `10162-6` | `History of pregnancies Narrative` | `Observation` |
| 11 | No | `Advance Directives` | `42348-3` | `Advance Healthcare Directives` | `Consent` |
| 12 | No | `Alerts` | `104605-1` | `Alert` | `Flag` |

## 6. Resource Field Mappings

### 6.1 Shared Datatypes & `data-absent-reason: unknown`
- **`CodeableConcept` (`Shc2IpsCodeableConcept`):** Emits `coding` (up to 8 `Shc2IpsCoding` entries; in-pack codings always hydrate official `TPK1` `display` unless overridden) and optional `text`.
- **`SimpleQuantity` (`Shc2IpsSimpleQuantity`):** Emits `{"value":<exact decimal>,"unit":"<u>","system":"http://unitsofmeasure.org","code":"<u>"}`.
- **`Quantity` (`Shc2IpsQuantity`):** Same as `SimpleQuantity`, with optional `"comparator":"<"|"<="|">="|">"` immediately after `"value"`.
- **`Period` (`Shc2IpsPeriod`):** Emits optional `start` and/or `end` (at least one present).
- **Dates:** Emitted verbatim at recorded precision (`YYYY`, `YYYY-MM`, `YYYY-MM-DD`, or raw ISO string).
- **`data-absent-reason: unknown`:** The only extension permitted by `Shc2IpsBundle`'s `shc2-bdl-no-ext` invariant is `{"url":"http://hl7.org/fhir/StructureDefinition/data-absent-reason","valueCode":"unknown"}`, emitted deterministically in three IPS 2.0.1 mandatory slots:
  1. `MedicationStatement._effectiveDateTime` when both `effectiveDateTime` and `effectivePeriod` are omitted.
  2. `DeviceUseStatement._timingDateTime` when both `timingDateTime` and `timingPeriod` are omitted.
  3. `Observation.performer` (`[{"extension":[{"url":"...data-absent-reason","valueCode":"unknown"}]}]`) on Laboratory and Radiology `ResultObservation` entries so the decoder never fabricates that the summary `author` ran the lab test.

### 6.2 `Patient` (`resource:1`) & `Organization` (`resource:2`, optional `resource:3`)
- **`Patient` (`shc2-ips-patient`):** optional `identifier: [{ system?, value }]`, `name: [{ family, given }]`, `gender`, `birthDate`.
- **`Organization` (`shc2-ips-organization`):** `name`, optional `address: [{ country }]`.

### 6.3 Clinical Resources
- **`AllergyIntolerance` (`shc2-ips-allergy-intolerance`):**
  - `clinicalStatus` (`allergyintolerance-clinical`, `"active"` default / `"resolved"` / `"inactive"`), optional `verificationStatus` (`allergyintolerance-verification`, `"unconfirmed"` / `"confirmed"` / `"refuted"`), optional `type` (`"allergy"` / `"intolerance"`), optional `category: [cat]`, optional `criticality`, `code`, `patient: resource:1`, optional `onsetDateTime`, optional `reaction: [{ manifestation: [cc], severity?: "mild"|"moderate"|"severe" }]`.
- **`MedicationStatement` (`shc2-ips-medication-statement`) & `MedicationRequest` (`shc2-ips-medication-request`) + top-level `Medication` (`shc2-ips-medication`):**
  - **Symmetric `medication[x]` choice (`contained 0..0`):** Both `MedicationStatement` and `MedicationRequest` accept **exactly one** of `medicationCodeableConcept` (emitted inline with no separate `Medication` entry) or `medication: { code, form? }` (which allocates a companion top-level `Medication` Bundle entry at `resource:<id+1>` carrying `code` and optional `form`, referenced via `medicationReference`).
  - **`MedicationStatement`:** `status` (`"active"` default, `"completed"`, `"intended"`, `"stopped"`, `"on-hold"`, `"unknown"`, `"not-taken"`), `medicationCodeableConcept` or `medicationReference`, `subject: resource:1`, `effectiveDateTime` / `effectivePeriod` / `_effectiveDateTime` (`data-absent-reason: unknown`), optional `note: [{ text }]`, optional `dosage: [{ text?, asNeededBoolean?, route?, doseAndRate?: [{ doseQuantity }] }]`.
  - **`MedicationRequest`:** `status` (`"active"` default, `"completed"`, `"stopped"`, `"on-hold"`, `"unknown"`), `intent` (`"order"` default, `"plan"`), `medicationCodeableConcept` or `medicationReference`, `subject: resource:1`, optional `authoredOn`, optional `dosageInstruction: [{ text?, asNeededBoolean?, route?, doseAndRate?: [{ doseQuantity }] }]`.
- **`Condition` (`shc2-ips-condition`):**
  - Optional `clinicalStatus` (`condition-clinical`: `"active"`, `"recurrence"`, `"relapse"`, `"inactive"`, `"remission"`, `"resolved"`), optional `verificationStatus` (`condition-ver-status`: `"unconfirmed"`, `"provisional"`, `"differential"`, `"confirmed"`, `"refuted"`), fixed `category: [condition-category|problem-list-item "Problem List Item"]`, optional `severity` (fast-path SNOMED `255604002` *"Mild"* / `6736007` *"Moderate severity"* / `24484000` *"Severe"* or arbitrary `CodeableConcept`), `code`, `subject: resource:1`, optional `onsetDateTime`, optional `abatementDateTime` (requires inactive/remission/resolved `clinicalStatus` per `con-4`), optional `recordedDate`.
- **`Immunization` (`shc2-ips-immunization`):**
  - `status` (`"completed"` default, `"not-done"`), `vaccineCode`, `patient: resource:1`, `occurrenceDateTime`, optional `lotNumber`.
- **`Procedure` (`shc2-ips-procedure`):**
  - `status` (`"completed"` default, `"preparation"`, `"in-progress"`, `"not-done"`, `"on-hold"`, `"stopped"`, `"unknown"`), `code`, `subject: resource:1`, `performedDateTime`.
- **`Observation` (`results`, `vitalSigns`, `socialHistory`, `pregnancy`):**
  - `status`: `"final"` / `"preliminary"` / `"amended"` / `"corrected"` on `results`; fixed `"final"` on `vitalSigns`, `socialHistory`, and `pregnancy`.
  - `category` and closed profile:
    - `results` (`category: "laboratory"` or omitted) → `observation-category|laboratory` (*"Laboratory"*), `shc2-ips-observation-lab`, `performer` with `data-absent-reason: unknown`.
    - `results` (`category: "imaging"`) → `observation-category|imaging` (*"Imaging"*), `shc2-ips-observation-radiology`, `performer` with `data-absent-reason: unknown`.
    - `vitalSigns` → `observation-category|vital-signs` (*"Vital Signs"*), `shc2-ips-observation-vital-sign`.
    - `socialHistory` → `observation-category|social-history` (*"Social History"*), `shc2-ips-observation-tobacco-use` (LOINC `72166-2`) or `shc2-ips-observation-alcohol-use` (LOINC `74013-4`).
    - `pregnancy` → `observation-category|exam` (*"Exam"*), `shc2-ips-observation-pregnancy-status` (LOINC `82810-3`, with automatic `hasMember` link to paired EDD), `shc2-ips-observation-pregnancy-edd` (LOINC `11778-8`/`11779-6`/`11780-4`), or `shc2-ips-observation-pregnancy-outcome`.
  - `code`, `subject: resource:1`, `effectiveDateTime`.
  - Value: one of `valueQuantity`, `valueCodeableConcept`, `valueString`, `valueDateTime` (pregnancy EDD), or omitted when `component[]` carries the values.
  - Optional `interpretation`: fast-path `v3-ObservationInterpretation` (`N`, `H`, `L`, `HH`, `LL`, `A`) or arbitrary `CodeableConcept`.
  - Optional `referenceRange` (`results` only): `[{ low?, high?, text? }]`.
  - Optional `component[]` (`results` and `vitalSigns`, up to 8): `[{ code, valueQuantity | valueCodeableConcept | valueString, interpretation? }]`.
- **`Device` (`shc2-ips-device`) + `DeviceUseStatement` (`shc2-ips-device-use-statement`):**
  - `Device` (`resource:<did>`): `type` (from `device.type`), `patient: resource:1`.
  - `DeviceUseStatement` (`resource:<did+1>`): `status` (`"active"` default, `"completed"`, `"intended"`, `"stopped"`, `"on-hold"`), `subject: resource:1`, `timingDateTime` / `timingPeriod` / `_timingDateTime` (`data-absent-reason: unknown`), `device: {"reference":"resource:<did>"}`.
- **`Consent` (`shc2-ips-consent`, `advanceDirectives`):**
  - `status` (`"active"` default, `"draft"`, `"proposed"`, `"rejected"`, `"inactive"`), fixed `scope` (`consentscope|adr` *"Advanced Care Directive"*), `category: [cc]`, `patient: resource:1`, optional `dateTime`, `policyRule` (defaults to `{"text":"Advance directive on file"}` when omitted to satisfy FHIR R4 `ppc-1`).
- **`Flag` (`shc2-ips-flag`, `alerts`):**
  - Fixed `status: "active"`, `code`, `subject: resource:1`, optional `period`.

## 7. Hybrid `Bundle.meta.profile` Opt-In (`from-bundle.ts`)

`codecs/ips-full/from-bundle.ts` supports two interoperable projection modes over FHIR R4 IPS Bundles:

- **Default best-effort mode (standard HL7 IPS 2.0.1 Bundles):** Projects any single-patient IPS Bundle into `IpsFullModel` and returns `{ model, clinicalUnmapped[], structuralIgnored[] }` so unsupported sections, extra fields, or `status: "additional"` narratives are reported transparently rather than silently dropped.
- **Strict closed-profile opt-in:** When `Bundle.meta.profile` declares `https://lab.smarthealth.cards/StructureDefinition/shc2-ips-bundle` (or when the caller explicitly passes `{ strict: true }`), `fromBundle()` enforces **`clinicalUnmapped.length === 0`** and throws a structured error listing any dropped or altered clinical field.

`Shc2IpsBundle` intentionally leaves `Resource.id` and `Bundle.entry.fullUrl` addressing open (`shc2-bdl-refs-resolve` accepts `resource:N`, `urn:uuid:...`, and `Type/id` interchangeably), so both external EHR `urn:uuid:` inputs and `ips-full.wasm` `resource:N` decoded outputs validate identically against `Shc2IpsBundle` and base `Bundle-uv-ips`.
