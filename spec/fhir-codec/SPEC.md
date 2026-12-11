# FHIR Codec & Packs Specification (`fhir` · `SH2` / `MKV1`)

**Status**: Draft v1.0 (Normative)
**Scope**: Content-addressed Pack store (`MKV1`), canonical object formats, deterministic range coder, unified columnar FHIR R4/R5/R6 codec (`fhir`, registered ID `2`), and permissionless extensibility model.

---

## 1. Design Principles

1. **One Fixed Domain-Agnostic Engine**: A single small, deterministic codec (`fhir`, registered ID `2`) decodes any FHIR bundle using only content-addressed read-only Pack objects resolved from a SHA-256 manifest digest. The engine contains **zero domain-specific branches, clinical constants, or IG URLs**.
2. **100% Lossless Round-Trip by Construction**: Every projection, dictionary lookup, table rule, numeric predictor, or declarative view is backed by a lossless residual or `structural_diff` / `apply_patch` fallback. Unknown resource types, unknown elements, arbitrary JSON types, and non-conforming extensions round-trip identically.
3. **Single-Coder Architecture (Zero Brotli on Cards, Asymmetric Decoder-Only Profile)**:
   - **One unified entropy coder**: A single 32-bit carryless range coder (`RangeEncoder` / `RangeDecoder`) encodes **every byte of a card**: Dremel columnar structure (`HierKt`, `AdaptiveModel`, `BitModel`), numeric/calendar/spatial residuals (`IntModel`), AND Pass-1-warmed Order-0..5 adaptive PPMD text (`TextPpm`) optionally blended with an immutable public-lexicon static prior (`TextModelObj`, `kind = 8`).
   - **Zero Brotli on card payloads**: Card payloads contain zero Brotli framing or external dictionary dependencies. Brotli decompression (`brotli-decompressor`) is used solely for unpacking compressed `MKV1` pack objects (`encoding = 1`), and even `shc2-merkle-encode.wasm` needs zero Brotli compressor!
   - **Asymmetric Decoder Profile**: The wire format and decoder semantics are normative; encoder search heuristics (`view_strip`, `structural_diff`, predictor dry-run gates) are informative and optional (`encode` feature).
4. **Canonical Content Addressing**: Every external knowledge object (schema, manifest, terminology vocab, statistical prior, relational table, declarative view, public-lexicon text model) is encoded in a deterministic binary envelope and addressed by `SHA-256(raw_object_bytes)`.
5. **Pure Static Declarative Views (ZERO Expression Language in v1)**: Declarative `view` objects contain **no expression language, no DAG interpreter, no loops, and no Turing-complete constructs** — only finite static lookup tables, typed indexed column projections (`indexedTables`), template substitution, and `structural_diff` / `apply_patch`.

---

## 2. Content-Addressed Merkle Object Store

### 2.1 Binary Object Envelope (`objects/<sha256_hex>.bin`)

Every content-addressed object is an immutable byte sequence stored under `objects/<lowercase-hex-sha256>.bin`. The object digest is `SHA-256` over the **entire** envelope bytes:

```text
Offset  Size  Field     Description
0       4     magic     ASCII "MKV1" (0x4D 0x4B 0x56 0x31)
4       1     version   0x01
5       1     kind      ObjectKind u8 (1..=8)
6       1     encoding  PayloadEncoding u8 (0 = raw payload, 1 = Brotli-compressed payload)
7       N     payload   Encoded object body
```

**Object Kinds (`kind`)**:

| `kind` | Name | Payload Format (after optional Brotli decode) |
|---:|---|---|
| `1` | `manifest` | Canonical RFC 8949 CBOR map (`ManifestObj`) |
| `2` | `schema` | Canonical RFC 8949 CBOR map (`SchemaObj`) |
| `3` | `vocab` | Canonical RFC 8949 CBOR map (`VocabObj`) |
| `4` | `prior` | Canonical RFC 8949 CBOR map (`PriorObj`) |
| `5` | `table` | Canonical RFC 8949 CBOR map (`TableObj`) |
| `6` | `view` | Canonical RFC 8949 CBOR map (`ViewObj`) |
| `7` | `dict` | Legacy raw dictionary bytes (reserved; superseded by `text_model`) |
| `8` | `text_model` | Immutable public-lexicon Order-0..3 PPM prior (`TM01` binary format, `StaticTextModel`) |

Decoders MUST verify `SHA-256(raw_bytes) == expected_hash` before trusting any object loaded from disk or network.

### 2.2 Canonical RFC 8949 CBOR Rules

All CBOR object payloads (`kind` 1..=6) MUST conform to RFC 8949 Section 4.2 (Core Deterministic Encoding):
- Shortest integer argument encoding (`0..=23` inline, then `u8`, `u16`, `u32`, `u64` big-endian).
- Definite-length arrays, maps, byte strings, and UTF-8 text strings only (no indefinite-length items).
- Map keys sorted in **bytewise lexicographic order of their deterministic CBOR encodings** (RFC 8949 §4.2.1).
- Floats encoded in IEEE 754 `f64` (major 7, ai 27) only when non-integer; exact integers use major 0 (unsigned) or major 1 (negative).
- Optional fields omitted (`None`) or empty default collections omitted when canonicalizing structs so identical logical objects produce identical SHA-256 digests.

---

## 3. Object Schemas & Flat Runtime Resolution

### 3.1 `manifest` (`kind = 1`, Flat Self-Contained Runtime Manifest)

