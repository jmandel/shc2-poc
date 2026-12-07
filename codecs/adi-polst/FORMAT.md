# `adi-polst` Wire Format

> Standing: Normative · Wire format

This document specifies the canonical binary payload encoded by `shc_encode` and decoded by `shc_decode` for `adi-polst` (source: `rust/core/src/wire.rs`, `model.rs`, `json.rs`, `sha256.rs`).

## 1. Top-Level Layout & Bounds

Every valid `adi-polst` codec input is a non-empty byte sequence of length `1..=4096` bytes (`0` bytes returns `MALFORMED`; `> 4096` bytes returns `LIMIT`):

```text
[header: 1 byte][strpool section][MSB-first structured bitstream]
```

The structured bitstream is packed MSB-first into bytes and zero-padded to the final byte boundary. Non-zero padding bits and unconsumed trailing bytes are rejected as `MALFORMED`.

## 2. Header Byte (Byte 0)

| Bits | Mask | Field | Meaning |
|---|---|---|---|
| `7..4` | `0xF0` | `version` | Must be `1`. `0` returns `MALFORMED`; `2..=15` return `UNSUPPORTED`. |
| `3` | `0x08` | `has_orders` | `1` iff portable medical orders (`ServiceRequest`s) are present. |
| `2` | `0x04` | `has_preferences` | `1` iff care experience preferences (`Observation`s) and/or personal `Goal` are present. |
| `1` | `0x02` | `has_attestation` | `1` iff attestation (`Provenance` and optional `Practitioner`) is present. |
| `0` | `0x01` | `has_shlink` | `1` iff an embedded SMART Health Link (`shlink`) is present. |

## 3. String Pool Section (`shc2-codec-kit::strpool`)

Immediately after Byte 0 is a byte-aligned `shc2-codec-kit::strpool` section using profile `PoolProfile::Deflate8k` (`MAX_STR_POOL_BYTES = 4096` bytes):

- `0x00`: empty pool (`0` strings; invalid for `adi-polst` because patient name strings are always present).
- Non-empty lead byte `(mode << 6) | low6`: `mode = 0` (raw `\0`-terminated UTF-8), `mode = 1` (static order-0 canonical Huffman, 257 symbols, MSB-first), `mode = 2` (RFC 1951 raw DEFLATE + 8 KiB clinical dict), `mode = 3` (`UNSUPPORTED`). `low6 == 0` with `mode != 0` returns `MALFORMED`; `low6 == 63` is followed by canonical ULEB128 `extra` (`len = 63 + extra`).

Every clinical text string must be non-empty valid UTF-8 with no ASCII control bytes (`< 0x20` or `0x7F`). Strings are pushed and pulled sequentially in exact canonical order as fields (and any inline `CodeableConcept` escapes) are visited:

1. `Bundle.identifier.system` (`1..=128` B) and `Bundle.identifier.value` (`1..=128` B) — when `has_bundle_identifier == 1`.
2. `Bundle.timestamp` (`1..=64` B, valid FHIR R4 `instant` not equal to `<effectiveDate>T00:00:00Z`) — when `has_bundle_timestamp == 1`.
3. `Composition.type` `CodeableConcept` strings — when `document_type == 3`.
4. `jurisdiction` (`Consent.policyRule.text`, `1..=16` B) — when `has_jurisdiction == 1`.
5. `Patient.identifier.system` (`1..=128` B) and `Patient.identifier.value` (`1..=128` B) — when `has_patient_identifier == 1`.
6. `Patient.name[0].family` (`1..=64` B).
7. `Patient.name[0].given[0..ngiven]` (`1..=4` strings, each `1..=64` B).
8. `Patient.address[0].text` (`1..=80` B) — when `has_address == 1`.
9. When `has_orders == 1`: inline `CodeableConcept` strings (in order) for any escaped `cpr`, `medical_interventions`, `intubation`, `artificial_nutrition`, `iv_fluids`, `antibiotics`, `hospital_transfer`, followed by `additional_text` (`ServiceRequest.note[0].text`, `1..=240` B) when `has_additional_text == 1`.
10. For each proxy `i = 0..nproxies - 1`, in order: inline `CodeableConcept` strings for escaped `relationship` (`== 15`) and escaped `scope` (`== 3`), then `name` (`1..=96` B), optional primary `phone` (`1..=32` B when `has_phone == 1`), optional alternate `phone` (`1..=32` B when `has_alt_phone == 1`), optional `email` (`1..=96` B when `has_email == 1`).
11. When `has_preferences == 1`: inline `CodeableConcept` strings (in order) for escaped `organ_donation` (`== 7`) + optional `organ_precond_cc`, escaped `autopsy` (`== 3`) + optional `autopsy_precond_cc`, escaped `preferred_place` (`== 7`) + optional `place_precond_cc`, optional `religious_note` (`1..=240` B) + optional `religious_precond_cc`, optional `what_matters` (`1..=280` B) + optional `goal_precond_cc`.
12. When `has_attestation == 1`: inline `CodeableConcept` strings for escaped `clinician_role` (`== 7`), followed by optional `clinician_name` (`1..=96` B), optional `clinician_phone` (`1..=32` B), and `witnesses[0..nwitnesses]` (`0..=2` strings, each `1..=96` B).
13. Embedded link strings — when `has_shlink == 1`, via `shc2-codec-kit::shlink::encode_shlink_pooled`: `url` body (`https://` stripped when `is_https == 1`, total URL `1..=512` B), custom `flag` (`1..=16` B when `flag_kind == 3`), optional `label` (`1..=128` B).

