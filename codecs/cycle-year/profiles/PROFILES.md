# cycle-year: closed FHIR profiles

A prototype of PRINCIPLES.md 6–8: FHIR R4 profiles, generated from the model, that allow exactly what the cycle-year model can say. Every other element, every extension and every modifier value is forbidden. The aim is that "conforms to the profiles" and "lifts into the model exactly" are the same set of Bundles, apart from a written list of differences that carry no meaning.

Status: experimental. The profiles are generated and tested; they are not published yet. Nothing here depends on the Period Tracking guide (its relation to these profiles is the last section but one).

## Files

| file | what |
|---|---|
| `shapes.ts` | What each resource `toBundle` emits may contain, as rules on element paths. Every code, system, display, table, unit, range and limit is read from `vocab.ts` / `model.ts`. The few facts that are only literals in `to-bundle.ts` are in `RESTATED`, and a test compares each with `toBundle`'s output. |
| `invariants.ts` | The rules stated as FHIRPath invariants, each with a TypeScript twin that the checker runs. |
| `make-profiles.ts` | The generator: StructureDefinitions (differential and snapshot), ValueSets, an index. |
| `r4.ts` | Reads the R4 base definitions (`R4_DEFINITIONS`) and unrolls element trees through data types. |
| `check.ts` | A zero-dependency conformance checker driven by the generated snapshots and ValueSets. |
| `mutate.ts`, `agreement.ts`, `agreement.test.ts` | The two-way test: mechanical additions, rule violations, the lifter's reshapings, and the lifter's verdict on each. `agreement.test.ts` holds the agreed exceptions and is owned jointly with the lifter. |
| `residual.ts`, `summaries.ts`, `publish.ts` | The residual rules as data; the per-profile summaries in words; what the site publishes, read from `generated/`. |
| `corpus.ts` | The decoder outputs the tests use and the generated profiles, without importing the lifter. |
| `generated/` | The committed output (see Publishing). |
| `validate.ts` | The HL7 validator on the generated definitions and on Bundles, beside the checker's verdicts. (`make-profiles.ts --out` also writes `profile-map.json` for the `PROJECT_PROFILES` pass of `../hl7-validate/run.ts`.) |
| `profiles.test.ts` | The contract on the profiles' side, as tests. |

```
R4_DEFINITIONS=<dir> bun test codecs/cycle-year/profiles          # profiles.test.ts (15) and agreement.test.ts, a few minutes
R4_DEFINITIONS=<dir> bun codecs/cycle-year/profiles/make-profiles.ts --write   # regenerate generated/
R4_DEFINITIONS=<dir> bun codecs/cycle-year/profiles/make-profiles.ts --out <dir> [--snapshot]
R4_DEFINITIONS=<dir> bun codecs/cycle-year/profiles/agreement.ts [--rules | --variants]
R4_DEFINITIONS=<dir> PUBLISHER_JAR=<jar> SCRATCH=<dir> bun codecs/cycle-year/profiles/validate.ts
```

`R4_DEFINITIONS` is a directory holding `profiles-resources.json`, `profiles-types.json` and (for the modifier values) `valuesets.json` from the R4 definitions. Without it the tests are skipped.

## What is generated

40 profiles and 23 ValueSets, canonical URLs `https://joshuamandel.com/shc2-poc/StructureDefinition/cycle-year-<name>` and `…/ValueSet/cycle-year-<name>`. The CodeSystem `…/CodeSystem/cycle-year` is written by `../make-codesystem.ts` and is not duplicated here.

| profile | resource | model part |
|---|---|---|
| `bundle` | Bundle | the card: closed slicing of `entry` by profile; Patient 1..1, Device 0..1, window 1..1, every other profile 0..* |
| `patient` | Patient | `patient` (or the identity-free Patient `{"id":"0"}`) |
| `device` | Device | `source` |
| `window` | Observation | `start`, `days` |
| `coverage` | Observation | `coverage` |
| `bleeding`, `flow`, `volume`, `pain`, `symptom`, `bbt`, `skin-temp-deviation`, `skin-temp-absolute`, `mucus`, `ovulation-test`, `progesterone-test`, `pregnancy-test`, `sex`, `mood`, `energy`, `sleep`, `pill` | Observation | the built-in per-day series, one profile per `OBS` code |
| `answer-<question>` (7) | Observation | `answers`, one profile per entry of `QUESTIONS` |
| `contraception-interval`, `pregnancy-interval`, `breastfeeding-interval`, `custom-interval` | Observation | `intervals` |
| `custom-boolean`, `custom-coded`, `custom-quantity`, `custom-reading` | Observation | `custom`, one profile per shape |
| `medication` | MedicationStatement | `medications` |
| `procedure` | Procedure | `procedures` |
| `condition` | Condition | `conditions` |