```json
{
  "id": "example-domain-v1",
  "schema": "<optional-64-char-hex-sha256>",
  "text_model": "<optional-64-char-hex-sha256>",
  "vocab": ["<sha256>", "..."],
  "prior": ["<sha256>", "..."],
  "table": ["<sha256>", "..."],
  "view": ["<sha256>", "..."]
}
```

**Single-Hop Flat Resolution (`resolve_manifest`)**:
Runtime `ManifestObj` objects contain **no `inherits` field** — build-time pack compilers compose layers into ONE flat, self-contained ordered manifest per domain/release. Runtime resolution performs a single hop over the explicit child hashes with automatic client-side hash-cache deduplication (zero DAG recursion, zero cycle/diamond complexity):
- `schema`: optional SHA-256 of the `SchemaObj`.
- `text_model`: optional SHA-256 of the shared public-lexicon `TextModelObj` (`kind = 8`, `TM01` Order-0..3 n-gram prior compiled strictly from official public spec/terminology assets).
- `vocab`: **append-only** ordered list of `VocabObj` SHA-256 hashes (deduplicated preserving first-seen order). Atomic per-`CodeSystem` vocabs and append-only delta chunks stack cleanly in order.
- `prior`: ordered list of `PriorObj` SHA-256 hashes merged left-to-right (**last-wins** per scalar/map key; **append-only** deduplicated for `text_dict_chunks`, `series_predictors`, `neighbor_predictors`, and `hot_ordinals`).
- `table`: ordered list of `TableObj` SHA-256 hashes merged left-to-right (**last-wins** per table name and per rule `id`).
- `view`: ordered list of `ViewObj` SHA-256 hashes merged left-to-right (**last-wins** per profile `id`, merging top-level profile sections when overriding an existing profile `id`).

### 3.2 `schema` (`kind = 2`)

Clean, self-contained FHIR schema object:
- `id`: string identifier (e.g., `"fhir-r4-core-v1"`).
- `fhir_version`: string (`"R4"`, `"R5"`, etc.).
- `primitives`: ordered list of primitive type names (`["boolean", "integer", "string", ...]`).
- `url_prefixes`: ordered list of universal spec URL prefixes (e.g., `"http://hl7.org/fhir/StructureDefinition/"`).
- `valuesets`: list of `{ "codes": ["code1", "code2", ...] }` (indexed by `vs_idx: u16`).
- `types`: list of `FhirTypeDef`:
  - `name`: type name (e.g., `"Observation"`, `"Quantity"`, `"Observation.component"`).
  - `kind`: `1 = Resource`, `2 = Complex`, `3 = Backbone`.
  - `elements`: ordered list of `FhirElemDef` (with the 8 canonical FHIR boilerplate fields `id, meta, implicitRules, language, text, contained, extension, modifierExtension` ordered last):
    - `name`: element name (for choice types `value[x]`, base stem `"value"`).
    - `flags`: bitmask (`0x01 = is_array`, `0x02 = is_choice`, `0x04 = has_vs`, `0x08 = is_boilerplate`).
    - `types`: list of target FHIR type names (1 element for single-type, `>= 1` for choice types).
    - `vs_idx`: optional index into `valuesets` for required/extensible code bindings.

### 3.3 `vocab` (`kind = 3`)

Append-only terminology pack with front-coded sorted concept tables and optional Zipf hot-weights:
- `id`: string identifier.
- `exact_uris`: ordered list of full system/profile URIs.
- `url_prefixes`: ordered list of URI prefixes.
- `systems`: list of versioned `VocabSystem` CBOR maps (`{ "uri": text, "release_version"?: text, "edition"?: text, "count": uint, "data": bytes }`):
  - `release_version` (optional): canonical terminology release version string (e.g., `"2.78"`, `"http://snomed.info/sct/900000000000207008/version/20250101"`).
  - `edition` (optional): terminology edition identifier (e.g., `"intl"`, `"us"`, `"gps"`).
  - `data` is a deterministic front-coded sorted byte stream:
    `[uvarint count]` followed by `count` entries sorted bytewise by `code`, each:
    `[uvarint prefix_len][uvarint suffix_len][suffix utf8 bytes][uvarint pt_len][pt utf8 bytes][u8 fsn_mode][fsn data]`
    - `prefix_len` bytes are copied from the immediately preceding entry's `code`.
    - `fsn_mode = 0`: no FSN (`0` extra bytes).
    - `fsn_mode = 1`: full FSN (`[uvarint len][utf8 bytes]`).
    - `fsn_mode = 2`: SNOMED hierarchy tag (`[u8 tag_idx]`, expanding to `"{pt} ({SNOMED_TAGS[tag_idx]})"`).
- `hot_weights`: map `system_uri -> { code -> u16 weight }` (up to 510 hottest codes per system coded via static Tier-0 cumulative frequencies, ~5–9 bits/code).
- `hot_lists`: map `system_uri -> [code, ...]` (optional string-keyed Tier-1 Zipf overflow list; for large Tier-1 lists prefer compact ordinal `PriorObj.hot_ordinals` below).

**Append-Only Multi-Chunk Stacking**: When multiple `vocab` objects in `manifest.vocab[]` define concepts for the same `system_uri` (e.g., `[snomed-gps, snomed-int-delta]` or `[rxnorm-base, rxnorm-delta]`), segments stack in manifest order with cumulative `base_ordinal` (`segment[0]` owns global ordinals `0..N0-1`, `segment[1]` owns `N0..N0+N1-1`, etc.). Appending a delta chunk NEVER shifts existing base ordinals. A code lookup returns `(segment_idx, in_segment_ordinal)`.

