# Eye exam and vision prescription

## Issuer checks

The [card shape](../../cards/eye-exam.json) expects an R4 `collection` Bundle with one named Patient, a resource in each entry and distinct full URLs where supplied. Include either a VisionPrescription or an Observation with both a body site and an effective time or period.

A prescription alone can satisfy the specialty requirement. The Observation route checks for site and timing without verifying that the site is an eye.

[Open and strict profiles](https://lab.smarthealth.cards/profiles/#eye-exam) share this core. Strict mode adds the closure rules in the shape. Open mode keeps extra information. A missing core fact blocks issuance in either mode. You can encode the Bundle separately as generic FHIR.

## Compression

[Compose](https://lab.smarthealth.cards/compose/?codec=eye-exam) selects [`eye-exam`](../../packs/eye-exam.json) for this card type. The Pack predicts repeated laterality structures, patient references and common fields on conditions and observations. A reader may need to display unfamiliar content in its generic FHIR inspector.

[Inspect the Pack](https://lab.smarthealth.cards/packs/inspector/#eye-exam) to see its predictions. When a prediction misses, the codec carries the actual value. Both modes use the same Pack.

## FHIR mapping in the examples

The [reference profiles](profiles/) document the sample conventions below. The issuer checks above determine which of these details are required.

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
