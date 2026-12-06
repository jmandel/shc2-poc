# `eye-exam` Wire Format

> Standing: Normative · Wire format

This document specifies the canonical binary payload encoded by `shc_encode` and decoded by `shc_decode` for `eye-exam` (source: `rust/core/src/wire.rs`, `model.rs`, `json.rs`).

## 1. Top-Level Layout & Bounds

Every valid `eye-exam` codec input is a non-empty byte sequence of length `1..=4096` bytes (`0` bytes returns `MALFORMED`; `> 4096` bytes returns `LIMIT`):

```text
[header: 1 byte][strpool section][MSB-first structured bitstream]
```

The structured bitstream is packed MSB-first into bytes and zero-padded to the final byte boundary. Non-zero padding bits and unconsumed trailing bytes are rejected as `MALFORMED`.

## 2. Header Byte (Byte 0)

| Bits | Mask | Field | Meaning |
|---|---|---|---|
| `7..4` | `0xF0` | `version` | Must be `1`. `0` returns `MALFORMED`; `2..=15` return `UNSUPPORTED`. |
| `3` | `0x08` | `has_patient` | `1` iff at least one of `patient.family`, `patient.given`, `patient.birthDate`, or `patient.gender` is present. |
| `2` | `0x04` | `has_clinician` | `1` iff `clinician` is present (and non-empty). |
| `1` | `0x02` | `has_baseline` | `1` iff at least one of `targetIopOdMmHg`, `targetIopOsMmHg`, `pachymetryOdUm`, `pachymetryOsUm`, `glaucomaDiagnosis`, or `dropRegimen` is present. |
| `0` | `0x01` | `has_shlink` | `1` iff an embedded SMART Health Link (`shlink`) is present. |

## 3. String Pool Section (`shc2-codec-kit::strpool`)

Immediately after Byte 0 is a byte-aligned `shc2-codec-kit::strpool` section using profile `PoolProfile::Deflate8k` (`MAX_STR_POOL_BYTES = 2048` uncompressed bytes):

- `0x00`: empty pool (`0` strings).
- Non-empty lead byte `(mode << 6) | low6`: `mode = 0` (raw `\0`-terminated UTF-8), `mode = 1` (static order-0 canonical Huffman, 257 symbols, MSB-first), `mode = 2` (RFC 1951 raw DEFLATE + 8 KiB clinical dictionary), `mode = 3` (`UNSUPPORTED`). `low6 == 0` with `mode != 0` returns `MALFORMED`; `low6 == 63` is followed by canonical ULEB128 `extra` (`len = 63 + extra`).

Strings are pushed and pulled sequentially in exact canonical order (every string must be non-empty valid UTF-8 with no ASCII control bytes `< 0x20` or `0x7F`):

1. `patient.family` — when `has_patient` and `has_family` (`1..=64` B).
2. `patient.given[0..ngiven]` — when `has_patient` (`0..=4` strings, each `1..=64` B).
3. `clinician.name` — when `has_clinician` and `has_name` (`1..=80` B).
4. `clinician.clinicName` — when `has_clinician` and `has_clinic_name` (`1..=96` B).
5. `clinician.phone` — when `has_clinician` and `has_phone` (`1..=32` B).
6. `glaucomaDiagnosis` escape strings — when `has_baseline`, `has_dx == 1`, and `dx == 7`: `CodeableConcept` coding fields (`system` `1..=128` B, `code` `1..=64` B, `display` `1..=128` B for each of `0..=4` codings) and optional `text` (`1..=160` B).
7. `dropRegimen` — when `has_baseline` and `has_drop_regimen` (`1..=160` B).
8. Per visit `i = 0..nvisits-1` (when `has_visits == 1`):
   - Per eye (`od` then `os`), when `has_method` emits a non-predicted custom `tonometryMethod` escape (code `7`): `system` (`1..=128` B) & `code` (`1..=64` B) & optional `display` (`1..=80` B) if `has_coding`, followed by `text` (`1..=80` B) if `has_text`.
   - `visit.note` — when `has_note` (`1..=160` B).
9. Per prescription `k = 0..nprescriptions-1` (when `has_prescriptions == 1`):
   - `prescriber.name` — when `has_prescriber` and `has_name` (`1..=80` B).
   - Per `lensSpecification` `j = 0..nspecs-1`:
     - Custom `product` escape strings (when `product == 3`): `CodeableConcept` coding fields (`system`, `code`, `display`) and optional `text`.
     - `color` (`1..=32` B), `brand` (`1..=64` B), `note` (`1..=128` B), each pushed only when present and not deduplicated against spec `j - 1`.
10. Embedded link text fields — when `has_shlink`: `shlink.url` (stripped of `https://` when `is_https == 1`, `1..=512` B total), custom `shlink.flag` (when `has_flag` and flag code is `3`, `1..=16` B), and `shlink.label` (when `has_label`, `1..=128` B).

