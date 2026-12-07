# `ecg-strip` Wire Format

> Standing: Normative · Wire format

This document specifies the canonical binary payload encoded by `shc_encode` and decoded by `shc_decode` for `ecg-strip` (source: `rust/core/src/wire.rs`, `dsp.rs`, `model.rs`, `util.rs`).

## 1. Top-Level Layout & Bounds

Every valid `ecg-strip` codec input is a non-empty byte sequence of length `1..=4096` bytes (`0` bytes returns `MALFORMED`; `> 4096` bytes returns `LIMIT`):

```text
Clinical strip (shlink_only = 0):
[header: 1 byte][strpool section][structured metadata][optional shlink section][lead 0]...[lead L-1]

Link-only card (shlink_only = 1, header = 0xC0):
[header: 0xC0][strpool section][shlink bitstream]
```

Multi-byte fixed integers are little-endian. Varints use canonical unsigned LEB128 (shortest form, up to 5 bytes / `u32`; overlong encodings and overflows return `MALFORMED`). Signed zigzag mapping is `zigzag(v) = ((v << 1) ^ (v >> 31)) as u32` with inverse `((z >> 1) as i32) ^ -((z & 1) as i32)`.

### Bounded Dimensions

`shc_encode` parses the closed FHIR R4 card-contents envelope (`Shc2EcgStripCardContents` in [`model.d.ts`](./model.d.ts)) into an internal `EcgStrip` struct (`rust/core/src/model.rs`). Every wire field below maps directly from its FHIR R4 path:

| Wire Field / Dimension | FHIR R4 Source Path | Valid Range | Error on Violation |
|---|---|---|---|
| Codec input size | Encoded wire payload | `1..=4096` bytes | `MALFORMED` (empty) / `LIMIT` (`> 4096`) |
| Sampling rate (`sample_rate_hz`) | `1000 / Observation.valueSampledData.period` | `50..=1000` Hz | `MALFORMED` |
| Resolution (`uv_per_unit`) | `Observation.valueSampledData.factor * 1000` | `1..=1000` µV/LSB | `MALFORMED` |
| Direct lead count (`leads_len`) | `Shc2EcgStripLeadObservation` entries | `1..=12` unique leads | `MALFORMED` |
| Samples per lead (`num_samples`) | Space-separated tokens in `Observation.valueSampledData.data` | `1..=12000` (equal across all leads) | `MALFORMED` |
| Total samples (`leads_len * num_samples`) | Total direct samples across leads | `<= 24000` | `LIMIT` |
| Sample value (`x[i]`) | Integer ADC sample in `Observation.valueSampledData.data` | `-32768..=32767` (`i16`) | `MALFORMED` |
| Uncompressed string pool | Pooled FHIR & `shlink` text strings | `<= 4096` bytes | `LIMIT` |

## 2. Header Byte (Byte 0)

| Bits | Field | Meaning |
|---|---|---|
| `1..0` | `version` | Must be `0` (format version 1). Values `1..=3` return `UNSUPPORTED`. |
| `2` | `has_patient` | `1` if optional patient section is present. |
| `3` | `has_source` | `1` if optional device source section is present. |
| `4` | `has_interpretation` | `1` if optional clinical interpretation section is present. |
| `5` | `has_note` | `1` if optional attribution note is present. |
| `6` | `has_shlink` | `1` if an embedded SMART Health Link (`shc2-codec-kit::shlink`) is present. |
| `7` | `shlink_only` | `1` for `{ shlink }`-only cards (no clinical strip). Requires `has_shlink == 1` and bits `5..2 == 0` (`header == 0xC0`), else `MALFORMED`. |

## 3. String Pool Section (`shc2-codec-kit::strpool`)

Immediately following Byte 0 is a byte-aligned `shc2-codec-kit::strpool` section using profile `PoolProfile::Deflate8k` (`MAX_POOL_RAW = 4096` bytes):

- `0x00`: empty pool (`0` strings, `0` payload bytes follow).
- Non-empty lead byte `(mode << 6) | low6`:
  - `mode = 0`: raw `\0`-terminated UTF-8 strings.
  - `mode = 1`: static order-0 canonical Huffman (`257` symbols: bytes `0..=255` + `EOF = 256`, MSB-first, zero-padded to byte boundary; non-zero padding bits or trailing bytes return `MALFORMED`).
  - `mode = 2`: RFC 1951 raw DEFLATE initialized with the kit's 8 KiB clinical preset dictionary.
  - `mode = 3`: reserved; returns `UNSUPPORTED`.
  - `low6 == 0` with `mode != 0` returns `MALFORMED`.
  - `low6 < 63`: encoded pool byte length is `low6`.
  - `low6 == 63`: followed by canonical ULEB128 `extra`; encoded byte length is `63 + extra`.
