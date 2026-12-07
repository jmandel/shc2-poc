# `bp-smbp` FHIR R4 Mapping

> Standing: Normative · FHIR mapping

This document specifies the deterministic FHIR R4 `Bundle` and optional embedded-link card contents emitted by `bp-smbp`'s `shc_decode` (source: `rust/core/src/bundle.rs`, `stats.rs`, `model.rs`).

## 1. Input & Output Contract

Both `shc_encode` and `shc_decode` use the single canonical CODEC-ABI v0.2 card-contents envelope (`Shc2BpSmbpCardContents` in [`model.d.ts`](./model.d.ts)):

- **Without `shlink`:** `{"bundle":<Shc2BpSmbpBundle>}`
- **With `shlink`:** `{"bundle":<Shc2BpSmbpBundle>,"shlink":{"url":...,"key":...[,"exp":...][,"flag":...][,"label":...]}}`

`shc_encode` strictly rejects bare `{"resourceType":"Bundle",...}`, empty `{}`, link-only `{"shlink":...}`, unknown keys, contained resources, primitive extensions (`_*`), dangling internal references, non-final readings, non-active goals, wrong UCUM units, BP/HR comparators, unsupported resources or components, and conflicting `codec-derived` summaries. Optional `Shc2BpSmbpHeartRate` (`LOINC#8867-4`) observations on input must pair by exact timestamp with a `Shc2BpSmbpReading` and are emitted inline on decode.

`shc_decode` emits minified UTF-8 JSON with fixed key order and zero floating-point formatting. Every entry in `Bundle.entry[]` uses sequential `fullUrl: "resource:N"` (`N = 0, 1, ...`), every internal reference uses `"resource:N"`, and every resource declares its closed derivative `meta.profile` (`https://lab.smarthealth.cards/StructureDefinition/shc2-bp-smbp-*`, compiled in [`profiles/`](./profiles/)). Every valid wire payload satisfies `shc_encode(shc_decode(wire)) === wire` bit-for-bit.

## 2. Bundle Entries

Entries are emitted in strict deterministic order:

| Order | Resource | `id` | Condition | `codec-derived` tag? |
|---|---|---|---|---|
| `resource:0` | `Patient` | `"0"` | Always | No |
| `resource:1` | `Device` | `"1"` | When a `Shc2BpSmbpDevice` entry is present | No |
| next | `Goal` | `"bp-target"` | When a `Shc2BpSmbpGoal` entry is present | No |
| next | `Observation` (Overall Average BP) | `"bp-average-overall"` | Always | **Yes** (readings mode) / **No** (summary-only mode) |
| next | `Observation` (7-Day Recent Average BP) | `"bp-average-7d"` | Readings mode when readings span >= 2 calendar days | **Yes** |
| next | `Observation` (AM Average BP) | `"bp-average-am"` | Readings mode when >= 1 reading is in `04:00..=11:59` | **Yes** |
| next | `Observation` (PM Average BP) | `"bp-average-pm"` | Readings mode when >= 1 reading is in `12:00..=23:59` | **Yes** |
| next | `Observation` (ACC/AHA 2017 BP Category) | `"bp-category"` | Always | **Yes** |
| remaining `N` | `Observation` (Reading `i = 0..N-1`) | `"bp-<i>"` | Readings mode (`1..=512`; `0` in summary-only mode) | No |

### 2.1 `Patient` (`resource:0`), Optional `Device` (`resource:1`), and Optional `Goal`

- **`Patient` (`resource:0`, profile `shc2-bp-smbp-patient`):** `id: "0"`, optional `identifier: [{ system?, value }]`, optional `name: [{ family?, given? }]`, optional `gender` (`male | female | other | unknown`), optional `birthDate` (`YYYY-MM-DD`).
- **`Device` (`resource:1`, profile `shc2-bp-smbp-device`, when present):** `id: "1"`, optional `udiCarrier: [{"carrierHRF": ...}]`, optional `manufacturer`, optional `serialNumber`, `deviceName: [{"name": ..., "type": "user-friendly-name"}]`, optional `modelNumber`, and ISO/IEEE 11073-10101 `type` coding `urn:iso:std:iso:11073:10101#528391` (`display: "MDC_DEV_SPEC_PROFILE_BP"`, `text: "Blood pressure monitor"`).
- **`Goal` (`id: "bp-target"`, profile `shc2-bp-smbp-goal`, when present):** `lifecycleStatus: "active"`, `description: {"text":"Target home blood pressure"}`, `subject: {"reference":"resource:0"}`, and two `Goal.target[]` entries with `comparator: "<"` and unit `mm[Hg]` for `LOINC#8480-6` (systolic target) and `LOINC#8462-4` (diastolic target).

