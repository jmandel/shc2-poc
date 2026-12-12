# Shared Engine & `MKV1` Pack Authoring Kit (`fhir`)

Standing: Normative

This specification documents the shared compression engine, reproducible public input corpus, atomic `MKV1` pack object types, pack compiler (`build_packs`), and sender-side preparation/budget-thinning kit that power all clinical domains under Merkle v1 — replacing legacy per-domain Rust codec crates with one fixed engine plus pure-data knowledge packs.

For the full bit-level wire format and CBOR object schemas, see [`spec/fhir-codec/SPEC.md`](fhir-codec/SPEC.md). For step-by-step blueprints for creating new domain or regional Packs, see [`spec/fhir-codec/EXTENDING.md`](fhir-codec/EXTENDING.md).

## 1. Unified engine crate (`crates/shc2-merkle/`)

All SHC2 clinical domains share one clean, domain-agnostic Rust crate at [`crates/shc2-merkle/`](../crates/shc2-merkle/):

| Module | Responsibility |
|---|---|
| `src/lib.rs` | Public API and `wasm32` ABI exports (`shc2_put_object`, `shc2_decode`, `shc2_encode`, `shc2_prepare`, etc.; [`spec/codec-abi.md`](codec-abi.md)). |
| `src/merkle.rs` | `MKV1` content-addressed binary envelope (`magic = "MKV1"`, `version = 1`, `kind = 1..=8`, `encoding = 0 | 1`), `SHA-256` verification, flat `ManifestObj` resolution, and `MerkleStore`. |
| `src/cbor.rs` | Deterministic RFC 8949 Core CBOR encoder/decoder for `MKV1` object payloads (`kind 1..=6`). |
| `src/dremel.rs` & `src/engine.rs` | Uniform Dremel columnar schema-guided FHIR coder (`SH2` single-stream wire format) with zero domain-specific branches or clinical constants. |
| `src/range.rs` & `src/numeric.rs` | Single 32-bit carryless range coder (`RangeEncoder`/`RangeDecoder`), `HierKt`/`AdaptiveModel`/`BitModel`, `IntModel`, calendar-grid priors, and time-series/neighbor numeric predictors. |
| `src/text_ppm.rs` | Single-coder Pass-1-warmed Order-0..5 adaptive PPMD text coder (`TextPpm`) blended with the immutable public-lexicon `TextModelObj` (`TM01`, `kind = 8`) — zero Brotli on card payloads. |
| `src/schema.rs` & `src/vocab.rs` | Compiled FHIR R4/R5 `SchemaObj` (`kind = 2`) and append-only versioned atomic per-CodeSystem `VocabObj` (`kind = 3`). |
| `src/view.rs` | Pure static declarative `ViewObj` (`kind = 6`: `indexedTables`, `companionViews`, `sectionTemplates`, `entrySort`) backed by lossless `structural_diff` / `apply_patch` — zero expression language. |
| `src/prepare.rs` | Optional sender-side `prepare()` / `PreparePolicy` (`encode` feature only) for `resource:N` reference compaction and declarative field thinning upstream of lossless encoding. |
| `src/pack_builder.rs`, `packs_clinical.rs`, `packs_signal.rs`, `src/bin/build_packs.rs` | Reproducible native pack compiler (`--features pack-builder`) that compiles `assets/merkle-inputs/` into content-addressed `MKV1` objects and flat domain manifests. |

### Cargo feature profiles

- **Decoder WASM** (`--no-default-features --features wasm`): Produces `shc2-merkle-decode.wasm` (`767,512 B` raw, `231,302 B` / `~226 KiB` Brotli). Includes only `brotli-decompressor` (for unpacking `MKV1` pack objects) and the lossless decoder.
- **Encoder WASM** (`--no-default-features --features wasm,encode`): Produces `shc2-merkle-encode.wasm` (`940,423 B` raw, `281,620 B` / `~275 KiB` Brotli). Adds `shc2_encode` and `shc2_prepare`; still requires zero Brotli compressor.
- **Native pack builder** (`--features pack-builder`): Builds `build_packs` and `bench_merkle` binaries for deterministic pack compilation and 14-domain corpus verification.

## 2. Reproducible public inputs (`assets/merkle-inputs/`)

All shipped `MKV1` objects compile deterministically from public, non-patient-specific standards artifacts stored under [`assets/merkle-inputs/`](../assets/merkle-inputs/):

| Path | Contents |
|---|---|
| `assets/merkle-inputs/fhir-schema.bin` (`.br`) | Compiled HL7 FHIR R4 Core `StructureDefinition` schema table (drives `SchemaObj`, `kind = 2`). |
| `assets/merkle-inputs/tho-7.5.0.tpk.br` | Official HL7 FHIR R4 Core + THO 7.5.0 CodeSystems. |
| `assets/merkle-inputs/packs/` | Atomic public standard terminologies (SNOMED CT International, LOINC, RxNorm, ICD-10-CM, WHO ATC, EDQM, UCUM, CVX, HCPCS, ISO 11073 MDC, etc.) compiled into deduplicated per-CodeSystem `VocabObj` blobs (`~8.1 MB` shared base). |
| `assets/merkle-inputs/domains/` | Domain-specific public IG definitions, closed FHIR R4 FSH profile metadata, and non-PHI static vocabulary/table inputs for each of the 15 shipped domain/regional overlays (`~128 KiB` combined across all 15 manifests). |
| `assets/merkle-inputs/spec-dict-2m.br` | Held-out public FHIR specification corpus used to train the immutable `345 KiB` Order-0..3 `TextModelObj` (`TM01`, `kind = 8`) with zero leakage from test fixtures. |

