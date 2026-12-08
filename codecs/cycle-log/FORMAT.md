# cycle-log: wire format

> Standing: Normative · Wire format

This document specifies the codec input bytes of `cycle-log` (the payload following its 33-byte hash-addressed codec reference `0x00 || sha256(cycle-log.wasm)` in a card). Together with [model.d.ts](model.d.ts) (closed FHIR R4 card-contents contract) and [MAPPING.md](MAPPING.md) (canonical FHIR R4 Bundle), it defines everything required for an independent encoder and decoder that agree bit for bit with `cycle-log.wasm`.

The reference implementation lives in `rust/core/src/`:
- `api.rs` — encode, decode, canonical re-encode verification, trace, sizes, cost;
- `walk.rs` — bidirectional canonical walk (shared by encoder and decoder);
- `rc.rs` — canonical 16-bit binary range coder;
- `cm.rs` — two-level Krichevsky–Trofimov (KT) chains, balanced symbol trees, adaptive Elias-gamma integers;
- `model.rs` — data structures, built-in concept interning, validation, canonical normalization;
- `vocab.rs` — well-known systems, built-in tables, R4 vital-sign constraints;
- `util.rs`, `json.rs`, `bundle.rs` — calendar/check-digit helpers, JSON parser, canonical Bundle serializer.

Free-text strings use the workspace crate `shc2-codec-kit::strpool` (`PoolProfile::Deflate32k`). All arithmetic is integer-only (zero floating-point operations, `#![forbid(unsafe_code)]` in `core`, link-time zero-panic).

Unless stated otherwise:
- integers are unsigned;
- `>>` on signed values is an arithmetic shift (floor);
- `/` truncates toward zero;
- `min`, `max`, and `clamp` are the usual integer operations.

---

## 1. Wire layout and coded model

### 1.1 Payload sections

A `cycle-log` codec input begins with byte `0` (`hdr`), selecting one of three canonical wire layouts:

- **Clinical-only (`hdr >> 6 != 3`, zero extra header bytes):** starts directly at the string pool section (`0x00` or `mode ∈ {0, 1, 2}`), followed by the range-coder stream. Decodes to `{"bundle":<Bundle>}`.
- **Link-only (`hdr == 0xC0`, `{ shlink }` with no clinical fields):**
  1. Lead byte `0xC0`.
  2. **String pool** (`shc2-codec-kit::strpool`, `PoolProfile::Deflate32k`) containing `shlink`'s text fields (`url` suffix/body, custom `flag` if any, `label` if any).
  3. **Bit-packed `shlink`** written by `shc2-codec-kit::shlink::encode_shlink_pooled` (`is_https` 1 bit, raw 32-byte key, `has_exp`/`has_flag`/`has_label` bits, optional canonical ULEB128 `exp`, optional 2-bit common `flag` selector, zero-padded to byte boundary). Decodes to `{"shlink":...}`.
- **Clinical + embedded link (`hdr == 0xC1`, at least one clinical field after normalization plus `shlink`):**
  1. Lead byte `0xC1` (rejected as `MALFORMED` if the decoded clinical model is empty).
  2. **Shared string pool** (`PoolProfile::Deflate32k`) containing `shlink`'s text strings first, followed by the clinical walk's strings in walk order.
  3. **Bit-packed `shlink` section:** 1-byte length `shl_len` (`33..=64`), followed immediately by `shl_len` bytes produced by `encode_shlink_pooled`.
  4. **Range-coder stream** for the clinical model. Decodes to `{"bundle":...,"shlink":...}`.
- **Open-world zero-coercion lossless mode (`hdr == 0xC2`, non-`cycle-log` FHIR R4 Bundles):**
  1. Lead byte `0xC2`.
  2. Remainder `&payload[1..]` encoded and decoded via `shc2-fhir-engine` v3 (`encode_card_envelope` / `decode_card_envelope`) with `CycleLogTermHook` (`https://lab.smarthealth.cards/CodeSystem/cycle-log` + menstrual LOINC/SNOMED concepts ahead of Tier-1 HL7 Core + THO 7.5.0). Preserves all arbitrary FHIR R4 resources, extensions, `urn:uuid:` references, and fields 100% losslessly with zero coercion.
- **Reserved (`0xC3..=0xFF`):** rejected with `UNSUPPORTED`.

The two byte-aligned sections inside every clinical payload are:

1. **String pool (`shc2-codec-kit::strpool`, `PoolProfile::Deflate32k`):**
   - `0x00`: empty pool (`0` strings, `0` payload bytes follow).
   - Non-empty: lead byte `(mode << 6) | low6`:
     - `mode = 0` (`0b00`): **Raw** UTF-8 (`\0`-terminated sequential strings).
     - `mode = 1` (`0b01`): **Huffman** — static order-0 canonical Huffman (`257` symbols: `0..=255` + `EOF = 256`, MSB-first canonical codes, zero-padded to a byte boundary).
     - `mode = 2` (`0b10`): **DEFLATE** — RFC 1951 raw DEFLATE with the 32 KiB clinical preset dictionary.
     - `mode = 3` (`0b11`): reserved inside the pool section — rejected with `UNSUPPORTED`.
     - `low6 < 63`: encoded pool byte length is `low6` (`low6 == 0` with `mode != 0` is `MALFORMED`).
     - `low6 == 63`: followed immediately by canonical ULEB128 `extra`; encoded pool byte length is `63 + extra`.
   - Followed immediately by `len` encoded pool bytes.
   - The encoder selects the strictly smallest encoded section (tie-breaking: Raw < Huffman < DEFLATE).
   - The decoder inflates the pool up front (cap `512 KiB` for DEFLATE), streams `\0`-terminated strings in walk order (`PoolState::code` / `StrPoolReader::next_with_max`), validates each string against its field rules, and requires zero unconsumed trailing bytes after the walk (`StrPoolReader::finish`).
2. **Range-coder stream:** starts immediately after the string pool section (or after `shl_len || shl_bits` when `hdr == 0xC1`).
   - The first coded decision is the **coding mode** flag at `p0 = 32768`: `0` = modelled, `1` = plain (§5.2).
   - Immediately followed by the **walk** (§4), a fixed sequence of binary decisions describing the normalized model.

### 1.2 Coded model and built-in concept interning

