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
| `3` | `0x08` | `has_patient` | `1` iff at least one of `Patient.name`, `Patient.birthDate`, or `Patient.gender` is present. |
| `2` | `0x04` | `has_providers` | `1` iff at least one `Practitioner` or `Organization` is present. |
| `1` | `0x02` | `has_baseline` | `1` iff at least one of target IOP `Goal`, pachymetry `Observation`, `Condition`, or `MedicationStatement` is present. |
| `0` | `0x01` | `has_shlink` | `1` iff an embedded SMART Health Link (`shlink`) is present. |

## 3. String Pool Section (`shc2-codec-kit::strpool`)

Immediately after Byte 0 is a byte-aligned `shc2-codec-kit::strpool` section using profile `PoolProfile::Deflate8k` (`MAX_STR_POOL_BYTES = 2048` uncompressed bytes):

- `0x00`: empty pool (`0` strings).
- Non-empty lead byte `(mode << 6) | low6`: `mode = 0` (raw `\0`-terminated UTF-8), `mode = 1` (static order-0 canonical Huffman, 257 symbols, MSB-first), `mode = 2` (RFC 1951 raw DEFLATE + 8 KiB clinical dictionary), `mode = 3` (`UNSUPPORTED`). `low6 == 0` with `mode != 0` returns `MALFORMED`; `low6 == 63` is followed by canonical ULEB128 `extra` (`len = 63 + extra`).

Strings are pushed and pulled sequentially in exact canonical order (every string must be non-empty valid UTF-8 with no ASCII control bytes `< 0x20` or `0x7F`):

1. `Patient.name[0].family` (`1..=64` B) and `given[0..ngiven]` (`0..=4` strings, each `1..=64` B) — when `has_patient == 1`.
2. `Practitioner[0..npractitioners]` — for each practitioner: optional `name[0].text` (`1..=80` B) and optional `telecom[0].value` (`1..=32` B) — when `has_providers == 1`.
3. `Organization` — required `name` (`1..=96` B) and optional `telecom[0].value` (`1..=32` B) — when `has_providers == 1` and `has_org == 1`.
4. `Condition.code` custom escape strings (`dx == 7`) — `CodeableConcept` coding fields (`system` `1..=128` B, `code` `1..=64` B, `display` `1..=128` B for each of `0..=4` codings) and optional `text` (`1..=160` B) — when `has_baseline == 1`.
5. `MedicationStatement.medicationCodeableConcept.text` (`1..=160` B) — when `has_baseline == 1` and present.
6. Per visit `i = 0..nvisits-1` (when `has_visits == 1`):
   - Per eye (OD then OS), when `has_method` emits a non-predicted custom `Observation.method` escape (code `7`): `system` (`1..=128` B), `code` (`1..=64` B), optional `display` (`1..=80` B) if `has_coding`, followed by `text` (`1..=80` B) if `has_text`.
   - Visit `Observation.note[0].text` (`1..=160` B) — when `has_note == 1`.
7. Per prescription `k = 0..nprescriptions-1` (when `has_prescriptions == 1`):
   - Per `lensSpecification` `j = 0..nspecs-1`:
     - Custom `product` escape strings (`product == 3`): `CodeableConcept` coding fields and optional `text`.
     - `color` (`1..=32` B), `brand` (`1..=64` B), `note[0].text` (`1..=128` B), each pushed only when present and not deduplicated against spec `j - 1`.
8. Embedded link text fields — when `has_shlink == 1`: `shlink.url` (stripped of `https://` when `is_https == 1`, `1..=512` B total), custom `shlink.flag` (`1..=16` B), and `shlink.label` (`1..=128` B).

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

### 4.2 Providers *(if `has_providers == 1`)*

| Field | Bits | Notes |
|---|---:|---|
| `npractitioners` | `3` | `0..=5`; values `6..=7` return `MALFORMED` |
| `has_org` | `1` | `npractitioners == 0 && has_org == 0` returns `MALFORMED` |
| Per `Practitioner` `0..npractitioners-1` | `3` + optional `34` | `has_name`, `has_npi`, `has_phone` (at least one `1`); if `has_npi`, 34-bit US NPI `0..=9_999_999_999` |
| `Organization` *(if `has_org`)* | `1` | Pulls `name` from pool, then `has_phone` (`1` bit; pulls `phone` if `1`) |

Practitioners are stored in strict canonical first-use order (exam performer `Practitioner` at index `0` if present, followed by distinct `VisionPrescription.prescriber` practitioners in prescription order). Unreferenced or out-of-order practitioner entries return `MALFORMED`.

### 4.3 Baseline & Targets *(if `has_baseline == 1`)*

