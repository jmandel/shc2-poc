# bp-smbp: Home Blood Pressure (SMBP)

For a log of self-measured (home) blood pressure readings from one patient: each reading's systolic and diastolic pressure with optional heart rate, posture, cuff size, arm and irregular-pulse flag, plus the home monitor, an optional target goal, and average and category summaries.

## Profiles

Cards use the closed Bundle profile `https://lab.smarthealth.cards/StructureDefinition/shc2-bp-smbp-bundle` (a `collection` Bundle). Its entries use the `shc2-bp-smbp-*` profiles under the same base URL: `patient`, `device`, `goal`, `reading`, `average`, `category` and `heart-rate`. `reading`, `average` and `heart-rate` derive from the HL7 CardX Hypertension Management IG 1.0.0 (`hl7.fhir.uv.cardx-htn-mng`) profiles `self-measured-bp`, `average-smbp` and `smbp-associated-heart-rate`; the rest derive from base FHIR R4. FSH sources, generated StructureDefinitions and validation fixtures are in [`profiles/`](profiles/).

## Pieces

The full list, including the shared pieces, is under [What's in this Pack](https://lab.smarthealth.cards/codecs/bp-smbp/#contents). The Pack's own pieces:

- [`bp-smbp-vocab-v1`](https://lab.smarthealth.cards/packs/inspector/#bp-smbp/bp-smbp-vocab-v1) — vocabulary: 19 LOINC blood pressure codes (panels, systolic/diastolic by posture, means, heart rate, cuff size, body position, site, method), 15 SNOMED CT codes (arm and wrist sites, positions, measurement methods, hypertension and pre-eclampsia), 6 UCUM units, the Pack's code system `https://lab.smarthealth.cards/CodeSystem/bp-smbp` (5 ACC/AHA 2017 categories, 5 cuff sizes, `irregular-pulse`, `acc-aha-2017-bp-category`), `codec-provenance#codec-derived`, ISO 11073 MDC `528391` (blood pressure monitor), observation categories, interpretation codes and administrative gender. It also lists the Pack's profile URLs and the CardX `NumberOfMeasurementsExt` URL, and weights the most common codes (`mm[Hg]`, `8480-6`, `8462-4`, `85354-9`, `vital-signs`).
- [`bp-smbp-prior-v1`](https://lab.smarthealth.cards/packs/inspector/#bp-smbp/bp-smbp-prior-v1) — prior: usual values (`Bundle.type` `collection`, `Observation.status` `final`, `Goal.lifecycleStatus` `active`, comparator `<`, `deviceName.type` `user-friendly-name`), calendar-grid coding for reading dates, four candidate predictors that predict a quantity series as 2/3, 5/8, 3/5 or 7/10 of the series coded just before it (diastolic from systolic), rounded, and warm-up text with the Pack's profile URLs, resource ids (`bp-target`, `bp-average-overall`, `bp-category`, `bp-0` …) and common displays.
- [`bp-smbp-tables-v1`](https://lab.smarthealth.cards/packs/inspector/#bp-smbp/bp-smbp-tables-v1) — lookup tables: 59 complete CodeableConcepts (the category, every LOINC and SNOMED CT code above, the ACC/AHA categories, cuff sizes, `irregular-pulse`, the MDC device type and the interpretation codings with their category texts) and the `codec-derived` tag Coding. A matching CodeableConcept or Coding is sent as a row number.
- [`bp-smbp-view-v1`](https://lab.smarthealth.cards/packs/inspector/#bp-smbp/bp-smbp-view-v1) — profile rules. For Bundles that declare the closed Bundle profile, the decoder fills in, when the card says they match: `type: collection` and the Bundle `meta.profile`; `meta.profile` on Patient and Device; the Device `type` (MDC `528391`, "Blood pressure monitor"); the Goal's id `bp-target`, description, `lifecycleStatus`, `subject` and the `<` `mm[Hg]` target quantity fields; on readings (Observations with `effectiveDateTime`) the code `85354-9`, `device`, `issued` copied from `effectiveDateTime`, status, category, subject, performer and profile; on averages (Observations with `effectivePeriod`) the code `96607-7`, `codec-derived` tag, profile and `issued` copied from `effectivePeriod.end`; on the category Observation (has `derivedFrom`) its id, code, tag and profile. For any other Bundle, a second rule set fills in the reading code, device, issued, status, category and subject on Observations.

## FHIR mapping

Entries appear in this order in the samples, with references written as `resource:N`:

| Entry | Profile | Content |
|---|---|---|
| Patient (`resource:0`) | `shc2-bp-smbp-patient` | optional identifier, name, gender, birthDate |
| Device (`resource:1`) | `shc2-bp-smbp-device` | monitor: `deviceName` (`user-friendly-name`), optional manufacturer, model, serial number, UDI `carrierHRF`; `type` MDC `528391` |
| Goal `bp-target` | `shc2-bp-smbp-goal` | optional; two targets with comparator `<` in `mm[Hg]` for LOINC `8480-6` and `8462-4` |
| Observation `bp-average-overall`, `-7d`, `-am`, `-pm` | `shc2-bp-smbp-average` | LOINC `96607-7`; `effectivePeriod`; `NumberOfMeasurementsExt` count; components `8480-6`+`96608-5` and `8462-4`+`96609-3` in `mm[Hg]`, optional `8867-4` in `/min`; note; the overall average also carries the category as `interpretation` |
| Observation `bp-category` | `shc2-bp-smbp-category` | code `bp-smbp#acc-aha-2017-bp-category`; value `normal`, `elevated`, `stage-1-hypertension`, `stage-2-hypertension` or `hypertensive-crisis`; interpretation `N`, `A`, `H` or `HH`; `derivedFrom` the overall average |
| Observation `bp-0`, `bp-1`, … | `shc2-bp-smbp-reading` | LOINC `85354-9`; `effectiveDateTime` and `issued` to the minute; optional `bodySite` (SNOMED `368208006` / `368209003` for left / right upper arm) and note; components in order: `8480-6`, `8462-4` (`mm[Hg]`), optional `8867-4` (`/min`), `8361-8` body position (SNOMED sitting / orthostatic / supine), `8358-4` cuff size (`bp-smbp#cuff-*`), `bp-smbp#irregular-pulse` as `valueBoolean: true` |

Every Observation has `status: final`, category `vital-signs`, `subject` and `performer` = Patient. The average and category Observations in the samples carry `meta.tag` `https://lab.smarthealth.cards/CodeSystem/codec-provenance#codec-derived`. They are ordinary data: the codec carries them as written, and Compose keeps the ones a pasted Bundle supplies but never computes them. An average may also list the readings it covers in `derivedFrom`.

## Compose: fitting and trimming

When a FHIR Bundle is pasted into Compose, [`from-bundle.ts`](from-bundle.ts) claims it if it is about one patient and holds final blood pressure readings (panel `85354-9`, `55284-4` or `85353-1` with systolic and diastolic components) or a CardX average; Bundles with an IPS Composition are not claimed. It then:

- keeps the Patient's first identifier, name, gender and birthDate, one Device (preferring the one the readings reference), and a Goal with `<`/`<=` systolic and diastolic targets;
- converts kPa to mmHg, attaches standalone heart-rate Observations (`8867-4`) to the reading with the same minute, and keeps arm, posture, cuff size, irregular-pulse flag and the first note (truncated to 160 UTF-8 bytes);
- sorts readings, truncates seconds to the minute, drops duplicate minutes and keeps the newest 512;
- keeps the supplied average Observations (LOINC `96607-7`, or mean systolic and diastolic components; up to 4, ordered overall, 7-day, AM, PM, then input order) and one ACC/AHA 2017 category Observation, fitted to the closed profiles with the sender's values, ids, `effectivePeriod`, `issued`, interpretation, note and `codec-derived` tag; nothing is recomputed. A category without a usable `derivedFrom` is pointed at the average with the same period; one without interpretation gets the fixed code for its value;
- leaves out, and reports, summaries the profiles cannot hold: standalone mean systolic or diastolic Observations, averages without a measurement count, category values outside ACC/AHA 2017, and `derivedFrom` references to anything but a carried reading;
- reports supplied averages or a category that disagree with the readings as notices, and keeps them unchanged;
- if there are no readings, makes a summary-only card from the supplied averages and category.

Other resources and fields are listed as unmapped. If the pasted Bundle declares the closed Bundle profile, projection is strict and refuses rather than drop anything (a summary that disagrees with the readings is not a drop and does not cause a refusal).

[`budget.ts`](budget.ts) trimming steps, in order. Steps that drop readings also drop any standalone heart-rate Observation at a dropped reading's minute. They keep the supplied average and category Observations unchanged, since those describe the full logged period through `effectivePeriod` and their measurement count; a `derivedFrom` reference to a dropped reading is removed (a category whose `derivedFrom` target is gone is removed), and the receipt says so:

1. **Drop reading notes** — removes the free-text note from each reading; average notes stay.
2. **Keep last 30 days** — keeps readings within 30 days of the newest.
3. **Keep last 14 days** — keeps readings within 14 days of the newest.
4. **One sitting reading per AM/PM block** — per calendar day and half-day (before or after 12:00), keeps only the highest-systolic sitting reading (no posture recorded counts as sitting); non-sitting readings and readings flagged with irregular pulse are kept.

## Files

- [`examples/`](examples/) — sample card contents (7-day normal, 30-day controlled, 90-day stage 2, pregnancy pre-eclampsia watch).
- [`profiles/`](profiles/) — FSH profiles, generated StructureDefinitions, fixtures and their test.
- [`from-bundle.ts`](from-bundle.ts) — Compose projection.
- [`budget.ts`](budget.ts) — Compose trimming steps.
