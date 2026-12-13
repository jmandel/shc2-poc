# Menstrual cycle and health log

## Issuer checks

The [card shape](../../cards/cycle-log.json) expects an R4 `collection` Bundle with one Patient, a resource in each entry and distinct full URLs where supplied. Include an Observation with a recognized cycle or symptom code and a subject. The patient may be anonymous. Each top-level entry with `fullUrl` of `resource:N` must carry the string `"N"` as its resource ID.

This is a broad diary shape. The core alone does not establish that a particular symptom, event or cycle was recorded.

[Open and strict profiles](https://lab.smarthealth.cards/profiles/#cycle-log) share this core. Strict mode adds the closure rules in the shape. Open mode keeps extra information. A missing core fact blocks issuance in either mode. You can encode the Bundle separately as generic FHIR.

## Compression

[Compose](https://lab.smarthealth.cards/compose/?codec=cycle-log) selects [`cycle-log`](../../packs/cycle-log.json) for this card type. The Pack predicts repeated subjects, devices and categories. A companion rule can reconstruct a related entry when its fields match. Other content is encoded explicitly.

[Inspect the Pack](https://lab.smarthealth.cards/packs/inspector/#cycle-log) to see its predictions. When a prediction misses, the codec carries the actual value. Both modes use the same Pack.

## Optional thinning

Choose the last 180, 90, 60 or 30 calendar days. The window ends on the latest dated Observation or MedicationStatement. The recipe keeps undated events, dates with only year or month precision and all other resource types.

The [demo recipes](../../tools/cards/recipes.ts) accept strict input. The issuer chooses a recipe, reviews its receipt and checks the resulting Bundle before encoding. Changing the QR target alone leaves the source intact.

## From a tracking app

The files in [examples](examples/) use the app's [record model](draft-model.d.ts). Convert the model with [to-bundle.ts](to-bundle.ts) before running the issuer checks. If you already have a FHIR Bundle, use it directly. The [calendar importer](https://lab.smarthealth.cards/codecs/cycle-log/import/) also starts from the record model. See the [local CodeSystem](CodeSystem-cycle-log.json) for fact types and the [modeling notes](NOTES.md) for design decisions.

## FHIR mapping in the examples

The [reference profiles](profiles/) document the sample conventions below. The issuer checks above determine which of these details are required.

[`to-bundle.ts`](to-bundle.ts) writes these Bundles; the examples in [`examples/`](examples/) are record models that it turns into Bundles.

- **Patient** is always `resource:0`: name (family, up to three given) and `birthDate` when known, otherwise exactly `{"resourceType":"Patient","id":"0"}` (an empty Patient fails `bdl-5`).
- **Device** at `resource:1` names the source app (`deviceName` with type `user-friendly-name`, optional `version`). Only Observations reference it.
- **Bundle**: `timestamp` from the export time when given; a reduced record is tagged `meta.tag` `SUBSETTED` (`http://terminology.hl7.org/CodeSystem/v3-ObservationValue`). `to-bundle.ts` writes no `meta.profile`.
- The producer assigns matching full URLs and local IDs after sorting. For example, `resource:12` refers to the entry with `fullUrl: "resource:12"` and `resource.id: "12"`. Thinning may leave gaps. Dates are `YYYY-MM-DD`, or `YYYY-MM-DDTHH:MM:SS±HH:MM` when a time was recorded. Built-in codings carry their display; Quantities carry `value`, `unit`, `system` UCUM and `code`.

| Record field | Resource and code | Value |
|---|---|---|
| bleeding | Observation `menstrual-bleeding`, plus `menstrual-flow` for a flow level | `valueBoolean`; flow `flow-none`/`-spotting`/`-light`/`-moderate`/`-heavy` |
| volume | Observation `menstrual-fluid-volume` | `mL` |
| pain | Observation LOINC 72514-3 | `{score}` |
| symptoms | Observation `symptom`, one per symptom | SNOMED CT or any CodeableConcept |
| bbt | Observation `basal-body-temperature` (not LOINC 8310-5) | `Cel` or `[degF]`; optional `reading-excluded` / `reading-exclusion-reason` components |
| skinTemp | Observation `skin-temperature-deviation` or `nightly-skin-temperature` | `Cel` or `[degF]` |
| mucus, ovulationTest, progesteroneTest | Observation `cervical-mucus`, `ovulation-test`, `pdg-test` | local codes / SNOMED CT results |
| pregnancyTest, sex | Observation LOINC 2106-3, SNOMED CT 364316005 | SNOMED CT |
| mood, energy | Observation `mood-valence`, `energy-level` | 7- and 4-point local scales |
| sleep | Observation LOINC 93832-4 | `min` |
| pill | Observation `contraceptive-pill-taken` | `valueBoolean` |
| intervals | Observation LOINC 8659-5 (contraception), 82810-3 (pregnant), 63895-7 (breastfeeding) | LOINC answer, `effectivePeriod` |
| answers | Observation with the question's LOINC code | LOINC answer or UCUM quantity |
| medications | MedicationStatement, `completed` or `not-taken` | product concept, optional `doseQuantity` |
| procedures | Procedure, `completed`, SNOMED CT code | `performedDateTime` |
| conditions | Condition, optional `clinicalStatus`, `asserter` = Patient, no `verificationStatus` | `onsetDateTime` |
| custom | Observation with the series code; vital-sign LOINC codes get `category` `vital-signs` | boolean, coded, quantity, or components |

Escapes and custom series use any FHIR `CodeableConcept`, including text-only `{ "text": … }`. Design reasons are in [`NOTES.md`](NOTES.md).
