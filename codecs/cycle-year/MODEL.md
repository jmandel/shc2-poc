# cycle-year: the domain model

The goal is a whole year of rich menstrual-cycle tracking in one small QR code. This directory defines what such a card can say (`model.ts`, `vocab.ts`) and the FHIR Bundle it stands for (`to-bundle.ts`, `MAPPING.md`). It also provides nine synthetic years (`sample.ts`), their sizes with an entropy target (`report.ts`), an audit of what real apps store against what the card can carry (`EXPRESSIVENESS.md`), and the tests (`bun test`). A codec (Rust → WebAssembly) and a viewer build on this contract.

**Design rule.** Built-in series, tables and scales are shortcuts that make expected content cheap. They never limit what can be said:

- every coded value accepts any concept from any code system as an escape;
- concepts outside the built-ins may carry a label;
- anything without a built-in slot goes into one of three custom-series shapes, or a custom interval or procedure.

What remains unrepresentable is listed, with the reason, in EXPRESSIVENESS.md §3.

## Files

| file | what |
|---|---|
| `vocab.ts` | code systems, the concept-key syntax and its limits, all built-in tables and codes |
| `model.ts` | types, `validate`, `normalize` (**source of truth**, with vocab.ts) |
| `to-bundle.ts` | `toBundle`, `stringify` (canonical bytes), `fromBundle` |
| `MAPPING.md` | FHIR representation, entry order, canonical form, code evidence, validation status |
| `EXPRESSIVENESS.md` | field-by-field audit of HealthKit, Clue, Flo, Natural Cycles, Fitbit, Samsung and drip; the "not representable" list |
| `CodeSystem-cycle-year.json` | the proposed concepts, `https://joshuamandel.com/shc2-poc/CodeSystem/cycle-year` (`CYCLE_YEAR_CS` in vocab.ts), with definitions (written by `make-codesystem.ts`) |
| `codes-verified.json` | tx.fhir.org `$lookup` evidence for every standard code (`bun verify-codes.ts`) |
| `sample.ts` | `generate(options)`, `SAMPLES` (9 personas), `coarsen(model, options)` |
| `report.ts` | measurement tables (`bun report.ts`) |
| `golden.json` | SHA-256 of every sample's model and canonical Bundle (`bun golden.ts --write`) |
| `r4-structure.ts`, `hl7-validate/` | offline R4 structural checker; HL7 validator runner |
| `cycle-year.test.ts` | 67 tests |

## 1. The model at a glance

The window is `start` (a date in 2000–2099) and `days` (1..400). Each day is an offset `0..days-1`. Every per-day series has `days` entries, and **`null` or `[]` means not recorded**. An explicit negative is always its own value.

A *concept* (written C below) is a bare SNOMED CT id or `"<system>|<code>"` for any other system. See §4 for the syntax and bounds.

| field | representation | per day / year | built-in vocabulary (escapes: any C) | explicit negative |
|---|---|---|---|---|
| `patient` | optional `{family?, given?[≤ 3], birthDate?}`; names 1–64 characters, birth date a FHIR date from 1900 to the window start | once | – | – (null = no identity) |
| `bleeding` | enum of 7 | ≤ 1/day | no-bleeding, flow-none, bleeding, spotting, light, moderate, heavy | the first two |
| `pain` | integer 0–10 (LOINC 72514-3 is a 0–10 scale) | ≤ 1/day | – | `0` |
| `symptoms` | set of C, presence only | 0–64/day | 35 (14 guide + 21) | none |
| `bbt` | integer hundredths in Cel or [degF]; optional single time + offset | ≤ 1/day | – | – |
| `mucus` | level or C | ≤ 1/day | dry, sticky, creamy, watery, egg-white | `dry` is a value |
| `ovulationTest` | level or C | ≤ 1/day | negative, lh-surge, estrogen-surge, indeterminate | negative |
| `progesteroneTest`, `pregnancyTest` | level or C | ≤ 1/day | negative, positive, indeterminate | negative |
| `sex` | level or C | ≤ 1/day | none, protected, unprotected, unspecified | `none` |
| `mood` | level or C | ≤ 1/day | 7-point valence (HealthKit State of Mind) | – |
| `energy` | level or C | ≤ 1/day | exhausted, low, high, energized (Clue) | – |
| `sleep` | integer minutes 0–1440, attributed to the wake day | ≤ 1/day | – | `0` is a value |
| `pill` | taken / missed | ≤ 1/day | – | `missed` |
| `medications` | `{code: C, status: taken \| not-taken}` | 0–64/day, ≤ 1 per code | 7 SNOMED products | `not-taken` |
| `intervals` | `{kind}` or `{code: C, value: C}`, with inclusive start/end in the window | ≤ 256/year | 15 kinds (13 contraception states, pregnant, lactating) | contraception `none` |
| `procedures` | `{kind}` or `{code: C}`, with a day | ≤ 512/year | IUD and implant insertion/removal, emergency contraception | – |
| `custom` | `{code: C, shape, …, values}`, see §5 | ≤ 32 series | – | boolean `false` |
| `labels` | `{C: display}` for concepts in non-well-known systems | ≤ 512 | – | – |

