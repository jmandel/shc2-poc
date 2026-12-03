# cycle-year: proposal for the next model revision

Status: Phase A proposal, for agreement before anything changes. Nothing here is implemented in `model.ts`, `to-bundle.ts`, `vocab.ts`, the samples or the tests yet. One item is already implemented, as a standalone file with no model change: the calendar on-ramp (`import-ics.ts`, §7).

Every code below was looked up on tx.fhir.org on 2026-12-03, against SNOMED CT International 20260701, LOINC 2.83 and the HL7 terminology CodeSystems. Each FHIR shape marked "validated" was run through the HL7 validator, using the same setup as MAPPING.md §6. Proposed concepts go in the existing cycle-year CodeSystem.

## Summary of decisions

| # | item | model shape | FHIR | cost (rough) |
|---|---|---|---|---|
| 1 | tracking completeness | `coverage[]`: `{series, start, end, status: complete \| incomplete \| unsure}` | Observation, proposed `logging-completeness`, `effectivePeriod`; a component names the series by its own Observation.code | ≈ 3–4 B per statement |
| 2a | reported conditions | `conditions[]`: `{code: C, status?: active \| resolved, onset?: YYYY}`, with a 15-entry built-in table | **Condition**: `code`, `subject`, `asserter` = the Patient, optional `clinicalStatus`, `onsetDateTime` (year) | ≈ 1 B per built-in, + 1 B for an onset year |
| 2b | surgical history | `procedures[]` gains `date` (a FHIR date: full inside the window, any precision before it); 8 new built-in kinds | **Procedure**, as now; `performedDateTime` = the date | ≈ 2–4 B per procedure |
| 2c | age without identity | already works: `patient: {birthDate: "1990"}` | Patient with `birthDate` only (validated) | ≈ 1 B |
| 3 | measured volume | per-day `volume`: whole mL of collected fluid, 0..500 | Observation, proposed `menstrual-fluid-volume` (SNOMED 364308001 is *blood* loss, so not used), `valueQuantity` mL | ≈ 0.6–1 B per measured day |
| 4 | wearable temperature | `skinTemp`: `{kind: deviation \| absolute, unit, values}` in signed hundredths per wake day | Observation, proposed `skin-temperature-deviation` (unit K) or `nightly-skin-temperature` (Cel); not a vital-signs code | ≈ 0.6–0.8 B per night |
| 5 | source application | `source: {name, version?}` | one **Device** (`deviceName`, `version`) referenced by `Observation.device` | ≈ name + version length |
| 6 | screening answers | `answers[]`: `{question, day, value}` from a 7-question LOINC table | Observation with the question's LOINC code, effective the day answered | ≈ 2–3 B per answer |
| 7 | calendar on-ramp | done: `import-ics.ts` | – | – |
| 8 | personas j–m | described in §8 | – | – |

## 1. Tracking completeness

**Need.** An epidemiologist cannot tell a 60-day gap between bleeding onsets from a forgotten entry. The tracking window says which dates the card covers. It does not say whether the person logged everything inside it.

**Model.**

```ts
coverage: {
  series: SeriesRef;   // "bleeding" | any built-in series name | a custom series code | "all"
  start: number;       // day offsets, inclusive, inside the window
  end: number;
  status: "complete" | "incomplete" | "unsure";
}[]
```

- **What each status means.** These are statements by the person about their own logging, nothing else:
  - `complete`: "every day in this range on which this happened, I logged."
  - `incomplete`: "I did not log everything in this range", e.g. "I stopped logging in the summer".
  - `unsure`.
- **Not stated is absence.** It is not "complete".
- **One status per day.** Ranges for the same series may not overlap, so each series has at most one status on any day. A range may be any length, so "I stopped logging in the summer" is one `incomplete` statement over June–August.
- **`all`** is shorthand for every series on the card. A specific series overrides it where both apply.
- **Which series need it?**
  - **Bleeding** matters most: it decides whether a gap is amenorrhea or missing data.
  - Symptoms, pain and medications benefit too ("I only logged symptoms when I had them, and I always did").
  - The generic `series` reference covers all of them at no extra design cost. `all` makes the common case one statement.

