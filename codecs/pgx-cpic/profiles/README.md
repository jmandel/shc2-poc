# `pgx-cpic` Closed Derivative FHIR R4 Profiles

> Standing: Normative · Closed FHIR R4 profile IG (`hl7.fhir.uv.genomics-reporting#3.0.0`)

This directory contains the FHIR Shorthand (FSH) source, compiled FHIR R4 `StructureDefinition`/`CodeSystem`/`ValueSet` artifacts, positive/negative validation fixtures, and fast CI conformance tests for **`pgx-cpic`** closed FHIR R4 card contents (`{ bundle, shlink? }`).

## Profile Hierarchy

Every profile derives directly from **`hl7.fhir.uv.genomics-reporting#3.0.0`** or FHIR R4 (`4.0.1`) core and closes all unmodeled elements (`0..0`), `contained`, `implicitRules`, `language`, `text`, `extension`, `modifierExtension`, and primitive extensions (`_*`):

| Profile ID | Parent | Role & Bundle Cardinality |
|---|---|---|
| `shc2-pgx-cpic-bundle` | `Bundle` | Closed `collection` Bundle with closed `#profile` entry slicing + FHIRPath invariants |
| `shc2-pgx-cpic-patient` | `Patient` | Primary patient demographics (`1..1`; optional `name`, `birthDate`) |
| `shc2-pgx-cpic-organization` | `Organization` | Optional performing clinical genomics laboratory (`0..1`) |
| `shc2-pgx-cpic-genomic-report` | `genomic-report` (`3.0.0`) | Genomic report `DiagnosticReport` (`1..1`, `LOINC#51969-4`, `v2-0074#GE`) |
| `shc2-pgx-cpic-genotype` | `genotype` (`3.0.0`) | Primary pharmacogene diplotype `Observation` (`1..30`, `LOINC#84413-4`, `LOINC#48018-6` HGNC `http://www.genenames.org`) |
| `shc2-pgx-cpic-phenotype` | `finding` (`3.0.0`) | Optional `codec-derived` predicted phenotype `Observation` (`0..30`, `LOINC#53040-2`, `derivedFrom -> genotype`) |
| `shc2-pgx-cpic-therapeutic-implication` | `therapeutic-implication` (`3.0.0`) | Optional `codec-derived` CPIC drug-gene therapeutic implication `Observation` (`0..*`, `tbd-codes-cs#therapeutic-implication`, `LOINC#51963-7` RxNorm, `conclusion-string`) |

Supporting closed datatype profiles: `shc2-pgx-cpic-coding`, `shc2-pgx-cpic-codeable-concept`, `shc2-pgx-cpic-human-name`, `shc2-pgx-cpic-annotation`.
Local terminology definitions: `CodeSystem/codec-provenance`, `ValueSet/shc2-pgx-cpic-phenotype-vs`, `ValueSet/shc2-pgx-cpic-phenotype-interp-vs`, `ValueSet/shc2-pgx-cpic-severity-interp-vs`.

## Validation Commands

```bash
# Fast CI conformance test (no Java/SUSHI required)
bun test codecs/pgx-cpic/profiles/profiles.test.ts

# Regenerate positive/negative fixture corpus
bun codecs/pgx-cpic/profiles/gen-fixtures.ts

# SUSHI + HL7 FHIR Validator conformance check (compile + IG self-check + fixtures + online tx.fhir.org + WASM round-trip)
FHIR_VALIDATOR_JAR=/path/to/validator_cli.jar bun tools/check-profiles.ts pgx-cpic --compile --tx online
```
