# `fhir-generic` Wire Format

> Standing: Normative · Wire format

This document specifies the exact binary wire format encoded and decoded by `fhir-generic` (registered codec id `0x01`, Rust/C WASM source in [`rust/`](rust/), invoked via `shc_encode` / `shc_decode` in [`src/host.ts`](../../src/host.ts) with optional reference rewriting in [`prepare.ts`](prepare.ts)).

`fhir-generic` is declared **non-canonical** (`canonical: false`): multiple valid encodings (different Zstd compression levels, optional Zstd header fields, or uncompressed JSON) MAY decode to the same FHIR Bundle. Decoders MUST still enforce every structural, bounds, UTF-8, padding, and JSON-syntax rule below.

## 1. Top-Level Framing

A `fhir-generic` codec input payload consists of three parts in order:

```text
+-------------------+------------------------------+------------------------------+
| byte 0: flags     | [optional] bit-packed shlink | [optional] bundle payload    |
| (1 byte)          | (present if has_shlink == 1, | (present if has_bundle == 1, |
|                   |  zero-padded to byte end)    |  all remaining bytes)        |
+-------------------+------------------------------+------------------------------+
```

An empty input (0 bytes) MUST return `MALFORMED`.

## 2. Header Byte (`flags`)

Byte `0` is an 8-bit bitfield:

| Bit(s) | Mask | Name | Semantics |
|---|---|---|---|
| Bit 0 | `0x01` | `has_bundle` | `1` if a FHIR Bundle payload follows; `0` otherwise. |
| Bit 1 | `0x02` | `has_shlink` | `1` if a bit-packed embedded SMART Health Link precedes the Bundle; `0` otherwise. |
| Bit 2 | `0x04` | `raw_uncompressed` | `0` = Bundle payload is a Zstd frame using `fhir112k.dict`; `1` = Bundle payload is raw UTF-8 JSON. |
| Bits 3–7 | `0xF8` | `reserved` | MUST be `0`. |

### Header Validation Rules

1. If `(flags & 0xF8) != 0`, return `UNSUPPORTED`.
2. If `(flags & 0x03) == 0` (neither `has_bundle` nor `has_shlink` is set), return `MALFORMED`.
3. If `raw_uncompressed == 1` and `has_bundle == 0`, return `MALFORMED`.

Valid `flags` byte values are therefore:

| `flags` | Meaning |
|---|---|
| `0x01` | Zstd-compressed FHIR Bundle only |
| `0x02` | Embedded SMART Health Link only (link-only card) |
| `0x03` | Embedded SMART Health Link + Zstd-compressed FHIR Bundle (summary with link) |
| `0x05` | Raw uncompressed UTF-8 FHIR Bundle only |
| `0x07` | Embedded SMART Health Link + raw uncompressed UTF-8 FHIR Bundle |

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

`small_len` encodes a non-negative length as:
- `5` bits `len` if `len < 31`, or
- `5` bits `31` (`0b11111`) followed by canonical ULEB128 `(len - 31)` (each byte written as 8 bits into the bitstream).

All strings MUST be valid UTF-8.

If `has_bundle == 0`, there MUST be zero trailing bytes after the byte-aligned embedded link section, else return `MALFORMED`.

## 4. Bundle Section (`has_bundle == 1`)

When `has_bundle == 1`, all bytes after the header (and after the byte-aligned embedded link section, if present) form the Bundle section. An empty Bundle section MUST return `MALFORMED`.

### 4.1 Raw Uncompressed Mode (`raw_uncompressed == 1`)

- The remaining bytes are the UTF-8 FHIR Bundle JSON directly.
- If the byte length exceeds `MAX_OUTPUT_BYTES` (`16 MiB` = `16,777,216` bytes), return `LIMIT`.

### 4.2 Zstd + Embedded Dictionary Mode (`raw_uncompressed == 0`)

