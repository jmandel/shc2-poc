# `dental-chart` Wire Format

> Standing: Normative · Wire format

This document specifies the canonical binary payload encoded by `shc_encode` and decoded by `shc_decode` for `dental-chart` (source: `rust/core/src/codec.rs`, `rc.rs`, `tooth.rs`, `model.rs`, `util.rs`).

## 1. Top-Level Layout & Bounds

Every valid `dental-chart` codec input is a non-empty byte sequence of length `1..=4096` bytes (`0` bytes returns `MALFORMED`; `> 4096` bytes returns `LIMIT`):

```text
[version: 1 byte (0x01)][strpool section][range-coded bitstream]
```

### Version Byte (Byte 0)

| Byte 0 | Interpretation |
|---|---|
| `0x00` | `MALFORMED` |
| `0x01` | Format version 1 |
| `0x02..=0xFF` | `UNSUPPORTED` |

### Bounded Dimensions

| Field | Valid Range |
|---|---|
| `examDate` | `2000-01-01..=2099-12-31` (`0..=36524` days since `2000-01-01`) |
| `patient.birthDate` | `1900-01-01..=2099-12-31` (`0..=73049` days since `1900-01-01`) |
| `patient.family` | `1..=64` UTF-8 bytes |
| `patient.given` | `1..=4` strings, each `1..=48` UTF-8 bytes |
| `provider.name` | `1..=80` UTF-8 bytes |
| `note` | `1..=128` UTF-8 bytes |
| `teeth` | `0..=32` unique Universal tooth numbers `1..=32` |
| `probingMm` | 6 integers in `0..=15` mm (only on `present` or `implant`) |
| `marginMm` | 6 integers in `-10..=+10` mm (only on `present` or `implant`) |
| `bop` | 6 booleans (only on `present` or `implant`) |
| `mobility`, `furcation` | `0..=3` (only on `present` or `implant`) |
| `caries` | non-empty subset of `{M, O, D, B, L}` (only on `present` or `root-tip`) |
| `restorations` | `1..=6` entries sorted canonically by `(kind, surfaces_mask)` (forbidden on `unerupted`) |
| Uncompressed string pool | `<= 512` bytes |

## 2. String Pool Section (`shc2-codec-kit::strpool`)

Immediately after Byte 0 is a byte-aligned `shc2-codec-kit::strpool` section using profile `PoolProfile::Deflate8k` (`MAX_POOL_RAW = 512` bytes):

- `0x00`: empty pool (`0` strings).
- Non-empty lead byte `(mode << 6) | low6`: `mode = 0` (raw `\0`-terminated UTF-8), `mode = 1` (static order-0 canonical Huffman, 257 symbols, MSB-first), `mode = 2` (RFC 1951 raw DEFLATE + 8 KiB clinical dict), `mode = 3` (`UNSUPPORTED`). `low6 == 0` with `mode != 0` returns `MALFORMED`; `low6 == 63` is followed by canonical ULEB128 `extra` (`len = 63 + extra`).

Strings are pushed and pulled sequentially in exact canonical order (each non-empty valid UTF-8 with no NUL or control bytes `< 0x20` other than `\t`, `\n`, `\r`):

1. `patient.family` (when `has_family == true`)
2. `patient.given[0..given_count]`
3. `provider.name` (when `has_provider == true`)
4. `note` (when `has_note == true`)

After decoding section 1 (Metadata), `pool.finish()` rejects any unconsumed trailing strings as `MALFORMED`.

## 3. Binary Range Coder Primitives (`rc.rs`)

The structured body is coded by a 16-bit-probability binary range coder (`PROB_ONE = 65536`, `TOP = 1 << 24`, initial `range = 0xFFFF_FFFF`, leading carry byte suppressed, trailing-zero-trimmed flush `nz`; initial decoder `code == 0xFFFF_FFFF` returns `MALFORMED`):

