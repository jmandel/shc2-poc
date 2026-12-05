# Shared Codec Kit Wire Sections (`shc2-codec-kit`)

Standing: Normative · Version 0.2

This specification defines the shared binary wire sections implemented in [`crates/shc2-codec-kit/`](../crates/shc2-codec-kit/) — the unified string pool (`strpool`), the packed embedded link (`shlink`), and canonical bit-stream primitives — along with the `TPK1` terminology pack table identifiers in [`crates/shc2-termpack/`](../crates/shc2-termpack/).

All `shc2-codec-kit` wire modules are `#![no_std]`, zero-float, zero-panic, and `#![forbid(unsafe_code)]`.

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
- `exp`: optional unsigned 64-bit integer (Unix epoch seconds).
- `flag`: optional non-empty UTF-8 string, `<= 16` bytes (`MAX_SHL_FLAG_LEN = 16`).
- `label`: optional non-empty UTF-8 string, `<= 128` bytes (`MAX_SHL_LABEL_LEN = 128`).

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

## 4. Clinical terminology pack (`shc2-termpack`, `TPK1`)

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
