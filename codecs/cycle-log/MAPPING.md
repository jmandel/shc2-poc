# cycle-log: FHIR representation

> Standing: Normative · FHIR mapping

The normative closed FHIR R4 card-contents contract (`{ "bundle"?: Shc2CycleLogBundle, "shlink"?: ShlInput }`) is [model.d.ts](model.d.ts) (JSON Schema [model.schema.json](model.schema.json)); clinical design rationale is in [NOTES.md](NOTES.md). This document specifies the canonical FHIR R4 `collection` Bundle shape, entry order, verified codes, and closed FHIR R4 profiles (`shc2-cycle-log-bundle` and `cycle-log-bundle`). `shc_decode` always emits `{"bundle":<Bundle>}`, `{"bundle":<Bundle>,"shlink":<ShLink>}`, or `{"shlink":<ShLink>}`, and `shc_encode` accepts that exact closed envelope bit-for-bit idempotently (`shc_encode(shc_decode(wire)) === wire`).

For TypeScript authoring convenience, `toBundle(model)` and `toCardContents(model)` in `to-bundle.ts` convert the optional `CycleLog` authoring draft ([draft-model.d.ts](draft-model.d.ts)) into the exact canonical Bundle and card-contents envelope, `stringify(bundle)` returns its exact canonical JSON bytes, and `fromBundle(bundle)` inverts it. Tests verify `fromBundle(JSON.parse(stringify(toBundle(m))))` equals `normalize(m)` across all 20 sample records and 300 random models, and each sample's Bundle hash is pinned in `golden.json`.

## 1. Bundle shape

```
Bundle  type=collection, no id/identifier; optional timestamp (from exportedAt); meta only on a reduced card
 entry[0]  resource:0  Patient (always)
 entry[1]  resource:1  Device (only when the model has a source)
 then                  Conditions, then all Procedures (sorted by date, kind, code, time),
                       then one Observation or MedicationStatement per dated fact, in the order of §3
```

- **Export timestamp (`exportedAt`)** maps directly to FHIR `Bundle.timestamp` (`YYYY-MM-DDTHH:MM:SS±HH:MM`, seconds always written, `+00:00` rather than `Z`; input `FhirInstant` accepts both `Z` and omitted `:00` seconds). When `exportedAt` is omitted, `Bundle.timestamp` is absent. There is no synthetic date-span Observation.
- **A reduced card** (`reduced: true`) is tagged `"meta":{"tag":[{"system":"http://terminology.hl7.org/CodeSystem/v3-ObservationValue","code":"SUBSETTED","display":"subsetted"}]}` on the Bundle. SUBSETTED is the R4 v3-ObservationValue code for "some information has been removed from the source object when the view this object contains was constructed" (checked in hl7.fhir.r4.core 4.0.1 and on tx.fhir.org, display "subsetted"); FHIR names it for exactly this use on Bundle.meta.tag. An unreduced card has no `meta`. `fromBundle` accepts no other `meta`.
- **The Patient is always `resource:0`.** Every fact (Observation, MedicationStatement, Procedure, Condition) has `"subject":{"reference":"resource:0"}`.
- **The source app is one Device** at `resource:1`: `{"resourceType":"Device","deviceName":[{"name":…,"type":"user-friendly-name"}],"version":[{"value":…}]}` (version only if stated). Every Observation then carries `"device":{"reference":"resource:1"}`. MedicationStatement, Procedure and Condition have no element that can reference a Device, so they do not.
- **Identity is optional and small.** The model's `patient` carries at most a family name, up to three given names and a birth date.
  - With identity, the Patient is `{"resourceType":"Patient","name":[{"family":…,"given":[…]}],"birthDate":…}`, with each part present only if the model has it, and **no `id`**.
  - Without identity, it is exactly **`{"resourceType":"Patient","id":"0"}`**.
- **Why `id: "0"` for the identity-free Patient.**
  - A completely empty Patient fails `bdl-5` ("must be a resource unless there's a request or response"): R4 treats an element with no value or children as absent.
  - `id` is the least assertive content. It is a logical id with no clinical meaning, unlike `active: true` (which asserts the record is in active use), a name or a gender.
  - Both `id` and `active` validate cleanly; the id was chosen because it asserts nothing.
  - The id `"0"` matches the `0` of `fullUrl` `resource:0`. `resource:N` is not a RESTful URL, so R4 imposes no fullUrl/id consistency rule, and none is assumed. References always use the fullUrl.
  - A host that knows the person may replace the whole Patient.
- **No `id`, `meta`, `text`, `identifier`, `performer`, `issued` or `note`** anywhere, except the Patient's `id` and a reduced card's Bundle tag above.
- `display` appears on the codes of the built-in fact types and vital-signs `category` (§4.1), and on any non-built-in escape concept that carries `coding[0].display`; `CodeableConcept.text` appears on any non-built-in escape concept that carries `text` and on text-only `{ text }` concepts.

### Resources by model field

