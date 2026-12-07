# `ecg-strip` Closed FHIR R4 Profiles

Strictly closed base-FHIR R4 (4.0.1) StructureDefinitions and `CodeSystem/codec-provenance` defining the exact FHIR R4 `collection` `Bundle` accepted by `ecg-strip.wasm` (`shc_encode`) and emitted by `ecg-strip.wasm` (`shc_decode`).

## Profiles

- `Shc2EcgStripBundle` (`https://lab.smarthealth.cards/StructureDefinition/shc2-ecg-strip-bundle`): closed `collection` `Bundle` with 1 `Patient`, `0..1` `Device`, `1..12` direct `Shc2EcgStripLeadObservation` entries, and `0` or `4` `Shc2EcgStripDerivedLeadObservation` entries (`III`, `aVR`, `aVL`, `aVF`).
- `Shc2EcgStripPatient`: optional `name` (`family` / `given`) and optional `birthDate`; anonymous anchor `{ resourceType: "Patient", id: "0" }` permitted.
- `Shc2EcgStripDevice`: required user-friendly `deviceName` and optional `version`.
- `Shc2EcgStripLeadObservation`: `status: "final"`, `category = observation-category#procedure`, ISO/IEEE 11073-10101 MDC or custom `CodeableConcept` `code`, `effectiveDateTime`, 1-D `valueSampledData` (`origin = 0 mV`, `period` for `50..1000` Hz, `factor` for `1..1000` µV/LSB, space-separated signed integer ADC samples), and optional `interpretation`, `note`, `device`.
- `Shc2EcgStripDerivedLeadObservation`: closed limb-lead `Observation` (`III`, `aVR`, `aVL`, `aVF`) carrying `meta.tag = codec-provenance#codec-derived` and `derivedFrom` referencing leads `I` and `II`.

## Validation

```bash
# Compile FSH sources with SUSHI (requires 0 errors, 0 warnings)
(cd codecs/ecg-strip/profiles && sushi .)

# Run fast CI checks (no Java/SUSHI required)
bun test codecs/ecg-strip/profiles/profiles.test.ts

# Run SUSHI + HL7 FHIR Validator conformance check (offline + online tx.fhir.org)
FHIR_VALIDATOR_JAR=/path/to/validator_cli.jar bun tools/check-profiles.ts ecg-strip --compile --tx online
```
