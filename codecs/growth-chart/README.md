# Pediatric growth chart

## Issuer checks

The [card shape](../../cards/growth-chart.json) expects an R4 `collection` Bundle with one named Patient, a resource in each entry and distinct full URLs where supplied. Include an Observation with a numeric Quantity and one of four LOINC codes, `8302-2`, `29463-7`, `9843-4` or `85151-9`.

One qualifying measurement is enough. The multiple visits and additional measurements in the chart examples are optional.

[Open and strict profiles](https://lab.smarthealth.cards/profiles/#growth-chart) share this core. Strict mode adds the closure rules in the shape. Open mode keeps extra information. A missing core fact blocks issuance in either mode. You can encode the Bundle separately as generic FHIR.

## Compression

[Compose](https://lab.smarthealth.cards/compose/?codec=growth-chart) selects [`growth-chart`](../../packs/growth-chart.json) for this card type. The Pack predicts common measurement units, subjects and performers. The issuer supplies the observations, including any calculated values.

[Inspect the Pack](https://lab.smarthealth.cards/packs/inspector/#growth-chart) to see its predictions. When a prediction misses, the codec carries the actual value. Both modes use the same Pack.

## FHIR mapping in the examples

In the examples, each entry with `fullUrl` of `resource:N` carries the same decimal number as its string `resource.id`. Readers use clinical fields to interpret the resource.

The [reference profiles](profiles/) document the sample conventions below. The issuer checks above determine which of these details are required.

Entries appear in this order in the samples, with references written as `resource:N`:

| Entry | Profile | Content |
|---|---|---|
| Patient (`resource:0`) | `shc2-growth-chart-patient` | optional name; gender; birthDate `YYYY-MM-DD` |
| Practitioner | `shc2-growth-chart-practitioner` | optional; `name.text` |
| Organization | `shc2-growth-chart-organization` | optional; `name` |
| Gestational age Observation | `shc2-growth-chart-gestational-age` | optional; LOINC `76516-4` + `18185-9`; category `exam`; `effectiveDateTime` = birthDate; value in `wk` or `d` |
| Mid-parental height Observation | `shc2-growth-chart-mid-parental-height` | optional; `growth-chart#mid-parental-height` with `text`; category `exam`; value in `cm` |
| Height Observation | `shc2-growth-chart-height` | LOINC `8302-2` (standing) or `8302-2` + `8306-3` (recumbent length); `cm` |
| Weight Observation | `shc2-growth-chart-weight` | LOINC `29463-7`; `kg` |
| BMI Observation | `shc2-growth-chart-bmi` | LOINC `39156-5`; `kg/m2`; `derivedFrom` that visit's height and weight; `meta.tag` `codec-provenance#codec-derived` |
| Head circumference Observation | `shc2-growth-chart-head-circumference` | LOINC `9843-4`; `cm` |
| Bone age Observation | `shc2-growth-chart-bone-age` | LOINC `85151-9`; category `imaging`; `mo` |

Visit Observations are grouped by visit in date order and share that visit's `effectiveDateTime`. Height, weight, BMI and head circumference use category `vital-signs`. Measured Observations reference the Practitioner and Organization in `performer` when those exist and may carry a note; gestational age, mid-parental height and BMI do not. Every Observation has `status: final` and `subject` = Patient.

The BMI values in the samples equal weight in kg divided by height in m squared, rounded to one decimal. The codec carries BMI Observations as ordinary data; it does not recompute them.
