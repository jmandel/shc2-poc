# `ecg-strip` FHIR R4 Mapping

> Standing: Normative · FHIR mapping

This document specifies the closed FHIR R4 `Bundle` and card-contents envelope accepted by `ecg-strip`'s `shc_encode` and emitted by `shc_decode` (source: `rust/core/src/json.rs`, `bundle.rs`, `model.rs`, and `profiles/input/fsh/*.fsh`).

## 1. Card Contents Contract

`shc_encode` accepts ONLY the canonical CODEC-ABI v0.2 card-contents envelope `{ "bundle"?: Shc2EcgStripBundle, "shlink"?: ShlInput }` (bare `Bundle` objects, empty `{}`, unknown keys, and duplicate keys return `MALFORMED`).

`shc_decode` ALWAYS emits minified UTF-8 JSON with fixed key order and zero floating-point formatting via `shc2_codec_kit::fhir_bundle::emit_card_contents_with_shl`:

- **Clinical strip only (no `shlink`):** `{"bundle":<Bundle>}`
- **Clinical strip + `shlink`:** `{"bundle":<Bundle>,"shlink":<ShlInput>}`
- **`{ shlink }` only:** `{"shlink":<ShlInput>}` (no `Bundle`)

On decode, `Bundle` and every resource carry their closed `shc2-ecg-strip-*` StructureDefinition profile in `meta.profile`, every `Bundle.entry[]` uses sequential `fullUrl: "resource:N"` (`N = 0, 1, ...`), and every internal reference uses `"resource:N"`. On encode, any unique `fullUrl` scheme (`resource:N`, `urn:uuid:...`, or absolute URI) and `ResourceType/id` references are resolved strictly against `Bundle.entry[]`.

`shc_encode(shc_decode(wire)) === wire` holds bit-for-bit for all valid cards.

## 2. Closed Profile Map & Bundle Entries

| Entry `fullUrl` | Resource | Closed Profile (`https://lab.smarthealth.cards/StructureDefinition/...`) | Presence | `codec-derived` tag? |
|---|---|---|---|---|
| *(root)* | `Bundle` | `shc2-ecg-strip-bundle` (`type: "collection"`) | Always (when clinical) | No |
| `resource:0` | `Patient` | `shc2-ecg-strip-patient` | Exactly `1` | No |
| `resource:1` | `Device` | `shc2-ecg-strip-device` | `0..1` | No |
| `resource:k` | `Observation` | `shc2-ecg-strip-lead-observation` | `1..12` direct wire leads (`k = (hasDevice ? 2 : 1) + leadIndex`) | No |
| `resource:k` | `Observation` | `shc2-ecg-strip-derived-lead-observation` | `0` or all `4` synthesized limb leads (`III`, `aVR`, `aVL`, `aVF`) when direct leads are `[I, II]` | **Yes** |

### 2.1 `Patient` (`resource:0`)

- `resourceType`: `"Patient"`, `id`: `"0"`, `meta.profile`: `["https://lab.smarthealth.cards/StructureDefinition/shc2-ecg-strip-patient"]`
- Optional `name`: single `HumanName` carrying `family` (`1..=80` B) and/or `given` (`1..=4` strings, `1..=80` B each)
- Optional `birthDate`: valid FHIR `date` (`YYYY`, `YYYY-MM`, or `YYYY-MM-DD`)
- Anonymous anchor omitting both `name` and `birthDate` is permitted.

### 2.2 `Device` (`resource:1`, optional)

Emitted only when a recording device/software source is present:

- `resourceType`: `"Device"`, `id`: `"1"`, `meta.profile`: `["https://lab.smarthealth.cards/StructureDefinition/shc2-ecg-strip-device"]`
- `deviceName`: `[{"name": "<1..=160 B>", "type": "user-friendly-name"}]`
- Optional `version`: `[{"value": "<1..=80 B>"}]`
- When present, every lead `Observation.device` MUST reference this `Device`; when absent, `Observation.device` MUST be omitted.

### 2.3 Per-Lead `Observation` (`resource:k`)

For each wire-encoded lead `i` (`oid = (hasDevice ? 2 : 1) + i`):

- `resourceType`: `"Observation"`, `id`: `"<oid>"`
- `meta.profile`: `["https://lab.smarthealth.cards/StructureDefinition/shc2-ecg-strip-lead-observation"]`
- `status`: `"final"`
- `category`: `[{"coding":[{"system":"http://terminology.hl7.org/CodeSystem/observation-category","code":"procedure","display":"Procedure"}]}]`
- `code`:
  - Built-in leads (`0..=13`): `coding`: `[{"system":"urn:iso:std:iso:11073:10101","code":"<mdc_code>","display":"<mdc_display>"}]`, `text`: `"ECG Lead <lead>"`.
  - Custom `CodeableConcept` leads (`lead_id == 15`): closed `CodeableConcept` (`coding` `0..4`, `text` `0..1`) preserved verbatim.