After finishing the structured bitstream, `str_pool.finish()` rejects any unconsumed bytes as `MALFORMED`.

## 4. MSB-First Structured Bitstream

All dates are 17-bit integer day offsets since `1900-01-01`, valid range `0..=93501` (`1900-01-01..=2155-12-31`).

### 4.0 Inline `CodeableConcept` Escape Encoding

Whenever a coded enum field carries its highest sentinel value (`2^k - 1`), an inline `CodeableConcept` payload immediately follows in the bitstream and string pool:

| Field | Bits | Valid Value / Notes |
|---|---:|---|
| `ncodings` | `3` | `0..=4` (`5..=7` return `MALFORMED`) |
| `has_text` | `1` | Must be `1` when `ncodings == 0` (empty `CodeableConcept` returns `MALFORMED`) |
| Per coding `0..ncodings`: `has_system`, `has_code`, `has_display` | `1 + 1 + 1` | At least one must be `1`; pulls present `system` (`1..=128` B), `code` (`1..=64` B), `display` (`1..=128` B) from pool in that order |
| `text` *(if `has_text == 1`)* | pooled | Pulls `text` (`1..=240` B) from pool after all codings |

### 4.1 Bundle & Document Metadata

| Field | Bits | Valid Value |
|---|---:|---|
| `has_bundle_identifier` | `1` | `1` = explicit `Bundle.identifier.{system,value}` pulled from pool; `0` = deterministic RFC 4122 UUID v5 derived from `SHA-256(wire)` |
| `has_bundle_timestamp` | `1` | `1` = explicit `Bundle.timestamp` (`instant`) pulled from pool (must differ from `<effectiveDate>T00:00:00Z`); `0` = `<effectiveDate>T00:00:00Z` |
| `revoke_status` | `2` | `0` = omitted, `1 = "cancelled"`, `2 = "entered-in-error"`, `3 = "deprecated"` (`adi-document-revoke-status` on `Composition`) |
| `document_type` | `2` | `0 = POLST`, `1 = Advance Directive`, `2 = Combined`, `3 = CodeableConcept` escape |
| `effective_days` | `17` | `0..=93501` |
| `has_review_date` | `1` | `1` iff `Consent.provision.period.end` is present |
| `review_days` *(if `has_review_date`)* | `17` | `effective_days..=93501` |
| `has_jurisdiction` | `1` | `1` = explicit `Consent.policyRule.text` pulled from pool; `0` = canonical default `"Unspecified jurisdiction"` |

### 4.2 Patient

| Field | Bits | Valid Value / Notes |
|---|---:|---|
| `has_patient_identifier` | `1` | `1` = explicit US Core `Patient.identifier[0].{system,value}` pulled from pool; `0` = deterministic RFC 4122 UUID v5 derived from patient demographics |
| `ngiven - 1` | `2` | `0..=3` -> `1..=4` given names |
| `gender` | `3` | `0` = omitted, `1 = "male"`, `2 = "female"`, `3 = "other"`, `4 = "unknown"` (`5..=7` return `MALFORMED`) |
| `has_address` | `1` | Pulls `Patient.address[0].text` from pool if `1` |
| `birth_days` | `17` | `0..=93501` |

### 4.3 Portable Medical Orders *(if `has_orders == 1`)*

All 7 POLST / PACIO PMO order slots are independently optional (`1..=7` slots present; canonical rule requires at least one slot present when `has_orders == 1`), and each present slot carries a 1-bit `is_directive` flag (`0 = "order"`, `1 = "directive"`):

