# `adi-polst` v3 Wire Format

> Standing: Normative · Wire format

This document specifies the v3 binary payload encoded by `shc_encode` and decoded by `shc_decode` for `adi-polst` (source: `rust/core/src/lib.rs`, `rust/core/src/hook.rs`, and shared `crates/shc2-fhir-engine/`).

`adi-polst` v3 uses **zero custom binary formats**: every payload uses the unified `shc2-fhir-engine` v3 wire framing combined with two declarative hooks (`AdiInvariantHook` and `AdiTermHook`).

## 1. Top-Level Wire Framing (`shc2-fhir-engine` v3)

Every valid `adi-polst` v3 payload begins with a 1-byte `flags` header:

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

## 2. Hook 1: Dual-Mode `AdiInvariantHook` (`rust/core/src/hook.rs`)

Before schema encoding (`strip()`) and after schema decoding (`hydrate()`), `AdiInvariantHook` performs a pure lossless FHIR-to-FHIR `JsonValue` transformation:

### 2.1 Dual-Mode Contract

- **Closed-Profile Mode** (active iff `Bundle.meta.profile` contains `https://lab.smarthealth.cards/StructureDefinition/shc2-adi-polst-bundle`):
  1. **Strict Closed-Profile Validation:** Rejects non-`document` `Bundle.type`, missing `Bundle.identifier.system`/`value` (`bdl-9`), missing `Consent.policyRule` (`ppc-1`), non-`active` `Consent`/`ServiceRequest` statuses, invalid `ServiceRequest.intent` (must be `"order"` or `"directive"`), invalid `Provenance.activity` (must be `v3-DataOperation#CREATE` or `v3-DocumentCompletion#LA`), `contained` resources, primitive extensions (`_*`), unauthorized extensions (only `adi-document-revoke-status` on `Composition` and `adi-enclosedPrecondition-extension` on `Observation`/`Goal.description` are allowed), duplicate JSON keys, invalid calendar dates, non-10-digit US NPIs, unsupported resource types, multiple `Patient` entries, `Practitioner` without `Provenance`, and dangling internal references.
  2. **Canonical Reference Normalization:** When any entry's `fullUrl` is not already `resource:i` (e.g. `urn:uuid:...` positive fixtures), rewrites `fullUrl`, `resource.id`, and internal references to `resource:0..N-1`.
  3. **Exact-Match Invariant Stripping & Hydration:** Removes `Bundle.meta` (signaling Closed-Profile Mode to `hydrate()`), `Bundle.type == "document"`, `Bundle.timestamp == Composition.date`, per-resource `id == i` and fixed `meta.profile`, deterministic `Composition.section` & XHTML narratives, `RelatedPerson` proxy narratives/roles/phone defaults, `Consent` scope/category/performer/actor defaults, `ServiceRequest` category/status/intent/subject/authoredOn/requester defaults, `Observation`/`Goal` narratives and defaults, `Practitioner` NPI system and MD/DO text, and `Provenance` target/recorded/activity/agent types/standard ASTM signatures.
  4. **Canonical POLST Flat-Tuple Projection:** Collapses any contiguous block of `>= 2` standard POLST `ServiceRequest` entries (when no remaining reference targets the collapsed tail) into a single `ServiceRequest` with `code.text = "@polst-table"`, `orderDetail[]` tuples `{ coding: [{ code: kind }], text: detail }`, and optional `note[]` entries keyed by `authorString = kind`. Any non-standard order or order carrying custom fields/extensions remains untouched (100% open-world fallback).
- **Open-World Lossless Mode** (active whenever `Bundle.meta.profile` does not declare `shc2-adi-polst-bundle`):
  - Applies zero validation rejections, zero reference rewriting, and zero invariant stripping.
  - Because Closed-Profile Mode removes `Bundle.meta`, any open-world bundle already carrying `Bundle.meta` passes through unchanged at `0` extra bytes. If an open-world bundle omits `Bundle.meta`, `strip()` inserts a bijective `{ "versionId": "@ow" }` marker (escaping literal `@ow` values by prepending `@`), which `hydrate()` removes verbatim.

## 3. Hook 2: PACIO ADI / POLST Tier-3 Domain Pack (`AdiTermHook`)

`AdiTermHook` stacks two declarative tables ahead of Tier-1 HL7 R4 Core + THO 7.5.0:

1. **Tier-3 `TPK2` Pack (`rust/core/assets/pacio-adi.tpk.br`, generated by `rust/gen-domain-pack.ts`):** 11 CodeSystems, 59 concepts (`1,334 B` Br11, `3,116 B` raw), assigned 1-byte uvarint ordinals `0..58` across LOINC POLST/ADI codes, SNOMED CT resuscitation/intervention codes, `ADIPreferenceCategoryCS`, `v3-RoleCode`, `v2-0360`, `v3-DataOperation`, `v3-DocumentCompletion`, `provenance-participant-type`, and `urn:iso-astm:E1762-95:2013`.
2. **Domain Exact URI Table (6 URIs at 1-byte IDs):** `adi-document-revoke-status`, `adi-enclosedPrecondition-extension`, `adi-participant-extension`, `ADIPreferenceCategoryCS`, `urn:ietf:rfc:3986`, and `urn:iso-astm:E1762-95:2013`.

## 4. Deterministic Candidate Selection & Idempotence

`shc_encode` evaluates `shc2-fhir-engine::encode_card_envelope` deterministically across Raw, Flat+Br11, and Schema (`R4`/`R5` × `templates` × `nested_col`) under `Brotli-11 (-w 21)` and `LZMA1(lc=0)` with `SpecDict-2M`, selecting the strictly smallest payload. For every valid encoded payload, `shc_encode(shc_decode(wire)) === wire` bit-for-bit.
