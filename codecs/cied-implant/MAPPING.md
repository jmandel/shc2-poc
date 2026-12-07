# `cied-implant` FHIR R4 Mapping

> Standing: Normative · FHIR mapping

This document specifies the closed FHIR R4 `collection` `Bundle` contract accepted by `shc_encode` and emitted by `shc_decode` for `cied-implant` (source: `rust/core/src/bundle.rs`, `json.rs`, `model.rs`, and `profiles/input/fsh/*.fsh`).

## 1. Card-Contents Envelope Contract

Both `shc_encode` input and `shc_decode` output use the canonical CODEC-ABI v0.2 card-contents envelope with deterministic key order (`bundle` before `shlink`) and zero floating-point arithmetic:

- Without embedded SMART Health Link: `{"bundle":<Shc2CiedImplantBundle>}`
- With embedded SMART Health Link: `{"bundle":<Shc2CiedImplantBundle>,"shlink":<ShlInput>}`

Bare `{ "resourceType": "Bundle", ... }`, empty `{}`, link-only `{ "shlink": ... }`, unknown keys, `contained`, `implicitRules`, `language`, `text` narratives, `extension`, `modifierExtension`, primitive extensions (`_*`), `meta.tag`, `entered-in-error` statuses, and dangling references are strictly rejected.

Decoded output tags the `Bundle` and every entry resource with its closed derivative profile URL (`https://lab.smarthealth.cards/StructureDefinition/shc2-cied-implant-*`), uses sequential `fullUrl: "resource:N"` and `resource.id: "N"` (`N = 0, 1, ...`), and resolves every internal reference as `"resource:N"`. On `shc_encode`, arbitrary valid `fullUrl` schemes (`resource:N`, `urn:uuid:...`, or absolute URLs) and relative `ResourceType/id` references are accepted and resolved. Re-encoding decoded output yields identical wire bytes (`shc_encode(shc_decode(wire)) === wire`).

## 2. Bundle Entries

Resources are emitted in strict sequential order:

| Order | Resource | Closed Profile | Presence | Notes |
|---|---|---|---|---|
| `resource:0` | `Patient` | `shc2-cied-implant-patient` (US Core 8.0.0 Patient derivative) | `1..1` | Required `identifier` (`system` + `value`), `name` (`family` + `1..4` `given`), `birthDate`; optional `gender` (`0..1`) |
| `resource:1` | `Device` (Generator) | `shc2-cied-implant-generator` (US Core Implantable Device derivative) | `1..1` | `status: "active"`, SNOMED `device-kind` type, optional UDI/US Core fields, optional `owner`, `1..3` properties (optional implant date, optional implant site, required MRI safety) |
| `resource:2..` | `Device` (Leads) | `shc2-cied-implant-lead` (US Core Implantable Device derivative) | `0..6` | `status: "active"` + `parent: resource:1` for connected leads; `status: "inactive"` without `parent` for abandoned/capped/extracted leads; `status: "unknown"` otherwise |
| Next | `Organization` | `shc2-cied-implant-organization` (US Core Organization derivative) | `0..1` | `active: true`, implanting center `name`; referenced by `Generator.owner` |
| Next | `Practitioner` | `shc2-cied-implant-practitioner` | `0..1` | Electrophysiologist `name[0].text` + optional work phone; referenced by every `Observation.performer` |
| Next | `Observation` (MRI Safety) | `shc2-cied-implant-mri-safety` | `1..1` | `cied-implant#mri-safety-status`, value status matching Generator property, optional note and up to 5 scan-condition components |
| Next | `Observation` (Programmed Settings) | `shc2-cied-implant-settings` | `0..1` | `MDC#730752` (`MDC_IDC_SET_BRADY_MODE`), lower rate (`MDC#730880`), optional UTR/USR/VT/VF zones and magnet response (`MDC#729472`) |
| Next | `Observation` (Pacemaker Dependence) | `shc2-cied-implant-pacemaker-dependence` | `0..1` (requires Settings) | `category: exam`, `cied-implant#pacemaker-dependent`, `valueBoolean` |
| Next | `Observation` (Battery & Interrogation) | `shc2-cied-implant-battery` | `0..1` | `MDC#721280` (`MDC_IDC_MSMT_BATTERY_STATUS`), optional battery %, longevity (`a`), AT/AF burden (`%`), recent shocks (`1`) |
| Next | `Observation` (Lead Measurements) | `shc2-cied-implant-lead-measurement` | `0..6` (requires Battery) | `cied-implant#lead-channel-measurements`, required `bodySite` chamber, `device` referencing matching active lead (or Generator), `1..3` components (impedance `Ohm`, threshold `V`, sensing `mV`) |

Optional `Bundle.identifier` (`system?`, `value`) and `Bundle.timestamp` (FHIR R4 `instant`) are preserved losslessly through the wire format.

### 2.1 `Patient` (`resource:0`)

