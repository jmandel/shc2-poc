# cycle-log: design rationale and expressiveness evidence

> Standing: Explanation · Design evidence

This document records the FHIR R4 clinical modeling rationale, real-world app export audit, and explicit scope boundaries behind `cycle-log`.

- **Normative card-contents contract:** [`model.d.ts`](model.d.ts) and [`model.schema.json`](model.schema.json) define the closed FHIR R4 card-contents envelope `{ "bundle"?: Shc2CycleLogBundle, "shlink"?: ShlInput }` accepted by `shc_encode` and emitted by `shc_decode`. See [`FORMAT.md`](FORMAT.md), [`MAPPING.md`](MAPPING.md), and [`profiles/README.md`](profiles/README.md) for the wire format, canonical FHIR R4 mapping, and closed profiles.
- **Optional TypeScript authoring helper:** [`draft-model.d.ts`](draft-model.d.ts) (`CycleLog`) provides a compact TypeScript authoring shorthand (`toCardContents()` in `to-bundle.ts` converts it into `{ "bundle": Shc2CycleLogBundle }`; `fromBundle()` converts back). Field names like `bleeding`, `bbt`, `intervals`, and `custom` below refer to these authoring helper shorthands and their corresponding FHIR R4 resources documented in [`MAPPING.md`](MAPPING.md).

For live size measurements across all 20 sample records, see [README.md](README.md).

---

## 1. Core FHIR R4 modeling principles

**Built-in codes and scales are compression shortcuts that make expected clinical facts cheap; they never limit what can be recorded in FHIR R4.**

1. **Dated FHIR R4 observations and statements (`effectiveDateTime` / `effectivePeriod`).** Each logged fact is its own FHIR R4 `Observation`, `MedicationStatement`, `Procedure`, or `Condition` in a `collection` `Bundle` (authored directly in FHIR R4 per [`model.d.ts`](model.d.ts) or via the uniform flat dated arrays `{ date, ... }[]` in [`draft-model.d.ts`](draft-model.d.ts)). Daily facts carry a FHIR `dateTime` (`YYYY-MM-DD` or `YYYY-MM-DDTHH:MM:SS±HH:MM` in `2000-01-01..2099-12-31`, spanning at most 10,000 days across all daily observations, medication statements, intervals, and screening answers). Multiple entries on a day — whether timed or untimed, identical or disagreeing — are separate FHIR resources.
2. **Not recorded vs. explicit negative.** Absence is never a negative:
   - **Not recorded:** omit the FHIR resource (or the optional field in `draft-model.d.ts`). A viewer must never treat omitted dates as "no bleeding" or "no pain".
   - **Explicit negative:** record the dedicated negative value (`menstrual-bleeding` `valueBoolean: false` / `flow-none`, `pain` `0`, `no-sexual-intercourse`, `contraceptive-pill-taken` `valueBoolean: false`, `MedicationStatement.status: "not-taken"`, custom boolean `false`, contraception interval `LA137-2` `"none"`, `Condition.clinicalStatus: "resolved"`, screening answer `LA32-8` `"no"`).
   - **Fields without negatives:** `symptoms` lists present symptoms (use a custom boolean `Observation` series to assert explicit absence of a symptom); `bbt`, `skinTemp`, `mood`, and `energy` are measurements or ratings with nothing to negate.
3. **Standard FHIR R4 codings + `CodeableConcept` escapes.**
   - Built-in FHIR R4 slots cover common clinical concepts using SNOMED CT, LOINC, and the local `cycle-log` CodeSystem (`SymptomKind` 35, `MedicationKind` 7, `ConditionKind` 15, `ProcedureKind` 13, `IntervalKind` 15, `ExcludeReason` 8, mucus, ovulation/progesterone/pregnancy tests, sexual activity, mood, energy, and coded screening answers); `draft-model.d.ts` exposes readable string keywords for each.
   - Any escape or custom concept is a standard FHIR R4 `CodeableConcept`: `{ coding: [{ system, code, display? }], text? }` or text-only `{ text }`.
   - Eight well-known systems (SNOMED CT, LOINC, RxNorm, UCUM, `cycle-log`, ATC, ICD-10-CM, NDC) occupy compact system indices; any other absolute URI is declared once per card, and text-only `{ text }` concepts require no synthetic code-system URI.
   - For any non-built-in escape coding, both `coding[0].display` and `CodeableConcept.text` (≤ 128 chars each) are preserved on the card and emitted verbatim in FHIR (up to 512 distinct escape labels per card), supporting offline human readability without a terminology server (`offline-displays`) and free-form user tags (`text-tags`).
