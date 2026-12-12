# Authoring a New `MKV1` Domain Pack: End-to-End Playbook

Standing: Guidance · Audience: Clinical/engineering authors & AI coding agents

Before authoring a single custom data object, prove you actually need a domain-specific `MKV1` overlay. Unified `fhir` (`id: 2`, `~226 KiB` Brotli single-coder Dremel + PPMD lossless decoder) compresses arbitrary FHIR R4/R4B/R5/R6 Bundles out of the box with its universal Base Pack (`manifestHash: null`) — often fitting realistic clinical records in a single phone-scannable QR code with zero domain engineering (while built-in `raw`, `id: 1`, provides a zero-WASM raw-bytes pass-through for arbitrary binary artifacts or verbatim FHIR JSON).

Under Merkle v1, adding a new clinical domain, national Implementation Guide, or regional drug formulary requires **zero custom WebAssembly** and **zero central registration** — only immutable content-addressed pure-data `MKV1` objects (`VocabObj`, `PriorObj`, `TableObj`, `ViewObj`, and a flat `ManifestObj`; see [`spec/fhir-codec/EXTENDING.md`](../spec/fhir-codec/EXTENDING.md)).

This playbook walks through the exact six-step workflow used by every clinical domain in this repository, from clinical modeling and Base Pack benchmarking through pure-data `MKV1` pack authoring, FHIR-native visualization, and repository verification.

---

## Before You Author a Pack: Do You Even Need a Domain Overlay?

### Step 1 — Define Closed FHIR R4 Profiles (`profiles/`)

Start with clinical semantics and closed FHIR R4 profiles, never bit layouts. Cards carry plain FHIR inside the universal card-contents envelope `{ "bundle"?: Bundle, "shlink"?: EmbeddedLink }`; a Pack's closed FSH/SUSHI profile suite under `codecs/<name>/profiles/` is its published contract, saying exactly what the Bundle may hold:

1. **Derive closed FSH profiles from a pinned upstream HL7 IG or base FHIR R4:**
   - Where a mature domain IG exists (8 Packs), derive via `Parent: <UpstreamProfile>` from the real pinned package (never from memory): `hl7.fhir.uv.ips#2.0.1` (`ips-full`), `hl7.fhir.uv.cardx-htn-mng#1.0.0` (`bp-smbp`), `hl7.fhir.uv.cgm#1.0.0` (`cgm-agp`), `hl7.fhir.us.mcode#4.0.0` (`oncology-mcode`), `hl7.fhir.us.insurance-card#1.1.0` (`insurance-card`), `hl7.fhir.us.core#7.0.0` (`cied-implant`), `hl7.fhir.us.pacio-adi#1.0.0` (`adi-polst`), and `hl7.fhir.uv.genomics-reporting#3.0.0` (`pgx-cpic`).
   - Where no mature domain IG exists (6 Packs), derive directly on base FHIR R4 (`4.0.1`): `eye-exam`, `genetic-pedigree`, `growth-chart`, `dental-chart`, `ecg-strip`, and `cycle-log`.
   - Close datatype profiles once (`Coding`, `CodeableConcept`, `Quantity`, `SimpleQuantity`, `Period`), apply a `CloseDomainResource` RuleSet, set `^slicing.rules = #closed` with `0..0` lockouts, exclude `entered-in-error` from clinical status ValueSets, hoist supporting resources (`Medication`, `Device`) to top-level `Bundle.entry` slices (`contained 0..0`), and attach root Bundle FHIRPath invariants (`no-contained`, `no-ext` sealing primitive `_*` extensions, `unique-fullurl`, `refs-resolve`, single-patient `entry[patient] 1..1`).
2. **Units, precision & bounds:** Pin exact UCUM units, natural FHIR decimal precision (never raw IEEE-754 floats or scaled-integer shortcuts), and cardinalities in the profiles.
3. **Code systems:** Bind every coded element to canonical CodeSystem URIs (`http://loinc.org`, `http://snomed.info/sct`, `http://unitsofmeasure.org`, `http://hl7.org/fhir/sid/cvx`, `urn:iso:std:iso:11073:10101`, etc.).
4. **Absence vs. explicit negative:** Document in the Pack's README that an omitted optional element means *"not recorded"*, never *"no"* or *"normal"*.

If you cannot express the clinical facts unambiguously in closed FHIR R4 profiles, a Pack will not fix that.

---

### Step 2 — Author 4 Realistic Closed FHIR Bundle Samples

