# ecg-strip: ECG Rhythm Strip

For a short clinical ECG rhythm strip from one patient (typically 10 seconds): the raw integer samples of 1 to 12 leads recorded together, with a shared rhythm interpretation, note and recording device.

## Profiles

Cards use the closed Bundle profile `https://lab.smarthealth.cards/StructureDefinition/shc2-ecg-strip-bundle` (a `collection` Bundle). Its entries use the `shc2-ecg-strip-*` profiles under the same base URL: `patient`, `device`, `lead-observation` (one per recorded lead, value as `SampledData`) and `derived-lead-observation` (limb leads computed from leads I and II). The profiles derive directly from base FHIR R4 (no upstream IG); they do not build on the HL7 Personal Health Device IG, whose required gateway device, `phd` category and measurement-status coding do not fit clinical strips. Lead codes come from ISO/IEEE 11073-10101 (MDC). FSH sources, generated StructureDefinitions and validation fixtures are in [`profiles/`](profiles/).

## Pieces

The full list, including the shared pieces, is under [What's in this Pack](https://lab.smarthealth.cards/codecs/ecg-strip/#contents). The Pack's own pieces:

- [`ecg-strip-vocab-v1`](https://lab.smarthealth.cards/packs/inspector/#ecg-strip/ecg-strip-vocab-v1) — vocabulary: 18 MDC ECG lead codes (`MDC_ECG_ELEC_POTL_I` … `V9`, including the augmented, right-sided and posterior leads), 8 LOINC ECG codes (EKG study and impression, PR, QRS, QT, QTc, heart rate, 12-lead panel), 9 SNOMED CT rhythm findings (sinus rhythm, atrial fibrillation, ventricular bigeminy, LBBB, ventricular tachycardia, first-degree AV block, STEMI, MI), UCUM `mV`, `uV`, `ms`, `/min`, and `codec-provenance#codec-derived`. It also lists the Pack's profile URLs and weights the limb and precordial lead codes, `mV` and the `procedure` category highest.
- [`ecg-strip-prior-v1`](https://lab.smarthealth.cards/packs/inspector/#ecg-strip/ecg-strip-prior-v1) — prior: usual values (`Bundle.type` `collection`, `Observation.status` `final`, `deviceName.type` `user-friendly-name`), warm-up text with the profile URLs, lead labels (`ECG Lead I` … `ECG Lead MLIII`) and the derived-lead tag display, and four sample predictors built from the earlier-coded leads I and II: lead III = II − I, aVR = −(I + II)/2, aVL = (2·I − II)/2, aVF = (2·II − I)/2 (integer division toward zero). The coder can pick one of these to predict a derived lead's samples from leads I and II instead of coding them independently.
- [`ecg-strip-tables-v1`](https://lab.smarthealth.cards/packs/inspector/#ecg-strip/ecg-strip-tables-v1) — lookup tables: the 14 lead labels (`I`, `II`, `III`, `aVR`, `aVL`, `aVF`, `V1`–`V6`, `MLII`, `MLIII`) as complete lead CodeableConcepts with MDC coding and `text`; the categories and every MDC, LOINC and SNOMED CT code above as CodeableConcepts; the `codec-derived` tag Coding; and the `0 mV` SampledData origin. A matching value is sent as a row number.
- [`ecg-strip-view-v1`](https://lab.smarthealth.cards/packs/inspector/#ecg-strip/ecg-strip-view-v1) — profile rules. For Bundles that declare the closed Bundle profile, the decoder fills in, when the card says they match: `type: collection` and the Bundle `meta.profile`; `meta.profile` on Patient and Device; on each lead Observation `device`, status `final`, category `procedure`, subject and the `lead-observation` profile; on Observations with `derivedFrom` the `derived-lead-observation` profile and the `codec-derived` tag instead. For any other Bundle, a second rule set fills in device, status, category and subject on Observations.

## FHIR mapping

Entries appear in this order in the samples, with references written as `resource:N`:

| Entry | Profile | Content |
|---|---|---|
| Patient (`resource:0`) | `shc2-ecg-strip-patient` | optional name and birthDate |
| Device (`resource:1`) | `shc2-ecg-strip-device` | optional; recorder as `deviceName` (`user-friendly-name`), optional `version` |
| Observation per recorded lead | `shc2-ecg-strip-lead-observation` | `code` MDC lead coding plus `text` such as `ECG Lead II`; `effectiveDateTime`; `valueSampledData` with `origin` 0 `mV`, `period` in ms, `factor` in mV per unit, `dimensions` 1, `data` as space-separated integers; optional `interpretation` and `note`; `device` |
| Observation per derived limb lead | `shc2-ecg-strip-derived-lead-observation` | as above for III, aVR, aVL, aVF, plus `derivedFrom` leads I and II and `meta.tag` `codec-provenance#codec-derived` |

All leads of a strip share `effectiveDateTime`, `period`, `factor`, sample count, interpretation and note. Every Observation has `status: final`, category `procedure` and `subject` = Patient. The single-lead samples are MIT-BIH and European ST-T recordings labelled `ECG Lead MLII` (MDC `131330`) or `ECG Lead MLIII` (MDC `131389`), at 360 or 250 Hz (`period` `2.778` or `4`) and 5 µV per unit (`factor` `0.005`); interpretations use SNOMED CT rhythm codes.

The wearable 6-lead sample records leads I and II and carries III, aVR, aVL and aVF as derived lead Observations whose samples match the equations above exactly. The codec carries them as ordinary data; it does not recompute them.

## Compose: fitting and trimming

When a FHIR Bundle is pasted into Compose, [`from-bundle.ts`](from-bundle.ts) claims it if it is about one patient and holds ECG waveform Observations (`SampledData` coded with an MDC ECG lead code or an ECG LOINC code; non-ECG waveforms such as plethysmograms are not claimed). It then:

- keeps the Patient's first name and birthDate, and one Device's name and first version;
- keeps up to 12 leads that share the first lead's time, sample rate (50–1000 Hz), amplitude scale, sample count, interpretation and note, with at most 24,000 samples in total; other leads are reported and left out;
- re-zeroes and rescales SampledData to origin 0 mV and an integer number of µV per unit (1–1000), reporting the change;
- keeps only the first interpretation coding and first note (truncated to 240 UTF-8 bytes);
- keeps supplied derived limb leads only when the direct leads are exactly I and II, all four are present, they carry the `codec-derived` tag and `derivedFrom` I and II, and every sample matches the equations; it then writes them out freshly.

Other resources and fields are listed as unmapped. If the pasted Bundle declares the closed Bundle profile, projection is strict and refuses rather than drop anything.

[`budget.ts`](budget.ts) trimming steps, in order. Steps that change samples recompute any derived limb leads from the new leads I and II:

1. **Drop strip note** — removes the note from every lead.
2. **Quantize amplitude to 10 µV/unit** — when the scale is finer than 10 µV per unit, rescales all samples to 10 µV per unit (`factor` `0.01`).
3. **Downsample to <= 250 Hz** — while the rate is above 250 Hz and evenly divisible, applies a [1, 2, 1]/4 low-pass filter and halves the rate (500 → 250 Hz, 360 → 180 Hz).
4. **Downsample to ambulatory rate** — the same while the rate is 250 Hz or more (250 → 125 Hz), never below 50 Hz.

## Files

- [`examples/`](examples/) — sample card contents (eight PhysioNet rhythm strips: normal sinus, atrial fibrillation, bigeminy, LBBB, paced, ventricular tachycardia, Mobitz II AV block, inferior STEMI; and a 6-lead wearable strip).
- [`profiles/`](profiles/) — FSH profiles, generated StructureDefinitions, fixtures and their test.
- [`from-bundle.ts`](from-bundle.ts) — Compose projection; tested by `from-bundle.test.ts` (helpers in `test-helpers.ts`).
- [`budget.ts`](budget.ts) — Compose trimming steps.
- [`scripts/fetch-physionet.ts`](scripts/fetch-physionet.ts) — regenerates the PhysioNet samples.