Built-in symptoms, in canonical order:

- **0–13, the guide's starter set:** menstrual cramp, backache, headache, migraine, stomach ache, nausea, breast tenderness, ovulation pain, fatigue, abdominal bloating, depressed mood, irritable, stress, dyspareunia.
- **14–34, extensions:** acne, pelvic pain, low back pain, breast pain, mood swings, anxiety, diarrhea, constipation, dizziness, food craving, passing clots, hot flash (proposed code), night sweats, insomnia, vaginal dryness, palpitations, urinary incontinence, memory lapses, hair loss, increased libido, reduced libido.

Built-in medications: ibuprofen, naproxen, acetaminophen, mefenamic acid, tranexamic acid, iron, folic acid. These are SNOMED CT "…-containing product" concepts. Any other medication is an escape: RxNorm, SNOMED CT products, or another system.

Other limits:

- at most 20,000 facts, which bounds the work of any encoder or decoder and is far above real use (the heaviest sample has under 3,000);
- a card of at most 4,096 bytes, more than any QR code holds, which is the encoder's check.

There is no limit on the size of the Bundle. Tools warn when a card would be unusually costly to decode or its Bundle unusually large.

## 2. Design decisions

| decision | why |
|---|---|
| `days` 1..**400** | 13 calendar months starting on any day span at most 397 days; a day offset fits in 9 bits. |
| bleeding: 7 values + `null` | Exactly the guide's legal one-day combinations (MAPPING.md §1). HealthKit `unspecified` → `bleeding`; `intermenstrualBleeding` → `spotting`. |
| symptoms and medications are sets of **concepts from any system**; the built-in tables only fix short codes and order | One representation for every source: tables are shortcuts, not limits. |
| BBT in integer **hundredths** of Cel or [degF]; the grid is implied by the values | Real thermometers read to 0.01 in both units (§6). A resolution field would not survive the Bundle round trip (JSON loses trailing zeros); a codec detects the grid. |
| one optional BBT `time` + `offset`, both or neither | FHIR `dateTime` with a time needs a zone. Use it only when every reading had that time; a DST change means two offsets, so the time must then be null. |
| mood: 7-point valence; energy: 4-point; **sleep in any whole minute** | HealthKit and Clue scales. A coarser grid is the exporting app's choice and simply compresses better (`coarsen`, §9). |
| fertility signs: mucus, LH (4 values), PdG and pregnancy tests | HealthKit's value sets exactly. Other values (Flo "ClumpyWhite", Clue "atypical") are escapes. |
| a per-day **`pill` log** (taken / missed) and an **`emergency-contraception` procedure** | The pill's identity is carried by the contraception interval covering the day: a viewer reads a `pill` fact together with the 8659-5 interval that contains its day. A pill log with no covering interval is allowed and means "a contraceptive pill, kind not recorded". |
| an optional, deliberately small **`patient`** (name, birth date); a Patient is **always** `resource:0` and every fact references it | Facts are linked to a patient. R4 bodytemp, MedicationStatement and Procedure need a subject. Without identity the Patient is `{"resourceType":"Patient","id":"0"}`, the least assertive valid Patient (MAPPING.md §1). |
| medications are MedicationStatements, procedures are Procedures | The FHIR resources made for them, as in the guide's own example. |
| **custom series, custom intervals and procedures, labels, escapes in every coded slot** | Nothing short of a new kind of structure is unrepresentable (§5, EXPRESSIVENESS.md). |
| **tracking window** carried explicitly | Trailing unrecorded days would otherwise be lost, and the window tells a viewer where "not recorded" applies. |

