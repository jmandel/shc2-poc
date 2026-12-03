# cycle-year: lifting Bundles and fitting cards to a size

Two tools around the cycle-year model, both experimental:

- **The lifter** (`lift.ts`) reads any FHIR R4 Bundle that says things the model can say and returns a model plus a report on every input resource. `fromBundle` in `to-bundle.ts` accepts only the exact shape `toBundle` emits; the lifter accepts the shapes real exporters produce.
- **The planner** (`plan.ts`, `steps.ts`) fits a model into a target size by named, ordered degradation steps, the way a query planner produces an explainable plan. It returns the plan, the reduced model, and the frontier from the untouched card down to the smallest reachable one.

All data used here is synthetic.

## Files

| file | what |
|---|---|
| `lift.ts` | `lift(bundle, options)` → `{ok, model, report}`; `formatReport`; the reason table `REASONS`, the allow groups `ALLOW_GROUPS`, and `MODIFIER_HANDLING` (how each R4 isModifier element is treated) |
| `equiv.ts` | `EQUIVALENCES` (the list below) and `equivalentBundles(a, b)`, which compares two Bundles modulo exactly that list |
| `steps.ts` | the step catalogue: `candidates(model, hints)`, `applyStep(model, step)`, the `PRIORITY` table, the verified `PARENTS` merges, completeness narrowing |
| `plan.ts` | `plan(model, target, hints)`, `apply(model, steps)`, `explain(result)`, QR capacity for any version, level and form, the interim reduction marker |
| `cli.ts` | `bun codecs/cycle-year/lift/cli.ts <bundle.json or model.json> --target v22-L --viewer` prints the lift report, the plan and the frontier |
| `variants.ts` | reshaped and degraded copies of a Bundle, for the tests |
| `lift.test.ts`, `plan.test.ts` | the guarantees below |

Tests: `bun test codecs/cycle-year/lift`. Two optional inputs; the tests that need them skip when they are unset:

- `CYCLE_GUIDE_EXAMPLES`: a directory holding the Period Tracking guide's generated examples. In the guide's repository: `EXAMPLE_OUT=<dir>/Bundle-period-tracking-longitudinal-example.json bun scripts/gen-example.ts` (it also writes the standalone Observation examples beside it).
- `R4_DEFINITIONS`: a directory holding `profiles-resources.json` and `profiles-types.json` from the R4 definitions (the same variable `r4-structure.ts` uses).

## Lifting a Bundle

### What is accepted

The boundary is the model (`model.d.ts`), not the shapes `toBundle` happens to write. A resource is accepted when what it says has a place in the model:

| input | becomes |
|---|---|
| a collection Bundle, a Bundle of another type (named change), or a single resource (read as a one-entry collection) | the card |
| any `fullUrl` and `id`, any entry order, references as fullUrl, `Type/id`, absolute URL, `urn:uuid`, with or without `_history`, `#id` for contained resources | resolved; ids and spelling are not carried |
| a Patient as an entry or contained in each fact (identical copies are one person) | `patient`: one name (official, else usual, else unstated use; never old, temp, anonymous or maiden), at most three given names, the birth date |
| the one Device the facts name in `Observation.device` | `source` (user-friendly name, first version) |
| the proposed `tracking-window` Observation | the window; without it, the span of the dated facts (the latest 400 days), or `options.window` |
| guide and built-in codes (bleeding, flow, pain, symptom, BBT, the proposed series codes, LOINC questions, contraception / pregnancy / lactation) | the built-in series, answers and intervals |
| several codings | the one the model knows (a built-in series code, a built-in value), else the first valid one; the others are a named change |
| any other Observation code with `valueBoolean`, `valueCodeableConcept`, `valueQuantity` (a UCUM unit) or `valueInteger` (unit `1`, named change) on one day | a custom series of that shape (one per code; the most common shape wins; at most 32, the largest kept) |
| any Observation with a coded value and a Period over several days | a custom interval (a built-in interval when the code and value are one) |
| `Coding.display` on a code from a system outside the well-known terminologies | a label (the most frequent display wins) |
| `MedicationStatement` (`medicationCodeableConcept`, or `medicationReference` to a Medication with a code) on one day | `medications` |
| `Procedure` with a code and a date (any precision before the window, a full date inside it) | `procedures` |
| `Condition` with a code | `conditions` with the stated status and onset |
| units that convert exactly: `h`, `s`, `d` to `min`; `L`, `cL`, `dL`, `cm3` to `mL`; `Cel` and `[degF]` BBT readings when the conversion is exact in hundredths | carried exactly |
| `effectiveDateTime` with a time, `effectiveInstant`, a Period within one day | that day (the date as written, in the offset given); the time is a named change, except BBT readings that all share one time and offset, which the model carries |
| several values for one series on one day | the latest by time of day; equal values are one; without distinguishing times all are left out (`options.sameDay: "exclude"` leaves them out always) |
| a flow fact without the guide's bleeding fact | the flow state (the model writes the bleeding fact; named change) |

