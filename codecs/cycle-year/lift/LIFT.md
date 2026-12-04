# cycle-year: lifting Bundles and fitting cards to a size

Two tools around the cycle-year model, both experimental:

- **The lifter** (`lift.ts`) reads any FHIR R4 Bundle that says things the model can say and returns a model plus a report on every input resource. `fromBundle` in `to-bundle.ts` accepts only the exact shape `toBundle` emits; the lifter accepts the shapes real exporters produce.
- **The planner** (`plan.ts`, `steps.ts`) fits a model into a target size by named, ordered degradation steps, the way a query planner produces an explainable plan. It returns the plan, the reduced model (marked `reduced`), and the frontier from the untouched card down to the smallest reachable one. The plan is the sender's record; the card itself says only that it was reduced.

All data used here is synthetic.

## Files

| file | what |
|---|---|
| `lift.ts` | `lift(bundle, options)` → `{ok, model, report}`; `formatReport`; the reason table `REASONS`, the allow groups `ALLOW_GROUPS`, and `MODIFIER_HANDLING` (how each R4 isModifier element is treated) |
| `equiv.ts` | `CONFORMANT` and `SPELLING` (the three-outcome table below) and `equivalentBundles(a, b)`, which compares two Bundles modulo exactly those |
| `steps.ts` | the step catalogue: `candidates(model, hints)`, `applyStep(model, step)`, the `PRIORITY` table, the verified `PARENTS` merges, completeness narrowing |
| `plan.ts` | `plan(model, target, hints, run)`, `apply(model, steps)`, `explain(result)` and `explainRows(result)`, `pointModel`, QR capacity for any version, level and form, the codec as a dependency (`Codec`, `moduleEncoder`, `cardBytes`) |
| `cli.ts` | `bun codecs/cycle-year/lift/cli.ts <bundle.json or model.json> --target v22-L --viewer` prints the lift report, the plan and the frontier |
| `variants.ts` | reshaped and degraded copies of a Bundle, for the tests |
| `lift.test.ts`, `plan.test.ts` | the guarantees below |

Tests: `bun test codecs/cycle-year/lift`. One optional input; the tests that need it skip when it is unset:

- `R4_DEFINITIONS`: a directory holding `profiles-resources.json` and `profiles-types.json` from the R4 definitions (the same variable `r4-structure.ts` uses).

## Lifting a Bundle

### What is accepted

The boundary is the model (`model.d.ts`), not the shapes `toBundle` happens to write. A resource is accepted when what it says has a place in the model:

| input | becomes |
|---|---|
| a collection Bundle, a Bundle of another type (named change), or a single resource (read as a one-entry collection) | the card |
| any `fullUrl` and `id`, any entry order, references as the exact fullUrl, `Type/id` against a RESTful base, `#id` for contained resources | resolved; ids are not carried (conformant) |
| `Type/id` from a urn:uuid or resource:N entry, `Type/id/_history/n`, an absolute URL that is no entry's fullUrl, when one entry has that type and id | resolved (`reference-spelling`, a spelling change: R4 does not resolve these in a Bundle) |
| a Patient as an entry or contained in each fact (identical copies are one person) | `patient`: one name without a `use` (a name with a use is never carried: the use is a modifier; see below), at most three given names, the birth date |
| the one Device the facts name in `Observation.device`, without a `status` | `source` (user-friendly name, first version) |
| the proposed `tracking-window` Observation | the window; without it, the span of the dated facts (the latest 400 days), or `options.window` |
| built-in codes, under the project's code system (bleeding, flow, pain, symptom, BBT, the proposed series codes, LOINC questions, contraception / pregnancy / lactation) | the built-in series, answers and intervals |
| several codings | the one the model knows (a built-in series code, a built-in value), else the first valid one; the others are a named change |
| any other Observation code with `valueBoolean`, `valueCodeableConcept`, `valueQuantity` (a UCUM unit) or `valueInteger` (unit `1`, named change) on one day | a custom series of that shape (one per code; the most common shape wins; at most 32, the largest kept) |
| any Observation with a coded value and a Period over several days | a custom interval (a built-in interval when the code and value are one) |
| `Coding.display` on a code from a system outside the well-known terminologies | a label (the most frequent display wins) |
| `MedicationStatement` (`medicationCodeableConcept`, or `medicationReference` to a Medication with a code) on one day | `medications` |
| `Procedure` with a code and a date (any precision before the window, a full date inside it) | `procedures` |
| `Condition` with a code | `conditions` with the stated status and onset |
| a custom quantity | magnitude below 10^9 and at most 6 decimals (MODEL.md `quantity-magnitude`); otherwise left out (`out-of-range`, `precision`) |
| units that convert exactly: `h`, `s`, `d` to `min`; `L`, `cL`, `dL`, `cm3` to `mL`; `Cel` and `[degF]` BBT readings when the conversion is exact in hundredths | carried exactly |
| an R4 vital-sign code (heart rate, respiratory rate, SpO2, height, head circumference, weight, BMI, oral or other site temperatures, and the validator's other related codes), with or without the vital-signs category | a custom series (the model writes the category). A code with its own R4 profile takes that profile's unit: as given, or converted exactly (`{beats}/min`, `/s`, `/h` → `/min`; a fraction `1` → `%`; `m`, `mm` → `cm`; `[ft_i]` → `[in_i]`; `mg` → `kg` or `g`; `[oz_av]` → `[lb_av]`; `kg.m-2` → `kg/m2`) |
| an Observation with `component[]` and no value of its own (blood pressure 85354-9, a vitals panel 85353-1 with components, an app's multi-part check-in) | a components series: each component a boolean, a concept or a quantity (`valueInteger` as unit `1`); one shape and one unit per component code on the whole card, across every components series (the most common; others convert exactly, a spelling change, or are dropped from their reading, a loss); a reading is identified by its time, so two different readings of one series at one time, or two without a time on one day, contradict each other and are both left out (`conflict`); a component quantity holds magnitudes below 10^9 with at most 6 decimals (others are dropped from the reading); in a vital-sign series the quantity components take the R4 vitals units, and 85354-9's 8480-6 / 8462-4 take `mm[Hg]` (`cm[Hg]` converts) |
| a reading that lacks one blood-pressure component | carried as it is (the model allows it; MAPPING.md §1 notes it then does not conform to the bp profile) |
| Bundle.meta.tag SUBSETTED (v3-ObservationValue) | `reduced: true`, exact (any loss in the lift also sets it, below) |
| SUBSETTED on one resource | `reduced: true`, a named change (the model's flag is card-wide) |
| LOINC 8310-5 | BBT, as MODEL.md §5 defines it; several readings on one day are several BBT entries |
| `effectiveDateTime` with a time, `effectiveInstant`, a Period within one day | that day (the date as written, in the offset given); the time is a named change, except BBT readings that all share one time and offset, which the model carries |
| a time of day on a fact (`effectiveDateTime` / `performedDateTime` with a time) | the entry's `time` (one entry per fact; MODEL.md wave 5), `answers[].time`, `procedures[].time` inside the window. `Z` and zero fractional seconds are a spelling change (`time-spelling`). A loss: a non-zero fraction (`time-fraction`), no seconds (not an R4 dateTime), no UTC offset, an offset the model cannot hold, a procedure before the window, an interval or a Period (`time-dropped`, the detail says which) |
| several facts of one series on one day | one entry each, with its time; identical facts (same value, same time or both untimed) merge as `exact-duplicate` (a spelling change). Left out, all of the facts involved (`bleeding-conflict`, `conflict`): two bleeding states at one time, an untimed bleeding state against a timed one, a medication taken and not taken at one time, a question answered differently at one time, a condition stated twice differently, two different readings of a components series at one time (or two without a time). There is no limit per day; over 20,000 facts on the card the lift is refused (`limit`): which facts to leave out would be a choice the lifter does not make |
| a flow fact without the bleeding fact | the flow state (the model writes the bleeding fact; named change) |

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
| a vital-sign code as a state over days | `vital-sign-code` (the model's intervals may not use them) |

Named changes on carried resources: elements with no place (identifier, issued, performer, note, interpretation, method, bodySite, references between resources, gender, telecom, ...), extensions, CodeableConcept.text and narrative that is not generated, extra codings, categories other than vital-signs on BBT, times of day, Periods within a day, statuses read as the nearest model value, labels in conflict, a Condition's asserter set to the person.

### When the lifted card is reduced

Reduced is reduced: `lift` sets `reduced: true` on the model (Bundle tag SUBSETTED) whenever the report holds anything that loses information, besides when the input carries the tag. `LOSES` in `lift.ts` classifies every reason code as losing or not, in one table; the report sets `loss` on every note and every resource, `report.loses` for the whole lift, and `report.losing` counts the losing resources, Bundle-level items and reasons, so a caller can show exactly which items caused the flag. `formatReport` and the CLI print the line `reduced: yes, because the lift lost information: …` with those counts.

- **Not losing:** what the profiles allow is not reported at all (below). The spelling changes are reported, lose nothing, and do not flag the card; strict mode still refuses them. Their reasons: `time-spelling`, `unit-converted`, `unit-assumed`, `period-to-day`, `value-as-quantity`, `contained-patient`, `subject-added`, `patient-added`, `category-added`, `fixed-display-added`, `exact-duplicate`, `wrapped`, `window-from-facts`, `state-merged`, `label-added`, `medication-inlined`, `medication-resource`, `reference-spelling`, `layer0-added`, `device-attributed`, `asserter-added`, plus `window-inferred` (a caller's window) and the opt-in `guide-code`.
- **Losing:** every exclusion, every blocking reason the caller allowed (the item, or for a name with a use that name, is then left out), and every other named change: times of day, elements, extensions, text, extra codings, categories, rounding, clipped periods, labels, names, birth dates, onsets, Bundle elements, a Bundle of another type, components, and SUBSETTED on one resource.
- **Nearly any Bundle this project's decoder did not write will be reported as changed, and most will be flagged reduced.** An app's Bundle nearly always carries something the model has no place for: an identifier, a timestamp, a narrative, a time of day. That is the intended meaning: the card is not everything the sender had.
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

Without `options.allow` naming the group, `lift` refuses (`ok: false`, no model). The refusal names every element and value, and `report.blocked` lists them with their groups. `MODIFIER_HANDLING` in `lift.ts` states the handling of every R4 isModifier element of the types the lifter reads. Two tests derive from the R4 definitions: one checks that every isModifier element has a handling, and one states the rule directly. For every isModifier element of Bundle, Patient, Device, Observation, MedicationStatement, Procedure, Condition and Medication (51 elements, 105 cases: every modifierExtension path, and every value the model does not hold of each coded modifier), the lift either refuses, or, when allowed, does not carry the resource. Identifier, ContactPoint and Address uses are the exception: there the Patient is carried and the element is dropped whole.

**Strict mode** (`options.strict`) refuses if anything would be changed or left out at all, Bundle-level elements included.

## Three outcomes: conformant, spelling change, loss

The closed profiles (`../profiles`) are the contract: a lift is exact exactly when the Bundle conforms. Every difference between an input Bundle and what the decoder would write is one of three things, and `equiv.ts` (`CONFORMANT`, `SPELLING`) implements exactly the first two, so its "equal modulo" is the relation the report uses.

| outcome | what | report | card |
|---|---|---|---|
| **conformant** | entry order, key order, whitespace, trailing decimal zeros; any distinct fullUrl and Resource.id, and a reference R4 resolves inside the Bundle (the entry's exact fullUrl, a relative Type/id against the referring entry's RESTful fullUrl base, `#id` for a contained resource); Bundle.meta.tag SUBSETTED with or without its display; meta.profile naming the resource's own profile (`PROFILE_URL(profileNameOf(resource))` from `to-bundle.ts`; `cycle-year-bundle` on the Bundle), once; a display identical to the one the decoder writes | nothing | as is |
| **spelling change** | `Z` for +00:00 and zero fractional seconds (`time-spelling`); an exact unit conversion (`unit-converted`) or a unit string read as its UCUM code (`unit-assumed`); a one-day Period of dates on a per-day fact (`period-to-day`); valueInteger for a quantity with unit 1 (`value-as-quantity`); a contained Patient (`contained-patient`); no subject with one Patient (`subject-added`); no Patient, or an empty one (`patient-added`); the vital-signs category absent (`category-added`); a fixed display absent (`fixed-display-added`); exact duplicates (`exact-duplicate`); a single resource (`wrapped`); no window Observation (`window-from-facts`); a state as daily facts or as Periods that overlap or touch (`state-merged`; `normalize` writes their union); a label on some codings of a concept only (`label-added`); a Medication with only a code (`medication-inlined`, `medication-resource`); a reference R4 does not resolve but that names exactly one entry by type and id: Type/id from a urn:uuid or resource:N entry, Type/id/_history/n, an absolute URL that is no entry's fullUrl (`reference-spelling`; one that names no entry, or several, stays unresolved); and three additions that lose nothing: the bleeding fact a flow fact implies (`layer0-added`), the one source Device on a fact that named none (`device-attributed`), the person as asserter (`asserter-added`) | a named change, `loss: false` | not flagged; strict mode refuses |
| **loss** | anything the card will not carry, however small: meta.versionId, lastUpdated, source, security, other tags; narrative of any kind; Bundle.id, total, identifier, timestamp, link; entry.search and request; a display on a standard code that differs from the decoder's (the app's wording); Coding.version, userSelected, id; unit text other than the code; Reference.display, type, identifier; element ids anywhere; extensions anywhere; and every exclusion | a named change or exclusion, `loss: true` | flagged reduced |

**Nearly any Bundle not written by this project's decoder is therefore reported as changed, and most as reduced.** That is the intended meaning: a reader of the card should know when the card is not everything the sender had, however minor the missing part.

**Every key is accounted for.** The lifter records the JSON paths it carries (`taken`); the paths under a note are accounted by the note. Every other key of every input resource is reported generically as `element-dropped` with its path (a loss), so a key the lifter never looked at can no longer pass silently. The test of this is the profiles' mechanical generator below.

**SNOMED CT in another letter case** (`HTTP://SNOMED.INFO/SCT`) is another code system for the lifter and `equiv.ts`, as it is for `model.ts`: `validate` accepts it as an escape (only the exact `http://snomed.info/sct` folds to a bare id), and the profiles treat it as a different system.

## Guarantees and tests

- `lift(toBundle(m))` equals `normalize(m)` in strict mode, every resource exact, for the 14 personas, 120 random models and 6 random models at the limits (`randomModel` from `codec-fixtures.ts`; they include `reduced`, blood pressure and app readings with every component shape).
- 23 variants on 16 base Bundles (10 personas, vitals-follow-up among them, and 6 random models), from `variants.ts`:
  - Reshapings that keep the model (shuffled entries; `urn:uuid` fullUrls; RESTful fullUrls with relative references and each resource's own profile; the same with `_history` references, a spelling change; the Patient contained in every fact; no subjects; displays added to standard codes, guide displays removed, unit text; sleep in hours and volume in L; contraception as daily facts; overlapping splits and exact duplicates). Each lifts to the same model with every resource exact, and the Bundles are equivalent.
  - 5 changes that keep the model (fractional seconds on times; extensions, issued, note; alternate codings; unrelated resources and performers; flow without the bleeding fact). Each lifts to the same model, the report names the change, the Bundles are not equivalent, and strict mode refuses.
  - 5 blocking cases (entered-in-error rows; preliminary and cancelled facts; dataAbsentReason; a modifierExtension and a comparator; a second patient's fact). Each is refused, and with the matching `allow` lifts to the same model with the items left out.
  - 4 vital-sign cases: blood pressure with the diastolic missing on some readings (carried as it is, exact), heart rate in `{beats}/min` and height in `m` (converted, exact), a vitals panel 85353-1 pointing at the readings (left out, model unchanged), blood pressure with a value of its own and one in kPa (both left out, model unchanged).
  - Idempotence on every variant: `lift(toBundle(lift(b).model))` is the same model, all exact, in strict mode.
  - Variants are `same` (conformant), `spelling` (named changes, no loss, equivalent, refused by strict mode), `changed` (a loss) or `blocked`.
- **One agreement test with the profiles.** The profiles' generator of mechanical additions (`../profiles/agreement.ts`: every closed path, every removed choice type, every modifier value; 3,535 cases), their 34 rule mutations and the lift variants are run with the predicate *conforms ⇔ lifted exactly with no note*. Against the profiles in the tree today: 0 mechanical disagreements, 0 rule disagreements (from 1,001 and 15), and every variant agrees: a conforming base lifts exactly, and a base that does not conform is reported as changed.
- Boundary tests: the SUBSETTED tag (Bundle and resource), vital signs exact, converted and left out, components (partial readings, unsupported components, a comparator in a component, a panel with components), 8310-5 one a day and several, unknown codes of every value shape, valueString, same-day conflicts with and without times, bleeding/flow contradictions, times of day (per series and day, Z, :00 seconds, no offset, an offset the model cannot hold, different times on one day, answers and procedures), the guide-codes option, unit conversions, Periods within a day and over days, over 400 days, statuses of Observation, Procedure, MedicationStatement and Condition, two Devices.

## Relation to the Period Tracking guide

The project is self-contained: its built-in concepts, bleeding and flow included, are in its own code system (`https://joshuamandel.com/shc2-poc/CodeSystem/cycle-year`), and nothing here needs the Period Tracking guide (cycle.fhir.me). Bundles written to that guide are outside this project's contract today; reconciling the two is future work. By default its eight concepts (`https://cycle.fhir.me/CodeSystem/cycle`: menstrual-bleeding, menstrual-flow, symptom, flow-none … flow-heavy) are codes the model does not know as built-ins, so they lift as custom series, exactly, without bleeding semantics. The opt-in `guideCodes` option (CLI `--guide-codes`) reads them as the project's own concepts, which they mirror one for one, and reports every recoding as `guide-code`, a change that loses nothing and so does not flag the card.

## The planner

### Targets

A target is a card byte budget, or a QR symbol: version, error-correction level, and form (bare `shc2:/`, or with the viewer link in front). A card is the codec input plus 3 bytes: the 1-byte codec reference and the 2-byte check (`src/card.ts` `pack()`). Capacity is computed from `src/qr.ts` for any level (the site's `qrfit.ts` covers level L only). Version 22-L holds 983 card bytes bare and 949 with the viewer link.

### Loss classes

The ordering is a proposal for the owner to review.

| class | name | what it loses | why it sits here |
|---|---|---|---|
| 0 | none | nothing: a label that only repeats its code (`brain-fog` / "Brain fog") | the code already says it |
| 1 | time of day | times of entries, answers and procedures: rounded to 5, 15 or 60 minutes, then dropped (the entries keep their day); per series, for answers and procedures, or card-wide. A rung's loss is the information it removes from each time: log2 of the grid in minutes (2.3, 3.9, 5.9 bits), dropping log2 1440 = 10.5 bits | the facts and their values are unchanged; times are often most of a timestamped card's bytes (1,034 of the 1,704 of `timestamped`), and the owner's direction is to carry them and drop them first |
| 2 | presentation | display text of app codes (the codes stay); whether an explicit "no bleeding" was entered on the flow scale's "none" option | the facts and their codes are unchanged; a receiver shows a code instead of a word |
| 3 | precision | numeric resolution (BBT and wearable temperature to 0.05 / 0.1, sleep to 15 / 30 / 60 minutes, volume to 5 / 10 mL, custom quantities and each quantity component of a reading to 5 or 10 × a power of ten, at most a tenth of the typical value: blood pressure to 5 or 10 mm[Hg], heart rate to 5 /min); day, then month, of dates before the window | every fact is still there with its meaning; only its resolution falls, usually below what the measurement supports (a home thermometer's 0.01 °C, minute-exact sleep) |
| 4 | scale | ordinal scales collapsed (mood 7 → 5 → 3, energy 4 → 2, pain to none / mild / moderate / severe, flow categories to "bleeding"); codes merged into a verified parent (low back pain → backache, protected / unprotected → intercourse) | the facts stay but distinctions within them are lost, and a receiver may have used them (flow levels for heavy bleeding, pain bands for dysmenorrhea) |
| 5 | omission | several entries a day thinned to one, the explicit negatives of a series, one component of a reading (not blood pressure), then a whole series, least important first | a receiver can no longer see anything about that series; absence may now mean "dropped", and the card says only that it was reduced |
| 6 | window | the oldest days, in whole cycles (the window moves to the next bleeding onset; 30 days when there is none) | everything in those days is gone, including the bleeding record the card exists for |

The classes were renumbered when time of day was inserted as class 1 (the fit page shows their names: none, time of day, presentation, precision, scale, omission, window). Within classes 0–4 the loss of a step is its rung on its ladder (1 for the first rung, 2 for the second, ...) times the weight of its part (its position in the drop order). Within class 5 a step's loss is the part's position, so omission follows the order strictly; a card-wide time step weighs the sum of the timed parts' weights; thinning comes three quarters of a place before the part, its explicit negatives half a place, one component a quarter place.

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
| 23 | bleeding | the core fact; without it the card is not a period-tracking record |

`hints.priority` is a drop order, first dropped first. Its entries are part names and `custom:<code>` for one custom series. Listed entries come first, in the order given; every part not listed follows in the default order. A custom series not listed by its own code takes the place of its part (`custom`, or `vitals` for an R4 vital-sign code). So a complete list fixes the whole order, and a short one moves the named parts to the front.

The patient's identity is never dropped (only its birth date coarsened with history dates), and completeness statements are never dropped on their own: they are narrowed by the steps that make them untrue.

### Step catalogue

A step is `{kind, scope, component?, param?}`; `component` names one component of a components series.

| kind | scope | parameters | class | what is lost |
|---|---|---|---|---|
| `labels` | `redundant` | – | 0 | labels equal to their code |
| `times` | a series name, `custom:<code>`, `events` (answers and procedures), `all` | 5, 15, 60 (minutes), `drop` | 1 | times rounded (seconds dropped; never past 23:59), or dropped. Entries that become identical merge; a bleeding day whose states would then break the model's rules keeps its times |
| `thin` | a series name or `custom:<code>` | `first`, `last`, `max` (numbers; a reading by the sum of its numbers); a set series: `first` | 5 | all but one entry a day (a set: each item once, at its first time). A reading is kept or dropped whole, never mixed across readings |
| `labels` | `custom:<code>`, `other` | – | 2 | display text of a custom series' code, components and values, or of the other app codes |
| `flow-none` | bleeding | – | 2 | "none" on the flow scale becomes plain "no bleeding" |
| `grid` | bbt, skinTemp | 5, 10 (hundredths) | 3 | resolution |
| `grid` | sleep | 15, 30, 60 (minutes) | 3 | resolution |
| `grid` | volume | 5, 10 (mL) | 3 | resolution |
| `grid` | `custom:<code>` (quantity), or with `component` (a quantity component) | 5 or 10 × 10^k, above the current resolution, at most a tenth of the typical value | 3 | resolution of the series, or of that component in every reading |
| `history` | history | month, year | 3 | day, then month, of procedures before the window, condition onsets, birth date (a date that would then overlap the window keeps its precision; procedures that become equal merge) |
| `points` | mood | 5, 3 | 4 | the `coarsen.ts` mood maps |
| `points` | energy | 2 | 4 | exhausted → low, energized → high |
| `parent` | symptoms, sex | the parent | 4 | only merges whose is-a relation is in `codes-verified.json`: 279039007 → 161891005; 63537005, 2314005 → 70256003 |
| `bands` | pain | – | 4 | 0, 1–3 → 2, 4–6 → 5, 7–10 → 8 |
| `flow` | bleeding | – | 4 | flow categories become "bleeding" (the bleeding fact stays) |
| `negatives` | bleeding, pain, sex, `custom:<code>` (boolean) | – | 5 | explicit negatives become not recorded |
| `omit` | `custom:<code>` with `component` | – | 5 | one component of every reading; offered only for readings whose code has no R4 profile fixing its components, so never for blood pressure 85354-9: a lone systolic no longer conforms to the bp profile and reads as a complete measurement |
| `omit` | any part on the card | – | 5 | the whole part |
| `window` | window | days cut | 6 | the oldest days, to the next bleeding onset |

**Rounding against dropping times.** What each time step saves, measured by encoding (bytes; negative: the card grows):

| card | scope | 5 min | 15 min | 60 min | drop |
|---|---|---:|---:|---:|---:|
| timestamped (1,937 B) | all | 313 | 487 | 676 | 1,184 |
| | bbt | 50 | 85 | 122 | 311 |
| | symptoms | 29 | 48 | 86 | 203 |
| | mood | −84 | −59 | −7 | 152 |
| | energy | −95 | −91 | −65 | 39 |
| | bleeding | 18 | 29 | 42 | 68 |
| bp-twice-daily (1,801 B) | all | 238 | 371 | 518 | 334 |
| | blood pressure | −58 | −8 | 104 | −78 |
| | heart rate | −120 | −92 | 3 | 60 |
| | medications | 58 | 93 | 127 | 284 |

Since wave 6 a reading is identified by its time, so a time step keeps a day with two blood-pressure readings as it was when the readings would collide: dropping the times then reaches only the days with one reading (the drop column of bp-twice-daily, measured after wave 6; the other columns are unchanged).

Per series, rounding saves little and can grow the card: series logged at one check-in share their times, which the codec exploits, and rounding one of them breaks the sharing. With losses in bits of time information, the planner rounds where that pays (bleeding to 15 minutes on timestamped; every time to 5 minutes as bp-twice-daily's first step) and otherwise drops; the ladder is not tuned to favour rounding.

The two invented steps came from where the bytes go (`cy_trace` categories). Sleep, skin temperature and custom quantities dominate the large cards, and the precision rungs take most of the way to Version 22. Explicit negatives (`no-bleeding`, pain 0, a migraine diary's "no" days) are a large share of some series; dropping them first keeps every positive fact, the ones a completeness statement is about.

### Default heuristic

Every candidate is measured by encoding the reduced model with the codec. Among candidates that save bytes, the chooser takes the lowest loss class; within it the most bytes per loss unit (class 5: the drop order). It never takes a higher class while a lower one that saves bytes is available, unless `preferWindowOverSeries` puts the window (class 6) before omission. A test checks the class rule on every round of the search.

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

Measured on the wave-4 model (14 personas) at Version 22-L with the viewer link, in one process, before (the committed prototype, with its marker) and after (lazy measuring and the cache, cold cache):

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

**power-tracker**, 1154 bytes untouched (25-L); plan: 5 steps → 924 bytes (22-L); 705 ms

| point | card bytes | QR | highest class | steps added |
|---|---:|---|---|---|
| 0 | 1154 | 25-L | – | (untouched) |
| 1 | 1131 | 25-L | 2 | flow-none(bleeding) |
| 2 | 1091 | 24-L | 3 | grid(sleep, 30) |
| 3 | 1052 | 24-L | 3 | grid(sleep, 60) |
| 4 | 961 | 23-L | 3 | grid(bbt, 5) |
| 5 ◀ | 924 | 22-L | 3 | grid(bbt, 10) |
| 6 | 904 | 22-L | 4 | points(energy, 2) |
| 7 | 884 | 22-L | 4 | points(mood, 5) |
| 8 | 876 | 22-L | 4 | parent(sex, unspecified) |
| 9 | 872 | 21-L | 4 | points(mood, 3) |
| 10 | 862 | 21-L | 4 | bands(pain) |
| 11 | 851 | 21-L | 4 | flow(bleeding) |
| 12 | 830 | 21-L | 5 | omit(source) |
| 13 | 758 | 20-L | 5 | omit(energy) |
| 14 | 674 | 19-L | 5 | omit(mood) |
| 15 | 574 | 17-L | 5 | omit(sleep) |
| 16 | 568 | 17-L | 5 | negatives(sex) |
| 17 | 535 | 16-L | 5 | omit(sex) |
| 18 | 463 | 15-L | 5 | omit(mucus) |
| 19 | 288 | 12-L | 5 | omit(symptoms) |
| 20 | 255 | 11-L | 5 | omit(ovulationTest) |
| 21 | 243 | 11-L | 5 | omit(progesteroneTest) |
| 22 | 119 | 8-L | 5 | omit(bbt) |
| 23 | 93 | 7-L | 5 | omit(medications) |
| 24 | 71 | 6-L | 5 | negatives(pain) |
| 25 | 52 | 5-L | 5 | omit(pain) |
| 26 | 43 | 5-L | 5 | omit(intervals) |
| 27 | 35 | 4-L | 5 | omit(pregnancyTest) |
| 28 | 26 | 4-L | 5 | negatives(bleeding) |
| 29 | 8 | 3-L | 5 | omit(bleeding) |

**own-vocabulary**, 1573 bytes untouched (30-L); plan: 14 steps → 936 bytes (22-L); 1399 ms

| point | card bytes | QR | highest class | steps added |
|---|---:|---|---|---|
| 0 | 1573 | 30-L | – | (untouched) |
| 1 | 1554 | 29-L | 0 | labels(redundant) |
| 2 | 1538 | 29-L | 2 | labels(other) |
| 3 | 1491 | 29-L | 2 | labels(custom:energy) |
| 4 | 1449 | 28-L | 2 | labels(custom:emotions) |
| 5 | 1438 | 28-L | 2 | labels(custom:cervix-position) |
| 6 | 1437 | 28-L | 2 | flow-none(bleeding) |
| 7 | 1263 | 26-L | 3 | grid(sleep, 15) |
| 8 | 1164 | 25-L | 3 | grid(skinTemp, 5) |
| 9 | 1121 | 25-L | 3 | grid(sleep, 30) |
| 10 | 1084 | 24-L | 3 | grid(sleep, 60) |
| 11 | 1046 | 24-L | 3 | grid(skinTemp, 10) |
| 12 | 1035 | 23-L | 4 | flow(bleeding) |
| 13 | 1034 | 23-L | 4 | history(history, year) |
| 14 ◀ | 936 | 22-L | 5 | omit(sleep) |
| 15 | 794 | 20-L | 5 | omit(skinTemp) |
| 16 | 793 | 20-L | 5 | parent(sex, unspecified) |
| 17 | 525 | 16-L | 5 | omit(custom:emotions) |
| 18 | 401 | 14-L | 5 | omit(custom:energy) |
| 19 | 314 | 12-L | 5 | omit(custom:cervix-position) |
| 20 | 295 | 12-L | 5 | omit(custom:431416001) |
| 21 | 274 | 11-L | 5 | omit(custom:25064002) |
| 22 | 241 | 11-L | 5 | omit(sex) |
| 23 | 122 | 8-L | 5 | omit(symptoms) |
| 24 | 95 | 7-L | 5 | omit(medications) |
| 25 | 83 | 6-L | 5 | omit(intervals) |
| 26 | 42 | 5-L | 5 | negatives(bleeding) |
| 27 | 24 | 4-L | 5 | omit(bleeding) |

**wellness-diary**, 1862 bytes untouched (32-L); plan: 12 steps → 906 bytes (22-L); 760 ms

| point | card bytes | QR | highest class | steps added |
|---|---:|---|---|---|
| 0 | 1862 | 32-L | – | (untouched) |
| 1 | 1852 | 32-L | 0 | labels(redundant) |
| 2 | 1795 | 32-L | 2 | labels(custom:migraine-triggers) |
| 3 | 1784 | 32-L | 2 | labels(custom:caffeine) |
| 4 | 1603 | 30-L | 3 | grid(sleep, 15) |
| 5 | 1506 | 29-L | 3 | grid(custom:LOINC 41950-7, 5) |
| 6 | 1426 | 28-L | 3 | grid(custom:resting-heart-rate, 5) |
| 7 | 1139 | 25-L | 3 | grid(custom:LOINC 41950-7, 500) |
| 8 | 1092 | 24-L | 3 | grid(sleep, 30) |
| 9 | 1057 | 24-L | 3 | grid(sleep, 60) |
| 10 | 1021 | 23-L | 3 | grid(custom:caffeine, 10) |
| 11 | 1010 | 23-L | 4 | bands(pain) |
| 12 ◀ | 906 | 22-L | 5 | omit(sleep) |
| 13 | 872 | 21-L | 5 | negatives(custom:37796009) |
| 14 | 641 | 18-L | 5 | omit(custom:caffeine) |
| 15 | 397 | 14-L | 5 | omit(custom:LOINC 41950-7) |
| 16 | 303 | 12-L | 5 | omit(custom:migraine-triggers) |
| 17 | 183 | 9-L | 5 | omit(custom:resting-heart-rate) |
| 18 | 170 | 9-L | 5 | omit(custom:37796009) |
| 19 | 61 | 5-L | 5 | omit(medications) |
| 20 | 24 | 4-L | 5 | omit(pain) |
| 21 | 8 | 3-L | 5 | omit(bleeding) |

**timestamped**, 1937 bytes untouched (33-L); plan: 7 steps → 877 bytes (22-L); 1894 ms

| point | card bytes | QR | highest class | steps added |
|---|---:|---|---|---|
| 0 | 1937 | 33-L | – | (untouched) |
| 1 | 1785 | 32-L | 1 | times(mood, drop) |
| 2 | 1486 | 29-L | 1 | times(bbt, drop) |
| 3 | 1292 | 26-L | 1 | times(symptoms, drop) |
| 4 | 1114 | 24-L | 1 | times(energy, drop) |
| 5 | 1028 | 23-L | 1 | times(ovulationTest, drop) |
| 6 | 960 | 23-L | 1 | times(sex, drop) |
| 7 ◀ | 877 | 22-L | 1 | times(pain, drop) |
| 8 | 846 | 21-L | 1 | times(bleeding, 15) |
| 9 | 802 | 20-L | 1 | times(medications, drop) |
| 10 | 755 | 20-L | 1 | times(bleeding, drop) |
| 11 | 753 | 20-L | 1 | times(events, 5) |
| 12 | 748 | 20-L | 1 | times(events, drop) |
| 13 | 747 | 20-L | 1 | times(pregnancyTest, 5) |
| 14 | 745 | 20-L | 1 | times(bleeding, 60) |
| 15 | 743 | 20-L | 1 | times(pregnancyTest, drop) |
| 16 | 655 | 18-L | 3 | grid(bbt, 5) |
| 17 | 622 | 18-L | 3 | grid(bbt, 10) |
| 18 | 606 | 18-L | 4 | points(energy, 2) |
| 19 | 605 | 18-L | 4 | history(history, year) |
| 20 | 582 | 17-L | 4 | points(mood, 5) |
| 21 | 546 | 17-L | 4 | flow(bleeding) |
| 22 | 518 | 16-L | 4 | times(bleeding, drop) |
| 23 | 511 | 16-L | 4 | parent(sex, unspecified) |
| 24 | 504 | 16-L | 4 | points(mood, 3) |
| 25 | 494 | 16-L | 4 | bands(pain) |
| 26 | 477 | 16-L | 5 | omit(source) |
| 27 | 412 | 15-L | 5 | omit(energy) |
| 28 | 334 | 13-L | 5 | omit(mood) |
| 29 | 303 | 12-L | 5 | omit(sex) |
| 30 | 225 | 10-L | 5 | omit(symptoms) |
| 31 | 195 | 10-L | 5 | omit(ovulationTest) |
| 32 | 67 | 6-L | 5 | omit(bbt) |
| 33 | 60 | 5-L | 5 | omit(medications) |
| 34 | 50 | 5-L | 5 | thin(pain, last) |
| 35 | 39 | 5-L | 5 | omit(pain) |
| 36 | 35 | 4-L | 5 | omit(answers) |
| 37 | 32 | 4-L | 5 | omit(procedures) |
| 38 | 29 | 4-L | 5 | omit(intervals) |
| 39 | 27 | 4-L | 5 | omit(pregnancyTest) |
| 40 | 8 | 3-L | 5 | omit(bleeding) |

**bp-twice-daily**, 1801 bytes untouched (32-L); plan: 6 steps → 810 bytes (21-L); 1365 ms

Since wave 6 a reading is identified by its time, so dropping the blood-pressure times is a no-op on a day with two readings (the planner keeps such a day as it was). The plan therefore rounds every time to the hour instead; the times of blood pressure go only after thinning to one reading a day (point 13).

| point | card bytes | QR | highest class | steps added |
|---|---:|---|---|---|
| 0 | 1801 | 32-L | – | (untouched) |
| 1 | 1563 | 29-L | 1 | times(all, 5) |
| 2 | 1363 | 27-L | 1 | times(medications, drop) |
| 3 | 1152 | 25-L | 1 | times(all, 60) |
| 4 | 1116 | 25-L | 1 | times(custom:LOINC 8867-4, drop) |
| 5 | 995 | 23-L | 3 | grid(custom:LOINC 85354-9 > LOINC 8462-4, 5) |
| 6 ◀ | 810 | 21-L | 3 | grid(custom:LOINC 85354-9 > LOINC 8480-6, 5) |
| 7 | 730 | 19-L | 3 | grid(custom:LOINC 8867-4, 5) |
| 8 | 701 | 19-L | 3 | grid(custom:LOINC 85354-9 > LOINC 8480-6, 10) |
| 9 | 690 | 19-L | 4 | flow(bleeding) |
| 10 | 669 | 19-L | 5 | omit(source) |
| 11 | 660 | 18-L | 5 | omit(symptoms) |
| 12 | 417 | 15-L | 5 | thin(custom:LOINC 85354-9, first) |
| 13 | 378 | 13-L | 5 | times(custom:LOINC 85354-9, drop) |
| 14 | 377 | 13-L | 5 | history(history, year) |
| 15 | 176 | 9-L | 5 | omit(custom:LOINC 85354-9) |
| 16 | 65 | 6-L | 5 | omit(custom:LOINC 8867-4) |
| 17 | 32 | 4-L | 5 | omit(medications) |
| 18 | 26 | 4-L | 5 | omit(conditions) |
| 19 | 8 | 3-L | 5 | omit(bleeding) |

## What was decided about marking a reduced card

The prototype proposed a model field listing the steps. The owner chose a single flag instead:

- **Model.** `reduced?: boolean | null` at the top level (canonical `false`): the sender deliberately coarsened or left out data to fit a size. It says nothing about which.
- **FHIR.** `Bundle.meta.tag` = `http://terminology.hl7.org/CodeSystem/v3-ObservationValue#SUBSETTED` (display "subsetted"), the tag FHIR uses for any view from which information has been removed.
- **Here.** `apply` sets the flag for any step of class 1 or higher; the lifter sets it for any loss in the lift ("reduced is reduced", `LOSES`) and reads the tag back as `reduced: true` (exact, equivalence E15). The prototype's interim interval marker (about 55 bytes) and its unpublished code system are gone, with the `marker` option: a caller that wants no flag must clear the field itself, and nothing here offers a switch that would hide a reduction.
- **Consequence.** A receiver can no longer tell which steps were taken. A viewer should treat every value of a reduced card as possibly coarsened and every absent series as possibly dropped, and should infer "no bleeding" from absence only where a surviving `complete` statement covers the day (the planner never leaves a `complete` statement that a step broke).

## Judgment calls for review

1. **Loss class order**, in particular time of day (1) first, scale (4) before omission (5) and window (6) last. Collapsing flow categories to "bleeding" (class 4) is taken before omitting energy (class 5) by this rule; for heavy-bleeding cards a receiver may value flow levels more than a mood series. Pinning `bleeding` or `forbid: ["flow("]` changes it.
2. **The priority table**: custom series at position 6 as one group (a migraine diary's own series are its point, yet they go before symptoms; `priority: ["custom:<code>", ...]` now ranks one series apart), and vital signs at 13, after BBT and before medications.
3. **Blood pressure is dropped only whole.** One component of a reading may be dropped only when no R4 profile fixes the code's components; for 85354-9 a lone systolic would no longer conform and would read as a complete measurement. Precision steps are per component (systolic and diastolic separately).
4. **8310-5 stays BBT, several readings included.** MODEL.md §5 defines 8310-5 as the built-in BBT (waking readings) and puts other temperatures under other codes; with wave 5 several readings a day are BBT entries with their times. A fever log coded 8310-5 is therefore carried as BBT entries; recoding it would invent a code the source did not use.
5. **A damaged blood-pressure reading is left out whole** (a component in kPa, a missing value beside a value of its own); a reading that simply lacks one component in the input is carried as it is, as the model allows.
6. **Unit conversions into a vital sign's profile unit are spelling changes**, like hours to minutes. Pounds are an allowed weight unit and stay pounds; ounces convert to pounds.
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

23. **Guide codes** are not recognised by default (they lift exactly, as custom series, without bleeding semantics); the opt-in `guideCodes` recodes them as a reported change that loses nothing. Default-off keeps the project self-contained and never reinterprets an outside code silently; opt-in keeps real guide Bundles usable.
24. **Times of day on entries (wave 5).** The lifter writes one entry per fact. A time step that would leave a bleeding day with two untimed states keeps that day's times.
25. **Spelling changes that add rather than respell** (`layer0-added`, `device-attributed`, `asserter-added`) are in the spelling class: they lose nothing, but they do assert something the input did not say.
26. **meta.profile** is conformant only when it names the resource's own profile, as `fromBundle` accepts it; a sibling profile of this project, any other URL, or a repeat is an element the card does not carry (`element-dropped`, a loss).
27. **A time without seconds** is not an R4 dateTime: its time is dropped (`time-dropped`, a loss) and the fact is carried on its day, rather than the whole fact being left out as malformed.
28. **Readings are identified by their time** (wave 6), like bleeding: two different readings of one components series at one time, or two without a time on one day, are both left out as a contradiction, as for every other contradiction; the planner's time steps keep a day of readings as it was when rounding or dropping its times would make two readings collide.
29. **One unit per component code on the card** (wave 6): the most common shape and unit over every components series, so a component shared by two series converts (exactly) or drops in the series that differs.

## Findings outside this directory

No defects found in `model.ts`, `to-bundle.ts` or `coarsen.ts` while building on them. Gaps that set the lifter's boundaries:

- Free text (`valueString`, notes) has no place, so an app's diary entries are left out.
- 8310-5 can only be BBT, so a fever log coded 8310-5 is carried as BBT entries rather than as a temperature series of its own (judgment call 4).
- `site/shared/qrfit.ts` computes capacity at level L only; `plan.ts` has its own capacity for every level (same method).
