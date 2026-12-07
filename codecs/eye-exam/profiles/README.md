# `eye-exam` Closed FHIR R4 Profiles

Closed FHIR R4 (`4.0.1`) StructureDefinitions, Extension, CodeSystem, and ValueSets derived from HL7 Eyes on FHIR (`hl7.fhir.uv.eyecare#0.1.0`) for the `eye-exam` SHC2 codec (`https://lab.smarthealth.cards/StructureDefinition/shc2-eye-exam-bundle`).

## Artifacts

- **`input/fsh/common.fsh`** — `CodeSystem/eye-exam` (`vf-mean-deviation`, `vf-pattern-std-dev`, `oct-rnfl-avg-thickness`, `other-tonometry`), `Extension/shc2-eye-exam-rx-expiration` (`valueDate` on `VisionPrescription`), closed datatype profiles (`Coding`, `CodeableConcept`, `Quantity`, `Annotation`), closed ValueSets (including `unconfirmed` glaucoma verification status, habitual VA `SNOMED#397536007`, and refraction components; excluding `entered-in-error`), and `CloseDomainResource` / `CloseEyeBodySite` RuleSets.
- **`input/fsh/resources.fsh`** — Closed resource profiles for `Patient`, `Practitioner`, `Organization`, `BodyStructure` (parent `hl7.fhir.uv.eyecare` `body-structure-eye`), `Condition` (parent `condition-base`), `MedicationStatement`, Target IOP `Goal`, `VisionPrescription` (with `1..1` `prescriber` accepting either `Practitioner` reference or `data-absent-reason: unknown`), and the 8 ophthalmic `Observation` profiles (Pachymetry, IOP parented on `observation-iop`, Visual Acuity, Cup-to-Disc Ratio, Visual Field MD/PSD, OCT RNFL, Clinical Refraction `SNOMED#251794006`, and Pupillary Distance, all other observations parented on `observation-base`).
- **`input/fsh/bundle.fsh`** — Closed `collection` `Bundle` profile (`shc2-eye-exam-bundle`) with closed `#profile` entry slicing (including `bodyStructure` and `refractionObs` slices) and FHIRPath invariants (unique `fullUrl`, no `contained`, no unauthorized extensions or `modifierExtension`, all internal references resolve, at least one visit `Observation` or `VisionPrescription`).
- **`fsh-generated/resources/`** — SUSHI-compiled FHIR R4 JSON definitions checked into the repository.
- **`fixtures/positive/`** & **`fixtures/negative/`** — Positive and negative conformance fixtures validated by both HL7 FHIR Validator and `eye-exam.wasm`.

## Commands

```bash
# Recompile FSH profiles with SUSHI
(cd codecs/eye-exam/profiles && sushi .)

# Run SUSHI + HL7 FHIR Validator conformance check (offline + online tx.fhir.org)
FHIR_VALIDATOR_JAR=/path/to/validator_cli.jar bun tools/check-profiles.ts eye-exam --compile --tx online

# Run fast CI conformance tests (no Java/SUSHI required)
bun test codecs/eye-exam/profiles/profiles.test.ts
```
