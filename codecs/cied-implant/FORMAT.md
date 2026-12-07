# `cied-implant` Wire Format

> Standing: Normative · Wire format

This document specifies the canonical binary payload encoded by `shc_encode` and decoded by `shc_decode` for `cied-implant` (source: `rust/core/src/wire.rs`, `model.rs`, `json.rs`).

## 1. Top-Level Layout & Bounds

Every valid `cied-implant` codec input is a non-empty byte sequence of length `1..=4096` bytes (`0` bytes returns `MALFORMED`; `> 4096` bytes returns `LIMIT`):

```text
[header: 1 byte][strpool section][MSB-first structured bitstream]
```

The structured bitstream is packed MSB-first into bytes and zero-padded to the final byte boundary. Non-zero padding bits and unconsumed trailing bytes are rejected as `MALFORMED`.

## 2. Header Byte (Byte 0)

| Bits | Mask | Field | Meaning |
|---|---|---|---|
| `7..4` | `0xF0` | `version` | Must be `1`. `0` returns `MALFORMED`; `2..=15` return `UNSUPPORTED`. |
| `3` | `0x08` | `has_settings` | `1` iff programmed settings are present. |
| `2` | `0x04` | `has_interrogation` | `1` iff latest interrogation (battery / lead measurements) is present. |
| `1` | `0x02` | `has_shlink` | `1` iff embedded SMART Health Link (`shlink`) is present. |
| `0` | `0x01` | `reserved` | Must be `0`; `1` returns `UNSUPPORTED`. |

## 3. String Pool Section (`shc2-codec-kit::strpool`)

Immediately after Byte 0 is a byte-aligned `shc2-codec-kit::strpool` section using profile `PoolProfile::Deflate8k` (`MAX_STR_POOL_BYTES = 4096` bytes):

- `0x00`: empty pool (`0` strings).
- Non-empty lead byte `(mode << 6) | low6`: `mode = 0` (raw `\0`-terminated UTF-8), `mode = 1` (static order-0 canonical Huffman, 257 symbols, MSB-first), `mode = 2` (RFC 1951 raw DEFLATE + 8 KiB clinical dict), `mode = 3` (`UNSUPPORTED`). `low6 == 0` with `mode != 0` returns `MALFORMED`; `low6 == 63` is followed by canonical ULEB128 `extra` (`len = 63 + extra`).

Clinical strings must be non-empty valid UTF-8 with no ASCII control bytes (`< 0x20` or `0x7F`). Strings are pushed and pulled sequentially in exact canonical order as sections and inline `CodeableConcept` escapes are visited:

1. Optional Bundle metadata: `Bundle.identifier.system` (when present, `1..=128` B), `Bundle.identifier.value` (when present, `1..=128` B), `Bundle.timestamp` (when present, `1..=64` B).
2. Patient: `identifier[0].system` (`1..=128` B), `identifier[0].value` (`1..=128` B), `name[0].family` (`1..=64` B), and `name[0].given[0..ngiven-1]` (`1..=4` strings, each `1..=64` B).
3. Generator: inline `CodeableConcept` strings for escaped `type` (`== 7`) and `implantSite` (`== 7`), then `manufacturer` (when `mfr_code == 5`, `1..=64` B; enum strings rejected), `modelNumber` (`1..=64` B), `serialNumber` (`1..=48` B), optional US Core device extras (`udiCarrier[0].deviceIdentifier` `1..=48` B, optional `carrierHRF` `1..=128` B, optional `distinctIdentifier` `1..=64` B, optional `lotNumber` `1..=48` B), optional `Organization.name` (`1..=96` B), optional `Practitioner.name[0].text` (`1..=64` B), optional `Practitioner.telecom[0].value` (`1..=32` B).
4. MRI safety: inline `CodeableConcept` strings for escaped `status` (`== 7`), followed by optional `note[0].text` (`1..=160` B).
5. Per lead `i = 0..nleads-1`:
   - Inline `CodeableConcept` strings (in order) for escaped `chamber` (`== 7`), `function` (`== 3`), `status` (`== 7`), and `polarity` (`== 7`).
   - `manufacturer` — only when `mfr_code == 5` (`1..=64` B; enum strings rejected).
   - `modelNumber` (`1..=64` B), `serialNumber` (`1..=48` B), and optional US Core device extras (`deviceIdentifier`, `carrierHRF`, `distinctIdentifier`, `lotNumber`).
