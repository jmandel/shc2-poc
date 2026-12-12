# Authoring Packs for the FHIR Codec (`fhir`)

> **Standing**: Normative Developer Guide · Companion to [`SPEC.md`](./SPEC.md)
> **Core Guarantee**: Adding a new clinical domain, national Implementation Guide (IG), or regional drug formulary requires **zero changes to the FHIR Codec binary**, **zero central registration**, and **never breaks any previously issued card**.

---

## 1. How Permissionless Extension Works

Every card encoded by the FHIR Codec (`fhir`, registered ID `2`) carries a self-verifying **SHA-256 Pack digest** (32 bytes primary, or 16-byte prefix / 1-byte registered alias). Runtime Pack manifests (`ManifestObj`) are **flat, single-hop, self-contained** lists of content-addressed piece SHA-256 hashes — composition happens at **pack build time**, eliminating runtime DAG recursion, diamond ambiguity, and cycle checks while preserving 100% cache deduplication on every shared piece!

To publish a new clinical or regional Pack:

1. **Pick only the shared per-`CodeSystem` Vocabulary (`VocabObj`) hashes your domain actually needs** (e.g., `hl7-tho-7.5.0`, `cs-loinc`, `cs-ucum`, `cs-rxnorm`, `cs-snomed-ct-int`, `cs-who-atc`, `cs-edqm`, `cs-cvx`, `cs-icd-10-cm`, `cs-iso-11073-mdc`) plus the shared Schema (`fhir-r4-core-v1`) and Text model (`TextModelObj`).
2. **Publish only your delta pieces** (Vocabularies, Priors, Tables, Profile rules) as `MKV1` content-addressed files (`objects/<sha256>.bin`), and emit ONE flat Pack manifest (`ManifestObj`) listing all piece hashes in order.
3. **Host the immutable `MKV1` files** under `https://<iss>/.well-known/shc2-packs/<sha256>.bin` (and optionally push to any federated/CDN mirror).
4. **Encode cards with your new Pack SHA-256.** Any verifier running the stock FHIR Codec fetches only missing pieces on demand (reusing cached shared Vocabularies, Schema, and Text model automatically), checks `SHA-256(bytes) == hash`, and decodes the card **100% losslessly** — even if the card carries open-world extensions, unknown codes, or extra resources.

### Flat Runtime Merge Semantics (`SPEC.md` §3.1)

`resolve_manifest(manifest_hash)` performs a single-hop fetch and deterministic merge across the flat manifest's ordered arrays:

| Field | Merge Policy | Consequence for Extenders |
|---|---|---|
| `schema` | Single SHA-256 | Reference FHIR R4 (`fhir-r4-core-v1`) or swap in a FHIR R5/R6 `SchemaObj`. |
| `dict` | Single SHA-256 | Reference `SpecDict-2M` without re-uploading 500 KB. |
| `vocab[]` | **Append-only** | Stack atomic CodeSystems and append-only version deltas (`[base, delta]`) so base ordinals `0..N0-1` **never shift**! |
| `prior[]` | Last-wins per key; lists append | Add `presence_p0`, `enum_weights`, `calendar_grid`, `series_predictors`, `neighbor_predictors`, and compact delta-varint `hot_ordinals`. Removing a `prior` **never** changes decoded JSON. |
| `table[]` | Last-wins per table / rule `id` | Add static relational lookups (`CodeableConcept` templates, drug/gene/lead tables). |
| `view[]` | Last-wins per profile `id` | Pure static data views (**zero expression language**): unified `indexedTables` (`enum`, `int_matrix`, `bool_matrix`, `int_scalar`, `bit_mask`), `companionViews`, `sectionTemplates`, `entrySort`, and profile defaults — always backed by lossless `structural_diff`. |

> **Asymmetric Decoder Footprint**: Verifiers and mobile wallets compile `shc2-merkle` with `--no-default-features --features wasm` (decoder-only, pure `brotli-decompressor`, zero Brotli encoder, zero expression interpreter, zero `prepare()` code): **~212 KiB `.wasm.br`** (single unified decoder for ALL domains!). Pack publishers and issuers enable `--no-default-features --features wasm,encode` (~568 KiB `.wasm.br`) or native `--features pack-builder`.

### Versioned Atomic `VocabSystem` & Append-Only Delta Stacking

Each `VocabSystem` carries optional `release_version` and `edition` metadata (`VocabSystem::from_concepts(uri, concepts).with_version(release_version, edition)`):

