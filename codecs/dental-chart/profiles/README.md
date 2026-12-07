# `dental-chart` Closed FHIR R4 Profiles

Closed base-FHIR R4 (`4.0.1`) StructureDefinitions, CodeSystems, and ValueSets for the `dental-chart` SHC2 codec (`https://lab.smarthealth.cards/StructureDefinition/shc2-dental-chart-bundle`).

## Artifacts

- **`input/fsh/common.fsh`** — `CodeSystem/dental-chart`, `CodeSystem/codec-provenance`, closed datatype profiles (`Coding`, `CodeableConcept`, `SurfaceCC`, `ToothBodySite`, `Quantity`, `Annotation`), `ValueSet/shc2-dental-chart-tooth-body-site-vs` (all 32 SNOMED CT permanent tooth structure SCTIDs, all 32 HL7 THO `ex-tooth` FDI codes `11..48`, and all 32 HL7 THO `ADAUniversalToothDesignationSystem` codes `1..32`), and closed resource RuleSets.
- **`input/fsh/resources.fsh`** — Closed resource profiles for `Patient`, `Practitioner`, `codec-derived` Periodontal Summary `Observation`, Tooth Status `Observation`, Periodontal Examination `Observation` (`SNOMED#286546002`), Active Dental Caries `Observation` (`SNOMED#80967001`), and Restoration `Observation`.
- **`input/fsh/bundle.fsh`** — Closed `collection` `Bundle` profile (`shc2-dental-chart-bundle`) with closed `#profile` entry slicing and FHIRPath invariants (unique `fullUrl`, no `contained`, no extensions or `modifierExtension`, all internal references resolve, at least one `Observation`).
- **`fsh-generated/resources/`** — SUSHI-compiled FHIR R4 JSON definitions checked into the repository.
- **`fixtures/positive/`** & **`fixtures/negative/`** — Positive and negative conformance fixtures validated by both HL7 FHIR Validator and `dental-chart.wasm`.

## Commands

```bash
# Recompile FSH profiles with SUSHI
(cd codecs/dental-chart/profiles && sushi .)

# Run SUSHI + HL7 FHIR Validator conformance check (offline + online tx.fhir.org)
FHIR_VALIDATOR_JAR=/path/to/validator_cli.jar bun tools/check-profiles.ts dental-chart --compile --tx online

# Run fast CI conformance tests (no Java/SUSHI required)
bun test codecs/dental-chart/profiles/profiles.test.ts
```
