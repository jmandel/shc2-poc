# dental-chart: Dental & Periodontal Exam

For a dental chart from one examination of the 32 permanent teeth: the status of each tooth, a six-site periodontal exam (probing depth, gingival margin, bleeding on probing) with mobility and furcation, active caries surfaces, existing restorations, and a periodontal summary.

## Profiles

Cards use the closed Bundle profile `https://lab.smarthealth.cards/StructureDefinition/shc2-dental-chart-bundle` (a `collection` Bundle). Its entries use the `shc2-dental-chart-*` profiles under the same base URL: `patient`, `practitioner`, `perio-summary`, `tooth-status`, `perio`, `caries` and `restoration`; each tooth's `bodySite` follows `shc2-dental-chart-tooth-body-site`. The profiles derive directly from base FHIR R4 (no upstream IG); tooth codes come from SNOMED CT and the HL7 terminology FDI (`ex-tooth`) and ADA Universal tooth code systems. FSH sources, generated StructureDefinitions and validation fixtures are in [`profiles/`](profiles/).

## Pieces

The full list, including the shared pieces, is under [What's in this Pack](https://lab.smarthealth.cards/codecs/dental-chart/#contents). The Pack's own pieces:

- [`dental-chart-vocab-v1`](https://lab.smarthealth.cards/packs/inspector/#dental-chart/dental-chart-vocab-v1) — vocabulary: the Pack's code system `https://lab.smarthealth.cards/CodeSystem/dental-chart` (52 codes: tooth statuses, site components such as `probing-MB` or `bop-DL`, surfaces, restoration kinds, summary metrics), the `codec-provenance` code, 34 SNOMED CT codes (32 permanent tooth structures plus pocket depth and caries), the 32 FDI and 32 ADA Universal tooth codes, UCUM `mm`, `%`, `{teeth}`, `{sites}`, and the observation category `exam`.
- [`dental-chart-prior-v1`](https://lab.smarthealth.cards/packs/inspector/#dental-chart/dental-chart-prior-v1) — prior: which elements are usually present or absent, usual `Bundle.type` and `Observation.status`, warm-up text of the Pack's URLs and phrases, and the walk order for the 32 × 6 periodontal sites around each arch so each site is predicted from its neighbour (bleeding on probing is also conditioned on whether that site's depth is 4 mm or more).
- [`dental-chart-table-v1`](https://lab.smarthealth.cards/packs/inspector/#dental-chart/dental-chart-table-v1) — lookup tables: the 32 permanent teeth with their SNOMED, FDI and ADA Universal codes and labels; the 5 tooth statuses; 7 restoration kinds; 8 tooth surfaces; 29 component codes; the 4 Observation codes; and the `exam` category. Table rules let a matching CodeableConcept (a tooth `bodySite`, a status, a restoration code) be sent as a row number.
- [`dental-chart-view-v1`](https://lab.smarthealth.cards/packs/inspector/#dental-chart/dental-chart-view-v1) — profile rules for Bundles that declare the closed Bundle profile: `type: collection` and the Bundle `meta.profile`; `meta.profile` on Patient and Practitioner; `status: final`, `subject`, `performer`, category `exam` and `meta.profile` on the perio-summary. Per-tooth Observations are held as one table keyed by ADA Universal tooth number 1–32: the card carries only each tooth's status (default `present`), the six-site depth / margin / bleeding values with mobility and furcation, a caries surface mask, and each restoration's kind and surface mask. The decoder rebuilds each Observation from a template (code, profile, category, triple-coded `bodySite`, value codings, `mm` quantities) and copies the shared `subject`, `performer` and `effectiveDateTime`.

## FHIR mapping

Entries appear in this order in the samples, with references written as `resource:N`:

| Entry | Profile | Content |
|---|---|---|
| Patient | `shc2-dental-chart-patient` | optional name and birthDate |
| Practitioner | `shc2-dental-chart-practitioner` | optional; examining clinician as `name.text`, referenced by every Observation `performer` |
| Observation `dental-chart#perio-summary` | `shc2-dental-chart-perio-summary` | 9 components: `teeth-present`, `teeth-missing`, `teeth-implants` (`{teeth}`), `sites-probed`, `sites-ge-4mm`, `sites-ge-6mm` (`{sites}`), `bop-percent` (`%`), `max-probing-depth` (`mm`), `active-caries-teeth` (`{teeth}`); optional note |
| Observation `dental-chart#tooth-status` | `shc2-dental-chart-tooth-status` | per charted tooth: `present`, `missing`, `implant`, `unerupted` or `root-tip` |
| Observation SNOMED `286546002` | `shc2-dental-chart-perio` | per tooth with perio data: `probing-<site>` and `margin-<site>` in `mm`, `bop-<site>` boolean, for sites MB, B, DB, ML, L, DL; `mobility` and `furcation` as integers |
| Observation SNOMED `80967001` | `shc2-dental-chart-caries` | per tooth with active caries: one `surface-<S>` coding per surface (M, O, D, B, L, I, F, R) |
| Observation `dental-chart#restoration-<kind>` | `shc2-dental-chart-restoration` | amalgam, composite, crown, veneer, pontic, root-canal or sealant; surfaces, or `full-tooth` when none are given |

Per-tooth entries come in ascending tooth order. Every Observation has `status: final`, category `exam`, `subject` = Patient and one `effectiveDateTime` shared by the whole chart. Each per-tooth `bodySite` carries three codings — SNOMED CT tooth structure, FDI (`11`–`48`) and ADA Universal (`1`–`32`) — and `text` such as `Tooth #3 (FDI 16)`.

The perio-summary in the samples carries `meta.tag` `https://lab.smarthealth.cards/CodeSystem/codec-provenance#codec-derived`. Compose computes those values and adds the tag (see below); the codec itself carries the summary as ordinary data and does not recompute it.

## Compose: fitting and trimming

When a FHIR Bundle is pasted into Compose, [`from-bundle.ts`](from-bundle.ts) claims it if it is about one patient and holds dental chart Observations (the codes above, or exam Observations on a resolvable permanent tooth), tooth-scoped caries Conditions or restorative ADA CDT Procedures; Bundles with an IPS Composition are not claimed. It then:

- keeps the Patient's first name and birthDate, and the Practitioner's name as text;
- maps each Observation's `bodySite` (SNOMED, FDI or ADA Universal; all supplied codings must agree) to a tooth 1–32 and builds canonical tooth-status, perio, caries and restoration Observations; perio values need all six sites, depth 0–15 mm, margin −10..10 mm, mobility and furcation 0–3; up to 6 restorations per tooth;
- projects active caries Conditions into caries Observations and completed CDT restorative Procedures (restorative, root canal, pontic, sealant) into restoration Observations;
- uses one exam date for the chart and reports findings dated otherwise;
- computes the 9 perio-summary components from the charted teeth, keeps the summary's first note (truncated to 128 UTF-8 bytes), and tags it `codec-derived`.

Other resource types, per-tooth notes, encounters and unknown components are listed as unmapped. If the pasted Bundle declares the closed Bundle profile, projection is strict: it refuses rather than drop anything, and it checks a supplied perio-summary against the charted teeth.

This Pack has no `budget.ts`, so there are no trimming steps.

## Files

- [`examples/`](examples/) — sample card contents (healthy adult, caries recall, restorations and implants, stage III periodontitis).
- [`profiles/`](profiles/) — FSH profiles, generated StructureDefinitions, fixtures and their test.
- [`from-bundle.ts`](from-bundle.ts) — Compose projection; tested by `from-bundle.test.ts` (helpers in `test-helpers.ts`).
