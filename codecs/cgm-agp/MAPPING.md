# `cgm-agp` FHIR R4 Mapping

> Standing: Normative · FHIR mapping

This document specifies the deterministic FHIR R4 `Bundle` and optional embedded-link card contents emitted by `cgm-agp`'s `shc_decode` (source: `rust/core/src/bundle.rs`, `stats.rs`, `model.rs`).

## 1. Output Contract

`shc_decode` emits minified UTF-8 JSON with fixed key order and zero floating-point formatting:

- **Without `shlink`:** a bare FHIR R4 `Bundle` (`{"resourceType":"Bundle","type":"collection","entry":[...]}`).
- **With `shlink`:** a card contents object `{"bundle":<Bundle>,"shlink":{"url":...,"key":...[,"exp":...][,"flag":...][,"label":...]}}`.

Every entry in `Bundle.entry[]` uses sequential `fullUrl: "resource:N"` (`N = 0, 1, ...`), and every internal reference uses `"resource:N"`.

## 2. Bundle Entries

Let `hasDevice` be `1` when `device` is present and `0` otherwise, and let `N` be `readings.length`. Total entries: `1 + hasDevice + 7 + N`.

| `fullUrl` | Resource | `id` | `codec-derived` tag? |
|---|---|---|---|
| `resource:0` | `Patient` | `"0"` | No |
| `resource:1` *(optional)* | `Device` | `"1"` | No |
| `resource:<1+hasDevice>` | `Observation` (CGM Summary Panel) | `"cgm-summary"` | **Yes** |
| `resource:<2+hasDevice>` | `Observation` (Mean Glucose) | `"mean-glucose-mass-per-volume"` | **Yes** |
| `resource:<3+hasDevice>` | `Observation` (Times in Ranges) | `"times-in-ranges"` | **Yes** |
| `resource:<4+hasDevice>` | `Observation` (GMI) | `"gmi"` | **Yes** |
| `resource:<5+hasDevice>` | `Observation` (CV) | `"cv"` | **Yes** |
| `resource:<6+hasDevice>` | `Observation` (Days of Wear) | `"days-of-wear"` | **Yes** |
| `resource:<7+hasDevice>` | `Observation` (Sensor Active %) | `"sensor-active-percentage"` | **Yes** |
| `resource:<8+hasDevice+i>` | `Observation` (Reading `i = 0..N-1`) | `"g-<i>"` | No |

### 2.1 `Patient` (`resource:0`) and Optional `Device` (`resource:1`)

- `Patient`: `id: "0"`, optional `name: [{ family?, given? }]`, optional `birthDate` (`YYYY-MM-DD`).
- `Device` (only when `device` is present): `id: "1"`, `deviceName: [{"name": device.name, "type": "user-friendly-name"}]`, optional `serialNumber`.

### 2.2 Derived CGM Summary Observations (7 Resources)

All 7 summary `Observation` resources share:
- `meta.tag`: `[{"system":"https://lab.smarthealth.cards/CodeSystem/codec-provenance","code":"codec-derived","display":"Computed deterministically by WASM codec from raw CGM readings"}]`
- `status`: `"final"`
- `category`: `[{"coding":[{"system":"http://terminology.hl7.org/CodeSystem/observation-category","code":"laboratory","display":"Laboratory"}]}]`
- `subject`: `{"reference":"resource:0"}`
- `effectivePeriod`: `{"start": readings[0].time, "end": readings[N-1].time}`

#### Summary Resources & Terminology Bindings

Primary CGM IG CodeSystem: `CS_CGM = "http://hl7.org/uv/cgm/CodeSystem/cgm-summary-codes-temporary"`. Units use UCUM (`http://unitsofmeasure.org`).

