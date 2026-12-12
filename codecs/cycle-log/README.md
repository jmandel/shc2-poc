# cycle-log: Menstrual Cycle & Health Log

Patient-kept, day-by-day logs from period and fertility tracking apps: bleeding and flow, symptoms, pain, basal and wearable skin temperature, cervical mucus, home tests, mood, energy, sleep, contraception and pill logs, medications, procedures, reported conditions, screening answers, and app-defined custom series. A card carries a plain FHIR R4 `collection` Bundle, encoded by the shared FHIR Codec using this Pack's pieces.

## Profiles

- Closed FSH profiles in [`profiles/input/fsh`](profiles/input/fsh): Bundle `https://lab.smarthealth.cards/StructureDefinition/shc2-cycle-log-bundle`, and `shc2-cycle-log-patient`, `-device`, `-condition`, `-procedure`, `-medication-statement`, `-observation` under the same base URL, plus closed datatype profiles and two ValueSets.
- Per-fact profiles generated from the record model in [`profiles/generated`](profiles/generated): `https://lab.smarthealth.cards/StructureDefinition/cycle-log-bundle` and `cycle-log-<fact>` (for example `cycle-log-bbt`).
- Fixtures, checks and the profile manifest are in [`profiles/`](profiles/).
- Local codes (fact types, flow levels, mucus, mood and energy scales, BBT exclusion reasons and others) are in the CodeSystem `https://lab.smarthealth.cards/CodeSystem/cycle-log` ([`CodeSystem-cycle-log.json`](CodeSystem-cycle-log.json), 47 concepts, published at https://lab.smarthealth.cards/CodeSystem/cycle-log).

## Pieces

Besides the shared pieces (FHIR R4 schema, text model, shared vocabularies), the Pack has four of its own, built by `crates/shc2-merkle/src/pack_builder.rs`. The full list is under [What's in this Pack](https://lab.smarthealth.cards/codecs/cycle-log/#contents).

- [`cycle-log-vocab-v1`](https://lab.smarthealth.cards/packs/inspector/#cycle-log/cycle-log-vocab-v1): code lists with displays for the cycle-log CodeSystem (read from `CodeSystem-cycle-log.json`) and the LOINC and SNOMED CT codes the Pack expects; the code-system URIs a card is likely to use; and weights that make the daily fact codes, flow levels, scales, built-in symptoms and medications, and R4 vital-sign codes cheap.
- [`cycle-log-prior-v1`](https://lab.smarthealth.cards/packs/inspector/#cycle-log/cycle-log-prior-v1): a calendar-grid prior (spans up to 10,000 days) with per-series day-to-day patterns, a 28-day period for cycle-linked series, and symptoms, pain, volume and medications conditioned on flow days; expected values for statuses and other enumerations; how often optional members are present; a value range for quantities; and a text dictionary of the displays.
- [`cycle-log-tables-v1`](https://lab.smarthealth.cards/packs/inspector/#cycle-log/cycle-log-tables-v1): the entry-order rank of each fact type, the order of built-in medications, the flow-to-bleeding map, the vital-signs `category` for each R4 vital-sign LOINC code, and a code-to-UCUM-unit table (not referenced by the view).
- [`cycle-log-view-v1`](https://lab.smarthealth.cards/packs/inspector/#cycle-log/cycle-log-view-v1): profile rules. Bundle `type` is `collection`. The decoder fills in `subject` (the Patient, `resource:0`) on every fact, `device` (`resource:1`) and `status` `final` on Observations, `status` `completed` on Procedures and MedicationStatements, `asserter` on Conditions, and the vital-signs `category` from the table. A `menstrual-flow` Observation implies its `menstrual-bleeding` Observation (same time, `true`, or `false` for `flow-none`), which is rebuilt from the map. Entries are ordered Patient, Device, Conditions, Procedures, then dated facts by date and fact-type rank.

## FHIR mapping

[`to-bundle.ts`](to-bundle.ts) writes these Bundles; the examples in [`examples/`](examples/) are record models that it turns into Bundles.

- **Patient** is always `resource:0`: name (family, up to three given) and `birthDate` when known, otherwise exactly `{"resourceType":"Patient","id":"0"}` (an empty Patient fails `bdl-5`).
- **Device** at `resource:1` names the source app (`deviceName` with type `user-friendly-name`, optional `version`). Only Observations reference it.
- **Bundle**: `timestamp` from the export time when given; a reduced record is tagged `meta.tag` `SUBSETTED` (`http://terminology.hl7.org/CodeSystem/v3-ObservationValue`). `to-bundle.ts` writes no `meta.profile`.
- References are `resource:N` fullUrls. Dates are `YYYY-MM-DD`, or `YYYY-MM-DDTHH:MM:SS±HH:MM` when a time was recorded. Built-in codings carry their display; Quantities carry `value`, `unit`, `system` UCUM and `code`.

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

## Getting records in

- **From an app's record model.** A tracking app builds a record model ([`draft-model.d.ts`](draft-model.d.ts), helpers in [`model-lib.ts`](model-lib.ts)). `toBundle` / `toCardContents` in [`to-bundle.ts`](to-bundle.ts) validate it with model-lib's checks (an invalid model throws) and write the FHIR Bundle (`toCardContents` adds an embedded SMART Health Link when the model has one); the shared FHIR Codec encodes `{ bundle?, shlink? }` with this Pack.
- **Import page** (https://lab.smarthealth.cards/codecs/cycle-log/import/): [`import-ics.ts`](import-ics.ts) reads an iCalendar (.ics) export and builds a record model containing only bleeding days (titles that read as predictions, reminders or negations are skipped and listed). The page then encodes it the same way and shows the card and QR code, all in the browser.
- **Compose.** When a pasted FHIR Bundle looks like a cycle log, Compose offers to convert it with [`from-bundle.ts`](from-bundle.ts): it reads the Bundle into a record model, checks it, and writes the canonical Bundle again, listing anything it could not map. A Bundle that declares one of the profile URLs above in `meta.profile` is read strictly and refused if anything is unmapped. Compose has no size-budget steps for cycle-log, so it does not trim records.
- **Trimming.** [`trim.ts`](trim.ts) (`lastDays`) keeps the last N days of a record: dated series are cut, intervals clipped to the cut start, answers before it dropped, procedures kept. It is used to make the profile fixtures, not by Compose.

## Files

- [`draft-model.d.ts`](draft-model.d.ts), [`model-lib.ts`](model-lib.ts): record model types, validation, normalization.
- [`to-bundle.ts`](to-bundle.ts): record model to FHIR Bundle.
- [`from-bundle.ts`](from-bundle.ts): FHIR Bundle to record model, used by Compose.
- [`import-ics.ts`](import-ics.ts): iCalendar import for the Import page.
- [`vocab.ts`](vocab.ts): built-in code tables and concept helpers.
- [`sample.ts`](sample.ts): synthetic sample records by persona.
- [`trim.ts`](trim.ts): cut a record to its last N days.
- [`CodeSystem-cycle-log.json`](CodeSystem-cycle-log.json): the local CodeSystem.
- [`NOTES.md`](NOTES.md): clinical modeling rationale and app-export evidence.
