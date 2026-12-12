# ECG rhythm strip

## Issuer checks

The [card shape](../../cards/ecg-strip.json) expects an R4 `collection` Bundle with one named Patient, a resource in each entry and distinct full URLs where supplied. Include a lead Observation with a coding from `urn:iso:std:iso:11073:10101` whose code starts with `131`, and data in `valueSampledData.data`.

This checks for a sampled signal. The core does not require a particular sample rate, lead count or number of seconds.

[Open and strict profiles](https://lab.smarthealth.cards/profiles/#ecg-strip) share this core. Strict mode adds the closure rules in the shape. Open mode keeps extra information. A missing core fact blocks issuance in either mode. You can encode the Bundle separately as generic FHIR.

## Compression

[Compose](https://lab.smarthealth.cards/compose/?codec=ecg-strip) selects [`ecg-strip`](../../packs/ecg-strip.json) for this card type. The Pack predicts common device, subject and observation fields. Signal samples remain part of the record and can dominate its size.

[Inspect the Pack](https://lab.smarthealth.cards/packs/inspector/#ecg-strip) to see its predictions. When a prediction misses, the codec carries the actual value. Both modes use the same Pack.

## Optional thinning

Choose a reduction to 250 Hz, a half-rate reduction, or 10 µV quantization followed by a reduction to 250 Hz. These policies can change the waveform.

The [demo recipes](../../tools/cards/recipes.ts) accept strict input. The issuer chooses a recipe, reviews its receipt and checks the resulting Bundle before encoding. Changing the QR target alone leaves the source intact.

## FHIR mapping in the examples

The [reference profiles](profiles/) document the sample conventions below. The issuer checks above determine which of these details are required.

Entries appear in this order in the samples, with references written as `resource:N`:

| Entry | Profile | Content |
|---|---|---|
| Patient (`resource:0`) | `shc2-ecg-strip-patient` | optional name and birthDate |
| Device (`resource:1`) | `shc2-ecg-strip-device` | optional; recorder as `deviceName` (`user-friendly-name`), optional `version` |
| Observation per recorded lead | `shc2-ecg-strip-lead-observation` | `code` MDC lead coding plus `text` such as `ECG Lead II`; `effectiveDateTime`; `valueSampledData` with `origin` 0 `mV`, `period` in ms, `factor` in mV per unit, `dimensions` 1, `data` as space-separated integers; optional `interpretation` and `note`; `device` |
| Observation per derived limb lead | `shc2-ecg-strip-derived-lead-observation` | as above for III, aVR, aVL, aVF, plus `derivedFrom` leads I and II and `meta.tag` `codec-provenance#codec-derived` |

All leads of a strip share `effectiveDateTime`, `period`, `factor`, sample count, interpretation and note. Every Observation has `status: final`, category `procedure` and `subject` = Patient. The single-lead samples are MIT-BIH and European ST-T recordings labelled `ECG Lead MLII` (MDC `131330`) or `ECG Lead MLIII` (MDC `131389`), at 360 or 250 Hz (`period` `2.778` or `4`) and 5 µV per unit (`factor` `0.005`); interpretations use SNOMED CT rhythm codes.

The wearable 6-lead sample records leads I and II and carries III, aVR, aVL and aVF as derived lead Observations whose samples match the equations above exactly. The codec carries them as ordinary data; it does not recompute them.