- Followed immediately by `len` encoded pool bytes. The encoder chooses the strictly smallest mode among `0`, `1`, and `2` (ties keep the lower mode).

Strings are pushed during encoding and pulled sequentially during decoding in exact canonical order:

1. `Observation.effectiveDateTime` (wire field `recorded_at`) — only when `rec_tag == 0` (`1..=40` bytes).
2. `Patient.name[0].family` — when `has_patient` and `(pf & 0x01) != 0` (`1..=80` bytes).
3. `Patient.name[0].given[0..given_len]` — when `has_patient` and `(pf & 0x02) != 0` (`1..=4` strings, each `1..=80` bytes).
4. `Patient.birthDate` — when `has_patient`, `(pf & 0x04) != 0`, and `btag == 1` (`1..=10` bytes).
5. `Device.deviceName[0].name` — when `has_source` (`1..=160` bytes).
6. `Device.version[0].value` — when `has_source` (always present in the pool; `0` bytes when omitted, else `1..=80` bytes).
7. `Observation.interpretation[0].coding[0].system` — when `has_interpretation` and `(iflags & 0x03) == 3` (`1..=160` bytes).
8. `Observation.interpretation[0].coding[0].code` — when `has_interpretation` and `(iflags & 0x04) != 0` (`1..=80` bytes).
9. `Observation.interpretation[0].coding[0].display` — when `has_interpretation` and `(iflags & 0x08) != 0` (`1..=160` bytes).
10. `Observation.interpretation[0].text` — when `has_interpretation` and `(iflags & 0x10) != 0` (`1..=240` bytes).
11. `Observation.note[0].text` — when `has_note` (`1..=240` bytes).
12. Embedded link text fields — when `has_shlink` (or solely these when `shlink_only == 1`): `shlink.url` body (stripped of `"https://"` when `is_https == 1`, `1..=512` bytes total), custom `shlink.flag` (when `has_flag` and `flag_kind == 3`, `1..=16` bytes), and `shlink.label` (when `has_label`, `1..=128` bytes).
13. Custom lead `Observation.code` (`CodeableConcept`) strings — for each lead `k = 0..leads_len` with `lead_id == 15`: per coding `0..ncodings` present `system` (`1..=160` B), `code` (`1..=80` B), `display` (`1..=160` B), followed by optional `text` (`1..=240` B).

After decoding all leads (or the link bitstream when `shlink_only == 1`), `pool.finish()` asserts that zero bytes remain in the decoded pool; unconsumed trailing strings return `MALFORMED`.

## 4. Structured Metadata

Immediately following the string pool section:

1. **Recording timestamp (`Observation.effectiveDateTime`):**
   - `rec_tag` (`u8`):
     - `1`: exact UTC instant `YYYY-MM-DDThh:mm:ssZ` in `1970..=2105`, followed by 4-byte `u32` LE Unix epoch seconds.
     - `0`: arbitrary valid FHIR `dateTime` string (`1..=40` ASCII bytes), pulled from the string pool.
     - Any other tag returns `MALFORMED`.
2. **Sampling & dimensions:**
   - `sample_rate_hz - 50` (ULEB128; decoded value must be `<= 1000`, corresponding to `Observation.valueSampledData.period = 1000 / sample_rate_hz` ms).
   - `uv_per_unit - 1` (ULEB128; decoded value must be `<= 1000`, corresponding to `Observation.valueSampledData.factor = uv_per_unit / 1000` mV/LSB).
   - `leads_byte` (`u8`):
     - Bits `3..0`: `leads_len` (`1..=12`; `0` or `> 12` returns `MALFORMED`).
     - Bits `6..4`: reserved (`0`; any non-zero bit returns `MALFORMED`).
     - Bit `7`: `derive_limb_leads` (`1` when the Bundle includes all four verified `codec-derived` limb leads `III`, `aVR`, `aVL`, `aVF` alongside direct leads `I` and `II`; `0` otherwise). When `1`, `leads_len` MUST be `2` and the two wire leads MUST be built-in `I` (`lead_id = 0`) followed by `II` (`lead_id = 1`); any other lead count or lead order returns `MALFORMED`. When `0`, `leads_byte` is identically `leads_len` (`0x01..=0x0C`).
   - `num_samples - 1` (ULEB128; decoded value `1..=12000`, `leads_len * num_samples <= 24000`).
