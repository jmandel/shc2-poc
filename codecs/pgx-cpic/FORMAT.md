# `pgx-cpic` Wire Format

> Standing: Normative · Wire format

This document specifies the canonical binary payload encoded by `shc_encode` and decoded by `shc_decode` for `pgx-cpic` (source: `rust/core/src/wire.rs`, `cpic.rs`, `util.rs`).

## 1. Top-Level Layout & Bounds

Every valid `pgx-cpic` codec input is a non-empty byte sequence of length `1..=4096` bytes (`0` bytes returns `MALFORMED`; `> 4096` bytes returns `LIMIT`):

```text
[header: 1 byte][strpool section][structured bytes]
```

Multi-byte fixed integers (`u16`) are little-endian. Varints use canonical unsigned LEB128 (shortest form). Calendar dates (`DiagnosticReport.effectiveDateTime` wire field `test_days`, `Patient.birthDate` wire field `birth_days`) are `u16` LE day offsets since `1900-01-01` (`0..=65535`, covering `1900-01-01..=2079-06-06`).

## 2. Header Byte (Byte 0)

| Bits | Mask | Field | Meaning |
|---|---|---|---|
| `7..5` | `0xE0` | `version` | Must be `0`; any non-zero value (`1..=7`) returns `UNSUPPORTED`. |
| `4` | `0x10` | `has_shlink` | `1` if an embedded SMART Health Link is present. |
| `3` | `0x08` | `has_lab` | `1` if a performing `Organization` (`Organization.name`) is present. |
| `2` | `0x04` | `has_birth_date` | `1` if `Patient.birthDate` is present. |
| `1` | `0x02` | `has_given` | `1` if `Patient.name[0].given[]` is present (`1..=8` strings). |
| `0` | `0x01` | `has_family` | `1` if `Patient.name[0].family` is present. |

## 3. String Pool Section (`shc2-codec-kit::strpool`)

Immediately after Byte 0 is a byte-aligned `shc2-codec-kit::strpool` section using profile `PoolProfile::Deflate8k` (`MAX_STR_POOL_BYTES = 4096` bytes):

- `0x00`: empty pool (`0` strings).
- Non-empty lead byte `(mode << 6) | low6`: `mode = 0` (raw `\0`-terminated UTF-8), `mode = 1` (static order-0 canonical Huffman, 257 symbols, MSB-first), `mode = 2` (RFC 1951 raw DEFLATE + 8 KiB clinical dict), `mode = 3` (`UNSUPPORTED`). `low6 == 0` with `mode != 0` returns `MALFORMED`; `low6 == 63` is followed by canonical ULEB128 `extra` (`len = 63 + extra`).

Strings are pushed and pulled sequentially in exact canonical order (every text string must be non-empty valid UTF-8 with no ASCII control characters):

1. **Escape diplotype strings** (`Observation.valueCodeableConcept.text`) — in ascending gene index order `0..=13` for every tested built-in gene whose bit-packed code equals `GENES[i].escape_code` (`1..=64` B each). Must NOT match any built-in diplotype string for that gene (`MALFORMED` if duplicated).
2. **Custom escaped gene strings** (`LOINC#48018-6` component `CodeableConcept` + `Observation.valueCodeableConcept.text`) — when `(gene_mask & 0x8000) != 0`, for each custom gene `0..custom_count-1`: per coding `0..ncodings` present `system` (`1..=128` B), `code` (`1..=64` B), `display` (`1..=128` B), optional `text` (`1..=128` B), followed by `diplotype` (`1..=64` B).
3. **`Patient.name[0].family`** — when `has_family == 1` (`1..=128` B).
4. **`Patient.name[0].given[0..given_len]`** — when `has_given == 1` (`1..=8` strings, each `1..=64` B).
5. **`Organization.name`** — when `has_lab == 1` (`1..=128` B).
6. **`shlink.url` body** — when `has_shlink == 1`: if `SHL_FLAG_HTTPS` is set, the suffix after `"https://"` (`1..=504` B); otherwise the full URL (`1..=512` B; a literal `"https://"` prefix with `SHL_FLAG_HTTPS == 0` returns `MALFORMED`).
7. **`shlink.flag`** — when `has_shlink == 1`, `SHL_FLAG_FLAG` is set, and `flag_kind == 3` (`1..=16` B; `"L"`, `"P"`, and `"LP"` return `MALFORMED`).
8. **`shlink.label`** — when `has_shlink == 1` and `SHL_FLAG_LABEL` is set (`1..=80` B).

`shlink.key` is **never** placed in the string pool. After decoding structured fields, `str_pool.finish()` rejects any unconsumed bytes as `MALFORMED`.

## 4. Structured Bytes

Immediately following the string pool section (minimum 4 bytes):

