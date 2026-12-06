# `growth-chart` FHIR R4 Mapping

> Standing: Normative · FHIR mapping

This document specifies the deterministic closed FHIR R4 `Bundle` and card-contents envelope accepted by `shc_encode` and emitted by `shc_decode` in `growth-chart.wasm` (source: `rust/core/src/bundle.rs`, `json.rs`, `model.rs`, and `profiles/input/fsh/*.fsh`).

## 1. Card-Contents Envelope Contract

Both `shc_encode` and `shc_decode` operate on the canonical CODEC-ABI v0.2 card-contents envelope with minified UTF-8 JSON, fixed key order, and zero floating-point arithmetic:

- **Without `shlink`:** `{"bundle":<Shc2GrowthChartBundle>}`
- **With `shlink`:** `{"bundle":<Shc2GrowthChartBundle>,"shlink":{"url":...,"key":...[,"exp":...][,"flag":...][,"label":...]}}`

Every decoded `Bundle` and resource carries its closed `meta.profile` URL under `https://lab.smarthealth.cards/StructureDefinition/shc2-growth-chart-*`. Every decoded `Bundle.entry[]` uses sequential `fullUrl: "resource:N"` (`N = 0, 1, ...`), and every internal reference (`subject`, `performer`, `derivedFrom`) uses `"resource:N"`. On `shc_encode`, input Bundles may use `resource:N`, `urn:uuid:...`, or `ResourceType/id` references in any entry order; decoding emits canonical order and `shc_encode(shc_decode(wire)) === wire` bit-for-bit.

## 2. Bundle Entry Ordering

Resources are emitted in exact deterministic order:

| Order | Resource | Profile | `id` | `codec-derived` tag? |
|---|---|---|---|---|
| 1 | `Patient` | `shc2-growth-chart-patient` | `"0"` | No |
| 2 | `Practitioner` *(optional)* | `shc2-growth-chart-practitioner` | `"<idx>"` | No |
| 3 | `Organization` *(optional)* | `shc2-growth-chart-organization` | `"<idx>"` | No |
| 4 | `Observation` *(optional gestational age)* | `shc2-growth-chart-gestational-age` | `"gestational-age"` | No |
| 5 | `Observation` *(optional mid-parental height)* | `shc2-growth-chart-mid-parental-height` | `"mid-parental-height"` | No |
| 6+ | Per-visit `Observation`s (`i = 0..nvisits-1`) | `shc2-growth-chart-{height,weight,bmi,head-circumference,bone-age}` | `"v-<i>-*"` | Only on `v-<i>-bmi` |

## 3. Header Resources

### 3.1 `Patient` (`resource:0`, `shc2-growth-chart-patient`)

- `resourceType`: `"Patient"`, `id`: `"0"`, `meta.profile`: `["https://lab.smarthealth.cards/StructureDefinition/shc2-growth-chart-patient"]`
- `name` *(optional)*: `[{"family": ..., "given": [...]}]` (`family` `1..=64` B, `given` `1..=4` strings of `1..=64` B)
- `gender`: `"male"`, `"female"`, `"other"`, or `"unknown"` (`http://hl7.org/fhir/administrative-gender`)
- `birthDate`: `"YYYY-MM-DD"` (`1900-01-01..=2099-12-31`)

### 3.2 Optional `Practitioner` and `Organization`

- `Practitioner` (`shc2-growth-chart-practitioner`): `name: [{"text": "<1..=80 B>"}]`.
- `Organization` (`shc2-growth-chart-organization`): `name: "<1..=80 B>"`.
- Whenever `Practitioner` and/or `Organization` exist in the Bundle, every direct per-visit `Observation` (`height`, `weight`, `head-circ`, `bone-age`) references them in `Observation.performer`. `gestational-age`, `mid-parental-height`, and derived `bmi` do not carry `performer`.

### 3.3 Optional Gestational Age at Birth (`id: "gestational-age"`, `shc2-growth-chart-gestational-age`)

- `status`: `"final"`
- `category`: `http://terminology.hl7.org/CodeSystem/observation-category#exam` (`"Exam"`)
- `code.coding`:
  1. `http://loinc.org#76516-4` (`"Gestational age--at birth"`)
  2. `http://loinc.org#18185-9` (`"Gestational age"`)
- `subject`: `{"reference":"resource:0"}`
- `effectiveDateTime`: equals `Patient.birthDate`
- `valueQuantity` (UCUM `http://unitsofmeasure.org`):
  - Exact integer `22..=44` with `unit: "wk"`, `code: "wk"`, OR
  - Exact integer `154..=314` (`weeks * 7 + days`) with `unit: "d"`, `code: "d"`.

### 3.4 Optional Mid-Parental Target Height (`id: "mid-parental-height"`, `shc2-growth-chart-mid-parental-height`)

- `status`: `"final"`
- `category`: `http://terminology.hl7.org/CodeSystem/observation-category#exam` (`"Exam"`)
- `code`:
  - `coding`: `[{"system":"https://lab.smarthealth.cards/CodeSystem/growth-chart","code":"mid-parental-height","display":"Mid-parental target height"}]`
  - `text`: `"Mid-parental target height"`
