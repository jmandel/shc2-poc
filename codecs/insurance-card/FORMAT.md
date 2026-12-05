# `insurance-card` Wire Format

> Standing: Normative · Wire format

This document specifies the canonical binary payload encoded by `shc_encode` and decoded by `shc_decode` for `insurance-card` (source: `rust/core/src/wire.rs`, `model.rs`, `json.rs`).

## 1. Top-Level Layout & Bounds

Every valid `insurance-card` codec input is a non-empty byte sequence of length `1..=4096` bytes (`0` bytes returns `MALFORMED`; `> 4096` bytes returns `LIMIT`):

```text
[header: 1 byte][strpool section][MSB-first structured bitstream]
```

The structured bitstream is packed MSB-first into bytes and zero-padded to the final byte boundary. Non-zero padding bits and unconsumed trailing bytes are rejected as `MALFORMED`.

## 2. Header Byte (Byte 0)

| Bits | Mask | Field | Meaning |
|---|---|---|---|
| `7..4` | `0xF0` | `version` | Must be `1`. `0` returns `MALFORMED`; `2..=15` return `UNSUPPORTED`. |
| `3` | `0x08` | `has_pharmacy` | `1` iff `pharmacy` block is present. |
| `2` | `0x04` | `has_contacts` | `1` iff `contacts` block is present (and non-empty). |
| `1` | `0x02` | `has_cost_sharing` | `1` iff `costSharing` has `1..=16` entries. |
| `0` | `0x01` | `has_shlink` | `1` iff an embedded SMART Health Link (`shlink`) is present. |

## 3. String Pool Section (`shc2-codec-kit::strpool`)

Immediately after Byte 0 is a byte-aligned `shc2-codec-kit::strpool` section using profile `PoolProfile::Deflate8k` (`MAX_STR_POOL_BYTES = 4096` uncompressed bytes):

- `0x00`: empty pool (`0` strings; never valid for `insurance-card` since required text fields always exist).
- Non-empty lead byte `(mode << 6) | low6`: `mode = 0` (raw `\0`-terminated UTF-8), `mode = 1` (static order-0 canonical Huffman, 257 symbols, MSB-first), `mode = 2` (RFC 1951 raw DEFLATE + 8 KiB clinical dict), `mode = 3` (`UNSUPPORTED`). `low6 == 0` with `mode != 0` returns `MALFORMED`; `low6 == 63` is followed by canonical ULEB128 `extra` (`len = 63 + extra`).

Every pooled string MUST be non-empty valid UTF-8 with no ASCII control bytes (`< 0x20` or `0x7F`). Strings are pushed and pulled sequentially in exact canonical order:

1. `member.family` (`1..=64` B)
2. `member.given[0..ngiven]` (`1..=4` strings, each `1..=64` B)
3. `member.memberId` (`1..=48` B)
4. `member.subscriberId` — only when `sub_same == 0` (`1..=48` B; equality with `memberId` returns `MALFORMED`)
5. `member.subscriberName` — only when `has_sub_name == 1` (`1..=80` B)
6. `payerName` (`1..=80` B)
7. `payerId` — only when `has_payer_id == 1` (`1..=32` B)
8. `planName` (`1..=96` B)
9. `groupNumber` (`1..=48` B)
10. `groupName` — only when `has_group_name == 1` (`1..=80` B)
11. `pcpName` — only when `has_pcp_name == 1` (`1..=80` B)
12. `pcpPhone` — only when `has_pcp_phone == 1` (`1..=32` B)
13. `cardNote` — only when `has_card_note == 1` (`1..=200` B)
14. If `has_pharmacy`: `pharmacy.rxPcn` (`1..=32` B), `pharmacy.rxGroup` (`1..=32` B), optional `pharmacy.rxId` (`1..=48` B), optional `pharmacy.pbmName` (`1..=64` B)
15. If `has_contacts`: present fields in `contact_mask` bit order `0..=6` (`memberServicesPhone` `1..=32` B, `providerServicesPhone` `1..=32` B, `pharmacyHelpPhone` `1..=32` B, `behavioralHealthPhone` `1..=32` B, `nurseLinePhone` `1..=32` B, `claimsAddress` `1..=160` B, `payerWebsite` `1..=160` B)
16. If `has_cost_sharing`: for each entry `0..ncost-1` in ascending `(benefit, network)` order, optional `note` (`1..=96` B) when `has_note == 1`
17. If `has_shlink`: pooled fields pushed by `shc2_codec_kit::encode_shlink_pooled` (`url` body without `https://` when `is_https == 1`, custom `flag` when `flag_kind == 3`, optional `label`)

After finishing the structured bitstream, `str_pool.finish()` rejects any unconsumed bytes as `MALFORMED`.

## 4. MSB-First Structured Bitstream

All dates are integer days since `1900-01-01`, valid range `0..=93501` (`1900-01-01..=2155-12-31`).

### 4.1 Member Block (always present)

| Field | Bits | Valid Values / Notes |
|---|---:|---|
| `ngiven - 1` | `2` | `0..=3` → `1..=4` given names |
| `gender` | `3` | `0` = omitted, `1` = `"male"`, `2` = `"female"`, `3` = `"other"`, `4` = `"unknown"`; `5..=7` `MALFORMED` |
| `relationship` | `2` | `0` = `"self"`, `1` = `"spouse"`, `2` = `"child"`, `3` = `"other"` |
| `sub_same` | `1` | `1` iff `subscriberId == memberId` (omits `subscriberId` from string pool) |
| `has_sub_name` | `1` | `1` iff `member.subscriberName` is present |
| `birth_days` | `17` | `0..=93501` (`1900-01-01..=2155-12-31`) |

