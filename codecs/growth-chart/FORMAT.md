# `growth-chart` Wire Format

> Standing: Normative · Wire format

This document specifies the canonical binary payload encoded by `shc_encode` and decoded by `shc_decode` for `growth-chart` (source: `rust/core/src/wire.rs`, `model.rs`, `json.rs`).

## 1. Top-Level Layout & Bounds

Every valid `growth-chart` codec input is a non-empty byte sequence of length `1..=4096` bytes (`0` bytes returns `MALFORMED`; `> 4096` bytes returns `LIMIT`):

```text
[version: 1 byte (0x01)][strpool section (Deflate8k)][structured bit-stream (MSB-first)]
```

All bit fields inside the structured bit-stream are packed MSB-first via `shc2-codec-kit::BitWriter` / `BitReader`, zero-padded to a byte boundary at the end (non-zero trailing padding bits or trailing bytes return `MALFORMED`). Varints use canonical unsigned LEB128 (shortest form; overlong encodings return `MALFORMED`). Signed zigzag mapping is `v >= 0 ? 2 * v : 2 * (-v) - 1`.

### Bounded Dimensions

| Dimension | Valid Range | Error on Violation |
|---|---|---|
| Codec input size | `1..=4096` bytes | `MALFORMED` (empty) / `LIMIT` (`> 4096`) |
| `Patient.birthDate` | `1900-01-01..=2099-12-31` (`0..=73049` days since `1900-01-01`) | `MALFORMED` |
| `Patient.name[0].given` count | `1..=4` strings (when present) | `MALFORMED` (`0`) / `LIMIT` (`> 4`) |
| Gestational age (`wk` or `d`) | `22..=44` wk or `154..=314` d | `MALFORMED` |
| Mid-parental target height | `120.0..=210.0` cm (`1200..=2100` tenths of cm) | `MALFORMED` |
| Distinct visit dates | `1..=128` | `MALFORMED` (`0`) / `LIMIT` (`> 128`) |
| Visit age (`effectiveDateTime - birthDate`) | `0..=7670` days, strictly increasing across visits | `MALFORMED` |
| Body height / recumbent length | `20.0..=230.0` cm (`200..=2300` tenths of cm) | `MALFORMED` |
| Body weight | `0.30..=250.00` kg (`30..=25000` hundredths of kg) | `MALFORMED` |
| Head circumference | `20.0..=70.0` cm (`200..=700` tenths of cm) | `MALFORMED` |
| Radiographic bone age | `0..=240` mo | `MALFORMED` |
| Per-observation `note[0].text` | `1..=160` UTF-8 bytes | `MALFORMED` (`0`) / `LIMIT` (`> 160`) |
| Uncompressed string pool | `<= 2048` bytes | `LIMIT` |

## 2. Version Byte (Byte 0)

| Byte 0 | Interpretation |
|---|---|
| `0x00` or `0x80..=0xFF` | `MALFORMED` |
| `0x01` | Format version 1 |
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
- Followed by `len` encoded pool bytes. The encoder selects the strictly smallest mode among `0`, `1`, and `2` (ties keep the lower mode).

Strings are pushed and pulled sequentially in exact canonical order (every text string MUST be non-empty valid UTF-8 with no ASCII control characters `< 0x20` or `0x7F`):

1. `Patient.name[0].family` — when `has_family == 1` (`1..=64` B).
2. `Patient.name[0].given[0..ngiven]` — `0..=4` strings, each `1..=64` B.
3. `Practitioner.name[0].text` — when `has_prov_name == 1` (`1..=80` B).
4. `Organization.name` — when `has_prov_clinic == 1` (`1..=80` B).
5. `shlink` text fields — when `has_shlink == 1`, in `shc2-codec-kit::encode_shlink_pooled` order:
   - `shlink.url` suffix after `"https://"` (when `is_https == 1`, `1..=504` B) or full `shlink.url` (when `is_https == 0`, `1..=512` B).
   - `shlink.flag` — only when `has_flag == 1` and `flag_kind == 3` (`1..=16` B).
   - `shlink.label` — when `has_label == 1` (`1..=128` B).
6. Per-observation `note[0].text` strings — in chronological visit order `i = 0..nvisits-1`, and within each visit in exact observation order (`height`, `weight`, `head-circ`, `bone-age`) whenever that observation's `has_note == 1` (`1..=160` B).

`shlink.key` is **never** placed in the string pool. After reading all visits, `str_pool.finish()` rejects any unconsumed bytes as `MALFORMED`.

## 4. Structured Bit-Stream

Immediately following the string pool section:

### 4.1 Chart Header

1. **Header flags (`15` bits total):**
   - `sex` (`2` bits): `0` = `"male"`, `1` = `"female"`, `2` = `"other"`, `3` = `"unknown"`.
   - `has_family` (`1` bit): `Patient.name[0].family` present in string pool.
   - `ngiven` (`3` bits): count of `Patient.name[0].given[]` (`0..=4`; `5..=7` rejected as `MALFORMED`).
   - `has_ga_weeks` (`1` bit): gestational-age `Observation` present.
   - `has_mph` (`1` bit): mid-parental-height `Observation` present.
   - `has_prov_name` (`1` bit): `Practitioner` present in string pool.
   - `has_prov_clinic` (`1` bit): `Organization` present in string pool.
   - `has_shlink` (`1` bit): embedded SMART Health Link present.
   - `any_hc` (`1` bit): `1` iff at least one visit records head circumference.
   - `any_bone_age` (`1` bit): `1` iff at least one visit records bone age.
   - `any_note` (`1` bit): `1` iff at least one direct observation across the chart carries a `note`.
   - `any_pos_override` (`1` bit): `1` iff at least one visit overrides the age-based default height posture.