6. When `has_settings == 1`: inline `CodeableConcept` strings for escaped `pacingMode` (`== 15`) and escaped `magnetResponse` (`== 7`).
7. When `has_interrogation == 1`: inline `CodeableConcept` strings for escaped `batteryStatus` (`== 3`), then per measurement `k = 0..nmeas-1`, inline `CodeableConcept` strings for escaped `chamber` (`== 7`).
8. When `has_shlink == 1` (via `shc2_codec_kit::shlink::encode_shlink_pooled`):
   - `shlink.url` (`https://` stripped when `is_https == 1`, `1..=512` B total).
   - `shlink.flag` — only when `has_flag == 1` and `flag_code == 3` (`1..=16` B; `"L"`, `"P"`, `"LP"` rejected as non-canonical).
   - `shlink.label` — when `has_label == 1` (`1..=128` B).

After finishing the structured bitstream, `str_pool.finish()` rejects any unconsumed trailing strings as `MALFORMED`.

## 4. MSB-First Structured Bitstream

All calendar dates are integer days since `1900-01-01`, valid range `0..=93501` (`1900-01-01..=2155-12-31`).

### 4.0 Inline `CodeableConcept` Escape & US Core Device Extras

Whenever a clinical enum field carries its highest sentinel value (`2^k - 1`), an inline `CodeableConcept` payload follows in the bitstream and string pool:

| Field | Bits | Valid Value / Meaning |
|---|---:|---|
| `ncodings` | `3` | `0..=4` (`5..=7` invalid) |
| `has_text` | `1` | Must be `1` when `ncodings == 0` |
| Per coding `0..ncodings`: `has_system`, `has_code`, `has_display` | `1 + 1 + 1` | At least one must be `1`; pulls present `system` (`1..=128` B), `code` (`1..=64` B), `display` (`1..=128` B) from pool in order |
| `text` *(if `has_text == 1`)* | pooled | Pulls `text` (`1..=240` B) from pool after all codings |

Optional US Core `Device` extras (packed identically for Generator and each Lead):

| Field | Bits | Valid Value / Meaning |
|---|---:|---|
| `has_udi` | `1` | Pulls `deviceIdentifier` (`1..=48` B) from pool if `1` |
| `has_udi_hr` *(if `has_udi == 1`)* | `1` | Pulls `carrierHRF` (`1..=128` B) from pool if `1` |
| `has_distinct_id` | `1` | Pulls `distinctIdentifier` (`1..=64` B) from pool if `1` |
| `has_mfr_date` | `1` | `17`-bit `manufactureDate` follows if `1` |
| `has_exp_date` | `1` | `17`-bit `expirationDate` follows if `1` |
| `has_lot_number` | `1` | Pulls `lotNumber` (`1..=48` B) from pool if `1` |

### 4.1 Optional Bundle Metadata & Patient

| Field | Bits | Valid Value / Meaning |
|---|---:|---|
| `has_bundle_ident` | `1` | If `1`, `has_bundle_ident_system` (`1` bit) follows; pulls optional `system` and required `value` from pool |
| `has_bundle_timestamp` | `1` | If `1`, pulls FHIR `instant` string from pool |
| `ngiven_minus_1` | `2` | `0..=3` → `1..=4` given names |
| `birth_days` | `17` | `0..=93501` |
| `has_gender` | `1` | `1` iff `Patient.gender` is present |
| `gender` *(if `has_gender == 1`)* | `2` | `0`=`male`, `1`=`female`, `2`=`other`, `3`=`unknown` |

### 4.2 Pulse Generator

| Field | Bits | Valid Value / Meaning |
|---|---:|---|
| `device_type` | `3` | `0`=`pacemaker`, `1`=`icd`, `2`=`crt-d`, `3`=`crt-p`, `4`=`leadless-pacemaker`, `5`=`s-icd`, `6`=`ilr`, `7`=`CodeableConcept` escape |
| `mfr_code` | `3` | `0`=`Medtronic`, `1`=`Abbott`, `2`=`Boston Scientific`, `3`=`Biotronik`, `4`=`MicroPort`, `5`=custom in pool (`6..=7` invalid) |
| `has_implant_date` | `1` | `1` iff generator `implantDate` (`MDC#720901`) is present |
| `implant_days` *(if `has_implant_date == 1`)* | `17` | `0..=93501` |
| `has_implant_site` | `1` | `1` iff generator `implantSite` (`SCT#363698007`) is present |
| `implant_site` *(if `has_implant_site == 1`)* | `3` | `0`=`left-pectoral`, `1`=`right-pectoral`, `2`=`abdominal`, `3`=`left-midaxillary`, `4`=`intracardiac-rv`, `7`=`CodeableConcept` escape (`5..=6` invalid) |
| `has_center` | `1` | Pulls `Organization.name` from pool if `1` |
| `has_ep` | `1` | Pulls `Practitioner.name[0].text` from pool if `1` |
| `has_ep_phone` *(if `has_ep == 1`)* | `1` | Pulls `Practitioner.telecom[0].value` from pool if `1` |
| `device_type_cc` *(if `device_type == 7`)* | escape | Inline `CodeableConcept` |
| `implant_site_cc` *(if `has_implant_site && implant_site == 7`)* | escape | Inline `CodeableConcept` |
| `extra` | US Core extras | Section 4.0 US Core `Device` extras |

