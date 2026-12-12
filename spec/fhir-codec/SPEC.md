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
| `8` | `text_model` | Immutable public-lexicon Order-0..3 PPM prior (`TM01` binary format, `StaticTextModel`, §3.8) |

Decoders MUST verify `SHA-256(raw_bytes) == expected_hash` before trusting any object loaded from disk or network.

### 2.2 Canonical RFC 8949 CBOR Rules

All CBOR object payloads (`kind` 1..=6) MUST conform to RFC 8949 Section 4.2 (Core Deterministic Encoding):
- Shortest integer argument encoding (`0..=23` inline, then `u8`, `u16`, `u32`, `u64` big-endian).
- Definite-length arrays, maps, byte strings, and UTF-8 text strings only (no indefinite-length items).
- Map keys sorted in **bytewise lexicographic order of their deterministic CBOR encodings** (RFC 8949 §4.2.1).
- Floats encoded in IEEE 754 `f64` (major 7, ai 27) only when non-integer; exact integers use major 0 (unsigned) or major 1 (negative).
- A JSON number whose text neither an integer nor the shortest `f64` text reproduces (`5.50`, `1e+2`, `-0`, `-0.0`, integers beyond 64 bits) is tag `TAG_JSON_NUMBER` = `280` (major 6) around a text string holding the number's JSON text.
- Text strings in Pack objects MUST NOT contain U+001F (the card's slot marker, §4.2).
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
- `hot_weights`: map `system_uri -> { code -> u16 weight }` (up to 510 hottest codes per system coded via static Tier-0 cumulative frequencies, ~5–9 bits/code).
- `hot_lists`: map `system_uri -> [code, ...]` (optional string-keyed Tier-1 Zipf overflow list; for large Tier-1 lists prefer compact ordinal `PriorObj.hot_ordinals` below).

**Append-Only Multi-Chunk Stacking**: When multiple `vocab` objects in `manifest.vocab[]` define concepts for the same `system_uri` (e.g., `[snomed-gps, snomed-int-delta]` or `[rxnorm-base, rxnorm-delta]`), segments stack in manifest order with cumulative `base_ordinal` (`segment[0]` owns global ordinals `0..N0-1`, `segment[1]` owns `N0..N0+N1-1`, etc.). Appending a delta chunk NEVER shifts existing base ordinals. A `VocabSystem` whose `data` decodes to zero concepts creates no segment and owns no ordinals; its URI is still added to the exact-URI list and the system list (in order of first listing; a URI is listed once). Segment indices count only non-empty segments. A code lookup returns `(segment_idx, in_segment_ordinal)` of the **first** segment (in stacking order) that contains the code; later segments containing the same code are never selected by lookup, although their ordinals still exist and can be addressed by a coded `(segment_idx, ordinal)` pair.

**The `Coding` fast path.** A `Coding` (singleton column group, §4) whose `system` is a string that resolves to a vocabulary system, whose `code` is a string in it, and whose `display` / `version` are absent or strings, is coded as: a hit bit; the system (recent-system MTF hit, else `uniform` over the systems); for a system with aliases, one adaptive bit (an alias was used; model shared by all systems, initial `p0` = 64000/65536) and, if set, the alias index (adaptive model per system, uniform start); the code (recent-code MTF, Tier-0, Tier-1, else segment and ordinal); `display_mode`; `version_mode`; then the **residual**: one adaptive bit (initial `p0` = 60000/65536: the Coding has other members) and, if set, those members — `userSelected`, `id`, `extension`, unknown members — as one column group of the schema type `Coding` with `system`, `code`, `display` and `version` skipped. The view holds the system's URI or the alias used, the code, and the rebuilt display and version. Any other Coding is a miss bit and goes through the column group.

**Reversible Display Transforms & `Coding.version` (`version_mode`)**:
`display_mode` is an adaptive 10-symbol model initialized `[200, 300, 20, 20, 10, 30, 10, 5, 25, 6]`, `version_mode` one initialized `[500, 16, 4]`:
- `display_mode`: `0` absent, `1` exact `pt`, `2` lowercase `pt`, `3` cap-first `pt`, `4` lower-first `pt`, `5` exact `fsn`, `6` `pt + " (" + SNOMED_TAGS[tag_idx] + ")"`, `7` case-flip bitmask, `8` literal string in `sText`, `9` **folded**: the display equals `pt` up to letter case and whitespace. Mode 9 codes a case operation (adaptive model `[4, 8, 4, 4, 2]`: `0` as in `pt`, `1` upper case, `2` lower case, `3` each word's first character upper and the rest lower, `4` per non-whitespace character of `pt` one bit "swap its case" — models by previous bit — where a character whose other case is not one character stays), applied word by word to the whitespace-separated words of `pt`; then one adaptive bit (initial `p0` = 56000/65536): `0` the words keep `pt`'s own whitespace, `1` explicit whitespace: the leading run, one separator between each two words, and the trailing run, each as literal text (`code_text`). The encoder uses mode 9 only when the rebuilt text equals the display.
- `version_mode`: `0` = `Coding.version` omitted, `1` = `Coding.version` equals the matched chunk's `release_version` (**0 extra bytes**), `2` = explicit custom `Coding.version` string in `sText`.

**Consulting coding.** A built-in that needs one coding of a CodeableConcept takes the *consulting coding*: the first coding whose `"{system}|{code}"` (the system written as its canonical URI when it is an alias; a missing part is the empty string) the consulting piece knows, else the first coding. The consulting piece is: the vocabulary for sub-cohort keys (§4) and series keys (§3.4); `calendar_grid.cohort_priors` for the calendar key (§3.4); the `entrySort` rank table for the rank (§3.6.3). `CodeableConcept.text` (§4) is predicted from the display of the first coding with a string display whose system and code the vocabulary holds, else of the first coding with a string display. All of these read the Pass-1 view, so a code coded as literal text is known to nothing.

### 3.4 `prior` (`kind = 4`, Coding Statistics)

A `PriorObj` holds statistics that seed or steer the adaptive models of the card coder. Encoder and decoder MUST use the identical resolved prior, which the manifest digest pins. Given that, the content of a prior only changes how many bits a card needs: no prior value can make a document unencodable or change the JSON a conformant decoder outputs for a card produced against the same prior. A decoder that substitutes, drops or edits a prior does not decode the card correctly, because the prior determines model state and, for `series_predictors`, the meaning of a coded index.

Prior statistics are applied only when the card header flag `has_prior` (`frame_flags` bit 6) is set, with two exceptions: `hot_ordinals` is applied whenever `has_vocab_zipf` (bit 7) is set, and `calendar_grid.cohort_priors` is read whenever a column is coded through the calendar-grid bitmap (the reference encoder takes that path only when `has_prior` is set).

**Context keys.** Several prior maps are keyed by a context string. A model context is the 64-bit FNV-1a hash `ctx_hash(s)` of the UTF-8 bytes of `s` (offset basis `0xcbf29ce484222325`, prime `0x100000001b3`, wrapping multiplication). Element paths have the form `{T}.{e}`, where `T` is a schema type name exactly as in `SchemaObj.types[].name` (for example `Observation`, `Bundle.entry`, `Quantity`, `Observation.component`) and `e` is the schema element name (for a choice element, the stem: `Observation.value`, never `Observation.valueBoolean`). A key whose string never occurs as a context has no effect. The reference Pack builder rejects such keys at build time: a `presence_p0` key must be `any:` or `p:` followed by a schema `{T}.{e}` (and `any:Bundle.{e}` is rejected, the card's Bundle being one object); a `markov_2level` key must name an element with a `boolean` type; an `enum_weights` key a value-set-bound `code` element; a text `ref` of `series_predictors` and every `calendar_grid.cohort_priors` key and `cond_on_cohort` must be a `system|code` the manifest's vocabulary holds (or, for the calendar keys, a resource type).

| Field | CBOR type | Default | Used for |
|---|---|---|---|
| `id` | text | required | Informational. |
| `presence_p0` | map text → uint (u16) | `{}` | Initial probability that an element is absent. |
| `enum_weights` | map text → (map text → uint (u16)) | `{}` | Initial frequencies of value-set-bound `code` elements. |
| `markov_2level` | map text → (map text → [uint, uint]) | `{}` | Initial counts for boolean columns. |
| `numeric_hints` | map text → `{lo, hi, grid}` | `{}` | Not read by the reference coder (see below). |
| `series_predictors` | array of struct | `[]` | Candidate cross-column linear predictors (`McolLinear`). |
| `calendar_grid` | struct | absent | Calendar-grid date coding. |
| `neighbor_predictors` | array of struct | `[]` | Walk order and neighbours for `indexedTables` matrices. |
| `text_dict_chunks` | array of text | `[]` | Warm-up text for the Pass-2 PPM text model. |
| `hot_ordinals` | map text → bytes | `{}` | Tier-1 hot code lists per code system. |

#### `presence_p0`

Key syntax: `any:{T}.{e}` or `p:{T}.{e}`. Value: the probability that the coded presence bit is `0` (absent), as a fraction of `65536`. Presence bits are `1` when the element is present. The coder emits these bits:

- Single object (`m = 1`) of type `T`: one bit per schema element `e` under context `p:{T}.{e}` (skipped when the singleton key-mask cache supplies presence, §4).
- Cohort of `m >= 2` objects of type `T`: one bit under `any:{T}.{e}` (1 = at least one object has `e`); if it is `1`, one bit under `p:{T}.{e}` (1 = every object has `e`); if that is `0`, one bit per object under the context hash `ctx_hash("p:{T}.{e}") XOR 1`, which no `presence_p0` key can seed.

Seeding: for each key, the local model of context `ctx_hash(key)` starts as `BitModel::from_p0(value, 32)`: `c0 = clamp((value * 32 + 32768) >> 16, 1, 31)`, `c1 = max(32 - c0, 1)`. All presence contexts share one `HierKt` (§5.3) whose global model starts as `from_p0(54000, 32)`; an unseeded local starts at `(0, 0)`. The blended probability is `p0 = clamp(((3*l.c0 + g.c0) << 16) / max(3*(l.c0 + l.c1) + g.c0 + g.c1, 2), 1, 65535)`. Every value of a u16 is accepted.

Example (`ips-prior-v1`): `"any:Device.url": 61440` — in a cohort of `Device` resources, `url` is absent from all of them with initial probability 61440/65536 ≈ 0.94. The reference builder gives every `any:{T}.{e}` key a `p:{T}.{e}` twin with the same value (unless the Pack sets one), so the expectation also seeds a single object of the type (which codes only the `p:` bit) and, in a cohort, the "every object has it" bit; keys for `Bundle` itself are `p:` only.

#### `enum_weights`

Key: element path `{T}.{e}` of a primitive `code` element that has a value-set binding (`vs_idx`, §3.2). Value: map from code string to a relative weight (no fixed scale; the reference pieces use `64` for the expected value and `2`–`8` for rare ones). On first use in a card, the model for the path is an `AdaptiveModel` (step 8) over `N + 1` symbols: symbol `i < N` is the `i`-th code of the bound value set in schema order with initial frequency `max(weight, 1)` (weight `1` when the code is not in the map); symbol `N` is the escape ("code not in the value set", followed by the literal string) with frequency `1`. While the total exceeds `32768` all frequencies are halved (`(f + 1) >> 1`, minimum 1). Without an entry the model is uniform. Map entries for codes outside the value set are ignored.

Example: `"Bundle.type": {"document": 2, "collection": 64}`.

#### `markov_2level`

Key: element path `{T}.{e}` of a `boolean` element. Used when a boolean column of a cohort is coded with the boolean fast path: value `i` is coded with model `s = (b[i-2] << 1) | b[i-1]` (missing predecessors count as `0`). Value: map with keys `"00"`, `"01"`, `"10"`, `"11"` — first character `b[i-2]`, second character `b[i-1]` — to `[c0, c1]`, the initial counts for `false` and `true` (each at least 1). Unlisted states start at `(1, 1)`. The models are shared by every column with the same path in the card.

Example (`cycle-log-prior-v1`): `"Observation.value": {"00": [16, 4], "01": [4, 12], "10": [12, 4], "11": [3, 20]}` seeds the boolean column of `valueBoolean` (a choice element, keyed by its stem).

#### `numeric_hints`

Key: element path; value `{ "lo": int, "hi": int, "grid": int (default 1) }`, all required except `grid`. The reference encoder and decoder parse this map but never read it; it has no effect on any card. It is reserved for range-bounded numeric coding.

#### `series_predictors`

Array of `{ "name": text, "terms": [[ref: int | text, weight: int], ...], "divisor": int (default 1), "rounding": text (default "trunc_zero") }`; `name` and `terms` are required. The whole resolved array is the candidate list for integer-series predictor mode `5` (`McolLinear`, §6). When a series selects mode 5, the card codes `uniform(index, max(len, 1))` into this array, so order matters.

Siblings: for a `Quantity`-family column, the integer series of every quantity column coded earlier in the card, in coding order; for `SampledData.data`, the earlier `SampledData` series with the same number of numeric values (at most 32 kept), rescaled to the current decimal scale. Each series carries a *series key*: the consulting coding (§3.3, consulting the vocabulary) `"{system}|{code}"` of the `code` (CodeableConcept) of the object it belongs to, read from the Pass-1 view. Precisely, a column group's objects each have a key: the key of the row they stand for when the group is the column of a non-array complex element (one object per row), else the key of what encloses the group; once the group's `code` element is coded, an object whose `code` has a consulting coding takes that key. A Quantity column's series has the key all its rows share (none if they differ); a value coded row by row (`SampledData.data`) has its row's key. An integer `ref >= 0` indexes siblings from the oldest (`0` = first coded); `ref < 0` counts from the newest (`-1` = most recently coded). A text `ref` names the newest sibling whose series key equals it (so a predictor names leads or components by code, not by the order they were coded in); with no such sibling the term contributes 0. The prediction for position `i` is `acc = Σ weight × sibling[ref][i]` (saturating; a `ref` out of range or a shorter sibling contributes 0), then with `d = max(divisor, 1)`:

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

Array of text. The Pass-2 PPM text model is warmed with step 1 first with every `schema.url_prefixes` entry (one line each) and then, when `has_prior` is set, with each chunk in order. Within a chunk `\n` or NUL ends a line: the end-of-string symbol is updated and the contexts reset.

#### `hot_ordinals`

Map from code-system URI to a CBOR byte string. The reference loader also accepts a CBOR array of unsigned integers (the ordinals themselves, no mode byte); the reference pieces use byte strings. Byte string layout: byte 0 is the mode, then `uvarint count`, then `count` uvarints (unsigned LEB128). Mode `0`: the values are deltas (`ord[0]`, `ord[i] - ord[i-1]`) and the ordinals are their running sums. Mode `1`: the values are the ordinals. Any other mode is an error.

A global ordinal addresses the concatenation of the system's vocab segments in resolved manifest order (§3.3): segment `k` holds global ordinals `base_k .. base_k + size_k - 1`, where `base_k` is the total size of the earlier non-empty segments for the same URI and concepts keep their stored order (sorted bytewise by code). Ordinals outside every segment are skipped. Ordinals are resolved against the vocab stack of the manifest that uses the prior, at manifest resolution time: the same prior object listed by two manifests with different vocab stacks names different codes in each.

The Tier-1 list of a system is: the `hot_lists` codes of its vocab objects, then the codes of `hot_ordinals` in list order, skipping any code that is in Tier-0 (`hot_weights`) or already in Tier-1. A Tier-1 code is coded as a hit bit plus `uniform(index, tier1_len)`, so the list order is part of the coding.

#### Merging several priors

`manifest.prior` objects are merged left to right:

| Field | Rule |
|---|---|
| `id` | replaced by each later non-empty `id` |
| `presence_p0`, `enum_weights`, `markov_2level`, `numeric_hints` | per key, last wins (an inner map is replaced whole) |
| `series_predictors` | append each entry whose `name` is not yet present (first wins) |
| `neighbor_predictors` | append each entry whose `id` is not yet present (first wins) |
| `text_dict_chunks` | append each chunk not already present |
| `hot_ordinals` | per system, append each ordinal not already present |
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
| `entrySort.codeTieTable` | code (encoder only) | integer |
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

**Use** (only when card flag `has_table`, bit 5, is set): whenever the decoder codes a single object (`m = 1`) of a type that has rules, outside a residual (below), it first reads one bit (`p0 = 48000`). If it is `1`, it reads `ri = uniform(rule_count_for_type)`, `row = uniform(row_count_of_rule_ri)` and a residual-present bit (`p0 = 60000`); if that bit is `1`, the residual follows: when 1 to 16 residuals have been coded in the card, one adaptive bit (initial `p0 = 32768`) says it equals one of them, coded then as its recency index (most recent first; the same recency code as repeated text, §4); otherwise it is a patch (§3.7.4, coded with the rule's `target_type`; while it is coded no table rule is consulted). Either way it becomes the most recent of the remembered residuals (at most 16 kept). The object is `apply_patch(compiled_row, residual)` (the compiled row itself when there is no residual; only object rows apply). While `has_table` is set, columns and arrays of a complex type that has rules are not shredded column-wise, so their objects reach the single-object path.

So `{"coding": {"$arr": [[0, {"userSelected": true}]]}}` adds `userSelected` to the row's only coding, and `{"coding": {"$arr": [[0, {"display": {"$fold": 1}}]]}}` upper-cases its display.

**Encoder (informative).** The decoder's object is defined by the row and the residual alone, so the row choice never affects correctness. The reference encoder uses an exact row (`canon_eq`) when one exists. Otherwise, unless the ordinary coder rebuilds the object from the vocabulary alone (every coding known, each display and the text absent or a preferred term up to letter case and whitespace), it takes a row that shares a Coding (`system` + `code`, at any depth) with the object and whose residual `structural_diff(object, row)` is no `$set`, carries no literal string outside `$d` other than `system` URIs and element `id`s (an id costs the same text either way) and is under half the object's JSON text; among several, the shortest. So a reordered, repeated or folded coding, `userSelected`, a Coding `id` or `extension` cost only a small, often repeated, residual; another display or text is cheaper through the ordinary coder (whose vocabulary knows displays) and gets no row.

Example (`dental-chart-table-v1`): rule `dental_status_vcc`, `target_type` `CodeableConcept`, table `dental_statuses`, `key_order` `["present", "missing", "implant", ...]`, template `{"text": "{{display}}", "coding": [{"code": "{{code}}", "system": "https://lab.smarthealth.cards/CodeSystem/dental-chart", "display": "{{display}}"}]}`. Rule `bp_std_cc_rule` in `bp-smbp-tables-v1` uses the template `"{{row}}"`, so each row object is used as is.

### 3.6 `view` (`kind = 6`, Declarative Projection, No Expression Language)

A `ViewObj` describes how the encoder removes predictable parts of a Bundle and how the decoder puts them back. Everything a decoder does with a view is normative.

**Reconstruction is one pure function** of what the decoder holds: the decoded stripped Bundle, the Pack pieces and the strip data on the card. Each step of §3.6.10 reads only the document as the previous step left it, and every prediction, default, lookup and role is computed from that document. The encoder works **by analysis and synthesis**: for each step it computes, on the document the decoder will hold at that step, exactly what that step will produce, and removes a member (or an entry) only when the result equals the input. A wrong prediction therefore costs bytes and never changes decoded output. Nothing depends on array or entry order for meaning; order only makes some predictions hit more often.

**Entry identity (codec-wide).** Entry `i` of a Bundle is named by its `fullUrl` when it has a string `fullUrl`, otherwise by `resource:{i}`, where `i` is its position in that Bundle. Roles, `$ref`, `$nextOfType`, `$allEntriesOfType` and section entry lookups use this identity. View steps that read identities run after every entry is back at its final position, so `i` is always the position in the decoded Bundle. `prepare()` (§8) relies on the same convention: it drops a `fullUrl` only when every reference to the entry is rewritten to `resource:{i}`.

| Field | CBOR type | Default | Meaning |
|---|---|---|---|
| `id` | text | required | Informational. |
| `profiles` | array of `ViewProfile` | `[]` | Projection profiles. |

**Merging.** The profiles of all `manifest.view` objects form one ordered list, in order of first appearance of each profile `id`. A later profile with an `id` already present merges into it: `match` is replaced unless the later one is the default (all fields absent or false); `roles` merges per role name (last wins); `entrySort` is replaced if present; `indexedTables` and `companionViews` are replaced if non-empty; `sectionTemplates` and `bundleDefaults` merge per top-level key (last wins); `resourceRules` are appended. Because the first matching rule wins (§3.6.8), appended rules apply only to resources that no earlier rule matches.

**On the card.** When card flag `has_view` (bit 4) is set and at least one profile is resolved, the card codes the profile number `uniform(p, profile_count + 1)`: `0` = no profile, `p >= 1` = profile `p - 1` of the resolved list. For `p >= 1` the card then carries the strip data in this order:
1. `fullUrlMode`: a bit (`p0 = 32768`); if set, a second bit (`p0 = 32768`) selects mode `2`, else mode `1`; if clear, mode `0` (§3.6.10, steps 4 and 8);
2. the `bundleDefaults` patch (presence bit, then a typed patch with type `Bundle`);
3. section flags as (section index, 4-bit flags) pairs;
4. companion records;
5. the explicit entry permutation;
6. indexed-table data;
7. stripped-entry positions;
8. the resource-rule states (§3.6.8): presence bit; state count `n` (one per entry); the number `k` of distinct states; one bit (`p0 = 60000`): some state has slot patches; each distinct state — its mask (an unsigned integer below `2^63`), when that bit is set its patch count and, when that is non-zero, a rule index `uniform(max(rule count, 1))` and per patch its slot `uniform(max(slot count of that rule, 1))` and the patch (§3.7.4, typed by the slot's member type: from the rule's `selector.resourceType`, or its only `resourceTypeIn`, through the slot's target-path member steps to the member; raw when unknown); then, for `k > 1`, per entry a `k`-symbol index with an adaptive model chosen by the previous two indexes (order-2 context; before the first entries the context index is `k`).

The stripped Bundle follows, and the decoder then runs §3.6.10. In `fullUrlMode` 1 and 2 the stripped Bundle's entries carry `fullUrl` `resource:{i}` with `i` their final position in the Bundle, for the card coder only; reconstruction discards them first.

#### `ViewProfile`

| Field | CBOR type | Default | Section |
|---|---|---|---|
| `id` | text | required | Merge key. |
| `match` | struct | all absent | §3.6.1 (encoder only) |
| `roles` | map text → `RoleDef` | `{}` | §3.6.2 |
| `entrySort` | struct | absent | §3.6.3 |
| `indexedTables` | array of `IndexedTableDef` | `[]` | §3.6.4 |
| `companionViews` | array of `CompanionViewDef` | `[]` | §3.6.5 |
| `sectionTemplates` | map | `{}` | §3.6.6 |
| `bundleDefaults` | map text → any | `{}` | §3.6.7 |
| `resourceRules` | array of `ResourceRule` | `[]` | §3.6.8 |

Empty fields are omitted from the canonical CBOR, except `match`, which is always present.

#### 3.6.1 `match` (encoder only)

| Field | CBOR type | Meaning |
|---|---|---|
| `bundleProfile` | text | Bundle `meta.profile` contains this URL, or this URL followed by `\|` and a version. |
| `anyEntryProfile` | text | Some entry's `resource.meta.profile` matches the same way. |
| `anyEntryCode` | `{ "resourceType"?: text, "system"?: text, "code": text }` | Some entry's resource matches the selector built from these fields (§3.7.2). |
| `always` | bool (default `false`) | Always matches. |

Decoders never evaluate `match`; the profile number is on the card. **Encoder search (informative).** The reference encoder codes the card with the first profile, in resolved order, for which any listed condition holds, then with every other profile and with profile `0` — each profile once with resource rules (and slot patches, §3.6.8) and once with no resource rule applied (no masks: in a large Bundle the column coder carries constant members for less than per-entry masks cost) — then the best of these with rules but without slot patches, then the best with card flag `has_table` cleared, and keeps the smallest card (ties keep the earlier). So a profile is chosen for a real-world Bundle without the lab's `meta.profile` whenever it helps, and a Pack's view or table rules never make a card bigger than coding the same Bundle without them. Every reference Pack also has a structural open-world profile (`always`, predicting nothing that only the lab's own exports carry, such as `meta.profile`), which the search reaches first when the closed profile's conditions do not hold; the reference builder rejects a view without one.

#### 3.6.2 `roles`

Map from role name to `RoleDef` = `{ "resourceType": text (required) }`. A role resolves, on the document as the step that uses it holds it, to the **first entry (document order) whose resource has that `resourceType`**, and as a reference to `{"reference": identity}` of that entry (entry identity above). With no such entry the role is unresolved. No role ever names a fixed position. Roles are used by `$ref` and `$copyFromRole` (§3.6.8), `timestampCopyFrom` (§3.6.7) and `sectionTemplates.role` (§3.6.6).

Example (`ips-view-v1`): `"patient": {"resourceType": "Patient"}`, `"composition": {"resourceType": "Composition"}`.

#### 3.6.3 `entrySort`

| Field | CBOR type | Default | Read by |
|---|---|---|---|
| `enabled` | bool | `false` | encoder (explicit permutation) |
| `rtBuckets` | map resourceType → int | `{}` | decoder and encoder |
| `datePaths` | array of path text | `[]` | decoder and encoder |
| `rankTable` | text | absent | decoder and encoder |
| `datePrefixLen` | uint | absent | decoder and encoder |
| `codeTieTable` | text | absent | encoder only |
| `numericCodeSystems` | array of text | `[]` | encoder only |
| `timeBeforeCodeTypes` | array of resourceType | `[]` | decoder and encoder |

**Decoder.** `entrySort` is read only by Canonical Order `order_mode` 2–4 (§4.5), which the card may use only when the active profile has `entrySort` (regardless of `enabled`). For each candidate `(gi, sg, r)` — `gi` the resource-type group index and `sg` the code subgroup index as coded on the card, `r` the resource — the decoder computes:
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

**Encoder (informative).** When `enabled` is true and the Bundle has at most 32 entries, the reference encoder sorts entries by a key that also uses `codeTieTable` (tie rank of the first value or primary coding the table knows, default `9999`) and `numericCodeSystems` (codes of these systems compared as integers) and, if the order changed, sends the permutation explicitly; the decoder only applies it (§3.6.10, step 3).

Example (`cycle-log-view-v1`): `{"enabled": true, "rtBuckets": {"Patient": 0, "Device": 1, "Condition": 2, "Procedure": 3, "Observation": 4, "MedicationStatement": 4}, "datePaths": ["effectiveDateTime", "effectivePeriod.start", "performedDateTime"], "rankTable": "cohort_rank", "datePrefixLen": 10, "codeTieTable": "code_tie_rank", "numericCodeSystems": ["http://snomed.info/sct"], "timeBeforeCodeTypes": ["MedicationStatement"]}`.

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

**Decoding the table data.** For each indexed table in profile order: one presence bit; if set, for each shared field a presence bit and value; for each layer a presence bit, then the row set (dense: a presence bit per key, then `X` and `X` key indexes `uniform(K)`; sparse: a row count and one `uniform(K)` key index per row), the column data in column order, the layer's **common patch** (a presence bit, `p0 = 56000`, then a patch coded as in §3.7.4 with the layer's `selector.resourceType`), and per-slot patches.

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

**Encoder (informative).** A layer is stripped only when re-rendering its rows reproduces each of its entries exactly; a repeated key in a dense layer becomes an extra row instead of disabling the layer. A deviation from the template that every row shares (a dropped `display`, an added `userSelected`) goes into the common patch once — the part of all row patches that is identical, member by member — and each slot's patch holds only what is that row's own, so a repeated deviation costs about one deviation.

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

All fields are required. The card carries companion records `(cv, mode, pairs)`, where `cv` indexes `companionViews`. The decoder processes the records in reverse order, each against the document as it stands. **Sources** are the entries whose resource matches `sourceSelector` and has a table key at `keyPath`, in document order.
- `mode 0`: the `k`-th source (0-based) at index `si` produces a companion at index `si + k + 1`;
- `mode 1`: the companion goes to `si + k`;
- `mode 2`: explicit `(ti, si, fullUrl?)` triples (`si` indexes the document before insertion).

The companion entry is `{"fullUrl"?: …, "resource": render(template, vars)}` with `source` = the source resource, `row` = the table row and `key` = the key text; only mode 2 can carry a `fullUrl`. Companions are inserted into slots the same way as indexed-table entries. Because resource rules (step 5) run after companions are inserted, the template describes the companion as it stands **before** rules restore their members: members that a rule predicts are left out of the template.

**Encoder (informative).** A record is sent only when inserting it into the stripped document reproduces the document; the encoder tries modes 0, 1 and 2 in that order.

Example (`cycle-log-view-v1`, `flow_to_bleeding`): a `menstrual-flow` observation whose `valueCodeableConcept.coding.code` is a key of `flow_to_bleeding_map` (for example `"flow-heavy": {"bleeding": true}`) produces a `menstrual-bleeding` observation with `"valueBoolean": "{{row.bleeding}}"`, `"subject": {"$copySource": "subject"}` and `"effectiveDateTime": {"$copySource": "effectiveDateTime"}`; its `status` and `category` come back through the Observation rule.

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

#### 3.6.7 `bundleDefaults`

Map from key to value. Two keys are special:
- `metaProfile` (text): predicts `meta` = `{"profile": [value]}`. The patch is member-wise, so an added `meta.lastUpdated` costs only that member.
- `timestampCopyFrom` (`{ "role": text, "path": text }`): predicts `timestamp` = the value (§3.7.1) at `path` in the role's resource (no prediction if unresolved).

Any other key predicts the top-level Bundle member of the same name, with the value verbatim (no template or operator processing). The decoder builds the predicted object on the document as it stands, applies the card's patch to it (`apply_patch`, §3.7.4; a null patch when the card has none) and sets every member of the result on the Bundle.

Example (`ips-view-v1`): `{"type": "document", "metaProfile": "https://lab.smarthealth.cards/StructureDefinition/shc2-ips-bundle", "timestampCopyFrom": {"role": "composition", "path": "date"}}`.

#### 3.6.8 `resourceRules`

`ResourceRule`:

| Field | CBOR type | Default | Meaning |
|---|---|---|---|
| `selector` | `Selector` | required | Resources the rule applies to. |
| `defaultMetaProfile` | text | absent | Declares slot `meta.profile` = `[value]` (member-wise). |
| `defaultIdPattern` | text | absent | Declares slot `id` = the **string** `val_str(render(pattern, {"entry_idx": ei}))`; `"{{entry_idx}}"` gives `"3"`. |
| `defaults` | map text → default spec | `{}` | Declares one slot per top-level member. |
| `sliceDefaults` | map target path → (map text → default spec) | `{}` | Declares one slot per member of the objects a target path addresses. |
| `nestedDefaults` | map target path → (map text → default spec) | `{}` | Same as `sliceDefaults`; its slots follow. |

**Declared slots.** A rule's slots, in bit order, are: `defaultMetaProfile` (target path `meta`, member `profile`), unless `defaults` has `meta`; `defaultIdPattern` (the resource, member `id`), unless `defaults` has `id`; each `defaults` member, by name; then each `sliceDefaults` and then each `nestedDefaults` entry by target path, and within it each member by name. A target-path entry whose value is not an object declares no slots. Slot `b` uses mask bit `b`; at most 63 slots carry bits (`b < 63`), later slots are never set. **Bits are numbered over the declared slots, whether or not a slot resolves**: a default that fails to resolve still owns its bit.

**Target paths** are paths (§3.7.1) from the resource; the empty path is the resource. A slot's **targets** in a resource are the locations of the objects its path reaches (every element of every array on the way, filtered by selection steps); when there are none and the path is plain (member steps only, no selection), the one location the path names, which reconstruction creates (as empty objects along the way) if needed. Examples: `"meta"`, `"identifier[@type=MB]"`, `"target.detailQuantity"`, `"component.valueQuantity"`, `"plan.specificCost.benefit.cost.value"`.

**Masks, patches and reconstruction (step 5).** The card carries one 63-bit mask per entry and, for some set bits, a *slot patch*: that slot's value is then `apply_patch(prediction, patch)` instead of the prediction (the rule index stored with the patches only types their coding; reconstruction always uses the entry's matching rule, and a patch for a slot whose bit is clear does nothing). Let `S` be the document as it stands at step 5 (the snapshot). For every entry `ei` with a non-zero mask, the decoder takes the first rule (in `resourceRules` order) whose selector matches the entry's resource **in `S`**, and for every slot `b` whose bit is set computes the slot's value from `S` (default specs below; `res` = the entry's resource in `S`, `ei` = its position; with its slot patch applied) and its targets in `res`. A slot whose value is unresolved does nothing. Only after all entries are planned does it write: each value is set as the slot's member on each target. Predictions never see each other's writes.

**Default specs.** An array resolves element-wise and is unresolved if any element is. An object with exactly one member that is one of the operators below resolves as listed. Any other object resolves member-wise (each member's value as a default spec; unresolved if any member is), so operators nest: `[{"entity": {"$ref": "patient"}}]`. Any other value resolves to itself.

| Operator | Argument | Result |
|---|---|---|
| `$ref` | role name | `{"reference": identity}` of the role's entry; unresolved if the role is unresolved. |
| `$nextOfType` | resourceType | `{"reference": identity}` of the first entry after `ei` whose resource has that type; unresolved if none. |
| `$copyFromRole` | `{ "role": text, "path": text }` | The value (§3.7.1) at `path` in the role entry's resource; unresolved if the role or the value is missing. |
| `$copySelf` | path text | The value at that path in `res`. |
| `$allEntriesOfType` | resourceType | Array of `{"reference": identity}` for every entry whose resource has that type, in order (possibly empty). |
| `$entryIndexStr` | any value (ignored) | The string form of `ei`. |
| `$tableLookup` | `{ "table": text, "keyPath": text, "field"?: text }` | Row `tables[table][k]`, `k` the table key (§3.5) at `keyPath` in `res`; with `field`, the value at path `field` in that row. Unresolved if any step is missing. |

Examples: `"subject": {"$ref": "patient"}`; `"medicationReference": {"$nextOfType": "Medication"}` (`ips-view-v1`); `"effectiveDateTime": {"$copyFromRole": {"role": "patient", "path": "birthDate"}}` (`growth-chart-view-v1`); `"name": {"$copyFromRole": {"role": "coverage", "path": "class[@type=plan].value"}}` (`insurance-card-view-v1`); `"created": {"$copySelf": "dateWritten"}` (`eye-exam-view-v1`); `"result": {"$allEntriesOfType": "Observation"}` and `"id": {"$tableLookup": {"table": "pgx_diplotype_geno", "keyPath": "valueCodeableConcept.coding.code", "field": "geno_id"}}` (`pgx-cpic-view-v1`); `"sliceDefaults": {"identifier[@type=MB]": {"system": "https://lab.smarthealth.cards/sid/member-id"}}` (`insurance-card-view-v1`).

**Reference builder checks.** The reference Pack builder rejects, as a build error, every path in a view that is ill-formed (§3.7.1), every role, table or resource type a view names that does not exist, a literal `resource:{i}` anywhere in a default or template (an entry's identity is never a fixed position: use a role), and a `defaults` member `meta` with an object value (`meta` is predicted member-wise: `defaultMetaProfile` and `sliceDefaults.meta`, so an export that adds or lacks one `meta` member pays for that member only).

**Encoder (informative).** The reference encoder strips rules as a fixed point that always ends in a state reconstruction reproduces: it first removes every declared slot member whose value equals its prediction on the unstripped document, from all of the slot's targets (an object left empty on a plain member path is removed with it), and — for a slot with one target — a member that differs from its prediction by a patch that is no `$set` and carries no literal string outside `$d` other than `system` URIs (a folded display, a reordered, repeated or extra coding, a system alias, `userSelected`), recording that patch; then it repeatedly recomputes, on the stripped document, each entry's matching rule, each removed slot's prediction and its targets, and puts back every removal whose reconstruction (prediction plus recorded patch) would differ (for an entry that now matches another rule, one removal at a time until it matches again). Removals only shrink, so this terminates. Consequences: a selector may read a member a rule strips, a default may read a member another default predicts, and a slice may select by a member it predicts — such members simply stay explicit when they would not come back. A member a rule predicts but the record lacks (an `id` or `meta.profile` that `prepare()` stripped) costs only its clear bit, and states are coded as a palette of distinct states, so an absent predicted member costs about as little as a present one and a deviation every entry shares is sent once. Slot patches cost per distinct state, where the column coder may carry an explicit member across a cohort for less: the encoder search (§3.6.1) also codes its best profile without slot patches and keeps the smaller card.

#### 3.6.9 Selector, template and patch definitions

Selectors, paths, templates and patches are defined in §3.7.

#### 3.6.10 Reconstruction order

Given the profile and the decoded strip data, the decoder transforms the decoded (stripped) Bundle in this order. Each step sees the document as left by the previous step.

1. Indexed-table entries (§3.6.4) are rendered and re-inserted.
2. Companion entries (§3.6.5) are rendered and inserted, records in reverse order.
3. If an explicit permutation is present and its length equals the entry count, entry `i` moves to position `perm[i]`.
4. If `fullUrlMode` is 1 or 2, every entry's `fullUrl` is removed (entry identity is now the position).
5. `resourceRules` (§3.6.8), if the card has masks.
6. `sectionTemplates` (§3.6.6), if the card has section flags.
7. `bundleDefaults` (§3.6.7), if the profile has any.
8. If `fullUrlMode` is 1, every entry gets `fullUrl` `resource:{i}` (`i` = final position).

The encoder strips in the opposite order: it notes `fullUrlMode` (1: every entry had `fullUrl` `resource:{i}`; 2: no entry had a `fullUrl`; else 0) and in modes 1–2 removes the `fullUrl`s; then bundle defaults, sections, resource rules, the entry permutation, companions, indexed tables; in modes 1–2 it finally gives each kept entry `resource:{i}`, `i` its position in the input (informative: found by matching the kept entries in order against the entries before the permutation, companion and table steps; a wrong match, possible only between identical entries, costs bits but not correctness, since reconstruction drops these `fullUrl`s). As a backstop it may check that the whole reconstruction reproduces the input and otherwise send profile 0.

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

**Coding a patch.** Patches occur as the `bundleDefaults` patch (type `Bundle`), as indexed-table common and per-slot patches (the layer's `selector.resourceType`), as table-rule residuals (§3.5, the rule's `target_type`) and as resource-rule slot patches (§3.6.8, the slot member's type). With an unknown type a patch is raw CBOR. Otherwise one bit (`p0 = 32768`) says the patch is an entry wrapper `{"resource": X}` (an object whose only member is `resource`, an object), in which case `X` is coded as a *patch value* of the type, else the patch itself is. A patch value for a complex type `T` is a symbol (adaptive, initial frequencies `[4, 8, 16, 2, 2]`): `0` raw CBOR; `1` an object of `T` with no sentinel key at any depth, coded as an object of the schema type (§4) without the `resourceType` flag; `2` a *patch object* (below); `3` `{"$fold": k}`, then `k - 1` (adaptive 3-symbol model, uniform start); `4` a non-empty array of objects: the count, then each as an object of `T` as in `1`. For a primitive member only `0` and `3` exist (a bit-like 2-symbol model, initial frequencies `[8, 4]`). A patch object of type `T`: one adaptive bit each (initial `p0` 60000, 48000, 48000, 60000) for `$set`, `$d`, `$arr`, `$seq` being present; `$set` as a patch value of `T`; `$d` as a bit (all strings), the count and each name as a *member name*; `$arr` as a bit (all items `[i, sub]`), the count and per item `i` and `sub` as a patch value of `T`; `$seq` as a bit (an array), the count and per item a tag (adaptive, initial `[8, 4, 2]`): `0` an index, `1` an index and a patch value of `T`, `2` an item coded as a patch value of `T`; then the count of members whose value is itself a patch (an object with a sentinel key at some depth), each as a member name and a patch value of the member's type (its complex schema type, or none); then one adaptive bit (initial `p0 = 32768`) "other members", and if set those members as one object of `T` without the `resourceType` flag. A member name of `T` is a symbol over `T`'s JSON member names in schema order (a choice element by each type's name) plus one escape (adaptive model per type, uniform start); the escape is followed by the name as text.

### 3.8 `text_model` (`kind = 8`, `TM01` Static Text Prior)

A `TextModelObj` is a static byte n-gram prior (`StaticTextModel`) that the Pass-2 PPM text coder blends into cold contexts when the card's `payload_codec` is `1` (§4). Its payload (after the optional Brotli layer of §2.1) is a binary stream, not CBOR. `uvarint` is unsigned LEB128 (§3.4 `hot_ordinals`).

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
o3_keys    n3 × uvarint           deltas of the ascending 24-bit keys (b2 << 16) | (b1 << 8) | b0
o3_len     n3 × uvarint           pairs per order-3 context
o3_pairs   Σo3_len × (u8 sym, u8 weight)
```

`b0` is the byte just before the symbol being coded, `b1` the one before it, `b2` the one before that. A context lookup returns the pairs of its key in stored order (an absent key returns none); a truncated pair array is an error, trailing bytes are ignored. Order-1..3 lookups are made only when all bytes of the context are real bytes (not the string-start marker), so the model never predicts the first byte of a string from orders 1–3.

Blending (reference `TextPpm::code_sym`, given here so the fields can be interpreted): at orders 3, 2, 1 the static pairs are used only while the dynamic weight of the context is below 8. Dynamic weights are then multiplied by 6 (capped at 16384), and each non-excluded static pair contributes `clamp(round(max(weight, 1) × B / S), 1, 28)`, added to the symbol's dynamic weight if it has one, where `S` is the sum of `max(weight, 1)` over the non-excluded static pairs and `B` is 28 when the context has no dynamic observations and 14 otherwise; the escape weight becomes `clamp(6 × dyn_unique + max(2 × static_only_symbols, 4 if any), 1, 256)`. At order 0 each byte's weight is `min(4 × dynamic + ((o0 + 3) >> 2), 16384)`. Orders 4 and 5 never use the static model.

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
                                 Pass 2: Pass-1-warmed Order-0..5 PPMD text pool + optional raw-pool CBOR bytes
```

Total framing overhead:
- `hash_mode = 3` (**Primary 32 B SHA-256**): `3 + 1 + 32 = 36 B` (comparable to `+35 B` bespoke WASM codec framing).
- `hash_mode = 2` (16 B truncated SHA-256): `3 + 1 + 16 = 20 B`.
- `hash_mode = 1` (1 B registered alias): `3 + 1 + 1 = 5 B`.
- `hash_mode = 0` (A0 baseline, no manifest): `3 + 1 + 1 = 5 B`.

The stream starts with one bit `is_env` (`1` for an SHC2 card envelope `{"bundle": <FHIR Bundle>, "shlink"?: {...}}`, `0` for anything else). When `is_env == 1`, a presence bit and the optional `shlink` (`url`, 43-char base64url 32-byte `key`, `exp`, `flag`, `label`, other members as one raw item) follow, then a presence bit and the envelope's other members as one raw item, before `bundle` enters the view profile (§3.6) and the columnar coder. Pass 1 and Pass 2 are defined in §4.2; the decoder's output is `finalize` (§4.2) of what they produce.

Pass 2 initializes `TextPpm` from `schema.url_prefixes` + optional `prior.text_dict_chunks` (step `1`), warms it (step `2`) with the Pass-1 warm-up text (vocabulary displays and URIs placed in the view, in coding order), then codes the text pool in slot order, each string terminated by `EOS = 256`, and, when the raw pool is non-empty, its length-prefixed CBOR bytes (§4.3). When `payload_codec == 1`, `TextPpm` blends the manifest's immutable `StaticTextModel` (`TextModelObj`) into cold Order-0..3 contexts (`dyn_sum < 8`).

Within Pass 1, **Uniform Dremel Recursive Columnar Shredding** (`dremel.rs`, `code_column_group`) unifies singletons (`m == 1`), cohorts (`m >= 2`), nested complex/`BackboneElement` arrays, and `extension[]`-by-URL shredding into ONE schema-driven recursive walker with purely domain-agnostic fast-paths:
- **Bundle entries (§4.5)**: entry extras through `Bundle.entry`, fullUrls, entry identity and reference folding, and **Canonical Order**: resources coded as cohorts in an order the encoder chooses, then a predicted order (`order_mode` 1..6: 1=coded order, 2=profile cohort-major, 3=profile date-major, 4=profile timestamp-major, 5=generic date-major, 6=generic timestamp-major) and a permutation from it to the entry order.
- **Uniform `extension[]`-by-URL Shredding**: At any nesting depth, when a column of `np >= 2` typed objects carries `Extension[]` arrays with repeated URLs (`1..=64` distinct URLs, `total_items > distinct_urls`), distinct `extension.url`s are coded once (factoring any shared `>= 8 B` delimiter-aligned URL prefix when `>= 2` URLs are non-exact), per-URL row presence/counts are coded via `BitModel`/`IntModel`, each URL's `Extension` values (with `url` elided) recurse directly into `code_column_group`, and a 1-bit `all_canon` flag (with exact Lehmer permutation fallback) preserves original array order losslessly.
- **Recursive `BackboneElement` & Complex Column Shredding**: Complex/BackboneElement array columns (`np >= 2`, `total_items >= 3`, excluding `Coding` and `TableRule` types) encode lengths via a 1-bit `const_len` fast-path or compact `AdaptiveModel`/`IntModel`, align constant-length slots (`<= 16`) or common prefix slots (`2 <= min_len <= 8`) across rows via recursive `code_column_group` (enabling cross-slot `McolLinear` prediction & constant-code/unit elision), and flatten any variable-length tail into `code_cohort`; single-resource complex arrays (`n >= 3`) and non-array complex columns (`np >= 4`) recurse through the exact same walker.
- **Adaptive Choice (`[x]`) Models & Singleton Key-Mask MTF**: Schema choice elements (`elem.is_choice()`) code their active choice index through a per-path `AdaptiveModel` (step `16` when `n_ct > 8`, else `8`). Singleton objects (`m == 1`, `3 <= elems.len() <= 128`, `skip_elem == None`) maintain a 4-entry per-`type_id` MTF cache of recently seen `u128` element-presence bitmasks gated by a per-type `BitModel`, skipping `has_boilerplate` and per-element presence scans on cache hit.
- **Boilerplate Elision & Primitive Extensions**: Types containing `ELEM_FLAG_IS_BOILERPLATE` elements emit a single adaptive `has_boilerplate` bit; FHIR primitive extensions (`_<elem>` objects) are coded by element index and as a column of the schema type `Extension` (§4.5).
- **String, URI, `CodeableConcept.text`, & Reference Folding**: `code_text` and `code_uri` encode `urn:uuid:` strings as one adaptive bit (version-4 layout: version nibble `4`, variant `10`) and the 16 bytes uniformly, leaving out the 6 fixed bits when the bit is set and maintains a 256-entry skewed-MTF deduplication cache plus a 128-entry `seen_vocab_displays` MTF cache; `code_uri` factors exact vocab URIs (for a system with aliases followed by the alias bit and index of §3.3, so an alias spelling costs about one bit), `urn:uuid:`, dynamic seen URIs, dynamic URI prefixes, and `schema.url_prefixes`; `CodeableConcept.text` folds exact and case-variant matches against the consulting display (§3.3; `cc_text_mode_m`); references fold against the entries' identities (§4.5). Non-array `id`/`string`/`uri` columns (`np >= 4`) sharing a common prefix and suffix around ASCII integers encode prefix, suffix, pad width, and integer sequence via `code_int_series` after verifying exact lossless string reconstruction.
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

- **JSON text boundary**: `shc2_encode` and `shc2_prepare` read JSON text with `parse_json_exact` and `shc2_decode` / `shc2_prepare` write it with `to_json_exact` (§4.3), so number texts survive; hosts pass and return JSON text unchanged (the TS host exposes the decoded `text`; its `doc` is `JSON.parse(text)`).
- **Traps**: a valid card never traps and a malformed card returns an error code (§4.4). A trap still leaves a WASM instance unusable, so hosts replace a trapped instance and replay its loaded objects, aliases and baseline (the TS host does this and reports the failed call as `MerkleWasmError` code `TRAP`).

### 4.2 One Code Path: the Pass-1 View

The card format is defined by one procedure that both directions run. Each coding step is written once over the symmetric `Wire` (`range.rs`): it receives a *slot* (a JSON value, string, number list, …), and

1. computes every model, context, prior selection, cache key and predictor from **shared state** only: the coder state (`State`: adaptive models, MTF caches, the date state `CalSharedState`, the active view profile), the pieces, and the **Pass-1 view** of everything coded so far;
2. codes its symbols; the encoder chooses each symbol by looking at its input, the decoder reads it — this choice is the only place the input is consulted (encoder search, dry runs and "does the prediction reproduce the input" checks are informative, §6.1);
3. writes the slot from the coded symbols only. On the encoder the input in the slot is consumed and replaced by exactly what the decoder writes.

So after every step both sides hold the same Pass-1 view, and a context computed from it cannot differ between them. The encoder never derives model state from its input.

**Pass-1 view.** The Pass-1 view equals the final document except for two kinds of slot, which stand for values carried in Pass 2:

| Slot | Text | Stands for |
|---|---|---|
| text slot | U+001F U+0002 *i* U+001F U+0003 | the *i*-th string of the text pool (anywhere inside a string or member name) |
| case slot | U+001F U+0004 *op* *i* U+001F U+0003 | text slot *i* with case operation *op* (`L` lower, `C` first upper, `l` first lower, `U` upper) |
| tail slot | U+001F U+0005 *v* U+001F U+0006 | the last two `/`-separated segments of the filled view string *v* (bundle reference folding) |
| raw slot | U+001F U+0007 *i* U+001F U+0003 | a whole value: the *i*-th item of the raw pool |
| raw-members slot | member name U+001F U+0008 *i* U+001F U+0003 | the members of raw item *i* (an object), merged into the enclosing object |
| deferred-identity slot | U+001F U+0009 *i* U+001F U+0003 | the fullUrl of entry *i* of the card's Bundle, `{base}{resourceType}/{id}` (§4.5 kind 4), filled after the other slots; a tail slot around it waits for it |

*i* is a decimal slot number; slots are numbered in the order the steps hand them out (`code_text` for literal strings, `code_raw` / `code_raw_members` for raw values). A literal string's slot is final in the view: a context that reads it sees the same opaque slot on both sides (for example, a coding whose `code` is literal text matches no calendar prior key, §3.4). Caches of earlier strings (`seen_texts`, `seen_dyn_uris`, `recent_uri_prefixes`, `bundle_refs`) hold view strings and are hit by index; the encoder compares a view string with its input by filling the slots from its own pools.

Pack strings (vocabulary codes, displays and URIs, schema value sets and URL prefixes, table rows) MUST NOT contain U+001F, and input strings reach the view only as slots, so every U+001F in a Pass-1 view belongs to a slot.

**Steps.** Pass 1 is: `is_env` and the envelope (§4); the view profile index and its coded data (`code_view_strip`, §3.6); the root (`code_root`: a Bundle whose entries are all objects goes to `code_bundle`, a resource of a known type to the schema walker, anything else to the raw pool). Within the schema walker (`code_column_group`, §4) an object's members are rebuilt element by element in schema order; a resource type's `resourceType` is coded by that same step as one flag per object (present and equal to the type name; model per type and previous flag), never by its callers; any other value of it is an ordinary extra member. Patch objects (`code_typed_patch` modes 1 and 2) carry no `resourceType` by definition and code no flag. `code_typed_patch` codes `uniform(mode, 4)`: `0` raw, `1` an object of the target type, `2` `{"resource": object}`, `3` a patch with sentinels (`$set`, `$d`, `$arr`): presence bits for the three; `$set` as an object of the type (else raw); `$d` as a count and member names (text; raw unless all strings); `$arr` as a bit (well formed), a count and per item the index (`IntModel`) and the element patch — a bit (object; else raw), a bit (has sentinels: a nested mode-3 patch of the type, else an object of the type); then the count of members whose value is itself a patch with sentinels, each as its name (text) and, for an element of one complex type, a nested mode-3 patch of that type (a bit; else raw); then the remaining members as one object of the type. A per-field residual inside a predicted member therefore costs about what the changed field costs.

**Canonical Order.** When a Bundle's resources are coded cohort by cohort (§4.5), the Pass-1 view holds entry `i`'s fullUrl and resource `i` of the coded (cohort-major, sub-cohort-major) order, with each resource's `(group, sub-cohort)` ids, the `order_mode` and the permutation; the order is applied by `finalize`. Entry extras are part of the view per entry index.

**`finalize`** (decoder output): fill every slot from the two pools (string slots by substitution, raw slots by the raw value, raw-members slots by merging), then apply Canonical Order (sort the coded resources by `order_mode` on their filled values, apply the permutation, put resource *i* into entry *i*), then `view_reconstruct` (§3.6.10), then merge entry extras set *i* into entry *i*, then re-wrap the envelope. The encoder may run the same `finalize` on its own view and pools to check a card before issuing it.

### 4.3 Exact Values

- **JSON text.** Numbers are JSON number texts and are never converted to binary floating point. Implementations read and write JSON text so that each number keeps its text; the reference host reads JSON with `json_text::parse_json_exact` and writes the decoded document with `json_text::to_json_exact` (exponent spellings such as `1e2` / `1E+2` survive; a string starting with U+001F is carried with one extra leading U+001F internally).
- **Integers.** A value takes an integer path only when its text is exactly the decimal form of an `i64` (so `-0`, `1.0`, `1e2`, out-of-range integers do not). Integer series (`code_int_series`) additionally require `|v| < 2^50` for every value, so no predictor's arithmetic leaves `i64`; other values are coded one by one or raw.
- **Decimals.** A `decimal` whose text is `-?(0|[1-9][0-9]*)(\.[0-9]+)?` with at most 18 fraction digits, an `i64` mantissa, and is not `-0` / `-0.0…`, is coded as scale `s` (`uniform(min(s,6), 7)`, then `uniform(s-6, 13)` when 6) and mantissa `m` (`IntModel`); its text is `m` with exactly `s` fraction digits. Quantity columns code one scale per column, the shortest form, the shortest form with at least one fraction digit, or one scale per value. Anything else is a raw value.
- **Raw values** are CBOR (§2.2): an integer when the number text is a plain integer in CBOR range, a float when the shortest `f64` text reproduces the number text exactly (never `-0.0`), otherwise tag `TAG_JSON_NUMBER` (`280`) around the number text.
- **Dates and times** (`date`, `dateTime`, `instant`): `YYYY`, `YYYY-MM`, `YYYY-MM-DD` and `YYYY-MM-DDThh:mm[:ss[.f…]][Z|±hh:mm]` with seconds `00..60`, 1..1000 fraction digits, offset hours `00..23` and minutes `00..59`, whose text is reproduced exactly by the formatter, are coded numerically (§6.2): precision as a symbol, the day / month / year as deltas, minute of day, seconds, fraction digits, and the offset as a symbol (`none`, `Z`, `-00:00`, or signed minutes, where `+00:00` is 0). Any other string (including invalid dates, any non-ASCII byte) is literal text.

### 4.4 Limits for Malformed Cards

A valid card never traps the decoder; a malformed card yields an error, never a trap or unbounded work:
- Every count read from the wire (array lengths, item counts, run lengths, pool lengths, raw byte length) and every copy of an already-coded value (all-equal columns, dictionaries, repeated patches, table rows, shared Quantity members) draws on one per-card budget `CARD_ITEM_BUDGET` = 2^21 items (one per node plus string bytes; each column group also draws one per schema element). Past it a count reads as 0, decoding stops, and the card is an error. The encoder runs the same accounting and refuses a card the decoder would reject.
- The text pool holds at most `card_text_budget(L)` = 2^16 + 256·L bytes, where L is the length of the range-coded stream (no real text compresses 256:1 under the PPM coder; the encoder refuses a card that would exceed it); filling slots in `finalize` may add at most `CARD_ITEM_BUDGET` bytes / items.
- Column groups nest at most `MAX_GROUP_DEPTH` = 32 deep; at that depth each object is coded as one raw-members item (both sides know the depth).
- Indices read from the wire select from lists both sides hold; an index into an empty list marks the card corrupt.
- The encoder's flush writes exactly the bytes the decoder reads, so decoding a complete stream never reads past its end; a decoder that needs bytes past the end reports a truncated card.
- Cohort counts under Canonical Order must add up to the entry count; otherwise the card is corrupt.

### 4.5 Bundle Entries: Identity, References, Order and Extras

A Bundle root (`resourceType` `"Bundle"`, every `entry` an object) is coded in this order; nothing here depends on the order or the identifiers the entries happen to have, and order and identifiers cost only what they add.

1. **Entry extras** (before the view profile, §3.6). The members of each entry other than a string `fullUrl` and `resource` (`search`, `request`, `response`, `link`, unknown members) are taken off the entries: a bit (any entry has some); if set, the entry count `n` (`IntModel`) and the `n` member sets as one column group of the schema type `Bundle.entry` (§4) with `fullUrl` and `resource` skipped (without that type, each set as a presence bit and one raw-members item). They are keyed by entry index and do not take part in the view profile or in Canonical Order; `finalize` merges set `i` into entry `i` after `view_reconstruct`.
2. **Bundle header** through the schema type `Bundle` (or as raw members), then the entry count `n`.
3. **fullUrls**, in entry order: `url_mode` `uniform(·, 3)`: `0` no entry has a fullUrl; `1` entry `i` has `"resource:{i}"`; `2` one symbol per entry from an adaptive 5-symbol model (initial frequencies `[8, 8, 2, 8, 8]`; context: whether the previous symbol was `3` or `4`): `0` absent, `1` `"resource:{i}"`, `2` `"resource:{k}"` with `k − (k′ + 1)` (`IntModel`, `k′` the number of the last `resource:` fullUrl so far, `−1` at first), `3` any other string (`code_uri`, so a `urn:uuid:` costs its 16 bytes and an absolute URL its prefix and leaf), `4` a **deferred identity** `{base}{resourceType}/{id}` of the entry's own resource: only the base is coded (`code_uri`; `""` for a relative fullUrl, and a repeated server base costs a few bits), and the view holds the entry's deferred-identity slot (U+001F U+0009 *i* U+001F U+0003). Kind `4` is only for the card's own Bundle (the first Bundle coded); in a Bundle nested in a resource it does nothing. `finalize`, after the slots are filled and Canonical Order is applied and before `view_reconstruct`, sets deferred identity `i` to the base followed by entry `i`'s `resourceType`, `/` and `id` (missing ones as `""`) and replaces every deferred-identity slot, and every tail slot of one, by it. The encoder uses kind `4` only when the fullUrl is exactly that string.
4. **Entry identity.** Entry `i`'s identity is its fullUrl view string, or `"resource:{i}"` when it has none (so a missing fullUrl and `"resource:{i}"` name the entry alike). Its *tail* is, for an identity `http(s)://…/Type/id` (at least three path segments after the scheme), `Type/id`; when the identity view holds a text slot or a deferred-identity slot, the tail is the tail slot (§4.2) of the identity, filled once the identity is. **Reference folding:** a `Reference.reference` string equal to an entry's identity or tail is coded as a fold bit, the entry index (`0`, the previous folded index, the next one, else `uniform(·, n)`), and — only when that entry has a tail — one adaptive bit (identity / tail). A `Reference[]` array of `n ≥ 2` items that each hold only a folding `reference` codes a bit, the indices (one contiguous run from a start, or a start and `IntModel` gaps) and the same form bit per item. Contained (`#…`) and external references are text.
5. **Resources.** A bit: every entry holds a resource of a schema resource type.
   - If not: per entry the type (`rt_m`, the last symbol = not a known resource), then each known type's cohort in order of first appearance (§4 `code_cohort`), then the other resources each as a presence bit and a raw value.
   - If so (**Canonical Order**): the cohorts — their count, per cohort the type (`rt_m`) and the number of resources, which must add up to `n` — each coded by `code_cohort` with sub-cohorts (sub-cohort major); this is the *coded order*, which the encoder chooses (informative: types in order of first appearance; sub-cohorts in same-day precedence order with the `cond_on_cohort` targets of the prior first; within a type the entry order, or the order of the resources' first date/time element when that is out of order). Then `order_mode` `uniform(·, 6) + 1`, which names a stable sort of the coded items `(gi, sg, r)` — `gi` the cohort, `sg` the sub-cohort, `r` the resource as finally decoded: `1` none (the coded order), `2`–`4` by the active profile's `entrySort` (§3.6.3; only with one), `5` / `6` generic date-major (cohorts of fewer than four resources and resources without a date/time element first, keyed `(0, "", gi, sg)`; others `(1, date, gi, sg)` with the first schema date/time or `Period.start` string of the resource, its first 10 bytes for mode 5, all of it for mode 6). The sorted list is the *predicted order*. Then an adaptive bit "the entries are in the predicted order"; if not, a permutation (below) with entry `i` holding predicted item `perm[i]`. `finalize` sorts, permutes and puts resource `i` into entry `i` (after the slots are filled, before `view_reconstruct`).
   - **Permutation** of `0..n`: positions in order; at each, the rank `r` of its item among the items not yet placed, coded (unless one item is left) as a class `min(r, 4)` from one of three adaptive models (context: previous class `0`, `1`, else) and, for class `4`, `r − 4` uniformly over the `left − 4` remaining ranks. The predicted order costs one bit, an order close to it a fraction of a bit per entry, a random order about `log2(n!)` bits.

**Primitive extensions** (`_elem` members whose value is an object) of a column group's objects are coded after its elements: a bit (any); the number of distinct names; per name a bit (it is `_` + the JSON name of an element of the type), then the element index `uniform(·, #elements)` and, for a choice element, the type index — else the name as text; then per name which objects carry it (implicit for one object; else an all bit, else one adaptive bit per object) and the values as one column group of the schema type `Extension` with `url` skipped. So `_status` costs about what the same extension costs in `extension`. An `_elem` whose value is not an object is an extra member (raw).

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
     - The decoded value is `mag + 1` with the sign applied in wrapping 64-bit arithmetic, so `i64::MIN` (`mag = 2^63 - 1`) round-trips.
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
   - **Single values** (`code_date`, every precision): precision symbol (`CalSharedState.prec_m`: year / year-month / full date); a year as a delta from the year of `last_day`, a year-month as a delta in months, a full date as a day delta from `last_day` (`IntModel` ctx 2); `last_day` becomes the value's first day. A full date then codes `has_time` (bit 32768); with time: `minute_of_day` uniform over 1440, `has_sec` (bit 32768), seconds (`sec == 0` bit 8000, else uniform over 61, so `:60` is valid), fraction presence (bit 60000) and `code_frac`, and `code_tz`.
   - **`code_frac`**: digit count `n` (`frac_len_m`, 16 symbols, `n >= 16` continues as an `IntModel` count, at most 1000), an all-zero bit (`frac_zero_m`), else the digits as base-10^9 chunks each coded uniformly.
   - **`code_tz`**: a bit "same as the last offset" (`tz_m`), else a hit in the 16-entry MTF cache `seen_tz` (`tz_seen_m` bit + uniform index), else the kind (`tz_kind_m`: none / `Z` / `-00:00` / offset) and, for an offset, a bit for "not a multiple of 15 minutes" then the offset uniformly over `-1439..=1439` minutes, else the quarter-hours uniformly over `-96..=96`.
   - Date/time columns (`np >= 4`) whose values are all full dates are coded in sorted order: after the column's "date column" bit, one adaptive bit "the values are in order" (initial `p0` = 62000/65536) and otherwise a permutation (§4.5) with value `i` of the column being sorted value `perm[i]`; the series below code the sorted values (informative: the reference encoder sorts by UTC instant, then input order). They select via a 1-bit `use_ts` flag between **Regular Timestamp Series (`code_timestamp_series`)** and **Calendar-Grid (`code_calendar_grid`)** (dry-run exact byte-cost gated when both apply). The calendar cohort key is read from the Pass-1 view (§3.4); `cond_on_cohort` refers to cohorts stored under that key.
   - **Regular Timestamp Series (`code_timestamp_series`)**: for timestamps that all have a time, uniform `has_sec` and no leap second: first the offsets (a 1-bit `all_same_tz` flag and one `code_tz`, else `code_tz` per value); then the instants as minute (`day_ord * 1440 + minute_of_day`, when `!has_sec || all_sec_zero`, where `all_sec_zero` also requires no fractions) or second (`day_ord * 86400 + minute_of_day * 60 + sec`) epoch counts through `code_int_series` (`ModalStride` collapses regular 1-min / 5-min / 15-min series to near-zero bits/sample) — when the offsets differ, each count has its offset (minutes, times 60 for seconds; 0 for none, `Z`, `-00:00`) subtracted, so the series counts UTC instants and stays regular across offset changes, and the local time is rebuilt by adding it back; then the fractional seconds side stream (a bit for any fraction, then per value a presence bit and `code_frac`, so `.000` costs a fraction of a bit per value once the models adapt).
   - **Calendar-Grid (`code_calendar_grid`)**: Dry-run exact byte-cost gate selects between KT active-day bitmap vs monotonic day-delta coding (`code_cal_days_deltas`) relative to shared `CalSharedState.base_day`.
   - Active-day bitmap supports a generic disjoint-cohort skip (referencing any earlier disjoint cohort in `CalSharedState.active_history`) and 8-context KT `(cond_hit, lag_hit, prev_day)` seeded from `prior.calendar_grid` (starting `cond_hit = true` contexts neutral `[2, 2]` when conditioned).
   - Multi-entry days code `extra_count` via 1-bit `all_same_extra`, compact `AdaptiveModel(max_ex + 1)` (`max_ex <= 15`), or `IntModel`.
   - Time-of-day predicts from cross-cohort `CalSharedState.day_refs[day_ord]` exact-minute hits or near-reference (`<= 30 min`) residual first, then per-slot circular-EMA (`wrap_delta_1440`, guarded against `|delta| > 180` outliers) into a dedicated `tod_im: IntModel`, with `all_sec_zero` / `all_has_sec` / `sec_zero_m` fast-paths (seconds uniform over 61), fractions through `code_frac` and offsets through `code_tz`.
   - Daily Set Matrix (`daily_set_mode`) reorders date-like elements first when keyed by `tname`, topologically orders `uniq[0..K]` (`2 <= K <= 32`) via Kahn's algorithm so each active day's entries are strictly increasing, dry-run gates against column-dict cost, and codes each active day's known-cardinality subset via `code_daily_set_row_fixed_k` using exact Bayes odds conditioning `p1 = (rem_need * w_i) / (rem_need * w_i + (rem_slots - rem_need) * (1 - w_i))`.
3. **Spatial Neighbor-Predictor Walk** (for `indexedTables` matrices):
   - Integer matrices (`code_spatial_int_matrix`) check a 1-bit `all_const` fast-path, then walk cells in `order_perm` with resets at `reset_indices`, predicting each cell from already-decoded `neighbors` (or previous cell) into a tight `[lo..=hi]` `AdaptiveModel(span)` (`span <= 31`) or local `IntModel`.
   - Boolean matrices (`code_spatial_bool_matrix`) check a 1-bit `all_false` fast-path, then code each cell with KT context conditioned on `(prev_bit, paired_int_matrix[cell] >= threshold)`.

### 6.1 Normative Decoder vs. Informative Encoder Heuristics

- **Normative (required for bit-exact decoding)**: `MKV1` envelope & SHA-256 verification, canonical CBOR decoding, flat `resolve_manifest`, `RangeDecoder`, `BitModel` / `HierKt` / `AdaptiveModel` / `IntModel`, Pass-1-warmed `TextPpm` + `StaticTextModel` (`TM01`), `brotli-decompressor` (for `MKV1` pack objects only), the Pass-1 procedure of §4.2 (every model context from shared state), `finalize`, `view_reconstruct` + `apply_patch`, the limits of §4.4, and the exact single-stream `SH2` wire sequence.
- **Informative (encoder-side choices, gated behind `#[cfg(feature = "encode")]`)**: 1D predictor mode search (`code_int_series`), calendar bitmap vs. delta dry-run, Daily Set vs. column-dict dry-run, 1st-order Markov dry-run, Canonical Order arrangement, mode and direction search, date-column sort order, `view_strip`, and `structural_diff`. Any conformant encoder may pick simpler or smarter heuristics so long as it emits a valid wire stream.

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
- **`ecg-strip`**: Reuses base `tho` objects in a flat manifest; adds `prior.series_predictors` (Einthoven lead III = II − I, Goldberger augmented leads aVR/aVL/aVF) + `view.resourceRules` for shared device/patient/lead scaffolding.
- **`cgm-agp`**: Reuses base `tho` objects; adds `prior.calendar_grid` / `prior.numeric_hints` (5-minute glucose series) + `view.resourceRules` for shared sensor metadata.
- **`pgx-cpic`**: Reuses base `tho` objects; adds `vocab` (CPIC/PharmVar alleles, HGNC genes) + `table` (diplotype -> phenotype -> clinical recommendation lookup) + `view.resourceRules` whose `$tableLookup` / `$allEntriesOfType` defaults rebuild genotype ids and report results, keyed by selection paths such as `component[@code=conclusion-string].valueString` so component order does not matter.
- **`insurance-card`**: roles by resource type (`"coverage": {"resourceType": "Coverage"}`) feed `$copyFromRole {"role": "coverage", "path": "class[@type=plan].value"}`; `sliceDefaults` on `identifier[@type=MB]` predict the member-id `system`, and the class and identifier types themselves come from table rules, so neither class order nor entry order affects the card.
- **`bp-smbp`**: Reuses base `cycle-log` or `tho` objects; adds `prior.calendar_grid` (twice-daily AM/PM slot priors) + `view.resourceRules`.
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
     - `refs`: `"preserve"` (no-op) | `"resourceIndex"`: rewrites every internal `Reference.reference` that names an entry — by its `fullUrl`, the `Type/id` tail of an `http(s)` `fullUrl`, or `Type/id` (first entry with that name), or `Type/id/_history/V` when `V` is that entry's `meta.versionId` — to `resource:{i}` (`i` = the entry's position) and drops that entry's `fullUrl`. This is the codec-wide entry identity (§3.6): an entry without `fullUrl` *is* `resource:{i}`, so positional identity is kept rather than lost with the `fullUrl`. An entry that some reference names in a form that is not rewritten (for example `Patient/p1/_history/3` with another or no `versionId`) keeps its `fullUrl` and `id`, and references to it are left as they are. External and `#contained` references are untouched.
     - `stripIds: bool` (strips `resource.id` on entries unless `resourceType` is listed in `keepIdsFor`; an `id` that any reference left after rewriting still names, as `Type/id`, `Type/id/_history/V` or an `http(s)` URL ending in `Type/id`, is kept, as is the `id` of an entry protected above).
     - `keepIdsFor: string[]` (explicit `resourceType` allowlist whose `resource.id` is retained).
     - `stripEmptyMeta: bool` (removes empty `meta: {}` objects).
     - `stripGeneratedNarratives: bool` (removes `resource.text` strictly when `text.status == "generated"`, preserving `"additional"` and `"extensions"` narratives).
   - **Invariants**: `prepare()` is strictly **idempotent** (`prepare(prepare(b, p), p) == prepare(b, p)`) and **reference-integrity preserving**: after it, every internal reference resolves to the same entry as before, and none dangles.
2. **Use-Case Budget Thinning**: Higher-level issuer hosts (e.g., `src/budget.ts` / `src/from-bundle.ts`) may run `prepare()` and optional domain-aware thinning steps before calling `encode_card`, returning a transparent thinning report to the issuer showing exactly what was rewritten or omitted while `shc2-merkle` encodes the resulting bundle 100% losslessly.
