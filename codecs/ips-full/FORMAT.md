# `ips-full` Wire Format

> Standing: Normative · Wire format

This document specifies the exact binary wire format encoded and decoded by `ips-full` (hash-addressed WASM codec, Rust source in [`rust/core/src/wire.rs`](rust/core/src/wire.rs) and [`rust/core/src/lib.rs`](rust/core/src/lib.rs)).

`ips-full` is **strictly canonical** (`canonical: true`): `shc_decode` decodes the payload to an in-memory `Model`, re-encodes it with `wire::encode_model`, and rejects with `MALFORMED` if the re-encoded bytes are not byte-for-byte identical to the input.

## 1. Top-Level Framing

An `ips-full` payload is bounded to `MAX_CARD_BYTES = 4,096` bytes (`LIMIT` if exceeded; `0` bytes returns `MALFORMED`) and has three byte-aligned sections:

```text
+-------------------+----------------------------+---------------------------------+
| byte 0: header    | strpool section            | structured bit-stream           |
| (1 byte)          | (shc2-codec-kit::strpool,  | (MSB-first bits, zero-padded to |
|                   |  PoolProfile::Deflate32k)  |  final byte boundary)           |
+-------------------+----------------------------+---------------------------------+
```

## 2. Header Byte

Byte `0` packs the wire version and top-level presence flags:

```text
bits 7..4 (0xF0): version      (MUST be 1, else UNSUPPORTED)
bit  3    (0x08): has_clinical (1 = clinical IPS sections follow)
bit  2    (0x04): has_shlink   (1 = embedded SMART Health Link follows)
bits 1..0 (0x03): reserved     (MUST be 0, else UNSUPPORTED)
```

- At least one of `has_clinical` or `has_shlink` MUST be `1`, else return `MALFORMED`.
- Valid header bytes for wire version `1` are `0x18` (clinical only), `0x14` (link-only), and `0x1C` (summary with link).

## 3. String Pool Section (`Deflate32k`)

Immediately following byte `0` is a `shc2-codec-kit::strpool` section configured with `PoolProfile::Deflate32k` and `MAX_STRPOOL_BYTES = 16,384` (full pool framing specified in [`spec/codec-kit.md`](../../spec/codec-kit.md)):

- `0x00`: empty pool (0 strings, 0 encoded payload bytes follow).
- Non-empty lead byte `(mode << 6) | low6`:
  - `mode = 0` (`0b00`): raw `\0`-terminated UTF-8 strings.
  - `mode = 1` (`0b01`): static order-0 canonical Huffman (`0..=255` + `EOF=256`, MSB-first, zero-padded).
  - `mode = 2` (`0b10`): RFC 1951 raw DEFLATE with the `shc2-codec-kit` 32 KiB preset clinical dictionary.
  - `mode = 3` (`0b11`): reserved — MUST return `UNSUPPORTED`.
  - If `low6 == 0` with `mode != 0`, return `MALFORMED`.
  - If `low6 < 63`, encoded byte length is `low6`; if `low6 == 63`, encoded byte length is `63 + uleb128(extra)`.
- The encoder evaluates all three modes and MUST emit the strictly smallest mode (ties break in order raw → Huffman → DEFLATE).
- Strings are appended during encoding and consumed sequentially via `StrPoolReader::next` in exact field traversal order. Every string MUST be valid UTF-8 with no embedded NUL byte. At the end of decoding, `str_pool.finish()` MUST succeed with zero unconsumed bytes, else return `MALFORMED`.

## 4. Embedded `TPK1` Terminology Pack (732,411 Concepts)

`ips-full` embeds a `TPK1` terminology pack (`termpack.tpk`, `version = 1`, `compression = 0`, 384-entry raw DEFLATE blocks, read by `crates/shc2-termpack`) containing 10 tables and **732,411** active concepts.

Ordinal bit width for table `tid` is `bits_for_count(concept_count)` = `ceil(log2(concept_count))`:

| `table_id` | CodeSystem URI | Active Concepts | Block Key Codec | Ordinal Bits | Fast-Path Total Bits (`1 + 4 + nb`) |
|---:|---|---:|---|---:|---:|
| `0` | `http://snomed.info/sct` | 390,812 | Verhoeff $D_5$ stripped + ULEB128 delta | 19 | 24 |
| `1` | `http://loinc.org` | 99,737 | Mod-10 Luhn stripped + ULEB128 delta | 17 | 22 |
| `2` | `http://www.nlm.nih.gov/research/umls/rxnorm` | 124,919 | ULEB128 delta | 17 | 22 |
| `3` | `http://hl7.org/fhir/sid/icd-10-cm` | 98,505 | Front-coded UTF-8 | 17 | 22 |
| `4` | `http://www.whocc.no/atc` | 6,897 | Front-coded UTF-8 | 13 | 18 |
| `5` | `http://standardterms.edqm.eu` | 1,203 | Front-coded UTF-8 | 11 | 16 |
| `6` | `http://unitsofmeasure.org` | 1,394 | Front-coded UTF-8 | 11 | 16 |
| `7` | `http://hl7.org/fhir/sid/cvx` | 287 | Front-coded UTF-8 | 9 | 14 |
| `8` | `http://www.cms.gov/Medicare/Coding/HCPCSReleaseCodeSets` | 8,642 | Front-coded UTF-8 | 14 | 19 |
| `9` | `http://hl7.org/fhir/uv/ips/CodeSystem/absent-unknown-uv-ips` | 15 | Front-coded UTF-8 | 4 | 9 |

Any `table_id >= 10` or `ordinal >= concept_count(table_id)` MUST return `MALFORMED`.

## 5. Structured Bit-Stream Primitives

All fields in the structured bit-stream are packed MSB-first (bit 7 down to bit 0 of each byte).

### 5.1 `small_len`
- `5` bits `v`: if `v < 31`, length is `v`; if `v == 31`, length is `31 + uleb128(extra)` (canonical shortest-form ULEB128, each byte written as 8 bits). Lengths exceeding the field's maximum return `LIMIT`.

### 5.2 `CompactDate` & `OptDate`
- `OptDate`: `1`-bit presence flag; if `1`, followed by `CompactDate`.
- `CompactDate`: `2`-bit tag:
  - `00`: `YYYY` — `8`-bit `year_off` (`year = 1900 + year_off`, `1900..=2155`).
  - `01`: `YYYY-MM` — `8`-bit `year_off`, `4`-bit `month - 1` (`month` MUST be `1..=12`).
  - `10`: `YYYY-MM-DD` — `8`-bit `year_off`, `4`-bit `month - 1`, `5`-bit `day - 1` (`day` MUST be `1..=days_in_month(year, month)`).
  - `11`: raw string pulled from `str_pool` (`<= 64` B). MUST start with 4 ASCII digits and MUST NOT be representable under tags `00`, `01`, or `10` (else `MALFORMED`).

### 5.3 `Decimal` & `Quantity`
- `Decimal`:
  - `1` bit `neg` (`1` = negative)
  - `4` bits `scale` (`0..=12`, else `MALFORMED`)
  - Canonical ULEB128 `mantissa` representing `(-1)^neg * mantissa * 10^(-scale)`
  - Canonical rules: if `mantissa == 0`, both `neg == 0` and `scale == 0` MUST hold; if `scale > 0`, `mantissa % 10 != 0` MUST hold.
- `Quantity`:
  - `Decimal` `value`
  - `1`-bit `unit_is_raw`:
    - `0`: `11`-bit `TPK1` Table `6` (`UCUM`) ordinal.
    - `1`: non-empty unit string (`<= 64` B) pulled from `str_pool` (only used when unit is not in Table `6`).

### 5.4 `CodeableConcept`
- `1`-bit path tag:
  - **`0` (Fast path — single in-pack coding, official/omitted display, no `text`):**
    - `4`-bit `table_id` (`0..=9`)
    - `bits_for_count(concept_count(table_id))`-bit `ordinal`
    - Hydrates `system`, `code`, and official `display` from `TPK1`.
  - **`1` (General path — multi-coding, custom display, `text`, or out-of-pack coding):**
    - `4`-bit `coding_len` (`0..=8`; `> 8` returns `LIMIT`).
    - For each of `coding_len` codings:
      - `1`-bit `is_external`:
        - `0` (in-pack): `4`-bit `table_id`, `nb`-bit `ordinal`, `1`-bit `has_custom_display` (if `1`, pulls non-empty `<= 512` B `display` from `str_pool`; else hydrates official `TPK1` display).
        - `1` (external inline): `1`-bit `has_system`, `1`-bit `has_code`, `1`-bit `has_display` (at least one MUST be `1`). Pulls each present non-empty field (`<= 512` B) from `str_pool` in order `system`, `code`, `display`.
    - `1`-bit `has_text`: if `1`, pulls non-empty `<= 512` B `text` from `str_pool`.
    - At least one of `coding_len > 0` or `has_text == 1` MUST hold, else `MALFORMED`.

