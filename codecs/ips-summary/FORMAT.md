# `ips-summary` Wire Format

> Standing: Normative · Wire format

This document specifies the exact binary wire format encoded and decoded by `ips-summary` (hash-addressed WASM codec, Rust source in [`rust/core/src/wire.rs`](rust/core/src/wire.rs), [`rust/core/src/vocab.rs`](rust/core/src/vocab.rs), and [`rust/core/src/api.rs`](rust/core/src/api.rs)).

`ips-summary` is **strictly canonical** (`canonical: true`): `shc_decode` decodes the payload to an in-memory `Model`, re-encodes it with `wire::encode_model`, and rejects with `MALFORMED` if the re-encoded bytes are not byte-for-byte identical to the input.

## 1. Top-Level Framing

An `ips-summary` payload is bounded to `MAX_CARD_BYTES = 4,096` bytes (`LIMIT` if exceeded; `0` bytes returns `MALFORMED`) and has three byte-aligned sections:

```text
+-------------------+----------------------------+---------------------------------+
| byte 0: header    | strpool section            | structured bit-stream           |
| (1 byte)          | (shc2-codec-kit::strpool,  | (MSB-first bits, zero-padded to |
|                   |  PoolProfile::Deflate32k)  |  final byte boundary)           |
+-------------------+----------------------------+---------------------------------+
```

## 2. Header Byte

Byte `0` packs the wire version and the first four presence flags:

```text
bits 7..4 (0xF0): version            (MUST be 1, else UNSUPPORTED)
bit  3    (0x08): has_custodian      (1 = custodian Organization present)
bit  2    (0x04): has_patient_id     (1 = patient.identifier present)
bit  1    (0x02): has_author_country (1 = author.country present)
bit  0    (0x01): has_problems       (1 = problems section present)
```

## 3. String Pool Section (`Deflate32k`)

Immediately following byte `0` is a `shc2-codec-kit::strpool` section configured with `PoolProfile::Deflate32k` and `MAX_STRPOOL_BYTES = 16,384` (full pool framing specified in [`spec/codec-kit.md`](../../spec/codec-kit.md)):

- `0x00`: empty pool (0 strings, 0 encoded payload bytes follow).
- Non-empty lead byte `(mode << 6) | low6`:
  - `mode = 0` (`0b00`): raw `\0`-terminated UTF-8 strings.
  - `mode = 1` (`0b01`): static order-0 canonical Huffman (`0..=255` + `EOF=256`, MSB-first, zero-padded).
  - `mode = 2` (`0b10`): RFC 1951 raw DEFLATE with the `shc2-codec-kit` 32 KiB preset clinical dictionary.
  - `mode = 3` (`0b11`): reserved — MUST return `UNSUPPORTED`.
  - `low6 == 0` with `mode != 0` returns `MALFORMED`.
  - `low6 < 63` gives encoded byte length `low6`; `low6 == 63` is followed by canonical ULEB128 `extra` giving length `63 + extra`.
- The encoder evaluates all three modes and MUST emit the strictly smallest mode (ties break in order raw → Huffman → DEFLATE).
- Strings are consumed sequentially in exact wire traversal order. At the end of decoding, `str_pool.finish()` MUST succeed with zero unconsumed bytes, else return `MALFORMED`.

## 4. Embedded 8,207-Concept Vocabulary Tables

`ips-summary` embeds `TOTAL_CONCEPTS = 8,207` verified concepts across 4 code systems (`rust/core/src/vocab_data.rs`, `BLOCK_SIZE = 64`):

| System ID | CodeSystem URI | Global ID Range (`gid`) | Count | Code Storage |
|---:|---|---|---:|---|
| `0` | `http://snomed.info/sct` | `0..7301` | 7,301 | 64-entry blocks, `u64` first code + ULEB128 deltas |
| `1` | `http://standardterms.edqm.eu` | `7301..8011` | 710 | 64-entry blocks, `u32` first code + ULEB128 deltas |
| `2` | `http://loinc.org` | `8011..8192` | 181 | Sorted UTF-8 offset table |
| `3` | `http://hl7.org/fhir/uv/ips/CodeSystem/absent-unknown-uv-ips` | `8192..8207` | 15 | Sorted UTF-8 offset table |