### 4.3 MRI Safety

All 3-state boolean flags use `2` bits: `0`=omitted, `1`=`false`, `2`=`true` (`3` returns `MALFORMED`).

| Field | Bits | Valid Value / Meaning |
|---|---:|---|
| `status` | `3` | `0`=`conditional`, `1`=`unsafe`, `2`=`unknown`, `3`=`mr-safe`, `7`=`CodeableConcept` escape (`4..=6` invalid) |
| `has_max_field` | `1` | `1` iff max static magnetic field component is present |
| `whole_body_allowed` | `2` | 3-state boolean (`0..=2`) |
| `has_max_sar` | `1` | `1` iff max whole-body SAR component is present |
| `mri_mode_required` | `2` | 3-state boolean (`0..=2`) |
| `abandoned_leads_present` | `2` | 3-state boolean (`0..=2`) |
| `has_note` | `1` | Pulls `note[0].text` from pool if `1` |
| `status_cc` *(if `status == 7`)* | escape | Inline `CodeableConcept` |
| `max_field_minus_1` *(if `has_max_field`)* | `7` | `0..=69` → `0.1..=7.0` T |
| `max_sar_minus_1` *(if `has_max_sar`)* | `7` | `0..=99` → `0.1..=10.0` W/kg |

### 4.4 Leads

Write/read `nleads` (`3` bits, `0..=6`; `7` returns `MALFORMED`). For each lead `i = 0..nleads-1`:

| Field | Bits | Valid Value / Meaning |
|---|---:|---|
| `has_chamber` | `1` | `1` iff lead `chamber` (`MDC#720966`) is present |
| `chamber` *(if `has_chamber == 1`)* | `3` | `0`=`ra`, `1`=`rv`, `2`=`lv-cs`, `3`=`his-bundle`, `4`=`lbbap`, `5`=`subcutaneous`, `7`=`CodeableConcept` escape (`6` invalid) |
| `function` | `2` | `0`=`pacing-sensing`, `1`=`defibrillation`, `2`=`sensing-only`, `3`=`CodeableConcept` escape |
| `status` | `3` | `0`=`active`, `1`=`abandoned`, `2`=`capped`, `3`=`extracted`, `4`=`unknown`, `7`=`CodeableConcept` escape (`5..=6` invalid) |
| `mfr_code` | `3` | `0..=4` known manufacturer, `5`=custom in pool (`6..=7` invalid) |
| `polarity` | `3` | `0`=omitted, `1`=`bipolar`, `2`=`unipolar`, `3`=`integrated-bipolar`, `4`=`quadripolar`, `7`=`CodeableConcept` escape (`5..=6` invalid) |
| `has_implant_date` | `1` | `1` iff lead `implantDate` (`MDC#720964`) is present |
| `same_implant_date` *(if `has_implant_date && gen_has_implant_date`)* | `1` | `1` = copy generator implant date; `0` = explicit `17`-bit date follows (must differ from generator implant date) |
| `implant_days` *(if `has_implant_date && (!gen_has_implant_date \|\| !same_implant_date)`)* | `17` | `0..=93501`, must not equal generator implant date when `gen_has_implant_date == 1` |
| Escapes *(in order: `chamber`, `function`, `status`, `polarity`)* | escape | Inline `CodeableConcept` for each escaped field |
| `extra` | US Core extras | Section 4.0 US Core `Device` extras |

### 4.5 Programmed Settings *(if `has_settings == 1`)*

| Field | Bits | Valid Value / Meaning |
|---|---:|---|
| `pacing_mode` | `4` | `0`=`DDD`, `1`=`DDDR`, `2`=`VVI`, `3`=`VVIR`, `4`=`AAI`, `5`=`AAIR`, `6`=`DDI`, `7`=`VOO`, `8`=`DOO`, `9`=`ODO`, `10`=`CRT-DDD`, `11`=`CRT-DDDR`, `15`=`CodeableConcept` escape (`12..=14` invalid) |
| `lower_rate_off` | `7` | `0..=120` → `30..=150` `/min` |
| `has_upper_track` | `1` | `1` iff upper tracking rate is present |
| `has_upper_sensor` | `1` | `1` iff upper sensor rate is present |
| `has_vt_zone` | `1` | `1` iff VT detection zone rate is present |
| `has_vf_zone` | `1` | `1` iff VF detection zone rate is present |
| `magnet_response` | `3` | `0`=omitted, `1`=`async-pacing`, `2`=`tachy-inhibit`, `3`=`monitor-only`, `4`=`off`, `7`=`CodeableConcept` escape (`5..=6` invalid) |
| `pacemaker_dependent` | `2` | 3-state boolean (`0..=2`) |
| `pacing_mode_cc` *(if `pacing_mode == 15`)* | escape | Inline `CodeableConcept` |
| `magnet_response_cc` *(if `magnet_response == 7`)* | escape | Inline `CodeableConcept` |
| `upper_track_off` *(if `has_upper_track`)* | `8` | `0..=140` → `80..=220` `/min` |
| `upper_sensor_off` *(if `has_upper_sensor`)* | `8` | `0..=140` → `80..=220` `/min` |
| `vt_zone_off` *(if `has_vt_zone`)* | `8` | `0..=160` → `100..=260` `/min` |
| `vf_zone_off` *(if `has_vf_zone`)* | `8` | `0..=150` → `150..=300` `/min` |