| Model field | `code` | value | effective |
|---|---|---|---|
| `exportedAt` | **Bundle.timestamp** (not a separate resource) | `YYYY-MM-DDTHH:MM:SS±HH:MM` (seconds always written) | – |
| `conditions` | **Condition**: optional `clinicalStatus` (all 6 FHIR R4 `condition-clinical` codes: `active`, `recurrence`, `relapse`, `inactive`, `remission`, `resolved`), `code` = the condition (`ConditionKind` → SNOMED CT, or any FHIR `CodeableConcept`), `subject`, optional `onsetDateTime` (the onset date as given), `asserter` = the Patient | – | – |
| `bleeding` | proposed `menstrual-bleeding` + display (built-in keywords) | `valueBoolean` | `effectiveDateTime` date, or date and time (below) |
| `bleeding` flow states & escapes | proposed `menstrual-flow` + display (paired with `menstrual-bleeding` for built-in flow states; standalone for escape `CodeableConcept` values) | `valueCodeableConcept` proposed `flow-*` or verbatim escape `CodeableConcept` | date (the bleeding fact's time) |
| `volume` | proposed `menstrual-fluid-volume` | `valueQuantity` integer `mL` | date |
| `pain` | LOINC 72514-3 + display | `valueQuantity` integer `{score}` | date |
| `symptoms`, one fact per symptom | proposed `symptom` + display | `valueCodeableConcept` (`SymptomKind` → SNOMED CT or proposed `hot-flash`, or any escape `CodeableConcept` including text-only `{ text }`) | date |
| `bbt` | proposed `basal-body-temperature` + display (distinct from LOINC 8310-5 Body temperature, which stays a vital-sign custom series) | `valueQuantity` `Cel` or `[degF]` (natural decimal, up to 2 decimal places); optional `component`s `reading-excluded` (`valueBoolean: true`) and `reading-exclusion-reason` (`valueCodeableConcept`) | date |
| `skinTemp` | proposed `skin-temperature-deviation` (kind deviation) or `nightly-skin-temperature` (kind absolute); no category | `valueQuantity` `Cel` or `[degF]` (natural decimal, up to 2 decimal places); optional `component`s `reading-excluded` and `reading-exclusion-reason` | date (the wake day) |
| `mucus` | proposed `cervical-mucus` | proposed `mucus-*` | date |
| `ovulationTest` | proposed `ovulation-test` | SNOMED CT Negative / Positive / Indeterminate, proposed `estrogen-surge` | date |
| `progesteroneTest` | proposed `pdg-test` | SNOMED CT Negative / Positive / Indeterminate | date |
| `pregnancyTest` | LOINC 2106-3 | SNOMED CT Negative / Positive / Indeterminate | date |
| `sex` | SNOMED CT 364316005 | SNOMED CT 63537005 / 2314005 / 70256003, proposed `no-sexual-intercourse` | date |
| `mood` | proposed `mood-valence` | proposed `valence-*` (7) | date |
| `energy` | proposed `energy-level` | proposed `energy-*` (4) | date |
| `sleep` | LOINC 93832-4 | `valueQuantity` integer `min` | date (the wake day) |
| `pill` | proposed `contraceptive-pill-taken` | `valueBoolean` (true = taken, false = explicitly missed) | date |
| `medications`, one per (date, code) | **MedicationStatement**: `status` completed (taken) / not-taken; `medicationCodeableConcept` = the product (`MedicationKind` → SNOMED CT, or any escape `CodeableConcept` including RxNorm with `display`/`text` or text-only `{ text }`); optional `dosage[0].doseAndRate[0].doseQuantity` (natural decimal UCUM quantity, up to 6 decimal places, when `dose` is recorded) | – | `effectiveDateTime` date |
| `intervals` contraception | LOINC 8659-5 | LOINC answer from LL4578-2 | `effectivePeriod` `start`..`end` |
| `intervals` pregnant | LOINC 82810-3 | LOINC LA15173-0 | `effectivePeriod` |
| `intervals` breastfeeding | LOINC 63895-7 | LOINC LA29252-6 | `effectivePeriod` |
| `procedures` | **Procedure**: `status` completed; `code` = SNOMED CT procedure (built-in `ProcedureKind`) or any FHIR `CodeableConcept` | – | `performedDateTime` = the model's `date` (`FhirDateTime`: `YYYY`, `YYYY-MM`, `YYYY-MM-DD`, or full timestamp with seconds written in FHIR) |
| `answers` | the question's LOINC code (64700-8, 92656-8, 65930-0, 63889-0, 64701-6, 64702-4, 63888-2) | coded questions: `valueCodeableConcept` LOINC answer (LL1227-9, LL361-7, LL1228-7) or escape `CodeableConcept`; numeric: `valueQuantity` integer with the question's UCUM unit (`/a`, `{#}/(3.mo)`, `a`) | date answered |
| custom interval `{code, value}` | the given `CodeableConcept` | `valueCodeableConcept` the given `CodeableConcept` | `effectivePeriod` |
| `custom` `valueType: "boolean"` | the series `CodeableConcept` | `valueBoolean` | date |
| `custom` `valueType: "coded"`, one fact per entry | the series `CodeableConcept` | `valueCodeableConcept` | date |
| `custom` `valueType: "quantity"` | the series `CodeableConcept` | `valueQuantity` {value = natural decimal (≤ 6 decimal places), unit = code = the UCUM unit} | date |
| `custom` `valueType: "components"`, one fact per reading | the series `CodeableConcept` | no value; `component` [{`code`: the component `CodeableConcept`, `valueBoolean` / `valueCodeableConcept` / `valueQuantity`}], one per recorded component, in the components' canonical order | date |
| `shlink` | **Card contents envelope** (not a Bundle resource) | Embedded SMART Health Link (`{ url, key, exp?, flag?, label? }`): `shc_decode` always emits `{"bundle":<Bundle>}` (clinical-only), `{"bundle":<Bundle>,"shlink":<ShLink>}` (clinical + link), or `{"shlink":<ShLink>}` (link-only) — never a bare `Bundle` | – |

**Addressing.** `toBundle` writes `resource:N` fullUrls and references, no `meta.profile`, and the identity-free Patient's id `"0"`. `fromBundle` (and `shc_encode`) accepts exactly the addressing and order the closed profiles allow: entries in any order, any distinct fullUrls (`urn:uuid`, RESTful, `resource:N`), any `Resource.id`, `subject` / `asserter` / `device` references in any form that resolves within the Bundle to the Patient or the Device (an exact fullUrl, or `Type/id` against the referring entry's RESTful fullUrl base; as in R4 and the HL7 validator, a `Type/id` from a `urn:uuid` or `resource:N` entry and a version-specific `_history` reference do not resolve and are refused), `meta.profile` naming either the FSH IG profile (`shc2-cycle-log-bundle` on the Bundle and the corresponding `shc2-cycle-log-*` profile on each resource) or the model-generated profile (`cycle-log-bundle` and `PROFILE_URL(profileNameOf(resource))`), and the SUBSETTED tag with or without its display. An identity-free Patient carries some id. It refuses anything else, and on content it is the exact inverse of `toBundle`.

**Intervals of one state** (the same kind, or the same code and value) that overlap or touch mean the same days in that state as their union; `normalize` merges them, so `toBundle` writes one interval and `fromBundle` accepts several.

**Entries and times of day.** Every entry in a series' `{ date, ... }[]` array is its own fact, as above: one Observation, MedicationStatement or reading per entry; a bleeding entry is its bleeding fact and, for a flow state, its flow fact, both with the entry's `date`. A dated fact is precise to the day (`YYYY-MM-DD`) unless its `DateTime` (or `FhirDateTime` on a procedure) includes a time; then `effectiveDateTime` (or `performedDateTime`) is `YYYY-MM-DDTHH:MM:SS±HH:MM`: the local time with the offset as stored, seconds always written (`:00` when the time has none), `+00:00` rather than `Z` (input accepts `Z` and `:00`). Intervals and conditions have no time. `fromBundle` turns every fact into an entry of its series array (a flow fact joins the bleeding fact of the same date and time), normalizes `Z` to `+00:00`, drops `:00` seconds, and writes each series in canonical order; repeats and disagreements are separate facts and stay separate entries, never merged (two identical Observations are two entries).

### Escapes, displays and custom series

- **Concepts (readable keywords & FHIR R4 `CodeableConcept`).**
  - Built-in slots accept readable string keywords (`SymptomKind`, `MedicationKind`, `ConditionKind`, `Mucus`, `Sex`, `Mood`, `Energy`, `ProcedureKind`, `IntervalKind`, `ExcludeReason`, coded `Answer` values) that expand on decode to canonical SNOMED CT, LOINC, or `cycle-log` codings.
  - Escapes and `custom[]` use genuine FHIR R4 `CodeableConcept` objects: either `{"coding":[{"system":…,"code":…,"display"?:…}],"text"?:…}` or text-only `{"text":…}` (requiring no synthetic code-system URI).
  - Any `CodeableConcept` can appear as symptoms, medications, conditions, and escape values of mucus, tests, sex, mood, energy, exclusion reasons and coded answers, as well as custom-series codes and values, custom interval concepts, and procedures.
- **Built-in vs. escape `display` and `text`.**
  - The six fixed displays appear only on `Observation.code` of the built-in bleeding, flow, symptom, pain and BBT facts, and on the vital-signs `category`.
  - For any built-in concept (`BUILTIN_CONCEPTS`), `coding[0].display` is optional on model input and stripped in canonical form and in the emitted Bundle (apart from the six fixed displays above), and `CodeableConcept.text` is not allowed.
  - For **any non-built-in escape concept** — whether in SNOMED CT, LOINC, RxNorm, ICD-10-CM, ATC, NDC, or an app-defined system URI — both `coding[0].display` and `CodeableConcept.text` (≤ 128 chars each) are preserved verbatim and emitted on every occurrence of that `(system, code)` (and all occurrences in the model must agree on the same `display` and the same `text`). This enables offline human readability even for standard escape codes (as in `offline-displays`).
  - Text-only concepts (`{"text":…}`) emit `{"text":…}` directly as FHIR `CodeableConcept` (as in `text-tags`).
  - `fromBundle` checks displays and text by position, rejecting unexpected displays/text on built-in concepts or conflicting displays/text for one `(system, code)`.
- **Custom series (`valueType`).**
  - Each declares its FHIR `Observation.value[x]` via `valueType` (`"boolean"` → `valueBoolean`, `"coded"` → `valueCodeableConcept`, `"quantity"` → `valueQuantity` decimal in UCUM `unit`, `"components"` → `component[]` with no top-level value) and has the shape of every built-in fact: `status` final, `effectiveDateTime` (date, or date and time), `subject` resource:0.
  - It may not use a built-in series code. Anything with a built-in code is carried by the built-in, whose coded values accept any `CodeableConcept`.
  - **Vital signs.** A series whose code is one of the LOINC codes for which the HL7 validator applies an R4 vital-signs profile (the R4 ValueSet observation-vitalsignresult plus the related codes the validator maps, `R4_VITAL_SIGN_CODES` in `vocab.ts`) is a vital sign: every fact carries `"category":[{"coding":[{"system":"http://terminology.hl7.org/CodeSystem/observation-category","code":"vital-signs","display":"Vital Signs"}]}]`. Any other series has no category.
  - **Components.** A reading (`valueType: "components"`) is one Observation with no value of its own and a `component` per recorded value (each component declares its own `valueType`: `"boolean"`, `"coded"`, or `"quantity"`). A component not recorded that day is absent from the list; a day with no recorded component has no Observation. `fromBundle` rebuilds the components from the codes and value types it finds; their order is the canonical concept order, because a Bundle carries none.