**Reversible Display Transforms & `Coding.version` (`version_mode`)**:
Each `Coding` fast-path emits `display_mode` (`0..8`) followed by `version_mode` (adaptive 3-symbol model initialized `[500, 16, 4]`):
- `display_mode`: `0` absent, `1` exact `pt`, `2` lowercase `pt`, `3` cap-first `pt`, `4` lower-first `pt`, `5` exact `fsn`, `6` `pt + " (" + SNOMED_TAGS[tag_idx] + ")"`, `7` case-flip bitmask, `8` literal string in `sText`.
- `version_mode`: `0` = `Coding.version` omitted, `1` = `Coding.version` equals the matched chunk's `release_version` (**0 extra bytes**), `2` = explicit custom `Coding.version` string in `sText`.

### 3.4 `prior` (`kind = 4`, Pure Inert Statistics)

Removing, altering, or ignoring a `prior` object **NEVER** changes decoded JSON — it affects only compressed bitrate.
- `id`: string identifier.
- `presence_p0`: map `ctx_key -> u16` (`[64..=65472]`, initial `P(bit=0)` in fixed-point `/ 65536`).
- `enum_weights`: map `path -> { value_str -> u16 weight }`.
- `markov_2level`: map `ctx_key -> { "00"|"01"|"10"|"11" -> [c0: u16, c1: u16] }`.
- `numeric_hints`: map `path -> { lo: i64, hi: i64, grid: i64 }`.
- `series_predictors`: list of `{ name, terms: [(ref_idx, weight)], divisor, rounding }` for multi-column linear prediction (`mcol_linear`).
- `calendar_grid`: optional `CalendarGridPrior` (`enabled`, `max_span_days`, `periodic_lag`, `periodic_window`, `cohort_priors` with `cond_on_cohort`, `kt_init`, `daily_set_mode`).
- `neighbor_predictors`: list of `NeighborPredictor` (`id`, `matrix_name`, `length`, `order_perm`, `reset_indices`, `neighbors`, `cond_col_ge`, `kt_init`).
- `text_dict_chunks`: list of UTF-8 dictionary strings appended to the Brotli preset dictionary.
- `hot_ordinals`: map `system_uri -> bytes` encoding ranked/sorted global `u32` ordinals in `CompiledVocab` for compact Tier-1 hot-lists (~2–10 KiB instead of 80+ KiB of ASCII code strings):
  - Byte `0` = `mode` (`0` = sorted ascending delta-uvarints `ord[0], ord[i] - ord[i-1]`, `1` = raw ranked uvarints), followed by `[uvarint len]` and `len` uvarints.

### 3.5 `table` (`kind = 5`, Pure Static Relational Maps)

- `id`: string identifier.
- `tables`: map `table_name -> { key_str -> JSON value (row object or scalar) }`.
- `table_rules`: list of bijective substitution rules (`id`, `target_type` e.g. `"CodeableConcept"` / `"Coding"`, `table`, `key_order`, `template` with `{{field}}` interpolation). When active (`A3`/`A4`), matching FHIR objects encode as a 1-bit hit + table row index in `sArith`.

### 3.6 `view` (`kind = 6`, Pure Static Declarative Projection — Zero Expression Language)

A `ViewObj` contains `profiles: Vec<ViewProfile>`. At encode time (informative), the encoder selects the first matching profile (or none), emits its 1-based index (or `0` for none) in `sArith`, and runs `view_strip`. At decode time (normative), the decoder reads the profile index and runs the deterministic inverse `view_reconstruct`.

Each `ViewProfile` supports only pure static declarative primitives (zero expression language or DAG evaluator):
- `id`: profile identifier.
- `match_rule`: match by `bundle_profile`, `any_entry_profile`, `any_entry_code`, or `always`.
- `roles`: named resource roles (`patient`, `composition`, `device`, etc.) with `resource_type` and `default_ref`.
- `entry_sort`: canonical deterministic entry sorting (`rt_buckets`, `date_paths`, `rank_table`, `date_prefix_len`, `code_tie_table`, `numeric_code_systems`, `time_before_code_types`). Small bundles (`<= 32` entries) may store an explicit `entry_perm`; larger bundles use lossless Canonical Order Elision (`order_mode` 1..6) verified via `canon_eq` in `engine.rs`. When `view_strip` strips entries from a `resource:0..N-1` bundle with empty `entry_perm`, it sets `renumbered_full_urls = true`, renumbers remaining entries to `resource:0..M-1` for compact coding, and restores `resource:0..N-1` on `view_reconstruct`.
- `indexedTables` (`IndexedTableDef`): ONE unified indexed table/matrix projection over a finite ordered key list (`table`, `keys`, `sharedFields`, `layers: Vec<IndexedLayerDef>`). Each `IndexedLayerDef` specifies `selector`, `keyExtract`, `sparse: bool` (false = dense key-presence bitmap over `keys`, true = sparse `(key_idx, col values)` rows), `sites: usize` (number of sites per key for matrix columns), `template`, and `columns: Vec<TableColDef>`, where each column has one of 5 uniform kinds:
  - `"enum"`: finite categorical value per row (from `values` or `table` keys, optional `defaultValue`), binding `{{name}}`, `{{name}_code}`, and `{{name}_row}`.
  - `"int_matrix"`: `keys.len() × sites` integer matrix (`siteCodes`, `componentCode`, `scale`, `optional`) coded via `code_spatial_int_matrix` (using optional `neighbor_predictor`), binding `sites[s][name]` and `{{name}_{s}}`.
  - `"bool_matrix"`: `keys.len() × sites` boolean matrix (`siteCodes`, `componentCode`, `optional`) coded via `code_spatial_bool_matrix` (optionally conditioned on a paired `int_matrix` via `cond_col_ge`), binding `sites[s][name]` and `{{name}_{s}}`.
  - `"int_scalar"`: one integer scalar per present key (`path`, `scale`) coded via `IntModel` in `sArith`, binding `scalars[name]`.
  - `"bit_mask"`: bitmask of `bits <= 64` flags per present key (`path`, `table`, `values`, optional `defaultValue`), binding `{{name}}`, `{{name}_rows}`, and `{{name}_text}`.
  Every reconstructed entry is backed by a deduplicated typed-FHIR or `structural_diff` patch.
