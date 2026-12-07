# `genetic-pedigree` Wire Format

> Standing: Normative · Wire format

This document specifies the canonical binary payload encoded by `shc_encode` and decoded by `shc_decode` for `genetic-pedigree` (source: `rust/core/src/wire.rs`, `model.rs`, `tables.rs`).

## 1. Top-Level Layout & Bounds

Every valid `genetic-pedigree` codec input is a non-empty byte sequence of length `1..=4096` bytes (`0` bytes returns `MALFORMED`; `> 4096` bytes returns `LIMIT`):

```text
[header: 1 byte][strpool section][structured bit-stream]
```

The structured bit-stream is packed MSB-first (`shc2_codec_kit::BitWriter` / `BitReader`) and zero-padded to the final byte boundary. Calendar dates (`pedigree-recorded-date`) are unsigned 16-bit day offsets since `1900-01-01` (`0..=65535`, covering `1900-01-01..=2079-06-06`).

## 2. Header Byte (Byte 0)

| Bits | Mask | Field | Meaning |
|---|---|---|---|
| `7..5` | `0xE0` | `version` | Must be `0`; any non-zero value (`1..=7`) returns `UNSUPPORTED`. |
| `4` | `0x10` | `has_shlink` | `1` if an embedded SMART Health Link is present. |
| `3` | `0x08` | `has_counselor` | `1` if a genetic counselor `Practitioner` is present. |
| `2` | `0x04` | `has_clinic` | `1` if a genetics clinic `Organization` is present. |
| `1` | `0x02` | `has_indication` | `1` if `pedigree-indication` is present. |
| `0` | `0x01` | `has_ancestry` | `1` if `pedigree-ancestry-notes` is present. |

## 3. String Pool Section (`shc2-codec-kit::strpool`)

Immediately after Byte 0 sits a byte-aligned `shc2-codec-kit::strpool` section using profile `PoolProfile::Deflate8k` (`MAX_STR_POOL_BYTES = 8192` bytes):

- `0x00`: empty pool (`0` strings).
- Non-empty lead byte `(mode << 6) | low6`:
  - `mode = 0`: raw `\0`-terminated UTF-8 strings.
  - `mode = 1`: static order-0 canonical Huffman (257 symbols, MSB-first).
  - `mode = 2`: RFC 1951 raw DEFLATE with the shared 8 KiB clinical preset dictionary.
  - `mode = 3`: reserved — strictly returns `UNSUPPORTED`.
  - `low6 == 0` with `mode != 0` returns `MALFORMED`; `low6 == 63` is followed by canonical ULEB128 `extra` (`len = 63 + extra`).

Every string MUST be non-empty valid UTF-8 with no ASCII control bytes (`< 0x20` or `0x7F`). Strings are pushed and pulled sequentially in exact deterministic traversal order:

1. **Header metadata strings** (each present only when its header bit is `1`):
   - `Practitioner.name[0].text` (`1..=128` B)
   - `Organization.name` (`1..=128` B)
   - `Group.extension[pedigree-indication]` (`1..=240` B)
   - `Group.extension[pedigree-ancestry-notes]` (`1..=240` B)
2. **Per-member strings** (in member index order `0..N-1`):
   - `relationship` custom `CodeableConcept` strings when `relation == 31`.
   - `pedigree-member-id` when `has_id == 1` (`1..=16` B; unique across all members).
   - `pedigree-display-label` when `label_mode == 2` (`1..=64` B; rejected as non-canonical if equal to `RELATIONS[relation].default_label`).
   - `family` name when `has_family == 1` (`1..=64` B).
   - `given[0..given_len]` when `given_len > 0` (`1..=4` strings, each `1..=48` B).
   - For each condition `0..cond_len`:
     - `code` custom `CodeableConcept` strings when `condition == 31`.
     - `code.text` label when `has_custom_label == 1` (`1..=96` B).
   - For each variant `0..var_len`:
     - `status` custom `CodeableConcept` strings when `status == 15`.
     - `gene` when `gene_code == 31` (`1..=24` B; MUST NOT match any of the 31 built-in gene symbols), followed by custom `hgnc` (`1..=24` B; MUST NOT match any of the 31 built-in HGNC IDs) when `has_custom_hgnc == 1`.
     - `variant` when `has_variant == 1` and either no prior variant string has been seen or `same_as_last == 0` (`1..=64` B; MUST NOT equal `last_variant` when `same_as_last == 0`).

