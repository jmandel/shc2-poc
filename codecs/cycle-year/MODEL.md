# cycle-year: the domain model

The goal is a whole year of rich menstrual-cycle tracking in one small QR code. This directory defines what such a card can say (`model.ts`, `vocab.ts`) and the FHIR Bundle it stands for (`to-bundle.ts`, `MAPPING.md`). It also provides fourteen synthetic years (`sample.ts`), their sizes with an entropy target (`report.ts`), an audit of what real apps store against what the card can carry (`EXPRESSIVENESS.md`), and the tests (`bun test`). A codec (Rust → WebAssembly) and a viewer build on this contract.

**Design rule.** Built-in series, tables and scales are shortcuts that make expected content cheap. They never limit what can be said:

- every coded value accepts any concept from any code system as an escape;
- concepts outside the built-ins may carry a label;
- anything without a built-in slot goes into one of three custom-series shapes, or a custom interval or procedure.

What remains unrepresentable is listed, with the reason, in EXPRESSIVENESS.md §3.

## Files

| file | what |
|---|---|
| `vocab.ts` | code systems, the concept-key syntax and its limits, all built-in tables and codes |
| `model.d.ts` | **the normative definition of the model**: TypeScript types only, every field documented, the built-in tables as documented literal unions |
| `model.ts` | `validate`, `validateJson`, `normalize` and the limits (with vocab.ts, the source of truth for what is accepted); its types come from `model.d.ts` |
| `model.schema.json` | JSON Schema 2020-12 derived from `model.d.ts` and the constants (written by `make-schema.ts`, with the generated sections of this file) |
| `examples/` | every persona's normalized model (`<persona>.model.json`, generated) and the hand-written `minimal-teaching.model.json` with its line-by-line explanation |
| `make-schema.ts` | derives `model.schema.json`, `examples/<persona>.model.json` and the generated sections of this file from `model.d.ts` and the constants (`bun make-schema.ts --write`) |
| `json-schema-lite.ts` | test support: a validator for the JSON Schema keywords the schema uses |
| `to-bundle.ts` | `toBundle`, `stringify` (canonical bytes), `fromBundle` |
| `MAPPING.md` | FHIR representation, entry order, canonical form, code evidence, validation status |
| `EXPRESSIVENESS.md` | field-by-field audit of HealthKit, Clue, Flo, Natural Cycles, Fitbit, Samsung and drip; the "not representable" list |
| `CodeSystem-cycle-year.json` | the proposed concepts, `https://joshuamandel.com/shc2-poc/CodeSystem/cycle-year` (`CYCLE_YEAR_CS` in vocab.ts), with definitions (written by `make-codesystem.ts`) |
| `codes-verified.json` | tx.fhir.org `$lookup` evidence for every standard code (`bun verify-codes.ts`) |
| `sample.ts` | `generate(options)`, `SAMPLES` (14 personas); re-exports `coarsen` |
| `coarsen.ts` | `coarsen(model, options)`: a coarser grid for sleep, mood, BBT, skin temperature and volume |
| `import-ics.ts` | `importIcs(text, options)`: bleeding days from an iCalendar export (tested in `import-ics.test.ts`, fixtures in `fixtures/ics/`) |
| `calendar-sample.ts` | the synthetic year-long calendar persona (j) is imported from (also `fixtures/ics/calendar-year.ics`) |
| `report.ts` | measurement tables (`bun report.ts`) |
| `golden.json` | SHA-256 of every sample's model and canonical Bundle (`bun golden.ts --write`) |
| `r4-structure.ts`, `hl7-validate/` | offline R4 structural checker; HL7 validator runner |
| `cycle-year.test.ts`, `model-schema.test.ts`, `import-ics.test.ts` | the model, schema and importer tests |

## 1. Writing an exporter: the smallest valid model

The model is one JSON object. The smallest valid model is a window and nothing in it:

```json
{"start": "2026-01-05", "days": 90}
```

It is valid but says nothing. The smallest *useful* model adds one per-day series. [`examples/minimal-teaching.model.json`](examples/minimal-teaching.model.json) is three months of bleeding days and nothing else, explained line by line in [`examples/minimal-teaching.model.md`](examples/minimal-teaching.model.md). Every persona in §12 is published as a full example in `examples/<persona>.model.json`.

To write an exporter:

1. Pick the window: `start` is the first day, `days` its length (at most 400). Day *i* is `start` + *i*.
2. For each thing the app logged, find its field in §2. Write per-day values at their day index, `null` where nothing was logged. A day with several entries, or entries with times of day, is written as entries (§8).
3. Write only what the person logged. Leave out what they did not; never fill in a negative (§3).
4. For a value without a built-in name, write a concept (§4). For a whole kind of data without a field, add a custom series (§5).
5. Check the result with `validateJson` (or the codec's encoder, which refuses exactly what it rejects). The JSON Schema catches shape errors in any language; the rules in §6 need `validate`.

## 2. Field reference

Generated from `model.schema.json`, which is derived from `model.d.ts`; the types file has the same text as TSDoc. "Required" means the field must be present; every other field may be absent or `null`. A per-day array has one entry per day from day 0; a type such as `array (≤ 400) of Bleeding | null` means the entries are `Bleeding` values or `null`.

<!-- generated:reference (bun make-schema.ts --write) -->

### Shared shapes

| name | type | meaning |
|---|---|---|
| `ConceptKey` | string (SNOMED CT id or system\|code) | A coding from any code system. A SNOMED CT concept is its bare id ("25064002", 6-18 digits with a valid Verhoeff check digit). Any other system is "<system>\|<code>": the system an absolute URI of printable ASCII without spaces or "\|" (at most 255 characters), the code 1-128 characters with no control characters and no leading, trailing or repeated spaces. "http://snomed.info/sct\|<id>" is accepted and means the bare id. |
| `DayIndex` | integer 0..399 | A day offset inside the window: 0 is `start`, and the value must be less than `days`. |
| `HistoryDate` | string (pattern) | A FHIR date of year, month or day precision: YYYY, YYYY-MM or YYYY-MM-DD, from 1900. Used for history before the window (birth date, condition onset, earlier surgery). |

### The model object

One card: a tracking window and everything logged in it.

| field | required | type | meaning |
|---|---|---|---|
| `patient` |  | [PatientInfo](#patientinfo), or null | Who the card is about, kept deliberately small. Not recorded: null or absent; the card then carries no identity at all. |
| `source` |  | [Source](#source), or null | The source app: its name and version. Not recorded: null or absent. |
| `reduced` |  | boolean, or null | The sender deliberately left out data to fit a size: a series, time of day, or label that is absent may have been tracked; recorded values are never altered. It says nothing about what was left out. Not reduced: false, null or absent (canonical: false). Written as the Bundle tag SUBSETTED. |
| `start` | yes | string (pattern) | First day of the tracking window, a calendar date YYYY-MM-DD from 2000-01-01 to 2099-12-31. Required. Day 0 is this date. |
| `days` | yes | integer 1..400 | Length of the tracking window in days. Required. Every per-day array has at most this many entries, and days with nothing logged inside the window are "not recorded", never "nothing happened". |
| `conditions` |  | array of [ConditionEntry](#conditionentry), or null | Conditions the person reports having (background context such as PCOS or fibroids). Not recorded: [] or absent. Explicit negative: status "resolved". A condition stated more than once (even differently) is carried as stated. |
| `coverage` |  | array of [Coverage](#coverage), or null | The person's statements about how completely they logged a series over a range of days. No statement means nothing is known about completeness (it does not mean complete). Statements for the same series may not overlap. |
| `bleeding` |  | array (≤ 400) of ([Bleeding](#bleeding) \| array of object, or null), or null | Menstrual bleeding per day. Not recorded: null. Explicit negative: "no-bleeding" (or "flow-none"). |
| `volume` |  | array (≤ 400) of (integer 0..500 \| array of object, or null), or null | Collected menstrual fluid per day, whole mL (a smart or graduated cup). Fluid, not blood: the blood fraction varies widely between people, so a fluid volume does not establish a blood loss. Independent of `bleeding`: neither implies the other. Not recorded: null. Explicit negative: 0. |
| `pain` |  | array (≤ 400) of (integer 0..10 \| array of object, or null), or null | Pain on a 0-10 numeric rating scale per day (LOINC 72514-3). Not recorded: null. Explicit negative: 0 ("no pain"). Another scale goes in a custom series. |
| `symptoms` |  | array (≤ 400) of (array of ([BuiltinSymptom](#builtinsymptom) \| [concept](#4-concepts-and-escapes)) \| array of object, or null), or null | The symptoms present on each day, as a set of concepts (presence only; for severity use a custom coded series). Built-ins: `BuiltinSymptom`; any other concept is an escape. Not recorded: [] or null. There is no explicit "symptom absent". |
| `bbt` |  | [Bbt](#bbt), or null | Basal body temperature (waking readings). Not recorded: null or absent. |
| `skinTemp` |  | [SkinTemp](#skintemp), or null | Nightly skin or wrist temperature from a wearable (one device per card). Never pooled with BBT. Not recorded: null or absent. |
| `mucus` |  | array (≤ 400) of ([Mucus](#mucus) \| [concept](#4-concepts-and-escapes) \| array of object, or null), or null | Cervical mucus per day. Not recorded: null. "dry" is a value. |
| `ovulationTest` |  | array (≤ 400) of ([OvulationTest](#ovulationtest) \| [concept](#4-concepts-and-escapes) \| array of object, or null), or null | LH (ovulation) test result per day. Not recorded: null. Explicit negative: "negative". |
| `progesteroneTest` |  | array (≤ 400) of ([TestResult](#testresult) \| [concept](#4-concepts-and-escapes) \| array of object, or null), or null | Progesterone (PdG) urine test result per day. Not recorded: null. Explicit negative: "negative". |
| `pregnancyTest` |  | array (≤ 400) of ([TestResult](#testresult) \| [concept](#4-concepts-and-escapes) \| array of object, or null), or null | Pregnancy test result per day. Not recorded: null. Explicit negative: "negative". |
| `sex` |  | array (≤ 400) of ([Sex](#sex) \| [concept](#4-concepts-and-escapes) \| array of object, or null), or null | Sexual intercourse per day. Not recorded: null. Explicit negative: "none". |
| `mood` |  | array (≤ 400) of ([Mood](#mood) \| [concept](#4-concepts-and-escapes) \| array of object, or null), or null | Mood per day on a 7-point valence scale. Not recorded: null. Other mood scales or multi-select moods go in a custom series. |
| `energy` |  | array (≤ 400) of ([Energy](#energy) \| [concept](#4-concepts-and-escapes) \| array of object, or null), or null | Energy per day on a 4-point scale. Not recorded: null. |
| `sleep` |  | array (≤ 400) of (integer 0..1440 \| array of object, or null), or null | Minutes of sleep ending on this day (attributed to the wake day). Not recorded: null. 0 is a value (no sleep). |
| `pill` |  | array (≤ 400) of ([PillLog](#pilllog) \| array of object, or null), or null | Contraceptive pill log per day. Which pill is named by the contraception interval covering the day. Not recorded: null. Explicit negative: "missed". |
| `medications` |  | array (≤ 400) of (array of [MedEntry](#medentry) \| array of object, or null), or null | Medications per day (a dose taken twice is two entries with their times). Built-ins: `BuiltinMedication`; any other product (RxNorm, SNOMED CT, ...) is an escape. Not recorded: [] or null. Explicit negative: status "not-taken" (a missed dose). |
| `intervals` |  | array (≤ 256) of ([BuiltinInterval](#builtininterval) \| [CodedInterval](#codedinterval)), or null | States that last over a range of days: contraception, pregnancy, breastfeeding, or any other coded state. Not recorded: [] or absent. Explicit negative for contraception: kind "none". Intervals of one state that overlap or touch are one interval: normalize merges them. |
| `procedures` |  | array (≤ 512) of ([BuiltinProcedure](#builtinprocedure) \| [CodedProcedure](#codedprocedure)), or null | Procedures: inside the window (a full date) and surgical history before it (a year, month or full date). Not recorded: [] or absent. A procedure listed twice is two procedures. |
| `answers` |  | array of [Answer](#answer), or null | Screening questions the person answered, each on the day they answered it. What they said, never a value computed from the log. Not recorded: [] or absent. A question answered more than once (even differently, at one time) is carried as answered. |
| `custom` |  | array (≤ 32) of ([CustomBooleanSeries](#custombooleanseries) \| [CustomCodedSeries](#customcodedseries) \| [CustomQuantitySeries](#customquantityseries) \| [CustomComponentsSeries](#customcomponentsseries)), or null | Per-day series without a built-in slot, each with its own Observation code and one of three value shapes, or a reading of several components (blood pressure). Not recorded: [] or absent. One series per code. |
| `labels` |  | object {concept: string (1–200 chars)}, ≤ 512 keys, or null | Display text for concepts in code systems outside the well-known terminologies (app-specific codes). Keys are concept keys used somewhere on the card; built-ins, SNOMED CT, LOINC, RxNorm and the other well-known systems never take a label (receivers look their displays up). Not recorded: {} or absent. |

### Answer

A screening question answered on a day.

| field | required | type | meaning |
|---|---|---|---|
| `question` | yes | [Question](#question) | Which question. |
| `day` | yes | DayIndex | The day the person answered. |
| `value` | yes | string \| integer | The answer: for a coded question its answer name (or any concept as an escape), for a numeric question an integer in the question's range. See `Question`. |
| `time` |  | TimeOfDay, or null | The time of day of the answer. Not recorded: null or absent. |

Exactly one of: usual-cycle-length → [UsualCycleLength](#usualcyclelength) \| [concept](#4-concepts-and-escapes); periods-per-year → integer 0..100; missed-periods-3-months → integer 0..3; period-in-last-year → [YesNo](#yesno) \| [concept](#4-concepts-and-escapes); periods-stopped → [PeriodsStopped](#periodsstopped) \| [concept](#4-concepts-and-escapes); age-periods-stopped → integer 0..100; age-at-menarche → integer 0..100.

### Bbt

Basal body temperature readings (0.01 °C / 0.01 °F, distinct from LOINC 8310-5 general body temperature).

| field | required | type | meaning |
|---|---|---|---|
| `unit` | yes | [TemperatureUnit](#temperatureunit) | Unit of every reading. |
| `values` |  | array (≤ 400) of (integer \| array of [TempEntry](#tempentry) (restricted), or null), or null | Per day, hundredths of a degree in `unit` (3652 = 36.52 °C). Cel 3400-4200, [degF] 9300-10760. Not recorded: null. |

Exactly one of: readings in Cel (3400..4200); readings in [degF] (9300..10760).

### BuiltinInterval

A built-in state over a range of days.

| field | required | type | meaning |
|---|---|---|---|
| `kind` | yes | [IntervalKind](#intervalkind) | Which state. |
| `start` | yes | DayIndex | First day. |
| `end` | yes | DayIndex | Last day (inclusive), not before `start`. |

### BuiltinProcedure

A built-in procedure.

| field | required | type | meaning |
|---|---|---|---|
| `kind` | yes | [ProcedureKind](#procedurekind) | Which procedure. |
| `date` | yes | HistoryDate | When: inside the window a full date YYYY-MM-DD; before the window YYYY, YYYY-MM or YYYY-MM-DD (surgical history). Never after the window. |
| `time` |  | TimeOfDay, or null | The time of day, only for a procedure dated inside the window. Not recorded: null or absent. |

### CodedInterval

Any other state: an observation code and a coded value, over a range of days.

| field | required | type | meaning |
|---|---|---|---|
| `code` | yes | [concept](#4-concepts-and-escapes) (restricted) | What is observed (an Observation code), e.g. LOINC 8659-5 "Birth control method". Not a built-in per-day series code and not an R4 vital-sign code. |
| `value` | yes | [concept](#4-concepts-and-escapes) | The state, e.g. "http://loinc.org\|LA27913-5" (diaphragm or cervical cap). |
| `start` | yes | DayIndex | First day. |
| `end` | yes | DayIndex | Last day (inclusive), not before `start`. |

### CodedProcedure

Any other procedure.

| field | required | type | meaning |
|---|---|---|---|
| `code` | yes | [concept](#4-concepts-and-escapes) | The procedure concept. |
| `date` | yes | HistoryDate | When: inside the window a full date YYYY-MM-DD; before the window YYYY, YYYY-MM or YYYY-MM-DD (surgical history). Never after the window. |
| `time` |  | TimeOfDay, or null | The time of day, only for a procedure dated inside the window. Not recorded: null or absent. |

### ConditionEntry

A condition the person reports.

| field | required | type | meaning |
|---|---|---|---|
| `code` | yes | [BuiltinCondition](#builtincondition) \| [concept](#4-concepts-and-escapes) | The condition. Built-ins: `BuiltinCondition`; any other concept is an escape. |
| `status` |  | [ConditionStatus](#conditionstatus), or null | What the person says about it now. Not stated: absent or null. |
| `onset` |  | HistoryDate, or null | When it started, as precisely as the person says, not after the window. Not stated: absent or null. |

### Coverage

A statement about logging completeness for one series over a range of days.

| field | required | type | meaning |
|---|---|---|---|
| `series` | yes | [CoverageSeries](#coverageseries) \| [concept](#4-concepts-and-escapes) | The series the statement is about: a `CoverageSeries` name, or any concept. The concept need not be a series on the card: a person can state they tracked something completely and had nothing to log. A skin-temperature code names "skinTemp" only when it is the code the card's readings use; the other code is a statement about that other kind. |
| `start` | yes | DayIndex | First day of the range. |
| `end` | yes | DayIndex | Last day of the range (inclusive), not before `start`. |
| `status` | yes | [CoverageStatus](#coveragestatus) | How completely the series was logged in the range. |

### CustomBooleanComponent

A yes / no component (valueBoolean).

| field | required | type | meaning |
|---|---|---|---|
| `code` | yes | [concept](#4-concepts-and-escapes) | The component code. |
| `shape` | yes | `"boolean"` | The value shape. |

### CustomBooleanSeries

Yes / no per day (also events: only `true`).

| field | required | type | meaning |
|---|---|---|---|
| `code` | yes | [concept](#4-concepts-and-escapes) (restricted) | The Observation code. Not a built-in series code. An R4 vital-sign code makes the series a vital sign (category vital-signs); a code with its own R4 profile needs that profile's unit (`VITAL_SIGN_PROFILES`). |
| `shape` | yes | `"boolean"` | The value shape. |
| `values` |  | array (≤ 400) of (boolean \| array of object, or null), or null | Per day: true, false (explicit negative) or null (not recorded). |

### CustomCodedComponent

A coded component: one concept per reading (valueCodeableConcept).

| field | required | type | meaning |
|---|---|---|---|
| `code` | yes | [concept](#4-concepts-and-escapes) | The component code. |
| `shape` | yes | `"coded"` | The value shape. |

### CustomCodedSeries

A set of concepts per day: categorical, ordinal or multi-select alike.

| field | required | type | meaning |
|---|---|---|---|
| `code` | yes | [concept](#4-concepts-and-escapes) (restricted) | The Observation code. Not a built-in series code. An R4 vital-sign code makes the series a vital sign (category vital-signs); a code with its own R4 profile needs that profile's unit (`VITAL_SIGN_PROFILES`). |
| `shape` | yes | `"coded"` | The value shape. |
| `values` |  | array (≤ 400) of (array of [concept](#4-concepts-and-escapes) \| array of object, or null), or null | Per day, the concepts that apply (each one fact). Not recorded: [] or null. Level order is not carried, so labels should state the rank ("3 of 5"). |

### CustomComponentsSeries

A reading of several components per day, written as one Observation with a `component` per recorded value and no value of its own (blood pressure: 85354-9 with 8480-6 and 8462-4 in mm[Hg]). Nothing here is specific to blood pressure: any code may have components.

| field | required | type | meaning |
|---|---|---|---|
| `code` | yes | [concept](#4-concepts-and-escapes) (restricted) | The Observation code. Not a built-in series code. An R4 vital-sign code makes the series a vital sign (category vital-signs); 85354-9 must be a components series whose 8480-6 and 8462-4 components are quantities in mm[Hg]. |
| `shape` | yes | `"components"` | The value shape. |
| `components` | yes | array (≤ 16) of ([CustomBooleanComponent](#custombooleancomponent) \| [CustomCodedComponent](#customcodedcomponent) \| [CustomQuantityComponent](#customquantitycomponent)) | The components, each with its own code and value shape. Codes differ. The canonical order is the concepts' canonical order (the Bundle carries no order); a component with no value on any day is dropped. |
| `values` |  | array (≤ 400) of (array (≤ 16) of (boolean \| [concept](#4-concepts-and-escapes) \| integer -999999999999999..999999999999999, or null) \| array of object, or null), or null | Per day, the reading: one entry per component, in the order of `components`, each the component's value or null (that component not recorded). Not recorded: null. A reading whose every entry is null is the same as null. |

### CustomQuantityComponent

A number component: integer v means v × 10^-scale `unit` (valueQuantity).

| field | required | type | meaning |
|---|---|---|---|
| `code` | yes | [concept](#4-concepts-and-escapes) | The component code. |
| `shape` | yes | `"quantity"` | The value shape. |
| `unit` | yes | string (1–64 chars) | UCUM unit code (printable ASCII, no spaces). In a vital-sign series, one of the units the R4 vital-signs profile allows for components (`UCUM_VITALS_COMMON`). |
| `scale` | yes | integer 0..6 | Decimal places: value = v / 10^scale. |

### CustomQuantitySeries

A number per day: integer v means v × 10^-scale `unit`.

| field | required | type | meaning |
|---|---|---|---|
| `code` | yes | [concept](#4-concepts-and-escapes) (restricted) | The Observation code. Not a built-in series code. An R4 vital-sign code makes the series a vital sign (category vital-signs); a code with its own R4 profile needs that profile's unit (`VITAL_SIGN_PROFILES`). |
| `shape` | yes | `"quantity"` | The value shape. |
| `unit` | yes | string (1–64 chars) | UCUM unit code (printable ASCII, no spaces). |
| `scale` | yes | integer 0..6 | Decimal places: value = v / 10^scale. |
| `values` |  | array (≤ 400) of (integer -999999999999999..999999999999999 \| array of object, or null), or null | Per day, the integer v; the value v / 10^scale is below 1,000,000,000 in magnitude. Not recorded: null. 0 is a value. |

### MedDose

Exact positive decimal medication dose (value * 10^-scale in UCUM unit).

| field | required | type | meaning |
|---|---|---|---|
| `value` | yes | integer 1..999999999999999 | Strictly positive integer mantissa; value / 10^scale is below 1,000,000,000. |
| `scale` | yes | integer 0..6 | Decimal places: dose = value / 10^scale (canonical: smallest exact). |
| `unit` | yes | string (1–64 chars) | UCUM unit code (printable ASCII, no spaces, e.g. "mg", "ug", "mL", "[iU]"). |

### MedEntry

One medication on one day.

| field | required | type | meaning |
|---|---|---|---|
| `code` | yes | [BuiltinMedication](#builtinmedication) \| [concept](#4-concepts-and-escapes) | The product. Built-ins: `BuiltinMedication`; any other concept is an escape. |
| `status` | yes | [MedStatus](#medstatus) | Whether it was taken that day. |
| `dose` |  | [MedDose](#meddose), or null | Optional exact dose taken (maps to MedicationStatement.dosage[0].doseAndRate[0].doseQuantity). |

### PatientInfo

Optional identity: deliberately small. An empty object means no identity.

| field | required | type | meaning |
|---|---|---|---|
| `family` |  | string (1–64 chars), or null | Family name. Not recorded: absent or null. |
| `given` |  | array (≤ 3) of string (1–64 chars), or null | Given names, in order. Not recorded: absent, null or []. Each 1-64 characters. |
| `birthDate` |  | HistoryDate, or null | Birth date, from 1900 to the window start. A year alone is enough to give age without identity. Not recorded: absent or null. |

### SkinTemp

Wearable nightly temperature from one device.

| field | required | type | meaning |
|---|---|---|---|
| `kind` | yes | [SkinTempKind](#skintempkind) | Whether values are deviations from the device's baseline or absolute temperatures. |
| `unit` | yes | [TemperatureUnit](#temperatureunit) | Unit of every value. For a deviation, a temperature difference in this unit. |
| `values` |  | array (≤ 400) of (integer \| array of [TempEntry](#tempentry) (restricted), or null), or null | Per wake day, signed hundredths of a degree in `unit` (-31 = 0.31 below baseline). Deviation: Cel -500..500, [degF] -900..900. Absolute: Cel 2500..4000, [degF] 7700..10400. Not recorded: null. |

Exactly one of: deviation in Cel (-500..500); deviation in [degF] (-900..900); absolute in Cel (2500..4000); absolute in [degF] (7700..10400).

### Source

The exporting app, shown as the source device of every observation.

| field | required | type | meaning |
|---|---|---|---|
| `name` | yes | string (1–64 chars) | The app's name as users know it, 1-64 characters. |
| `version` |  | string (1–32 chars), or null | The app's version, 1-32 characters. Not recorded: absent or null. |

### TempEntry

One temperature reading with optional time and optional disturbance/exclusion flag.

| field | required | type | meaning |
|---|---|---|---|
| `value` | yes | integer | Hundredths of a degree in the series unit (3652 = 36.52 °C). |
| `time` |  | TimeOfDay, or null | The time of day of this reading. Not recorded: null or absent. |
| `excluded` |  | boolean, or null | True when the user or app marked this reading disturbed/excluded from thermal-shift interpretation. |
| `excludeReason` |  | [ExcludeReason](#excludereason) \| [concept](#4-concepts-and-escapes), or null | Optional coded reason for exclusion (only allowed when excluded is true). |

<!-- /generated:reference -->

### Enumerations and built-in tables

Each built-in value is a short name for a concept. A coded field accepts the names below or, as an escape, any concept. The built-in tables of symptoms, medications and conditions are the concepts that are cheap to encode; any other concept is allowed in the same field.

<!-- generated:enumerations (bun make-schema.ts --write) -->

### Bleeding

Menstrual bleeding on one day: the legal combinations of bleeding and flow.

| value | meaning |
|---|---|
| `no-bleeding` | Explicitly no bleeding. |
| `flow-none` | Explicitly no bleeding, logged on a flow scale's "none" option. |
| `bleeding` | Bleeding, amount not recorded. |
| `spotting` | Bleeding, flow category spotting (also bleeding between periods with no amount). |
| `light` | Bleeding, flow category light. |
| `moderate` | Bleeding, flow category moderate (medium). |
| `heavy` | Bleeding, flow category heavy. |

### BuiltinCondition

Built-in conditions (SNOMED CT), pending clinical review: the main explanations of a bleeding pattern.

| value | meaning |
|---|---|
| `237055002` | Polycystic ovary syndrome. |
| `95315005` | Uterine leiomyoma (fibroids). |
| `784314006` | Uterine adenomyosis. |
| `1237359009` | Endometrial polyp. |
| `129103003` | Endometriosis. |
| `128105004` | von Willebrand disorder. |
| `64779008` | Blood coagulation disorder. |
| `87522002` | Iron deficiency anemia. |
| `40930008` | Hypothyroidism. |
| `34486009` | Hyperthyroidism. |
| `237662005` | Hyperprolactinemia. |
| `237788002` | Premature ovarian insufficiency. |
| `237120002` | Hypothalamic amenorrhea. |
| `161541000119104` | Perimenopausal state. |
| `76498008` | Postmenopausal state. |

### BuiltinMedication

Built-in medications (SNOMED CT medicinal products).

| value | meaning |
|---|---|
| `38268001` | Ibuprofen-containing product. |
| `11847009` | Naproxen-containing product. |
| `90332006` | Acetaminophen-containing product. |
| `34364009` | Mefenamic acid-containing product. |
| `109006003` | Tranexamic acid-containing product. |
| `30729008` | Iron-containing product. |
| `6247001` | Folic acid-containing product. |

### BuiltinSymptom

Built-in symptoms (SNOMED CT unless noted); the first 14 are the starter set of the Period Tracking guide the design started from.

| value | meaning |
|---|---|
| `431416001` | Menstrual cramp. |
| `161891005` | Backache. |
| `25064002` | Headache. |
| `37796009` | Migraine. |
| `271681002` | Stomach ache. |
| `422587007` | Nausea. |
| `55222007` | Breast tenderness. |
| `43548008` | Ovulation pain. |
| `84229001` | Fatigue. |
| `116289008` | Abdominal bloating. |
| `366979004` | Depressed mood. |
| `55929007` | Feeling irritable. |
| `73595000` | Stress. |
| `71315007` | Dyspareunia. |
| `11381005` | Acne. |
| `30473006` | Pain in pelvis. |
| `279039007` | Low back pain. |
| `53430007` | Pain of breast. |
| `18963009` | Mood swings. |
| `48694002` | Anxiety. |
| `62315008` | Diarrhea. |
| `14760008` | Constipation. |
| `404640003` | Dizziness. |
| `248132003` | Craving for food or drink. |
| `289532003` | Passing clots vaginally. |
| `https://joshuamandel.com/shc2-poc/CodeSystem/cycle-year|hot-flash` | Hot flash (cause not stated); a proposed code. |
| `42984000` | Night sweats. |
| `193462001` | Insomnia. |
| `31908003` | Vaginal dryness. |
| `80313002` | Palpitations. |
| `165232002` | Urinary incontinence. |
| `225038006` | Memory lapses. |
| `56317004` | Alopecia (hair loss). |
| `58436003` | Increased libido. |
| `8357008` | Reduced libido. |

### ConditionStatus

A reported condition's status, as the person states it.

| value | meaning |
|---|---|
| `active` | The person has it now. |
| `resolved` | The person had it and it is over (explicit negative for now). |

### CoverageSeries

Series a coverage statement can name; any other series, a custom one included, is named by its concept instead.

| value | meaning |
|---|---|
| `all` | Every series on the card; a statement for one series overrides it where both apply. |
| `bleeding` | The `bleeding` field. |
| `pain` | The `pain` field. |
| `symptoms` | The `symptoms` field. |
| `bbt` | The `bbt` field. |
| `skinTemp` | The `skinTemp` field. |
| `volume` | The `volume` field. |
| `mucus` | The `mucus` field. |
| `ovulationTest` | The `ovulationTest` field. |
| `progesteroneTest` | The `progesteroneTest` field. |
| `pregnancyTest` | The `pregnancyTest` field. |
| `sex` | The `sex` field. |
| `mood` | The `mood` field. |
| `energy` | The `energy` field. |
| `sleep` | The `sleep` field. |
| `pill` | The `pill` field. |
| `medications` | The `medications` field. |

### CoverageStatus

How completely a series was logged over a range.

| value | meaning |
|---|---|
| `complete` | "Every day in this range on which this happened, I logged it." A viewer may infer, and must show as inferred, "no bleeding" on unlogged days of a complete bleeding range; the inference is never written as a fact. |
| `incomplete` | "I did not log everything in this range" (e.g. a break over the summer). |
| `unsure` | The person is not sure. |

### Energy

Energy, 4 points (Clue).

| value | meaning |
|---|---|
| `exhausted` | 1 of 4. |
| `low` | 2 of 4. |
| `high` | 3 of 4. |
| `energized` | 4 of 4. |

### ExcludeReason

Built-in disturbance/exclusion reason on a BBT or skinTemp reading.

| value | meaning |
|---|---|
| `fever` | Fever or acute febrile illness. |
| `alcohol` | Alcohol consumption the previous evening. |
| `poor-sleep` | Poor, broken, or unusually short sleep. |
| `late-wake` | Woke significantly later (or earlier) than usual. |
| `travel` | Travel or time-zone shift. |
| `stress` | Acute stress. |
| `medication` | Medication affecting basal temperature. |
| `other` | Other unspecified disturbance. |

### IntervalKind

Built-in states over a range of days. Contraception values are LOINC answers to 8659-5.

| value | meaning |
|---|---|
| `none` | Not using contraception (explicit negative). (http://loinc.org|LA137-2) |
| `combined-pill` | Combined oral contraceptive pill. (http://loinc.org|LA27908-5) |
| `progestin-pill` | Progestin-only pill. (http://loinc.org|LA27909-3) |
| `patch` | Contraceptive patch. (http://loinc.org|LA16581-3) |
| `ring` | Vaginal ring. (http://loinc.org|LA27911-9) |
| `injection` | Injectable contraceptive. (http://loinc.org|LA27907-7) |
| `implant` | Contraceptive implant. (http://loinc.org|LA27901-0) |
| `hormonal-iud` | Hormonal (progestin) IUD. (http://loinc.org|LA27902-8) |
| `copper-iud` | Copper IUD. (http://loinc.org|LA27903-6) |
| `iud-unspecified` | IUD, type not recorded. (http://loinc.org|LA27904-4) |
| `condom` | Male condom. (http://loinc.org|LA27912-7) |
| `fertility-awareness` | Fertility awareness-based method. (http://loinc.org|LA27918-4) |
| `lactational-amenorrhea` | Lactational amenorrhea method. (http://loinc.org|LA27919-2) |
| `pregnant` | Pregnant (LOINC 82810-3). (http://loinc.org|LA15173-0) |
| `lactating` | Breastfeeding (LOINC 63895-7). (http://loinc.org|LA29252-6) |

### MedStatus

Whether a medication was taken on a day.

| value | meaning |
|---|---|
| `taken` | Taken. |
| `not-taken` | Explicitly not taken (a missed dose). |

### Mood

Mood valence, 7 points (Apple HealthKit State of Mind).

| value | meaning |
|---|---|
| `very-unpleasant` | 1 of 7. |
| `unpleasant` | 2 of 7. |
| `slightly-unpleasant` | 3 of 7. |
| `neutral` | 4 of 7, neither pleasant nor unpleasant. |
| `slightly-pleasant` | 5 of 7. |
| `pleasant` | 6 of 7. |
| `very-pleasant` | 7 of 7. |

### Mucus

Cervical mucus, as self-observed.

| value | meaning |
|---|---|
| `dry` | No mucus; feels dry. |
| `sticky` | Sticky, tacky or crumbly. |
| `creamy` | Creamy, lotion-like. |
| `watery` | Watery, wet. |
| `egg-white` | Clear and stretchy, like raw egg white. |

### OvulationTest

LH (ovulation) urine test result.

| value | meaning |
|---|---|
| `negative` | No surge detected. |
| `lh-surge` | LH surge detected (a positive test). |
| `estrogen-surge` | Estrogen rise detected (high fertility on two-hormone tests). |
| `indeterminate` | The result could not be read. |

### PeriodsStopped

Answers to "periods-stopped".

| value | meaning |
|---|---|
| `yes-no-periods` | Yes, no menstrual periods. (http://loinc.org|LA14656-5) |
| `yes-hormones` | Yes, but has periods now due to female hormones. (http://loinc.org|LA14657-3) |
| `no` | No. (http://loinc.org|LA32-8) |
| `not-sure` | Not sure. (http://loinc.org|LA12693-0) |

### PillLog

Contraceptive pill log for one day.

| value | meaning |
|---|---|
| `taken` | The pill was taken. |
| `missed` | The pill was missed (explicit negative). |

### ProcedureKind

Built-in procedures (SNOMED CT).

| value | meaning |
|---|---|
| `iud-insertion` | Insertion of an intrauterine device. (65200003) |
| `iud-removal` | Removal of an intrauterine device. (1263416007) |
| `implant-insertion` | Insertion of a contraceptive implant. (169553002) |
| `implant-removal` | Removal of a contraceptive implant. (301807007) |
| `emergency-contraception` | Emergency contraception taken. (1372819003) |
| `hysterectomy` | Hysterectomy: afterwards absent bleeding is not amenorrhea or menopause. (236886002) |
| `endometrial-ablation` | Endometrial ablation: afterwards little or no bleeding is expected. (265060005) |
| `oophorectomy` | Oophorectomy (one ovary or unspecified). (83152002) |
| `bilateral-oophorectomy` | Bilateral oophorectomy: surgical menopause. (76876009) |
| `myomectomy` | Myomectomy (fibroid removal). (42010004) |
| `d-and-c` | Dilation and curettage. (11401008) |
| `polypectomy` | Endometrial polypectomy. (236884004) |
| `uterine-artery-embolization` | Uterine artery embolization. (312138002) |

### Question

Screening questions (LOINC). A coded question's `value` is one of its answer names (or any concept); a numeric question's `value` is an integer.

| value | meaning |
|---|---|
| `usual-cycle-length` | Usual cycle length over the last year. Answer: `UsualCycleLength`. (http://loinc.org|64700-8) |
| `periods-per-year` | Number of periods per year. Answer: integer 0-100 (unit /a). (http://loinc.org|92656-8) |
| `missed-periods-3-months` | Periods missed over the past 3 months. Answer: integer 0-3. (http://loinc.org|65930-0) |
| `period-in-last-year` | Had a period within the last year. Answer: `YesNo`. (http://loinc.org|63889-0) |
| `periods-stopped` | Periods stopped permanently. Answer: `PeriodsStopped`. (http://loinc.org|64701-6) |
| `age-periods-stopped` | Age in years when periods stopped. Answer: integer 0-100. (http://loinc.org|64702-4) |
| `age-at-menarche` | Age in years at the first period. Answer: integer 0-100. (http://loinc.org|63888-2) |

### Sex

Sexual intercourse on one day.

| value | meaning |
|---|---|
| `none` | Explicitly no intercourse. |
| `protected` | Intercourse with protection (e.g. a condom). |
| `unprotected` | Intercourse without protection. |
| `unspecified` | Intercourse, protection not recorded. |

### SkinTempKind

What a wearable temperature value means.

| value | meaning |
|---|---|
| `deviation` | Difference from the device's own baseline (Oura, Fitbit, Garmin); signed. |
| `absolute` | Absolute nightly skin or wrist temperature (Apple Watch, Google, Whoop). |

### TemperatureUnit

Temperature unit (UCUM).

| value | meaning |
|---|---|
| `Cel` | Degrees Celsius. |
| `[degF]` | Degrees Fahrenheit. |

### TestResult

A urine test result (progesterone or pregnancy).

| value | meaning |
|---|---|
| `negative` | Negative. |
| `positive` | Positive. |
| `indeterminate` | The result could not be read. |

### UsualCycleLength

Answers to "usual-cycle-length".

| value | meaning |
|---|---|
| `<21` | Less than 21 days. (http://loinc.org|LA14649-0) |
| `21-25` | 21-25 days. (http://loinc.org|LA14650-8) |
| `26-32` | 26-32 days. (http://loinc.org|LA14651-6) |
| `33-35` | 33-35 days. (http://loinc.org|LA14652-4) |
| `36-90` | 36-90 days. (http://loinc.org|LA14653-2) |
| `>90` | More than 90 days. (http://loinc.org|LA14654-0) |
| `too-variable` | Too variable to say. (http://loinc.org|LA14655-7) |
| `dont-know` | Don't know. (http://loinc.org|LA12688-0) |

### YesNo

Answers to "period-in-last-year".

| value | meaning |
|---|---|
| `yes` | Yes. (http://loinc.org|LA33-6) |
| `no` | No (explicit negative). (http://loinc.org|LA32-8) |

<!-- /generated:enumerations -->

## 3. Not recorded and explicit negatives

The card distinguishes three things for every day and every field:

| the person logged | write | example |
|---|---|---|
| nothing | `null`, `[]`, or leave the field (or the end of the array) out | `"pain": [null, 4]`: no pain score on day 0 |
| a positive value | the value | `"bleeding": ["heavy"]` |
| an explicit "no" | the field's negative value | `"bleeding": ["no-bleeding"]`, `"pain": [0]`, `"sex": ["none"]`, `{"code": "38268001", "status": "not-taken"}`, a custom boolean `false`, contraception interval kind `"none"`, condition status `"resolved"`, answer `"no"` |

- **Absence is never a negative.** A day with no bleeding entry is "not recorded", not "not bleeding". A viewer must not compute cycle lengths as if unlogged days were negatives.
- **Symptoms have no negative.** A symptom set lists what was present. "No symptoms today" has no representation; if an app records it explicitly, use a custom boolean series.
- **Saying the log is complete.** When the person states they logged every bleeding day in a range, write a `coverage` statement with status `complete` (§8). A viewer may then *infer* "no bleeding" on the unlogged days of that range and show it as an inference; the inference is never written as a fact.
- **Fields without a negative.** `bbt`, `skinTemp`, `mood` and `energy` are measurements or ratings: there is nothing to negate.

## 4. Concepts and escapes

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
| `coded` | a set of concepts per day | `valueCodeableConcept`, one fact per concept | any number per day |
| `quantity` | integer per day; `unit` (UCUM), `scale` | `valueQuantity` {value = v × 10^−scale, unit = code = `unit`} | \|v / 10^scale\| < 10^9; scale 0–6 (canonical: smallest exact); unit ≤ 64 chars |
| `components` | per day a reading: one entry per declared component (boolean, concept or integer by the component's shape, null = that component not recorded), or null | no value; one `component` per recorded value | 1–16 components with different codes |

- A custom series' `code` is any concept except a built-in series code.
- **Readings with components.** Blood pressure is the motivating case (85354-9 with systolic 8480-6 and diastolic 8462-4 in mm[Hg]), but any code may have components, each with the value shapes above (one value per reading, a coded component one concept).
  - A day's reading is `null` (nothing measured) or an array with one entry per component; an entry is `null` when that component was not recorded. A reading whose entries are all null is the same as `null` and is not written.
  - Components are kept in the canonical concept order (the Bundle carries no order), and a component recorded on no day is dropped.
  - Each reading counts one fact per recorded component toward the 20,000-fact limit.
- **Vital signs.** A series whose code is an R4 vital-sign LOINC code (`R4_VITAL_SIGN_CODES`, about 90) is written with the vital-signs category. A code with its own R4 profile must have that profile's shape (rule `vital-sign-profile`): heart rate 8867-4 and respiratory rate 9279-1 in `/min`, oxygen saturation 2708-6 in `%`, body height 8302-2 and head circumference 9843-4 in `cm` or `[in_i]`, body weight 29463-7 in `kg`, `g` or `[lb_av]`, BMI 39156-5 in `kg/m2`, and blood pressure 85354-9 as a components series. MAPPING.md §1 says exactly which Bundles then conform to the R4 vital-signs profiles; in short, use each measurement's own profile code, and record both blood-pressure values.
- **Body temperature is BBT.** LOINC 8310-5 "Body temperature" is the built-in `bbt` series: waking basal readings, written with the vital-signs category and conforming to R4 bodytemp. A custom series may not use 8310-5. Temperatures that are not basal readings (a fever log) go in a custom quantity series under a site-specific LOINC code such as 8331-1 "Oral temperature"; it is written as a vital sign, but the validator applies bodytemp, which expects the 8310-5 coding, so it does not conform to that profile.
- At most 32 series, one per code. Each fact has the shape of every built-in fact (MAPPING.md §1).
- An *event* is a boolean series with only `true`, or a coded series, or a custom procedure.
- **Ordinal scales.** Levels are coded concepts. Their *order* is not carried, because FHIR has no element for it without a CodeSystem or an extension, so labels should state the rank ("3 of 5").
- **Built-ins are cheaper spellings of the same thing.** Pain and sleep are quantity series. Symptoms, mucus, the tests, sex, mood and energy are coded series. The pill log is a boolean series. Their facts are identical to the equivalent custom series apart from `Observation.code` (tested).
- **Special built-ins.** Bleeding/flow (two paired facts), BBT (category), the window, built-in intervals, and medications and procedures (MedicationStatement and Procedure resources, open to any concept).

## 6. Cross-field rules and what `validate` accepts

The JSON Schema is necessary, not sufficient. Any model `validate` accepts satisfies the schema, and the schema rejects most mistakes: wrong types, unknown fields, values outside an enumeration, integers out of range, strings too long, malformed concepts and dates, reserved codes in custom series, labels on built-in or well-known concepts. These rules involve more than one field, or a computation, and are checked only by `validate` / `validateJson` and the codec's encoder:

<!-- generated:rules (bun make-schema.ts --write) -->

| rule | what to do |
|---|---|
| `series-length` | Every per-day array (the built-in series, `bbt.values`, `skinTemp.values` and each custom series' `values`) has at most `days` entries; a shorter array leaves the remaining days not recorded. |
| `day-in-window` | Every day offset (`coverage`, `intervals` and `answers`) is less than `days`, and every range has `start` ≤ `end`. |
| `calendar-date` | `start`, and every full date in `patient.birthDate`, condition `onset` and procedure `date`, is a real calendar date (no 2026-02-30; 29 February only in leap years). |
| `not-after-window` | `patient.birthDate` is not after `start`; condition onsets and procedure dates do not begin after the window's last day (`start` + `days` − 1). |
| `partial-date-before-window` | A procedure dated by year or month alone must end before `start`; a procedure inside the window has a full date. Only a procedure inside the window has a `time`. |
| `snomed-check-digit` | A SNOMED CT id, bare or as `http://snomed.info/sct\|<id>`, passes the Verhoeff check digit and is a concept id (partition 00 or 10), not a description or relationship id. |
| `no-unpaired-surrogates` | Codes, labels and names contain no unpaired UTF-16 surrogate (possible only through a `\ud800`-style escape in JSON text). |
| `unique-custom-code` | Each custom series has a different code. |
| `quantity-magnitude` | A custom quantity, quantity component, or medication dose is below 1,000,000,000 in magnitude as a decimal: \|v\| < 1,000,000,000 × 10^scale (and medication doses are strictly positive). |
| `entries` | A reading with components written as an entry records at least one component; a temperature entry's `excludeReason` is allowed only when `excluded` is true (identical entries, and entries that disagree, are all valid: each is its own fact). |
| `component-reading` | A components series has at least one component, its components have different codes, and each day's reading has exactly one entry per component, of that component's shape (null: not recorded). A component code has one shape, and as a quantity one unit, on the whole card. |
| `vital-sign-profile` | A custom series whose code has its own R4 vital-signs profile has that profile's shape: 8310-5 in Cel or [degF], 8867-4 and 9279-1 in /min, 2708-6 in %, 8302-2 and 9843-4 in cm or [in_i], 29463-7 in kg, g or [lb_av], 39156-5 in kg/m2 (quantity series), and 85354-9 a components series whose 8480-6 and 8462-4 components are quantities in mm[Hg]; in any R4 vital-sign series a quantity component's unit is one of %, cm, [in_i], kg, g, [lb_av], Cel, [degF], mm[Hg], /min, kg/m2, m2. |
| `no-overlap-coverage` | Coverage statements for the same series do not overlap; a series name and its built-in Observation code name the same series, except that a skin-temperature code names `skinTemp` only when it is the code the card's readings use (the absolute code when `skinTemp` is absolute with a reading, otherwise the deviation code) and the other code is a separate series. |
| `fact-limit` | The model has at most 20,000 facts in all (a bound on encoder and decoder work, far above real use). |
| `number-spelling` | In JSON text every number is a plain integer `-?(0\|[1-9][0-9]*)`: never `2.0`, `1e3` or `-0`, which JSON Schema treats as integers but `validateJson` rejects. |

<!-- /generated:rules -->

The tests check that every invalid case in the rejection table is either rejected by the schema or named here.

### What `validate` accepts

`validate(model)` returns a list of problems for **any** input whatsoever. It never throws, and a fuzz test (3,000 random and mutated models) checks this. `validateJson(text)` additionally checks how numbers are spelled.

- **Fields.** Every object carries only the fields in the reference (§2); any other field is an error, so nothing is dropped silently. Every field except `start` and `days` may be absent or `null`; an absent series means nothing recorded.
- **Numbers.**
  - Every number in the model is an integer within its field's range, and every range lies inside ±2⁵³.
  - In JSON text a number must be spelled `-?(0|[1-9][0-9]*)`, and `-0` is not allowed. `2.0`, `1e3`, `1e-400`, `0.5` and `-0` are all rejected.
  - `validateJson` enforces the spelling on the text.
  - `validate` sees only the parsed value. It rejects non-integers, unsafe integers, `-0`, NaN and ±Infinity, but cannot see the spelling of a value that parses to an integer (`2.0` → 2, `1e-400` → 0).
  - Encoders that read JSON text should apply the spelling rule, as the Rust encoder does.
- **Non-canonical spellings are accepted and normalized, uniformly.** `validate` accepts them and `normalize` canonicalizes them. An encoder must produce exactly `normalize(model)`. The accepted non-canonical forms are:
  - `http://snomed.info/sct|<id>` for a valid SNOMED CT id, in every concept slot, normalized to the bare id;
  - a concept equal to a built-in level, interval pair, procedure or screening answer, normalized to its name or kind;
  - a coverage `series` written as the concept key of a built-in series' Observation code (e.g. the proposed `menstrual-bleeding`), normalized to the series name; a skin-temperature code only when it is the code the card's own readings use (deviation unless the readings are absolute), the other code staying a concept;
  - a time of day with `:00` seconds, normalized to `HH:MM±HH:MM`; a day in the entries form that the plain form can say (one untimed entry; a set's untimed, distinct items), written plain; a plain set day with a repeated item (the same concept twice, in any spelling), written in the entries form, one entry per occurrence; entries in any order, normalized to the canonical order;
  - any order of sets, conditions, coverage statements, intervals, procedures, answers, custom series and label keys;
  - series shorter than `days` (missing days are not recorded), and `null` for an empty per-day set;
  - a quantity series at a larger scale than needed, normalized to the smallest exact scale;
  - an empty `patient` (normalized to `null`), unused labels (dropped, with a warning), custom series with no values and empty `bbt` / `skinTemp` (dropped).
  - Everything else must already be canonical. In particular, `-0` is an error, not normalized.
- **Dates** are proleptic-Gregorian `YYYY-MM-DD`, checked arithmetically for every year 0000–9999. For example, `0099-01-01` is a valid date and is reported as outside the window range.
- **Other limits.** At most 20,000 facts (`fact-limit` above), and a card of at most 4,096 bytes, more than any QR code holds, which is the encoder's check. There is no limit on the size of the Bundle; tools warn when a card would be unusually costly to decode or its Bundle unusually large.

## 7. Published files

| file | what | where |
|---|---|---|
| `model.d.ts` | the normative definition (TypeScript types with TSDoc) | https://joshuamandel.com/shc2-poc/codecs/cycle-year/model.d.ts |
| `model.schema.json` | JSON Schema 2020-12, derived from `model.d.ts` | its `$id`, https://joshuamandel.com/shc2-poc/codecs/cycle-year/model.schema.json |
| `examples/<persona>.model.json` | the sixteen personas of §12 as normalized models | `examples/` beside the schema |
| `examples/minimal-teaching.model.json`, `.md` | the hand-written teaching example and its explanation | `examples/` |

**How the three stay in agreement.** `model.d.ts` holds every description and every enumeration's members and meanings. `make-schema.ts` reads it (a small reader for that one file) and takes field names, optionality, nullability, descriptions, examples and enumeration members from it. It takes limits, patterns, table order and reserved codes from the constants `validate` uses. Wherever the two meet it checks them, and any disagreement fails the build:

- every field in the types has a schema and the reverse;
- union members equal the vocab.ts arrays in order;
- `@minimum`, `@maximum`, `@maxLength` and `@maxItems` tags equal the schema's values;
- `@code` tags equal the built-in codes.

The tests regenerate the schema, the examples and the generated sections of this file and fail if any committed file differs. They also check that every persona, every random model and every fuzzed model that `validate` accepts satisfies the schema.

## 8. Context, completeness and devices

**A reduced card (`reduced`).** An exporter that coarsened values or left out data to fit a size sets `reduced: true`. Then values may be less precise than they were logged (BBT to 0.1, mood on three points), and a series that is absent may have been tracked; the flag says nothing about which. A viewer shows that the card is reduced, does not read precision from the grid of the values, and does not infer "no bleeding" from absence except where a surviving `complete` statement covers the day. In the Bundle it is the R4 tag SUBSETTED (MAPPING.md §1). Not reduced is `false` (canonical), `null` or absent; a card without the flag asserts nothing about reduction beyond that. The flag is one bit, not a list of the steps taken.

**Logging completeness (`coverage`).** The person's statement about their own logging of one series over a range:

| status | meaning |
|---|---|
| `complete` | "every day in this range on which this happened, I logged" |
| `incomplete` | "I did not log everything in this range", e.g. "I stopped logging in the summer" |
| `unsure` | – |

- Not stated is absence, not `complete`.
- A series has at most one status on any day; statements for one series may not overlap.
- `all` covers every series on the card. A statement for a specific series overrides it where both apply.
- The series need not be one the card has values for: a person can state they tracked something completely and had nothing to log, so any concept may be named.
- The two skin-temperature codes are different series. Either may be named; the one the card's own readings use is the same as `skinTemp`.
- **What a viewer may do with `complete`.** A `complete` bleeding statement lets a viewer *infer* "no bleeding" on unlogged days in the range. The viewer presents this as an inference from the person's statement, styled unlike logged `no-bleeding` days. The inference is never written into the Bundle as a fact: the Bundle carries only the statement, and the rule that absence is never a negative still holds for facts.
- **What a viewer does with `incomplete` and `unsure`.** It should not compute cycle intervals across such a range. This is what lets an epidemiologist tell a forgotten entry from a 60-day interval between bleeding onsets.

**Reported conditions.**
- The 15 built-ins are the main explanations of a bleeding pattern: PALM-COEIN (Munro 2011/2018), endocrine causes, and menopausal status. Evidence for each is in `vocab.ts` and EXPRESSIVENESS.md.
- The table is **pending clinical review**.
- Any other condition is an escape.
- `status` and `onset` are only what the person states.

**Surgical history.**
- Procedures before the window carry a year, a month, or a full date.
- After a hysterectomy or an endometrial ablation, absent bleeding is not amenorrhea and not menopause. A viewer suppresses amenorrhea and cycle-length inferences after the procedure's date.
- Ovarian signals (BBT, LH, skin temperature, cyclic symptoms) continue unless both ovaries were removed. After a bilateral oophorectomy the viewer shows surgical menopause.
- Age without identity is a `patient.birthDate` year alone.

**Measured volume (`volume`).**
- What a smart or graduated cup collects per day, in whole mL.
- It is menstrual *fluid*, not blood. The blood fraction varies widely: 36% on average but from 1.6% to 81.7% between people (Fraser 1985), and about half in heavy losses (Fraser 2001).
- So a measured fluid volume does not establish whether the classic heavy-menstrual-bleeding threshold of 80 mL of *blood* per period was exceeded.
- A day can have both a flow category and a volume. Neither implies the other, and a volume implies no Layer 0 fact.

**Wearable skin temperature (`skinTemp`).**
- One series per card:
  - `deviation`: Oura `temperature_deviation`, Fitbit `nightlyRelative`, Garmin. The difference from the device's own baseline.
  - `absolute`: Apple `appleSleepingWristTemperature`, Google Health nightly temperature, Whoop.
- Attributed to the wake day.
- The unit is `Cel` (or `[degF]` for a Fahrenheit device) in both cases. For `deviation` the value is a temperature *difference* in that unit: −0.31 means 0.31 °C below baseline, and the Observation code says it is a deviation. This is the owner's choice over UCUM's `K` for differences.
- It is never pooled with BBT.

**Source (`source`).** One Device per card, named by the source app (and version). Every Observation references it.

**Several entries a day, and times of day.** A day of a per-day series normally holds one value (a set series: a set of items), written as today: `"pain": [3, null, 5]`. When the source app recorded more than that, the day is written as **entries** instead: an array of `{"value": …, "time": …}` objects, one per entry (a set series: one per item occurrence), each with its own optional time of day.
- **When.** A day uses the entries form exactly when the plain form cannot say it: an entry has a time, a single-valued series has more than one entry, or an item of a set repeats. Otherwise it must be plain (`normalize` writes it so), so a set of facts has one spelling.
- **Times.** `HH:MM±HH:MM`, or `HH:MM:SS±HH:MM` when seconds were recorded (rare: a device sync). The local time the source app recorded, with its UTC offset; the day is the day the fact belongs to (sleep and skin temperature: the wake day). Optional per entry: a day may mix entries with and without a time. The offset may change from day to day (daylight saving time, travel) and within a day.
- **Order** (canonical): entries without a time first, then by instant (local time minus offset), then by local time; ties by value (the series' value order: levels in table order, then concepts; numbers ascending).
- **Repeats are separate facts, never merged.** Any number of entries a day (the model's 20,000-fact limit is the only bound), each its own fact: two pain scores, morning and evening blood pressure, a symptom at 09:00 and another at 21:00. Entries are what was recorded: two **identical** entries (the same value, and the same time or both without one) are two facts, and entries that **disagree** are all carried as recorded: two different untimed blood-pressure readings, a medication taken and not-taken at one time, two pain scores at one time. Nothing is deduplicated, merged or refused for disagreeing; a reader that wants one value per day chooses its own rule.
- **Bleeding** is no exception: a day may hold any bleeding entries, timed or not, including states that disagree at one time ("light" and "heavy" at 09:00) or an untimed "no-bleeding" beside a timed "light". Each entry is its bleeding fact and, for a flow state, its flow fact (MAPPING.md §1); the states are recovered from those facts exactly, as a multiset per time.
- **Not recorded and negatives** keep their per-day meaning: an absent day or `null` is not recorded; "no-bleeding", pain 0, a medication "not-taken" are entries like any other. Coverage statements are about days.
- Screening answers and procedures inside the window carry their own `time`. The same question may be answered more than once on a day, even at one time and differently; a procedure listed twice is two procedures; a condition stated more than once (even with different statuses or onsets) is carried as stated. Intervals, coverage statements, conditions and the window have no time.
- In the Bundle every entry is its own Observation (or MedicationStatement), and a timed one's `effectiveDateTime` is `YYYY-MM-DDTHH:MM:SS±HH:MM` (MAPPING.md §1).

| what was logged | model |
|---|---|
| one pain score, no time | `"pain": [3]` (unchanged) |
| two pain scores with times | `"pain": [[{"value": 3, "time": "08:00-05:00"}, {"value": 6, "time": "20:30-05:00"}]]` |
| headache at 09:00, cramps at 21:00 | `"symptoms": [[{"value": "25064002", "time": "09:00-05:00"}, {"value": "431416001", "time": "21:00-05:00"}]]` |
| blood pressure morning and evening | `"values": [[{"value": [128, 84], "time": "07:10-05:00"}, {"value": [121, 79], "time": "21:40-05:00"}]]` in the 85354-9 components series |
| BBT at 06:45 | `"bbt": {"unit": "Cel", "values": [[{"value": 3652, "time": "06:45-05:00"}]]}` |
| ibuprofen twice | `"medications": [[{"value": {"code": "38268001", "status": "taken"}, "time": "08:00-05:00"}, {"value": {"code": "38268001", "status": "taken"}, "time": "20:00-05:00"}]]` |
| two identical untimed pain scores | `"pain": [[{"value": 3}, {"value": 3}]]` (two facts) |
| blood pressure twice, no times | `"values": [[{"value": [79, 121]}, {"value": [84, 128]}]]` (components in code order: diastolic 8462-4, systolic 8480-6) |
| "light" and "heavy" both logged at 09:00 | `"bleeding": [[{"value": "light", "time": "09:00-05:00"}, {"value": "heavy", "time": "09:00-05:00"}]]` |

**Screening answers (`answers`).**

| question | LOINC | answer |
|---|---|---|
| usual cycle length last year | 64700-8 | `<21`, `21-25`, `26-32`, `33-35`, `36-90`, `>90`, `too-variable`, `dont-know` |
| periods per year | 92656-8 | 0–100, `/a` |
| periods missed in the last 3 months | 65930-0 | 0–3 |
| period in the last year | 63889-0 | `yes`, `no` |
| periods stopped permanently | 64701-6 | `yes-no-periods`, `yes-hormones`, `no`, `not-sure` |
| age when periods stopped | 64702-4 | 0–100, `a` |
| age at menarche | 63888-2 | 0–100, `a` |

- Each answer is what the person said, on the day they said it. The card carries no value computed from the log, so an answer cannot be mistaken for one.
- "Fewer than eight periods a year" is the PCOS guideline threshold (Teede 2023) applied to the periods-per-year answer. A viewer derives it; it is not a question.

## 9. Design decisions

| decision | why |
|---|---|
| `days` 1..**400** | 13 calendar months starting on any day span at most 397 days; a day offset fits in 9 bits. |
| bleeding: 7 values + `null` | Exactly the legal one-day combinations of the bleeding and flow facts (MAPPING.md §1). HealthKit `unspecified` → `bleeding`; `intermenstrualBleeding` → `spotting`. |
| symptoms and medications are sets of **concepts from any system**; the built-in tables only fix short codes and order | One representation for every source: tables are shortcuts, not limits. |
| BBT in integer **hundredths** of Cel or [degF]; the grid is implied by the values | Real thermometers read to 0.01 in both units (§10). A resolution field would not survive the Bundle round trip (JSON loses trailing zeros); a codec detects the grid. |
| **any number of entries a day**, each with an optional **time of day with UTC offset**; the plain per-day value stays the spelling of the common case | Apps log several pain scores, morning and evening readings, symptoms when they happen. One mechanism for times and repeats; a card with one untimed entry per series per day pays about half a bit for it (FORMAT.md §4.11, 4.12). The plain form keeps simple exporters simple; normalize allows exactly one spelling. |
| mood: 7-point valence; energy: 4-point; **sleep in any whole minute** | HealthKit and Clue scales. A coarser grid is the exporting app's choice and simply compresses better (`coarsen`, §13). |
| fertility signs: mucus, LH (4 values), PdG and pregnancy tests | HealthKit's value sets exactly. Other values (Flo "ClumpyWhite", Clue "atypical") are escapes. |
| a per-day **`pill` log** (taken / missed) and an **`emergency-contraception` procedure** | The pill's identity is carried by the contraception interval covering the day: a viewer reads a `pill` fact together with the 8659-5 interval that contains its day. A pill log with no covering interval is allowed and means "a contraceptive pill, kind not recorded". |
| an optional, deliberately small **`patient`** (name, birth date); a Patient is **always** `resource:0` and every fact references it | Facts are linked to a patient. R4 bodytemp, MedicationStatement and Procedure need a subject. Without identity the Patient is `{"resourceType":"Patient","id":"0"}`, the least assertive valid Patient (MAPPING.md §1). |
| medications are MedicationStatements, procedures are Procedures | The FHIR resources made for them. |
| **custom series, custom intervals and procedures, labels, escapes in every coded slot** | Nothing short of a new kind of structure is unrepresentable (§5, EXPRESSIVENESS.md). |
| **tracking window** carried explicitly | Trailing unrecorded days would otherwise be lost, and the window tells a viewer where "not recorded" applies. |
| **logging-completeness statements** per series and range | Tells a gap in logging from a real gap in bleeding (§8). |
| **reported conditions** with a 15-entry table | The main explanations of a bleeding pattern travel with it (§8). |
| procedures carry a **date**, with partial precision before the window | One list holds in-window events and prior surgical history (§8). |
| **measured fluid volume** as its own series | The only calibrated amount; flow categories are uncalibrated (§8). |
| **wearable skin temperature** as its own series, deviation or absolute | What Oura, Fitbit, Apple Watch and others actually provide; not BBT (§8). |
| one **Device** for the source app | Names where the data came from (§8). |
| seven **screening answers** with their LOINC questions | What a person says about their cycles, kept apart from anything computed (§8). |

## 10. Evidence for the built-ins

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
- pregnancy and breastfeeding explain amenorrhea;
- contraception and procedures explain bleeding patterns;
- analgesics, tranexamic acid and iron show treatment burden;
- vasomotor and sleep symptoms matter for perimenopause;
- mood matters for PMS/PMDD.

The wellbeing resolutions are:

- **Mood:** HealthKit's 7-point valence. Tag-style moods (Clue, Flo, drip) are custom coded sets.
- **Energy:** Clue's four levels.
- **Sleep:** minutes. Wearable total-sleep 95% limits of agreement against polysomnography span about ±60–130 min (Schyvens et al. 2025, SLEEP Advances 6(2):zpaf021), so coarsening to 15–30 minutes loses nothing real.

## 11. Excluded on principle

These are excluded on principle, not for lack of a slot; the full list with handling advice is EXPRESSIVENESS.md §3:

- free text;
- sub-daily streams;
- predictions and derived flags;
- per-fact attributes (an "excluded" BBT, a device per reading);
- values outside a built-in code's definition (pain beyond 0–10, flow beyond the five levels) — use a custom series with its own code instead;
- the order of ordinal levels;
- identifiers, address, contact and gender (only name and birth date are carried), and more than one source device.

Things that only lack a built-in slot are expressible as a custom series or escape: for example symptom severity, multi-select emotions, other energy and mood scales, cervix position, sleep stages, libido scales, app tags and RxNorm medications.

## 12. Samples

`generate({persona, seed?, start?, days?})` is deterministic: mulberry32, no clock. `SAMPLES` holds the sixteen personas, and `golden.json` pins them.

### 12.1 Physiology engine and sources

- **Cycles.** Each cycle is follicular + luteal. The luteal phase is about 13 ± 1.2 d and the follicular phase carries the variability. Sources: Bull et al. 2019 (612,613 cycles: 29.3 ± 5.2 d; follicular 16.9 ± 5.3; luteal 12.4 ± 2.4; per-user SD 2.6 d; bleed 4.0 ± 1.5 d) and Fehring 2006.
- **LH.** Positive the day before ovulation, with estrogen-rise results 2–4 days earlier (Su et al. 2017; Ecochard 2001).
- **BBT.** A rise of 0.32–0.38 °C over days +1..+3, with noise SD 0.06–0.09 °C, 4% disturbed mornings, a premenstrual drop, and a persistent rise in pregnancy. Sources: Barron & Fehring via Fukaya 2017; Natural Cycles 0.2–0.45 °C; Prior 2024. Measured on the power tracker, the rise is 0.34–0.46 °C.
- **Mucus.** Progresses to egg-white on ovulation −1/0 (Billings/WHO 1978; Fehring).
- **Symptoms.** Phase-linked, with a shared "bad day" factor (Apple Women's Health Study; Pierson et al. 2021).
- **Adherence.** Skipped days, paused and abandoned categories, categories started mid-year, and an unlogged period that produces the spurious 60-day cycle Li et al. 2020 had to exclude.

### 12.2 Personas (all synthetic)

| sample | window | story |
|---|---|---|
| (a) `power-tracker` | 2025-12-01, 365 d | Fertility awareness, then trying to conceive; conceives in month 11. BBT 0.01 °C, LH with estrogen results, mucus, PdG, pregnancy tests, wearable sleep, mood, energy, ibuprofen, folic acid, one SNOMED escape symptom. Source app; `bleeding complete` all year. |
| (b) `copper-iud` | 2025-12-08, 365 d | The case the design started from, extended to a year. IUD inserted 2026-03-18 (procedure + interval, condoms before). Heavier, longer, more painful periods that improve. Intermenstrual spotting that does not fade (Hubacher 2009). BBT for three cycles at 06:45 −05:00. |
| (c) `pcos` | 2025-10-15, **400 d** | Cycles of 34–88 d, mostly anovulatory. Monophasic BBT in °F. LH strips positive without ovulation. Negative pregnancy tests. Hirsutism and metformin as escapes. One condom failure followed by emergency contraception. Reported PCOS (onset 2019); answers: 5 periods a year, usual cycle 36–90 days. |
| (d) `minimal` | 2026-01-01, 365 d | Layer 0 only, with gaps; one period unlogged. |
| (e) `perimenopause` | 2025-11-20, 365 d | STRAW+10 late transition (cycles 20–66 d). Hot flashes and night sweats rising (SWAN). Insomnia, clots, tranexamic acid, iron. Reported perimenopausal state. |
| (f) `combined-pill` | 2026-01-05, 364 d | Combined pill all year. `pill` log with 4 missed pills and breakthrough spotting. Withdrawal bleeds starting on pill-free day 3–5. |
| (g) `near-empty` | 2026-01-01, 365 d | Breastfeeding, lactational amenorrhea, one 3-day bleed logged. |
| (h) `own-vocabulary` | 2026-02-01, 365 d | **Outside the built-ins throughout:** 5-level energy and an 8-option emotion multi-select (custom coded, app codes with labels); per-symptom severity for cramps and headache (custom coded, SNOMED Mild / Moderate / Severe); cervix position; wrist-temperature deviation (the built-in `skinTemp`); RxNorm ibuprofen 400 mg and naproxen sodium 220 mg; SNOMED and app-local symptoms ("Brain fog"); a sex escape value ("Solo sex"); a diaphragm (custom contraception interval); minute-precision sleep. |
| (i) `wellness-diary` | 2026-01-10, 365 d | **The same card used mostly for something else:** a migraine and wellness diary with migraine yes/no every day (custom boolean, SNOMED 37796009 as code), trigger multi-select, caffeine (mg), steps (LOINC 41950-7), resting heart rate (app code, because LOINC 40443-4 triggers the R4 heart-rate profile), the built-in pain score on attack days, sleep, RxNorm sumatriptan with daily magnesium and riboflavin (explicit missed doses), and only 31 Layer 0 bleeding facts. |
| (j) `calendar-only` | 2026-01-01, 365 d | **Built by `import-ics.ts`** from `calendar-sample.ts` (a Google Calendar-style export): 58 bleeding days, spotting, a "Period due?" reminder skipped, no explicit negatives, nothing logged from mid-June to late August. Coverage: bleeding `complete` / `incomplete` (summer) / `complete`. Answers: usual cycle 26–32 days, 12 periods a year. Birth year only. Shows the epidemiologist's case: the summer gap is missing data, the other gaps are real intervals. |
| (k) `smart-cup-hmb` | 2026-01-15, 365 d | Heavy menstrual bleeding measured with a smart cup: 126–244 mL of fluid per period (about 60–120 mL blood) before a myomectomy on day 196, 59–87 mL after. Clots, fatigue, pain; reported fibroids (2023) and iron-deficiency anaemia; tranexamic acid on heavy days; daily iron with missed doses; `volume complete`. |
| (l) `wearable` | 2026-03-01, 365 d | A ring: nightly skin temperature deviation (biphasic, about +0.33 °C luteal), minute-precision sleep; light manual logging (bleeding without flow, occasional cramps). Ovulation visible without BBT. |
| (m) `post-ablation` | 2026-02-01, 365 d | Endometrial ablation 2023-05 (before the window), ovaries intact: almost no bleeding (4 spotting days, explicit no-bleeding days), but biphasic BBT and cyclic breast tenderness, bloating and mood continue. Adenomyosis resolved; `bleeding complete`; answers: 0 periods a year, no period in the last year. Absent bleeding is not menopause. |
| (n) `vitals-follow-up` | 2026-01-20, 365 d | Hypertension follow-up while tracking cycles: blood pressure (85354-9, systolic and diastolic components in mm[Hg]) on about half the days, falling from about 146/94 to 130/84 as treatment takes effect; resting heart rate (8867-4) most mornings, a little higher in the luteal phase; weight (29463-7, 0.1 kg) on Mondays; daily lisinopril (RxNorm) with occasional misses; essential hypertension reported (onset 2025-09); ordinary bleeding with cramps; source app. |
| (o) `timestamped` | 2026-01-12, 365 d | **An app that timestamps every entry** (held out; designed after the time and entry coding, which were tuned on synthetic data added to power-tracker). New York offsets (−05:00, −04:00 from 8 March to 31 October) and ten days in Lisbon (+01:00) in June. BBT on waking (about 06:25 on weekdays, 08:00 at weekends), LH tests in the afternoon, mood and energy at an evening check-in, bleeding whenever the app was opened (on the first day of most periods, spotting in the morning and the flow in the evening). Symptoms at the time each was noticed: cramps in the morning and again in the evening on heavy days, a headache in the afternoon, the rest at the check-in. Pain in the morning and at the check-in in the first days of a period; ibuprofen once or twice on those days. A pregnancy test synced with seconds; two onboarding answers and the removal of a hormonal IUD (day 17) with their times. |
| (p) `bp-twice-daily` | 2026-02-02, 365 d | **Home blood pressure morning and evening** (held out; a variant of (n)). A reading at about 07:10 on most days and another at about 21:30 on three quarters of those, a little lower; resting heart rate with the morning reading; a daily antihypertensive at about 07:25 with occasional misses; Pacific offsets with daylight saving time; ordinary bleeding with cramps; essential hypertension reported. |

## 13. Measurements

From `bun report.ts`. The QR version is what one codec-reference byte plus the estimated payload needs with the dense-qr digit transport (`src/transport.ts` `toQr`); "–" means it does not fit version 40.

| sample | entries | JSON B | deflate-raw B | entropy estimate B | of which declarations B | of which identity B | QR L / M |
|---|---:|---:|---:|---:|---:|---:|---|
| power-tracker | 2,842 | 1,175,890 | 31,855 | 1,264 | 6 | 0 | 26 / 30 |
| copper-iud (named) | 695 | 258,998 | 7,615 | 341 | 1 | 14 | 12 / 14 |
| pcos | 495 | 165,991 | 5,787 | 284 | 10 | 0 | 11 / 13 |
| minimal | 62 | 19,804 | 806 | 35 | 1 | 0 | 3 / 4 |
| perimenopause | 1,435 | 500,716 | 14,575 | 679 | 6 | 0 | 18 / 21 |
| combined-pill | 631 | 217,346 | 6,499 | 243 | 1 | 0 | 10 / 12 |
| near-empty | 10 | 3,391 | 493 | 20 | 1 | 0 | 2 / 3 |
| own-vocabulary (named) | 2,226 | 850,452 | 25,844 | 1,944 | 591 | 25 | 33 / 37 |
| wellness-diary | 2,417 | 763,101 | 27,713 | 2,499 | 366 | 0 | 37 / – |
| calendar-only | 73 | 27,675 | 1,215 | 63 | 1 | 3 | 4 / 5 |
| smart-cup-hmb | 820 | 285,961 | 8,430 | 339 | 1 | 0 | 12 / 14 |
| wearable | 745 | 282,794 | 8,081 | 709 | 1 | 0 | 19 / 22 |
| post-ablation | 617 | 263,981 | 7,581 | 473 | 1 | 3 | 15 / 17 |
| vitals-follow-up | 1,046 | 487,189 | 14,356 | 765 | 75 | 0 | 19 / 23 |
| timestamped | 1,286 | 585,575 | 19,903 | 2,400 | 1 | 0 | 37 / – |
| bp-twice-daily | 1,324 | 730,219 | 22,023 | 2,946 | 62 | 0 | – / – |
| power-tracker coarsened: sleep 30 min, mood 5-pt, BBT 0.05 | | | | 1,110 | 6 | 0 | 24 / 28 |
| power-tracker coarsened: sleep 60 min, mood 3-pt, BBT 0.1 | | | | 1,017 | 6 | 0 | 23 / 26 |
| power-tracker coarsened: sleep 60 min, mood 3-pt, BBT unchanged | | | | 1,160 | 6 | 0 | 25 / 28 |
| wearable coarsened: skin temperature 0.05 | | | | 602 | 1 | 0 | 17 / 19 |
| wearable coarsened: skin temperature 0.1, sleep 15 min | | | | 370 | 1 | 0 | 13 / 15 |

Identity is estimated as a presence bit, the names as length-prefixed UTF-8, and the birth date as 18 bits (day since 1900 plus precision). An identity-free card spends 1 bit on it.

`coarsen` maps mood 7→5 points as {1, 2, 2, 4, 6, 6, 7} and 7→3 points as {2, 2, 2, 4, 6, 6, 6}. Sleep, BBT, skin temperature (0.05 / 0.1) and volume (5 / 10 mL) are rounded to the nearest step, ties up. Energy is unchanged.

### 13.1 The entropy estimate

This is an estimate, not a bound. Each category is coded on its own, day by day, with an adaptive Krichevsky–Trofimov (add-½) estimator, using the cheaper of order 0 and order 1 (context = the previous day's value). That is what an adaptive arithmetic coder achieves, learning cost included.

- **Numeric series** (BBT, skin temperature, volume, sleep, custom quantities, and each quantity component of a reading over the days it was recorded) are coded on their gcd grid, as the cheaper of direct values and day-to-day deltas. A reading with components adds its presence per day and each component's presence per reading.
- **The header** is the window and one bit for the reduced flag.
- **Context** (source name and version as UTF-8; conditions as table index, status, onset; coverage statements; answers; procedure dates as a day offset inside the window or year/month/day before it) at fixed-width cost.
- **Further entries:** per series with repeats, the count per day (KT over 0..3) and about a byte per entry.
- **Times of day:** a flag; per timed series one shared time (minutes and offset, 20 bits), or the has-time flags (KT), the minutes as a numeric series, the seconds when any and the offset changes; each timed answer or procedure 18 bits.
- **Declarations** cover each escape concept once (SNOMED and digit codes as numbers; each unknown system URI once; text codes as UTF-8), labels, and custom-series headers.
- **Not exploited:** the cycle structure across categories. A cycle-aware codec should land below these numbers.

Per-category bytes are in `bun report.ts`. For the power tracker:

| category | bytes |
|---|---:|
| BBT | 276 |
| symptoms | 205 |
| sleep | 183 |
| source app name | 29 |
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

- Years of the core cycle facts alone need 20–330 B (QR versions 2–14).
- The power tracker needs about 1.2 KB (version 25-L). Half of that is irreducible daily numbers: BBT noise at 0.01 resolution, sleep, mood and energy. Coarsening saves at most about 20%.
- Leaving the built-ins costs a fixed declaration overhead (EXPRESSIVENESS.md §4): 659 B for (h), mostly labels and app codes. Rich daily wearable numbers are the other large cost: (i)'s steps and resting heart rate.
- Neither (h) nor (i) fits a small QR. Both are representable and round-trip losslessly.
- The context features are cheap: a calendar-only year with completeness statements and two answers is 63 B (QR 4-L), a smart-cup year 339 B. Conditions cost about 2 B each, a coverage statement 3 B, an answer 1.5 B. The source app's name (about 1 B per character) is the largest of them.
- Nightly wearable temperature is as costly as BBT: about 290 B a year at 0.01 °C, 180 B at 0.05 and 130 B at 0.1.

## 14. Notes for the codec author

- **Encode exactly `normalize(m)`.** Decoding must give `stringify(toBundle(m))` byte for byte; `golden.json` pins every sample.
- **Indices of the tables and enumerations in `vocab.ts` are the codes.** The lists are append-only once shipped. The tables are `BLEEDING`, `MUCUS`, `OVULATION_TEST`, `TEST_RESULT`, `SEX`, `MOOD`, `ENERGY`, `PILL_LOG`, `MED_STATUS`, `INTERVAL_KIND`, `PROCEDURE`, `CONDITION_STATUS`, `COVERAGE_STATUS`, `COVERAGE_SERIES`, `SKIN_TEMP_KIND`, `QUESTIONS` (key order, and each coded question's answer order), `BUILTIN_SYMPTOMS`, `BUILTIN_MEDICATIONS`, `BUILTIN_CONDITIONS` and `WELL_KNOWN_SYSTEMS`.
- **Ranges:**
  - `patient`: family 1–64 chars, given ≤ 3 × 1–64 chars, birthDate YYYY / YYYY-MM / YYYY-MM-DD from 1900 to the window start;
  - `days` 1..400; start 2000-01-01..2099-12-31;
  - pain 0–10; sleep 0–1440;
  - BBT hundredths: Cel 3400–4200, [degF] 9300–10760;
  - skin temperature hundredths: deviation Cel −500..500, [degF] −900..900; absolute Cel 2500–4000, [degF] 7700–10400;
  - volume 0–500 mL; answers per `QUESTIONS` (periods per year and ages 0–100, missed periods 0–3);
  - `source.name` 1–64 and `source.version` 1–32 characters (label character rules);
  - condition onsets and procedure dates before the window: YYYY, YYYY-MM or YYYY-MM-DD from 1900; procedure dates inside the window: full dates; nothing after the window;
  - quantities: |v / 10^scale| < 10^9 with scale 0–6 (so |v| < 10^15, 15 significant digits);
  - a component code has one shape, and as a quantity one unit, on the whole card;
  - times of day: hours 00–23, minutes and seconds 00–59, offset ±00:00..±14:00 in quarter hours, never −00:00;
  - entries: any number per series per day, identical or disagreeing (each its own fact); a reading entry records at least one component;
  - concepts and labels per §4; custom series ≤ 32; intervals ≤ 256; procedures ≤ 512; facts ≤ 20,000 (a bound on work, not on Bundle size).
- **Canonical order:** MAPPING.md §3. Note the code-point order for non-SNOMED keys and the 100 × series index sub-rank for custom facts.
- **Repeats:** never deduplicate or merge. Identical entries, a set item that repeats, a condition or procedure listed twice and a question answered twice are each a fact, kept in canonical order with their ties broken by value (conditions: code, then status — none, active, resolved — then onset, unstated first; answers: day, question, time, then value: coded answers in the question's answer order with escapes after, numbers ascending).
- **Serialization:** MAPPING.md §2.
  - The six fixed displays are mandatory.
  - Labels become `display` on every coding of the concept.
  - Every fact carries `subject: {"reference":"resource:0"}`; with a source, every Observation also carries `device: {"reference":"resource:1"}`.
  - The Patient is `{"resourceType":"Patient","id":"0"}` without identity; otherwise it has `name` and/or `birthDate` and no id.
  - Numbers are printed from integers, with no trailing zeros.
  - Strings get JSON escaping of `"` and `\`, and are otherwise raw UTF-8.
- **Decimals:** a custom quantity prints v / 10^scale in shortest form. With |v| < 10^15 and scale ≤ 6 (at most 15 significant digits) this equals the plain decimal literal.
- **Validation messages:** `validate()` reports the field path and, for per-day data, the day and date (`"... (day 57, 2026-03-03)"`). Encoders should surface them. The accepted set (§6) is the contract an encoder must match exactly.