- `companion_views`: per-entry table-driven derived companion resources joined by a path (`mode = 0` all `ti = si + 1`, `mode = 1` all `ti = si - 1`, `mode = 2` explicit delta-coded pairs).
- `section_templates`: deterministic Composition section scaffolding & narrative generation (coded as compact 4-bit `section_flags` in `sArith`).
- `bundle_defaults` & `resource_rules`: declarative default `meta.profile`, `id` patterns, role/relative references (including array-wrapped `[{"$ref": ...}]`), copied sibling/role fields, table lookups, and pure-static `slice_defaults` & `nested_defaults` (matching dotted object paths and `arr[]` wildcards against leaf default objects using the same per-entry `u32` `rule_field_masks`). Per-entry `rule_field_masks` are applied when `entries.len() <= 64` or rules strip `meta`/`id` (otherwise cohort `all_equal` elides constant fields in 1 bit). Plain-object `bundle_default_diffs` and indexed patches without `$set`/`$d`/`$arr` sentinels are coded via schema `code_typed_obj` in `sArith` (keeping `sRaw` empty in the common case).

**Lossless `structural_diff` / `apply_patch`**:
Sentinel keys (`$set`, `$d`, `$arr`) represent arbitrary JSON edits between `predicted` and `actual`. If `actual == predicted` (canonically, preserving int vs float distinction), diff is `null` (0 bytes). Otherwise `apply_patch(predicted, structural_diff(actual, predicted)) == actual` holds unconditionally for all JSON values. Only `apply_patch` is required in decoder-only builds.

---

## 4. Card Wire Format (Single-Stream `SH2`, Zero Brotli)

Every encoded card begins with a fixed framing header followed immediately by ONE unified 32-bit carryless range-coded stream:

```text
Offset  Size      Field        Description
0       3         magic        ASCII "SH2" (0x53 0x48 0x32)
3       1         frame_flags  bits 0..1: hash_mode (0=0B/A0, 1=1B alias, 2=16B prefix, 3=32B full SHA-256)
                               bits 2..3: payload_codec (0=online PPMD only, 1=PPMD + TextModelObj)
                               bits 4..7: flags (bit4=has_view, bit5=has_table, bit6=has_prior, bit7=has_vocab_zipf)
4       H         manifest_ref H = 1 if hash_mode==0 (byte 0x00), 1 if hash_mode==1 (alias 1..255),
                               16 if hash_mode==2, 32 if hash_mode==3
4+H     N         stream       Single unified 32-bit range-coded stream:
                                 Pass 1: Dremel columnar structure, enums, vocab ordinals, bitmaps, numeric residuals
                                 Pass 2: Pass-1-warmed Order-0..5 PPMD literal strings + optional sRaw CBOR bytes
```

Total framing overhead:
- `hash_mode = 3` (**Primary 32 B SHA-256**): `3 + 1 + 32 = 36 B` (comparable to `+35 B` bespoke WASM codec framing).
- `hash_mode = 2` (16 B truncated SHA-256): `3 + 1 + 16 = 20 B`.
- `hash_mode = 1` (1 B registered alias): `3 + 1 + 1 = 5 B`.
- `hash_mode = 0` (A0 baseline, no manifest): `3 + 1 + 1 = 5 B`.

Note: The first two bits of `stream` are `has_ctrl_1f` (indicates whether any literal string contains `0x1F`, enabling zero-alloc in-place deferred slot substitution on decode when `0`) and `is_env` (`1` for an SHC2 card envelope `{"bundle": <FHIR Bundle>, "shlink"?: {...}}`, `0` for a bare FHIR resource/Bundle). When `is_env == 1`, optional `shlink` fields (`url`, 43-char base64url 32-byte `key`, `exp`, `flag`, `label`, plus lossless extra keys) are coded directly before unwrapping `bundle` into the view & Dremel columnar pipeline.

Note: Immediately after Pass 1 finishes on the same `RangeEncoder` / `RangeDecoder`, Pass 2 initializes `TextPpm` from `schema.url_prefixes` + optional `prior.text_dict_chunks` (step `1`), warms it deterministically (step `2`) with all Pass-1 decoded vocab displays & canonical URIs, and codes each deferred literal string terminated by `EOS = 256` (followed by optional length-prefixed `sRaw` CBOR bytes if any residual fell back to `sRaw`). When `payload_codec == 1`, `TextPpm` blends the manifest's immutable `StaticTextModel` (`TextModelObj`) into cold Order-0..3 contexts (`dyn_sum < 8`).

