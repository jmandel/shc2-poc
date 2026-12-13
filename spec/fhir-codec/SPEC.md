# FHIR Codec & Packs Specification (`fhir` · `SH2` / `MKV1`)

Draft proposal for codec ID 2 (`fhir`). This document specifies the SH2 bytes carried by the enclosing card and the MKV1 objects selected by those bytes. Outer authentication and QR rendering are separate operations. Experimental encodings may change before publication.

## 1. Design principles

1. **One codec.** Install a release's Base Pack and the shared Packs for the intended use cases. Encode against one selected manifest. The same decoder interprets each Pack offline. The proposal catalog uses FHIR R4.
2. **Lossless JSON.** Preserve array order, object membership, strings and exact number spellings. Input objects must have unique member names. JSON whitespace, object member order and escape spellings are outside this contract. Unknown data can use typed residuals or raw values. Report resource-limit failures without changing content.
3. **One stream.** After the header, a single range coder carries structure, numeric residuals, literal text and raw data. Brotli is an optional storage encoding of MKV1 objects. No card payload requires Brotli.
4. **Static knowledge.** A manifest names immutable objects by SHA-256. The codec evaluates bounded member predictions, table lookups and structural views. No Pack supplies executable code.
5. **Separate clinical claims.** Compression works independently of issuer validation and thinning (§8). A prediction hit proves equality to a candidate, never clinical eligibility.

The numbered decoding procedures, model initializations and data layouts are normative. Encoder choices between signaled alternatives are informative. The [conformance vectors](VECTORS.md) exercise the procedures. Where a specialized branch refers to a named routine, its decoder steps in the [reference source](../../crates/shc2-merkle/src/) at the same revision specify that branch. In particular, consult `dremel.rs` for column routing, `engine.rs` for shared state, `view.rs` for reconstruction and `text_ppm.rs` for context updates.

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
| `1` | `manifest` | Deterministic CBOR map (§2.2) (`ManifestObj`) |
| `2` | `schema` | Deterministic CBOR map (§2.2) (`SchemaObj`) |
| `3` | `vocab` | Deterministic CBOR map (§2.2) (`VocabObj`) |
| `4` | `prior` | Deterministic CBOR map (§2.2) (`PriorObj`) |
| `5` | `table` | Deterministic CBOR map (§2.2) (`TableObj`) |
| `6` | `view` | Deterministic CBOR map (§2.2) (`ViewObj`) |
| `7` | `dict` | Legacy raw dictionary bytes (reserved; superseded by `text_model`) |
| `8` | `text_model` | Immutable public-lexicon Order-0..3 PPM prior (`TM01` binary format, `StaticTextModel`, §3.8) |

Decoders MUST verify `SHA-256(raw_bytes) == expected_hash` before trusting any object loaded from disk or network.

### 2.2 Deterministic CBOR profile

