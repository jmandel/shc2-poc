# cycle-year: FHIR representation

`toBundle(model)` in `to-bundle.ts` returns the exact Bundle a cycle-year codec must emit, and `stringify(bundle)` returns its exact bytes. `fromBundle(bundle)` inverts it. The tests check `fromBundle(JSON.parse(stringify(toBundle(m))))` equals `normalize(m)` on all seven samples and on 300 random models that exercise every field, so the mapping is lossless for the model. Each sample's Bundle hash is pinned in `golden.json`.

Model semantics are in `MODEL.md`. This file covers the wire shape, the codes and the canonical form.

## 1. Bundle shape

```
Bundle  type=collection, no id/meta/timestamp/identifier
 entry[0]  resource:0  Patient (always)
 entry[1]  resource:1  Observation tracking-window (always)
 entry[2…] resource:N  one Observation, MedicationStatement or Procedure per fact, in the order of §3
```

- **The Patient is always `resource:0`.** Every fact (Observation, MedicationStatement, Procedure, including the window) has `"subject":{"reference":"resource:0"}`.
- **Identity is optional and small.** The model's `patient` carries at most a family name, up to three given names and a birth date.
  - With identity, the Patient is `{"resourceType":"Patient","name":[{"family":…,"given":[…]}],"birthDate":…}`, with each part present only if the model has it, and **no `id`**.
  - Without identity, it is exactly **`{"resourceType":"Patient","id":"0"}`**.
- **Why `id: "0"` for the identity-free Patient.**
  - A completely empty Patient fails `bdl-5` ("must be a resource unless there's a request or response"): R4 treats an element with no value or children as absent.
  - `id` is the least assertive content. It is a logical id with no clinical meaning, unlike `active: true` (which asserts the record is in active use), a name or a gender.
  - Both `id` and `active` validate cleanly; the id was chosen because it asserts nothing.
  - The id `"0"` matches the `0` of `fullUrl` `resource:0`. `resource:N` is not a RESTful URL, so R4 imposes no fullUrl/id consistency rule, and none is assumed. References always use the fullUrl.
  - A host that knows the person may replace the whole Patient.
- **No `id`, `meta`, `text`, `identifier`, `performer`, `device`, `issued` or `note`** anywhere, except the Patient's `id` above.
- `display` appears only where the guide's profiles require it (§4.1) and on labelled non-standard concepts.

### Resources by model field

| Model field | `code` | value | effective |
|---|---|---|---|
| window (`start`, `days`) | proposed `tracking-window` | none | `effectivePeriod` first..last day |
| `bleeding` | cycle `menstrual-bleeding` + display (guide Menstrual Bleeding) | `valueBoolean` | `effectiveDateTime` date |
| `bleeding` flow states, **in addition** | cycle `menstrual-flow` + display (guide Menstrual Flow) | `valueCodeableConcept` cycle `flow-*` | date |
| `pain` | LOINC 72514-3 + display (guide Numeric Pain Severity) | `valueQuantity` integer `{score}` | date |
| `symptoms`, one fact per symptom | cycle `symptom` + display (guide Symptom) | `valueCodeableConcept` SNOMED CT (or proposed `hot-flash`) | date |
| `bbt` | LOINC 8310-5 + display; `category` vital-signs + display (guide Basal Body Temperature) | `valueQuantity` `Cel` or `[degF]` | date, or `YYYY-MM-DDTHH:MM:00±HH:MM` when the series has a time |
| `mucus` | proposed `cervical-mucus` | proposed `mucus-*` | date |
| `ovulationTest` | proposed `ovulation-test` | SNOMED CT Negative / Positive / Indeterminate, proposed `estrogen-surge` | date |
| `progesteroneTest` | proposed `pdg-test` | SNOMED CT Negative / Positive / Indeterminate | date |
| `pregnancyTest` | LOINC 2106-3 | SNOMED CT Negative / Positive / Indeterminate | date |
| `sex` | SNOMED CT 364316005 | SNOMED CT 63537005 / 2314005 / 70256003, proposed `no-sexual-intercourse` | date |
| `mood` | proposed `mood-valence` | proposed `valence-*` (7) | date |
| `energy` | proposed `energy-level` | proposed `energy-*` (4) | date |
| `sleep` | LOINC 93832-4 | `valueQuantity` integer `min` | date (the wake day) |
| `pill` | proposed `contraceptive-pill-taken` | `valueBoolean` (true = taken, false = explicitly missed) | date |
| `medications`, one per (day, code) | **MedicationStatement**: `status` completed (taken) / not-taken; `medicationCodeableConcept` = the product | – | `effectiveDateTime` date |
| `intervals` contraception | LOINC 8659-5 | LOINC answer from LL4578-2 | `effectivePeriod` first..last day |
| `intervals` pregnant | LOINC 82810-3 | LOINC LA15173-0 | `effectivePeriod` |
| `intervals` lactating | LOINC 63895-7 | LOINC LA29252-6 | `effectivePeriod` |
| `procedures` | **Procedure**: `status` completed; `code` = SNOMED CT procedure (built-in kinds) or any procedure concept | – | `performedDateTime` date |
| custom interval `{code, value}` | the given code | `valueCodeableConcept` the given value | `effectivePeriod` |
| `custom` boolean series | the series code | `valueBoolean` | date |
| `custom` coded series, one fact per concept | the series code | `valueCodeableConcept` | date |
| `custom` quantity series | the series code | `valueQuantity` {value = integer × 10^-scale, unit = code = the UCUM unit} | date |

### Escapes, labels and custom series

- **Concepts.**
  - Any coding is a concept key: a bare SNOMED CT id, or `"<system>|<code>"` for every other system.
  - It is emitted as `{"system":…,"code":…}`, plus `"display"` when the model has a label for it.
  - Escape concepts can appear as symptoms, medications, and values of mucus, tests, sex, mood and energy. They can also be custom-series codes and values, and custom interval and procedure concepts.