3. **Optional Patient (`has_patient == 1`):**
   - `pf` (`u8`): must be non-zero with bits `7..3 == 0`.
     - Bit `0`: `family` present (pulled from pool).
     - Bit `1`: `given` present; followed by `given_len` (`u8`, `1..=4`), then `given_len` strings pulled from pool.
     - Bit `2`: `birthDate` present; followed by `btag` (`u8`):
       - `0`: exact `YYYY-MM-DD` in `1900-01-01..=2079-06-06`, followed by `u16` LE day offset since `1900-01-01`.
       - `1`: valid FHIR `date` (`YYYY`, `YYYY-MM`, or out-of-range `YYYY-MM-DD`), pulled from pool.
       - Any other tag returns `MALFORMED`.
4. **Optional Source (`has_source == 1`):**
   - No structured bytes; pulls `name` (non-empty) and `version` (empty means absent) from pool.
5. **Optional Interpretation (`has_interpretation == 1`):**
   - `iflags` (`u8`): bits `7..5` must be `0`.
     - Bits `1..0` (`sys_mode`): `0` = none, `1` = `http://snomed.info/sct`, `2` = `http://loinc.org`, `3` = custom URI pulled from pool.
     - Bit `2`: `code` present (pulled from pool).
     - Bit `3`: `display` present (pulled from pool).
     - Bit `4`: `text` present (pulled from pool).
   - Must contain at least `code` or `text`.
6. **Optional Note (`has_note == 1`):**
   - No structured bytes; pulls `note` from pool.
7. **Optional Embedded SMART Health Link (`has_shlink == 1`):**
   - Encoded via `shc2_codec_kit::encode_shlink_pooled` (`is_https` 1 bit, 32 raw key bytes, `has_exp`/`has_flag`/`has_label` 3 bits, optional canonical ULEB128 `exp`, optional 2-bit `flag_kind`: `0="L", 1="P", 2="LP", 3=custom`, zero-padded to byte boundary).
   - When `shlink_only == 0`: preceded by `shlink_bytes_len` (ULEB128) followed by `shlink_bytes_len` bytes.
   - When `shlink_only == 1` (`header == 0xC0`): occupies the entire payload after the string pool section directly to EOF (no clinical metadata and no length prefix).

## 5. Per-Lead Waveform Blocks *(when `shlink_only == 0`)*

For each lead `k = 0..leads_len` (built-in lead IDs and custom `CodeableConcept`s must be unique within the strip):

1. **Lead header (`u8`):**
   - Bits `3..0`: `lead_id` (`0..=13` built-in fast path: `0=I`, `1=II`, `2=III`, `3=aVR`, `4=aVL`, `5=aVF`, `6=V1`, `7=V2`, `8=V3`, `9=V4`, `10=V5`, `11=V6`, `12=MLII`, `13=MLIII`; `14` reserved/invalid returns `MALFORMED`; `15` = custom `CodeableConcept` escape sentinel).
   - Bits `5..4`: `pred_id` (`0..=3`).
   - Bits `7..6`: reserved (`0`; non-zero returns `MALFORMED`).
2. **Custom Lead `CodeableConcept` Header *(only when `lead_id == 15`)*:**
   - `cc_hdr` (`u8`): bits `2..0` = `ncodings` (`0..=4`), bit `3` = `has_text`, bits `7..4` = `0` (reserved). Rejects `ncodings > 4` or `ncodings == 0 && !has_text`.
   - For each coding `0..ncodings`: `c_flags` (`u8`, bit `0` = `has_system`, bit `1` = `has_code`, bit `2` = `has_display`, bits `7..3` = `0`; `0` invalid), pulling present strings from `strpool`.
   - If `has_text == 1`: pulls `text` from `strpool`.
   - Canonical duplicates of the 14 built-in leads' emitted `Observation.code` return `MALFORMED`.
3. **Initial sample `x[0]`:** `zigzag(x[0] as i32)` as ULEB128; decoded value must be in `-32768..=32767`.
4. **Chunk bytes:**
   - If `k + 1 < leads_len`: `chunk_len` (ULEB128) followed by `chunk_len` bytes.
   - If `k + 1 == leads_len`: all remaining bytes of the payload to EOF.
   - If `num_samples == 1`, `chunk` must be empty.

### 5.1 Integer Predictors

State initializes at sample `0` with `prev1 = prev2 = x[0]`, `w0 = 512`, `w1 = w2 = 0`, `d1 = d2 = d3 = 0`. For each sample `i = 1..num_samples`:

| `pred_id` | Prediction `p` |
|---:|---|
| `0` | `prev1` (1st-order delta) |
| `1` | `2 * prev1 - prev2` (2nd-order linear) |
| `2` | `(7 * prev1 - 3 * prev2 + 2) >> 2` (damped AR(2)) |
| `3` | `clamp(prev1 + ((w0 * d1 + w1 * d2 + w2 * d3 + 512) >> 10), -32768, 32767)` (3-tap Q10 delta-LMS) |

