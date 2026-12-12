# growth-chart: Pediatric Growth Curves

For a child's growth record: height or length, weight, BMI, head circumference and bone age at each visit, with gestational age at birth, mid-parental target height and the measuring clinician and organization. A viewer plots these against growth curves; percentiles are not carried.

## Profiles

Cards use the closed Bundle profile `https://lab.smarthealth.cards/StructureDefinition/shc2-growth-chart-bundle` (a `collection` Bundle). Its entries use the `shc2-growth-chart-*` profiles under the same base URL: `patient`, `practitioner`, `organization`, `gestational-age`, `mid-parental-height`, `height`, `weight`, `bmi`, `head-circumference` and `bone-age`. `height`, `weight`, `bmi` and `head-circumference` derive from the FHIR R4 vital signs profiles `bodyheight`, `bodyweight`, `bmi` and `headcircum`; the rest derive from base FHIR R4 (no upstream IG). FSH sources, generated StructureDefinitions and validation fixtures are in [`profiles/`](profiles/).

## Pieces

The full list, including the shared pieces, is under [What's in this Pack](https://lab.smarthealth.cards/codecs/growth-chart/#contents). The Pack's own pieces:

- [`growth-chart-vocab-v1`](https://lab.smarthealth.cards/packs/inspector/#growth-chart/growth-chart-vocab-v1) — vocabulary: 25 LOINC anthropometric codes (body height standing, lying, measured, stated and at birth; body and birth weight; BMI and BMI percentile; head, chest, waist and arm circumference; gestational age; bone age; body surface area; the vital signs panel), 8 SNOMED CT equivalents, the Pack's code system `https://lab.smarthealth.cards/CodeSystem/growth-chart` (`mid-parental-height`) and `codec-provenance#codec-derived`. It also lists the Pack's profile URLs and weights these codes, the categories `vital-signs`, `exam` and `imaging`, and 13 UCUM units (`cm`, `kg`, `kg/m2`, `wk`, `d`, `mo`, `[in_i]`, `[lb_av]` …).
- [`growth-chart-prior-v1`](https://lab.smarthealth.cards/packs/inspector/#growth-chart/growth-chart-prior-v1) — prior: which Patient and Observation elements are usually present or absent, usual values (`Bundle.type` `collection`, `Observation.status` `final`, `Patient.gender` mostly `male`/`female`), warm-up text with the Pack's URLs and ids (`v-0-height`, `-weight`, `-bmi`, `-head-circ`, `-bone-age`, `gestational-age`, `mid-parental-height`), and two candidate predictors (`prev`, `linear2`) that predict a quantity value series from series coded earlier in the card.
- [`growth-chart-tables-v1`](https://lab.smarthealth.cards/packs/inspector/#growth-chart/growth-chart-tables-v1) — lookup tables: the three categories and the height, weight, BMI, head circumference and bone age codes as CodeableConcepts; the two dual-LOINC codes (recumbent length `8302-2` + `8306-3`, gestational age `76516-4` + `18185-9`); the mid-parental height code with its `text`; and the `codec-derived` tag Coding. A matching value is sent as a row number.
- [`growth-chart-view-v1`](https://lab.smarthealth.cards/packs/inspector/#growth-chart/growth-chart-view-v1) — profile rules. For Bundles that declare the closed Bundle profile, the decoder fills in, when the card says they match: `type: collection` and the Bundle `meta.profile`; `meta.profile` on Patient, Practitioner and Organization; on each Observation, chosen by its code, status `final`, `subject` = Patient, its category and its profile; the ids `gestational-age` and `mid-parental-height`; the gestational age `effectiveDateTime` copied from `Patient.birthDate`; and on BMI the profile with the `codec-derived` tag. For any other Bundle, a second rule set fills in status and subject on Observations.

## FHIR mapping

Entries appear in this order in the samples, with references written as `resource:N`:

| Entry | Profile | Content |
|---|---|---|
| Patient (`resource:0`) | `shc2-growth-chart-patient` | optional name; gender; birthDate `YYYY-MM-DD` |
| Practitioner | `shc2-growth-chart-practitioner` | optional; `name.text` |
| Organization | `shc2-growth-chart-organization` | optional; `name` |
| Observation `gestational-age` | `shc2-growth-chart-gestational-age` | optional; LOINC `76516-4` + `18185-9`; category `exam`; `effectiveDateTime` = birthDate; value in `wk` or `d` |
| Observation `mid-parental-height` | `shc2-growth-chart-mid-parental-height` | optional; `growth-chart#mid-parental-height` with `text`; category `exam`; value in `cm` |
| Observation `v-<i>-height` | `shc2-growth-chart-height` | LOINC `8302-2` (standing) or `8302-2` + `8306-3` (recumbent length); `cm` |
| Observation `v-<i>-weight` | `shc2-growth-chart-weight` | LOINC `29463-7`; `kg` |
| Observation `v-<i>-bmi` | `shc2-growth-chart-bmi` | LOINC `39156-5`; `kg/m2`; `derivedFrom` that visit's height and weight; `meta.tag` `codec-provenance#codec-derived` |
| Observation `v-<i>-head-circ` | `shc2-growth-chart-head-circumference` | LOINC `9843-4`; `cm` |
| Observation `v-<i>-bone-age` | `shc2-growth-chart-bone-age` | LOINC `85151-9`; category `imaging`; `mo` |

Visit Observations are grouped by visit `i` in date order and share that visit's `effectiveDateTime`. Height, weight, BMI and head circumference use category `vital-signs`. Measured Observations reference the Practitioner and Organization in `performer` when those exist and may carry a note; gestational age, mid-parental height and BMI do not. Every Observation has `status: final` and `subject` = Patient.

The BMI values in the samples equal weight in kg divided by height in m squared, rounded to one decimal. The codec carries BMI Observations as ordinary data; it does not recompute them.

## Compose: fitting and trimming

When a FHIR Bundle is pasted into Compose, [`from-bundle.ts`](from-bundle.ts) claims it if it is about one patient with a birthDate and holds height, weight, head circumference or bone age Observations; Bundles with an IPS Composition are not claimed. It then:

- keeps the Patient's first name, gender (defaulting to `unknown`) and birthDate, and one Practitioner and one Organization by name;
- accepts the alternative LOINC codes for each measure (for example `3137-7` and `8308-9` for height, `3141-9` and `8339-4` for weight, `8287-5` for head circumference, `37362-1` for bone age) and converts units to `cm`, `kg`, `mo` and `wk`/`d` (from m, mm, inches, g, pounds, ounces, years);
- groups measurements into visits by date and keeps the newest 128 visits;
- keeps the first note per measurement (truncated to 160 UTF-8 bytes);
- carries BMI Observations tagged `codec-derived` at age 24 months or more whose `derivedFrom` is that visit's carried height and weight, placed after the visit's weight. The value is carried as sent (rounded to 0.1 kg/m2 if finer), not recomputed. Other BMI Observations are listed as unmapped: untagged ones (the closed BMI profile requires the tag, and adding it would misstate an issuer-recorded value), ones under 24 months, ones without a carried same-visit height and weight, duplicates, and ones whose `derivedFrom` points elsewhere;
- reports percentile Observations, and other resources and fields, as unmapped.

If the pasted Bundle declares the closed Bundle profile, projection is strict: it refuses unless every entry is in the output.

[`budget.ts`](budget.ts) trimming steps, in order:

1. **Drop visit notes** — removes notes from all Observations.
2. **Keep key age checkpoints** — when there are more than 12 visit dates, keeps the first visit, the last 6, and the earliest visit of each calendar year not already covered. It drops the other visits' measurements and any BMI whose `derivedFrom` points at a dropped measurement, so no reference dangles; it drops no derived entry for any other reason.

## Files

- [`examples/`](examples/) — sample card contents (newborn to 6 months, preterm catch-up to 3 years, full childhood to 18 years, short-stature endocrine workup with bone ages).
- [`profiles/`](profiles/) — FSH profiles, generated StructureDefinitions, fixtures and their test.
- [`from-bundle.ts`](from-bundle.ts) — Compose projection; tested by `from-bundle.test.ts`.
- [`budget.ts`](budget.ts) — Compose trimming steps.