`shc_encode` parses the closed FHIR R4 card-contents JSON (`{ "bundle"?: Shc2CycleLogBundle, "shlink"?: ShlInput }`, defined in [`model.d.ts`](model.d.ts)) into an internal normalized `CycleLog` struct (`rust/core/src/bundle.rs` + `model.rs::Model::normalize`, matching `fromBundle` + `normalize(m)` in `to-bundle.ts` / `model-lib.ts`):
- Daily series are extracted into internal `{ date, ... }[]` arrays from `Observation` and `MedicationStatement` entries carrying FHIR `dateTime` (`YYYY-MM-DD` or `YYYY-MM-DDTHH:MM:SS(Z|±HH:MM)` in `2000-01-01..2099-12-31`). Intervals carry `CalendarDate` bounds (`start <= end`); answers carry `DateTime`; procedures carry `FhirDateTime` (`YYYY`, `YYYY-MM`, `YYYY-MM-DD`, or timestamp in `1900..2150`); optional `Bundle.timestamp` (`exportedAt`) carries `FhirInstant` (`2000-01-01..2099-12-31`).
- Internally the codec derives a date span (`has_dated`, `start` days since `2000-01-01`, `days` in `1..=10,000`) from the earliest to latest calendar date across all daily series, intervals, and answers (excluding procedures, conditions, `patient.birthDate`, and `exportedAt`). When no dated facts exist, `has_dated = 0` and no span is coded. When `has_dated = 1`, `dated_min_max()` must equal `(0, days - 1)` — at least one dated fact must fall on day `0` and at least one on day `days - 1`.
- Built-in concepts are normalized to their canonical form (`coding[0].display` stripped; `text` forbidden). Non-built-in escape concepts preserve both `coding[0].display` and `CodeableConcept.text` (each 1–128 Unicode scalar values, consistent across all occurrences of the same `(system, code)`). Text-only `{ text }` concepts carry plain text with no system URI.
- Temperatures (`bbt`, `skinTemp`) are exact integer hundredths (≤ 2 decimals). Medication doses and custom quantities are exact integers at their smallest exact decimal scale `0..=6` (trailing decimal zeros divided out during normalization).
- `Z` offsets normalize to `+00:00` and `-00:00` is rejected. FHIR R4 `instant` and timed `dateTime` values always carry `:00` seconds on input and decoded output (`YYYY-MM-DDTHH:MM:SS±HH:MM`); on the wire, `:00` seconds are coded compactly via `has_sec = 0`.
- Overlapping or touching intervals of the same state are merged. Empty custom series, unused declared components, empty `patient`, and empty `bbt`/`skinTemp` are dropped. All lists and series entries are sorted canonically.

**Well-known code systems (`vocab.rs::WELL_KNOWN_SYSTEMS`):** interned first as system IDs `0..=7`:

| ID | System URI |
|---:|---|
| 0 | `http://snomed.info/sct` |
| 1 | `http://loinc.org` |
| 2 | `http://www.nlm.nih.gov/research/umls/rxnorm` |
| 3 | `http://unitsofmeasure.org` |
| 4 | `https://lab.smarthealth.cards/CodeSystem/cycle-log` |
| 5 | `http://www.whocc.no/atc` |
| 6 | `http://hl7.org/fhir/sid/icd-10-cm` |
| 7 | `http://hl7.org/fhir/sid/ndc` |

**Built-in concept interning order (`model.rs::Concepts::new`):** interned in this exact order before the walk begins. Duplicates keep their first ID. The total number of distinct built-in concepts is **`NB = 164`**:

1. The **20** observation codes in `vocab.rs::OBS_CODES`:
   `menstrual-bleeding`, `menstrual-flow`, LOINC `72514-3`, `symptom`, `basal-body-temperature`, `cervical-mucus`, `ovulation-test`, `pdg-test`, LOINC `2106-3`, SNOMED CT `364316005`, `mood-valence`, `energy-level`, LOINC `93832-4`, `contraceptive-pill-taken`, `menstrual-fluid-volume`, `skin-temperature-deviation`, `nightly-skin-temperature`, LOINC `8659-5`, LOINC `82810-3`, LOINC `63895-7`.
2. The **5** `FLOW_CODES`: `flow-none`, `flow-spotting`, `flow-light`, `flow-moderate`, `flow-heavy`.
3. The level values of the **7** coded series (`vocab.rs::level_pair`, indices `0..7`): `mucus` (5), `ovulationTest` (4), `progesteroneTest` (3), `pregnancyTest` (3), `sex` (4), `mood` (7), `energy` (4). (24 new distinct concepts.)
4. The **35** `BUILTIN_SYMPTOMS` (populates `sym_tab[0..35]`).
5. The **7** `BUILTIN_MEDS` (SNOMED CT; populates `med_tab[0..7]`).
6. The **15** `INTERVAL_PAIRS` (LOINC `(code, value)` pairs; the three interval codes were already interned in step 1, adding 15 new answer values).
7. The **13** `PROCEDURE_CODES` (SNOMED CT).
8. The **15** `BUILTIN_CONDS` (SNOMED CT; populates `cond_tab[0..15]`).
9. Temperature exclusion concepts in `https://lab.smarthealth.cards/CodeSystem/cycle-log`:
   - `reading-excluded`
   - `reading-exclusion-reason`
   - the **8** `EXCLUDE_REASON_CODES`: `exclude-fever`, `exclude-alcohol`, `exclude-poor-sleep`, `exclude-late-wake`, `exclude-travel`, `exclude-stress`, `exclude-medication`, `exclude-other`.
10. For each of the **7** screening questions (`vocab.rs::QUESTION_LOINC`, indices `0..7`): its LOINC code, followed by its LOINC answer codes (`vocab.rs::q_answers`). (7 question codes + 13 distinct answer codes.)

The observation-category concept `http://terminology.hl7.org/CodeSystem/observation-category|vital-signs` is also treated as a built-in display key (`Concepts::is_builtin_display` forbids escape display/text on it), but it is not pre-interned in `0..NB`.

**Canonical concept order (`model.rs::Concepts::cmp_any`, `cmp_with_table`):**
1. Built-in table index where a table applies (`sym_tab`, `med_tab`, `cond_tab`).
2. Coded concepts before text-only `{ text }` concepts:
   - valid SNOMED CT IDs before other coded concepts, compared numerically (ASCII length, then lexicographic digits);
   - other coded concepts compared by `system|code` in UTF-8 byte order (identical to Unicode code-point order).
3. Text-only `{ text }` concepts compared by `text` in UTF-8 byte order.

---