Create four representative closed FHIR `Bundle` card-contents JSON files (`{ "bundle": ClosedFhirBundle }` or `{ "bundle": ClosedFhirBundle, "shlink": EmbeddedLink }`) using **fictional patient identities** (never real PHI) and real clinical terminologies (`LOINC`, `SNOMED CT`, `UCUM`, `CVX`, `RxNorm`, `MDC`):

| Sample | Purpose | What to verify |
|---|---|---|
| **1. Minimal** | Smallest clinically meaningful record | Required fields only, omitted optionals stay omitted, valid `Patient` + minimal entry count |
| **2. Typical** | Everyday outpatient or patient-held record | Target QR budget on a phone screen (`<= Version 25-L`) |
| **3. Complex / high-density** | Stress case (long history, dense waveform/series, rich metadata) | Worst-case QR size, O(1)-per-entry streaming memory footprint, and whether a custom codec is justified |
| **4. Hybrid with `shlink`** | Compact offline summary + embedded SMART Health Link | `{ bundle, shlink }` card contents linking to a fuller remote record |

---

### Step 3 — Benchmark Against the Universal A0 Baseline (`fhir`, `id: 2`) First

Measure all four card-contents envelopes through `fhir` (`id: 2`) in universal A0 mode (`manifestHash: null`, with optional `prepareBundle()` `resource:N` reference compaction) before authoring any domain overlay:

```ts
// Run from repo root: bun benchmark-a0.ts sample1.json sample2.json ...
import { readFileSync } from "node:fs";
import { MERKLE_CODEC_ID, pack } from "./src/card.ts";
import { encodeMerkleCard } from "./src/merkle-wasm.ts";
import { MerkleObjectFetcher } from "./src/merkle-store.ts";
import { prepareBundle } from "./src/prepare.ts";
import { qrVersionForBytes } from "./src/transport.ts";

const fetcher = new MerkleObjectFetcher({ baseUrls: ["https://lab.smarthealth.cards/packs/"] });
for (const file of Bun.argv.slice(2)) {
  const raw = JSON.parse(readFileSync(file, "utf8")); // { bundle?, shlink? } card contents
  const { bundle: prepared } = prepareBundle(raw, { mode: "compact" });
  const { bytes } = await encodeMerkleCard(prepared, null, fetcher); // null: the Base Pack
  const card = pack({ codec: { id: MERKLE_CODEC_ID }, input: bytes });
  const ver = qrVersionForBytes(card.length, { ecLevel: "L" });
  const qr = ver != null ? `Version ${ver}-L` : "> Version 40-L";
  console.log(`${file}: ${card.length} B card -> ${qr} (minified JSON ${JSON.stringify(raw).length} B)`);
}
```

#### Decision Gate: Use A0 Baseline or Publish a Domain `MKV1` Overlay?

Evaluate your benchmark numbers against the viewer-prefixed QR capacity lines (`https://lab.smarthealth.cards/#shc2:/...` at error correction level L):

| QR Budget Line | Viewer-Prefixed Capacity | Bare `shc2:/` Capacity | Practical Target |
|---|---:|---:|---|
| **SMART Health Cards 1.x ceiling** (`Version 22-L`) | `952 B` | `983 B` | Compact phone screen (e.g., 42-dose childhood immunization record fits comfortably under A0 universal mode) |
| **Phone screen target** (`Version 25-L`) | `1,219 B` | `1,250 B` | Comfortable phone-to-phone scanning |
| **Dense phone guideline** (`~Version 33-L`) | `2,005 B` | `2,035 B` | Practical upper guideline for contemporary phone displays and cameras (tapers smoothly rather than hitting a hard boundary) |
| **Hard QR ceiling** (`Version 40-L`) | `2,879 B` | `2,910 B` | Absolute single-QR limit (above this, use a linked record) |

- **STOP HERE if universal A0 (`fhir`, `id: 2`) already fits your target QR budget** (for example, `<= Version 25-L` / `1,219 B` for screen scanning). Do not author a domain overlay just to shave a few dozen bytes — use A0 directly and jump straight to **Step 5** to ship a FHIR-native visualization plugin.
- **AUTHOR a pure-data `MKV1` Pack (`3–25 KiB` Brotli overlay) when:**
  1. Universal A0 exceeds your phone-screen target (`Version 25-L`) or dense-phone guideline (`~Version 33-L`) — common for high-frequency waveforms (`ecg-strip`), multi-week time-series logs (`cgm-agp`, `cycle-log`), large structured charts (`dental-chart`), or terminology-heavy summaries (`ips-full`); **or**
  2. You have domain-specific CodeSystems, repeating tabular structures (`ViewObj` `indexedTables`), or regional formularies (e.g., `ips-eu` adding a `2.87 KiB` overlay on top of shared atomic CodeSystems) that yield 2×–10× further byte savings without changing a single byte of the decoder WASM.