- **`bit(p0)`:** `p0` clamped to `1..=65535`; `bound = (range >> 16) * p0`.
- **`uniform(val, count)`:** binary search over `[lo, hi)` starting at `[0, count)` with `mid = lo + (hi - lo) / 2` and `p0 = ((mid - lo) * 65536) / (hi - lo)`.
- **`BitModel(p0)`:** adaptive binary probability updated with shift `s` (`p += (65536 - p) >> s` on `0`; `p -= p >> s` on `1`), clamped to `64..=65472`.
- **`FreqModel<N>` (`enc_range` / `dec_range` over `[lo, hi)`):** recursive midpoint binary split weighted by subrange frequency sums, then increments `freq[sym] += step`; when `sum(freq) >= 16384`, halves every entry via `max(1, (f + 1) >> 1)`.

## 4. Range-Coded Bitstream Sections

All models initialize with the fixed priors in `Models::new()` (`codec.rs`).

### 4.1 Metadata

1. `exam_date_days`: `uniform(val, 36525)`.
2. `has_family`: `bit(8192)` (pulls `family` from pool if `true`).
3. `given_count`: `uniform(val, 5)` (`0..=4`; pulls `given_count` strings from pool).
4. `has_birth_date`: `bit(8192)`; if `true`, `birth_date_days`: `uniform(val, 73050)`.
5. `has_provider`: `bit(16384)` (pulls `provider` from pool if `true`).
6. `has_note`: `bit(24576)` (pulls `note` from pool if `true`).

### 4.2 32-Tooth Status Vector

Status codes: `0 = omitted`, `1 = present`, `2 = missing`, `3 = implant`, `4 = unerupted`, `5 = root-tip`.

1. `all_32`: `bit(12000)` (`true` iff all 32 teeth are non-omitted).
2. For `i = 0..32` (Universal `#1..#32`): select context `ctx = 1` for wisdom teeth (`#1, #16, #17, #32`) and `0` otherwise; code `status` with `models.status[ctx]` (`step = 6`) restricted to `[all_32 ? 1 : 0, 6)`.
   - Priors: regular `[4, 96, 8, 4, 2, 2]`, wisdom `[4, 36, 48, 2, 8, 2]`.

### 4.3 Feature Presence Modes

Let `eligible_probe` be the count of teeth with status `present` or `implant`.

- If `eligible_probe > 0`:
  1. `pmode = uniform(val, 3)`: `0` = none, `1` = all eligible teeth have probing, `2` = per-eligible-tooth `BitModel(16384, shift=4)`.
  2. `mmode = uniform(val, 3)`: `0` = none, `1` = identical mask to probing (requires `have_probe > 0`), `2` = per-eligible-tooth `BitModel(32768, shift=4)`.
  3. `bmode = uniform(val, 3)`: `0` = none, `1` = identical mask to probing (requires `have_probe > 0`), `2` = per-eligible-tooth `BitModel(16384, shift=4)`.
  4. `any_mob`: `bit(48000)`; `any_furc`: `bit(48000)`.
- Always: `any_caries`: `bit(40000)`; `any_rest`: `bit(24000)`.

### 4.4 2D Spatial Arch Walk (`ARCH_WALK`, 192 Sites)

Site indices within `[MB, B, DB, ML, L, DL]` are `0..5`. Mid-surface sites (`is_mid = true`) are `1` (`B`) and `4` (`L`); interproximal sites are `0, 2, 3, 5`. The 192-site walk visits:

1. **Maxillary Buccal (`#1→#16`):** Q1 (`#1..#8`) `DB→B→MB`; Q2 (`#9..#16`) `MB→B→DB`. (`arch_start = true` at `#1 DB`.)
2. **Maxillary Lingual (`#16→#1`):** Q2 (`#16..#9`) `DL→L→ML`; Q1 (`#8..#1`) `ML→L→DL`.
3. **Mandibular Buccal (`#17→#32`):** Q3 (`#17..#24`) `DB→B→MB`; Q4 (`#25..#32`) `MB→B→DB`. (`arch_start = true` at `#17 DB`.)
4. **Mandibular Lingual (`#32→#17`):** Q4 (`#32..#25`) `DL→L→ML`; Q3 (`#24..#17`) `ML→L→DL`.

Transition context `transition_ctx(prev_mid, cur_mid)`: `0` at arch start or interprox→interprox, `1` for interprox→mid, `2` for mid→interprox.