- **Displays.**
  - The six guide-fixed displays appear only where the guide's profiles fix them: `Observation.code` of the guide's fact types, and the BBT `category`.
  - The same concepts used anywhere else carry no display. That covers an escape value, a custom code, a medication or a procedure, e.g. LOINC 8310-5 or `cycle|menstrual-bleeding` logged as a symptom.
  - `fromBundle` checks displays by position, so every model `validate` accepts maps to a Bundle and back.
  - The vital-signs category concept counts as a built-in and takes no label.
- **Labels.**
  - A label is emitted as `Coding.display` on *every* coding of that concept.
  - Built-in concepts never carry a label. The only displays on built-ins are the six the guide's patterns require.
  - `fromBundle` rejects a display on a built-in concept, and two different displays for one concept.
- **Custom series.**
  - Each has the Period Tracking Fact base shape: `status` final, `effectiveDateTime` (date), exactly one value, `subject` resource:0, no category.
  - It may not use a built-in series code. Anything with a built-in code is carried by the built-in, whose coded values accept any concept.
  - It may not use any LOINC code for which the HL7 validator applies an R4 vital-signs profile. That is the R4 ValueSet plus the 90 related codes the validator maps (`R4_VITAL_SIGN_CODES` in `vocab.ts`), for example 40443-4 "Heart rate --resting". Those profiles require the vital-signs category and a profile-specific code.
- **Quantity scale.** A custom quantity's canonical scale is the smallest that keeps every value an integer, and the number is printed in shortest form. `fromBundle` recovers the scale from the largest number of decimals present.
- **Equivalence.** Built-in pain and sleep (quantity), symptoms, mucus, tests, sex, mood and energy (coded), and the pill log (boolean) are produced by the same three renderers as custom series. For each, the facts are identical to the equivalent custom series apart from `Observation.code`. A test checks this for six of them. Bleeding/flow, BBT, the window, built-in intervals, and medications and procedures (MedicationStatement and Procedure resources) are special (EXPRESSIVENESS.md §1).

Quantities always carry `value`, `unit`, `system` (`http://unitsofmeasure.org`) and `code`, with `unit` equal to `code`. R4's body-temperature profile requires `unit`, and the same rule everywhere means one rule to implement.

### Bleeding: the guide's Layer 0/Layer 1 pairing

| Model state | Facts emitted on the day |
|---|---|
| `null` | none |
| `no-bleeding` | menstrual-bleeding `false` |
| `flow-none` | menstrual-bleeding `false`, then menstrual-flow `flow-none` |
| `bleeding` | menstrual-bleeding `true` |
| `spotting` / `light` / `moderate` / `heavy` | menstrual-bleeding `true`, then menstrual-flow `flow-spotting` / `flow-light` / `flow-moderate` / `flow-heavy` |

These are all the combinations the guide allows for one calendar day. The guide requires a Layer 0 fact whenever bleeding or explicit no-bleeding is recorded, and requires it alongside every flow fact. It also pairs flow-none with false and spotting-or-more with true. So flow without Layer 0, `true` with flow-none, and `false` with spotting-or-more are excluded; `fromBundle` and the tests reject each one. The guide also allows several timestamped facts on one day, which a day-precision card cannot carry (see MODEL.md).

### Why these shapes

- **Observation for every per-day fact and every state interval.** These are things the person observed or reported, and the guide models all of its facts this way.
- **MedicationStatement for medications.**
  - `{"resourceType":"MedicationStatement","status":"completed"|"not-taken","medicationCodeableConcept":…,"subject":{"reference":"resource:0"},"effectiveDateTime":"YYYY-MM-DD"}`.
  - R4 requires `status`, `medication[x]` and `subject` (all 1..1); nothing else is required.
  - `completed` means the person took it that day. `not-taken` is an explicitly recorded miss.
  - The product is any concept: a built-in SNOMED CT product, RxNorm, or another escape.
- **Procedure for IUD and implant insertion or removal, emergency contraception and custom procedures.**
  - `{"resourceType":"Procedure","status":"completed","code":…,"subject":{"reference":"resource:0"},"performedDateTime":"YYYY-MM-DD"}`.
  - R4 requires `status` and `subject`. `code` is 0..1 and is always emitted.
  - This matches the guide's worked example (SNOMED CT 65200003).
  - **Emergency contraception** is SNOMED CT 1372819003 "Administration of postcoital oral contraceptive". Its fully specified name carries the semantic tag *(procedure)*. A known product (ulipristal 703737005, a levonorgestrel product) can additionally be logged as a medication escape.
- **Contraceptive pill log.**
  - It is one boolean Observation per day, in the same pattern the guide uses for menstrual bleeding: the proposed code `contraceptive-pill-taken` with `valueBoolean`. Absence means not recorded.
  - It does not name the pill. The contraception interval (LOINC 8659-5 = combined or progestin-only pill) covering the day does.
  - SNOMED CT 315604002 "Missed contraceptive pill (situation)" covers only the missed case, and nothing exists for "pill taken today". The CodeSystem definition records that `false` is equivalent to 315604002.
- **Contraception, pregnancy and lactation as Observations with `effectivePeriod`.** The period is the span inside the window during which the state held.
  - LOINC 8659-5, 82810-3 and 63895-7 are point-in-time codes, so the validator adds an information-level note.
  - The alternative, one dated Observation per day, would multiply entries about 300-fold.
- **BBT** carries `category` vital-signs, as the guide and R4 vital-signs require. Like every fact, it also has `subject` resource:0, which R4 bodytemp requires.

## 2. Canonical serialization (`stringify`)

