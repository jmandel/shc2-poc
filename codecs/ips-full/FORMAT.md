# `ips-full` Wire Format (v3)

> Standing: Normative · Wire format

This document specifies the exact binary wire format encoded and decoded by `ips-full` v3 (hash-addressed WASM codec, pure-Rust 3-Hook Pocket Card over [`crates/shc2-fhir-engine/`](../../crates/shc2-fhir-engine/), Rust source in [`rust/core/src/`](rust/core/src/) and [`rust/wasm/src/lib.rs`](rust/wasm/src/lib.rs)).

`ips-full` v3 is a **dual-mode, non-canonical (`canonical: false`)** 3-Hook Pocket Card:

- **Closed-Profile Mode** (`Bundle.meta.profile` explicitly declares `https://lab.smarthealth.cards/StructureDefinition/shc2-ips-bundle`): enforces all 29 closed derivative FHIR R4 profiles ([`profiles/`](profiles/README.md)), canonicalizes internal references to `resource:0..N-1`, hydrates official clinical displays on omitted `Coding.display`, strips deterministic IPS invariants in Hook 1, and supports deterministic RFC 4122 UUID v5 `Bundle.identifier` folding.
- **Open-World Mode** (`Bundle.meta.profile` does NOT declare `shc2-ips-bundle`, e.g., upstream HL7 IPS 2.0.1 / EU EPS Bundles): runs in **100% open-world zero-coercion lossless mode** — every unmodeled field, extension, `contained` resource, original `fullUrl`/`id`, and extra resource rides verbatim through `shc2-fhir-engine` + Hook 2 Tier-2 terminology packs!

## 1. Top-Level Framing

An `ips-full` v3 codec payload uses the standard `shc2-fhir-engine` v3 wire framing:

```text
+-------------------+------------------------------+-----------------------------------+
| byte 0: flags     | [optional] bit-packed shlink | [optional] bundle payload         |
| (1 byte)          | (present if has_shlink == 1, | (present unless flags == 0x80 and |
|                   |  zero-padded to byte end)    |  0 bytes follow shlink)           |
+-------------------+------------------------------+-----------------------------------+
```

An empty input (`0` bytes) MUST return `MALFORMED`.

## 2. Header Byte (`flags`)

Byte `0` is an 8-bit bitfield identical to `shc2-fhir-engine` (`codecs/fhir-generic/FORMAT.md`):

| Bit(s) | Mask | Name | Semantics |
|---|---|---|---|
| Bits 0–1 | `0x03` | `schema_ver` | `0` = Schemaless JSON; `1` = FHIR R4 schema; `2` = FHIR R5 schema (R4 base + R5 delta); `3` = FHIR R6 slot (`UNSUPPORTED` in v3.0.0). |
| Bits 2–3 | `0x0C` | `entropy_mode` | `0` = Raw (uncompressed); `1` = Brotli (RFC 7932) + `SpecDict-2M`; `2` = Raw `LZMA1(lc=0, lp=0, pb=0)` + `SpecDict-2M`; `3` = Reserved (`UNSUPPORTED`). |
| Bit 4 | `0x10` | `has_templates` | `1` if `Hybrid-B` top-level `Bundle.entry[]` template clustering is enabled (requires `schema_ver >= 1`). |
| Bit 5 | `0x20` | `has_nested_col` | `1` if nested `0..*` BackboneElement array columnarization (`minLen >= 8`, excluding `Extension[]`) is enabled (requires `schema_ver >= 1`). |
| Bit 6 | `0x40` | `has_act6f` | `1` if a trailing `Act6F-Rng` (`sSignal`) stream is framed as `[uvar(main_len)][main][signal]` (requires `schema_ver >= 1`). |
| Bit 7 | `0x80` | `has_shlink` | `1` if a bit-packed embedded SMART Health Link precedes the Bundle payload; `flags == 0x80` with `0` bytes after the SHLink denotes a link-only card (`{"shlink":...}`). |

### Header Validation Rules