| Field | Bits | Valid Value |
|---|---:|---|
| `has_cpr` | `1` | When `1`: `cpr_directive` (`1` b), `cpr` (`2` b: `0 = attempt-cpr`, `1 = dnr`, `3 = CodeableConcept` escape; `2` returns `MALFORMED`), and when `cpr == 3`: `cpr_dnp` (`2` b: `0` = omitted, `1 = false`, `2 = true`; `3` returns `MALFORMED`) + inline `CodeableConcept` |
| `has_medical_interventions` | `1` | When `1`: `interv_directive` (`1` b), `medical_interventions` (`2` b: `0 = full-treatment`, `1 = selective-treatment`, `2 = comfort-focused`, `3 = CodeableConcept` escape), `has_additional_text` (`1` b; pulls `ServiceRequest.note[0].text` from pool if `1`) |
| `intubation` | `3` | `0` = omitted, `1 = allowed`, `2 = trial-only`, `3 = do-not-intubate`, `7 = CodeableConcept` escape (`4..=6` return `MALFORMED`); followed by `intub_directive` (`1` b) when non-zero |
| `artificial_nutrition` | `3` | `0` = omitted, `1 = long-term`, `2 = trial-only`, `3 = none`, `7 = CodeableConcept` escape (`4..=6` return `MALFORMED`); followed by `nutr_directive` (`1` b) when non-zero |
| `iv_fluids` | `3` | `0` = omitted, `1 = allowed`, `2 = comfort-only`, `3 = none`, `7 = CodeableConcept` escape (`4..=6` return `MALFORMED`); followed by `iv_directive` (`1` b) when non-zero |
| `antibiotics` | `3` | `0` = omitted, `1 = full`, `2 = comfort-only`, `3 = none`, `7 = CodeableConcept` escape (`4..=6` return `MALFORMED`); followed by `abx_directive` (`1` b) when non-zero |
| `hospital_transfer` | `3` | `0` = omitted, `1 = transfer-if-needed`, `2 = comfort-only-transfer`, `3 = do-not-transfer`, `7 = CodeableConcept` escape (`4..=6` return `MALFORMED`); followed by `xfer_directive` (`1` b) when non-zero |

### 4.4 Healthcare Agents / Proxies

First read/write `nproxies` (`3` bits, `0..=4`; `5..=7` return `MALFORMED`). Cross-field rule: if `has_orders == 0 && nproxies == 0 && has_preferences == 0`, return `MALFORMED`.

For each proxy `i = 0..nproxies - 1`:

| Field | Bits | Valid Value |
|---|---:|---|
| `relationship` | `4` | `0 = spouse`, `1 = child`, `2 = parent`, `3 = sibling`, `4 = domestic-partner`, `5 = friend`, `6 = attorney`, `7 = guardian`, `8 = other`, `15 = CodeableConcept` escape (`9..=14` return `MALFORMED`) |
| `scope` | `2` | `0 = full-healthcare`, `1 = end-of-life-only`, `2 = mental-health-included`, `3 = CodeableConcept` escape |
| `has_phone` | `1` | Pulls primary phone from pool if `1` (Rule A: optional when `has_email == 1`) |
| `has_alt_phone` | `1` | Pulls alternate phone from pool if `1` (requires `has_phone == 1`) |
| `has_email` | `1` | Pulls email from pool if `1` (canonical rule: `has_phone == 1 || has_email == 1`) |

### 4.5 Care Experience & Personal Goals *(if `has_preferences == 1`)*

| Field | Bits | Valid Value |
|---|---:|---|
| `organ_donation` | `3` | `0 = unspecified`, `1 = yes-any`, `2 = yes-specified`, `3 = no`, `7 = CodeableConcept` escape (`4..=6` return `MALFORMED`); when non-zero, followed by `has_organ_precond` (`1` b) + optional `adi-enclosedPrecondition-extension` `CodeableConcept` |
| `autopsy` | `2` | `0 = unspecified`, `1 = allowed`, `2 = not-wanted`, `3 = CodeableConcept` escape; when non-zero, followed by `has_autopsy_precond` (`1` b) + optional precondition `CodeableConcept` |
| `preferred_place` | `3` | `0 = no-preference`, `1 = home`, `2 = hospice`, `3 = hospital`, `7 = CodeableConcept` escape (`4..=6` return `MALFORMED`); when non-zero, followed by `has_place_precond` (`1` b) + optional precondition `CodeableConcept` |
| `has_religious_note` | `1` | Pulls religious/cultural note from pool if `1`, followed by `has_religious_precond` (`1` b) + optional precondition `CodeableConcept` |
| `has_what_matters` | `1` | When `1`: `goal_lifecycle_status` (`3` b: `0 = proposed`, `1 = planned`, `2 = accepted`, `3 = active`, `4 = on-hold`, `5 = completed`, `6 = cancelled`, `7 = rejected`), `has_goal_precond` (`1` b) + optional `Goal.description.extension[adi-enclosedPrecondition-extension]` `CodeableConcept`, and pulls "What Matters Most" `Goal.description.text` from pool |