- UTF-8 JSON with no insignificant whitespace and no trailing newline.
- **Key order.** Every object's keys follow this single global order, which is FHIR's element order for every object type that occurs (Bundle, entry, Patient, HumanName, Observation, MedicationStatement, Procedure, CodeableConcept, Coding, Quantity, Period, Reference) merged without conflict. Any other key is an error.
  ```
  resourceType id type entry fullUrl resource status category coding value unit system code display
  medicationCodeableConcept subject reference effectiveDateTime effectivePeriod start end performedDateTime
  valueBoolean valueCodeableConcept valueQuantity name family given birthDate
  ```
- **Numbers** use the ECMAScript shortest round-trip form (`JSON.stringify`).
  - Pain and sleep are integers.
  - BBT is `hundredths / 100` with no trailing zeros: 3650 → `36.5`, 3700 → `37`, 9866 → `98.66`.
  - A C codec writes the integer part, then `.` and one or two fraction digits with trailing zeros removed, and no `.` when the fraction is 0.
- **Strings** use `JSON.stringify` escaping. Built-in strings are ASCII. Escape codes and labels may contain any Unicode except control characters and unpaired surrogates, so a codec must escape `"` as `\"` and `\` as `\\` and output everything else as UTF-8 unchanged.
- **Dates** are `YYYY-MM-DD`, computed with proleptic Gregorian arithmetic from the window start. A BBT time is `THH:MM:00` followed by the offset exactly as stored (`+00:00`, never `Z`).

## 3. Entry order

The order is a pure function of the normalized model:

1. `resource:0` is the Patient.
2. `resource:1` is the tracking-window Observation.
3. Every other fact follows, sorted by **(day, rank, sub-rank)**. Day is the fact's day offset, or the first day for an interval.

| rank | kind | sub-rank (within the same day and rank) |
|---|---|---|
| 1 | Procedure | index in `PROCEDURE`: iud-insertion, iud-removal, implant-insertion, implant-removal, emergency-contraception |
| 2 | interval | position in the normalized `intervals` list, sorted by (start, index in `INTERVAL_KIND`, end) |
| 3 | menstrual-bleeding | – |
| 4 | menstrual-flow | – |
| 5 | pain | – |
| 6 | symptom | canonical concept order (below) with the symptom table |
| 7 | BBT | – |
| 8 | cervical mucus | – |
| 9 | ovulation test | – |
| 10 | PdG test | – |
| 11 | pregnancy test | – |
| 12 | sexual intercourse | – |
| 13 | mood | – |
| 14 | energy | – |
| 15 | sleep | – |
| 16 | pill log | – |
| 17 | MedicationStatement (taken or not-taken) | canonical medication order: built-in table index, then SNOMED CT ids ascending numerically, then other keys in code-point order |
| 18 | custom series | 100 × (position of the series in the canonical custom list, which is sorted by code) + position of the concept in the day's set (coded) or 0 |

Concept order everywhere is: built-in table index (where a table exists), then SNOMED CT ids ascending numerically, then other concept keys in Unicode code-point order (equal to UTF-8 byte order). Custom intervals sort after built-in kinds that start the same day, by (code, value, end). Custom procedures sort after built-in kinds on the same day, by code.

`fullUrl` is `resource:<position>`.

## 4. Conformance to the Period Tracking guide

This was checked against the guide's FSH and against StructureDefinitions generated by SUSHI from a scratch copy of the guide (`input/fsh`, SUSHI 3.21.1, 0 errors).

### 4.1 Things the guide's profiles require that SMART Health Cards minification would drop

- **`display` on the fixed `code` codings is required.**
  - SUSHI turns `* code = $CycleCS#menstrual-bleeding "Menstrual bleeding"` into a `patternCodeableConcept` that includes the display. An instance without that exact display therefore fails the profile.
  - With the guide loaded, the validator reports a changed display as an error: "The pattern [system …, code menstrual-bleeding, and display 'Menstrual bleeding'] … not found".
  - The same applies to menstrual-flow ("Patient-reported menstrual flow category"), symptom ("Symptom"), 72514-3 ("Pain severity - 0-10 verbal numeric rating [Score] - Reported"), 8310-5 ("Body temperature") and the BBT category ("Vital Signs").
  - The codec must emit these six display strings exactly. Value codings carry no display.
- **BBT `category` = vital-signs** is required by the guide (1..1) and by R4's vital-signs profile. R4 bodytemp also requires `subject`, which every fact has.
- **Quantity `unit`** is required by R4's body-temperature profile.
- `id`, `text` and `meta` are not required. Bundle `timestamp` and `identifier` are Must Support only, so they are omitted.

### 4.2 Things deliberately not done

- No `meta.profile`. Conformance is checked by validating against the profiles explicitly (§6).
- No Device, because the card names no source app. The Patient carries identity only if the model has it (§1).
- No `performer`. The validator's best-practice warning is accepted.
- The guide's symptom ValueSet is a *preferred* starter set. The 21 built-in extensions and any escapes fall outside it, which is allowed and reported at information level.

## 5. Codes

### 5.1 From the guide (system `https://cycle.fhir.me/CodeSystem/cycle`; not on tx.fhir.org)

`menstrual-bleeding`, `menstrual-flow`, `symptom`, `flow-none`, `flow-spotting`, `flow-light`, `flow-moderate`, `flow-heavy`. Also from the guide:

- LOINC 72514-3 and 8310-5 and `observation-category#vital-signs`;
- the 14 SNOMED CT concepts of `CommonTrackerSymptomsVS`, which are built-in symptoms 0–13;
- SNOMED CT 65200003, from its worked example. Like the example, this mapping uses a Procedure.

All of the standard codes among these are also in the table below.

### 5.2 Standard codes, verified

Every code was looked up on 2026-12-03 with `https://tx.fhir.org/r4/CodeSystem/$lookup?system=…&code=…`:

- LOINC 2.83;
- SNOMED CT International Edition `http://snomed.info/sct/900000000000207008/version/20260701`;
- RxNorm 2026-11-24;
- ATC 2026;
- UCUM.

