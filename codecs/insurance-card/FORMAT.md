# `insurance-card` v3 Wire Format

> Standing: Normative · Wire format

This document specifies the v3 binary payload encoded by `shc_encode` and decoded by `shc_decode` for `insurance-card` (source: `rust/core/src/lib.rs`, `rust/core/src/hook.rs`, and shared `crates/shc2-fhir-engine/`).

`insurance-card` v3 uses **zero custom binary formats**: every payload uses the unified `shc2-fhir-engine` v3 wire framing combined with two declarative hooks (`InsuranceInvariantHook` and `InsuranceTermHook`).

## 1. Top-Level Wire Framing (`shc2-fhir-engine` v3)

Every valid `insurance-card` v3 payload begins with a 1-byte `flags` header:

```text
[flags: 1 byte][optional shlink bitstream (byte-aligned)][bundle payload]
```

| Bits | Mask | Field | Meaning |
|---|---|---|---|
| `1..0` | `0x03` | `schema_ver` | `0` = Schemaless UTF-8 JSON, `1` = FHIR R4 (`FSHM` v1), `2` = FHIR R5 (`FSHM` v1 delta), `3` = FHIR R6 (`UNSUPPORTED`). |
| `3..2` | `0x0C` | `entropy_mode` | `0` = Raw uncompressed, `1` = `Brotli-11 (-w 21) + SpecDict-2M`, `2` = `LZMA1(lc=0, lp=0, pb=0) + SpecDict-2M`, `3` = Reserved (`UNSUPPORTED`). |
| `4` | `0x10` | `has_templates` | `1` iff `Hybrid-B` top-level `Bundle.entry[]` templates are enabled (requires `schema_ver >= 1`). |
| `5` | `0x20` | `has_nested_col` | `1` iff `minLen >= 8` nested `0..*` `BackboneElement` columnarization is enabled (requires `schema_ver >= 1`). Fires automatically on the Hook-1 flattened `InsurancePlan` cost table! |
| `6` | `0x40` | `has_act6f` | `1` iff a trailing `Act6F-Rng` signal stream follows `[uvar main_len][main_bytes]` outside entropy compression (requires `schema_ver >= 1`). |
| `7` | `0x80` | `has_shlink` | `1` iff a byte-aligned `shc2-codec-kit::shlink` bitstream precedes the bundle payload. `flags == 0x80` with `0` trailing bytes encodes an SHLink-only card (`{"shlink":...}`). |

Malformed headers (`len == 0`, `schema_ver == 0` with `has_templates`/`has_nested_col`/`has_act6f` set, truncated streams, or trailing garbage) return `MALFORMED` (`1`). Reserved entropy (`0x0C`) or unsupported schema version (`schema_ver == 3`) return `UNSUPPORTED` (`2`).

## 2. Hook 1: Dual-Mode `InsuranceInvariantHook` (`rust/core/src/hook.rs`)

Before schema encoding (`strip()`) and after schema decoding (`hydrate()`), `InsuranceInvariantHook` performs a pure lossless FHIR-to-FHIR `JsonValue` transformation:

### 2.1 Dual-Mode Contract

