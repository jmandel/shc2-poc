# eye-exam: Eye Exam & Vision Prescription

For eye-care records: glasses and contact-lens prescriptions, and glaucoma follow-up with intraocular pressure, visual acuity, cup-to-disc ratio, visual fields, OCT nerve-fibre thickness and refraction over a series of visits, plus the diagnosis, drop regimen and target pressures.

## Profiles

Cards use the closed Bundle profile `https://lab.smarthealth.cards/StructureDefinition/shc2-eye-exam-bundle` (a `collection` Bundle). Its entries use the `shc2-eye-exam-*` profiles under the same base URL: `patient`, `practitioner`, `organization`, `body-structure`, `condition`, `medication-statement`, `target-iop-goal`, `vision-prescription`, and the Observation profiles `pachymetry-obs`, `iop-obs`, `va-obs`, `cup-disc-obs`, `vf-obs`, `rnfl-obs`, `refraction-obs` and `pd-obs`. BodyStructure, Condition and the exam Observations derive from HL7 Eyes on FHIR (`hl7.fhir.uv.eyecare#0.1.0`: `body-structure-eye`, `condition-base`, `observation-base`, `observation-iop`). FSH sources, generated StructureDefinitions and validation fixtures are in [`profiles/`](profiles/).

## Pieces