Each custom `CodeableConcept` escape packs `ncodings` (`3` bits, `0..=4`), `has_text` (`1` bit; `ncodings == 0 && !has_text` returns `MALFORMED`), then per coding `3` presence bits `(has_system, has_code, has_display)` (at least one `1`) with present strings in `strpool` (`system` `1..=128` B, `code` `1..=64` B, `display` `1..=128` B), followed by `text` (`1..=240` B) in `strpool` when `has_text == 1`.

3. **Embedded SMART Health Link text** (when `has_shlink == 1`, via `shc2_codec_kit::shlink::encode_shlink_pooled`):
   - `url` body (suffix after `"https://"` when `is_https == 1`, else full URL).
   - Custom `flag` (when `has_flag == 1` and `flag_kind == 3`).
   - `label` (when `has_label == 1`).

The 32-byte raw `shlink.key` is **never** placed in the string pool. After decoding structured fields, `str_pool.finish()` rejects any unconsumed bytes as `MALFORMED`.

## 4. Structured Bit-Stream

Immediately following the string pool section (MSB-first bit stream):

1. **Optional pedigree recorded date:**
   - `has_recorded_date` (`1` bit): `0` = omitted (zero synthetic date placeholders), `1` = present.
   - `recorded_days` (`16` bits, present ONLY when `has_recorded_date == 1`): days since `1900-01-01`.
