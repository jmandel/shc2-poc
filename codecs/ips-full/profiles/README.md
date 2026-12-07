# SHC2 IPS Closed Profiles (`ips-full`)

Strictly closed derivative FHIR R4 profiles on top of **HL7 IPS 2.0.1** (`hl7.fhir.uv.ips#2.0.1`) that define the exact FHIR document surface supported losslessly by the `ips-full` codec.

Any FHIR R4 Document `Bundle` conforming to `https://lab.smarthealth.cards/StructureDefinition/shc2-ips-bundle` is guaranteed to:
1. Conform to upstream HL7 IPS 2.0.1 (`http://hl7.org/fhir/uv/ips/StructureDefinition/Bundle-uv-ips`).
2. Encode directly through `ips-full.wasm` (`shc_encode` on `{ "bundle": Bundle, "shlink"?: ShlInput }`) and decode back via `shc_decode` with bit-for-bit idempotence (`shc_encode(shc_decode(wire)) === wire`), validating against both `Shc2IpsBundle` and base `Bundle-uv-ips`.
3. Optionally project through `codecs/ips-full/from-bundle.ts` with zero `clinicalUnmapped[]` items under `{ strict: true }` (when normalizing arbitrary upstream HL7 IPS 2.0.1 Bundles).

## Directory Layout

- `sushi-config.yaml` — SUSHI configuration (`FSHOnly: true`, pinned to `hl7.fhir.uv.ips: 2.0.1`).
- `profiles.json` — Machine-readable manifest consumed by `tools/check-profiles.ts`.
- `input/fsh/`:
  - `common.fsh` — IPS 2.0.1 aliases, `CloseDomainResource` & `CloseNote` RuleSets, 6 closed datatype profiles (`Shc2IpsCoding`, `Shc2IpsCodeableConcept`, `Shc2IpsQuantity`, `Shc2IpsSimpleQuantity`, `Shc2IpsPeriod`, `Shc2IpsSubsettedTag`), and 11 closed ValueSets.
  - `clinical.fsh` — 13 closed clinical resource profiles (`Shc2IpsPatient`, `Shc2IpsOrganization`, `Shc2IpsAllergyIntolerance`, `Shc2IpsCondition`, `Shc2IpsMedication`, `Shc2IpsMedicationStatement`, `Shc2IpsMedicationRequest`, `Shc2IpsImmunization`, `Shc2IpsProcedure`, `Shc2IpsDevice`, `Shc2IpsDeviceUseStatement`, `Shc2IpsConsent`, `Shc2IpsFlag`).
  - `observations.fsh` — 8 closed Observation profiles (`Shc2IpsObservationLab`, `Shc2IpsObservationRadiology`, `Shc2IpsObservationVitalSign`, `Shc2IpsObservationTobaccoUse`, `Shc2IpsObservationAlcoholUse`, `Shc2IpsObservationPregnancyStatus`, `Shc2IpsObservationPregnancyEdd`, `Shc2IpsObservationPregnancyOutcome`).
  - `bundle-composition.fsh` — Closed `Shc2IpsComposition` (12 supported sections, generated narratives, closed `emptyReason`) and `Shc2IpsBundle` (optional `SUBSETTED` `meta.tag`, closed entry slicing, and 6 Bundle-level FHIRPath invariants).
- `fsh-generated/resources/` — Compiled FHIR R4 `StructureDefinition` (29) and `ValueSet` (11) JSON artifacts.
- `gen-fixtures.ts` & `fixtures/` — Positive (`fixtures/positive/`, 3) and negative (`fixtures/negative/`, 15) FHIR R4 Bundle test corpus.

## Key Closure Guarantees

- **No `contained` resources:** `Medication` and `Device` are hoisted to top-level `Bundle.entry` slices (`contained 0..0` + `shc2-bdl-no-contained`).
- **No hidden extensions or modifierExtensions:** `shc2-bdl-no-ext` blocks all `modifierExtension` elements and all extensions (including primitive extensions) except HL7's `data-absent-reason` extension used on mandatory unknown dates and unknown `Observation.performer`.
- **Single-patient scope & internal referential integrity:** `entry[patient] 1..1`, `shc2-bdl-unique-fullurl`, and `shc2-bdl-refs-resolve` (accepting `resource:N`, `urn:uuid:...`, and `Type/id` addressing interchangeably).
- **No retracted clinical entries & faithful `Consent` directives:** `entered-in-error` is excluded across all clinical status and verification ValueSets; `MedicationRequest.doNotPerform 0..0`, `Immunization.isSubpotent 0..0`, and `Flag.status = #active`. `Shc2IpsConsent` enforces FHIR R4 `ppc-1` (`policy.uri` and/or `policyRule`) and supports closed optional `provision` (`type = permit | deny`, `action 0..8`, `purpose 0..24`; `period`/`actor`/`data`/nested `provision` forbidden).
- **Closed within-resource notes & `SUBSETTED` tag:** `CloseNote` permits a single text-only `note` (`text 1..1`, max 1,024 chars; `author[x]`/`time`/`extension` `0..0`) across all clinical resources, and `Shc2IpsBundle.meta.tag` permits only the HL7 `v3-ObservationValue#SUBSETTED` coding.
- **Offline-disjoint Observation slicing:** `Shc2IpsObservationPregnancyEdd` and `Shc2IpsObservationPregnancyOutcome` carry structural LOINC FHIRPath invariants so all 8 Observation slices remain mutually exclusive under offline `-tx n/a` validation.

## Compilation & Verification

Compile FSH sources with SUSHI (requires 0 errors, 0 warnings):

```bash
cd codecs/ips-full/profiles && sushi .
```

Regenerate fixtures:

```bash
bun codecs/ips-full/profiles/gen-fixtures.ts
```

Run the reusable profile harness (requires Java 17+ and HL7 FHIR Validator >= 7.0 via `FHIR_VALIDATOR_JAR`):

```bash
# Fast offline gate (IG definitions + positive/negative corpus + strict fromBundle + WASM round-trip)
FHIR_VALIDATOR_JAR=/path/to/validator_cli.jar bun run profiles:check ips-full

# Compile + offline + live tx.fhir.org check against base IPS 2.0.1 Bundle-uv-ips
FHIR_VALIDATOR_JAR=/path/to/validator_cli.jar bun tools/check-profiles.ts ips-full --compile --tx online

# Profile & fixture validation only (skip fromBundle & WASM round-trip)
FHIR_VALIDATOR_JAR=/path/to/validator_cli.jar bun tools/check-profiles.ts ips-full --skip-roundtrip --tx online
```
