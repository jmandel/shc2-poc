# `cied-implant` Closed FHIR R4 Profiles

This directory contains the closed derivative FHIR R4 profiles (authored in FHIR Shorthand and compiled with SUSHI) defining the exact FHIR `Bundle` accepted by `shc_encode` and emitted by `shc_decode` in `cied-implant.wasm`.

## Upstream Dependencies

- **Base FHIR:** `hl7.fhir.r4.core#4.0.1`
- **Upstream IG:** `hl7.fhir.us.core#7.0.0`
  - `Shc2CiedImplantPatient` derives from `http://hl7.org/fhir/us/core/StructureDefinition/us-core-patient`
  - `Shc2CiedImplantGenerator` and `Shc2CiedImplantLead` derive from `http://hl7.org/fhir/us/core/StructureDefinition/us-core-implantable-device`
  - `Shc2CiedImplantOrganization` derives from `http://hl7.org/fhir/us/core/StructureDefinition/us-core-organization`
- **Terminology:** SNOMED CT (`http://hl7.org/fhir/ValueSet/device-kind`), ISO/IEEE 11073-10101 MDC IDC (`urn:iso:std:iso:11073:10101`), UCUM (`http://unitsofmeasure.org`), Observation Category (`http://terminology.hl7.org/CodeSystem/observation-category`), and `Shc2CiedImplantCS` (`https://lab.smarthealth.cards/CodeSystem/cied-implant`).

## Compiled Definitions (`fsh-generated/resources/`)

- **Bundle profile:** `shc2-cied-implant-bundle` (closed `#profile` entry slicing, unique `fullUrl`, no `contained`, no extensions/modifierExtensions, all internal references resolved)
- **Resource profiles (10):** `shc2-cied-implant-patient`, `shc2-cied-implant-generator`, `shc2-cied-implant-lead`, `shc2-cied-implant-organization`, `shc2-cied-implant-practitioner`, `shc2-cied-implant-mri-safety`, `shc2-cied-implant-settings`, `shc2-cied-implant-pacemaker-dependence`, `shc2-cied-implant-battery`, `shc2-cied-implant-lead-measurement`
- **Closed datatype profiles (5):** `shc2-cied-implant-coding`, `shc2-cied-implant-codeable-concept`, `shc2-cied-implant-quantity`, `shc2-cied-implant-identifier`, `shc2-cied-implant-annotation`
- **Terminology (2):** `CodeSystem-cied-implant`, `ValueSet-shc2-cied-implant-lead-device-status`

## Validation Commands

```bash
# Fast CI check (no Java or SUSHI required)
bun test codecs/cied-implant/profiles/profiles.test.ts

# Recompile FSH with SUSHI (requires 0 errors, 0 warnings)
cd codecs/cied-implant/profiles && sushi .

# SUSHI + HL7 FHIR Validator conformance check (offline + online terminology against tx.fhir.org & hl7.fhir.us.core#7.0.0)
FHIR_VALIDATOR_JAR=/path/to/validator_cli.jar bun tools/check-profiles.ts cied-implant --compile --tx online
```