- **Zero-byte `Coding.version` compression**: When an encoded `Coding` has `"version"` equal to the matched segment's `release_version`, `engine.rs` emits a 2-bit `version_mode = 1` tag (0 extra bytes in `sText`!). Missing `version` emits `version_mode = 0`, and custom versions fall back losslessly via `version_mode = 2`.
- **Append-only terminology upgrades**: When SNOMED CT 2027 or NHS dm+d 2026-05 adds 400 new concepts, publish a tiny **delta `VocabObj`** containing ONLY the 400 new concepts (with the new `release_version`), and emit a new flat `ManifestObj` with `vocab: [..., sha256(base), sha256(delta)]`:
  - Base ordinals `0..N0-1` remain **bit-for-bit identical**, so existing `PriorObj.hot_ordinals` remain valid and reusable by SHA-256!
  - Old cards still reference the old manifest SHA-256 and decode identically forever.
  - Wallets downloading the new manifest fetch only the ~4 KB delta chunk (reusing the cached multi-MB base pack verbatim).

---

## 2. Concrete Domain Plug-In Blueprints (Zero Engine Changes)

All four examples below plug straight into the stock `shc2-merkle` engine using only flat `MKV1` data objects.

---

### 2.1 `ecg-strip` (1-, 6-, and 12-Lead ECG Waveforms)

**Atomic Shared Objects**: `fhir-r4-core-v1`, `spec-dict-2m`, `fhir-r4-spec-uris-v1`, `cs-iso-11073-mdc`, `hl7-tho-7.5.0` (zero RxNorm / SNOMED-full / ICD-10 download!).
**Domain Delta Objects** (~4 KB Brotli total):

1. **`vocab` (`ecg-strip-vocab-v1`)**:
   - `exact_uris` / `url_prefixes`: `urn:iso:std:iso:11073:10101`, `https://lab.smarthealth.cards/StructureDefinition/shc2-ecg-strip-`, `http://hl7.org/fhir/uv/phd/StructureDefinition/`.
   - `systems`: 18 standard MDC ECG lead concepts (`131329`..`131392`), 11 ECG LOINC codes, 16 ECG rhythm SNOMED codes, UCUM (`uV`, `mV`, `ms`, `Hz`, `/min`), and `codec-provenance`.
   - `hot_weights`: highest weights on `131329` (Lead I) and `131330` (Lead II), followed by `III`, `aVR`, `aVL`, `aVF`, `V1..V6`.

2. **`prior` (`ecg-strip-prior-v1`) — Einthoven & Goldberger Cross-Lead Predictors**:
   Instead of hardcoding ECG physics in Rust, `ecg-strip` declares four pure-integer multi-column linear predictors in `PriorObj.series_predictors` (`numeric.rs` `McolLinear` mode):

   ```json
   {
     "id": "ecg-strip-prior-v1",
     "presence_p0": {
       "any:Observation.value": 512,
       "any:SampledData.origin": 512,
       "any:SampledData.period": 512,
       "any:SampledData.factor": 512,
       "any:SampledData.dimensions": 512
     },
     "series_predictors": [
       { "name": "einthoven_III", "terms": [[1, 1], [0, -1]], "divisor": 1, "rounding": "trunc_zero" },
       { "name": "goldberger_aVR", "terms": [[0, -1], [1, -1]], "divisor": 2, "rounding": "trunc_zero" },
       { "name": "goldberger_aVL", "terms": [[0, 2], [1, -1]], "divisor": 2, "rounding": "trunc_zero" },
       { "name": "goldberger_aVF", "terms": [[1, 2], [0, -1]], "divisor": 2, "rounding": "trunc_zero" }
     ],
     "text_dict_chunks": [
       "MDC_ECG_ELEC_POTL_I MDC_ECG_ELEC_POTL_II MDC_ECG_ELEC_POTL_III MDC_ECG_ELEC_POTL_AVR\n"
     ]
   }
   ```

3. **Flat `manifest` (`ecg-strip-v1`)**:

   ```json
   {
     "id": "ecg-strip-v1",
     "schema": "<sha256-of-fhir-r4-core-v1>",
     "dict":   "<sha256-of-spec-dict-2m>",
     "vocab":  ["<sha256-of-fhir-r4-spec-uris-v1>", "<sha256-of-ecg-strip-vocab-v1>", "<sha256-of-cs-iso-11073-mdc>", "<sha256-of-hl7-tho-7.5.0>"],
     "prior":  ["<sha256-of-ecg-strip-prior-v1>"],
     "table":  ["<sha256-of-ecg-strip-table-v1>"],
     "view":   ["<sha256-of-ecg-strip-view-v1>"]
   }
   ```