Canonical rule: at least one of the five fields must be non-zero / `1`; otherwise `MALFORMED`.

### 4.6 Attestation / Signers *(if `has_attestation == 1`)*

11-bit header followed by conditional `CodeableConcept` escape and dates/NPI:

| Field | Bits | Valid Value |
|---|---:|---|
| `has_patient_signed` | `1` | `1` iff patient signature timestamp is present |
| `has_clinician_name` | `1` | Pulls `Practitioner.name[0].text` from pool if `1` |
| `clinician_role` | `3` | `0` = omitted, `1 = MD/DO`, `2 = NP`, `3 = PA`, `7 = CodeableConcept` escape (`4..=6` return `MALFORMED`) |
| `has_clinician_npi` | `1` | `1` iff 10-digit US NPI is present |
| `has_clinician_phone` | `1` | Pulls `Practitioner.telecom[0].value` from pool if `1` |
| `has_clinician_signed` | `1` | `1` iff clinician signature timestamp is present |
| `nwitnesses` | `2` | `0..=2` (`3` returns `MALFORMED`) |
| `notarized` | `1` | `1` iff `Provenance.activity` is `v3-DocumentCompletion#LA` |
| `clinician_role_cc` *(if `clinician_role == 7`)* | escape | Inline `CodeableConcept` (Section 4.0) |
| `patient_signed_days` *(if `has_patient_signed`)* | `17` | `0..=93501` |
| `clinician_npi` *(if `has_clinician_npi`)* | `34` | `0..=9_999_999_999` (10-digit US NPI) |
| `clinician_signed_days` *(if `has_clinician_signed`)* | `17` | `0..=93501` |

Canonical rule: at least one flag/role/witness/notarized bit must be non-zero; otherwise `MALFORMED`.

### 4.7 Embedded SMART Health Link *(if `has_shlink == 1`)*

Bit-packed via `shc2-codec-kit::shlink::encode_shlink_pooled` / `decode_shlink_pooled`:

| Field | Bits | Notes |
|---|---:|---|
| `is_https` | `1` | `1` = `url` starts with `"https://"` (prefix elided in pool); `0` = full URL in pool |
| `key` | `256` | Exact 32 raw bytes of the 43-char base64url key (never pooled) |
| `has_exp`, `has_flag`, `has_label` | `1 + 1 + 1` | Presence flags |
| `exp` *(if `has_exp`)* | ULEB128 | Unsigned 64-bit Unix epoch seconds |
| `flag_kind` *(if `has_flag`)* | `2` | `0 = "L"`, `1 = "P"`, `2 = "LP"`, `3` = custom flag pulled from pool (must not be `"L"`, `"P"`, or `"LP"`) |

## 5. Canonicality & Deterministic UUID v5 Folding

- After finishing the bitstream and string pool, `decode` re-encodes the decoded `AdiPolstModel` with `encode_wire` and verifies exact byte equality with the input. Any non-optimal string pool compression mode, explicit `Bundle.timestamp` equal to `<effectiveDate>T00:00:00Z`, literal `"L"`/`"P"`/`"LP"` custom link flag, non-elided `"https://"` link prefix, non-zero padding bit, or trailing byte returns `MALFORMED`.
- On `shc_encode`, an explicit `Bundle.identifier` of `{ "system": "urn:ietf:rfc:3986", "value": "urn:uuid:<uuid>" }` matching the deterministic RFC 4122 UUID v5 derived from `SHA-256(wire)` with `has_bundle_identifier = 0` is folded back to `has_bundle_identifier = 0`, ensuring `shc_encode(shc_decode(wire)) === wire` bit-for-bit at 0 extra bytes.

## 6. Test Vectors

Checked test vectors exercising minimal healthcare proxy cards, full hospice DNR/DNI POLST cards with an embedded link, and negative rejections live in [`vectors/`](./vectors/):

- [`vectors/minimal-proxy-only.json`](./vectors/minimal-proxy-only.json)
- [`vectors/dnr-comfort-and-negative.json`](./vectors/dnr-comfort-and-negative.json)