| Field | Bits | Valid Encoded Range | Decoded Value |
|---|---:|---|---|
| Presence mask (`target_od`, `target_os`, `pachy_od`, `pachy_os`, `dx`, `drop_regimen`) | `6` | `1..=63` | At least one bit must be `1` |
| Target IOP OD *(if set)* | `6` | `0..=35` | `v + 5` (`5..=40` mmHg) |
| Target IOP OS *(if set)* | `6` | `0..=35` | `v + 5` (`5..=40` mmHg) |
| Pachymetry OD *(if set)* | `9` | `0..=400` | `v + 350` (`350..=750` um) |
| Pachymetry OS *(if set)* | `9` | `0..=400` | `v + 350` (`350..=750` um) |
| Diagnosis *(if set)* | `3` (+ optional `1`) | `0..=7` | `0=refuted glaucoma, 1=suspect, 2=poag, 3=pacg, 4=ntg, 5=secondary, 6=ocular-hypertension, 7=CodeableConcept escape`; when `dx >= 2`, followed by 1-bit `dx_unconfirmed` (`0=confirmed`, `1=unconfirmed`) |

When `dx == 7` (or `lensSpecification.product == 3`), a pooled `CodeableConcept` payload follows: `ncodings` (`3` bits, `0..=4`), `has_text` (`1` bit; `ncodings == 0 && has_text == 0` invalid), then per coding `has_system`, `has_code`, `has_display` (at least one `1`), pulling strings from `strpool`. Canonical duplicates of built-in codes return `MALFORMED`.

### 4.4 Exam Performer Binding & Longitudinal Visits (`0..=64`)

1. Write/read `has_visits` (`1` bit). Let `has_exams = has_visits || has_pachy_od || has_pachy_os`.
2. **Exam performer *(if `has_exams && has_providers`)*:**
   - If `npractitioners > 0 && has_org`: `2` bits (`0 = none`, `1 = practitioners[0]`, `2 = organization`, `3 = MALFORMED`).
   - Else if `npractitioners > 0`: `1` bit (`0 = none`, `1 = practitioners[0]`).
   - Else (`has_org` only): `1` bit (`0 = none`, `1 = organization`).
3. If `has_visits == 1`, write/read `nvisits - 1` (`6` bits -> `1..=64` visits). Two independent per-eye predictor states (`pred_od`, `pred_os`) and one timezone-offset predictor (`prev_tz`) start empty before visit `0`.

For each visit `i = 0..nvisits-1`:

1. **Date:**
   - Visit `0`: `date_days` (`17` bits, `0..=93501`).
   - Visit `i > 0`: tiered day delta `delta = date_days[i] - date_days[i - 1]` (cumulative sum `<= 93501`):
     - `00` (`2` bits): `delta == 0` (same-day diurnal visit)
     - `01` + `7` bits (`9` bits): `delta in 1..=128` (`v = delta - 1`)
     - `10` + `10` bits (`12` bits): `delta in 129..=1152` (`v = delta - 129`)
     - `11` + `17` bits (`19` bits): `delta in 1153..=93501` (`delta <= 1152` returns `MALFORMED`)
2. **Visit flags (`4` bits):** `has_time`, `has_od`, `has_os`, `has_note`. At least one of `has_od` or `has_os` must be `1`.
3. **Optional time & explicit UTC offset *(if `has_time`)*:**
   - `time_min` (`11` bits, `0..=1439`; `>= 1440` returns `MALFORMED`).
   - `tz_q15` (small-enum predictor, `7` bits raw `0..=104` representing `-48..=+56` 15-minute increments, i.e., `-12:00..=+14:00`; `0` bit when unchanged from the previous timed visit, else `1` + `7` bits).
   - Visits MUST be strictly chronologically ordered by `(date_days, has_time, time_min, tz_q15)`.