| `id` | `code.coding[]` | Value / Structure |
|---|---|---|
| `cgm-summary` | `CS_CGM#cgm-summary` (*CGM Summary Report*) | `hasMember[]` referencing the 6 member summary `resource:M` entries (`member_base + 0..=5`) |
| `mean-glucose-mass-per-volume` | `CS_CGM#mean-glucose-mass-per-volume`, `LOINC#97507-8` | `valueQuantity` (`mean`, 1 decimal, `mg/dL`) |
| `times-in-ranges` | `CS_CGM#times-in-ranges` | 5 `component[]` entries (see below), each 1 decimal `%` |
| `gmi` | `CS_CGM#gmi`, `LOINC#97506-0` | `valueQuantity` (`gmi`, 1 decimal, `%`) |
| `cv` | `CS_CGM#cv`, `LOINC#104638-2` | `valueQuantity` (`cv`, 1 decimal, `%`) |
| `days-of-wear` | `CS_CGM#days-of-wear` | `valueQuantity` (`daysOfWear`, integer, `d`) |
| `sensor-active-percentage` | `CS_CGM#sensor-active-percentage` | `valueQuantity` (`sensorActive`, 1 decimal, `%`) |

`times-in-ranges.component[]` (in exact order):

| Component Code (`CS_CGM`) | Additional Coding | Glucose Band (`g` in mg/dL) |
|---|---|---|
| `time-in-very-low` | — | `g < 54` |
| `time-in-low` | — | `54 <= g < 70` |
| `time-in-target` | `LOINC#97510-2` | `70 <= g <= 180` |
| `time-in-high` | — | `181 <= g <= 250` |
| `time-in-very-high` | — | `g > 250` |

### 2.3 Pure-Integer Summary Formulas (`stats.rs`)

Let `div_round(num, den) = (num + den / 2) / den` (unsigned integer division, half-up), `n = readings.length`, `sum = Σ g_i`, `sum_sq = Σ g_i^2`. Fixed-point tenths integers always format with one fractional digit (`v / 10`, `.`, `v % 10`; e.g., `1049` → `104.9`, `0` → `0.0`).

- **Mean (tenths of mg/dL):** `div_round(sum * 10, n)`
- **Each TIR band (tenths of %):** `div_round(count_band * 1000, n)`
- **Bergenstal GMI (tenths of %):** `div_round(331_000 * n + 2_392 * sum, 10_000 * n)` (exact fixed-point representation of `3.31 + 0.02392 * mean`)
- **CV (tenths of %):** let `var_num = n * sum_sq - sum^2`; if `var_num > 0`, `s = isqrt_u128(4_000_000 * var_num)`, `cv_tenths = (s + sum) / (2 * sum)`, else `0`
- **Days of wear:** count of distinct local calendar days (`floor(t_i / 1440)` for minute precision; `floor(t_i / 86400)` for second precision)
- **Sensor active % (tenths of %):** `span = t_{n-1} - t_0`, `expected_slots = div_round(span, nominal_step) + 1`, `min(1000, div_round(n * 1000, expected_slots))`

### 2.4 Individual Glucose Readings (`id: "g-0"`, `"g-1"`, …)

For each reading `i` in `readings[]`:
- `resourceType`: `"Observation"`, `id`: `"g-<i>"`, `status`: `"final"`
- `category`: `laboratory` (`http://terminology.hl7.org/CodeSystem/observation-category`)
- `code`: `[{"system":"http://loinc.org","code":"99504-3","display":"Glucose [Mass/volume] in Interstitial fluid"}]`
- `subject`: `{"reference":"resource:0"}`
- `device` *(only when `device` is present)*: `{"reference":"resource:1"}`
- `effectiveDateTime`: local ISO timestamp formatted at `timePrecision` (`YYYY-MM-DDTHH:MM±HH:MM` or `YYYY-MM-DDTHH:MM:SS±HH:MM`)
- `valueQuantity`: `{"value": <exact integer mgdl>, "unit":"mg/dL", "system":"http://unitsofmeasure.org", "code":"mg/dL"}`

## 3. Derived-Artifact Provenance

All 7 CGM summary `Observation` resources carry the `codec-derived` provenance tag (`https://lab.smarthealth.cards/CodeSystem/codec-provenance#codec-derived`) so readers can distinguish deterministically computed summary metrics from the raw glucose observations encoded in the card.