## 3. Atomic `MKV1` object primitives

Every knowledge pack is a flat `ManifestObj` (`kind = 1`) listing the exact SHA-256 digests of immutable, content-addressed `MKV1` child objects (`SPEC.md` §2–§3):

| `kind` | Type | Role in Pack Authoring | Merge semantics |
|---:|---|---|---|
| `1` | `ManifestObj` | Flat, single-hop index of one `schema`, optional `text_model`, and ordered `vocab[]`, `prior[]`, `table[]`, `view[]` SHA-256 hashes. | Top-level entry point referenced by the card's `SH2` header. |
| `2` | `SchemaObj` | Compiled FHIR R4/R5 element tree, types, and core ValueSets (`fhir-r4-core-v1`). | Single SHA-256 per manifest. |
| `3` | `VocabObj` | Atomic per-CodeSystem concept list (`code`, canonical `display`, `DisplayTransform`, optional `release_version` / `edition`), URI prefixes, and exact URIs. | **Append-only** — stacking `[base, delta]` preserves base ordinals `0..N0-1` so new terminology releases ship as tiny ~4 KB delta blobs. |
| `4` | `PriorObj` | Statistical compression hints (`presence_p0`, `enum_weights`, `hot_ordinals`, `calendar_grid`, `series_predictors`, `neighbor_predictors`). | Last-wins per key; lists append. Removing a `PriorObj` never alters decoded JSON. |
| `5` | `TableObj` | Static relational lookup tables (`CodeableConcept` templates, drug/gene/lead/tooth mappings). | Last-wins per table/rule `id`. |
| `6` | `ViewObj` | Pure static declarative profile projections (`indexedTables`, `companionViews`, `sectionTemplates`, `entrySort`) always backed by lossless `structural_diff` / `apply_patch`. | Last-wins per profile `id`. Zero expression language. |
| `8` | `TextModelObj` | Immutable public-lexicon Order-0..3 PPMD prior (`TM01` binary format, `~345 KiB` Brotli) warming the single-coder `TextPpm` across all domains. | Single SHA-256 per manifest (supersedes legacy `kind = 7` `dict`). |

## 4. Building & verifying packs (`build_packs`)

Pack authors compile deterministic `MKV1` objects and update the local pack store via:

```bash
# 1. Compile all MKV1 objects & flat manifests into web/generated/packs/
cargo run --manifest-path crates/shc2-merkle/Cargo.toml --release --features pack-builder --bin build_packs

# 2. Rebuild the unified decoder & encoder WASMs (when engine source changes)
bash tools/build-wasm.sh

# 3. Verify registry and Pack manifest pins, vectors, and WASM audits
bun run docs:check
```

Every `MKV1` object file is named `<lowercase-hex-sha256>.bin` and served statically with `Cache-Control: public, max-age=31536000, immutable` at:

- Issuer well-known path: `https://<iss>/.well-known/shc2-packs/<sha256>.bin`
- Lab / mirror fallback path: `/packs/<sha256>.bin` (indexed for discovery at `/packs/catalog.json`)

## 5. Sender-side `prepare()` & budget thinning (`src/prepare.ts`, `src/budget.ts`)

Because `fhir` is strictly 100% lossless on the wire, any intentional size reduction to fit a single phone-scannable QR symbol (default target: Version 25-L) happens transparently on the **sender side** before encoding:

1. **Structural compaction (`prepareBundle()` in [`src/prepare.ts`](../src/prepare.ts) / `shc2_prepare` in WASM):**
   - Rewrites verbose internal `urn:uuid:*` or `ResourceType/id` references into compact `resource:N` `fullUrl`s (`refRewrite: "resource-index"`), strips redundant resource `id`s and `text.div` narratives when requested, and returns a machine-readable `ThinningReport`.
   - Lossless clinical equivalence: no clinical observations, codes, or values are dropped unless the caller explicitly enables thinning rules.
2. **Clinically ordered progressive thinning (`fitToBudget()` in [`src/budget.ts`](../src/budget.ts)):**
   - Evaluates declarative, pure, idempotent `BudgetStep<M>` steps ordered strictly by `clinicalRisk` (`none` < `low` < `moderate` < `high`) and `lossKind` (`lossless-semantic` < `omission-only` < `coarsening` < `hybrid-offload`).
   - Whenever an omission or coarsening step is applied (`setsSubsetted: true`), automatically marks `Bundle.meta.tag` with `SUBSETTED` (`http://terminology.hl7.org/CodeSystem/v3-ObservationValue|SUBSETTED`) so readers display an explicit reduced-card notice ([`spec/reader.md`](reader.md#51-reduced-cards-subsetted)).
   - Reserves bytes automatically when pairing a narrowed offline summary with an embedded SMART Health Link (`shlink`) pointing to the full remote encrypted record ([`spec/linked-records.md`](linked-records.md)).

## 6. Per-Pack files (`codecs/<name>/`)

A Pack's pieces are built by `build_packs`; its folder holds what people and Compose need around them:

| File | Purpose |
|---|---|
| `README.md` | About this Pack: the records it is for, its closed profiles, what its pieces hold, the FHIR entries its cards use, and its Compose steps. Rendered on `/codecs/<name>/`. |
| `profiles/` | Closed FSH profile suite: the Pack's published contract for what a Bundle may hold. |
| `examples/` | Sample card contents `{ bundle?, shlink? }`. |
| `codec.json` | FHIR version and `Bundle.type` of the Pack's cards. |
| `from-bundle.ts`, `budget.ts` | Optional Compose projection and ordered `BUDGET_STEPS` (Section 5). |
| `types.ts` | Optional internal TypeScript types for the helpers and tests; not published. |
