# `cgm-agp` FHIR R4 Mapping

> Standing: Normative · FHIR mapping

This document specifies the deterministic FHIR R4 `Bundle` and optional embedded-link card contents emitted by `cgm-agp`'s `shc_decode` (source: `rust/core/src/bundle.rs`, `stats.rs`, `model.rs`), conforming to **HL7 FHIR CGM IG 1.0.0** (`hl7.fhir.uv.cgm#1.0.0`) and the closed derivative profiles in [`profiles/`](./profiles/).

## 1. Symmetric Card-Contents Contract

Both `shc_encode` (input) and `shc_decode` (output) use the single canonical CODEC-ABI v0.2 card-contents JSON envelope with zero floating-point formatting and fixed output key order:

- **Without `shlink`:** `{"bundle":<Shc2CgmAgpBundle>}`
- **With `shlink`:** `{"bundle":<Shc2CgmAgpBundle>,"shlink":{"url":...,"key":...[,"exp":...][,"flag":...][,"label":...]}}`

`shc_encode` rejects bare FHIR `Bundle` objects, empty `{}`, link-only `{ "shlink": ... }`, unknown fields, `contained` resources, extensions / primitive `_*` extensions, dangling references, and conflicting `codec-derived` summary values. Feeding `shc_decode`'s output directly back into `shc_encode` produces bit-for-bit identical wire bytes (`shc_encode(shc_decode(wire)) === wire`).

Optional `Bundle.identifier` and `Bundle.timestamp` (canonical FHIR `instant`) are preserved losslessly. On decode, every entry in `Bundle.entry[]` uses sequential `fullUrl: "resource:N"` (`N = 0, 1, ...`), and every internal reference uses `"resource:N"`. On encode, any unique `fullUrl` scheme (`resource:N`, `urn:uuid:...`, HTTPS) and internal `fullUrl` or `ResourceType/id` references are accepted.

## 2. Bundle Entries

Let `hasDevice` be `1` when a `Shc2CgmAgpDevice` entry is present and `0` otherwise, and let `N` be the number of `Shc2CgmAgpSensorReading` (`LOINC#99504-3`) entries (`1..=16384` in readings mode, or `0` in ATTD 7-metric summary-only mode). Total entries: `1 + hasDevice + 7 + N`.

In **readings mode** (`N >= 1`), the 7 summary Observations are deterministically computed from the readings and carry `meta.tag = codec-provenance#codec-derived`. In **summary-only mode** (`N == 0`, wire flag `0x80`), the 7 ATTD summary Observations are primary wire-encoded data and omit `meta.tag = codec-derived`.

In `from-bundle.ts`, upstream HL7 CGM IG 1.0.0 molar LOINC codes (`105272-9` interstitial glucose mmol/L and `105273-7` mean glucose mmol/L) are converted to `mg/dL`, `checkSafetyExtensions()` fails closed on unrepresented `modifierExtension`/safety extensions, and `verifyDerivedSummary()` compares upstream summary metrics against deterministic readings-derived metrics so mismatched multi-day summaries (e.g. a 31-day summary paired with a single sample reading) are never silently overwritten.

| `fullUrl` | Resource | `id` | Closed Profile (`shc2-cgm-agp-*`) | `codec-derived` tag? |
|---|---|---|---|---|
| `resource:0` | `Patient` | `"0"` | `shc2-cgm-agp-patient` | No |
| `resource:1` *(optional)* | `Device` | `"1"` | `shc2-cgm-agp-device` | No |
| `resource:<1+hasDevice>` | `Observation` (CGM Summary Panel) | `"cgm-summary"` | `shc2-cgm-agp-summary` | **Yes** |
| `resource:<2+hasDevice>` | `Observation` (Mean Glucose) | `"mean-glucose-mass-per-volume"` | `shc2-cgm-agp-mean-glucose` | **Yes** |
| `resource:<3+hasDevice>` | `Observation` (Times in Ranges) | `"times-in-ranges"` | `shc2-cgm-agp-times-in-ranges` | **Yes** |
| `resource:<4+hasDevice>` | `Observation` (GMI) | `"gmi"` | `shc2-cgm-agp-gmi` | **Yes** |
| `resource:<5+hasDevice>` | `Observation` (CV) | `"cv"` | `shc2-cgm-agp-cv` | **Yes** |
| `resource:<6+hasDevice>` | `Observation` (Days of Wear) | `"days-of-wear"` | `shc2-cgm-agp-days-of-wear` | **Yes** |
| `resource:<7+hasDevice>` | `Observation` (Sensor Active %) | `"sensor-active-percentage"` | `shc2-cgm-agp-sensor-active-percentage` | **Yes** |
| `resource:<8+hasDevice+i>` | `Observation` (Reading `i = 0..N-1`) | `"g-<i>"` | `shc2-cgm-agp-sensor-reading` | No |

