# `ecg-strip` FHIR R4 Mapping

> Standing: Normative · FHIR mapping

This document specifies the deterministic FHIR R4 `Bundle` emitted by `ecg-strip`'s `shc_decode` (source: `rust/core/src/bundle.rs`, `model.rs`).

## 1. Output Contract

`shc_decode` emits minified UTF-8 JSON with fixed key order and zero floating-point formatting:

- **Clinical strip only (no `shlink`):** a bare FHIR R4 `Bundle` (`{"resourceType":"Bundle","type":"collection","entry":[...]}`).
- **Clinical strip + `shlink`:** card contents `{"bundle":<Bundle>,"shlink":<ShlInput>}`.
- **`{ shlink }` only:** card contents `{"shlink":<ShlInput>}` (no `Bundle`).

Every `Bundle.entry[]` uses sequential `fullUrl: "resource:N"` (`N = 0, 1, ...`), and every internal reference uses `"resource:N"`.

## 2. Bundle Entries

| Entry `fullUrl` | Resource | Presence | `id` | `codec-derived` tag? |
|---|---|---|---|---|
| `resource:0` | `Patient` | Always | `"0"` | No |
| `resource:1` | `Device` | Only when `source` is present | `"1"` | No |
| `resource:k` | `Observation` | One per wire lead in `leads[]` order (`k = (hasDevice ? 2 : 1) + leadIndex`) | `"<k>"` | No |
| `resource:k` | `Observation` | Four synthesized limb leads (`III`, `aVR`, `aVL`, `aVF`, in that order) **only when `deriveLimbLeads: true`** (`k = (hasDevice ? 2 : 1) + 2 + d`, `d = 0..3`) | `"<k>"` | **Yes** |

### 2.1 `Patient` (`resource:0`)

- `resourceType`: `"Patient"`, `id`: `"0"`
- When `patient.family` or `patient.given` is present: `name: [{ family?, given? }]`
- When `patient.birthDate` is present: `birthDate`: `"<birthDate>"`
- When `patient` is omitted, emits `{"resourceType":"Patient","id":"0"}`.

### 2.2 `Device` (`resource:1`, optional)

Emitted only when `source` is present:
- `resourceType`: `"Device"`, `id`: `"1"`
- `deviceName`: `[{"name": source.name, "type": "user-friendly-name"}]`
- When `source.version` is present: `version`: `[{"value": source.version}]`

### 2.3 Per-Lead `Observation` (`resource:k`)

For each lead `i` in `leads[]` (`oid = (hasDevice ? 2 : 1) + i`):

- `resourceType`: `"Observation"`, `id`: `"<oid>"`, `status`: `"final"`
- `category`: `[{"coding":[{"system":"http://terminology.hl7.org/CodeSystem/observation-category","code":"procedure","display":"Procedure"}]}]`
- `code`:
  - For built-in leads (`0..=13`): `coding`: `[{"system":"urn:iso:std:iso:11073:10101","code":"<mdc_code>","display":"<mdc_display>"}]`, `text`: `"ECG Lead <lead>"`.
  - For custom `CodeableConcept` leads (`lead_id == 15`): emits the caller-supplied `CodeableConcept` verbatim (`coding[]` and/or `text`, zero synthetic URIs).
- `subject`: `{"reference":"resource:0"}`
- `effectiveDateTime`: `recordedAt`
- `valueSampledData`:
  - `origin`: `{"value":0,"unit":"mV","system":"http://unitsofmeasure.org","code":"mV"}`
  - `period`: pure-integer decimal milliseconds computed as `round(1_000_000 / sampleRateHz) / 1000` (e.g., `2.778` for 360 Hz, `4` for 250 Hz, `2` for 500 Hz), formatted without trailing fractional zeros
  - `factor`: pure-integer decimal `microvoltsPerUnit / 1000` mV/unit (e.g., `0.005` for 5 µV/LSB), formatted without trailing fractional zeros
  - `dimensions`: `1`
  - `data`: space-separated exact signed base-10 integer ADC samples