---

### 2.2 `cgm-agp` (HL7 CGM IG 1.0.0 / ATTD AGP Summaries)

**Atomic Shared Objects**: `fhir-r4-core-v1`, `spec-dict-2m`, `fhir-r4-spec-uris-v1`, `hl7-tho-7.5.0`.
**Domain Delta Objects** (~5 KB Brotli total):

1. **`vocab` (`cgm-agp-vocab-v1`)**:
   - The 21 normative HL7 CGM IG 1.0.0 LOINC codes (`99504-3` interstitial glucose, `107931-8` summary panel, `97507-8` mean glucose, `106793-3` TIR panel, 5-band TIR `104642-4`..`104639-0`, `97506-0` GMI, `104638-2` CV, `104636-6` days of wear, `104637-4` sensor active %) + UCUM `mg/dL`, `mmol/L`, `%`, `d`.
2. **`prior` (`cgm-agp-prior-v1`)**:
   - `numeric_hints`: `Quantity.value` range `[20, 600]`, grid `1` (`mg/dL`).
   - Regular 5-minute / 15-minute timestamps automatically select `ModalStride` in `numeric.rs`, while continuous interstitial glucose values select `DampedD2` / `Ar2Lms` / `Q8Ema`.
3. **`table` + `view` (`cgm-agp-{tables,view}-v1`) — Zero Expression Language**:
   - `table_rules`: static `CodeableConcept` lookup table for all 13 CGM summary/component LOINC codes and `laboratory` category (~1 bit/coding).
   - `resourceRules`: defaults `status = final`, `category = laboratory`, `subject = $ref:patient`, `device = $ref:device`, and per-profile `meta.profile`, compressing all 7 ATTD AGP summary Observations down to just their ~10 numeric values (~30 bytes total) with **zero expression/DAG execution**!
   - Open-world capillary (`41653-7`) or molar (`mmol/L`) readings round-trip 100% losslessly with zero coercion.

---

### 2.3 `pgx-cpic` (HL7 Genomics Reporting 3.0.0 / CPIC Pharmacogenomics)

**Atomic Shared Objects**: `fhir-r4-core-v1`, `spec-dict-2m`, `fhir-r4-spec-uris-v1`, `hl7-tho-7.5.0` (optionally `cs-rxnorm`).
**Domain Delta Objects** (~6 KB Brotli total):

1. **`vocab` (`pgx-cpic-vocab-v1`)**:
   - `systems`: CPIC diplotypes (`https://cpicpgx.org/diplotype`), HGNC gene symbols (`http://www.genenames.org`), Genomics Reporting `tbd-codes-cs`, LOINC (`81247-9`, `84413-4`, `48018-6`), and CPIC-targeted RxNorm ingredients.
2. **`table` (`pgx-cpic-tables-v1`) — Static CPIC Diplotype -> Phenotype -> Drug Matrix**:

   ```json
   {
     "id": "pgx-cpic-tables-v1",
     "tables": {
       "cpic_diplotype_phenotype": {
         "CYP2C19|*1/*1":  { "gene_hgnc": "HGNC:2621", "phenotype_code": "LA25391-6", "phenotype": "Normal Metabolizer" },
         "CYP2C19|*2/*2":  { "gene_hgnc": "HGNC:2621", "phenotype_code": "LA9657-3",  "phenotype": "Poor Metabolizer" },
         "CYP2D6|*1/*1":   { "gene_hgnc": "HGNC:2625", "phenotype_code": "LA25391-6", "phenotype": "Normal Metabolizer" },
         "SLCO1B1|*5/*5":  { "gene_hgnc": "HGNC:10959","phenotype_code": "LA10317-8", "phenotype": "Poor Function" }
       },
       "cpic_drug_implications": {
         "CYP2C19|LA9657-3": {
           "drug_rxnorm": "32968",
           "drug_display": "clopidogrel",
           "implication": "Reduced active metabolite formation; increased risk of cardiovascular events"
         }
       }
     },
     "table_rules": [
       {
         "id": "pgx_hgnc_gene_cc",
         "target_type": "CodeableConcept",
         "table": "pgx_genes_hgnc",
         "key_order": ["CYP2C19", "CYP2D6", "CYP2C9", "VKORC1", "SLCO1B1", "TPMT", "NUDT15", "DPYD", "UGT1A1"],
         "template": {
           "coding": [{ "system": "http://www.genenames.org", "code": "{{hgnc}}", "display": "{{symbol}}" }]
         }
       }
     ]
   }
   ```