- `meta.profile`: `["https://lab.smarthealth.cards/StructureDefinition/shc2-cied-implant-patient"]` (derived from `us-core-patient`)
- `identifier`: `[{"system": "<uri>", "value": "<id>"}]` (required by US Core Patient)
- `name`: `[{"family": "<family>", "given": ["<g1>", ...]}]` (`1..=4` given names)
- `gender`: optional `"male" | "female" | "other" | "unknown"` (`0..1`, US Core 8.0.0 Patient — omitted cleanly without synthetic placeholders when absent in source)
- `birthDate`: `"YYYY-MM-DD"` (`1900-01-01..=2155-12-31`)

### 2.2 Pulse Generator `Device` (`resource:1`)

- `meta.profile`: `["https://lab.smarthealth.cards/StructureDefinition/shc2-cied-implant-generator"]` (derived from `us-core-implantable-device`)
- Optional US Core fields: `udiCarrier: [{"deviceIdentifier": "...", "carrierHRF"?: "..."}]`, `distinctIdentifier`, `manufactureDate` (`YYYY-MM-DD`), `expirationDate` (`YYYY-MM-DD`), `lotNumber`
- Required fields: `status: "active"`, `manufacturer`, `serialNumber`, `modelNumber`, `patient: {"reference":"resource:0"}`
- Optional `owner`: `{"reference":"resource:<orgIdx>"}` (present iff `Organization` entry is present)
- `type` (verified SNOMED CT codes in `http://hl7.org/fhir/ValueSet/device-kind`, or custom `CodeableConcept` verbatim):
  - Pacemaker: `14106009` (*Cardiac pacemaker*)
  - ICD: `72506001` (*Implantable defibrillator*)
  - CRT-D: `704707009` (*Cardiac resynchronization therapy implantable defibrillator*)
  - CRT-P: `704708004` (*Cardiac resynchronization therapy implantable pacemaker*)
  - Leadless pacemaker: `1204291003` (*Leadless implantable cardiac pacemaker*)
  - S-ICD: `1236894001` (*Subcutaneous implantable cardioverter defibrillator*)
  - ILR: `470646006` (*Implantable cardiac monitor*)
- `property[]` (`1..3` entries):
  1. *(optional)* Implant date: `MDC#720901` (`MDC_IDC_DEV_IMPLANT_DT`), `valueCode: [{"text":"YYYY-MM-DD"}]`
  2. *(optional)* Implant site: `SCT#363698007` (*Finding site*), dual coding of SNOMED body structure (`78904004` *Chest wall structure*, `818983003` *Abdomen*, `53085002` *Right cardiac ventricular structure*) + `cied-implant#site-*` pocket qualifier, or custom `CodeableConcept` verbatim
  3. *(required)* MRI safety status: `cied-implant#mri-safety-status`, `valueCode` matching the MRI Safety Observation (`cied-implant#mr-conditional`, `#mr-unsafe`, `#mr-safe`, `#mri-safety-unknown`, or custom `CodeableConcept` verbatim)

### 2.3 Lead `Device` (`resource:2..`)

- `meta.profile`: `["https://lab.smarthealth.cards/StructureDefinition/shc2-cied-implant-lead"]` (derived from `us-core-implantable-device`)
- `status`: `"active"` for connected leads; `"inactive"` for abandoned, capped, or extracted leads; `"unknown"` for unknown or custom status (`"entered-in-error"` strictly rejected)
- Optional US Core fields: `udiCarrier`, `distinctIdentifier`, `manufactureDate`, `expirationDate`, `lotNumber`
- Required fields: `manufacturer`, `serialNumber`, `modelNumber`, `patient: {"reference":"resource:0"}`
- `parent`: `{"reference":"resource:1"}` (required iff `status == "active"`; forbidden otherwise)
- `type`: `SCT#360129009` (*Cardiac pacemaker lead*) for pacing-sensing, `SCT#705939002` (*Internal defibrillator electrode*) for defibrillation, dual `[SCT#360129009, cied-implant#lead-function-sensing-only]` for sensing-only, or custom `CodeableConcept` verbatim
- `property[]` (`1..4` entries):
  1. *(optional)* Chamber: `MDC#720966` (`MDC_IDC_LEAD_LOCATION`) -> `MDC#753859` (RA), `MDC#753860` (RV), `MDC#753858` (LV), `cied-implant#chamber-his-bundle`, `#chamber-lbbap`, `#chamber-subcutaneous`, or custom `CodeableConcept`
  2. *(required)* Lead status: `MDC#720970` (`MDC_IDC_LEAD_CONNECTION_STATUS`) -> `MDC#753985` (Connected), `MDC#753986` (Abandoned), `cied-implant#lead-status-capped`, `#lead-status-extracted`, `#lead-status-unknown`, or custom `CodeableConcept`
  3. *(optional)* Implant date: `MDC#720964` (`MDC_IDC_LEAD_IMPLANT_DT`) -> `[{"text":"YYYY-MM-DD"}]`
  4. *(optional)* Polarity: `MDC#720965` (`MDC_IDC_LEAD_POLARITY_TYPE`) -> `MDC#753794` (bipolar), `MDC#753793` (unipolar), `cied-implant#polarity-integrated-bipolar`, `MDC#753796` (quadripolar), or custom `CodeableConcept`

