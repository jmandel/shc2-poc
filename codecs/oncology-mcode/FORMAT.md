# `oncology-mcode` Wire Format

> Standing: Normative · Wire format

This document specifies the canonical binary payload encoded by `shc_encode` and decoded by `shc_decode` for `oncology-mcode` (source: `rust/core/src/wire.rs`, `model.rs`, `tables.rs`).

## 1. Top-Level Layout & Bounds

Every valid `oncology-mcode` codec input is a non-empty byte sequence of length `1..=4096` bytes (`0` bytes returns `MALFORMED`; `> 4096` bytes returns `LIMIT`):

```text
[version: 1 byte = 0x01][strpool section (Deflate8k)][structured MSB-first bit-stream]
```

- **Byte 0 (`version`):** Must be `0x01`. Any other byte (`0x00` or `0x02..=0xFF`) returns `UNSUPPORTED`.
- **Bit order:** All structured fields in the bit-stream are written and read **MSB-first** via `shc2_codec_kit::{BitWriter, BitReader}`. Trailing padding bits in the final byte of the bit-stream MUST be `0` (`MALFORMED` otherwise).
- **Compact dates (`OncDate`):** Calendar dates in `1900..=2155` use a prefix-free bit code:
  - `0` + `year_off` (8 bits, `year - 1900`) + `month - 1` (4 bits, `0..=11`) + `day - 1` (5 bits, `0..=days_in_month-1`): `YYYY-MM-DD` (18 bits).
  - `10` + `year_off` (8 bits) + `month - 1` (4 bits, `0..=11`): `YYYY-MM` (14 bits).
  - `11` + `year_off` (8 bits): `YYYY` (10 bits).
  Invalid months (`> 11`) or invalid Gregorian calendar days return `MALFORMED`.

## 2. String Pool Section (`shc2-codec-kit::strpool`)

Immediately after Byte 0 is a byte-aligned `shc2-codec-kit::strpool` section using profile `PoolProfile::Deflate8k` (`MAX_STR_POOL_BYTES = 4096` uncompressed bytes):

- `0x00`: Empty pool (`0` strings; never produced by valid `oncology-mcode` records because `Patient.identifier`, `family`, and `given[0]` are required).
- Non-empty lead byte `(mode << 6) | low6`:
  - `mode = 0`: Raw `\0`-terminated UTF-8.
  - `mode = 1`: Static Order-0 Canonical Huffman (257 symbols, MSB-first).
  - `mode = 2`: RFC 1951 Raw DEFLATE with the 8 KiB clinical preset dictionary.
  - `mode = 3`: Reserved (`UNSUPPORTED`).
  - `low6 < 63`: encoded pool byte length is `low6` (`low6 == 0` with `mode != 0` returns `MALFORMED`).
  - `low6 == 63`: followed by canonical ULEB128 `extra`; encoded byte length is `63 + extra`.

Every string in the pool MUST be non-empty valid UTF-8 containing no ASCII control characters (`< 0x20` or `0x7F`). Strings are pushed and pulled in exact traversal order:

1. `Patient`: `identifier[0].system` (`1..=128` B URI), `identifier[0].value` (`1..=64` B), `family` (`1..=128` B), `given[0..given_len]` (`1..=6` strings, `1..=64` B each)
2. Optional `Practitioner`: `name` (`1..=128` B), optional `phone` (`1..=40` B)
3. Optional `Organization`: `name` (`1..=160` B), optional `phone` (`1..=40` B)
4. `PrimaryCancerCondition`:
   - `site` `CodeableConcept` strings when `site == 31`
   - Optional `icd10` (`1..=16` B), `snomed` (`1..=20` ASCII digits), `histology` (`1..=160` B)
   - Optional `bodySite` `CodeableConcept` strings when `has_body_site == 1`
   - Optional `histologyMorphologyBehavior` `CodeableConcept` strings when `has_histology_morph == 1`
5. Optional Staging (TNM or non-TNM `mcode-cancer-stage`):
   - Non-TNM (`staging_kind == 2`): `stageCode` `CodeableConcept`, `stageGroup` `CodeableConcept`, optional `method` `CodeableConcept`
   - TNM (`staging_kind == 0 | 1`): `stageGroup` `CodeableConcept` strings when `stageGroup == 15`, optional custom `method` `CodeableConcept` strings when `has_custom_method == 1`, optional T, N, and M category `CodeableConcept` strings (`has_t`, `has_n`, `has_m`)
