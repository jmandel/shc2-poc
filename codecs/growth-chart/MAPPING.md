# `growth-chart` FHIR R4 Mapping

> Standing: Normative · FHIR mapping

This document specifies the deterministic FHIR R4 `Bundle` and optional embedded-link card contents emitted by `growth-chart`'s `shc_decode` (source: `rust/core/src/bundle.rs`, `model.rs`).

## 1. Output Contract

`shc_decode` emits minified UTF-8 JSON with fixed key order and zero floating-point arithmetic:

- **Without `shlink`:** a bare FHIR R4 `Bundle` (`{"resourceType":"Bundle","type":"collection","entry":[...]}`).
- **With `shlink`:** a card contents object `{"bundle":<Bundle>,"shlink":{"url":...,"key":...[,"exp":...][,"flag":...][,"label":...]}}`.

Every entry in `Bundle.entry[]` uses sequential `fullUrl: "resource:N"` (`N = 0, 1, ...`), and every internal reference (`subject`, `performer`, `derivedFrom`) uses `"resource:N"`.

## 2. Bundle Entry Ordering

Resources are emitted in exact deterministic order:

| Order | Resource | `id` | Condition | `codec-derived` tag? |
|---|---|---|---|---|
| 1 | `Patient` | `"0"` | Always (`resource:0`) | No |
| 2 | `Practitioner` | `"<idx>"` | `provider.name` present | No |
| 3 | `Organization` | `"<idx>"` | `provider.clinicName` present | No |
| 4 | `Observation` (Gestational age at birth) | `"gestational-age"` | `patient.gestationalAgeWeeks` present | No |
| 5 | `Observation` (Mid-parental target height) | `"mid-parental-height"` | `patient.midParentalHeightMm` present | No |
| 6+ | Per-visit `Observation`s (`i = 0..visits.length - 1`) | `"v-<i>-*"` | In chronological visit order (see §4) | Only on `v-<i>-bmi` |

## 3. Header Resources

### 3.1 `Patient` (`resource:0`)

- `resourceType`: `"Patient"`, `id`: `"0"`
- `name` *(when `family` or `given` is present)*: `[{"family": ..., "given": [...]}]`
- `gender`: `"male"`, `"female"`, `"other"`, or `"unknown"` (from `patient.sex`, all 4 FHIR R4 `http://hl7.org/fhir/administrative-gender` codes)
- `birthDate`: `"YYYY-MM-DD"` (from `patient.birthDate`)

### 3.2 Optional `Practitioner` and `Organization`

- `Practitioner` *(when `provider.name` is present)*: `name: [{"text": provider.name}]`.
- `Organization` *(when `provider.clinicName` is present)*: `name: provider.clinicName`.
- Whenever either is present, every direct per-visit `Observation` (height, weight, head circumference, bone age) includes `"performer": [...]` referencing `Practitioner` and/or `Organization` via `"resource:N"`.

### 3.3 Optional Gestational Age at Birth (`id: "gestational-age"`)

- `status`: `"final"`
- `category`: `exam` (`http://terminology.hl7.org/CodeSystem/observation-category#exam`, `"Exam"`)
- `code.coding`:
  1. `http://loinc.org#76516-4` (`"Gestational age--at birth"`)
  2. `http://loinc.org#18185-9` (`"Gestational age"`)
- `subject`: `{"reference":"resource:0"}`
- `effectiveDateTime`: `patient.birthDate`
- `valueQuantity` (UCUM `http://unitsofmeasure.org`):
  - If `gestationalAgeDays` is omitted: exact integer `gestationalAgeWeeks`, unit `"wk"`, code `"wk"`.
  - If `gestationalAgeDays` is present: exact integer `gestationalAgeWeeks * 7 + gestationalAgeDays`, unit `"d"`, code `"d"`.

### 3.4 Optional Mid-Parental Target Height (`id: "mid-parental-height"`)

- `status`: `"final"`
- `category`: `exam` (`http://terminology.hl7.org/CodeSystem/observation-category#exam`, `"Exam"`)
- `code`: `{"text":"Mid-parental target height"}`
- `subject`: `{"reference":"resource:0"}`
- `valueQuantity`: `midParentalHeightMm` formatted to 1 decimal place in `cm` (`unit: "cm"`, `code: "cm"`).