## 2. Range coder (`rc.rs`)

An LZMA-style binary range coder with 16-bit probabilities (`PROB_ONE = 65536`, `TOP = 2^24`), without LZMA's constant leading zero byte.

### 2.1 Encoder

State: `low: u64 = 0`, `range: u32 = 0xFFFFFFFF`, `cache: u8 = 0`, `cache_size: u64 = 1`, `first: bool = true`.

For bit `b` with `p0 = P(b = 0)` clamped to `[1, 65535]`:

```
bound = (range >> 16) * p0
if b == 0:
    range = bound
else:
    low += bound
    range -= bound
while range < 2^24:
    range <<= 8
    shift_low()

shift_low():
    if (low mod 2^32) < 0xFF000000 or (low >> 32) != 0:
        carry = (low >> 32) as u8
        emit(cache + carry)                         // wrapping u8
        repeat (cache_size - 1) times: emit(0xFF + carry)
        cache_size = 0
        cache = ((low >> 24) & 0xFF) as u8
    cache_size += 1
    low = (low & 0x00FFFFFF) << 8
```

The very first emitted byte is always `0x00` and is discarded (`first = false`).

### 2.2 Canonical termination

After the last decision, let `hi = low + range`. For `j = 4, 3, 2, 1` in order:
- let `m = 2^(8j) - 1` and `x = (low + m) & ~m`;
- at the first `j` with `x < hi`, set `low = x` and break.

Then call `shift_low()` five times and strip all trailing `0x00` bytes. The remaining bytes form the range-coder stream (which may be empty).

### 2.3 Decoder

- Initialize `range = 0xFFFFFFFF` and `code` from the first 4 bytes of the range-coder stream (big-endian; reads past the end return `0x00`).
- Reject `code == 0xFFFFFFFF` as `MALFORMED`.
- For each decision with `p0`:

```
bound = (range >> 16) * p0
if code < bound:
    range = bound
    b = 0
else:
    code -= bound
    range -= bound
    b = 1
while range < 2^24:
    range <<= 8
    code = (code << 8) | next_byte()
```

### 2.4 Uniform values and flags

`uni(n, v)` codes `0 <= v < n` with exact uniform probabilities (in both modelled and plain modes):
- If `n <= 1`, codes nothing and returns `0`.
- Let `w = bitlen(n - 1)` and `base = 0`.
- For `b = w - 1` down to `0`:
  - `half = 1 << b`
  - `c0 = min(n, base + half) - base`
  - `c1 = min(n, base + 2 * half) - (base + half)` (saturating at 0)
  - If `c1 == 0`, skip (bit is `0`).
  - Otherwise code bit `(v >> b) & 1` with `p0 = (c0 * 65536) / (c0 + c1)` (clamped to `[1, 65535]`); if `1`, `base += half`.

A **flag** (`Coder::flag`) is a raw decision at `p0 = 32768`.

### 2.5 Canonical verification (`api.rs::decode_checked`)

A payload is accepted only if canonical encoding of the decoded model reproduces the exact input bytes:
1. Decode the string pool (`read_pool_section`) and range-coder stream (`Walk::run`), then verify zero trailing bytes remain in the string pool (`PoolState::finish`).
2. Normalize and validate the decoded model (`Model::normalize`), and verify `dated_min_max() == Some((0, days - 1))` when `has_dated` is true.
3. Run `encode_model_canonical` on the normalized model (encoding both modelled and plain passes and choosing the shorter, with ties going to modelled).
4. Require the re-encoded byte slice to equal the input payload byte for byte; any difference returns `MALFORMED`.

---

## 3. Probability models (`cm.rs`)

### 3.1 Two-level KT chains (`Chain`)

Each counter is a pair `(n0, n1)` of `u16` counts, initialized to `(0, 0)`. Constants: `ALPHA = 8`, `LIMIT = 255`, `PMIN = 16`.

A `Chain` has a root counter per tree node and an optional second level of `num_ctx` context counters per tree node:

```
root:    p = (r0 * 4 * 65536 + 4 * 32768) / (4 * (r0 + r1) + 4)
context: if num_ctx > 0 and ctx < num_ctx:
             p = (c0 * 4 * 65536 + 8 * p) / (4 * (c0 + c1) + 8)
p = clamp(p, 16, 65520)
```

After coding `bit`, the root counter (and context counter if active) increments `n1` if `bit == 1` else `n0`; if `n0 + n1 > 255`, both counts are replaced by `(n + 1) >> 1`.

In **plain mode** (`mode = 1`), `Coder::bit` does not consult or update any `Chain` and codes every adaptive bit at `p0 = 32768`.

### 3.2 Balanced symbol trees (`Coder::sym`)

A symbol `0 <= s < k` is coded as a path down a balanced binary tree (`tree_nodes(k) = 2 * next_pow2(k)` node slots per context):
- Start at `lo = 0`, `hi = k`, `node = 1`.
- While `hi - lo > 1`:
  - `mid = lo + ((hi - lo) >> 1)`
  - code bit `[s >= mid]` using `Chain` at `(ctx, node)`
  - update `lo = mid` (if `1`) or `hi = mid` (if `0`)
  - `node = 2 * node + bit`

### 3.3 Adaptive Elias-gamma integers (`IntModel`)

`IntModel` consists of three `Chain`s with `num_ctx` contexts: `zs` (`2` nodes: nonzero, sign), `len` (`max_bits` nodes), and `man` (`max_bits * 4 + 4` nodes).

`uint(im, ctx, max_bits, v)` codes `v >= 0`:
1. Let `n = v + 1` and `nb = max(bitlen(n), 1)`.
2. **Unary length:** starting at `len = 1`, while `len < max_bits`, code bit `[nb > len]` in `im.len` at `(ctx, len - 1)`. Stop after a `0` bit.
3. **Mantissa:** code the `len - 1` bits of `n` below its leading `1`, from MSB to LSB (`pos = 0..(len - 1)`):
   - for `pos < 2`: code bit in `im.man` at `(ctx, (len - 1) * 4 + prefix)`, where `prefix` starts at `1` and shifts in each coded bit (`(prefix << 1) | bit`);
   - for `pos >= 2`: code a flag at `p0 = 32768`.

`sint(im, ctx, max_bits, v)` codes a signed integer:
1. Code nonzero bit `[v != 0]` in `im.zs` at `(ctx, 0)`; if `0`, return `0`.
2. Code sign bit `[v < 0]` in `im.zs` at `(ctx, 1)`.
3. Code magnitude via `uint(im, ctx, max_bits, |v| - 1) + 1`.