- **Keep your Base Pack:** Record the universal A0 card byte count and QR version alongside raw DEFLATE as your honest baseline. Every Pack should prove its value against A0, not just raw uncompressed JSON.

---

### Designing Enumerations & Natural Escape Hatches

Before locking down your domain's `VocabObj` / `PriorObj` / `TableObj` tables, decide deliberately what belongs in a hot domain vocabulary versus shared atomic CodeSystems or adaptive single-coder PPMD text:

#### 1. When does a term earn a hot domain vocabulary slot?
A domain vocabulary is a **compression fast-path, never a clinical straitjacket** (because `fhir` is 100% lossless by construction). Promote a value set into a domain `VocabObj` or `PriorObj.hot_ordinals` when it satisfies **at least two** of these criteria:
1. **Bounded, stable FHIR axis (`N <= ~32–128`):** Closed structural or standard clinical axes whose meanings rarely change (e.g., 14 ECG leads, 5 BP cuff sizes, 14 CPIC pharmacogenes, 32 adult teeth, 23 `v3-RoleCode` family relations, 6 tonometry methods).
2. **High repetition across rows or cards:** Terms that recur across many observations in a single card (daily symptoms, vital-sign units, dosing frequencies, tooth surfaces), where saving 10–40 bytes per occurrence compounds across dozens of rows.
3. **Canonical, server-free FHIR hydration:** Well-established `LOINC`, `SNOMED CT`, `UCUM`, `MDC`, `CVX`, `RxNorm`, or `v3-RoleCode` triples `(system, code, display)` that `VocabObj` hydrates deterministically at zero card-byte cost.

**When NOT to duplicate vocabularies:**
- Do **not** duplicate multi-megabyte standard terminologies (SNOMED CT, LOINC, RxNorm, ICD-10-CM, WHO ATC, EDQM, CVX, UCUM, ISO 11073 MDC) into a domain overlay. Simply reference the existing shared atomic per-CodeSystem `VocabObj` SHA-256 hashes from your flat `ManifestObj`! Free-text strings and rare codes flow through `fhir`'s single-coder Pass-1-warmed PPMD + `345 KiB` public-lexicon `TextModelObj` automatically at zero maintenance cost.
- **Never force lossy "closest match" mapping:** If a clinician or app records a concept outside your domain's hot list, keep it verbatim — `fhir` preserves unknown codes and extensions losslessly via `structural_diff`.

#### 2. FHIR Binding Strength, Escape Hatches & Displays

1. **FHIR R4 `required` ValueSets stay complete:** Never narrow a `required` ValueSet (`Patient.gender`, `Condition.clinicalStatus`, `MedicationStatement.status`, `VisionPrescription.lensSpecification.eye`, etc.) in your profiles unless an upstream IG profile already does.
2. **Every open `CodeableConcept` slot keeps an escape:** Known codes go in the Pack's vocabulary and tables as a compression fast path; any other `CodeableConcept` (with its `display` / `text`) still round-trips losslessly through the shared FHIR Codec. Never use a bare `"other"` code without text.
3. **Every sample `Coding` carries a `display`:** All `codecs/<name>/examples/*.json` MUST have zero clinical `Coding`s lacking a non-empty `display` (enforced by `bun run docs:check`), so decoded Bundles read well in generic FHIR tools without a terminology server.
4. **Record-level extensibility:** For facts outside the core profiles (novel biomarkers, full longitudinal charts, PDFs), use escape `Observation` entries where the profiles allow them, and the embedded **`shlink`** below.

---

### Universal Card-Contents Contract & Embedded `shlink`

Every FHIR card, whatever Pack it uses, carries one JSON envelope:

```json
{ "bundle"?: Bundle, "shlink"?: EmbeddedLink }
```

- **Clinical Bundle only** → `{ "bundle": <Bundle> }`.
- **Clinical Bundle + `shlink`** → `{ "bundle": <Bundle>, "shlink": <ShlInput> }`.
- **Link-only card** → `{ "shlink": <ShlInput> }`.

The shared FHIR Codec encodes all three forms losslessly ([`spec/fhir-codec/SPEC.md`](../spec/fhir-codec/SPEC.md), [`spec/linked-records.md`](../spec/linked-records.md)); a Pack needs no code for the link.