- `interpretation` (when `interpretation` is present): single-element `CodeableConcept` array with optional `coding: [{ system?, code?, display? }]` and optional `text`
- `note` (when `note` is present): `[{"text": note}]`
- `device` (when `source` is present): `{"reference":"resource:1"}`

## 3. Terminology Bindings

### 3.1 Lead Codes (`urn:iso:std:iso:11073:10101`)

| Model `lead` | Wire `lead_id` | MDC Code | MDC Display |
|---|---:|---|---|
| `I` | `0` | `131329` | `MDC_ECG_ELEC_POTL_I` |
| `II` | `1` | `131330` | `MDC_ECG_ELEC_POTL_II` |
| `III` | `2` | `131389` | `MDC_ECG_ELEC_POTL_III` |
| `aVR` | `3` | `131390` | `MDC_ECG_ELEC_POTL_AVR` |
| `aVL` | `4` | `131391` | `MDC_ECG_ELEC_POTL_AVL` |
| `aVF` | `5` | `131392` | `MDC_ECG_ELEC_POTL_AVF` |
| `V1` | `6` | `131331` | `MDC_ECG_ELEC_POTL_V1` |
| `V2` | `7` | `131332` | `MDC_ECG_ELEC_POTL_V2` |
| `V3` | `8` | `131333` | `MDC_ECG_ELEC_POTL_V3` |
| `V4` | `9` | `131334` | `MDC_ECG_ELEC_POTL_V4` |
| `V5` | `10` | `131335` | `MDC_ECG_ELEC_POTL_V5` |
| `V6` | `11` | `131336` | `MDC_ECG_ELEC_POTL_V6` |
| `MLII` | `12` | `131330` | `MDC_ECG_ELEC_POTL_II` |
| `MLIII` | `13` | `131389` | `MDC_ECG_ELEC_POTL_III` |

### 3.2 Other Systems

- **Observation category:** `http://terminology.hl7.org/CodeSystem/observation-category` (`procedure`)
- **Units:** `http://unitsofmeasure.org` (`mV`)
- **Interpretation:** shorthand wire tags for `http://snomed.info/sct` and `http://loinc.org`, plus arbitrary system URIs

## 4. Derived-Artifact Provenance

When `deriveLimbLeads` is omitted or `false`, `ecg-strip` emits only direct lossless waveform and metadata observations with no `codec-derived` tags.

When `deriveLimbLeads` is `true` (requiring wire `leads` to be `["I", "II"]` in exact order), `shc_decode` emits `I` (`resource:<base>`) and `II` (`resource:<base+1>`) directly from the wire without `meta.tag`, and deterministically synthesizes four additional limb `Observation` resources — `III` (`MDC#131389`), `aVR` (`MDC#131390`), `aVL` (`MDC#131391`), and `aVF` (`MDC#131392`) — at `resource:<base+2>` through `resource:<base+5>`:

- **`meta.tag`:** `[{"system":"https://lab.smarthealth.cards/CodeSystem/codec-provenance","code":"codec-derived","display":"Derived by codec from leads I and II via Einthoven/Goldberger equations"}]`
- **`derivedFrom`:** `[{"reference":"resource:<base>"},{"reference":"resource:<base+1>"}]` (referencing the wire-encoded Lead `I` and Lead `II` `Observation`s)
- **Exact pure-integer sample reconstruction** (zero floating-point arithmetic, truncating signed integer division toward zero `/` on `i32`):
  - `III[n] = II[n] - I[n]`
  - `aVR[n] = -(I[n] + II[n]) / 2`
  - `aVL[n] = (2 * I[n] - II[n]) / 2`
  - `aVF[n] = (2 * II[n] - I[n]) / 2`
- **Shared strip fields:** `status: "final"`, `category` (`procedure`), `subject` (`resource:0`), `effectiveDateTime`, `valueSampledData` (`origin`, `period`, `factor`, `dimensions: 1`), and optional `interpretation`, `note`, and `device` match the direct leads.