## 3. Model JSON: what `validate` accepts

`validate(model)` returns a list of problems for **any** input whatsoever. It never throws, and a fuzz test (3,000 random and mutated models) checks this. `validateJson(text)` additionally checks how numbers are spelled.

- **Fields.** The model object, `patient`, `bbt`, medication entries, intervals, procedures and custom series may carry only their documented fields:

  | object | allowed fields |
  |---|---|
  | model | `patient`, `start`, `days`, `bleeding`, `pain`, `symptoms`, `bbt`, `mucus`, `ovulationTest`, `progesteroneTest`, `pregnancyTest`, `sex`, `mood`, `energy`, `sleep`, `pill`, `medications`, `intervals`, `procedures`, `custom`, `labels` |
  | `patient` | `family`, `given`, `birthDate` |
  | `bbt` | `unit`, `time`, `offset`, `values` |
  | medication entry | `code`, `status` |
  | interval | `kind`, `start`, `end` **or** `code`, `value`, `start`, `end` (never both forms) |
  | procedure | `kind`, `day` **or** `code`, `day` |
  | custom series | `code`, `shape`, `values`, plus `unit` and `scale` for quantity only |

  Any other field is an error, so nothing is dropped silently. Every field except `start` and `days` may be absent; an absent series means nothing recorded.
- **Numbers.**
  - Every number in the model is an integer within its field's range, and every range lies inside ±2⁵³.
  - In JSON text a number must be spelled `-?(0|[1-9][0-9]*)`, and `-0` is not allowed. `2.0`, `1e3`, `1e-400`, `0.5` and `-0` are all rejected.
  - `validateJson` enforces the spelling on the text.
  - `validate` sees only the parsed value. It rejects non-integers, unsafe integers, `-0`, NaN and ±Infinity, but cannot see the spelling of a value that parses to an integer (`2.0` → 2, `1e-400` → 0).
  - Encoders that read JSON text should apply the spelling rule, as the Rust encoder does.
- **Non-canonical spellings are accepted and normalized, uniformly.** `validate` accepts them and `normalize` canonicalizes them. An encoder must produce exactly `normalize(model)`. The accepted non-canonical forms are:
  - `http://snomed.info/sct|<id>` for a valid SNOMED CT id, in every concept slot, normalized to the bare id;
  - a concept equal to a built-in level, interval pair or procedure, normalized to its name or kind;
  - any order of sets, intervals, procedures, custom series and label keys;
  - series shorter than `days` (missing days are not recorded), and `null` for an empty per-day set;
  - a quantity series at a larger scale than needed, normalized to the smallest exact scale;
  - an empty `patient` (normalized to `null`), unused labels (dropped, with a warning), and custom series with no values (dropped).
  - Everything else must already be canonical. In particular, `-0` is an error, not normalized.
- **Dates** are proleptic-Gregorian `YYYY-MM-DD`, checked arithmetically for every year 0000–9999. For example, `0099-01-01` is a valid date and is reported as outside the window range.

## 4. Concepts and labels

- **Key.**
  - SNOMED CT is a bare id: 6–18 digits, Verhoeff check digit, concept partition. `"http://snomed.info/sct|…"` is normalized to the bare id.
  - Every other system is `"<system>|<code>"`:
    - the system is an absolute URI of printable ASCII without spaces or `|`, at most 255 characters;
    - the code follows FHIR `code` syntax, 1–128 characters, any Unicode except control characters and unpaired surrogates.
