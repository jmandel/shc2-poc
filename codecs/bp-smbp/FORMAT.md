# `bp-smbp` Wire Format

> Standing: Normative · Wire format

This document specifies the canonical binary payload encoded by `shc_encode` and decoded by `shc_decode` for `bp-smbp` (source: `rust/core/src/codec.rs`, `model.rs`, `json.rs`).

## 1. Top-Level Layout & Bounds

Every valid `bp-smbp` codec input is a non-empty byte sequence of length `1..=4096` bytes (`0` bytes returns `MALFORMED`; `> 4096` bytes returns `LIMIT`):

```text
[version: 1 byte (0x01)][strpool section][MSB-first structured bit-stream]
```

Multi-bit fields inside the structured bit-stream are packed MSB-first and zero-padded to the final byte boundary (non-zero padding bits or trailing bytes return `MALFORMED`). Varints inside the bit-stream use canonical unsigned LEB128 (shortest form; overlong encodings return `MALFORMED`). Signed zigzag mapping is `v >= 0 ? 2*v : 2*(-v) - 1`.

### Bounded Dimensions

`shc_encode` parses the closed FHIR R4 card-contents envelope (`Shc2BpSmbpCardContents` in [`model.d.ts`](./model.d.ts)) into an internal `Record` struct (`rust/core/src/model.rs`). Every wire field below is mapped directly from its FHIR R4 path:

| Wire Field / Dimension | FHIR R4 Source Path | Valid Range | Error on Violation |
|---|---|---|---|
| Codec input size | Encoded wire payload | `1..=4096` bytes | `MALFORMED` (empty) / `LIMIT` (`> 4096`) |
| Reading count (`count`) | `Shc2BpSmbpReading` (`LOINC#85354-9`) entries | `1..=512` (or `0` in summary-only mode with `1` primary `AverageSMBP`) | `MALFORMED` / `LIMIT` (`> 512`) |
| Summary measurement count (`num_measurements`) | `AverageSMBP.extension[NumberOfMeasurementsExt]` (summary-only mode) | `1..=65535` | `MALFORMED` |
| Shared UTC offset (`utc_offset_min`) | Offset suffix of every reading `Observation.effectiveDateTime` | `-12:00..=+14:00` (`-720..=+840` min; `-00:00` rejected) | `MALFORMED` |
| Systolic BP (`sys`) | `Observation.component[LOINC#8480-6].valueQuantity.value` | `50..=300` mmHg | `MALFORMED` |
| Diastolic BP (`dia`) | `Observation.component[LOINC#8462-4].valueQuantity.value` | `30..=200` mmHg, strictly `< sys` | `MALFORMED` |
| Heart rate (`hr`) | `Observation.component[LOINC#8867-4]` (or timestamp-paired `Shc2BpSmbpHeartRate`) | `30..=250` bpm (when present) | `MALFORMED` |
| Target BP (`target_sys` / `target_dia`) | `Goal.target[LOINC#8480-6 / #8462-4].detailQuantity.value` | `80..=200` / `40..=120` mmHg (`target_dia < target_sys`) | `MALFORMED` |
| Birth date (`birth_day`) | `Patient.birthDate` | `1900-01-01..=2099-12-31` (`0..=73048` days since 1900-01-01) | `MALFORMED` |
| Reading timestamp (`t`) | `Observation.effectiveDateTime` | `1970-01-01T00:00..=2099-12-31T23:59` (`0..=68374079` min) | `MALFORMED` |
| Uncompressed string pool | Pooled FHIR & `shlink` text strings | `<= 4096` bytes | `LIMIT` |

## 2. Version Byte (Byte 0)

| Byte 0 | Interpretation |
|---|---|
| `0x00` or `0x80..=0xFF` | `MALFORMED` |
| `0x01` | Format version 1 |
| `0x02..=0x7F` | `UNSUPPORTED` |

## 3. String Pool Section (`shc2-codec-kit::strpool`)

Immediately after Byte 0 is a byte-aligned `shc2-codec-kit::strpool` section using profile `PoolProfile::Deflate8k` (`MAX_STR_POOL_BYTES = 4096` bytes):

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