**How it interacts with explicit negatives and the absence rule.**

- **The absence rule stays.** A day with no fact is never a negative *by itself*.
- **What `complete` permits.** For bleeding, a `complete` statement lets a viewer *infer* "no bleeding" on unlogged days inside the range. The viewer must present this as an inference from the person's statement, styled differently from logged `no-bleeding` days. It must never be turned into Layer 0 `false` facts. The Bundle carries only the statement.
- **Explicit `no-bleeding` days** stay what they are: day-level facts. They are stronger than an inference and still useful inside an `incomplete` range.
- **Inconsistency is not an error.** A logged bleeding day inside an `incomplete` range is fine. A `complete` range for symptoms with no symptom facts means "I had no symptoms in that range", which is exactly the information wanted.
- **`incomplete` and `unsure` tell a viewer not to compute** cycle lengths across the range. The epidemiologist's question is answered per gap: a long interval lying inside a `complete` bleeding range is real.

**FHIR.** One Observation per statement:

```json
{"resourceType":"Observation","status":"final",
 "code":{"coding":[{"system":"<cycle-year>","code":"logging-completeness"}]},
 "subject":{"reference":"resource:0"},
 "effectivePeriod":{"start":"2026-06-01","end":"2026-08-31"},
 "valueCodeableConcept":{"coding":[{"system":"<cycle-year>","code":"logging-incomplete"}]},
 "component":[{"code":{"coding":[{"system":"<cycle-year>","code":"logged-series"}]},
               "valueCodeableConcept":{"coding":[{"system":"https://cycle.fhir.me/CodeSystem/cycle","code":"menstrual-bleeding","display":"Menstrual bleeding"}]}}]}
```

- **The component names the series by its own `Observation.code`**: the guide's bleeding code (with its fixed display), a custom series' code, or the proposed `all-series`.
- **Codes.** No LOINC or SNOMED concept exists for a self-statement about logging completeness. Searches for "complete", "logging", "self-monitoring" and "adherence" found only medication-adherence items (LOINC 71799-1) and instrument scores. So these are proposed: `logging-completeness`, `logged-series`, `logging-complete`, `logging-incomplete`, `logging-unsure` and `all-series`.
- **Validated**: an Observation with `effectivePeriod`, a value and one component gives no errors.

**Cost.** About 3–4 bytes per statement: series ≈ 4 bits, start and end ≈ 18 bits, status 2 bits. Most cards would carry one to three.

**Viewer.**
- Shade each range on the timeline by status.
- Compute and display cycle intervals only across ranges stated `complete` for bleeding. Label other intervals "may include unlogged bleeding".
- Never colour an inferred "no bleeding" day like a logged one.

## 2. Clinical context

### 2a. Reported conditions

**Model.**

```ts
conditions: {
  code: ConceptKey;                // built-in table entry or any concept
  status?: "active" | "resolved";  // absent = not stated
  onset?: string;                  // year "YYYY" (or "YYYY-MM"), ≤ window end
}[]
```

There are no dates inside the window. These are background history, as the person reports it.

**Built-in table (15).** Ordered by how often each explains a bleeding pattern (PALM-COEIN, Munro 2011/2018, PMID 21345435 / 30198563, plus endocrine causes). All SNOMED CT, all verified active:

| # | concept | SNOMED CT | why in |
|---|---|---|---|
| 0 | Polycystic ovary syndrome | 237055002 | Ovulatory dysfunction; irregular cycles (Teede 2023, PMID 37589624). |
| 1 | Uterine leiomyoma (fibroids) | 95315005 | PALM "L"; heavy bleeding. |
| 2 | Uterine adenomyosis | 784314006 | PALM "A"; heavy, painful periods. |
| 3 | Endometrial polyp | 1237359009 | PALM "P"; intermenstrual bleeding. |
| 4 | Endometriosis | 129103003 | Dysmenorrhea and pelvic pain (ESHRE 2022, PMID 35350465). |
| 5 | von Willebrand disorder | 128105004 | Present in about 13% of women with heavy menstrual bleeding (Shankar 2004, PMID 15198765). |
| 6 | Blood coagulation disorder | 64779008 | COEIN "C", other than von Willebrand. |
| 7 | Iron deficiency anemia | 87522002 | Consequence of heavy menstrual bleeding (Mansour 2021, PMID 33247314); flags severity. |
| 8 | Hypothyroidism | 40930008 | Oligomenorrhea and heavy bleeding (Krassas 2010, PMID 20573783). |
| 9 | Hyperthyroidism | 34486009 | Hypomenorrhea and polymenorrhea (same). |
| 10 | Hyperprolactinemia | 237662005 | Oligo- and amenorrhea (Melmed 2011, PMID 21296991). |
| 11 | Premature ovarian insufficiency | 237788002 | Amenorrhea before 40 (ESHRE 2024, PMID 39660328). |
| 12 | Hypothalamic amenorrhea | 237120002 | Stress, weight and exercise amenorrhea (Gordon 2017, PMID 28368518). Also the respectful way to carry eating-disorder-related amenorrhea without naming the disorder. |
| 13 | Perimenopausal state | 161541000119104 | Explains variable cycles (STRAW+10, PMID 22344196). An 18-digit extension-namespace id, active on tx.fhir.org. |
| 14 | Postmenopausal state | 76498008 | Explains absent bleeding; any bleeding then matters. |

- **Out of the table, but available as escapes:**
  - 14304000 "Disorder of thyroid gland", a generic alternative to rows 8–9;
  - malignancy and endometrial hyperplasia (PALM "M": too sensitive and rare for a default table);
  - eating disorders (sensitive; row 12 covers the bleeding consequence);
  - diabetes and obesity (indirect);
  - sexually transmitted infection.
- **Covered elsewhere, not repeated:** pregnancy and lactation (intervals).

**FHIR.** A **Condition**:

```json
{"resourceType":"Condition","clinicalStatus":{"coding":[{"system":"http://terminology.hl7.org/CodeSystem/condition-clinical","code":"active"}]},
 "code":{"coding":[{"system":"http://snomed.info/sct","code":"95315005"}]},
 "subject":{"reference":"resource:0"},"onsetDateTime":"2019","asserter":{"reference":"resource:0"}}
```

- **R4 requires only `subject`**, plus `code` by convention.
- **The validator** gave no errors or warnings, other than `dom-6`, for a Condition with:
  - no clinicalStatus and no verificationStatus;
  - clinicalStatus and an onset year;
  - clinicalStatus, verificationStatus and a category.
  The con-3 rule (clinicalStatus required) applies only to `problem-list-item` conditions, and these carry no category.
- **Statuses, decided honestly.**
  - `clinicalStatus` only when the person stated active or resolved; absent otherwise.
  - **No `verificationStatus`.** "confirmed" would claim more than a self-report can.
  - **`asserter` = the Patient (`resource:0`).** This marks the condition as patient-reported and costs nothing on the card.
  - **No `category`.** `problem-list-item` and `encounter-diagnosis` are clinical-record categories.
- **Code system note:** 237055002 draws an information note that ovarian codes "can be on either side". This is harmless.

**Cost.** About 1 byte per built-in condition (4 bits index, 2 bits status, 1 bit onset flag), plus 1 byte for an onset year (offset from 1900). An escape costs 4–9 bytes.

**Viewer.**
- List conditions above the timeline, as "reported by the person".
- Use them to annotate patterns: heavy bleeding + fibroids; long cycles + PCOS. Never diagnose from them.

### 2b. Surgical history

**Model.**
- `procedures[]` changes from a window `day` to a **`date`**: a FHIR date string.
  - Inside the window it must be full precision, `YYYY-MM-DD`.
  - Before the window it may be `YYYY`, `YYYY-MM` or `YYYY-MM-DD`.
  - A date after the window end is an error.
- One list carries both current events and prior history, so there is no second "history" list to keep consistent.
- **New built-in kinds**, appended after the existing five, all SNOMED CT and verified:

| kind | SNOMED CT | effect on bleeding |
|---|---|---|
| hysterectomy | 236886002 | No menstrual bleeding afterwards. Ovarian function continues unless the ovaries were removed. |
| endometrial-ablation | 265060005 | Bleeding reduced or absent. Ovarian cycles continue. |
| oophorectomy (one side) | 83152002 | Usually little change. |
| bilateral-oophorectomy | 76876009 "Excision of bilateral ovaries" | Surgical menopause. |
| myomectomy | 42010004 | Fibroids removed; heavy bleeding may resolve. |
| d-and-c | 11401008 "Dilation and curettage of uterus" | Diagnostic or after pregnancy loss; short-term change. |
| polypectomy | 236884004 "Excision of uterine polyp" | Intermenstrual bleeding may resolve. |
| uterine-artery-embolization | 312138002 "Embolization of uterine artery" | Fibroid treatment; heavy bleeding reduced. |

Combinations such as hysterectomy with bilateral salpingo-oophorectomy are two entries, or one SNOMED escape (e.g. 116028008 salpingo-oophorectomy plus 236886002).

**FHIR.** As now, a Procedure with `"performedDateTime":"2021"` (or "2021-05", or a full date).
- **Validated**: year-only and year-month `performedDateTime` give no errors.
- Entry order: procedures dated before the window sort first, by date then kind (§9).

**The clinician's example.** After a hysterectomy, a year without bleeding is not menopause. A viewer that sees a hysterectomy (or ablation) must:
- suppress "amenorrhea" and "cycle length" inferences after its date;
- show "no uterus — bleeding not expected" on the timeline;
- keep showing ovarian-cycle signals (BBT, LH, symptoms, temperature deviation), since ovarian function continues unless both ovaries were removed;
- after a bilateral oophorectomy, show "surgical menopause".

**Cost.** About 1 byte for a built-in kind, plus 9 bits for an in-window day, or 1–2 bytes for a prior date (year offset, optional month and day).

### 2c. Age without identity

Confirmed: `patient: { birthDate: "1990" }` is valid in the model. The Patient is then `{"resourceType":"Patient","birthDate":"1990"}`, with no name and no id, which is valid R4 (validated). It costs about 1 byte.

- Age matters for reading the record: STRAW+10 staging, PCOS thresholds from 3 years after menarche, POI before 40.
- Recommendation: viewers show "age 36 at window start" and never the birth year by itself.

## 3. Measured menstrual volume

**Evidence.**
- **What devices report.** Smart cups such as Emm (UK launch 2026) advertise per-day and total "flow" from integrated sensors, but publish no unit or resolution. Graduated cups are marked in 5 mL steps, read by eye.
- **Clinical anchors:**
  - normal total loss is about 5–80 mL per period;
  - above 80 mL per period is the classic definition of heavy menstrual bleeding (Hallberg 1966, PMID 5922481);
  - NICE NG88 now defines it by impact instead.
- **Fluid is not all blood.** A cup collects menstrual *fluid*:
  - blood averaged 36% of it (range 2–82%; Fraser 1985, PMID 3969232);
  - about 50% in heavy losses (Fraser 2001, PMID 11704173);
  - fluid and blood volume correlate at r = 0.93.

**Model.**

```ts
volume: (number | null)[]   // per day, total menstrual fluid collected, whole mL, 0..500
```

- **Whole millilitres.** No consumer device documents sub-mL precision. A cup read by eye is 5 mL steps, and a codec detects such a grid as it does for BBT.
- **0..500.** A safe upper bound per day.
- **Per-day total, not per emptying.** Emptying times are sub-day timing, which the card does not carry. Devices sum per day.
- **Distinct from flow.** A day can have both a flow category and a volume. Neither implies the other, and a volume does not imply a Layer 0 fact. `0` is an explicit "nothing collected".

**FHIR.** An Observation with the proposed code `menstrual-fluid-volume` ("Menstrual fluid volume collected (measured)") and `valueQuantity {value, "unit":"mL", "system":UCUM, "code":"mL"}`.

- **Considered:** SNOMED 364308001 "Quantity of menstrual blood loss" (observable, verified active; `valueQuantity` in mL validates).
  - It means *blood* loss. A device reporting collected fluid would overstate blood loss about two- to three-fold, which is close but wrong.
  - If a device reports an estimated blood loss (e.g. alkaline haematin, or a device that corrects for fluid), that is a different quantity. It belongs in 364308001 as a custom quantity series.
