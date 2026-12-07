# `ips-full` Wire Format

> Standing: Normative · Wire format

This document specifies the exact binary wire format encoded and decoded by `ips-full` (hash-addressed WASM codec, Rust source in [`rust/core/src/wire.rs`](rust/core/src/wire.rs), [`rust/core/src/sha256.rs`](rust/core/src/sha256.rs), and [`rust/core/src/lib.rs`](rust/core/src/lib.rs)).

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

Immediately following byte `0` is a `shc2-codec-kit::strpool` section configured with `PoolProfile::Deflate32k` and `MAX_STRPOOL_BYTES = 32,768` (full pool framing specified in [`spec/codec-kit.md`](../../spec/codec-kit.md)):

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

### 5.2 `CompactDate`, `OptDate`, `Period`, and `TimingChoice`
- **`CompactDate`** (`2`-bit tag):
  - `00`: `YYYY` — `8`-bit `year_off` (`year = 1900 + year_off`, `1900..=2155`).
  - `01`: `YYYY-MM` — `8`-bit `year_off`, `4`-bit `month - 1` (`month` MUST be `1..=12`).
  - `10`: `YYYY-MM-DD` — `8`-bit `year_off`, `4`-bit `month - 1`, `5`-bit `day - 1` (`day` MUST be `1..=days_in_month(year, month)`).
  - `11`: raw string pulled from `str_pool` (`<= 64` B). MUST start with 4 ASCII digits and MUST NOT be representable under tags `00`, `01`, or `10` (else `MALFORMED`).
- **`OptDate`:** `1`-bit presence flag; if `1`, followed by `CompactDate`.
- **`Period`:** `OptDate start` followed by `OptDate end`. At least one of `start` or `end` MUST be present (else `MALFORMED`).
- **`TimingChoice`:** `2`-bit `kind`:
  - `0` (`0b00`): omitted (emits IPS `data-absent-reason: unknown` on decode).
  - `1` (`0b01`): `CompactDate` (`dateTime`).
  - `2` (`0b10`): `Period`.
  - `3` (`0b11`): invalid (`MALFORMED`).

### 5.3 `Decimal`, `SimpleQuantity`, and `Quantity`
- **`Decimal`:**
  - `1` bit `neg` (`1` = negative)
  - `1` bit `has_scale`: if `0`, `scale = 0`; if `1`, followed by `4` bits `scale - 1` (`scale` in `1..=12`, else `MALFORMED`)
  - Canonical ULEB128 `mantissa` representing `(-1)^neg * mantissa * 10^(-scale)`
  - Canonical rules: if `mantissa == 0`, both `neg == 0` and `scale == 0` MUST hold; if `scale > 0`, `mantissa % 10 != 0` MUST hold.
- **`SimpleQuantity`** (used for `Dosage.doseQuantity` and `ObservationReferenceRange.low`/`high`):
  - `Decimal` `value`
  - `1`-bit `unit_is_raw`:
    - `0`: `11`-bit `TPK1` Table `6` (`UCUM`) ordinal.
    - `1`: non-empty unit string (`<= 64` B) pulled from `str_pool` (only used when unit is not in Table `6`).
- **`Quantity`** (used for `Observation.valueQuantity` and `ObservationComponent.valueQuantity`):
  - `SimpleQuantity` (`value` + `unit`); on top-level `results` entries after a prior `val_kind == 1` result in the same section, preceded by `1`-bit `same_unit_as_prev` (`1` reuses previous unit with 0 extra bits; `0` reads `unit_is_raw` as above)
  - `1`-bit `has_comparator`: if `1`, followed by `2`-bit comparator code (`0` = `"<"`, `1` = `"<="`, `2` = `">="`, `3` = `">"`).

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

### 5.5 `Dosage`
Used on `MedicationStatement.dosage[0]` and `MedicationRequest.dosageInstruction[0]`:
- `1`-bit `present`; if `0`, nothing further follows.
- If `present == 1`:
  - `1`-bit `has_text`: if `1`, pulls non-empty `text` (`<= 512` B) from `str_pool`.
  - `1`-bit `has_route`: if `1`, `CodeableConcept` `route`.
  - `1`-bit `has_as_needed`: if `1`, `1`-bit `asNeededBoolean` (`0` = `false`, `1` = `true`).
  - `1`-bit `has_dose_quantity`: if `1`, `SimpleQuantity` `doseQuantity`.
  - At least one of `has_text`, `has_route`, `has_as_needed`, or `has_dose_quantity` MUST be `1` (else `MALFORMED`).

