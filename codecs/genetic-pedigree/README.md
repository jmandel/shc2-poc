# genetic-pedigree: Family History & Genetic Pedigree

For a family pedigree drawn up in genetic counselling: the proband with their conditions and genetic variants, and up to 47 relatives with relationship, sex, birth year, vital status, age, conditions and familial variant results, linked into a family tree.

## Profiles

Cards use the closed Bundle profile `https://lab.smarthealth.cards/StructureDefinition/shc2-genetic-pedigree-bundle` (a `collection` Bundle). Its entries use the `shc2-genetic-pedigree-*` profiles under the same base URL: `patient`, `practitioner`, `organization`, `group`, `condition`, `variant` and `family-member-history`. The variant profile derives from the HL7 Genomics Reporting IG (`hl7.fhir.uv.genomics-reporting#3.0.0`, `Variant`); the others from base FHIR R4. Tree links, ages and familial variants are carried in extensions under `https://lab.smarthealth.cards/StructureDefinition/pedigree-*`. FSH sources, generated StructureDefinitions and validation fixtures are in [`profiles/`](profiles/).

## Pieces

The full list, including the shared pieces, is under [What's in this Pack](https://lab.smarthealth.cards/codecs/genetic-pedigree/#contents). The Pack's own pieces:

- [`genetic-pedigree-vocab-v1`](https://lab.smarthealth.cards/packs/inspector/#genetic-pedigree/genetic-pedigree-vocab-v1) — vocabulary: 31 HGNC genes (`http://www.genenames.org/geneId`, e.g. BRCA1, MLH1, MYBPC3), 29 HL7 v3 RoleCode family relationships, 27 SNOMED CT hereditary and chronic conditions, 16 LOINC genetics codes and answers, the variant statuses `carrier`, `negative-tested` and `obligate-carrier` (`https://lab.smarthealth.cards/CodeSystem/pedigree-variant-status`), and the profile and extension URLs.
- [`genetic-pedigree-prior-v1`](https://lab.smarthealth.cards/packs/inspector/#genetic-pedigree/genetic-pedigree-prior-v1) — prior: which elements are usually present or absent, usual values of `FamilyMemberHistory.status`, `Patient.gender`, `List.mode` and other status fields, the likely codes in each system, and warm-up text of the Pack's URLs and phrases ("Genetic finding: ", "Maternal ", "pathogenic").
- [`genetic-pedigree-tables-v1`](https://lab.smarthealth.cards/packs/inspector/#genetic-pedigree/genetic-pedigree-tables-v1) — lookup tables: 66 common CodeableConcepts (conditions, relationships, sex, condition statuses, observation categories, LOINC genetics codes), the 31 genes as `{text, HGNC coding}`, and for each relationship code a default sex (e.g. `MTH` → female) and a default display name (e.g. `PGRMTH` → "Paternal Grandmother").
- [`genetic-pedigree-view-v1`](https://lab.smarthealth.cards/packs/inspector/#genetic-pedigree/genetic-pedigree-view-v1) — profile rules. For Bundles that declare the closed Bundle profile: `type: collection` and the Bundle `meta.profile`; every resource's `meta.profile`; ids `counselor`, `clinic` and `pedigree`; the Group's `name: "Family Pedigree"`, `type: person`, `actual: true`, `member` = the proband and `managingEntity` = the Organization; Condition `subject`, `active`, `confirmed` and `onsetAge` units (`a`); variant Observation `status: final`, `subject`, `performer`, the laboratory and `GE` categories and value LOINC `LA9633-4` Present; FamilyMemberHistory `status: completed`, `patient`, `deceasedBoolean: false`, and `sex` and `name` looked up from the relationship code; List `mode: snapshot`, `status: current`. A second, open-world profile fills a smaller set of these for any other Bundle.

## FHIR mapping

Entries appear in this order, with references written as `resource:N`:

| Entry | Profile | `id` in samples | Content |
|---|---|---|---|
| Patient | `shc2-genetic-pedigree-patient` | `0` | proband: name, gender, birth year, vital status; tree extensions |
| Practitioner | `shc2-genetic-pedigree-practitioner` | `counselor` | optional genetic counsellor, `name.text` |
| Organization | `shc2-genetic-pedigree-organization` | `clinic` | optional genetics clinic |
| Group | `shc2-genetic-pedigree-group` | `pedigree` | `member` references only the proband; extensions `pedigree-recorded-date`, `pedigree-proband`, `pedigree-counselor`, `pedigree-indication`, `pedigree-ancestry-notes` |
| Condition | `shc2-genetic-pedigree-condition` | `proband-cond-N` | proband conditions (up to 8), SNOMED CT code, optional `onsetAge` |
| Observation | `shc2-genetic-pedigree-variant` | `proband-var-N` | proband variants (up to 4): LOINC `69548-6`; components gene `48018-6` (HGNC), clinical significance `53037-8` (LOINC answer or `pedigree-variant-status` code), optional discrete variant `81252-9` |
| FamilyMemberHistory | `shc2-genetic-pedigree-family-member-history` | `member-N` | one per relative: v3 RoleCode `relationship`, `sex`, `bornString` year, `deceased[x]` or age, conditions with optional `onsetAge` and `contributedToDeath` |

The family tree is held in extensions on the Patient and each FamilyMemberHistory: `pedigree-member-index` (proband is 0), `pedigree-mother-index`, `pedigree-father-index`, `pedigree-twin-group`, `pedigree-monozygotic`, `pedigree-adopted`, `pedigree-consanguineous-partner-index`, plus `pedigree-member-id`, `pedigree-display-label`, `pedigree-age-years` and `pedigree-deceased-year`. A relative's variant results are `pedigree-genetic-variant` extensions (sub-extensions `gene`, `hgnc`, `variant`, `status`), each with a matching note such as `Genetic finding: BRCA1 (HGNC:1100) c.5266dupC - pathogenic`. Ages use UCUM `a` with unit `yr`.

No entry is derived or tagged `codec-provenance`; there are no risk scores or summaries. The variant notes are sent as written.

## Compose: fitting and trimming

When a FHIR Bundle is pasted into Compose, [`from-bundle.ts`](from-bundle.ts) claims it if it is about one patient and holds a pedigree Group, FamilyMemberHistory resources (top level or contained in a List), genetic variant Observations or proband Conditions; Bundles with an IPS Composition are not claimed. It then:

- keeps the proband's name, gender, birth year and vital status (full dates are cut to the year and reported); if there is no Patient it adds an unknown proband;
- keeps up to 47 relatives, numbering them 1..N; reads parents from the Pack's index extensions or from the FHIR `family-member-history-genetics-parent` extension; drops invalid or cyclic parent links, duplicate member ids and other inconsistencies, each reported;
- keeps up to 8 conditions per person and up to 4 variants for the proband and each relative; reads Genomics Reporting variant Observations and linked diagnostic-implication Observations;
- keeps one pedigree recorded date only when the source has one, and then requires matching dates on the other entries;
- truncates long free text (indication and ancestry notes 240 bytes, names 64–128 bytes, variant descriptions 64 bytes).

Everything else (identifiers, telecom, addresses, sibling extensions, unsupported resource types) is listed as unmapped. If the pasted Bundle declares the closed Bundle profile, projection is strict and refuses rather than drop content.

[`budget.ts`](budget.ts) has two trimming steps, which Compose applies in this order, one at a time, until the card fits the chosen QR size (or which the user picks by hand):

1. `drop-member-notes` — remove the `pedigree-ancestry-notes` extension from the Group.
2. `drop-unaffected-leaf-relatives` — remove relatives who have no conditions, no variants and no children in the tree, then renumber the member, parent, twin and partner indexes and update `Group.quantity`. Removing unaffected relatives can change carrier-risk model results that count them.

## Files

- [`examples/`](examples/) — sample card contents (BRCA1 three-generation, HCM family, Lynch syndrome four-generation, minimal trio).
- [`profiles/`](profiles/) — FSH profiles and extensions, generated StructureDefinitions, fixtures and their test.
- [`from-bundle.ts`](from-bundle.ts) — Compose projection; tested by `from-bundle.test.ts` (helpers in `test-helpers.ts`).
- [`budget.ts`](budget.ts) — trimming steps.