After finishing the structured bitstream, `str_pool.finish()` rejects any unconsumed pool bytes as `MALFORMED`.

## 4. MSB-First Structured Bitstream

All calendar dates are integer day offsets since `1900-01-01`, valid range `0..=93501` (`1900-01-01..=2155-12-31`).

### 4.1 Patient *(if `has_patient == 1`)*

| Field | Bits | Notes |
|---|---:|---|
| `has_family` | `1` | Pulls `family` from pool if `1` |
| `ngiven` | `3` | `0..=4`; values `5..=7` return `MALFORMED` |
| `has_birth_date` | `1` | Emits 17-bit `birth_days` if `1` |
| `gender` | `3` | `0` = omitted, `1` = `male`, `2` = `female`, `3` = `other`, `4` = `unknown`; `5..=7` return `MALFORMED` |
| `birth_days` *(if `has_birth_date`)* | `17` | `0..=93501` |

At least one of `has_family`, `ngiven > 0`, `has_birth_date`, or `gender != 0` must be set.

### 4.2 Clinician *(if `has_clinician == 1`)*

| Field | Bits | Notes |
|---|---:|---|
| `has_name`, `has_npi`, `has_clinic_name`, `has_phone` | `1 + 1 + 1 + 1` | At least one must be `1` |
| `npi` *(if `has_npi`)* | `34` | Unsigned integer `0..=9_999_999_999` (10-digit US NPI) |

### 4.3 Baseline & Targets *(if `has_baseline == 1`)*

| Field | Bits | Valid Encoded Range | Decoded Value |
|---|---:|---|---|
| Presence mask (`target_od`, `target_os`, `pachy_od`, `pachy_os`, `dx`, `drop_regimen`) | `6` | `1..=63` | At least one bit must be `1` |
| `targetIopOdMmHg` *(if set)* | `6` | `0..=35` | `v + 5` (`5..=40` mmHg) |
| `targetIopOsMmHg` *(if set)* | `6` | `0..=35` | `v + 5` (`5..=40` mmHg) |
| `pachymetryOdUm` *(if set)* | `9` | `0..=400` | `v + 350` (`350..=750` µm) |
| `pachymetryOsUm` *(if set)* | `9` | `0..=400` | `v + 350` (`350..=750` µm) |
| `glaucomaDiagnosis` *(if set)* | `3` | `0..=7` | `0=none, 1=suspect, 2=poag, 3=pacg, 4=ntg, 5=secondary, 6=ocular-hypertension, 7=CodeableConcept escape` |

When `glaucomaDiagnosis == 7` (or `lensSpecification.product == 3`), a pooled `CodeableConcept` payload follows immediately: `ncodings` (`3` bits, `0..=4`; `5..=7` invalid), `has_text` (`1` bit; `ncodings == 0 && has_text == 0` invalid), then for each coding `has_system` (`1`), `has_code` (`1`), `has_display` (`1`) (at least one must be `1`) with present strings pulled from `strpool`, followed by `text` from `strpool` when `has_text == 1`. Built-in canonical duplicates are rejected as `MALFORMED`.

### 4.4 Longitudinal Visits (`0..=64`)

First write/read `has_visits` (`1` bit). If `has_visits == 1`, write/read `nvisits - 1` (`6` bits → `1..=64` visits). Two independent per-eye predictor states (`pred_od`, `pred_os`) start empty before visit `0`.

For each visit `i = 0..nvisits-1`:

1. **Date:**
   - Visit `0`: `date_days` (`17` bits, `0..=93501`).
   - Visit `i > 0`: tiered day delta `delta = date_days[i] - date_days[i - 1]` (cumulative sum must stay `<= 93501`):
     - `00` (`2` bits): `delta == 0` (same-day diurnal visit)
     - `01` + `7` bits (`9` bits): `delta in 1..=128` (`v = delta - 1`)
     - `10` + `10` bits (`12` bits): `delta in 129..=1152` (`v = delta - 129`)
     - `11` + `17` bits (`19` bits): `delta in 1153..=93501` (`delta <= 1152` returns `MALFORMED`)