Note: Within Pass 1, **Uniform Dremel Recursive Columnar Shredding** (`dremel.rs`, `code_column_group`) unifies singletons (`m == 1`), cohorts (`m >= 2`), nested complex/`BackboneElement` arrays, and `extension[]`-by-URL shredding into ONE schema-driven recursive walker with purely domain-agnostic fast-paths:
- **Canonical Order Elision (`order_mode` 1..6)**: When `n >= 4`, `url_mode <= 1`, no entry extras exist, and all resources have known schema `resourceType`s, the encoder tests 6 deterministic cohort/date sort orders (1=contiguous cohorts, 2=profile cohort-major, 3=profile date-major, 4=profile timestamp-major, 5=generic date-major, 6=generic timestamp-major) with topological same-day subgroup ordering and emits `order_mode` iff exact `canon_eq` holds across all entries, eliding per-entry `rt_m[0..N]` and `assign[0..M]`.
- **Uniform `extension[]`-by-URL Shredding**: At any nesting depth, when a column of `np >= 2` typed objects carries `Extension[]` arrays with repeated URLs (`1..=64` distinct URLs, `total_items > distinct_urls`), distinct `extension.url`s are coded once (factoring any shared `>= 8 B` delimiter-aligned URL prefix when `>= 2` URLs are non-exact), per-URL row presence/counts are coded via `BitModel`/`IntModel`, each URL's `Extension` values (with `url` elided) recurse directly into `code_column_group`, and a 1-bit `all_canon` flag (with exact Lehmer permutation fallback) preserves original array order losslessly.
- **Recursive `BackboneElement` & Complex Column Shredding**: Complex/BackboneElement array columns (`np >= 2`, `total_items >= 3`, excluding `Coding` and `TableRule` types) encode lengths via a 1-bit `const_len` fast-path or compact `AdaptiveModel`/`IntModel`, align constant-length slots (`<= 16`) or common prefix slots (`2 <= min_len <= 8`) across rows via recursive `code_column_group` (enabling cross-slot `McolLinear` prediction & constant-code/unit elision), and flatten any variable-length tail into `code_cohort`; single-resource complex arrays (`n >= 3`) and non-array complex columns (`np >= 4`) recurse through the exact same walker.
- **Adaptive Choice (`[x]`) Models & Singleton Key-Mask MTF**: Schema choice elements (`elem.is_choice()`) code their active choice index through a per-path `AdaptiveModel` (step `16` when `n_ct > 8`, else `8`). Singleton objects (`m == 1`, `3 <= elems.len() <= 128`, `skip_elem == None`) maintain a 4-entry per-`type_id` MTF cache of recently seen `u128` element-presence bitmasks gated by a per-type `BitModel`, skipping `has_boilerplate` and per-element presence scans on cache hit.
- **Boilerplate Elision & Primitive Extensions**: Types containing `ELEM_FLAG_IS_BOILERPLATE` elements emit a single adaptive `has_boilerplate` bit; FHIR primitive extensions (`_<elem>` objects) are coded via schema `Extension` in Pass 1 rather than `sRaw`.
- **String, URI, `CodeableConcept.text`, & Reference Folding**: `code_text` encodes `urn:uuid:` strings as 16 raw bytes and maintains a 256-entry skewed-MTF deduplication cache plus a 128-entry `seen_vocab_displays` MTF cache; `code_uri` factors exact vocab URIs, `urn:uuid:`, dynamic seen URIs, dynamic URI prefixes, and `schema.url_prefixes`; `CodeableConcept.text` folds exact and case-variant matches against `coding[0].display` (`cc_text_mode_m`); `Reference[]` arrays (`n >= 2`) use a contiguous-run / delta-index fast-path, and `Reference.reference` folds index `0`, `last_ref`, and `last_ref + 1`. Non-array `id`/`string`/`uri` columns (`np >= 4`) sharing a common prefix and suffix around ASCII integers encode prefix, suffix, pad width, and integer sequence via `code_int_series` after verifying exact lossless string reconstruction.
- **Column Dictionary, Integer & Quantity Series, 1st-Order Markov**: Repeated-value columns (`2..=32` distinct values across `np >= 4`) use a dry-run-gated 1st-order Markov `AdaptiveModel[k]` (when `k <= 8, np >= 16`) or 0th-order `AdaptiveModel(k)`. Integer primitive columns (`np >= 3`) route through `code_int_series`, and `Quantity`/`Age`/`Duration`/`Count`/`Distance`/`SimpleQuantity` columns (`try_code_qty_col`, `np >= 3`) emit shared metadata once, `code_int_series` values, and a 2-bit `fmt_mode` (`all_same`, `canonical_minimal`, `canonical_float`, `per_row`).
- **`SampledData.data` Numeric Series**: Space-delimited `SampledData.data` strings (`>= 4` numeric tokens, optional FHIR `"E"`/`"L"`/`"U"` special tokens, integer or up to 4-decimal-place fixed/minimal formatting, verified 100% lossless string equality on encode) encode token count, formatting mode, optional delta-coded special token positions, and scaled numeric values via `code_int_series` with `prior.series_predictors` (`McolLinear` cross-channel prediction over previously coded equal-length `SampledData.data` series).

### 4.1 Dual-Build WASM Export ABI

`shc2-merkle` compiles to two `wasm32-unknown-unknown` artifacts sharing one result-buffer convention (`rc >= 0` writes `rc` output bytes readable at `(shc2_result_ptr(), shc2_result_len())`; `rc < 0` writes a UTF-8 error diagnostic):