### 2.1 `Patient` (`resource:0`) and Optional `Device` (`resource:1`)

- **`Patient`** (`shc2-cgm-agp-patient`): `id: "0"`, optional `identifier: [{ system?, value }]`, optional `name: [{ family?, given? }]`, optional `gender`, optional `birthDate` (`YYYY-MM-DD`).
- **`Device`** (`shc2-cgm-agp-device`, derived from `http://hl7.org/fhir/uv/cgm/StructureDefinition/cgm-device`, emitted only when a `Device` entry is present): `id: "1"`, `identifier: [{ system?, value }]`, optional `udiCarrier: [{ deviceIdentifier?, carrierHRF? }]`, optional `manufacturer`, optional `serialNumber`, `deviceName: [{"name": <Device.deviceName[0].name>, "type": "user-friendly-name"}]`, optional `modelNumber`.

### 2.2 Derived CGM Summary Observations (7 Resources)

All 7 summary `Observation` resources share:
- `meta.profile`: corresponding `https://lab.smarthealth.cards/StructureDefinition/shc2-cgm-agp-*` closed derivative of HL7 CGM IG 1.0.0
- `meta.tag`: `[{"system":"https://lab.smarthealth.cards/CodeSystem/codec-provenance","code":"codec-derived","display":"Computed deterministically by WASM codec from raw CGM readings"}]`
- `status`: `"final"`
- `category`: `[{"coding":[{"system":"http://terminology.hl7.org/CodeSystem/observation-category","code":"laboratory","display":"Laboratory"}]}]`
- `subject`: `{"reference":"resource:0"}`
- `effectivePeriod`: `{"start": "<first reading YYYY-MM-DDTHH:MM:SS±HH:MM>", "end": "<last reading YYYY-MM-DDTHH:MM:SS±HH:MM>"}`

#### Summary Resources & HL7 CGM IG 1.0.0 Terminology Bindings

All summary observations and components use official LOINC (`http://loinc.org`) codes and UCUM (`http://unitsofmeasure.org`) units matching `hl7.fhir.uv.cgm#1.0.0`:

| `id` | `code` (`http://loinc.org`) | Value / Structure |
|---|---|---|
| `cgm-summary` | `107931-8` (*Continuous glucose monitoring summary panel - Reporting Period*) | `hasMember[]` referencing the 6 member summary `resource:M` entries (`member_base + 0..=5`) |
| `mean-glucose-mass-per-volume` | `97507-8` (*Average glucose [Mass/volume] in Interstitial fluid during Reporting Period*) | `valueQuantity` (`mean`, 1 decimal, `unit: "mg/dl"`, `code: "mg/dL"`) |
| `times-in-ranges` | `106793-3` (*Continuous glucose monitoring time in ranges panel*) | 5 `component[]` entries (see below), each 1 decimal (`unit: "%"`, `code: "%"`) |
| `gmi` | `97506-0` (*Glucose management indicator*) | `valueQuantity` (`gmi`, 1 decimal, `unit: "%"`, `code: "%"`) |
| `cv` | `104638-2` (*Glucose standard deviation/Glucose mean in Reporting Period Interstitial fluid by calculation*) | `valueQuantity` (`cv`, 1 decimal, `unit: "%"`, `code: "%"`) |
| `days-of-wear` | `104636-6` (*Days continuous glucose monitor device worn [#] Reporting Period Estimated*) | `valueQuantity` (`daysOfWear`, integer, `unit: "days"`, `code: "d"`) |
| `sensor-active-percentage` | `104637-4` (*Percentage of time continuous glucose monitor device worn Reporting Period Calculated*) | `valueQuantity` (`sensorActive`, 1 decimal, `unit: "%"`, `code: "%"`) |

`times-in-ranges.component[]` (in exact order):

| Component Code (`http://loinc.org`) | Official Display | Glucose Band (`g` in mg/dL) |
|---|---|---|
| `104642-4` | Time below range, very low in Reporting Period Interstitial fluid by calculation | `g < 54` |
| `104641-6` | Time below range, low in Reporting Period Interstitial fluid by calculation | `54 <= g < 70` |
| `97510-2` | Glucose measurements in range out of Total glucose measurements during reporting period | `70 <= g <= 180` |
| `104640-8` | Time above range, high in Reporting Period Interstitial fluid by calculation | `181 <= g <= 250` |
| `104639-0` | Time above range, very high in Reporting Period Interstitial fluid by calculation | `g > 250` |

### 2.3 Pure-Integer Summary Formulas (`stats.rs`)

Let `div_round(num, den) = (num + den / 2) / den` (unsigned integer division, half-up), `n` = number of sensor readings, `sum = Σ g_i`, `sum_sq = Σ g_i^2`. Fixed-point tenths integers always format with one fractional digit (`v / 10`, `.`, `v % 10`; e.g., `1049` → `104.9`, `0` → `0.0`).

- **Mean (tenths of mg/dL):** `div_round(sum * 10, n)`
- **Each TIR band (tenths of %):** `div_round(count_band * 1000, n)`
- **Bergenstal GMI (tenths of %):** `div_round(331_000 * n + 2_392 * sum, 10_000 * n)` (exact fixed-point representation of `3.31 + 0.02392 * mean`)
- **CV (tenths of %):** let `var_num = n * sum_sq - sum^2`; if `var_num > 0`, `s = isqrt_u128(4_000_000 * var_num)`, `cv_tenths = (s + sum) / (2 * sum)`, else `0`
- **Days of wear:** count of distinct local calendar days (`floor(t_i / 1440)` for minute precision; `floor(t_i / 86400)` for second precision)
- **Sensor active % (tenths of %):** `span = t_{n-1} - t_0`, `expected_slots = div_round(span, nominal_step) + 1`, `min(1000, div_round(n * 1000, expected_slots))`

### 2.4 Individual Glucose Readings (`id: "g-0"`, `"g-1"`, …)

For each chronological `Shc2CgmAgpSensorReading` (`i = 0..N-1`):
- `resourceType`: `"Observation"`, `id`: `"g-<i>"`, `meta.profile`: `["https://lab.smarthealth.cards/StructureDefinition/shc2-cgm-agp-sensor-reading"]`, `status`: `"final"`
- `category`: `laboratory` (`http://terminology.hl7.org/CodeSystem/observation-category`)
- `code`: `[{"system":"http://loinc.org","code":"99504-3","display":"Glucose [Mass/volume] in Interstitial fluid"}]`
- `subject`: `{"reference":"resource:0"}`
- `device` *(only when a `Device` entry is present)*: `{"reference":"resource:1"}`
- `effectiveDateTime`: valid FHIR R4 `dateTime` (`YYYY-MM-DDTHH:MM:SS±HH:MM`; seconds are always emitted explicitly as `:00` in minute-precision traces)
- `valueQuantity`: `{"value": <exact integer 20..600>, "unit":"mg/dl", "system":"http://unitsofmeasure.org", "code":"mg/dL"}`

## 3. Derived-Artifact Provenance

All 7 CGM summary `Observation` resources carry the `codec-derived` provenance tag (`https://lab.smarthealth.cards/CodeSystem/codec-provenance#codec-derived`) so readers can distinguish deterministically computed summary metrics from the raw glucose observations encoded in the card.