### 2.2 Derived SMBP Summary Observations (`codec-derived`)

All emitted summary `Observation` resources share:
- `meta.profile`: `shc2-bp-smbp-average` (derived from CardX HTN `average-smbp`) or `shc2-bp-smbp-category`
- `meta.tag`: `[{"system":"https://lab.smarthealth.cards/CodeSystem/codec-provenance","code":"codec-derived","display":"Computed deterministically by WASM codec from raw home BP readings"}]`
- `status`: `"final"`
- `category`: `[{"coding":[{"system":"http://terminology.hl7.org/CodeSystem/observation-category","code":"vital-signs","display":"Vital Signs"}]}]`
- `subject`: `{"reference":"resource:0"}`
- `effectivePeriod`: `{"start": <first reading in window as YYYY-MM-DDTHH:MM:00±HH:MM>, "end": <last reading in window as YYYY-MM-DDTHH:MM:00±HH:MM>}`
- `performer`: `[{"reference":"resource:0"}]`

#### Average BP Panel Resources (`LOINC#96607-7`)

Each average BP panel (`bp-average-overall`, `bp-average-7d`, `bp-average-am`, `bp-average-pm`) carries `extension: [{"url":"http://hl7.org/fhir/uv/cardx-htn-mng/StructureDefinition/NumberOfMeasurementsExt","valueInteger": <count>}]`, `issued` (last reading timestamp with `:00` seconds), `code: http://loinc.org|96607-7` (*Blood pressure panel mean systolic and mean diastolic*), and pure-integer half-up rounded components (`div_round(sum, count) = (sum + count / 2) / count`):

- **Systolic component:** codings `LOINC#8480-6` (*Systolic blood pressure*) + `LOINC#96608-5` (*Systolic blood pressure mean*), integer `valueQuantity` in `mm[Hg]` (`unit: "mmHg"`).
- **Diastolic component:** codings `LOINC#8462-4` (*Diastolic blood pressure*) + `LOINC#96609-3` (*Diastolic blood pressure mean*), integer `valueQuantity` in `mm[Hg]` (`unit: "mmHg"`).
- **Optional Heart Rate component:** emitted when >= 1 reading in that window records a heart rate (`LOINC#8867-4`); coding `LOINC#8867-4` (*Heart rate*), integer `valueQuantity` in `/min`.
- **`note[0].text`:** summarizes exact reading count (and for `bp-average-overall`, distinct calendar days and min/max systolic/diastolic range).
- **`bp-average-overall.interpretation`:** carries the derived ACC/AHA 2017 category (v3-ObservationInterpretation coding + category display text).

Window definitions (in local time using `time_min = days * 1440 + tod`):
- **Overall (`bp-average-overall`):** all `N` readings.
- **7-Day Recent (`bp-average-7d`):** emitted iff `last_day - first_day + 1 >= 2`; includes all readings with `day >= last_day - 6`.
- **Morning AM (`bp-average-am`):** emitted iff >= 1 reading has `240 <= tod < 720` (`04:00..=11:59`).
- **Afternoon/Evening PM (`bp-average-pm`):** emitted iff >= 1 reading has `720 <= tod <= 1439` (`12:00..=23:59`). Readings in `00:00..=03:59` contribute to Overall and 7-Day Recent averages only.

#### ACC/AHA 2017 Blood Pressure Category (`id: "bp-category"`)

Derived deterministically from the rounded integer overall average `(avg_sys, avg_dia)` and linked via `derivedFrom: [{"reference":"resource:<overall_idx>"}]`:

| Rule (evaluated top-to-bottom) | Code (`https://lab.smarthealth.cards/CodeSystem/bp-smbp`) | Display | `v3-ObservationInterpretation` |
|---|---|---|---|
| `avg_sys >= 180 \|\| avg_dia >= 120` | `hypertensive-crisis` | `Hypertensive Crisis` | `HH` (*Critical high*) |
| `avg_sys >= 140 \|\| avg_dia >= 90` | `stage-2-hypertension` | `Stage 2 Hypertension` | `H` (*High*) |
| `avg_sys >= 130 \|\| avg_dia >= 80` | `stage-1-hypertension` | `Stage 1 Hypertension` | `H` (*High*) |
| `avg_sys >= 120` (`&& avg_dia < 80`) | `elevated` | `Elevated` | `A` (*Abnormal*) |
| `avg_sys < 120 && avg_dia < 80` | `normal` | `Normal` | `N` (*Normal*) |

