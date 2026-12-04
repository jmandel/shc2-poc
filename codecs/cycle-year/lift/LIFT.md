# cycle-year: lifting Bundles and fitting cards to a size

Two tools around the cycle-year model, both experimental:

- **The lifter** (`lift.ts`) reads any FHIR R4 Bundle that says things the model can say and returns a model plus a report on every input resource. `fromBundle` in `to-bundle.ts` accepts only the exact shape `toBundle` emits; the lifter accepts the shapes real exporters produce.
- **The planner** (`plan.ts`, `steps.ts`) fits a model into a target size by named, ordered reductions, the way a query planner produces an explainable plan. It uses only the options the owner has approved (`APPROVED_STEPS`). It returns the plan, the reduced model (marked `reduced`), and the frontier from the untouched card down to the smallest reachable one. The plan is the sender's record; the card itself says only that it was reduced.

All data used here is synthetic.

## Files

| file | what |
|---|---|
| `lift.ts` | `lift(bundle, options)` → `{ok, model, report}`; `formatReport`; the reason table `REASONS`, the allow groups `ALLOW_GROUPS`, and `MODIFIER_HANDLING` (how each R4 isModifier element is treated) |
| `equiv.ts` | `CONFORMANT` and `SPELLING` (the three-outcome table below) and `equivalentBundles(a, b)`, which compares two Bundles modulo exactly those |
| `steps.ts` | the step catalogue: `candidates(model, hints)`, `applyStep(model, step)`, the `PRIORITY` table, the verified `PARENTS` merges, completeness narrowing |
| `plan.ts` | `plan(model, target, hints, run)`, `apply(model, steps)`, `explain(result)` and `explainRows(result)`, `pointModel`, QR capacity for any version, level and form, the codec as a dependency (`Codec`, `moduleEncoder`, `cardBytes`) |
| `reductions.ts` | `bun codecs/cycle-year/lift/reductions.ts` measures every option, approved or not, on every persona; writes `REDUCTIONS.md` and `reductions/*.json` |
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
| `MedicationStatement` (`medicationCodeableConcept`, or `medicationReference` to a Medication with a code; optional `dosage[0].doseAndRate[0].doseQuantity` in a UCUM unit) on one day | `medications` (including exact `dose` when recorded) |
| `Procedure` with a code and a date (any precision before the window, a full date inside it) | `procedures` |
| `Condition` with a code | `conditions` with the stated status and onset |
| a custom quantity | magnitude below 10^9 and at most 6 decimals (MODEL.md `quantity-magnitude`); otherwise left out (`out-of-range`, `precision`) |
| units that convert exactly: `h`, `s`, `d` to `min`; `L`, `cL`, `dL`, `cm3` to `mL`; `Cel` and `[degF]` BBT readings when the conversion is exact in hundredths | carried exactly |
| an R4 vital-sign code (heart rate, respiratory rate, SpO2, height, head circumference, weight, BMI, oral or other site temperatures, and the validator's other related codes), with or without the vital-signs category | a custom series (the model writes the category). A code with its own R4 profile takes that profile's unit: as given, or converted exactly (`{beats}/min`, `/s`, `/h` → `/min`; a fraction `1` → `%`; `m`, `mm` → `cm`; `[ft_i]` → `[in_i]`; `mg` → `kg` or `g`; `[oz_av]` → `[lb_av]`; `kg.m-2` → `kg/m2`) |
| an Observation with `component[]` and no value of its own (blood pressure 85354-9, a vitals panel 85353-1 with components, an app's multi-part check-in) | a components series: each component a boolean, a concept or a quantity (`valueInteger` as unit `1`); one shape and one unit per component code on the whole card, across every components series (the most common; others convert exactly, a spelling change, or are dropped from their reading, a loss); every reading is an entry, repeats and several at one time or without a time included; a reading with no component left is left out (`component-dropped`); a component quantity holds magnitudes below 10^9 with at most 6 decimals (others are dropped from the reading); in a vital-sign series the quantity components take the R4 vitals units, and 85354-9's 8480-6 / 8462-4 take `mm[Hg]` (`cm[Hg]` converts) |
| a reading that lacks one blood-pressure component | carried as it is (the model allows it; MAPPING.md §1 notes it then does not conform to the bp profile) |
| Bundle.meta.tag SUBSETTED (v3-ObservationValue) | `reduced: true`, exact (any loss in the lift also sets it, below) |
| SUBSETTED on one resource | `reduced: true`, a named change (the model's flag is card-wide) |
| proposed `basal-body-temperature` | BBT (`bbt`), including optional `reading-excluded` and `reading-exclusion-reason` components; several readings on one day are several BBT entries. LOINC 8310-5 (clinical body temperature / fever) lifts as a separate vital-sign custom series so fever readings never mix into fertility BBT. |
| `effectiveDateTime` with a time, `effectiveInstant`, a Period within one day | that day (the date as written, in the offset given); the time is a named change, except BBT readings that all share one time and offset, which the model carries |
| a time of day on a fact (`effectiveDateTime` / `performedDateTime` with a time) | the entry's `time` (one entry per fact; MODEL.md wave 5), `answers[].time`, `procedures[].time` inside the window. `Z` and zero fractional seconds are a spelling change (`time-spelling`). A loss: a non-zero fraction (`time-fraction`), no seconds (not an R4 dateTime), no UTC offset, an offset the model cannot hold, a procedure before the window, an interval or a Period (`time-dropped`, the detail says which) |
| several facts of one series on one day, procedures, answers, conditions | every fact is carried (MODEL.md §8, §14): one entry each, with its time; identical facts are two entries, and disagreeing ones (two bleeding states at one time, an untimed state beside a timed one, a medication taken and not taken at one time, two readings at one time, a question answered differently, a condition stated twice differently) are all carried as recorded. Bleeding and flow facts at one day and time are a multiset (MAPPING.md): each flow-none fact pairs with a false bleeding fact and each flow level with a true one; a flow fact with none left to pair with implies its own bleeding fact (`layer0-added`, a spelling change). There is no limit per day; over 20,000 facts on the card the lift is refused (`limit`): which facts to leave out would be a choice the lifter does not make |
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

- **Not losing:** what the profiles allow is not reported at all (below). The spelling changes are reported, lose nothing, and do not flag the card; strict mode still refuses them. Their reasons: `time-spelling`, `unit-converted`, `unit-assumed`, `period-to-day`, `value-as-quantity`, `contained-patient`, `subject-added`, `patient-added`, `category-added`, `fixed-display-added`, `wrapped`, `window-from-facts`, `state-merged`, `label-added`, `medication-inlined`, `medication-resource`, `reference-spelling`, `layer0-added`, `device-attributed`, `asserter-added`, plus `window-inferred` (a caller's window) and the opt-in `guide-code`.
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
| **conformant** | repeated facts (two identical facts are two entries); entry order, key order, whitespace, trailing decimal zeros; any distinct fullUrl and Resource.id, and a reference R4 resolves inside the Bundle (the entry's exact fullUrl, a relative Type/id against the referring entry's RESTful fullUrl base, `#id` for a contained resource); Bundle.meta.tag SUBSETTED with or without its display; meta.profile naming the resource's own profile (`PROFILE_URL(profileNameOf(resource))` from `to-bundle.ts`; `cycle-year-bundle` on the Bundle), once; a display identical to the one the decoder writes | nothing | as is |
| **spelling change** | `Z` for +00:00 and zero fractional seconds (`time-spelling`); an exact unit conversion (`unit-converted`) or a unit string read as its UCUM code (`unit-assumed`); a one-day Period of dates on a per-day fact (`period-to-day`); valueInteger for a quantity with unit 1 (`value-as-quantity`); a contained Patient (`contained-patient`); no subject with one Patient (`subject-added`); no Patient, or an empty one (`patient-added`); the vital-signs category absent (`category-added`); a fixed display absent (`fixed-display-added`); a single resource (`wrapped`); no window Observation (`window-from-facts`); a state as daily facts or as Periods that overlap or touch, or coverage statements of one status that overlap (`state-merged`); a label on some codings of a concept only (`label-added`); a Medication with only a code (`medication-inlined`, `medication-resource`); a reference R4 does not resolve but that names exactly one entry by type and id: Type/id from a urn:uuid or resource:N entry, Type/id/_history/n, an absolute URL that is no entry's fullUrl (`reference-spelling`; one that names no entry, or several, stays unresolved); and three additions that lose nothing: the bleeding fact a flow fact implies (`layer0-added`), the one source Device on a fact that named none (`device-attributed`), the person as asserter (`asserter-added`) | a named change, `loss: false` | not flagged; strict mode refuses |
| **loss** | anything the card will not carry, however small: meta.versionId, lastUpdated, source, security, other tags; narrative of any kind; Bundle.id, total, identifier, timestamp, link; entry.search and request; a display on a standard code that differs from the decoder's (the app's wording); Coding.version, userSelected, id; unit text other than the code; Reference.display, type, identifier; element ids anywhere; extensions anywhere; and every exclusion | a named change or exclusion, `loss: true` | flagged reduced |

**Nearly any Bundle not written by this project's decoder is therefore reported as changed, and most as reduced.** That is the intended meaning: a reader of the card should know when the card is not everything the sender had, however minor the missing part.

**Every key is accounted for.** The lifter records the JSON paths it carries (`taken`); the paths under a note are accounted by the note. Every other key of every input resource is reported generically as `element-dropped` with its path (a loss), so a key the lifter never looked at can no longer pass silently. The test of this is the profiles' mechanical generator below.

**SNOMED CT in another letter case** (`HTTP://SNOMED.INFO/SCT`) is another code system for the lifter and `equiv.ts`, as it is for `model.ts`: `validate` accepts it as an escape (only the exact `http://snomed.info/sct` folds to a bare id), and the profiles treat it as a different system.

## Guarantees and tests

- `lift(toBundle(m))` equals `normalize(m)` in strict mode, every resource exact, for the 14 personas, 120 random models and 6 random models at the limits (`randomModel` from `codec-fixtures.ts`; they include `reduced`, blood pressure and app readings with every component shape).
- 23 variants on 16 base Bundles (10 personas, vitals-follow-up among them, and 6 random models), from `variants.ts`:
  - Reshapings that keep the model (shuffled entries; `urn:uuid` fullUrls; RESTful fullUrls with relative references and each resource's own profile; the same with `_history` references, a spelling change; the Patient contained in every fact; no subjects; displays added to standard codes, guide displays removed, unit text; sleep in hours and volume in L; contraception as daily facts). States split into overlapping Periods are a spelling change. Each lifts to the same model and the Bundles are equivalent. Facts repeated: each repeat is a further entry, conformant, as `fromBundle` reads it.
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

### The owner's decisions (strictly omission-only)

`APPROVED_STEPS` in `steps.ts` records them; the planner uses approved options only, and `apply()` refuses any other (`experimental: true` is for `reductions.ts` measurement only). **Every approved reduction is strictly omission-only**: no step ever alters a recorded value, rounds a temperature (`0.01 °C` / `0.01 °F` preserved verbatim), rounds sleep duration, rounds times of day, collapses a scale, or coarsens a date. Every fact remaining on a reduced card is verbatim as recorded.

| measure | approved | rejected |
|---|---|---|
| times of day | dropped (facts keep their dates) | every rounding rung (1, 5, 15, 60 minutes) |
| basal temperature, wearable skin temperature (absolute and deviation), body-temperature vital signs | as recorded (`0.01°` preserved) | every grid rung (0.05, 0.1, coarser) |
| sleep duration | as recorded (exact minutes) | every grid rung (5, 15, 30, 60 minutes) |
| blood pressure | as recorded (dropped only whole, never split or `max`-thinned) | every rung, component drop, `thin(max)` |
| other measurements and custom quantities (heart rate, respiratory rate, SpO2, weight, height, BMI, menstrual volume, step count, ...) | as recorded | every rung |
| numeric and ordinal scales (pain, mood, energy, flow level), codes | as recorded | bands, shorter scales, flow levels as "bleeding", parent codes |
| history dates | as recorded | month, year |
| omissions: display text (with opaque-code and rich free-text guard), the flow scale's "none" fact, explicit negatives, one entry a day (narrowing `coverage`), a component (not BP), a series (keeping `source` above `skinTemp`), the oldest days | approved | |

Four clinical guardrails apply on top of the omission ladder:
- **Thinning narrows completeness**: thinning a multi-entry series to one entry per day narrows any `"complete"` logging-completeness statement on that series to `"incomplete"`, so a receiver never sees a thinned day marked complete.
- **No `max`-thinning on multi-component readings**: blood pressure and other component panels cannot be thinned with `max` (which has no single scalar maximum); only `first` or `last` whole readings are allowed, and BP components are never split.
- **Wearable device attribution preserved**: while `skinTemp` remains on the card, `omit(source)` is weighted above `skinTemp` so the wearable device name is not stripped before its temperature series.
- **Opaque-code and rich free-text label guard**: labels whose codes are opaque identifiers (UUIDs, numeric IDs, hashes) or whose display text carries multi-word free-text meaning beyond the code are moved from presentation (class 2) to omission (class 5) so meaningful text is not silently stripped early.

| kind | effect |
|---|---|
| `times` with `drop`; `labels`; `flow-none`; `negatives`; `thin`; `omit`; `window` | omits |
| `times` with a rung; `grid`; `history`; `points`; `parent`; `bands`; `flow` | alters (all rejected) |

### Loss classes

| class | name | approved options |
|---|---|---|
| 0 | none | a label that only repeats its code |
| 1 | time of day | times dropped; per series, for answers and procedures, or card-wide |
| 2 | presentation | display text of human-readable app codes; the flow scale's "none" fact |
| 3 | precision | none (all value-altering precision rungs rejected) |
| 4 | scale | none (all scale collapses rejected) |
| 5 | omission | several entries a day thinned to one, explicit negatives, opaque/rich labels, one component of a reading (not blood pressure), a whole series, least important first |
| 6 | window | the oldest days, in whole cycles (to the next bleeding onset; 30 days when there is none) |

Within classes 0–4 the loss of a step is its rung on its ladder times the weight of its part (its position in the drop order); a time rung's loss is log2 of its grid in minutes (the minute rung, which only drops seconds, 0.1; dropping 10.5). Within class 5 a step's loss is the part's position, so omission follows the order strictly; a card-wide time step weighs the sum of the timed parts' weights; thinning comes three quarters of a place before the part, its explicit negatives half a place, one component a quarter place. A step is taken only when it makes the card smaller.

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

The patient's identity is never dropped, and completeness statements are never dropped on their own: they are narrowed by the steps that make them untrue.

### Step catalogue

A step is `{kind, scope, component?, param?}`; `component` names one component of a components series.

| kind | scope | parameters | class | status | what the card no longer carries, or what it changes |
|---|---|---|---|---|---|
| `labels` | `redundant` | – | 0 | approved | labels equal to their code |
| `times` | a series name, `custom:<code>`, `events` (answers and procedures), `all` | `drop` | 1 | approved | times of day; the facts keep their day |
| `times` | same | 1, 5 (minutes) | 1 | approved | times rounded |
| `times` | same | 15, 60 (minutes) | 1 | rejected | times rounded |
| `labels` | `custom:<code>`, `other` | – | 2 | approved | display text of a custom series' code, components and values, or of the other app codes |
| `flow-none` | bleeding | – | 2 | approved | the flow fact "none" beside an explicit no-bleeding |
| `grid` | bbt, skinTemp, body-temperature vital signs (0.05, 0.1 degree); sleep (5 min) | the grid | 3 | approved | values rounded |
| `grid` | sleep (15, 30, 60 min); volume (5, 10 mL); `custom:<code>` or one quantity component (1, 2, 5 × 10^k above the recorded resolution, at most a tenth of the typical value) | the grid | 3 | rejected | values rounded |
| `history` | history | month, year | 3 | rejected | day, then month, of dates before the window, condition onsets, the birth date |
| `points` | mood (5, 3), energy (2) | the scale | 4 | rejected | levels collapsed |
| `parent` | symptoms, sex | the parent | 4 | rejected | codes replaced by a verified parent |
| `bands` | pain | – | 4 | rejected | scores replaced by bands |
| `flow` | bleeding | – | 4 | rejected | flow levels replaced by "bleeding" |
| `negatives` | bleeding, pain, sex, `custom:<code>` (boolean) | – | 5 | approved | explicit negatives |
| `thin` | a series name or `custom:<code>` | `first`, `last`, `max`; a set series: `first` | 5 | approved | all but one entry a day (a set: each item once); a reading is kept or left out whole |
| `omit` | `custom:<code>` with `component` | – | 5 | approved | one component of every reading; never for a code whose R4 profile fixes its components (blood pressure) |
| `omit` | any part on the card | – | 5 | approved | the whole part |
| `window` | window | days cut | 6 | approved | the oldest days |

What each option buys, and what each altering option would change, is measured in `REDUCTIONS.md` (generated by `reductions.ts`, data in `reductions/`).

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

949 card bytes; approved options only. ◀ marks the plan. Step ids shorten app systems to `custom:<code>` and LOINC to `LOINC <code>`.

**power-tracker**, 1154 bytes untouched (25-L); plan: 5 steps → 890 bytes (22-L); 499 ms

| point | card bytes | QR | highest class | steps added |
|---|---:|---|---|---|
| 0 | 1154 | 25-L | – | (untouched) |
| 1 | 1131 | 25-L | 2 | flow-none(bleeding) |
| 2 | 1040 | 24-L | 3 | grid(bbt, 5) |
| 3 | 1003 | 23-L | 3 | grid(bbt, 10) |
| 4 | 982 | 23-L | 5 | omit(source) |
| 5 ◀ | 890 | 22-L | 5 | omit(energy) |
| 6 | 782 | 20-L | 5 | omit(mood) |
| 7 | 602 | 18-L | 5 | omit(sleep) |
| 8 | 597 | 18-L | 5 | negatives(sex) |
| 9 | 556 | 17-L | 5 | omit(sex) |
| 10 | 484 | 16-L | 5 | omit(mucus) |
| 11 | 308 | 12-L | 5 | omit(symptoms) |
| 12 | 276 | 12-L | 5 | omit(ovulationTest) |
| 13 | 263 | 11-L | 5 | omit(progesteroneTest) |
| 14 | 139 | 8-L | 5 | omit(bbt) |
| 15 | 113 | 8-L | 5 | omit(medications) |
| 16 | 91 | 7-L | 5 | negatives(pain) |
| 17 | 61 | 5-L | 5 | omit(pain) |
| 18 | 52 | 5-L | 5 | omit(intervals) |
| 19 | 45 | 5-L | 5 | omit(pregnancyTest) |
| 20 | 35 | 4-L | 5 | negatives(bleeding) |
| 21 | 8 | 3-L | 5 | omit(bleeding) |

**own-vocabulary**, 1573 bytes untouched (30-L); plan: 10 steps → 949 bytes (22-L); 1108 ms

| point | card bytes | QR | highest class | steps added |
|---|---:|---|---|---|
| 0 | 1573 | 30-L | – | (untouched) |
| 1 | 1554 | 29-L | 0 | labels(redundant) |
| 2 | 1538 | 29-L | 2 | labels(other) |
| 3 | 1491 | 29-L | 2 | labels(custom:flowly|energy) |
| 4 | 1449 | 28-L | 2 | labels(custom:flowly|emotions) |
| 5 | 1438 | 28-L | 2 | labels(custom:flowly|cervix-position) |
| 6 | 1437 | 28-L | 2 | flow-none(bleeding) |
| 7 | 1331 | 27-L | 3 | grid(sleep, 5) |
| 8 | 1232 | 26-L | 3 | grid(skinTemp, 5) |
| 9 | 1195 | 25-L | 3 | grid(skinTemp, 10) |
| 10 ◀ | 949 | 22-L | 5 | omit(sleep) |
| 11 | 806 | 21-L | 5 | omit(skinTemp) |
| 12 | 537 | 17-L | 5 | omit(custom:flowly|emotions) |
| 13 | 413 | 15-L | 5 | omit(custom:flowly|energy) |
| 14 | 326 | 13-L | 5 | omit(custom:flowly|cervix-position) |
| 15 | 307 | 12-L | 5 | omit(custom:431416001) |
| 16 | 286 | 12-L | 5 | omit(custom:25064002) |
| 17 | 252 | 11-L | 5 | omit(sex) |
| 18 | 134 | 8-L | 5 | omit(symptoms) |
| 19 | 106 | 7-L | 5 | omit(medications) |
| 20 | 94 | 7-L | 5 | omit(intervals) |
| 21 | 53 | 5-L | 5 | negatives(bleeding) |
| 22 | 25 | 4-L | 5 | omit(bleeding) |

**wellness-diary**, 1862 bytes untouched (32-L); plan: 7 steps → 769 bytes (20-L); 581 ms

| point | card bytes | QR | highest class | steps added |
|---|---:|---|---|---|
| 0 | 1862 | 32-L | – | (untouched) |
| 1 | 1852 | 32-L | 0 | labels(redundant) |
| 2 | 1795 | 32-L | 2 | labels(custom:codes|migraine-triggers) |
| 3 | 1784 | 32-L | 2 | labels(custom:codes|caffeine) |
| 4 | 1674 | 31-L | 3 | grid(sleep, 5) |
| 5 | 1418 | 28-L | 5 | omit(sleep) |
| 6 | 1384 | 27-L | 5 | negatives(custom:37796009) |
| 7 ◀ | 769 | 20-L | 5 | omit(custom:LOINC 41950-7) |
| 8 | 487 | 16-L | 5 | omit(custom:codes|caffeine) |
| 9 | 313 | 12-L | 5 | omit(custom:codes|resting-heart-rate) |
| 10 | 194 | 10-L | 5 | omit(custom:codes|migraine-triggers) |
| 11 | 181 | 9-L | 5 | omit(custom:37796009) |
| 12 | 73 | 6-L | 5 | omit(medications) |
| 13 | 24 | 4-L | 5 | omit(pain) |
| 14 | 8 | 3-L | 5 | omit(bleeding) |

**timestamped**, 1937 bytes untouched (33-L); plan: 8 steps → 866 bytes (21-L); 1203 ms

| point | card bytes | QR | highest class | steps added |
|---|---:|---|---|---|
| 0 | 1937 | 33-L | – | (untouched) |
| 1 | 1785 | 32-L | 1 | times(mood, drop) |
| 2 | 1486 | 29-L | 1 | times(bbt, drop) |
| 3 | 1295 | 26-L | 1 | times(symptoms, drop) |
| 4 | 1118 | 25-L | 1 | times(energy, drop) |
| 5 | 1032 | 23-L | 1 | times(ovulationTest, drop) |
| 6 | 963 | 23-L | 1 | times(sex, drop) |
| 7 | 962 | 23-L | 1 | times(pregnancyTest, 1) |
| 8 ◀ | 866 | 21-L | 1 | times(bleeding, drop) |
| 9 | 784 | 20-L | 1 | times(pain, drop) |
| 10 | 740 | 19-L | 1 | times(medications, drop) |
| 11 | 739 | 19-L | 1 | times(events, 5) |
| 12 | 734 | 19-L | 1 | times(events, drop) |
| 13 | 730 | 19-L | 1 | times(pregnancyTest, drop) |
| 14 | 641 | 18-L | 3 | grid(bbt, 5) |
| 15 | 608 | 18-L | 3 | grid(bbt, 10) |
| 16 | 591 | 17-L | 5 | omit(source) |
| 17 | 510 | 16-L | 5 | omit(energy) |
| 18 | 404 | 14-L | 5 | omit(mood) |
| 19 | 365 | 13-L | 5 | omit(sex) |
| 20 | 361 | 13-L | 5 | thin(symptoms, first) |
| 21 | 278 | 12-L | 5 | omit(symptoms) |
| 22 | 248 | 11-L | 5 | omit(ovulationTest) |
| 23 | 113 | 8-L | 5 | omit(bbt) |
| 24 | 109 | 7-L | 5 | thin(medications, first) |
| 25 | 101 | 7-L | 5 | omit(medications) |
| 26 | 87 | 6-L | 5 | thin(pain, first) |
| 27 | 86 | 6-L | 5 | negatives(pain) |
| 28 | 65 | 6-L | 5 | omit(pain) |
| 29 | 61 | 5-L | 5 | omit(answers) |
| 30 | 58 | 5-L | 5 | omit(procedures) |
| 31 | 55 | 5-L | 5 | omit(intervals) |
| 32 | 52 | 5-L | 5 | omit(pregnancyTest) |
| 33 | 38 | 5-L | 5 | thin(bleeding, last) |
| 34 | 8 | 3-L | 5 | omit(bleeding) |

**bp-twice-daily**, 1801 bytes untouched (32-L); plan: 7 steps → 679 bytes (19-L); 561 ms

| point | card bytes | QR | highest class | steps added |
|---|---:|---|---|---|
| 0 | 1801 | 32-L | – | (untouched) |
| 1 | 1563 | 29-L | 1 | times(all, 5) |
| 2 | 1358 | 27-L | 1 | times(custom:LOINC 85354-9, drop) |
| 3 | 1180 | 25-L | 1 | times(medications, drop) |
| 4 | 1024 | 23-L | 1 | times(custom:LOINC 8867-4, drop) |
| 5 | 1003 | 23-L | 5 | omit(source) |
| 6 | 994 | 23-L | 5 | omit(symptoms) |
| 7 ◀ | 679 | 19-L | 5 | thin(custom:LOINC 85354-9, max) |
| 8 | 267 | 11-L | 5 | omit(custom:LOINC 85354-9) |
| 9 | 76 | 6-L | 5 | omit(custom:LOINC 8867-4) |
| 10 | 43 | 5-L | 5 | omit(medications) |
| 11 | 37 | 5-L | 5 | omit(conditions) |
| 12 | 8 | 3-L | 5 | omit(bleeding) |

## What was decided about marking a reduced card

The prototype proposed a model field listing the steps. The owner chose a single flag instead:

- **Model.** `reduced?: boolean | null` at the top level (canonical `false`): the sender deliberately coarsened or left out data to fit a size. It says nothing about which.
- **FHIR.** `Bundle.meta.tag` = `http://terminology.hl7.org/CodeSystem/v3-ObservationValue#SUBSETTED` (display "subsetted"), the tag FHIR uses for any view from which information has been removed.
- **Here.** `apply` sets the flag for any step of class 1 or higher; the lifter sets it for any loss in the lift ("reduced is reduced", `LOSES`) and reads the tag back as `reduced: true` (exact, equivalence E15). The prototype's interim interval marker (about 55 bytes) and its unpublished code system are gone, with the `marker` option: a caller that wants no flag must clear the field itself, and nothing here offers a switch that would hide a reduction.
- **Consequence.** A receiver can no longer tell which steps were taken. A value on a reduced card is as recorded or rounded as the owner's decisions allow; an absent series may have been left out, so a viewer infers "no bleeding" from absence only where a surviving `complete` statement covers the day (the planner never leaves a `complete` statement that a step broke).

## Judgment calls for review

1. **Loss class order** among approved options: time of day (1), presentation (2), precision (3), omission (5), window (6).
2. **The priority table**: custom series at position 6 as one group (a migraine diary's own series are its point, yet they go before symptoms; `priority: ["custom:<code>", ...]` now ranks one series apart), and vital signs at 13, after BBT and before medications.
3. **Blood pressure is dropped only whole.** One component of a reading may be dropped only when no R4 profile fixes the code's components; for 85354-9 a lone systolic would no longer conform and would read as a complete measurement.
4. **8310-5 stays BBT, several readings included.** MODEL.md §5 defines 8310-5 as the built-in BBT (waking readings) and puts other temperatures under other codes; with wave 5 several readings a day are BBT entries with their times. A fever log coded 8310-5 is therefore carried as BBT entries; recoding it would invent a code the source did not use.
5. **A damaged blood-pressure reading is left out whole** (a component in kPa, a missing value beside a value of its own); a reading that simply lacks one component in the input is carried as it is, as the model allows.
6. **Unit conversions into a vital sign's profile unit are spelling changes**, like hours to minutes. Pounds are an allowed weight unit and stay pounds; ounces convert to pounds.
7. **Altering options** are those in the owner's decisions table above.
8. **Dropping explicit negatives keeps `complete` statements**, by the model's definition of `complete` ("every day on which this happened, I logged it").
9. **"all complete" becomes entailed per-series statements**; statements about series with no data on the card are lost. The alternative, an `incomplete` statement for the dropped part, would put words in the person's mouth.
10. **SUBSETTED on one resource** marks the whole card reduced and is a named change; there is no per-resource flag.
11. **Entered-in-error rows block by default**, as asked, although leaving out a retracted row is what a receiver should do anyway. `allow: ["retracted"]` is the expected setting for real exports.
12. **Observation amended / corrected** are blocking (`not-final`) and, when allowed, left out (the rule: a status is never rewritten), although their values are the current ones.
13. **The lifter never decides between facts**: repeats and disagreements are all carried (wave 8). What is still chosen is listed under judgment call 29.
14. **The window from facts** is the span of the dated facts, capped to the latest 400 days. A caller who knows the export's range should pass `options.window`, since leading and trailing unrecorded days cannot be recovered from facts.
15. **Condition.asserter** is set to the person on every lifted condition (the model's conditions are what the person reports); a clinician-asserted condition is carried with a named change, not left out.
16. **Two Devices**: no source is carried, rather than attributing every fact to one of them.
17. **Intervals**: same-state Periods that overlap or touch, or a state given as daily facts, become their union (`state-merged`, a spelling change; the profiles' `cy-b-interval-merge` rejects such a Bundle, although `fromBundle` reads it).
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
24. **Times of day on entries (wave 5).** The lifter writes one entry per fact. Time steps apply to every entry; entries that become alike stay separate (wave 8).
25. **Spelling changes that add rather than respell** (`layer0-added`, `device-attributed`, `asserter-added`) are in the spelling class: they lose nothing, but they do assert something the input did not say.
26. **meta.profile** is conformant only when it names the resource's own profile, as `fromBundle` accepts it; a sibling profile of this project, any other URL, or a repeat is an element the card does not carry (`element-dropped`, a loss).
27. **A time without seconds** is not an R4 dateTime: its time is dropped (`time-dropped`, a loss) and the fact is carried on its day, rather than the whole fact being left out as malformed.
28. **One unit per component code on the card** (wave 6): the most common shape and unit over every components series, so a component shared by two series converts (exactly) or drops in the series that differs.
29. **Where the lifter still chooses one of several**, each because the model holds one: the window (a second tracking-window Observation is left out, `window-duplicate`); the person (the Patient most facts are about; facts about another are `other-subject`); one shape per custom series code and one unit per series or component code (the most common; others convert exactly or are left out); one kind of skin temperature per card (the most common; the other kind is `conflict`); one label per concept (the most frequent display; `label-conflict`). Coverage statements of one series that overlap with different statuses are both left out (`conflict`), as the model still refuses them.

## Findings outside this directory

No defects found in `model.ts`, `to-bundle.ts` or `coarsen.ts` while building on them. Gaps that set the lifter's boundaries:

- Free text (`valueString`, notes) has no place, so an app's diary entries are left out.
- 8310-5 can only be BBT, so a fever log coded 8310-5 is carried as BBT entries rather than as a temperature series of its own (judgment call 4).
- `site/shared/qrfit.ts` computes capacity at level L only; `plan.ts` has its own capacity for every level (same method).