## 4. Per-Visit Observations (`i = 0..visits.length - 1`)

Let `date_i` be the Gregorian calendar date `patient.birthDate + age_days` formatted as `YYYY-MM-DD`. Every observation for visit `i` sets `status: "final"`, `subject: {"reference":"resource:0"}`, and `effectiveDateTime: date_i`. If `visits[i].note` is present, `"note":[{"text": visits[i].note}]` is attached to the **first** direct (non-derived) `Observation` emitted for visit `i`.

Within each visit `i`, observations are emitted in the following exact order:

| Order | `id` | Category | LOINC Code (`http://loinc.org`) | Value Formatting & UCUM Unit |
|---|---|---|---|---|
| 1 | `v-<i>-height` | `vital-signs` | `8306-3` (*Body height --lying*) if recumbent; `8302-2` (*Body height*) if standing | `heightMm` as 1-decimal `cm` (e.g., `502` → `50.2`, `1145` → `114.5`) |
| 2 | `v-<i>-weight` | `vital-signs` | `29463-7` (*Body weight*) | `weightDecagrams` as 2-decimal `kg` (e.g., `342` → `3.42`, `2150` → `21.50`) |
| 3 | `v-<i>-bmi` *(derived)* | `vital-signs` | `39156-5` (*Body mass index (BMI) [Ratio]*) | `bmi_tenths` as 1-decimal `kg/m2` (only when both height & weight present and `age_days >= 730`) |
| 4 | `v-<i>-head-circ` | `vital-signs` | `9843-4` (*Head Occipital-frontal circumference*) | `headCircumferenceMm` as 1-decimal `cm` (e.g., `345` → `34.5`) |
| 5 | `v-<i>-bone-age` | `imaging` | `85151-9` (*XR Bone age*) | `boneAgeMonths` as exact integer `mo` |

### 4.1 Height Posture Default

When `heightPosition` is omitted for a visit with `heightMm`, the resolved posture is `"recumbent"` (`LOINC#8306-3`) when `age_days < 730` (`< 24` months) and `"standing"` (`LOINC#8302-2`) when `age_days >= 730` (`>= 24` months).

### 4.2 Pure-Integer Derived BMI Formula

For every visit `i` having both `heightMm` and `weightDecagrams` at `age_days >= 730`:

```text
denom      = height_mm * height_mm                     (u64, 40_000..=5_290_000)
bmi_tenths = (weight_decagrams * 100_000 + denom / 2) / denom
```

Formatted with one fractional digit (`bmi_tenths / 10`, `.`, `bmi_tenths % 10`; e.g., `2000` dag at `1000` mm → `200` → `20.0` `kg/m2`).

Every derived BMI `Observation` includes:
- `meta.tag`: `[{"system":"https://lab.smarthealth.cards/CodeSystem/codec-provenance","code":"codec-derived","display":"Computed deterministically by WASM codec from height and weight"}]`
- `derivedFrom`: `[{"reference":"resource:<height_idx>"},{"reference":"resource:<weight_idx>"}]` referencing that visit's height and weight `Observation` entries.

## 5. Terminology Systems & Derived-Artifact Provenance

| System | Canonical URI | Usage |
|---|---|---|
| LOINC | `http://loinc.org` | Anthropometric vital signs, gestational age, derived BMI, radiographic bone age |
| UCUM | `http://unitsofmeasure.org` | `cm`, `kg`, `kg/m2`, `wk`, `d`, `mo` |
| Observation Category | `http://terminology.hl7.org/CodeSystem/observation-category` | `vital-signs`, `exam`, `imaging` |
| Codec Provenance | `https://lab.smarthealth.cards/CodeSystem/codec-provenance` | `codec-derived` tag on synthesized BMI `Observation` resources |

All synthesized BMI `Observation` resources (`v-<i>-bmi`) carry `https://lab.smarthealth.cards/CodeSystem/codec-provenance#codec-derived` and `derivedFrom` links so consuming systems can distinguish computed BMI values from the primary anthropometric measurements encoded in the card.