All 8,207 canonical display strings are sorted lexicographically, stored in 64-entry front-coded blocks compressed with a 158-rule recursive Byte-Pair Encoding (BPE) table (`0x80..=0xFE` → rules `0..126`, `0x01..=0x1F` → rules `127..157`, `0xFF` → literal escape), and indexed by `GID_TO_DISP_POS[gid]`.

### 4.1 Primary Domain Subsets

Each clinical field specifies a `Domain` whose primary subset maps local indices to global concept IDs (`gid`):

| Domain | Backing Set | Entries | Local Index Bits |
|---|---|---:|---:|
| `Problems` | All embedded SNOMED CT (`gid 0..7301`) | 7,301 | 13 |
| `Procedures` | `SUB_PROCS` | 690 | 10 |
| `Vaccines` | `SUB_VACCINES` | 243 | 8 |
| `Devices` | `SUB_DEVICES` | 72 | 7 |
| `Meds` | `SUB_MEDS` | 406 | 9 |
| `Allergens` | `SUB_ALLERGENS` | 243 | 8 |
| `Reactions` | `SUB_REACTIONS` | 55 | 6 |
| `ResultCode` | All embedded LOINC (`gid 8011..8192`) | 181 | 8 |
| `ResultVal` | `SUB_RESULTVALS` | 56 | 6 |
| `Route` | `SUB_ROUTES` | 85 | 7 |
| `DoseForm` | `SUB_DOSEFORMS` | 625 | 10 |

### 4.2 Built-In Lookup Tables

- **Escape `SYSTEM_URIS` (`4`-bit ID):**
  `0` SNOMED CT, `1` EDQM, `2` LOINC, `3` IPS Absent/Unknown, `4` RxNorm (`http://www.nlm.nih.gov/research/umls/rxnorm`), `5` WHO ATC (`http://www.whocc.no/atc`), `6` ICD-10 (`http://hl7.org/fhir/sid/icd-10`), `7` ICD-10-CM (`http://hl7.org/fhir/sid/icd-10-cm`), `8` CVX (`http://hl7.org/fhir/sid/cvx`), `9` NDC (`http://hl7.org/fhir/sid/ndc`), `10` UCUM (`http://unitsofmeasure.org`). Values `11..=14` return `MALFORMED`; `15` escapes to a string in `str_pool`.
- **Built-in `UCUM_UNITS` (`5`-bit ID `0..=30`, `31` = pool escape):**
  `mg`, `ug`, `g`, `mL`, `U`, `%`, `mg/dL`, `mmol/L`, `g/dL`, `mEq/L`, `mm[Hg]`, `kg`, `cm`, `/min`, `Cel`, `mL/min/{1.73_m2}`, `10*3/uL`, `10*6/uL`, `U/L`, `mIU/L`, `{INR}`, `L/min`, `kg/m2`, `ug/dL`, `ng/mL`, `pg/mL`, `fL`, `pg`, `umol/L`, `g/L`, `{actuation}`. A raw escape unit that matches an entry in `0..=30` MUST return `MALFORMED`.
- **Built-in `FREQUENCIES` (`4`-bit ID `0..=14`, `15` = pool escape):**
  `once daily`, `twice daily`, `three times daily`, `four times daily`, `at bedtime`, `every morning`, `as needed`, `once weekly`, `every 12 hours`, `every 8 hours`, `every 6 hours`, `every 4 hours as needed`, `twice daily as needed`, `with meals`, `once monthly`.

## 5. Structured Bit-Stream Primitives

All fields in the structured bit-stream are packed MSB-first (bit 7 down to bit 0 of each byte).

### 5.1 `CompactDate`, `OptDate`, and `ReqDate`
- `CompactDate` (`2`-bit tag):
  - `00`: `YYYY` — `8`-bit `year_off` (`year = 1900 + year_off`, `1900..=2155`).
  - `01`: `YYYY-MM` — `8`-bit `year_off`, `4`-bit `month - 1` (`1..=12`).
  - `10`: `YYYY-MM-DD` — `8`-bit `year_off`, `4`-bit `month - 1`, `5`-bit `day - 1` (`1..=days_in_month`).
  - `11`: raw string from `str_pool` (`<= 64` B, `>= 4` B, MUST NOT be representable under tags `00`, `01`, or `10`).