### 4.6 Latest Interrogation *(if `has_interrogation == 1`)*

| Field | Bits | Valid Value / Meaning |
|---|---:|---|
| `date_days` | `17` | `0..=93501` |
| `battery_status` | `2` | `0`=`BOS`, `1`=`RRT/ERI`, `2`=`EOS/EOL`, `3`=`CodeableConcept` escape |
| `has_battery_pct` | `1` | `1` iff battery remaining percentage is present |
| `has_battery_yr` | `1` | `1` iff estimated longevity remaining is present |
| `has_atrial_burden` | `1` | `1` iff AT/AF burden percentage is present |
| `has_shock_count` | `1` | `1` iff recent shock count is present |
| `nmeas` | `3` | `0..=6` lead measurements (`7` invalid) |
| `battery_status_cc` *(if `battery_status == 3`)* | escape | Inline `CodeableConcept` |
| `battery_pct` *(if `has_battery_pct`)* | `7` | `0..=100` `%` |
| `battery_yr_tenths` *(if `has_battery_yr`)* | `8` | `0..=250` → `0.0..=25.0` `a` |
| `atrial_burden_pct` *(if `has_atrial_burden`)* | `7` | `0..=100` `%` |
| `shock_count_12m` *(if `has_shock_count`)* | `8` | `0..=255` shocks |

For each measurement `k = 0..nmeas-1` (`chamber` must be unique across all measurements):

| Field | Bits | Valid Value / Meaning |
|---|---:|---|
| `chamber` | `3` | `0..=5` built-in, `7`=`CodeableConcept` escape (`6` invalid) |
| `has_impedance`, `has_threshold`, `has_sensing` | `1 + 1 + 1` | At least one must be `1` |
| `chamber_cc` *(if `chamber == 7`)* | escape | Inline `CodeableConcept` |
| `impedance_off` *(if `has_impedance`)* | `12` | `0..=2900` → `100..=3000` `Ohm` |
| `threshold_off` *(if `has_threshold`)* | `7` | `0..=99` → `0.1..=10.0` `V` |
| `sensing_off` *(if `has_sensing`)* | `9` | `0..=349` → `0.1..=35.0` `mV` |

### 4.7 Embedded SMART Health Link *(if `has_shlink == 1`)*

Packed by `shc2_codec_kit::shlink::encode_shlink_pooled`:

| Field | Bits | Valid Value / Meaning |
|---|---:|---|
| `is_https` | `1` | `1` = prepend `https://` to pooled URL body; `0` = raw URL in pool |
| `key` | `256` | Exact 32 raw bytes of the 43-character unpadded base64url key (never pooled) |
| `has_exp`, `has_flag`, `has_label` | `1 + 1 + 1` | Presence bits |
| `exp` *(if `has_exp`)* | ULEB128 | Canonical ULEB128 UNIX epoch seconds |
| `flag_code` *(if `has_flag`)* | `2` | `0`=`"L"`, `1`=`"P"`, `2`=`"LP"`, `3`=custom string in pool |

## 5. Canonicality

After finishing the structured bitstream and string pool, `decode_wire` re-encodes the decoded `CiedModel` via `encode_wire` and verifies exact byte equality with the input. Any non-optimal string pool mode, redundant custom manufacturer string, un-elided `https://` prefix, explicit lead implant date equal to generator implant date, non-zero padding bit, or trailing byte returns `MALFORMED`.

## 6. Test Vectors

Checked test vectors exercising leadless pacemakers, flagship CRT-D with embedded SMART Health Link, MR Unsafe ICD with abandoned lead, and negative wire rejections live in [`vectors/`](./vectors/):

- [`vectors/leadless-micra.json`](./vectors/leadless-micra.json)
- [`vectors/crt-d-and-negative.json`](./vectors/crt-d-and-negative.json)