1. Mode-inferred `default_arm` (`Observation.bodySite`) custom `CodeableConcept` strings — when `default_arm == 3`.
2. Mode-inferred `default_posture` (`LOINC#8361-8` component) custom `CodeableConcept` strings — when `default_posture == 7`.
3. Mode-inferred `default_cuff` (`LOINC#8358-4` component) custom `CodeableConcept` strings — when `default_cuff == 7`.
4. `Bundle.identifier.system` (optional, `1..=128` B) and `Bundle.identifier.value` (`1..=128` B) — when `has_identifier`.
5. `Bundle.timestamp` (`20..=64` B valid FHIR R4 `instant`) — when `has_timestamp`.
6. `Patient.name[0].family` — when `has_patient` and `has_family` (`1..=64` B).
7. `Patient.name[0].given[0..ngiven]` — when `has_patient` (`0..=4` strings, each `1..=64` B).
8. `Patient.identifier[0].system` (optional, `1..=128` B) and `Patient.identifier[0].value` (`1..=128` B) — when `has_patient` and `has_pat_identifier`.
9. `Device.deviceName[0].name` — when `has_device` (`1..=80` B).
10. `Device.manufacturer` — when `has_device` and `has_manufacturer` (`1..=64` B).
11. `Device.modelNumber` — when `has_device` and `has_model` (`1..=64` B).
12. `Device.serialNumber` — when `has_device` and `has_serial` (`1..=64` B).
13. `Device.udiCarrier[0].carrierHRF` — when `has_device` and `has_udi` (`1..=128` B).
14. `shlink.url` body — when `has_shlink`: if `is_https` is set, the suffix after `"https://"` (`1..=504` B); otherwise the full URL (`1..=512` B; a literal `"https://"` prefix with `is_https == 0` returns `MALFORMED`).
15. `shlink.flag` — when `has_shlink`, `has_flag` is set, and `flag_kind == 3` (`1..=16` B; `"L"`, `"P"`, and `"LP"` return `MALFORMED`).
16. `shlink.label` — when `has_shlink` and `has_label` is set (`1..=80` B).
17. Sparse `any_arm` (`Observation.bodySite`) override custom `CodeableConcept` strings — in chronological order for each override with wire code `3`.
18. Sparse `any_posture` (`LOINC#8361-8`) override custom `CodeableConcept` strings — in chronological order for each override with wire code `3`.
19. Sparse `any_cuff` (`LOINC#8358-4`) override custom `CodeableConcept` strings — in chronological order for each override with wire code `7`.
20. Reading `Observation.note[0].text` — in chronological order for each entry listed in the sparse `any_notes` section (`1..=160` B each).

Each custom `CodeableConcept` escape packs `ncodings` (`3` bits, `0..=4`), `has_text` (`1` bit; `ncodings == 0 && !has_text` returns `MALFORMED`), then for each coding `3` presence bits `(has_system, has_code, has_display)` (at least one must be `1`) with present strings pushed to `strpool` (`system` `1..=128` B, `code` `1..=64` B, `display` `1..=128` B), followed by `text` (`1..=240` B) in `strpool` when `has_text == 1`.

`shlink.key` is **never** placed in the string pool. After decoding all sections, `str_pool.finish()` rejects any unconsumed bytes as `MALFORMED`.

## 4. Structured Bit-Stream

### 4.1 Top-Level Header

1. **Header flags (`21` bits):**
   - `has_identifier` (`1` bit)
   - `has_timestamp` (`1` bit)
   - `has_patient` (`1` bit)
   - `has_device` (`1` bit)
   - `has_target` (`1` bit)
   - `has_shlink` (`1` bit)
   - `default_arm` (`2` bits: `0` = none, `1` = `left`, `2` = `right`, `3` = `CodeableConcept` escape)
   - `default_posture` (`3` bits: `0` = none, `1` = `sitting`, `2` = `standing`, `3` = `supine`, `4..=6` = reserved/`MALFORMED`, `7` = `CodeableConcept` escape)
   - `default_cuff` (`3` bits: `0` = none, `1` = `pediatric`, `2` = `small`, `3` = `standard`, `4` = `large`, `5` = `xl`, `6` = reserved/`MALFORMED`, `7` = `CodeableConcept` escape)
   - `hr_mode` (`2` bits: `0` = no readings have HR, `1` = all readings have HR, `2` = mixed HR presence, `3` = **summary-only mode** — zero raw readings; encodes one primary CardX `AverageSMBP` summary with zero overhead on readings-mode cards)
   - `any_arm` (`1` bit: at least one reading differs from `default_arm`)
   - `any_posture` (`1` bit: at least one reading differs from `default_posture`)
   - `any_cuff` (`1` bit: at least one reading differs from `default_cuff`)
   - `any_irreg` (`1` bit: at least one reading carries the `bp-smbp#irregular-pulse` `valueBoolean: true` component)
   - `any_notes` (`1` bit: at least one reading carries `Observation.note[0].text`)
