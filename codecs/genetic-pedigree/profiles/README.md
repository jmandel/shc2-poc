# `genetic-pedigree` Closed FHIR R4 Profiles

This directory contains the FHIR Shorthand (FSH) source, compiled FHIR R4 `StructureDefinition` / `CodeSystem` / `ValueSet` artifacts, positive/negative fixture corpus, and fast CI conformance tests for **`genetic-pedigree`**.

## Design Summary

- **FHIR Target:** Base FHIR R4 (`4.0.1`), `Bundle.type = "collection"`.
- **Closed Bundle Profile:** [`https://lab.smarthealth.cards/StructureDefinition/shc2-genetic-pedigree-bundle`](./fsh-generated/resources/StructureDefinition-shc2-genetic-pedigree-bundle.json)
- **Full FHIR Lockdown (`directFhirInput: true`):** `genetic-pedigree.wasm` accepts ONLY `{ "bundle": Shc2GeneticPedigreeBundle, "shlink"?: ShlInput }`, always emits `{ "bundle": <Bundle>[, "shlink": <ShLink>] }`, and satisfies `shc_encode(shc_decode(wire)) === wire` bit-for-bit.

## Conformance Guarantees

1. **Legal `Group.member.entity`:** `Shc2GeneticPedigreeGroup.member` has cardinality `1..1` referencing ONLY `Shc2GeneticPedigreePatient` (proband `Patient`). All pedigree adjacency graph edges (`pedigree-member-index`, `pedigree-mother-index`, `pedigree-father-index`, `pedigree-adopted`, `pedigree-twin-group`, `pedigree-monozygotic`, `pedigree-consanguineous-partner-index`) and metadata live cleanly on `Patient` and each `FamilyMemberHistory` via FSH-defined `Extension`s.
2. **FHIR R4 `fhs-1` (`age.empty() or born.empty()`):** `FamilyMemberHistory` never emits `bornString` and `ageAge` simultaneously. When both birth year and age exist on a living or unknown relative, `bornString` (`"YYYY"`) is paired with `extension[pedigree-age-years]` (`Shc2GeneticPedigreeAgeQuantity`, UCUM `a`/`yr`). When `bornString` is absent, standard `ageAge` (`Shc2GeneticPedigreeAge`) is used.
3. **FHIR R4 `age-1` (`value > 0`):** All UCUM `Age` and `pedigree-age-years` values are whole years in `1..=120`.
4. **No `entered-in-error`:** `Shc2GeneticPedigreeFmhStatusVS` restricts `FamilyMemberHistory.status` to `completed | partial | health-unknown`.
5. **Separated `Practitioner` & `Organization`:** Genetic counselor (`Practitioner.name[0].text`) and genetics clinic (`Organization.name`) are distinct optional Bundle entries.
6. **Closed Envelope:** `contained`, `text`, `implicitRules`, `language`, `meta.tag`, `modifierExtension`, primitive extensions (`_*`), unauthorized extensions, unsupported entry resource types, and dangling references are strictly rejected by both the closed FHIR profiles and `genetic-pedigree.wasm`.

## Artifacts

- [`sushi-config.yaml`](./sushi-config.yaml) — SUSHI configuration (`fhirVersion: 4.0.1`, `FSHOnly: true`)
- [`input/fsh/common.fsh`](./input/fsh/common.fsh) — `PedigreeVariantStatusCS`, closed ValueSets, closed datatype profiles, and DomainResource RuleSets
- [`input/fsh/extensions.fsh`](./input/fsh/extensions.fsh) — 20 pedigree `Extension` definitions (`https://lab.smarthealth.cards/StructureDefinition/pedigree-*`)
- [`input/fsh/resources.fsh`](./input/fsh/resources.fsh) — 7 closed resource profiles (`Patient`, `Practitioner`, `Organization`, `Group`, `Condition`, `Observation`, `FamilyMemberHistory`)
- [`input/fsh/bundle.fsh`](./input/fsh/bundle.fsh) — `Shc2GeneticPedigreeBundle` with closed entry slicing and FHIRPath invariants
- [`fsh-generated/resources/`](./fsh-generated/resources/) — 39 compiled JSON artifacts (`36` `StructureDefinition`, `1` `CodeSystem`, `2` `ValueSet`)
- [`fixtures/positive/`](./fixtures/positive/) — 2 positive fixtures (`resource:N` comprehensive + `urn:uuid:` minimal/edge-case)
- [`fixtures/negative/`](./fixtures/negative/) — 10 targeted negative mutations (verified rejected by both HL7 Validator and `genetic-pedigree.wasm`)

## Running Validation

```bash
# Fast CI suite (zero Java/SUSHI dependencies)
bun test codecs/genetic-pedigree/profiles/profiles.test.ts

# Full 5-stage SUSHI + HL7 Validator 7.x offline + online tx.fhir.org check
FHIR_VALIDATOR_JAR=/path/to/validator_cli.jar bun tools/check-profiles.ts genetic-pedigree --compile --tx online
```