- `subject`: `{"reference":"resource:0"}`
- `valueQuantity`: `120.0..=210.0` formatted to 1 decimal place in UCUM `cm` (`unit: "cm"`, `code: "cm"`).

## 4. Per-Visit Observations (`i = 0..nvisits-1`)

Let `date_i` be the Gregorian calendar date `Patient.birthDate + age_days` formatted as `YYYY-MM-DD`. Every observation for visit `i` sets `status: "final"`, `subject: {"reference":"resource:0"}`, and `effectiveDateTime: date_i`. Each direct observation (`height`, `weight`, `head-circ`, `bone-age`) independently preserves its own optional `note: [{"text": "<1..=160 B>"}]`.

Within each visit `i`, observations are emitted in the following exact order:

| Order | `id` | Parent R4 Profile | Category | LOINC Code (`http://loinc.org`) | Value Formatting & UCUM Unit |
|---|---|---|---|---|---|
| 1 | `v-<i>-height` | `bodyheight` | `vital-signs` | Standing: `[8302-2]`; Recumbent: dual `[8302-2, 8306-3]` | `20.0..=230.0`, 1-decimal `cm` |
| 2 | `v-<i>-weight` | `bodyweight` | `vital-signs` | `29463-7` (*Body weight*) | `0.30..=250.00`, 2-decimal `kg` |
| 3 | `v-<i>-bmi` *(derived)* | `bmi` | `vital-signs` | `39156-5` (*Body mass index (BMI) [Ratio]*) | 1-decimal `kg/m2` (when both height & weight present at `age_days >= 730`) |
| 4 | `v-<i>-head-circ` | `headcircum` | `vital-signs` | `9843-4` (*Head Occipital-frontal circumference*) | `20.0..=70.0`, 1-decimal `cm` |
| 5 | `v-<i>-bone-age` | `Observation` | `imaging` | `85151-9` (*XR Bone age*) | `0..=240`, exact integer `mo` |

### 4.1 Dual Coding for Recumbent Length

Under FHIR R4 `http://hl7.org/fhir/StructureDefinition/bodyheight`, `LOINC#8302-2` (*Body height*) is mandatory on `Observation.code`. Recumbent measurements therefore carry dual coding `[LOINC#8302-2, LOINC#8306-3]` (*Body height* + *Body height --lying*), while standing measurements carry `[LOINC#8302-2]`. Standalone `LOINC#8306-3` without `8302-2` is strictly rejected on `shc_encode` and by `shc2-growth-chart-height`.

### 4.2 Pure-Integer Derived BMI Formula & Verification

For every visit `i` having both height (`height_tenths_cm` = `height_mm`) and weight (`weight_hundredths_kg` = `weight_dag`) at `age_days >= 730`:

```text
denom      = height_mm * height_mm                     (u64, 40_000..=5_290_000)
bmi_tenths = (weight_dag * 100_000 + denom / 2) / denom
```

Formatted with one fractional digit (`bmi_tenths / 10`, `.`, `bmi_tenths % 10`; e.g., `20.00` kg at `100.0` cm → `20.0` `kg/m2`).

Every derived BMI `Observation` includes:
- `meta.profile`: `["https://lab.smarthealth.cards/StructureDefinition/shc2-growth-chart-bmi"]`
- `meta.tag`: `[{"system":"https://lab.smarthealth.cards/CodeSystem/codec-provenance","code":"codec-derived","display":"Computed deterministically by WASM codec from height and weight"}]`
- `derivedFrom`: `[{"reference":"resource:<height_idx>"},{"reference":"resource:<weight_idx>"}]` referencing that visit's height and weight `Observation` entries.

On `shc_encode`, derived BMI `Observation`s are optional. Whenever a BMI `Observation` is supplied on input, `growth-chart.wasm` strictly requires the `codec-derived` tag, verifies `age_days >= 730`, verifies both `derivedFrom` references resolve to that visit's height and weight Observations, and verifies `valueQuantity.value` matches `bmi_tenths` exactly (rejecting any untagged or tampered BMI with `MALFORMED`).

## 5. Terminology Systems & Derived-Artifact Provenance

| System | Canonical URI | Usage |
|---|---|---|
| LOINC | `http://loinc.org` | Anthropometric vital signs (`8302-2`, `8306-3`, `29463-7`, `39156-5`, `9843-4`), gestational age (`76516-4`, `18185-9`), radiographic bone age (`85151-9`) |
| UCUM | `http://unitsofmeasure.org` | `cm`, `kg`, `kg/m2`, `wk`, `d`, `mo` |
| Observation Category | `http://terminology.hl7.org/CodeSystem/observation-category` | `vital-signs`, `exam`, `imaging` |
| Growth Chart Local Codes | `https://lab.smarthealth.cards/CodeSystem/growth-chart` | `mid-parental-height` |
| Codec Provenance | `https://lab.smarthealth.cards/CodeSystem/codec-provenance` | `codec-derived` tag on synthesized BMI `Observation` resources |
