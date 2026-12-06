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

- `0x00`: Empty pool (`0` strings; never produced by valid `oncology-mcode` records because `patient.family` and `patient.given[0]` are required).
- Non-empty lead byte `(mode << 6) | low6`:
  - `mode = 0`: Raw `\0`-terminated UTF-8.
  - `mode = 1`: Static Order-0 Canonical Huffman (257 symbols, MSB-first).
  - `mode = 2`: RFC 1951 Raw DEFLATE with the 8 KiB clinical preset dictionary.
  - `mode = 3`: Reserved (`UNSUPPORTED`).
  - `low6 < 63`: encoded pool byte length is `low6` (`low6 == 0` with `mode != 0` returns `MALFORMED`).
  - `low6 == 63`: followed by canonical ULEB128 `extra`; encoded byte length is `63 + extra`.

Every string in the pool MUST be non-empty valid UTF-8 containing no ASCII control characters (`< 0x20` or `0x7F`). Strings are pushed and pulled in exact traversal order:

1. `patient.family` (`1..=128` B)
2. `patient.given[0..given_len]` (`1..=6` strings, `1..=64` B each)
3. Optional `oncologist.name` (`1..=128` B), `centerName` (`1..=160` B), `phone` (`1..=40` B)
4. `primaryCancer`:
   - `site` `CodeableConcept` strings when `site == 31`
   - `laterality` `CodeableConcept` strings when `laterality == 7`
   - Optional `icd10Code` (`1..=16` B), `snomedCode` (`1..=20` ASCII digits), `histology` (`1..=160` B)
   - Optional `bodySite` `CodeableConcept` strings when `has_body_site == 1`
5. Optional `staging`:
   - `stageGroup` `CodeableConcept` strings when `stageGroup == 15`
   - Optional `tCategory`, `nCategory`, `mCategory` (`1..=16` B each)
6. Custom `metastaticSites[]` entries where `code == 9` (`1..=64` B each; MUST NOT match a built-in slug)
7. Per biomarker: custom `geneOrMarker` where `marker_code == 20` (`1..=64` B; MUST NOT match a built-in biomarker name), `status` `CodeableConcept` strings where `status == 15`, and optional `variantOrValue` (`1..=80` B)
8. Per systemic regimen: `name` (`1..=160` B), `intent` `CodeableConcept` strings where `intent == 7`, `statusReason` `CodeableConcept` strings where `has_status_reason == 1` and `statusReason == 7`, and optional `cumulativeCardiotoxicNote` (`1..=160` B)
9. Per radiation course: `targetSite` (`1..=128` B) and `modality` `CodeableConcept` strings where `modality == 7`
10. Per surgery: `procedure` (`1..=160` B) and `margins` `CodeableConcept` strings where `margins == 7`
11. Optional `shlink`: `url` suffix (or full URL when non-HTTPS, `1..=512` B), custom `flag` when `flag_kind == 3` (`1..=16` B), and optional `label` (`1..=128` B).

`shlink.key` (32 raw bytes) is **never** placed in the string pool. After decoding structured fields, `str_pool.finish()` rejects any unconsumed bytes as `MALFORMED`.

### 2.1 `CodeableConcept` Escape Encoding

Whenever a coded field carries its `CodeableConcept` escape sentinel (or `primaryCancer.bodySite` is present), its structured bits and pooled strings are written/read in lockstep:

- `has_text` (1 bit)
- `coding_len` (3 bits, `0..=4`; `5..=7` -> `MALFORMED`; `has_text == 0 && coding_len == 0` -> `MALFORMED`)
- For each coding (`0..coding_len`):
  - `system_kind` (3 bits): `0`=custom URI string in pool (`1..=128` B, no ASCII spaces, MUST NOT match a built-in URI), `1`=`http://snomed.info/sct`, `2`=`http://loinc.org`, `3`=`http://hl7.org/fhir/sid/icd-10-cm`, `4`=`http://hl7.org/fhir/sid/icd-o-3`, `5`=`http://ncicb.nci.nih.gov/xml/owl/EVS/Thesaurus.owl`, `6`=`http://www.nlm.nih.gov/research/umls/rxnorm`, `7`=`http://www.ama-assn.org/go/cpt`.
  - `has_display` (1 bit)
  - Pool strings in order: custom `system` (if `system_kind == 0`), `code` (`1..=64` B), `display` (`1..=160` B, if `has_display == 1`).
- Pool string `text` (`1..=160` B, if `has_text == 1`).