The table covers every built-in code and every coding used by the nine samples and the test fixtures, 104 codes in all. It also lists codes that were considered and not used: ATC G03AA/AC/AD and SNOMED 315604002.

All are active. `bun verify-codes.ts` repeats the lookups and rewrites `codes-verified.json`, which holds the full evidence: display, inactive flag, version, parents and answer lists. The tests fail if the mapping can emit a code that is not in that file, not from the guide and not in the proposed CodeSystem.

| System | Code | Display returned | Status | Used for | Evidence |
|---|---|---|---|---|---|
| LOINC | `72514-3` | Pain severity - 0-10 verbal numeric rating [Score] - Reported | active | Observation.code (pain); sample power-tracker; sample copper-iud; sample pcos; sample perimenopause; sample combined-pill; sample wellness-diary | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Floinc.org&code=72514-3) |
| LOINC | `8310-5` | Body temperature | active | Observation.code (bbt); sample power-tracker; sample copper-iud; sample pcos | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Floinc.org&code=8310-5) |
| LOINC | `2106-3` | Choriogonadotropin [Presence] in Urine | active | Observation.code (pregnancyTest); sample power-tracker; sample pcos | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Floinc.org&code=2106-3) |
| SNOMED CT | `364316005` | Sexual intercourse observable | active | Observation.code (sex); sample power-tracker; sample copper-iud; sample pcos; sample combined-pill; sample own-vocabulary | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fsnomed.info%2Fsct&code=364316005) |
| LOINC | `93832-4` | Sleep duration | active | Observation.code (sleep); sample power-tracker; sample perimenopause; sample own-vocabulary; sample wellness-diary | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Floinc.org&code=93832-4) |
| LOINC | `8659-5` | Birth control method - Reported | active | Observation.code (contraception); sample power-tracker; sample copper-iud; sample combined-pill; sample near-empty; sample own-vocabulary | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Floinc.org&code=8659-5) |
| LOINC | `82810-3` | Pregnancy status | active | Observation.code (pregnancy); sample power-tracker | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Floinc.org&code=82810-3) |
| LOINC | `63895-7` | Breastfeeding status | active | Observation.code (lactation); sample near-empty | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Floinc.org&code=63895-7) |
| SNOMED CT | `260385009` | Negative | active | ovulationTest value; progesteroneTest value; pregnancyTest value; sample power-tracker; sample pcos | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fsnomed.info%2Fsct&code=260385009) |
| SNOMED CT | `10828004` | Positive | active | ovulationTest value; progesteroneTest value; pregnancyTest value; sample power-tracker; sample copper-iud; sample pcos | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fsnomed.info%2Fsct&code=10828004) |
| SNOMED CT | `82334004` | Indeterminate | active | ovulationTest value; progesteroneTest value; pregnancyTest value; sample pcos | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fsnomed.info%2Fsct&code=82334004) |
| SNOMED CT | `63537005` | Protected sexual intercourse | active | sex value; sample power-tracker; sample pcos; sample combined-pill; sample own-vocabulary | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fsnomed.info%2Fsct&code=63537005) |
| SNOMED CT | `2314005` | Unprotected sexual intercourse | active | sex value; sample power-tracker; sample pcos; sample combined-pill | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fsnomed.info%2Fsct&code=2314005) |
| SNOMED CT | `70256003` | Sexual intercourse - finding | active | sex value; sample power-tracker; sample copper-iud | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fsnomed.info%2Fsct&code=70256003) |
| SNOMED CT | `431416001` | Menstrual cramp | active | symptom 0: Menstrual cramp; sample power-tracker; sample perimenopause; sample combined-pill; sample own-vocabulary | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fsnomed.info%2Fsct&code=431416001) |
| SNOMED CT | `161891005` | Backache | active | symptom 1: Backache | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fsnomed.info%2Fsct&code=161891005) |
| SNOMED CT | `25064002` | Headache | active | symptom 2: Headache; sample power-tracker; sample copper-iud; sample combined-pill; sample own-vocabulary | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fsnomed.info%2Fsct&code=25064002) |
| SNOMED CT | `37796009` | Migraine | active | symptom 3: Migraine; sample wellness-diary | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fsnomed.info%2Fsct&code=37796009) |
| SNOMED CT | `271681002` | Stomach ache | active | symptom 4: Stomach ache | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fsnomed.info%2Fsct&code=271681002) |
| SNOMED CT | `422587007` | Nausea | active | symptom 5: Nausea; sample power-tracker; sample combined-pill | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fsnomed.info%2Fsct&code=422587007) |
| SNOMED CT | `55222007` | Tenderness of breast | active | symptom 6: Breast tenderness; sample power-tracker | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fsnomed.info%2Fsct&code=55222007) |
| SNOMED CT | `43548008` | Mittelschmerz | active | symptom 7: Ovulation pain; sample power-tracker | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fsnomed.info%2Fsct&code=43548008) |
| SNOMED CT | `84229001` | Fatigue | active | symptom 8: Fatigue; sample power-tracker; sample copper-iud; sample pcos | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fsnomed.info%2Fsct&code=84229001) |
| SNOMED CT | `116289008` | Abdominal bloating | active | symptom 9: Abdominal bloating; sample power-tracker; sample copper-iud; sample own-vocabulary | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fsnomed.info%2Fsct&code=116289008) |
| SNOMED CT | `366979004` | Depressed mood | active | symptom 10: Depressed mood; sample copper-iud; sample pcos | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fsnomed.info%2Fsct&code=366979004) |
| SNOMED CT | `55929007` | Feeling irritable | active | symptom 11: Feeling irritable; sample power-tracker; sample copper-iud | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fsnomed.info%2Fsct&code=55929007) |
| SNOMED CT | `73595000` | Stress | active | symptom 12: Stress; sample power-tracker | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fsnomed.info%2Fsct&code=73595000) |
| SNOMED CT | `71315007` | Dyspareunia | active | symptom 13: Dyspareunia; sample copper-iud | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fsnomed.info%2Fsct&code=71315007) |
| SNOMED CT | `11381005` | Acne | active | symptom 14: Acne; sample power-tracker; sample pcos | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fsnomed.info%2Fsct&code=11381005) |
| SNOMED CT | `30473006` | Pain in pelvis | active | symptom 15: Pain in pelvis | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fsnomed.info%2Fsct&code=30473006) |
| SNOMED CT | `279039007` | Low back pain | active | symptom 16: Low back pain; sample power-tracker | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fsnomed.info%2Fsct&code=279039007) |
| SNOMED CT | `53430007` | Pain of breast | active | symptom 17: Pain of breast | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fsnomed.info%2Fsct&code=53430007) |
| SNOMED CT | `18963009` | Mood swings | active | symptom 18: Mood swings; sample power-tracker; sample perimenopause | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fsnomed.info%2Fsct&code=18963009) |
| SNOMED CT | `48694002` | Anxiety | active | symptom 19: Anxiety; sample perimenopause | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fsnomed.info%2Fsct&code=48694002) |
| SNOMED CT | `62315008` | Diarrhea | active | symptom 20: Diarrhea; sample power-tracker | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fsnomed.info%2Fsct&code=62315008) |
| SNOMED CT | `14760008` | Constipation | active | symptom 21: Constipation | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fsnomed.info%2Fsct&code=14760008) |
| SNOMED CT | `404640003` | Dizziness | active | symptom 22: Dizziness | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fsnomed.info%2Fsct&code=404640003) |
| SNOMED CT | `248132003` | Craving for food or drink | active | symptom 23: Craving for food or drink; sample power-tracker | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fsnomed.info%2Fsct&code=248132003) |
| SNOMED CT | `289532003` | Passing clots vaginally | active | symptom 24: Passing clots vaginally; sample copper-iud; sample perimenopause | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fsnomed.info%2Fsct&code=289532003) |
| SNOMED CT | `42984000` | Night sweats | active | symptom 26: Night sweats; sample perimenopause | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fsnomed.info%2Fsct&code=42984000) |
| SNOMED CT | `193462001` | Insomnia | active | symptom 27: Insomnia; sample perimenopause | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fsnomed.info%2Fsct&code=193462001) |
| SNOMED CT | `31908003` | Vaginal dryness | active | symptom 28: Vaginal dryness; sample perimenopause | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fsnomed.info%2Fsct&code=31908003) |
| SNOMED CT | `80313002` | Palpitations | active | symptom 29: Palpitations; sample perimenopause | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fsnomed.info%2Fsct&code=80313002) |
| SNOMED CT | `165232002` | Urinary incontinence | active | symptom 30: Urinary incontinence | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fsnomed.info%2Fsct&code=165232002) |
| SNOMED CT | `225038006` | Memory lapses | active | symptom 31: Memory lapses; sample perimenopause | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fsnomed.info%2Fsct&code=225038006) |
| SNOMED CT | `56317004` | Alopecia | active | symptom 32: Alopecia (hair loss) | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fsnomed.info%2Fsct&code=56317004) |
| SNOMED CT | `58436003` | Increased libido | active | symptom 33: Increased libido; sample power-tracker | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fsnomed.info%2Fsct&code=58436003) |
| SNOMED CT | `8357008` | Reduced libido | active | symptom 34: Reduced libido | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fsnomed.info%2Fsct&code=8357008) |
| SNOMED CT | `38268001` | Ibuprofen-containing product | active | medication 0: Ibuprofen-containing product; sample power-tracker; sample copper-iud | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fsnomed.info%2Fsct&code=38268001) |
| SNOMED CT | `11847009` | Naproxen-containing product | active | medication 1: Naproxen-containing product; sample pcos | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fsnomed.info%2Fsct&code=11847009) |
| SNOMED CT | `90332006` | Acetaminophen-containing product | active | medication 2: Acetaminophen-containing product; sample perimenopause | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fsnomed.info%2Fsct&code=90332006) |
| SNOMED CT | `34364009` | Mefenamic acid-containing product | active | medication 3: Mefenamic acid-containing product | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fsnomed.info%2Fsct&code=34364009) |
| SNOMED CT | `109006003` | Tranexamic acid-containing product | active | medication 4: Tranexamic acid-containing product; sample perimenopause | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fsnomed.info%2Fsct&code=109006003) |
| SNOMED CT | `30729008` | Iron-containing product | active | medication 5: Iron-containing product; sample perimenopause | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fsnomed.info%2Fsct&code=30729008) |
| SNOMED CT | `6247001` | Folic acid-containing product | active | medication 6: Folic acid-containing product; sample power-tracker | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fsnomed.info%2Fsct&code=6247001) |
| LOINC | `LA137-2` | None | active | interval value: none; sample power-tracker | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Floinc.org&code=LA137-2) |
| LOINC | `LA27908-5` | Combined oral contraceptive pills | active | interval value: combined-pill; sample combined-pill | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Floinc.org&code=LA27908-5) |
| LOINC | `LA27909-3` | Progestin only contraceptive pills | active | interval value: progestin-pill | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Floinc.org&code=LA27909-3) |
| LOINC | `LA16581-3` | Contraceptive patch | active | interval value: patch | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Floinc.org&code=LA16581-3) |
| LOINC | `LA27911-9` | Vaginal ring | active | interval value: ring | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Floinc.org&code=LA27911-9) |
| LOINC | `LA27907-7` | Injectables | active | interval value: injection | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Floinc.org&code=LA27907-7) |
| LOINC | `LA27901-0` | Implantable rod | active | interval value: implant | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Floinc.org&code=LA27901-0) |
| LOINC | `LA27902-8` | IUD with Progestin | active | interval value: hormonal-iud | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Floinc.org&code=LA27902-8) |
| LOINC | `LA27903-6` | IUD copper | active | interval value: copper-iud; sample copper-iud | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Floinc.org&code=LA27903-6) |
| LOINC | `LA27904-4` | IUD unspecified | active | interval value: iud-unspecified | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Floinc.org&code=LA27904-4) |
| LOINC | `LA27912-7` | Male condom | active | interval value: condom; sample copper-iud | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Floinc.org&code=LA27912-7) |
| LOINC | `LA27918-4` | Fertility awareness-based methods | active | interval value: fertility-awareness; sample power-tracker | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Floinc.org&code=LA27918-4) |
| LOINC | `LA27919-2` | Lactational amenorrhea method | active | interval value: lactational-amenorrhea; sample near-empty | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Floinc.org&code=LA27919-2) |
| LOINC | `LA15173-0` | Pregnant | active | interval value: pregnant; sample power-tracker | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Floinc.org&code=LA15173-0) |
| LOINC | `LA29252-6` | Currently breastfeeding | active | interval value: lactating; sample near-empty | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Floinc.org&code=LA29252-6) |
| SNOMED CT | `65200003` | Insertion of intrauterine contraceptive device | active | procedure: iud-insertion; sample copper-iud | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fsnomed.info%2Fsct&code=65200003) |
| SNOMED CT | `1263416007` | Removal of intrauterine contraceptive device | active | procedure: iud-removal | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fsnomed.info%2Fsct&code=1263416007) |
| SNOMED CT | `169553002` | Implantation of subcutaneous contraceptive | active | procedure: implant-insertion | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fsnomed.info%2Fsct&code=169553002) |
| SNOMED CT | `301807007` | Removal of subcutaneous contraceptive implant | active | procedure: implant-removal | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fsnomed.info%2Fsct&code=301807007) |
| SNOMED CT | `1372819003` | Administration of postcoital oral contraceptive | active | procedure: emergency-contraception; sample pcos | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fsnomed.info%2Fsct&code=1372819003) |
| UCUM | `{score}` | {score} | valid | built-in Quantity unit; sample power-tracker; sample copper-iud; sample pcos; sample perimenopause; sample combined-pill; sample wellness-diary | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Funitsofmeasure.org&code=%7Bscore%7D) |
| UCUM | `Cel` | Cel | valid | built-in Quantity unit; sample power-tracker; sample copper-iud; sample own-vocabulary | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Funitsofmeasure.org&code=Cel) |
| UCUM | `[degF]` | [degF] | valid | built-in Quantity unit; sample pcos | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Funitsofmeasure.org&code=%5BdegF%5D) |
| UCUM | `min` | min | valid | built-in Quantity unit; sample power-tracker; sample perimenopause; sample own-vocabulary; sample wellness-diary | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Funitsofmeasure.org&code=min) |
| SNOMED CT | `34363003` | Pruritus of vagina | active | sample power-tracker | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fsnomed.info%2Fsct&code=34363003) |
| SNOMED CT | `399939002` | Hirsutism | active | sample pcos | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fsnomed.info%2Fsct&code=399939002) |
| SNOMED CT | `109081006` | Metformin-containing product | active | sample pcos | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fsnomed.info%2Fsct&code=109081006) |
| SNOMED CT | `57676002` | Pain of joint | active | sample perimenopause | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fsnomed.info%2Fsct&code=57676002) |
| LOINC | `LA27913-5` | Diaphragm or cervical cap | active | sample own-vocabulary | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Floinc.org&code=LA27913-5) |
| SNOMED CT | `68962001` | Muscle pain | active | sample own-vocabulary | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fsnomed.info%2Fsct&code=68962001) |
| SNOMED CT | `255604002` | Mild | active | sample own-vocabulary; test fixture escape | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fsnomed.info%2Fsct&code=255604002) |
| RxNorm | `197805` | ibuprofen 400 MG Oral Tablet | active | sample own-vocabulary | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fwww.nlm.nih.gov%2Fresearch%2Fumls%2Frxnorm&code=197805) |
| SNOMED CT | `24484000` | Severe | active | sample own-vocabulary; test fixture escape | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fsnomed.info%2Fsct&code=24484000) |
| SNOMED CT | `6736007` | Moderate severity | active | sample own-vocabulary; test fixture escape | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fsnomed.info%2Fsct&code=6736007) |
| RxNorm | `849574` | naproxen sodium 220 MG Oral Tablet | active | sample own-vocabulary | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fwww.nlm.nih.gov%2Fresearch%2Fumls%2Frxnorm&code=849574) |
| SNOMED CT | `422400008` | Vomiting | active | sample own-vocabulary | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fsnomed.info%2Fsct&code=422400008) |
| RxNorm | `198741` | magnesium oxide 400 MG Oral Tablet | active | sample wellness-diary | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fwww.nlm.nih.gov%2Fresearch%2Fumls%2Frxnorm&code=198741) |
| LOINC | `41950-7` | Number of steps in 24 hour Measured | active | sample wellness-diary | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Floinc.org&code=41950-7) |
| UCUM | `/d` | /d | valid | sample wellness-diary | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Funitsofmeasure.org&code=%2Fd) |
| UCUM | `mg` | mg | valid | sample wellness-diary | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Funitsofmeasure.org&code=mg) |
| UCUM | `/min` | /min | valid | sample wellness-diary | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Funitsofmeasure.org&code=%2Fmin) |
| RxNorm | `313161` | sumatriptan 50 MG Oral Tablet | active | sample wellness-diary | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fwww.nlm.nih.gov%2Fresearch%2Fumls%2Frxnorm&code=313161) |
| RxNorm | `1368932` | riboflavin 400 MG Oral Tablet | active | sample wellness-diary | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fwww.nlm.nih.gov%2Fresearch%2Fumls%2Frxnorm&code=1368932) |
| SNOMED CT | `143661000119109` | Non-menopausal hot flash | active | test fixture escape | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fsnomed.info%2Fsct&code=143661000119109) |
| SNOMED CT | `703737005` | Ulipristal-containing product | active | test fixture escape | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fsnomed.info%2Fsct&code=703737005) |
| ATC | `G03AA` | Progestogens and estrogens, fixed combinations | active | considered for pill coding (not used) | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fwww.whocc.no%2Fatc&code=G03AA) |
| ATC | `G03AC` | Progestogens | active | considered for pill coding (not used) | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fwww.whocc.no%2Fatc&code=G03AC) |
| ATC | `G03AD` | Emergency contraceptives | active | considered for pill coding (not used) | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fwww.whocc.no%2Fatc&code=G03AD) |
| SNOMED CT | `315604002` | Missed contraceptive pill | active | considered for missed pill (not used) | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fsnomed.info%2Fsct&code=315604002) |

