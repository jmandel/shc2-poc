# `dental-chart` v3 Wire Format

> Standing: Normative · Wire format

This document specifies the v3 binary payload encoded by `shc_encode` and decoded by `shc_decode` for `dental-chart` (source: `rust/core/src/lib.rs`, `rust/core/src/hook.rs`, `rust/core/src/tooth.rs`, and shared `crates/shc2-fhir-engine/`).

`dental-chart` v3 uses **zero custom binary formats**: every payload uses the unified `shc2-fhir-engine` v3 wire framing combined with two declarative hooks (`DentalInvariantHook` and `DentalTermHook`).

## 1. Top-Level Wire Framing (`shc2-fhir-engine` v3)

Every valid `dental-chart` v3 payload begins with a 1-byte `flags` header:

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

## 2. Hook 1: Dual-Mode `DentalInvariantHook` (`rust/core/src/hook.rs`)

Before schema encoding (`strip()`) and after schema decoding (`hydrate()`), `DentalInvariantHook` performs a pure lossless FHIR-to-FHIR `JsonValue` transformation:

### 2.1 Dual-Mode Contract

- **Closed-Profile Mode** (active iff `Bundle.meta.profile` contains `https://lab.smarthealth.cards/StructureDefinition/shc2-dental-chart-bundle`):
  1. **Strict Closed-Profile Validation:** Validates all SHC2 Dental Chart constraints — rejects non-`collection` `Bundle.type`, missing `Patient`, multiple `Patient` or `Practitioner` resources, `contained` resources, primitive extensions (`_*`), unauthorized extensions or `meta.tag`s, duplicate JSON keys, conflicting triple-coded tooth `bodySite` codings (SNOMED CT SCTID vs HL7 THO `ex-tooth` FDI vs `ADAUniversalToothDesignationSystem` Universal `#1..#32`), mismatched `effectiveDateTime` across `Observation`s (must be `2000-01-01..=2099-12-31`), out-of-range periodontal measurements (probing depths `0..=15` mm, gingival margins `-10..=+10` mm, mobility/furcation `0..=3`), probing/caries/restorations on disallowed tooth statuses (e.g., probing on `missing` or `unerupted`, restorations on `unerupted`), duplicate teeth or surfaces, and tampered codec-derived `perio-summary` metrics.
  2. **Canonical Normalization & Derived Summary Verification:** Normalizes arbitrary `Bundle.entry[]` ordering and `urn:uuid:...` references to `resource:0..N-1`; makes input `perio-summary` optional when no note is present, and mathematically verifies all 9 derived metrics (`teeth-present`, `teeth-missing`, `teeth-implants`, `sites-probed`, `bop-percent`, `sites-ge-4mm`, `sites-ge-6mm`, `max-probing-depth`, `active-caries-teeth`) whenever `perio-summary` is supplied.
  3. **Canonical Flat-Tuple Projection & 2D Arch-Walk Coding:**
     - Removes `Bundle.meta` (signaling Closed-Profile Mode to `hydrate()`), `Bundle.type == "collection"`, `perio-summary` (deterministically recomputed on decode with `codec-provenance#codec-derived` tag), and repetitive per-tooth triple-coded `bodySite` structures (`SNOMED CT` + `ex-tooth` FDI + `ADAUniversalToothDesignationSystem`).
     - Packs the 32-tooth status vector into a 32-character code string (with custom `CodeableConcept` status escapes appended cleanly as sparse entries).
     - Packs all 6-site probing depths (`192` sites), gingival margins (`192` sites), BOP flags (`192` sites), and mobility/furcation grades into a single `valueSampledData.data` integer series ordered along the 2D buccal/lingual arch walk (`ARCH_WALK` in `tooth.rs`), delta-coded across neighboring interproximal and mid-surface sites so `shc2-fhir-engine`'s `SampledData` compressor exploits full-mouth periodontal regularity.
     - Packs sparse active caries and restoration lists (including custom `CodeableConcept` escapes for surfaces and ADA CDT / custom restorative kinds) into compact flat tuple strings.
  4. **Deterministic Re-Hydration:** `hydrate()` deterministically reconstructs the exact canonical HL7 FHIR R4 Bundle: `Patient` (`active: true` when anonymous), optional `Practitioner`, codec-derived `perio-summary` `Observation`, and per-tooth `tooth-status`, `perio`, `caries`, and `restoration` `Observation`s in canonical `#1..#32` tooth order with full triple-coded SNOMED CT / FDI / Universal `bodySite` codings.
- **Open-World Lossless Mode** (active whenever `Bundle.meta.profile` does not declare `shc2-dental-chart-bundle`):
  - Applies zero validation rejections, zero coercion, zero reference rewriting, and zero invariant stripping.
  - Because Closed-Profile Mode removes `Bundle.meta`, any open-world bundle already carrying `Bundle.meta` passes through unchanged at `0` extra bytes. If an open-world bundle omits `Bundle.meta`, `strip()` inserts a bijective `{ "versionId": "@ow" }` marker (escaping literal `@ow` values by prepending `@`), which `hydrate()` removes verbatim.

## 3. Hook 2: Dental Domain URI Table (`DentalTermHook`)

`DentalTermHook` stacks dental-specific URIs ahead of Tier-1 HL7 R4 Core + THO 7.5.0:

- **Exact URI Table (5 URIs at 1-byte IDs):** `https://lab.smarthealth.cards/CodeSystem/dental-chart`, `https://lab.smarthealth.cards/CodeSystem/codec-provenance`, `http://terminology.hl7.org/CodeSystem/ex-tooth`, `http://terminology.hl7.org/CodeSystem/ADAUniversalToothDesignationSystem`, and `http://www.ada.org/cdt`.
- **Prefix URI Table:** `https://lab.smarthealth.cards/StructureDefinition/shc2-dental-chart-`.

## 4. Deterministic Candidate Selection & Idempotence

`shc_encode` evaluates `shc2-fhir-engine::encode_card_envelope` deterministically across Raw, Flat+Br11, and Schema (`R4`/`R5` × `templates` × `nested_col`) under `Brotli-11 (-w 21)` and `LZMA1(lc=0)` with `SpecDict-2M`, selecting the strictly smallest payload. For every valid encoded payload, `shc_encode(shc_decode(wire)) === wire` bit-for-bit.