4. **Four custom `Observation` shapes (`valueType`).** Up to 32 custom observation codes per card cover any unmodelled daily observation:
   - `"boolean"` → `Observation.valueBoolean` (yes/no logs and events);
   - `"coded"` → `Observation.valueCodeableConcept` (categorical, ordinal, multi-select tags, per-symptom severity);
   - `"quantity"` → `Observation.valueQuantity` (natural decimals below 10^9 with up to 6 decimal places in any UCUM unit);
   - `"components"` → `Observation.component[]` with no top-level value (1–16 components, each `"boolean"`, `"coded"`, or `"quantity"`, e.g. blood pressure LOINC `85354-9` with systolic `8480-6` and diastolic `8462-4` in `mm[Hg]`).
   - Built-in `pain`, `sleep`, and `volume` (quantity), `symptoms`, `mucus`, tests, `sex`, `mood`, and `energy` (coded), and `pill` (boolean) use the exact same FHIR `Observation` renderers as custom series. Only `bleeding` (paired bleeding/flow observations), `bbt`/`skinTemp` (exclusion components), `medications` (`MedicationStatement` with optional `dosage`), `procedures` (`Procedure`), `conditions` (`Condition`), `intervals` (`effectivePeriod`), and `answers` (screening questions) have specialized resource shapes.

---

## 2. Clinical modeling rationale

| Topic | Design choice and clinical rationale |
|---|---|
| **10,000-day span** | Covers ~27 years; QR byte capacity is the natural bound rather than an artificial 1-year cap. |
| **Bleeding and flow** | 7 values (`no-bleeding`, `flow-none`, `bleeding`, `spotting`, `light`, `moderate`, `heavy`) cover every valid combination of the boolean bleeding fact and the 5-level flow category. Paired with clot symptoms and pain, they cover FIGO AUB System 1 parameters. |
| **BBT vs. clinical fever (`8310-5`)** | Waking `bbt` uses proposed code `basal-body-temperature` at `0.01 °C` / `0.01 °F` precision (matching real BBT thermometers) with optional `excluded` and `excludeReason` components (`fever`, `alcohol`, `poor-sleep`, `late-wake`, `travel`, `stress`, `medication`, `other`, or any escape). Clinical body temperature / fever uses LOINC `8310-5` as an R4 vital-sign custom series so fever readings never pollute fertility thermal-shift baselines. |
| **Wearable skin temperature (`skinTemp`)** | Kept separate from `bbt` and never pooled with it. Supports `deviation` (Oura, Fitbit, Garmin — signed difference from device baseline in `Cel` or `[degF]`) and `absolute` (Apple Watch, Google Health, Whoop), attributed to the wake day, with optional disturbance/exclusion flags. |
| **Measured fluid volume (`volume`)** | Whole mL collected by a smart or graduated cup. Uses proposed `menstrual-fluid-volume` rather than SNOMED CT `364308001` ("Quantity of menstrual blood loss") because collected fluid is *fluid*, not blood — the blood fraction averages 36% and varies from 1.6% to 81.7% between individuals (Fraser 1985, PMID 3969232; Fraser 2001, PMID 11704173), so fluid volume alone does not establish the 80 mL blood-loss HMB threshold. Independent of `bleeding`. |
| **Reported conditions (`conditions`)** | 15 built-in SNOMED CT keywords (pending clinical review) cover PALM-COEIN structural/coagulopathy causes (Munro 2011/2018), endocrine causes, and menopausal states. `status` (`active`/`resolved`) and `onset` (`FhirDate`) record only what the person states; `asserter` is the Patient and `verificationStatus` is omitted because self-report cannot claim clinical confirmation. |
| **Surgical and procedure history (`procedures`)** | Unified list carrying partial dates (`YYYY`, `YYYY-MM`), full calendar dates, or full timestamps (`1900–2150`). After hysterectomy or endometrial ablation, absent bleeding is neither amenorrhea nor menopause; ovarian signals (BBT, LH, skin temperature, cyclic symptoms) persist unless bilateral oophorectomy occurred. |
| **Contraception, pregnancy, breastfeeding (`intervals`)** | Represented as `effectivePeriod` date ranges rather than daily rows. Uses LOINC `8659-5` with FPAR answer list `LL4578-2` (distinguishing copper vs. hormonal IUDs), `82810-3` (pregnant), and `63895-7` (breastfeeding). Overlapping or touching intervals of the same state merge canonically. |
| **Contraceptive pill log (`pill`)** | Daily boolean (`taken` / `missed`); the covering contraception interval names which pill. |
| **Screening answers (`answers`)** | 7 LOINC questions recording what the person explicitly answered on a given date/time — never computed summaries from the log (for example, the Teede 2023 PCOS <8 periods/year threshold is derived by viewers from `periods-per-year`, not stored as a computed fact). |
| **Wellbeing scales** | `mood`: Apple HealthKit 7-point valence; `energy`: Clue 4-point scale; `sleep`: whole minutes attributed to the wake day (wearable total-sleep 95% limits of agreement against PSG span ±60–130 min, Schyvens et al. 2025, SLEEP Advances 6(2):zpaf021). Tag-style moods and other scales use custom coded series. |
| **Optional minimal identity (`patient`)** | Optional family name, up to 3 given names, and partial or full `birthDate` (birth year alone gives age without identity). When absent, the FHIR Patient is `{"resourceType":"Patient","id":"0"}` (least assertive R4-valid Patient passing `bdl-5`). |
| **Reduced flag (`reduced`)** | Single boolean (mapped to FHIR `Bundle.meta.tag` `SUBSETTED`) asserting that the sender omitted data to fit a size, without altering remaining values. |