---

### Derived Summaries (`codec-derived` Tag)

Some samples carry summaries computed from other entries (BP averages and category, CGM AGP metrics, CPIC implications, BMI, the periodontal summary, reconstructed ECG limb leads) and tag them in `meta.tag` with:

```json
{ "system": "https://lab.smarthealth.cards/CodeSystem/codec-provenance", "code": "codec-derived" }
```

The shared FHIR Codec does not compute or check these: they are ordinary entries, encoded losslessly like any other. Whoever builds the Bundle (the sending app, or a Pack's `from-bundle.ts`) computes them, and a Pack's profile rules may fill in their tag and profile. Each Pack's README says which derived entries its samples contain and what produces them.

---

### Shared Codec vs. Sender Tooling (`from-bundle.ts`, `budget.ts`)

Keep a strict boundary between the **shared FHIR Codec** and **sender tooling**:

- **Shared FHIR Codec (`crates/shc2-merkle`, one WASM for every Pack):** A lossless, deterministic serializer over `{ "bundle"?, "shlink"? }`. It never drops fields, downsamples series or rounds values; a Pack only makes common content cheaper.
- **Sender pipeline (plain TypeScript, before encoding):** Owns projection and QR-budget fitting so every narrowing choice is explicit and auditable:
  1. **Optional `from-bundle.ts` (open EHR Bundle → Pack-shaped Bundle):** Used by Compose when someone pastes a FHIR Bundle. Returns `{ model, clinicalUnmapped[], structuralIgnored[] }`, runs strict (`clinicalUnmapped.length === 0` required) when the input declares the Pack's closed Bundle profile, and never silently drops unmapped clinical facts.
  2. **Optional `budget.ts` (`fitToBudget`):** Export an ordered step table `BUDGET_STEPS: readonly BudgetStep<M>[]` over `{ bundle, shlink? }`, applied in order until the encoded card fits the target QR version:
     - **`lossless-semantic`** only when the card contents decode exactly as they were (the shared codec restores nothing a step removes, so dropping text, displays or codings is `omission-only`; `src/budget-lossless.test.ts` checks this for every Pack sample) →
     - **`omission-only`** (e.g., dropping optional notes, older history, or secondary sections) →
     - **clinically-bounded `coarsening`** (e.g., explicitly bounded window/precision reduction) →
     - **`hybrid-offload`** (moving heavy attachments or longitudinal history behind an embedded link).
     Every `BudgetStep` MUST be **pure and idempotent**, emit a human- and machine-readable **receipt** of what was omitted or coarsened, and set `setsSubsetted: true` (adding FHIR `Bundle.meta.tag` `http://terminology.hl7.org/CodeSystem/v3-ObservationValue#SUBSETTED`) whenever clinical data is narrowed.
  3. **Pair thinned QRs with an embedded `shlink` (strongly recommended):** Whenever `fitToBudget` narrows clinical data, attach an embedded **`shlink`** pointing to the full record, and account for its ~65–100 bytes inside the QR budget.

---

## Step 4 — Author Pure-Data `MKV1` Overlays in `crates/shc2-merkle/` (Zero Custom WASM)

Under Merkle v1, you do **not** write or distribute a new WebAssembly binary. Instead, author pure-data `MKV1` overlay builders inside [`crates/shc2-merkle/`](../crates/shc2-merkle/) (or compile deterministic `MKV1` CBOR objects directly per [`spec/fhir-codec/SPEC.md`](../spec/fhir-codec/SPEC.md) & [`spec/fhir-codec/EXTENDING.md`](../spec/fhir-codec/EXTENDING.md)):

### Reuse the Shared `fhir` Engine & Atomic Base Packs

Do not reimplement FHIR parsing, range coding, text modeling, or standard terminology tables. Compose your flat `ManifestObj` on top of the shared engine ([`spec/codec-kit.md`](../spec/codec-kit.md)):

| `MKV1` Object | What it gives you |
|---|---|
| `SchemaObj` (`kind = 2`) | Shared compiled HL7 FHIR R4 Core schema (`fhir-r4-core-v1`) driving Uniform Dremel columns for every resource type. |
| `TextModelObj` (`kind = 8`) | Shared `345 KiB` public-lexicon Order-0..3 PPMD prior (`TM01`) warming free text across all domains with zero Brotli on cards. |
| Shared `VocabObj` (`kind = 3`) | Deduplicated `8.1 MB` pool of versioned atomic per-CodeSystem packs (THO 7.5.0, SNOMED CT, LOINC, RxNorm, ICD-10-CM, WHO ATC, EDQM, UCUM, CVX, HCPCS, ISO 11073 MDC) — pick only the CodeSystem hashes your domain actually uses. |
| Domain `VocabObj` (`kind = 3`) | Tiny append-only delta vocab for domain IG URLs, profile prefixes, custom CodeSystems, and hot concepts (`release_version` / `edition` metadata enables 0-byte `Coding.version` compression). |
| `PriorObj` (`kind = 4`) | Statistical compression hints (`presence_p0`, `enum_weights`, `hot_ordinals`, `calendar_grid`, `series_predictors`, `neighbor_predictors`). Removing a `PriorObj` never alters decoded JSON. |
| `TableObj` (`kind = 5`) | Static relational lookup tables (`CodeableConcept` templates, drug/gene/lead/tooth tables). |
| `ViewObj` (`kind = 6`) | Pure static declarative profile views (`indexedTables`, `companionViews`, `sectionTemplates`, `entrySort` — **zero expression language**) always backed by lossless `structural_diff` / `apply_patch`. |

Compile all `MKV1` objects and flat manifests into `web/generated/packs/` via:

```bash
cargo run --manifest-path crates/shc2-merkle/Cargo.toml --release --features pack-builder --bin build_packs
bun run docs:gen && bun run docs:check
```

### Hard Merkle v1 Pack & Safety Invariants

Every Pack MUST satisfy [`spec/fhir-codec/SPEC.md`](../spec/fhir-codec/SPEC.md) and [`spec/codec-abi.md`](../spec/codec-abi.md):

- **100% lossless round-trip by construction:** Every sample Bundle — including open-world extensions, unknown codes, and extra resources — MUST decode back byte-for-byte identically via `shc2-merkle-decode.wasm` (`226 KiB` Brotli, zero imports, zero per-domain WASM).
- **Deterministic canonical `MKV1` CBOR:** Every `MKV1` object uses RFC 8949 Core Deterministic CBOR (keys sorted bytewise, empty defaults omitted) so rebuilding produces the exact same SHA-256 hashes.
- **Zero expression language & zero executable code:** `ViewObj` contains only static declarative lookup/projection definitions.
- **`Coding.display` in samples:** Every Pack sample MUST carry non-empty `Coding.display` values (enforced by `bun run docs:check`).
- **Sender-side `prepare()` & `fitToBudget()`:** Reference compaction (`resource:N`) and clinically ordered QR budget thinning live in [`src/prepare.ts`](../src/prepare.ts) and `codecs/<name>/budget.ts`, tagging reduced Bundles with `SUBSETTED`.

### Pack Folder Layout & Tests

Ship the Pack's files under `codecs/<name>/`:

```text
codecs/<name>/
  README.md         About this Pack: the records it is for, its profiles, what its pieces hold,
                    the FHIR entries its cards use, and what from-bundle.ts / budget.ts do
                    (rendered on /codecs/<name>/ under "About this Pack")
  profiles/         Closed FSH/SUSHI profile suite (profiles.json with directFhirInput: true, input/fsh/,
                    fsh-generated/resources/, fixtures/{positive,negative}/)
  examples/         At least 4 card-contents JSON files (minimal, typical, complex, hybrid-with-shlink)
  codec.json        FHIR version and Bundle type of the Pack's cards
  from-bundle.ts    Optional Compose projection (see above)
  budget.ts         Optional Compose trimming steps (see above)
  types.ts          Optional internal TypeScript types for from-bundle.ts, budget.ts and tests (not published)
  *.test.ts         Tests for from-bundle.ts / budget.ts
```

The Pack's pieces themselves are built from Rust in `crates/shc2-merkle/` (Step 4), and every piece can be opened in the Pack inspector at `/packs/inspector/#<name>/<piece-id>`. Round-trip tests for the samples run through the shared encoder and decoder (`src/budget.test.ts`, `src/from-bundle.test.ts`, `codecs/<name>/profiles/` fixtures).

---

## Step 5 — Build a FHIR-Native Visualization Card

Every new clinical domain should render cleanly in the viewer—whether the Bundle came from a domain `MKV1` pack, `fhir` (`id: 2`) A0 universal mode, `raw` (`id: 1`), a resolved linked record, or raw pasted FHIR JSON—while also remaining 100% readable in the **Universal FHIR Inspector** (`web/core/viewer/fhir-inspect/`).

Follow [`docs/visualization-guide.md`](visualization-guide.md) to author:
1. A pure headless view-model under `web/core/viewer/view-models/` (decoupled from React and DOM),
2. A React card component under `web/components/cards/<Name>Card.tsx`, and
3. Registration in `web/components/cards/registry.ts` and `web/core/viewer/renderers.ts`.

**Zero pack/codec coupling is mandatory:**
- Implement `canRender(bundle)` purely by inspecting standard FHIR Bundle structure (`meta.profile`, `resourceType`, LOINC/SNOMED/MDC codings, `valueSampledData`, etc.)—never by branching on manifest hash, codec name, or registry ID.
- Render exclusively from the decoded FHIR Bundle (including clear visual labeling for any `codec-derived` resources and `SUBSETTED` bundles).
- Test your card and view-model directly against your Step 2 FHIR Bundles encoded via A0 universal mode as well as via your domain `MKV1` pack to prove identical rendering.

---

## Step 6 — Publish, Measure & Verify

Content-addressed `MKV1` packs work permissionlessly without needing a numeric registry ID in `registry.json` — host immutable `<sha256>.bin` blobs at `https://<iss>/.well-known/shc2-packs/<sha256>.bin`. To integrate a new domain into the repository's documentation, benchmarks, Pack Explorer, Viewer, Composer, and static site:

1. **`crates/shc2-merkle/` (`packs_clinical.rs` / `packs_signal.rs` / `build_packs.rs`):** Add your pure-data `MKV1` overlay builder so `build_packs` compiles deterministic objects into `web/generated/packs/` and `registry.json`.
2. **`tools/codec-catalog.ts`:** Add `<name>` to `ALL_CODECS` and `EXTENSION_SPECS` so `bun run docs:gen`, `/codecs/`, `/packs/`, and `llms.txt` include it automatically.
3. **`web/core/viewer/renderers.ts` & `web/components/cards/registry.ts`:** Register your FHIR-native visualization card (`id`, `label`, `canRender(bundle)`, React component) alongside its pure view-model under `web/core/viewer/view-models/`.
4. **`bun run build` (`web/build.ts`):** Verify the unified build emits all `MKV1` blobs under `/packs/` and `/.well-known/shc2-packs/`, regenerates `web/generated/*.json`, and builds Viewer, Compose, Pack Explorer, and static pages into `web/dist/` cleanly.

Then run the full build, generation, verification, profile validation, test, and site build pipeline:

```bash
cargo run --manifest-path crates/shc2-merkle/Cargo.toml --release --features pack-builder --bin build_packs && bun run docs:gen && bun run docs:check && bun tools/check-profiles.ts <name> --compile --tx online && bun run typecheck && bun test && bun run build
```

---

## Definition of Done Checklist

A new clinical Pack is ready to merge when all verifiable gates pass:

1. **Base Pack documented:** Universal `fhir` (`id: 2`, `manifestHash: null`) card size and viewer QR version were measured on all 4 sample FHIR Bundles, demonstrating why a domain `MKV1` overlay is warranted.
2. **Closed FSH profiles & validation clean:** `codecs/<name>/profiles/` passes `bun tools/check-profiles.ts <name> --compile --tx online` with HL7 FHIR Validator.
3. **README written:** `codecs/<name>/README.md` describes the records, profiles, pieces, FHIR entries and Compose steps, and every claim in it holds for the samples and pieces.
4. **100% lossless round-trip & vector checks clean:** Every sample Bundle round-trips byte-for-byte identically through `shc2-merkle-encode.wasm` -> `shc2-merkle-decode.wasm`, and `python3 -B spec/fhir-codec/check_vectors.py` passes.
5. **Built-in `Coding.display` hydration complete:** All `examples/*.json` and decoded outputs have **0 clinical `Coding`s lacking a non-empty `display`** (enforced by `bun run docs:check`).
6. **Docs checked:** `README.md` passes `bun run docs:gen && bun run docs:check` with **0 retired terms** (`checkSpecRetiredTerms`).
7. **FHIR-native visualization decoupled:** Card component (`web/components/cards/`) and pure view-model (`web/core/viewer/view-models/`) score and render standard FHIR Bundles via `canRender(bundle)` with zero pack/codec coupling.
8. **Full suite, typecheck & site green:** `bun run typecheck && bun test && bun run build` succeeds cleanly with the domain published at `/codecs/<name>/`, `/packs/`, `/profiles/`, Viewer, Compose, and `llms.txt`.
