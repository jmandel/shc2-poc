# Continuous glucose monitoring and ambulatory glucose profiles

## Issuer checks

The [card shape](../../cards/cgm-agp.json) expects an R4 `collection` Bundle with one named Patient, a resource in each entry and distinct full URLs where supplied. Include a sensor reading (LOINC `99504-3`) with a numeric Quantity coded `mg/dL`, or include observations for all seven summary codes listed below.

The summary route checks the presence of those codes. It does not calculate the metrics or validate their clinical interpretation.

## Compression

The Pack predicts common sensor, patient and reading fields. A dense trace can compress well because the same structure repeats thousands of times.

## Optional thinning

The `thin-15m-uniform` recipe keeps the first and last sensor readings. In between it keeps each reading at least 15 minutes after the previous retained reading. This changes the trace.

The [demo recipes](../../tools/cards/recipes.ts) require strict input. Review the resulting Bundle before issuing it.

## FHIR mapping in the examples

The samples hold Patient (`resource:0`), Device (`resource:1`) and then one Observation per reading, with references written as `resource:N`:

| Entry | Profile | Content |
|---|---|---|
| Patient | `shc2-cgm-agp-patient` | optional identifier, name, gender, birthDate |
| Device | `shc2-cgm-agp-device` | sensor: one identifier, one `deviceName` (`user-friendly-name`), optional serial number, manufacturer, model, UDI |
| Sensor reading Observation | `shc2-cgm-agp-sensor-reading` | LOINC `99504-3` (Glucose [Mass/volume] in Interstitial fluid); `effectiveDateTime`; `valueQuantity` integer with `unit: "mg/dl"`, `code: "mg/dL"`; `device` = the Device |

Every reading has `status: final`, category `laboratory` and `subject` = Patient. A card may also hold the 7 AGP summary Observations, after the Device and before the readings; the summary-only form holds them without readings:

| Summary | LOINC | Value |
|---|---|---|
| CGM panel | `107931-8` | `hasMember` the other six |
| Mean glucose | `97507-8` | mean glucose, `mg/dL` |
| Time in ranges | `106793-3` | 5 components in `%`: `104642-4` (< 54), `104641-6` (54–69), `97510-2` (70–180), `104640-8` (181–250), `104639-0` (> 250 mg/dL) |
| GMI | `97506-0` | glucose management indicator, `%` |
| CV | `104638-2` | coefficient of variation, `%` |
| Days of wear | `104636-6` | days, `d` |
| Sensor active time | `104637-4` | `%` |

Each summary has its own `effectivePeriod`, category `laboratory`, `subject` = Patient, and may carry `meta.tag` `codec-provenance#codec-derived`. The codec carries them as ordinary data and does not compute them from readings. None of the samples include them; the profile fixtures do.
