# Shared Codec Kit (`shc2-codec-kit`)

Standing: Normative

This specification defines the shared building blocks implemented in [`crates/shc2-codec-kit/`](../crates/shc2-codec-kit/) — the unified string pool (`strpool`), packed embedded link (`shlink`), canonical bit-stream primitives (`bits`), strict closed FHIR R4 bundle parser and emitter (`fhir_bundle`), and `CODEC-ABI v0.2` WebAssembly export macro (`wasm_abi`) — along with the `TPK1` terminology pack table identifiers in [`crates/shc2-termpack/`](../crates/shc2-termpack/).

All wire, parsing, JSON, and FHIR modules in `shc2-codec-kit` are `#![no_std]`, zero-float, zero-panic, and enforce `#![forbid(unsafe_code)]`. Only `wasm_abi.rs` contains minimal `unsafe` linear-memory shims for the `CODEC-ABI v0.2` exports (Section 5).

## 1. Unified string pool (`strpool`)

Reference implementation: [`crates/shc2-codec-kit/src/strpool.rs`](../crates/shc2-codec-kit/src/strpool.rs) and [`deflate.rs`](../crates/shc2-codec-kit/src/deflate.rs).

### 1.1 Placement and semantics

A codec using `strpool` places a byte-aligned string pool directly after its version header and before its structured bit-stream:

```text
[version (1 B)] [pool_section] [structured_bits]
```

The uncompressed pool is a concatenation of zero or more **NUL-terminated UTF-8 strings** (`s_0 || 0x00 || s_1 || 0x00 || ...`):

- Every string MUST be valid UTF-8 and MUST NOT contain an embedded `0x00` byte.
- A non-empty uncompressed pool MUST end with `0x00`.
- During structured decoding, strings are pulled sequentially in exact deterministic field order (`StrPoolReader::next()`).
- At the end of decoding, every byte of the decoded pool MUST have been consumed (`StrPoolReader::finish()`); unconsumed trailing strings MUST be rejected as `MALFORMED`.

### 1.2 Section framing

```text
Empty pool:
  0x00                                                (1 byte total; 0 strings)

Non-empty pool (encoded byte length 1..62):
  (mode << 6) | len                                   (1 byte header)
  || encoded_pool[len]

Non-empty pool (encoded byte length >= 63):
  (mode << 6) | 63                                    (1 byte lead)
  || canonical_uleb128(len - 63)                      (1..10 bytes)
  || encoded_pool[len]
```

| `mode` (bits 7..6) | Name | Decoding rule |
|---|---|---|
| `0` (`0b00`) | **Raw** | `encoded_pool` is copied directly as the `\0`-terminated UTF-8 sequence. `len == 0` (`hdr == 0x00`) is the empty pool. |
| `1` (`0b01`) | **Static canonical Huffman** | Order-0 canonical Huffman over 257 symbols (`0..=255` + `EOF = 256`), MSB-first, using the held-out code-length table `HUFF_LENGTHS` (all lengths in `1..=15`, exact Kraft sum `2^15 = 32,768`). Trailing bits in the final byte MUST be zero; any non-zero padding bit, invalid code, truncated stream, or trailing byte after `EOF` MUST be rejected as `MALFORMED`. |
| `2` (`0b10`) | **Deterministic RFC 1951 raw DEFLATE** | Strict raw DEFLATE (`inflate_raw_exact`) with the codec's declared `PoolProfile` preset dictionary (Section 1.3). Non-zero padding bits in stored blocks or after the final block, and any trailing unconsumed bytes, MUST be rejected as `MALFORMED`. If the codec's profile is `HuffOnly`, mode `2` MUST be rejected as `UNSUPPORTED`. |
| `3` (`0b11`) | **Reserved** | MUST be rejected as `UNSUPPORTED`. |

Additional header validation rules:

- `low6 == 0` with `mode != 0` (`0x40`, `0x80`) MUST be rejected as `MALFORMED`.
- When `low6 == 63`, `extra` MUST be a canonical ULEB128 integer; non-canonical varints or truncated pool bytes MUST be rejected as `MALFORMED`.

