# SHC2 Cycle-Log Closed Profiles (`cycle-log`)

> Standing: Normative · Closed FHIR R4 profile IG for `cycle-log`

Strictly closed FHIR R4 `collection` Bundle and resource profiles defining the exact FHIR R4 surface that cards made with this Pack carry.

Any FHIR R4 `collection` `Bundle` conforming to `https://lab.smarthealth.cards/StructureDefinition/shc2-cycle-log-bundle` is guaranteed to:
1. Conform to FHIR R4 `4.0.1`, the R4 Vital Signs profiles where applicable, and verified LOINC / SNOMED CT / RxNorm / UCUM / `CodeSystem/cycle-log` terminology (`tx.fhir.org`).
2. Encode `{ "bundle": Bundle, "shlink"?: ShlInput }` with the shared FHIR Codec and this Pack, and decode it back losslessly.
3. Validate against `Shc2CycleLogBundle` (offline `-tx n/a`) and FHIR R4 core + `tx.fhir.org` (online).

## Directory Layout

- `sushi-config.yaml` — SUSHI configuration (`FSHOnly: true`, FHIR `4.0.1`).
- `profiles.json` — Machine-readable manifest consumed by `tools/check-profiles.ts` (direct closed FHIR R4 card-contents input).
- `input/fsh/`:
  - `common.fsh` — Terminology aliases, local `CodeSystem/cycle-log`, 2 closed ValueSets (`shc2-cycle-log-condition-status`, `shc2-cycle-log-medication-status`), closed `DomainResource` RuleSets, and 8 closed datatype profiles (`codeable-concept`, `coding`, `condition-status-cc`, `human-name`, `period`, `quantity`, `subsetted-tag`, `vital-category-cc`).
  - `resources.fsh` — 6 closed resource profiles: `Patient`, `Device` (optional source app), `Condition`, `Procedure`, `MedicationStatement`, and `Observation`.
  - `bundle.fsh` — Closed `Shc2CycleLogBundle` (`type = #collection`, optional `timestamp` and `SUBSETTED` tag, closed entry slicing, and 5 Bundle-level FHIRPath invariants).
- `fsh-generated/resources/` — Compiled FHIR R4 artifacts: **15 StructureDefinitions**, **2 ValueSets**, and **1 CodeSystem** (`CodeSystem-cycle-log.json`).
- `generated/` — Model-generated per-fact differential profile catalog (`cycle-log-bundle` + 37 per-fact profiles and 22 ValueSets, also accepted by `fromBundle`).
- `fixtures/` — **4 positive** FHIR R4 Bundle fixtures (`fixtures/positive/`) and **11 negative** mutation fixtures (`fixtures/negative/`).
- `fsh-profiles.test.ts` & `profiles.test.ts` — Fast CI conformance test suites (no Java/SUSHI required).

## Key Closure Guarantees

- **No `contained` resources or extensions:** `contained 0..0`, `extension 0..0`, `modifierExtension 0..0`, and primitive extensions (`_*`) forbidden on every profile, reinforced by `shc2-cy-bdl-no-contained` and `shc2-cy-bdl-no-ext`.
- **Resolvable references & unique `fullUrl`s:** For a `resource:N` address, `resource.id` must equal the decimal string `N` (1–64 digits, no leading zeros). Other addressing schemes keep their own ID rules. Every entry carries a distinct `fullUrl` (`shc2-cy-bdl-unique-fullurl`), and every internal reference resolves within the Bundle (`shc2-cy-bdl-refs-resolve`).
- **Clinical & modifier safety:** `entered-in-error` excluded everywhere (`Observation.status = #final`, `Procedure.status = #completed`, `MedicationStatement.status` bound to `completed | not-taken`, `Condition.clinicalStatus` bound to the 6 R4 `condition-clinical` codes); `Patient` carries `id`, `name`, or `birthDate` (`shc2-cy-pat-nonempty`, satisfying `bdl-5`).

## Compilation & Verification

```bash
# Compile FSH sources with SUSHI (requires 0 errors, 0 warnings)
cd codecs/cycle-log/profiles && sushi .

# Fast CI test suites (no Java required)
bun test codecs/cycle-log/profiles/fsh-profiles.test.ts codecs/cycle-log/profiles/profiles.test.ts

# SUSHI + HL7 FHIR Validator conformance check (offline + live tx.fhir.org)
FHIR_VALIDATOR_JAR=/path/to/validator_cli.jar bun run profiles:check cycle-log --compile --tx online
```