---

## 4. The walk (`walk.rs`)

### 4.1 Shared walk state and section order

Before section 1, the walk initializes:
- `pres_ch`: root-only `Chain` (`num_ctx = 0, nodes = 1`) for `present()` decisions.
- `count_im`: `IntModel` (`num_ctx = 16, max_bits = 16`). `count(ctx, max_bits, n)` codes `present(n > 0)`; if `1`, codes `uint(count_im, ctx, max_bits, n - 1) + 1`.
- `int_im`: `IntModel` (`num_ctx = 32, max_bits = 56`).
- Concept-reference chains (`c_choice4`, `c_choice3`, `c_sys`, `c_wk`, `c_sct_part`, `c_form`, `c_luhn`, `c_has_lbl`, `c_has_text`), medication-dose state (`dose_seen`, `med_last_cid`, `med_last_dose`, `dose_has_ch`, `dose_same_ch`, `dose_seen_ch`, `dose_im`), and temperature-exclusion chains (`excl_ch`, `excl_has_r_ch`, `excl_r_ch`).

Sections occur in this exact order:

1. Header (§4.2)
2. Patient (§4.3)
3. Source (§4.3)
4. Conditions (§4.6)
5. Intervals (only if `has_dated`; §4.6)
6. Procedures (§4.6)
7. Answers (only if `has_dated`; §4.6)
8. Built-in per-day series (only if `has_dated`; §4.7–4.11):
   `bleeding`, `volume`, `pain`, `symptoms`, `bbt`, `skinTemp`, `mucus`, `ovulationTest`, `progesteroneTest`, `pregnancyTest`, `sex`, `mood`, `energy`, `sleep`, `pill`, `medications`
9. Custom series (only if `has_dated`; §4.12)
10. Further entries (only if `has_dated && has_further`; §4.13)
11. Times of day (only if `has_times`; §4.14)

When `has_dated == 1`, a per-day counter array `day_act[0..days]` starts at `0` and increments (saturating) each time a built-in or custom per-day series codes a recorded entry on day `d`.

### 4.2 Header

1. `has_dated`: `flag(has_dated)`. If `1`:
   - `start = uni(36525, start)` (calendar days since `2000-01-01`).
   - `max_span = min(10000, 36525 - start)`.
   - `days = uni(max_span, days - 1) + 1`.
2. `reduced`: `present(reduced)`.
3. `has_exp` (`exportedAt`): `present(has_exp)`. If `1`:
   - `exp_day = uni(36525, exp_day)` (days since `2000-01-01`).
   - `exp_min = uni(1440, minute_of_day)`.
   - `has_sec = flag(sec != 0)`; if `1`, `exp_sec = uni(59, sec - 1) + 1`, else `0`.
   - `exp_off = unpack_off(uni(119, pack_off(off_idx)))`, where `off_idx = sign * 60 + hours * 4 + quarter` (`0..119`, omitting index `60` = `-00:00` via `pack_off(i) = i > 60 ? i - 1 : i`).
4. `has_times`: `present(any_time)` (true if any entry, answer, or full-date procedure has a time of day).
5. If `has_dated`: `has_further`: `present(any_further)` (true if any scalar/temp/components series has > 1 entry on some day, or any set/medications series repeats a concept on some day).

Reference years for `pdate`: `ref_year` is the calendar year of `start` (or `2026` if `!has_dated`); `end_year` is the calendar year of `start + days - 1` (or `2026` if `!has_dated`).

### 4.3 Patient and source

**Patient:** `present(pat_on)`. If `1`:
1. `flag(has_family)`; if `1`, read `family` from the string pool (max 256 bytes, valid text ≤ 64 Unicode chars).
2. `ng = uni(4, pat_ngiven)`; for each `0..ng`, read `given[i]` from the string pool (max 256 bytes, valid text ≤ 64 chars).
3. `birthDate`: optional `pdate` (`int_im` ctx `6`, `ref_year`).

**Source:** `present(src_on)`. If `1`:
1. Read `name` from the string pool (max 256 bytes, valid text ≤ 64 chars).
2. `flag(has_version)`; if `1`, read `version` from the string pool (max 128 bytes, valid text ≤ 32 chars).

### 4.4 Partial dates (`pdate`)

Used for patient birth dates, condition onsets, and procedure dates:
1. Form symbol in a per-use root-only `Chain`: `4` symbols (`0=none, 1=YYYY, 2=YYYY-MM, 3=YYYY-MM-DD`) when optional, `3` symbols (`1..3`) when required. If `0`, stop.
2. `dy = sint(int_im, yctx, 12, ref_year - year)`; `year = ref_year - dy` (must be in `1900..=2150`).
3. If form ≥ 2: `month = uni(12, month - 1) + 1`.
4. If form == 3: `day = uni(31, day - 1) + 1` (must be a real Gregorian calendar day for `(year, month)`).

### 4.5 Concept references (`Walk::concept`, `Walk::spell_concept`)

Every concept reference passes a `slot_kind` (`0..11`: `0` symptom, `1` medication, `2` escape value / exclusion reason, `3` custom series code, `4` custom coded value, `5` custom interval code/value, `6` custom procedure code, `7` condition, `9` answer escape, `10` component code, `11` component value) and an optional built-in table (`sym_tab`, `med_tab`, `cond_tab`).

**Choice symbol:** `c_choice4` (`4` symbols) when a table applies, else `c_choice3` (`3` symbols), indexed by `slot_kind`:
- **table** (only with table, choice 0): `uni(table.len(), position)`.
- **seen** (choice 1 with table, 0 without): `uni(seen_c.len(), position)` (rejected if `seen_c` is empty).
- **built-in** (choice 2 with table, 1 without): `uni(164, id)`.
- **new** (choice 3 with table, 2 without): spelled out below.

The encoder selects the first applicable choice in the order: `table`, `seen`, `built-in`, `new`. Every referenced concept is appended to `seen_c` if not already present.

**Spelling a new concept:**
1. `sys_choice` (`4` symbols in `c_sys`, context `slot_kind`):
   - `0`: well-known system — `c_wk` (`8` symbols, root-only) indexing `WELL_KNOWN_SYSTEMS`.
   - `1`: previously declared custom system — `uni(decl_sys.len(), index)`.
   - `2`: new custom system — URI string from the string pool (max 255 bytes, valid URI, not well-known, not already declared; appended to `decl_sys`).
   - `3`: text-only `{ text }` concept — text string from the string pool (max 800 bytes, valid text ≤ 128 chars). Spelling ends here.