Notes on choices:

- **LOINC answers as values.**
  - 8659-5's own answer list (LL353-4, "ART_4_Family planning") is too coarse: "Injectable/implantable hormone" and "Intrauterine device" do not separate copper from hormonal IUDs.
  - The values therefore come from LL4578-2. That is the list LOINC attaches to the HL7 Family Planning (FPAR) questions 86649-1 and 86651-7, which are birth control method at intake and at exit.
  - The alternative was the SNOMED CT "Uses … contraception" findings (448962006 copper IUD, 449038007 hormone-releasing IUD, 268458002 combined oral, 445375000 does not use contraception, and others). They are exact as well. The LOINC answers were chosen because a question/answer pair under one LOINC code is the pattern FPAR uses.
- **Contraceptive pills are not medications.** LOINC answer-list values (LA27908-5 and the others) are answers to the "birth control method" question. They appear only as values of the 8659-5 interval Observation, never as a medication code.
  - The daily pill log is a separate boolean series (§1).
  - Also considered for a pill medication code: the ATC classes G03AA "Progestogens and estrogens, fixed combinations", G03AC "Progestogens" and G03AD "Emergency contraceptives". All verified active on tx.fhir.org (`$lookup?system=http://www.whocc.no/atc&code=G03AA`, ATC 2026), but they are class-level and say nothing about a specific pill.
  - SNOMED CT International has only ingredient-specific products, for example 779205005 "Ethinyl estradiol and levonorgestrel only product in oral dose form". An app that knows the product can still log it as a medication escape.