2. **`member_count_minus_1` (`6` bits):** `0..=47` representing `N = 1..=48` members (`48..=63` returns `MALFORMED`).
3. **Member records (`i = 0..N-1`):**
   - `sex` (`2` bits): `0` = `female`, `1` = `male`, `2` = `other`, `3` = `unknown`.
   - `vital_status` (`2` bits): `0` = `living`, `1` = `deceased`, `2` = `unknown` (`3` returns `MALFORMED`).
   - `relation` (`5` bits): `0..=22` built-ins, `23..=30` reserved (`MALFORMED`), `31` (`2^5 - 1`) = `CodeableConcept` escape payload immediately following (`i == 0` MUST be `0` (`self`); `i > 0` MUST NOT be `0`).
   - **Presence/count header (`13` bits):**
     - `has_id` (`1` bit)
     - `label_mode` (`2` bits): `0` = omitted, `1` = default label for built-in `relation` (no string-pool entry; `MALFORMED` when `relation == 31`), `2` = custom label from string pool, `3` = `MALFORMED`
     - `has_family` (`1` bit)
     - `given_len` (`3` bits): `0..=4` (`5..=7` returns `MALFORMED`)
     - `has_birth_year` (`1` bit)
     - `has_age_years` (`1` bit)
     - `has_deceased_year` (`1` bit; MUST be `0` unless `vital_status == deceased`)
     - `has_mother` (`1` bit)
     - `has_father` (`1` bit)
     - `has_extra_graph` (`1` bit)
   - **Optional scalar & graph fields (present only when their bit is `1`):**
     - `birth_year_off` (`8` bits): `birthYear - 1850` (`0..=250`; `251..=255` returns `MALFORMED`).
     - `age_years` (`7` bits): `1..=120` (`0` and `121..=127` return `MALFORMED`, enforcing FHIR R4 `age-1`).
     - `deceased_year_off` (`8` bits): `deceasedYear - 1850` (`0..=250`; `251..=255` returns `MALFORMED`; when `has_birth_year == 1`, MUST satisfy `birthYear <= deceasedYear <= birthYear + 130`).
     - `mother_index` (`6` bits): `< N`, `!= i`.
     - `father_index` (`6` bits): `< N`, `!= i`, and `!= mother_index` when both are present.
     - Extra graph/status block (only when `has_extra_graph == 1`; at least one of `adopted`, `twin_group > 0`, `has_consang`, or `fmh_status != 0` MUST be set):
       - `adopted` (`1` bit)
       - `twin_group` (`3` bits): `0` = none, `1..=7` = twin group ID
       - `monozygotic` (`1` bit, present ONLY when `twin_group > 0`)
       - `has_consang` (`1` bit)
       - `consang_partner_index` (`6` bits, present ONLY when `has_consang == 1`; `< N`, `!= i`)
       - `fmh_status` (`2` bits): `0` = `completed` (default), `1` = `partial`, `2` = `health-unknown`, `3` = reserved (`MALFORMED`); non-zero MUST only appear on `i > 0`
   - **Conditions (`0..=8`):**
     - `has_conditions` (`1` bit).
     - When `1`: `cond_count_minus_1` (`3` bits, `0..=7` -> `1..=8`), followed by each condition:
       - `condition` (`5` bits, `0..=27` built-ins, `28..=30` reserved/`MALFORMED`, `31` = `CodeableConcept` escape payload immediately following).
       - `has_custom_label` (`1` bit; MUST be `1` when `condition == 27` (text-only), MUST be `0` when `condition == 31`).
       - `has_onset_age` (`1` bit).
       - `contributed_to_death` (`1` bit; MUST be `0` unless `vital_status == deceased`).
       - `clinical_status` (`3` bits, present ONLY for proband `i == 0`): `0` = `active`, `1` = `recurrence`, `2` = `relapse`, `3` = `inactive`, `4` = `remission`, `5` = `resolved` (`6..=7` reserved/`MALFORMED`). Non-proband `FamilyMemberHistory.condition` entries omit these bits.
       - `onset_age` (`7` bits, present ONLY when `has_onset_age == 1`; `1..=120` and `<= age_years` when `has_age_years == 1`).
   - **Genetic Variants (`0..=4`):**
     - `has_variants` (`1` bit).
     - When `1`: `var_count_minus_1` (`2` bits, `0..=3` -> `1..=4`), followed by each variant:
       - `gene_code` (`5` bits, `0..=30` built-in HGNC gene, `31` = custom gene escape).
       - `status` (`4` bits, `0..=7` built-ins: `pathogenic`, `likely-pathogenic`, `vus`, `obligate-carrier`, `negative-tested`, `benign`, `likely-benign`, `carrier`; `8..=14` reserved/`MALFORMED`; `15` (`2^4 - 1`) = `CodeableConcept` escape payload immediately following).
       - `has_variant` (`1` bit).
       - `has_custom_hgnc` (`1` bit, present ONLY when `gene_code == 31`): `1` if a custom non-built-in HGNC identifier (e.g., `HGNC:882`) follows `custom_gene` in the string pool, `0` for symbol-only text escape.
       - When `has_variant == 1` and a prior variant string has already been seen in this pedigree: `same_as_last` (`1` bit; `1` reuses the immediately preceding variant string with zero pool bytes; `0` pulls a new distinct variant string from the pool and updates `last_variant`).
4. **Optional Embedded SMART Health Link (`has_shlink == 1`):**
   Packed via `shc2_codec_kit::shlink::encode_shlink_pooled` (`is_https: 1 bit`, raw 32-byte `key`, `has_exp: 1 bit`, `has_flag: 1 bit`, `has_label: 1 bit`, optional ULEB128 `exp`, optional 2-bit `flag_kind`).
5. **End of bit-stream:** remaining bits in the final byte MUST be `0`, and zero trailing bytes may remain (`MALFORMED` otherwise).

## 5. Graph Validation & Canonicality

Both `shc_encode` and `shc_decode` run an iterative 3-color depth-first search over all `(mother_index, father_index)` edges and reject any cycle (including self-loops and multi-node cycles) as `MALFORMED`.

After decoding and validating the `Pedigree`, `decode_wire` re-encodes it with `encode_wire` and requires exact byte-for-byte equality with the input. Any non-optimal string-pool compression mode, un-elided default display label, repeated variant string not using `same_as_last`, built-in gene/relationship/condition/status placed in an escape slot, unpacked `"https://"` URL, or non-zero padding bits returns `MALFORMED`.

## 6. Test Vectors

Checked test vectors live in [`vectors/`](./vectors/):

- [`vectors/minimal-nuclear-trio.json`](./vectors/minimal-nuclear-trio.json)
- [`vectors/hboc-shlink-and-rejections.json`](./vectors/hboc-shlink-and-rejections.json)