### 5.6 `Organization`
- Pulls non-empty `name` (`<= 512` B) from `str_pool`.
- `1`-bit `has_country`: if `1`, pulls non-empty `country` (`<= 64` B) from `str_pool`.

### 5.7 `ResultObs`
Used by `results`, `vitalSigns`, `socialHistory`, and `pregnancy`:
- `code` (`CodeableConcept`)
- `effective_date_time`: for the first item in the section, `CompactDate`; for subsequent items, `1`-bit `same_date_as_prev` (`1` reuses previous item's `effective_date_time`, `0` reads `CompactDate`).
- `status` (**`results` only**; omitted in `vitalSigns`, `socialHistory`, and `pregnancy`, which fix `status = "final"`): `0` (`1` bit) = `"final"`; `1` followed by `2` bits `status - 1` (`0` = `"preliminary"`, `1` = `"amended"`, `2` = `"corrected"`, `3` = `MALFORMED`).
- `val_kind`: `0` (`1` bit) = `Quantity` (with comparator and `same_unit_as_prev` in `results`); `1` followed by `2` bits (`0` = none, `1` = `CodeableConcept`, `2` = non-empty `valueString` `<= 512` B from `str_pool`, `3` = `valueDateTime` `CompactDate`).
- `interpretation` (prefix-coded): `00` = none, `01` = `N`, `100` = `H`, `101` = `L`, `1100` = `HH`, `1101` = `LL`, `1110` = `A`, `1111` = custom `CodeableConcept` (immediately followed by `CodeableConcept`). Any custom `CodeableConcept` canonically equivalent to one of the 6 fast-path `v3-ObservationInterpretation` codes (single coding, no `text`, omitted or official display `"Normal"` / `"High"` / `"Low"` / `"Critical high"` / `"Critical low"` / `"Abnormal"`) MUST fold to the corresponding fast-path tag (encoding it via `1111` is rejected as non-canonical `MALFORMED`).
- **`results` only:**
  - `category` (`1` bit): `0` = `"laboratory"` (default), `1` = `"imaging"`.
  - `has_ref_range` (`1` bit): if `1`, `has_low` (`1`b), `has_high` (`1`b), `has_text` (`1`b) — at least one MUST be `1` (else `MALFORMED`) — followed by `SimpleQuantity` `low` (if `has_low`), `SimpleQuantity` `high` (if `has_high`), and non-empty `text` (`<= 128` B from `str_pool`, if `has_text`).
- **`results` and `vitalSigns` only:**
  - `has_components` (`1` bit): if `1`, `3`-bit `comp_len - 1` (`1..=8` components), followed by `comp_len` component records:
    - `code` (`CodeableConcept`)
    - `val_kind - 1` (`2` bits): `0` = `Quantity` (with comparator), `1` = `CodeableConcept`, `2` = non-empty `valueString` (`<= 512` B) from `str_pool`; `3` returns `MALFORMED`.
    - `interpretation` (same prefix code and fast-path folding rule as top-level).
- `has_note` (`1` bit): if `1`, non-empty `note[0].text` (`<= 1,024` B) pulled from `str_pool`.
- Section validation rules enforced on both encode and decode:
  - `results`: MUST have a top-level value or `comp_len > 0` (`ips-2`); `val_kind == 4` rejected; if `category == 1` (`imaging`), `effective_date_time` MUST have at least day precision (`YYYY-MM-DD`, `ips-1`).
  - `vitalSigns`: MUST have `val_kind == 1` or `comp_len > 0` (`vs-2`); top-level and component values MUST be `Quantity`.
  - `socialHistory`: `code` MUST include LOINC `72166-2` (Tobacco Use, requires `val_kind == 2`) or LOINC `74013-4` (Alcohol Use, requires `val_kind == 1`).
  - `pregnancy`: `code` MUST classify as Pregnancy Status (`82810-3`, requires `val_kind == 2`), Pregnancy EDD (`11778-8` / `11779-6` / `11780-4`, requires `val_kind == 4`), or Pregnancy Outcome (`11636-8`, `11637-6`, `11638-4`, `11639-2`, `11640-0`, `11612-9`, `11613-7`, `11614-5`, or `33065-4`, requires `val_kind == 1`).

## 6. Clinical Section Layout (`has_clinical == 1`)

When `has_clinical == 1`, the structured bit-stream begins with:

1. **Patient:**
   - `family`: non-empty string (`<= 512` B) from `str_pool`.
   - `given_len - 1`: `3` bits (`given_len` in `1..=8`), followed by `given_len` non-empty strings (`<= 512` B each) from `str_pool`.
   - `birth_date`: `CompactDate`.
   - `gender`: `2` bits (`0`=male, `1`=female, `2`=other, `3`=unknown).
   - `has_identifier`: `1` bit; if `1`, non-empty `identifier.value` (`<= 512` B) from `str_pool`, followed by `1`-bit `has_identifier_system` (if `1`, non-empty `identifier.system` `<= 512` B from `str_pool`).
2. **Author, Custodian, Document Date, and Bundle Metadata:**
   - `author`: `Organization`.
   - `has_custodian`: `1` bit; if `1`, `custodian` `Organization`.
   - `date`: `CompactDate` (`Composition.date`, and default for `Bundle.timestamp` when `timestamp` is omitted).
   - `has_identifier`: `1` bit (`Bundle.identifier`); if `1`, `1`-bit `has_system` (if `1`, non-empty `identifier.system` `<= 512` B from `str_pool`) followed by non-empty `identifier.value` (`<= 512` B) from `str_pool`. If `0`, decode deterministically derives `{"system":"urn:ietf:rfc:3986","value":"urn:uuid:<uuid-v5>"}` from `SHA-256(wirePayload)`.
   - `timestamp`: `OptDate` (`1`-bit `has_timestamp`; if `1`, `CompactDate` for `Bundle.timestamp`; if `0`, decode expands `date`).
   - `subsetted`: `1` bit (`1` = emits `Bundle.meta.tag = [{ system: "http://terminology.hl7.org/CodeSystem/v3-ObservationValue", code: "SUBSETTED", display: "subsetted" }]`).
3. **12-bit Section Presence Mask** (MSB-first bit order `0..11`), followed by the 12 section slots in order `0..11`:

For the **three mandatory IPS sections** (bits `0`, `1`, `2`):
- When the presence bit is `0`, the slot carries a **`2`-bit `emptyReason`** (`0` = `nilknown`, `1` = `unavailable`, `2` = `notasked`, `3` = `closed`).
- When the presence bit is `1`, the slot carries `small_len` count `n` (`1 <= n <= max`; `n == 0` returns `MALFORMED`) followed by `n` items.

For the **nine optional IPS sections** (bits `3..11`):
- When the presence bit is `0`, 0 bits follow in that slot.
- When the presence bit is `1`, the slot carries `small_len` count `n` (`1 <= n <= max`; `n == 0` returns `MALFORMED`) followed by `n` items.

| Bit | Section | Mandatory? | Max Items | Item Wire Layout |
|---:|---|---|---:|---|
| `0` | `problems` | Yes (`2`b `emptyReason` if `0`) | 64 | `code` (CC), `clinical_status` (`3`b: `0`=none, `1`=active, `2`=recurrence, `3`=relapse, `4`=inactive, `5`=remission, `6`=resolved; `7`=`MALFORMED`), `verification_status` (`3`b: `0`=none, `1`=unconfirmed, `2`=provisional, `3`=differential, `4`=confirmed, `5`=refuted; `6..=7`=`MALFORMED`), `severity` (`3`b: `0`=none, `1`=mild, `2`=moderate, `3`=severe, `4`=custom CC followed by CC; `5..=7`=`MALFORMED`; canonical SNOMED `255604002` `"Mild"` / `6736007` `"Moderate severity"` / `24484000` `"Severe"` with omitted or official display and no `text` MUST fold to `1..=3`), `onset_date_time` (`OptDate`), `abatement_date_time` (`OptDate`; when present, `clinical_status` MUST be `4`, `5`, or `6` per `con-4`), `recorded_date` (`OptDate`), `has_note` (`1`b; if `1`, `<= 1,024` B from `str_pool`). |
| `1` | `allergies` | Yes (`2`b `emptyReason` if `0`) | 64 | `code` (CC), `clinical_status` (`2`b: `0`=active, `1`=resolved, `2`=inactive; `3`=`MALFORMED`), `verification_status` (`2`b: `0`=none, `1`=unconfirmed, `2`=confirmed, `3`=refuted), `allergy_type` (`2`b: `0`=none, `1`=allergy, `2`=intolerance; `3`=`MALFORMED`), `category` (`3`b: `0`=none, `1`=food, `2`=medication, `3`=environment, `4`=biologic; `5..=7`=`MALFORMED`), `criticality` (`2`b: `0`=none, `1`=low, `2`=high, `3`=unable-to-assess), `has_reaction` (`1`b; if `1`: `manifestation` CC + `reaction_severity` `2`b: `0`=none, `1`=mild, `2`=moderate, `3`=severe), `onset_date_time` (`OptDate`), `has_note` (`1`b; if `1`, `<= 1,024` B from `str_pool`). |
| `2` | `medications` | Yes (`2`b `emptyReason` if `0`) | 64 | `is_request` (`1`b: `0`=`MedicationStatement`, `1`=`MedicationRequest`); if `is_request == 1`, `intent` (`2`b: `0`=order, `1`=plan, `2`=instance-order; `3`=`MALFORMED`); `is_med_resource` (`1`b: `0`=inline `medicationCodeableConcept`, `1`=referenced `Medication` resource `medication: { code, form? }`); `medication` (for `i > 0`, `1`b `back_ref` + `bits_for_count(i)` index if canonically equal to an earlier item's `medication`, else CC); `status` (`3`b: `0`=active, `1`=completed, `2`=intended [statement only], `3`=stopped, `4`=on-hold, `5`=unknown, `6`=not-taken [statement only]; `7`, or `2`/`6` with `is_request == 1`, returns `MALFORMED`); if `is_med_resource == 1`, `has_form` (`1`b; if `1`, `form` CC); if `is_request == 1`, `authored_on` (`OptDate`) else `effective` (`TimingChoice`); `dosage` (`Dosage`); `has_note` (`1`b; if `1`, non-empty `<= 1,024` B from `str_pool`, supported on both Statement and Request). |
| `3` | `immunizations` | No | 64 | `vaccine_code` (for `i > 0`, `1`b `back_ref` + `bits_for_count(i)` index if canonically equal to an earlier item's `vaccine_code`, else CC), `occurrence_date_time` (`CompactDate`), `status` (`1`b: `0`=completed, `1`=not-done), `has_lot` (`1`b; if `1`, non-empty `<= 64` B from `str_pool`), `has_note` (`1`b; if `1`, `<= 1,024` B from `str_pool`). |
| `4` | `procedures` | No | 64 | `code` (CC), `performed_date_time` (`OptDate`; `0` emits `_performedDateTime` with `data-absent-reason: unknown`), `status` (`3`b: `0`=completed, `1`=preparation, `2`=in-progress, `3`=not-done, `4`=on-hold, `5`=stopped, `6`=unknown; `7`=`MALFORMED`), `has_note` (`1`b; if `1`, `<= 1,024` B from `str_pool`). |
| `5` | `results` | No | 128 | `ResultObs` (with `status`, `1`b `category`, `referenceRange`, `component[]`, `same_date_as_prev`, `same_unit_as_prev`, and `has_note`). |
| `6` | `vitalSigns` | No | 64 | `ResultObs` (fixed `status`, no `category`/`referenceRange`, with `component[]`, `same_date_as_prev`, and `has_note`). |
| `7` | `devices` | No | 32 | `device.type` (CC), `status` (`3`b: `0`=active, `1`=completed, `2`=intended, `3`=stopped, `4`=on-hold; `5..=7`=`MALFORMED`), `timing` (`TimingChoice`), `has_note` (`1`b; if `1`, `<= 1,024` B from `str_pool`). |
| `8` | `socialHistory` | No | 32 | `ResultObs` (fixed `status`, no `category`/`referenceRange`/`component[]`, with `same_date_as_prev` and `has_note`). |
| `9` | `pregnancy` | No | 32 | `ResultObs` (fixed `status`, no `category`/`referenceRange`/`component[]`, supports `val_kind == 4` `valueDateTime`, with `same_date_as_prev` and `has_note`). |
| `10` | `advanceDirectives` | No | 16 | `category` (`0` + `4`b fast-path `consentcategorycodes` index `0..=12`, or `1` + CC), `status` (`3`b: `0`=active, `1`=draft, `2`=proposed, `3`=rejected, `4`=inactive; `5..=7`=`MALFORMED`), `date_time` (`OptDate`, with `1`b `same_date_as_prev` for `i > 0`), `has_policy_uri` (`1`b; if `1`, non-empty `<= 512` B `policy[0].uri` from `str_pool`), `has_policy_rule` (`1`b; if `1`, `0` + `4`b fast-path `v3-ActCode` policyRule index `0..=15`, or `1` + CC; at least one of `has_policy_uri` or `has_policy_rule` MUST be `1` per FHIR R4 `ppc-1`), `has_provision` (`1`b; if `1`: `has_provision_type` `1`b [if `1`, `provision_type` `1`b: `0`=permit, `1`=deny], `action_len` `4`b [`0..=8`] × [`0` + `3`b fast-path `consentaction` index `0..=4`, or `1` + CC], `purpose_len` `5`b [`0..=24`] × [`0` + `6`b fast-path `v3-ActReason` index `0..=46`, or `1` + single `Coding`], `code_len` `4`b [`0..=8`] × CC; at least one of `has_provision_type`, `action_len > 0`, `purpose_len > 0`, or `code_len > 0` MUST hold). |
| `11` | `alerts` | No | 32 | `code` (CC), `has_period` (`1`b; if `1`, `Period`). |

Any enum value outside the documented range returns `MALFORMED`.

## 7. Embedded Link Section (`has_shlink == 1`)

When `has_shlink == 1`, the structured bit-stream continues immediately (with no byte alignment gap after the clinical section) using `shc2_codec_kit::shlink::encode_shlink_pooled` / `decode_shlink_pooled`:

1. `is_https` (`1` bit): `1` pulls the URL suffix after `"https://"` from `str_pool` (`1..=504` B) and prepends `"https://"`; `0` pulls the full URL (`1..=512` B) from `str_pool`.
2. `key` (`256` bits = `32` raw bytes): stored directly in the structured bit-stream, **outside the string pool**, so random key bytes never pollute the pool compressor.
3. Presence flags (`3` bits): `has_exp`, `has_flag`, `has_label`.
4. If `has_exp == 1`: canonical ULEB128 `exp` in the bit-stream.
5. If `has_flag == 1`: `2`-bit tag (`0`=`"L"`, `1`=`"P"`, `2`=`"LP"`, `3`=custom non-empty string `<= 16` B pulled from `str_pool`).
6. If `has_label == 1`: non-empty string `<= 128` B pulled from `str_pool`.

## 8. Deterministic `Bundle.identifier`, Padding, and Canonicality

1. `str_pool.finish()` MUST confirm zero unconsumed bytes in the decoded string pool.
2. `BitReader::finish()` MUST confirm that any remaining `0..7` bits in the final byte are `0` and that zero unread bytes remain in the input slice.
3. `ips_full_core::decode` re-encodes the decoded `Model` and MUST reject with `MALFORMED` if the re-encoded byte sequence differs from the input bytes.
4. **`Bundle.identifier` deterministic UUID v5 folding (`has_identifier == 0`):** On decode of clinical cards where `has_identifier == 0`, `ips_full_core::sha256::sha256` hashes the raw canonical wire payload bytes and formats the first 16 digest bytes as an RFC 4122 version-5 UUID (`b[6] = (b[6] & 0x0f) | 0x50`, `b[8] = (b[8] & 0x3f) | 0x80`), emitted as `{"system":"urn:ietf:rfc:3986","value":"urn:uuid:<uuid>"}`. On encode, when `Bundle.identifier` is omitted OR equals that exact deterministic UUID v5 of the `has_identifier == 0` wire payload, `shc_encode` folds it to `has_identifier == 0`, guaranteeing `shc_encode(shc_decode(wire)) === wire` bit-for-bit. When a distinct `Bundle.identifier` is supplied, `has_identifier == 1` preserves it verbatim.

## 9. Test Vectors

Checked wire-format test vectors live in [`vectors/`](vectors/) and are verified against `ips-full.wasm` by `bun run docs:check`:

- [`vectors/shlink-only.json`](vectors/shlink-only.json) — link-only card (`header = 0x14`) using `encode_shlink_pooled`.
- [`vectors/minimal-clinical-ips.json`](vectors/minimal-clinical-ips.json) — clinical IPS document Bundle (`header = 0x18`) exercising SNOMED CT + ICD-10-CM dual coding, RxNorm, LOINC, UCUM hydration, and deterministic `Bundle.identifier`.
- [`vectors/summary-with-link-and-errors.json`](vectors/summary-with-link-and-errors.json) — summary with link (`header = 0x1C`) plus negative wire-validation cases (`MALFORMED` and `UNSUPPORTED`).
