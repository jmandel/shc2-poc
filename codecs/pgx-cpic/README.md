# pgx-cpic: Pharmacogenomics (CPIC Panel)

For a pharmacogenomic test result: the patient's diplotype for each tested pharmacogene, the predicted phenotype (for example "Poor Metabolizer"), and the drug–gene therapeutic implications and dosing recommendations from CPIC guidelines.

## Profiles

Cards use the closed Bundle profile `https://lab.smarthealth.cards/StructureDefinition/shc2-pgx-cpic-bundle` (a `collection` Bundle). Its entries use the `shc2-pgx-cpic-*` profiles under the same base URL: `patient`, `organization`, `genomic-report`, `genotype`, `phenotype` and `therapeutic-implication`. The report and the three Observation profiles derive from the HL7 Genomics Reporting IG (`hl7.fhir.uv.genomics-reporting#3.0.0`: `genomic-report`, `genotype`, `finding`, `therapeutic-implication`). FSH sources, generated StructureDefinitions and validation fixtures are in [`profiles/`](profiles/).

## Pieces

The full list, including the shared pieces, is under [What's in this Pack](https://lab.smarthealth.cards/codecs/pgx-cpic/#contents). The Pack's own pieces:

- [`pgx-cpic-vocab-v1`](https://lab.smarthealth.cards/packs/inspector/#pgx-cpic/pgx-cpic-vocab-v1) — vocabulary: 139 CPIC diplotypes (`https://cpicpgx.org/diplotype`, e.g. `CYP2C19 *1/*17`), the HGNC ids of the pharmacogenes, 32 RxNorm drug ingredients, 17 LOINC codes and answers (report, genotype, phenotype, gene, medication, metabolizer statuses), the Genomics Reporting `therapeutic-implication` and `conclusion-string` codes, the `codec-provenance` code, observation interpretation codes, and the profile URLs.
- [`pgx-cpic-prior-v1`](https://lab.smarthealth.cards/packs/inspector/#pgx-cpic/pgx-cpic-prior-v1) — prior: usual `Bundle.type`, `Observation.status` and `DiagnosticReport.status`, the likely codes in each system, and warm-up text of the Pack's URLs and recurring phrases ("Recommendation: ", "CPIC Drug-Gene Implication: ", the guideline snapshot label).
- [`pgx-cpic-tables-v1`](https://lab.smarthealth.cards/packs/inspector/#pgx-cpic/pgx-cpic-tables-v1) — tables built from a CPIC guideline snapshot (2026-03): for each of the 139 diplotypes, the genotype id and gene-studied component; per gene, the phenotype id; per phenotype, its interpretation; per recommendation, the two notes (recommendation text and guideline URL) and the high / moderate / low interpretation; and whole-component rows for the 14 genes, 32 medications, 335 implication texts with their LOINC answer, and 66 recommendation texts, plus 256 common CodeableConcepts and the `codec-derived` tag coding.
- [`pgx-cpic-view-v1`](https://lab.smarthealth.cards/packs/inspector/#pgx-cpic/pgx-cpic-view-v1) — profile rules. For Bundles that declare the closed Bundle profile: `type: collection` and the Bundle `meta.profile`; Patient and Organization `id` and `meta.profile`; the report's `id: pgx-report`, code LOINC `51969-4` with text, `status`, `subject`, `performer`, category `GE` and `result` = every Observation; genotype `id`, code `84413-4`, categories, `performer`, `effectiveDateTime` (copied from the report) and gene component, looked up from the diplotype; phenotype `id`, code `53040-2`, `meta.tag` `codec-derived`, profile and `interpretation`, looked up from the gene and phenotype; implication `meta.tag`, profile, `note` and `interpretation`, looked up from the recommendation text. A second, open-world profile fills status, subject, categories and date for any other Bundle.

## FHIR mapping

Entries appear in this order, with references written as `resource:N`:

| Entry | Profile | `id` in samples | Content |
|---|---|---|---|
| Patient | `shc2-pgx-cpic-patient` | `0` | optional name and birthDate |
| Organization | `shc2-pgx-cpic-organization` | `1` | optional testing laboratory |
| DiagnosticReport | `shc2-pgx-cpic-genomic-report` | `pgx-report` | LOINC `51969-4`, text "CPIC Pharmacogenomics Diplotype Panel", category `GE`, test date, `result` listing every Observation, `conclusion` summary text |
| Observation (genotype) | `shc2-pgx-cpic-genotype` | `geno-<gene>` | LOINC `84413-4`; value coded in `https://cpicpgx.org/diplotype` (e.g. `CYP2C19 *1/*17`) with the diplotype as text; component gene studied `48018-6` with HGNC id |
| Observation (phenotype) | `shc2-pgx-cpic-phenotype` | `pheno-<gene>` | follows its genotype; LOINC `53040-2`; value a LOINC metabolizer / function answer; interpretation; `derivedFrom` the genotype |
| Observation (implication) | `shc2-pgx-cpic-therapeutic-implication` | `implication-N` | after all genes; code `therapeutic-implication`; interpretation `AA` or `A` with text high / moderate / low; notes with the recommendation and CPIC guideline URL; `derivedFrom` the genotype; components therapeutic implication (LOINC answer), medication assessed `51963-7` (RxNorm) and `conclusion-string` |

Every Observation has `status: final` and the categories `laboratory` and `GE` (v2-0074). Phenotype and implication Observations carry `meta.tag` `https://lab.smarthealth.cards/CodeSystem/codec-provenance#codec-derived` (the samples keep the code system's older display text, "Synthesized by deterministic WASM codec from CPIC guideline snapshot"); the first implication note ends with `[CPIC guideline snapshot 2026-03 (immutable codec table)]`. These entries are on the card: the shared codec does not create phenotypes or implications from the genotypes. The view only fills in their tag, profile, ids, interpretations and notes from the tables, so those parts need not be sent when they match. The report's `conclusion` is sent as written.

## Compose: fitting and trimming

When a FHIR Bundle is pasted into Compose, [`from-bundle.ts`](from-bundle.ts) claims it if it is about one patient and has at least one pharmacogene genotype Observation (CPIC or PharmVar diplotype coding, or a star-allele call on a known gene); HLA transplant typing reports without PGx genotypes and Bundles with an IPS Composition are not claimed. It then builds a Bundle with:

- the Patient's name and birthDate, one laboratory Organization (preferring the report's performer), and one DiagnosticReport whose date becomes the test date for every Observation, with its `conclusion` text as sent;
- one genotype per built-in gene (in a fixed gene order) plus up to 16 other genes, each with its diplotype (64 bytes max) and one gene-studied component;
- the phenotype and therapeutic-implication Observations tagged `codec-derived` whose single `derivedFrom` points at a carried genotype. Their values, interpretations, notes, components, `code.text` and tag display are carried as sent; nothing is computed or checked against the CPIC tables. Each phenotype follows its genotype; implications come after all genes, grouped in genotype order. The report's `result` lists every Observation in entry order.

A derived Observation that lacks a part its closed profile requires (for example the interpretation, the notes or one of the three implication components) is not carried and is listed as unmapped; parts the profile has no place for (a phenotype note, a third note, extra codings or components) are listed as unmapped while the entry is carried. Phenotypes and implications without the `codec-derived` tag (lab-authored) are listed as unmapped: the closed profiles require that tag, and adding it would misstate where they came from. DetectedIssue alerts, Tasks, specimens, genotype `derivedFrom` haplotype links and genotype notes are also listed as unmapped. If the pasted Bundle declares the closed Bundle profile, projection is strict: it refuses unless every entry is in the output.

This Pack has no `budget.ts`, so there are no trimming steps.

## Files

- [`examples/`](examples/) — sample card contents (all-normal 14-gene panel, cardiology / warfarin, oncology and transplant, high-risk multi-gene, one with an embedded SMART Health Link).
- [`profiles/`](profiles/) — FSH profiles, generated StructureDefinitions, fixtures and their test.
- [`from-bundle.ts`](from-bundle.ts) — Compose projection; tested by `from-bundle.test.ts` (helpers in `test-helpers.ts`).