- **Well-known systems.** These get small indices in a codec: SNOMED CT, LOINC, RxNorm, UCUM, cycle, cycle-year (the proposed concepts), ATC, ICD-10-CM, NDC. Any other system is spelled out once per card.
- **Canonical spelling.** A concept equal to a built-in level, interval pair or procedure is written as that built-in. For example, `https://joshuamandel.com/shc2-poc/CodeSystem/cycle-year|valence-neutral` becomes `"neutral"`.
- **Order.** Built-in table index first, then SNOMED CT numerically, then code-point order.
- **Labels.** At most 200 characters, at most 512 per card. Labels are allowed only on concepts in code systems *outside* the well-known terminologies, so never on built-ins, SNOMED CT, LOINC or RxNorm. Receivers look those displays up, and a label that differs from the official display fails validation. Unused labels are dropped by `normalize`, with a warning. App code systems should not be under example.org: the HL7 validator rejects "example URLs" (MAPPING.md §6).

## 5. Custom series

| shape | model values | FHIR value[x] | limits |
|---|---|---|---|
| `boolean` | `true` / `false` / `null` per day | `valueBoolean` | – |
| `coded` | a set of concepts per day | `valueCodeableConcept`, one fact per concept | 0–64 per day |
| `quantity` | integer per day; `unit` (UCUM), `scale` | `valueQuantity` {value = v × 10^−scale, unit = code = `unit`} | \|v\| ≤ 2,147,483,647; scale 0–6 (canonical: smallest exact); unit ≤ 64 chars |

- A custom series' `code` is any concept except a built-in series code and except the LOINC codes the HL7 validator binds to R4 vital-signs profiles (about 90 codes).
- At most 32 series, one per code. Each fact has the Period Tracking Fact base shape.
- An *event* is a boolean series with only `true`, or a coded series, or a custom procedure.
- **Ordinal scales.** Levels are coded concepts. Their *order* is not carried, because FHIR has no element for it without a CodeSystem or an extension, so labels should state the rank ("3 of 5").
- **Built-ins are cheaper spellings of the same thing.** Pain and sleep are quantity series. Symptoms, mucus, the tests, sex, mood and energy are coded series. The pill log is a boolean series. Their facts are identical to the equivalent custom series apart from `Observation.code` (tested).
- **Special built-ins.** Bleeding/flow (the guide's paired facts), BBT (category, time), the window, built-in intervals, and medications and procedures (MedicationStatement and Procedure resources, open to any concept).

## 6. Evidence for the built-ins

- **Apple HealthKit** (developer.apple.com/documentation/healthkit, fetched 2026-12-03):
  - `menstrualFlow`: unspecified / none / light / medium / heavy;
  - `intermenstrualBleeding`;
  - `cervicalMucusQuality`: dry / sticky / creamy / watery / eggWhite;
  - `ovulationTestResult`: negative / LH surge / estrogen surge / indeterminate;
  - `pregnancyTestResult`, `progesteroneTestResult`;
  - `sexualActivity` with `ProtectionUsed`;
  - `contraceptive`, `pregnancy`, `lactation`, `basalBodyTemperature`;
  - 40 symptom types;
  - `HKStateOfMind`, 7-value valence.
- **Clue.** Li et al. 2020 (npj Digit Med, Table 3); the `measurements.json` export format comes from open-source converters (EXPRESSIVENESS.md §2.2).
- **Flo.** PMC7927251, PMC10956037, and a real export (EXPRESSIVENESS.md §2.3).
- **Natural Cycles.** Help centre; `Daily Entries.csv` (EXPRESSIVENESS.md §2.4).
- **drip.** `src/db/schemas/4.js`.
- **Fitbit and Samsung exports** (EXPRESSIVENESS.md §2.5).

Clinical relevance:

- bleeding, flow, clots and pain give the FIGO AUB System 1 parameters;
- BBT, LH, PdG and mucus confirm ovulation and luteal length;
- pregnancy and lactation explain amenorrhea;
- contraception and procedures explain bleeding patterns;
- analgesics, tranexamic acid and iron show treatment burden;
- vasomotor and sleep symptoms matter for perimenopause;
- mood matters for PMS/PMDD.

The wellbeing resolutions are:

- **Mood:** HealthKit's 7-point valence. Tag-style moods (Clue, Flo, drip) are custom coded sets.
- **Energy:** Clue's four levels.
- **Sleep:** minutes. Wearable total-sleep 95% limits of agreement against polysomnography span about ±60–130 min (Schyvens et al. 2025, SLEEP Advances 6(2):zpaf021), so coarsening to 15–30 minutes loses nothing real.

## 7. Excluded on principle

These are excluded on principle, not for lack of a slot; the full list with handling advice is EXPRESSIVENESS.md §3:

- free text;
- more than one value per day, and timing other than one BBT time;
- sub-daily streams;
- predictions and derived flags;
- per-fact attributes (an "excluded" BBT, a device per reading);
- values outside a built-in code's definition (pain beyond 0–10, flow beyond the guide's five levels) — use a custom series with its own code instead;
- the order of ordinal levels;
- vital-sign LOINC codes in custom series;
- identifiers, address, contact, gender and source app (only name and birth date are carried).