- The proposed code's definition will say "collected fluid, including non-blood components", and cite Fraser.

**Cost.** About 0.6–1 byte per measured day: presence plus a small-alphabet value in context with flow. A heavy-bleeding year with 6 measured days per period is about 50–80 bytes.

**Viewer.**
- Plot mL per day on the bleeding days, and the per-period sum, with a reference line at 80 mL labelled "classic HMB threshold (blood loss; collected fluid is ~2× blood)".
- Show it next to the flow categories, never instead of them.

## 4. Wearable nightly temperature

**What devices export.**

| device / interface | quantity | unit, precision | night attributed to |
|---|---|---|---|
| Oura API v2 `daily_readiness.temperature_deviation` | deviation from personal baseline | °C, 2 dp in samples | `day` |
| Fitbit Web API `tempSkin.value.nightlyRelative` | deviation from baseline | °C or °F by locale | wake date |
| Garmin app | deviation from 3-night baseline | °C | night |
| Apple HealthKit `appleSleepingWristTemperature` | **absolute** wrist temperature, one sample per night (Health shows it relative to baseline) | degC | sample interval |
| Google Health API daily sleep temperature | absolute nightly, *and* baseline | °C, 2 dp | `date` |
| Whoop recovery `skin_temp_celsius` | absolute | °C | physiological cycle |

**Model.** One built-in series. Each card carries either deviations or absolute values (one device):

```ts
skinTemp: {
  kind: "deviation" | "absolute";   // deviation from the device's personal baseline, or absolute nightly skin/wrist temperature
  unit: "Cel" | "[degF]";
  values: (number | null)[];        // per wake day, signed hundredths
} | null
```

- **Deviations:** −500..+500 hundredths. **Absolute:** 2500..4000 hundredths °C (Whoop 33.7, Google 33.95–34.12).
- Attributed to the **wake day**, like sleep.
- The baseline itself is not carried. It is device-private (Oura and Garmin) or derivable (Google).

**FHIR.** An Observation with `valueQuantity`, chosen to avoid triggering the R4 body-temperature vital-signs profile:

- **Deviation:** proposed `skin-temperature-deviation`, "Nightly skin temperature deviation from personal baseline (wearable)".
  - Unit: **`K`** for a deviation, not `Cel`. In UCUM, `Cel` is an affine unit, so −0.31 Cel literally means −0.31 °C (absolute). A temperature *difference* is expressed in K (1 K = 1 °C difference). A °F device's deviation is in `[degF]` hundredths: UCUM has no Fahrenheit-difference unit; see the open questions.
- **Absolute:** proposed `nightly-skin-temperature`, "Nightly wrist/skin temperature (wearable, sleep)", in `Cel`.
  - LOINC 39106-0 "Temperature of Skin" exists, but it is nominal scale (palpation: warm, cool). The validator warns that its value "should be a CodeableConcept, not a Quantity". It is also not a sleep-aggregated measure, so it is close but wrong.
- **Both proposed codes avoid every LOINC code** for which the validator applies an R4 vital-signs profile (`R4_VITAL_SIGN_CODES`), so neither needs a `category` vital-signs.

**Cost.** About 0.6–0.8 byte per night: deltas of a few hundredths around a slowly moving mean, the same structure as BBT with a larger noise floor. A ring worn every night is about 250–300 bytes a year, roughly what BBT costs. It is the largest new item; resolution can be coarsened (`coarsen`: 0.05 or 0.1).

**Viewer.**
- Plot nightly deviation, and show its luteal rise against bleeding onsets. That is what Oura, Apple and Natural Cycles use for retrospective ovulation estimates.
- Label it "skin temperature (wearable), not basal body temperature".
- Never pool it with BBT.

## 5. Source application

**Model.** `source: { name: string; version?: string } | null`. Name 1–64 characters, version 1–32, same character rules as labels. At most one source per card.

**FHIR.** A **Device** entry right after the Patient (`resource:1`):

```json
{"resourceType":"Device","deviceName":[{"name":"Clue","type":"user-friendly-name"}],"version":[{"value":"205.0"}]}
```