- **Decoder-Only (`--no-default-features --features wasm`, `shc2-merkle-decode.wasm`)**:
  - `alloc(len) -> *mut u8`, `dealloc(ptr, len)`, `shc2_result_ptr() -> *const u8`, `shc2_result_len() -> usize`
  - `shc2_put_object(ptr, len) -> i32`: validates `MKV1` envelope, computes `SHA-256`, stores in persistent in-WASM `MerkleEngine.store`, returns 64-byte lowercase hex SHA-256.
  - `shc2_has_object(hash_hex_ptr, hash_hex_len) -> i32`: `1` if cached, `0` if absent.
  - `shc2_register_alias(alias, hash_hex_ptr, hash_hex_len) -> i32`, `shc2_set_a0_baseline(hash_hex_ptr, hash_hex_len) -> i32`.
  - `shc2_inspect_header(card_ptr, card_len) -> i32`: parses the `SH2` header without needing packs, returning JSON (`magic`, `version`, `frameFlags`, `hashMode`, `hashModeName`, `payloadCodec`, `flags`, `manifestHash`, `manifestPrefix16`, `manifestAlias`, `headerBytes`, `arithLen`, `textLen`, `rawLen`).
  - `shc2_inspect_manifest(ptr, len) -> i32`: validates `MKV1` (`kind=1`), decompresses Brotli if `encoding=1`, decodes canonical CBOR `ManifestObj`, returning JSON (`id`, `schema`, `dict`, `text_model`, `vocab`, `prior`, `table`, `view`).
  - `shc2_decode(card_ptr, card_len) -> i32`: decodes `SH2` card bytes via cached resolved manifest, returning UTF-8 JSON.
- **Full Encode+Decode (`--no-default-features --features wasm,encode`, `shc2-merkle-encode.wasm`)**:
  - All decoder-only exports PLUS `shc2_encode(json_ptr, json_len, manifest_hex_ptr, manifest_hex_len, flags) -> i32` and `shc2_prepare(json_ptr, json_len, policy_ptr, policy_len) -> i32` (requires zero Brotli encoder!).

---

## 5. Bit-Exact Unified Range Coder (`range.rs`)

### 5.1 Carryless 32-bit Range Coder

State:
- `low: u32 = 0`, `range: u32 = 0xFFFF_FFFF` (encoder)
- `low: u32 = 0`, `range: u32 = 0xFFFF_FFFF`, `code: u32 = first 4 big-endian bytes` (decoder)
- Constants: `TOP = 1 << 24`, `BOT = 1 << 16`.

**Renormalization** (executed after every symbol):
```text
while ((low ^ (low + range)) < TOP) || (range < BOT && { range = (0u32.wrapping_sub(low)) & (BOT - 1); true }):
    encoder: emit ((low >> 24) & 0xFF) as u8
    decoder: code = (code << 8) | next_byte_or_0
    low <<= 8
    range <<= 8
```
Encoder flush emits 4 big-endian bytes of `low` (`(low >> 24) .. (low & 0xFF)`).

### 5.2 Binary Probability Coding (`p0` in `1..=65535`)

Given probability `p0` of bit `0` scaled to `65536`:
```text
mid = ((range as u64 * p0 as u64) >> 16) as u32
bit = 0: range = mid
bit = 1: low = low.wrapping_add(mid); range = range.wrapping_sub(mid)
```
Decoder tests `code.wrapping_sub(low) < mid` -> bit `0`, else bit `1`.

### 5.3 Models

1. **`BitModel` (KT Estimator)**: Stores `(c0: u16, c1: u16)` (initial `(1, 1)` or prior-seeded). `p0 = ((c0 as u32 * 65536) / (c0 as u32 + c1 as u32)).clamp(1, 65535)`. Update increments `c0` or `c1` by `2`; when `c0 + c1 >= 4096`, both halve (`(c + 1) >> 1`).
2. **`HierKt`**: Two-level hierarchical KT model `(global_model, local_models[ctx])`. Effective `p0` blends global and local counts (`w_local * local + global`) so sparse contexts immediately inherit global statistics without cold-start penalty.
3. **`AdaptiveModel` (Categorical, `N <= 512`)**: Stores cumulative integer frequencies `freq[0..N]` (total `<= 65535`). Supports optional static/prior initial weights and adaptive increment `step` (halving all counts `(f + 1) >> 1` when `total + step > 65535`).
4. **`IntModel` (Unified Signed Residual Model)**:
   - Bit 0: `is_nonzero` (`BitModel` per context)
   - If nonzero:
     - `sign` (`BitModel` per context: `0 = positive`, `1 = negative`)
     - `mag = abs(val) - 1`
     - `bitlen = 64 - mag.leading_zeros()` coded via `AdaptiveModel` (0..=64)
     - If `bitlen >= 2`: top 2 mantissa bits below MSB coded via context-adaptive `BitModel`s; remaining low bits coded via `enc_uniform` (1 bit each).
5. **`enc_uniform(val, limit)`**: Encodes integer `0 <= val < limit` with exact frequency division (when `limit <= 65536`, one range step; for `limit > 65536`, splits by `65536` into high + low steps).

---

## 6. Unified Numeric, Calendar-Grid & Spatial Predictors (`numeric.rs`)