### 5.5 `Organization`
- Pulls non-empty `name` (`<= 512` B) from `str_pool`.
- `1`-bit `has_country`: if `1`, pulls non-empty `country` (`<= 64` B) from `str_pool`.

### 5.6 `ResultObs`
Used by `results`, `vitalSigns`, `socialHistory`, and `pregnancy`:
- `code` (`CodeableConcept`)
- `date` (`CompactDate`)
- `val_kind` (`2` bits): `0` = none, `1` = `Quantity`, `2` = `CodeableConcept`, `3` = non-empty `valueString` (`<= 512` B) from `str_pool`.
- `interpretation` (`3` bits): `0` = none, `1` = `N`, `2` = `H`, `3` = `L`, `4` = `HH`, `5` = `LL`, `6` = `A`, `7` = custom `CodeableConcept` (immediately followed by `CodeableConcept`). Any custom `CodeableConcept` canonically equivalent to one of the 6 fast-path `v3-ObservationInterpretation` codes (single coding, no `text`, omitted or official display) MUST fold to `1..=6` (encoding it via `7` is rejected as non-canonical `MALFORMED`).
- `category` (`2` bits, present in `results` only; omitted in `vitalSigns`, `socialHistory`, and `pregnancy`, which emit fixed categories): `0` = laboratory (default), `1` = imaging, `2` = custom `CodeableConcept` (immediately followed by `CodeableConcept`); `3` returns `MALFORMED`. Any custom `CodeableConcept` canonically equivalent to `observation-category|laboratory` (`"Laboratory"`) or `observation-category|imaging` (`"Imaging"`) (single coding, no `text`, omitted or official display) MUST fold to `0` or `1`.

## 6. Clinical Section Layout (`has_clinical == 1`)

When `has_clinical == 1`, the structured bit-stream begins with:

1. **Patient:**
   - `family`: non-empty string (`<= 512` B) from `str_pool`.
   - `given_len - 1`: `3` bits (`given_len` in `1..=8`), followed by `given_len` non-empty strings (`<= 512` B each) from `str_pool`.
   - `birth_date`: `CompactDate`.
   - `gender`: `2` bits (`0`=male, `1`=female, `2`=other, `3`=unknown).
   - `has_identifier`: `1` bit; if `1`, non-empty `identifier` (`<= 512` B) from `str_pool`.
2. **Author, Custodian, Document Date:**
   - `author`: `Organization`.
   - `has_custodian`: `1` bit; if `1`, `custodian` `Organization`.
   - `date`: `CompactDate`.
3. **12-bit Section Presence Mask** (MSB-first bit order `0..11`):

