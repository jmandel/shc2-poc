# `fhir-generic` Wire Format (v2)

> Standing: Normative · Wire format

This document specifies the exact binary wire format encoded and decoded by `fhir-generic` v2 (registered codec id `0x01`, pure-Rust WASM source in [`rust/`](rust/), invoked via `shc_encode` / `shc_decode` in [`src/host.ts`](../../src/host.ts) with optional reference rewriting and generated-narrative stripping in [`prepare.ts`](prepare.ts)).

`fhir-generic` is declared **non-canonical** (`canonical: false`): multiple valid encodings (Flat JSON vs. `ColFHIR-v2`, different Brotli compression levels, or uncompressed JSON) MAY decode to the same FHIR Bundle. Decoders MUST still enforce every structural, bounds, UTF-8, padding, and JSON-syntax rule below.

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
| Bit 2 | `0x04` | `raw_uncompressed` | `0` = Bundle payload is Brotli-compressed with `fhir112k.dict`; `1` = Bundle payload is raw UTF-8 JSON. |
| Bit 3 | `0x08` | `colfhir_v2` | `0` = Flat UTF-8 JSON; `1` = `ColFHIR-v2` columnar+DAG+predictive container inside Brotli + `fhir112k.dict`. |
| Bits 4–7 | `0xF0` | `reserved` | MUST be `0`. |

### Header Validation Rules

1. If `(flags & 0xF0) != 0`, return `UNSUPPORTED`.
2. If `(flags & 0x03) == 0` (neither `has_bundle` nor `has_shlink` is set), return `MALFORMED`.
3. If `(raw_uncompressed == 1 || colfhir_v2 == 1)` and `has_bundle == 0`, return `MALFORMED`.
4. If `raw_uncompressed == 1` and `colfhir_v2 == 1`, return `MALFORMED`.

Valid `flags` byte values are therefore:

| `flags` | Meaning |
|---|---|
| `0x01` | Flat JSON + Brotli + `fhir112k.dict` FHIR Bundle only |
| `0x02` | Embedded SMART Health Link only (link-only card) |
| `0x03` | Embedded SMART Health Link + Flat JSON + Brotli + `fhir112k.dict` FHIR Bundle |
| `0x05` | Raw uncompressed UTF-8 FHIR Bundle only |
| `0x07` | Embedded SMART Health Link + raw uncompressed UTF-8 FHIR Bundle |
| `0x09` | `ColFHIR-v2` + Brotli + `fhir112k.dict` FHIR Bundle only |
| `0x0B` | Embedded SMART Health Link + `ColFHIR-v2` + Brotli + `fhir112k.dict` FHIR Bundle |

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

### 4.2 Flat JSON + Brotli + Embedded Dictionary Mode (`raw_uncompressed == 0`, `colfhir_v2 == 0`)

- The remaining bytes MUST be a single valid **RFC 7932 Brotli** stream compressed with the embedded 112 KiB (`114,688`-byte) trained multi-version FHIR dictionary [`fhir112k.dict`](fhir112k.dict) applied as a custom raw LZ77 prefix dictionary.
- **Strict decompression bounds:**
  - Standard RFC 7932 window only (`disallow_large_window_size`).
  - `MAX_OUTPUT_BYTES = 16 MiB` (`16,777,216` bytes) — streams producing more than `16 MiB` return `LIMIT`.
  - Any corrupt stream, truncated stream, or trailing byte after `ResultSuccess` returns `MALFORMED`.

### 4.3 `ColFHIR-v2` Predictive Columnar Mode (`raw_uncompressed == 0`, `colfhir_v2 == 1`)

- The remaining bytes decompress via Brotli + `fhir112k.dict` (same strict bounds as §4.2) into a single-stream `ColFHIR-v2` container:
  `[struct_len: uvar][struct_bytes][text_len: uvar][text_bytes]` (zero trailing bytes).
- `struct_bytes` begins with magic `0x43` (`'C'`), version `0x04`, `num_subtrees: uvar`, followed by:
  1. **Key table** (`0` -> literal text in `text_bytes`; `1..=230` -> static FHIR key dictionary).
  2. **Array-element context parent map** (`M` parent context IDs).
  3. **Frequency-sorted object shape table** (key-ID lists preserving exact JSON key order).
  4. **Global UTF-8 string pool** (in `text_bytes`).
  5. **Typed columns** (`mask` over 7 JSON kinds: `null`, `bool`, `num`, `str`, `obj`, `arr`, `subtree`):
     - **Numbers:** `0` = uniform, `1` = exact scaled integer (`scale` `0..=6`) + predictive `IntSeries`, `2` = integer `IntSeries` + raw JSON exceptions (e.g. mixed integer/decimal timeseries), `3` = raw validated JSON number strings.
     - **Strings:** `0` = uniform, `1` = local slot dictionary + RLE/uvar indices, `2` = exact ISO-8601 date/time templates + predictive `IntSeries` epochs, `3` = prefix + optional zero-pad width (`0..=13`) + predictive `IntSeries` counter (e.g. `resource:N`, `obs-0001`), `4` = space-separated numeric-series strings (e.g. `SampledData.data`) as scaled predictive `IntSeries`, `5` = general (literal / global-ref / bitmask), `6` = exact lossless Base64 binary.
     - **Predictive `IntSeries`:** 1-byte predictor tag (`0` = raw, `1` = delta-1, `2` = delta-2 `2*p1 - p2`, `3` = damped linear `p1 + ((p1 - p2) >> 1)`, `4` = stride-2 delta `x[i] - x[i-2]`, `5` = stride-3 delta `x[i] - x[i-3]`) followed by ZigZag ULEB128 residuals.