---

## 3. App-export expressiveness audit

Legend: **B** = built-in slot; **E** = built-in slot with `CodeableConcept` escape; **C** = custom series, interval, or procedure; **X** = excluded by scope (§4).

### 3.1 Apple HealthKit

Sources: Apple HealthKit DocC documentation (fetched 2026-12-03) and iOS 17.6.1 `export.xml`.

| HealthKit type / value set | Carried by | Notes |
|---|---|---|
| `menstrualFlow` (unspecified / none / light / medium / heavy), `intermenstrualBleeding` | B | `bleeding` / `flow-none` / `light` / `moderate` / `heavy`; intermenstrual → `spotting`. |
| `HKMetadataKeyMenstrualCycleStart`, cycle-deviation flags | X (derived) | Computed by app; viewers recompute from raw bleeding entries. |
| `cervicalMucusQuality`, `ovulationTestResult`, `progesteroneTestResult`, `pregnancyTestResult`, `sexualActivity` + protection | B | Built-in value sets match HealthKit directly. |
| `contraceptive`, `pregnancy`, `lactation` | B, E | Built-in `intervals`; unspecified oral pill → custom interval `8659-5` = `LA6524-8`. |
| `menopausalState` | B | Built-in conditions `perimenopause`, `postmenopause`. |
| `basalBodyTemperature`, `appleSleepingWristTemperature` | B | `bbt` (with `DateTime` per reading) and `skinTemp` (`kind: "absolute"`). |
| 40 symptom types + `HKCategoryValueSeverity` | B, E, C | Presence: 18 built-in `SymptomKind` + SNOMED escapes. Per-symptom severity: custom coded series per symptom with SNOMED Mild/Moderate/Severe. Explicit `notPresent`: custom boolean series. |
| `sleepAnalysis` (total and stages) | B, C / X | Total → `sleep`; per-stage minutes → custom quantity (LOINC `93831-6`, `93829-0`, `93830-8`). Sub-night stage intervals → X. |
| `HKStateOfMind` (7-class valence, labels, associations, continuous valence) | B, C | Valence class → `mood`; labels & associations → custom coded series; continuous valence → custom quantity. |

### 3.2 Clue (`measurements.json`)

| Clue type | Carried by | Notes |
|---|---|---|
| `period` (light / medium / heavy / very_heavy), `spotting` (red / brown) | B, C | `very_heavy` maps to `heavy` or adds a custom coded series; spotting colour goes in a custom coded series. |
| `pain`, `discharge`, `tests`, `birth_control_pill`, `birth_control_ring`, `sleep_duration` | B, E, C | `pain_free` → `pain` `0`; `discharge` `atypical` → mucus escape; late/double pill → custom coded series. |
| `bbt` (`celsius`, `excluded`) | B | `TempEntry.excluded` + optional `excludeReason`. |
| `weight` (`kilograms`) | C | Custom quantity with LOINC `29463-7` in `kg` (emits R4 `vital-signs` category). |
| `feelings`, `mind`, `energy`, `pms`, `craving`, `digestion`, `stool`, `skin`, `hair`, `exercise`, … | B, E, C | Symptom-like items → `symptoms` or SNOMED escapes; app-specific multi-selects → custom coded series. |
| `tags` (user-typed strings) | C | Text-only `CodeableConcept` `{ text }` (see `text-tags`) — no synthetic URI needed. |
| `notes` (free text), `profile.json` predictions | X | Free text / app settings. |

### 3.3 Flo, Natural Cycles, Fitbit, Samsung Health, and drip