2. **`birth_days` (`17` bits):** days since `1900-01-01` (`0..=73049`; values `> 73049` rejected as `MALFORMED`).
3. **Optional Gestational Age (`has_ga_weeks == 1`):**
   - `ga_weeks_off` (`5` bits): `ga_weeks - 22` (`0..=22`; `> 22` rejected as `MALFORMED`).
   - `has_ga_days` (`1` bit): `0` encodes `wk`, `1` encodes total `d`.
   - If `has_ga_days == 1`: `ga_days` (`3` bits, `0..=6`; `7` rejected as `MALFORMED`).
4. **Optional Mid-Parental Target Height (`has_mph == 1`):**
   - `mph_off` (`10` bits): `mph_tenths_cm - 1200` (`0..=900`; `> 900` rejected as `MALFORMED`).
5. **Optional Embedded Link (`has_shlink == 1`):**
   Packed via `shc2-codec-kit::encode_shlink_pooled`:
   - `is_https` (`1` bit): `1` when `shlink.url` begins with `"https://"` (prefix stripped in string pool).
   - `key` (`32` raw bytes / `256` bits directly in the structured stream, never pooled).
   - `has_exp` (`1` bit), `has_flag` (`1` bit), `has_label` (`1` bit).
   - If `has_exp == 1`: `exp` (canonical ULEB128, `<= 2^53 - 1`).
   - If `has_flag == 1`: `flag_kind` (`2` bits: `0` = `"L"`, `1` = `"P"`, `2` = `"LP"`, `3` = custom flag pulled from string pool).
6. **`nvisits_minus_1` (`7` bits):** `nvisits - 1` (`0..=127` for `1..=128` visits).

### 4.2 Longitudinal Visits Loop (`i = 0..nvisits-1`)

Maintain longitudinal delta state initialized to `prev_age = 0`, `prev_height = None`, `prev_weight = None`, `prev_hc = None`, `prev_bone_age = None`.

For each visit `i`:

1. **Age in days (ULEB128):**
   - Visit `i == 0`: `age_days` (`0..=7670`).
   - Visit `i > 0`: `age_days - prev_age - 1` (guarantees strictly increasing dates; decoded `age_days > 7670` returns `MALFORMED`).
   - Update `prev_age = age_days`.
2. **Per-visit presence flags:**
   - `has_height` (`1` bit).
   - `has_weight` (`1` bit).
   - `has_hc` (`1` bit, present only when `any_hc == 1`).
   - `has_bone_age` (`1` bit, present only when `any_bone_age == 1`).
   - At least one of `has_height`, `has_weight`, `has_hc`, or `has_bone_age` MUST be `1` (otherwise `MALFORMED`).
3. **Height / Recumbent Length (`has_height == 1`):**
   - If `any_pos_override == 1`: `pos_override` (`1` bit; `0` = default for `age_days`, `1` = flipped from default, where default is recumbent for `age_days < 730` and standing for `age_days >= 730`).
   - If `prev_height` is `None`: `height_tenths_cm - 200` (`12` bits, `0..=2100`).
   - Else: `zigzag(height_tenths_cm - prev_height)` (ULEB128). Decoded value MUST lie in `200..=2300`.
   - Update `prev_height = Some(height_tenths_cm)`.
   - If `any_note == 1`: `has_height_note` (`1` bit); if `1`, pull `1..=160` B note from string pool.
4. **Weight (`has_weight == 1`):**
   - If `prev_weight` is `None`: `weight_hundredths_kg - 30` (`15` bits, `0..=24970`).
   - Else: `zigzag(weight_hundredths_kg - prev_weight)` (ULEB128). Decoded value MUST lie in `30..=25000`.
   - Update `prev_weight = Some(weight_hundredths_kg)`.
   - If `any_note == 1`: `has_weight_note` (`1` bit); if `1`, pull `1..=160` B note from string pool.
5. **Head Circumference (`has_hc == 1`):**
   - If `prev_hc` is `None`: `hc_tenths_cm - 200` (`9` bits, `0..=500`).
   - Else: `zigzag(hc_tenths_cm - prev_hc)` (ULEB128). Decoded value MUST lie in `200..=700`.
   - Update `prev_hc = Some(hc_tenths_cm)`.
   - If `any_note == 1`: `has_hc_note` (`1` bit); if `1`, pull `1..=160` B note from string pool.
6. **Bone Age (`has_bone_age == 1`):**
   - If `prev_bone_age` is `None`: `bone_age_months` (`8` bits, `0..=240`).
   - Else: `zigzag(bone_age_months - prev_bone_age)` (ULEB128). Decoded value MUST lie in `0..=240`.
   - Update `prev_bone_age = Some(bone_age_months)`.
   - If `any_note == 1`: `has_bone_age_note` (`1` bit); if `1`, pull `1..=160` B note from string pool.

## 5. Canonicality

After decoding all visits and asserting `r.finish()`, `str_pool.finish()`, and that every chart-level `any_*` flag matches the decoded visits, `shc_decode` re-encodes the decoded `GrowthChart` via `encode_wire` and requires exact byte-for-byte equality with the input. Any suboptimal string-pool mode, unstripped `"https://"` in `shlink.url`, non-canonical `shlink.flag` encoding, redundant `any_*` bit, non-canonical varint, non-zero padding bits, or trailing bytes returns `MALFORMED`.

## 6. Test Vectors

Checked test vectors exercising valid growth curves, embedded SMART Health Links, posture overrides, bone age, per-observation notes, and malformed/unsupported rejections live in [`vectors/`](./vectors/):

- [`vectors/minimal-curve.json`](./vectors/minimal-curve.json)
- [`vectors/summary-with-link-and-negative.json`](./vectors/summary-with-link-and-negative.json)
