# `eye-exam` v3 Wire Format

> Standing: Normative · Wire format

This document specifies the v3 binary payload encoded by `shc_encode` and decoded by `shc_decode` for `eye-exam` (source: `rust/core/src/lib.rs`, `rust/core/src/hook.rs`, and shared `crates/shc2-fhir-engine/`).

`eye-exam` v3 uses **zero custom binary formats**: every payload uses the unified `shc2-fhir-engine` v3 wire framing combined with two declarative hooks (`EyeExamInvariantHook` and `EyeExamTermHook`).

## 1. Top-Level Wire Framing (`shc2-fhir-engine` v3)

Every valid `eye-exam` v3 payload begins with a 1-byte `flags` header:

```text
[flags: 1 byte][optional shlink bitstream (byte-aligned)][bundle payload]
```

| Bits | Mask | Field | Meaning |
|---|---|---|---|
| `1..0` | `0x03` | `schema_ver` | `0` = Schemaless UTF-8 JSON, `1` = FHIR R4 (`FSHM` v1), `2` = FHIR R5 (`FSHM` v1 delta), `3` = FHIR R6 (`UNSUPPORTED`). |
| `3..2` | `0x0C` | `entropy_mode` | `0` = Raw uncompressed, `1` = `Brotli-11 (-w 21) + SpecDict-2M`, `2` = `LZMA1(lc=0, lp=0, pb=0) + SpecDict-2M`, `3` = Reserved (`UNSUPPORTED`). |
| `4` | `0x10` | `has_templates` | `1` iff `Hybrid-B` top-level `Bundle.entry[]` templates are enabled (requires `schema_ver >= 1`). |
| `5` | `0x20` | `has_nested_col` | `1` iff `minLen >= 8` nested `0..*` `BackboneElement` columnarization is enabled (requires `schema_ver >= 1`). |
| `6` | `0x40` | `has_act6f` | `1` iff a trailing `Act6F-Rng` signal stream follows `[uvar main_len][main_bytes]` outside entropy compression (requires `schema_ver >= 1`). |
| `7` | `0x80` | `has_shlink` | `1` iff a byte-aligned `shc2-codec-kit::shlink` bitstream precedes the bundle payload. `flags == 0x80` with `0` trailing bytes encodes an SHLink-only card (`{"shlink":...}`). |

Malformed headers (`len == 0`, `schema_ver == 0` with `has_templates`/`has_nested_col`/`has_act6f` set, truncated streams, or trailing garbage) return `MALFORMED` (`1`). Reserved entropy (`0x0C`) or unsupported schema version (`schema_ver == 3`) return `UNSUPPORTED` (`2`).

## 2. Hook 1: Dual-Mode `EyeExamInvariantHook` (`rust/core/src/hook.rs`)

Before schema encoding (`strip()`) and after schema decoding (`hydrate()`), `EyeExamInvariantHook` performs a pure lossless FHIR-to-FHIR `JsonValue` transformation:

### 2.1 Dual-Mode Contract