- The remaining bytes MUST be a single valid **RFC 8878 Zstandard frame** compressed with the embedded 112 KiB (`114,688`-byte) trained multi-version FHIR dictionary [`fhir112k.dict`](fhir112k.dict).
- **Dictionary application:** The decoder loads `fhir112k.dict` and applies it unconditionally (`force_dict`) even when the frame omits the 4-byte `Dictionary_ID` field. `fhir-generic.wasm` (`shc_encode`) compresses at level 19 with `ZSTD_c_dictIDFlag = 0`, `ZSTD_c_checksumFlag = 0`, and `ZSTD_c_contentSizeFlag = 0` for minimum frame header overhead (falling back to `raw_uncompressed` only if the minified UTF-8 JSON is strictly smaller than the compressed frame).
- **Strict decompression bounds:**
  - `MAX_WINDOW_BYTES = 4 MiB` (`4,194,304` bytes) — frames requesting a larger window return `LIMIT`.
  - `MAX_OUTPUT_BYTES = 16 MiB` (`16,777,216` bytes) — frames declaring or producing more than `16 MiB` return `LIMIT`.
  - `MAX_BLOCKS = 4,096` — frames containing more than `4,096` Zstd blocks return `LIMIT`.
  - Any corrupt frame, truncated block, or trailing byte after the end of the single Zstd frame returns `MALFORMED`.

### 4.3 UTF-8 and JSON Validation

Both uncompressed and Zstd-decompressed Bundle bytes MUST pass strict validation before emission:

1. Valid UTF-8 (`core::str::from_utf8`).
2. Leading and trailing ASCII JSON whitespace (`0x20`, `0x09`, `0x0D`, `0x0A`) is trimmed.
3. Strict RFC 8259 JSON syntax (no unescaped control characters `< 0x20`, valid escape sequences and `\uXXXX` hex digits, valid JSON numbers, no trailing tokens after the root value).
4. Nesting depth MUST NOT exceed `MAX_JSON_DEPTH = 128`, else return `LIMIT`.
5. The root value MUST be a JSON object containing:
   - `"resourceType": "Bundle"` (exact unescaped string key and value), and
   - `"entry": [...]` (exact unescaped string key whose value is a JSON array).
6. Final emitted output (the `{"bundle":...}` or `{"bundle":...,"shlink":...}` card-contents envelope) MUST NOT exceed `MAX_OUTPUT_BYTES` (`16 MiB`), else return `LIMIT`.

## 5. Encoder Pre-Processing (`prepareBundle`)

Before serializing and compressing a FHIR `Bundle`, the reference encoder ([`prepare.ts`](prepare.ts)) runs `prepareBundle(bundle, { preserveIds })`:

- **Default (`preserveIds: false`):** Deep-clones the Bundle, assigns `"fullUrl": "resource:" + i` to every entry with a `resource`, removes top-level `entry[i].resource.id` (never mutating `contained[].id`), and recursively rewrites every internal `Reference.reference` string to `"resource:" + targetIndex`. See [`MAPPING.md`](MAPPING.md) for exact resolution rules.
- **Opt-out (`preserveIds: true`):** Deep-clones the Bundle with no mutations to `fullUrl`, `id`, or `reference`.

Note that `prepareBundle` is an encoder-side transform; the WASM decoder returns the exact validated Bundle JSON that was encoded.

## 6. Test Vectors

Checked wire-format test vectors live in [`vectors/`](vectors/) and are verified against `fhir-generic.wasm` by `bun run docs:check`:

- [`vectors/minimal-bundle-uncompressed.json`](vectors/minimal-bundle-uncompressed.json) — uncompressed FHIR R4 Bundle (`flags = 0x05`) with `resource:N` rewriting.
- [`vectors/shlink-only.json`](vectors/shlink-only.json) — link-only card (`flags = 0x02`).
- [`vectors/zstd-hybrid-and-errors.json`](vectors/zstd-hybrid-and-errors.json) — Zstd-compressed FHIR R5 Bundle (`flags = 0x01`), `preserveIds: true` opt-out (`flags = 0x01`), summary with link (`flags = 0x03`), and negative status-code vectors (`MALFORMED` and `UNSUPPORTED`).