- **Repeat-date coding** (within each section list, tracking the previous non-empty date `prev_d`):
  - `OptDate(prev_d)`: `1`-bit `has`; if `1`: if `prev_d` is present, `1`-bit `same_as_prev` (`1` reuses `prev_d`, `0` reads `CompactDate`); if `prev_d` is absent, reads `CompactDate` directly.
  - `ReqDate(prev_d)`: if `prev_d` is present, `1`-bit `same_as_prev` (`1` reuses `prev_d`, `0` reads `CompactDate`); if `prev_d` is absent, reads `CompactDate` directly.

### 5.2 Tiered `Decimal` & `Quantity`
- `Decimal`:
  - `1` bit `neg`
  - `scale`: `2`-bit tag (`0`, `1`, `2`), or `3` followed by `3`-bit `scale - 3` (`scale <= 10`, else `MALFORMED`).
  - `mantissa`: `2`-bit tier:
    - `00`: `7`-bit unsigned integer (`0..=127`)
    - `01`: `10`-bit unsigned integer (`128..=1023`; `< 128` returns `MALFORMED`)
    - `10`: `14`-bit unsigned integer (`1024..=16383`; `< 1024` returns `MALFORMED`)
    - `11`: canonical ULEB128 (`>= 16384`; `< 16384` returns `MALFORMED`)
  - Must be normalized (`d.normalize() == d`: zero has `neg = 0, scale = 0`; if `scale > 0`, `mantissa % 10 != 0`).
- `Quantity`: `Decimal` `value` followed by `5`-bit `UCUM_UNITS` ID (`0..=30`, or `31` + string `<= 64` B from `str_pool`).

### 5.3 `CodeableConcept` (Variable-Prefix Tag)
Encoded with respect to the field's primary `Domain`:
- **Tag `0` (`1` bit) — Primary subset hit:** Single coding in the field's `Domain` subset, canonical or omitted display, no `text`. Followed by `domain.bits()` local index.
- **Tag `10` (`2` bits) — Global table hit:** Single coding in the 8,207-concept table (outside the primary subset, or carrying custom `display` and/or `text`). Followed by:
  - `14`-bit `gid` (`< 8,207`)
  - `1`-bit `has_custom_display` (if `1`, pulls `<= 512` B from `str_pool`; else hydrates canonical display)
  - `1`-bit `has_text` (if `1`, pulls `<= 512` B from `str_pool`).
- **Tag `110` (`3` bits) — Text-only:** Zero codings; pulls `text` (`<= 512` B) from `str_pool`.
- **Tag `111` (`3` bits) — General escape (`1..=8` codings):**
  - `3`-bit `(coding_count - 1)`.
  - For each coding:
    - `1`-bit `has_system` (if `1`, `4`-bit `SYSTEM_URIS` ID `0..=10` or `15` + string `<= 512` B from `str_pool`)
    - `1`-bit `has_code` (if `1`, string `<= 512` B from `str_pool`)
    - `1`-bit `has_display` (if `1`, string `<= 512` B from `str_pool`)
    - At least one of `has_system`, `has_code`, or `has_display` MUST be `1`, else `MALFORMED`.
  - `1`-bit `has_text` (if `1`, string `<= 512` B from `str_pool`).

## 6. Structured Bit-Stream Layout

Fields appear in the structured bit-stream in this exact order:

1. **Remaining 6 section presence bits** (1 bit each): `has_allergies`, `has_medications`, `has_immunizations`, `has_procedures`, `has_results`, `has_devices`. (`has_problems` was bit 0 of the header byte.)
2. **Composition date:** `CompactDate`.
3. **Patient:**
   - `family`: string (`<= 512` B) from `str_pool`.
   - `given_len`: `4` bits (`<= 8`, else `MALFORMED`), followed by `given_len` strings (`<= 512` B each) from `str_pool`.
   - `birth_date`: `CompactDate`.
   - `gender`: `2` bits (`0`=male, `1`=female, `2`=other, `3`=unknown).
   - If header `has_patient_id == 1`: `identifier` (`<= 512` B) from `str_pool`.
4. **Author & optional Custodian:**
   - `author.name`: non-empty string (`<= 512` B) from `str_pool`.
   - If header `has_author_country == 1`: `author.country` (`<= 64` B) from `str_pool`.
   - If header `has_custodian == 1`: `custodian.name` (non-empty `<= 512` B from `str_pool`), `1`-bit `custodian.has_country` (if `1`, `custodian.country` `<= 64` B from `str_pool`).
5. **Clinical Sections** (each emitted only if its presence bit is `1`):