2. **Visit flags (`4` bits):** `has_time`, `has_od`, `has_os`, `has_note`. At least one of `has_od` or `has_os` must be `1`.
3. **Optional time (`11` bits if `has_time`):** `time_min` in `0..=1439` (`hh * 60 + mm`; `>= 1440` returns `MALFORMED`). On same-day visits (`delta == 0`), an untimed visit may not follow a timed visit, and consecutive timed visits must satisfy `time_min[i] >= time_min[i - 1]`.
4. **Eye measurements (`od` if `has_od`, then `os` if `has_os`):**
   - **8-bit presence mask (MSB → LSB):** `has_iop`, `has_method`, `has_va_uncorr`, `has_va_corr`, `has_cd`, `has_vf_md`, `has_vf_psd`, `has_rnfl`. Mask `0x00` or `has_method == 1` with `has_iop == 0` returns `MALFORMED`.
   - **3-tier canonical signed delta coder** (used for `iop`, `va_uncorr`, `va_corr`, `vf_md`, `vf_psd`, `rnfl` with each field's `(min, max, full_bits)`):
     - First occurrence for this eye: raw unsigned `(val - min)` in `full_bits` bits.
     - Subsequent occurrence with previous value `prev` and `d = val - prev`:
       - `0` (`1` bit): `d == 0` (unchanged)
       - `10` + `5` bits (`7` bits): `1 <= |d| <= 16`, payload `zigzag(d) - 1` (`0..=31`, where `zigzag(d) = (d << 1) ^ (d >> 63)`)
       - `11` + `full_bits`: `|d| > 16`, payload `(val - min)` (decoder rejects if `|val - prev| <= 16`)
   - **Tonometry method predictor (`0..=7`, `3` bits):**
     - Codes `0..=5`: `goldmann`, `icare-rebound`, `tonopen`, `non-contact-air`, `pneumatonometry`, `perkins`.
     - Code `6`: `other` (`{"text":"Other tonometry method"}`).
     - Code `7`: custom FHIR `CodeableConcept` escape — emits `has_coding` (`1` bit), `has_display` (`1` bit, only when `has_coding == 1`), `has_text` (`1` bit), requiring `has_coding || has_text`, pulling strings from `strpool`. Canonical checks reject built-in SNOMED CT tonometry codes and text-only `"Other tonometry method"`.
     - Subsequent occurrence for this eye: `0` (`1` bit) if identical to previous (including identical custom escape strings), else `1` (`1` bit) + full method payload (decoder rejects if equal to previous).
   - **Small enum predictor** (used for `cupToDiscTenths - 1`, `4` bits, `0..=9`):
     - First occurrence for this eye: raw value in `4` bits.
     - Subsequent occurrence: `0` (`1` bit) if unchanged, else `1` + raw value in `4` bits (decoder rejects if equal to previous).

   | Field | Range | `full_bits` | Coder |
   |---|---|---:|---|
   | `iopMmHgTenths` | `30..=800` (`3.0..=80.0` mmHg) | `10` | 3-tier delta |
   | `tonometryMethod` | `0..=7` (`0..=6` built-in/other, `7` escape) | `3` | Method predictor |
   | `vaUncorrectedLogMarHundredths` | `-30..=300` (`-0.30..=3.00` LogMAR) | `9` | 3-tier delta |
   | `vaCorrectedLogMarHundredths` | `-30..=300` (`-0.30..=3.00` LogMAR) | `9` | 3-tier delta |
   | `cupToDiscTenths` | `1..=10` (`0.1..=1.0`, offset `val - 1`) | `4` | Small enum predictor |
   | `vfMdTenthsDb` | `-350..=100` (`-35.0..=+10.0` dB) | `9` | 3-tier delta |
   | `vfPsdTenthsDb` | `0..=200` (`0.0..=20.0` dB) | `8` | 3-tier delta |
   | `rnflAvgUm` | `30..=150` µm | `7` | 3-tier delta |

### 4.5 Optical Prescriptions (`0..=4`)

First write/read `has_prescriptions` (`1` bit). Cross-field check: `has_visits == 0 && has_prescriptions == 0` returns `MALFORMED`. If `has_prescriptions == 1`, write/read `nprescriptions - 1` (`2` bits → `1..=4` prescriptions).

For each prescription `k = 0..nprescriptions-1`:

1. **Prescription header:** `has_prescriber` (`1` bit), `has_expires` (`1` bit), `has_pd` (`1` bit), `date_written_days` (`17` bits, `0..=93501`).
2. **Expiration offset *(if `has_expires`)*:** `expires_offset` (`12` bits, `1..=4095`; `0` or `date_written_days + expires_offset > 93501` returns `MALFORMED`).
3. **Per-prescription prescriber *(if `has_prescriber`)*:** `has_name` (`1` bit), `has_npi` (`1` bit) — at least one must be `1`. If `has_name`, pull `name` (`1..=80` B) from pool; if `has_npi`, read `npi` (`34` bits, `0..=9_999_999_999`).
4. **Pupillary distance *(if `has_pd`)*:** `has_pd_binoc` (`1` bit), `has_pd_right` (`1` bit), `has_pd_left` (`1` bit) — at least one must be `1`.
   - `pdMm` *(if `has_pd_binoc`)*: `7` bits (`0..=70`, decoded `(v + 90) / 2` mm → `45.0..=80.0` mm).
   - `pdRightMm` *(if `has_pd_right`)*: `6` bits (`0..=50`, decoded `(v + 40) / 2` mm → `20.0..=45.0` mm).
   - `pdLeftMm` *(if `has_pd_left`)*: `6` bits (`0..=50`, decoded `(v + 40) / 2` mm → `20.0..=45.0` mm).
5. **Lens specifications:** `nspecs - 1` (`2` bits → `1..=4` specs). For each spec `j = 0..nspecs-1`:
   - **16-bit spec header:** `product` (`2` bits: `0=lens, 1=contact, 2=reserved/invalid, 3=CodeableConcept escape`), `eye` (`1` bit: `0=right, 1=left`), `has_sphere` (`1`), `has_cylinder` (`1`), `has_axis` (`1`), `has_add` (`1`), `nprism` (`2` bits, `0..=2`; `3` invalid), `has_power` (`1`), `has_back_curve` (`1`), `has_diameter` (`1`), `has_duration` (`1`), `has_color` (`1`), `has_brand` (`1`), `has_note` (`1`).
   - **Custom `product` escape *(if `product == 3`)*:** pooled `CodeableConcept` payload (same layout as `glaucomaDiagnosis == 7`); canonical duplicates of built-in `"lens"` or `"contact"` return `MALFORMED`.
   - **Optical fields (present bits only):**

     | Field | Bits | Valid Encoded Range | Decoded Value |
     |---|---:|---|---|
     | `sphere` | `8` | `0..=200` | `(v - 100) / 4` D (`-25.00..=+25.00` D) |
     | `cylinder` | `7` | `0..=96` | `(v - 48) / 4` D (`-12.00..=+12.00` D) |
     | `axis` | `8` | `0..=179` | `v + 1` (`1..=180` deg) |
     | `add` | `5` | `0..=19` | `(v + 1) / 4` D (`+0.25..=+5.00` D) |
     | `prism[0..nprism]` | `7 + 2` each | `amt: 0..=79`, `base: 0..=3` | `(amt + 1) / 4` Δ (`0.25..=20.00`), `0=up, 1=down, 2=in, 3=out` |
     | `power` | `8` | `0..=200` | `(v - 100) / 4` D (`-25.00..=+25.00` D) |
     | `backCurve` | `9` | `0..=500` | `(v + 600) / 100` mm (`6.00..=11.00` mm) |
     | `diameter` | `7` | `0..=100` | `(v + 80) / 10` mm (`8.0..=18.0` mm) |
     | `duration` | `9 + 2` | `val: 0..=364`, `unit: 0..=3` | `val + 1` (`1..=365`), `0=d, 1=wk, 2=mo, 3=a` |

   - **Adjacent lens string deduplication (`color`, `brand`, `note`):** When spec `j > 0` and spec `j - 1` also had that field present, emit `1` (`1` bit) to reuse spec `j - 1`'s string verbatim, or `0` (`1` bit) followed by pulling a new string from `strpool` (decoder rejects `0` if the new string equals spec `j - 1`'s string).

