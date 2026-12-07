# `cgm-agp` Wire Format

> Standing: Normative · Wire format

This document specifies the canonical binary payload encoded by `shc_encode` and decoded by `shc_decode` for `cgm-agp` (source: `rust/core/src/codec.rs`, `rc.rs`, `model.rs`, `util.rs`).

## 1. Top-Level Layout & Bounds

Every valid `cgm-agp` codec input is a non-empty byte sequence of length `1..=4096` bytes (`0` bytes returns `MALFORMED`; `> 4096` bytes returns `LIMIT`):

```text
[version: 1 byte (0x01)][strpool section][structured header][range-coded body]
```

Multi-byte fixed integers (`u16`, `u24`, `u32`) are little-endian. Varints use canonical unsigned LEB128 (shortest form; overlong encodings return `MALFORMED`). Signed zigzag mapping is `v >= 0 ? 2*v : 2*(-v) - 1`.

### Bounded Dimensions

`shc_encode` parses the closed FHIR R4 card-contents envelope (`Shc2CgmAgpCardContents` in [`model.d.ts`](./model.d.ts)) into an internal `Record` struct (`rust/core/src/model.rs`). Every wire field below maps directly from its FHIR R4 source path:

| Wire Field / Dimension | FHIR R4 Source Path | Valid Range | Error on Violation |
|---|---|---|---|
| Codec input size | Encoded wire payload | `1..=4096` bytes | `MALFORMED` (empty) / `LIMIT` (`> 4096`) |
| Reading count (`count`) | `Shc2CgmAgpSensorReading` (`LOINC#99504-3`) entries | `1..=16384` (or `0` in `FLAG_SUMMARY_ONLY` mode) | `MALFORMED` / `LIMIT` (`> 16384`) |
| Nominal interval (`nominal_interval_min`) | Inferred mode delta between consecutive `Observation.effectiveDateTime` values | `1..=60` minutes | `MALFORMED` |
| Shared UTC offset (`utc_offset_min`) | Offset suffix of every reading `Observation.effectiveDateTime` | `-12:00..=+14:00` (`-720..=+840` min; `-00:00` rejected) | `MALFORMED` |
| Glucose value (`g`) | `Observation.valueQuantity.value` (`mg/dL`) | `20..=600` mg/dL | `MALFORMED` |
| Birth date (`birth_day`) | `Patient.birthDate` | `1900-01-01..=2099-12-31` | `MALFORMED` |
| Uncompressed string pool | Pooled FHIR & `shlink` text strings | `<= 2048` bytes | `LIMIT` |

## 2. Version Byte (Byte 0)

| Byte 0 | Interpretation |
|---|---|
| `0x00` or `0x80..=0xFF` | `MALFORMED` |
| `0x01` | Current format version |
| `0x02..=0x7F` | `UNSUPPORTED` |

## 3. String Pool Section (`shc2-codec-kit::strpool`)

Immediately after Byte 0 is a byte-aligned `shc2-codec-kit::strpool` section using profile `PoolProfile::Deflate8k` (`MAX_STR_POOL_BYTES = 2048` bytes):

- `0x00`: empty pool (`0` strings, `0` payload bytes follow).
- Non-empty lead byte `(mode << 6) | low6`:
  - `mode = 0`: raw `\0`-terminated UTF-8 strings.
  - `mode = 1`: static order-0 canonical Huffman (`257` symbols: `0..=255` + `EOF = 256`, MSB-first, zero-padded to byte boundary).
  - `mode = 2`: RFC 1951 raw DEFLATE initialized with the kit's 8 KiB clinical preset dictionary.
  - `mode = 3`: reserved (`UNSUPPORTED`).
  - `low6 == 0` with `mode != 0` returns `MALFORMED`.
  - `low6 < 63`: encoded pool byte length is `low6`; `low6 == 63`: followed by canonical ULEB128 `extra` for `len = 63 + extra`.
- Followed by `len` encoded pool bytes. The encoder chooses the strictly smallest mode among `0`, `1`, and `2` (ties keep the lower mode).