Things that only lack a built-in slot are expressible as a custom series or escape: for example symptom severity, multi-select emotions, other energy and mood scales, cervix position, a second temperature series, sleep stages, menopausal state, libido scales, app tags and RxNorm medications.

## 8. Samples

`generate({persona, seed?, start?, days?})` is deterministic: mulberry32, no clock. `SAMPLES` holds the nine personas, and `golden.json` pins them.

### 8.1 Physiology engine and sources

- **Cycles.** Each cycle is follicular + luteal. The luteal phase is about 13 ± 1.2 d and the follicular phase carries the variability. Sources: Bull et al. 2019 (612,613 cycles: 29.3 ± 5.2 d; follicular 16.9 ± 5.3; luteal 12.4 ± 2.4; per-user SD 2.6 d; bleed 4.0 ± 1.5 d) and Fehring 2006.
- **LH.** Positive the day before ovulation, with estrogen-rise results 2–4 days earlier (Su et al. 2017; Ecochard 2001).
- **BBT.** A rise of 0.32–0.38 °C over days +1..+3, with noise SD 0.06–0.09 °C, 4% disturbed mornings, a premenstrual drop, and a persistent rise in pregnancy. Sources: Barron & Fehring via Fukaya 2017; Natural Cycles 0.2–0.45 °C; Prior 2024. Measured on the power tracker, the rise is 0.34–0.46 °C.
- **Mucus.** Progresses to egg-white on ovulation −1/0 (Billings/WHO 1978; Fehring).
- **Symptoms.** Phase-linked, with a shared "bad day" factor (Apple Women's Health Study; Pierson et al. 2021).
- **Adherence.** Skipped days, paused and abandoned categories, categories started mid-year, and an unlogged period that produces the spurious 60-day cycle Li et al. 2020 had to exclude.

### 8.2 Personas (all synthetic)

| sample | window | story |
|---|---|---|
| (a) `power-tracker` | 2025-12-01, 365 d | Fertility awareness, then trying to conceive; conceives in month 11. BBT 0.01 °C, LH with estrogen results, mucus, PdG, pregnancy tests, wearable sleep, mood, energy, ibuprofen, folic acid, one SNOMED escape symptom. |
| (b) `copper-iud` | 2025-12-08, 365 d | The guide's case extended to a year. IUD inserted 2026-03-18 (procedure + interval, condoms before). Heavier, longer, more painful periods that improve. Intermenstrual spotting that does not fade (Hubacher 2009). BBT for three cycles at 06:45 −05:00. |
| (c) `pcos` | 2025-10-15, **400 d** | Cycles of 34–88 d, mostly anovulatory. Monophasic BBT in °F. LH strips positive without ovulation. Negative pregnancy tests. Hirsutism and metformin as escapes. One condom failure followed by emergency contraception. |
| (d) `minimal` | 2026-01-01, 365 d | Layer 0 only, with gaps; one period unlogged. |
| (e) `perimenopause` | 2025-11-20, 365 d | STRAW+10 late transition (cycles 20–66 d). Hot flashes and night sweats rising (SWAN). Insomnia, clots, tranexamic acid, iron. |
| (f) `combined-pill` | 2026-01-05, 364 d | Combined pill all year. `pill` log with 4 missed pills and breakthrough spotting. Withdrawal bleeds starting on pill-free day 3–5. |
| (g) `near-empty` | 2026-01-01, 365 d | Breastfeeding, lactational amenorrhea, one 3-day bleed logged. |
| (h) `own-vocabulary` | 2026-02-01, 365 d | **Outside the built-ins throughout:** 5-level energy and an 8-option emotion multi-select (custom coded, app codes with labels); per-symptom severity for cramps and headache (custom coded, SNOMED Mild / Moderate / Severe); cervix position; wrist-temperature deviation (custom quantity, Cel, scale 2); RxNorm ibuprofen 400 mg and naproxen sodium 220 mg; SNOMED and app-local symptoms ("Brain fog"); a sex escape value ("Solo sex"); a diaphragm (custom contraception interval); minute-precision sleep. |
| (i) `wellness-diary` | 2026-01-10, 365 d | **The same card used mostly for something else:** a migraine and wellness diary with migraine yes/no every day (custom boolean, SNOMED 37796009 as code), trigger multi-select, caffeine (mg), steps (LOINC 41950-7), resting heart rate (app code, because LOINC 40443-4 triggers the R4 heart-rate profile), the built-in pain score on attack days, sleep, RxNorm sumatriptan with daily magnesium and riboflavin (explicit missed doses), and only 31 Layer 0 bleeding facts. |

## 9. Measurements

From `bun report.ts`. The QR version is what one codec-reference byte plus the estimated payload needs with the dense-qr digit transport (`src/transport.ts` `toQr`); "–" means it does not fit version 40.

| sample | entries | JSON B | deflate-raw B | entropy estimate B | of which declarations B | of which identity B | QR L / M |
|---|---:|---:|---:|---:|---:|---:|---|
| power-tracker | 2,840 | 1,053,886 | 31,122 | 1,231 | 6 | 0 | 25 / 29 |
| copper-iud (named: Sam Rivera, 1994-02-09) | 695 | 247,658 | 7,365 | 340 | 1 | 14 | 12 / 14 |
| pcos | 492 | 161,701 | 5,517 | 276 | 10 | 0 | 11 / 13 |
| minimal | 62 | 18,782 | 784 | 34 | 1 | 0 | 3 / 4 |
| perimenopause | 1,434 | 486,667 | 14,445 | 676 | 6 | 0 | 18 / 21 |
| combined-pill | 631 | 212,405 | 6,459 | 242 | 1 | 0 | 10 / 12 |
| near-empty | 10 | 3,236 | 500 | 19 | 1 | 0 | 2 / 3 |
| own-vocabulary (named: Jordan Lee Testperson, 1988-11) | 2,226 | 850,088 | 26,556 | 2,010 | 659 | 25 | 33 / 38 |
| wellness-diary | 2,417 | 762,572 | 27,502 | 2,497 | 366 | 0 | 37 / – |
| power-tracker coarsened: sleep 30 min, mood 5-pt, BBT 0.05 | | | | 1,077 | 6 | 0 | 24 / 27 |
| power-tracker coarsened: sleep 60 min, mood 3-pt, BBT 0.1 | | | | 984 | 6 | 0 | 23 / 26 |
| power-tracker coarsened: sleep 60 min, mood 3-pt, BBT unchanged | | | | 1,126 | 6 | 0 | 24 / 28 |

Identity is estimated as a presence bit, the names as length-prefixed UTF-8, and the birth date as 18 bits (day since 1900 plus precision). An identity-free card spends 1 bit on it.

`coarsen` maps mood 7→5 points as {1, 2, 2, 4, 6, 6, 7} and 7→3 points as {2, 2, 2, 4, 6, 6, 6}. Sleep and BBT are rounded to the nearest step, ties up. Energy is unchanged.

### 9.1 The entropy estimate

This is an estimate, not a bound. Each category is coded on its own, day by day, with an adaptive Krichevsky–Trofimov (add-½) estimator, using the cheaper of order 0 and order 1 (context = the previous day's value). That is what an adaptive arithmetic coder achieves, learning cost included.

- **Numeric series** (BBT, sleep, custom quantities) are coded on their gcd grid, as the cheaper of direct values and day-to-day deltas.
- **Declarations** cover each escape concept once (SNOMED and digit codes as numbers; each unknown system URI once; text codes as UTF-8), labels, and custom-series headers.
- **Not exploited:** the cycle structure across categories. A cycle-aware codec should land below these numbers.

Per-category bytes are in `bun report.ts`. For the power tracker:

| category | bytes |
|---|---:|
| BBT | 276 |
| symptoms | 205 |
| sleep | 183 |
| mood | 110 |
| energy | 93 |
| mucus | 82 |
| pain | 64 |
| bleeding | 62 |
| sex | 46 |
| ovulation test | 40 |
| medications | 32 |
| everything else | < 30 |

**What this means.**

- Guide-core years need 20–330 B (QR versions 2–14).
- The power tracker needs about 1.2 KB (version 25-L). Half of that is irreducible daily numbers: BBT noise at 0.01 resolution, sleep, mood and energy. Coarsening saves at most about 20%.
- Leaving the built-ins costs a fixed declaration overhead (EXPRESSIVENESS.md §4): 659 B for (h), mostly labels and app codes. Rich daily wearable numbers are the other large cost: (i)'s steps and resting heart rate.
- Neither (h) nor (i) fits a small QR. Both are representable and round-trip losslessly.

## 10. Notes for the codec author

- **Encode exactly `normalize(m)`.** Decoding must give `stringify(toBundle(m))` byte for byte; `golden.json` pins every sample.
- **Indices of the tables and enumerations in `vocab.ts` are the codes.** The lists are append-only once shipped. The tables are `BLEEDING`, `MUCUS`, `OVULATION_TEST`, `TEST_RESULT`, `SEX`, `MOOD`, `ENERGY`, `PILL_LOG`, `MED_STATUS`, `INTERVAL_KIND`, `PROCEDURE`, `BUILTIN_SYMPTOMS`, `BUILTIN_MEDICATIONS` and `WELL_KNOWN_SYSTEMS`.
- **Ranges:**
  - `patient`: family 1–64 chars, given ≤ 3 × 1–64 chars, birthDate YYYY / YYYY-MM / YYYY-MM-DD from 1900 to the window start;
  - `days` 1..400; start 2000-01-01..2099-12-31;
  - pain 0–10; sleep 0–1440;
  - BBT hundredths: Cel 3400–4200, [degF] 9300–10760;
  - quantities |v| ≤ 2³¹−1 with scale 0–6;
  - concepts and labels per §4; custom series ≤ 32; sets ≤ 64 per day; intervals ≤ 256; procedures ≤ 512; facts ≤ 20,000.
- **Canonical order:** MAPPING.md §3. Note the code-point order for non-SNOMED keys and the 100 × series index sub-rank for custom facts.
- **Serialization:** MAPPING.md §2.
  - The six guide displays are mandatory.
  - Labels become `display` on every coding of the concept.
  - Every fact carries `subject: {"reference":"resource:0"}`.
  - The Patient is `{"resourceType":"Patient","id":"0"}` without identity; otherwise it has `name` and/or `birthDate` and no id.
  - Numbers are printed from integers, with no trailing zeros.
  - Strings get JSON escaping of `"` and `\`, and are otherwise raw UTF-8.
- **Decimals:** a custom quantity prints v / 10^scale in shortest form. With |v| < 2³¹ and scale ≤ 6 this equals the plain decimal literal.
- **Validation messages:** `validate()` reports the field path and, for per-day data, the day and date (`"... (day 57, 2026-03-03)"`). Encoders should surface them. The accepted set (§3) is the contract an encoder must match exactly.