### 2.3 Individual Blood Pressure Readings (`id: "bp-0"`, `"bp-1"`, …)

For each chronological `Shc2BpSmbpReading` (`i = 0..N-1`):
- `resourceType`: `"Observation"`, `id`: `"bp-<i>"`, `meta.profile`: `["https://lab.smarthealth.cards/StructureDefinition/shc2-bp-smbp-reading"]`, `status`: `"final"`
- `category`: `vital-signs` (`http://terminology.hl7.org/CodeSystem/observation-category`)
- `code`: `LOINC#85354-9` (*Blood pressure panel with all children optional*)
- `subject`: `{"reference":"resource:0"}`
- `effectiveDateTime`: local RFC 3339 / FHIR R4 `dateTime` with explicit `:00` seconds (`YYYY-MM-DDTHH:MM:00±HH:MM`)
- `issued`: matching RFC 3339 / FHIR R4 `instant` (`YYYY-MM-DDTHH:MM:00±HH:MM`)
- `performer`: `[{"reference":"resource:0"}]`
- `note` *(when present)*: `[{"text": <note>}]`
- `bodySite` *(when present)*: SNOMED CT `368208006` (*Left upper arm structure*) or `368209003` (*Right upper arm structure*), or the lossless custom `CodeableConcept` (`{ coding?, text? }`) when escaped (e.g., wrist, forearm, thigh, ankle, or free-text)
- `device` *(when a `Device` entry is present)*: `{"reference":"resource:1"}`
- `component[]` (in exact order):
  1. `LOINC#8480-6` (*Systolic blood pressure*): exact integer systolic value in `mm[Hg]` (`50..=300`)
  2. `LOINC#8462-4` (*Diastolic blood pressure*): exact integer diastolic value in `mm[Hg]` (`30..=200`, `< systolic`)
  3. *(optional)* `LOINC#8867-4` (*Heart rate*): exact integer heart rate in `/min` (`30..=250`)
  4. *(optional)* `LOINC#8361-8` (*Bdy position with respect to gravity*): `valueCodeableConcept` SNOMED CT `33586001` (*Sitting position*), `10904000` (*Orthostatic body position*), or `40199007` (*Supine body position*), or the lossless custom `CodeableConcept` when escaped (e.g., left-lateral recumbent, semi-recumbent, Fowler's, or free-text)
  5. *(optional)* `LOINC#8358-4` (*Blood pressure device Cuff size*): `valueCodeableConcept` in `https://lab.smarthealth.cards/CodeSystem/bp-smbp` (`cuff-pediatric`, `cuff-small`, `cuff-standard`, `cuff-large`, `cuff-xl`), or the lossless custom `CodeableConcept` when escaped (e.g., neonatal, thigh, wrist cuff, arm-circumference cm band, or free-text)
  6. *(optional)* `https://lab.smarthealth.cards/CodeSystem/bp-smbp#irregular-pulse` (*Irregular pulse detected*): `valueBoolean: true` (emitted iff irregular pulse is flagged)

## 3. Derived-Artifact Provenance & Summary-Only Mode

- **Readings mode (`1..=512` raw readings):** All synthesized SMBP summary `Observation` resources (`bp-average-overall`, `bp-average-7d`, `bp-average-am`, `bp-average-pm`, and `bp-category`) carry `meta.tag` with `system: "https://lab.smarthealth.cards/CodeSystem/codec-provenance"` and `code: "codec-derived"` so downstream systems cleanly distinguish deterministic codec-computed summary metrics from the raw home readings encoded in the card. On sender-side `fromBundle()`, upstream CardX `AverageSMBP` and category observations are verified against deterministic primary-reading math via `verifyDerivedSummary()`; discrepancies are surfaced in `clinicalUnmapped[]` rather than silently overwritten, and `:SS` sub-minute timestamp truncations are logged in `structuralIgnored[]`.
- **Summary-only mode (`0` raw readings, wire `hr_mode = 3`):** Encodes one primary CardX `AverageSMBP` (`LOINC#96607-7`, `id: "bp-average-overall"`, **without** `codec-derived` tag, with `NumberOfMeasurementsExt` `1..=65535`, `effectivePeriod`, optional `device`, and integer mean systolic/diastolic/optional HR components) plus a deterministic `codec-derived` `bp-category` Observation.
- **Safety gate:** `fromBundle()` calls `checkSafetyExtensions()` to fail closed on any unrepresented `modifierExtension` or safety-critical extension.