The full list, including the shared pieces, is under [What's in this Pack](https://lab.smarthealth.cards/codecs/eye-exam/#contents). The Pack's own pieces:

- [`eye-exam-vocab-v1`](https://lab.smarthealth.cards/packs/inspector/#eye-exam/eye-exam-vocab-v1) — vocabulary: the Pack's code system `https://lab.smarthealth.cards/CodeSystem/eye-exam` (`vf-mean-deviation`, `vf-pattern-std-dev`, `oct-rnfl-avg-thickness`, `other-tonometry`), the prescription products `lens` and `contact`, 11 LOINC and 25 SNOMED CT eye codes (eye laterality, tonometry methods, glaucoma diagnoses, refraction), the profile and extension URLs, and the UCUM units the cards use (`mm[Hg]`, `{LogMAR}`, `{ratio}`, `dB`, `um`, `[diop]`, `deg`, `mm`, and `d`/`wk`/`mo`/`a` for durations).
- [`eye-exam-prior-v1`](https://lab.smarthealth.cards/packs/inspector/#eye-exam/eye-exam-prior-v1) — prior: which elements are usually present or absent, usual status values (`final`, `active`) and lens `eye`, the likely LOINC and SNOMED codes, and warm-up text of the Pack's URLs and phrases (LogMAR labels, common Snellen fractions).
- [`eye-exam-tables-v1`](https://lab.smarthealth.cards/packs/inspector/#eye-exam/eye-exam-tables-v1) — lookup tables: 33 common CodeableConcepts (diagnoses, eye sides, tonometry methods, measurement codes, condition statuses, route), the 5 visual-acuity codes with their `text`, the OD/OS intraocular-pressure codes (LOINC plus SNOMED `41633001`), and a LogMAR → Snellen table used to rebuild the Snellen-equivalent component.
- [`eye-exam-view-v1`](https://lab.smarthealth.cards/packs/inspector/#eye-exam/eye-exam-view-v1) — profile rules. For Bundles that declare the closed Bundle profile: `type: collection` and the Bundle `meta.profile`; every resource's `id` and `meta.profile`; Observation `status: final`, `subject`, `performer`, category `exam`, and the usual unit for each measurement (`um`, `mm[Hg]`, `{LogMAR}`, `{ratio}`, `dB`, `mm`); on visual-acuity Observations, the `Snellen equivalent (derived)` component looked up from the LogMAR value; BodyStructure `patient` and location `Entire eye`; Condition `subject`, category `problem-list-item`, `active` and `confirmed`; MedicationStatement `status: active`, `subject` and ophthalmic route; Goal `subject` and `lifecycleStatus: active`; VisionPrescription `status: active`, `patient`, `prescriber` and `created` = `dateWritten`. A second, open-world profile fills a smaller set of these for any other Bundle.

## FHIR mapping

Entries appear in this order in the samples, with references written as `resource:N`:

| Entry | Profile | Content |
|---|---|---|
| Patient | `shc2-eye-exam-patient` | optional name, gender, birthDate |
| Practitioner | `shc2-eye-exam-practitioner` | 0..5; optional US NPI, name text, phone |
| Organization | `shc2-eye-exam-organization` | 0..1; clinic name and phone |
| BodyStructure | `shc2-eye-exam-body-structure` | OD and/or OS: SNOMED `244486005` Entire eye, qualifier `24028007` Right or `7771000` Left |
| Condition | `shc2-eye-exam-condition` | 0..1; e.g. `77075001` POAG, `50485007` normal-tension glaucoma, `833278008` glaucoma suspect (provisional), refuted `23986001` for "No glaucoma" |
| MedicationStatement | `shc2-eye-exam-medication-statement` | 0..1; drop regimen as text, ophthalmic route `54485002` |
| Goal | `shc2-eye-exam-target-iop-goal` | 0..2; target IOP, measure LOINC `79892-6` (OD) / `79893-4` (OS), `detailRange.high` in `mm[Hg]` |
| Observation | `shc2-eye-exam-pachymetry-obs` | 0..2; central corneal thickness, LOINC `79825-6` / `79826-4`, `um` |
| Observations per visit, OD then OS | see below | IOP, VA, cup-to-disc, visual field, RNFL, refraction |
| VisionPrescription | `shc2-eye-exam-vision-prescription` | 0..4; `lensSpecification` for `lens` or `contact`; optional expiry extension `shc2-eye-exam-rx-expiration`; each optionally followed by its pupillary-distance Observation (LOINC `8639-7`, `mm`) |

Per-visit Observations, each with `bodySite` SNOMED `1290032005` (right eye) or `1290031003` (left eye) plus a `bodySite` extension referencing the matching BodyStructure:

| Measurement | Code | Unit |
|---|---|---|
| Intraocular pressure | LOINC `79892-6` / `79893-4` + SNOMED `41633001`; optional tonometry `method` | `mm[Hg]` |
| Visual acuity uncorrected / best corrected | LOINC `79882-7` / `79883-5`, `79880-1` / `79881-9` | `{LogMAR}` |
| Visual acuity habitual corrected | SNOMED `397536007` | `{LogMAR}` |
| Cup-to-disc ratio | LOINC `71485-7` / `71484-0` | `{ratio}` |
| Visual field MD / PSD | `eye-exam#vf-mean-deviation`, `eye-exam#vf-pattern-std-dev` | `dB` |
| OCT RNFL average thickness | `eye-exam#oct-rnfl-avg-thickness` | `um` |
| Clinical refraction | SNOMED `251794006`; components sphere `251795007`, cylinder `251797004` (`[diop]`), axis `251799001` (`deg`) | |

Each visual-acuity Observation has a component `{"code": {"text": "Snellen equivalent (derived)"}, "valueString": "20/50"}`. The view fills it in from the LogMAR value using the LogMAR → Snellen table, so a matching component is not sent on the card. No resource is tagged `codec-provenance`.

## Compose: fitting and trimming

When a FHIR Bundle is pasted into Compose, [`from-bundle.ts`](from-bundle.ts) claims it if it is about one patient and holds eye-care content (VisionPrescriptions, eye Observations, IOP Goals, glaucoma Conditions, ophthalmic MedicationStatements); Bundles with an IPS Composition are not claimed. It builds the closed Bundle above:

- reads laterality from `bodySite` codings or the Eyes on FHIR BodyStructure extension and drops Observations without a clear OD/OS side, or whose LOINC side disagrees with the body site; adds the OD/OS BodyStructure entries;
- groups exam Observations into visits by `effectiveDateTime` (at most 64), one value per eye per measurement per visit; rounds values to their step (IOP 0.1 mmHg, LogMAR 0.01, cup-to-disc 0.1, field 0.1 dB, RNFL 1 um, lens powers 0.25 D) and reports each rounding; replaces a missing or wrong Snellen component with the derived one;
- keeps one Condition, one MedicationStatement (as text), OD/OS target-IOP Goals (upper bound only, whole mmHg), up to 4 VisionPrescriptions with up to 4 lens specifications each, and pairs pupillary-distance Observations with their prescription; a prescription without a resolvable prescriber gets `data-absent-reason: unknown`;
- uses one performer for all exam Observations and keeps one note per visit (160 bytes).

Everything else is listed as unmapped. If the pasted Bundle declares the closed Bundle profile, projection is strict and refuses rather than drop content.

[`budget.ts`](budget.ts) has three trimming steps, which Compose applies in this order, one at a time, until the card fits the chosen QR size (or which the user picks by hand):

1. `drop-visit-and-rx-notes` — remove notes on visit Observations and on lens specifications.
2. `keep-last-3-visits` — keep the 3 most recent visits; prescriptions and baseline values stay.
3. `keep-latest-visit-and-rx` — keep only the most recent visit and the most recent prescription (with its pupillary distance).

After dropping entries, Practitioners and BodyStructures that nothing references any more are removed too.

## Files

- [`examples/`](examples/) — sample card contents (minimal screening, glasses and contacts, glaucoma series, post-cataract recovery, one with an embedded SMART Health Link).
- [`profiles/`](profiles/) — FSH profiles, generated StructureDefinitions, fixtures and their test.
- [`from-bundle.ts`](from-bundle.ts) — Compose projection; tested by `from-bundle.test.ts` (helpers in `test-helpers.ts`).
- [`budget.ts`](budget.ts) — trimming steps.