### 2.4 Clinical `Observation` Resources

All `Observation` resources set `status: "final"`, `subject: {"reference":"resource:0"}`, `performer: [{"reference":"resource:<pracIdx>"}]` iff a `Practitioner` entry is present, and `device`. `effectiveDateTime` is required on Battery & Lead Measurements (`interrogation.date`) and optional on MRI Safety, Settings, and Pacemaker Dependence (`interrogation.date` if Battery Observation is present, else `generator.implantDate` if set, else omitted).

- **MRI Safety (`cied-implant#mri-safety-status`):** `valueCodeableConcept` (`#mr-conditional`, `#mr-unsafe`, `#mr-safe`, `#mri-safety-unknown`, or custom), optional `note`, and optional `component[]` for `#mri-max-static-field` (UCUM `T`), `#mri-whole-body-allowed` (`valueBoolean`), `#mri-max-whole-body-sar` (UCUM `W/kg`), `#mri-mode-required` (`valueBoolean`), and `#mri-abandoned-leads-present` (`valueBoolean`).
- **Programmed Settings (`MDC#730752` `MDC_IDC_SET_BRADY_MODE`):** `valueCodeableConcept` (`MDC_IDC_ENUM_BRADY_MODE_*` for `DDD`/`DDDR`/`VVI`/`VVIR`/`AAI`/`AAIR`/`DDI`/`VOO`/`DOO`/`ODO`, `cied-implant#pacing-mode-crt-ddd`/`#pacing-mode-crt-dddr`, or custom); `component[]` with `MDC#730880` (`MDC_IDC_SET_BRADY_LOWRATE`, `/min`), optional `MDC#731136` (`MDC_IDC_SET_BRADY_MAX_TRACKING_RATE`, `/min`), `MDC#731200` (`MDC_IDC_SET_BRADY_MAX_SENSOR_RATE`, `/min`), `cied-implant#vt-detection-zone-rate` (`/min`), `cied-implant#vf-detection-zone-rate` (`/min`), and `MDC#729472` (`MDC_IDC_SET_MAGNET_RESP`, `cied-implant#magnet-*` or custom).
- **Pacemaker Dependence (`cied-implant#pacemaker-dependent`):** `category: exam`, `valueBoolean`.
- **Battery & Interrogation Summary (`MDC#721280` `MDC_IDC_MSMT_BATTERY_STATUS`):** `valueCodeableConcept` (`MDC#754113` BOS, `MDC#754115` RRT/ERI, `MDC#754114` EOS/EOL, or custom) and optional `component[]` for `MDC#721536` (`%`), `MDC#721472` (`a`), `MDC#737696` (`%`), and `MDC#737824` (UCUM `1`, unit `"shocks"`).
- **Lead Measurements (`cied-implant#lead-channel-measurements`):** one `Observation` per unique measured chamber (`bodySite`), with `component[]` pairing chamber-specific verified MDC codes (`722432`/`722433`/`722435`/`722436`, `722176`/`722177`/`722179`/`722180`, `722051`/`722055`/`722063`/`722067`) and `cied-implant` slice codes (`#lead-impedance` `Ohm`, `#lead-pacing-threshold` `V`, `#lead-sensing-amplitude` `mV`).

## 3. Terminology Bindings

| System | URI | Usage |
|---|---|---|
| ISO/IEEE 11073-10101 (MDC IDC) | `urn:iso:std:iso:11073:10101` | Device properties, programmed pacing settings, battery status/longevity, arrhythmia/shock counts, and chamber-specific lead electrical measurements |
| SNOMED CT | `http://snomed.info/sct` | Generator & lead device types (`http://hl7.org/fhir/ValueSet/device-kind`), implant body site (`363698007`, `78904004`, `818983003`, `53085002`) |
| SHC2 CIED Supplemental CS | `https://lab.smarthealth.cards/CodeSystem/cied-implant` | MRI safety status & conditions, pacemaker dependence, tachycardia rate zones, CRT pacing modes, magnet response, pocket site qualifiers, supplemental chambers/statuses/polarities, lead measurement panel discriminators |
| Observation Category | `http://terminology.hl7.org/CodeSystem/observation-category` | `procedure`, `exam` |
| UCUM | `http://unitsofmeasure.org` | `T`, `W/kg`, `/min`, `%`, `a`, `1`, `Ohm`, `V`, `mV` |
| US Core STU8 (`hl7.fhir.us.core#8.0.0`) | `http://hl7.org/fhir/us/core/StructureDefinition/us-core-*` | Base profiles for `Shc2CiedImplantPatient` (`gender 0..1`), `Shc2CiedImplantGenerator`, `Shc2CiedImplantLead`, and `Shc2CiedImplantOrganization` |

## 4. Derived-Artifact Provenance

`cied-implant` emits only direct structured CIED wallet-card resources; it does not synthesize derived clinical alerts or `codec-derived` tags.
