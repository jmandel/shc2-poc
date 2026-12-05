# `vision-rx` Wire Format

> Standing: Normative · Wire format

This document specifies the canonical binary payload encoded by `shc_encode` and decoded by `shc_decode` for `vision-rx` (source: `rust/core/src/wire.rs`, `model.rs`, `util.rs`).

## 1. Top-Level Layout & Bounds

Every valid `vision-rx` codec input is a non-empty byte sequence of length `1..=4096` bytes (`0` bytes returns `MALFORMED`; `> 4096` bytes returns `LIMIT`):

```text
[header: 1 byte][strpool section][MSB-first structured bitstream]
```

The structured bitstream is packed MSB-first into bytes and zero-padded to the final byte boundary. Non-zero padding bits and unconsumed trailing bytes are rejected as `MALFORMED`.

## 2. Header Byte (Byte 0)

| Bits | Mask | Field | Meaning |
|---|---|---|---|
| `7..4` | `0xF0` | `version` | Must be `1`. `0` returns `MALFORMED`; `2..=15` return `UNSUPPORTED`. |
| `3` | `0x08` | `has_patient` | `1` iff at least one of `patient.family`, `patient.given`, or `patient.birthDate` is present. |
| `2` | `0x04` | `has_prescriber` | `1` iff `prescriber` is present (and non-empty). |
| `1` | `0x02` | `has_expires` | `1` iff `expires` is present. |
| `0` | `0x01` | `has_pd` | `1` iff at least one of `pdMm`, `pdRightMm`, or `pdLeftMm` is present. |

## 3. String Pool Section (`shc2-codec-kit::strpool`)

Immediately after Byte 0 is a byte-aligned `shc2-codec-kit::strpool` section using profile `PoolProfile::Deflate8k` (`MAX_STR_POOL_BYTES = 2048` bytes):

- `0x00`: empty pool (`0` strings).
- Non-empty lead byte `(mode << 6) | low6`: `mode = 0` (raw `\0`-terminated UTF-8), `mode = 1` (static order-0 canonical Huffman, 257 symbols, MSB-first), `mode = 2` (RFC 1951 raw DEFLATE + 8 KiB clinical dict), `mode = 3` (`UNSUPPORTED`). `low6 == 0` with `mode != 0` returns `MALFORMED`; `low6 == 63` is followed by canonical ULEB128 `extra` (`len = 63 + extra`).

Strings are pushed and pulled sequentially in exact canonical order (every text string must be non-empty valid UTF-8 with no ASCII control bytes `< 0x20` or `0x7F`):

1. `patient.family` — when `has_patient` and `patient.has_family` (`1..=64` B).
2. `patient.given[0..ngiven]` — when `has_patient` (`0..=4` strings, each `1..=64` B).
3. `prescriber.family` — when `has_prescriber` and `prescriber.has_family` (`1..=64` B).
4. `prescriber.given[0..ngiven]` — when `has_prescriber` (`0..=4` strings, each `1..=64` B).
5. `prescriber.qualification` — when `has_prescriber` and `qual_kind == 3` (`1..=32` B; `"OD"` and `"MD"` return `MALFORMED`).
6. Per lens specification `i = 0..nspecs-1`, in order `color` (`1..=32` B), `brand` (`1..=64` B), `note` (`1..=128` B): pushed/pulled only when the field is present AND not copied from `specs[i - 1]` via the 1-bit deduplication flag.

After finishing the structured bitstream, `str_pool.finish()` rejects any unconsumed bytes as `MALFORMED`.

## 4. MSB-First Structured Bitstream

All dates are integer days since `1900-01-01`, valid range `0..=93501` (`1900-01-01..=2155-12-31`).

### 4.1 Dates

| Field | Bits | Valid Value |
|---|---:|---|
| `dateWritten` | `17` | `0..=93501` |
| `expires_offset` *(if `has_expires`)* | `12` | `1..=4095`, with `dateWritten + expires_offset <= 93501` |

### 4.2 Patient *(if `has_patient == 1`)*

| Field | Bits | Notes |
|---|---:|---|
| `has_family` | `1` | Pulls `family` from pool if `1` |
| `ngiven` | `3` | `0..=4`; values `5..=7` return `MALFORMED` |
| `has_birth_date` | `1` | At least one of `has_family`, `ngiven > 0`, `has_birth_date` must be set |
| `birth_days` *(if `has_birth_date`)* | `17` | `0..=93501` |

### 4.3 Prescriber *(if `has_prescriber == 1`)*