- `subject`: `{"reference":"resource:0"}`
- `effectiveDateTime`: valid FHIR `dateTime` (`4..=40` ASCII bytes; identical across all leads)
- `valueSampledData`:
  - `origin`: `{"value":0,"unit":"mV","system":"http://unitsofmeasure.org","code":"mV"}`
  - `period`: pure-integer decimal milliseconds computed as `round(1_000_000 / sampleRateHz) / 1000` (e.g., `2.778` for 360 Hz, `4` for 250 Hz, `2` for 500 Hz), formatted without trailing fractional zeros; `shc_encode` inverts `period` uniquely to integer `sampleRateHz` in `50..=1000` Hz
  - `factor`: pure-integer decimal `microvoltsPerUnit / 1000` mV/unit (`0.001..=1`, at most 3 fractional digits; e.g., `0.005` for 5 µV/LSB)
  - `dimensions`: `1`
  - `data`: space-separated canonical signed base-10 integer ADC samples (`-32768..=32767` for direct leads)
- Optional `interpretation`: single-element closed `CodeableConcept` (`coding` `0..1`, `text` `0..1`; requires `coding[0].code` or `text`; identical across all leads)
- Optional `note`: `[{"text": "<1..=240 B>"}]` (identical across all leads)
- Optional `device`: `{"reference":"resource:1"}` (present iff `Device` entry exists)

## 3. Terminology Bindings

### 3.1 Built-In Lead Codes (`urn:iso:std:iso:11073:10101`)

| Lead | Wire `lead_id` | MDC Code | MDC Display |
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
- **Derived provenance:** `https://lab.smarthealth.cards/CodeSystem/codec-provenance` (`codec-derived`)

### 3.3 Relationship to HL7 PHD IG (`hl7.fhir.uv.phd#2.0.1`)

`Shc2EcgStripLeadObservation` derives from base FHIR R4 `Observation` rather than `PhdRtsaObservation` (`PhdBaseObservation`) because PHD 2.0.1 mandates `extension:GatewayDevice` (`1..1` -> `PhgDevice`), `device` (`1..1` -> `PhdDevice`), `category:PHD-Observation` (`phd`), `interpretation.coding:MsmtStatusInterpretation` (`pocd/measurement-status`), and the `mdc-1` invariant on `code` — all of which conflict with general device-optional clinical ECG strips carrying rhythm interpretations and custom/LOINC lead codes. `from-bundle.ts` still projects upstream PHD RTSA ECG waveforms cleanly (with fail-closed `checkSafetyExtensions()` protection).

## 4. Derived-Artifact Provenance & Verification

When no `codec-derived` limb leads are supplied, `ecg-strip` sets `derive_limb_leads = 0` on the wire and `shc_decode` emits only the direct wire-encoded lead `Observation`s.

When `Bundle.entry` contains direct leads `I` and `II` (in order) PLUS all four `Shc2EcgStripDerivedLeadObservation` entries — `III` (`MDC#131389`), `aVR` (`MDC#131390`), `aVL` (`MDC#131391`), and `aVF` (`MDC#131392`) — `shc_encode`:

1. Verifies each derived `Observation` carries `meta.tag` `https://lab.smarthealth.cards/CodeSystem/codec-provenance#codec-derived` and `derivedFrom` referencing leads `I` and `II`.
2. Verifies shared strip metadata (`subject`, `effectiveDateTime`, `period`, `factor`, `interpretation`, `note`, `device`).
3. Mathematically verifies **every single sample** `0..N-1` against exact pure-integer Einthoven/Goldberger arithmetic (truncating signed integer division toward zero `/` on `i32`, zero floats):
   - `III[n] = II[n] - I[n]`
   - `aVR[n] = -(I[n] + II[n]) / 2`
   - `aVL[n] = (2 * I[n] - II[n]) / 2`
   - `aVF[n] = (2 * II[n] - I[n]) / 2`
4. Rejects any single-sample mismatch, partial derived set, or invalid `derivedFrom` reference as `MALFORMED`, and otherwise sets `derive_limb_leads = 1` on the wire (storing only `I` and `II` losslessly).

On `shc_decode`, when `derive_limb_leads == 1`, the codec emits `I` (`resource:<base>`) and `II` (`resource:<base+1>`) and deterministically reconstructs `III`, `aVR`, `aVL`, and `aVF` at `resource:<base+2>` through `resource:<base+5>` with:

- **`meta.profile`:** `["https://lab.smarthealth.cards/StructureDefinition/shc2-ecg-strip-derived-lead-observation"]`
- **`meta.tag`:** `[{"system":"https://lab.smarthealth.cards/CodeSystem/codec-provenance","code":"codec-derived","display":"Derived by codec from leads I and II via Einthoven/Goldberger equations"}]`
- **`derivedFrom`:** `[{"reference":"resource:<base>"},{"reference":"resource:<base+1>"}]`
