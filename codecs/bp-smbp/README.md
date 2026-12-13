# Home blood pressure

## Issuer checks

The [card shape](../../cards/bp-smbp.json) expects an R4 `collection` Bundle with one named Patient, a resource in each entry and distinct full URLs where supplied. At least one Observation represents a blood pressure panel (LOINC `85354-9`) or average (`96607-7`). It needs both systolic (`8480-6`) and diastolic (`8462-4`) components, each with a numeric Quantity and code `mm[Hg]`.

The monitor, Goal and average summaries in the longer examples are optional. A cuff or posture coding from a local system can travel with the panel in open mode.

[Open and strict profiles](https://lab.smarthealth.cards/profiles/#bp-smbp) share this core. Strict mode adds the closure rules in the shape. Open mode keeps extra information. A missing core fact blocks issuance in either mode. You can encode the Bundle separately as generic FHIR.

## Compression

[Compose](https://lab.smarthealth.cards/compose/?codec=bp-smbp) selects [`bp-smbp`](../../packs/bp-smbp.json) for this card type. The Pack predicts repeated Observation subjects, device references and codes. It also predicts common Goal fields. A panel missing a required pressure component still fails the card check, even if its other fields compress well.

[Inspect the Pack](https://lab.smarthealth.cards/packs/inspector/#bp-smbp) to see its predictions. When a prediction misses, the codec carries the actual value. Both modes use the same Pack.

## FHIR mapping in the examples

In the examples, each entry with `fullUrl` of `resource:N` carries the same decimal number as its string `resource.id`. Readers use clinical fields to interpret the resource.

The [reference profiles](profiles/) document the sample conventions below. The issuer checks above determine which of these details are required.

Entries appear in this order in the samples, with references written as `resource:N`:

| Entry | Profile | Content |
|---|---|---|
| Patient (`resource:0`) | `shc2-bp-smbp-patient` | optional identifier, name, gender, birthDate |
| Device (`resource:1`) | `shc2-bp-smbp-device` | monitor: `deviceName` (`user-friendly-name`), optional manufacturer, model, serial number, UDI `carrierHRF`; `type` MDC `528391` |
| BP target Goal | `shc2-bp-smbp-goal` | optional; two targets with comparator `<` in `mm[Hg]` for LOINC `8480-6` and `8462-4` |
| Average Observation (overall, 7-day, morning, evening) | `shc2-bp-smbp-average` | LOINC `96607-7`; `effectivePeriod`; `NumberOfMeasurementsExt` count; components `8480-6`+`96608-5` and `8462-4`+`96609-3` in `mm[Hg]`, optional `8867-4` in `/min`; note; the overall average also carries the category as `interpretation` |
| Category Observation | `shc2-bp-smbp-category` | code `bp-smbp#acc-aha-2017-bp-category`; value `normal`, `elevated`, `stage-1-hypertension`, `stage-2-hypertension` or `hypertensive-crisis`; interpretation `N`, `A`, `H` or `HH`; `derivedFrom` the overall average |
| Reading Observation | `shc2-bp-smbp-reading` | LOINC `85354-9`; `effectiveDateTime` and `issued` to the minute; optional `bodySite` (SNOMED `368208006` / `368209003` for left / right upper arm) and note; components in order: `8480-6`, `8462-4` (`mm[Hg]`), optional `8867-4` (`/min`), `8361-8` body position (SNOMED sitting / orthostatic / supine), `8358-4` cuff size (`bp-smbp#cuff-*`), `bp-smbp#irregular-pulse` as `valueBoolean: true` |

Every Observation has `status: final`, category `vital-signs`, `subject` and `performer` = Patient. The average and category Observations in the samples carry `meta.tag` `https://lab.smarthealth.cards/CodeSystem/codec-provenance#codec-derived`. They are ordinary data: the codec carries them as written, and Compose keeps the ones a pasted Bundle supplies but never computes them. An average may also list the readings it covers in `derivedFrom`.