- **Strict decoder caps:** `MAX_COLFHIR_COLS = 65,536`, `MAX_COLFHIR_SHAPES = 65,536`, `MAX_COLFHIR_SUBTREES = 131,072`, `MAX_COLFHIR_ITEMS = 2,000,000`, `MAX_JSON_DEPTH = 128`, `MAX_OUTPUT_BYTES = 16 MiB` (enforced across DAG subtree expansion to prevent exponential bombs), and exact consumption of all stream bytes and column cursors.
- `fhir-generic.wasm` (`shc_encode`) automatically selects the strictly smallest payload among `Raw`, `Flat + Brotli-11D`, and `ColFHIR-v2 + Brotli-11D`.

### 4.4 UTF-8 and JSON Validation

Every decoded Bundle (Raw, Flat Brotli, or `ColFHIR-v2`) MUST pass strict validation before emission:

1. Valid UTF-8 (`core::str::from_utf8`).
2. Leading and trailing ASCII JSON whitespace (`0x20`, `0x09`, `0x0D`, `0x0A`) is trimmed.
3. Strict RFC 8259 JSON syntax (no unescaped control characters `< 0x20`, valid escape sequences and `\uXXXX` hex digits, valid JSON numbers, no trailing tokens after the root value).
4. Nesting depth MUST NOT exceed `MAX_JSON_DEPTH = 128`, else return `LIMIT`.
5. The root value MUST be a JSON object containing:
   - `"resourceType": "Bundle"` (exact unescaped string key and value), and
   - `"entry": [...]` (exact unescaped string key whose value is a JSON array).
6. Final emitted output (the `{"bundle":...}` or `{"bundle":...,"shlink":...}` card-contents envelope) MUST NOT exceed `MAX_OUTPUT_BYTES` (`16 MiB`), else return `LIMIT`.

## 5. Encoder Pre-Processing (`prepareBundle`)

Before serializing and compressing a FHIR `Bundle`, the reference encoder ([`prepare.ts`](prepare.ts)) runs `prepareBundle(bundle, { preserveIds, stripGeneratedNarratives })`:

- **Default (`preserveIds: false`):** Deep-clones the Bundle, assigns `"fullUrl": "resource:" + i` to every entry with a `resource`, removes top-level `entry[i].resource.id` (never mutating `contained[].id`), and recursively rewrites every internal `Reference.reference` string to `"resource:" + targetIndex`. See [`MAPPING.md`](MAPPING.md) for exact resolution rules.
- **Opt-out (`preserveIds: true`):** Deep-clones the Bundle with no mutations to `fullUrl`, `id`, or `reference`.
- **Auto-narrative stripping (`stripGeneratedNarratives: true`):** Strips auto-generated FHIR `Narrative` objects (`status: "generated"` or `"extensions"`, per `http://hl7.org/fhir/narrative-status`) while strictly preserving `"additional"` and `"empty"` narratives.

Note that `prepareBundle` is an encoder-side transform; the WASM decoder returns the exact validated Bundle JSON that was encoded.

## 6. Test Vectors

Checked wire-format test vectors live in [`vectors/`](vectors/) and are verified against `fhir-generic.wasm` by `bun run docs:check`:

- [`vectors/minimal-bundle-uncompressed.json`](vectors/minimal-bundle-uncompressed.json) — uncompressed FHIR R4 Bundle (`flags = 0x05`) with `resource:N` rewriting.
- [`vectors/shlink-only.json`](vectors/shlink-only.json) — link-only card (`flags = 0x02`).
- [`vectors/brotli-colfhir-and-errors.json`](vectors/brotli-colfhir-and-errors.json) — Flat Brotli-11+dict FHIR R5 Bundle (`flags = 0x01`), `preserveIds: true` opt-out (`flags = 0x01`), summary with link (`flags = 0x03`), `ColFHIR-v2` 42-dose immunization Bundle (`flags = 0x09`), and negative status-code vectors (`MALFORMED` and `UNSUPPORTED`).