## 3. Structured Bit-Stream Layout

Fields are packed consecutively in MSB-first order:

### 3.1 Top-Level Presence Flags (8 bits)

| Bit | Field | Meaning |
|---:|---|---|
| 0 | `has_gender` | `1` if `patient.gender` is present |
| 1 | `has_oncologist` | `1` if `oncologist` block is present |
| 2 | `has_staging` | `1` if `primaryCancer.staging` is present |
| 3 | `has_metastatic` | `1` if `primaryCancer.metastaticSites` has `1..=8` entries |
| 4 | `has_ecog` | `1` if `ecog` is present |
| 5 | `has_karnofsky` | `1` if `karnofsky` is present |
| 6 | `has_ecog_date` | `1` if `ecogDate` is present (MUST be `0` when both `has_ecog` and `has_karnofsky` are `0`) |
| 7 | `has_shlink` | `1` if an embedded SMART Health Link follows |

### 3.2 Patient & Oncologist

1. `given_len - 1` (3 bits, `0..=5` representing `1..=6`; `6..=7` -> `MALFORMED`).
2. `patient.birthDate` (`OncDate`).
3. If `has_gender`: `gender` (2 bits: `0`=`male`, `1`=`female`, `2`=`other`, `3`=`unknown`).
4. If `has_oncologist`: 3 presence bits (`has_name`, `has_center`, `has_phone`; `000` -> `MALFORMED`).

### 3.3 Primary Cancer, Staging & Metastatic Sites

1. `site` (5 bits, `0..=23` built-in, `31`=`CodeableConcept` escape; `24..=30` -> `MALFORMED`): `0`=`breast`, `1`=`lung-nsclc`, `2`=`lung-sclc`, `3`=`colorectal`, `4`=`prostate`, `5`=`melanoma`, `6`=`pancreatic`, `7`=`ovarian`, `8`=`endometrial`, `9`=`bladder`, `10`=`renal`, `11`=`thyroid`, `12`=`lymphoma-dlbcl`, `13`=`lymphoma-hodgkin`, `14`=`leukemia-aml`, `15`=`leukemia-cll`, `16`=`myeloma`, `17`=`glioblastoma`, `18`=`head-neck`, `19`=`gastric`, `20`=`esophageal`, `21`=`hepatocellular`, `22`=`sarcoma`, `23`=`other`, `31`=`CodeableConcept` (followed inline by `CodeableConcept` escape).
2. `clinicalStatus` (3 bits, `0..=5`; `6..=7` -> `MALFORMED`): `0`=`active`, `1`=`recurrence`, `2`=`relapse`, `3`=`inactive`, `4`=`remission`, `5`=`resolved`.
3. `laterality` (3 bits: `0`=none, `1`=`left`, `2`=`right`, `3`=`bilateral`, `4`=`midline`, `7`=`CodeableConcept` escape; `5..=6` -> `MALFORMED`). If `7`, followed inline by `CodeableConcept` escape.
4. 4 presence bits: `has_icd10`, `has_snomed`, `has_histology`, `has_body_site`. If `has_body_site`, followed by `CodeableConcept` escape for `bodySite`.
5. `diagnosisDate` (`OncDate`).
6. If `has_staging`:
   - `stageGroup` (4 bits: `0..=14` for `0`, `I`, `IA`, `IB`, `II`, `IIA`, `IIB`, `III`, `IIIA`, `IIIB`, `IIIC`, `IV`, `IVA`, `IVB`, `unknown`; `15`=`CodeableConcept` escape, followed inline by `CodeableConcept` escape).
   - `stagingKind` (1 bit: `0`=`clinical`, `1`=`pathologic`).
   - 4 presence bits: `has_t`, `has_n`, `has_m`, `has_staging_date`.
   - If `has_staging_date`: `stagingDate` (`OncDate`).
7. If `has_metastatic`:
   - `metastatic_len - 1` (3 bits, `0..=7` representing `1..=8`).
   - Per site: 4-bit `code` (`0`=`bone`, `1`=`liver`, `2`=`brain`, `3`=`lung`, `4`=`adrenal`, `5`=`lymph-node`, `6`=`pleura`, `7`=`peritoneum`, `8`=`skin`, `9`=custom string in pool; `10..=15` -> `MALFORMED`). Duplicate sites return `MALFORMED`.

### 3.4 Performance Status