| Field | Bits | Notes |
|---|---:|---|
| `has_family` | `1` | Pulls `family` from pool if `1` |
| `ngiven` | `3` | `0..=4`; values `5..=7` return `MALFORMED` |
| `qual_kind` | `2` | `0` = none, `1` = `"OD"`, `2` = `"MD"`, `3` = custom string in pool (must not be `"OD"` or `"MD"`) |
| `has_npi` | `1` | At least one of `has_family`, `ngiven > 0`, `qual_kind != 0`, `has_npi` must be set |
| `npi` *(if `has_npi`)* | `34` | Integer `0..=9_999_999_999` (10-digit US NPI) |

### 4.4 Pupillary Distance *(if `has_pd == 1`)*

| Field | Bits | Encoding |
|---|---:|---|
| `has_binoc`, `has_right`, `has_left` | `1 + 1 + 1` | At least one must be `1` |
| `pdMm` *(if `has_binoc`)* | `7` | `pd_half_mm - 90` (`0..=70` → `45.0..=80.0` mm in `0.5` mm steps) |
| `pdRightMm` *(if `has_right`)* | `6` | `pd_right_half_mm - 40` (`0..=50` → `20.0..=45.0` mm in `0.5` mm steps) |
| `pdLeftMm` *(if `has_left`)* | `6` | `pd_left_half_mm - 40` (`0..=50` → `20.0..=45.0` mm in `0.5` mm steps) |

### 4.5 Lens Specifications

First write/read `nspecs - 1` (`2` bits → `1..=4` specifications). For each specification `i = 0..nspecs-1`:

1. **15-bit specification header:**
   - `product` (`1` bit): `0` = `"lens"`, `1` = `"contact"`
   - `eye` (`1` bit): `0` = `"right"`, `1` = `"left"`
   - `has_sphere` (`1`), `has_cylinder` (`1`), `has_axis` (`1`), `has_add` (`1`)
   - `nprism` (`2` bits): `0..=2` (`3` returns `MALFORMED`)
   - `has_power` (`1`), `has_back_curve` (`1`), `has_diameter` (`1`), `has_duration` (`1`)
   - `has_color` (`1`), `has_brand` (`1`), `has_note` (`1`)

2. **Optional optical fields (in exact order):**

   | Field | Bits | Valid Encoded Range | Decoded Value |
   |---|---:|---|---|
   | `sphere` | `8` | `0..=200` | `(v - 100) * 0.25` D (`-25.00..=+25.00`) |
   | `cylinder` | `7` | `0..=96` | `(v - 48) * 0.25` D (`-12.00..=+12.00`) |
   | `axis` | `8` | `0..=179` | `v + 1` degrees (`1..=180`) |
   | `add` | `5` | `0..=19` | `(v + 1) * 0.25` D (`+0.25..=+5.00`) |
   | `prism[0..nprism]` | `(7 + 2)` each | `amount: 0..=79`, `base: 0..=3` | `(amt + 1) * 0.25` Δ (`0.25..=20.00`), base `0=up, 1=down, 2=in, 3=out` |
   | `power` | `8` | `0..=200` | `(v - 100) * 0.25` D (`-25.00..=+25.00`) |
   | `backCurve` | `9` | `0..=500` | `(v + 600) * 0.01` mm (`6.00..=11.00`) |
   | `diameter` | `7` | `0..=100` | `(v + 80) * 0.1` mm (`8.0..=18.0`) |
   | `duration` | `9 + 2` | `value: 0..=364`, `unit: 0..=2` (`3` invalid) | `value + 1` (`1..=365`), unit `0="d", 1="wk", 2="mo"` |

3. **Optional deduplicated text fields (`color`, `brand`, `note` in order):**
   For each present field:
   - If `i > 0` and `specs[i - 1]` has a non-empty value for that same field: read/write a 1-bit `same_as_prev` flag. If `1`, copy from `specs[i - 1]` without pulling from the string pool. If `0`, pull from the string pool and reject with `MALFORMED` if the pulled bytes equal `specs[i - 1]`'s value.
   - Otherwise (`i == 0` or `specs[i - 1]`'s field is empty): no flag bit is written/read; pull directly from the string pool.

## 5. Canonicality

After finishing the bitstream and string pool, `decode_wire` re-encodes the decoded `VisionRx` with `encode_wire` and verifies exact byte equality with the input. Any non-optimal string pool mode, literal `"OD"`/`"MD"` custom qualification, non-deduplicated repeated lens string, non-zero padding bit, or trailing byte returns `MALFORMED`.

## 6. Test Vectors

Checked test vectors exercising glasses, toric contacts, adjacent-spec deduplication, and malformed/unsupported rejections live in [`vectors/`](./vectors/):

- [`vectors/simple-myopia.json`](./vectors/simple-myopia.json)
- [`vectors/contacts-and-negative.json`](./vectors/contacts-and-negative.json)