Strings are pushed and pulled sequentially in exact canonical order (every text string must be non-empty valid UTF-8 with no ASCII control characters `< 0x20` or `0x7F`):

1. `Bundle.identifier.system` — when `has_bundle_meta` and `BMFLAG_ID_SYS` (`1..=256` B).
2. `Bundle.identifier.value` — when `has_bundle_meta` and `BMFLAG_ID` (`1..=256` B).
3. `Bundle.timestamp` — when `has_bundle_meta` and `BMFLAG_TIMESTAMP` (canonical FHIR R4 `instant`, `20..=64` B).
4. `Patient.identifier[0].system` — when `has_patient` and `PFLAG_ID_SYS` (`1..=256` B).
5. `Patient.identifier[0].value` — when `has_patient` and `PFLAG_ID` (`1..=256` B).
6. `Patient.name[0].family` — when `has_patient` and `PFLAG_FAMILY` (`1..=64` B).
7. `Patient.name[0].given[0..ngiven]` — when `has_patient` (`0..=4` strings, each `1..=64` B).
8. `Device.identifier[0].system` — when `has_device` and `DFLAG_ID_SYS` (`1..=256` B).
9. `Device.identifier[0].value` — when `has_device` (`1..=256` B).
10. `Device.udiCarrier[0].deviceIdentifier` — when `has_device` and `DFLAG_UDI_DI` (`1..=128` B).
11. `Device.udiCarrier[0].carrierHRF` — when `has_device` and `DFLAG_UDI_HRF` (`1..=128` B).
12. `Device.manufacturer` — when `has_device` and `DFLAG_MANUFACTURER` (`1..=64` B).
13. `Device.serialNumber` — when `has_device` and `DFLAG_SERIAL` (`1..=64` B).
14. `Device.modelNumber` — when `has_device` and `DFLAG_MODEL` (`1..=64` B).
15. `Device.deviceName[0].name` — when `has_device` (`1..=80` B).
16. `shlink.url` body — when `has_shlink`: if `SHL_FLAG_HTTPS` is set, the suffix after `"https://"` (`1..=504` B); otherwise the full URL (`1..=512` B; a literal `"https://"` prefix with `SHL_FLAG_HTTPS == 0` is rejected as `MALFORMED`).
17. `shlink.flag` — when `has_shlink`, `SHL_FLAG_FLAG` is set, and `flag_kind == 3` (`1..=16` B; `"L"`, `"P"`, and `"LP"` are rejected here as `MALFORMED`).
18. `shlink.label` — when `has_shlink` and `SHL_FLAG_LABEL` is set (`1..=80` B).

`shlink.key` is **never** placed in the string pool. After reading the structured header, `str_pool.finish()` rejects any unconsumed bytes as `MALFORMED`.

## 4. Structured Header

Immediately following the string pool section:

1. **`flags` (`u8`):**
   - Bit `0` (`0x01`): `second_prec` (`0` = minute precision, `1` = second precision).
   - Bit `1` (`0x02`): `damped2` (`0` = 1st-order glucose predictor, `1` = damped 2nd-order predictor; invalid when `count <= 2`).
   - Bit `2` (`0x04`): `has_patient`.
   - Bit `3` (`0x08`): `has_device`.
   - Bit `4` (`0x10`): `all_nominal_dt` (`1` iff `count >= 2` and every step equals `nominal_step`; invalid when `count <= 1`).
   - Bit `5` (`0x20`): `has_shlink`.
   - Bit `6` (`0x40`): `has_bundle_meta` (`1` iff `identifier` or `timestamp` is present).
   - Bit `7` (`0x80`): `summary_only` (`0` = readings mode with `1..=16384` readings + deterministic derived summaries; `1` = ATTD 7-metric summary-only mode with `0` readings; requires `damped2 == 0` and `all_nominal_dt == 0`).