- Every **Observation** carries `"device":{"reference":"resource:1"}`. This is the guide's own pattern, and its fact profile has `device` 0..1, MS.
- **Validated**: Device with deviceName and version, plus an Observation `device` reference, gives no errors.
- **MedicationStatement, Procedure and Condition have no element** that can reference a Device: `informationSource` and `asserter` do not allow it. The Device describes the source of the Observations only. That is acceptable, since the Device is also a stand-alone entry naming the card's source app.
- **Lighter alternatives considered:**
  - `meta.source` on each resource: a URI, and not part of the canonical minified form.
  - A Provenance resource targeting every entry: heavy, and it needs a target list.
  - The Device is the least heavy valid way to name the source in a way viewers already handle.

**Cost.** UTF-8 name + version + 2 bytes, about 8–15 bytes. Per-fact references cost nothing: they are implied.

**Viewer.** Show "Source: Clue 205.0" in the header.

## 6. Self-reported screening answers

**Decision: include, small.**
- These are answers a person gives, not values computed from the log. They are valuable exactly where the log is thin (a calendar-only card, a short window).
- A clinician asks them at every visit.

**Model.**

```ts
answers: {
  question: ScreeningQuestion;  // built-in table below
  day: number;                  // the day answered, inside the window
  value: number | ConceptKey;   // integer, or an answer concept
}[]
```

**Built-in questions.** All LOINC, all verified active:

| question | LOINC | value |
|---|---|---|
| usual cycle length last year | 64700-8 "On average, during the last year, how many days … typical menstrual cycle" | answers LL1227-9: <21, 21–25, 26–32, 33–35, 36–90, >90 days, "Too variable to say", "Don't know" (LA14649-0 … LA12688-0) |
| periods per year | 92656-8 "Number of menstrual periods per year" | integer, `/a` |
| periods missed in last 3 months | 65930-0 [EDDS] | integer (answer list LL1304-6) |
| period within the last year | 63889-0 [PhenX] | answer list LL361-7 |
| periods stopped permanently | 64701-6 [PhenX] | answer list LL1228-7 |
| age when periods stopped | 64702-4 [PhenX] | integer years |
| age at first period (menarche) | 63888-2 | integer years |

- **"Fewer than eight periods a year"** is not a question. It is the PCOS guideline threshold applied to 92656-8 (Teede 2023), and a viewer derives it from the answer.
- **Not carried:**
  - "Regularity" (64699-2 asks about ages 18–22 only).
  - SAMANTA. It is a 6-item scored instrument (PMID 32580622) whose items are not in LOINC; a scored instrument is out of scope.

**Cannot be mistaken for computed summaries.**
- Every answer is an Observation with the **question's** LOINC code, effective on the day it was answered.
- There is no "cycle length" Observation of any kind computed from the log; the card carries none.
- The value is an answer code or a number with the question's unit.
- A viewer labels the section "the person's answers" and shows them beside, never in place of, values it computes itself.

**Cost.** About 2–3 bytes per answer. A typical card has 0–4.

## 7. Calendar on-ramp (implemented)

`import-ics.ts` turns an iCalendar export into a cycle-year model containing only bleeding days. Tests are in `import-ics.test.ts`: 29 tests, all passing. Fixtures are in `fixtures/ics/`:

- **`google-all-day.ics`** (Google Calendar style):
  - all-day multi-day events and an emoji title;
  - a spotting day and a "heavy" period;
  - a "Period due?" prediction, which is skipped and reported;
  - a school "Period 2" class and "Tom's birthday", which are ignored.
- **`timed-recurring.ics`:**
  - TZID and UTC times, and an event ending at midnight;
  - a daily RRULE with COUNT and EXDATE, and a RECURRENCE-ID override;
  - a cancelled event, and an unsupported MONTHLY rule (first occurrence only, reported).
- **`apple-folded.ics`:** folded lines, escaped `\,` and `\;`, DURATION, UNTIL with a DATE EXDATE, a weekly COUNT, an unknown TZID (skipped), and a negated title ("No period this month").