2. Code (for `sys_choice` in `0..=2`):
   - **SNOMED CT (`sid == 0`):** `part10` bit (`c_sct_part`, root-only: `0` = `"00"`, `1` = `"10"`), then `item = uint(int_im, 0, 50, item - 100) + 100`. Full ID is `item || partition || verhoeff_check` (validated `is_valid_sctid`).
   - **Other systems (`sid != 0`):** `form` (`3` symbols in `c_form`, context `sys_class`: `0` = LOINC, `1` = RxNorm, `2` = other well-known, `3` = declared):
     - `0` (plain numeric matching `0|[1-9][0-9]{0,14}`): `uint(int_im, 1, 50, value)`.
     - `1` (dash-check matching `[1-9][0-9]{0,13}-[0-9]`): `num = uint(int_im, 2, 48, digits - 1) + 1`; `is_luhn` bit (`c_luhn`, root-only); if false, `off = uni(9, (check - luhn + 9) mod 10)` and `check = (luhn + off + 1) mod 10`.
     - `2` (arbitrary FHIR code): string from the string pool (max 512 bytes, validated `is_valid_fhir_code`, ≤ 128 chars).
3. **Escape display and text:** if `!Concepts::is_builtin_display(cid)`:
   - `has_lbl` bit (`c_has_lbl`, context `slot_kind`); if `1`, display string from the string pool (max 800 bytes, valid text ≤ 128 chars).
   - `has_txt` bit (`c_has_text`, context `slot_kind`); if `1`, text string from the string pool (max 800 bytes, valid text ≤ 128 chars).

### 4.6 Conditions, intervals, procedures, and answers

- **Conditions:** `count(0, 15, n)` (≤ 20,000). Per condition: `concept(7, cond_tab)`, `status` (`7` symbols, root-only: `0` none, `1` active, `2` recurrence, `3` relapse, `4` inactive, `5` remission, `6` resolved), optional `pdate` (`int_im` ctx `7`, `end_year`).
- **Intervals (if `has_dated`):** `count(2, 9, n)` (≤ 256). Per interval (starting `prev_s = 0`, `prev_k = 16`):
  - `start = prev_s + uint(int_im, 11, 14, start - prev_s)` (must be `< days`);
  - `kind`: `16` symbols in `k_ch` (context `prev_k`; `0..14` built-in, `15` custom followed by `concept(5, &[])` for code and `concept(5, &[])` for value);
  - `ends_last`: root-only bit (`end == days - 1`); if `0`, `end = start + uint(int_im, 12, 14, end - start)` (must be `< days`).
- **Procedures:** `count(3, 10, n)` (≤ 512). Per procedure: required `pdate` (`int_im` ctx `13`, `ref_year`), `kind` (`14` symbols, root-only; `0..12` built-in, `13` custom followed by `concept(6, &[])`). Procedures with full `YYYY-MM-DD` dates participate in §4.14 times of day.
- **Answers (if `has_dated`):** `count(5, 15, n)` (≤ 20,000). Per answer:
  - Day offset `d`: `uni(days, d)` for `i == 0`; thereafter a root-only `same_day` bit (`d == prev_d`), else `prev_d + 1 + uni(days - prev_d - 1, d - prev_d - 1)`.
  - Question `q`: `7` symbols in `q_ch` (context `prev_q + 1` when `i > 0 && d == prev_d`, else `0`).
  - Value: for numeric questions (`1`, `2`, `5`, `6`), `uni(hi - lo + 1, val - lo)`; for coded questions (`0`, `3`, `4`), `(n_answers + 1)` symbols in a per-question root-only chain, where the last symbol is an escape followed by `concept(9, &[])`.

### 4.7 Built-in per-day series (if `has_dated`)