- **Emergency contraception** is a procedure-history Observation with SNOMED CT 1372819003 (§1). A known product (703737005 ulipristal, or a levonorgestrel product) may additionally be logged as a medication escape.
- **Medication codes** are SNOMED CT products only, from the built-in table or escapes. They are emitted as MedicationStatement `medicationCodeableConcept`, with status `completed` (taken) or `not-taken` (§1).
- **Pregnancy test.** 2106-3 "Choriogonadotropin [Presence] in Urine" describes exactly what a home test measures. The values are the SNOMED CT qualifiers Negative, Positive and Indeterminate, as used for presence tests.
- **Sexual activity.** 364316005 is an observable entity, used as Observation.code. Its findings are the values: 63537005 protected, 2314005 unprotected, and 70256003, their common parent, when protection is not recorded.
- **Sleep.** 93832-4 "Sleep duration" is unqualified (main sleep vs total). The model attributes it to the wake day.

### 5.3 Proposed codes (`https://joshuamandel.com/shc2-poc/CodeSystem/cycle-year`, `CodeSystem-cycle-year.json`)

The URL is the constant `CYCLE_YEAR_CS` in `vocab.ts`. The CodeSystem is `experimental: true` with `content: complete`, and `make-codesystem.ts` writes it.

| Code | Use | Why no standard code fits (searched on tx.fhir.org: `ValueSet/$expand?url=http://loinc.org/vs` and `…?url=http://snomed.info/sct?fhir_vs` with `filter=`) |
|---|---|---|
| `tracking-window` | Observation.code for the shared date range | No concept for "the date range covered by this patient-generated export". LOINC 49033-4 "Menstrual history - Reported" is a history panel, not a coverage window. The window is needed so that a trailing run of empty days reads as "not recorded" and so the model round-trips. |
| `cervical-mucus` + `mucus-dry/-sticky/-creamy/-watery/-egg-white` | self-observed mucus | LOINC 10570-0 "Consistency of Cervical mucus" and 79333-1 "Viscosity … Qualitative" are laboratory specimen properties. Their answer list LL2446-4 (viscous, mildly viscous, slightly viscous, watery, liquified) cannot say "dry" or "egg white". SNOMED CT has vaginal-discharge findings (289553007 creamy, 289549005 watery) but no fertility-awareness mucus categories. Those would be close but wrong. |
| `ovulation-test` (+ value `estrogen-surge`) | home LH test | LOINC has only quantitative lutropin in urine (15079-7 [Units/volume], 111244-0 [Measurement]). "Lutropin [Presence] in Urine" does not exist. The negative, positive and indeterminate values are SNOMED CT. Only the HealthKit `estrogenSurge` result ("high fertility" on combined monitors) needed a proposed value. |
| `pdg-test` | home PdG test | LOINC has only quantitative pregnanediol (2833-2, 110593-1, 15091-2), with no presence test for pregnanediol glucuronide. |
| `no-sexual-intercourse` | explicit "didn't have sex" | Searches found only 102956007 "Non-consummation of sexual intercourse" (a marital/diagnostic concept), 162171002 "Currently not sexually active" (a status, not a day) and the LOINC PhenX survey answer LA14635-9. None means "no intercourse on this day". |
| `mood-valence` + 7 `valence-*` | daily mood | LOINC has instrument-specific mood items (MDQ, MFQ, CMS assessments). Nothing is a generic daily valence rating. HealthKit's 7-point valence is the model's source. |
| `energy-level` + 4 `energy-*` | daily energy | LOINC 65515-9 (QIDS, past 7 days) and 69731-8 (PHQ, past 4 weeks) are instrument items with other time frames and answer lists. |
| `contraceptive-pill-taken` | daily pill log, `valueBoolean` | SNOMED CT 315604002 "Missed contraceptive pill (situation)" covers only the missed case, and there is no concept for "pill taken". One boolean fact with one code mirrors the guide's menstrual-bleeding pattern (§1). |
| `hot-flash` | symptom (built-in 25) | SNOMED CT International has only cause-specific concepts. 198436008 "Menopausal flushing" and 427368007 "Climacteric flushing" assert a menopausal cause. 143661000119109 "Non-menopausal hot flash" asserts the opposite, and 439407002 is drug-caused. The parent 238810007 "Flushing" is a skin sign without the heat sensation. A tracker does not know the cause. A producer that does can send 198436008 as an escape. |

