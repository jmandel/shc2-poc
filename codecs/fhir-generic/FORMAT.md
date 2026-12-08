# `fhir-generic` Wire Format (v3)

> Standing: Normative · Wire format

This document specifies the exact binary wire format encoded and decoded by `fhir-generic` v3 (registered codec id `0x02`, pure-Rust WASM powered by [`crates/shc2-fhir-engine/`](../../crates/shc2-fhir-engine/) and thin wrapper [`rust/`](rust/), invoked via `shc_encode` / `shc_decode` in [`src/host.ts`](../../src/host.ts) with optional reference rewriting and generated-narrative stripping in [`prepare.ts`](prepare.ts)).

`fhir-generic` v3 is strictly **Tier 1 (Pure-Spec, Zero-Overfit)**: it embeds ONLY official HL7 FHIR R4/R5 StructureDefinitions (`fhir-schema.bin.br`), HL7 Terminology THO 7.5.0 (`tho-7.5.0.tpk.br`), and a pure-spec 2 MiB preset dictionary (`spec-dict-2m.br`). Zero IG scraping, zero example-trained dictionaries, zero third-party licensing friction.

`fhir-generic` is declared **non-canonical** (`canonical: false`): multiple valid encodings (Schemaless Raw UTF-8, Flat JSON + Brotli-11, or Schema-typed R4/R5 with optional templates / nested columnarization / `Act6F-Rng` under Brotli-11 or `LZMA1(lc=0)`) MAY decode to the same FHIR Bundle. Decoders MUST still enforce every structural, bounds, UTF-8, padding, and JSON-syntax rule below.

## 1. Top-Level Framing

A `fhir-generic` v3 codec payload consists of three parts in order:

```text
+-------------------+------------------------------+-----------------------------------+
| byte 0: flags     | [optional] bit-packed shlink | [optional] bundle payload         |
| (1 byte)          | (present if has_shlink == 1, | (present unless flags == 0x80 and |
|                   |  zero-padded to byte end)    |  0 bytes follow shlink)           |
+-------------------+------------------------------+-----------------------------------+
```

An empty input (0 bytes) MUST return `MALFORMED`.

## 2. Header Byte (`flags`)

Byte `0` is an 8-bit bitfield:

| Bit(s) | Mask | Name | Semantics |
|---|---|---|---|
| Bits 0–1 | `0x03` | `schema_ver` | `0` = Schemaless JSON; `1` = FHIR R4 schema; `2` = FHIR R5 schema (R4 base + R5 delta); `3` = FHIR R6 slot (`UNSUPPORTED` in v3.0.0). |
| Bits 2–3 | `0x0C` | `entropy_mode` | `0` = Raw (uncompressed); `1` = Brotli (RFC 7932) + `SpecDict-2M`; `2` = Raw `LZMA1(lc=0, lp=0, pb=0)` + `SpecDict-2M`; `3` = Reserved (`UNSUPPORTED`). |
| Bit 4 | `0x10` | `has_templates` | `1` if `Hybrid-B` top-level `Bundle.entry[]` template clustering is enabled (requires `schema_ver >= 1`). |
| Bit 5 | `0x20` | `has_nested_col` | `1` if nested `0..*` BackboneElement array columnarization (`minLen >= 8`, excluding `Extension[]`) is enabled (requires `schema_ver >= 1`). |
| Bit 6 | `0x40` | `has_act6f` | `1` if a trailing `Act6F-Rng` (`sSignal`) stream is framed outside the main entropy stream as `[uvar(main_len)][main][signal]` (requires `schema_ver >= 1`). |
| Bit 7 | `0x80` | `has_shlink` | `1` if a bit-packed embedded SMART Health Link precedes the Bundle payload; `flags == 0x80` with `0` bytes after the SHLink denotes a link-only card. |

### Header Validation Rules

1. If `(flags & 0x0C) == 0x0C` (`entropy_mode == 3`), return `UNSUPPORTED`.
2. If `(flags & 0x03) == 0x03` (`schema_ver == 3`, R6), return `UNSUPPORTED`.
3. If `(flags & 0x03) == 0x00` (`Schemaless`) and `(flags & 0x70) != 0` (`has_templates`, `has_nested_col`, or `has_act6f`), return `MALFORMED`.
4. If `flags == 0x80` and 0 bytes remain after the byte-aligned embedded SHLink, return `{"shlink":...}` (link-only card).
5. Otherwise, a non-empty Bundle payload MUST follow; 0 remaining bytes MUST return `MALFORMED`.

## 3. Embedded Link Section (`has_shlink == 1`)