### What is left out or refused

Every input resource ends in exactly one outcome: **exact** (carried, and `toBundle` says the same modulo the equivalence list), **changed** (carried with named changes), or **left out** (with the reason). The reason codes and their texts are `REASONS` in `lift.ts`; `formatReport` prints them with counts and examples.

Left out, with a reason: resource types with no place in the model (Practitioner, Encounter, Organization, Composition, ...); value types the model lacks (string, Range, Ratio, SampledData, time, dateTime, Period); facts without a date or value; per-day facts over several days; R4 vital-sign LOINC codes as custom series (heart rate, weight, blood pressure: the model forbids them, MAPPING.md §1); values outside a field's range; units that do not convert exactly; a second Patient; Devices no fact names, or several Devices (the model has one source); facts outside the window or before the latest 400 days; contradicting bleeding and flow facts; over a model limit.

Named changes on carried resources: elements with no place (identifier, issued, performer, note, interpretation, method, bodySite, references between resources, gender, telecom, ...), extensions, CodeableConcept.text and narrative that is not generated, extra codings, categories other than vital-signs on BBT, times of day, Periods within a day, statuses read as the nearest model value, labels in conflict, a Condition's asserter set to the person.

### What is never dropped without the caller's say

Some elements change what the rest of a resource means. Carrying the resource while ignoring them would misstate it, and leaving them out silently would hide a retraction or a qualification. The list comes from the R4 StructureDefinitions (`isModifier`), plus the elements that act the same way without the flag:

| allow group | what | when allowed |
|---|---|---|
| `retracted` | status `entered-in-error` on any resource; Condition.verificationStatus refuted / entered-in-error; a Medication entered-in-error used by a MedicationStatement | left out |
| `not-final` | Observation status other than final; MedicationStatement intended / stopped / on-hold / unknown; Procedure other than completed | left out (Observation amended / corrected: carried as final) |
| `negated` | Procedure status not-done | left out |
| `data-absent` | Observation.dataAbsentReason | left out |
| `modifier` | modifierExtension anywhere, implicitRules, Patient.active false, Patient.deceased[x], Patient.link, Condition.clinicalStatus inactive / remission | the resource left out (Patient and Condition: carried without the element) |
| `other-subject` | a subject that is not the person, Observation.focus | left out |
| `qualified` | Quantity.comparator | left out |
| `uncertain` | Condition.verificationStatus unconfirmed / provisional / differential | carried without it |

Without `options.allow` naming the group, `lift` refuses (`ok: false`, no model) and lists the blocking items. `MODIFIER_HANDLING` in `lift.ts` states the handling of every R4 isModifier element of the types the lifter reads; a test derives that list from the R4 definitions and fails if one is missing.

**Strict mode** (`options.strict`) refuses if anything would be changed or left out at all, Bundle-level elements included.

## Equivalence list

`toBundle(lift(b).model)` differs from `b` only in named changes, exclusions, and these differences, which are declared not to matter (`EQUIVALENCES` in `equiv.ts`; `equivalentBundles` applies exactly this list):

