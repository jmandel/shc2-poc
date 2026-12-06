# `cied-implant` FHIR R4 Mapping

> Standing: Normative · FHIR mapping

This document specifies the deterministic FHIR R4 output emitted by `cied-implant`'s `shc_decode` (source: `rust/core/src/bundle.rs`, `model.rs`).

## 1. Output Contract

`shc_decode` emits minified UTF-8 JSON with fixed key order and zero floating-point arithmetic:

- When `has_shlink == 0`: a bare FHIR R4 `Bundle` (`{"resourceType":"Bundle","type":"collection","entry":[...]}`).
- When `has_shlink == 1`: a CODEC-ABI v0.2 card contents envelope `{"bundle":{...},"shlink":{...}}` where `shlink` is emitted by `shc2_codec_kit::shlink::emit_shlink_json` (`{"url":"...","key":"<43-char-base64url>"[,"exp":...][,"flag":"..."][,"label":"..."]}`).

Every `Bundle.entry[]` uses sequential `fullUrl: "resource:N"` and `resource.id: "N"` (`N = 0, 1, ...`), and every internal reference uses `"resource:N"`.

## 2. Bundle Entries

Resources are emitted in strict sequential order:

| Order | Resource | Presence | Notes |
|---|---|---|---|
| `resource:0` | `Patient` | Always | Name, optional gender, `birthDate` |
| `resource:1` | `Device` (Generator) | Always | US Core Implantable Device profile, SNOMED type, optional `udiCarrier`, optional `owner`, properties for implant date, implant site, and MRI safety status |
| `resource:2..` | `Device` (Leads) | `0..=6` | One entry per item in `leads[]`; `status: "active"` + `parent: resource:1` for active leads; `status: "inactive"` without `parent` for `abandoned`, `capped`, and `extracted` leads |
| Next | `Organization` | When `generator.implantingCenter` is present | Implanting center / hospital (`generator.Device.owner` references this entry) |
| Next | `Practitioner` | When `generator.electrophysiologist` is present | Name + optional work phone (`Observation.performer` references this entry) |
| Next | `Observation` (MRI Safety) | Always | LOINC `75529-8`, NCI Thesaurus `valueCodeableConcept`, optional note and components |
| Next | `Observation` (Programmed Settings) | When `settings` is present | `MDC_IDC_SET_BRADY_MODE`, `valueCodeableConcept`, rate/zone/magnet components |
| Next | `Observation` (Pacemaker Dependence) | When `settings.pacemakerDependent` is present | SNOMED CT `441509002`, `valueBoolean` |
| Next | `Observation` (Battery & Interrogation) | When `interrogation` is present | `MDC_IDC_STAT_BATT_STATUS`, optional battery %, longevity, atrial burden, 12-month shocks |
| Next | `Observation` (Lead Measurements) | `0..=6` (when `interrogation.leadMeasurements` is present) | One entry per measured chamber; `device` references matching active lead `Device` (or `resource:1` if no active lead matches) |

### 2.1 `Patient` (`resource:0`)

- `resourceType`: `"Patient"`, `id`: `"0"`
- `name`: `[{"family": patient.family, "given": patient.given}]`
- Optional `gender`: `"male" | "female" | "other" | "unknown"`
- `birthDate`: `"YYYY-MM-DD"`

### 2.2 Generator `Device` (`resource:1`)

- `meta.profile`: `["http://hl7.org/fhir/us/core/StructureDefinition/us-core-implantable-device"]`
- Optional `udiCarrier`: `[{"deviceIdentifier": udiDi, "carrierHRF": udiHr}]` (only present keys emitted)
- `status`: `"active"`, `manufacturer`, `serialNumber`, `modelNumber`
- `type`: SNOMED CT (`http://snomed.info/sct`) for built-ins, or custom `CodeableConcept` emitted verbatim:
  - `pacemaker`: `14106009` (*Cardiac pacemaker*)
  - `icd`: `72506001` (*Automatic implantable cardioverter/defibrillator*)
  - `crt-d`: `704707009` (*Cardiac resynchronization therapy implantable defibrillator*)
  - `crt-p`: `704708004` (*Cardiac resynchronization therapy implantable pacemaker*)
  - `leadless-pacemaker`: `14106009` (*Cardiac pacemaker*, text `"Leadless cardiac pacemaker"`)
  - `s-icd`: `72506001` (*Automatic implantable cardioverter/defibrillator*, text `"Subcutaneous implantable cardioverter-defibrillator (S-ICD)"`)
  - `ilr`: `468875000` (*Implantable cardiac monitor*)
- `patient`: `{"reference":"resource:0"}`
- Optional `owner`: `{"reference":"resource:<orgIdx>"}`
- `property[]`:
  1. Implant date: `urn:iso:std:iso:11073:10101|737568` (`MDC_IDC_PG_IMPLANT_DT`), `valueCode: [{"text":"YYYY-MM-DD"}]`
  2. Implant site: `http://snomed.info/sct|363698007` (*Finding site*), `valueCode` with SNOMED CT site coding (`78904004` chest wall, `818983003` abdomen, or `53085002` right ventricular structure) and canonical `text`, or custom `CodeableConcept` verbatim
  3. MRI safety status: `http://loinc.org|75529-8`, `valueCode` with NCI Thesaurus coding (`C106046` MR Conditional, `C106047` MR Unsafe, `C113844` MRI Safety Information Unknown, `C106045` MR Safe) or custom `CodeableConcept` verbatim

### 2.3 Lead `Device` (`resource:2..`)