- **Quantity values.** Custom quantity values are natural JSON decimals (up to 6 decimal places), printed in shortest form (`valueQuantity.value`). Internally, the codec chooses the smallest exact scale (0..6) that keeps every value an integer.
- **Equivalence.** Built-in pain and sleep (quantity), symptoms, mucus, tests, sex, mood and energy (coded), and the pill log (boolean) are produced by the same three renderers as custom series. For each, the facts are identical to the equivalent custom series apart from `Observation.code`. A test checks this for six of them. Bleeding/flow, BBT, built-in intervals, and medications and procedures (MedicationStatement and Procedure resources) are special ([NOTES.md](NOTES.md)).

Quantities always carry `value`, `unit`, `system` (`http://unitsofmeasure.org`) and `code`, with `unit` equal to `code`. R4's body-temperature profile requires `unit`, and the same rule everywhere means one rule to implement.

### Vital signs and the R4 vital-signs profiles

What the profiles in hl7.fhir.r4.core 4.0.1 require (StructureDefinitions vitalsigns, heartrate, resprate, oxygensat, bodyheight, headcircum, bodyweight, bmi, bp, bodytemp, vitalspanel), and what the card does about each:

| requirement | guaranteed by |
|---|---|
| `status`, `subject` (the Patient), `effective[x]` precise to the day (vs-1) | every fact |
| `category` vital-signs (slice VSCat, 1..1) | emitted on every fact of a series whose code is in `R4_VITAL_SIGN_CODES` |
| `code` with the profile's own LOINC coding (e.g. 8867-4 for heartrate) | the series code, when it **is** the profile's own code |
| a value, or components (vs-2); each component has a value (vs-3) | a reading always has at least one recorded component, and only recorded components are written |
| the profile's UCUM unit: heart rate and respiratory rate `/min`, oxygen saturation `%`, body height and head circumference `cm` or `[in_i]`, body weight `kg`, `g` or `[lb_av]`, BMI `kg/m2` | `validate` (rule vital-sign-profile) requires it for those seven codes |
| a Quantity component's unit in ucum-vitals-common (required binding) | `validate` requires it for every quantity component of a vital-sign series |
| bp: components 8480-6 and 8462-4, each a Quantity in `mm[Hg]` | `validate` requires 85354-9 to be a components series, and its 8480-6 / 8462-4 components to be quantities in `mm[Hg]` |

**Not guaranteed:**
- **A blood-pressure reading with only one of its two components.** The model carries it (a component can be not recorded), but bp requires both (component min 2, each slice 1..1); the validator reports two errors per such reading.
- **The validator's related codes** (for example 40443-4 "Heart rate --resting", 8889-8): the validator applies the matching profile, which also requires the profile's own coding (8867-4); the card writes one coding per concept, so such series do not conform to that profile. They carry the category and otherwise validate. Use the profile's own code where it says the same thing.
- **8480-6 or 8462-4 as series of their own**, and the panel 85353-1 (which requires `hasMember`): carried, not conformant to the profiles the validator applies.
- **A boolean or coded series under a vital-sign code**: carried with the category; the code-specific profiles expect a Quantity.

The sample `vitals-follow-up` (heart rate 8867-4 in `/min`, weight 29463-7 in `kg`, blood pressure 85354-9 with both components in `mm[Hg]`) validates with **0 errors** (§6.1). Basal body temperature uses the proposed code `basal-body-temperature` (separate from LOINC 8310-5 "Body temperature", which stays available as an R4 vital-sign custom series for fever / clinical temperatures — demonstrated in `bbt-exclusions-and-fever`).

### Bleeding: the bleeding fact and the flow fact

| Model state | Facts emitted on the date |
|---|---|
| *(omitted date)* | none |
| `no-bleeding` | menstrual-bleeding `false` |
| `flow-none` | menstrual-bleeding `false`, then menstrual-flow `flow-none` |
| `bleeding` | menstrual-bleeding `true` |
| `spotting` / `light` / `moderate` / `heavy` | menstrual-bleeding `true`, then menstrual-flow `flow-spotting` / `flow-light` / `flow-moderate` / `flow-heavy` |
| escape `CodeableConcept` | menstrual-flow with verbatim `valueCodeableConcept` (standalone; does not fabricate a boolean bleeding observation) |

These are all the combinations for one bleeding entry. A bleeding fact is written whenever bleeding or explicit no-bleeding is recorded, and alongside every flow fact; flow-none pairs with false and spotting-or-more with true. So flow without a bleeding fact, `true` with flow-none, and `false` with spotting-or-more are excluded; `fromBundle` and the tests reject each one. A day may have any number of bleeding entries, timed or not, identical or disagreeing ([model.d.ts](model.d.ts)), each its own bleeding fact and, for a flow state, its own flow fact. `fromBundle` recovers them as a multiset per day and time, with no pairing of individual facts needed: of f `false` facts, t `true` facts, n flow-none facts and the flow levels L, there are n × `flow-none`, (f − n) × `no-bleeding`, the levels L, and (t − |L|) × `bleeding`. This is exact because each state contributes a fixed set of facts; a Bundle with more flow-none facts than `false` facts, or more levels than `true` facts, at one day and time is refused.

### Why these shapes

- **Observation for every per-day fact and every state interval.** These are things the person observed or reported.
- **MedicationStatement for medications.**
  - `{"resourceType":"MedicationStatement","status":"completed"|"not-taken","medicationCodeableConcept":…,"subject":{"reference":"resource:0"},"effectiveDateTime":"YYYY-MM-DD"}` (with a time when the medication series has one that day).
  - R4 requires `status`, `medication[x]` and `subject` (all 1..1); nothing else is required.
  - `completed` means the person took it that day. `not-taken` is an explicitly recorded miss.
  - The product is any concept: a built-in SNOMED CT product, RxNorm, or another escape.
- **Procedure for IUD and implant insertion or removal, emergency contraception and custom procedures.**
  - `{"resourceType":"Procedure","status":"completed","code":…,"subject":{"reference":"resource:0"},"performedDateTime":"YYYY-MM-DD"}`.
  - R4 requires `status` and `subject`. `code` is 0..1 and is always emitted.
  - **Emergency contraception** is SNOMED CT 1372819003 "Administration of postcoital oral contraceptive". Its fully specified name carries the semantic tag *(procedure)*. A known product (ulipristal 703737005, a levonorgestrel product) can additionally be logged as a medication escape.
- **Contraceptive pill log.**
  - It is one boolean Observation per day, in the same pattern as menstrual bleeding: the proposed code `contraceptive-pill-taken` with `valueBoolean`. Absence means not recorded.
  - It does not name the pill. The contraception interval (LOINC 8659-5 = combined or progestin-only pill) covering the day does.
  - SNOMED CT 315604002 "Missed contraceptive pill (situation)" covers only the missed case, and nothing exists for "pill taken today". The CodeSystem definition records that `false` is equivalent to 315604002.
- **Contraception, pregnancy and breastfeeding as Observations with `effectivePeriod`.** The period is the calendar date range (`start`..`end`) during which the state held.
  - LOINC 8659-5, 82810-3 and 63895-7 are point-in-time codes, so the validator adds an information-level note.
  - The alternative, one dated Observation per day, would multiply entries about 300-fold.
- **BBT** uses the proposed code `basal-body-temperature` (separate from LOINC 8310-5 Body temperature, so fever readings recorded as vital signs never mix into fertility thermal-shift detection). Disturbed readings carry `reading-excluded` (`valueBoolean: true`) and an optional `reading-exclusion-reason` component (`fever`, `alcohol`, `poor-sleep`, `late-wake`, `travel`, `stress`, `medication`, `other`, or any escape concept).
- **Condition for reported conditions.**
  - R4 requires only `subject`, plus `code` by convention.
  - `clinicalStatus` appears only when the person stated it.
  - There is no `verificationStatus`: "confirmed" would claim more than a self-report can.
  - There is no `category`: `problem-list-item` and `encounter-diagnosis` are clinical-record categories, and con-3 only applies to problem-list items.
  - `asserter` = the Patient marks the condition as patient-reported.
- **Reduced cards** carry the R4 SUBSETTED tag rather than a list of what was reduced: the model has one flag (`reduced`).
- **Wearable temperature** uses proposed codes, not LOINC.
  - LOINC 39106-0 "Temperature of Skin" is nominal scale (the validator warns on a quantity) and is not a sleep aggregate.
  - Neither proposed code is in the set of LOINC codes the validator binds to R4 vital-signs profiles, so no `category` is needed.
  - For a `deviation` the quantity is a difference expressed in `Cel` (or `[degF]`), as the code's definition says.