| id | difference | why it does not matter |
|---|---|---|
| E1 | entry order, JSON key order, whitespace | a collection Bundle is a set |
| E2 | resource ids, fullUrls, the spelling of references | only what a reference resolves to carries meaning |
| E3 | a Patient contained in a fact versus a separate entry | the same Patient either way |
| E4 | meta.versionId, lastUpdated, profile, source; Bundle.id, total; entry.search; narrative with status generated | server bookkeeping, conformance claims and derived text, not content |
| E5 | a fact without a subject in a one-person Bundle versus subject = that person; the identity-free Patient versus no Patient | the guide scopes a Bundle to one person; the identity-free Patient asserts nothing |
| E6 | Coding.display, version, userSelected on SNOMED CT, LOINC, RxNorm, UCUM, the guide's cycle system, the cycle-year system, ATC, ICD-10-CM, NDC (including the displays the guide fixes on Observation.code) | receivers look these up; the model forbids labels there because a label that is not an official display fails validation |
| E7 | SNOMED CT's system spelled with another scheme case | one concept |
| E8 | Quantity.unit text when system and code are UCUM; a quantity in another UCUM unit that converts exactly; trailing decimal zeros | the UCUM code is the unit; equal quantities; JSON numbers |
| E9 | `Z` versus `+00:00`; zero fractional seconds | the same instant |
| E10 | the vital-signs category on a body-temperature Observation | required by the guide and R4, always written |
| E11 | no window Observation versus one whose period is the span of the dated facts | the same window |
| E12 | for a state over days: a date versus a one-day Period; same-state Periods that overlap or touch versus their union | the same days in the same state |
| E13 | an exact duplicate resource | one fact said twice |
| E14 | a single resource versus a collection Bundle holding only it | the same content |

The lifter merges same-state intervals that overlap (the model forbids overlap), and touching ones only when one of them is a single-day fact. That keeps `lift(toBundle(m)) = m` exact for models that hold touching intervals, while consecutive daily contraception facts still become one interval.

## Guarantees and tests