3. **`view` (`pgx-cpic-view-v1`)**:
   - `companionViews`: joins each genotype `Observation` (`LOINC#84413-4`) to its derived `therapeutic-implication` `Observation` via `cpic_drug_implications`.
   - `resourceRules`: defaults `DiagnosticReport` (`LOINC#81247-9`, category `GE`, `status = final`, `subject = $ref:patient`) and per-genotype profile defaults.

---

### 2.4 `bp-smbp` (CardX HTN Self-Measured Blood Pressure)

**Atomic Shared Objects**: `fhir-r4-core-v1`, `spec-dict-2m`, `fhir-r4-spec-uris-v1`, `hl7-tho-7.5.0`.
**Domain Delta Objects** (~3 KB Brotli total):

1. **`vocab` (`bp-smbp-vocab-v1`)**:
   - CardX HTN LOINC codes (`85354-9`, `8480-6`, `8462-4`, `96607-7`, `96608-5`, `96609-3`, `8867-4`, `8361-8`, `8358-4`), ISO 11073 PHD (`528391`), `http://hl7.org/fhir/uv/cardx-htn-mng/StructureDefinition/`.
2. **`prior` (`bp-smbp-prior-v1`)**:
   - Enables `calendar_grid` with twice-daily AM/PM readings (slot-aligned circular-EMA minute prediction + cross-cohort `day_refs` handles habitual morning/evening cuff times automatically!).

   ```json
   {
     "id": "bp-smbp-prior-v1",
     "calendar_grid": {
       "enabled": true,
       "max_span_days": 3650,
       "periodic_lag": 7,
       "periodic_window": 0,
       "cohort_priors": {
         "http://loinc.org|85354-9": {
           "periodic_lag": 7,
           "periodic_window": 0,
           "kt_init": { "00": [10, 4], "01": [3, 16], "10": [6, 8], "11": [1, 28] }
         }
       }
     },
     "numeric_hints": { "Quantity.value": { "lo": 40, "hi": 260, "grid": 1 } }
   }
   ```

3. **`view` (`bp-smbp-view-v1`)**:
   - `resourceRules`: defaults `status = final`, `category = vital-signs`, `subject = $ref:patient`, `device = $ref:device`, and fixed `96607-7` average-BP scaffolding; columnar component transposition in `engine.rs` automatically packs all systolic/diastolic/HR arrays via `Q8Ema`/`Delta1`.

> **Fixed-Key Multi-Layer Charts (`indexedTables`)**: Domains indexed by a finite anatomical or categorical axis (e.g., 32 adult teeth in `dental-chart`, 12-lead ECG channels, or 16-segment echocardiogram maps) declare a single `IndexedTableDef` in `ViewProfile.indexed_tables` with typed columns (`enum`, `int_matrix`, `bool_matrix`, `int_scalar`, `bit_mask`) and optional spatial `order_perm` + `cond_col_ge` priors in `PriorObj.neighbor_predictors`.

---

### 2.5 Third-Party Regional Drug Formularies & National Overlays

Regional agencies, national health ministries, or pharmacy networks compose a **flat regional manifest** at build time by reusing `ips-full-v1`'s exact child SHA-256 hashes and appending their regional delta objects:

#### Live Example Included in This Repo (`ips-eu-nordic-v1`)

Built directly by `pack_builder.rs` (`build_all_packs`):
- Reuses every atomic CodeSystem (`cs-loinc`, `cs-ucum`, `cs-cvx`, `cs-icd-10-cm`, `cs-hcpcs`, `cs-rxnorm`, `cs-who-atc`, `cs-edqm`, `cs-snomed-ct-int`, `hl7-tho-7.5.0`), `ips-prior-v1` (including its compact delta-varint `hot_ordinals`!), `ips-tables-v1`, and `ips-view-v1` by SHA-256!
- Appends a tiny **2.3 KB** EU/Nordic overlay (`eu-nordic-ips-overlay-{vocab,prior,table,view}-v1`) with EU EPS / Nordic StructureDefinition URIs, WHO ATC + EDQM Zipf hot-weights, and the EU EPS `ViewProfile`.

