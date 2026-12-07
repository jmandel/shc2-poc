# SHC2 Oncology mCODE Closed Profiles (`oncology-mcode`)

Strictly closed derivative FHIR R4 profiles on top of **HL7 US mCODE STU4** (`hl7.fhir.us.mcode#4.0.0`), **HL7 US Core 6.1.0** (`hl7.fhir.us.core#6.1.0`), and **HL7 Genomics Reporting 2.0.0** (`hl7.fhir.uv.genomics-reporting#2.0.0`) that define the exact FHIR `collection` `Bundle` surface supported losslessly by `oncology-mcode.wasm`.

Any FHIR R4 `collection` `Bundle` conforming to `https://lab.smarthealth.cards/StructureDefinition/shc2-oncology-mcode-bundle` is guaranteed to:
1. Conform to upstream HL7 US mCODE 4.0.0 (`mcode-cancer-patient`, `mcode-primary-cancer-condition`, `mcode-secondary-cancer-condition`, `mcode-tnm-stage-group`, `mcode-tnm-primary-tumor-category`, `mcode-tnm-regional-nodes-category`, `mcode-tnm-distant-metastases-category`, `mcode-ecog-performance-status`, `mcode-karnofsky-performance-status`, `mcode-tumor-marker-test`, `mcode-genomic-variant`, `mcode-radiotherapy-volume`, `mcode-radiotherapy-course-summary`, `mcode-cancer-related-surgical-procedure`) and FHIR R4 core (`Bundle`, `Practitioner`, `Organization`, `MedicationStatement`, `Flag`).
2. Encode directly through `oncology-mcode.wasm` (`shc_encode` on `{ "bundle": Bundle, "shlink"?: ShlInput }`) and decode back via `shc_decode` with bit-for-bit idempotence (`shc_encode(shc_decode(wire)) === wire`).
3. Validate against both `Shc2OncologyMcodeBundle` (offline `-tx n/a`) and FHIR R4 + `hl7.fhir.us.mcode#4.0.0` (online `tx.fhir.org`).

## Directory Layout

- `sushi-config.yaml` — SUSHI configuration (`FSHOnly: true`, pinned to `hl7.fhir.us.mcode: 4.0.0`, `hl7.fhir.us.core: 6.1.0`, `hl7.fhir.uv.genomics-reporting: 2.0.0`).
- `profiles.json` — Machine-readable manifest consumed by `tools/check-profiles.ts` (direct closed FHIR R4 card-contents input).
- `input/fsh/`:
  - `common.fsh` — mCODE 4.0.0 / US Core / Genomics Reporting aliases, `Shc2CodecProvenanceCS` (`codec-provenance`), closed `DomainResource` RuleSets, 7 closed datatype profiles (`Coding`, `CodeableConcept`, `Quantity`, `Period`, `Identifier`, `Annotation`, `ContactPoint`), and 2 closed ValueSets (`Shc2OncologyMcodeTherapyStatusVS`, `Shc2OncologyMcodeRadiotherapyStatusVS`).
  - `resources.fsh` — 18 closed resource profiles covering Patient, Practitioner, Organization, Primary/Secondary Cancer Conditions, TNM Stage Group + Primary Tumor / Regional Nodes / Distant Metastases `hasMember[]` Observations, ECOG & Karnofsky Performance Status, Tumor Marker Test, Genomic Variant, Cancer-Related MedicationStatement, Emergency Immunotherapy Flag (`codec-derived`), Radiotherapy Volume `BodyStructure`, Radiotherapy Course Summary `Procedure`, and Surgical `Procedure`.
  - `bundle.fsh` — Closed `Shc2OncologyMcodeBundle` (`type = #collection`, closed entry slicing across all 18 resource slices, and 4 Bundle-level FHIRPath invariants).
- `fsh-generated/resources/` — Compiled FHIR R4 `StructureDefinition` (26), `CodeSystem` (1), and `ValueSet` (2) JSON artifacts.
- `gen-fixtures.ts` & `fixtures/` — Positive (`fixtures/positive/`) and negative (`fixtures/negative/`) FHIR R4 Bundle test corpus.
- `profiles.test.ts` — Fast CI conformance test suite (no Java/SUSHI required).

## Key Closure Guarantees

- **No `contained` resources:** `contained 0..0` on every profile + `shc2-onc-bdl-no-contained`.
- **No unauthorized extensions or modifierExtensions:** `shc2-onc-bdl-no-ext` blocks all `modifierExtension` elements and all extensions (including primitive extensions) except the exact whitelisted mCODE 4.0.0 extensions (`mcode-laterality-qualifier`, `mcode-procedure-intent`, `mcode-radiotherapy-sessions`, `mcode-radiotherapy-dose-delivered-to-volume`, `mcode-radiotherapy-modality-and-technique`, `mcode-radiotherapy-modality`, `mcode-radiotherapy-technique`).
- **Single-patient scope & internal referential integrity:** `entry[patient] 1..1`, `entry[primaryCancer] 1..1`, `shc2-onc-bdl-unique-fullurl`, and `shc2-onc-bdl-refs-resolve` (accepting `resource:N`, `urn:uuid:...`, and `Type/id` addressing interchangeably).
- **Clinical safety:** `entered-in-error` excluded from `MedicationStatement.status` (`Shc2OncologyMcodeTherapyStatusVS`), `Observation.status = #final`, `Condition.verificationStatus = #confirmed`, TNM staging emitted as `hasMember[]` category Observations (forbidding `component[]`), radiotherapy `doseDeliveredToVolume` requires a valid `BodyStructure` `volume` reference and UCUM `cGy` dose matching `hl7.fhir.us.mcode#4.0.0`, and `Condition.recorder` is restricted to `Practitioner`.

## Compilation & Verification

```bash
# Compile FSH sources with SUSHI (requires 0 errors, 0 warnings)
cd codecs/oncology-mcode/profiles && sushi .

# Regenerate showcase examples & fixtures
bun codecs/oncology-mcode/profiles/gen-fixtures.ts

# Fast CI test suite (no Java required)
bun test codecs/oncology-mcode/profiles/profiles.test.ts

# Full HL7 Validator >= 7.0 gate (offline + live tx.fhir.org)
FHIR_VALIDATOR_JAR=/path/to/validator_cli.jar bun tools/check-profiles.ts oncology-mcode --compile --tx online
```