- `lift(toBundle(m))` equals `normalize(m)` in strict mode, every resource exact, for the 13 personas, 120 random models and 6 random models at the limits (`randomModel` from `codec-fixtures.ts`).
- 19 variants on 15 base Bundles (9 personas, 6 random models), from `variants.ts`:
  - 9 equivalence-only reshapings (shuffled entries; `urn:uuid` fullUrls; RESTful fullUrls with relative references, `_history`, meta and generated narrative; the Patient contained in every fact; no subjects; displays added to standard codes, guide displays removed, unit text; sleep in hours and volume in L; contraception as daily facts; overlapping splits and exact duplicates). Each lifts to the same model with every resource exact, and the Bundles are equivalent.
  - 5 changes that keep the model (times of day; extensions, issued, note; alternate codings; unrelated resources and performers; flow without the bleeding fact). Each lifts to the same model, the report names the change, the Bundles are not equivalent, and strict mode refuses.
  - 5 blocking cases (entered-in-error rows; preliminary and cancelled facts; dataAbsentReason; a modifierExtension and a comparator; a second patient's fact). Each is refused, and with the matching `allow` lifts to the same model with the items left out.
  - Idempotence on every variant: `lift(toBundle(lift(b).model))` is the same model, all exact, in strict mode.
- Boundary tests: unknown codes of every value shape, valueString, a vital-sign code, same-day conflicts with and without times, bleeding/flow contradictions, BBT shared time with `Z`, unit conversions, Periods within a day and over days, over 400 days, statuses of Observation, Procedure, MedicationStatement and Condition, two Devices.
- On the guide's examples: the two Bundles are equivalent exactly when the report names no change, and the resources that differ are exactly the ones reported as changed.

## Results on the guide's examples

The guide generates one longitudinal Bundle (568 entries) and five standalone Observation examples.

| example | outcome |
|---|---|
| longitudinal Bundle | 565 resources exact, 3 changed, none left out; window 2025-12-08, 196 days, from the facts (the guide has no window Observation). Changed: the Patient (`identifier`, `name.use`), the Device (`status`, `type`), the IUD Procedure (`code.text` "Copper IUD insertion"). Bundle-level: `identifier`, `timestamp`. All 45 BBT readings share 06:45 −05:00, so the model keeps the time. The lifted card is 203 bytes, Version 10-L with the viewer link. |
| BBT example (Patient contained, `unit` "degree Celsius") | 2 resources exact |
| bleeding, symptom, pain examples | exact |
| flow example (no bleeding fact) | changed: the guide's bleeding fact is added (`layer0-added`) |

## The planner

### Targets

A target is a card byte budget, or a QR symbol: version, error-correction level, and form (bare `shc2:/`, or with the viewer link in front). A card is the codec input plus 3 bytes: the 1-byte codec reference and the 2-byte check (`src/card.ts` `pack()`). Capacity is computed from `src/qr.ts` for any level (the site's `qrfit.ts` covers level L only). Version 22-L holds 983 card bytes bare and 949 with the viewer link.

### Loss classes

The ordering is a proposal for the owner to review.

| class | name | what it loses | why it sits here |
|---|---|---|---|
| 0 | none | nothing: a label that only repeats its code (`brain-fog` / "Brain fog") | the code already says it |
| 1 | presentation | display text of app codes (the codes stay); whether an explicit "no bleeding" was entered on the flow scale's "none" option | the facts and their codes are unchanged; a receiver shows a code instead of a word |
| 2 | precision | numeric resolution (BBT and wearable temperature to 0.05 / 0.1, sleep to 15 / 30 / 60 minutes, volume to 5 / 10 mL, custom quantities to 5 or 10 × a power of ten keeping two significant digits); day, then month, of dates before the window | every fact is still there with its meaning; only its resolution falls, usually below what the measurement supports (a home thermometer's 0.01 °C, minute-exact sleep) |
| 3 | scale | ordinal scales collapsed (mood 7 → 5 → 3, energy 4 → 2, pain to none / mild / moderate / severe, flow categories to "bleeding"); codes merged into a verified parent (low back pain → backache, protected / unprotected → intercourse) | the facts stay but distinctions within them are lost, and a receiver may have used them (flow levels for heavy bleeding, pain bands for dysmenorrhea) |
| 4 | omission | the explicit negatives of a series, then a whole series, least important first | a receiver can no longer see anything about that series; absence now means "dropped", which only the marker tells |
| 5 | window | the oldest days, in whole cycles (the window moves to the next bleeding onset; 30 days when there is none) | everything in those days is gone, including the bleeding record the card exists for |

Within classes 0–3 the loss of a step is its rung on its ladder (1 for the first rung, 2 for the second, ...) times the weight of its part (its position in the priority table). Within class 4 a step's loss is the part's position, so omission follows the table strictly; the explicit negatives of a part come half a place before the part itself.

### Default priority order

`PRIORITY` in `steps.ts`, one table; least clinically important first (dropped first). `hints.priority` moves parts to the front.

| # | part | why |
|---|---|---|
| 1 | source | provenance (the exporting app); the data do not depend on it |
| 2 | energy | a 4-point self-rating with no clinical threshold |
| 3 | mood | a 7-point valence; useful for premenstrual patterns, rarely decisive |
| 4 | sleep | wellness context; large and noisy, little cycle information |
| 5 | skinTemp | a wearable's nightly temperature; overlaps BBT where both exist, device-specific |
| 6 | custom | app- or person-specific series; their meaning rests on labels a receiver may not know |
| 7 | sex | fertility context; sensitive, and rarely needed by a receiver |
| 8 | mucus | fertility-awareness sign; meaningful mainly to the person's own method |
| 9 | symptoms | premenstrual and dysmenorrhea pattern; often summarized by pain |
| 10 | ovulationTest | ovulation timing; partly recoverable from BBT |
| 11 | progesteroneTest | confirms ovulation; rare |
| 12 | bbt | biphasic pattern: ovulation and luteal length |
| 13 | medications | analgesics, tranexamic acid, iron: treatment context |
| 14 | pill | adherence explains breakthrough bleeding on the pill |
| 15 | volume | the only calibrated amount for heavy menstrual bleeding |
| 16 | pain | dysmenorrhea severity, a common reason to see a clinician |
| 17 | answers | the person's own summary answers; a few bytes |
| 18 | conditions | explain a bleeding pattern (PCOS, fibroids, ...); a few bytes |
| 19 | procedures | change what bleeding means (ablation, hysterectomy, IUD); a few bytes |
| 20 | intervals | contraception, pregnancy, lactation change what bleeding means |
| 21 | pregnancyTest | a positive test changes everything; a few bytes |
| 22 | bleeding | the guide's core fact; without it the card is not a period-tracking record |

The patient's identity is never dropped (only its birth date coarsened with history dates), and completeness statements are never dropped on their own: they are narrowed by the steps that make them untrue.

### Step catalogue

| kind | scope | parameters | class | what is lost |
|---|---|---|---|---|
| `labels` | `redundant` | – | 0 | labels equal to their code |
| `labels` | `custom:<code>`, `other` | – | 1 | display text of a custom series' code and values, or of the other app codes |
| `flow-none` | bleeding | – | 1 | "none" on the flow scale becomes plain "no bleeding" |
| `grid` | bbt, skinTemp | 5, 10 (hundredths) | 2 | resolution |
| `grid` | sleep | 15, 30, 60 (minutes) | 2 | resolution |
| `grid` | volume | 5, 10 (mL) | 2 | resolution |
| `grid` | `custom:<code>` (quantity) | 5 or 10 × 10^k, above the current resolution, at most a tenth of the typical value | 2 | resolution |
| `history` | history | month, year | 2 | day, then month, of procedures before the window, condition onsets, birth date (a date that would then overlap the window keeps its precision; procedures that become equal merge) |
| `points` | mood | 5, 3 | 3 | the `coarsen.ts` mood maps |
| `points` | energy | 2 | 3 | exhausted → low, energized → high |
| `parent` | symptoms, sex | the parent | 3 | only merges whose is-a relation is in `codes-verified.json`: 279039007 → 161891005; 63537005, 2314005 → 70256003 |
| `bands` | pain | – | 3 | 0, 1–3 → 2, 4–6 → 5, 7–10 → 8 |
| `flow` | bleeding | – | 3 | flow categories become "bleeding" (the bleeding fact stays) |
| `negatives` | bleeding, pain, sex, `custom:<code>` (boolean) | – | 4 | explicit negatives become not recorded |
| `omit` | any part on the card | – | 4 | the whole part |
| `window` | window | days cut | 5 | the oldest days, to the next bleeding onset |

The two invented steps came from where the bytes go (`cy_trace` categories). Sleep, skin temperature and custom quantities dominate the large cards, and the precision rungs take most of the way to Version 22. Explicit negatives (`no-bleeding`, pain 0, a migraine diary's "no" days) are a large share of some series; dropping them first keeps every positive fact, the ones a completeness statement is about.

### Default heuristic

Every candidate is measured by encoding the reduced model with `cycle-year.wasm`. Among candidates that save bytes, the chooser takes the lowest loss class; within it the most bytes per loss unit (class 4: the priority order). It never takes a higher class while a lower one that saves bytes is available, unless `preferWindowOverSeries` puts the window (class 5) before omission. The first step is ranked without the marker's one-time cost. A test checks the class rule on every round of the search.

The plan is the shortest prefix of the search that meets the target. The search continues past the target to the smallest reachable card; the **frontier** is every point of that path smaller than all points before it: (bytes, QR version, highest class, loss units, steps). When the target is out of reach the result says `UNREACHABLE` with the smallest card reachable under the hints.

Hints: `pin` (parts that stay exact: a series name, `custom:<code>`, `labels`, `window`), `forbid` (step ids, kinds or loss classes), `priority`, `maxLossClass`, `preferWindowOverSeries`, `marker`, `frontier: false` (stop at the target). `steps` executes an explicit plan as given; `choose(candidates, context)` replaces the heuristic with the caller's function. `apply(model, steps)` is deterministic: the plan's step list alone replays the reduced model (tested), and the CLI prints it as `--steps '…'`.

### Completeness statements

A reduced card never asserts completeness that a step broke:

- Omitting a part removes every statement about it, whatever its status.
- A `complete` statement for `all` covered the dropped part too. It is replaced by what it entails for each remaining per-day series on the card, over the days where that series has no statement of its own. Series with no data lose the statement ("I tracked X and nothing happened" is not kept).
- Shortening the window clips statements and removes those wholly in the cut.
- Dropping explicit negatives keeps `complete` statements: `complete` promises "every day on which this happened, I logged it", which concerns positive facts only.
- Precision and scale steps keep them: the facts are all still there.

### Telling that a card was reduced

The model has no field for it. Until it does, `apply` adds one coded interval over the whole window (unless `hints.marker` is false): code `https://joshuamandel.com/shc2-poc/CodeSystem/reduction|reduced`, value `…|r1:c<classes>[:o.<omitted parts>][:w<days cut>]`, for example `r1:c234:o.sleep.c3` (custom series by their index in the original card). `marker: "steps"` spells every step instead. The code system is not published, so this is an interim spelling.

The marker costs about 55 bytes (the system URL is spelled out); every measurement includes it. Class 0 steps do not add it.

## Frontiers to Version 22-L with the viewer link

949 card bytes. ◀ marks the plan.

**power-tracker**, 1,154 bytes untouched (25-L):

| point | card bytes | QR | highest class | steps added |
|---|---:|---|---|---|
| 0 | 1154 | 25-L | – | (untouched) |
| 1 | 1144 | 25-L | 2 | flow-none(bleeding); grid(sleep, 30) |
| 2 | 1105 | 24-L | 2 | grid(sleep, 60) |
| 3 | 1014 | 23-L | 2 | grid(bbt, 5) |
| 4 | 977 | 23-L | 2 | grid(bbt, 10) |
| 5 | 958 | 23-L | 3 | points(energy, 2) |
| 6 ◀ | 938 | 22-L | 3 | points(mood, 5) |
| 9 | 916 | 22-L | 3 | parent(sex), points(mood, 3), bands(pain) |
| 11 | 890 | 22-L | 4 | flow(bleeding), omit(source) |
| 14 | 646 | 18-L | 4 | omit energy, mood, sleep |
| 18 | 373 | 13-L | 4 | sex, mucus, symptoms |
| 21 | 226 | 11-L | 4 | ovulation and progesterone tests, BBT |
| 28 | 136 | 8-L | 4 | everything down to bleeding |

**own-vocabulary**, 1,573 bytes untouched (30-L):

| point | card bytes | QR | highest class | steps added |
|---|---:|---|---|---|
| 0 | 1573 | 30-L | – | (untouched) |
| 1 | 1554 | 29-L | 0 | labels(redundant) |
| 6 | 1479 | 29-L | 1 | the other labels; flow-none |
| 8 | 1207 | 25-L | 2 | sleep to 15 min, skin temperature to 0.05 °C |
| 11 | 1089 | 24-L | 2 | sleep to 60 min, skin temperature to 0.1 °C |
| 12 | 1078 | 24-L | 3 | flow(bleeding) |
| 13 | 986 | 23-L | 4 | omit(sleep) |
| 14 ◀ | 852 | 21-L | 4 | omit(skinTemp) |
| 17 | 461 | 15-L | 4 | custom emotions, energy; birth date to the year |
| 22 | 204 | 10-L | 4 | the other custom series, sex, symptoms |
| 26 | 126 | 8-L | 4 | everything down to bleeding |

**wellness-diary**, 1,862 bytes untouched (32-L):

| point | card bytes | QR | highest class | steps added |
|---|---:|---|---|---|
| 0 | 1862 | 32-L | – | (untouched) |
| 3 | 1831 | 32-L | 1 | labels (redundant, triggers, caffeine) |
| 4 | 1650 | 30-L | 2 | sleep to 15 min |
| 7 | 1186 | 25-L | 2 | steps to 5 then 500 per day, resting heart rate to 5 /min |
| 10 | 1068 | 24-L | 2 | sleep to 60 min, caffeine to 10 mg |
| 11 | 1057 | 24-L | 3 | bands(pain) |
| 12 | 959 | 23-L | 4 | omit(sleep) |
| 13 ◀ | 925 | 22-L | 4 | the migraine series' "no" days |
| 15 | 454 | 15-L | 4 | caffeine, steps |
| 19 | 137 | 8-L | 4 | triggers, resting heart rate, migraine, medications |
| 21 | 92 | 7-L | 4 | pain, bleeding |

`bun codecs/cycle-year/lift/cli.ts <file> --target v22-L --viewer` prints the full tables.

## Proposed model change

The model cannot say "this card was reduced, by these steps", and a receiver must be able to tell: after a reduction, an absent series may mean "dropped", BBT to 0.1 may not be the thermometer's resolution, and coverage was narrowed. Proposal (for the owner to decide; nothing here changes `model.d.ts`, `model.ts`, `to-bundle.ts` or the codec):

- **Model.** An optional field `reduction?: { steps: ReductionStep[] } | null` on `CycleYear`, where `ReductionStep` is `{ kind, scope, param? }` with `kind` from a closed table (the step kinds above), `scope` a series name or a custom series' code, and `param` an integer. Absent means "not reduced" (no statement), as for every other field. A card with `reduction` present asserts nothing beyond the list.
- **FHIR.** `Bundle.meta.tag` = `http://terminology.hl7.org/CodeSystem/v3-ObservationValue#SUBSETTED`, the tag FHIR uses for any view from which information has been removed (also used by the SMART Health Cards vNext draft for partial resources). Each step as one Observation (code a proposed `card-reduction`, `valueCodeableConcept` the step kind from the cycle-year CodeSystem, `component`s for scope and parameter), or, more compactly, one Observation with one component per step. `KEY_ORDER` gains `meta` and `tag`.
- **Codec.** A presence bit, a step count, and per step a kind index (4 bits), a scope (a series index or a custom series index, 5 bits) and a parameter (a small integer, a few bits): about 2 bytes per step. For the power-tracker plan above (7 steps) that is about 15 bytes, against about 55 for the interim marker. An interval in the cycle-year system, which the codec spells in a few bits, measured 10 bytes for a one-word marker.
- **Viewer.** Show "reduced" prominently, list the steps in words (`lost` texts in `steps.ts`), never infer "no bleeding" from absence on a reduced card unless a surviving `complete` statement covers the day, and show coarsened values with their grid.

## Judgment calls for review

1. **Loss class order**, in particular scale (3) before omission (4) and window (5) last. Collapsing flow categories to "bleeding" (class 3) is taken before omitting energy (class 4) by this rule; for heavy-bleeding cards a receiver may value flow levels more than a mood series. Pinning `bleeding` or `forbid: ["flow("]` changes it.
2. **The priority table**, especially custom series at position 6 as one group: a migraine diary's own series are its point, yet they are dropped before symptoms. Per-card `priority` hints fix it; a default that ranks custom series by their share of the card is possible.
3. **Pain bands write a representative value** (2, 5, 8) that the person never logged. The same is true of every grid step (coarsen.ts does it today). The marker is what keeps this honest.
4. **Dropping explicit negatives keeps `complete` statements**, by the model's definition of `complete` ("every day on which this happened, I logged it").
5. **"all complete" becomes entailed per-series statements**; statements about series with no data on the card are lost. The alternative, an `incomplete` statement for the dropped part, would put words in the person's mouth.
6. **The interim marker is on by default** and costs about 55 bytes, roughly 6% of a Version 22 code; it uses an unpublished code system under the owner's site. `marker: false` removes it and the report says the card cannot be told apart.
7. **Entered-in-error rows block by default**, as asked, although leaving out a retracted row is what a receiver should do anyway. `allow: ["retracted"]` is the expected setting for real exports.
8. **Observation amended / corrected** are blocking (`not-final`) and, when allowed, carried as final: their values are current; only the history is lost.
9. **LOINC 8310-5 is read as BBT** wherever it appears, as the guide's profile does. A fever reading coded 8310-5 would become a BBT value (several on one day: the latest is kept).
10. **Same-day conflicts keep the latest by time**; without times all are left out rather than guessing.
11. **The window from facts** is the span of the dated facts, capped to the latest 400 days. A caller who knows the export's range should pass `options.window`, since leading and trailing unrecorded days cannot be recovered from facts.
12. **Condition.asserter** is set to the person on every lifted condition (the model's conditions are what the person reports); a clinician-asserted condition is carried with a named change, not left out.
13. **Two Devices**: no source is carried, rather than attributing every fact to one of them.
14. **Intervals**: overlapping same-state Periods merge; touching ones merge only when one is a single-day fact (so the exact inverse holds and daily facts still collapse).

## Findings outside this directory

No defects found in `model.ts`, `to-bundle.ts` or `coarsen.ts` while building on them. Gaps that set the lifter's boundaries:

- The model has no way to say a card was reduced (above).
- R4 vital-sign LOINC codes cannot be custom series, so heart rate, weight or blood pressure in an incoming Bundle are left out, not carried under their own codes.
- Free text (`valueString`, notes) has no place, so an app's diary entries are left out.
- `site/shared/qrfit.ts` computes capacity at level L only; `plan.ts` has its own capacity for every level (same method).