Each built-in series begins with `present(used)` (if `0`, the series is skipped). Only the **first** entry per day (for sets/medications: each unique concept's first occurrence on that day, in canonical concept order) is coded here; repeats are coded in §4.13.

1. **`bleeding`** — 8-symbol categorical with escape (§4.8; `allow_esc = true`): `0` `no-bleeding`, `1` `flow-none`, `2` `bleeding`, `3` `spotting`, `4` `light`, `5` `moderate`, `6` `heavy`, `7` escape `CodeableConcept` (emitted on `menstrual-flow` `Observation.valueCodeableConcept`; built-in `flow-*` codings without `text` fold canonically to symbols `1`/`3`/`4`/`5`/`6`). After coding `bleeding`, `bleed_act[d]` is set to `0` (unrecorded), `1` (`no-bleeding` or `flow-none`), or `2` (bleeding/flow/escape).
2. **`volume`** — ranged numeric `0..500` (§4.9), using `bleed_act[d]` as its presence activity context.
3. **`pain`** — 11-symbol categorical `0..10` (§4.8; no escape).
4. **`symptoms`** — set series (§4.11; `sym_tab`, slot kind `0`).
5. **`bbt`** — temperature series (§4.10; `is_skin = false`).
6. **`skinTemp`** — temperature series (§4.10; `is_skin = true`).
7. **7 coded series** — categorical with escape (§4.8; `allow_esc = true`):
   `mucus` (`5 + 1`), `ovulationTest` (`4 + 1`), `progesteroneTest` (`3 + 1`), `pregnancyTest` (`3 + 1`), `sex` (`4 + 1`), `mood` (`7 + 1`), `energy` (`4 + 1`).
8. **`sleep`** — ranged numeric `0..1440` (§4.9).
9. **`pill`** — 2-symbol categorical (`0` `taken`, `1` `missed`; §4.8; no escape).
10. **`medications`** — set series with missed status and optional dose (§4.11; `med_tab`, slot kind `1`).

### 4.8 Categorical series (`code_cat_days`)

Uses `rec_ch` (`12` contexts), `val_ch` (`k_syms + 1` contexts, `tree_nodes(k_syms)` nodes), and `new_esc_ch` (root-only). State: `prev = false`, `prev2 = false`, `last_sym = k_syms`, per-series `escapes` list.

For each day `d = 0..days`:
1. Presence bit in `rec_ch` with context `prev + prev2 * 2 + min(day_act[d], 2) * 4`. Update `prev2 = prev; prev = r`. If `0`, continue.
2. Increment `day_act[d]`.
3. Code `sym` (`0..k_syms`) in `val_ch` with context `last_sym`. Update `last_sym = sym`.
4. If `allow_esc && sym == k_syms - 1`:
   - If `escapes` is empty, `is_new = true`; else code `is_new` in `new_esc_ch`.
   - If `is_new`, read `concept(2, &[])` and append to `escapes`; else `uni(escapes.len(), idx)`.

### 4.9 Numeric series and dominant grid (`code_num_series`, `code_dense_num`)

Dominant grid candidates: `NUM_GRIDS = [1, 2, 5, 10, 15, 25, 30, 50, 60, 100]`.

**Grid selection:** when a series has more than one distinct value, the encoder tests `NUM_GRIDS` from index `9` (`100`) down to `1` (`2`) and picks the first `g` for which at least 75% (`hits * 4 >= count * 3`) of values satisfy `(v - v0) % g == 0`; otherwise `g = 1` (index `0`).

**Per-day numeric series (`code_num_series`):**
- Per day `d = 0..days`: presence bit in `rec_ch` with context `prev + prev2 * 2 + min(act, 2) * 4` (where `act` is `bleed_act[d]` for `volume` and `day_act[d]` otherwise). Increment `day_act[d]` when recorded.
- **First recorded value (`v0`):**
  1. `is_const = flag(all values equal v0)`.
  2. `v0`: `uni(hi - lo + 1, v0 - lo)` for ranged series (`volume`, `bbt`, `skinTemp`, `sleep`), or `sint(int_im, 5, 52, v0)` for custom quantity (`sint(int_im, 17, 52, v0)` for `code_dense_num` on quantity components).
  3. If `!is_const`: `gi = uni(10, gidx)` giving `g = NUM_GRIDS[gi]`; if `g > 1`, `all_on_grid = flag(all values lie on grid)` (for `g == 1`, `all_on_grid = true`).
- **Subsequent recorded values (when `!is_const`):**
  State: `last_q = 0`, `ema_q = 0`, `err_last = 0`, `err_ema = 0`, `act_mag = 0`, per-series `on_grid_ch` (root-only), and `res_im` (`8` contexts, `56` max bits).
  1. Predictor: `pred_q = (err_last <= err_ema) ? last_q : ((ema_q + 128) >> 8)`; `pred_v = v0 + pred_q * g`.
  2. Activity context: `ab = min(bitlen(max(act_mag, 0) + 1) - 1, 7)`.
  3. `on_g = all_on_grid ? true : bit(on_grid_ch, 0, (v - v0) % g == 0)`.
  4. If `on_g`:
     - `res = sint(res_im, ab, 52, (v - v0) / g - pred_q)`
     - `q = pred_q + res`, `v = v0 + q * g`
  5. If `!on_g`:
     - `res = sint(res_im, ab, 52, v - pred_v)`
     - `v = pred_v + res`, `q = js_round_div(v - v0, g)` (Euclidean division rounding half toward `+∞`)
  6. Validate `lo <= v <= hi`, then update with `qf = q * 256`:
     - `err_last = err_last - (err_last >> 4) + |qf - last_q * 256|`
     - `err_ema  = err_ema  - (err_ema  >> 4) + |qf - ema_q|`
     - `last_q = q`
     - `ema_q += (qf - ema_q) >> 3`
     - `act_mag += (min(|res|, 2^20) * 16 - act_mag) >> 3`

`code_dense_num` uses the exact same `is_const`, `v0`, dominant grid, `on_g`, and 2-candidate residual coder over a dense slice of `n` already-known-present values (used for quantity components in §4.12).

### 4.10 Temperature series and exclusion coding (`walk_temp_builtin`, `code_temp_excl`)

1. `present(used)`. If `0`, stop.
2. If `skinTemp`: `skin_abs = flag(absolute)` (`0` = deviation, `1` = absolute).
3. `degf = flag(degF)` (`0` = `Cel`, `1` = `[degF]`).
4. `has_any_excl = flag(any reading in series has excluded == true)`.
5. Value bounds `(lo, hi)` in hundredths:
   - `bbt`: `Cel` `3400..4200`, `[degF]` `9300..10760`;
   - `skinTemp` deviation: `Cel` `-500..500`, `[degF]` `-900..900`;
   - `skinTemp` absolute: `Cel` `2500..4000`, `[degF]` `7700..10400`.
6. Code first-of-day temperature values via `code_num_series` (ranged).
7. **Exclusions:** if `has_any_excl == 1`, for each day `d` with a recorded reading in ascending day order, call `code_temp_excl`:
   - `ex = bit(excl_ch, 0, excluded)` (shared chain, context `0`). If `0`, not excluded.
   - `has_r = bit(excl_has_r_ch, 0, has_reason)` (root-only). If `0`, excluded with no reason.
   - `sym = sym(excl_r_ch, 0, 9, reason_sym)` (root-only, `9` symbols): `0..7` select `EXCLUDE_REASON_NAMES` (`fever`, `alcohol`, `poor-sleep`, `late-wake`, `travel`, `stress`, `medication`, `other`); `8` is an escape followed by `concept(2, &[])`.

### 4.11 Set series and medication doses (`code_set_days`, `code_med_dose`)

Covers `symptoms`, `medications`, and custom `coded` series. Scan width `SCAN = 24`.

- For `medications`: starts with `has_any_dose = flag(any medication entry has a dose)`.
- Per day `d = 0..days`:
  1. Nonempty bit in `rec_ch` (context `prev + prev2 * 2 + min(day_act[d], 2) * 4`). If `0`, reset `prev_state[0..24] = 0` and continue.
  2. Increment `day_act[d]`.
  3. **Scanned slots (`0..min(vocab.len(), 24)`):** for each slot `s`, present bit in `item_ch` (context `(s * 3 + prev_state[s]) * 3 + min(today_cnt, 2)`).
  4. **Known beyond `SCAN` (if `vocab.len() > 24`):** `n_ex = uint(int_im, 14, 15, count)`, then `n_ex` vocabulary indices in strictly increasing order via `gap = uni(vocab.len() - cur_pos, idx - cur_pos)`.
  5. **New concepts introduced today:** `n_new = uint(int_im, 15, 15, count - 1) + 1` if `today_cnt == 0`, else `uint(int_im, 16, 15, count)`. Each coded in canonical order via `concept(slot_kind, table)` and appended to `vocab`.
  6. **Medication status and dose** (immediately after each present item when `is_med`):
     - `missed` bit in `miss_ch` (context `s * 3 + prev_state[s]` for scanned slot `s`, or `72` for extra/new items).
     - If `has_any_dose`, call `code_med_dose`:
       - `has` bit in `dose_has_ch` (context `1` if this medication concept has had a dose earlier, else `0`); if `0`, no dose.
       - If this medication had a previous dose: `same` bit in `dose_same_ch` (root-only); if `1`, reuse that dose.
       - Else if `dose_seen` is non-empty: `is_seen` bit in `dose_seen_ch` (root-only); if `1`, `uni(dose_seen.len(), idx)`.
       - Else spell new dose: UCUM unit from string pool (max 64 bytes, valid unit), `scale = uni(7, scale)`, `val = uint(dose_im, 0, 52, val - 1) + 1` (`1 <= val <= qty_max_for_scale(scale)`). Append to `dose_seen` and record as this medication's last dose.

### 4.12 Custom series (`walk_custom_*`)

`count(6, 6, n_cust)` (`<= 32`). Shared `sh_ch` (`4` symbols, root-only) and `csh_ch` (`3` symbols, root-only). For each series in canonical code order:
1. `code = concept(3, &[])`.
2. `shape = sym(sh_ch, 0, 4, shape)`: `0` = `boolean`, `1` = `coded`, `2` = `quantity`, `3` = `components`.
3. Body (no `used` flag — empty custom series are dropped by normalization):
   - **`boolean`**: `code_cat_days` (`k = 2`, no escape).
   - **`coded`**: `code_set_days` (slot kind `4`, no table).
   - **`quantity`**: UCUM unit from string pool (max 64 bytes), `scale = uni(7, scale)`, then `code_num_series` (unranged, bounds `±qty_max_for_scale(scale)`).
   - **`components`**:
     1. `nc = uni(16, nc - 1) + 1`.
     2. For each component `j = 0..nc` in canonical code order: `concept(10, &[])`, `ksh = sym(csh_ch, 0, 3, shape)` (`0` = `boolean`, `1` = `coded`, `2` = `quantity`); if `quantity`, UCUM unit from string pool (max 64 bytes) and `scale = uni(7, scale)`.
     3. Per-day reading presence across `0..days` via `rec_ch` (`12` contexts), collecting the `nr` recorded days `r_days[0..nr]`.
     4. **Component presence matrix:** for `ri = 0..nr`, for `j = 0..nc`: bit in `pres_ch` (context `j * 3 + prev_st`, where `prev_st` is `0` at `ri == 0`, `1` if present at `ri - 1`, `2` if absent). If `j == nc - 1` and no earlier component was present in reading `ri`, presence is forced `1` and not coded.
     5. **Component values (column-major, `j = 0..nc` across readings where present):**
        - `boolean`: bit in `bch` (`3` contexts: `0` none yet, `1` prev false, `2` prev true).
        - `coded`: first value via `concept(11, &[])`; subsequent via `same_ch` (root-only), then `new_ch` (root-only) → `concept(11, &[])` or `uni(seen.len(), idx)`.
        - `quantity`: `code_dense_num` over the component's present values (`comp_meta[ci][j]` saved for §4.13).

### 4.13 Further entries (`walk_further`, if `has_dated && has_further`)

Iterates over every active series in walk order (`bleeding` through last custom series). Shared chains: `has_ch` (root-only), `more_ch` (`9` contexts), `cat_ex_ch` (`16` contexts, `16` symbols), `num_ex_im` (`4` contexts, `56` max bits), `on_g_ch` (root-only), `miss_ex_ch` (root-only), `cpres_ch` (`32` contexts), `cbool_ch` (`3` contexts).

For each active series:
1. `has_ch` bit: does this series have any further entries? If `0`, next series.
2. For each day `d` that has a first entry in this series (`prev_cnt = 0` initially):
   - Loop while `more_ch` bit (context `min(cnt, 2) * 3 + min(prev_cnt, 2)`) is `1`:
     - **Categorical:** `sym` in `cat_ex_ch` (context `min(prev_sym, 15)`); escape calls `concept(2, &[])`.
     - **Numeric / temperature:** using the series' dominant grid `g`, if `g > 1`, `on_g` bit in `on_g_ch`. If `on_g`, `dq = sint(num_ex_im, 0, 52, (v - prev_v) / g)` and `v = prev_v + dq * g`; else `dv = sint(num_ex_im, 1, 52, v - prev_v)` and `v = prev_v + dv`. For `bbt`/`skinTemp`, follow with `code_temp_excl`.
     - **Set / medications:** `uni(base_cids.len(), idx)` into day `d`'s unique concepts (in canonical concept order); for `medications`, follow with `miss_ex_ch` bit and `code_med_dose`.
     - **Components:** for each `j = 0..nc`, `cpres_ch` bit (context `j * 2 + prev_present`, forced `1` on last component if none present); if present: boolean (`cbool_ch`, `3` contexts), coded (`concept(11, &[])`), or quantity relative to `base = prev_val` (or `comp_meta[ci][j].v0` if absent in previous reading) using `comp_meta[ci][j].g`, `on_g_ch`, and `num_ex_im` ctx `2` (on-grid) or `3` (off-grid).
   - Update `prev_cnt = cnt`.

### 4.14 Times of day (`walk_times`, if `has_times`)

Blocks occur in fixed order: each active per-day series in walk order, then `answers`, then full-date (`YYYY-MM-DD`) `procedures`. Facts in a per-day series block are ordered date-by-date: base entries first (for sets/meds, in canonical concept order), then further entries.

Dominant time grids: `TIME_GRIDS = [1, 5, 10, 15, 30, 60]` (minutes; largest `g` with ≥ 75% of timed facts divisible by `g`).

Per non-empty block:
1. `has_blk_ch` (root-only): any fact timed? If `0`, skip block.
2. `shared_ch` (root-only): every fact in the block has the exact same time and UTC offset?
3. `any_sec_ch` (root-only): any timed fact has non-zero seconds?
4. **If `shared == 1`:** code one time (below, with `g = 1`, `all_g = true`, `all_sec = any_sec`, `pk = 4`, `rc = 0`), apply to every fact in the block, and record its minute in `day_refs[d]` (up to 4 most-recent distinct minutes per day) and its offset in `day_off[d]`.
5. **If `shared == 0`:**
   - If `any_sec`: `all_sec = bit(all_sec_ch, 0, every timed fact has sec != 0)`.
   - `gi = uni(6, gidx)` selecting `g = TIME_GRIDS[gi]`; if `g > 1`, `all_g = flag(all timed minutes divisible by g)` (else `true`).
   - Per-class state (`rc = 0` for the first fact of a day in the block, `rc = 1` for later facts on the same day): `prev_min[0..2] = None`, `habit[0..2] = None`, `pk = 4`, `ph = 2`.
   - For each fact:
     - When `rc == 0`, flush pending minutes from the previous day into `day_refs`.
     - `h = bit(fact_has_ch, ph, has_time)`; `ph = h`. If `0`, continue.
     - Code one time (below), update `prev_min[rc] = Some(min)`, update circular habit `habit[rc] = (hb + ((wrap_delta_1440(min, hb) + 2) >> 2) + 1440) % 1440` (or `min` on first sample), set `pk = kind`, and queue `min` for `day_refs`.

**Coding one time (`code_one_time!`):**
- `wrap_delta_1440(m, r)` returns the signed circular difference `(m - r)` wrapped into `[-720, +719]`.
- `h_eff`: `habit[rc]`, snapped to the nearest multiple of `g` (mod 1440) when `all_g && g > 1`.
- `kind` (`4` symbols in `kind_ch`, context `pk * 2 + rc`):
  - `0` (**day reference**): equals one of the day's earlier-block references (`day_refs[d]`, up to 4); if `nr > 1`, `uni(nr, pos)`.
  - `1` (**previous**): equals `prev_min[rc]`.
  - `2` (**near habit**, `|wrap_delta_1440(min, h_eff)| <= 60`): if `!all_g && g > 1`, `on_g` bit in `on_g_ch`; `step = on_g ? g : 1`; `neg` bit in `near_sign_ch`; `mag = uint(near_im, on_g ? 0 : 1, 7, |dh / step|)`; `sd = (neg ? -mag : mag) * step` (rejected if `|sd| > 60`); `min = (h_eff + sd + 1440) % 1440`.
  - `3` (**uniform**): if `!all_g && g > 1`, `on_g` bit in `on_g_ch`; if `on_g`, `uni(1440 / g, min / g) * g`, else `uni(1440, min)`.
  The encoder picks the first applicable kind (`0`, `1`, `2`, `3`).
- **Seconds:** when `any_sec`, if `!all_sec` code `hs` in `fact_sec_ch` (root-only); if `hs`, `uni(59, sec - 1) + 1`, else `0`.
- **UTC offset:** predicted offset `p_off` is `day_off[k]` for the largest `k <= rd` with a coded offset, falling back to `last_off`. If `p_off >= 0`, code `same` in `off_same_ch` (root-only); if `0` (or no prediction), `unpack_off(uni(119, pack_off(off_idx)))`. Updates `day_off[rd]` and `last_off`.

---

## 5. Limits, modes, bounds, and diagnostics

### 5.1 Encoder refusals

| Condition | Status |
|---|---|
| Invalid closed FHIR R4 card-contents JSON or profile/validation error | `MALFORMED` |
| Encoded codec input exceeds `4,096` bytes | `LIMIT` |

### 5.2 Modelled vs. plain mode

The first range-coder bit selects `0` = modelled or `1` = plain. In plain mode, every adaptive `Chain` decision is coded at `p0 = 32768`, while `uni` decisions keep their exact probabilities. The encoder runs both passes (reusing the encoded string pool) and emits the shorter payload (ties choose modelled). Thus no payload is ever longer than its plain encoding.

### 5.3 Hard bounds and safety

| Bound | Limit |
|---|---:|
| Codec input payload | `4,096` B |
| DEFLATE string-pool decode buffer | `512` KiB |
| Date span (`days`) | `10,000` days |
| Total facts | `20,000` |
| Custom series | `32` |
| Components per reading | `16` |
| Intervals | `256` |
| Procedures | `512` |
| Distinct escape labels (displays, coded texts, text-only concepts) | `512` |
| WASM linear memory ceiling | Host runtime policy (no hardcoded `--max-memory` protocol limit in `cycle-log.wasm`; `cycle-log-tools.wasm` retains `1,024` pages / `64` MiB) |

Every loop is bounded by model limits, every count is checked immediately on decode, JSON parsing uses an explicit bounded stack, and the panic handler references an undefined external symbol so any surviving panic fails linking.

### 5.4 Tools module exports (`cycle-log-tools.wasm`)

In addition to the standard codec exports, `cycle-log-tools.wasm` exports four diagnostic functions (`rust/tools/src/lib.rs`):
- `cy_trace(card)`: decodes, verifies canonicality, and returns JSON with `bytes`, `symbols`, `categories` (27 categories: 25 model sections plus `declarations` and `stringPool`), `modelledBits256`, `cardBits256`, `terminationBits256`, `mode`, `poolBytes`, `poolMode`, `poolRawBytes`, `poolStrings`, `decisions`, and `work`.
- `cy_cost(input, is_model)`: returns `card`, `work`, `decisions`, `facts`, `bundleBytes`, `memoryBytes`, and `estInstructions = 5_000_000 + 9_500 * work + 8 * bundleBytes + 12_000 * facts`.
- `cy_sizes(model)`: returns `modelled`, `plain`, and `decisions` (with a `65,536`-byte cap so oversized models can still be measured).
- `cy_encode_mode(model, plain)`: encodes in a forced mode for testing canonical rejection of non-optimal modes.

---

## 6. Checked test vectors

Normative wire examples are committed as machine-verified test vectors in `vectors/` and verified on every `bun run docs:check` run (see [README.md](README.md#measured-sizes) for auto-generated payload and card sizes across all 20 sample records):

- [vectors/minimal.json](vectors/minimal.json) — Bleeding-only log, empty string pool (`0x00`), modelled stream, exact decoded card-contents parity.
- [vectors/copper-iud.json](vectors/copper-iud.json) — Patient identity, BBT, flow, symptoms, intervals, and procedure with static Huffman string pool.
- [vectors/offline-displays.json](vectors/offline-displays.json) — SNOMED CT / RxNorm escapes with inline `display` and `text` using the 32 KiB preset-dictionary DEFLATE string pool.
- [vectors/shlink-only.json](vectors/shlink-only.json) — Standalone embedded SMART Health Link (`{ shlink }`, lead byte `0xC0`).