- **Measured volume** uses a proposed code. SNOMED CT 364308001 "Quantity of menstrual blood loss" means *blood*; a cup collects menstrual *fluid*, whose blood fraction varies widely between people (1.6% to 81.7%, Fraser 1985).
- **Screening answers** use the questions' own LOINC codes and answer lists. An answer is dated on the day it was given, and the card has no computed summaries.

## 2. Canonical serialization (`stringify`)

- UTF-8 JSON with no insignificant whitespace and no trailing newline.
- **Key order.** Every object's keys follow this single global order, which is FHIR's element order for every object type that occurs (Bundle and its meta, entry, Patient, HumanName, Device and its deviceName and version, Observation and its component, MedicationStatement, Procedure, Condition, CodeableConcept, Coding, Quantity, Period, Reference) merged without conflict. Any other key is an error.
  ```
  resourceType id meta tag name type timestamp entry fullUrl resource deviceName version status clinicalStatus
  category coding text value unit system code display medicationCodeableConcept subject reference effectiveDateTime
  effectivePeriod start end dosage doseAndRate doseQuantity performedDateTime onsetDateTime valueBoolean
  valueCodeableConcept valueQuantity device component asserter family given birthDate
  ```
- **Numbers** use the ECMAScript shortest round-trip form (`JSON.stringify`).
  - Pain, sleep, volume and numeric answers are integers.
  - BBT and skin temperature are natural decimals with up to 2 decimal places (`36.5`, `37`, `98.66`, `-0.31`), printed with no trailing zeros.
  - Medication doses and custom quantities are natural decimals with up to 6 decimal places, printed with no trailing zeros.
  - The Rust WASM codec formats all decimals with exact integer arithmetic (zero floats).
- **Strings** use `JSON.stringify` escaping. Built-in strings are ASCII. Escape codes and labels may contain any Unicode except control characters and unpaired surrogates, so a codec must escape `"` as `\"` and `\` as `\\` and output everything else as UTF-8 unchanged.
- **Dates** are `YYYY-MM-DD`, directly from the model's calendar dates. A time of day follows as `THH:MM:SS` (seconds always two digits, `00` when not recorded) and the offset exactly as stored (`+00:00`, never `Z`). `Bundle.timestamp` uses the same instant format when `exportedAt` is present.

## 3. Entry order

The order is a pure function of the normalized model:

1. `resource:0` is the Patient.
2. `resource:1` is the Device, if the model has a source.
3. Conditions, in canonical concept order (condition table index, then SNOMED CT ids ascending, then code-point order).
4. Procedures (all procedures, unified), sorted by date (as a string: `2019` < `2019-05` < `2019-05-03` < `2020`), then index in `PROCEDURE`, then code, then time.
5. Every other entry, sorted by **(date, rank, sub-rank)**. Date is the fact's calendar date, or `start` for an interval. Within one series and date, the entries come in their canonical order (without a time first, then by UTC instant, then by local time, then by value).

| rank | kind | sub-rank (within the same date and rank) |
|---|---|---|
| 1 | interval | position in the normalized `intervals` list, sorted by (start, index in `INTERVAL_KIND`, end) |
| 2 | screening answer | position in the normalized `answers` list (date, then index in `QUESTIONS`, then time) |
| 3 | menstrual-bleeding, each followed by its menstrual-flow fact | the entry's position on the date |
| 4 | (unused: flow facts follow their bleeding fact) | – |
| 5 | volume | – |
| 6 | pain | – |
| 7 | symptom | the entry's position on the date: plain dates in canonical concept order (below) with the symptom table |
| 8 | BBT | – |
| 9 | skin temperature | – |
| 10 | cervical mucus | – |
| 11 | ovulation test | – |
| 12 | progesterone (PdG) test | – |
| 13 | pregnancy test | – |
| 14 | sexual intercourse | – |
| 15 | mood | – |
| 16 | energy | – |
| 17 | sleep | – |
| 18 | pill log | – |
| 19 | MedicationStatement (taken or not-taken) | the entry's position on the date: plain dates in canonical medication order (built-in table index, then SNOMED CT ids ascending numerically, then other keys in code-point order) |
| 20 | custom series | 100,000 × (position of the series in the canonical custom list, which is sorted by code) + the entry's position on the date |

Concept order everywhere is: built-in table index (where a table exists), then coded concepts before text-only concepts (SNOMED CT ids ascending numerically, then other coded keys in Unicode code-point order, equal to UTF-8 byte order), then text-only `{ text }` concepts in Unicode code-point order of their `text`. Custom intervals sort after built-in kinds that start the same date, by (code, value, end). Procedures sort by date string, then built-in kind index, then custom procedures by code, then time. Every per-day series not listed with a sub-rank above has, for its entries on one date, the entry's position on that date.

`fullUrl` is `resource:<position>`.

## 4. Fixed displays and things deliberately not done

The design started from the HL7 Period Tracking implementation guide; reconciling these codes and shapes with it is future work. The Bundles are validated against FHIR R4 core and the R4 vital-signs profiles (§6); the codec's closed FHIR R4 profiles (§7) plug into the same validation run (`PROJECT_PROFILES`, §6.1).

### 4.1 Fixed displays

- **`display` on the fixed `code` codings.** The built-in bleeding, flow, symptom and BBT facts (proposed codes `menstrual-bleeding` "Menstrual bleeding", `menstrual-flow` "Patient-reported menstrual flow category", `symptom` "Symptom", `basal-body-temperature` "Basal body temperature"), pain (LOINC 72514-3 "Pain severity - 0-10 verbal numeric rating [Score] - Reported"), and the vital-signs `category` ("Vital Signs", emitted on R4 vital-sign custom series) carry these six display strings exactly. Value codings carry no display.
- **Quantity `unit`** is required by R4's body-temperature profile and emitted consistently on all `Quantity` values.
- `id`, `text`, `meta` (except `SUBSETTED` on reduced cards), and Bundle `identifier` are omitted. `Bundle.timestamp` is written when `exportedAt` is present.

### 4.2 Things deliberately not done

- No `meta.profile`. Conformance is checked by validating against the profiles explicitly (§6).
- A Device appears only when the model names a source app, and the Patient carries identity only if the model has it (§1).
- No `performer`. The validator's best-practice warning is accepted.

## 5. Codes

### 5.1 Fact-type and flow codes (proposed)

`menstrual-bleeding`, `menstrual-flow`, `symptom`, `flow-none`, `flow-spotting`, `flow-light`, `flow-moderate`, `flow-heavy`, `basal-body-temperature`, `reading-excluded`, `reading-exclusion-reason` and the `exclude-*` reasons are concepts of this codec's CodeSystem (§5.3), with definitions there. Built-in symptoms 0–13 are the 14 SNOMED CT starter symptoms the design started from; pain (LOINC 72514-3), clinical body temperature / fever (LOINC 8310-5, `observation-category#vital-signs` in `custom[]`) and IUD insertion (SNOMED CT 65200003) are standard codes in the table below.

### 5.2 Standard codes, verified

Every code was looked up on 2026-12-03 with `https://tx.fhir.org/r4/CodeSystem/$lookup?system=…&code=…`:

- LOINC 2.83;
- SNOMED CT International Edition `http://snomed.info/sct/900000000000207008/version/20260701`;
- RxNorm 2026-11-24;
- ATC 2026;
- HL7 terminology (condition-clinical);
- UCUM.

The table covers every built-in code and every standard coding used across all 20 sample records and the test fixtures, 162 codes in all (the test suite verifies every sample against `codes-verified.json`). It also lists codes that were considered and not used: ATC G03AA/AC/AD and SNOMED 315604002.

All are active. `bun verify-codes.ts` repeats the lookups and rewrites `codes-verified.json`, which holds the full evidence: display, inactive flag, version, parents and answer lists. The tests fail if the mapping can emit a code that is neither in that file nor defined in the proposed CodeSystem.

