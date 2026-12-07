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
| `3` | `0x08` | `has_pharmacy` | `1` iff pharmacy routing slices (`rxbin`, `rxpcn`, optional `rxgroup`, optional `rxid`, optional PBM name) are present. |
| `2` | `0x04` | `has_contacts` | `1` iff `Organization.contact[]` is present (and non-empty). |
| `1` | `0x02` | `has_cost_sharing` | `1` iff cost-sharing entries (`1..=16`) are present. |
| `0` | `0x01` | `has_shlink` | `1` iff an embedded SMART Health Link (`shlink`) is present. |

## 3. String Pool Section (`shc2-codec-kit::strpool`)

Immediately after Byte 0 is a byte-aligned `shc2-codec-kit::strpool` section using profile `PoolProfile::Deflate8k` (`MAX_STR_POOL_BYTES = 4096` uncompressed bytes):

- `0x00`: empty pool (`0` strings; never valid for `insurance-card` since required text fields always exist).
- Non-empty lead byte `(mode << 6) | low6`: `mode = 0` (raw `\0`-terminated UTF-8), `mode = 1` (static order-0 canonical Huffman, 257 symbols, MSB-first), `mode = 2` (RFC 1951 raw DEFLATE + 8 KiB clinical dict), `mode = 3` (`UNSUPPORTED`). `low6 == 0` with `mode != 0` returns `MALFORMED`; `low6 == 63` is followed by canonical ULEB128 `extra` (`len = 63 + extra`).

Every pooled string MUST be valid UTF-8 with no ASCII control bytes (`< 0x20` or `0x7F`); all strings except optional `rxgroup` (`0..=32` B, where empty string omits `Coverage.class[rxgroup]`) MUST be non-empty. Strings are pushed and pulled sequentially in exact canonical order:

1. Optional Bundle & C4DIC envelope strings: `Bundle.identifier.system` (`1..=160` B, when `has_bundle_identifier == 1 && has_ident_sys == 1`), `Bundle.identifier.value` (`1..=128` B, when `has_bundle_identifier == 1`), `Bundle.timestamp` (`1..=48` B FHIR `instant`, when `has_bundle_timestamp == 1`), custom `meta.lastUpdated` (`1..=48` B FHIR `instant` != `<effectiveStart>T00:00:00Z`, when `has_custom_last_updated == 1`), custom `memberId` system URI (`1..=160` B != `"https://lab.smarthealth.cards/sid/member-id"`, when `has_member_id_system == 1`)
2. `Patient.name[0].family` (`1..=64` B)
3. `Patient.name[0].given[0..ngiven]` (`1..=4` strings, each `1..=64` B)
4. Member ID (`1..=48` B)
5. `Coverage.subscriberId` — only when `sub_same == 0` (`1..=48` B; equality with `memberId` returns `MALFORMED`)
6. `RelatedPerson.name[0].text` (policy subscriber display name) — only when `has_sub_name == 1` (`1..=80` B)
7. `Organization.name` (`1..=80` B)
8. `Organization.identifier[payerid].value` — only when `has_payer_id == 1` (`1..=32` B)
9. `Coverage.class[plan].value` (`1..=96` B)
10. `Coverage.class[group].value` (`1..=48` B)
11. `Coverage.class[group].name` — only when `has_group_name == 1` (`1..=80` B)
12. `Practitioner.name[0].text` (PCP name) — only when `has_pcp_name == 1` (`1..=80` B)
13. `Practitioner.telecom[0].value` (PCP phone) — only when `has_pcp_phone == 1` (`1..=32` B)
14. `C4DIC-AdditionalCardInformation-extension.valueAnnotation.text` (card note) — only when `has_card_note == 1` (`1..=200` B)
15. `Coverage.type` custom `CodeableConcept` strings — only when `plan_type == 15` (see §4.8)
16. If `has_pharmacy`: `rxpcn` (`1..=32` B), `rxgroup` (`0..=32` B; empty string omits `Coverage.class[rxgroup]`), optional `rxid` (`1..=48` B), optional `rxbin.name` PBM name (`1..=64` B)
17. If `has_contacts`: present fields in `contact_mask` bit order `0..=6` (`PATINF` phone `1..=32` B, `provider` phone `1..=32` B, `pharma` phone `1..=32` B, `behavioral-health` phone `1..=32` B, `virtual` phone `1..=32` B, `PAYOR` claims address `1..=160` B, `PATINF` portal URL `1..=160` B)
18. If `has_cost_sharing`: for each entry `0..ncost-1` in ascending `(benefit, benefit_cc, network)` order, optional qualifier note (`1..=96` B) when `has_note == 1`, followed by custom `CodeableConcept` strings when `benefit == 15` (see §4.8)
19. If `has_shlink`: pooled fields pushed by `shc2_codec_kit::encode_shlink_pooled` (`url` body without `https://` when `is_https == 1`, custom `flag` when `flag_kind == 3`, optional `label`)