#### Example: UK NHS `dm+d` / French `CIP13` / German `PZN` Formulary Overlay

```json
{
  "id": "uk-nhs-dmd-ips-2026-04",
  "schema": "<sha256-of-fhir-r4-core-v1>",
  "dict":   "<sha256-of-spec-dict-2m>",
  "vocab": [
    "<...exact-ips-full-v1-vocab-hashes...>",
    "<sha256-of-nhs-dmd-2026-04-vocab>"
  ],
  "prior": ["<sha256-of-ips-prior-v1>", "<sha256-of-uk-core-prior>"],
  "table": ["<sha256-of-ips-tables-v1>"],
  "view":  ["<sha256-of-ips-view-v1>", "<sha256-of-uk-core-view>"]
}
```

#### Append-Only Terminology Upgrades (Zero Re-Download, Zero Breakage)

When NHS dm+d 2026-05 adds 400 new VMP/AMP concepts:

```json
{
  "id": "uk-nhs-dmd-ips-2026-05",
  "schema": "<sha256-of-fhir-r4-core-v1>",
  "dict":   "<sha256-of-spec-dict-2m>",
  "vocab": [
    "<...exact-ips-full-v1-vocab-hashes...>",
    "<sha256-of-nhs-dmd-2026-04-vocab>",
    "<sha256-of-nhs-dmd-2026-05-delta-400-codes>"
  ],
  "prior": ["<sha256-of-ips-prior-v1>", "<sha256-of-uk-core-prior>"],
  "table": ["<sha256-of-ips-tables-v1>"],
  "view":  ["<sha256-of-ips-view-v1>", "<sha256-of-uk-core-view>"]
}
```

- **Old cards** still reference `sha256(uk-nhs-dmd-ips-2026-04)` and decode bit-for-bit forever.
- **New cards** reference `sha256(uk-nhs-dmd-ips-2026-05)`: base ordinals `0..N0-1` are untouched, `ips-prior-v1`'s `hot_ordinals` stay valid, and wallets download only the ~4 KB delta chunk!

---

## 3. Building & Publishing a Custom Pack in Rust

```rust
use shc2_merkle::{
    hex_encode, ManifestObj, MerkleStore, PriorObj, VocabConcept, VocabObj, VocabSystem,
};
use std::collections::BTreeMap;

fn publish_regional_formulary(
    store: &mut MerkleStore,
    base_ips: &ManifestObj,
) -> shc2_merkle::Result<String> {
    // 1. Build versioned front-coded VocabObj for regional codes
    let sys = VocabSystem::from_concepts(
        "https://example.org/CodeSystem/formulary",
        vec![
            VocabConcept { code: "F001".into(), pt: "Metformin 500 mg tablet".into(), fsn: None },
            VocabConcept { code: "F002".into(), pt: "Atorvastatin 20 mg tablet".into(), fsn: None },
        ],
    )
    .with_version(Some("2026-04".into()), Some("Example Regional".into()));

    let vocab = VocabObj {
        id: "regional-formulary-2026-04".into(),
        exact_uris: vec!["https://example.org/CodeSystem/formulary".into()],
        url_prefixes: vec!["https://example.org/fhir/StructureDefinition/".into()],
        systems: vec![sys],
        hot_weights: BTreeMap::from([(
            "https://example.org/CodeSystem/formulary".into(),
            BTreeMap::from([("F001".into(), 2048), ("F002".into(), 2048)]),
        )]),
        hot_lists: BTreeMap::new(),
    };
    let vocab_sha = store.put_vocab(&vocab)?;

    // 2. Optional inert text dictionary chunk (and/or compact hot_ordinals)
    let prior = PriorObj {
        id: "regional-formulary-prior-v1".into(),
        text_dict_chunks: vec!["https://example.org/fhir/StructureDefinition/\n".into()],
        ..Default::default()
    };
    let prior_sha = store.put_prior(&prior)?;

    // 3. Compose ONE flat self-contained ManifestObj (reusing all base child hashes!)
    let mut flat = base_ips.clone();
    flat.id = "regional-ips-2026-04".into();
    flat.vocab.push(hex_encode(&vocab_sha));
    flat.prior.push(hex_encode(&prior_sha));
    let manifest_sha = store.put_manifest(&flat)?;
    Ok(hex_encode(&manifest_sha))
}
```