1. If `(flags & 0x0C) == 0x0C` (`entropy_mode == 3`), return `UNSUPPORTED`.
2. If `(flags & 0x03) == 0x03` (`schema_ver == 3`, R6), return `UNSUPPORTED`.
3. If `(flags & 0x03) == 0x00` (`Schemaless`) and `(flags & 0x70) != 0`, return `MALFORMED`.
4. If `flags == 0x80` and `0` bytes remain after the byte-aligned embedded SHLink, return `{"shlink":...}` (link-only card).
5. Otherwise, a non-empty Bundle payload MUST follow; `0` remaining bytes MUST return `MALFORMED`.

## 3. Embedded Link Section (`has_shlink == 1`)

When `has_shlink == 1`, bytes starting at offset `1` are read MSB-first by `shc2_codec_kit::shlink::decode_shlink` (unpooled bit-packed form, specified in [`spec/codec-kit.md`](../../spec/codec-kit.md)):

| Order | Field | Bit Width / Encoding | Constraints |
|---|---|---|---|
| 1 | `is_https` | `1` bit | `1` strips/prepends `"https://"`; `0` stores full URL verbatim. |
| 2 | `url_body` | `small_len` + raw UTF-8 bytes | Non-empty; reconstructed full URL `<= 512` UTF-8 bytes. |
| 3 | `key` | `256` bits (`32` raw bytes) | Exact 32-byte AES-256-GCM key (43-char unpadded base64url). |
| 4 | `has_exp`, `has_flag`, `has_label` | `3` bits | Presence flags. |
| 5 | `exp` | Canonical ULEB128 (if `has_exp == 1`) | Non-negative 64-bit UNIX epoch seconds. |
| 6 | `flag` | If `has_flag == 1`: `2`-bit tag (`0`=`"L"`, `1`=`"P"`, `2`=`"LP"`, `3`=custom) | Custom `flag` non-empty `<= 16` UTF-8 bytes. |
| 7 | `label` | If `has_label == 1`: `small_len` + UTF-8 bytes | Non-empty `<= 128` UTF-8 bytes. |
| 8 | `pad` | `0..7` bits to byte boundary | Every padding bit MUST be `0`, else `MALFORMED`. |

## 4. 3-Hook Composition over `shc2-fhir-engine`

### 4.1 Hook 1 — `IpsInvariantHook` (`rust/core/src/hooks.rs`)

Pure JSON-value lossless `strip(bundle)` / `hydrate(lean)` transform applied immediately before schema encoding and immediately after schema decoding:

- **Closed-Profile Mode (`Bundle.meta.profile` declares `shc2-ips-bundle`):**
  - Strips `Bundle.meta.profile = [shc2-ips-bundle]` (preserving optional `meta.tag` such as `SUBSETTED`), `Bundle.type = "document"`, and `Bundle.timestamp` when identical to `Composition.date`.
  - Strips `entry[i].fullUrl = "resource:i"`, sequential `resource.id = "i"`, canonical `resource.meta.profile`, `subject`/`patient = {"reference":"resource:1"}`, and `Composition` defaults (`status = "final"`, `type = LOINC 60591-5`, `title = "International Patient Summary"`, `author = [resource:2]`, `custodian = resource:2`).
  - Strips `Composition.section` completely when it matches deterministic IPS section generation from bundle entries, or strips per-section `title`, LOINC `code` display, deterministic `entry[]`, and generated `<ul><li>...</li></ul>` / empty-reason XHTML narratives.
  - Strips mandatory default `status`/`intent`/`category`/`scope`, adjacent `medicationReference = "resource:(i+1)"` and `device = "resource:(i+1)"`, IPS `data-absent-reason: unknown` placeholders (`_effectiveDateTime`, `_performedDateTime`, `_timingDateTime`, Lab/Rad `performer`), and UCUM `Quantity.system = "http://unitsofmeasure.org"` + redundant `unit == code`.
  - **Deterministic UUID v5 `Bundle.identifier` folding:** On encode, if `Bundle.identifier` is omitted or equals `{"system":"urn:ietf:rfc:3986","value":"urn:uuid:<v5(SHA-256(wire))>"}` where `wire` is the payload without `identifier`, `identifier` is omitted on the wire and deterministically re-hydrated on decode.