- `meta.profile`: `["http://hl7.org/fhir/us/core/StructureDefinition/us-core-implantable-device"]`
- `status`: `"active"` when `lead.status == "active"`; `"inactive"` for `"abandoned"`, `"capped"`, and `"extracted"`; `"unknown"` for `"unknown"` or a custom `CodeableConcept` escape
- `manufacturer`, `serialNumber`, `modelNumber`
- `type`: SNOMED CT `360129009` (*Cardiac pacemaker lead*) for `pacing-sensing`/`sensing-only`, `467060005` (*Implantable defibrillator electrode*) for `defibrillation`, or custom `CodeableConcept` verbatim
- `patient`: `{"reference":"resource:0"}`
- `parent`: `{"reference":"resource:1"}` (emitted only when `lead.status == "active"`)
- `property[]`: chamber (`MDC_IDC_LEAD_LOCATION` `737776`), lead status (`MDC_IDC_LEAD_STATUS` `737792`), implant date (`MDC_IDC_LEAD_IMPLANT_DT` `737744`), and optional polarity (`MDC_IDC_LEAD_POLARITY_TYPE` `737808`, including `"quadripolar"` or custom `CodeableConcept`). Custom `CodeableConcept` escapes emit verbatim inside `valueCode[0]`.

### 2.4 Clinical `Observation` Resources

All `Observation` resources set `status: "final"`, `subject: {"reference":"resource:0"}`, `effectiveDateTime` (`interrogation.date` if present, else `generator.implantDate`), optional `performer: [{"reference":"resource:<pracIdx>"}]`, and `device`.

- **MRI Safety (`LOINC 75529-8`):** `valueCodeableConcept` (NCI Thesaurus `C106046` / `C106047` / `C113844` / `C106045`, or custom `CodeableConcept` verbatim), optional `note`, and optional `component[]` for max static field (UCUM `T`), whole-body allowed (`valueBoolean`), max SAR (UCUM `W/kg`), MRI mode required (`valueBoolean`), and abandoned leads present (`valueBoolean`).
- **Programmed Settings (`MDC_IDC_SET_BRADY_MODE` `739536`):** `valueCodeableConcept` (`{"text": pacingMode}` for built-ins or custom `CodeableConcept` verbatim); `component[]` with `MDC_IDC_SET_BRADY_LOWRATE` (`739552`, `/min`), optional `MDC_IDC_SET_BRADY_MAX_TRACKING_RATE` (`739600`, `/min`), `MDC_IDC_SET_BRADY_MAX_SENSOR_RATE` (`739616`, `/min`), `MDC_IDC_SET_TACHYTHERAPY_VT` (`740096`, `/min`), `MDC_IDC_SET_TACHYTHERAPY_VF` (`740112`, `/min`), and `MDC_IDC_SET_MAGNET_RESPONSE` (`739712`, built-in including `"off"` or custom `CodeableConcept` verbatim).
- **Pacemaker Dependence (`SNOMED CT 441509002`):** `category: exam`, `valueBoolean`.
- **Battery & Interrogation Summary (`MDC_IDC_STAT_BATT_STATUS` `738000`):** `valueCodeableConcept` (`BOS` / `ERI` / `EOL` or custom `CodeableConcept` verbatim) and optional `component[]` for `MDC_IDC_MSMT_BATTERY_REMAINING_PERCENTAGE` (`738048`, `%`), `MDC_IDC_STAT_BATT_REMAINING_LONGEVITY` (`738032`, `a`), `MDC_IDC_STAT_AT_BURDEN_PERCENT` (`740624`, `%`), and `MDC_IDC_STAT_TACHYTHERAPY_SHOCKS_DELIVERED_RECENT` (`740880`, `{shocks}`).
- **Lead Measurements (`MDC_IDC_MSMT_LEADCHNL` `738512`):** one `Observation` per entry in `interrogation.leadMeasurements[]` (with `bodySite` emitted verbatim when `chamber` is a custom `CodeableConcept`), with `component[]` for `MDC_IDC_MSMT_LEADCHNL_IMPEDANCE_VALUE` (`738512`, `Ohm`), `MDC_IDC_MSMT_LEADCHNL_PACING_THRESHOLD_AMPLITUDE` (`738432`, `V`), and `MDC_IDC_MSMT_LEADCHNL_SENSING_INTR_AMPL_MEAN` (`738320`, `mV`).

## 3. Terminology Bindings

| System | URI | Usage |
|---|---|---|
| ISO/IEEE 11073-10101 (MDC IDC) | `urn:iso:std:iso:11073:10101` | Device properties, programmed pacing/tachy settings, battery longevity, arrhythmia/shock counts, and lead electrical measurements |
| SNOMED CT | `http://snomed.info/sct` | Generator & lead device types, implant body site, pacemaker dependence (`441509002`) |
| LOINC | `http://loinc.org` | `75529-8` (*MRI safety status*) |
| NCI Thesaurus (FDA GUDID MRI Safety) | `http://ncicb.nci.nih.gov/xml/owl/EVS/Thesaurus.owl` | `C106045` (*MR Safe*), `C106046` (*MR Conditional*), `C106047` (*MR Unsafe*), `C113844` (*MRI Safety Information Unknown*) |
| Observation Category | `http://terminology.hl7.org/CodeSystem/observation-category` | `procedure`, `exam` |
| UCUM | `http://unitsofmeasure.org` | `T`, `W/kg`, `/min`, `%`, `a`, `{shocks}`, `Ohm`, `V`, `mV` |
| US Core Profile | `http://hl7.org/fhir/us/core/StructureDefinition/us-core-implantable-device` | Generator and lead `Device.meta.profile` |

## 4. Derived-Artifact Provenance

`cied-implant` emits only direct structured CIED wallet-card resources; it does not synthesize derived clinical alerts or `codec-derived` tags.
