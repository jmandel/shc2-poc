# `growth-chart` Closed FHIR R4 Profiles

> Standing: Normative · Closed FHIR R4 profile IG for `growth-chart`

This directory defines the closed FHIR R4 Implementation Guide (FSH source + compiled StructureDefinitions, CodeSystems, ValueSets, and conformance fixtures) for `growth-chart.wasm`.

## Profile Hierarchy

All resource profiles derive from FHIR R4 core (`hl7.fhir.r4.core#4.0.1`), including the built-in FHIR R4 Vital Signs profiles (`bodyheight`, `bodyweight`, `bmi`, `headcircum`):

| Canonical Profile URL | Parent | Cardinality in `Shc2GrowthChartBundle` |
|---|---|---|
| `https://lab.smarthealth.cards/StructureDefinition/shc2-growth-chart-bundle` | `Bundle` | Root (`type = "collection"`) |
| `https://lab.smarthealth.cards/StructureDefinition/shc2-growth-chart-patient` | `Patient` | `1..1` |
| `https://lab.smarthealth.cards/StructureDefinition/shc2-growth-chart-practitioner` | `Practitioner` | `0..1` |
| `https://lab.smarthealth.cards/StructureDefinition/shc2-growth-chart-organization` | `Organization` | `0..1` |
| `https://lab.smarthealth.cards/StructureDefinition/shc2-growth-chart-gestational-age` | `Observation` | `0..1` |
| `https://lab.smarthealth.cards/StructureDefinition/shc2-growth-chart-mid-parental-height` | `Observation` | `0..1` |
| `https://lab.smarthealth.cards/StructureDefinition/shc2-growth-chart-height` | `bodyheight` | `0..128` |
| `https://lab.smarthealth.cards/StructureDefinition/shc2-growth-chart-weight` | `bodyweight` | `0..128` |
| `https://lab.smarthealth.cards/StructureDefinition/shc2-growth-chart-bmi` | `bmi` | `0..128` (`codec-derived`) |
| `https://lab.smarthealth.cards/StructureDefinition/shc2-growth-chart-head-circumference` | `headcircum` | `0..128` |
| `https://lab.smarthealth.cards/StructureDefinition/shc2-growth-chart-bone-age` | `Observation` | `0..128` |

Supporting closed datatype profiles: `shc2-growth-chart-coding`, `shc2-growth-chart-codeable-concept`, `shc2-growth-chart-quantity`, `shc2-growth-chart-annotation`.
Local CodeSystems & ValueSets: `CodeSystem/growth-chart` (`mid-parental-height`), `CodeSystem/codec-provenance` (`codec-derived`), `ValueSet/shc2-growth-chart-ga-unit` (`wk`, `d`).

## Validation

```bash
# Fast CI conformance suite (no Java/SUSHI required)
bun test codecs/growth-chart/profiles/profiles.test.ts

# Full 5-stage SUSHI + HL7 FHIR Validator >= 7.0 verification (offline or online tx.fhir.org)
FHIR_VALIDATOR_JAR=/path/to/validator_cli.jar bun tools/check-profiles.ts growth-chart --compile --tx online
```