The residual is `r = actual - p`. After coding `r`:
- For `pred_id == 3`: with `e = clamp(r, -64, 64)` and `ck = clamp(dk, -64, 64)`, update `wk = clamp(wk + ((e * ck) >> 6), -2048, 2048)` for `k ∈ {0,1,2}`, then shift `d3 = d2; d2 = d1; d1 = actual - prev1`.
- Update `prev2 = prev1; prev1 = actual`.

The encoder evaluates all 4 predictors (`0..=3`) per lead and selects the strictly shortest chunk (lowest `pred_id` breaks ties).

### 5.2 6-Context Activity-Adaptive Range Coder

Each lead chunk (`num_samples > 1`) is coded by a 32-bit carryless multi-symbol and binary range coder (`TOP = 1 << 24`, initial `range = 0xFFFF_FFFF`, leading carry byte suppressed, minimal trailing-zero-trimmed flush `nz`; decoder rejects initial `code == 0xFFFF_FFFF`).

- **Activity EMA:** `ema_x4` starts at `8`. After each residual `r`, `ema_x4 = (ema_x4 * 3 + (min(|r|, 255) << 2) + 2) >> 2`.
- **Context selection:** from `ema = ema_x4 >> 2`: `0` → ctx `0`, `1` → ctx `1`, `2..=3` → ctx `2`, `4..=7` → ctx `3`, `8..=18` → ctx `4`, `>= 19` → ctx `5`.
- **Primary alphabet (`16` symbols per context):** initialized to `[16, 12, 12, 8, 8, 6, 6, 4, 4, 3, 3, 2, 2, 2, 2, 4]` (`total = 94`). Each coded symbol increments its frequency and total by `8`; when `total > 2048`, all 16 frequencies are halved via `(f + 1) >> 1` and summed.
- **Residual coding (`z = zigzag(r)`):**
  - If `z < 15`: code symbol `sym = z`.
  - If `z >= 15`: code escape symbol `15`, then code `v = (z - 15) + 2` (`>= 2`) using order-1 Exp-Golomb:
    - Let `bits = floor(log2(v))` (`>= 1`) and `unary = bits - 1`.
    - Code `unary` `1`-bits followed by one `0`-bit using 16 adaptive binary probabilities `esc_probs[min(u, 15)]` (initialized to `32768`; update on `0`: `p += (65536 - p) >> 4`, on `1`: `p -= p >> 4`).
    - Code the `bits` low bits of `v` MSB-first with fixed probability `p0 = 32768`.
    - Decoder rejects `unary > 16` or `z > 131072` as `MALFORMED`.

### 5.3 Deterministic 6-Lead Limb Reconstruction *(when `derive_limb_leads == 1`)*

When bit `7` of `leads_byte` is `1`, only simultaneous leads `I` (`lead_id = 0`) and `II` (`lead_id = 1`) are encoded on the wire. During `shc_decode`, after lossless reconstruction of `I[0..N]` and `II[0..N]` as signed 16-bit integers (`-32768..=32767`), `shc_decode` deterministically reconstructs leads `III` (`lead_id = 2`), `aVR` (`lead_id = 3`), `aVL` (`lead_id = 4`), and `aVF` (`lead_id = 5`) using pure 32-bit signed integer arithmetic (zero floating-point instructions, zero overflow, truncating integer division toward zero `/` as in Rust `i32` and JS `Math.trunc`):

```text
III[n] = II[n] - I[n]
aVR[n] = -(I[n] + II[n]) / 2
aVL[n] = (2 * I[n] - II[n]) / 2
aVF[n] = (2 * II[n] - I[n]) / 2
```

Because `I[n], II[n] ∈ [-32768, 32767]`, all intermediate numerators lie within `[-98303, 98302]` (`i32` exact) and `III[n]` is emitted as an exact signed base-10 integer without clamping.

## 6. Canonicality

After decoding and validating the `EcgStrip`, `shc_decode` re-encodes it with `encode_strip` and verifies exact byte equality with the input. Any non-optimal string pool mode, non-optimal predictor choice, non-minimal range-coder flush, unpacked UTC instant or birth date, non-zero reserved `leads_byte` bits (`6..4`), invalid `derive_limb_leads` lead pair, or trailing padding returns `MALFORMED`.

## 7. Test Vectors

Checked test vectors exercising valid single-lead, multi-lead, and 6-lead derived limb strips as well as malformed/unsupported rejections live in [`vectors/`](./vectors/):

- [`vectors/minimal-single-lead.json`](./vectors/minimal-single-lead.json)
- [`vectors/multi-lead-and-negative.json`](./vectors/multi-lead-and-negative.json)
- [`vectors/six-lead-limb-derived.json`](./vectors/six-lead-limb-derived.json)