- **Open-World Mode (`Bundle.meta.profile` does NOT declare `shc2-ips-bundle`):**
  - Zero-coercion lossless passthrough. When `Bundle.meta.profile` is already present (e.g. `Bundle-uv-ips`), zero extra bytes are added; when `Bundle.meta.profile` is absent, a sentinel distinguishes open-world bundles from stripped closed-profile bundles so `hydrate()` never injects closed-profile fields.

### 4.2 Hook 2 — `IpsTerminologyHook` (`rust/core/src/packs.rs`)

Stacks four `TPK2` v2 packs ahead of Tier-1 `tho-7.5.0.tpk` (62,508 concepts / 1,254 HL7 THO systems) for a combined **799,631 concepts** across 1,265 CodeSystems:

| Priority | Pack | Concepts | CodeSystems |
|---:|---|---:|---|
| 1 | `ips-absent-local` (built in-memory) | 15 | `http://hl7.org/fhir/uv/ips/CodeSystem/absent-unknown-uv-ips` |
| 2 | `pack-open-clinical.tpk.br` (Tier 2) | 208,918 | CVX, UCUM, LOINC (+ LA\*), ICD-10-CM, HCPCS, IEEE 11073-10101 MDC |
| 3 | `pack-drug-standards.tpk.br` (Tier 2) | 133,019 | EDQM, WHO ATC, RxNorm |
| 4 | `pack-snomed-full.tpk.br` (Tier 2) | 395,171 | SNOMED CT (dual `PT + HL7-FSN` display hydration) |
| 5 | `tho-7.5.0.tpk.br` (Tier 1) | 62,508 | HL7 FHIR R4 Core + HL7 Terminology (THO 7.5.0, 1,254 systems) |

Also stacks 10 published IPS/standard exact URIs and 5 published URL prefixes ahead of Tier-1's 33 universal URIs.

### 4.3 Entropy & Schema Selection

`shc_encode` deterministically evaluates `Raw`, `Flat + Brotli-11`, and `Schema[has_templates ∈ {0,1}, has_nested_col ∈ {0,1}] × {Brotli-11 + SpecDict-2M, LZMA1(lc=0, lp=0, pb=0) + SpecDict-2M}` and emits the strictly smallest verified wire payload.

## 5. Dual-Mode Validation Rules

- **Envelope:** Input to `shc_encode` MUST be a JSON object containing `"bundle"` and/or `"shlink"` and no other top-level keys (`MALFORMED` otherwise).
- **Closed-Profile Mode:** Enforces all 29 closed profiles in `profiles/` (`contained` forbidden, `modifierExtension` forbidden, non-DAR extensions/primitive extensions forbidden, dangling references rejected, single `Patient`, `>= 1` `Organization`, only the 15 IPS resource types and 12 IPS Composition sections, closed status/intent/verification ValueSets excluding `entered-in-error`, `con-4`, `ips-1`, `ppc-1`, non-empty `Consent.provision`, `note.text <= 1024 B` without author/time, `Bundle.meta.tag` restricted to `SUBSETTED`).
- **Open-World Mode:** Validates RFC 8259 UTF-8 JSON, `resourceType == "Bundle"`, `entry` array, depth `<= 128`, and output `<= 16 MiB` (`LIMIT`).

## 6. Test Vectors

Checked wire-format test vectors live in [`vectors/`](vectors/) and are verified against `ips-full.wasm` by `bun test codecs/ips-full/` and `bun run docs:check`:

- [`vectors/shlink-only.json`](vectors/shlink-only.json) — link-only card (`0x80`).
- [`vectors/minimal-clinical-ips.json`](vectors/minimal-clinical-ips.json) — clinical IPS document Bundle with deterministic UUID v5 identifier folding and `TPK2` hydration.
- [`vectors/summary-with-link-and-errors.json`](vectors/summary-with-link-and-errors.json) — hybrid `{ bundle, shlink }` card plus 6 error vectors (`MALFORMED` and `UNSUPPORTED`).