**Guarantees, each tested:**
- only bleeding states;
- **no explicit negatives**;
- the result passes `validate` and round-trips through the Bundle;
- a chosen window clips events and counts what fell outside;
- the default window spans the matched days, capped at 400 days and keeping the latest;
- overlapping events keep the most specific state (heavy > moderate > light > bleeding > spotting) and are reported;
- open-ended recurrences are bounded and reported;
- the default title matcher is tested on 18 titles, including school periods, grace periods, "nosebleed" and "Tom".

**Rules:**
- An all-day event covers its calendar dates (DTEND exclusive).
- A timed event covers the local dates from start to end, where an end at 00:00 adds no day. "Local" means the event's TZID, or for UTC and floating times the `timeZone` option (default: X-WR-TIMEZONE, else UTC).
- A whole event's title applies to all its days.

With §1, a calendar-only card should also carry `coverage` statements, typically `bleeding: incomplete` over periods the person says they did not keep. A calendar alone cannot say whether it is complete, so the importer emits none.

## 8. New personas (implemented in Phase B)

| persona | contents | demonstrates clinically | demonstrates for compression |
|---|---|---|---|
| (j) calendar-only | Bleeding days from `google-all-day.ics`-style events over a year, no negatives, a 10-week unlogged stretch. Coverage: `bleeding complete` Jan–May, `incomplete` Jun–Aug, `complete` Sep–Dec. Birth year only. | The epidemiologist's case: the summer gap reads as missing data, not amenorrhea, and the other gaps are real cycle intervals. Answers: usual cycle length 26–32, periods per year 12. | The cheapest useful card: runs of `bleeding` with no negatives, plus a few coverage bytes. Expect about 25–35 B, QR version 3. |
| (k) heavy menstrual bleeding with a smart cup | Flow heavy on days 1–3. Measured volume per day (e.g. 35, 60, 45, 20, 8 mL, totals of 140–200 mL). Clots, fatigue. Conditions: uterine leiomyoma (onset 2023), iron deficiency anemia (active). Tranexamic acid and iron. Myomectomy partway through the year, with heavy bleeding improving after it. Source: the cup's app. | HMB with an objective measure, its cause, its consequence, its treatment, and the effect of surgery inside the window. | Volume correlates with flow and day-of-period, so it is cheap given flow. Tests the new built-in and conditions. |
| (l) wearable-centric | Nightly skin temperature deviation (ring) every night, with a biphasic luteal rise of about +0.3–0.4 K. Wearable sleep in minutes. Light manual logging: bleeding days only, a few symptoms. Source: the ring app. | Ovulation is visible without BBT; the card distinguishes skin from basal temperature. | The largest new stream. A good codec predicts it from cycle phase, and `coarsen` at 0.05/0.1 shows the trade-off. |
| (m) post-ablation, ovaries intact | Endometrial ablation in 2023 (before the window). A year of no or near-no bleeding (occasional spotting). Cyclic symptoms (breast tenderness, bloating, mood) and BBT showing ovulation continue. Condition: adenomyosis (resolved). Coverage `bleeding complete` all year. Answers: periods per year 0, periods stopped permanently: no. | Absent bleeding is not menopause: the viewer must use the surgical history and show ovarian cycles continuing. A hysterectomy variant (`seed` option) checks the "no uterus" path. | Long runs of nothing in bleeding, structured cyclic symptoms without a bleeding anchor. |

Existing personas stay, with small additions:
- (a) power-tracker gains a source app and `coverage bleeding complete`;
- (e) perimenopause gains the `perimenopausal-state` condition;
- (c) pcos gains the PCOS condition (onset year) and the "periods per year" answer.

## 9. What these additions replace or simplify (Phase B)