- If `has_ecog`: `ecog` (3 bits, `0..=4`; `5..=7` -> `MALFORMED`).
- If `has_karnofsky`: `(karnofsky / 10) - 1` (4 bits, `0..=9` representing `10..=100`; `10..=15` -> `MALFORMED`).
- If `has_ecog_date`: `ecogDate` (`OncDate`).

### 3.5 Biomarkers (`0..=24`)

- `biomarkers_len` (5 bits, `0..=24`; `25..=31` -> `MALFORMED`).
- Per biomarker:
  - `marker_code` (5 bits: `0..=19` built-in markers in table order `EGFR`, `ALK`, `KRAS`, `BRAF`, `BRCA1`, `BRCA2`, `ERBB2/HER2`, `ER`, `PR`, `PD-L1`, `MSI`, `TMB`, `NTRK`, `ROS1`, `RET`, `MET`, `PIK3CA`, `TP53`, `IDH1`, `MGMT`; `20`=custom string in pool; `21..=31` -> `MALFORMED`).
  - `status` (4 bits: `0..=14` for `positive`, `negative`, `amplified`, `mutated`, `fusion`, `high`, `low`, `equivocal`, `not-detected`, `wild-type`, `methylated`, `unmethylated`, `mss`, `dmmr`, `pmmr`; `15`=`CodeableConcept` escape).
  - 2 presence bits: `has_variant`, `has_test_date`.
  - If `status == 15`: `CodeableConcept` escape.
  - If `has_test_date`: `testDate` (`OncDate`).

### 3.6 Systemic Therapy Regimens (`0..=12`)

- `regimens_len` (4 bits, `0..=12`; `13..=15` -> `MALFORMED`).
- Per regimen:
  - `intent` (3 bits: `0..=4` for `curative`, `adjuvant`, `neoadjuvant`, `palliative`, `maintenance`; `7`=`CodeableConcept` escape; `5..=6` -> `MALFORMED`). If `7`, followed inline by `CodeableConcept` escape.
  - `status` (3 bits: `0`=`active`, `1`=`completed`, `2`=`entered-in-error`, `3`=`intended`, `4`=`stopped`, `5`=`on-hold`, `6`=`unknown`, `7`=`not-taken`).
  - 6 flags: `has_status_reason`, `has_end_date`, `has_cycles_completed`, `has_cycles_planned`, `has_cardiotoxic_note`, `immunotherapy_alert`.
  - If `has_status_reason`: `statusReason` (3 bits: `0`=`toxicity`, `1`=`progression`, `2`=`patient-preference`, `3`=`completed-protocol`, `4`=`surgical-pause`, `7`=`CodeableConcept` escape; `5..=6` -> `MALFORMED`). If `7`, followed inline by `CodeableConcept` escape.
  - `startDate` (`OncDate`); if `has_end_date`: `endDate` (`OncDate`).
  - If `has_cycles_completed`: `cyclesCompleted` (7 bits, `0..=99`; `100..=127` -> `MALFORMED`).
  - If `has_cycles_planned`: `cyclesPlanned` (7 bits, `0..=99`; `100..=127` -> `MALFORMED`).

### 3.7 Radiation Courses (`0..=6`) & Cancer Surgeries (`0..=6`)

- **Radiation:** `radiation_len` (3 bits, `0..=6`; `7` -> `MALFORMED`). Per course:
  - `modality` (3 bits: `0..=4` for `external-beam-imrt`, `sbrt`, `proton`, `brachytherapy`, `radiopharmaceutical`; `7`=`CodeableConcept` escape; `5..=6` -> `MALFORMED`). If `7`, followed inline by `CodeableConcept` escape.
  - `has_end_date` (1 bit).
  - `totalDoseCgy - 1` (16 bits, `0..=49999` representing `1..=50000` cGy; `50000..=65535` -> `MALFORMED`).
  - `fractions - 1` (7 bits, `0..=99` representing `1..=100`; `100..=127` -> `MALFORMED`).
  - `startDate` (`OncDate`); if `has_end_date`: `endDate` (`OncDate`).
- **Surgeries:** `surgeries_len` (3 bits, `0..=6`; `7` -> `MALFORMED`). Per surgery:
  - `margins` (3 bits: `0`=none, `1`=`r0-clear`, `2`=`r1-microscopic`, `3`=`r2-macroscopic`, `4`=`unknown`, `7`=`CodeableConcept` escape; `5..=6` -> `MALFORMED`). If `7`, followed inline by `CodeableConcept` escape.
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