## 6. Validation

### 6.1 HL7 FHIR validator

Downloading `validator_cli.jar` was not attempted. The HL7 IG Publisher jar (v3.0.9) contains `org.hl7.fhir.validation.ValidationEngine`. `hl7-validate/Validate.java` (about 40 lines, run with `java -cp publisher.jar Validate.java`) drives it, with the R4 core package from the local cache and terminology from `https://tx.fhir.org`. `bun hl7-validate/run.ts` validates every sample twice:

| pass | loaded | result, all nine samples |
|---|---|---|
| base | R4 core, `CodeSystem-cycle-year.json` (as a receiver that knows it) | **0 errors** |
| guide | plus the guide's StructureDefinitions, CodeSystem and ValueSets; a validation-only copy with `meta.profile` on the Bundle (period-tracking-bundle) and on each Layer 0/1 fact | **0 errors** |

Warnings, all expected:

- `dom-6`: no narrative.
  - This is the **only** issue the validator raises on the Patient (both forms), the MedicationStatements and the Procedures.
  - It raised no best-practice warning about a missing `performer`, `subject` or `informationSource` on those three resource types.
- "all observations should have a performer". This applies to Observations only.
- `{score}`: UCUM annotation advice. The unit is mandated by the guide.
- "A definition for CodeSystem … could not be found":
  - the app code systems of samples (h) and (i);
  - in the base pass only, the guide's cycle system.

