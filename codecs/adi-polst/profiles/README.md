# SHC2 ADI/POLST Closed Profiles (`adi-polst`)

Strictly closed FHIR R4 document Bundle and resource profiles aligned with **HL7 PACIO ADI** (`hl7.fhir.us.pacio-adi#1.0.0`) and **National POLST** (`LOINC 100821-8`) that define the exact FHIR R4 `document` `Bundle` surface supported losslessly by `adi-polst.wasm`.

Any FHIR R4 `document` `Bundle` conforming to `https://lab.smarthealth.cards/StructureDefinition/shc2-adi-polst-bundle` is guaranteed to:
1. Conform to FHIR R4 `4.0.1` Document Bundle invariants (`bdl-9` `Bundle.identifier`, `bdl-10` `Bundle.timestamp`, `bdl-11` first entry `Composition`), Consent invariants (`ppc-1` `Consent.policyRule`), and verified HL7 THO / LOINC / SNOMED CT terminology (`tx.fhir.org`).
2. Encode directly through `adi-polst.wasm` (`shc_encode` on `{ "bundle": Bundle, "shlink"?: ShlInput }`) and decode back via `shc_decode` with bit-for-bit idempotence (`shc_encode(shc_decode(wire)) === wire`).
3. Validate against both `Shc2AdiPolstBundle` (offline `-tx n/a`) and FHIR R4 + `hl7.fhir.us.pacio-adi#1.0.0` (online `tx.fhir.org`).

## Directory Layout

- `sushi-config.yaml` — SUSHI configuration (`FSHOnly: true`, pinned to `hl7.fhir.us.pacio-adi: 1.0.0`).
- `profiles.json` — Machine-readable manifest consumed by `tools/check-profiles.ts` (direct closed FHIR R4 card-contents input).
- `input/fsh/`:
  - `common.fsh` — Terminology aliases (`LOINC`, `SNOMED CT`, HL7 THO, ASTM E1762-95, US NPI), closed `DomainResource` RuleSets, 5 closed datatype profiles (`Coding`, `CodeableConcept`, `Identifier`, `Period`, `Annotation`), and 7 closed ValueSets.
  - `resources.fsh` — 9 closed resource profiles: `Composition`, `Patient`, `RelatedPerson` (healthcare proxy), `Consent` (always carries `policyRule` for `ppc-1`), `ServiceRequest` (POLST portable medical orders), `Observation` (care experience preferences), `Goal` (patient-expressed "What Matters Most"), `Practitioner` (signing clinician), and `Provenance` (attestation with verified THO `v3-DocumentCompletion#LA` / `v3-DataOperation#CREATE`).
  - `bundle.fsh` — Closed `Shc2AdiPolstBundle` (`type = #document`, required `identifier` + `timestamp`, closed entry slicing across all 9 resource slices, and 7 Bundle-level FHIRPath invariants).
- `fsh-generated/resources/` — Compiled FHIR R4 `StructureDefinition` (15) and `ValueSet` (7) JSON artifacts.
- `fixtures/` — Positive (`fixtures/positive/`, 3 Bundles covering `resource:N`, `urn:uuid:`, and notarized directives) and negative (`fixtures/negative/`, 12 targeted mutations) FHIR R4 Bundle test corpus.
- `profiles.test.ts` — Fast CI conformance test suite (no Java/SUSHI required).

## Key Closure Guarantees

- **No `contained` resources or extensions:** `contained 0..0`, `extension 0..0`, `modifierExtension 0..0` on every profile, reinforced by `shc2-adi-bdl-no-contained` and `shc2-adi-bdl-no-ext`.
- **Document & Consent R4 conformance:** `Bundle.identifier 1..1` (`system` + `value`, satisfying `bdl-9`; deterministically derived as RFC 4122 UUID v5 when omitted on input), `Bundle.timestamp 1..1` (`bdl-10`), `entry[0]` `Composition` (`bdl-11`), and `Consent.policyRule 1..1` (`ppc-1`).
- **Clinical & terminology safety:** `entered-in-error` excluded everywhere (`Composition.status = #final`, `Consent.status = #active`, `ServiceRequest.status = #active`, `Observation.status = #final`, `Goal.lifecycleStatus = #active`); `Provenance.activity` bound to verified THO codes (`v3-DocumentCompletion#LA` / `v3-DataOperation#CREATE`); all National POLST (`100821-8`, `100822-6`, `100823-4`, `100825-9`, `LA33473-2`, `LA33474-0`, `LA33475-7`) and active SNOMED CT codes verified against `tx.fhir.org`.

## Compilation & Verification

```bash
# Compile FSH sources with SUSHI (requires 0 errors, 0 warnings)
cd codecs/adi-polst/profiles && sushi .

# Fast CI test suite (no Java required)
bun test codecs/adi-polst/profiles/profiles.test.ts

# Full HL7 Validator >= 7.0 gate (offline + live tx.fhir.org)
FHIR_VALIDATOR_JAR=/path/to/validator_cli.jar bun tools/check-profiles.ts adi-polst --compile --tx online
```
