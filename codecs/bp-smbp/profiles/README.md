# SHC2 BP-SMBP Closed Profiles (`bp-smbp`)

Strictly closed derivative FHIR R4 profiles on top of **HL7 CardX Hypertension Management IG STU1** (`hl7.fhir.uv.cardx-htn-mng#1.0.0`) and FHIR R4 Vital Signs (`bp`, `heartrate`) that define the exact FHIR collection Bundle surface supported losslessly by the `bp-smbp` codec.

Any FHIR R4 `collection` `Bundle` conforming to `https://lab.smarthealth.cards/StructureDefinition/shc2-bp-smbp-bundle` is guaranteed to:
1. Conform to upstream HL7 CardX HTN 1.0.0 (`average-smbp`, `self-measured-bp`, `smbp-associated-heart-rate`) and FHIR R4 core (`Bundle`, `Patient`, `Device`, `Goal`, `bp`, `heartrate`).
2. Encode directly through `bp-smbp.wasm` (`shc_encode` on `{ "bundle": Bundle, "shlink"?: ShlInput }`) and decode back via `shc_decode` with bit-for-bit idempotence (`shc_encode(shc_decode(wire)) === wire`), validating against both `Shc2BpSmbpBundle` (offline `-tx n/a`) and FHIR R4 + CardX HTN 1.0.0 (online `tx.fhir.org`).
3. Optionally project through `codecs/bp-smbp/from-bundle.ts` with zero `clinicalUnmapped[]` items under `{ strict: true }` (when normalizing arbitrary upstream CardX HTN Bundles).

## Directory Layout

- `sushi-config.yaml` — SUSHI configuration (`FSHOnly: true`, pinned to `hl7.fhir.uv.cardx-htn-mng: 1.0.0`).
- `profiles.json` — Machine-readable manifest consumed by `tools/check-profiles.ts`.
- `input/fsh/`:
  - `common.fsh` — CardX HTN 1.0.0 aliases, `Shc2BpSmbpCS` (`bp-smbp`), `Shc2CodecProvenanceCS` (`codec-provenance`), `CloseDomainResource` / `CloseDerivedDomainResource` RuleSets, 6 closed datatype profiles (`Shc2BpSmbpCoding`, `Shc2BpSmbpCodeableConcept`, `Shc2BpSmbpQuantity`, `Shc2BpSmbpPeriod`, `Shc2BpSmbpIdentifier`, `Shc2BpSmbpAnnotation`), and 2 closed ValueSets (`Shc2BpSmbpCategoryValueVS`, `Shc2BpSmbpInterpretationVS`).
  - `resources.fsh` — 7 closed resource profiles (`Shc2BpSmbpPatient`, `Shc2BpSmbpDevice`, `Shc2BpSmbpGoal`, `Shc2BpSmbpReading`, `Shc2BpSmbpAverage`, `Shc2BpSmbpCategory`, `Shc2BpSmbpHeartRate`).
  - `bundle.fsh` — Closed `Shc2BpSmbpBundle` (`type = #collection`, closed entry slicing across the 7 resource slices, and 4 Bundle-level FHIRPath invariants).
- `fsh-generated/resources/` — Compiled FHIR R4 `StructureDefinition` (14), `CodeSystem` (2), and `ValueSet` (2) JSON artifacts.
- `gen-fixtures.ts` & `fixtures/` — Positive (`fixtures/positive/`) and negative (`fixtures/negative/`) FHIR R4 Bundle test corpus.
- `profiles.test.ts` — Fast CI conformance test suite (no Java/SUSHI required).

## Key Closure Guarantees

- **No `contained` resources:** `contained 0..0` on every profile + `shc2-bp-bdl-no-contained`.
- **No hidden extensions or modifierExtensions:** `shc2-bp-bdl-no-ext` blocks all `modifierExtension` elements and all extensions (including primitive extensions) except HL7 CardX's mandatory `NumberOfMeasurementsExt` on `average-smbp` Observations.
- **Single-patient scope & internal referential integrity:** `entry[patient] 1..1`, `shc2-bp-bdl-unique-fullurl`, and `shc2-bp-bdl-refs-resolve` (accepting `resource:N`, `urn:uuid:...`, and `Type/id` addressing interchangeably).
- **Clinical safety:** `Observation.status = #final` and `Goal.lifecycleStatus = #active` (forbidding `entered-in-error`, `cancelled`, `preliminary`, etc.), `comparator 0..0` on BP and HR readings, `comparator = #<` on `Goal` targets, explicit UCUM `mm[Hg]` / `/min` units, and physiological bounds (`50..300` systolic, `30..200` diastolic, `diastolic < systolic`, `30..250` bpm HR).
- **Offline-disjoint Observation slicing:** All 4 Observation slices (`averageBp`, `categoryBp`, `bpReading`, `heartRate`) carry structural FHIRPath code invariants so they remain mutually exclusive under offline `-tx n/a` validation.

## Compilation & Verification

```bash
# Compile FSH sources with SUSHI (requires 0 errors, 0 warnings)
cd codecs/bp-smbp/profiles && sushi .

# Regenerate fixtures
bun codecs/bp-smbp/profiles/gen-fixtures.ts

# Fast CI test suite (no Java required)
bun test codecs/bp-smbp/profiles/profiles.test.ts

# Full HL7 Validator >= 7.0 gate (offline + live tx.fhir.org)
FHIR_VALIDATOR_JAR=/path/to/validator_cli.jar bun tools/check-profiles.ts bp-smbp --compile --tx online
```