2. **When `summary_only == 0` (readings mode):**
   - **`nominal_interval_min` (`u8`):** integer `1..=60`. Let `nominal_step = second_prec ? nominal_interval_min * 60 : nominal_interval_min`.
   - **`utc_offset_enc` (`u16` LE):** `utc_offset_min + 720`, valid range `0..=1560`.
   - **`count` (ULEB128, up to 5 bytes):** reading count `1..=16384`.
   - **`t0` (`u32` LE):** first reading's local timestamp ticks since `1970-01-01T00:00` (in minutes if `second_prec == 0`, in seconds if `second_prec == 1`; checked against `MAX_MINUTE_1970` / `MAX_SECOND_1970`).
   - **`g0` (`u16` LE):** first reading's glucose value in mg/dL (`20..=600`).
3. **When `summary_only == 1` (ATTD 7-metric summary-only mode, `0` raw readings):**
   - **`utc_offset_enc` (`u16` LE):** `utc_offset_min + 720`, valid range `0..=1560`.
   - **`start_tick`, `end_tick` (`2 × u32` LE):** local reporting period endpoints since `1970-01-01T00:00` (minutes if `second_prec == 0`, seconds if `second_prec == 1`; `end_tick >= start_tick`).
   - **10 ATTD fixed-point metrics (`10 × u16` LE):** `mean_tenths` (`200..=6000`), `very_low_tenths`, `low_tenths`, `target_tenths`, `high_tenths`, `very_high_tenths` (`0..=1000` each), `gmi_tenths` (`0..=1000`), `cv_tenths` (`0..=2000`), `days_of_wear` (`0..=3660`), `active_tenths` (`0..=1000`). No range-coded body follows.
7. **Optional Bundle Metadata (`has_bundle_meta == 1`):**
   - `bm` (`u8`): bit `0` = `has_id`, bit `1` = `has_id_sys` (requires `has_id`), bit `2` = `has_timestamp`, bits `7..3` = reserved (`0`). At least one of `has_id` or `has_timestamp` must be set.
8. **Optional Patient (`has_patient == 1`):**
   - `pf` (`u16` LE): bit `0` = `has_family`, bits `3..1` = `ngiven` (`0..=4`), bit `4` = `has_birth_date`, bits `7..5` = `gender` (`0` = none, `1` = male, `2` = female, `3` = other, `4` = unknown), bit `8` = `has_pat_id`, bit `9` = `has_pat_id_sys` (requires `has_pat_id`), bits `15..10` = reserved (`0`). At least one field must be set.
   - If `has_birth_date`: `birth_day` (`u24` LE), days since `1900-01-01` (`0..=73048`).
9. **Optional Device (`has_device == 1`):**
   - `df` (`u8`): bit `0` = `has_serial`, bit `1` = `has_id_sys`, bit `2` = `has_manufacturer`, bit `3` = `has_model`, bit `4` = `has_udi_di`, bit `5` = `has_udi_hrf`, bits `7..6` = reserved (`0`).
10. **Optional Embedded Link (`has_shlink == 1`):**
   - `sflags` (`u8`):
     - Bit `0` (`0x01`): `has_exp`.
     - Bit `1` (`0x02`): `has_flag`.
     - Bit `2` (`0x04`): `has_label`.
     - Bit `3` (`0x08`): `raw_key32` (`1` when `shlink.key` is a canonical 43-character unpadded base64url encoding of 32 bytes).
     - Bit `4` (`0x10`): `is_https` (`1` when `shlink.url` starts with `"https://"` and has at least one byte after it).
     - Bits `6..5` (`0x60`): `flag_kind` when `has_flag == 1`: `0` = `"L"`, `1` = `"P"`, `2` = `"LP"`, `3` = custom flag in string pool. Must be `0` when `has_flag == 0`.
     - Bit `7` (`0x80`): reserved (`0`).
   - **Key bytes (outside the string pool):**
     - If `raw_key32 == 1`: 32 raw bytes directly in the structured stream (decoded back to canonical 43-char base64url).
     - If `raw_key32 == 0`: `klen` (`u8`, `1..=64`) followed by `klen` UTF-8 bytes; rejected as `MALFORMED` if those bytes could have been decoded as a 32-byte base64url key.
   - **Optional `exp` (`has_exp == 1`):** canonical ULEB128 (`<= 2^53 - 1`, max 8 bytes).

## 5. Range-Coded Body

