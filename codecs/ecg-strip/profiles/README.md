# `ecg-strip` Closed FHIR R4 Profiles

Strictly closed base-FHIR R4 (4.0.1) StructureDefinitions and `CodeSystem/codec-provenance` defining the exact FHIR R4 `collection` `Bundle` accepted by `ecg-strip.wasm` (`shc_encode`) and emitted by `ecg-strip.wasm` (`shc_decode`).

## Profiles

- `Shc2EcgStripBundle` (`https://lab.smarthealth.cards/StructureDefinition/shc2-ecg-strip-bundle`): closed `collection` `Bundle` with 1 `Patient`, `0..1` `Device`, `1..12` direct `Shc2EcgStripLeadObservation` entries, and `0` or `4` `Shc2EcgStripDerivedLeadObservation` entries (`III`, `aVR`, `aVL`, `aVF`).
- `Shc2EcgStripPatient`: optional `name` (`family` / `given`) and optional `birthDate`; anonymous anchor `{ resourceType: "Patient", id: "0" }` permitted.
- `Shc2EcgStripDevice`: required user-friendly `deviceName` and optional `version`.
- `Shc2EcgStripLeadObservation`: `status: "final"`, `category = observation-category#procedure`, ISO/IEEE 11073-10101 MDC or custom `CodeableConcept` `code`, `effectiveDateTime`, 1-D `valueSampledData` (`origin = 0 mV`, `period` for `50..1000` Hz, `factor` for `1..1000` µV/LSB, space-separated signed integer ADC samples), and optional `interpretation`, `note`, `device`.
- `Shc2EcgStripDerivedLeadObservation`: closed limb-lead `Observation` (`III`, `aVR`, `aVL`, `aVF`) carrying `meta.tag = codec-provenance#codec-derived` and `derivedFrom` referencing leads `I` and `II`.

## Base FHIR R4 Choice vs. `hl7.fhir.uv.phd#2.0.1` (`PhdRtsaObservation`)

`hl7.fhir.uv.phd#2.0.1` installs cleanly in SUSHI, but `Shc2EcgStripLeadObservation` intentionally remains derived from base FHIR R4 `Observation` rather than `PhdRtsaObservation` (which inherits `PhdBaseObservation`) because `PhdBaseObservation` imposes mandatory Personal Health Device gateway constraints that conflict with general clinical/wearable ECG rhythm strips:

- Mandatory `Observation.extension:GatewayDevice` (`1..1`, `Reference(PhgDevice)`) — clinical 12-lead/wearable ECG cards have no Bluetooth PHG gateway resource.
- Mandatory `Observation.device` (`1..1`, `Reference(PhdDevice)`) — `ecg-strip` supports anonymous/device-less rhythm strips (`device 0..1`).
- Mandatory `Observation.category:PHD-Observation` (`1..1`, `PhdObservationCategories#phd`) — clinical ECG strips use standard `observation-category#procedure`.
- Mandatory `Observation.interpretation.coding:MsmtStatusInterpretation` (`1..1`, `http://hl7.org/fhir/uv/pocd/CodeSystem/measurement-status`) — incompatible with rhythm interpretations (AFib, STEMI, LBBB, NSR).
- Invariant `mdc-1` requiring an ISO 11073-10101 MDC coding on `Observation.code`, which would reject custom or LOINC lead codes.

Upstream PHD RTSA ECG `Observation` resources are still accepted by `from-bundle.ts` (including non-zero `origin`, `factor > 1`, NBSP normalization, and honest reporting of `observation-gatewayDevice` and `lowerLimit`/`upperLimit` in `clinicalUnmapped[]`).

## Validation

```bash
# Compile FSH sources with SUSHI (requires 0 errors, 0 warnings)
(cd codecs/ecg-strip/profiles && sushi .)

# Run fast CI checks (no Java/SUSHI required)
bun test codecs/ecg-strip/profiles/profiles.test.ts

# Run SUSHI + HL7 FHIR Validator conformance check (offline + online tx.fhir.org)
FHIR_VALIDATOR_JAR=/path/to/validator_cli.jar bun tools/check-profiles.ts ecg-strip --compile --tx online
```