4. **Eye measurements (`od` if `has_od`, then `os` if `has_os`):**
   - **10-bit presence mask (MSB -> LSB):** `has_refraction`, `has_va_habitual`, `has_iop`, `has_method`, `has_va_uncorr`, `has_va_corr`, `has_cd`, `has_vf_md`, `has_vf_psd`, `has_rnfl`. Mask `0x000` or `has_method == 1` with `has_iop == 0` returns `MALFORMED`.
   - **3-tier canonical signed delta coder** (`0` if unchanged; `10` + 5-bit `zigzag(d) - 1` if `1 <= |d| <= 16`; `11` + raw `full_bits` if `|d| > 16`):

   | Measurement | Exact Range (scaled integer) | `full_bits` | Coder |
   |---|---|---:|---|
   | IOP (`0.1` mmHg) | `30..=800` (`3.0..=80.0` mmHg) | `10` | 3-tier delta |
   | Tonometry method | `0..=7` (`0..=6` built-in/other, `7` coded escape) | `3` | Method predictor |
   | Uncorrected VA (`0.01` LogMAR) | `-30..=300` (`-0.30..=3.00` LogMAR) | `9` | 3-tier delta |
   | Best-corrected VA (`0.01` LogMAR) | `-30..=300` (`-0.30..=3.00` LogMAR) | `9` | 3-tier delta |
   | Habitual/corrected VA (`0.01` LogMAR, `SNOMED#397536007`) | `-30..=300` (`-0.30..=3.00` LogMAR) | `9` | 3-tier delta |
   | Vertical C/D ratio (`0.1`) | `1..=10` (`0.1..=1.0`, offset `val - 1`) | `4` | Small enum predictor |
   | VF Mean Deviation (`0.1` dB) | `-350..=100` (`-35.0..=+10.0` dB) | `9` | 3-tier delta |
   | VF Pattern Std Dev (`0.1` dB) | `0..=200` (`0.0..=20.0` dB) | `8` | 3-tier delta |
   | OCT RNFL thickness (`1` um) | `30..=150` um | `7` | 3-tier delta |
   | Clinical refraction (`SNOMED#251794006`) | 3-bit `ref_mask` (`has_sphere`, `has_cyl`, `has_axis`; `1..=7`), sphere (`8`b `-30.00..=+30.00` D in `0.25` D), cylinder (`7`b `-15.00..=+15.00` D in `0.25` D), axis (`8`b `1..=180` deg) | `3..=26` | Fixed-point |

Deterministic Eyes on FHIR `BodyStructure` stubs (OD and/or OS) require **0 wire bytes**: they are synthesized automatically on decode whenever any OD or OS observation is present and referenced from every lateralized `Observation.bodySite.extension[bodySite]`.

### 4.5 Optical Prescriptions (`0..=4`)

First write/read `has_prescriptions` (`1` bit). Cross-field check: `has_visits == 0 && has_prescriptions == 0` returns `MALFORMED`. If `has_prescriptions == 1`, write/read `nprescriptions - 1` (`2` bits -> `1..=4`).

For each prescription `k = 0..nprescriptions-1`:

1. **Prescriber binding *(if `npractitioners > 0`)*:** `has_prescriber` (`1` bit); if `1`, practitioner table index in `ceil(log2(npractitioners))` bits (`0` bits when `npractitioners == 1`, `1` bit for `2`, `2` bits for `3..=4`, `3` bits for `5`). When omitted (or `npractitioners == 0`), `VisionPrescription.prescriber` decodes to `data-absent-reason: unknown`.
2. **Prescription header:** `has_expires` (`1` bit), `has_pd` (`1` bit), `date_written_days` (`17` bits, `0..=93501`).
3. **Expiration offset *(if `has_expires`)*:** `expires_offset` (`12` bits, `1..=4095`; `0` or `date_written_days + expires_offset > 93501` returns `MALFORMED`).
4. **Pupillary distance *(if `has_pd`)*:** `has_pd_binoc` (`1`), `has_pd_right` (`1`), `has_pd_left` (`1`) — at least one `1`:
   - Binocular PD (`7` bits, `0..=70` -> `45.0..=80.0` mm in `0.5` mm steps).
   - Right/left monocular PD (`6` bits each, `0..=50` -> `20.0..=45.0` mm in `0.5` mm steps).
5. **Lens specifications:** `nspecs - 1` (`2` bits -> `1..=4` specs). Each spec starts with a 16-bit header (`product` `2` bits, `eye` `1` bit, presence flags, `nprism` `2` bits), followed by optional custom `product` escape, fixed-point optical powers (`sphere` 8b, `cylinder` 7b, `axis` 8b, `add` 5b, `prism` 7b+2b each, `power` 8b, `backCurve` 9b, `diameter` 7b, `duration` 9b+2b), and adjacent-deduplicated strings (`color`, `brand`, `note`).

### 4.6 Optional Embedded SMART Health Link *(if `has_shlink == 1`)*

Encoded via `shc2_codec_kit::encode_shlink_pooled` (`is_https` 1 bit, raw 256-bit key, `has_exp`/`has_flag`/`has_label`, canonical ULEB128 `exp`, 2-bit flag code).

## 5. Canonicality

After finishing the bitstream and string pool, `decode_wire` verifies practitioner table canonicality, re-encodes the decoded `EyeExamRecord` with `encode_wire`, and requires exact byte equality with the input. `shc_encode(shc_decode(wire)) === wire` holds bit-for-bit across all valid payloads.

## 6. Test Vectors

Checked test vectors live in [`vectors/`](./vectors/):

- [`vectors/minimal-screening.json`](./vectors/minimal-screening.json)
- [`vectors/glasses-and-contacts-rx.json`](./vectors/glasses-and-contacts-rx.json)
- [`vectors/poag-and-negative.json`](./vectors/poag-and-negative.json)