After finishing the structured bitstream, `str_pool.finish()` rejects any unconsumed bytes as `MALFORMED`.

## 4. MSB-First Structured Bitstream

All calendar dates are integer days since `1900-01-01`, valid range `0..=93501` (`1900-01-01..=2155-12-31`).

### 4.1 Envelope Metadata Block (always present)

| Field | Bits | Valid Values / Notes |
|---|---:|---|
| `has_bundle_identifier` | `1` | If `1`, followed by `1`-bit `has_ident_sys` and pooled `Bundle.identifier.{system?, value}` |
| `has_bundle_timestamp` | `1` | If `1`, pulls FHIR `instant` `Bundle.timestamp` |
| `has_custom_last_updated` | `1` | If `0`, C4DIC `meta.lastUpdated` defaults to `<effectiveStart>T00:00:00Z`; if `1`, pulls distinct FHIR `instant` |
| `has_member_id_system` | `1` | If `0`, member ID namespace defaults to `"https://lab.smarthealth.cards/sid/member-id"`; if `1`, pulls distinct URI |

### 4.2 Member Block (always present)

| Field | Bits | Valid Values / Notes |
|---|---:|---|
| `ngiven - 1` | `2` | `0..=3` → `1..=4` given names |
| `gender` | `3` | `0` = omitted, `1` = `"male"`, `2` = `"female"`, `3` = `"other"`, `4` = `"unknown"`; `5..=7` `MALFORMED` |
| `relationship` | `3` | `0=self, 1=spouse, 2=child, 3=parent, 4=common, 5=injured, 6=other`; `7` `MALFORMED` |
| `sub_same` | `1` | `1` iff `subscriberId == memberId` (omits `subscriberId` from string pool) |
| `has_sub_name` | `1` | `1` iff non-self `RelatedPerson` policy subscriber is present |
| `birth_days` | `17` | `0..=93501` (`1900-01-01..=2155-12-31`) |

### 4.3 Payer & Plan Block (always present)

| Field | Bits | Valid Values / Notes |
|---|---:|---|
| `plan_type` | `4` | `0=ppo, 1=hmo, 2=epo, 3=pos, 4=hdhp, 5=medicare-advantage, 6=medicaid, 7=tricare, 8=dental, 9=vision`; `10..=14` `MALFORMED`; `15` = custom `CodeableConcept` escape |
| `status` | `2` | `0` = `"active"`, `1` = `"cancelled"`, `2` = `"draft"`; `3` `MALFORMED` |
| `has_payer_id` | `1` | Pulls `payerId` if `1` |
| `has_group_name` | `1` | Pulls `groupName` if `1` |
| `has_effective_end` | `1` | Reads `effective_end_days` if `1` |
| `has_pcp_name` | `1` | Pulls `Practitioner.name[0].text` if `1` |
| `has_pcp_phone` | `1` | Pulls `Practitioner.telecom[0].value` if `1` |
| `has_card_note` | `1` | Pulls `C4DIC-AdditionalCardInformation-extension` text if `1` |
| `effective_start_days` | `17` | `0..=93501` |
| `effective_end_days` *(if `has_effective_end`)* | `17` | `effective_start_days..=93501` |
| `plan_type_cc` *(if `plan_type == 15`)* | variable | Custom `CodeableConcept` escape (see §4.8) |

### 4.4 Pharmacy Routing Block *(if `has_pharmacy == 1`)*

| Field | Bits | Valid Values / Notes |
|---|---:|---|
| `rx_bin` | `20` | Unsigned integer `0..=999_999`, formatted as 6 zero-padded ASCII digits (`>= 1_000_000` `MALFORMED`) |
| `has_rx_id` | `1` | Pulls `rxid` if `1` |
| `has_pbm` | `1` | Pulls `rxbin.name` (PBM name) if `1` |

### 4.5 Contacts Block *(if `has_contacts == 1`)*

| Field | Bits | Valid Values / Notes |
|---|---:|---|
| `contact_mask` | `7` | Bitmask `1..=127` (`0` returns `MALFORMED`): bit 0 `PATINF` phone, bit 1 `provider` phone, bit 2 `pharma` phone, bit 3 `behavioral-health` phone, bit 4 `virtual` phone, bit 5 `PAYOR` claims address, bit 6 `PATINF` website URL |

### 4.6 Cost-Sharing Summary Block *(if `has_cost_sharing == 1`)*