2. **`utc_offset_enc` (`11` bits) + optional default escapes & Bundle metadata:** `utc_offset_min + 720`, valid range `0..=1560`. Followed immediately by `CodeableConcept` escape payloads for `default_arm == 3`, `default_posture == 7`, and `default_cuff == 7` in that order. When `has_identifier == 1`: `has_ident_system` (`1` bit), with optional `system` and required `value` in `strpool`. When `has_timestamp == 1`: `timestamp` string in `strpool`.
3. **Optional Patient (`has_patient == 1`):**
   - `has_family` (`1` bit), `ngiven` (`3` bits, `0..=4`), `has_birth_date` (`1` bit), `gender` (`3` bits: `0` = none, `1` = `male`, `2` = `female`, `3` = `other`, `4` = `unknown`, `5..=7` = `MALFORMED`), `has_pat_identifier` (`1` bit). At least one field must be present.
   - If `has_birth_date == 1`: `birth_day` (`17` bits, `0..=73048` days since `1900-01-01`).
   - If `has_pat_identifier == 1`: `has_pat_ident_system` (`1` bit), with optional `system` and required `value` in `strpool`.
4. **Optional Device (`has_device == 1`):**
   - `has_manufacturer` (`1` bit), `has_model` (`1` bit), `has_serial` (`1` bit), `has_udi` (`1` bit).
5. **Optional Target BP (`has_target == 1`):**
   - `target_sys - 80` (`7` bits, `0..=120`)
   - `target_dia - 40` (`7` bits, `0..=80`, must satisfy `target_dia < target_sys`)
6. **Optional Embedded Link (`has_shlink == 1`):**
   - `is_https` (`1` bit), `has_exp` (`1` bit), `has_flag` (`1` bit), `has_label` (`1` bit)
   - `raw_key` (`256` bits = 32 raw bytes directly in the bit-stream, decoded back to canonical 43-char unpadded base64url)
   - If `has_exp == 1`: `exp` (ULEB128, `<= 9007199254740991`)
   - If `has_flag == 1`: `flag_kind` (`2` bits: `0` = `"L"`, `1` = `"P"`, `2` = `"LP"`, `3` = custom string in `strpool`)

### 4.2 Summary-Only Section (`hr_mode == 3`)

When `hr_mode == 3`, all default/override flags (`default_arm`, `default_posture`, `default_cuff`, `any_arm`, `any_posture`, `any_cuff`, `any_irreg`, `any_notes`) MUST be `0` (otherwise `MALFORMED`), no readings or override sections follow, and the bit-stream carries one primary CardX `AverageSMBP` (`LOINC#96607-7`) summary:

1. `start_min` (`27` bits, `0..=68374079` local minutes since `1970-01-01T00:00`)
2. `end_delta` (`ULEB128`, `end_min - start_min`, `start_min + end_delta <= 68374079`)
3. `num_measurements_minus_1` (`ULEB128`, `0..=65534` -> `num_measurements = 1..=65535`)
4. `avg_sys - 50` (`8` bits, `0..=250`)
5. `avg_dia - 30` (`8` bits, `0..=170`, must satisfy `avg_dia < avg_sys`)
6. `has_avg_hr` (`1` bit); if `1`, `avg_hr - 30` (`8` bits, `0..=220`)

### 4.3 Readings Section & Bounded Rice Coding (`hr_mode ∈ 0..=2`)

**Bounded Rice(`k`) coding** with escape threshold `Q_ESC = 15`:
- For `q = val >> k < 15`: emit `q` `1`-bits, one `0`-bit, and `k` low bits `val & ((1 << k) - 1)` MSB-first.
- For `q >= 15`: emit `15` `1`-bits, followed by canonical ULEB128(`val - (15 << k)`).

Readings layout:
1. **`count_minus_1` (`9` bits):** `0..=511` (`count = 1..=512`).
2. **Per-record optimal Rice parameters (only when `count >= 2`):**
   - `k_dt - 3` (`2` bits → `k_dt ∈ 3..=6`)
   - `k_sys - 1` (`2` bits → `k_sys ∈ 1..=4`)
   - `k_dia` (`2` bits → `k_dia ∈ 0..=3`)
   - If `hr_mode != 0`: `k_hr - 1` (`2` bits → `k_hr ∈ 1..=4`; must be `1` when fewer than 2 readings have HR).
   The encoder chooses each `k` by exact bit-cost minimization over readings `1..count` (ties keep the lower `k`).
3. **First reading (`i = 0`):**
   - `t0` (`27` bits, `0..=68374079` local minutes since `1970-01-01T00:00`)
   - `sys0 - 50` (`8` bits, `0..=250`)
   - `dia0 - 30` (`8` bits, `0..=170`, `< sys0`)
   - Heart rate: omitted if `hr_mode == 0`; `hr0 - 30` (`8` bits, `0..=220`) if `hr_mode == 1`; `has_hr` (`1` bit) + optional `hr0 - 30` (`8` bits) if `hr_mode == 2`.