When `has_shlink == 1`, bytes starting at offset `1` are read MSB-first (bit 7 of each byte down to bit 0) by `shc2_codec_kit::shlink::decode_shlink` (unpooled bit-packed form, as specified in [`spec/codec-kit.md`](../../spec/codec-kit.md)):

| Order | Field | Bit Width / Encoding | Constraints |
|---|---|---|---|
| 1 | `is_https` | `1` bit | `1` strips/prepends `"https://"`; `0` stores the full URL verbatim. |
| 2 | `url_body` | `small_len` + raw UTF-8 bytes | Non-empty; reconstructed full URL `<= 512` UTF-8 bytes (`url_body <= 504` B when `is_https == 1`). |
| 3 | `key` | `256` bits (`32` raw bytes) | Exact 32-byte AES-256-GCM key (hydrated to 43-char unpadded base64url). |
| 4 | `has_exp` | `1` bit | Presence flag for `exp`. |
| 5 | `has_flag` | `1` bit | Presence flag for `flag`. |
| 6 | `has_label` | `1` bit | Presence flag for `label`. |
| 7 | `exp` | Canonical ULEB128 (if `has_exp == 1`) | Non-negative 64-bit UNIX epoch seconds. |
| 8 | `flag` | If `has_flag == 1`: `2`-bit tag (`0`=`"L"`, `1`=`"P"`, `2`=`"LP"`, `3`=custom `small_len` + UTF-8 bytes) | Custom `flag` MUST be non-empty and `<= 16` UTF-8 bytes. |
| 9 | `label` | If `has_label == 1`: `small_len` + raw UTF-8 bytes | MUST be non-empty and `<= 128` UTF-8 bytes. |
| 10 | `pad` | `0..7` bits to next byte boundary | Every padding bit MUST be `0`, else `MALFORMED`. |

All strings MUST be valid UTF-8.

## 4. Bundle Payload & Entropy Layer

If `has_act6f == 1`, the Bundle payload is framed as `[main_len: uvar][comp_main: main_len bytes][sSignal: remaining bytes]` where `sSignal` MUST be non-empty (`MALFORMED` otherwise) and carries 6-bucket Activity-Context Adaptive Carry-Range (`Act6F-Rng`) coded signal columns. Otherwise `comp_main` is the entire Bundle payload.

`comp_main` is decompressed according to `entropy_mode`:

- **`0` (Raw):** `comp_main` is used directly (bounded by host policy / caller cap).
- **`1` (Brotli + `SpecDict-2M`):** Standard RFC 7932 Brotli (`disallow_large_window_size`) using the embedded 2 MiB pure-spec `SpecDict-2M` as a custom raw LZ77 prefix dictionary. Truncated streams, invalid streams, or trailing bytes return `MALFORMED`; outputs exceeding the caller cap or available memory return `LIMIT`.
- **`2` (`LZMA1(lc=0, lp=0, pb=0)` + `SpecDict-2M`):** Raw LZMA1 stream prefixed with canonical ULEB128 `uncompressed_len`, initialized with the full 2 MiB `SpecDict-2M` preset dictionary and `(lc=0, lp=0, pb=0)`. Truncated streams, non-zero trailing range state, or trailing bytes return `MALFORMED`; outputs exceeding the caller cap or available memory return `LIMIT`.

### 4.1 Schemaless Mode (`schema_ver == 0`)

The decompressed `main` bytes are UTF-8 FHIR Bundle JSON, validated per §4.3.

### 4.2 Schema-Typed Mode (`schema_ver ∈ {1=R4, 2=R5}`)

The decompressed `main` stream begins with a 1-byte stream header `hdr` (`bit 0 = split_streams`, `bits 1..4 = nested_col_min_len`, `bits 5..7 = 0` else `UNSUPPORTED`), followed by length-prefixed split substreams (`sStruct`, `sEnums`, `sDates`, `sNums`, `sCols`, `sBinary`, and `sText` last):

- **Schema Core (`FSHM` v1):** Canonical boilerplate-last presence bitmasks, 1-element array elision, required/extensible ValueSet enum indices, and a lossless literal unknown-field escape hatch (preserving any R4/R5/R6/custom extension field verbatim).
- **Typed FHIR Leaves (`L2..L5` + `TPK2`):**
  - Compact internal `Reference` indices and implicit `fullUrl = "resource:" + i`.
  - `L2`: Unified deduplicated 16-byte binary UUIDs (`urn:uuid:` / raw UUIDs).
  - `L3`: `Reference.display` back-reference resolution against target `Patient`/`Practitioner`/`Organization`/`Location`/`Device` resources.
  - `L4`: Rich `CodeableConcept.text` matching against `coding[0].display` (exact, lowercase, trimmed, title-case).
  - `L5`: Schema-typed `_<field>` primitive extensions (`id` + typed `Extension[]`).
  - 33 universal FHIR/HL7 URL roots and prefixes (zero IG-scraped URIs).
  - `TPK2` v2 `Coding` lookup against HL7 THO 7.5.0 (62,508 concepts / 1,254 CodeSystems) with dual `PT + HL7-FSN` hydration and 1-byte reversible case/SNOMED-tag display transforms.
  - Exact binary delta ISO-8601 dates/dateTimes/instants, exact fixed-point decimals, and raw decoded `base64Binary`.