6. Custom `metastaticSites[]` entries where `code == 9` (`1..=64` B each; MUST NOT match a built-in slug)
7. Optional `CancerDiseaseStatus`: `status` `CodeableConcept` when `status == 7`, and `0..=4` `evidenceType` `CodeableConcept` strings
8. Per biomarker/variant: custom `code` `CodeableConcept` when `marker_code == 20`, variant status text (if `is_variant && has_status_text`), tumor-marker `valueQuantity` strings (`unit`, custom `system`, `code` if `!is_variant && status == 14`) or `status` `CodeableConcept` (if `!is_variant && status == 15`), optional tumor-marker `interpretation` `CodeableConcept` (if `!is_variant && has_interpretation == 1`), and optional `note` (`1..=256` B)
9. Per systemic regimen: medication `CodeableConcept` (if `has_med_cc == 1`) or `name` (`1..=160` B), `intent` `CodeableConcept` (when `intent == 7`), `statusReason` `CodeableConcept` (when `has_status_reason == 1 && statusReason == 7`), and optional `cardiotoxicNote` (`1..=160` B)
10. Per radiation course: `targetSite` (`1..=128` B), and when `modality == 7`: `modality` `CodeableConcept` + optional `technique` `CodeableConcept`
11. Per surgery: procedure `CodeableConcept` (if `has_proc_cc == 1`) or `procedure` (`1..=160` B), and `margins` `CodeableConcept` (when `margins == 7`)
12. Optional `shlink`: `url` suffix (or full URL when non-HTTPS, `1..=512` B), custom `flag` when `flag_kind == 3` (`1..=16` B), and optional `label` (`1..=128` B).

`shlink.key` (32 raw bytes) is **never** placed in the string pool. After decoding structured fields, `str_pool.finish()` rejects any unconsumed bytes as `MALFORMED`.

### 2.1 `CodeableConcept` Escape Encoding

Whenever a coded field carries its `CodeableConcept` escape sentinel (or an inline `CodeableConcept` is present), its structured bits and pooled strings are written/read in lockstep:

- `has_text` (1 bit)
- `coding_len` (3 bits, `0..=4`; `5..=7` -> `MALFORMED`; `has_text == 0 && coding_len == 0` -> `MALFORMED`)
- For each coding (`0..coding_len`):
  - `system_kind` (3 bits): `0`=custom URI string in pool (`1..=128` B, no ASCII spaces, MUST NOT match a built-in URI), `1`=`http://snomed.info/sct`, `2`=`http://loinc.org`, `3`=`http://hl7.org/fhir/sid/icd-10-cm`, `4`=`http://hl7.org/fhir/sid/icd-o-3`, `5`=`http://ncicb.nci.nih.gov/xml/owl/EVS/Thesaurus.owl`, `6`=`http://www.nlm.nih.gov/research/umls/rxnorm`, `7`=`http://www.genenames.org`.
  - `has_display` (1 bit)
  - Pool strings in order: custom `system` (if `system_kind == 0`), `code` (`1..=64` B), `display` (`1..=160` B, if `has_display == 1`).
- Pool string `text` (`1..=160` B, if `has_text == 1`).

## 3. Structured Bit-Stream Layout

Fields are packed consecutively in MSB-first order:

### 3.1 Top-Level Presence Flags (8 bits)

| Bit | Field | Meaning |
|---:|---|---|
| 0 | `has_practitioner` | `1` if `Practitioner` is present |
| 1 | `has_organization` | `1` if `Organization` is present |
| 2 | `has_staging` | `1` if TNM Stage Group Observation is present |
| 3 | `has_metastatic` | `1` if `1..=8` Secondary Cancer Conditions are present |
| 4 | `has_ecog` | `1` if ECOG Performance Status Observation is present |
| 5 | `has_karnofsky` | `1` if Karnofsky Performance Status Observation is present |
| 6 | `has_shlink` | `1` if an embedded SMART Health Link follows |
| 7 | `reserved` | Must be `0` (`MALFORMED` if `1`) |

### 3.2 Patient, Practitioner & Organization

1. `Patient`: `given_len - 1` (3 bits, `0..=5` representing `1..=6`; `6..=7` -> `MALFORMED`), `birthDate` (`OncDate`), `gender` (2 bits: `0`=`male`, `1`=`female`, `2`=`other`, `3`=`unknown`).
2. If `has_practitioner`: `has_phone` (1 bit).
3. If `has_organization`: `has_phone` (1 bit).