Information-level notes:

- the validator applied R4 bodytemp to 8310-5;
- point-in-time LOINC codes (8659-5, 82810-3, 63895-7) used with a period;
- LOINC 41950-7 (steps, a 24-hour collection) used with a single date;
- symptoms outside the guide's preferred starter ValueSet.

**Other runs:**

- **A limits-maximal random model** (32 custom series, 64 concepts per day, 255-character `urn:` systems, 128-character codes and 200-character labels containing `"`, `\`, `|`, non-ASCII and an emoji, quantities ±2³¹−1 at scale 6): **0 errors**.
- **Negative controls** produced the expected errors:
  - an invented SNOMED CT code (unknown code);
  - an invented LOINC answer;
  - a flow code outside the required ValueSet;
  - a changed display on menstrual-bleeding (pattern failure).

**Validity findings that shaped the model.** Each was found by running the validator:

1. **The empty Patient** `{"resourceType":"Patient"}` fails `bdl-5`.
   - Without identity the Patient is `{"resourceType":"Patient","id":"0"}`. `{"resourceType":"Patient","active":true}` also validates, but asserts more.
   - With identity it is name and/or birthDate (§1).
2. **BBT without a subject fails R4 bodytemp**, and R4 `MedicationStatement.subject` and `Procedure.subject` are 1..1. The Patient therefore always exists, and every fact references it as `resource:0`.
3. **The validator applies R4 vital-signs profiles to about 90 LOINC codes,** not just the 13 in the R4 ValueSet. For example, 40443-4 "Heart rate --resting" triggers the heart-rate profile (347 errors on a year of daily resting heart rate). Custom series and intervals may not use any of these codes (`R4_VITAL_SIGN_CODES`, taken from the validator's own `BasePolicyAdvisorForFullValidation`).
4. **Code systems under example.org (and example.com) are an error**: "Example URLs are not allowed in this context". The samples' fictitious app systems therefore use the reserved `.invalid` TLD.
   - The proposed concepts are therefore at **`https://joshuamandel.com/shc2-poc/CodeSystem/cycle-year`**, where the CodeSystem JSON is served.
   - Validated *without* `CodeSystem-cycle-year.json` loaded (a receiver that has never seen it), the combined-pill year gives **0 errors** and 541 warnings "A definition for CodeSystem 'https://joshuamandel.com/shc2-poc/CodeSystem/cycle-year' could not be found, so the code cannot be validated". The near-empty year gives 0 errors and 1 such warning.
   - With the CodeSystem loaded, all nine samples give 0 errors in both passes.
5. **A label on a SNOMED CT, LOINC or RxNorm concept that is not an official display is a "Wrong Display Name" error.** Labels are therefore allowed only for concepts outside the well-known terminologies; receivers look those displays up.

### 6.2 Offline structural checker

`r4-structure.ts` checks every Bundle against the R4 StructureDefinitions in `specs/fhiredaction-studio/fhir/.cache/profiles-{resources,types}.json`. It runs in the test suite, where all samples and 30 random models pass.

It **establishes**:

- every property is an R4 element of its resource or data type (choice types resolved);
- arrays versus single values match max cardinality;
- required elements are present;
- primitives match the R4 regexes;
- there are no empty objects, arrays or strings.

It does **not** establish anything about:

- invariants (it misses `bdl-5`);
- bindings or terminology;
- profiles, patterns or fixed values;
- references.

§6.1 covers those.