- **`Hybrid-B` Templates (`has_templates == 1`):** Clusters homogeneous `Bundle.entry[]` resources (`minGroupSize >= 4`, choice-separated Jaccard `>= 0.65`) into columnar schema trees with constant folding (`NK_CONST`) and per-column predictors (`raw`, `d1`, `d2`, `damped-d2`, `stride-RLE`, `step-anchor`, `prefix+counter`, `SampledData.data`).
- **Nested Backbone Columnarization (`has_nested_col == 1`):** Columnarizes homogeneous `0..*` BackboneElement arrays with length `>= nested_col_min_len` (`8` by default, strictly excluding `Extension[]`).
- **Signal Entropy (`has_act6f == 1`):** Per-column auto-selection of 6-bucket Activity-Context Adaptive Carry-Range (`Act6F-Rng`) into `sSignal` whenever it beats LZ77/Brotli on residual columns.

`shc_encode` deterministically evaluates `Raw`, `Flat + Brotli-11`, and `Schema[has_templates ∈ {0,1}, has_nested_col ∈ {0,1}, has_act6f ∈ {0,1}] × {Brotli-11 + SpecDict-2M, LZMA1(lc=0) + SpecDict-2M}` and emits the strictly smallest payload.

### 4.3 UTF-8 and JSON Validation

Every decoded Bundle MUST pass strict validation before emission:

1. Valid UTF-8 (`core::str::from_utf8`).
2. Strict RFC 8259 JSON syntax (no unescaped control characters `< 0x20`, valid escape sequences, valid JSON numbers, no trailing tokens).
3. Nesting depth MUST NOT exceed `MAX_JSON_DEPTH = 128`, else return `LIMIT`.
4. The root value MUST be a JSON object containing `"resourceType": "Bundle"` and `"entry": [...]`.
5. Final emitted output (`{"bundle":...}` / `{"shlink":...}` / `{"bundle":...,"shlink":...}`) is bounded by host policy / caller cap and fallible memory allocation (returning `LIMIT` on cap/OOM, never trapping).

## 5. Encoder Pre-Processing (`prepareBundle`)

Before encoding a FHIR `Bundle`, the reference encoder ([`prepare.ts`](prepare.ts)) runs `prepareBundle(bundle, { preserveIds, stripGeneratedNarratives })`:

- **Default (`preserveIds: false`):** Deep-clones the Bundle, assigns `"fullUrl": "resource:" + i` to every entry with a `resource`, removes top-level `entry[i].resource.id` (never mutating `contained[].id`), and recursively rewrites every internal `Reference.reference` string to `"resource:" + targetIndex`. See [`MAPPING.md`](MAPPING.md) for exact resolution rules.
- **Opt-out (`preserveIds: true`):** Deep-clones the Bundle with no mutations to `fullUrl`, `id`, or `reference`.
- **Auto-narrative stripping (`stripGeneratedNarratives: true`):** Strips auto-generated FHIR `Narrative` objects (`status: "generated"` or `"extensions"`) while strictly preserving `"additional"` and `"empty"` narratives.

## 6. Test Vectors

Checked wire-format test vectors live in [`vectors/`](vectors/) and are verified against `fhir-generic.wasm` by `bun run docs:check`:

- [`vectors/minimal-bundle-uncompressed.json`](vectors/minimal-bundle-uncompressed.json) — uncompressed FHIR R4 Bundle (`flags = 0x00`) with `resource:N` rewriting.
- [`vectors/shlink-only.json`](vectors/shlink-only.json) — link-only card (`flags = 0x80`).
- [`vectors/brotli-colfhir-and-errors.json`](vectors/brotli-colfhir-and-errors.json) — v3 Schema + `LZMA1(lc=0)` FHIR R5 Bundle, `preserveIds: true` opt-out, hybrid `{ bundle, shlink }`, v3 Schema + Brotli-11 42-dose childhood immunization Bundle, and negative status-code vectors (`MALFORMED` and `UNSUPPORTED`).