1. **`test_days` (`u16` LE):** days since `1900-01-01`.
2. **`gene_mask` (`u16` LE):** 14-bit built-in gene presence mask (bits `0..=13`) plus bit `15` (`0x8000`) = `has_custom_genes`. Must be non-zero (`(gene_mask & 0x3FFF) != 0` or `has_custom_genes == 1`); reserved bit `14` (`0x4000`) must be `0` (`MALFORMED` otherwise).
3. **Bit-packed diplotype indices (LSB-first, zero-padded to byte boundary; 0 bytes when `(gene_mask & 0x3FFF) == 0`):**
   For each `i` in `0..=13` where `((gene_mask >> i) & 1) != 0`, write/read `GENES[i].bits` bits LSB-first into/from the byte stream:

   | Index `i` | Gene | `bits` | Built-in Codes | `escape_code` |
   |---:|---|---:|---|---:|
   | `0` | `CYP2C19` | `4` | `0..=14` | `15` |
   | `1` | `CYP2D6` | `5` | `0..=30` | `31` |
   | `2` | `CYP2C9` | `4` | `0..=14` | `15` |
   | `3` | `VKORC1` | `2` | `0..=2` | `3` |
   | `4` | `SLCO1B1` | `4` | `0..=14` | `15` |
   | `5` | `DPYD` | `4` | `0..=14` | `15` |
   | `6` | `TPMT` | `4` | `0..=14` | `15` |
   | `7` | `NUDT15` | `3` | `0..=6` | `7` |
   | `8` | `UGT1A1` | `3` | `0..=6` | `7` |
   | `9` | `CYP3A5` | `3` | `0..=6` | `7` |
   | `10` | `HLA-B*57:01` | `2` | `0..=1` | `2` (`3` invalid) |
   | `11` | `HLA-B*58:01` | `2` | `0..=1` | `2` (`3` invalid) |
   | `12` | `HLA-B*15:02` | `2` | `0..=1` | `2` (`3` invalid) |
   | `13` | `G6PD` | `2` | `0..=2` | `3` |

   Any code not in `0..diplotypes.len()` and not equal to `escape_code` (for example, `3` for an `HLA-B` locus) returns `MALFORMED`. Any non-zero padding bits in the final byte of the bit-packed region return `MALFORMED`.
4. **Custom escaped genes (`(gene_mask & 0x8000) != 0`):**
   - `custom_count` (`u8`, `1..=16`).
   - For each custom gene `0..custom_count-1`:
     - `cc_hdr` (`u8`): bits `2..0` = `ncodings` (`0..=4`), bit `3` = `has_text`, bits `7..4` = `0` (reserved). Rejects `ncodings > 4` or `ncodings == 0 && !has_text`.
     - For each coding `0..ncodings`: `c_flags` (`u8`, bit `0` = `has_system`, bit `1` = `has_code`, bit `2` = `has_display`, bits `7..3` = `0`; `0` invalid), pulling present strings from `strpool`.
     - If `has_text == 1`: pulls `text` from `strpool`.
     - Pulls `diplotype` (`1..=64` B) from `strpool`.
     - Canonical duplicates of any of the 14 built-in genes and duplicate custom `CodeableConcept` genes return `MALFORMED`.
5. **Optional `given_len` (`has_given == 1`):** `u8` in `1..=8` (the `given_len` strings are pulled from the string pool).
6. **Optional `birth_days` (`has_birth_date == 1`):** `u16` LE days since `1900-01-01`.
7. **Optional Embedded Link (`has_shlink == 1`):**
   - `sflags` (`u8`):
     - Bit `0` (`0x01`): `has_exp`.
     - Bit `1` (`0x02`): `has_flag`.
     - Bit `2` (`0x04`): `has_label`.
     - Bit `3` (`0x08`): `raw_key32` (`1` when `shlink.key` is a canonical 43-character unpadded base64url encoding of 32 bytes).
     - Bit `4` (`0x10`): `is_https` (`1` when `shlink.url` starts with `"https://"` and has at least one trailing byte).
     - Bits `6..5` (`0x60`): `flag_kind` when `has_flag == 1`: `0` = `"L"`, `1` = `"P"`, `2` = `"LP"`, `3` = custom flag pulled from string pool. Must be `0` when `has_flag == 0`.
     - Bit `7` (`0x80`): reserved (`0`).
   - **Key bytes (outside the string pool):**
     - If `raw_key32 == 1`: 32 raw bytes directly in the structured stream (re-encoded to canonical 43-char base64url on decode).
     - If `raw_key32 == 0`: `klen` (`u8`, `1..=64`) followed by `klen` UTF-8 bytes; rejected as `MALFORMED` if decodable as a 32-byte base64url key.
   - **Optional `exp` (`has_exp == 1`):** canonical ULEB128 (`<= 2^53 - 1`).
8. **End of input:** zero trailing bytes may remain (`MALFORMED` otherwise).

## 5. Canonicality

After decoding the `Panel`, `decode_wire` re-encodes it with `encode_wire` and verifies exact byte equality with the input. Any non-optimal string pool mode, non-canonical escape diplotype, unpacked HTTPS URL or 32-byte key, or trailing bytes returns `MALFORMED`.

## 6. Test Vectors

Checked test vectors exercising actionable CPIC panels, escape diplotypes, summary-with-link cards, and malformed/unsupported rejections live in [`vectors/`](./vectors/):

- [`vectors/actionable-panel.json`](./vectors/actionable-panel.json)
- [`vectors/summary-with-link-and-escape.json`](./vectors/summary-with-link-and-escape.json)