| existing | recommendation |
|---|---|
| `procedures[].day` (window offset) | **Replace with `date`** (FHIR date), so one list carries in-window events and prior history. The codec encodes in-window dates as offsets as now, and prior dates as year (plus optional month and day). |
| EXPRESSIVENESS "menopausal state: custom interval with an app code" | **Remove.** Perimenopausal and postmenopausal state become built-in conditions. |
| EXPRESSIVENESS "wrist/skin temperature: excluded" and the (h) persona's custom wrist-temperature series | **Replace** with the built-in `skinTemp`. (h) keeps its own vocabulary elsewhere. |
| The "a second temperature series = custom quantity" advice | Keep for other temperatures, and point to `skinTemp` for wearables. |
| `bbt.time` / `offset` | Keep. Unrelated, still needed for the guide's example. |
| Custom-series advice for HealthKit `appetiteChanges`, sleep stages and the like | Unchanged. |
| The tracking window | Keep. Coverage statements refine it; they do not replace it. |
| `report.ts` category list | Add volume, skinTemp, conditions, coverage, answers and source to the estimate. Drop nothing. |
| MAPPING ranks 1–18 | **Renumber** (nothing has been shared). The order becomes Patient; Device; window; conditions (table order, then concept order); coverage statements (by series, then start); procedures dated before the window (by date, then kind); then per-day facts by (day, rank) as now, with volume after flow and skinTemp after BBT. |

## 10. Codes

**Verified standard codes.** Looked up on tx.fhir.org on 2026-12-03, all active:

| group | codes |
|---|---|
| Conditions (SNOMED CT) | 237055002, 95315005, 784314006, 1237359009, 129103003, 128105004, 64779008, 87522002, 40930008, 34486009, 237662005, 237788002, 237120002, 161541000119104, 76498008 (and 14304000, 289903006 considered) |
| Procedures (SNOMED CT) | 236886002, 265060005, 83152002, 76876009, 42010004, 11401008, 236884004, 312138002 (and 116028008 for combinations) |
| Volume (considered) | SNOMED 364308001 Quantity of menstrual blood loss |
| Skin temperature (rejected) | LOINC 39106-0 Temperature of Skin (nominal scale; the validator warns) |
| Screening (LOINC) | 64700-8 with LL1227-9 answers, 92656-8, 65930-0, 63889-0, 64701-6, 64702-4, 63888-2 |
| Condition status | `condition-clinical` active, inactive, resolved (HL7 terminology 3.0.0) |

**Proposed** (cycle-year CodeSystem):

| code | used for |
|---|---|
| `logging-completeness`, `logged-series`, `logging-complete`, `logging-incomplete`, `logging-unsure`, `all-series` | §1 |
| `menstrual-fluid-volume` | §3; SNOMED 364308001 is blood, not collected fluid |
| `skin-temperature-deviation`, `nightly-skin-temperature` | §4; no LOINC or SNOMED quantity concept for wearable nightly skin temperature or its deviation, and LOINC 39106-0 is nominal |

## 11. Open questions for the owner

1. **Coverage granularity.** Is `complete / incomplete / unsure` enough, or should `incomplete` carry a reason ("app not used", "forgot", "device not worn")? A reason costs about 2 bits; it is not included by default.
2. **Inferring "no bleeding" from a `complete` statement** is proposed as a *viewer* behaviour, never a fact in the Bundle. Agree?
3. **Deviation unit.** `K` (UCUM-correct for a difference) or `Cel` (what implementers usually write)? Recommendation: `K` for °C devices. For °F devices, `[degF]` with a note, since UCUM has no Fahrenheit-difference unit.
4. **Device scope.** One Device per card (the app the person exported from), or one per series (e.g. ring for temperature, app for logs)? One is proposed; a per-series device costs about 1 byte per series.
5. **Screening answers.** Is the 7-question table right, or should it shrink to the two the PCOS and HMB guidelines use (periods per year, usual cycle length)?
6. **Conditions table order and size.** 15 entries, as above. Should endometriosis stay, given it explains pain rather than bleeding pattern? It is kept because dysmenorrhea is half of what the card shows.
7. **Procedure `date` before the window.** Is a year enough for prior surgery, or should a month be required for ablation and hysterectomy? Year is proposed; month is optional.

## 12. Guide reconciliation (for later)

Every addition is a new resource or code beyond the guide; none conflicts with its profiles:

- Conditions and Device are optional resources in the guide's Bundle profile. The Bundle allows any entries, and the guide already lists Device.
- Coverage statements, volume, skin temperature and answers are Observations outside the guide's concrete profiles.
- The guide could later adopt `logging-completeness` and `menstrual-fluid-volume` into its own CodeSystem. They are the two most generally useful.