First write/read `ncost - 1` (`4` bits → `1..=16` entries). Entries MUST appear in strictly ascending canonical order of `(benefit, benefit_cc, network)` — comparing `benefit` (`0..=13` before `15`), then lexicographical UTF-8 byte order on `benefit_cc` when both are custom (`15`), then `network` (`0 < 1 < 2`). Duplicate or out-of-order entries return `MALFORMED`. Plan-limit benefits (`10..=13`) MUST use `kind` in `{2 (amount), 3 (no-charge)}`.

| Field | Bits | Valid Values / Notes |
|---|---:|---|
| `benefit` | `4` | `0=pcp, 1=specialist, 2=urgent-care, 3=er, 4=inpatient, 5=generic-rx, 6=preferred-rx, 7=specialty-rx, 8=preventive, 9=mental-health, 10=deductible-ind, 11=deductible-fam, 12=oop-max-ind, 13=oop-max-fam`; `14` `MALFORMED`; `15` = custom `CodeableConcept` escape |
| `network` | `2` | `0` = `"in-network"`, `1` = `"out-of-network"`, `2` = `"other"`; `3` `MALFORMED` |
| `kind` | `3` | `0=copay, 1=coinsurance, 2=amount, 3=no-charge, 4=deductible-then-coinsurance, 5=text`; `6..=7` `MALFORMED` |
| `has_note` | `1` | Pulls qualifier note (or verbatim cost string when `kind == 5`) from pool if `1`; MUST be `1` when `kind == 5` |
| `value` | variable | `kind == 3 \| 5`: `0` bits (implicit `$0` for `no-charge`, verbatim text string in `note` for `text`); `kind == 1 \| 4`: `7` bits (`0..=100` `%`); `kind == 0 \| 2`: `1`-bit `has_cents` + canonical ULEB128 whole USD dollars (`0..=100_000` for `copay`, `0..=1_000_000` for `amount`) + optional `7`-bit `cents` (`1..=99` when `has_cents == 1`; `0` or `>= 100` `MALFORMED`) |
| `benefit_cc` *(if `benefit == 15`)* | variable | Custom `CodeableConcept` escape (see §4.8) |

### 4.7 Embedded SMART Health Link Block *(if `has_shlink == 1`)*

Packed by `shc2_codec_kit::encode_shlink_pooled` / `decode_shlink_pooled`:

| Field | Bits | Notes |
|---|---:|---|
| `is_https` | `1` | `1` strips leading `"https://"` before pushing `url` to string pool |
| `key` | `256` | Raw 32-byte symmetric key (never pooled; formatted as 43-char canonical unpadded base64url) |
| `has_exp`, `has_flag`, `has_label` | `1 + 1 + 1` | Presence flags |
| `exp` *(if `has_exp`)* | ULEB128 | UNIX epoch seconds |
| `flag_kind` *(if `has_flag`)* | `2` | `0="L", 1="P", 2="LP", 3=custom string in pool` |

### 4.8 Custom `CodeableConcept` Escape Encoding

Used when `plan_type == 15` or `benefit == 15`:

| Field | Bits | Valid Values / Notes |
|---|---:|---|
| `ncoding` | `3` | `0..=4` codings (`5..=7` `MALFORMED`) |
| `has_text` | `1` | `1` iff `text` is present (`ncoding == 0 && has_text == 0` returns `MALFORMED`) |
| For each coding `0..ncoding-1`: `coding_mask` | `3` | Bit `0`: `has_system` (`1..=160` B), bit `1`: `has_code` (`1..=64` B), bit `2`: `has_display` (`1..=128` B); `0` returns `MALFORMED`. Present strings are pushed/pulled from `strpool` in `system`, `code`, `display` order. |
| `text` *(if `has_text == 1`)* | pooled | `1..=128` B in `strpool` after all coding strings |

## 5. Canonicality

After finishing the bitstream and string pool, `decode_wire` re-encodes the decoded `InsuranceCard` with `encode_wire` and verifies exact byte equality with the input. Any non-optimal string pool mode, explicit default `meta.lastUpdated` or `memberId` system URI, duplicated `subscriberId == memberId` with `sub_same == 0`, out-of-order `costSharing`, `has_cents == 1` with `cents == 0`, non-canonical ULEB128, non-canonical `https://` or `flag` in `shlink`, non-zero padding bit, or trailing byte returns `MALFORMED`.

## 6. Test Vectors

Checked test vectors exercising the full PPO card (with `RelatedPerson`, `InsurancePlan`, and embedded `shlink`), minimal pharmacy card, and negative rejections live in [`vectors/`](./vectors/):

- [`vectors/family-ppo-full.json`](./vectors/family-ppo-full.json)
- [`vectors/minimal-and-negative.json`](./vectors/minimal-and-negative.json)