ValueSets: flow, logging-completeness, temperature units, medication statuses, condition statuses (required); symptoms, medications, conditions, procedures, coverage series, the seven coded series' levels, the three interval value lists and the three coded questions' answers (preferred: the model accepts any concept as an escape).

**Derived versus restated.** Derived from `vocab.ts` / `model.ts`: every Observation code and its display, every system, the vital-signs category, every ValueSet, the BBT and skin-temperature ranges and units, pain, sleep and volume ranges, question units and ranges, every `LIMITS` value (code, system, label, name and unit lengths, number of given names, components, custom series, intervals, procedures, labels), the reserved series codes, the R4 vital-sign codes and the per-code vital-sign profiles, the window bounds (`MIN_START`, `MAX_START`, `MAX_DAYS`), the subject and device references (`SUBJECT`, `DEVICE_REF`) and the SUBSETTED tag. Restated (`RESTATED` in `shapes.ts`, each checked against `toBundle`'s output): the Observation status `final`, Procedure status `completed`, the MedicationStatement status mapping, the Device name type, the Bundle type, the pain / sleep / volume units, the identity-free Patient's id, the `resource:N` fullUrl form, and that every Observation (the window and coverage statements included) names the Device when there is one. Which renderer each built-in uses (boolean, coded, quantity) is also restated in `shapes.ts`; the tests catch any disagreement because the decoder's output must conform and every allowed element must be used.

Two further tests make drift visible from both sides. The JSON keys the profiles allow are exactly `KEY_ORDER` (the keys of the canonical form) in `to-bundle.ts`. And every element the profiles allow is used by some decoder output in the test set (the 18 samples, 120 random models, 6 at the limits and one model written to cover shapes the random generator never makes).

**Size.** The full set, differential only, is about 590 KB of JSON (under 40 KB gzipped); the largest file is the Bundle profile (36 KB). With snapshots it is 5.7 MB, because a snapshot repeats the base definitions' text; the checker builds snapshots in memory and nothing is written by the tests. The long lines are the FHIRPath lists of reserved and vital-sign codes, repeated in each custom profile, and the max-0 elements (about 230 KB).

**Index and profile map.** `index.json` lists each profile (name, title, url, resource type, model part, description), each ValueSet (name, title, url, number of concepts) and points to the CodeSystem. `profile-map.json` (`{"bundle": url, "byCode": {"system|code": url}}`) maps each fixed Observation code to its profile, for the `PROJECT_PROFILES` pass of `../hl7-validate/run.ts` (`make-profiles.ts --out <dir> --flat` writes the layout that pass loads).

## Publishing

The generated output is committed in `generated/`, because the site build (GitHub Actions) has no R4 definitions:

- `StructureDefinition-cycle-year-<name>.json` (40, differential only) and `ValueSet-cycle-year-<name>.json` (23);
- `index.json`: profiles, value sets and the residual rules;
- `summaries.json`: for each profile its title, the model part it carries, each allowed element with its constraint in words, the closure sentence and its invariants in words;
- `profile-map.json`, for the `PROJECT_PROFILES` pass of `../hl7-validate/run.ts` (the directory is in the flat layout that pass loads; copy `../CodeSystem-cycle-year.json` beside it).

66 files, about 720 KB (under 50 KB compressed). Regenerate with `R4_DEFINITIONS=<dir> bun codecs/cycle-year/profiles/make-profiles.ts --write`; a test fails when `generated/` is not current (it runs when `R4_DEFINITIONS` is set).

`publish.ts` is for the site build: `publication()` reads `generated/` alone (no R4 definitions, no generation) and returns every file with its path relative to the site root, each profile and value set at its canonical address and again with `.json` (as the site does for `CodeSystem/cycle-year`), plus `codecs/cycle-year/profiles/index.json` and `summaries.json`: 128 files, about 1.3 MB. `summaryMarkdown()` (`summaries.ts`) renders one summary as Markdown. A test that needs no R4 definitions checks the publication.

**Snapshots are not published.** In every run here the HL7 validator was given differentials only and built the snapshots itself (40 profiles, 0 errors), as other FHIR tools that load an IG do; with snapshots the set would be 5.7 MB. A note on the page that snapshots are omitted is enough.

## The closure rule

The generator walks the R4 snapshot of each resource and unrolls every allowed complex element through its data type, down to the primitives the decoder writes and their own `id` and `extension`. Each element is then exactly one of:

- **allowed** by a rule in `shapes.ts`, with an explicit cardinality and at least one of: a fixed value, a narrowed type, a required binding, `maxLength`, `minValue` / `maxValue`, or an invariant;
- **max 0**: everything else, including `implicitRules`, `language`, `text`, `contained`, `meta` other than `meta.profile` (and the Bundle's SUBSETTED tag), `extension` and `modifierExtension` at every level, `id` on every data type and backbone element, every unmodelled backbone and data-type child, and every type a choice element's base allows that the model does not use (a choice of several complex types, `component.value[x]`, is closed per type with R4 type slices).

**Addressing is open, and only addressing** (`ADDRESSING` in `shapes.ts`):

- `Resource.id` on every resource, any value (the one allowed element with no constraint beyond the R4 id syntax; the closure test lists it by name);
- `Bundle.entry.fullUrl`: any URI, distinct (`cy-b-fullurl`);
- `subject`, `asserter`, `device`: only `reference`, in any form that resolves within the Bundle to the Patient or the Device, by the R4 rules the HL7 validator applies (`cy-b-references`, FHIRPath `resolve()`): an exact fullUrl, or a relative `Type/id` against the referring entry's RESTful fullUrl base. A relative reference from a `urn:uuid` or `resource:N` entry does not resolve, nor does a version-specific one (`…/_history/n`: R4 matches the version against `meta.versionId`, which the profiles do not carry); the validator reports both as "Unable to resolve".
- `meta.profile` on the Bundle and on each resource, naming exactly that profile's canonical URL (fixed); any other profile claim fails;
- the SUBSETTED tag with or without its display.

The decoder still writes `resource:N` fullUrls and references, the identity-free Patient's id `"0"` and no `meta.profile`. An element with a rule below it but none of its own is a generation error, and so is a required R4 element without a rule. The tests check that every element of every base resource is in the snapshot (or below a max-0 element) and that nothing else is left open.

**Modifiers.** Every isModifier element is max 0 or fixed (`Observation.status` = final, `Procedure.status` = completed), except two that are bound (required) to exactly the values the model holds: `MedicationStatement.status` (completed, not-taken) and `Condition.clinicalStatus` (active, resolved; absent when not stated).

## The checker

`check.ts` reads every rule from the generated snapshots: which elements exist and which are max 0, cardinality, JSON array-ness from the base cardinality, choice types and type slices, fixed values, required bindings (membership in the generated ValueSets), `maxLength` (in code points), `minValue` / `maxValue`, primitive syntax including real calendar dates, the closed profile slicing of `Bundle.entry` (each entry must conform to exactly one entry profile), and primitive extensions (`_status`). Invariants with a `cy-` key run their TypeScript twin; an unknown `cy-` key is an issue. The R4 base invariants (`ele-1`, `dom-*`, `obs-*`, `bdl-*`, `vs-*`) are not evaluated, except what the closed structure already decides (empty values are reported; `bdl-7`'s fullUrl uniqueness is `cy-b-fullurl`). Pattern values are not evaluated (the profiles use none). The largest persona (1.15 MB of Bundle) checks in under a second.

Invariants (37). On resources: `cy-coding` (concept keys), `cy-label` (labels only outside the well-known systems and never on built-in concepts), `cy-time` (a fact's date, with or without a time of day) and `cy-day` (a Period's days), `cy-partial-date`, `cy-birthdate`, `cy-patient-id` (an identity-free Patient has an id), `cy-name-text`, `cy-name-part`, `cy-quantity-unit`, `cy-integer`, `cy-hundredths`, `cy-bbt-range`, `cy-skin-deviation-range`, `cy-skin-absolute-range`, `cy-temp-exclude` (exclusion components on BBT and skin temperature), `cy-med-dose` (positive UCUM quantity on `MedicationStatement.dosage`), `cy-decimals`, `cy-not-reserved`, `cy-interval-not-vital`, `cy-vital-category`, `cy-vital-shape`, `cy-component-codes`, `cy-window`. On the Bundle: `cy-b-fullurl`, `cy-b-references`, `cy-b-in-window`, `cy-b-bleeding-flow`, `cy-b-flow-count`, `cy-b-coverage-overlap`, `cy-b-interval-merge`, `cy-b-components`, `cy-b-bbt`, `cy-b-skin`, `cy-b-custom-shape`, `cy-b-labels`, `cy-b-limits` (including the 20,000-fact limit). The HL7 validator evaluated the FHIRPath of each one it met and agreed with the TypeScript on every case run (below).

## Residual rules

What the profiles do not state. The model's own list of rules a JSON Schema cannot express (`CROSS_FIELD_RULES` in `make-schema.ts`) is mapped first; a test checks that every one of them appears in this table.

| rule | in the profiles? |
|---|---|
| `series-length` | not applicable (a Bundle has no arrays per day) |
| `day-in-window` | yes: `cy-b-in-window` |
| `calendar-date` | yes: R4 requires valid dates; the checker and the HL7 validator both reject 2026-02-30 |
| `not-after-window` | yes: `cy-b-in-window` (birth date, onsets, procedures) |
| `partial-date-before-window` | yes: `cy-b-in-window` (string comparison of the partial date with the window start's prefix; a procedure with a time is inside the window) |
| `snomed-check-digit` | no (residual, inherent) |
| `no-unpaired-surrogates` | not applicable to well-formed UTF-8 JSON |
| `entries` | yes: a reading records at least one component (component 1..16); every flow fact has a bleeding fact of the same day and time, false with flow-none and true with a level (`cy-b-bleeding-flow`), and per day and time there are no more flow-none facts than false bleeding facts and no more levels than true ones (`cy-b-flow-count`). Identical and disagreeing entries are all valid. |
| `unique-custom-code` | yes, as `cy-b-custom-shape`: facts under one custom code have one shape (and one unit); a Bundle has facts, not series, so two series under one code cannot be told apart |
| `component-reading` | yes: component 1..16, `cy-component-codes` (distinct codes in a reading), `cy-b-components` (one shape and, as a quantity, one unit per component code on the card) |
| `vital-sign-profile` | yes: `cy-vital-shape` |
| `quantity-magnitude` | yes: `cy-decimals` (at most 6 decimals, magnitude below 1,000,000,000, per value) |
| `no-overlap-coverage` | yes: `cy-b-coverage-overlap` (FHIRPath 3.0 `defineVariable`) |
| `fact-limit` | yes: `cy-b-limits` counts facts as the model does (components of a reading count one each) |
| `number-spelling` | not applicable (model JSON only) |
| `time-on-a-value` | not applicable: in a Bundle a time is always on a fact (`cy-time`) |

Label white space is no longer a gap: the regular expressions spell out the set ECMAScript `trim()` removes, so Java and the model agree. Canonical order and numbering are not rules of the contract (order is free; addressing is open).

**The residual list** (`residual.ts`, published in `index.json`): one rule.

| rule | why outside | what covers it |
|---|---|---|
| `snomed-check-digit` | no loops or table lookups in FHIRPath; an unrolled expression would run to kilobytes | the HL7 validator with a terminology server rejects SNOMED CT codes that do not exist |

**Three rules use FHIRPath 3.0.** `cy-b-flow-count`, `cy-b-coverage-overlap` and `cy-b-interval-merge` (intervals of one state neither overlap nor touch; the decoder writes their union) compare each fact with the others of its group, which needs a variable for the outer fact: they use `defineVariable` (FHIRPath 3.0, not in the FHIRPath that R4 references). The HL7 validator evaluates them (checked: it accepts the valid cases and rejects flow-none beyond the false bleeding facts, a flow level beyond the true ones, overlapping coverage statements, and same-state Periods that overlap or touch, while a one-day gap conforms). A validator without `defineVariable` would report an error evaluating these three rather than skip them. Wave 6 brought four other rules inside (no per-day entry cap, card-wide component consistency as `cy-b-components`, quantity magnitude per value in `cy-decimals`); wave 8 removed every uniqueness and contradiction rule.


## The two-way test

One predicate, shared with `lift/lift.test.ts` (`agrees` in `agreement.ts`): **a Bundle conforms exactly when the lifter lifts it exactly with no note.** A spelling change the lifter reports, a loss and a refusal are all non-conformant. `agreement.test.ts` holds the agreed exceptions; `bun codecs/cycle-year/profiles/agreement.ts --pins` prints the current values.

**(a) The decoder's output conforms** (`profiles.test.ts`): all 16 personas, 120 random models, 6 at the limits and one coverage model, with every allowed element used, and `profileNameOf` / `PROFILE_URL` in `to-bundle.ts` naming the same profile the checker matches for every resource.

**(c) Non-conformant is detected.** `mutate.ts` generates, for each profile, from the generated snapshot: one addition per closed path (every max-0 element whose parent is allowed, with a minimal valid R4 value of its type; Meta once per child, narrative as generated and as additional), one replacement per choice type the profile removed, another value for every fixed value (including `meta.profile` naming another URL and naming a sibling profile of this project), and every value of every modifier's R4 binding the profile does not allow. 3,530 cases: every closed-path addition and every disallowed modifier value fails the checker, and **all 3,530 agree** with the lifter.

**Rule-level violations** (`RULE_MUTATIONS`, 40 hand-written cases: repeated and disagreeing entries, which conform; flow without bleeding and flow beyond its bleeding facts; overlapping coverage statements; same-state Periods that touch; times of day spelled several ways; facts outside the window; values out of range; labels; addressing): 39 agree. The one that does not is pending on the lifter (below).

**(b) The lifter's reshapings** (`lift/variants.ts`, 247 variant-and-base cases): all agree except "states split into overlapping periods".

**Pending on the lifter** (pinned in `agreement.test.ts`): same-state Periods that overlap or touch are outside the contract (`cy-b-interval-merge`; the decoder writes their union, and treating them as conformant would make lifting differ from the identity on conformant Bundles). The lifter now lifts them exactly; it should report the merge as `state-merged` (a spelling change, as before wave 8), and the variant "states split into overlapping periods" should expect "spelling".

## Reconciliation with the equivalence list

The principle makes the profile the contract; the decisions taken are marked. Then a lift is exact exactly when the Bundle conforms, and everything the lifter normalizes outside the profiles is a named change that loses nothing (as `layer0-added` and `value-as-quantity` already are), so strict mode refuses it. The equivalence list then shrinks to what the profiles allow.

| item | profiles today | recommendation |
|---|---|---|
| E1 order | allowed | keep. `fromBundle` should accept any order: it needs the Patient first and the Device second, so a conformant Bundle in another order is refused by the exact inverse (finding below). |
| E2 resource ids, fullUrls, reference spelling | **allowed (decided)**: any `Resource.id`, any distinct fullUrl, any reference that resolves within the Bundle (`cy-b-references`); not `_history` | the lifter treats what the profiles allow as conformant, and refuses or flags a duplicate fullUrl and a version-specific reference |
| E2 as implemented (`Element.id` at any depth; `Reference.display`, `type`, `identifier` beside a resolvable reference) | forbidden | Element ids: lossless normalization, and say so in E2. **`Reference.display` is text a sender wrote; the lifter should report it as `element-dropped` (a loss), not ignore it.** `equiv.ts` should stop dropping `display`, `type`, `identifier` with the resolved reference. |
| E3 Patient contained | forbidden | lossless normalization (reported, not exact) |
| E4 meta bookkeeping, `meta.profile`, generated narrative, `Bundle.id` / `total`, `entry.search` | `meta.profile` naming exactly the matching profile and `Bundle.id` **allowed (decided)**; the rest forbidden | the rest a spelling change the lifter reports; a `meta.profile` naming another profile is not conformant. Generated narrative can say anything; keep it outside. |
| E5 no subject; no Patient | forbidden | lossless normalization |
| E6 displays on well-known systems (and the fixed displays missing) | forbidden | lossless normalization. The fixed displays on Observation.code are the guide's strings kept by the model; whether they stay required now that the codes are the project's own is the model's choice. |
| E7 SNOMED CT system in another case | **allowed, as another system**: `HTTP://SNOMED.INFO/SCT\|25064002` conforms, `validate` accepts it as an escape, the lifter carries it as that escape, and `equiv.ts` keeps the spelling too (URIs are case-sensitive) | consistent; E7 should be dropped from the equivalence list, or the model should fold it into SNOMED CT and the profiles forbid other spellings |
| E8 units that convert, unit text, trailing zeros | forbidden (fixed units; `unit` = `code`) | lossless normalization. Trailing zeros are allowed already (the decimal rules compare values). |
| E9 `Z` and `+00:00` | forbidden on BBT times (offset form only) | lossless normalization |
| E10 vital-signs category missing | forbidden | lossless normalization |
| E11 no window | forbidden | lossless normalization (the lifter already has `window-inferred` for a caller's window) |
| E12 daily facts or one-day Periods for a state | forbidden | lossless normalization |
| E13 exact duplicates | forbidden (`cy-b-one-a-day`, `cy-b-sets`) | lossless normalization |
| E14 a single resource | forbidden | lossless normalization |
| E15 SUBSETTED without its display | **allowed (decided)** (display 0..1, fixed when present) | — |
| not listed: a label on some codings of a concept but not all | forbidden (`cy-b-labels`) | the lifter carries it exactly and `toBundle` then writes the label everywhere; either add it to the list and allow it, or report it |

## Findings outside this directory

Open:

- **The random model generator never makes** a custom interval under a code other than 8659-5, labelled escape answers or interval values, vital-sign boolean or coded series, labelled procedures or reading components; `corpus.ts` adds one model that does.

No longer seen by the agreement test (fixed in the lifter, `equiv.ts`, `to-bundle.ts` since the first report): the lifter's silent drops (window value, coverage component elements, Reference text, Coding version and ids); `equiv.ts` dropping ids and Reference fields; `fromBundle` order and addressing, and its resolution of references R4 does not resolve; `toBundle` sharing `SUBJECT` and `DEVICE_REF` between facts; the lifter accepting `meta.profile` naming any URL under the project's base.

## The HL7 validator

`validate.ts` runs the ValidationEngine from the IG Publisher jar the way `../hl7-validate/` does, with terminology from tx.fhir.org, loading the generated StructureDefinitions **as differentials only** (the validator builds the snapshots), the ValueSets and the cycle-year CodeSystem. Latest run (wave 8 profiles):

- **The definitions**: all 40 StructureDefinitions and 23 ValueSets validate with 0 errors.
- **Bundles**: timestamped, bp-twice-daily, a random model at the limits, and a Bundle with repeats and disagreements (same-time differing bleeding states, an identical repeat, a medication taken and not taken, two untimed readings) give 0 errors.
- **Addressing and negatives**: 35 Bundles in all; the validator and the checker agree on every one.
- **Found by the validator**: its FHIRPath engine evaluates a comparison with a negative literal (`value.value >= -9`) as false, which rejected every negative skin-temperature deviation. Negative bounds are now written `(0 - 9)`.
- **The three `defineVariable` invariants** were checked separately on nine small Bundles (flow count, coverage overlap, same-state Periods overlapping, touching and with a gap); the validator and the checker agree on all nine.
- **The `PROJECT_PROFILES` pass of `../hl7-validate/run.ts`** (point it at `generated/` with `../CodeSystem-cycle-year.json` copied beside it) adds `meta.profile` to the Bundle and to each fact with a fixed code; with `meta.profile` allowed it gave 0 errors on timestamped. `run.ts` needs no change.
- A run takes 10 to 20 minutes (profile slicing makes the validator try up to 40 profiles per entry). It is a script, not a test, because it needs the jar and the network.

## Relation to the Period Tracking guide

For the later reconciliation only; nothing here depends on the guide. Our shapes correspond to its profiles as follows: `bleeding` ↔ menstrual-bleeding, `flow` ↔ menstrual-flow, `symptom` ↔ symptom, `pain` ↔ numeric-pain-severity, `bbt` ↔ basal-body-temperature, `bundle` ↔ period-tracking-bundle; every per-day Observation ↔ the abstract period-tracking-fact. Checked against the guide's SUSHI output, constraint by constraint:

- **Compatible (ours is narrower)**: status fixed final; subject 0..1 → 1..1 (Patient); `effective[x]` dateTime only (ours a day, or a day with a time to the second and an offset; the guide also allows a time without an offset or with fractional seconds); `device` 0..1 Reference(Device); value types; the displays the guide fixes on `code` (ours fixes the same strings); BBT category 1..1 vital-signs; the flow ValueSet (the same five codes, required, but now in another code system: see Codes); symptom's binding is preferred in both (ours lists 35 built-ins, a superset of its 14); entry 1..*, fullUrl 1..1, resource 1..1, type collection.
- **Conflicts**: the guide's Bundle invariant `ptmvp-bundle-bleeding-core` requires a bleeding fact; the model allows a card without one (`validate` warns), so such a card's Bundle can never conform to the guide's Bundle profile. The guide marks `Bundle.identifier` and `timestamp` must-support; ours forbids them. Must-support obliges a producer to be able to send the element when it has it and a consumer to handle it; it is not a minimum cardinality, so a Bundle without them conforms to the guide, but a profile that forbids them cannot honestly claim to support them. Shapes outside the guide's fact profile: the window, coverage statements and intervals (a Period, no dateTime), readings with components (no value of their own, where the fact requires one).
- **Codes**: the model has moved menstrual-bleeding, menstrual-flow, symptom and the five flow values into the project's code system (`https://joshuamandel.com/shc2-poc/CodeSystem/cycle-year`), so our fixed codes and the flow ValueSet no longer match the guide's patterns (`https://cycle.fhir.me/CodeSystem/cycle`): every guide fact profile except pain and BBT now conflicts on `code`, and the flow binding on its values. Reconciling needs the guide to adopt these codes, a mapping, or a shared code system. The displays are the same strings. The generator read the new systems from `vocab.ts` with no edit here; nothing in this directory mentions `cycle.fhir.me` except one test that asserts the generated output contains no guide StructureDefinition URL.

**The guide's own examples** (its longitudinal Bundle carries `Patient.identifier`, a name with `use`, `Device.status` and `type`, a Procedure `code.text`, `Bundle.identifier` and `timestamp`; its standalone examples have a contained Patient and unit text) do not conform to the closed profiles, and under this design lifting them is a reduction: the card is flagged. Which of those the owner might want inside the contract: `Bundle.timestamp` (when the export was made: real meaning, cheap) and `Bundle.identifier` (export identity; less useful on a card); `HumanName.use` = usual and `Device.status` = active as fixed values (LIFT.md judgment call 20); `Device.type` (what kind of source). `Patient.identifier` (a record number) and `code.text` (free text beside a coded procedure) are better left out of a card.

## Times of day and repeated entries

The model carries any number of facts of a series on a day, each with an optional time of day; answers and procedures inside the window may carry times too. The profiles state it as follows.

- `DATE_RULE` in `shapes.ts` picks the rule for every dated fact: `cy-time`, a day `YYYY-MM-DD` or `YYYY-MM-DDTHH:MM:SS±HH:MM` (seconds always written; offset hours at most 14, minutes 00/15/30/45; never `Z`, never `-00:00`). Periods (the window, coverage statements, intervals) stay days (`cy-day`).
- `cy-partial-date`: a procedure is a partial date, a day, or a day with a time; `cy-b-in-window` adds that a procedure with a time is inside the window. Condition onsets have no time.
- Entries repeat freely: a day may hold identical facts, disagreeing facts (bleeding true and false at one time, a medication taken and not taken), several readings untimed or at one time, and repeated answers, procedures and conditions. Each is its own fact; no uniqueness or contradiction rule applies. The one pairing left is flow with bleeding: `cy-b-bleeding-flow` requires a matching bleeding fact (same day and time) for every flow fact, and `cy-b-flow-count` requires no more flow-none facts than false bleeding facts and no more levels than true ones, per day and time.

A time without seconds or in `Z` is rejected (the first is not even an R4 dateTime). A day is the local date as written, which is what the model and the lifter use; two facts written in different offsets near midnight are the one case where that differs from the instant.

## Open questions

1. A label present on some codings of a concept: part of the contract, or a spelling change the lifter reports?
2. The guide's Bundle invariant: should the model require a bleeding fact, or the guide drop the invariant?
3. Which of `Bundle.timestamp`, a name's `use`, `Device.status`, `Device.type` belong in the model?
4. Three invariants use FHIRPath 3.0 `defineVariable` (the HL7 validator supports it). Keep them, or move them to `validate` only so the published profiles use R4's FHIRPath alone?