- **Flo:** `period_intensity` (clots → `vaginal-clots` symptom + flow), `point_events_manual_v2` symptoms/moods/fluids/sex/disturbers (B, E, C), `ovulationTest`, oral contraceptives, `cycles[].pregnant` (B). Free-text `notes[]`, predictions, and sub-daily wearable streams are X.
- **Natural Cycles:** 2-decimal temperature, menstruation/spotting, LH/pregnancy tests, sex, mucus consistency (B); mucus quantity and custom flags (C); temperature disturbance flags (`DEVIATION_REASON_*`) map directly to `TempEntry.excluded` + `excludeReason` (B, E). Per-reading thermometer source and free-text notes are X.
- **Fitbit & Samsung Health:** Fitbit flows, fluids, sex, ovulation tests, moods, `emergency-contraception` procedure, `pregnant` and contraception intervals (B, E, C); Samsung nightly temperature aggregate → `skinTemp` (`absolute`). Per-minute skin temperature streams and computed fertile-window predictions are X.
- **drip:** Bleeding 0–3, temperature with time and `exclude` flag (B); cervix opening/firmness/position, mucus feeling × texture, desire (C); free-text `note` (X).

---

## 4. Honest boundaries (not representable)

| Excluded data | Why excluded | Recommended exporter action |
|---|---|---|
| **Long free text** (diary notes, narratives) | Privacy risk, QR size, and non-computability. | Drop with user consent; carry short user tags (≤ 128 chars) as text-only `{ text }` concepts, or attach a SMART Health Link for full narrative records. |
| **Sub-daily high-frequency streams** (per-minute HR/temp, sleep-stage intervals) | Timestamped telemetry streams exceed QR budgets and day-oriented clinical summaries. | Send daily or nightly aggregates (`skinTemp`, custom quantity series); put raw streams behind a SMART Health Link. |
| **Predictions and derived flags** (fertile windows, predicted periods, cycle-deviation flags) | Not primary observations; exporting them as facts misrepresents derived output as recorded truth. | Omit; readers recompute and label derived metrics explicitly. |
| **Arbitrary per-fact modifiers** (per-reading device, notes on one entry) | Only `TempEntry.excluded`/`excludeReason` and `MedEntry.dose` are built in; arbitrary qualifiers would duplicate full FHIR. | Drop or carry as a parallel custom series. |
| **Values outside a built-in code's definition** (e.g., 0–5 pain under LOINC `72514-3`, or flow beyond 5 levels) | Built-in codes carry fixed clinical semantics. | Never rescale silently; use a custom series with its own code. |
| **Ordinal scale ordering** | FHIR `CodeableConcept` carries no rank without a CodeSystem or extension. | Include rank in display or text (e.g. `"3 of 5"`). |
| **Hard format limits** | > 32 custom series, > 16 components/reading, > 512 escape labels, > 256 intervals, > 512 procedures, > 20,000 facts, > 10,000 days, dates outside `2000–2099`, or card > 4,096 B. | Trim older entries or optional series (and mark `reduced: true` / `SUBSETTED`) or use a SMART Health Link. |
| **Full patient demographics & multiple source devices** | Only optional name + birthDate and one exporting `Device` are carried. | Host merges local patient identity; name the exporting app as `source`. |

---

## 5. Synthetic sample suite (`sample.ts`)

`generate()` in `sample.ts` is deterministic (seeded `mulberry32`, no wall clock) and produces **20 synthetic sample records** pinned by `golden.json` and measured automatically in [README.md](README.md).

Physiology parameters in the generator follow published literature:
- **Cycles:** follicular variability + luteal stability (~13 ± 1.2 d; Bull et al. 2019, 612,613 cycles; Fehring 2006).
- **LH & mucus:** LH surge the day before ovulation with estrogen rise 2–4 days earlier (Su et al. 2017; Ecochard 2001); egg-white mucus on ovulation −1/0 (Billings/WHO 1978).
- **BBT:** thermal shift +0.32–0.38 °C over days +1..+3, noise SD 0.06–0.09 °C, ~4% disturbed mornings (Barron & Fehring via Fukaya 2017; Prior 2024).
- **Symptoms & adherence:** phase-linked symptoms with a shared bad-day factor (Pierson et al. 2021), plus realistic logging gaps, paused categories, and occasional unlogged periods (Li et al. 2020).

The 20 sample records cover three tuning scenarios (`power-tracker`, `copper-iud`, `combined-pill`) and 17 held-out scenarios (`pcos`, `minimal`, `perimenopause`, `near-empty`, `own-vocabulary`, `wellness-diary`, `calendar-only`, `smart-cup-hmb`, `wearable`, `post-ablation`, `vitals-follow-up`, `timestamped`, `bp-twice-daily`, `med-doses`, `bbt-exclusions-and-fever`, `text-tags`, `offline-displays`).

Declaration overhead (app system URIs, escape concepts, and display/text strings) is a one-time fixed cost compressed by the leading `strpool` section, whereas high-entropy daily numeric wearable streams (such as daily steps or resting heart rate) dominate per-day byte cost.