### 3.3 Primary Cancer, Staging, Metastatic Sites & Disease Status

1. `site` (5 bits, `0..=23` built-in, `31`=`CodeableConcept` escape; `24..=30` -> `MALFORMED`).
2. `clinicalStatus` (3 bits, `0..=5`; `6..=7` -> `MALFORMED`): `0`=`active`, `1`=`recurrence`, `2`=`relapse`, `3`=`inactive`, `4`=`remission`, `5`=`resolved`.
3. `laterality` (3 bits: `0`=none, `1`=`left`, `2`=`right`, `3`=`bilateral`, `4`=`midline`; `5..=7` -> `MALFORMED`).
4. 5 presence bits: `has_icd10`, `has_snomed`, `has_histology`, `has_body_site`, `has_histology_morph` (inline `CodeableConcept` blocks for `bodySite` and `histologyMorphologyBehavior` when set).
5. `diagnosisDate` (`OncDate`).
6. If `has_staging`:
   - `stagingKind` (2 bits: `0`=`clinical` TNM, `1`=`pathologic` TNM, `2`=`non-TNM` `mcode-cancer-stage`; `3` -> `MALFORMED`).
   - If `stagingKind == 2` (non-TNM): `stageCode` `CodeableConcept`, `stageGroup` `CodeableConcept`, `has_custom_method` (1 bit), `has_staging_date` (1 bit), optional `method` `CodeableConcept`, optional `stagingDate` (`OncDate`).
   - If `stagingKind == 0 | 1` (TNM): `stageGroup` (4 bits: `0..=14` built-in AJCC SNOMED stage group, `15`=`CodeableConcept` escape), 5 presence bits (`has_custom_method`, `has_t`, `has_n`, `has_m`, `has_staging_date`), inline `CodeableConcept` blocks for `method`/`t`/`n`/`m`, then optional `stagingDate` (`OncDate`).
7. If `has_metastatic`:
   - `metastatic_len - 1` (3 bits, `0..=7` representing `1..=8`).
   - Per site: 4-bit `code` (`0..=8` built-in, `9`=custom string in pool; `10..=15` -> `MALFORMED`) and 3-bit `clinicalStatus` (`0..=5`; `6..=7` -> `MALFORMED`). Duplicates return `MALFORMED`.
8. `has_disease_status` (1 bit). If `1`:
   - `status` (3 bits: `0..=3` built-in `mcode-condition-status-trend-vs` SNOMED CT codes `268910001`/`359746009`/`271299001`/`709137006`, `7`=`CodeableConcept` escape; `4..=6` -> `MALFORMED`).
   - `has_date` (1 bit), `evidence_types_len` (3 bits, `0..=4`; `5..=7` -> `MALFORMED`).
   - Optional `date` (`OncDate`), followed by `evidence_types_len` inline `CodeableConcept` blocks.

### 3.4 Performance Status

- If `has_ecog`: `ecog` (3 bits, `0..=4`; `5..=7` -> `MALFORMED`), `has_ecog_date` (1 bit), optional `ecogDate` (`OncDate`).
- If `has_karnofsky`: `(karnofsky / 10) - 1` (4 bits, `0..=9` representing `10..=100`; `10..=15` -> `MALFORMED`), `has_karnofsky_date` (1 bit), optional `karnofskyDate` (`OncDate`).

### 3.5 Biomarkers & Genomic Variants (`0..=24`)

- `biomarkers_len` (5 bits, `0..=24`; `25..=31` -> `MALFORMED`).
- Per item:
  - `is_variant` (1 bit: `1`=`mcode-genomic-variant`, `0`=`mcode-tumor-marker-test`).
  - `marker_code` (5 bits: `0..=19` built-in table; `20`=custom `CodeableConcept`; `21..=31` -> `MALFORMED`).
  - 2 flags: `has_note`, `has_test_date`.
  - If `marker_code == 20`: custom `CodeableConcept`.
  - If `is_variant`: `variant_status` (2 bits: `0`=`LA9633-4` Present, `1`=`LA9634-2` Absent, `2`=`LA11884-6` Indeterminate, `3`=`LA18198-4` No call), `has_status_text` (1 bit).
  - If `!is_variant`: `tumor_marker_status` (4 bits: `0..=8` built-in, `14`=`valueQuantity` exact decimal `OncQuantity`, `15`=`CodeableConcept` escape; `9..=13` -> `MALFORMED`), followed by `has_interpretation` (1 bit) and optional inline `interpretation` `CodeableConcept`.
  - If `has_test_date`: `testDate` (`OncDate`).

