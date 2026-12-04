# cycle-year: lifting Bundles and fitting cards to a size

Two tools around the cycle-year model, both experimental:

- **The lifter** (`lift.ts`) reads any FHIR R4 Bundle that says things the model can say and returns a model plus a report on every input resource. `fromBundle` in `to-bundle.ts` accepts only the exact shape `toBundle` emits; the lifter accepts the shapes real exporters produce.
- **The planner** (`plan.ts`, `steps.ts`) fits a model into a target size by named, ordered degradation steps, the way a query planner produces an explainable plan. It returns the plan, the reduced model (marked `reduced`), and the frontier from the untouched card down to the smallest reachable one. The plan is the sender's record; the card itself says only that it was reduced.

All data used here is synthetic.

## Files

| file | what |
|---|---|
| `lift.ts` | `lift(bundle, options)` → `{ok, model, report}`; `formatReport`; the reason table `REASONS`, the allow groups `ALLOW_GROUPS`, and `MODIFIER_HANDLING` (how each R4 isModifier element is treated) |
| `equiv.ts` | `EQUIVALENCES` (the list below) and `equivalentBundles(a, b)`, which compares two Bundles modulo exactly that list |
| `steps.ts` | the step catalogue: `candidates(model, hints)`, `applyStep(model, step)`, the `PRIORITY` table, the verified `PARENTS` merges, completeness narrowing |
| `plan.ts` | `plan(model, target, hints, run)`, `apply(model, steps)`, `explain(result)` and `explainRows(result)`, `pointModel`, QR capacity for any version, level and form, the codec as a dependency (`Codec`, `moduleEncoder`, `cardBytes`) |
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
| a Patient as an entry or contained in each fact (identical copies are one person) | `patient`: one name without a `use` (a name with a use is never carried: the use is a modifier; see below), at most three given names, the birth date |
| the one Device the facts name in `Observation.device`, without a `status` | `source` (user-friendly name, first version) |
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
| an R4 vital-sign code (heart rate, respiratory rate, SpO2, height, head circumference, weight, BMI, oral or other site temperatures, and the validator's other related codes), with or without the vital-signs category | a custom series (the model writes the category). A code with its own R4 profile takes that profile's unit: as given, or converted exactly (`{beats}/min`, `/s`, `/h` → `/min`; a fraction `1` → `%`; `m`, `mm` → `cm`; `[ft_i]` → `[in_i]`; `mg` → `kg` or `g`; `[oz_av]` → `[lb_av]`; `kg.m-2` → `kg/m2`) |
| an Observation with `component[]` and no value of its own (blood pressure 85354-9, a vitals panel 85353-1 with components, an app's multi-part check-in) | a components series: each component a boolean, a concept or a quantity (`valueInteger` as unit `1`); one shape and one unit per component code across readings (others convert exactly or are dropped from their reading); in a vital-sign series the quantity components take the R4 vitals units, and 85354-9's 8480-6 / 8462-4 take `mm[Hg]` (`cm[Hg]` converts) |
| a reading that lacks one blood-pressure component | carried as it is (the model allows it; MAPPING.md §1 notes it then does not conform to the bp profile) |
| Bundle.meta.tag SUBSETTED (v3-ObservationValue) | `reduced: true`, exact (any loss in the lift also sets it, below) |
| SUBSETTED on one resource | `reduced: true`, a named change (the model's flag is card-wide) |
| LOINC 8310-5 | BBT, as MODEL.md §5 defines it; several different temperatures on one day are left out (below) |
| `effectiveDateTime` with a time, `effectiveInstant`, a Period within one day | that day (the date as written, in the offset given); the time is a named change, except BBT readings that all share one time and offset, which the model carries |
| several values for one series on one day | the latest by time of day; equal values are one; without distinguishing times all are left out (`options.sameDay: "exclude"` leaves them out always) |
| a flow fact without the guide's bleeding fact | the flow state (the model writes the bleeding fact; named change) |

### What is left out or refused

Every input resource ends in exactly one outcome: **exact** (carried, and `toBundle` says the same modulo the equivalence list), **changed** (carried with named changes), or **left out** (with the reason). The reason codes and their texts are `REASONS` in `lift.ts`; `formatReport` prints them with counts and examples.

Left out, with a reason: resource types with no place in the model (Practitioner, Encounter, Organization, Composition, ...); value types the model lacks (string, Range, Ratio, SampledData, time, dateTime, Period); facts without a date or value; per-day facts over several days; values outside a field's range; units that do not convert exactly; a second Patient; Devices no fact names, or several Devices (the model has one source); facts outside the window or before the latest 400 days; contradicting bleeding and flow facts; over a model limit.

Vital signs and components, left out:

| input | reason |
|---|---|
| a code with its own profile in a unit that is neither allowed nor converts exactly (weight in `[stone_av]`, BP components in `kPa`) | `unit`, or `profile-component` for a blood-pressure component |
| a profiled code in the wrong shape (heart rate as a coded value, blood pressure as a single quantity, weight as components) | `vital-sign-profile` |
| blood pressure with a value of its own beside its components | `value-and-components` |
| a blood-pressure component the model cannot carry (unsupported value type, no value, a unit that does not convert) | `profile-component`: the whole reading, since a lone systolic or diastolic carried from a damaged reading would mislead |
| another reading's component of an unsupported type or unit | `component-dropped`: that component only; the rest of the reading is carried (named change) |
| more than 16 components in a reading, or the same component twice | `limit`, `malformed` |
| a vitals panel 85353-1 with only `hasMember` | `no-value` (the members are carried as their own series) |
| several different 8310-5 temperatures on one day | `several-temperatures` (all of that day's): a basal series has one waking reading a day, 8310-5 can only be BBT in the model, and taking the latest of a fever log as a basal value would mislead |
| a vital-sign code as a state over days | `vital-sign-code` (the model's intervals may not use them) |

Named changes on carried resources: elements with no place (identifier, issued, performer, note, interpretation, method, bodySite, references between resources, gender, telecom, ...), extensions, CodeableConcept.text and narrative that is not generated, extra codings, categories other than vital-signs on BBT, times of day, Periods within a day, statuses read as the nearest model value, labels in conflict, a Condition's asserter set to the person.

### When the lifted card is reduced

Reduced is reduced: `lift` sets `reduced: true` on the model (Bundle tag SUBSETTED) whenever the report holds anything that loses information, besides when the input carries the tag. `LOSES` in `lift.ts` classifies every reason code as losing or not, in one table; the report sets `loss` on every note and every resource, `report.loses` for the whole lift, and `report.losing` counts the losing resources, Bundle-level items and reasons, so a caller can show exactly which items caused the flag. `formatReport` and the CLI print the line `reduced: yes, because the lift lost information: …` with those counts.

- **Not losing:** the differences on the equivalence list (E1–E15) and exact unit conversions are not reported at all. Eight named changes are reported but lose nothing the input said: `period-to-day` (a Period of dates within one day; any times are reported as `time-dropped`), `value-as-quantity`, `layer0-added`, `device-attributed`, `asserter-added`, `unit-assumed`, `medication-inlined` and `window-inferred`, and the exclusion `medication-resource` (its code is carried; anything else it held is reported as `element-dropped`).
- **Losing:** every exclusion, every blocking reason the caller allowed (the item, or for a name with a use that name, is then left out), and every other named change: times of day, elements, extensions, text, extra codings, categories, rounding, same-day duplicates and superseded values, clipped periods, labels, names, birth dates, onsets, Bundle elements, a Bundle of another type, components, and SUBSETTED on one resource.
- **Most real exports will be flagged.** An app's Bundle nearly always carries something the model has no place for: an identifier, a timestamp, a narrative, a time of day. That is the intended meaning: the card is not everything the sender had. The guide's own longitudinal example is flagged (below).
- No option hides a loss. A caller that has told the receiver by other means may clear `reduced` on the returned model itself.
- `lift(toBundle(m))` loses nothing, so an unreduced model stays unreduced. Lifting the returned card again sees the tag, keeps `reduced`, and reports no further loss (idempotence). Strict mode refuses on any change, as before; it never returns a flagged model.

### Modifier elements are always preserved

Some elements change what the rest of a resource means: the R4 StructureDefinitions mark them `isModifier`, and a few others act the same way. The rule: a resource is never carried with a modifier element stripped or rewritten. When the model cannot hold the modifier's value, the lift refuses by default, naming the element and the value (for example `Device.status = active`). When the caller allows the item's group, the whole resource is left out and reported, and the card is flagged reduced. It is never carried without the modifier.

| allow group | what | when allowed |
|---|---|---|
| `retracted` | status `entered-in-error` on any resource; Condition.verificationStatus refuted / entered-in-error; a Medication entered-in-error used by a MedicationStatement | left out |
| `not-final` | Observation status other than final (amended and corrected included); MedicationStatement active / intended / stopped / on-hold / unknown; Procedure other than completed | left out |
| `negated` | Procedure status not-done | left out |
| `data-absent` | Observation.dataAbsentReason, or a component's | left out |
| `modifier` | modifierExtension anywhere (every backbone element, a Medication a statement uses, Bundle.link, a Bundle entry and its search / request / response), implicitRules, Patient.active (true or false), Patient.deceased[x], Patient.link, HumanName.use, Device.status, Medication.status, Condition.clinicalStatus inactive / remission / recurrence / relapse, Condition.verificationStatus confirmed | left out; for HumanName.use, that name is left out |
| `other-subject` | a subject that is not the person, Observation.focus | left out |
| `qualified` | Quantity.comparator, on a value or on a component | left out |
| `uncertain` | Condition.verificationStatus unconfirmed / provisional / differential | left out |

- **The Patient.** Every fact refers to the Patient, so leaving the person's Patient out (for `active`, `deceased[x]`, `link` or a modifierExtension) does not leave the facts out: the card carries the identity-free Patient, and the name and birth date are not carried either. A name and birth date for a person the source marks inactive, deceased or merged, without saying so, would mislead. The report gives the Patient the reason `identity-left-out`.
- **A name with a use** (official, usual, nickname, old, ...) is left out on its own, since the use belongs to that name; the Patient is carried with a name that has no use, if there is one, and with its birth date.
- **The source Device** left out for its status: the card names no source, and every fact that named the Device is carried without it (`element-dropped`, so flagged).
- **Datatype modifiers whose parent is never carried** (Identifier.use, ContactPoint.use, Address.use) go with that parent: the identifier, telecom or address is dropped whole (`element-dropped`) and nothing blocks.
- **The guide's own longitudinal example is refused by default.** Its Device has `status: active` and its Patient's name has `use: usual`; neither has a place in the model. With `allow: ["modifier"]` it lifts with no source and no name (the birth date stays). Some of these values may be better emitted as fixed values by the model (judgment call 20).

Without `options.allow` naming the group, `lift` refuses (`ok: false`, no model). The refusal names every element and value, and `report.blocked` lists them with their groups. `MODIFIER_HANDLING` in `lift.ts` states the handling of every R4 isModifier element of the types the lifter reads. Two tests derive from the R4 definitions: one checks that every isModifier element has a handling, and one states the rule directly. For every isModifier element of Bundle, Patient, Device, Observation, MedicationStatement, Procedure, Condition and Medication (51 elements, 105 cases: every modifierExtension path, and every value the model does not hold of each coded modifier), the lift either refuses, or, when allowed, does not carry the resource. Identifier, ContactPoint and Address uses are the exception: there the Patient is carried and the element is dropped whole.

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
| E8 | Quantity.unit text when system and code are UCUM; a quantity in another UCUM unit that converts exactly (the lists above, including into a vital sign's profile unit); trailing decimal zeros | the UCUM code is the unit; equal quantities; JSON numbers |
| E9 | `Z` versus `+00:00`; zero fractional seconds | the same instant |
| E10 | the vital-signs category on a body-temperature Observation or one with an R4 vital-sign code | required by the guide and R4, always written |
| E11 | no window Observation versus one whose period is the span of the dated facts | the same window |
| E12 | for a state over days: a date versus a one-day Period; same-state Periods that overlap or touch versus their union | the same days in the same state |
| E13 | an exact duplicate resource | one fact said twice |
| E14 | a single resource versus a collection Bundle holding only it | the same content |
| E15 | the Bundle's SUBSETTED tag with or without its display, in any position among its tags | one flag |

The lifter merges same-state intervals that overlap (the model forbids overlap), and touching ones only when one of them is a single-day fact. That keeps `lift(toBundle(m)) = m` exact for models that hold touching intervals, while consecutive daily contraception facts still become one interval.

## Guarantees and tests

- `lift(toBundle(m))` equals `normalize(m)` in strict mode, every resource exact, for the 14 personas, 120 random models and 6 random models at the limits (`randomModel` from `codec-fixtures.ts`; they include `reduced`, blood pressure and app readings with every component shape).
- 23 variants on 16 base Bundles (10 personas, vitals-follow-up among them, and 6 random models), from `variants.ts`:
  - 9 equivalence-only reshapings (shuffled entries; `urn:uuid` fullUrls; RESTful fullUrls with relative references, `_history`, meta and generated narrative; the Patient contained in every fact; no subjects; displays added to standard codes, guide displays removed, unit text; sleep in hours and volume in L; contraception as daily facts; overlapping splits and exact duplicates). Each lifts to the same model with every resource exact, and the Bundles are equivalent.
  - 5 changes that keep the model (times of day; extensions, issued, note; alternate codings; unrelated resources and performers; flow without the bleeding fact). Each lifts to the same model, the report names the change, the Bundles are not equivalent, and strict mode refuses.
  - 5 blocking cases (entered-in-error rows; preliminary and cancelled facts; dataAbsentReason; a modifierExtension and a comparator; a second patient's fact). Each is refused, and with the matching `allow` lifts to the same model with the items left out.
  - 4 vital-sign cases: blood pressure with the diastolic missing on some readings (carried as it is, exact), heart rate in `{beats}/min` and height in `m` (converted, exact), a vitals panel 85353-1 pointing at the readings (left out, model unchanged), blood pressure with a value of its own and one in kPa (both left out, model unchanged).
  - Idempotence on every variant: `lift(toBundle(lift(b).model))` is the same model, all exact, in strict mode.
- Boundary tests: the SUBSETTED tag (Bundle and resource), vital signs exact, converted and left out, components (partial readings, unsupported components, a comparator in a component, a panel with components), 8310-5 one a day and several, unknown codes of every value shape, valueString, same-day conflicts with and without times, bleeding/flow contradictions, BBT shared time with `Z`, unit conversions, Periods within a day and over days, over 400 days, statuses of Observation, Procedure, MedicationStatement and Condition, two Devices.
- On the guide's examples: the two Bundles are equivalent exactly when the report names no change, and the resources that differ are exactly the ones reported as changed.

## Results on the guide's examples

The guide generates one longitudinal Bundle (568 entries) and five standalone Observation examples.

| example | outcome |
|---|---|
| longitudinal Bundle | **refused by default**: `Device.status = active` and `Patient.name[0].use = usual` are modifiers the model cannot hold. With `allow: ["modifier"]`: **reduced**; the Device is left out (the card names no source, and the 565 Observations that named it are carried without it), the Patient is carried with its birth date but no name (its only name has a use), and the identifier, the Procedure's `code.text` "Copper IUD insertion", and the Bundle's `identifier` and `timestamp` are dropped. The window is 2025-12-08, 196 days, from the facts (the guide has no window Observation). All 45 BBT readings share 06:45 −05:00, so the model keeps the time. The lifted card is 165 bytes, Version 9-L with the viewer link. |
| BBT example (Patient contained, `unit` "degree Celsius") | 2 resources exact |
| bleeding, symptom, pain examples | exact |
| flow example (no bleeding fact) | changed, not reduced: the guide's bleeding fact is added (`layer0-added`), which loses nothing |

## The planner

### Targets

A target is a card byte budget, or a QR symbol: version, error-correction level, and form (bare `shc2:/`, or with the viewer link in front). A card is the codec input plus 3 bytes: the 1-byte codec reference and the 2-byte check (`src/card.ts` `pack()`). Capacity is computed from `src/qr.ts` for any level (the site's `qrfit.ts` covers level L only). Version 22-L holds 983 card bytes bare and 949 with the viewer link.

### Loss classes

The ordering is a proposal for the owner to review.

| class | name | what it loses | why it sits here |
|---|---|---|---|
| 0 | none | nothing: a label that only repeats its code (`brain-fog` / "Brain fog") | the code already says it |
| 1 | presentation | display text of app codes (the codes stay); whether an explicit "no bleeding" was entered on the flow scale's "none" option | the facts and their codes are unchanged; a receiver shows a code instead of a word |
| 2 | precision | numeric resolution (BBT and wearable temperature to 0.05 / 0.1, sleep to 15 / 30 / 60 minutes, volume to 5 / 10 mL, custom quantities and each quantity component of a reading to 5 or 10 × a power of ten, at most a tenth of the typical value: blood pressure to 5 or 10 mm[Hg], heart rate to 5 /min); day, then month, of dates before the window | every fact is still there with its meaning; only its resolution falls, usually below what the measurement supports (a home thermometer's 0.01 °C, minute-exact sleep) |
| 3 | scale | ordinal scales collapsed (mood 7 → 5 → 3, energy 4 → 2, pain to none / mild / moderate / severe, flow categories to "bleeding"); codes merged into a verified parent (low back pain → backache, protected / unprotected → intercourse) | the facts stay but distinctions within them are lost, and a receiver may have used them (flow levels for heavy bleeding, pain bands for dysmenorrhea) |
| 4 | omission | the explicit negatives of a series, one component of a reading (not blood pressure), then a whole series, least important first | a receiver can no longer see anything about that series; absence may now mean "dropped", and the card says only that it was reduced |
| 5 | window | the oldest days, in whole cycles (the window moves to the next bleeding onset; 30 days when there is none) | everything in those days is gone, including the bleeding record the card exists for |

Within classes 0–3 the loss of a step is its rung on its ladder (1 for the first rung, 2 for the second, ...) times the weight of its part (its position in the drop order). Within class 4 a step's loss is the part's position, so omission follows the order strictly; the explicit negatives of a part come half a place before the part itself, one component a quarter place before its series.

### Default priority order

`PRIORITY` in `steps.ts`, one table; least clinically important first (dropped first). `PARTS` lists the part names; `partOf(scope)` maps a step's scope to its part.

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
| 13 | vitals | custom series on R4 vital-sign codes (blood pressure, heart rate, weight, ...): measured clinical signs a receiver may act on, but the card is a cycle record and a clinic usually measures these itself |
| 14 | medications | analgesics, tranexamic acid, iron: treatment context |
| 15 | pill | adherence explains breakthrough bleeding on the pill |
| 16 | volume | the only calibrated amount for heavy menstrual bleeding |
| 17 | pain | dysmenorrhea severity, a common reason to see a clinician |
| 18 | answers | the person's own summary answers; a few bytes |
| 19 | conditions | explain a bleeding pattern (PCOS, fibroids, ...); a few bytes |
| 20 | procedures | change what bleeding means (ablation, hysterectomy, IUD); a few bytes |
| 21 | intervals | contraception, pregnancy, lactation change what bleeding means |
| 22 | pregnancyTest | a positive test changes everything; a few bytes |
| 23 | bleeding | the guide's core fact; without it the card is not a period-tracking record |

`hints.priority` is a drop order, first dropped first. Its entries are part names and `custom:<code>` for one custom series. Listed entries come first, in the order given; every part not listed follows in the default order. A custom series not listed by its own code takes the place of its part (`custom`, or `vitals` for an R4 vital-sign code). So a complete list fixes the whole order, and a short one moves the named parts to the front.

The patient's identity is never dropped (only its birth date coarsened with history dates), and completeness statements are never dropped on their own: they are narrowed by the steps that make them untrue.

### Step catalogue

A step is `{kind, scope, component?, param?}`; `component` names one component of a components series.

| kind | scope | parameters | class | what is lost |
|---|---|---|---|---|
| `labels` | `redundant` | – | 0 | labels equal to their code |
| `labels` | `custom:<code>`, `other` | – | 1 | display text of a custom series' code, components and values, or of the other app codes |
| `flow-none` | bleeding | – | 1 | "none" on the flow scale becomes plain "no bleeding" |
| `grid` | bbt, skinTemp | 5, 10 (hundredths) | 2 | resolution |
| `grid` | sleep | 15, 30, 60 (minutes) | 2 | resolution |
| `grid` | volume | 5, 10 (mL) | 2 | resolution |
| `grid` | `custom:<code>` (quantity), or with `component` (a quantity component) | 5 or 10 × 10^k, above the current resolution, at most a tenth of the typical value | 2 | resolution of the series, or of that component in every reading |
| `history` | history | month, year | 2 | day, then month, of procedures before the window, condition onsets, birth date (a date that would then overlap the window keeps its precision; procedures that become equal merge) |
| `points` | mood | 5, 3 | 3 | the `coarsen.ts` mood maps |
| `points` | energy | 2 | 3 | exhausted → low, energized → high |
| `parent` | symptoms, sex | the parent | 3 | only merges whose is-a relation is in `codes-verified.json`: 279039007 → 161891005; 63537005, 2314005 → 70256003 |
| `bands` | pain | – | 3 | 0, 1–3 → 2, 4–6 → 5, 7–10 → 8 |
| `flow` | bleeding | – | 3 | flow categories become "bleeding" (the bleeding fact stays) |
| `negatives` | bleeding, pain, sex, `custom:<code>` (boolean) | – | 4 | explicit negatives become not recorded |
| `omit` | `custom:<code>` with `component` | – | 4 | one component of every reading; offered only for readings whose code has no R4 profile fixing its components, so never for blood pressure 85354-9: a lone systolic no longer conforms to the bp profile and reads as a complete measurement |
| `omit` | any part on the card | – | 4 | the whole part |
| `window` | window | days cut | 5 | the oldest days, to the next bleeding onset |

The two invented steps came from where the bytes go (`cy_trace` categories). Sleep, skin temperature and custom quantities dominate the large cards, and the precision rungs take most of the way to Version 22. Explicit negatives (`no-bleeding`, pain 0, a migraine diary's "no" days) are a large share of some series; dropping them first keeps every positive fact, the ones a completeness statement is about.

### Default heuristic

Every candidate is measured by encoding the reduced model with the codec. Among candidates that save bytes, the chooser takes the lowest loss class; within it the most bytes per loss unit (class 4: the drop order). It never takes a higher class while a lower one that saves bytes is available, unless `preferWindowOverSeries` puts the window (class 5) before omission. A test checks the class rule on every round of the search.

Measuring is lazy. After a step on one part, a candidate on another part keeps the saving measured in the previous round; a candidate is measured again before it is taken, and so is every lower-class candidate whose carried saving says it does not help, so the class rule holds on fresh values. Steps that change the whole card (window, history, the shared labels) clear every carried saving. `run.exhaustive` measures every candidate on every round (the reference behaviour; a caller's `choose` always gets fresh values). Encoded sizes are cached by codec and model across calls, so a page that replans after a change of hints encodes only what is new.

The plan is the shortest prefix of the search that meets the target. The search continues past the target to the smallest reachable card; the **frontier** is every point of that path smaller than all points before it: (bytes, QR version, highest class, loss units, steps). When the target is out of reach the result says `UNREACHABLE` with the smallest card reachable under the hints.

Hints (rules; JSON): `pin` (parts that stay exact: a part name, `custom:<code>`, `labels`, `window`), `forbid` (step ids, id prefixes, kinds or loss classes), `priority`, `maxLossClass`, `preferWindowOverSeries`, `frontier: false` (stop at the target), `steps` (execute an explicit plan as given), `choose(candidates, context)` (the caller's chooser). `apply(model, steps)` is deterministic: the plan's step list alone replays the reduced model (tested), and the CLI prints it as `--steps '…'`.

Run options (`plan(model, target, hints, run)`), not rules:

| option | what |
|---|---|
| `codec` | a compiled `WebAssembly.Module` (its `shc_encode` is called as CODEC-ABI.md describes) or an encode function `(modelJson) => codec input bytes`; default: `cycle-year.wasm` loaded through `codec-host.ts` (Bun), imported only when no codec is given |
| `onProgress(p)` | after every round: round, bytes, whether a point meets the target, the new frontier point, encodes and cache hits |
| `signal` | an AbortSignal; aborting rejects with its reason |
| `shouldStop()` | returning true ends the search; the result has `stopped: true` and the frontier found so far |
| `pointModels` | each frontier point carries its reduced model (else `pointModel(result, i)` applies its steps to `result.original`) |
| `compact` | leave `rounds` out |
| `exhaustive` | see above |

With `onProgress`, `signal` or `shouldStop` the search yields to the event loop between rounds, so a worker sees an abort and a page sees progress.

`explain(result)` prints the plan and the frontier as text; `explainRows(result)` returns the same as data (`steps`: n, id, step, class, what is lost, bytes before and after, QR; `frontier`: point, bytes, QR, highest class, loss units, steps added, whether it is the plan).

### Timings

The 14 personas at Version 22-L with the viewer link, in one process, before (the committed prototype, with its marker) and after (lazy measuring and the cache, cold cache):

| persona | before ms, full frontier | after ms, full frontier | after: encodes | after ms, stopping at the target |
|---|---:|---:|---:|---:|
| power-tracker | 2425 | 492 | 110 | 198 |
| copper-iud | 566 | 221 | 78 | 1 |
| pcos | 681 | 157 | 59 | 3 |
| minimal | 23 | 11 | 6 | 1 |
| perimenopause | 570 | 155 | 48 | 4 |
| combined-pill | 344 | 115 | 43 | 3 |
| near-empty | 23 | 14 | 9 | 1 |
| own-vocabulary | 2705 | 1075 | 180 | 912 |
| wellness-diary | 1643 | 565 | 106 | 481 |
| calendar-only | 39 | 24 | 13 | 3 |
| smart-cup-hmb | 510 | 185 | 64 | 4 |
| wearable | 218 | 103 | 37 | 4 |
| post-ablation | 350 | 186 | 60 | 1 |
| vitals-follow-up | 656 | 295 | 77 | 5 |
| total | 10752 | 3597 | | 1620 |

An encode takes 3–6 ms and is most of the remaining time. Replanning the same card after a change of hints (here, forbidding one step) took 1.4 s for all 14, with most sizes from the cache (power-tracker: 40 of 108).

### Completeness statements

A reduced card never asserts completeness that a step broke:

- Omitting a part removes every statement about it, whatever its status. Omitting one component of a reading counts as omitting from that series.
- A `complete` statement for `all` covered the dropped part too. It is replaced by what it entails for each remaining per-day series on the card, over the days where that series has no statement of its own. Series with no data lose the statement ("I tracked X and nothing happened" is not kept).
- Shortening the window clips statements and removes those wholly in the cut.
- Dropping explicit negatives keeps `complete` statements: `complete` promises "every day on which this happened, I logged it", which concerns positive facts only.
- Precision and scale steps keep them: the facts are all still there.

### What the receiver learns

The model's `reduced` flag, written as the Bundle tag SUBSETTED. `apply` sets it as soon as any step of class 1 or higher is applied; class 0 steps alone do not set it, since they lose nothing. A model that was already reduced (the lift lost something, or the input carried the tag) stays reduced, and `explain` says the flag predates planning. The flag costs about one bit, and every measurement includes it.

That flag is all the card carries. The step list, the frontier, the "what is lost" texts and the completeness changes are the sender's record of what was done; they do not travel with the card, and `explain` and the plan report say so.

## Frontiers to Version 22-L with the viewer link

949 card bytes. ◀ marks the plan. Step ids shorten app systems to `custom:<code>` and LOINC to `LOINC <code>`.

**power-tracker**, 1154 bytes untouched (25-L); plan: 5 steps → 924 bytes (22-L)

| point | card bytes | QR | highest class | steps added |
|---|---:|---|---|---|
| 0 | 1154 | 25-L | – | (untouched) |
| 1 | 1131 | 25-L | 1 | flow-none(bleeding) |
| 2 | 1091 | 24-L | 2 | grid(sleep, 30) |
| 3 | 1052 | 24-L | 2 | grid(sleep, 60) |
| 4 | 961 | 23-L | 2 | grid(bbt, 5) |
| 5 ◀ | 924 | 22-L | 2 | grid(bbt, 10) |
| 6 | 904 | 22-L | 3 | points(energy, 2) |
| 7 | 883 | 22-L | 3 | points(mood, 5) |
| 8 | 876 | 22-L | 3 | parent(sex, unspecified) |
| 9 | 872 | 21-L | 3 | points(mood, 3) |
| 10 | 862 | 21-L | 3 | bands(pain) |
| 11 | 851 | 21-L | 3 | flow(bleeding) |
| 12 | 829 | 21-L | 4 | omit(source) |
| 13 | 757 | 20-L | 4 | omit(energy) |
| 14 | 674 | 19-L | 4 | omit(mood) |
| 15 | 573 | 17-L | 4 | omit(sleep) |
| 16 | 567 | 17-L | 4 | negatives(sex) |
| 17 | 535 | 16-L | 4 | omit(sex) |
| 18 | 463 | 15-L | 4 | omit(mucus) |
| 19 | 288 | 12-L | 4 | omit(symptoms) |
| 20 | 255 | 11-L | 4 | omit(ovulationTest) |
| 21 | 243 | 11-L | 4 | omit(progesteroneTest) |
| 22 | 119 | 8-L | 4 | omit(bbt) |
| 23 | 93 | 7-L | 4 | omit(medications) |
| 24 | 71 | 6-L | 4 | negatives(pain) |
| 25 | 52 | 5-L | 4 | omit(pain) |
| 26 | 42 | 5-L | 4 | omit(intervals) |
| 27 | 35 | 4-L | 4 | omit(pregnancyTest) |
| 28 | 26 | 4-L | 4 | negatives(bleeding) |
| 29 | 8 | 3-L | 4 | omit(bleeding) |

**own-vocabulary**, 1573 bytes untouched (30-L); plan: 13 steps → 936 bytes (22-L)

| point | card bytes | QR | highest class | steps added |
|---|---:|---|---|---|
| 0 | 1573 | 30-L | – | (untouched) |
| 1 | 1554 | 29-L | 0 | labels(redundant) |
| 2 | 1538 | 29-L | 1 | labels(other) |
| 3 | 1490 | 29-L | 1 | labels(custom:energy) |
| 4 | 1450 | 28-L | 1 | labels(custom:emotions) |
| 5 | 1437 | 28-L | 1 | labels(custom:cervix-position) |
| 6 | 1263 | 26-L | 2 | grid(sleep, 15) |
| 7 | 1164 | 25-L | 2 | grid(skinTemp, 5) |
| 8 | 1121 | 25-L | 2 | grid(sleep, 30) |
| 9 | 1085 | 24-L | 2 | grid(sleep, 60) |
| 10 | 1046 | 24-L | 2 | grid(skinTemp, 10) |
| 11 | 1035 | 23-L | 3 | flow(bleeding) |
| 12 | 1034 | 23-L | 3 | history(history, year) |
| 13 ◀ | 936 | 22-L | 4 | omit(sleep) |
| 14 | 794 | 20-L | 4 | omit(skinTemp) |
| 15 | 793 | 20-L | 4 | flow-none(bleeding) |
| 16 | 525 | 16-L | 4 | omit(custom:emotions) |
| 17 | 401 | 14-L | 4 | omit(custom:energy) |
| 18 | 314 | 12-L | 4 | omit(custom:cervix-position) |
| 19 | 295 | 12-L | 4 | omit(custom:431416001) |
| 20 | 274 | 11-L | 4 | omit(custom:25064002) |
| 21 | 241 | 11-L | 4 | omit(sex) |
| 22 | 122 | 8-L | 4 | omit(symptoms) |
| 23 | 95 | 7-L | 4 | omit(medications) |
| 24 | 83 | 6-L | 4 | omit(intervals) |
| 25 | 41 | 5-L | 4 | negatives(bleeding) |
| 26 | 24 | 4-L | 4 | omit(bleeding) |

**wellness-diary**, 1862 bytes untouched (32-L); plan: 12 steps → 906 bytes (22-L)

| point | card bytes | QR | highest class | steps added |
|---|---:|---|---|---|
| 0 | 1862 | 32-L | – | (untouched) |
| 1 | 1852 | 32-L | 0 | labels(redundant) |
| 2 | 1796 | 32-L | 1 | labels(custom:migraine-triggers) |
| 3 | 1785 | 32-L | 1 | labels(custom:caffeine) |
| 4 | 1603 | 30-L | 2 | grid(sleep, 15) |
| 5 | 1506 | 29-L | 2 | grid(custom:LOINC 41950-7, 5) |
| 6 | 1427 | 28-L | 2 | grid(custom:resting-heart-rate, 5) |
| 7 | 1139 | 25-L | 2 | grid(custom:LOINC 41950-7, 500) |
| 8 | 1092 | 24-L | 2 | grid(sleep, 30) |
| 9 | 1057 | 24-L | 2 | grid(sleep, 60) |
| 10 | 1020 | 23-L | 2 | grid(custom:caffeine, 10) |
| 11 | 1010 | 23-L | 3 | bands(pain) |
| 12 ◀ | 906 | 22-L | 4 | omit(sleep) |
| 13 | 871 | 21-L | 4 | negatives(custom:37796009) |
| 14 | 641 | 18-L | 4 | omit(custom:caffeine) |
| 15 | 397 | 14-L | 4 | omit(custom:LOINC 41950-7) |
| 16 | 303 | 12-L | 4 | omit(custom:migraine-triggers) |
| 17 | 183 | 9-L | 4 | omit(custom:resting-heart-rate) |
| 18 | 170 | 9-L | 4 | omit(custom:37796009) |
| 19 | 61 | 5-L | 4 | omit(medications) |
| 20 | 24 | 4-L | 4 | omit(pain) |
| 21 | 8 | 3-L | 4 | omit(bleeding) |

**vitals-follow-up**, 701 bytes untouched (19-L); plan: 0 steps → 701 bytes (19-L)

| point | card bytes | QR | highest class | steps added |
|---|---:|---|---|---|
| 0 ◀ | 701 | 19-L | – | (untouched) |
| 1 | 619 | 18-L | 2 | grid(custom:LOINC 8867-4, 5) |
| 2 | 560 | 17-L | 2 | grid(custom:LOINC 85354-9 > LOINC 8480-6, 5) |
| 3 | 501 | 16-L | 2 | grid(custom:LOINC 85354-9 > LOINC 8462-4, 5) |
| 4 | 479 | 16-L | 2 | grid(custom:LOINC 85354-9 > LOINC 8480-6, 10) |
| 5 | 464 | 15-L | 2 | grid(custom:LOINC 29463-7, 0.5) |
| 6 | 458 | 15-L | 2 | grid(custom:LOINC 29463-7, 1) |
| 7 | 454 | 15-L | 2 | grid(custom:LOINC 29463-7, 5) |
| 8 | 442 | 15-L | 3 | flow(bleeding) |
| 9 | 439 | 15-L | 3 | bands(pain) |
| 10 | 418 | 15-L | 4 | omit(source) |
| 11 | 410 | 14-L | 4 | omit(symptoms) |
| 12 | 237 | 11-L | 4 | omit(custom:LOINC 85354-9) |
| 13 | 127 | 8-L | 4 | omit(custom:LOINC 8867-4) |
| 14 | 86 | 6-L | 4 | omit(custom:LOINC 29463-7) |
| 15 | 42 | 5-L | 4 | omit(medications) |
| 16 | 31 | 4-L | 4 | omit(pain) |
| 17 | 26 | 4-L | 4 | omit(conditions) |
| 18 | 8 | 3-L | 4 | omit(bleeding) |

## What was decided about marking a reduced card

The prototype proposed a model field listing the steps. The owner chose a single flag instead:

- **Model.** `reduced?: boolean | null` at the top level (canonical `false`): the sender deliberately coarsened or left out data to fit a size. It says nothing about which.
- **FHIR.** `Bundle.meta.tag` = `http://terminology.hl7.org/CodeSystem/v3-ObservationValue#SUBSETTED` (display "subsetted"), the tag FHIR uses for any view from which information has been removed.
- **Here.** `apply` sets the flag for any step of class 1 or higher; the lifter sets it for any loss in the lift ("reduced is reduced", `LOSES`) and reads the tag back as `reduced: true` (exact, equivalence E15). The prototype's interim interval marker (about 55 bytes) and its unpublished code system are gone, with the `marker` option: a caller that wants no flag must clear the field itself, and nothing here offers a switch that would hide a reduction.
- **Consequence.** A receiver can no longer tell which steps were taken. A viewer should treat every value of a reduced card as possibly coarsened and every absent series as possibly dropped, and should infer "no bleeding" from absence only where a surviving `complete` statement covers the day (the planner never leaves a `complete` statement that a step broke).

## Judgment calls for review

1. **Loss class order**, in particular scale (3) before omission (4) and window (5) last. Collapsing flow categories to "bleeding" (class 3) is taken before omitting energy (class 4) by this rule; for heavy-bleeding cards a receiver may value flow levels more than a mood series. Pinning `bleeding` or `forbid: ["flow("]` changes it.
2. **The priority table**: custom series at position 6 as one group (a migraine diary's own series are its point, yet they go before symptoms; `priority: ["custom:<code>", ...]` now ranks one series apart), and vital signs at 13, after BBT and before medications.
3. **Blood pressure is dropped only whole.** One component of a reading may be dropped only when no R4 profile fixes the code's components; for 85354-9 a lone systolic would no longer conform and would read as a complete measurement. Precision steps are per component (systolic and diastolic separately).
4. **8310-5 stays BBT.** MODEL.md §5 defines 8310-5 as the built-in BBT and forbids it for custom series, so the lifter cannot carry a fever log under that code. One reading a day is read as BBT. Several different readings on one day are left out (`several-temperatures`) instead of keeping the latest, because they mark a non-basal series and the latest fever reading would pass as a basal value. Recoding them to a site-specific code such as 8331-1 would invent a code the source did not use, so it is not done.
5. **A damaged blood-pressure reading is left out whole** (a component in kPa, a missing value beside a value of its own); a reading that simply lacks one component in the input is carried as it is, as the model allows.
6. **Unit conversions into a vital sign's profile unit count as exact** (equivalence E8), like hours to minutes. Pounds are an allowed weight unit and stay pounds; ounces convert to pounds.
7. **Pain bands write a representative value** (2, 5, 8) that the person never logged. The same is true of every grid step (coarsen.ts does it today). The flag is what keeps this honest.
8. **Dropping explicit negatives keeps `complete` statements**, by the model's definition of `complete` ("every day on which this happened, I logged it").
9. **"all complete" becomes entailed per-series statements**; statements about series with no data on the card are lost. The alternative, an `incomplete` statement for the dropped part, would put words in the person's mouth.
10. **SUBSETTED on one resource** marks the whole card reduced and is a named change; there is no per-resource flag.
11. **Entered-in-error rows block by default**, as asked, although leaving out a retracted row is what a receiver should do anyway. `allow: ["retracted"]` is the expected setting for real exports.
12. **Observation amended / corrected** are blocking (`not-final`) and, when allowed, left out (the rule: a status is never rewritten), although their values are the current ones.
13. **Same-day conflicts keep the latest by time**; without times, all are left out rather than guessing.
14. **The window from facts** is the span of the dated facts, capped to the latest 400 days. A caller who knows the export's range should pass `options.window`, since leading and trailing unrecorded days cannot be recovered from facts.
15. **Condition.asserter** is set to the person on every lifted condition (the model's conditions are what the person reports); a clinician-asserted condition is carried with a named change, not left out.
16. **Two Devices**: no source is carried, rather than attributing every fact to one of them.
17. **Intervals**: overlapping same-state Periods merge; touching ones merge only when one is a single-day fact (so the exact inverse holds and daily facts still collapse).
18. **Lazy measuring** can, in principle, pick a different step than measuring every candidate when a step on one part shifts another part's saving by a byte; on the 14 personas the plans reach the same targets, and `run.exhaustive` restores the reference behaviour.

19. **What counts as a loss in the lift** (`LOSES`). Not losing: `layer0-added` (the bleeding fact a flow fact implies is added), `device-attributed` (a fact is attributed to the card's only source), `asserter-added` (the person named as asserter where none was given), `value-as-quantity`, `unit-assumed`, `period-to-day` for dates only, `medication-inlined`, `medication-resource`, `window-inferred`. The first three add an assertion rather than drop one; if adding counts as changing what the card says, they should flag too. Losing, though small: `element-dropped` for `Patient.active` true or `deceasedBoolean` false, `Condition.verificationStatus` confirmed, and `bundle-type` (a searchset read as a collection).

20. **Modifier values that could be fixed values in the model's output** (for the model owner; `to-bundle.ts` is unchanged, and until a decision these block like the others):
    - `Patient.active = true`: R4's `meaningWhenMissing` for Patient.active is "generally assumed to be active if no value is provided". So `true` means exactly what absence means. It could be declared an equivalence (no change to the output), or emitted always. MAPPING.md §1 chose `id` over `active: true` for the identity-free Patient because `active` asserts more; that choice stands if it is an equivalence.
    - `HumanName.use = usual` ("the name normally used"): the model's name is the name the person goes by, so `toBundle` could always emit `use: "usual"` on the name. R4 also says a name without a use can be assumed current, but that is not the same as `usual`. `official` would claim a legal name the model does not know, and is not a candidate.
    - `Device.status = active`: the source application was in use when it exported. `toBundle` could always emit it on the Device. R4 gives no meaning when missing.
    - Not candidates: `Condition.verificationStatus = confirmed` (MAPPING.md §1 already decided against it: it claims more than a self-report can); `Medication.status = active` (the output has no Medication resource; medications are codes on MedicationStatements).
21. **The Patient left out for a modifier still carries the facts**, as the identity-free Patient. The facts are about the person whatever the Patient resource says. Leaving every fact out for a Patient.link or deceased flag would empty the card.
22. **A Device left out for its status** leaves every Observation that named it without its device; the alternative, leaving those Observations out, would empty the card for a provenance detail.

## Findings outside this directory

No defects found in `model.ts`, `to-bundle.ts` or `coarsen.ts` while building on them. Gaps that set the lifter's boundaries:

- Free text (`valueString`, notes) has no place, so an app's diary entries are left out.
- 8310-5 can only be BBT, so a fever log coded 8310-5 cannot be carried (judgment call 4).
- `site/shared/qrfit.ts` computes capacity at level L only; `plan.ts` has its own capacity for every level (same method).