### 4.6 Optional Embedded SMART Health Link *(if `has_shlink == 1`)*

Encoded via `shc2_codec_kit::encode_shlink_pooled`:

| Field | Bits | Notes |
|---|---:|---|
| `is_https` | `1` | `1` strips leading `"https://"` before pooling URL body; `0` pools full URL |
| `key` | `256` | Exact 32 raw bytes of the 43-character unpadded base64url key (never pooled) |
| `has_exp`, `has_flag`, `has_label` | `1 + 1 + 1` | Presence bits |
| `exp` *(if `has_exp`)* | ULEB128 | Canonical ULEB128 UNIX epoch seconds |
| `flag_kind` *(if `has_flag`)* | `2` | `0` = `"L"`, `1` = `"P"`, `2` = `"LP"`, `3` = custom string pulled from pool |

## 5. Canonicality

After finishing the bitstream and string pool, `decode_wire` re-encodes the decoded `EyeExamRecord` with `encode_wire` and requires exact byte equality with the input. Any suboptimal string pool mode, non-elided `https://` URL, literal `"L"`/`"P"`/`"LP"` custom flag, suboptimal date/measurement delta, un-deduplicated identical adjacent lens string, non-canonical custom tonometry escape, non-zero trailing padding bit, or extra byte returns `MALFORMED`.

## 6. Test Vectors

Checked test vectors exercising single-visit screening, pure optical prescriptions (`visits: []`), 12-visit longitudinal POAG + progressive eyeglasses Rx + embedded SMART Health Link, and negative rejection cases live in [`vectors/`](./vectors/):

- [`vectors/minimal-screening.json`](./vectors/minimal-screening.json)
- [`vectors/glasses-and-contacts-rx.json`](./vectors/glasses-and-contacts-rx.json)
- [`vectors/poag-and-negative.json`](./vectors/poag-and-negative.json)