| Section | Count Bits | Max | Per-Item Wire Layout |
|---|---:|---:|---|
| `problems` | `6` (`count - 1`) | 64 | `code` (`Problems`), `1`b `fast` (`1` ⇒ `clinical=1, verification=1, severity=0`; `0` ⇒ `3`b `clinical_status` `0..=4`, `2`b `verification_status` `0..=3`, `2`b `severity` `0..=3`), `onset` (`OptDate` w/ `prev_d`). |
| `allergies` | `6` (`count - 1`) | 64 | `code` (`Allergens`), `1`b `is_active` (`1` ⇒ `clinical_status=1`; `0` ⇒ `2`b `clinical_status`), `3`b `category` (`0..=4`), `2`b `criticality` (`0..=3`), `1`b `has_reaction` (if `1`, CC `Reactions`), `2`b `severity` (`0..=3`), `onset` (`OptDate` w/ `prev_d`). |
| `medications` | `6` (`count - 1`) | 64 | `code` (`Meds`), `1`b `is_active` (`1` ⇒ `status=1`; `0` ⇒ `3`b `status` `0..=4`), `1`b `has_dose` (if `1`, `Quantity`), `1`b `has_route` (if `1`: `1`b repeat flag if `prev_route` present, else CC `Route`), `1`b `has_dose_form` (if `1`: `1`b repeat flag if `prev_form` present, else CC `DoseForm`), `1`b `has_frequency` (if `1`: `4`b `FREQUENCIES` ID `0..=14` or `15` + pool string `<= 512` B), `start` (`OptDate` w/ `prev_d`), `1`b `has_note` (if `1`, pool string `<= 512` B). |
| `immunizations` | `6` (`count - 1`) | 64 | `vaccine` (`Vaccines`), `date` (`ReqDate` w/ `prev_d`), `1`b `is_completed` (`1` ⇒ `status=1`; `0` ⇒ `2`b `status` `0..=2`), `1`b `has_lot` (if `1`, pool string `<= 128` B). |
| `procedures` | `6` (`count - 1`) | 64 | `code` (`Procedures`), `date` (`ReqDate` w/ `prev_d`), `1`b `is_completed` (`1` ⇒ `status=1`; `0` ⇒ `2`b `status` `0..=2`). |
| `results` | `7` (`count - 1`) | 128 | `code` (`ResultCode`), `date` (`ReqDate` w/ `prev_d`), `2`b `val_kind` (`0`=none, `1`=`Quantity`, `2`=CC `ResultVal`, `3`=pool string `<= 512` B), `3`b `interpretation` (`0..=6`). |
| `devices` | `5` (`count - 1`) | 32 | `code` (`Devices`), `2`b `status` (`0..=2`), `start` (`OptDate` w/ `prev_d`). |

Status code integers:
- `medication.status`: `0` = none (emits `"active"`), `1` = `active`, `2` = `completed`, `3` = `stopped`, `4` = `intended`.
- `immunization.status`: `0` = none (emits `"completed"`), `1` = `completed`, `2` = `not-done`.
- `procedure.status`: `0` = none (emits `"completed"`), `1` = `completed`, `2` = `in-progress`.
- `device.status`: `0` = none (emits `"active"`), `1` = `active`, `2` = `completed`.

## 7. Padding, Trailing Data, and Canonicality

1. `str_pool.finish()` MUST confirm zero unconsumed bytes in the decoded string pool.
2. `BitReader::finish()` MUST confirm that any remaining `0..7` bits in the final byte are `0` and that zero unread bytes remain.
3. `ips_summary_core::decode` re-encodes the decoded `Model` and MUST reject with `MALFORMED` if the re-encoded bytes differ from the input bytes.

## 8. Test Vectors

Checked wire-format test vectors live in [`vectors/`](vectors/) and are verified against `ips-summary.wasm` by `bun run docs:check`:

- [`vectors/healthy-minimal.json`](vectors/healthy-minimal.json) — minimal IPS summary with mandatory `nilknown` empty sections, immunizations, and vitals.
- [`vectors/clinical-subsets-and-escape.json`](vectors/clinical-subsets-and-escape.json) — primary subset indices across SNOMED CT, EDQM, and LOINC, repeat-date coding, and out-of-table RxNorm escape.
- [`vectors/negative-cases.json`](vectors/negative-cases.json) — negative wire-validation cases (`MALFORMED` and `UNSUPPORTED`).