### 4.5 Probing Depths, Gingival Margins, and BOP

1. **Probing depths (if `have_probe > 0`):** walk `ARCH_WALK` skipping teeth with `!has_probing`. At each `arch_start`, reset `prev = 2, have_prev = false`. For value `val ∈ 0..=15`, code `sym = val - prev + 15` using `probe_delta[ctx]` (`FreqModel<31>`, `step = 8`) truncated to exact legal range `[15 - prev, 31 - prev)`.
2. **Gingival margins (if `have_margin > 0`):** walk `ARCH_WALK` skipping teeth with `!has_margin`. At each `arch_start`, reset `prev = 0, have_prev = false`. For value `val ∈ -10..=+10`, code `sym = val - prev + 20` using `margin_delta[ctx]` (`FreqModel<41>`, `step = 8`) truncated to exact legal range `[10 - prev, 31 - prev)`.
3. **BOP (if `have_bop > 0`):** walk `ARCH_WALK` skipping teeth with `!has_bop`. At each `arch_start`, reset `prev_bop = false`. Using `mm = t.has_probing ? t.probing[site] : 3`, `bucket = (mm <= 3 ? 0 : mm <= 5 ? 1 : 2)`, and `ctx = bucket * 2 + (prev_bop ? 1 : 0)`, code the site's BOP bit with `models.bop[ctx]` (`shift = 4`, priors `[60000, 48000, 40000, 26000, 18000, 10000]`).

### 4.6 Mobility, Furcation, Caries, and Restorations

All loops iterate `i = 0..32` in Universal tooth order:

1. **Mobility (if `any_mob`):** for each `present`/`implant` tooth, code `mobility` (`0 = omitted`, `1..=4 = grade 0..=3`) via `models.mobility` (`FreqModel<5>`, `step = 6`, prior `[64, 4, 16, 12, 4]`).
2. **Furcation (if `any_furc`):** for each `present`/`implant` tooth, select `ctx = 1` for multi-rooted teeth (`#1–3, #5, #12, #14–19, #30–32`) else `0`; code `furcation` (`0 = omitted`, `1..=4 = grade 0..=3`) via `models.furcation[ctx]` (`FreqModel<5>`, `step = 6`).
3. **Caries (if `any_caries`):** for each `present`/`root-tip` tooth, code `caries_present` (`BitModel(54000, shift=4)`). If true, code the non-zero 5-bit surface mask (`bit0=M, bit1=O, bit2=D, bit3=B, bit4=L`) with `caries_surf[0..5]` (`shift = 4`); if bits `0..3` are all `0`, bit `4` (`L`) is implied `1` in 0 bits.
4. **Restorations (if `any_rest`):** for each tooth with status `present`, `implant`, `missing`, or `root-tip`:
   - Code `rest_count` (`0..=6`) via `models.rest_count` (`FreqModel<7>`, `step = 6`).
   - Context `kctx = (status == missing) ? 0 : 1`. For each restoration in canonical sorted order (`(kind, surfaces)` non-decreasing; out-of-order returns `MALFORMED`):
     - Code `kind` (`0=amalgam`, `1=composite`, `2=crown`, `3=veneer`, `4=pontic`, `5=root-canal`, `6=sealant`) via `models.rest_kind[kctx]` (`FreqModel<7>`, `step = 6`).
     - Code `has_surfaces` via `models.rest_has_surf[kind]` (`shift = 4`).
     - If `has_surfaces`, code non-zero 5-bit surface mask via `models.rest_surf[0..5]` (omitting bit `4` when bits `0..3 == 0`).

## 5. Canonicality

After decoding the `Chart`, `shc_decode` re-encodes it with `encode_chart` and verifies exact byte equality with the input. Any non-optimal string pool mode, non-canonical presence mode, unsorted restorations, or non-minimal range-coder flush returns `MALFORMED`.

## 6. Test Vectors

Checked test vectors exercising full periodontal/restorative exams and malformed/unsupported rejections live in [`vectors/`](./vectors/):

- [`vectors/minimal-exam.json`](./vectors/minimal-exam.json)
- [`vectors/negative-cases.json`](./vectors/negative-cases.json)