All numeric sequences emit residuals into `range.rs` (`IntModel` or tight bounded-range `AdaptiveModel` when residuals span `<= 30`):
1. **1D Numeric Series Predictors** (mode chosen per series, coded as uniform `0..7`):
   - `0 = Const`: `pred = v[0]`
   - `1 = Delta1`: `pred = v[i-1]`
   - `2 = DampedD2`: `pred = v[i-1] + ((v[i-1] - v[i-2]) * 3) / 4` (trunc-zero)
   - `3 = Ar2Lms`: integer 2-tap LMS predictor (`w0, w1` scaled by 1024, shifted update)
   - `4 = ModalStride`: `pred = v[i-1] + modal_delta`
   - `5 = McolLinear`: linear combination of previously encoded sibling columns defined by `prior.series_predictors`
   - `6 = EmaQ8`: mean-reverting Q8 exponential moving average (`pred = (ema_q8 + 128) >> 8`, `ema_q8 += ((val << 8) - ema_q8) >> 2`)
   - Residuals after `v[0]` use a tight `[lo..=hi]` `AdaptiveModel(span)` when `hi - lo <= 30`, else a dry-run exact byte-cost gate between escape-enabled `AdaptiveModel(32)` (`-15..=15` + escape to local `IntModel`, using 3 deterministic volatility contexts `|prev_r| == 0`, `1..=3`, `>= 4` when `len >= 64` and 1 context when `len < 64`) vs local `IntModel`. For `len >= 32`, the encoder ranks candidate predictors by heuristic cost and selects the exact-byte minimum among the top 3.
2. **Timestamp Series & Calendar-Grid Sparse-Date Bitmaps**:
   - Date/time columns (`np >= 4`) select via a 1-bit `use_ts` flag between **Regular Timestamp Series (`code_timestamp_series`)** and **Calendar-Grid (`code_calendar_grid`)** (dry-run exact byte-cost gated when both apply).
   - **Regular Timestamp Series (`code_timestamp_series`)**: For uniform-precision timestamps (`all(has_time)`, uniform `has_sec`, no fractional seconds), packs timestamps into minute (`day_ord * 1440 + minute_of_day`, when `!has_sec || all_sec_zero`) or second (`day_ord * 86400 + minute_of_day * 60 + sec`) epoch counts, codes via `code_int_series` (`ModalStride` collapses regular 1-min / 5-min / 15-min series to near-zero bits/sample), and folds timezone with a 1-bit `all_same_tz` flag (falling back to sticky `CalSharedState` DST/MTF TZ).
   - **Calendar-Grid (`code_calendar_grid`)**: Dry-run exact byte-cost gate selects between KT active-day bitmap vs monotonic day-delta coding (`code_cal_days_deltas`) relative to shared `CalSharedState.base_day`.
   - Active-day bitmap supports a generic disjoint-cohort skip (referencing any earlier disjoint cohort in `CalSharedState.active_history`) and 8-context KT `(cond_hit, lag_hit, prev_day)` seeded from `prior.calendar_grid` (starting `cond_hit = true` contexts neutral `[2, 2]` when conditioned).
   - Multi-entry days code `extra_count` via 1-bit `all_same_extra`, compact `AdaptiveModel(max_ex + 1)` (`max_ex <= 15`), or `IntModel`.
   - Time-of-day predicts from cross-cohort `CalSharedState.day_refs[day_ord]` exact-minute hits or near-reference (`<= 30 min`) residual first, then per-slot circular-EMA (`wrap_delta_1440`, guarded against `|delta| > 180` outliers) into a dedicated `tod_im: IntModel`, with `all_sec_zero` / `all_has_sec` / `sec_zero_m` fast-paths and sticky cross-cohort DST timezone + 16-entry `CalSharedState.seen_tz` MTF cache.
   - Daily Set Matrix (`daily_set_mode`) reorders date-like elements first when keyed by `tname`, topologically orders `uniq[0..K]` (`2 <= K <= 32`) via Kahn's algorithm so each active day's entries are strictly increasing, dry-run gates against column-dict cost, and codes each active day's known-cardinality subset via `code_daily_set_row_fixed_k` using exact Bayes odds conditioning `p1 = (rem_need * w_i) / (rem_need * w_i + (rem_slots - rem_need) * (1 - w_i))`.
3. **Spatial Neighbor-Predictor Walk** (for `indexedTables` matrices):
   - Integer matrices (`code_spatial_int_matrix`) check a 1-bit `all_const` fast-path, then walk cells in `order_perm` with resets at `reset_indices`, predicting each cell from already-decoded `neighbors` (or previous cell) into a tight `[lo..=hi]` `AdaptiveModel(span)` (`span <= 31`) or local `IntModel`.
   - Boolean matrices (`code_spatial_bool_matrix`) check a 1-bit `all_false` fast-path, then code each cell with KT context conditioned on `(prev_bit, paired_int_matrix[cell] >= threshold)`.

### 6.1 Normative Decoder vs. Informative Encoder Heuristics

- **Normative (required for bit-exact decoding)**: `MKV1` envelope & SHA-256 verification, canonical CBOR decoding, flat `resolve_manifest`, `RangeDecoder`, `BitModel` / `HierKt` / `AdaptiveModel` / `IntModel`, Pass-1-warmed `TextPpm` + `StaticTextModel` (`TM01`), `brotli-decompressor` (for `MKV1` pack objects only), `view_reconstruct` + `apply_patch`, and the exact single-stream `SH2` wire sequence.
- **Informative (encoder-side choices, gated behind `#[cfg(feature = "encode")]`)**: 1D predictor mode search (`code_int_series`), calendar bitmap vs. delta dry-run, Daily Set vs. column-dict dry-run, 1st-order Markov dry-run, Canonical Order Elision candidate search, `view_strip`, and `structural_diff`. Any conformant encoder may pick simpler or smarter heuristics so long as it emits a valid wire stream.

---

## 7. Extensibility & Permissionless Publishing

Anyone can extend `shc2-merkle` to a new clinical domain, national IG, or regional drug formulary **without modifying the engine binary, without registering in a central authority, and without breaking any previously issued card**.

### 7.1 Permissionless Flat Manifest Composition