4. **Subsequent readings (`i = 1..count`):**
   Maintain `prev_t`, `prev_sys`, `prev_dia`, `last_am` / `last_pm` (`(sys, dia)` for most recent AM `04:00..=11:59` and non-AM readings), and `last_hr`, `last_am_hr`, `last_pm_hr`:
   - **Timestamp delta `dt >= 1`:** four strictly disjoint branches:
     - `1..=8`: `0` + `3`-bit `(dt - 1)`
     - `360..=1079` (6h–17h59m): `10` + `Rice(k_dt, zigzag(dt - 720))`
     - `1080..=1800` (18h–30h): `110` + `Rice(k_dt, zigzag(dt - 1440))`
     - All other `dt >= 1`: `111` + `ULEB128(dt - 1)` (decoder rejects values in `1..=8` or `360..=1800`)
   - **Same-period BP prediction:** let `is_am = (240 <= t % 1440 < 720)` and `(base_sys, base_dia) = (is_am ? last_am : last_pm) ?? (prev_sys, prev_dia)`.
     - Systolic delta: `ds = sys - base_sys`, coded as `Rice(k_sys, zigzag(ds))`.
     - Diastolic residual: `pred_dia = clamp(base_dia + (ds >> 1), 30, sys - 1)`, coded as `Rice(k_dia, zigzag(dia - pred_dia))`.
   - **Heart rate (when `hr_mode != 0`):** if `hr_mode == 2`, `has_hr` (`1` bit). When present: first seen HR in the log uses `8`-bit `(hr - 30)`; subsequent HRs code `Rice(k_hr, zigzag(hr - base_hr))` where `base_hr = (is_am ? last_am_hr : last_pm_hr) ?? last_hr`.

### 4.3 Sparse Delta-Indexed Override & Flag Sections

Emitted in fixed order after the readings loop, each only when its corresponding `any_*` header bit is `1`. Each section starts with `ULEB128(entry_count - 1)` (`1 <= entry_count <= count`), followed by `entry_count` strictly increasing reading indices coded via `Rice(3, idx_0)` for the first entry and `Rice(3, idx_j - idx_{j-1} - 1)` for subsequent entries:

1. **`any_arm`:** followed by `2` bits (`0` = `left`, `1` = `right`, `2` = reserved/`MALFORMED`, `3` = `CodeableConcept` escape payload; matching `default_arm` including identical `CodeableConcept` returns `MALFORMED`).
2. **`any_posture`:** followed by `2` bits (`0` = `sitting`, `1` = `standing`, `2` = `supine`, `3` = `CodeableConcept` escape payload; matching `default_posture` including identical `CodeableConcept` returns `MALFORMED`).
3. **`any_cuff`:** followed by `3` bits (`0..=4` = `pediatric..xl`, `5..=6` = reserved/`MALFORMED`, `7` = `CodeableConcept` escape payload; matching `default_cuff` including identical `CodeableConcept` returns `MALFORMED`).
4. **`any_irreg`:** `0` value bits (sets the reading's `bp-smbp#irregular-pulse` component `valueBoolean: true`).
5. **`any_notes`:** `0` value bits in the bit-stream (note text pulled sequentially from `strpool`).

## 5. Canonicality

The encoder deterministically infers the header `default_arm`, `default_posture`, and `default_cuff` values from the per-reading values (requiring `0` whenever any reading omits the attribute, otherwise choosing the mode with deterministic tie-breaking: built-in codes in ascending order, then earliest chronological custom `CodeableConcept`).

After decoding the `Record` and verifying `BitReader::finish()`, `StrPoolReader::finish()`, and canonical mode-inferred defaults, `shc_decode` re-encodes the `Record` with `encode_record` and verifies exact byte-for-byte equality with the input. Any non-optimal string-pool mode, non-optimal Rice `k`, non-canonical timestamp branch, non-canonical default selection, redundant override, unpacked HTTPS URL, non-zero trailing padding bits, or trailing bytes returns `MALFORMED`. Every valid wire payload satisfies `shc_encode(shc_decode(wire)) === wire` bit-for-bit.

## 6. Test Vectors

Checked test vectors exercising normal logs, target goals, UDI devices, per-reading overrides, embedded links, and malformed/unsupported rejections live in [`vectors/`](./vectors/):

- [`vectors/minimal-and-controlled.json`](./vectors/minimal-and-controlled.json)
- [`vectors/negative-and-shlink.json`](./vectors/negative-and-shlink.json)