### 4.2 Payer & Plan Block (always present)

| Field | Bits | Valid Values / Notes |
|---|---:|---|
| `plan_type` | `4` | `0=ppo, 1=hmo, 2=epo, 3=pos, 4=hdhp, 5=medicare-advantage, 6=medicaid, 7=tricare, 8=dental, 9=vision`; `10..=15` `MALFORMED` |
| `status` | `1` | `0` = `"active"`, `1` = `"cancelled"` |
| `has_payer_id` | `1` | Pulls `payerId` if `1` |
| `has_group_name` | `1` | Pulls `groupName` if `1` |
| `has_effective_end` | `1` | Reads `effective_end_days` if `1` |
| `has_pcp_name` | `1` | Pulls `pcpName` if `1` |
| `has_pcp_phone` | `1` | Pulls `pcpPhone` if `1` |
| `has_card_note` | `1` | Pulls `cardNote` if `1` |
| `effective_start_days` | `17` | `0..=93501` |
| `effective_end_days` *(if `has_effective_end`)* | `17` | `effective_start_days..=93501` |

### 4.3 Pharmacy Routing Block *(if `has_pharmacy == 1`)*

| Field | Bits | Valid Values / Notes |
|---|---:|---|
| `rx_bin` | `20` | Unsigned integer `0..=999_999`, formatted as 6 zero-padded ASCII digits (`>= 1_000_000` `MALFORMED`) |
| `has_rx_id` | `1` | Pulls `rxId` if `1` |
| `has_pbm` | `1` | Pulls `pbmName` if `1` |

### 4.4 Contacts Block *(if `has_contacts == 1`)*

| Field | Bits | Valid Values / Notes |
|---|---:|---|
| `contact_mask` | `7` | Bitmask `1..=127` (`0` returns `MALFORMED`): bit 0 `memberServicesPhone`, bit 1 `providerServicesPhone`, bit 2 `pharmacyHelpPhone`, bit 3 `behavioralHealthPhone`, bit 4 `nurseLinePhone`, bit 5 `claimsAddress`, bit 6 `payerWebsite` |

### 4.5 Cost-Sharing Summary Block *(if `has_cost_sharing == 1`)*

First write/read `ncost - 1` (`4` bits → `1..=16` entries). Entries MUST appear in strictly ascending order of `(benefit << 1) | network` (duplicate or out-of-order entries return `MALFORMED`). For each entry:

| Field | Bits | Valid Values / Notes |
|---|---:|---|
| `benefit` | `4` | `0=pcp, 1=specialist, 2=urgent-care, 3=er, 4=inpatient, 5=generic-rx, 6=preferred-rx, 7=specialty-rx, 8=preventive, 9=mental-health, 10=deductible-ind, 11=deductible-fam, 12=oop-max-ind, 13=oop-max-fam`; `14..=15` `MALFORMED` |
| `network` | `1` | `0` = `"in-network"`, `1` = `"out-of-network"` |
| `kind` | `3` | `0=copay-cents, 1=coinsurance-pct, 2=amount-dollars, 3=no-charge, 4=deductible-then-coinsurance`; `5..=7` `MALFORMED` |
| `has_note` | `1` | Pulls `note` from pool if `1` |
| `value` | variable | `kind == 3`: `0` bits (implicit `0`); `kind == 1 \| 4`: `7` bits (`0..=100`); `kind == 0`: canonical ULEB128 (`0..=10_000_000`); `kind == 2`: canonical ULEB128 (`0..=1_000_000`) |

### 4.6 Embedded SMART Health Link Block *(if `has_shlink == 1`)*

Packed by `shc2_codec_kit::encode_shlink_pooled` / `decode_shlink_pooled`:

| Field | Bits | Notes |
|---|---:|---|
| `is_https` | `1` | `1` strips leading `"https://"` before pushing `url` to string pool |
| `key` | `256` | Raw 32-byte symmetric key (never pooled; formatted as 43-char canonical unpadded base64url) |
| `has_exp`, `has_flag`, `has_label` | `1 + 1 + 1` | Presence flags |
| `exp` *(if `has_exp`)* | ULEB128 | UNIX epoch seconds |
| `flag_kind` *(if `has_flag`)* | `2` | `0="L", 1="P", 2="LP", 3=custom string in pool` |

## 5. Canonicality

After finishing the bitstream and string pool, `decode_wire` re-encodes the decoded `InsuranceCard` with `encode_wire` and verifies exact byte equality with the input. Any non-optimal string pool mode, duplicated `subscriberId == memberId` with `sub_same == 0`, out-of-order `costSharing`, non-canonical ULEB128, non-canonical `https://` or `flag` in `shlink`, non-zero padding bit, or trailing byte returns `MALFORMED`.

## 6. Test Vectors

Checked test vectors exercising the full PPO card (with `InsurancePlan` + embedded `shlink`), minimal pharmacy card, and negative rejections live in [`vectors/`](./vectors/):

- [`vectors/family-ppo-full.json`](./vectors/family-ppo-full.json)
- [`vectors/minimal-and-negative.json`](./vectors/minimal-and-negative.json)