### Hosting & Discovery Checklist

1. Copy all newly emitted `objects/<sha256>.bin` files to:
   ```text
   https://<iss>/.well-known/shc2-packs/<sha256>.bin
   ```
2. Serve with headers:
   ```http
   Content-Type: application/octet-stream
   Cache-Control: public, max-age=31536000, immutable
   Access-Control-Allow-Origin: *
   ```
3. Optional: mirror the same `objects/<sha256>.bin` files to a public CDN, GitHub release, or IPFS gateway. Because every client checks `SHA-256(raw_bytes) == <sha256>` before parsing (`MerkleStore::get_raw`), mirrors require **zero trust**.

---

## 4. Strict Zero-Leakage Authoring Checklist

Before publishing any `vocab`, `prior`, `table`, or `view` object, verify:

- [ ] **Specification-Only Provenance**: Every URI, concept, table row, and profile rule comes strictly from official HL7 FHIR `StructureDefinition` / `CodeSystem` / `ValueSet` artifacts, public terminologies (THO, LOINC, SNOMED CT, RxNorm, ATC, EDQM, UCUM, CVX, regional drug catalogs), or universal physical/physiological/anatomical laws.
- [ ] **Zero Patient / Corpus Leakage**: Never train `hot_weights`, `hot_ordinals`, `presence_p0`, `enum_weights`, or `text_dict_chunks` on patient records or evaluation bundles.
- [ ] **Open-World Losslessness**: Verify round-trip bit-for-bit JSON equality (`canon_eq`) across both closed-profile bundles AND unrelated open-world FHIR bundles loaded from a **cold-disk** `MerkleStore`.
- [ ] **Pure Static Data Views**: Confirm every `view` object uses only pure static data primitives (`indexedTables`, `companionViews`, `sectionTemplates`, `bundleDefaults`, `resourceRules`, `entrySort`) with zero executable logic.
- [ ] **Every key can take effect**: prior keys name real schema elements (choice elements by their stem, `Observation.value`, never `Observation.valueQuantity`), no rule default or template holds a literal `resource:{i}` (use a role), `meta` is predicted member-wise (`defaultMetaProfile`, `sliceDefaults.meta`), and the view has an open-world (`match.always`) profile. The reference builder (`pack_check.rs`) rejects a Pack that breaks any of these (SPEC §3.4, §3.6.8).

---

## 5. Optional Issuer-Side Preparation (`prepare()`) & Thinning Architecture

`shc2-merkle` is **strictly verbatim-lossless** — every input FHIR Bundle decodes identically without silent field stripping or coercion. When an issuer explicitly chooses to compact or thin a bundle to hit a tighter QR budget, transformations run **before** `encode_card`:

1. **Structural Preparation (`shc2_merkle::prepare(doc, &PreparePolicy)` / WASM `shc2_prepare`)**:
   - Strictly gated behind `#[cfg(feature = "encode")]` (`0 B` in `shc2-merkle-decode.wasm`).
   - Supports bare FHIR `Bundle`s and SHC2 `{"bundle": ..., "shlink"?: ...}` envelopes.
   - Policy knobs (camelCase JSON):
     - `refs`: `"preserve"` | `"resourceIndex"` (rewrites internal `urn:uuid:*`, `http(s)://.../Type/id`, and `Type/id` references to `resource:0`..`resource:N-1` and drops rewritten `entry.fullUrl`; preserves external and `#contained` references).
     - `stripIds`: `bool` (strips `resource.id` except types in `keepIdsFor`, and when `refs == "preserve"`, protects IDs still referenced via `Type/id`).
     - `keepIdsFor`: `string[]` (e.g. `["Patient"]`).
     - `stripEmptyMeta`: `bool` (removes empty `meta: {}`).
     - `stripGeneratedNarratives`: `bool` (removes `resource.text` strictly when `text.status == "generated"`).
   - **Idempotent & reference-safe**: `prepare(prepare(b, p), p) == prepare(b, p)` with exact internal reference integrity.
2. **Transparent Issuer Thinning**: Application hosts layer optional clinical/budget thinning steps ahead of `prepare()` + `encode_card`, presenting an auditable `thinningReport` to the issuer while verifiers decode the resulting card identically using the single stock decoder WASM.
