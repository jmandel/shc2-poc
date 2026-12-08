# `cied-implant` v3 Wire Format

> Standing: Normative · Wire format

This document specifies the v3 binary payload encoded by `shc_encode` and decoded by `shc_decode` for `cied-implant` (source: `rust/core/src/lib.rs`, `rust/core/src/hook.rs`, `rust/core/src/tables.rs`, `rust/core/src/tpk2_local.rs`, and shared `crates/shc2-fhir-engine/`).

`cied-implant` v3 uses **zero custom binary formats**: every payload uses the unified `shc2-fhir-engine` v3 wire framing combined with two declarative hooks (`CiedInvariantHook` and `CiedTermHook`).

## 1. Top-Level Wire Framing (`shc2-fhir-engine` v3)

Every valid `cied-implant` v3 payload begins with a 1-byte `flags` header:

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

Malformed headers (`len == 0`, `schema_ver == 0` with `has_templates`/`has_nested_col`/`has_act6f` set, truncated streams, or trailing garbage) return `MALFORMED` (`1`). Reserved entropy (`0x0C`) or unsupported schema version (`schema_ver == 3`) return `UNSUPPORTED` (`2`). Memory ceilings are enforced by host runtime policy rather than hardcoded protocol limits.

## 2. Hook 1: Dual-Mode `CiedInvariantHook` (`rust/core/src/hook.rs`)

Before schema encoding (`strip()`) and after schema decoding (`hydrate()`), `CiedInvariantHook` performs a pure lossless FHIR-to-FHIR `JsonValue` transformation:

### 2.1 Closed-Profile Mode

Active iff `Bundle.meta.profile` declares `https://lab.smarthealth.cards/StructureDefinition/shc2-cied-implant-bundle`:

1. **Strict Closed-Profile Validation:**
   - Enforces `Bundle.type == "collection"`, unique `fullUrl`s, single `Patient` (with `identifier`, `name.family` + `1..=4` `given`, `birthDate`, optional `gender`), single active Pulse Generator `Device`, `0..=6` Lead `Device`s (`> 6` returns `LIMIT`), optional `Organization` (`active: true`) and `Practitioner`, mandatory MRI Safety `Observation`, optional Programmed Settings `Observation` + Pacemaker Dependence `Observation` (requires Settings), and optional Battery/Interrogation `Observation` + `0..=6` Lead Measurement `Observation`s (requires Battery; `> 6` returns `LIMIT`).
   - Rejects `contained`, `text`, `implicitRules`, `language`, `modifierExtension`, unauthorized `extension`, `meta.tag`, primitive extensions (`_*`), duplicate JSON keys, `entered-in-error` statuses, dangling internal references, mismatched MRI status between Generator and MRI Safety `Observation`, mismatched `effectiveDateTime`, out-of-bounds or `> 0.1` resolution quantities, and unsupported entry resource types.
   - Preserves lossless custom `CodeableConcept` escapes across all 10 clinical enums (`deviceType`, `implantSite`, `mriStatus`, `chamber`, `leadFunction`, `leadStatus`, `polarity`, `pacingMode`, `magnetResponse`, `batteryStatus`) as well as US Core `Device` extras (`udiCarrier`, `distinctIdentifier`, `manufactureDate`, `expirationDate`, `lotNumber`), `Bundle.identifier`, and `Bundle.timestamp`.
2. **Canonical Lean FHIR Projection (`strip()`):**
   - Omits `Bundle.meta` (signaling Closed-Profile Mode to `hydrate()`) and `Bundle.type`, as well as derived `fullUrl`, `id`, `meta.profile`, `status: "final"`, `category`, `subject`, `performer`, and `device` references.
   - Collapses built-in SNOMED CT, IEEE 11073-10103 MDC, and `cied-implant` `CodeableConcept`s to bare `(system, code)` codings encoded as 1-byte `TPK2` ordinals while carrying custom escapes verbatim.
   - Folds optional `Organization` (`owner.display`), `Practitioner` (`contact[]`), generator `implantSite` (`statusReason[0]`), `implantDate` (`version[0].value`), and `mriSafety.status` (`safety[0]`) onto the Generator `Device`; omits Lead `manufacturer` when identical to Generator and collapses Lead `implantDate` to `"="` when identical to Generator.
   - Encodes fixed-slot numeric/boolean parameter tuples for MRI Safety, Settings (+ Pacemaker Dependence), Battery, and Lead Measurements as compact comma-separated FHIR strings (`valueString` / `note[0].text`) with UCUM boilerplate stripped.
3. **Canonical HL7 FHIR R4 Hydration (`hydrate()`):**
   - Deterministically expands the lean FHIR representation back into the exact canonical closed-profile HL7 FHIR R4 `Bundle` (`resource:0..N-1` `fullUrl`s, canonical entry and field order, US Core derivative `meta.profile` URLs, verified SNOMED/MDC/CIED displays & texts, and exact UCUM units).

### 2.2 Open-World Zero-Coercion Mode

Active whenever `Bundle.meta.profile` does **not** declare `shc2-cied-implant-bundle`:

- Applies zero closed-profile validation rejections, zero coercion, zero dropped entries, and zero reference rewriting — real upstream CardX CIED, US Core, and general FHIR R4 bundles round-trip 100% losslessly.
- Because Closed-Profile Mode omits `Bundle.meta`, any open-world bundle carrying `Bundle.meta` passes through unchanged at `0` extra bytes. If an open-world bundle omits `Bundle.meta`, `strip()` inserts a bijective `{ "versionId": "@ow" }` marker (escaping literal `@ow` values by prepending `@`), which `hydrate()` removes verbatim.

## 3. Hook 2: CIED / CardX / MDC Domain Pack (`CiedTermHook`)

`CiedTermHook` stacks three declarative tables ahead of Tier-1 HL7 R4 Core + THO 7.5.0:

1. **Pure-Rust Local `TPK2` v2 Pack (`rust/core/src/tpk2_local.rs`):** Built lazily once per WASM instance from `tables.rs` across 5 CodeSystems (~95 concepts, 1-byte uvarint ordinals) covering SNOMED CT device/lead/site concepts, IEEE 11073-10103 MDC (`urn:iso:std:iso:11073:10101`) device/lead/brady/battery/measurement concepts, `https://lab.smarthealth.cards/CodeSystem/cied-implant` concepts, `observation-category`, and cardiac LOINC codes.
2. **Domain Exact URI Table (6 URIs at 1-byte IDs):** IEEE 11073-10103 MDC, `cied-implant` CodeSystem, `observation-category`, and US Core Implantable Device / Patient / Organization profile URIs.
3. **Domain URL Prefixes (3 prefixes):** `shc2-cied-implant-*`, US Core `StructureDefinition/`, and CardX CIED `StructureDefinition/`.

## 4. Deterministic Candidate Selection & Test Vectors

`shc_encode` evaluates `shc2-fhir-engine::encode_card_envelope` deterministically across Raw, Flat+Br11, and Schema (`R4`/`R5` × `templates` × `nested_col`) under `Brotli-11 (-w 21)` and `LZMA1(lc=0)` with `SpecDict-2M`, selecting the strictly smallest payload. For every valid encoded payload, `shc_encode(shc_decode(wire)) === wire` bit-for-bit.

Checked test vectors exercising leadless pacemakers, flagship CRT-D with embedded SMART Health Link, MR Unsafe ICD with abandoned lead, and negative wire rejections live in [`vectors/`](./vectors/):

- [`vectors/leadless-micra.json`](./vectors/leadless-micra.json)
- [`vectors/crt-d-and-negative.json`](./vectors/crt-d-and-negative.json)