| Bit | Section | Max Items | Item Wire Layout |
|---:|---|---:|---|
| `0` | `problems` | 64 | `code` (CC), `clinical_status` (`3`b: `0`=none, `1`=active, `2`=recurrence, `3`=relapse, `4`=inactive, `5`=remission, `6`=resolved; `7`=`MALFORMED`), `verification_status` (`3`b: `0`=none, `1`=unconfirmed, `2`=provisional, `3`=differential, `4`=confirmed, `5`=refuted, `6`=entered-in-error; `7`=`MALFORMED`), `severity` (`3`b: `0`=none, `1`=mild, `2`=moderate, `3`=severe, `4`=custom CC followed by CC; `5..=7`=`MALFORMED`; canonical SNOMED `255604002`/`6736007`/`24484000` with omitted or official `"Mild"`/`"Moderate"`/`"Severe"` display and no `text` MUST fold to `1..=3`), `onset` (`OptDate`). |
| `1` | `allergies` | 64 | `code` (CC), `clinical_status` (`2`b: `0`=none, `1`=active, `2`=resolved, `3`=inactive), `category` (`3`b: `0`=none, `1`=food, `2`=medication, `3`=environment, `4`=biologic), `criticality` (`2`b: `0`=none, `1`=low, `2`=high, `3`=unable-to-assess), `has_reaction` (`1`b; if `1`, CC), `severity` (`2`b: `0..=3`), `onset` (`OptDate`). |
| `2` | `medications` | 64 | `code` (CC), `status` (`3`b: `0`=active, `1`=completed, `2`=entered-in-error, `3`=intended, `4`=stopped, `5`=on-hold, `6`=unknown, `7`=not-taken), `has_dose` (`1`b; if `1`, `Quantity`), `has_route` (`1`b; if `1`, CC), `has_dose_form` (`1`b; if `1`, CC), `has_frequency` (`1`b; if `1`, non-empty `<= 512` B from `str_pool`), `start` (`OptDate`), `has_note` (`1`b; if `1`, non-empty `<= 512` B from `str_pool`). |
| `3` | `immunizations` | 64 | `vaccine` (CC), `date` (`CompactDate`), `status` (`2`b: `0`=completed, `1`=entered-in-error, `2`=not-done; `3`=`MALFORMED`), `has_lot` (`1`b; if `1`, non-empty `<= 64` B from `str_pool`). |
| `4` | `procedures` | 64 | `code` (CC), `date` (`CompactDate`), `status` (`3`b: `0`=completed, `1`=preparation, `2`=in-progress, `3`=not-done, `4`=on-hold, `5`=stopped, `6`=entered-in-error, `7`=unknown). |
| `5` | `results` | 128 | `ResultObs` (with `2`-bit `category`). |
| `6` | `vitalSigns` | 64 | `ResultObs` (without `category`). |
| `7` | `devices` | 32 | `code` (CC), `status` (`3`b: `0`=active, `1`=completed, `2`=entered-in-error, `3`=intended, `4`=stopped, `5`=on-hold; `6..=7`=`MALFORMED`), `start` (`OptDate`). |
| `8` | `socialHistory` | 32 | `ResultObs` (without `category`). |
| `9` | `pregnancy` | 32 | `ResultObs` (without `category`). |
| `10` | `advanceDirectives` | 16 | `code` (CC), `status` (`3`b: `0`=active, `1`=draft, `2`=proposed, `3`=rejected, `4`=inactive, `5`=entered-in-error; `6..=7`=`MALFORMED`), `date` (`OptDate`), `has_note` (`1`b; if `1`, non-empty `<= 512` B from `str_pool`). |
| `11` | `alerts` | 32 | `code` (CC), `status` (`2`b: `0`=active, `1`=inactive, `2`=entered-in-error; `3`=`MALFORMED`), `start` (`OptDate`). |

For every bit set to `1` (in order `0..11`), the stream carries `small_len` count `n` (`1 <= n <= max`; `n == 0` returns `MALFORMED`) followed by `n` items. Any enum value outside the documented range returns `MALFORMED`.

## 7. Embedded Link Section (`has_shlink == 1`)

When `has_shlink == 1`, the structured bit-stream continues immediately (with no byte alignment gap after the clinical section) using `shc2_codec_kit::shlink::encode_shlink_pooled` / `decode_shlink_pooled`:

1. `is_https` (`1` bit): `1` pulls the URL suffix after `"https://"` from `str_pool` (`1..=504` B) and prepends `"https://"`; `0` pulls the full URL (`1..=512` B) from `str_pool`.
2. `key` (`256` bits = `32` raw bytes): stored directly in the structured bit-stream, **outside the string pool**, so random key bytes never pollute the pool compressor.
3. Presence flags (`3` bits): `has_exp`, `has_flag`, `has_label`.
4. If `has_exp == 1`: canonical ULEB128 `exp` in the bit-stream.
5. If `has_flag == 1`: `2`-bit tag (`0`=`"L"`, `1`=`"P"`, `2`=`"LP"`, `3`=custom non-empty string `<= 16` B pulled from `str_pool`).
6. If `has_label == 1`: non-empty string `<= 128` B pulled from `str_pool`.

## 8. Padding, Trailing Data, and Canonicality

1. `str_pool.finish()` MUST confirm zero unconsumed bytes in the decoded string pool.
2. `BitReader::finish()` MUST confirm that any remaining `0..7` bits in the final byte are `0` and that zero unread bytes remain in the input slice.
3. `ips_full_core::decode` re-encodes the decoded `Model` and MUST reject with `MALFORMED` if the re-encoded byte sequence differs from the input bytes.

## 9. Test Vectors

Checked wire-format test vectors live in [`vectors/`](vectors/) and are verified against `ips-full.wasm` by `bun run docs:check`:

- [`vectors/shlink-only.json`](vectors/shlink-only.json) — link-only card (`header = 0x14`) using `encode_shlink_pooled`.
- [`vectors/minimal-clinical-ips.json`](vectors/minimal-clinical-ips.json) — clinical IPS document Bundle (`header = 0x18`) exercising SNOMED CT + ICD-10-CM dual coding, RxNorm, LOINC, and UCUM hydration.
- [`vectors/summary-with-link-and-errors.json`](vectors/summary-with-link-and-errors.json) — summary with link (`header = 0x1C`) plus negative wire-validation cases (`MALFORMED` and `UNSUPPORTED`).
