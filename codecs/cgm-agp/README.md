# Continuous glucose monitoring and ambulatory glucose profiles

## Issuer checks

The [card shape](../../cards/cgm-agp.json) expects an R4 `collection` Bundle with one named Patient, a resource in each entry and distinct full URLs where supplied. Include a sensor reading (LOINC `99504-3`) with a numeric Quantity coded `mg/dL`, or include observations for all seven summary codes listed below.

The summary route checks the presence of those codes. It does not calculate the metrics or validate their clinical interpretation.

[Open and strict profiles](https://lab.smarthealth.cards/profiles/#cgm-agp) share this core. Strict mode adds the closure rules in the shape. Open mode keeps extra information. A missing core fact blocks issuance in either mode. You can encode the Bundle separately as generic FHIR.

## Compression

[Compose](https://lab.smarthealth.cards/compose/?codec=cgm-agp) selects [`cgm-agp`](../../packs/cgm-agp.json) for this card type. The Pack predicts common sensor, patient and reading fields. A dense trace can compress well because the same structure repeats thousands of times.

[Inspect the Pack](https://lab.smarthealth.cards/packs/inspector/#cgm-agp) to see its predictions. When a prediction misses, the codec carries the actual value. Both modes use the same Pack.

## Optional thinning

The `thin-15m-uniform` recipe keeps the first and last sensor readings. In between it keeps each reading at least 15 minutes after the previous retained reading. This changes the trace.

The [demo recipes](../../tools/cards/recipes.ts) accept strict input. The issuer chooses a recipe, reviews its receipt and checks the resulting Bundle before encoding. Changing the QR target alone leaves the source intact.

## FHIR mapping in the examples

In the examples, each entry with `fullUrl` of `resource:N` carries the same decimal number as its string `resource.id`. Readers use clinical fields to interpret the resource.

The [reference profiles](profiles/) document the sample conventions below. The issuer checks above determine which of these details are required.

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
