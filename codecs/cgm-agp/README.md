# cgm-agp: CGM & Ambulatory Glucose Profile

For continuous glucose monitor (CGM) data from one patient: a trace of interstitial glucose readings from one sensor, or, when the raw trace does not fit, the 7-metric Ambulatory Glucose Profile (AGP) summary of it.

## Profiles

Cards use the closed Bundle profile `https://lab.smarthealth.cards/StructureDefinition/shc2-cgm-agp-bundle` (a `collection` Bundle). Its entries use the `shc2-cgm-agp-*` profiles under the same base URL: `patient`, `device`, `sensor-reading`, and the summary profiles `summary`, `mean-glucose`, `times-in-ranges`, `gmi`, `cv`, `days-of-wear` and `sensor-active-percentage`. Device, reading and summary profiles derive from the HL7 Continuous Glucose Monitoring IG 1.0.0 (`hl7.fhir.uv.cgm`), for example `cgm-device`, `cgm-sensor-reading-mass-per-volume` and `cgm-summary`. FSH sources, generated StructureDefinitions and validation fixtures are in [`profiles/`](profiles/).

## Pieces

The full list, including the shared pieces, is under [What's in this Pack](https://lab.smarthealth.cards/codecs/cgm-agp/#contents). The Pack's own pieces:

- [`cgm-agp-vocab-v1`](https://lab.smarthealth.cards/packs/inspector/#cgm-agp/cgm-agp-vocab-v1) — vocabulary: 21 LOINC glucose codes (interstitial, blood and capillary glucose in mass and molar units, and the CGM summary panel, mean glucose, time-in-range bands, GMI, CV, days worn and sensor-active codes), UCUM `mg/dL`, `mmol/L`, `%`, `d`, and `codec-provenance#codec-derived`. It also lists the Pack's profile URLs, and weights `99504-3` and `mg/dL` highest.
- [`cgm-agp-prior-v1`](https://lab.smarthealth.cards/packs/inspector/#cgm-agp/cgm-agp-prior-v1) — prior: usual values (`Bundle.type` `collection`, `Observation.status` `final`, `deviceName.type` `user-friendly-name`), calendar-grid coding for reading timestamps, and warm-up text with the Pack's profile URLs, summary ids (`cgm-summary`, `times-in-ranges`, `gmi` …), reading ids (`g-0` …) and unit strings.
- [`cgm-agp-tables-v1`](https://lab.smarthealth.cards/packs/inspector/#cgm-agp/cgm-agp-tables-v1) — lookup tables: the `laboratory` category and the 21 LOINC codes as complete CodeableConcepts, and the `codec-derived` tag Coding. A matching CodeableConcept or Coding is sent as a row number.
- [`cgm-agp-view-v1`](https://lab.smarthealth.cards/packs/inspector/#cgm-agp/cgm-agp-view-v1) — profile rules. For Bundles that declare the closed Bundle profile, the decoder fills in, when the card says they match: `type: collection` and the Bundle `meta.profile`; `meta.profile` on Patient and Device; on each reading (Observation with `effectiveDateTime`) the code `99504-3`, `device`, status `final`, category `laboratory`, subject and profile; on each of the 7 summary Observations (matched by LOINC code, with `effectivePeriod`) its id, profile, `codec-derived` tag, status, category, subject, and the UCUM fields of its value (`mg/dL`, `%` or `d`). For any other Bundle, a second rule set fills in the reading code, device, status, category and subject on Observations.

## FHIR mapping

The samples hold Patient (`resource:0`), Device (`resource:1`) and then one Observation per reading, with references written as `resource:N`:

| Entry | Profile | Content |
|---|---|---|
| Patient | `shc2-cgm-agp-patient` | optional identifier, name, gender, birthDate |
| Device | `shc2-cgm-agp-device` | sensor: one identifier, one `deviceName` (`user-friendly-name`), optional serial number, manufacturer, model, UDI |
| Observation `g-0`, `g-1`, … | `shc2-cgm-agp-sensor-reading` | LOINC `99504-3` (Glucose [Mass/volume] in Interstitial fluid); `effectiveDateTime`; `valueQuantity` integer with `unit: "mg/dl"`, `code: "mg/dL"`; `device` = the Device |

Every reading has `status: final`, category `laboratory` and `subject` = Patient. A card may also hold the 7 AGP summary Observations, after the Device and before the readings; the summary-only form (for example from the last trimming step below) holds them without readings:

| id | LOINC | Value |
|---|---|---|
| `cgm-summary` | `107931-8` | `hasMember` the other six |
| `mean-glucose-mass-per-volume` | `97507-8` | mean glucose, `mg/dL` |
| `times-in-ranges` | `106793-3` | 5 components in `%`: `104642-4` (< 54), `104641-6` (54–69), `97510-2` (70–180), `104640-8` (181–250), `104639-0` (> 250 mg/dL) |
| `gmi` | `97506-0` | glucose management indicator, `%` |
| `cv` | `104638-2` | coefficient of variation, `%` |
| `days-of-wear` | `104636-6` | days, `d` |
| `sensor-active-percentage` | `104637-4` | `%` |

Each summary has its own `effectivePeriod`, category `laboratory`, `subject` = Patient, and may carry `meta.tag` `codec-provenance#codec-derived` (the summary-only step adds it). The codec carries them as ordinary data and does not compute them from readings. None of the samples include them; the profile fixtures do.

## Compose: fitting and trimming

When a FHIR Bundle is pasted into Compose, [`from-bundle.ts`](from-bundle.ts) claims it if it is about one patient and holds glucose readings or a complete set of CGM summary Observations; Bundles with an IPS Composition are not claimed. It then:

- keeps one Patient (identifier, name, gender, birthDate) and one Device (identifier, name, serial number, manufacturer, model, UDI);
- maps interstitial glucose readings to LOINC `99504-3` in mg/dL, converting mmol/L (`105272-9`, `14745-4`) with factor 18.0182; blood and capillary glucose codes are reported and left out;
- sorts readings, drops duplicate timestamps, and keeps the newest 16,384;
- keeps the supplied summary Observations, each fitted to its closed profile with the sender's value, `effectivePeriod` and `codec-derived` tag (ids are the Pack's, such as `gmi`; a mmol/L mean is converted to mg/dL); nothing is recomputed. The panel `107931-8` is kept only when all six members are, and then its `hasMember` points at them;
- leaves out, and reports, summaries the profiles cannot hold: standalone time-in-range bands, a time-in-ranges panel without all 5 bands, duplicates, and values outside the profile bounds;
- reports supplied summaries that disagree with the readings (values or period) as notices, and keeps them unchanged;
- if there are no readings, needs all 7 summaries and makes the summary-only form from them.

Other resources and fields are listed as unmapped. If the pasted Bundle declares the closed Bundle profile, projection is strict and refuses rather than drop anything (a summary that disagrees with the readings is not a drop and does not cause a refusal).

[`budget.ts`](budget.ts) trimming steps, in order. Steps that drop or round readings keep supplied summary Observations unchanged, since each describes its own `effectivePeriod`; nothing references a reading, so no reference is left dangling:

1. **Keep last 14 days** — keeps readings within 14 days of the newest.
2. **Keep last 7 days** — keeps readings within 7 days of the newest.
3. **TIR-exact quantization (>= 90 mg/dL)** — keeps values below 90 mg/dL exact and rounds higher values to steps of 3 (90–180), 4 (181–250) and 5 (251–600) mg/dL, so no reading changes time-in-range band (mean, GMI and CV from the rounded readings can shift slightly).
4. **Uniform 15-min cadence** — keeps the first and last reading and otherwise one reading per 15 minutes or more.
5. **ATTD 7-metric summary only** — removes all readings. If the card already holds all 7 supplied summaries they are kept; otherwise the step computes the 7 from the card's readings (replacing an incomplete supplied set), with the Pack's ids and profiles and the `codec-derived` tag the view piece expects.

## Files

- [`examples/`](examples/) — sample card contents (14-day Libre, 7-day second-precision, 14-day high-variability type 1, 3-day clinic snapshot, and the same snapshot with a SMART Health Link to the full trace).
- [`profiles/`](profiles/) — FSH profiles, generated StructureDefinitions, fixtures and their test.
- [`from-bundle.ts`](from-bundle.ts) — Compose projection.
- [`budget.ts`](budget.ts) — Compose trimming steps; the summary metrics come from `test-helpers.ts`.
- [`scripts/fetch-cgm.ts`](scripts/fetch-cgm.ts) — regenerates the Libre samples from the HL7 CGM IG example data.