- **Closed-Profile Mode** (active iff `Bundle.meta.profile` contains `https://lab.smarthealth.cards/StructureDefinition/shc2-insurance-card-bundle`):
  1. **Strict Closed-Profile Validation:** Rejects non-`collection` `Bundle.type`, multiple `Patient`/`Organization`/`Coverage`/`RelatedPerson`/`Practitioner`/`InsurancePlan` entries, unsupported resource types, `Patient.telecom`, `Coverage.status` outside `{active, cancelled, draft}`, missing or mismatched `meta.lastUpdated` across `Patient`/`Organization`/`Coverage`, `contained` resources, primitive extensions (`_*`), unauthorized extensions (only `C4DIC-AdditionalCardInformation-extension` on `Coverage` and `C4DIC-BeneficiaryCostString-extension` on `Coverage.costToBeneficiary[].valueMoney` are allowed), `Coverage.costToBeneficiary` without a matching `InsurancePlan`, duplicate JSON keys, invalid calendar dates / `period.end < period.start`, ASCII control bytes, and dangling internal references.
  2. **Canonical Ordering & Reference Normalization:** When entries are out of canonical order (`[Patient, Organization, Coverage, RelatedPerson?, Practitioner?, InsurancePlan?]`) or use non-`resource:N` `fullUrl`s (e.g. `urn:uuid:...` positive fixtures), sorts entries and rewrites `fullUrl`, `resource.id`, and internal references to `resource:0..N-1`.
  3. **Exact-Match Invariant Stripping & Hydration:** Removes `Bundle.meta` (signaling Closed-Profile Mode to `hydrate()`), `Bundle.type == "collection"`, default `meta.lastUpdated` (`Bundle.timestamp` or `<Coverage.period.start>T00:00:00Z`), per-resource `id == i` and fixed C4DIC+SHC2 `meta.profile` arrays, duplicate `Coverage.identifier` (from `Patient.identifier[0]`), `Organization` defaults (`active: true`, `type: pay`, `telecom[].use: "work"`, `payerid` identifier type), `Coverage` defaults (`status: "active"`, `beneficiary: resource:0`, `payor: [resource:1]`, dual-coding `type` collapse for all 10 standard plan types), duplicate `InsurancePlan` headers (`type`, `name`, `period`, `plan[0].identifier`, `plan[0].type`, USD/`%` units), and deterministically elides `Coverage.costToBeneficiary` when derived from `InsurancePlan`.
  4. **Canonical 4-Level Cost-Tree Flat-Tuple Projection:** Collapses matching `InsurancePlan.plan[0].{generalCost[], specificCost[].benefit[].cost[]}` rows into a single 1-level `specificCost[0].benefit[0].cost[]` table marked by `category.text = "@flat"` and `benefit[0].type.text = "@flat"`. Once flattened to 1 level (`len >= 8`), `shc2-fhir-engine`'s generic nested `BackboneElement` columnarizer automatically encodes all cost rows column-wise (`flags = 0x29`). Any row carrying a custom `CodeableConcept`, non-default category, or unexpected extension stays untouched in its original nested position (100% open-world fallback).
- **Open-World Lossless Mode** (active whenever `Bundle.meta.profile` does not declare `shc2-insurance-card-bundle`):
  - Applies zero validation rejections, zero entry reordering, zero reference rewriting, and zero invariant stripping.
  - Because Closed-Profile Mode removes `Bundle.meta`, any open-world bundle already carrying `Bundle.meta` passes through unchanged at `0` extra bytes. If an open-world bundle omits `Bundle.meta`, `strip()` inserts a bijective `{ "versionId": "@ow" }` marker (escaping literal `@ow` values by prepending `@`), which `hydrate()` removes verbatim.

## 3. Hook 2: CARIN C4DIC Tier-3 Domain Pack (`InsuranceTermHook`)

`InsuranceTermHook` stacks two declarative tables ahead of Tier-1 HL7 R4 Core + THO 7.5.0:

1. **Tier-3 `TPK2` Pack (`rust/core/assets/c4dic.tpk.br`, generated by `rust/gen-domain-pack.ts`):** 18 CodeSystems, 100 concepts (`1,660 B` Br11, `4,694 B` raw), assigned 1-byte uvarint ordinals `0..99` covering CARIN C4DIC (`C4DICIdentifierType`, `C4DICExtendedContactTypeCS`, `C4DICExtendedCopayTypeCS`), DaVinci drug tiers, SHC2 insurance benefit/category/cost-kind/plan-type/contact-purpose codes, and high-frequency HL7 THO coverage/copay/relationship/ActCode codes.
2. **Domain Exact URI Table (23 URIs at 1-byte IDs):** All 10 `C4DIC-*-extension` URLs, `shc2` member/bundle identifier systems, `urn:iso:std:iso:4217`, and the 9 C4DIC/USDF/SHC2 local CodeSystem URIs.

## 4. Deterministic Candidate Selection & Idempotence

`shc_encode` evaluates `shc2-fhir-engine::encode_card_envelope` deterministically across Raw, Flat+Br11, and Schema (`R4`/`R5` × `templates` × `nested_col`) under `Brotli-11 (-w 21)` and `LZMA1(lc=0)` with `SpecDict-2M`, selecting the strictly smallest payload. For every valid encoded payload, `shc_encode(shc_decode(wire)) === wire` bit-for-bit.
