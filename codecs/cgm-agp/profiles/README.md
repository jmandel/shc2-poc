# SHC2 CGM/AGP Closed Profiles (`cgm-agp`)

Strictly closed derivative FHIR R4 profiles on top of **HL7 FHIR CGM IG 1.0.0** (`hl7.fhir.uv.cgm#1.0.0`) and FHIR R4 `Bundle`/`Patient` that define the exact FHIR collection surface supported losslessly by the `cgm-agp` codec.

Any FHIR R4 Collection `Bundle` conforming to `https://lab.smarthealth.cards/StructureDefinition/shc2-cgm-agp-bundle` is guaranteed to:
1. Conform to upstream HL7 CGM IG 1.0.0 (`cgm-device`, `cgm-sensor-reading-mass-per-volume`, `cgm-summary`, `cgm-summary-mean-glucose-mass-per-volume`, `cgm-summary-times-in-ranges`, `cgm-summary-gmi`, `cgm-summary-coefficient-of-variation`, `cgm-summary-days-of-wear`, and `cgm-summary-sensor-active-percentage`).
2. Encode directly through `cgm-agp.wasm` (`shc_encode` on `{ "bundle": Bundle, "shlink"?: ShlInput }`) and decode back via `shc_decode` with bit-for-bit idempotence (`shc_encode(shc_decode(wire)) === wire`), validating against both `Shc2CgmAgpBundle` and all upstream HL7 CGM IG 1.0.0 resource profiles.
3. Optionally project through `codecs/cgm-agp/from-bundle.ts` with zero `clinicalUnmapped[]` items under `{ strict: true }` (when normalizing arbitrary upstream HL7 CGM IG Bundles, recognizing present AGP summary Observations as `codec-derived` / re-synthesizable).

## Directory Layout

- `sushi-config.yaml` — SUSHI configuration (`FSHOnly: true`, pinned to `hl7.fhir.uv.cgm: 1.0.0`).
- `profiles.json` — Machine-readable manifest consumed by `tools/check-profiles.ts`.
- `input/fsh/`:
  - `common.fsh` — HL7 CGM IG 1.0.0 aliases, `CloseDomainResource` & `CloseDerivedDomainResource` RuleSets, and 6 closed datatype profiles (`Shc2CgmIdentifier`, `Shc2CgmCoding`, `Shc2CgmProvenanceTag`, `Shc2CgmCodeableConcept`, `Shc2CgmPeriod`, `Shc2CgmQuantity`).
  - `resources.fsh` — Closed `Shc2CgmAgpPatient` and `Shc2CgmAgpDevice` (derived from `cgm-device`).
  - `observations.fsh` — 8 closed Observation profiles derived directly from HL7 CGM IG 1.0.0 (`Shc2CgmAgpSensorReading`, `Shc2CgmAgpSummary`, `Shc2CgmAgpMeanGlucose`, `Shc2CgmAgpTimesInRanges`, `Shc2CgmAgpGmi`, `Shc2CgmAgpCv`, `Shc2CgmAgpDaysOfWear`, `Shc2CgmAgpSensorActivePercentage`).
  - `bundle.fsh` — Closed `Shc2CgmAgpBundle` (`type = #collection`, structurally disjoint closed entry slicing, and 4 Bundle-level FHIRPath invariants).
- `fsh-generated/resources/` — Compiled FHIR R4 `StructureDefinition` (17) JSON artifacts.
- `gen-fixtures.ts` & `fixtures/` — Positive (`fixtures/positive/`) and negative (`fixtures/negative/`) FHIR R4 Bundle test corpus.

## Key Closure Guarantees

- **No `contained` resources:** `contained 0..0` plus `shc2-cgm-bdl-no-contained`.
- **No hidden extensions or modifierExtensions:** `shc2-cgm-bdl-no-ext` blocks all extensions and modifierExtensions anywhere in the Bundle (including primitive `_` extensions).
- **Single-patient scope & internal referential integrity:** `entry[patient] 1..1`, `shc2-cgm-bdl-unique-fullurl`, and `shc2-cgm-bdl-refs-resolve` (accepting `resource:N`, `urn:uuid:...`, and `Type/id`).
- **Clinical safety invariants:** `status = #final` on all readings and summaries, `comparator 0..0`, exact integer `20..600` mg/dL (`unit = "mg/dl"`, UCUM `code = "mg/dL"`), and explicit seconds + UTC offset on every `effectiveDateTime`.
- **Offline-disjoint Observation slicing:** `Bundle.entry` is discriminated structurally by `(type, resource)` and `(value, resource.ofType(Observation).code)` across 8 distinct LOINC codes (`99504-3`, `107931-8`, `97507-8`, `106793-3`, `97506-0`, `104638-2`, `104636-6`, `104637-4`).

## Compilation & Verification

```bash
# Compile FSH sources with SUSHI (requires 0 errors, 0 warnings)
cd codecs/cgm-agp/profiles && sushi .

# Regenerate fixtures
bun codecs/cgm-agp/profiles/gen-fixtures.ts

# Fast CI conformance test (no Java/SUSHI required)
bun test codecs/cgm-agp/profiles/profiles.test.ts

# Full HL7 Validator >= 7.0 gate (offline + live tx.fhir.org)
FHIR_VALIDATOR_JAR=/path/to/validator_cli.jar bun tools/check-profiles.ts cgm-agp --compile --tx online
```