- **Closed-Profile Mode** (active iff `Bundle.meta.profile` contains `https://lab.smarthealth.cards/StructureDefinition/shc2-eye-exam-bundle`):
  1. **Strict Closed-Profile Validation:** Validates canonical Eyes on FHIR / SHC2 Eye Exam invariants — rejects non-`collection` `Bundle.type`, `Bundle.identifier`/`Bundle.timestamp`/`Bundle.meta.tag`, `contained` resources, primitive extensions (`_*`), unauthorized extensions (only `bodySite` reference extension on eye `Observation`s, `shc2-eye-exam-rx-expiration` on `VisionPrescription`, and `data-absent-reason` on `VisionPrescription.prescriber` are allowed), duplicate JSON keys, scientific-notation/negative-zero numeric tokens, non-`final` `Observation.status`, out-of-range clinical/optical measurements (IOP `3.0..=80.0` mmHg in `0.5` steps, LogMAR `-0.30..=3.00`, C/D `0.05..=1.00`, VF MD `-35.0..=+5.0` dB, VF PSD `0.0..=20.0` dB, RNFL `30..=150` um, pachymetry `350..=750` um, target IOP `5..=40` mmHg, refraction/Rx diopters in `0.25` D steps, axis `1..=180`), missing/malformed timezone offsets on timed visits (15-minute increments `-12:00..=+14:00`, `-00:00` forbidden), forged derived Snellen strings, missing `VisionPrescription.prescriber` (`1..1`), `created != dateWritten`, `expires <= dateWritten`, orphan `Practitioner` entries, unsupported resource types, multiple `Patient` entries, and dangling internal references.
  2. **Canonical Ordering & Reference Normalization:** Normalizes `urn:uuid:...` / arbitrary `fullUrl` references to `resource:0..N-1`, sorts longitudinal visits chronologically, and canonicalizes `Z` UTC timestamps to `+00:00`.
  3. **Canonical Flat-Tuple Projection & Invariant Stripping:**
     - Removes `Bundle.meta` (signaling Closed-Profile Mode to `hydrate()`), `Bundle.type == "collection"`, boilerplate `BodyStructure` entries (`244486005` Right/Left eye, deterministically re-hydrated whenever visits or pachymetry reference OD/OS), and fixed `meta.profile`/`status`/`category`/UCUM/SNOMED/LOINC display strings.
     - Projects baseline targets (`Goal`), pachymetry (`Observation`), diagnosis (`Condition`), drop regimen (`MedicationStatement`), and exam performer binding onto compact lean entries.
     - Projects longitudinal visits (`1..=64` visits across OD and OS) into a single `@vs` `Observation` carrying a pre-delta-coded integer `valueSampledData.data` series (date deltas, times/timezones, presence bitmasks, tonometry methods, IOP, VA, C/D, VF MD/PSD, RNFL, and refraction columns — automatically compressed by `shc2-fhir-engine`'s `SampledData` delta/RLE/Act6F pipeline) plus newline-joined visit notes and any custom tonometry `CodeableConcept` escapes.
     - Projects `VisionPrescription` entries with compact `rx-expiration` dates, pupillary distance (`LOINC 8639-7` binocular or monocular right/left) packed in lean `VisionPrescription.id`, and adjacent `lensSpecification` string deduplication (`color`, `brand`, `note`).
  4. **Deterministic Re-Hydration:** `hydrate()` deterministically reconstructs the exact canonical HL7 FHIR R4 Bundle (including `BodyStructure` OD/OS resources, `bodySite` extensions, `Snellen equivalent (derived)` VA components, `LOINC 8639-7` PD `Observation`s, and canonical `resource:0..N-1` numbering).
- **Open-World Lossless Mode** (active whenever `Bundle.meta.profile` does not declare `shc2-eye-exam-bundle`):
  - Applies zero validation rejections, zero coercion, zero reference rewriting, and zero invariant stripping.
  - Because Closed-Profile Mode removes `Bundle.meta`, any open-world bundle already carrying `Bundle.meta` passes through unchanged at `0` extra bytes. If an open-world bundle omits `Bundle.meta`, `strip()` inserts a bijective `{ "versionId": "@ow" }` marker (escaping literal `@ow` values by prepending `@`), which `hydrate()` removes verbatim.

## 3. Hook 2: Ophthalmology Domain URI Table (`EyeExamTermHook`)

`EyeExamTermHook` stacks domain-local ophthalmology URIs ahead of Tier-1 HL7 R4 Core + THO 7.5.0:

- **Exact URI Table (5 URIs at 1-byte IDs):** `https://lab.smarthealth.cards/CodeSystem/eye-exam`, `https://lab.smarthealth.cards/StructureDefinition/shc2-eye-exam-rx-expiration`, `http://terminology.hl7.org/CodeSystem/ex-visionprescriptionproduct`, `http://hl7.org/fhir/StructureDefinition/bodySite`, and `http://hl7.org/fhir/StructureDefinition/data-absent-reason`.
- **Prefix URI Table:** `https://lab.smarthealth.cards/StructureDefinition/shc2-eye-exam-` and `http://hl7.org/fhir/uv/eyecare/StructureDefinition/`.

## 4. Deterministic Candidate Selection & Idempotence

`shc_encode` evaluates `shc2-fhir-engine::encode_card_envelope` deterministically across Raw, Flat+Br11, and Schema (`R4`/`R5` × `templates` × `nested_col`) under `Brotli-11 (-w 21)` and `LZMA1(lc=0)` with `SpecDict-2M`, selecting the strictly smallest payload. For every valid encoded payload, `shc_encode(shc_decode(wire)) === wire` bit-for-bit.