### 1.3 Compression profiles and preset dictionaries

Each codec selects one fixed `PoolProfile` at compile time:

| Profile | Permitted modes | Preset dictionary |
|---|---|---|
| `HuffOnly` | Raw (`0`), Huffman (`1`) | None (smallest WASM footprint; rejects mode `2` as `UNSUPPORTED`). |
| `DeflateNoDict` | Raw (`0`), Huffman (`1`), DEFLATE (`2`) | Empty (`&[]`). |
| `Deflate8k` | Raw (`0`), Huffman (`1`), DEFLATE (`2`) | 8,192-byte held-out clinical dictionary (`CLINICAL_DICT_8K_DEFLATED`, inflated into scratch at decode time). |
| `Deflate32k` | Raw (`0`), Huffman (`1`), DEFLATE (`2`) | 32,768-byte held-out clinical dictionary (`CLINICAL_DICT_32K_DEFLATED`, inflated into scratch at decode time). |

Both `HUFF_LENGTHS` and the 8 KiB / 32 KiB clinical dictionaries are trained strictly on held-out external clinical FHIR text (`tools/build-strpool-tables.ts`) with zero leakage from repository codec examples.

### 1.4 Canonical encoder mode selection

For a non-empty pool, `StrPoolWriter::encode_best()` evaluates every mode enabled by its `PoolProfile` and selects the encoding with the **strictly smallest** encoded byte length. Ties preserve the lower mode number (`raw` < `Huffman` < `DEFLATE`).

For mode `2`, `deflate_raw_with_dict()` runs deterministic integer-only LZ77 (32 KiB window + preset dictionary, lazy matching) and selects the strictly smallest RFC 1951 block encoding among Stored (`BTYPE=00`), Fixed Huffman (`BTYPE=01`), and Dynamic Huffman (`BTYPE=10`).

## 2. Packed embedded link (`shlink`)

Reference implementation: [`crates/shc2-codec-kit/src/shlink.rs`](../crates/shc2-codec-kit/src/shlink.rs).

An embedded SMART Health Link (`{ url, key, exp?, flag?, label? }`) is bit-packed in either **pooled** form (`encode_shlink_pooled` / `decode_shlink_pooled`, used by all pooled domain codecs) or **unpooled** bit-stream form (`encode_shlink` / `decode_shlink`).

### 2.1 Field limits and key canonicalization

- `url`: non-empty UTF-8 string, `<= 512` bytes (`MAX_SHL_URL_LEN = 512`).
- `key`: 43-character unpadded base64url encoding of exactly **32 raw bytes** (256 bits). On parse/encode, the bottom 2 bits of character index 42 MUST be zero (canonical base64url); non-canonical trailing bits MUST be rejected as `MALFORMED`.
- `exp`: optional non-negative integer `<= 2^53 - 1` (`MAX_SHL_EXP = 9_007_199_254_740_991`, Unix epoch seconds). Values exceeding `MAX_SHL_EXP` MUST be rejected as `MALFORMED`.
- `flag`: optional non-empty UTF-8 string, `<= 16` bytes (`MAX_SHL_FLAG_LEN = 16`).
- `label`: optional non-empty UTF-8 string, `<= 128` bytes (`MAX_SHL_LABEL_LEN = 128`).
- `v`: optional input-only SMART Health Links protocol version field. Encoders accept `"v": 1` or `"v": null` (rejecting any other value as `MALFORMED`) and canonically omit `"v"` on decode (Section 2.3).

### 2.2 Exact bit layout (pooled form)

In pooled form, text fields (`url` body, custom `flag`, `label`) are routed sequentially into `strpool`, while the high-entropy random 32-byte `key` is **always** written directly into the structured bit-stream **outside** `strpool` so random key bytes never pollute text compression statistics:

| Order | Structured bit-stream | String pool (`strpool`) | Rule |
|---:|---|---|---|
| 1 | `is_https` (1 bit) | `url_body` (1 string) | If `is_https == 1`, `url` starts with `"https://"` and `url_body` is the non-empty remainder (`<= 504` B). If `0`, `url_body` is the full non-empty `url` (`<= 512` B). |
| 2 | `key` (256 bits = 32 raw bytes, MSB-first per byte) | *(never pooled)* | Raw 32-byte AES-256-GCM key. |
| 3 | `has_exp` (1 bit), `has_flag` (1 bit), `has_label` (1 bit) | — | Presence flags for optional fields. |
| 4 | If `has_exp`: `exp` (canonical ULEB128, written 8 bits per byte) | — | Unix timestamp in seconds. |
| 5 | If `has_flag`: `flag_code` (2 bits) | If `flag_code == 3`: `flag` (1 string, `1..16` B) | `0` = `"L"`, `1` = `"P"`, `2` = `"LP"`, `3` = custom flag string. |
| 6 | — | If `has_label`: `label` (1 string, `1..128` B) | Human-readable label. |

In unpooled form (`encode_shlink` / `decode_shlink`), the bit layout is identical except each string that would go to `strpool` is written inline in the bit-stream as a length-prefixed UTF-8 string.

### 2.3 Canonical JSON emission

`emit_shlink_json()` emits minified JSON with keys in exact fixed order:

```json
{"url":"...","key":"..."[,"exp":...][,"flag":"..."][,"label":"..."]}
```

## 3. Canonical bit-stream primitives (`bits.rs`)

- **Bit order:** MSB-first within each byte (`bit_pos = 0` is bit `7` = `0x80`). Trailing unused bits in the final byte of a bit-stream MUST be zero on decode.
- **Zigzag encoding** for signed 64-bit integers: `encode(v) = ((v << 1) ^ (v >> 63)) as u64`; `decode(u) = ((u >> 1) as i64) ^ (-((u & 1) as i64))`.
- **Small lengths (`write_small_len`):** 5-bit value `0..30` for lengths `< 31`; value `31` followed by canonical ULEB128 `len - 31`.

## 4. Strict closed FHIR R4 bundle parser & emitter (`fhir_bundle.rs`)

Reference implementation: [`crates/shc2-codec-kit/src/fhir_bundle.rs`](../crates/shc2-codec-kit/src/fhir_bundle.rs). Enforces `#![no_std]`, zero-float, zero-panic, and `#[forbid(unsafe_code)]`.

### 4.1 Arena-backed zero-float JSON DOM (`JsonDoc`)

`JsonDoc::parse()` parses UTF-8 JSON into contiguous arena slices (`nodes`, `fields`, `elems`, `pool`) backed by `Mem`/`Buf`/`Av` without a heap allocator or floating-point instructions:

- Stores numeric literals as exact `Decimal` values alongside raw ASCII slices.
- Enforces bounded nesting (`MAX_JSON_DEPTH`), bounded node count (`MAX_DOC_NODES = 524_288`), bounded string length (`MAX_JSON_STR_LEN = 262_144`), and bounded object key length (`MAX_JSON_KEY_LEN = 128`).
- Rejects invalid UTF-8, duplicate object keys at any nesting depth, malformed RFC 8259 numbers, and trailing non-whitespace tokens with `MALFORMED` (or `LIMIT` on bound exhaustion).

### 4.2 Universal card-contents envelope helpers