The CBOR payloads for kinds 1 through 6 and the raw pool use this profile. It follows RFC 8949 deterministic integer, length and key ordering rules with an application-specific number representation.
- Shortest integer argument encoding (`0..=23` inline, then `u8`, `u16`, `u32`, `u64` big-endian).
- Definite-length arrays, maps, byte strings, and UTF-8 text strings only (no indefinite-length items).
- Map keys sorted in **bytewise lexicographic order of their deterministic CBOR encodings** (RFC 8949 §4.2.1).
- First try an integer in [−2⁶⁴, 2⁶⁴−1] whose canonical decimal rendering matches exactly. Use major 0 (unsigned) or major 1 (negative). Otherwise try finite IEEE 754 binary64 (major 7, ai 27) if its JSON rendering matches exactly and it is not negative zero. Preserve `1.0` as distinct from `1`. The reference rendering is `serde_json::Number::from_f64` followed by `to_string`.
- A JSON number whose text neither an integer nor the shortest `f64` text reproduces (`5.50`, `1e+2`, `-0`, `-0.0`, integers beyond 64 bits) is tag `TAG_JSON_NUMBER` = `280` (major 6) around a text string holding the number's JSON text.
- Text strings in Pack objects MUST NOT contain U+001F (the card's slot marker, §4.2).
- An absent optional field is omitted. Omitted default collections decode as empty. An explicitly encoded empty collection and an omitted one have different bytes and digests. Reject trailing bytes after the CBOR root. CBOR nesting is limited to depth 130, starting at zero (§4.4).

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

Resolve a single level of child hashes. Each hash is the 64-character lowercase hexadecimal SHA-256 of a complete MKV1 envelope. Check both digest and expected object kind. `id` is required text. All lists default to empty. Build-time inheritance has already been expanded.

- `schema` names the schema, defaulting to an empty schema.
- `text_model` names an optional TM01 prior (§3.8). Omission leaves the adaptive byte model alone.
- `dict` is reserved and omitted in new manifests. The resolver does not consult it.
- `vocab` lists vocabulary objects in order. Keep only the first occurrence of each digest.
- `prior` lists prior objects in merge order (§3.4).
- `table` lists table objects in merge order (§3.5).
- `view` lists pieces of a single view (§3.6). Retain the first ID and merge the contents regardless of piece IDs.

Caching verified objects never changes the merge order or the number of logical applications of an object.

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
- `systems`: list of versioned `VocabSystem` CBOR maps (`{ "uri": text, "release_version"?: text, "edition"?: text, "aliases"?: [text], "count": uint, "data": bytes }`):
  - `aliases` (optional): other URIs that name the same code system — its `urn:oid:` form, the other of `http` / `https`, a trailing-slash spelling (the reference builder lists the OID when known and, for an `http(s)` URI, the three spellings). Aliases of all stacked objects for a URI are merged in order of first listing; an alias equal to an exact URI (below) or to an earlier alias is ignored. A URI that is a system or one of its aliases *resolves* to that system.
  - `release_version` (optional): canonical terminology release version string (e.g., `"2.78"` in `cs-loinc-v1`, `"7.5.0"` in `hl7-tho-7.5.0`, `"http://snomed.info/sct/900000000000207008/version/20260101"` in `cs-snomed-ct-int-v1`).
  - `edition` (optional): terminology edition identifier (free text; the reference pieces use e.g. `"SNOMED CT International"`, `"LOINC International"`, `"HL7 THO"`, `"US-NLM"`, `"WHOCC"`).
  - `data` is a deterministic front-coded sorted byte stream:
    `[uvarint count]` followed by `count` entries sorted bytewise by `code`, each:
    `[uvarint prefix_len][uvarint suffix_len][suffix utf8 bytes][uvarint pt_len][pt utf8 bytes][u8 fsn_mode][fsn data]`
    - `prefix_len` bytes are copied from the immediately preceding entry's `code`.
    - `fsn_mode = 0`: no FSN (`0` extra bytes).
    - `fsn_mode = 1`: full FSN (`[uvarint len][utf8 bytes]`).
    - `fsn_mode = 2`: SNOMED hierarchy tag (`[u8 tag_idx]`, expanding to `"{pt} ({SNOMED_TAGS[tag_idx]})"`).
- `hot_weights` maps system URI to a map of code to unsigned 16-bit weight. Later entries replace individual weights. Sort per system by decreasing weight and then increasing UTF-8 code bytes. Take the first 510 pairs, discard unknown codes and replace weight zero by one.

**Index construction.** Visit vocabularies in manifest order. For each, append `exact_uris` then each system's `uri` to the exact URI list, keeping the first occurrence. The system list uses order of first appearance in `systems`. For each URI, append nonempty concept segments in that order. Segment and within-segment ordinal are zero based. The encoder looks up duplicate codes in the first matching segment. A zero-count system still contributes its URI and aliases. Merge aliases in system order, rejecting empty, previously used or exact URIs. Combine schema and vocabulary `url_prefixes`, drop duplicates and sort by decreasing UTF-8 length, breaking ties by increasing bytes. This prefix order differs from the schema order used for text warmup.

All `uvarint` fields use unsigned LEB128. The `SNOMED_TAGS` indices are zero based in this order.

```text
disorder, finding, procedure, qualifier value, substance, body structure,
morphologic abnormality, observable entity, situation, physical object,
regime/therapy, product, clinical drug, medicinal product, medicinal product form,
organism, occupation, person, environment, event, specimen, tumor staging,
staging scale, assessment scale, cell structure, attribute, navigational concept,
social concept, record artifact, geographic location, dose form, unit of presentation
```

**The `Coding` fast path.** For a single Coding with a known string system and code and only string or absent display and version, the encoder may signal a hit. Read a bit (16000). On a miss, use ordinary column coding. On a hit use these fields in order. Adaptive bits in this procedure have strength 32.

1. System index. If the 32-entry recent system list is nonempty, read its adaptive hit bit (8000). On hit take a uniform index in the list. Otherwise read a uniform index in the system list. Move the result to the front and evict the oldest on overflow.
2. Spelling. Only if this system has aliases, read a shared adaptive alias bit (64000). On hit read the alias index using a per-system model initialized with unit weights and increment 16. Preserve that spelling.
3. Code. If the system's 64-entry recent list is nonempty, read a shared adaptive hit bit (24000). A hit takes a uniform position in this list. Otherwise, if the system has weighted concepts, read a bit (16000). On a weighted hit read an index with the above weights, normalized as in §5.3 and increment zero. On any remaining miss read a uniform segment index and then a uniform ordinal in that segment. Move the pair to the front of the system's list.
4. Read `display_mode` and its payload followed by `version_mode` and its payload. Both models increment by 8. Except for display mode 8, warm the Pass-2 buffer with the reconstructed display, or the preferred term when absent. Move a reconstructed nonliteral display to the front of the 128-entry vocabulary display list.
5. Read an adaptive residual bit (60000). If present, read a singleton group of schema type `Coding` skipping `system`, `code`, `display` and `version`. Merge the remaining fields, preserving extensions, identifiers, `userSelected` and unknown members.

**Reversible Display Transforms & `Coding.version` (`version_mode`)**:
`display_mode` is an adaptive 10-symbol model initialized `[200, 300, 20, 20, 10, 30, 10, 5, 25, 6]`, `version_mode` one initialized `[500, 16, 4]`:
- `display_mode`: `0` absent, `1` exact `pt`, `2` ASCII lowercase `pt`, `3` cap-first `pt`, `4` lower-first `pt`, `5` exact `fsn`, `6` `pt + " (" + SNOMED_TAGS[tag_idx] + ")"` with index uniform over 32, `7` ASCII case toggles at a list of byte positions (length uniform over 9, positions uniform over 256), `8` literal via `code_text`, `9` **folded**: the display equals `pt` up to letter case and whitespace. Mode 9 codes a case operation (adaptive model `[4, 8, 4, 4, 2]` with increment 16: `0` as in `pt`, `1` upper case, `2` lower case, `3` each word's first character upper and the rest lower, `4` per non-whitespace character of `pt` one bit "swap its case" — two fresh default bit models by previous bit, initially zero — where a character whose other case is not one character stays), applied word by word to the whitespace-separated words of `pt`; then one adaptive bit (initial `p0` = 56000/65536): `0` the words keep `pt`'s own whitespace, `1` explicit whitespace: the leading run, one separator between each two words, and the trailing run, each as literal text (`code_text`). The encoder uses mode 9 only when the rebuilt text equals the display.
- `version_mode`: `0` = `Coding.version` omitted, `1` = `Coding.version` equals the matched chunk's `release_version` (**0 extra bytes**), `2` = explicit custom `Coding.version` string via `code_text`.

**Consulting coding.** A built-in that needs one coding of a CodeableConcept takes the *consulting coding*: the first coding whose `"{system}|{code}"` (the system written as its canonical URI when it is an alias; a missing part is the empty string) the consulting piece knows, else the first coding. The consulting piece is: the vocabulary for sub-cohort keys (§4) and series keys (§3.4); `calendar_grid.cohort_priors` for the calendar key (§3.4); the `entrySort` rank table for the rank (§3.6.3). `CodeableConcept.text` (§4) is predicted from the display of the first coding with a string display whose system and code the vocabulary holds, else of the first coding with a string display. All of these read the Pass-1 view, so a code coded as literal text is known to nothing.

### 3.4 `prior` (`kind = 4`, Coding Statistics)

A `PriorObj` supplies initial counts and predictor definitions. Apply the resolved prior in either frame mode. Prediction indices depend on manifest order.

**Context keys.** Several prior maps are keyed by a context string. A model context is the 64-bit FNV-1a hash `ctx_hash(s)` of the UTF-8 bytes of `s` (offset basis `0xcbf29ce484222325`, prime `0x100000001b3`, wrapping multiplication). Element paths have the form `{T}.{e}`, where `T` is a schema type name exactly as in `SchemaObj.types[].name` (for example `Observation`, `Bundle.entry`, `Quantity`, `Observation.component`) and `e` is the schema element name (for a choice element, the stem: `Observation.value`, never `Observation.valueBoolean`). A key whose string never occurs as a context has no effect. The reference Pack builder rejects such keys at build time: a `presence_p0` key must be `any:` or `p:` followed by a schema `{T}.{e}` (and `any:Bundle.{e}` is rejected, the card's Bundle being one object); an `enum_weights` key a value-set-bound `code` element; a text `ref` of `series_predictors` and every `calendar_grid.cohort_priors` key and `cond_on_cohort` must be a `system|code` the manifest's vocabulary holds (or, for the calendar keys, a resource type).

| Field | CBOR type | Default | Used for |
|---|---|---|---|
| `id` | text | required | Informational. |
| `presence_p0` | map text → uint (u16) | `{}` | Initial probability that an element is absent. |
| `enum_weights` | map text → (map text → uint (u16)) | `{}` | Initial frequencies of value-set-bound `code` elements. |
| `series_predictors` | array of struct | `[]` | Candidate cross-column linear predictors (`McolLinear`). |
| `calendar_grid` | struct | absent | Calendar-grid date coding. |
| `neighbor_predictors` | array of struct | `[]` | Walk order and neighbours for `indexedTables` matrices. |
| `text_dict_chunks` | array of text | `[]` | Warm-up text for the Pass-2 PPM text model. |

#### `presence_p0`

Key syntax: `any:{T}.{e}` or `p:{T}.{e}`. Value: the probability that the coded presence bit is `0` (absent), as a fraction of `65536`. Presence bits are `1` when the element is present. The coder emits these bits:

- Single object (`m = 1`) of type `T`: one bit per schema element `e` under context `p:{T}.{e}` (skipped when the singleton key-mask cache supplies presence, §4).
- Cohort of `m >= 2` objects of type `T`: one bit under `any:{T}.{e}` (1 = at least one object has `e`); if it is `1`, one bit under `p:{T}.{e}` (1 = every object has `e`); if that is `0`, one bit per object under the context hash `ctx_hash("p:{T}.{e}") XOR 1`, which no `presence_p0` key can seed.

Seeding: for each key, the local model of context `ctx_hash(key)` starts as `BitModel::from_p0(value, 32)`: `c0 = clamp((value * 32 + 32768) >> 16, 1, 31)`, `c1 = max(32 - c0, 1)`. All presence contexts share one `HierKt` (§5.3) whose global model starts as `from_p0(54000, 32)`; an unseeded local starts at `(0, 0)`. The blended probability is `p0 = clamp(((3*l.c0 + g.c0) << 16) / max(3*(l.c0 + l.c1) + g.c0 + g.c1, 2), 1, 65535)`. Every value of a u16 is accepted.

Example (`ips-prior-v1`): `"any:Device.url": 61440` — in a cohort of `Device` resources, `url` is absent from all of them with initial probability 61440/65536 ≈ 0.94. The reference builder gives every `any:{T}.{e}` key a `p:{T}.{e}` twin with the same value (unless the Pack sets one), so the expectation also seeds a single object of the type (which codes only the `p:` bit) and, in a cohort, the "every object has it" bit; keys for `Bundle` itself are `p:` only.

#### `enum_weights`

Key: element path `{T}.{e}` of a primitive `code` element that has a value-set binding (`vs_idx`, §3.2). Value: map from code string to a relative weight (no fixed scale; the reference pieces use `64` for the expected value and `2`–`8` for rare ones). On first use in a card, the model for the path is an `AdaptiveModel` (step 8) over `N + 1` symbols: symbol `i < N` is the `i`-th code of the bound value set in schema order with initial frequency `max(weight, 1)` (weight `1` when the code is not in the map); symbol `N` is the escape ("code not in the value set", followed by the literal string) with frequency `1`. While the total exceeds `32768` all frequencies are halved (`(f + 1) >> 1`, minimum 1). Without an entry the model is uniform. Map entries for codes outside the value set are ignored.

Example: `"Bundle.type": {"document": 2, "collection": 64}`.

#### `series_predictors`

Array of `{ "name": text, "terms": [[ref: int | text, weight: int], ...], "divisor": int (default 1), "rounding": text (default "trunc_zero") }`; `name` and `terms` are required. The whole resolved array is the candidate list for integer-series predictor mode `5` (`McolLinear`, §6). When a series selects mode 5, the card codes `uniform(index, max(len, 1))` into this array, so order matters.

Siblings: for a `Quantity`-family column, the integer series of every quantity column coded earlier in the card, in coding order; for `SampledData.data`, the first 32 earlier `SampledData` series filtered to those with the same number of numeric values and scale no larger than the current one, rescaled to the current decimal scale with saturating multiplication. Each series carries a *series key*: the consulting coding (§3.3, consulting the vocabulary) `"{system}|{code}"` of the `code` (CodeableConcept) of the object it belongs to, read from the Pass-1 view. Precisely, a column group's objects each have a key: the key of the row they stand for when the group is the column of a non-array complex element (one object per row), else the key of what encloses the group; once the group's `code` element is coded, an object whose `code` has a consulting coding takes that key. A Quantity column's series has the key all its rows share (none if they differ); a value coded row by row (`SampledData.data`) has its row's key. An integer `ref >= 0` indexes siblings from the oldest (`0` = first coded); `ref < 0` counts from the newest (`-1` = most recently coded). A text `ref` names the newest sibling whose series key equals it (so a predictor names leads or components by code, not by the order they were coded in); with no such sibling the term contributes 0. The prediction for position `i` is `acc = Σ weight × sibling[ref][i]` (saturating; a `ref` out of range or a shorter sibling contributes 0), then with `d = max(divisor, 1)`:

| `rounding` | Result |
|---|---|
| `"floor"` | `floor(acc / d)` (Euclidean division) |
| `"round"` | `sign(acc) × floor((abs(acc) + floor(d / 2)) / d)` (half away from zero; `sign(0) = +1`) |
| anything else, including `"trunc_zero"` | `acc / d` truncated toward zero |

Example (`ecg-strip-prior-v1`): `{"name": "einthoven_iii", "terms": [["urn:iso:std:iso:11073:10101|131330", 1], ["urn:iso:std:iso:11073:10101|131329", -1]], "divisor": 1, "rounding": "trunc_zero"}` predicts lead III as lead II minus lead I, whichever order the lead Observations come in.

#### `calendar_grid`

| Field | CBOR type | Default | Meaning |
|---|---|---|---|
| `enabled` | bool | `false` | Encoder gate: calendar-grid coding may be chosen only when true. Not read by the decoder. |
| `max_span_days` | uint | `10000` | Encoder gate: maximum days between the first and last date of a column. Not read by the decoder. |
| `periodic_lag` | uint (u16) | `0` | At this level, not read by the reference coder (only the per-cohort value below is used). |
| `periodic_window` | uint (u16) | `0` | As `periodic_lag`. |
| `cohort_priors` | map text → `CohortCalendarPrior` | `{}` | Per-cohort settings. |

`cohort_priors` keys: when a date-like column (`np >= 4`) of a cohort is coded, the cohort's *calendar key* is looked up first, then the type name `T` (for example `MedicationStatement`). The calendar key is a function of the cohort's Pass-1 view (§4.2) only: before the cohort's `code` / `medication[x]` / `vaccineCode` element has been coded it is absent; afterwards it is the consulting coding (§3.3) of that CodeableConcept in the cohort's first object, consulting the keys of `cohort_priors` and the `cond_on_cohort` values (a system alias is written as its canonical URI). A code coded as literal text is a slot in the view (§4.2) and so matches no key. The same key names the cohort for `cond_on_cohort` (else `T`).

`CohortCalendarPrior`:

| Field | CBOR type | Default | Meaning |
|---|---|---|---|
| `periodic_lag` | uint (u16) | `0` | Period `L` in days; `0` disables the periodic context. |
| `periodic_window` | uint (u16) | `0` | Tolerance `W` in days around the period. |
| `cond_on_cohort` | text | absent | Key of an earlier-coded cohort (`"{system}\|{code}"` or a type name) to condition on. |
| `kt_init` | map text → [uint, uint] | `{}` | Initial counts of the active-day bit models. |
| `daily_set_mode` | bool | `false` | Enables the daily-set coding paths (§6). |

In the calendar-grid bitmap each day `d` of the column's span carries an "active" bit coded with model `kt[(cond_hit << 2) | (lag_hit << 1) | prev]`:
- `prev`: day `d - 1` was active.
- `lag_hit`: `L > 0`, `d >= L`, and some day `k` with `max(d - L - W, 0) <= k <= min(d + W - L, d - 1)` was active.
- `cond_hit`: the cohort named by `cond_on_cohort` was active on the same calendar day. Only cohorts coded earlier in the same card can be referenced; otherwise `cond_hit` is always 0. Entry order does not limit this: under Canonical Order (§4.5) the encoder codes conditioning cohorts first and the entry order separately.

`kt_init` keys are two characters `"XY"`, `X` = `lag_hit`, `Y` = `prev`; the value `[c0, c1]` gives the initial counts for inactive and active (each at least 1). Each listed key seeds `kt[XY]`, and also `kt[XY + 4]` unless a conditioning cohort is present, in which case `kt[XY + 4]` starts at `(2, 2)`. Unlisted models start at `(1, 1)`.

`daily_set_mode`: when the cohort prior found under the type name `T` (not under a code key) has it set and the cohort has `m >= 2` objects, the cohort's date-like elements are coded before its other elements. When the cohort prior found for a column (code key first, then `T`) has it set, every object has the element, and the cohort's day list is known, the decoder reads one bit that selects the daily-set coding for that column (§6).

Example (`cycle-log-prior-v1`): `"https://lab.smarthealth.cards/CodeSystem/cycle-log|symptom": {"kt_init": {"00": [16, 3], "01": [6, 8], "10": [12, 3], "11": [5, 10]}, "periodic_lag": 28, "periodic_window": 3, "cond_on_cohort": "https://lab.smarthealth.cards/CodeSystem/cycle-log|menstrual-flow", "daily_set_mode": true}`.

#### `neighbor_predictors`

Array of:

| Field | CBOR type | Default | Meaning |
|---|---|---|---|
| `id` | text | required | Identifier (merge key). |
| `matrix_name` | text | absent | Name of the `int_matrix` / `bool_matrix` column this applies to. |
| `length` | uint | `0` | Cell count (`rows × sites`) this applies to; `0` = any length (only with `matrix_name`). |
| `order_perm` | array of uint | `[]` | Cell visit order; used only when its length equals the cell count, otherwise cells are visited in index order. |
| `reset_indices` | array of uint | `[]` | Walk steps (positions in the visit order, not cell indices) at which prediction restarts. |
| `neighbors` | array of `[cell, neighbor_cell, weight]` (uint) | `[]` | Integer-matrix neighbours. |
| `cond_col_ge` | `{ "matrix": text, "threshold": int }` | absent | Boolean-matrix conditioning on an integer matrix of the same layer. |
| `kt_init` | map text → [uint, uint] | `{}` | Initial counts of the boolean-matrix bit models. |

Selection for a matrix column named `N` with `n` cells: the first entry with `matrix_name == N` and (`length == 0` or `length == n`); otherwise the first entry without `matrix_name` and with `length == n`; otherwise none.

Integer matrix: at walk step 0 and at reset steps the prediction is `0`. Otherwise, if the cell has `neighbors` entries of which at least one neighbour cell is already decoded, the prediction is `(Σ v×w + Σw / 2) / Σw` over the decoded neighbours (integer division truncating toward zero); otherwise it is the value of the previously visited cell.

Boolean matrix: each cell is coded with model `(cond << 1) | prev`, where `prev` is the previously visited cell's bit (false at step 0 and at reset steps) and `cond` is `paired[cell] >= threshold` for the integer matrix named by `cond_col_ge.matrix` (coded earlier in the same layer; `cond = 0` without `cond_col_ge`). `kt_init` keys are the decimal model indices `"0"`–`"3"`.

Example (`dental-chart-prior-v1`): `{"id": "dental_arch_walk_bop_192", "matrix_name": "bop", "length": 192, "order_perm": [2, 1, 0, 8, 7, 6, ...], "reset_indices": [0, 96], "cond_col_ge": {"matrix": "probing_depth", "threshold": 4}}`.

#### `text_dict_chunks`

Array of text. The Pass-2 PPM text model is warmed with step 1 first with every `schema.url_prefixes` entry (one line each) and then with each chunk in order. Within a chunk `\n` or NUL ends a line: the end-of-string symbol is updated and the contexts reset.

#### Merging several priors

`manifest.prior` objects are merged left to right:

| Field | Rule |
|---|---|
| `id` | replaced by each later non-empty `id` |
| `presence_p0`, `enum_weights` | per key, last wins (an inner map is replaced whole) |
| `series_predictors` | append each entry whose `name` is not yet present (first wins) |
| `neighbor_predictors` | append each entry whose `id` is not yet present (first wins) |
| `text_dict_chunks` | append each chunk not already present |
| `calendar_grid` | taken whole if none yet; otherwise `enabled` is OR-ed, `max_span_days`, `periodic_lag`, `periodic_window` are replaced when the later value is non-zero (an omitted `max_span_days` decodes as `10000` and therefore replaces), and `cohort_priors` merges per key, last wins |

### 3.5 `table` (`kind = 5`, Static Lookup Tables)

A `TableObj` provides named lookup tables and table rules. Both are normative: they determine decoded output.

| Field | CBOR type | Default | Meaning |
|---|---|---|---|
| `id` | text | required | Informational. |
| `tables` | map text → (map text → any) | `{}` | Table name → key → row. A row is any JSON value: object, string, number, boolean or array. |
| `table_rules` | array of `TableRule` | `[]` | Rows that whole objects of a schema type are coded against. |

**Merging.** `manifest.table` objects are merged left to right into one namespace: a later table with the same name replaces the earlier table whole (rows are not merged); a later rule with the same `id` replaces the earlier rule but keeps the earlier rule's position. A reference to a table name that does not exist makes the referring feature inactive (the rule is skipped, the lookup is unresolved, the enum domain is empty, and so on).

**Key order.** Wherever an ordered list of a table's keys is needed (an `enum` column's domain), keys are sorted by bytewise comparison of their UTF-8 bytes. This is not the canonical CBOR map order, which puts shorter keys first.

**Table keys from a resource.** Where a feature reads its key at a path (§3.7.1), the key is the text form (`val_str`) of the **first item the path reaches whose text is a key of the consulting table** (for an indexed table: one of its `keys`; for an `enum` column: its domain). Which coding of a CodeableConcept, or which element of an array, holds the key therefore does not matter: `relationship.coding.code` finds the coding whose code the table knows wherever it sits.

**Where tables are read** (the row shape each use expects):

| Referenced by | Key | Row used as |
|---|---|---|
| `table_rules[].table` | each `key_order` entry | template variables (§3.7.3) |
| `entrySort.rankTable` | `"{resourceType}\|{system}\|{code}"` for the first coding that has such a key, then `"{resourceType}"` | integer rank |
| `indexedTables[].table` | each entry of `keys` | variable `row` |
| `enum` column `table` | code | domain (sorted keys, when `values` is empty) and variable `{name}_row` |
| `bit_mask` column `table` | code | object with integer `bit` and text `short` or `code` |
| `companionViews[].table` | table key at the source's `keyPath` | variable `row` |
| `$tableLookup.table` | table key at the resource's `keyPath` | the default value, or its `field` |

Keys built from JSON values use `val_str` (§3.7.1): `valueQuantity.value` `0.3` looks up key `"0.3"`, `valueInteger` `2` looks up `"2"`.

#### `TableRule`

| Field | CBOR type | Meaning |
|---|---|---|
| `id` | text | Merge key. |
| `target_type` | text | Schema type name of the objects the rule codes (for example `CodeableConcept`, `Coding`, `Observation.component`). |
| `table` | text | Table providing the rows. |
| `key_order` | array of text | Table keys, in row-index order. |
| `template` | any | Template (§3.7.3) rendered once per key. |

All five fields are required. **Compilation** (once per resolved manifest): for each rule in resolved order whose table exists, row `i` is `render(template, vars)` with `vars` = `{ "key": key_order[i] }`, plus every field of the table row when the row is an object (a field named `key` overrides the key), plus `"row"` = the whole row (when the key exists in the table). Rules with an empty `key_order` are dropped. Rules are grouped by `target_type`, keeping their order.

**Use.** Whenever the decoder codes a single object (`m = 1`) of a type that has rules, outside a residual (below), it first reads one bit (`p0 = 48000`). If it is `1`, it reads `ri = uniform(rule_count_for_type)`, `row = uniform(row_count_of_rule_ri)` and a residual-present bit (`p0 = 60000`); if that bit is `1`, the residual follows: when 1 to 16 residuals have been coded in the card, one adaptive bit (initial `p0 = 32768`) says it equals one of them, coded then as its recency index (most recent first; the same recency code as repeated text, §4); otherwise it is a patch (§3.7.4, coded with the rule's `target_type`; while it is coded no table rule is consulted). Either way it becomes the most recent of the remembered residuals (at most 16 kept). The object is `apply_patch(compiled_row, residual)` (the compiled row itself when there is no residual; only object rows apply). Columns and arrays of a complex type that has rules are not shredded column-wise, so their objects reach the single-object path.

So `{"coding": {"$arr": [[0, {"userSelected": true}]]}}` adds `userSelected` to the row's only coding, and `{"coding": {"$arr": [[0, {"display": {"$fold": 1}}]]}}` upper-cases its display.

**Encoder (informative).** The decoder's object is defined by the row and the residual alone, so the row choice never affects correctness. The reference encoder uses an exact row (`canon_eq`) when one exists. Otherwise, unless the ordinary coder rebuilds the object from the vocabulary alone (every coding known, each display and the text absent or a preferred term up to letter case and whitespace), it takes a row that shares a Coding (`system` + `code`, at any depth) with the object and whose residual `structural_diff(object, row)` is no `$set`, carries no literal string outside `$d` other than `system` URIs and element `id`s (an id costs the same text either way) and is under half the object's JSON text; among several, the shortest. So a reordered, repeated or folded coding, `userSelected`, a Coding `id` or `extension` cost only a small, often repeated, residual; another display or text is cheaper through the ordinary coder (whose vocabulary knows displays) and gets no row.

Example (`dental-chart-table-v1`): rule `dental_status_vcc`, `target_type` `CodeableConcept`, table `dental_statuses`, `key_order` `["present", "missing", "implant", ...]`, template `{"text": "{{display}}", "coding": [{"code": "{{code}}", "system": "https://lab.smarthealth.cards/CodeSystem/dental-chart", "display": "{{display}}"}]}`. Rule `bp_std_cc_rule` in `bp-smbp-tables-v1` uses the template `"{{row}}"`, so each row object is used as is.

### 3.6 `view` (kind 6)

A view has an `id` and optional `roles`, `predictions`, `entrySort`, `indexedTables`, `companionViews`, and `sectionTemplates`. Merge pieces in manifest order. Later role and section keys replace earlier keys. Append predictions. A supplied entry sort replaces the previous one. Each nonempty list of indexed tables or companion views replaces its predecessor.

#### 3.6.1 Predictions

Each prediction names a `resourceType`, a `member` path relative to that resource and a candidate `value`. A Bundle header uses resource type `Bundle`. For example, a candidate for `meta.profile` can be an array of canonical URLs. Candidates are offered during field coding (§4). A miss leaves the actual data available for ordinary coding.

An entry’s identity is its string `fullUrl` when present, otherwise `resource:{i}` for zero-based Bundle position i. This fallback is internal to reference coding. It creates neither a fullUrl nor an id.

#### 3.6.2 `roles`

Map from role name to `RoleDef` = `{ "resourceType": text (required) }`. A role resolves, on the document as the step that uses it holds it, to the **first entry (document order) whose resource has that `resourceType`**, and as a reference to `{"reference": identity}` of that entry (entry identity above). With no such entry the role is unresolved. No role ever names a fixed position. Roles are used by `$ref` (§3.6.8) and `sectionTemplates.role` (§3.6.6).

Example (`ips-view-v1`): `"patient": {"resourceType": "Patient"}`, `"composition": {"resourceType": "Composition"}`.

#### 3.6.3 `entrySort`

| Field | CBOR type | Default | Read by |
|---|---|---|---|
| `rtBuckets` | map resourceType → int | `{}` | decoder and encoder |
| `datePaths` | array of path text | `[]` | decoder and encoder |
| `rankTable` | text | absent | decoder and encoder |
| `datePrefixLen` | uint | absent | decoder and encoder |
| `timeBeforeCodeTypes` | array of resourceType | `[]` | decoder and encoder |

**Decoder.** `entrySort` is read only by Canonical Order `order_mode` 2–4 (§4.5), which the card may use only when the resolved view has `entrySort`. For each candidate `(gi, sg, r)` — `gi` the resource-type group index and `sg` the code subgroup index as coded on the card, `r` the resource — the decoder computes:
- `bucket` = `rtBuckets[r.resourceType]`, else `99`;
- `rank` = the integer in `rankTable` at `"{rt}|{system}|{code}"` (missing parts empty) for the **first coding of `r.code`, then of `r.medicationCodeableConcept`, that has such a key**, else at `"{rt}"`, else `999`;
- `raw_date` = the first `datePaths` entry whose value (§3.7.1) in `r` is a string, else `""`;
- `date_pfx` = the first `datePrefixLen` bytes of `raw_date` (all of it without `datePrefixLen`);
- `tbc` = `r.resourceType` is in `timeBeforeCodeTypes`.

and stable-sorts the candidates by the tuple (strings compared bytewise):

| `order_mode` | Sort key |
|---|---|
| 2 | `(bucket, rank, tbc ? raw_date : date_pfx, gi, sg)` |
| 3 | `(bucket, date_pfx, rank, (gi << 16) \| sg)` |
| 4 | `(bucket, raw_date, rank, (gi << 16) \| sg)` |

Ranks are expected to be non-negative (modes 3 and 4 compare the rank as an unsigned value).

Example (`cycle-log`): `{ "rtBuckets": {"Patient": 0, "Device": 1, "Condition": 2, "Procedure": 3, "Observation": 4, "MedicationStatement": 4}, "datePaths": ["effectiveDateTime", "effectivePeriod.start", "performedDateTime"], "rankTable": "cohort_rank", "datePrefixLen": 10, "timeBeforeCodeTypes": ["MedicationStatement"]}`.

#### 3.6.4 `indexedTables`

An indexed table replaces a family of entries, each tied to one key of a fixed key list, with a compact per-key table of column values; the decoder renders each entry from a template.

`IndexedTableDef`:

| Field | CBOR type | Default | Meaning |
|---|---|---|---|
| `id` | text | required | Identifier. |
| `table` | text | required | Table whose row for each key is the variable `row`. |
| `keys` | array of text | required | The ordered key axis (`K` keys). |
| `sharedFields` | array of `{ "name": text, "path": text }` | `[]` | Values shared by all rows; `path` is read by the encoder (§3.7.1 `value`) from the first matching resource. |
| `layers` | array of `IndexedLayerDef` | `[]` | Entry families over the key axis. |

`IndexedLayerDef`:

| Field | CBOR type | Default | Meaning |
|---|---|---|---|
| `id` | text | required | Identifier. |
| `selector` | `Selector` | required | Encoder: which resources belong to the layer. Decoder: `selector.resourceType` types the coded patches. |
| `keyExtract` | `{ "path": text }` | required | Encoder: the key of a resource — the table key (§3.5) at `path` among `keys`. Example: `bodySite.coding[@system=http://terminology.hl7.org/CodeSystem/ADAUniversalToothDesignationSystem].code`. |
| `sparse` | bool | `false` | `false` (dense): a presence bit per key, plus **extra rows** for keys that occur more than once. `true`: any number of rows, each with a key index. |
| `sites` | uint | `0` | Sites per row for matrix columns; `0` is treated as 1. |
| `columns` | array of `TableColDef` | `[]` | Typed columns. |
| `template` | any | required | Template (§3.7.3) for each row. |

`TableColDef`:

| Field | CBOR type | Default | Meaning |
|---|---|---|---|
| `name` | text | required | Column name; prefix of its template variables. |
| `kind` | text | required | `"enum"`, `"int_matrix"`, `"bool_matrix"`, `"int_scalar"` or `"bit_mask"` (any other value behaves as `"bit_mask"`). |
| `path` | text | absent | Encoder: where the value is read (§3.7.1), within the resource or within the matching `component`; for `enum`, the table key at `path` among the domain; for `bit_mask`, every item `path` reaches. |
| `table` | text | absent | `enum`: domain source and `{name}_row`; `bit_mask`: bit table. |
| `values` | array of text | `[]` | `enum`: explicit domain. |
| `defaultValue` | any | absent | Encoder: value assumed for rows without one. Decoder: `bit_mask` text when no bit is set. |
| `siteCodes` | array of text | `[]` | Encoder: component code for each site of a matrix column. |
| `componentCode` | text | absent | Encoder: component code of an `int_scalar`, or of the repeated component of a matrix without `siteCodes`. |
| `optional` | bool | `false` | Matrix columns: a per-row "column present" bit is coded. |
| `scale` | int | `1` | Encoder: decimal values are multiplied by `scale` and rounded. The decoder exposes the coded integer unscaled; a template divides with a format suffix (§3.7.3). |
| `bits` | uint | `0` | `bit_mask`: number of coded bits `B`, `0` meaning 8, at most 32. Only table rows with an integer `bit < B` take part, on both sides. |

**Rows and slots.** Dense layer: `present` holds one bit per key; key `k` with its bit set is row slot `k`; then `X` extra rows, extra row `x` (key index `xk[x]`) is slot `K + x`. The decoder's rows, in order, are the set keys ascending, then the extra rows in order. Sparse layer: row `r` (key index `rk[r]`) is slot `r`. `n_rows` = `K + X` (dense) or the row count (sparse); column data has one value (or one per site) per slot, and a dense slot `k < K` without its presence bit carries no coded value.

**Decoding the table data.** For each indexed table in view order, read one presence bit (32768). If present, read each shared field with a presence bit (16000) and compact value (§3.6.10). For each layer read a presence bit (32768), then the row set (dense: a presence bit per key, then `X` and `X` key indexes `uniform(K)`; sparse: a row count and one `uniform(K)` key index per row), the column data in column order, the layer's **common patch** (a presence bit, `p0 = 56000`, then a patch coded as in §3.7.4 with the layer's `selector.resourceType`), and per-slot patches.

**Template variables for one row** (key `k`, slot `s`):
- each shared field by its `name`, and `shared` = the map of all shared fields;
- `key` = `k`; `row` = `tables[table][k]` when present;
- per column, by `kind`:
  - `enum`: the domain is `values` if non-empty, else the sorted keys of the column's `table` (§3.5). The coded index selects code `c` (`""` if out of range). Variables `{name}` = `{name}_code` = `c`, and `{name}_row` = the column table's row for `c` when present.
  - `int_matrix`: for each site `j` in `0..max(sites, 1)`: `sites[j].{name}` and `{name}_{j}` = the integer. If `optional`: `col_present.{name}` = the row's presence bit.
  - `bool_matrix`: as `int_matrix`, with booleans.
  - `int_scalar`: `scalars.{name}` = the value, when the row has one (an integer, or any JSON value coded raw).
  - `bit_mask`: `{name}` = the mask as an integer. If `table` is set: `{name}_rows` = the rows of that table that have an integer `bit` below `B` whose bit is set in the mask, ordered by `bit`; `{name}_text` = their `short` (else `code`) values joined with `,`, or the string `defaultValue` (else `""`) when none is set.

  `sites` is defined only when the layer has a matrix column; `col_present` and `scalars` only when non-empty.

**Building the entries.** For each row the decoder renders the layer `template`. If the template has a top-level `resourceType` member, the entry is `{"resource": <rendered>}`; otherwise the rendered value is the whole entry. The layer's common patch, if any, is applied to it, then the slot's patch, if any, both with `apply_patch` (§3.7.4); a `fullUrl` or any other entry member travels in a patch.

**Re-inserting the entries.** Stripped positions are coded as runs `(tag, sub, start, length)`; tag `1` marks indexed-table entries and `sub` is the **layer ordinal**: layers counted over all `indexedTables` of the profile in order (the second layer of the second table, after a first table with three layers, is ordinal 4), whether or not a table is present on the card. The `n`-th row of a layer takes the `n`-th position recorded for its ordinal. With `kept` entries in the document and `P` stripped positions, the decoder makes `kept + P` slots, puts each reconstructed entry at its recorded position (a position already taken or out of range is ignored), and fills the remaining slots with the kept entries in order.

**Encoder (informative).** A layer is eligible only when rendering and patching its rows reproduces every entry exactly. A repeated key in a dense layer gets an extra row. The reference encoder factors any shared change into one common patch and transmits the remaining changes per slot. The encoder leaves a layer with UUID fullUrls on a majority of slots to the Bundle identity coder. For four through 4,096 patches, it uses columns when more than half have distinct values.

Example (`dental-chart-view-v1`, layer `tooth_status`): `keys` are the universal tooth numbers `"1"`–`"32"`, `table` `permanent_teeth_32`, one `enum` column `{"name": "value", "kind": "enum", "path": "valueCodeableConcept.coding.code", "table": "dental_statuses", "values": ["present", "missing", "implant", "unerupted", "root-tip"], "defaultValue": "present"}`. The template contains `"bodySite": {"text": "{{row.text}}", ...}`, `"valueCodeableConcept": {"text": "{{value_row.display}}", ...}`, `"effectiveDateTime": "{{effectiveDateTime}}"` (a shared field) and `"subject": {"$copyVar": "subject"}`.

#### 3.6.5 `companionViews`

A companion view removes entries that are fully determined by another entry plus a table row.

| Field | CBOR type | Meaning |
|---|---|---|
| `id` | text | Identifier. |
| `sourceSelector` | `Selector` | Entries that produce a companion. |
| `targetSelector` | `Selector` | Encoder: candidate companion entries. |
| `joinPath` | path text | Encoder: source and target must have equal text at this path. |
| `keyPath` | path text | The table key (§3.5) at this path in the source. |
| `table` | text | Table of rows. |
| `template` | any | Template (§3.7.3) of the companion resource. |

All fields are required. For each definition the wire indicates absent, insert before, or insert after. Process active definitions in reverse Pack order. For each, scan entries in their current order once. Every entry whose resource matches `sourceSelector` and has a table key at `keyPath` produces one adjacent entry on the specified side. Process newly inserted entries only in subsequent definitions.

The companion entry is `{"resource": render(template, vars)}` with `source` = the source resource, `row` = the table row and `key` = the key text. The template must produce the complete companion resource. Member predictions apply only during object coding.

**Encoder (informative).** Use a definition only if all matching sources have an exact neighbor on the same side, including a matching join value and target selector, and reconstruction gives the original Bundle. Unpaired, nonadjacent and edited entries travel as ordinary resources. This keeps one recovery order for arbitrary interleavings. Positional URLs, if elided, are restored after insertion.

In the `flow_to_bleeding` companion of the cycle-log Pack, a `menstrual-flow` observation whose `valueCodeableConcept.coding.code` is a key of `flow_to_bleeding_map` (for example `"flow-heavy": {"bleeding": true}`) produces a `menstrual-bleeding` observation with `"valueBoolean": "{{row.bleeding}}"`, `"subject": {"$copySource": "subject"}` and `"effectiveDateTime": {"$copySource": "effectiveDateTime"}`. The template supplies `"status": "final"` and copies the source device.

#### 3.6.6 `sectionTemplates`

| Key | CBOR type | Meaning |
|---|---|---|
| `role` | text (default `"composition"`) | The role (§3.6.2) whose resource holds the sections. |
| `system` | text | Section codes use this system. |
| `sections` | array of `{ "code": text, "title"?: text, "display"?: text, "emptyNoun"?: text }` | Section definitions, matched by code. |
| `emptyTextPrefixByCode` | map text → text | `emptyReason` code → narrative prefix. |

Sections are those of the role's resource (`section`); with the role unresolved there are none. The **definition** of a section is the `sections` element whose `code` equals the code of the **first coding of the section's `code` that has `system` = `system` and a defined code**; that coding is the section's *defined coding*. The card carries 4-bit flags per section index. The decoder applies them in this order, reading entries by identity among the document's current entries:
- `4`: if the section has `entry` references and every referenced entry has a label, set `text` to `{"status": "generated", "div": "<div xmlns=\"http://www.w3.org/1999/xhtml\"><ul><li>L1</li>...<li>Ln</li></ul></div>"}`, where each label is XML-escaped (`&`, `<`, `>`).
- `8`: with a definition, its `emptyNoun`, and the prefix `emptyTextPrefixByCode[c]`, where `c` is the first `code` among `emptyReason.coding`, set `text` to `{"status": "generated", "div": "<div xmlns=\"http://www.w3.org/1999/xhtml\">{prefix}{emptyNoun}</div>"}`.
- `1`: set the defined coding's `display` to the definition's `display`.
- `2`: set `title` to the definition's `title`.

**Entry label** of a resource: for the first of `code`, `medicationCodeableConcept`, `vaccineCode`, `type`, `substance`, `category` (every item each reaches, in order) that has one: its `text`, else the first coding `display`, else the first coding `code`; otherwise the label of the entry named by the first present string `medicationReference.reference`, `device.reference` or `itemReference.reference` that has one (at most four such hops); otherwise the first string among the items of `deviceName.name`, `title`, `name`, `description`.

**Encoder (informative).** A section's flags are sent only when restoring them reproduces the section.

Example (`ips-view-v1`): `{"code": "48765-2", "title": "Allergies and Intolerances", "display": "Allergies and adverse reactions Document", "emptyNoun": "allergies"}` with `"emptyTextPrefixByCode": {"nilknown": "No known ", ...}` restores the narrative `No known allergies`.

#### 3.6.7 Literal predictions

Literal objects and arrays use ordinary FHIR fields. Their children may contain operators.

#### 3.6.8 Prediction operators

A single-key object can specify a prediction. The [member prediction procedure](../../docs/proposal/predictions.md) gives concrete operator arguments and the stable ordering algorithm. An unavailable dependency yields no candidate.

- `$ref` names a role and produces an object with a `reference`.
- `$allEntriesOfType` takes a resource type and predicts an array of references to matching entries in document order. It is unresolved when that type is absent from the coded entry types.
- `$entryIndexStr` takes `true` and predicts the zero-based index as a decimal string only on the entry resource row itself. The local ID convention (§4) has already removed any id implied by a local address.
- `$copySelf` reads a path on the current, partially reconstructed object.
- `$tableLookup` reads `keyPath` on the current object. It returns the row for the first known key in the named `table` or the value at the optional `field` path in that row.

#### 3.6.9 Selector, template and patch definitions

Selectors, paths, templates and patches are defined in §3.7.

#### 3.6.10 Structural wire and reconstruction order

When the manifest has a view, always read the following data before the root object. Counts use the card integer model in context 0 unless specified otherwise. Read conditional data immediately after its flag.

1. A bit (32768) indicates nonzero `fullUrlMode`. If set, a second bit (32768) selects mode 1 on zero and mode 2 on one.
2. A bit (48000) indicates section flags. Read their count, then for each read a section index as a signed gap from previous plus one (previous starts at −1) and a uniform symbol over 16 for the flags (§3.6.6).
3. For each companion definition in Pack order read an active bit (32768). If active, a second bit (32768) indicates insertion before the source on one or after on zero.
4. Read each indexed table (§3.6.4). A compact value begins with a uniform symbol over 5. Kind 0 carries an unsigned index n for `{"reference":"resource:n"}`. Kind 1 carries a counted array of such indices. Kind 2 carries a date directly by `code_date`. Kind 3 carries text. Kind 4 carries one raw value.
5. Read stripped-position presence (32768), then the run count when present. Per run read tag uniformly over 4, layer ordinal in integer context 1, signed start delta from previous exclusive end in context 2 (initial end zero), and length in context 1.

**Indexed columns.** A dense presence vector begins with an all-true bit (24000). Otherwise code each bit with a fresh default model shared within that vector. With sparse layers all listed rows are present. Each column uses fresh models. Enum values use an initially uniform model over the domain with increment 8 per present row. An optional matrix column first carries a presence vector for present rows only. The matrix still uses the layer's row mask and includes cells for optional missing values. Use §6 for matrix coding. A scalar column has a nonempty bit (56000), then a count and all-integers bit (8000). Read each row index uniformly over the layer length. Unless all are integers read an integer bit (8000), followed by the integer in local context 0 or one raw item. A mask column uses one default model per bit position. Process present rows in order, low bit first.

After each layer's common patch read per-slot patch presence (58000), then a count when present, bounded by the slot count. For 4 through 4,096 patches read a column bit (48000), otherwise assume zero. On zero, each item begins with a uniform slot index. If previous new patches exist in this layer, read a repeat bit (32768). A repeat selects a uniform index in the list, otherwise decode a typed patch and append it.

On one, read a dense bit (32768). Dense indices are 0 through count−1. Otherwise read all indices uniformly over slots. Decode one column of count values at depth zero. Each column charges count items and begins with a uniform selector among five possibilities.

| Selector | Values |
|---|---|
| 0 | Read one compact value as for a shared field and replicate with the ordinary copy budget. |
| 1 | Read an unsigned width (shared integer model, context 0), then for each member read a text key and one child column. Assemble one object per row. |
| 2 | Read width as above and one child column per array position. Assemble arrays in that order. |
| 3 | Use the calendar string column without a cohort prior, then the numbered-string column if declined, then ordinary text per row if both decline. |
| 4 | Read a raw slot per row. |

Children keep the row count and increment depth by one. Selectors 1 and 2 are invalid at depth 16 or width above 256. Reject duplicate column keys and expansions beyond the card budget. The ordinary raw escape covers larger, heterogeneous or deeper residuals.


**Reconstruction.**

Remove temporary positional URLs for modes 1 and 2. Restore indexed entries and then companions in reverse record order. Restore section templates and, in mode 1, set positional URLs. Mode 1 represents all positional URLs and mode 2 represents entirely absent URLs. Mode 0 retains explicit URLs. The encoder verifies reconstruction before using a structural transformation.

**Codec convention for the card coder.** Engine steps that need entry identities (reference folding, §4) see the stripped Bundle. In `fullUrlMode` 1–2 its `fullUrl`s are `resource:{i}` with `i` the entry's final position, so references fold across stripped entries (§4.5); they are coded by the fullUrl column like any other (`resource:{k}` with a gap from the previous one).

### 3.7 Paths, Selectors, Templates and Patches

These definitions are shared by `table` (§3.5) and `view` (§3.6) and are normative.

#### 3.7.1 JSON values, paths, text form, equality

The decoder's JSON objects keep their members sorted by bytewise key order; "in order" for object members always means that order.

**Path.** A path is a string of `.`-separated steps, evaluated from a starting value; the empty path is the starting value itself. Grammar:

```text
path      = "" | step *( "." step )
step      = name *selection
selection = "[@" rel "=" token "]"
rel       = name *( "." name )
name      = 1*( any character except "." "[" "]" "@" "=" ), not all decimal digits
token     = 1*( any character except "]" )
```

There are **no positional steps**: a step that is all decimal digits (`coding.0`) makes the path ill-formed, and an ill-formed path reaches nothing. `.` inside a selection belongs to the token (`[@system=http://loinc.org]`).

**Items.** `items(path, v)` is a sequence of values: start with `[v]`; a step `name` replaces each object item by its member `name`, splicing in the elements when that member is an array (other items, and items without the member, drop out); each selection then keeps only the items that satisfy it. A selection `[@rel=token]` holds for an element `e` when some item of `items(rel, e)` **matches** `token`:
- a string, number or boolean whose text (`val_str`) is `token`, or a string that names the same code system as `token` (both contain `:` and resolve, through the manifest's vocabulary aliases, §3.3, to one system URI: `urn:oid:2.16.840.1.113883.6.1` matches `http://loinc.org`);
- an object with a string `code` equal to `token`, or, when `token` contains `|`, whose `system` (or a system it names the same way) and `code` are the parts of `token` before and after its first `|` (a Coding);
- an object whose `coding` array has an element matching in that way (a CodeableConcept).

Several selections on one step must all hold. Examples: `code.coding[@system=http://loinc.org].code`; `class[@type=plan].value` (Coverage.class whose `type` has code `plan`); `component[@code=http://loinc.org|8480-6].valueQuantity`.

**Value.** Where one value is needed, `value(path, v)` applies the last step to the items of the other steps in order and returns the first result: for a plain last step, the member itself (an array member stays an array); with selections, the first element that satisfies them. For a path without arrays on the way, `value` is the item. Selection steps make a value independent of the order of the elements it selects among; a plain step through an array (`coding.code`) takes the first element that has the member, and table keys (§3.5) take the first item the consulting table knows.

**Numbers** are JSON number texts, kept exactly as written (`5.50`, `1e2`, `-0`, `12345678901234567890123`); no step converts them to binary floating point.

**`val_str`** (text form): a string is itself; null is `""`; any other value is its compact JSON text, numbers in their own text (`2` → `"2"`, `0.30` → `"0.30"`, `true` → `"true"`).

**`canon_eq`**: null, booleans and strings compare by value; numbers are equal when their texts are identical (`5.5` ≠ `5.50`, `0` ≠ `-0`, `1` ≠ `1.0`); arrays compare element-wise with equal length; objects are equal when they have the same member names and equal members.

#### 3.7.2 `Selector`

All present fields must hold; absent fields impose nothing. A non-object resource never matches. No field reads a position.

| Field | CBOR type | Condition |
|---|---|---|
| `resourceType` | text | `resourceType` equals this. |
| `resourceTypeIn` | array of text | `resourceType` is one of these (when non-empty). |
| `profile` | text | `meta.profile` contains this URL, or this URL followed by `\|` and a version. |
| `code` | text | Some element of `code.coding` has this `code` and, if `system` is set, that `system` (or an alias of it, §3.3). |
| `codeIn` | array of text | Some element of `code.coding` has one of these codes and, if `system` is set, that `system` or an alias of it (when non-empty). |
| `system` | text | Qualifies `code` / `codeIn` only; alone it imposes nothing. |
| `when` | map path → condition | For every member: see below. |

`when` conditions, on `items(path, resource)`: an object with an array member `$in` holds when some element of it holds as a condition; otherwise an object with a boolean member `$exists` holds when "some item exists" equals that boolean; a string holds when some item matches it as a token (§3.7.1), so `"category": "laboratory"` holds for any category CodeableConcept with a coding `laboratory`; any other value holds when some item is `canon_eq` to it.

Examples: `{"resourceType": "Observation", "when": {"category": "laboratory"}}`; `{"resourceType": "Observation", "when": {"code": {"$in": ["11778-8", "11779-6", "11780-4"]}}}` (`ips-view-v1`); `{"resourceType": "Observation", "when": {"derivedFrom": {"$exists": true}}}` (`bp-smbp-view-v1`).

#### 3.7.3 Templates

`render(T, vars)` turns a template `T` (any JSON value) into a value, given variables `vars` (name → JSON value).

**Variable expressions** (inside `{{ }}` and as operator arguments): `name(.step)*(:format)?`. The expression ends in `:format` only when the text after its last `:` is one of the formats below (so a selection token may contain `:`). The first step names a variable; the remaining steps are a path (§3.7.1) into it; when that path is ill-formed because a step is all decimal digits, the steps are instead walked one by one with a decimal step indexing an array (`sites.2.bop` — variables such as `sites` are arrays the codec builds, not FHIR data). Formats:

| Format | Input | Result |
|---|---|---|
| `dec1`, `fmt_tenths` | integer `n` | string with one decimal: `n / 10` (`123` → `"12.3"`, `-5` → `"-0.5"`) |
| `dec2` | integer `n` | string with two decimals (`123` → `"1.23"`) |
| `num1` | integer `n` | JSON number `n / 10.0` |
| `xml` | any | `val_str` of the value with `&`, `<`, `>` escaped |

For `dec1`, `dec2` and `num1` a non-integer value leaves the expression unresolved.

**Rendering rules:**
- **String.** If the whole string is one placeholder (`{{` at the start, `}}` at the end, no other `{{` inside) and the expression resolves, the result is the resolved value with its JSON type (`"{{row.bleeding}}"` → `true`). Otherwise every `{{expr}}` is replaced by `val_str` of its value, or by nothing if unresolved; an unterminated `{{` is copied literally. The result is a string, possibly `""`.
- **Array.** Items are processed in order and null results are dropped. An item that is an object with an object member `$forEach` expands: `{"$forEach": {"in": expr, "as"?: name (default "item"), "index"?: name (default "idx"), "body": T}}` — if `in` resolves to an array, `body` is rendered once per element with `as` bound to the element and `index` to its 0-based position, and the non-null results are appended. Otherwise an item that is an object with a string member `$if` is conditional: `{"$if": expr, "then"?: T, "else"?: T}` renders `then` when the expression resolves to a truthy value and `else` otherwise; a missing branch contributes nothing. Other members of these items are ignored. Any other item is rendered normally.
- **Object.** An object with exactly one member that is one of these operators renders as listed: `{"$copyVar": expr}` → the resolved value, or null; `{"$copySource": path}` → the value (§3.7.1) at `path` in the variable `source`, or null. Any other object renders each member and drops members whose result is null. Member names are kept as they are, including names that start with `$` (so `$if` outside an array is an ordinary member).
- **Other values** (numbers, booleans, null) are returned unchanged.

**Truthiness** (`$if`): null and `false` are false; an integer is false when it is 0; any other number is true; a string, array or object is false when empty; an unresolved expression is false.

**Variables available:**

| Context | Variables |
|---|---|
| `table_rules[].template` | `key`, `row`, and every field of the row object |
| `indexedTables[].layers[].template` | shared fields, `shared`, `key`, `row`, column variables (§3.6.4) |
| `companionViews[].template` | `source`, `row`, `key` |
| `defaultIdPattern` | `entry_idx` |

Examples: `"{{row.text}}"` and `{"$copyVar": "subject"}` (`dental-chart-view-v1`); `{"$copySource": "effectiveDateTime"}` (`cycle-log-view-v1`); `{"$forEach": {"as": "item", "in": "mask_rows", "body": {"code": "{{item.code}}", ...}}}` and `{"$if": "col_present.probing_depth", "then": {...}}` (`dental-chart-view-v1`).

#### 3.7.4 Patches (`apply_patch`, `structural_diff`)

A patch describes the difference between a predicted value and the actual value using five sentinel keys: `$set` (replace), `$d` (delete members), `$arr` (patch array elements in place), `$seq` (rebuild an array from the predicted elements) and `$fold` (the predicted text in another letter case). A null patch means "equal" and costs no bytes. `apply_patch(pred, patch)` is defined as:

1. If `patch` is null, the result is `pred`.
2. If `patch` is an object with the single member `$set`, the result is that member's value.
3. If `patch` is an object with the single member `$fold`: if `pred` is a string and the member is the integer `1`, `2` or `3`, the result is `fold_case(pred, k)` — the whitespace-separated words of `pred`, whitespace kept, each upper-cased (`1`), lower-cased (`2`), or with its first character upper-cased and the rest lower-cased (`3`), by Unicode case mapping; otherwise the result is `patch`.
4. If `patch` is an object with the single member `$seq`: if `pred` and the member are arrays, the result is a new array with, for each item of the member in order: a non-negative integer `i` below `pred`'s length → `pred[i]`; a two-element array `[i, sub]` with such an `i` → `apply_patch(pred[i], sub)`; an object whose only member is `$set` → that member's value; any other item → the item itself (an integer or `[i, sub]` out of range contributes nothing). Otherwise the result is `patch`.
5. If `patch` is an object with the single member `$arr` holding an array, and `pred` is an array: copy `pred`; for each element `[i, sub]` (a two-element array with a non-negative integer `i` below the length), replace element `i` by `apply_patch(element_i, sub)`; the result is the copy.
6. If `patch` and `pred` are both objects: copy `pred`; if `patch.$d` is an array, remove each named member; then for every other member `(k, v)` of `patch`: if the copy has `k` and either `v` is an object containing a sentinel key, or both the existing value and `v` are objects, set `k` to `apply_patch(existing, v)`; else if the copy lacks `k` and `v` is an object with the single member `$set`, set `k` to that value; otherwise set `k` to `v`.
7. Otherwise the result is `patch`.

`$fold` and `$seq` make the deviations real exports carry position-free and repeatable: a display in upper case is `{"display": {"$fold": 1}}` whatever the display, and codings in the opposite order are `{"coding": {"$seq": [2, 1, 0]}}` whatever the codings, so the same patch serves every row of a template, every entry of a rule and every table row that deviates the same way (and repeated patches cost about nothing, see below).

`structural_diff(actual, predicted)` (encoder only, informative) produces a patch with `apply_patch(predicted, structural_diff(actual, predicted)) == actual` for all JSON values; it returns null exactly when `canon_eq(actual, predicted)`. The reference encoder gives a string that is `fold_case(predicted, k)` the patch `{"$fold": k}`; diffs objects member-wise; diffs equal-length arrays element-wise (`$arr`) when the elements keep their identities (a Coding's `system|code`, a CodeableConcept's first coding, a Reference's `reference`), when at most half the elements differ, or when every differing pair is two objects and the element patches together are less than half the array's JSON text; and otherwise, when it is shorter than the array's JSON text, sends a `$seq` that copies each element equal to a predicted one (an unused one first), patches the predicted element with the same identity, and spells out the rest. So a Coding that only gains `userSelected` or loses `display` yields `{"coding": {"$arr": [[0, {...}]]}}`, a duplicated first coding `{"coding": {"$seq": [0, 1, 0]}}`, a local coding put first `{"coding": {"$seq": [{…local coding…}, 0]}}`.

**Coding a patch.** Use §4.2.2 for table-rule residuals (the rule's `target_type`) and indexed-table common or per-slot patches (the layer's `selector.resourceType`). Member predictions in §3.6.8 have only hit and escape decisions.

### 3.8 `text_model` (`kind = 8`, `TM01` Static Text Prior)

A `TextModelObj` is a static byte n-gram prior (`StaticTextModel`) that the Pass-2 PPM text coder blends into cold contexts when installed (§4). Its payload (after the optional Brotli layer of §2.1) is a binary stream, not CBOR. `uvarint` is unsigned LEB128.

```text
magic      4 bytes   ASCII "TM01"
o0         256 × uvarint          order-0 weight of byte value 0..255 (stored as u16; higher bits are dropped)
o1_len     256 × uvarint          number of order-1 pairs for previous byte b0 = 0..255
o1_pairs   Σo1_len × (u8 sym, u8 weight)   pairs of b0 = 0, then b0 = 1, ...
n2         uvarint                number of order-2 contexts
o2_keys    n2 × uvarint           deltas of the ascending 16-bit keys (b1 << 8) | b0; key[i] = Σ deltas[0..=i]
o2_len     n2 × uvarint           pairs per order-2 context
o2_pairs   Σo2_len × (u8 sym, u8 weight)
n3         uvarint                number of order-3 contexts
o3_keys    n3 × uvarint           deltas of the ascending 24-bit keys (b2 << 16) | (b1 << 8) | b0; restart the cumulative sum at zero
o3_len     n3 × uvarint           pairs per order-3 context
o3_pairs   Σo3_len × (u8 sym, u8 weight)
```

`b0` is the byte just before the symbol being coded, `b1` the one before it, `b2` the one before that. A context lookup returns the pairs of its key in stored order (an absent key returns none); a truncated pair array is an error, trailing bytes are ignored. Order-1..3 lookups are made only when all bytes of the context are real bytes (not the string-start marker), so the model never predicts the first byte of a string from orders 1–3.

Blending (reference `TextPpm::code_sym`, given here so the fields can be interpreted): at orders 3, 2, 1 the static pairs are used only while the dynamic weight of the context is below 16. Dynamic weights are then multiplied by 6 (capped at 16384), and each non-excluded static pair contributes `clamp(round(max(weight, 1) × B / S), 1, 28)`, added to the symbol's dynamic weight if it has one, where `S` is the sum of `max(weight, 1)` over the non-excluded static pairs and `B` is 28 when the context has no dynamic observations and 14 otherwise. At order 0 each byte's weight is `min(2 × dynamic + ((o0 + 3) >> 2), 16384)`. Orders 4 and 5 never use the static model.

#### Adaptive text decoding

A card has one byte-history ring, one substring index, twelve continuation models, a table of escape models and one set of dynamic context tables. No state crosses cards. All logarithms used to index these models are floor log₂ of positive integers. The [reference](../../crates/shc2-merkle/src/text_ppm.rs) uses 16-bit symbols for bytes and EOS (256).

**Substring prediction.** Number actual text symbols from zero, including EOS and the later raw pool bytes, excluding warmup. At position i ≥ 20, start h at 0. For each of the previous 20 symbols, oldest first, set h to (317 h mod 2³²) XOR symbol. Index the 65,536-slot table by the high 16 bits of (h × 0x9e3779b1 mod 2³²). Read the previous position p (initially 0) and write i, including during a continuing run. With no active run, begin predicting from p only if p ≥ 20, i − p ≤ 65,516 and the two 20-symbol contexts match exactly. Keep the latest 65,536 symbols in the ring. A continuing run always uses its saved next source position, allowing overlap.

When predicting, read a BitModel initially (2,12) indexed by min(11, log₂(1 + successive hits)). On one, emit the source symbol, advance source and hit count, record the symbol in the ring and shift it into the five-symbol PPM context without updating any PPM weights. On zero, reset the run and exclude the predicted symbol from all orders for this position. With no prediction, start with no exclusions. After ordinary PPM decoding record the symbol in the ring. PPM context resets at string starts leave the ring, table and run intact.

**Context lookup and exclusion.** The five context positions start at EOS, most recent first. For order k from 5 down to 1, start a wrapping u32 hash at (k × 0x9e3779b1) XOR 0x85ebca6b. For the k context symbols newest first, XOR with symbol + 1, multiply by 0x27d4eb2d, then XOR with the product shifted right by 15. Replace zero hash with one. Probe the low 16 bits and the next three slots modulo 65,536. Stop at the first empty or matching hash. Equal hashes share state. No eviction. Traverse the matching list newest insertion first, omitting excluded symbols. Blend the static weights per §3, keeping dynamic list order and appending static-only symbols in stored order.

Skip empty distributions. Let n be the count of distinct available symbols, S their summed weight, and C the immediately previous symbol class (ASCII digit 1, ASCII letter 2, otherwise 0). Read a BitModel initially (1,1) keyed by (C, k, static blend active, min(7, log₂ n), min(7, log₂ floor(S/n))). A one excludes all these symbols and continues at the next lower order. A zero selects among the n symbols with their weights and no escape, implicitly selecting a singleton.

At order 0 use ascending non-excluded symbols with positive weights as specified above, including EOS with no static contribution. Append an escape of weight min(256, 4 + 4 × number of non-excluded symbols with nonzero dynamic weight). An empty distribution escapes implicitly. Escape excludes all offered symbols. Then read a uniform index among the remaining symbols in ascending order. EOS ends a text string. Strings must be valid UTF-8.

**Updates.** For an ordinary symbol matched at order k, update orders max(1,k) through 5 in ascending order. Treat a final uniform selection as k = 0. If k = 0, also update order 0. Warmup always updates all orders. For each higher order allocate an empty slot if needed and available. Skip unavailable slots. A new symbol is prepended with weight one, subject to a shared arena limit of 131,072 entries for orders 1–5. Existing symbols retain their position and gain the warmup step or 2 for ordinary input. Order 0 has its own initially zero array with the same first and repeat increments. When a sum reaches 1,024 (4,096 at order 0), halve all positive weights there, rounding up. Finally shift the symbol into the context.

---

## 4. Card format

The card carries one range-coded stream. All bits and symbols below use §5. A bit's numeric parameter is the probability of zero scaled to 65,536. Unless explicitly stated, indices are zero based and model state starts fresh for each card.

| Byte offset | Size | Contents |
|---|---|---|
| 0 | 3 | ASCII `SH2` |
| 3 | 1 | Frame byte |
| 4 | H | Manifest reference |
| 4 + H | remainder | Range-coded stream of at least four bytes |

Only two frame bytes are defined. Reject every other value during inspection and decoding.

| Frame byte | Manifest reference | Header bytes |
| --- | --- | --- |
| `0x04` | One zero byte selecting the configured Base | 5 |
| `0xF7` | Full 32-byte SHA-256 digest of the manifest object | 36 |

Both modes apply all knowledge in the selected manifest. If the manifest includes a static text model, blend it into the online byte model. The frame byte does not expose separate coding switches. The reader needs the same Base as the issuer when processing an implicit Base card. It must never guess from the clinical data.

**Envelope.** First code `is_env` (16000). An envelope has an object-valued `bundle` and no `resourceType`. If set, code `shlink` presence (56000) and the link if present, then a bit (63000) and one raw object if there are any remaining envelope members. The inner document is the envelope's `bundle` or, without an envelope, the complete input.

For a link, code whether it is an object (4096). If false, code one raw value. Otherwise take string members `url`, `flag`, `label` in order, each preceded by a bit (32768), using URI coding for `url` and text for the others. Code string `key` presence (16000). When present, a bit (16000) selects 32 uniform bytes rendered as canonical unpadded base64url, otherwise text. Code exact integer `exp` presence (32768) and its integer with context 2. Code whether any other members remain (63000), including members with other value types, followed by the raw object if present.

**Local resource IDs.** The FHIR codec reserves the URI scheme `resource` for local addresses in explicit `entry.fullUrl` values of the outer Bundle, whether bare or inside the envelope. Recognize the scheme ASCII case-insensitively and require the exact lowercase spelling `resource:N`. N MUST be `0` or a nonzero ASCII decimal digit followed by zero to 63 ASCII decimal digits. The entry MUST have a resource object with a string `id` exactly equal to N. Reject invalid addresses, missing IDs and mismatches before encoding. For example, `{"fullUrl":"resource:7","resource":{"resourceType":"Patient","id":"7"}}` is valid even at index zero. Use string comparison throughout.

Before quoting inner control strings or extracting any structural data, remove exactly these `resource.id` members from the coding copy. No presence bit, prediction or value for the removed member is sent. Preserve primitive companions such as `_id`. This operation applies to Base and every Pack. It does not descend into nested Bundles or contained resources. An absent fullUrl, a different scheme or a reference alone never triggers it.

**Pass 1.** Extract entry extras, apply the structural view if present, then walk the document. §4.2 describes reconstruction and the exact point at which member predictions enter this walk. §4.5 defines resource order and identity.

**Pass 2.** Initialize one dynamic `TextPpm` for the card. Warm it with each `schema.url_prefixes` string and each `prior.text_dict_chunks` string using step 1. Warm with the Pass-1 display and URI buffer in coding order using step 2. Each warmup call resets context, and LF or NUL emits EOS and resets context. Code text pool strings in slot order, each terminated by EOS = 256. If the raw pool has items, follow with its CBOR array byte length using a fresh `IntModel`, context 0, and its bytes using the same PPM state. The decoder knows the number of pool slots from Pass 1. There is only one final range flush.

All integer counts use the shared card `IntModel` in context 0 unless otherwise specified. Plain bits use a fixed p0. Adaptive bits with an initial p0 use strength 32 unless otherwise specified. Each named model or cache persists through one card unless its scope is explicitly local. Every use of the resource-type model `rt_m` shares a uniform-start alphabet in schema resource order with one final unknown-type symbol and increment 8.

### 4.1 WASM export ABI

The two `wasm32-unknown-unknown` builds share one ABI. Pointers and byte lengths are 32-bit integers. Copy input bytes into `alloc(len)` and free with `dealloc(ptr, len)`. Hash arguments are 64 ASCII hex bytes. Read output from `shc2_result_ptr()` and `shc2_result_len()` immediately, copying it before another call can replace the buffer. Reacquire memory views after calls that can grow memory.

Except for the boolean query, successful operations return their output length. Negative results report UTF-8 diagnostics with code −1 for format or CBOR errors, −2 for a missing object, −3 for integrity failure or −4 for I/O or result serialization. A runtime trap invalidates the instance. Recreate it and reinstall verified objects and the Base selection.

| Both builds | Successful result |
| --- | --- |
| `shc2_put_object(ptr, len)` | Validate the MKV1 header, cache object bytes by digest, return the computed hex digest. The caller checks it against the expected digest. Payload interpretation can be deferred. |
| `shc2_has_object(hash_ptr, len)` | Return 1 if cached, otherwise 0. No output buffer is written on success. |
| `shc2_set_a0_baseline(hash_ptr, len)` | Configure the implicit Base digest. Return 0. The objects must be installed before use. |
| `shc2_inspect_manifest(ptr, len)` | Parse an MKV1 kind 1 envelope. Return JSON `id`, `schema`, `dict`, `text_model`, `vocab`, `prior`, `table`, `view` with missing optional hashes as null and missing lists as empty arrays. |
| `shc2_inspect_header(ptr, len)` | Inspect a complete SH2 card without resolving a Pack. Return header JSON as described below. |
| `shc2_decode(ptr, len)` | Resolve against installed objects and return UTF-8 JSON preserving exact numbers. |

Header JSON contains `magic` = `SH2`, `version` = 1, `frameFlags` = the complete frame byte, `payloadCodec` = 1, `hashMode` and `hashModeName` (0 and `none0` for Base, 3 and `full32` for a digest), `manifestHash` (hex or null), `headerBytes`, `arithLen` (entire stream length), `textLen` = 0 and `rawLen` = 0. No separate lengths are transmitted.

The decoder build uses `--no-default-features --features wasm`. The encoder adds feature `encode` and these operations.

| Encoder build | Successful result |
| --- | --- |
| `shc2_encode(json_ptr, json_len, manifest_hex_ptr, manifest_hex_len)` | Pass exact UTF-8 JSON. A zero-length digest selects implicit Base, otherwise supply the full digest. Returns the SH2 bytes. |
| `shc2_last_breakdown()` | Return JSON with `headerBytes`, `arithBytes`, `textBytes`, `rawBytes`, `totalBytes`, `predictionHits`, `predictionMisses`, `predictionBits` and `escapeBits`. Unavailable until an encode succeeds, cleared at the start of each encode. |

The byte breakdown measures emitted bytes at pass boundaries and assigns four flush bytes to the last section that emitted bytes. Bit estimates are already included in the stream. They must not be added to its byte length. JSON parsed into host numbers may lose precision. Use the text API for the exact representation.

### 4.2 Shared Pass-1 state

All model selection and decoder decisions depend exclusively on the installed Pack, previously transmitted symbols, and the partial reconstruction. The encoder may consult the original input to choose a symbol. After the symbol both sides must update the same state and write the same reconstructed value. Literal text, raw values and data depending on final entry order use opaque slots until they can be filled.

| Slot | Text | Stands for |
|---|---|---|
| text slot | U+001F U+0002 *i* U+001F U+0003 | the *i*-th string of the text pool (anywhere inside a string or member name) |
| case slot | U+001F U+0004 *op* *i* U+001F U+0003 | text slot *i* with case operation *op* (`L` lower, `C` first upper, `l` first lower, `U` upper) |
| tail slot | U+001F U+0005 *v* U+001F U+0006 | the last two `/`-separated segments of the filled view string *v* (bundle reference folding) |
| raw slot | U+001F U+0007 *i* U+001F U+0003 | a whole value: the *i*-th item of the raw pool |
| raw-members slot | member name U+001F U+0008 *i* U+001F U+0003 | the members of raw item *i* (an object), merged into the enclosing object |
| deferred-identity slot | U+001F U+0009 *i* U+001F U+0003 | the fullUrl of entry *i* of the card's Bundle, reconstructed from its resource (§4.5 kinds 4 and 5) after filling other slots, including before resolving a tail slot around it |
| role slot | U+001F U+000A *type* U+001F U+0003 | identity of the first entry of this resource type |
| position slot | U+001F U+000B U+001F U+0003 | decimal position of the enclosing entry |
| reference list slot | U+001F U+000D *type* U+001F U+0003 | complete array of References to entries of this resource type |

A slot index *i* is an unsigned decimal integer without padding. Allocate text and raw indices independently in coding order. Caches also hold unfilled values. Pack strings must exclude U+001F. After reading the exact JSON representation (§4.3), replace each U+001F in the inner document's strings and keys with U+001F U+0000 before any extraction. Reverse this quoting exactly once after all reconstruction. This preserves literal strings and keys resembling internal slots.

#### 4.2.1 Structural walk and predictions

After envelope processing, take entry extras (§4.5), then the structural data of the single view (§3.6) if one exists. The root starts with an array-of-object-entries Bundle bit (16000). Otherwise a known resource bit (16000) selects the schema walker with its resource type index or a raw value.

**Cohort.** With zero objects stop. If a cohort has at least four objects and the schema type has a `code`, `medication` or `vaccineCode` element supporting `CodeableConcept`, read a split bit (32768). With a split, read the subgroup count K. In Canonical Order read each subgroup count. Else read the subgroup of each original row from a fresh uniform-start K-symbol model with increment 8. Decode a column group for each subgroup in index order and preserve order within the subgroup. Restore original positions except in Canonical Order. Without a split decode a single column group.

**Column group.** At depth 32 take raw members for each object and stop. For one object with no skipped elements, first offer applicable table rules (§3.5), except while coding a rule residual. If the object remains and the type is `Coding`, offer §3.3. Either hit completes the group.

On an ordinary resource group, code whether all rows supply the expected `resourceType` using a model per type and previous all-bit (previous initially true, initial p0 2000 if true or 63000 if false, strength 16). If false, code the flag per row using a shared bit model (initial p0 4000, strength 32). A different value of this member is an extra. A typed patch object has no such flag.

Apply calendar element ordering (§3.4), then stable dependency ordering. For a singleton without skipped elements and with 3 through 128 schema elements, keep a four-entry move-to-front list of presence masks per schema type. Bit i denotes element i in the reordered list. If nonempty, read the type's adaptive mask hit bit (32768). On hit take the sole entry or, for two or more entries, a bit (16000) selecting the first on one, otherwise a uniform index among the remainder. Move a hit to the front. A hit supplies all presence decisions, including boilerplate. Insert new masks at the front after the element walk.

Without a mask hit, if any unskipped element is boilerplate, read an adaptive bit (54000) indicating any boilerplate. Its context is the hash of T for singletons or `c:T` otherwise, with T the type name. Skip boilerplate when this bit is zero. Process each unskipped element in order, reading presence (§3.4), predictions and residual values before the next element. Finish with primitive extensions and raw members (§4.5).

The [member prediction procedure](../../docs/proposal/predictions.md) defines element dependency order, expression evaluation and coding, including nested paths and mixed choices. Apply dependency ordering after calendar ordering and before computing singleton key masks. Presence is always transmitted first. Code the decisions for all present rows of this element before the remaining values. Skip rows with no resolved alternative. For each other row, use a model keyed by the first predicted member context, resolved alternative count `k`, and the preceding row symbol when `k > 1` (otherwise zero). Previous starts at zero in each column and changes only for a coded decision. Code escape or hit with initial counts `[1,4]` and increment 16. A hit with `k > 1` also codes a uniform-start index model of size `k` with increment 8. Previous becomes zero on escape or one plus the resolved index on hit. A hit supplies both choice and entire member value. For ordinary coding, omit hit rows and consider a column with any hits partially present. Restore row order before advancing. Conditional models persist for the card.

**Residual column.** Let n be the remaining present rows. If zero, stop. Choice elements use a model per schema element path, uniform-start in choice-type order, increment 16 for more than eight choices or 8 otherwise. Read one choice if n = 1. Otherwise read a bit (16000) selecting one shared choice on one or one choice per row on zero. For n ≥ 2 read an all-equal bit (32768) even with mixed choices. On a hit decode the first value using the first choice type and replicate its value while retaining each row's own choice name.

For n ≥ 2 and one common type, try these routes in order. Each eligible route has a hit bit. A hit completes the column. A complex target below is a schema type other than `Coding` or `Resource` without table rules.

1. For arrays, try extension grouping (16000) if type `Extension` is defined and applicable, then nested arrays (16000) for a complex target.
2. For non-arrays, choose the applicable scalar route. Date-like types with n ≥ 4 use date columns (§6). Quantity, Age, Duration, Count, Distance and SimpleQuantity with n ≥ 3 use Quantity coding (§6). Integer, positiveInt and unsignedInt with n ≥ 3 have a bit (4096) selecting integer series with no siblings. Boolean columns have a bit (4096) selecting four adaptive default models per path. Start the index at zero for this column and update it with `((index << 1) | bit) & 3` after each bit.
3. For either shape, offer daily sets (32768) if the cohort's `daily_set_mode` is active, all original rows still participate and a day list has been decoded. Next, with n ≥ 4 offer an ordinary dictionary (32768). Both start with K = 2 plus a uniform symbol over 31 followed by K ordinary element values. Daily sets use §6. For an ordinary dictionary, if K ≤ 8 and n ≥ 16 read a bit (32768) selecting a first-order model. If selected, code the first index uniformly, then one model per preceding index. Otherwise use one model throughout. Each model has unit initial weights over K symbols and increment 8.
4. With n ≥ 4 and non-array `id`, `string` or `uri`, except `SampledData.data`, offer sequential text (§6). With n ≥ 4 and a non-array complex target, a bit (16000) selects a nested column group with one object per row.

For all remaining rows, including mixed choices, decode one ordinary element value at a time. For `CodeableConcept.text` in this fallback or an all-equal column use the special text procedure below.

**Nested array columns.** Read a constant-length bit (16000). If set read length minus one. Otherwise a bit (16000) selects small lengths. On one read maximum M uniformly over 16 then lengths with fresh unit weights over M+1 and increment 8. On zero read each length as a count. For equal lengths flagged constant through 16, align all positions. For variable lengths with minimum in 2 through 8 align the minimum number. Otherwise align none. Read one column group per aligned position across rows. Concatenate the remaining tails in row order and decode as a cohort.

**Extension grouping.** Read distinct URL count minus one. For two or more URLs a bit (32768) selects a shared URI prefix and a text suffix per URL. Otherwise decode each URL as a URI. Read an any-duplicates bit (56000). For each URL read a duplicate bit (48000) only if the former was set. A URL without duplicates has a bit (32768) indicating exactly one per row, otherwise a fresh default presence model over rows. For a URL with duplicates read per row a default adaptive presence bit, then if present an adaptive single-item bit (16000) or an excess count above two using a local integer model. Start these models fresh per URL. After all counts, read one column group per URL in row order skipping `url`, then restore that URL on each item. Within each row concatenate in URL order. Read an all-canonical bit (8000). If false, each row of length at least two has an identity bit (16000). A nonidentity row selects each next index uniformly from the remaining indices in ascending order, removing it as selected.

**Ordinary elements.** A schema array starts with a bit (1024) selecting array versus raw. For an array read an adaptive length-one bit (8000) per element path, otherwise the length in integer context 1. Offer reference folding for `Reference` arrays (§4.5). A complex target other than `Reference` with at least three items has a bit (4096) selecting a cohort. Otherwise decode each item as a scalar. A non-array directly uses scalar decoding.

A scalar begins with a bit (1024) selecting typed data over raw. A complex scalar is a singleton group. A polymorphic `Resource` first reads its type from `rt_m`. Primitive booleans read a bit (32768). Integers use context 2. Decimals read scale (§4.3) then mantissa in context 2. Date, dateTime and instant use §6. Bound code values use §3.4. URI, URL, canonical, OID and UUID use URI coding. Other strings first offer `Reference.reference` or `SampledData.data` folding where applicable, otherwise use text.

**Text and URI models.** For `CodeableConcept.text` read string versus raw (1024). With a consulting display (§3.3) read a model with weights `[200,220,16,12,8,4]` and increment 8. Modes are literal text, equal display, lowercase, first character uppercase, first character lowercase, uppercase. Use Unicode case mapping here. A display that is a text slot gets a deferred case operation. Without a display read literal text.

Move-to-front lists begin empty. A hit moves the item to the front. An insertion at capacity drops the oldest item. For a skewed index, a sole entry is implicit. Otherwise code a bucket with weights `[40,24,16,12,12,8,6,4,2]` and increment 4, then a uniform offset within the bucket truncated to the list's length. Bucket starts are `[0,1,2,3,4,8,16,32,64]`, ending before 256. Use separate bucket models for text, vocabulary displays, table residuals, URI prefixes and URI indices. Dynamic and exact URI indices share the URI index model.

`code_text` checks a 256-entry literal list and then the 128-entry vocabulary display list. For each nonempty list read an adaptive hit bit (48000 and 60000 respectively). A hit takes a skewed index and completes the text. On both misses a bit (64000) selects a text pool slot on zero or a UUID on one. For UUID read a bit (32768) selecting bare on zero or prefixed with `urn:uuid:` on one, then the UUID payload. Insert either result into the literal list.

**UUID payload.** Use lowercase hexadecimal grouped 8-4-4-4-12 with hyphens. One shared adaptive bit (16000) signals version-4 layout. Read the 16 bytes in display order, uniformly over 256. For version-4 layout only, octet 6 is 0x40 plus a uniform symbol over 16 and octet 8 is 0x80 plus a uniform symbol over 64, zero based. Other spellings pass through as ordinary text.

`code_uri` reads a mode with weights `[200,30,120,100,80,20]` and increment 8.

| Mode | Payload |
| --- | --- |
| 0 | Exact URI. If the 32-entry recent list is nonempty read an adaptive hit bit (16000). A hit selects a skewed index, otherwise read a uniform exact URI index (§3.3). Move the result to the front, warm the text buffer with the canonical URI and read any system alias per §3.3. |
| 1 | UUID payload with `urn:uuid:` prefix. |
| 2 | Skewed index in the 64-entry dynamic URI list. |
| 3 | Skewed index in the 32-entry prefix list, then a text leaf. |
| 4 | A bit (16000) selects a known prefix. On one read a uniform index among merged prefixes, warm the text buffer with the prefix, and read a bit (32768) indicating a further text segment. On zero read the whole prefix as text. Insert the resulting prefix in the prefix list, then read a text leaf. |
| 5 | Entire URI as text. |

Insert modes 3 through 5 into the dynamic URI list. To warm the Pass-1 buffer, append a nonempty string's UTF-8 bytes and LF if the buffer contains fewer than 32,768 bytes before appending.

#### 4.2.2 Typed structural patches

A structural patch with no known target type is raw. Otherwise code a bit (32768) for a single `resource` wrapper. If present, code its contents and restore the wrapper. A typed patch value uses initial counts `[4,8,16,2,2]`, increment 16, with kinds in this order.

| Kind | Payload |
| --- | --- |
| 0 | Raw item |
| 1 | Object of target type, resource-type flag disabled |
| 2 | Patch object below |
| 3 | `$fold` operation 1 through 3, coded as zero-based index in a uniform-start model with increment 16 |
| 4 | Count followed by that many objects of the target type, resource-type flags disabled |

When a recursive field has no complex schema type, use only kinds 0 and 3, with counts `[8,4]` and increment 16. Counts use the shared integer model, context 0. An array index uses context 1. A member name uses a per-type uniform-start model with increment 16 in original schema order, expanding choice names in type order and using one last escape symbol followed by text.

For kind 2 run these steps in sequence. The five presence models are distinct, each initialized at strength 32.

1. Code `$set` presence (60000) followed if present by a patch value of this type.
2. Code `$d` presence (48000). When present, a bit (4096) selects a counted list of member names, otherwise one raw item.
3. Code `$arr` presence (48000). When present, a bit (4096) selects a count followed by pairs of index and patch value of this type, otherwise one raw item.
4. Code `$seq` presence (60000). When present, a bit (4096) selects a counted sequence, otherwise one raw item. Sequence tags with counts `[8,4,2]`, increment 16, select index alone, index followed by patch value, or patch value alone.
5. Code the count of nested patches and each member name followed by its patch value using that member's type.
6. Code remaining-member presence (32768), then the plain fields as one object of this type with the resource-type flag disabled if present. Merge the nested patches.

#### 4.2.3 Finalization

1. Fill text and raw slots, including raw member sets, in the document, structural data, entry extras and envelope.
2. Restore the Bundle resource order (§4.5) while leaving URLs and entry extras at their original positions.
3. Bind prediction slots in each entry resource using these positions and identities. Resolve deferred URL identities and their tails using the reconstructed resource IDs.
4. Reconstruct the structural view (§3.6), merge the saved extras by original entry position, and undo inner-document control quoting.
5. For each explicit local fullUrl in the restored outer Bundle, enforce the spelling and length rules in §4. Reject a missing resource object or an already present `resource.id`, even if equal. Insert the suffix as its string `id`, then restore the envelope.

### 4.3 Exact Values

- **JSON text.** Preserve each JSON number lexeme. A floating-point representation is permitted only where the original spelling can be recovered exactly. Implementations read and write JSON text so that each number keeps its text; the reference host reads JSON with `json_text::parse_json_exact` and writes the decoded document with `json_text::to_json_exact` (exponent spellings such as `1e2` / `1E+2` survive; the exact text boundary below applies before slot quoting).
- **Number escape.** At the JSON boundary only, a number whose spelling changes under the reference arbitrary-precision number parser becomes the string U+001F followed by `#` followed by its original JSON number text. For instance `1E2` uses this escape. Prefix each actual string value beginning with U+001F with one extra U+001F. This rule applies to values, excluding member names. It precedes §4.2 slot quoting. After undoing slot quoting, remove the extra marker from doubled markers and emit a numeric escape as an unquoted number. Check that the suffix is exactly one JSON number, with no leading or trailing whitespace or other tokens. Otherwise quote the complete string as literal text.
- **Integers.** A value takes an integer path only when its text is exactly the decimal form of an `i64` (so `-0`, `1.0`, `1e2`, out-of-range integers do not). Integer series (`code_int_series`) additionally require `|v| < 2^50` for every value, so no predictor's arithmetic leaves `i64`; other values are coded one by one or raw.
- **Decimals.** A `decimal` whose text is `-?(0|[1-9][0-9]*)(\.[0-9]+)?` with at most 18 fraction digits, an `i64` mantissa, and is not `-0` / `-0.0…`, is coded as scale `s` (`uniform(min(s,6), 7)`, then `uniform(s-6, 13)` when 6) and mantissa `m` (`IntModel`); its text is `m` with exactly `s` fraction digits. Quantity columns code one scale per column, the shortest form, the shortest form with at least one fraction digit, or one scale per value. Anything else is a raw value.
- **Raw values** are CBOR (§2.2): an integer when the number text is a plain integer in CBOR range, a float when the shortest `f64` text reproduces the number text exactly (never `-0.0`), otherwise tag `TAG_JSON_NUMBER` (`280`) around the number text.
- **Dates and times** (`date`, `dateTime`, `instant`): `YYYY`, `YYYY-MM`, `YYYY-MM-DD` and `YYYY-MM-DDThh:mm[:ss[.f…]][Z|±hh:mm]` with seconds `00..60`, 1..1000 fraction digits, offset hours `00..23` and minutes `00..59`, whose text is reproduced exactly by the formatter, are coded numerically (§6): precision as a symbol, the day / month / year as deltas, minute of day, seconds, fraction digits, and the offset as a symbol (`none`, `Z`, `-00:00`, or signed minutes, where `+00:00` is 0). Any other string (including invalid dates, any non-ASCII byte) is literal text.

### 4.4 Resource limits

The encoder and decoder enforce the same expansion budgets. Both resolve the Pass-1 slots once, including substitutions caused by repeated values and predictions. The limits measure work and expanded content independently of the input JSON file size. Reject a card that exceeds a budget. A size limit never authorizes dropping fields.

| Limit | Accounting |
| --- | --- |
| 2²¹ items | Shared structural budget for declared counts, copied JSON nodes, one plus the number of schema elements per group, present cells, prediction alternatives per present cell, literal text bytes, and raw CBOR bytes |
| 2²³ bytes | Additional per-card limit for copied member names, strings, and number lexemes in shared values such as dictionary entries, predictions, table rows, and all-equal columns. Charge UTF-8 byte length times copy count. |
| 2¹⁶ + 256L bytes | Additional text-pool limit, with L the range stream length in bytes |
| 2²¹ units per substitution phase | Ordinary pool expansion, prediction binding and filling the bases of deferred identities share a budget. Deferred identities have a fresh budget. A raw item costs node count plus byte payload as above. Text and reference identities cost their copied byte lengths. Each generated Reference in a list also costs 11 units. |
| Depth 128 for JSON, 130 for CBOR | Count from each root at depth zero. A raw pool adds an enclosing array and an exact number can add a tag around its text. |
| 32 column groups deep | At that depth use a raw-members item per object. |
| 64 alternatives | Retain the first 64 specs per element, combining all choice types, before expression evaluation. |

Structural counts are charged before allocating arrays. The reference implementation treats an excessive count as zero and sets the card error flag. A raw pool with the wrong number of items, an invalid required index, or cohort counts failing to sum to the Bundle entry count is an error. The range decoder must reject a stream that requires reading past the supplied bytes. These checks do not replace digest verification or validate clinical content.

### 4.5 Bundle Entries: Identity, References, Order and Extras

For a Bundle root with an `entry` array containing only objects, encode the following fields in order.

1. **Entry extras** (before structural extraction, §3.6). The members of each entry other than a string `fullUrl` and `resource` (`search`, `request`, `response`, `link`, unknown members) are taken off the entries: a bit (60000) for any entry with extras. If set, read the entry count `n` (`IntModel`) and the `n` member sets as one column group of the schema type `Bundle.entry` (§4) with `fullUrl` and `resource` skipped (without that type, each set as a presence bit (50000) and one raw-members item). They are keyed by entry index and do not take part in structural extraction or in Canonical Order; `reconstruct` merges set `i` into entry `i` after `view_reconstruct`.
2. **Bundle header.** Read a bit (4096) selecting the schema type `Bundle` on one or raw members on zero, then the entry count `n`. Stop for zero entries.
3. **fullUrls** in entry order. Code `url_mode` with `uniform(·, 3)`. Mode 0 means no entry has a fullUrl. Mode 1 means every entry `i` has `"resource:{i}"`. In mode 2 code one symbol per entry using one of two adaptive models, both initialized with weights `[8, 8, 2, 8, 8, 1]`, step 16. Use the second model if the previous symbol was 3, 4 or 5, otherwise the first. Choose the first applicable kind in order 0, 1, 2, 4, 5, 3.
   - 0 indicates absence.
   - 1 indicates `"resource:{i}"`.
   - 2 represents `"resource:{k}"` by coding `k − (k′ + 1)` with `IntModel`. Here `k′` is the most recent number in a kind 1 or 2 fullUrl, initially −1. For k above 2⁶³ − 1 use kind 3.
   - 3 carries any other string via `code_uri`.
   - 4 reconstructs `{base}{resourceType}/{id}` from the entry's resource and carries only the base via `code_uri`. The base can be empty.
   - 5 reconstructs `urn:uuid:{id}` from the entry's resource, with no payload. The encoder selects it only for a UUID in the canonical spelling of §4.2.

   Kinds 4 and 5 require an exact match and apply only to the card's own Bundle. Their view contains a deferred-identity slot (U+001F U+0009 *i* U+001F U+0003). After Canonical Order and prediction binding, before `view_reconstruct`, resolve each deferred identity using the reconstructed entry at its original position, treating missing fields as empty strings. Replace every corresponding slot and resolve its tails.
4. **Entry identity.** Entry `i`'s identity is its fullUrl view string, or `"resource:{i}"` when it has none (so a missing fullUrl and `"resource:{i}"` name the entry alike). Its *tail* is, for an identity `http(s)://…/Type/id` (at least three path segments after the scheme), `Type/id`; when the identity view holds a text slot or a deferred-identity slot, the tail is the tail slot (§4.2) of the identity, filled once the identity is. **Reference folding:** a `Reference.reference` string equal to an entry's identity or tail is coded as a fold bit (8000) when the identity list is nonempty. On a miss use literal text. On a hit test index zero (24000), previous folded index (24000), next index (48000), stopping on first success, otherwise take a uniform index in the identity list. Remember the index. Only when that entry has a tail, read one adaptive bit (32768) selecting the tail on one. For any `Reference[]` array of `n ≥ 2` items with a nonempty identity list, read a fold bit (16000). Only a list of single-member references can take this route. On a hit read a contiguous-run bit (16000), then the first index uniformly. For noncontiguous runs each next index equals previous plus one plus a signed integer in context 0. After all indices read the same form bit per eligible item. This array procedure leaves the scalar previous index unchanged. Contained (`#…`) and external references are text.
5. **Resources.** A bit (2000) selects Canonical Order, which requires every entry to hold a resource of a known type.
   - On zero, read per entry the type (`rt_m`, the last symbol = not a known resource), then each known type's cohort in order of first appearance (§4 `code_cohort`), then the other resources each as a presence bit (60000) and a raw value.
   - On one (**Canonical Order**), read the cohort count, then the type (`rt_m`) and number of resources for every cohort. The numbers must add up to `n`. After all type/count pairs, decode each cohort in order via `code_cohort` with sub-cohorts (sub-cohort major). This is the *coded order*, which the encoder chooses (informative: types in order of first appearance; sub-cohorts in same-day precedence order with the `cond_on_cohort` targets of the prior first; within a type the entry order, or the order of the resources' first date/time element when that is out of order). Within a type the encoder gives precedence to rows and sub-cohorts referenced by keyed series predictor terms so the predictor inputs are available when dependent channels are coded. Then `order_mode` `uniform(·, 6) + 1`, which names a stable sort of the coded items `(gi, sg, r)` — `gi` the cohort, `sg` the sub-cohort, `r` the resource as finally decoded: `1` none (the coded order), `2`–`4` by the view's `entrySort` (§3.6.3; only with one), `5` / `6` generic date-major (cohorts of fewer than four resources and resources without a date/time element first, keyed `(0, "", gi, sg)`; others `(1, date, gi, sg)` with the first schema date/time or `Period.start` string of the resource, its first 10 bytes for mode 5, all of it for mode 6). The sorted list is the *predicted order*. Then an adaptive bit (40000) "the entries are in the predicted order"; if not, a permutation (below) with entry `i` holding predicted item `perm[i]`. `resolve_slots` sorts, permutes and puts resource `i` into entry `i` (after the slots are filled, before prediction binding and `view_reconstruct`).
   - **Permutation** of `0..n`. When n ≥ 16 read a uniform-ranks flag (56000). On one, take a uniform rank among the remaining indices at each step, with no other permutation symbols. Otherwise read a reverse bit (56000). Start with previous class and cursor both zero. Indices start in increasing order.
     * While more than one index remains, decode rank class c with the model selected by `min(previous class, 2)`, then set previous class to c. Initial counts are `[16,4,2,1,4]`, `[4,16,2,1,4]`, `[4,4,4,2,8]` with increment 24. For c < 4 the rank is c.
     * For class 4, if `4 ≤ cursor < remaining`, read a continuation symbol with initial counts `[2,1,8]`, increment 8. Symbols 0 and 1 select rank `cursor + symbol`. For symbol 2 or no continuation symbol, read rank as four plus a uniform offset in an alphabet of size `remaining − 4`.
     * Set the cursor to the rank if at least four, otherwise decrement it with a floor at zero. The last rank is implicitly zero. At each step remove the index j at the selected zero-based rank and output j, or `n − 1 − j` with reverse set. Encoders must use valid ranks. The reference decoder clamps invalid ranks to the last available index.
     * The reference encoder estimates relative cost against a uniform permutation for both directions from the same remaining-rank pass. Mode choice and permutation direction require no trial encoding of resources.

**Primitive extensions.** If the schema defines `Extension`, finish each group by reading any primitive extensions (64000). On a hit read distinct name count minus one. For each name a bit (4096) selects a known name. On one take an element index uniformly in this group's reordered elements, followed for a choice by a uniform type index. Prefix the JSON name with `_`. Otherwise read a text name. After all names, process each in order. For a singleton presence is implicit. With multiple rows read all-present (16000). On zero, read one adaptive presence bit per row using a fresh model (40000). Read all selected objects as one `Extension` column group skipping `url`. Non-object primitive extensions remain extras.

**Remaining members.** Read an any-extras bit (63000 for a singleton, 62000 otherwise). If set, take raw members for the singleton or read one presence bit (50000) per row followed immediately by raw members for each present row.

---

## 5. Bit-Exact Unified Range Coder (`range.rs`)

### 5.1 Carryless 32-bit Range Coder

Use unsigned 32-bit registers. Reduce additions, subtractions and left shifts modulo 2³², including the sum in the first renormalization comparison. Use a wider intermediate for the probability product in §5.2. The two renormalization tests short-circuit from left to right. Replace `range` in the second test only when the first test is false and `range < BOT`.

- `low: u32 = 0`, `range: u32 = 0xFFFF_FFFF` (encoder)
- `low: u32 = 0`, `range: u32 = 0xFFFF_FFFF`, `code: u32 = first 4 big-endian bytes` (decoder)
- Constants: `TOP = 1 << 24`, `BOT = 1 << 16`.

**Renormalization** (executed after every symbol):
```text
while ((low ^ (low + range)) < TOP) || (range < BOT && { range = (0u32.wrapping_sub(low)) & (BOT - 1); true }):
    encoder: emit ((low >> 24) & 0xFF) as u8
    decoder: code = (code << 8) | next_byte  # reject on EOF
    low <<= 8
    range <<= 8
```
Encoder flush emits 4 big-endian bytes of `low` (`(low >> 24) .. (low & 0xFF)`).
After the last symbol, the reader MUST have consumed exactly the stream length without overrun and the 32-bit code register MUST equal the final low register. Reject any other termination, including appended bytes. The outer two-byte damage check covers the entire card and cannot replace this test.

### 5.2 Binary Probability Coding (`p0` in `1..=65535`)

Given probability `p0` of bit `0` scaled to `65536`:
```text
mid = ((range as u64 * p0 as u64) >> 16) as u32
bit = 0: range = mid
bit = 1: low = low.wrapping_add(mid); range = range.wrapping_sub(mid)
```
Decoder tests `code.wrapping_sub(low) < mid` -> bit `0`, else bit `1`.

### 5.3 Frequency symbols and models

Use the pre-symbol model to choose the interval. Update the registers and finish renormalizing before updating counts. For `HierKt`, update the global model first, then the selected local model. For adaptive frequency coding, a one-symbol alphabet consumes no bits and skips adaptation. Each following decision sees all updates from prior symbols, including any rescaling.

For a cumulative count C, frequency F and total T, take `step = floor(range/T)`. The decoder's symbol contains `min(floor((code − low mod 2^32)/step), T−1)` in its half-open cumulative interval. Both sides set `low = low + step*C mod 2^32`, `range = step*F`, then renormalize.

* **Uniform.** A limit of 0 or 1 transmits nothing. Up to 65,535, use unit frequencies. Above this, code the high 16 bits uniformly over `ceil(limit/65536)`, recursively. For a partial last block code the low word uniformly over the remaining size. For a full block code high and low bytes separately, each uniformly over 256.
* **BitModel.** Use positive counts, initially `[1,1]`. Seeded models of strength s clamp s to 4 through 512 and use `c0 = clamp(floor((p0*s + 32768)/65536),1,s−1)`, `c1 = s−c0`. Code with `clamp(floor(65536*c0/(c0+c1)),1,65535)`. Add two to the observed count with unsigned 16-bit saturation. At a total of at least 4096, halve each count rounding up.
* **HierKt.** Compute the same probability using effective counts `3*local + global` for each bit. An unobserved, unseeded local contributes zero before its first update. Update both models, creating the local at `[1,1]` when necessary. Hash text contexts using FNV-1a on UTF-8, initial `0xcbf29ce484222325`, multiplier `0x100000001b3`, modulo 2⁶⁴.
* **AdaptiveModel.** Initialize all counts to one unless weights are given. Clamp weights to at least one, then repeatedly halve all counts rounding up until the total is at most 32,768. Use cumulative counts in symbol order. Increment the observed count by the specified step, then halve all counts rounding up when the total reaches 65,000. Increment zero denotes a static model. An alphabet larger than 32,768 uses uniform coding without adaptation.
* **IntModel.** Select nonzero and negative bit models by the low two context bits. Code nonzero, stopping on zero, then negative. For `m = abs(value) − 1`, code bit length b (zero if m is zero) using one uniform-start 65-symbol model with increment 8. Omit the leading one. If b ≥ 2 code the next bit with a model indexed by `min(b,63)`. If b ≥ 3 code the following bit with a separate model indexed by `2*min(b,63) + first bit`. Code remaining bits most significant first with p0 32768. Recover the magnitude by adding one and apply the sign with 64-bit wrapping arithmetic. Unsigned count reads clamp negative results to zero.

---

### 5.4 Adaptive text byte model

The alphabet consists of bytes 0 through 255 and EOS = 256. Context holds the last five symbols, most recent first. Reset all five to EOS at the beginning of each warmup call, each text string and the raw byte array. Retain learned counts throughout the card. For warmup, update every order for each byte with the step specified in §4. LF and NUL update as EOS then reset context. No extra EOS is appended to an unterminated warmup chunk. Strings include a coded EOS and must decode as UTF-8. The counted raw array has no terminator. Reject EOS inside it. Stop on any read past the range stream, including while decoding a literal. The exact history, exclusion, escape and update procedures are in [§3.8](#adaptive-text-decoding).


---

## 6. Unified Numeric, Calendar-Grid & Spatial Predictors (`numeric.rs`)

A plain bit uses the given p0 directly. Adaptive bit models have strength 32 unless otherwise stated. Integer operations use signed 64-bit values with arithmetic right shifts and division truncating toward zero unless specified. Day zero is 1970-01-01 on the proleptic Gregorian calendar. One card shares date, offset and fraction state. Each integer series has a fresh integer model.

[Rust sequence fixtures](sequence-vectors.json) include selected modes, interval parameters and final adaptive weight and activity states. Run `python3 -B spec/fhir-codec/check_sequences.py` to decode these streams in [independent Python](check_sequences.py), including the permutation and shared timestamp procedures. The sibling fixture uses one declared predictor, twice sibling 0 with divisor 1. Each fixture starts a fresh stream and the timestamp fixture shares its calendar across columns.

### 6.1 Numeric procedures

#### Integer series

For an empty series stop immediately. Otherwise read a uniform predictor mode over six symbols. Start a fresh integer model. Read the stride in context 0 for mode 3 or a uniform index over the available Pack sibling specifications for mode 4. An empty list in mode 4 implies no index bits and a zero prediction.

Let `x[i]` be the reconstructed values. Predict zero at i = 0 except for mode 4. Subsequent predictions are as follows.

| Mode | Prediction |
|---|---|
| 0 | First value `x[0]` |
| 1 | Last value `x[i−1]` |
| 2 | Last value plus the previous first difference (zero for i = 1) plus the adaptive correction below |
| 3 | Last value plus the transmitted stride |
| 4 | Pack linear predictor applied to sibling series at position i (§3.4), including i = 0 |
| 5 | `(ema + 128) >> 8`. Start with `ema = x[0] << 8`. After each subsequent value add `((x[i] << 8) − ema) >> 2` to ema. |

Read the first residual with the series integer model in context 0. Each value equals its prediction plus the corresponding residual. Use two's-complement wrapping for signed 64-bit value arithmetic, including differences, shifts and residual sums. Compute the next prediction only after updating any prediction state.

**Mode 2.** Start with six zero differences D, two banks of six zero weights and zero activity A. Do not update on i = 0. Each later step uses bank 1 when A > 768 and bank 0 otherwise. The correction is `(2048 + sum(W[j] * D[j])) >> 12`. After decoding the value:

1. Clip the signed residual to [−32767,32767] to obtain e. Set `norm = 32 + sum(D[j] * D[j])`.
2. For each weight of the selected bank add `(128 * e * D[j]) / norm`, truncating toward zero, then clamp it to [−8192,8192].
3. Set `A = A + ((256 * abs(e) − A) >> 2)`. Prepend the actual first difference, clipped to [−32767,32767], to D and discard the oldest entry.

**Residuals after the first.** For length ≥ 2 read an interval flag (24000). There are two representations.

* **Interval, flag one.** Read low using integer context 0. Read width uniformly over 16. Symbol 15 instead takes the entire width as an unsigned count in context 0, capped at 65535. Step defaults to one. For positive width a bit (60000) on one supplies step in integer context 0, clamped to at least one. Let `shift = max(0, floor(log₂(max(1,width))) − 3)`. Initialize unit counts over `1 + (width >> shift)` groups, increment 2. For each residual decode group g, set `base = g << shift` and read a uniform offset over `min(2^shift, width + 1 − base)`. Output `low + step * (base + offset)`. A zero-width interval costs no symbols per value.
* **Activity, flag zero.** Use seven independent 16-symbol models of unit counts and seven sign models of counts [4,4]. Share a single 64-symbol unit-count model for excess lengths. Symbol models increment by 8. Initially set previous residual p to zero, excluding the first residual. For each step let d equal the predicted value minus the previous actual value and choose context `floor(log₂(1 + min(63,abs(d)) + min(63,abs(p))))`. Read magnitude in the context's 16-symbol model. Symbol 15 signals a length L from the excess model. Read L bits (32768), most significant first, to obtain u. Magnitude is then `14 + 2^L + u`. For nonzero magnitude read the context's adaptive sign bit. The residual is negative exactly when the bit differs from `d < 0`. Set p to the signed residual.

The reference encoder estimates residual costs for the Pack and generic predictors and retains at most three candidates. It scores their residual streams locally. An interval may factor out the exact greatest common divisor of all distances from its minimum. No sample is rescaled approximately.

#### Quantity, SampledData and sequential text

- **Quantity.** Read a hit bit (32768). On a hit, read one object containing the shared members except `value`, using the Quantity subtype, falling back to Quantity or raw members if unavailable. Read maximum decimal scale S uniformly over 5, then an integer series of scaled values with Quantity siblings (§3.4). A uniform symbol over 4 selects how to render decimal places. Mode 0 carries one shared scale uniformly over 5. Modes 1 and 2 remove trailing fractional zeroes down to zero or one fractional places respectively. Mode 3 carries one scale per row uniformly over 5. Bound each scale by S. Divide the scaled integer by the omitted power of ten before rendering. Add the original integer series and its key to the sibling history.
- **SampledData.** Only at `SampledData.data` read a hit bit (16000) before literal text. On a hit read token count, then uniform format over 3 (integer, fixed, minimal). Noninteger formats read scale as 1 plus a uniform symbol over 4. The reference encoder requires every scaled integer to have magnitude below 2⁵⁰, otherwise it falls back to literal text. A bit (62000) introduces a counted list of specials. Each has a zero-based position as an unsigned gap from the previous position plus one (previous initially −1) and a uniform symbol over 3 for `E`, `L`, `U`. Read an integer series of the remaining length using SampledData siblings (§3.4). Merge tokens at their positions with single ASCII spaces, removing trailing fractional zeroes and any orphan decimal point only for minimal format. Store the first 32 successful series, with their scales and keys.
- **Sequential text.** On a hit (48000) read prefix and suffix via `code_text`, zero-padding width uniformly over 19 and one integer series without siblings. Insert each decimal integer between prefix and suffix, with the specified minimum width.

#### Single dates, fractions and offsets

For a date-like scalar read a bit (4096) selecting numeric `code_date` over literal text. In `code_date` read precision with adaptive weights `[1,1,30]`, increment 8 (year, month, day). The shared last day starts at 19723. Read the difference from it in years, calendar months or days respectively using card integer context 2. Replace the shared last day by the first day of the result. For day precision read time presence (32768). With time, read minute of day uniformly over 1440 and seconds presence (32768). With seconds read zero indicator (8000), otherwise seconds uniformly over 61, then fraction presence (60000) and any fraction. Finally read the offset whenever time is present.

**Fraction.** Read length minus one, capped at 15, with initial weights `[2,2,8,2,2,4,1,1,2,1,1,1,1,1,1,1]` and increment 8. Symbol 15 adds the excess beyond 16 from a dedicated shared integer model in context 0. Maximum length is 1000. An adaptive bit (32768) signals all zero. Otherwise take successive chunks of up to nine digits from the left. For a chunk of k digits read uniformly over 10ᵏ and pad with leading zeroes to k places.

**Offset.** Read an adaptive same-as-last bit (4000), initially comparing against no offset. On a hit stop. Otherwise, when the 16-entry recent list has at least two entries, read its adaptive hit bit (16000). On a hit take a uniform position among entries after the first. The first entry was excluded by the preceding miss. Otherwise read a symbol with weights `[4,8,1,4]` and increment 8 for absent, `Z`, `-00:00` or offset. For an offset read an adaptive bit (60000). One means minutes uniform over 2879 minus 1439. Zero means quarter-hours uniform over 193 minus 96. Numeric zero renders as `+00:00`. Move the selected value to the front and set last offset.

#### Date columns

The date-column bit (32768) selects this path. An adaptive identity bit (62000) precedes an optional permutation (§4.5), mapping original row to coded position. Read a bit (48000) selecting the timestamp procedure on one and calendar grid on zero. Only after decoding the column restore row order. On the first successful column set the shared base day to its minimum local day. Store a nonempty active-day bitmap under the calendar key or type name (§3.4), replacing earlier data for that key. Save restored days for subsequent daily sets when every row participated.

**Timestamp procedure.**

1. Read seconds present (16000). If present, read all seconds zero without fractions (8000). Use minute units if either seconds are absent or this second flag is true, otherwise second units.
2. Read common offset (8000), then one offset if common or one per row otherwise.
3. The card starts with an empty sorted axis of signed whole-second instants. When it is nonempty, read a reuse bit (56000).
    * On reuse, if column length equals axis length, read a bit (32768) indicating that ranks are exactly 0, 1, … in order. Otherwise, or when the bit is zero, read one integer series without siblings giving an axis rank per row. Repeated and skipped ranks are allowed. Use the selected instants, leaving the axis unchanged. Encoders must use valid ranks and whole minutes when in minute units. The reference decoder uses zero for a missing rank and truncates seconds divided by 60 toward zero in minute units.
    * Without reuse, read one integer series without siblings of counts since day zero, in column units. Insert each instant, converted to seconds, into the sorted axis in row order. Skip duplicates and stop adding at 4096 distinct instants.
    * Add each offset to the corresponding instant to restore local time. Absent, `Z` and negative zero count as zero. Use Euclidean division by 1440 or 86400 in column units to recover day and time of day.
4. Only in second units read any fractions (32768). If set, read the fraction column below. Build the active-day bitmap over the inclusive local-day span if at most 10,001 days, otherwise leave it empty.

**Fraction column.** Include only rows with a seconds field. If there are none, stop. Read a fixed-width bit (16000). On one read digit count minus one uniformly over nine, then a repeated bit (32768). Read one value if repeated, else one per participating row. Each is uniform over 10 raised to the digit count and padded with leading zeros to that width. On zero use a fresh default bit model for per-row presence, reading each present fraction immediately with the scalar procedure. Absence is distinct from an all-zero fraction.

**Calendar grid.**

1. Read bitmap selection (16000) then minimum day as a signed difference from the shared base or zero in card integer context 0. In delta mode read the remaining nonnegative day gaps in a fresh integer model, context 1. Build the active bitmap for the inclusive span, using 10,001 inactive days if the span exceeds 10,001.
2. In bitmap mode read span minus one in card integer context 0, capped at 2²⁰. If calendar history is nonempty, read a disjoint indicator (56000). When set, read a uniform history index and implicitly skip the selected bitmap's active days as inactive. For all remaining days use §3.4's eight activity models in day order. For active days read whether all additional counts are equal (32768). If equal, read one shared count in context 1. Otherwise read a small-count bit (16000). If set read maximum M uniformly over 16, then use a fresh uniform-start model over M+1 counts with increment 8. Otherwise read each count in card integer context 1. Emit one plus this count copies of each active day.
3. Append the resulting nonempty bitmap and minimum day to calendar history until 32 records are stored. Timestamp columns do not append to this history. Read any times (32768). If false stop. Read all times (32768) and any seconds (32768). If any seconds, read all timed rows have zero seconds (8000). If false, read all timed rows have seconds (8000). Whenever any seconds, read any fractions (32768).
4. Start fresh per-column slot estimates, minute integer model and adaptive bits for exact reference (24000), near reference (48000) and seconds zero (8000). The slot index counts rows within each day from zero, including untimed rows. Unless all have times read time presence (32768) per row. Skip untimed rows.
5. Each local day retains up to eight distinct minute values in first-seen order across grid columns. For a nonempty list read exact reference, then on a miss near reference. Either hit takes a uniform list index. An exact hit determines the minute. Otherwise predict from a near hit or from the slot estimate (default 480). Read a signed delta with minute integer context `min(slot,3)`. Add modulo 1440 and remember the minute if space remains. Without a reference, initialize an unseen slot to that minute or, for absolute delta at most 180, update its estimate by delta divided by four, modulo 1440.
6. Infer seconds presence and zero from the flags where possible. Otherwise read per-row seconds presence (32768) if needed and, with seconds, the adaptive zero bit followed on a miss by seconds uniformly over 61. Read the offset for every timed row. After all rows, if any fractions are indicated, read the fraction column above.

#### Daily sets and spatial matrices

A daily set uses a dictionary of K values (§4.2). Each consecutive run of equal days supplies a known subset size. Use one default bit model per dictionary position across runs. At position i let n be slots left including this one, k the required remaining members and w = 65536 − model p0. For k = 0 or k = n fill the rest implicitly without updating. Otherwise set `p1 = clamp(floor(65536*k*w/(k*w + (n-k)*(65536-w))),1,65535)`, code the bit with p0 = 65536 − p1, update that position's model and decrement k on a hit. Output selected values in dictionary order.

For matrices use the walk, resets and conditioning in §3.4. Skip absent dense rows. An integer matrix first codes a constant flag (48000), followed on a hit by the value in fresh local integer context 0. Otherwise a bit (16000) selects a tight residual interval. If selected, read minimum in local context 0 and width uniformly over 31, then residual offsets using unit weights over width plus one symbols and increment 16. Otherwise read each residual with the local integer model in context 0 on step zero or reset, context 1 elsewhere. A Boolean matrix starts with all-false (32768), otherwise use the four conditional models of §3.4.

### 6.2 Normative Decoder vs. Informative Encoder Heuristics

- **Normative (required for bit-exact decoding)**: `MKV1` envelope & SHA-256 verification, canonical CBOR decoding, flat `resolve_manifest`, `RangeDecoder`, `BitModel` / `HierKt` / `AdaptiveModel` / `IntModel`, Pass-1-warmed `TextPpm` + `StaticTextModel` (`TM01`), `brotli-decompressor` (for `MKV1` pack objects only), the Pass-1 procedure of §4.2 (every model context from shared state), `resolve_slots`, `reconstruct`, `view_reconstruct` and `apply_patch`, the limits of §4.4, and the exact single-stream `SH2` wire sequence.
- **Informative (encoder-side choices, gated behind `#[cfg(feature = "encode")]`)**: 1D predictor mode search (`code_int_series`), calendar bitmap vs. delta dry-run, Daily Set vs. column-dict dry-run, 1st-order Markov dry-run, Canonical Order arrangement, mode and direction search, date-column sort order, `view_strip`, and `structural_diff`. Any conformant encoder may pick simpler or smarter heuristics so long as it emits a valid wire stream.

---

## 7. Publishing and offline resolution

The [release document](../../src/pack-catalog.ts) binds one decoder and one Base to an ordered list of available Packs. This UTF-8 JSON document is distributed independently of any card. The reader pins the SHA-256 of its exact bytes via a trusted channel. The reference serializer writes the following field order with two-space indentation and a final LF.

```json
{
  "decoder": "<SHA-256 of the decoder WASM>",
  "base": "<Base manifest digest>",
  "packs": [
    {
      "name": "summary",
      "hash": "<summary manifest digest>"
    },
    {
      "name": "regional-summary",
      "hash": "<regional manifest digest>",
      "variantOf": "summary"
    }
  ]
}
```

Digests are 64 lowercase hexadecimal characters. The placeholders illustrate the schema. Names and manifest digests must be unique within a selection, including the Base digest. A variant names an existing primary in the same release. No chain of variants is needed. The optional metadata about sizes and examples in the lab's browsing index is outside this document.

**Issuance.** For a known primary use, choose its recommended Pack once. Use Base for generic FHIR or a new use case without a shared Pack. An explicit regional choice can select a variant. A privately distributed Pack requires its own provisioning agreement.

**Installation.** Start with Base. Deduplicate requested names, reject unknown names and add the primary for each requested variant. Select the corresponding manifest hashes in catalog order. Requesting a primary alone leaves variants optional. Verify the decoder digest before loading the module. The [reference installer](../../tools/cards/publication.ts) writes `release.json`, `selection.json` with `release` and `uses`, `decoder.wasm` and the verified object directory. On reopening, check the release bytes against the independent pin and require the selection to reference that release.

For each selected manifest, verify the digest of its exact envelope bytes, then resolve every named child by digest and verify its expected kind. A flat manifest lists the schema, optional text model and ordered vocabulary, prior, table and view pieces directly. Share immutable pieces across installed manifests by digest. Never share card-local adaptive state.

An offline reader accepts the configured Base or an installed manifest digest from §4 and resolves it locally. An implicit Base payload contains no digest, so the application must establish the same Base binding independently of that payload. A missing dependency means unsupported Pack. Substituting a different release or guessing from the record would change decoder state. The card imposes no network lookup, issuer endpoint or stable short-code registry.

A publisher may distribute a new terminology segment and a new manifest that reuses previously published pieces. Reusing pieces reduces download and memory costs. Retain any older manifests and children needed to support issued cards. The proposal is pre-release and does not promise compatibility with experimental encodings.

---

## 8. Issuer assessment and optional thinning

The issuer starts with valid FHIR. The [shape compiler](../../src/card-shape.ts) takes a core set of Bundle constraints (`requires`) and a reviewed `closure` specifying resource fields, coding systems, extension URLs and optional extra rules. The lab’s [rule format](../../cards/README.md#rule-format) uses arrays of objects in `requires` and optional `closure.rules`. Each rule carries a stable `key`, a `human` message and a Boolean FHIRPath `expression`. Keys are unique across both arrays. Publishing prefixes each key with `card-{id}-`. Editing a message or moving a rule preserves its identity. Publish an open profile for the core and a strict profile derived from it. A proposed closure inferred from examples requires author review. A profile declaration alone does not establish conformance.

1. Select the intended use case, release, mode and Pack. Assess the core. Missing required content prevents issuance under that use case in either mode. Generic FHIR remains a separate issuer choice.
2. Open issuance accepts both a strict match and a core-only match. Strict issuance requires all closure constraints as well. The constraints define what is closed. Unconstrained substructure can vary.
3. An issuer may explicitly select an ordered sequence of named Bundle operations from the author or its own policy. Apply them to a copy, keep the original, and show the resulting Bundle and a receipt per change. The [reference issuer](../../src/card-issuer.ts) checks the final shape and compares local references before encoding. It checks duplicate identities, vanished local targets and changed target type or ID, resolving relative REST references against the referring server. This check cannot establish semantic equivalence of clinical content or validate external references.
4. Reject a final candidate that fails the selected mode or reference checks. Encode the selected Bundle once. Keep links outside the thinning operations. A size measurement can inform another explicit issuer selection. Exceeding a QR target leaves the match unchanged and never causes automatic clipping, mode changes or content substitution.

These steps belong to the host. SH2 carries the selected content losslessly and does not transmit a conformance verdict, a thinning instruction or a QR budget.