### 3.6 Systemic Therapy Regimens (`0..=12`)

- `regimens_len` (4 bits, `0..=12`; `13..=15` -> `MALFORMED`).
- Per regimen:
  - `has_med_cc` (1 bit; if `1`, inline `CodeableConcept`, else medication text in pool).
  - `intent` (3 bits: `0..=4` built-in, `7`=`CodeableConcept` escape; `5..=6` -> `MALFORMED`).
  - `status` (3 bits: `0`=`active`, `1`=`completed`, `2`=`intended`, `3`=`stopped`, `4`=`on-hold`, `5`=`unknown`, `6`=`not-taken`; `7` -> `MALFORMED`, `entered-in-error` excluded).
  - 6 flags: `has_status_reason`, `has_end_date`, `has_cycles_completed`, `has_cycles_planned`, `has_cardiotoxic_note`, `immunotherapy_alert`.
  - If `has_status_reason`: `statusReason` (3 bits: `0..=4` built-in, `7`=`CodeableConcept` escape; `5..=6` -> `MALFORMED`).
  - `startDate` (`OncDate`); if `has_end_date`: `endDate` (`OncDate`).
  - If `has_cycles_completed`: `cyclesCompleted` (7 bits, `0..=99`; `100..=127` -> `MALFORMED`).
  - If `has_cycles_planned`: `cyclesPlanned` (7 bits, `0..=99`; `100..=127` -> `MALFORMED`).

### 3.7 Radiation Courses (`0..=6`) & Cancer Surgeries (`0..=6`)

- **Radiation:** `radiation_len` (3 bits, `0..=6`; `7` -> `MALFORMED`). Per course:
  - `modality` (3 bits: `0..=4` built-in modality+technique pairs, `7`=`CodeableConcept` escape + `has_technique_cc` bit + optional `technique` `CodeableConcept`; `5..=6` -> `MALFORMED`).
  - `has_end_date` (1 bit).
  - `totalDoseCgy - 1` (16 bits, `0..=49999` representing `1..=50000` cGy; `50000..=65535` -> `MALFORMED`).
  - `fractions - 1` (7 bits, `0..=99` representing `1..=100`; `100..=127` -> `MALFORMED`).
  - `startDate` (`OncDate`); if `has_end_date`: `endDate` (`OncDate`).
- **Surgeries:** `surgeries_len` (3 bits, `0..=6`; `7` -> `MALFORMED`). Per surgery:
  - `has_proc_cc` (1 bit; if `1`, inline `CodeableConcept`, else procedure text in pool).
  - `margins` (3 bits: `0`=none, `1`=`r0-clear`, `2`=`r1-microscopic`, `3`=`r2-macroscopic`, `4`=`unknown`, `7`=`CodeableConcept` escape; `5..=6` -> `MALFORMED`).
  - `date` (`OncDate`).

### 3.8 Optional Embedded SMART Health Link (`has_shlink == 1`)

Encoded via `shc2_codec_kit::encode_shlink_pooled`:

- `is_https` (1 bit): `1` elides leading `"https://"` from the pooled URL string.
- `key` (256 bits / 32 raw bytes directly in the bit-stream, never pooled).
- `has_exp` (1 bit), `has_flag` (1 bit), `has_label` (1 bit).
- If `has_exp`: `exp` (canonical ULEB128).
- If `has_flag`: 2-bit `flag_kind` (`0`=`"L"`, `1`=`"P"`, `2`=`"LP"`, `3`=custom string from pool).

## 4. Canonicality

After decoding `OncologySummary`, `decode_wire` verifies zero trailing bit-stream bytes, zero non-zero padding bits, zero unconsumed string pool bytes, and re-encodes the decoded record with `encode_wire`, rejecting any payload that does not match the input byte-for-byte as `MALFORMED`.

## 5. Test Vectors

Checked test vectors exercising the flagship summary-with-link NSCLC card, the minimal early prostate card, and malformed/unsupported wire rejections live in [`vectors/`](./vectors/):

- [`vectors/nsclc-egfr-with-shlink.json`](./vectors/nsclc-egfr-with-shlink.json)
- [`vectors/prostate-and-negative.json`](./vectors/prostate-and-negative.json)