A publisher creates only the minimal delta objects needed for their domain, stores them as `MKV1` files, and publishes a new **flat `manifest`** referencing the shared atomic `schema`, `text_model`, atomic per-`CodeSystem` `vocab` hashes (plus their delta `vocab`), `prior`, `table`, and `view` hashes directly:

```json
{
  "id": "eu-nordic-ips-v1",
  "schema": "<sha256-of-fhir-r4-core-v1>",
  "text_model": "<sha256-of-public-lexicon-text-model-v1>",
  "vocab":  ["<sha256-of-r4-uris>", "<sha256-of-loinc>", "<sha256-of-snomed>", "<sha256-of-tho>", "<sha256-of-ips-local>", "<sha256-of-edqm-and-nordic-atc>"],
  "prior":  ["<sha256-of-ips-prior>", "<sha256-of-eu-eps-prior>"],
  "table":  ["<sha256-of-ips-table>", "<sha256-of-eu-section-tables>"],
  "view":   ["<sha256-of-ips-view>", "<sha256-of-eu-eps-profile-view>"]
}
```

Clients that already hold `ips-full-v1` deduplicate every shared child SHA-256 automatically and download **only the 2–5 KiB regional delta objects** in a single hop.

Concrete domain plug-ins (all zero-engine-change, zero expression language):
- **`ecg-strip`**: Reuses base `tho` objects in a flat manifest; adds `prior.series_predictors` (Einthoven lead III = II − I, Goldberger augmented leads aVR/aVL/aVF) + `view.resource_rules` for shared device/patient/lead scaffolding.
- **`cgm-agp`**: Reuses base `tho` objects; adds `prior.calendar_grid` / `prior.numeric_hints` (5-minute glucose series) + `view.resource_rules` for shared sensor metadata.
- **`pgx-cpic`**: Reuses base `tho` objects; adds `vocab` (CPIC/PharmVar alleles, HGNC genes) + `table` (diplotype -> phenotype -> clinical recommendation lookup) + `view.companion_views` for companion recommendations.
- **`bp-smbp`**: Reuses base `cycle-log` or `tho` objects; adds `prior.calendar_grid` (twice-daily AM/PM slot priors) + `view.resource_rules`.
- **Regional Drug Formularies (e.g., NHS dm+d, French CIP13, German PZN)**: Publish a single append-only `vocab` object + 1-line flat `manifest` appending that hash after the shared `ips-full-v1` object hashes.

### 7.2 Decentralized Resolution & Caching

1. **Issuer Well-Known Endpoint**: Cards issued under issuer `<iss>` resolve unknown SHA-256 digests via HTTPS GET:
   `https://<iss>/.well-known/shc2-packs/<sha256>.bin`
   Responses are immutable (`Cache-Control: public, max-age=31536000, immutable`) and verified locally via `SHA-256(bytes) == <sha256>`.
2. **Federated & Central Best-Effort Mirrors**: Because every object is self-verifying by SHA-256, wallets and verifiers can fetch from any mirror, CDN, IPFS gateway, or local peer cache without trusting the transport host.
3. **Append-Only Vocab Upgrades**: When a terminology releases a new version (e.g. SNOMED 2027), publishers emit a small **delta `vocab` object** containing only newly added concepts and a new `manifest` appending that delta hash to `vocab`. Old cards keep referencing the old manifest SHA-256 and decode identically forever; new cards inherit all base segments plus the small delta with zero re-download of unchanged megabyte packs.

---

## 8. Optional Issuer-Side Preparation (`prepare()`) & Thinning Architecture

The `shc2-merkle` wire format and decoder are **strictly verbatim-lossless**: every byte of an encoded FHIR Bundle round-trips identically with zero silent coercion. When an issuer wants to further reduce card bytes (or fit a strict QR version budget), **optional, explicit issuer-side preparation and thinning** happen *before* `encode_card`:

1. **Deterministic Structural Preparation (`prepare(bundle, PreparePolicy)`, gated behind `encode`)**:
   - Decoder-only builds (`--no-default-features --features wasm`) exclude `prepare.rs` completely (`0 B` decoder overhead).
   - Operates on either a bare FHIR `Bundle` or an SHC2 `{"bundle": ..., "shlink"?: ...}` envelope, with policy fields:
     - `refs`: `"preserve"` (no-op) | `"resourceIndex"` (rewrites internal `urn:uuid:*`, `http(s)://.../Type/id`, and `Type/id` `Reference.reference` values to `resource:0`..`resource:N-1` and drops rewritten `entry.fullUrl` fields; external and `#contained` references are untouched).
     - `stripIds: bool` (strips `resource.id` on entries unless `resourceType` is listed in `keepIdsFor`; when `refs == "preserve"`, IDs still referenced via `Type/id` are automatically preserved to guarantee reference integrity).
     - `keepIdsFor: string[]` (explicit `resourceType` allowlist whose `resource.id` is retained).
     - `stripEmptyMeta: bool` (removes empty `meta: {}` objects).
     - `stripGeneratedNarratives: bool` (removes `resource.text` strictly when `text.status == "generated"`, preserving `"additional"` and `"extensions"` narratives).
   - **Invariants**: `prepare()` is strictly **idempotent** (`prepare(prepare(b, p), p) == prepare(b, p)`) and **reference-integrity preserving**.
2. **Use-Case Budget Thinning**: Higher-level issuer hosts (e.g., `src/budget.ts` / `src/from-bundle.ts`) may run `prepare()` and optional domain-aware thinning steps before calling `encode_card`, returning a transparent thinning report to the issuer showing exactly what was rewritten or omitted while `shc2-merkle` encodes the resulting bundle 100% losslessly.