When `count == 1`, the remaining byte slice must be empty (`MALFORMED` if trailing bytes exist).

When `count >= 2`, the remaining bytes form a binary 16-bit-probability range-coded stream (`PROB_ONE = 65536`, `TOP = 1 << 24`, initial `range = 0xFFFF_FFFF`, leading carry byte suppressed, zero-trimmed flush `nz`; initial decoder `code == 0xFFFF_FFFF` returns `MALFORMED`).

### 5.1 Adaptive `BitTree16` + Exp-Golomb Escape

Each context owns a `BitTree16` (15 internal nodes `1..=15` with counts `c0, c1` initialized to `1`, probability `p0 = clamp((c0 << 16) / (c0 + c1), 1, 65535)`, updated by `+1` and halved via `(c + 1) >> 1` when `c0 + c1 >= 1024`) coding 4 bits MSB-first into symbols `0..=15`:

- `z < 15`: code symbol `z`.
- `z >= 15`: code symbol `15`, then code `v = (z - 15) + 1` with `len = bitlen(v) - 1`: emit `len` `0`-bits, one `1`-bit, and the `len` low bits of `v` MSB-first, all at fixed probability `p0 = 32768`. Decoder caps `len <= 33` for timestamps and `len <= 10` for glucose.

### 5.2 Per-Reading Coding Loop (`i = 1..count`)

Initialize `prev_t = t0`, `prev_g = prev2_g = g0`, `prev_abs_delta = 0`, `prev_non_nom = false`, `gap_thresh = 2 * nominal_step`.

1. **Timestamp delta `dt`:**
   - If `all_nominal_dt == 1`: `dt = nominal_step` (0 bits coded).
   - If `all_nominal_dt == 0`: code `zigzag(dt - nominal_step)` using `t_trees[prev_non_nom ? 1 : 0]`, then set `prev_non_nom = (dt != nominal_step)`. Decoder requires `dt > 0` and `prev_t + dt <= max_t`.
2. **Glucose residual:**
   - Let `is_gap = (dt > gap_thresh)`.
   - Prediction `pred`: if `!damped2 || i < 2 || is_gap`, `pred = prev_g`; else `pred = clamp(prev_g + ((prev_g - prev2_g) >> 1), 20, 600)`.
   - Context `gctx`: `4` if `is_gap`, else `0` for `prev_abs_delta == 0`, `1` for `1`, `2` for `2..=3`, `3` for `4..=7`, `4` for `>= 8`.
   - Code `zigzag(g - pred)` using `g_trees[gctx]`. Decoder requires decoded `g ∈ 20..=600`.
   - Update `prev_abs_delta = |g - prev_g|`, `prev2_g = prev_g`, `prev_g = g`, `prev_t = next_t`.

For `count >= 3`, the encoder runs both `damped2 = false` and `damped2 = true` and selects `damped2 = true` if and only if its body is strictly shorter (ties keep `damped2 = false`).

## 6. Canonicality

After decoding the `Record`, `shc_decode` verifies that `second_prec` is minimal (at least one reading has non-zero seconds whenever `second_prec == 1`) and `nominal_interval_min` equals the deterministic mode of consecutive reading intervals (`infer_nominal_interval_min`, ignoring gaps `> 60` min unless all deltas exceed 60 min; ties break to the smaller minute; single-reading traces use `5`), then re-encodes with `encode_record` and verifies byte-for-byte equality with the input. Any non-optimal pool mode, non-optimal predictor, non-canonical `all_nominal_dt` / `second_prec` / `nominal_interval_min`, unpacked HTTPS URL or 32-byte key, or trailing bytes returns `MALFORMED`. Every accepted wire byte slice satisfies `shc_encode(shc_decode(wire)) === wire` bit-for-bit.

## 7. Test Vectors

Checked test vectors exercising valid reading histories, summary-with-link cards, and malformed/unsupported rejections live in [`vectors/`](./vectors/):

- [`vectors/minimal-readings.json`](./vectors/minimal-readings.json)
- [`vectors/summary-with-link-and-negative.json`](./vectors/summary-with-link-and-negative.json)