| System | Code | Display returned | Status | Used for | Evidence |
|---|---|---|---|---|---|
| LOINC | `72514-3` | Pain severity - 0-10 verbal numeric rating [Score] - Reported | active | Observation.code (pain); sample power-tracker; sample copper-iud; sample pcos; sample perimenopause; sample combined-pill; sample wellness-diary; sample smart-cup-hmb | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Floinc.org&code=72514-3) |
| LOINC | `8310-5` | Body temperature | active | R4 vital-sign custom series (clinical body temperature / fever); sample bbt-exclusions-and-fever | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Floinc.org&code=8310-5) |
| LOINC | `2106-3` | Choriogonadotropin [Presence] in Urine | active | Observation.code (pregnancyTest); sample power-tracker; sample pcos | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Floinc.org&code=2106-3) |
| SNOMED CT | `364316005` | Sexual intercourse observable | active | Observation.code (sex); sample power-tracker; sample copper-iud; sample pcos; sample combined-pill; sample own-vocabulary | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fsnomed.info%2Fsct&code=364316005) |
| LOINC | `93832-4` | Sleep duration | active | Observation.code (sleep); sample power-tracker; sample perimenopause; sample own-vocabulary; sample wellness-diary; sample wearable | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Floinc.org&code=93832-4) |
| LOINC | `8659-5` | Birth control method - Reported | active | Observation.code (contraception); sample power-tracker; sample copper-iud; sample combined-pill; sample near-empty; sample own-vocabulary | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Floinc.org&code=8659-5) |
| LOINC | `82810-3` | Pregnancy status | active | Observation.code (pregnancy); sample power-tracker | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Floinc.org&code=82810-3) |
| LOINC | `63895-7` | Breastfeeding status | active | Observation.code (breastfeeding); sample near-empty | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Floinc.org&code=63895-7) |
| SNOMED CT | `260385009` | Negative | active | ovulationTest value; progesteroneTest value; pregnancyTest value; sample power-tracker; sample pcos | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fsnomed.info%2Fsct&code=260385009) |
| SNOMED CT | `10828004` | Positive | active | ovulationTest value; progesteroneTest value; pregnancyTest value; sample power-tracker; sample copper-iud; sample pcos | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fsnomed.info%2Fsct&code=10828004) |
| SNOMED CT | `82334004` | Indeterminate | active | ovulationTest value; progesteroneTest value; pregnancyTest value; sample pcos | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fsnomed.info%2Fsct&code=82334004) |
| SNOMED CT | `63537005` | Protected sexual intercourse | active | sex value; sample power-tracker; sample pcos; sample combined-pill; sample own-vocabulary | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fsnomed.info%2Fsct&code=63537005) |
| SNOMED CT | `2314005` | Unprotected sexual intercourse | active | sex value; sample power-tracker; sample pcos; sample combined-pill | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fsnomed.info%2Fsct&code=2314005) |
| SNOMED CT | `70256003` | Sexual intercourse - finding | active | sex value; sample power-tracker; sample copper-iud | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fsnomed.info%2Fsct&code=70256003) |
| SNOMED CT | `431416001` | Menstrual cramp | active | symptom 0: Menstrual cramp; sample power-tracker; sample perimenopause; sample combined-pill; sample own-vocabulary; sample wearable | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fsnomed.info%2Fsct&code=431416001) |
| SNOMED CT | `161891005` | Backache | active | symptom 1: Backache | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fsnomed.info%2Fsct&code=161891005) |
| SNOMED CT | `25064002` | Headache | active | symptom 2: Headache; sample power-tracker; sample copper-iud; sample combined-pill; sample own-vocabulary | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fsnomed.info%2Fsct&code=25064002) |
| SNOMED CT | `37796009` | Migraine | active | symptom 3: Migraine; sample wellness-diary | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fsnomed.info%2Fsct&code=37796009) |
| SNOMED CT | `271681002` | Stomach ache | active | symptom 4: Stomach ache | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fsnomed.info%2Fsct&code=271681002) |
| SNOMED CT | `422587007` | Nausea | active | symptom 5: Nausea; sample power-tracker; sample combined-pill | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fsnomed.info%2Fsct&code=422587007) |
| SNOMED CT | `55222007` | Tenderness of breast | active | symptom 6: Breast tenderness; sample power-tracker; sample post-ablation | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fsnomed.info%2Fsct&code=55222007) |
| SNOMED CT | `43548008` | Mittelschmerz | active | symptom 7: Ovulation pain; sample power-tracker; sample post-ablation | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fsnomed.info%2Fsct&code=43548008) |
| SNOMED CT | `84229001` | Fatigue | active | symptom 8: Fatigue; sample power-tracker; sample copper-iud; sample pcos; sample smart-cup-hmb | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fsnomed.info%2Fsct&code=84229001) |
| SNOMED CT | `116289008` | Abdominal bloating | active | symptom 9: Abdominal bloating; sample power-tracker; sample copper-iud; sample own-vocabulary; sample post-ablation | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fsnomed.info%2Fsct&code=116289008) |
| SNOMED CT | `366979004` | Depressed mood | active | symptom 10: Depressed mood; sample copper-iud; sample pcos | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fsnomed.info%2Fsct&code=366979004) |
| SNOMED CT | `55929007` | Feeling irritable | active | symptom 11: Feeling irritable; sample power-tracker; sample copper-iud; sample post-ablation | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fsnomed.info%2Fsct&code=55929007) |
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
| SNOMED CT | `289532003` | Passing clots vaginally | active | symptom 24: Passing clots vaginally; sample copper-iud; sample perimenopause; sample smart-cup-hmb | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fsnomed.info%2Fsct&code=289532003) |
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
| SNOMED CT | `109006003` | Tranexamic acid-containing product | active | medication 4: Tranexamic acid-containing product; sample perimenopause; sample smart-cup-hmb | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fsnomed.info%2Fsct&code=109006003) |
| SNOMED CT | `30729008` | Iron-containing product | active | medication 5: Iron-containing product; sample perimenopause; sample smart-cup-hmb | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fsnomed.info%2Fsct&code=30729008) |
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
| LOINC | `LA29252-6` | Currently breastfeeding | active | interval value: breastfeeding; sample near-empty | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Floinc.org&code=LA29252-6) |
| SNOMED CT | `65200003` | Insertion of intrauterine contraceptive device | active | procedure: iud-insertion; sample copper-iud | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fsnomed.info%2Fsct&code=65200003) |
| SNOMED CT | `1263416007` | Removal of intrauterine contraceptive device | active | procedure: iud-removal | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fsnomed.info%2Fsct&code=1263416007) |
| SNOMED CT | `169553002` | Implantation of subcutaneous contraceptive | active | procedure: implant-insertion | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fsnomed.info%2Fsct&code=169553002) |
| SNOMED CT | `301807007` | Removal of subcutaneous contraceptive implant | active | procedure: implant-removal | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fsnomed.info%2Fsct&code=301807007) |
| SNOMED CT | `1372819003` | Administration of postcoital oral contraceptive | active | procedure: emergency-contraception; sample pcos | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fsnomed.info%2Fsct&code=1372819003) |
| SNOMED CT | `236886002` | Hysterectomy | active | procedure: hysterectomy | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fsnomed.info%2Fsct&code=236886002) |
| SNOMED CT | `265060005` | Endometrial ablation | active | procedure: endometrial-ablation; sample post-ablation | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fsnomed.info%2Fsct&code=265060005) |
| SNOMED CT | `83152002` | Oophorectomy | active | procedure: oophorectomy | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fsnomed.info%2Fsct&code=83152002) |
| SNOMED CT | `76876009` | Excision of bilateral ovaries | active | procedure: bilateral-oophorectomy | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fsnomed.info%2Fsct&code=76876009) |
| SNOMED CT | `42010004` | Uterine myomectomy | active | procedure: myomectomy; sample smart-cup-hmb | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fsnomed.info%2Fsct&code=42010004) |
| SNOMED CT | `11401008` | Dilation and curettage of uterus | active | procedure: d-and-c | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fsnomed.info%2Fsct&code=11401008) |
| SNOMED CT | `236884004` | Excision of uterine polyp | active | procedure: polypectomy | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fsnomed.info%2Fsct&code=236884004) |
| SNOMED CT | `312138002` | Embolization of uterine artery | active | procedure: uterine-artery-embolization | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fsnomed.info%2Fsct&code=312138002) |
| SNOMED CT | `237055002` | Polycystic ovary syndrome | active | condition 0: Polycystic ovary syndrome; sample pcos | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fsnomed.info%2Fsct&code=237055002) |
| SNOMED CT | `95315005` | Uterine leiomyoma | active | condition 1: Uterine leiomyoma (fibroids); sample smart-cup-hmb | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fsnomed.info%2Fsct&code=95315005) |
| SNOMED CT | `784314006` | Uterine adenomyosis | active | condition 2: Uterine adenomyosis; sample post-ablation | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fsnomed.info%2Fsct&code=784314006) |
| SNOMED CT | `1237359009` | Endometrial polyp | active | condition 3: Endometrial polyp | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fsnomed.info%2Fsct&code=1237359009) |
| SNOMED CT | `129103003` | Endometriosis | active | condition 4: Endometriosis | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fsnomed.info%2Fsct&code=129103003) |
| SNOMED CT | `128105004` | von Willebrand disorder | active | condition 5: von Willebrand disorder | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fsnomed.info%2Fsct&code=128105004) |
| SNOMED CT | `64779008` | Blood coagulation disorder | active | condition 6: Blood coagulation disorder | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fsnomed.info%2Fsct&code=64779008) |
| SNOMED CT | `87522002` | Iron deficiency anemia | active | condition 7: Iron deficiency anemia; sample smart-cup-hmb | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fsnomed.info%2Fsct&code=87522002) |
| SNOMED CT | `40930008` | Hypothyroidism | active | condition 8: Hypothyroidism | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fsnomed.info%2Fsct&code=40930008) |
| SNOMED CT | `34486009` | Hyperthyroidism | active | condition 9: Hyperthyroidism | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fsnomed.info%2Fsct&code=34486009) |
| SNOMED CT | `237662005` | Hyperprolactinemia | active | condition 10: Hyperprolactinemia | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fsnomed.info%2Fsct&code=237662005) |
| SNOMED CT | `237788002` | Premature ovarian insufficiency | active | condition 11: Premature ovarian insufficiency | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fsnomed.info%2Fsct&code=237788002) |
| SNOMED CT | `237120002` | Hypothalamic amenorrhea | active | condition 12: Hypothalamic amenorrhea | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fsnomed.info%2Fsct&code=237120002) |
| SNOMED CT | `161541000119104` | Perimenopausal state | active | condition 13: Perimenopausal state; sample perimenopause | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fsnomed.info%2Fsct&code=161541000119104) |
| SNOMED CT | `76498008` | Postmenopausal state | active | condition 14: Postmenopausal state | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fsnomed.info%2Fsct&code=76498008) |
| LOINC | `64700-8` | On average, during the last year, how many day were there in a typical menstrual cycle, that is, from the beginning of bleeding of one menstrual period to the beginning of bleeding of the next period [PhenX] | active | question: usual-cycle-length; sample pcos; sample calendar-only; sample smart-cup-hmb | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Floinc.org&code=64700-8) |
| LOINC | `LA14649-0` | Less than 21 days | active | answer to usual-cycle-length: <21 | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Floinc.org&code=LA14649-0) |
| LOINC | `LA14650-8` | 21-25 days | active | answer to usual-cycle-length: 21-25 | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Floinc.org&code=LA14650-8) |
| LOINC | `LA14651-6` | 26-32 days | active | answer to usual-cycle-length: 26-32; sample calendar-only; sample smart-cup-hmb | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Floinc.org&code=LA14651-6) |
| LOINC | `LA14652-4` | 33-35 days | active | answer to usual-cycle-length: 33-35 | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Floinc.org&code=LA14652-4) |
| LOINC | `LA14653-2` | 36-90 days | active | answer to usual-cycle-length: 36-90; sample pcos | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Floinc.org&code=LA14653-2) |
| LOINC | `LA14654-0` | More than 90 days | active | answer to usual-cycle-length: >90 | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Floinc.org&code=LA14654-0) |
| LOINC | `LA14655-7` | Too variable to say | active | answer to usual-cycle-length: too-variable | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Floinc.org&code=LA14655-7) |
| LOINC | `LA12688-0` | Don't know | active | answer to usual-cycle-length: dont-know | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Floinc.org&code=LA12688-0) |
| LOINC | `92656-8` | Number of menstrual periods per year | active | question: periods-per-year; sample pcos; sample calendar-only; sample smart-cup-hmb; sample post-ablation | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Floinc.org&code=92656-8) |
| UCUM | `/a` | /a | valid | unit of periods-per-year; sample pcos; sample calendar-only; sample smart-cup-hmb; sample post-ablation | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Funitsofmeasure.org&code=%2Fa) |
| LOINC | `65930-0` | Over the past 3 months, how many menstrual periods have you missed [EDDS] | active | question: missed-periods-3-months | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Floinc.org&code=65930-0) |
| UCUM | `{#}/(3.mo)` | {#}/(3.mo) | valid | unit of missed-periods-3-months | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Funitsofmeasure.org&code=%7B%23%7D%2F(3.mo)) |
| LOINC | `63889-0` | Have you had a menstrual period within the last year [PhenX] | active | question: period-in-last-year; sample post-ablation | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Floinc.org&code=63889-0) |
| LOINC | `LA33-6` | Yes | active | answer to period-in-last-year: yes | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Floinc.org&code=LA33-6) |
| LOINC | `LA32-8` | No | active | answer to period-in-last-year: no; answer to periods-stopped: no; sample post-ablation | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Floinc.org&code=LA32-8) |
| LOINC | `64701-6` | Have your menstrual periods stopped permanently [PhenX] | active | question: periods-stopped | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Floinc.org&code=64701-6) |
| LOINC | `LA14656-5` | Yes, no menstrual periods | active | answer to periods-stopped: yes-no-periods | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Floinc.org&code=LA14656-5) |
| LOINC | `LA14657-3` | Yes, but have periods now due to female hormones | active | answer to periods-stopped: yes-hormones | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Floinc.org&code=LA14657-3) |
| LOINC | `LA12693-0` | Not sure | active | answer to periods-stopped: not-sure | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Floinc.org&code=LA12693-0) |
| LOINC | `64702-4` | How old were you when your periods stopped [PhenX] | active | question: age-periods-stopped | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Floinc.org&code=64702-4) |
| UCUM | `a` | a | valid | unit of age-periods-stopped; unit of age-at-menarche | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Funitsofmeasure.org&code=a) |
| LOINC | `63888-2` | Age at first menstrual period | active | question: age-at-menarche | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Floinc.org&code=63888-2) |
| condition-clinical | `active` | Active | active | Condition.clinicalStatus; sample pcos; sample perimenopause; sample smart-cup-hmb | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fterminology.hl7.org%2FCodeSystem%2Fcondition-clinical&code=active) |
| condition-clinical | `resolved` | Resolved | active | Condition.clinicalStatus; sample post-ablation | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Fterminology.hl7.org%2FCodeSystem%2Fcondition-clinical&code=resolved) |
| UCUM | `mL` | mL | valid | volume unit; sample smart-cup-hmb | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Funitsofmeasure.org&code=mL) |
| UCUM | `{score}` | {score} | valid | built-in Quantity unit; sample power-tracker; sample copper-iud; sample pcos; sample perimenopause; sample combined-pill; sample wellness-diary; sample smart-cup-hmb | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Funitsofmeasure.org&code=%7Bscore%7D) |
| UCUM | `Cel` | Cel | valid | built-in Quantity unit; sample power-tracker; sample copper-iud; sample own-vocabulary; sample wearable; sample post-ablation | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Funitsofmeasure.org&code=Cel) |
| UCUM | `[degF]` | [degF] | valid | built-in Quantity unit; sample pcos | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Funitsofmeasure.org&code=%5BdegF%5D) |
| UCUM | `min` | min | valid | built-in Quantity unit; sample power-tracker; sample perimenopause; sample own-vocabulary; sample wellness-diary; sample wearable | [lookup](https://tx.fhir.org/r4/CodeSystem/$lookup?system=http%3A%2F%2Funitsofmeasure.org&code=min) |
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
- **Emergency contraception** is a `Procedure` (`status = "completed"`) with SNOMED CT `1372819003` ("Administration of postcoital oral contraceptive", §1). A known product (SNOMED CT `703737005` ulipristal, a levonorgestrel product, or an RxNorm code) may additionally be logged as a `MedicationStatement` escape.
- **Medication codes** support SNOMED CT (from the built-in table or escapes), RxNorm, and any escape `CodeableConcept` (including arbitrary coded systems with optional `display`/`text` or text-only `{ text }`). They are emitted as `MedicationStatement.medicationCodeableConcept`, with `status` `completed` (taken) or `not-taken` (§1).
- **Pregnancy test.** 2106-3 "Choriogonadotropin [Presence] in Urine" describes exactly what a home test measures. The values are the SNOMED CT qualifiers Negative, Positive and Indeterminate, as used for presence tests.
- **Sexual activity.** 364316005 is an observable entity, used as Observation.code. Its findings are the values: 63537005 protected, 2314005 unprotected, and 70256003, their common parent, when protection is not recorded.
- **Sleep.** 93832-4 "Sleep duration" is unqualified (main sleep vs total). The model attributes it to the wake day.

### 5.3 Proposed codes (`https://lab.smarthealth.cards/CodeSystem/cycle-log`, `CodeSystem-cycle-log.json`)

The URL is the constant `CYCLE_LOG_CS` in `vocab.ts`. The CodeSystem is `experimental: true` with `content: complete`, and `make-codesystem.ts` writes it.

| Code | Use | Why no standard code fits (searched on tx.fhir.org: `ValueSet/$expand?url=http://loinc.org/vs` and `…?url=http://snomed.info/sct?fhir_vs` with `filter=`) |
|---|---|---|
| `menstrual-bleeding`, `menstrual-flow`, `symptom`, `flow-none`, `flow-spotting`, `flow-light`, `flow-moderate`, `flow-heavy` | the bleeding fact (`valueBoolean`), the flow fact and its five values, and the code of a symptom fact (value: the symptom) | The design started from these fact types; they are defined here, with definitions, so the card depends on no other code system. Mapping them to LOINC or SNOMED CT is future work. |
| `basal-body-temperature` | waking basal body temperature (`bbt`) | Keeps waking BBT distinct from LOINC 8310-5 "Body temperature" (fever / clinical vital signs), which stays available as an R4 vital-sign custom series without polluting thermal-shift baselines. |
| `reading-excluded`, `reading-exclusion-reason`, `exclude-fever`, `exclude-alcohol`, `exclude-poor-sleep`, `exclude-late-wake`, `exclude-travel`, `exclude-stress`, `exclude-medication`, `exclude-other` | optional disturbance/exclusion components on `bbt` and `skinTemp` | No standard LOINC or SNOMED CT observation component codes distinguish a disturbed fertility-tracking temperature reading excluded from thermal-shift interpretation and its coded reason. |
| `cervical-mucus` + `mucus-dry/-sticky/-creamy/-watery/-egg-white` | self-observed mucus | LOINC 10570-0 "Consistency of Cervical mucus" and 79333-1 "Viscosity … Qualitative" are laboratory specimen properties. Their answer list LL2446-4 (viscous, mildly viscous, slightly viscous, watery, liquified) cannot say "dry" or "egg white". SNOMED CT has vaginal-discharge findings (289553007 creamy, 289549005 watery) but no fertility-awareness mucus categories. Those would be close but wrong. |
| `ovulation-test` (+ value `estrogen-surge`) | home LH test | LOINC has only quantitative lutropin in urine (15079-7 [Units/volume], 111244-0 [Measurement]). "Lutropin [Presence] in Urine" does not exist. The negative, positive and indeterminate values are SNOMED CT. Only the HealthKit `estrogenSurge` result ("high fertility" on combined monitors) needed a proposed value. |
| `pdg-test` | home progesterone (PdG) test | LOINC has only quantitative pregnanediol (2833-2, 110593-1, 15091-2), with no presence test for pregnanediol glucuronide. |
| `no-sexual-intercourse` | explicit "didn't have sex" | Searches found only 102956007 "Non-consummation of sexual intercourse" (a marital/diagnostic concept), 162171002 "Currently not sexually active" (a status, not a day) and the LOINC PhenX survey answer LA14635-9. None means "no intercourse on this day". |
| `mood-valence` + 7 `valence-*` | daily mood | LOINC has instrument-specific mood items (MDQ, MFQ, CMS assessments). Nothing is a generic daily valence rating. HealthKit's 7-point valence is the model's source. |
| `energy-level` + 4 `energy-*` | daily energy | LOINC 65515-9 (QIDS, past 7 days) and 69731-8 (PHQ, past 4 weeks) are instrument items with other time frames and answer lists. |
| `contraceptive-pill-taken` | daily pill log, `valueBoolean` | SNOMED CT 315604002 "Missed contraceptive pill (situation)" covers only the missed case, and there is no concept for "pill taken". One boolean fact with one code mirrors the menstrual-bleeding fact (§1). |
| `menstrual-fluid-volume` | measured volume | SNOMED CT 364308001 "Quantity of menstrual blood loss" is blood; collected menstrual fluid is 36% blood on average (Fraser 1985, PMID 3969232), about 50% in heavy losses (Fraser 2001, PMID 11704173). No LOINC concept for menstrual volume. |
| `skin-temperature-deviation`, `nightly-skin-temperature` | wearable nightly temperature | LOINC 39106-0 "Temperature of Skin" is nominal (palpation), and the validator warns on a quantity. There is no LOINC or SNOMED CT quantity concept for a sleep-aggregated skin temperature or its deviation from a personal baseline. The LOINC body-temperature codes would bind R4 vital-signs profiles. |
| `hot-flash` | symptom (built-in 25) | SNOMED CT International has only cause-specific concepts. 198436008 "Menopausal flushing" and 427368007 "Climacteric flushing" assert a menopausal cause. 143661000119109 "Non-menopausal hot flash" asserts the opposite, and 439407002 is drug-caused. The parent 238810007 "Flushing" is a skin sign without the heat sensation. A tracker does not know the cause. A producer that does can send 198436008 as an escape. |

## 6. Validation

### 6.1 HL7 FHIR validator

The HL7 IG Publisher jar contains `org.hl7.fhir.validation.ValidationEngine`. `hl7-validate/Validate.java` (about 40 lines, run with `java -cp publisher.jar Validate.java`) drives it, with the R4 core package from the local cache and terminology from `https://tx.fhir.org`. `bun hl7-validate/run.ts` validates every sample:

| pass | loaded | result |
|---|---|---|
| base | R4 core (with the R4 vital-signs profiles the validator applies by LOINC code), `CodeSystem-cycle-log.json` (as a receiver that knows it) | **0 errors** across all 20 sample records (including `timestamped`, `bp-twice-daily`, `med-doses`, `bbt-exclusions-and-fever`, `text-tags`, and `offline-displays`) |
| closed profiles | FSH-compiled closed FHIR R4 profiles in `profiles/fsh-generated/resources/` (`shc2-cycle-log-bundle`) via `bun run profiles:check cycle-log --compile --tx online` | **0 errors** on all positive fixtures; expected errors on all negative fixtures (§7) |

Warnings, all expected:

- `dom-6`: no narrative.
  - This is the **only** issue the validator raises on the Patient (both forms), the Device, the MedicationStatements, the Procedures and the Conditions, apart from one information note on the PCOS Condition (laterality).
  - It raised no best-practice warning about a missing `performer`, `subject` or `informationSource` on those resource types.
- "all observations should have a performer". This applies to Observations only.
- `{score}`: UCUM annotation advice. LOINC 72514-3 is a 0–10 score.
- "A definition for CodeSystem … could not be found": the app-defined code systems of `own-vocabulary` and `wellness-diary`.

Information-level notes:

- the validator applied R4 bodytemp to 8310-5, and heartrate, bp and bodyweight to the vital-sign series;
- point-in-time LOINC codes (8659-5, 82810-3, 63895-7) used with a period;
- LOINC 41950-7 (steps, a 24-hour collection) used with a single date.

**Other runs:**

- **A limits-maximal random model** (every built-in and context field populated, 32 custom series, 64 concepts per day, 255-character `urn:` systems, 128-character codes and 128-character displays containing `"`, `\`, `|`, non-ASCII and an emoji, quantities ±2³¹−1 at scale 6): **0 errors**.
- **Negative controls** produced the expected errors:
  - an invented SNOMED CT code (unknown code);
  - an invented LOINC answer;

**Validity findings that shaped the model.** Each was found by running the validator:

1. **The empty Patient** `{"resourceType":"Patient"}` fails `bdl-5`.
   - Without identity the Patient is `{"resourceType":"Patient","id":"0"}`. `{"resourceType":"Patient","active":true}` also validates, but asserts more.
   - With identity it is name and/or birthDate (§1).
2. **BBT without a subject fails R4 bodytemp**, and R4 `MedicationStatement.subject` and `Procedure.subject` are 1..1. The Patient therefore always exists, and every fact references it as `resource:0`.
3. **The validator applies R4 vital-signs profiles to about 90 LOINC codes,** not just the 13 in the R4 ValueSet. For example, 40443-4 "Heart rate --resting" triggers the heart-rate profile. A custom series with any of these codes is therefore written as a vital sign, with the category and, for a code with its own profile, the profile's unit or components (§2); intervals may not use them (`R4_VITAL_SIGN_CODES`, taken from the validator's own `BasePolicyAdvisorForFullValidation`).
4. **Code systems under example.org (and example.com) are an error**: "Example URLs are not allowed in this context". The samples' fictitious app systems therefore use the reserved `.invalid` TLD.
   - The proposed concepts are therefore at **`https://lab.smarthealth.cards/CodeSystem/cycle-log`**, where the CodeSystem JSON is served.
   - Validated *without* `CodeSystem-cycle-log.json` loaded (a receiver that has never seen it), the combined-pill sample gives **0 errors** and 541 warnings "A definition for CodeSystem 'https://lab.smarthealth.cards/CodeSystem/cycle-log' could not be found, so the code cannot be validated". The near-empty sample gives 0 errors and 1 such warning.
   - With the CodeSystem loaded, all validated samples give 0 errors.
5. **A `Coding.display` on a SNOMED CT, LOINC or RxNorm concept that does not match an official display is a "Wrong Display Name" error.** Built-in concepts therefore omit custom displays and `text` (their displays are canonical); non-built-in escape concepts *may* carry `coding[0].display` (which must be an official display for standard terminologies) and/or plain-text `CodeableConcept.text` for offline readability (demonstrated in `offline-displays`).

### 6.2 Offline structural checker

`r4-structure.ts` checks every Bundle against the local FHIR R4 core StructureDefinition cache (`profiles-{resources,types}.json`). It runs in the test suite, where all 20 sample records and 30 random models pass.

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

## 7. Closed FHIR R4 profiles

`cycle-log` ships two complementary closed FHIR R4 profile artifacts under [`profiles/`](profiles/) (see [`profiles/README.md`](profiles/README.md)):

- **FSH/SUSHI Closed Implementation Guide (`profiles/input/fsh/` → `profiles/fsh-generated/resources/`):**
  - Root Bundle profile: `https://lab.smarthealth.cards/StructureDefinition/shc2-cycle-log-bundle` (`Shc2CycleLogBundle`, `Bundle.type = "collection"`).
  - **15 StructureDefinitions** (`shc2-cycle-log-bundle`, 6 resource profiles: `patient`, `device`, `condition`, `procedure`, `medication-statement`, `observation`; and 8 datatype profiles: `codeable-concept`, `coding`, `condition-status-cc`, `human-name`, `period`, `quantity`, `subsetted-tag`, `vital-category-cc`), **2 ValueSets** (`shc2-cycle-log-condition-status`, `shc2-cycle-log-medication-status`), and **1 CodeSystem** (`CodeSystem/cycle-log`).
  - Validated with **4 positive fixtures** (`profiles/fixtures/positive/`) and **10 negative fixtures** (`profiles/fixtures/negative/`) via `bun test codecs/cycle-log/profiles/fsh-profiles.test.ts` and `bun run profiles:check cycle-log --compile --tx online`.
  - Both `shc_encode` and `fromBundle` accept `meta.profile` declaring either `shc2-cycle-log-bundle` (and its per-resource `shc2-cycle-log-*` profiles) or `cycle-log-bundle` (and its per-fact `cycle-log-*` profiles).
- **Model-generated per-fact profile catalog (`profiles/generated/`):**
  - **38 StructureDefinitions** (`StructureDefinition-cycle-log-<name>.json`, differential only) and **22 ValueSets** (`ValueSet-cycle-log-<name>.json`), plus `index.json`, `summaries.json`, and `profile-map.json` — **63 generated files** derived directly from `vocab.ts` and `model-lib.ts`, paired with hand-maintained shapes (`profiles/shapes.ts`) and FHIRPath invariants (`profiles/invariants.ts`).
  - Covers `cycle-log-bundle`, `cycle-log-patient`, `cycle-log-device`, 17 built-in per-day `Observation` profiles, 7 screening-answer `Observation` profiles, 4 interval `Observation` profiles, 4 custom-series `Observation` profiles, `cycle-log-medication`, `cycle-log-procedure`, and `cycle-log-condition`.
  - Tested by `profiles/profiles.test.ts` (verifying that every allowed JSON key matches `KEY_ORDER` and every allowed element is exercised by decoder output).
- **Closure, addressing, and modifiers:** Every unmodelled element, `contained` resource, extension, and primitive extension (`_*`) is constrained to `max: "0"`. Addressing is open (`Resource.id`, distinct `Bundle.entry.fullUrl`, references resolvable inside the Bundle, and optional `meta.profile` naming the resource's own canonical profile URL). Every R4 `isModifier` element is `max: "0"`, fixed (`Observation.status = final`, `Procedure.status = completed`), or bound (`required`) to the exact values the codec holds (`MedicationStatement.status` in `completed | not-taken`, `Condition.clinicalStatus` in `active | recurrence | relapse | inactive | remission | resolved`).
- **Residual rule:** Out of all cross-field model rules, 37 FHIRPath invariants cover every rule except one inherent residual rule: `snomed-check-digit` (Verhoeff check-digit verification of SNOMED CT IDs), which is covered by terminology validation against a terminology server.

### 7.1 Cross-field and residual rules

Every cross-field model rule (`CROSS_FIELD_RULES` in `make-schema.ts`) is mapped to the closed FHIR R4 profiles below (`profiles/profiles.test.ts` checks that every cross-field and residual rule appears here):

| Rule | In the profiles? |
|---|---|
| `date-span` | yes: `cy-b-span` (all daily Observations, MedicationStatements, intervals and answers in `2000-01-01..2099-12-31`, intervals `start <= end`, total span at most 10,000 days) |
| `calendar-date` | yes: R4 requires valid dates; both the local checker and the HL7 validator reject invalid Gregorian dates such as `2026-02-30` |
| `decimal-precision` | yes: `cy-hundredths` (temperatures: at most 2 decimals), `cy-med-dose` and `cy-decimals` (doses and custom quantities: at most 6 decimals) |
| `snomed-check-digit` | no (residual, inherent) |
| `no-unpaired-surrogates` | not applicable to well-formed UTF-8 JSON |
| `display-consistency` | yes: `cy-label` (no escape display or text on built-in concepts), `cy-b-labels` (same display and same text across all occurrences of a non-built-in coded concept), and `cy-b-limits` (at most 512 escape display/text strings) |
| `unique-custom-code` | yes, as `cy-b-custom-shape`: facts under one custom code have one shape (and one unit); a Bundle carries facts rather than series |
| `entries` | yes: a reading records at least one component (`component` 1..16); `cy-temp-exclude` requires `reading-excluded = true` whenever `reading-exclusion-reason` is present; every flow fact has a bleeding fact of the same day and time (`cy-b-bleeding-flow`), and per day and time there are no more `flow-none` facts than `false` bleeding facts and no more flow levels than `true` ones (`cy-b-flow-count`). Identical and disagreeing entries are all valid. |
| `component-reading` | yes: `component` 1..16, `cy-component-codes` (distinct codes in a reading), `cy-b-components` (one shape and, as a quantity, one unit per component code on the card) |
| `vital-sign-profile` | yes: `cy-vital-shape` |
| `fact-limit` | yes: `cy-b-limits` counts facts as the model does (components of a reading count one each) |
| `number-spelling` | not applicable (draft JSON only) |

Two Bundle invariants (`cy-b-flow-count` and `cy-b-interval-merge`) use FHIRPath 3.0 `defineVariable`, which the HL7 validator evaluates.

**Residual rules** (`profiles/residual.ts`, published in `profiles/generated/index.json`):

| Rule | Why outside | What covers it |
|---|---|---|
| `snomed-check-digit` | FHIRPath has no loops or table lookups; an unrolled expression for 18 digits would run to kilobytes (`cy-coding` checks shape and partition) | The HL7 validator with a terminology server rejects SNOMED CT codes that do not exist |

## 8. Derived-Artifact Provenance

`cycle-log` emits **primary clinical entries only** — every `Observation`, `MedicationStatement`, `Procedure`, and `Condition` in the decoded Bundle corresponds directly to an authored or logged entry, with **no codec-derived summary observations** (such as computed cycle lengths, fertile windows, ovulation-day estimates, or cycle-deviation flags). Viewers that compute derived summaries from the log must label them as viewer-derived rather than primary recorded facts.