- **`parse_card_input()`** validates and parses `{ "bundle"?: Bundle, "shlink"?: EmbeddedLink }` into `CardInput` (`BundleOnly`, `BundleAndShlink`, or `ShlinkOnly`). It rejects non-object roots, empty `{}`, unknown top-level keys, bare top-level `{ "resourceType": "Bundle", ... }` objects, and link-only inputs when `allow_shlink_only` is `false`.
- **`emit_card_contents()`**, **`wrap_decoded_card_contents()`**, and **`emit_card_contents_with_shl()`** emit deterministic minified `{ "bundle": ..., "shlink"?: ... }` or `{ "shlink": ... }` UTF-8 JSON conforming to [`spec/codec-abi.md`](codec-abi.md#4-card-contents-contract).

### 4.3 Closed-object allowlists & primitive extension guards

- **`check_keys()`** enforces an exact allowed key list on any JSON object, rejecting every unpermitted key with `MALFORMED`.
- **`check_no_unexpected_primitive_exts()`** rejects any FHIR primitive extension key (`_*`) not explicitly permitted by the codec's closed profile.
- **`check_domain_resource_closed()`** validates `resourceType`, closed key allowlists, `meta` (`check_meta()`), generated `text` narratives (`check_generated_narrative()`), and primitive extension guards across every FHIR `DomainResource`.

### 4.4 `Bundle.entry[]` reference indexing & provenance constants

- **`parse_bundle_envelope()`** validates `Bundle` framing (bounded by `MAX_BUNDLE_ENTRIES = 8_192`), builds an index over every `Bundle.entry[]` by `fullUrl` and `ResourceType/id`, and resolves internal references deterministically.
- **Derived provenance constants:** `CODEC_PROVENANCE_SYSTEM` (`https://lab.smarthealth.cards/CodeSystem/codec-provenance`) and `CODEC_DERIVED_CODE` (`codec-derived`), inspected via `is_codec_derived()` and `has_profile()`.
- **Data absent reason:** `DAR_EXTENSION_URL` (`http://hl7.org/fhir/StructureDefinition/data-absent-reason`), validated via `is_dar_unknown_ext()` and `check_dar_unknown_ext()`.

### 4.5 Strict FHIR R4 datatype parsers

`fhir_bundle.rs` provides closed, zero-float parsers for common FHIR R4 datatypes — `parse_reference`, `parse_reference_with_display`, `parse_reference_or_dar`, `parse_identifier`, `parse_identifier_full`, `parse_human_name`, `parse_coding`, `parse_codeable_concept`, `parse_single_code_cc`, `parse_period`, `parse_annotation`, `parse_quantity_raw`, `parse_contact_point`, and `parse_address` — refusing unknown keys, unpermitted extensions, or malformed values with `MALFORMED`.

## 5. WebAssembly ABI export macro (`wasm_abi.rs`)

Reference implementation: [`crates/shc2-codec-kit/src/wasm_abi.rs`](../crates/shc2-codec-kit/src/wasm_abi.rs).

- **`export_shc_codec!`** generates the required `CODEC-ABI v0.2` exports (`shc_alloc`, `shc_decode`, optional `shc_encode`, optional `shc_info`), a bounded 8-byte-aligned linear-memory bump `Arena` enforcing the codec's declared `max_pages` ceiling, input-buffer ownership verification (requiring `shc_decode` and `shc_encode` to receive the buffer allocated by `shc_alloc`), and a link-time zero-panic guard (`#[panic_handler]` referencing an unresolved external symbol `shc_codec_panic_is_reachable`, causing any reachable panic path to fail the static zero-import audit).
- **Unsafe isolation:** `wasm_abi.rs` is the **sole** module in `shc2-codec-kit` permitted to use `unsafe` (strictly for the raw linear-memory slice shims and panic-guard extern). Every wire, JSON, FHIR, and clinical module in `shc2-codec-kit` enforces `#[forbid(unsafe_code)]`.

## 6. Clinical terminology pack (`shc2-termpack`, `TPK1`)

Codecs embedding compressed standard code tables (such as `ips-full`) use `crates/shc2-termpack` (`TPK1` block-compressed binary format with O(log B) block lookup, Verhoeff check digits for SNOMED CT, Luhn check digits for LOINC, and raw DEFLATE blocks via `shc2-codec-kit::deflate`).

Canonical `TPK1` table IDs:

| Table ID | CodeSystem URI |
|---:|---|
| `0` | `http://snomed.info/sct` |
| `1` | `http://loinc.org` |
| `2` | `http://www.nlm.nih.gov/research/umls/rxnorm` |
| `3` | `http://hl7.org/fhir/sid/icd-10-cm` |
| `4` | `http://www.whocc.no/atc` |
| `5` | `http://standardterms.edqm.eu` |
| `6` | `http://unitsofmeasure.org` |
| `7` | `http://hl7.org/fhir/sid/cvx` |
| `8` | `http://www.cms.gov/Medicare/Coding/HCPCSReleaseCodeSets` |
| `9` | `http://hl7.org/fhir/uv/ips/CodeSystem/absent-unknown-uv-ips` |
