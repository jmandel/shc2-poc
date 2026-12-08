# Making a New Codec: End-to-End Playbook

Standing: Guidance · Audience: Clinical/engineering authors & AI coding agents

Before writing a single line of Rust, prove you actually need a custom WebAssembly codec. `fhir-generic` (`id: 2`) compresses arbitrary FHIR R4/R4B/R5/R6 Bundles with the Pure-Spec Tier-1 `shc2-fhir-engine`—often fitting realistic clinical records in a single phone-scannable QR code with zero binary engineering (while built-in `raw`, `id: 1`, provides a zero-WASM raw-bytes pass-through for arbitrary binary artifacts or verbatim FHIR JSON in large archival and SHLink payloads).

This playbook walks through the exact six-step workflow used by every codec in this repository, from clinical modeling and baseline benchmarking through `#![no_std]` WASM implementation, FHIR-native visualization, and repository verification.

---

## Before You Write Rust: Do You Even Need a Custom Codec?

### Step 1 — Define Closed FHIR R4 Profiles (`profiles/`) & Mirror Them 1:1 in `model.d.ts`

Start with clinical semantics and closed FHIR R4 profiles, never bit layouts. All 14 domain codecs in this repository (zero exceptions, including `cycle-log`) author machine-verified closed FSH/SUSHI profile suites under `codecs/<name>/profiles/` and mirror those closed `StructureDefinition`s **1:1** in `codecs/<name>/model.d.ts` (following [`docs/model-dts-guide.md`](model-dts-guide.md)) inside the universal card-contents envelope `{ "bundle"?: ClosedFhirBundle, "shlink"?: EmbeddedLink }`:

1. **Derive closed FSH profiles from a pinned upstream HL7 IG or base FHIR R4:**
   - Where a mature domain IG exists (8 codecs), derive via `Parent: <UpstreamProfile>` from the real pinned package (never from memory): `hl7.fhir.uv.ips#2.0.1` (`ips-full`), `hl7.fhir.uv.cardx-htn-mng#1.0.0` (`bp-smbp`), `hl7.fhir.uv.cgm#1.0.0` (`cgm-agp`), `hl7.fhir.us.mcode#4.0.0` (`oncology-mcode`), `hl7.fhir.us.insurance-card#1.1.0` (`insurance-card`), `hl7.fhir.us.core#7.0.0` (`cied-implant`), `hl7.fhir.us.pacio-adi#1.0.0` (`adi-polst`), and `hl7.fhir.uv.genomics-reporting#3.0.0` (`pgx-cpic`).
   - Where no mature domain IG exists (6 codecs), derive directly on base FHIR R4 (`4.0.1`): `eye-exam`, `genetic-pedigree`, `growth-chart`, `dental-chart`, `ecg-strip`, and `cycle-log`.
   - Close datatype profiles once (`Coding`, `CodeableConcept`, `Quantity`, `SimpleQuantity`, `Period`), apply a `CloseDomainResource` RuleSet, set `^slicing.rules = #closed` with `0..0` lockouts, exclude `entered-in-error` from clinical status ValueSets, hoist supporting resources (`Medication`, `Device`) to top-level `Bundle.entry` slices (`contained 0..0`), and attach root Bundle FHIRPath invariants (`no-contained`, `no-ext` sealing primitive `_*` extensions, `unique-fullurl`, `refs-resolve`, single-patient `entry[patient] 1..1`).
2. **Scope & entry point (`model.d.ts`):** Mirror every closed FSH `StructureDefinition` 1:1 in `codecs/<name>/model.d.ts`, declaring the root `{ "bundle"?: ClosedFhirBundle, "shlink"?: EmbeddedLink }` card-contents envelope first with the required file-top metadata banner (addressing mode, FHIR version/IG and `Bundle.type`, canonicality, optional verified `codec-derived` summaries, and a minimal JSON `@example`).
3. **Units, precision & bounds:** Pin exact UCUM units, integer vs. fixed-step natural FHIR decimal precision (never raw IEEE-754 floats and never scaled-integer shortcuts), inclusive `@minimum`/`@maximum` ranges, array `@minItems`/`@maxItems`, and UTF-8 byte `@maxLength` limits.
4. **Code systems:** Bind every closed union member to a canonical CodeSystem URI (`http://loinc.org`, `http://snomed.info/sct`, `http://unitsofmeasure.org`, `http://hl7.org/fhir/sid/cvx`, `urn:iso:std:iso:11073:10101`, etc.) via `@code`.
5. **Absence vs. explicit negative:** Document explicitly that omitted optional fields mean *"not recorded"*—never *"no"* or *"normal"*—and distinguish decode-time defaults from explicit negative findings.
6. **Bit-for-bit idempotent round-trip:** Sending apps pass pure closed FHIR R4 `Bundle`s inside `{ "bundle": ... }`, and decoding produces the identical closed FHIR R4 `Bundle` (`shc_encode(shc_decode(wire)) === wire` bit-for-bit idempotent, at **zero extra QR wire bytes**).

If you cannot express the clinical facts unambiguously in closed FHIR R4 profiles and `model.d.ts`, a binary codec will only freeze ambiguity into wire bytes.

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

### Step 3 — Benchmark Against `fhir-generic` (`id: 2`) First

Measure all four card-contents envelopes through `fhir-generic` (`id: 2`, Tier-1 Pure-Spec engine + automatic `resource:N` reference rewriting) before writing any custom encoder:

```ts
// Run from repo root: bun benchmark-generic.ts sample1.json sample2.json ...
import { readFileSync } from "node:fs";
import { prepareBundle } from "./codecs/fhir-generic/prepare.ts";
import { pack } from "./src/card.ts";
import { encodeCodec } from "./src/host.ts";
import { qrVersionForBytes } from "./src/transport.ts";

const wasm = await WebAssembly.compile(new Uint8Array(readFileSync("./codecs/fhir-generic/fhir-generic.wasm")));
for (const file of Bun.argv.slice(2)) {
  const raw = JSON.parse(readFileSync(file, "utf8")); // { bundle?, shlink? } card contents
  const input = raw.bundle ? { ...raw, bundle: prepareBundle(raw.bundle).bundle } : raw;
  const { bytes } = await encodeCodec(wasm, input);   // Pure-Spec Tier-1 shc2-fhir-engine + resource:N
  const card = pack({ codec: { id: 2 }, input: bytes });
  const ver = qrVersionForBytes(card.length, { ecLevel: "L" });
  const qr = ver != null ? `Version ${ver}-L` : "> Version 40-L";
  console.log(`${file}: ${card.length} B card -> ${qr} (minified JSON ${JSON.stringify(raw).length} B)`);
}
```

#### Decision Gate: Use `fhir-generic` or Build a Custom Codec?

Evaluate your benchmark numbers against the viewer-prefixed QR capacity lines (`https://lab.smarthealth.cards/#shc2:/...` at error correction level L):

| QR Budget Line | Viewer-Prefixed Capacity | Bare `shc2:/` Capacity | Practical Target |
|---|---:|---:|---|
| **SMART Health Cards 1.x ceiling** (`Version 22-L`) | `952 B` | `983 B` | Compact phone screen (e.g., 42-dose childhood immunization record in `fhir-generic`: `934 B`, `Version 22-L`) |
| **Phone screen target** (`Version 25-L`) | `1,219 B` | `1,250 B` | Comfortable phone-to-phone scanning |
| **Dense phone guideline** (`~Version 33-L`) | `2,005 B` | `2,035 B` | Practical upper guideline for contemporary phone displays and cameras (tapers smoothly rather than hitting a hard boundary) |
| **Hard QR ceiling** (`Version 40-L`) | `2,879 B` | `2,910 B` | Absolute single-QR limit (above this, use a linked record) |

- **STOP HERE if `fhir-generic` (`id: 2`) already fits your target QR budget** (for example, `<= Version 25-L` / `1,219 B` for screen scanning). A 42-dose childhood immunization Bundle (`19,911 B` raw FHIR JSON) already packs comfortably inside a phone-scannable QR code in `fhir-generic`. Do not build a custom WASM codec just to shave a few hundred bytes—use `fhir-generic` directly and jump straight to **Step 5** to ship a FHIR-native visualization plugin.
- **BUILD a custom hash-addressed codec (`0x00 || sha256(wasm)`) when:**
  1. `fhir-generic` exceeds your phone-screen target (`Version 25-L`) or practical dense-phone guideline (`~Version 33-L`)—common for high-frequency waveforms (`ecg-strip`), multi-week time-series logs (`cgm-agp`, `cycle-log`), large structured charts (`dental-chart`), or embedded terminology-heavy records (`ips-full`); **or**
  2. You specifically require a closed, strictly canonical (`canonical: true`) binary profile—or a dual-mode v3 3-Hook Pocket Card (`canonical: false` with a canonical closed-profile fast path plus lossless open-world passthrough via `shc2-fhir-engine`)—with 5×–100× further byte savings.
- **Keep your `fhir-generic` (`id: 2`) baseline:** Record the `fhir-generic` card byte count and QR version alongside raw DEFLATE as your honest baseline. Every custom codec should prove its value against `fhir-generic`, not just raw uncompressed JSON.

---

### Designing Enumerations & Natural Escape Hatches

Before locking down your binary tables, decide deliberately what belongs in a built-in enumeration versus the dynamic string pool (`strpool`) or a binary termpack (`shc2-termpack`):

#### 1. When does a term earn a built-in codec enumeration?
An enumeration is a **compression fast-path, never a clinical straitjacket**. Promote a value set into a built-in codec enum only when it satisfies **at least two** of these criteria:
1. **Bounded, stable FHIR axis (`N <= ~32–128`):** Closed structural or standard clinical axes whose meanings rarely change (e.g., 14 ECG leads, 5 BP cuff sizes, 14 CPIC pharmacogenes, 32 adult teeth, 23 `v3-RoleCode` family relations, 6 tonometry methods).
2. **High repetition across rows or cards:** Terms that recur across many observations in a single card (daily symptoms, vital-sign units, dosing frequencies, tooth surfaces), where saving 10–40 bytes per occurrence compounds across dozens of rows.
3. **Canonical, server-free FHIR hydration:** Well-established `LOINC`, `SNOMED CT`, `UCUM`, `MDC`, `CVX`, `RxNorm`, or `v3-RoleCode` triples `(system, code, display)` that the decoder can hydrate deterministically at zero card-byte cost.

**When NOT to enumerate:**
- Do **not** hard-code volatile, open-ended, or thousand-term clinical vocabularies (drug brands, lab names, rare diagnoses, clinic names) into a tiny codec WASM. Either route them through `shc2-codec-kit::strpool` (preset-dict DEFLATE compresses repeated strings to ~3–8 bytes dynamically at zero maintenance cost!) or—only for whole-record summaries like `ips-full`—use a versioned `shc2-termpack` binary lookup table.
- **Never force lossy "closest match" mapping:** If a clinician or app records a concept that is not in your enum, forcing it into an approximate bucket corrupts clinical meaning. Provide a first-class escape hatch instead.

#### 2. Normative FHIR Binding-Strength Law, Escape Hatches & Display Hydration

Every enumeration and coded field in `codecs/<name>/model.d.ts` and `codecs/<name>/rust/` is governed by three hard rules enforced statically and live by [`tools/enum-lint.ts`](../tools/enum-lint.ts) and [`tools/docs-check.ts`](../tools/docs-check.ts) inside `bun run docs:check`:

1. **Rule A — FHIR R4 `required` ValueSets MUST be 100% Complete:**
   Never truncate a FHIR R4 `required` ValueSet (`Patient.gender`, `Condition.clinicalStatus`, `Condition.verificationStatus`, `AllergyIntolerance.clinicalStatus`, `AllergyIntolerance.verificationStatus`, `AllergyIntolerance.type`, `AllergyIntolerance.category`, `AllergyIntolerance.criticality`, `AllergyIntolerance.reaction.severity`, `MedicationStatement.status`, `Immunization.status`, `Procedure.status`, `DeviceUseStatement.status`, `Consent.status`, `Flag.status`, `Coverage.status`, `InsurancePlan...applicability`, `VisionPrescription.lensSpecification.eye`, `VisionPrescription.lensSpecification.prism.base`, `FamilyMemberHistory.status`, etc.) to save 1–2 bits. Annotate complete required ValueSet enums with `@fhir-required` (and/or verifiable `@code <CodeSystemURI>|<code>` tags) in `model.d.ts`. Only an official IG profile constraint—explicitly annotated `@profile-fixed` in `model.d.ts` with written rationale in `MAPPING.md`—may narrow a required ValueSet.
2. **Rule B — Every FHIR `CodeableConcept` (`extensible` / `preferred` / `example` / open) Slot MUST Carry an Escape Hatch:**
   Model every extensible coded slot as a closed FHIR `CodeableConcept` (`{ coding?: Coding[]; text?: string }`) whose known SNOMED CT / LOINC / standard codings take the bit-packed wire fast path while any other closed `CodeableConcept` round-trips verbatim through `strpool` — **zero synthetic app URIs**, with caller-supplied `display` / `text` preserved for offline readability. On the wire, reserve the highest code point (`2^k - 1`) in the enum's `k`-bit field as the `strpool` escape sentinel (**0 extra bits** whenever spare slots exist). Never use bare `"other"` without a `CodeableConcept`/text escape, and never conflate a FHIR `required` status code with a `CodeableConcept` reason (for example, keep `MedicationStatement.status` separate from `MedicationStatement.statusReason`).
3. **Rule C — Every Built-In Code MUST Hydrate `Coding.display` at Zero QR Wire Bytes:**
   Every built-in code table (LOINC, SNOMED CT, RxNorm, ICD-10-CM, ADA tooth designations, FHIR core ValueSets, and custom IG CodeSystems) MUST emit a verified, human-readable `Coding.display` string from `shc_decode`—costing **0 extra QR wire bytes** while ensuring every decoded FHIR Bundle is immediately intelligible in generic FHIR inspectors and EHRs without a terminology server. When `shc_encode` receives a built-in `(system, code)` whose `display` is omitted or matches the canonical built-in display, fold it into the built-in slot; if a caller supplies an escape-hatch `Coding`, preserve its `display` / `text` verbatim. All domain codec `examples/*.json` and live WASM decode outputs MUST have zero clinical `Coding`s lacking a non-empty `display` (enforced by `bun run docs:check`).
4. **Annotate wire-index or helper-only convenience enums with `@wire-only`:**
   Non-FHIR wire-index or host helper enums (such as `PgxGene` in `codecs/pgx-cpic/model.d.ts`) MUST be annotated `@wire-only` in `model.d.ts` so `tools/enum-lint.ts` distinguishes them cleanly from clinical FHIR ValueSet enums.
5. **Canonical folding (anti-drift invariant):**
   If a caller submits an escape `CodeableConcept` whose `(system, code)` matches a built-in table entry, either fold it canonically into the built-in slot at encode time (as `cycle-log` and `ips-full` do) or reject the duplicate in `shc_encode` (as `pgx-cpic` does). One clinical meaning must have one canonical wire representation.
6. **Provide record-level extensibility (escape `Observation`s and universal `shlink`):**
   For observations or attachments outside the core schema (novel biomarkers, custom `Observation` series as in `cycle-log`, full longitudinal charts, PDFs), support escape `Observation` entries alongside the mandatory embedded **`shlink`** below.

---

### Universal Single Card-Contents Contract & Embedded `shlink` (All 16 Codecs, Zero Exceptions)

**Every FHIR-speaking SHC2 codec (`fhir-generic` + all 14 domain codecs, plus UTF-8 JSON payloads in built-in `raw`) speaks ONE exact JSON envelope on BOTH `shc_encode` and `shc_decode`:**

```json
{ "bundle"?: ClosedFhirBundle, "shlink"?: EmbeddedLink }
```

- **Clinical Bundle only** (no `shlink`) → `{ "bundle": <ClosedFhirBundle> }` in and out.
- **Clinical Bundle + `shlink`** → `{ "bundle": <ClosedFhirBundle>, "shlink": <ShlInput> }` in and out.
- **Link-only card** (when supported, e.g., `fhir-generic`, `ips-full`, `ecg-strip`, `cycle-log`) → `{ "shlink": <ShlInput> }` in and out.
- **Strict refusals:** Bare top-level `Bundle` objects (`{ "resourceType": "Bundle", ... }`), empty `{}`, and unknown envelope keys MUST be rejected with `1 MALFORMED`.

Reuse `shc2_codec_kit::fhir_bundle` and `shc2_codec_kit::shlink` directly (either the `strpool`-pooled `encode_shlink_pooled` / `decode_shlink_pooled` or unpooled `encode_shlink` / `decode_shlink` helpers, plus `parse_card_input`, `parse_bundle_envelope`, and `emit_card_contents_with_shl`). Copy-paste recipe:

```rust
use shc2_codec_kit::fhir_bundle::{
    emit_card_contents_with_shl, parse_bundle_envelope, parse_card_input, CardInput,
};
use shc2_codec_kit::shlink::{decode_shlink_pooled, encode_shlink_pooled};

// 1. Parse closed FHIR card-contents envelope ({ "bundle"?: ..., "shlink"?: ... }):
let (doc, card_input) = parse_card_input(m, input_json, &mut text_buf)?;
// Rejects bare Bundle, empty {}, unknown keys, duplicate keys, and bad UTF-8.
// For `CardInput::BundleOnly(b)` or `CardInput::BundleAndShlink(b, shl)`:
let parsed_bundle = parse_bundle_envelope(m, &doc, b, "collection", /* allow_subsetted */ true)?;

// 2. Wire encode / decode (1 presence bit + pooled text, raw 32-byte key stays outside strpool):
w.write_bit(model.shlink.present)?;
if model.shlink.present { encode_shlink_pooled(&mut w, &text_buf, &model.shlink, &mut str_pool)?; }
if r.read_bit()? { model.shlink = decode_shlink_pooled(&mut r, m, &mut text_buf, &mut str_pool)?; }

// 3. Emit canonical card-contents JSON (ALWAYS { "bundle"?, "shlink"? }, never a bare Bundle):
emit_card_contents_with_shl(m, &mut out, &text_buf, &model.shlink, |m, out| {
    emit_bundle(m, out, &model);
});
```

`bun run docs:check` enforces both the `model.d.ts` `shlink` declaration (`tools/enum-lint.ts`) and a live WASM encode/decode `shlink` smoke test across every encodable codec.

---

### Optional Verified `codec-derived` Summaries

When a domain codec deterministically synthesizes derived clinical summaries on `shc_decode`, tag every synthesized resource in `meta.tag` with:

```json
{ "system": "https://lab.smarthealth.cards/CodeSystem/codec-provenance", "code": "codec-derived" }
```

Derived summaries are **optional on `shc_encode` input** and **mathematically verified inside WASM whenever supplied** (tampered or inconsistent summaries are rejected with `1 MALFORMED`):

- `bp-smbp`: Overall / 7-day / AM / PM averages and ACC/AHA 2017 BP category
- `cgm-agp`: GMI, Time-in-Range (`TIR` / `TBR` / `TAR`), `CV`, and Glycemia Risk Index (`GRI`)
- `pgx-cpic`: CPIC therapeutic-implication `Observation`s
- `eye-exam`: Snellen visual-acuity equivalents
- `growth-chart`: Calculated BMI `Observation`s
- `dental-chart`: `perio-summary` periodontal summary `Observation`
- `ecg-strip`: Einthoven / Goldberger reconstructed limb leads (`III`, `aVR`, `aVL`, `aVF`)

Because the decoder regenerates identical `codec-derived` resources from the wire payload and `shc_encode` accepts (and verifies) those exact resources on re-entry, `shc_encode(shc_decode(wire)) === wire` holds bit-for-bit idempotently at zero extra QR wire bytes.

---

### Codec vs. Open-EHR Projector (`from-bundle.ts`) & `fitToBudget` (`BUDGET_STEPS`)

Keep a strict architectural boundary between the **codec WASM binary** and **upstream sender tooling**:

- **Codec WASM (Rust, `#![no_std]`):** A strictly lossless, deterministic serializer over `{ "bundle"?: ClosedFhirBundle, "shlink"?: EmbeddedLink }` (`ClosedCardContents ⇄ binary ⇄ identical ClosedCardContents`). The codec MUST NEVER silently drop clinical fields, downsample time-series/waveforms, round measurements, or strip `status: "additional"` narratives. If an input violates a closed FHIR profile rule, supplies a tampered `codec-derived` summary, or exceeds `MAX_CARD_BYTES`, `shc_encode` returns an honest error (`1 MALFORMED`, `2 UNSUPPORTED`, or `3 LIMIT`).
- **Sender Pipeline (plain TypeScript, upstream of WASM):** Owns open-EHR projection and QR-budget fitting so every narrowing choice is explicit, auditable, and reversible before a single wire byte is packed:
  1. **Optional IG-aware `from-bundle.ts` (Open EHR → Closed FHIR Projector):** Reference adapters on `ips-full`, `bp-smbp`, and `cgm-agp` project arbitrary open upstream EHR FHIR `Bundle`s into `{ bundle: ClosedFhirBundle }`, returning `{ model, clinicalUnmapped[], structuralIgnored[] }`. Support hybrid `Bundle.meta.profile` opt-in (`strict: true` automatically when the input declares the closed Bundle profile URL, enforcing `clinicalUnmapped.length === 0`), inspect resource types and LOINC/SNOMED/MDC codings directly, and never silently drop unmapped clinical facts or `status: "additional"` narratives.
  2. **Composable `fitToBudget` (`codecs/<name>/budget.ts`):** Export an ordered step table `BUDGET_STEPS: readonly BudgetStep<M>[]` over `{ bundle, shlink? }` applied progressively until the encoded card fits the target QR version:
     - **`lossless-semantic`** (e.g., canonical defaults, deduplicating redundant displays) →
     - **`omission-only`** (e.g., dropping optional notes, older history, or secondary sections) →
     - **clinically-bounded `coarsening`** (e.g., explicitly bounded window/precision reduction) →
     - **`hybrid-offload`** (moving heavy attachments or longitudinal history behind an embedded link).
     Every `BudgetStep` MUST be **pure and idempotent**, emit a structured human- and machine-readable **receipt** of what was omitted or coarsened, and mark `setsSubsetted: true` (adding FHIR `Bundle.meta.tag` `http://terminology.hl7.org/CodeSystem/v3-ObservationValue#SUBSETTED`) whenever clinical data is narrowed.
  3. **Pair thinned QRs with an embedded `shlink` (Strongly Recommended):** Whenever `fitToBudget` narrows clinical data (`setsSubsetted: true`), attach an embedded **`shlink`** pointing to the full, un-thinned FHIR record—and account for the `shlink` wire overhead (~65–100 bytes) inside the QR byte budget before fitting!

---

## Step 4 — Build the `#![no_std]` WASM Codec (`CODEC-ABI v0.2`)

Structure your crate under `codecs/<name>/rust/` with two workspace members:
- `<name>_core`: `#![no_std]`, `#![forbid(unsafe_code)]` closed FHIR R4 card-contents parser, profile & `codec-derived` validator, wire encoder/decoder, and deterministic FHIR JSON emitter.
- `<name>_wasm`: thin `#![no_std]` CDYLIB shim that is the **only** file touching linear memory, generated via `shc2_codec_kit::export_shc_codec!`.

### Reuse `crates/shc2-codec-kit` (and `crates/shc2-termpack`)

Do not reimplement FHIR Bundle parsing, framing, DEFLATE, JSON escaping, or link packing. Build on [`crates/shc2-codec-kit`](../crates/shc2-codec-kit/) ([`spec/codec-kit.md`](../spec/codec-kit.md)):

| Module | What it gives you |
|---|---|
| `fhir_bundle` | Pure `#![no_std]`, `#[forbid(unsafe_code)]`, zero-float arena JSON parser (`JsonDoc`, `parse_card_input`, `parse_bundle_envelope`) + `emit_card_contents` / `emit_card_contents_with_shl`, internal reference resolver (`fullUrl` + `Type/id`), closed-key/extension/primitive-extension/narrative guards (`check_keys`, `check_domain_resource_closed`, `check_no_unexpected_primitive_exts`, `check_generated_narrative`), and O(1)-per-entry streaming for high-cardinality Bundles (4,019-reading 2.75 MB `cgm-agp` Bundles, 10,000-day `cycle-log` Bundles). |
| `strpool` + `deflate` | Byte-aligned `\0`-delimited string pool with canonical `encode_best()` across Raw, Static Huffman, and deterministic RFC 1951 DEFLATE (`PoolProfile::HuffOnly`, `DeflateNoDict`, `Deflate8k`, or `Deflate32k`). |
| `bits` | MSB-first `BitWriter` / `BitReader`, canonical ULEB128, zigzag signed integers, `write_small_len`, and zero-padding validation. |
| `date` | Zero-float civil calendar math (`days_from_civil`, `civil_from_days`), leap-year checks, and compact FHIR date encoding. |
| `json` | Allocation-bounded, strict RFC 8259 `JsonReader` and deterministic minified `JsonWriter`. |
| `shlink` | `encode_shlink_pooled` / `decode_shlink_pooled` and `emit_shlink_json`. Routes `url`, custom `flag`, and `label` into `strpool` while keeping the random 32-byte AES-256-GCM `key` **outside** `strpool` so high-entropy bytes never degrade compression. |
| `wasm_abi` | `export_shc_codec!` macro generating `shc_alloc`, `shc_decode`, `shc_encode`, `shc_info`, bounded bump `Arena`, and a link-time zero-panic guard. |
| `shc2-termpack` | Optional `TPK1` block-compressed clinical terminology tables (SNOMED CT, LOINC, RxNorm, ICD-10-CM, CVX, UCUM, etc.) with O(log B) lookup and check-digit validation. |

### Cargo & Linker Configuration

Pin WebAssembly features explicitly in `codecs/<name>/rust/.cargo/config.toml` so `rustc` never emits forbidden opcodes:

```toml
[target.wasm32-unknown-unknown]
rustflags = [
  "-C", "target-cpu=mvp",
  "-C", "target-feature=+mutable-globals,+sign-ext,+bulk-memory,+multivalue,-nontrapping-fptoint,-reference-types,-simd128,-tail-call,-extended-const",
  "-C", "link-arg=--max-memory=33554432",   # honest cap <= 67108864 (64 MiB / 1024 pages)
  "-C", "link-arg=-zstack-size=262144",
  "-C", "link-arg=--strip-all",
]
```

Wire the WASM shim in `codecs/<name>/rust/wasm/src/lib.rs`:

```rust
#![no_std]

shc2_codec_kit::export_shc_codec! {
    max_pages: 512, // 32 MiB — MUST match --max-memory and shc_info().maxMemoryPages
    decode: my_codec_core::decode,
    encode: my_codec_core::encode,
    info: br#"{"abi":"0.2","name":"my-codec","version":"0.1.0","fhirVersion":"4.0.1","bundleType":"collection","canonical":true,"profileHints":["http://example.org/fhir/StructureDefinition/my-profile"],"maxMemoryPages":512,"hasEncode":true}"#,
}
```

Build deterministically using the repository's unified reproducible build driver (which enforces the pinned `rust-toolchain.toml`, wraps `rustc` via `tools/rustc-det-wrapper.sh` to remap host/cargo paths, strips debug metadata, and runs `wasm-opt -Oz` with the exact audited feature subset):

```bash
./tools/build-wasm.sh <name>
bun run determinism:check --skip-rebuild
# Optional offline Nix-in-Docker cross-directory bit-for-bit proof:
bun run wasm:repro:verify
```

### Hard CODEC-ABI v0.2 Invariants

Every codec MUST satisfy all of [`spec/codec-abi.md`](../spec/codec-abi.md):

- **Zero host imports & zero panics:** `export_shc_codec!` installs a panic handler referencing an external sentinel symbol; any surviving panic branch becomes an unresolved import caught immediately at audit time.
- **Zero `table.*`, zero SIMD/threads/reference types:** Canonical domain codecs using `shc2-codec-kit` typically stick to `i32`/`i64`/`i128` fixed-point math; standard WebAssembly 1.0 `f32`/`f64` and `0xFC 0..7` saturating truncations are also permitted by `auditWasm`. Verify `auditWasm(wasm, { mode: "codec" }).violations` is `[]`.
- **Memory hygiene & host policy:** Protocol auditing (`auditWasm`) imposes no hardcoded static memory ceiling (`maxMemoryPages: Infinity`), since memory caps are a host runtime policy; codecs should still keep peak linear memory modest and handle allocation failures cleanly as `LIMIT` (never trapping). If declaring `--max-memory` for constrained hosts, match `max_pages` and `shc_info().maxMemoryPages`.
- **Static `shc_info()` & `profileHints`:** Returns `status = 0` (`<= 4,096 B` JSON) with `abi: "0.2"`, `canonical` (`true` for strictly closed binary codecs like `cycle-log`; `false` for dual-mode v3 3-Hook Pocket Cards that also support lossless open-world passthrough), `hasEncode: true`, `fhirVersion`, `bundleType`, `maxMemoryPages`, and a non-empty `profileHints` array that MUST include the codec's `closedBundleProfile` URL from `profiles/profiles.json` (enforced by `bun run docs:check`).
- **Strict `resource:N` references:** Every `entry[i].fullUrl` MUST match `^resource:\d+$` with no duplicates, and every internal reference MUST resolve to an existing `resource:N`. Never emit relative `ResourceType/id` references and never set `preserveOriginalIds: true` on a canonical codec.
- **Canonical bit-for-bit idempotence, display hydration & honest refusal:** One wire encoding per representable dataset (`shc_encode(shc_decode(wire)) === wire` bit-for-bit); hydrate verified `Coding.display` on every built-in code at zero extra QR bytes; reject trailing bytes, non-zero padding bits, unconsumed `strpool` bytes, non-canonical varints, unknown keys, primitive `_*` extensions, contained resources, and out-of-range fields with `1 MALFORMED` (unsupported wire version -> `2 UNSUPPORTED`; valid input over budget -> `3 LIMIT`).
- **Verified derived-artifact provenance (`codec-derived`):** If your decoder deterministically synthesizes summaries, scores, or alerts at decode time (as `bp-smbp`, `cgm-agp`, `pgx-cpic`, `eye-exam`, `growth-chart`, `dental-chart`, and `ecg-strip` do), tag every synthesized resource in `meta.tag` with `system: "https://lab.smarthealth.cards/CodeSystem/codec-provenance"` and `code: "codec-derived"`, accept them optionally on `shc_encode` input, and mathematically verify them inside WASM whenever supplied (rejecting tampered summaries with `1 MALFORMED`).
- **Universal single card-contents envelope (mandatory across all codecs):** Every FHIR codec MUST accept and emit `{ "bundle"?: ClosedFhirBundle, "shlink"?: ShlInput }` (`shc2_codec_kit::fhir_bundle` + `shc2_codec_kit::shlink`), requiring at least one of `bundle` or `shlink` and strictly rejecting bare top-level `Bundle` objects and `{}`.

### Required Codec Directory Files & Fuzz Tests

Ship the uniform codec layout under `codecs/<name>/`:

```text
codecs/<name>/
  <name>.wasm       Compiled, audited CODEC-ABI v0.2 binary (hash-addressed: 0x00 || sha256)
  README.md         Overview + <!-- gen:codec-identity:<name> --> and <!-- gen:sizes:<name> --> markers
  model.d.ts        Normative TypeScript card-contents contract (1:1 mirror of closed FSH profiles)
  FORMAT.md         Normative byte/bit wire layout written against the current code
  MAPPING.md        Normative closed FHIR <-> wire mapping (with resource:N and provenance rules)
  profiles/         Closed FSH/SUSHI profile suite (profiles.json with directFhirInput: true, input/fsh/, fsh-generated/resources/, fixtures/{positive,negative}/)
  examples/         At least 4 closed FHIR card-contents JSON files (minimal, typical, complex, hybrid-with-shlink)
  vectors/          Checked *.json test vectors (positive, hybrid shlink, and negative status vectors)
  <name>.test.ts    Bun test suite: auditWasm, shc_info, bit-for-bit idempotence, negative profile refusals, and fuzzing
  codec.json        Generated manifest (written by `bun run docs:gen`)
```

In `<name>.test.ts`, assert static audit compliance and **0 WASM traps** across:
- `auditWasm(wasm, { mode: "codec" }).violations` equals `[]` and `readCodecInfo(wasm)` returns valid `CODEC-ABI v0.2` metadata (`abi: "0.2"`, non-empty `profileHints` including your `closedBundleProfile`, honest `maxMemoryPages`),
- Every byte truncation (`0..encoded.length - 1`) of valid wire payloads (`MALFORMED` or `UNSUPPORTED`, never a trap),
- Single-bit flips across the full wire payload (every accepted mutation must still re-encode canonically or return `MALFORMED`),
- Random byte fuzzing (at least 1,000 seeds of lengths `0..512`), and
- Malformed / adversarial model JSON passed to `shc_encode` (deep nesting, unknown keys, wrong types, invalid UTF-8, boundary overflows).

```ts
import { readFileSync } from "node:fs";
import { expect } from "bun:test";
import { readCodecInfo } from "../../src/host.ts";
import { auditWasm } from "../../src/wasm-audit.ts";

const wasm = new Uint8Array(readFileSync("codecs/<name>/<name>.wasm"));
expect(auditWasm(wasm, { mode: "codec" }).violations).toEqual([]);
const info = await readCodecInfo(wasm);
expect(info?.abi).toBe("0.2");
expect(info?.profileHints?.length).toBeGreaterThan(0);
```

Each JSON file in `codecs/<name>/vectors/` is verified live by `bun run docs:check` against your compiled `<name>.wasm`. Include both positive vectors (`codec`, `model`, `inputHex`, `cardHex`, `qrText`, `expectedStatus: "OK"`, `expectedEntries`, `expectedBundle`, and optional `expectedShlink`) and negative vectors (`expectedStatus: "MALFORMED"` / `"UNSUPPORTED"` for bad version bytes, trailing bytes, and non-canonical padding).

---

## Step 5 — Build a FHIR-Native Visualization Card

Every new clinical domain should render cleanly in the viewer—whether the Bundle came from your new WASM codec, `fhir-generic` (`id: 2`), `raw` (`id: 1`), a resolved linked record, or raw pasted FHIR JSON—while also remaining 100% readable in the **Universal FHIR Inspector** (`web/core/viewer/fhir-inspect/`).

Follow [`docs/visualization-guide.md`](visualization-guide.md) to author:
1. A pure headless view-model under `web/core/viewer/view-models/` (decoupled from React and DOM),
2. A React card component under `web/components/cards/<Name>Card.tsx`, and
3. Registration in `web/components/cards/registry.ts` and `web/core/viewer/renderers.ts`.

**Zero codec coupling is mandatory:**
- Implement `canRender(bundle)` purely by inspecting standard FHIR Bundle structure (`meta.profile`, `resourceType`, LOINC/SNOMED/MDC codings, `valueSampledData`, etc.)—never by branching on codec name, registry ID, or SHA-256 hash.
- Render exclusively from the decoded FHIR Bundle (including clear visual labeling for any `codec-derived` resources and `SUBSETTED` bundles).
- Test your card and view-model directly against your Step 2 FHIR Bundles encoded via `fhir-generic` as well as via your custom codec to prove identical rendering.

---

## Step 6 — Register, Measure & Verify

Hash-addressed codecs (`0x00 || sha256(wasm)`) work without needing a numeric registry ID in `registry.json`. To integrate a new codec into the repository's documentation, benchmarks, viewer, composer, and static site, wire it into three places:

1. **`tools/codec-catalog.ts`:** Add `<name>` to `ALL_CODECS`, add its measurement entry type to `MeasurementsFile["codecs"]`, and add an `ExtensionCodecSpec` entry in `EXTENSION_SPECS` (title, paradigm, summary, featured sample, module/README/`model.d.ts` paths, and sample list) so `bun run docs:gen`, the `/codecs/` directory, per-codec hub page, and `llms.txt` include it automatically.
2. **`web/core/viewer/renderers.ts` & `web/components/cards/registry.ts`:** Register your FHIR-native visualization card (`id`, `label`, `canRender(bundle)`, React component) alongside its pure view-model under `web/core/viewer/view-models/`.
3. **`bun run build` (`web/build.ts`):** Verify the unified build picks up your new codec samples via `EXTENSION_SPECS`, regenerates `web/generated/*.json`, emits verified `codecs/sha256/<hex>.wasm` paths, and builds Viewer, Compose, Lab, Explain, Import, and the static site into `web/dist/` cleanly.

Then run the full build, generation, verification, profile validation (HL7 FHIR Validator 7.0.5 across all 5 stages: SUSHI compile → IG definition validation → positive/negative fixture corpus → strict `fromBundle` where present → direct WASM `shc_encode`/`shc_decode` bit-for-bit idempotence + direct WASM refusal of every negative fixture), determinism, test, and site build pipeline:

```bash
./tools/build-wasm.sh <name> && bun run docs:gen && bun run docs:check && bun tools/check-profiles.ts <name> --compile --tx online && bun run determinism:check --skip-rebuild && bun run typecheck && bun test && bun run build
```

---

## Definition of Done Checklist

A new codec is ready to merge when all 10 verifiable gates pass:

1. **Baseline documented:** `fhir-generic` (`id: 2`) card size and viewer QR version were measured on all 4 sample FHIR Bundles, demonstrating why a custom codec is warranted (and recorded as the honest baseline).
2. **Closed FSH profiles & 5-stage validation clean:** `codecs/<name>/profiles/` (`profiles.json` with `"directFhirInput": true`) passes all 5 stages of `bun tools/check-profiles.ts <name> --compile --tx online` with **HL7 FHIR Validator 7.0.5** (offline `-tx n/a` + live `https://tx.fhir.org`), including direct WASM bit-for-bit idempotence and direct WASM refusal of every negative fixture.
3. **`model.d.ts` & enum lint compliant:** Mirrors the closed FSH `StructureDefinition`s 1:1 inside `{ "bundle"?: ClosedFhirBundle, "shlink"?: ShlInput }`, follows [`docs/model-dts-guide.md`](model-dts-guide.md) (file-top banner, top-down sections, complete JSDoc bounds/`@code`/`@fhir-required`/`@wire-only`/`@profile-fixed` tags, complete FHIR R4 `required` ValueSets, `CodeableConcept` escapes on every open clinical slot, pure ambient declarations, zero drift from Rust source), and passes `tools/enum-lint.ts` with 0 violations.
4. **Static WASM audit & deterministic build clean:** Built via `./tools/build-wasm.sh <name>`, passes `auditWasm(wasm, { mode: "codec" }).violations === []` (zero imports, zero `table.*`/SIMD/threads/reference-types, single unshared 32-bit linear memory; memory ceilings enforced via host policy), and passes `bun run determinism:check`.
5. **ABI, `profileHints`, envelope, `codec-derived` & idempotence verified:** `shc_info()` returns valid `abi: "0.2"` metadata with non-empty `profileHints` including your `closedBundleProfile`, `shc_encode` and `shc_decode` both speak `{ "bundle"?, "shlink"? }` (rejecting bare top-level `Bundle`), every sample round-trips bit-for-bit idempotently (`shc_encode(shc_decode(wire)) === wire`), live WASM `shlink` smoke encoding/decoding succeeds, every decoded Bundle uses strict `resource:N` `fullUrl`s and internal references, and any `codec-derived` summaries are mathematically verified on input (tampered summaries rejected with `MALFORMED`).
6. **Built-in `Coding.display` hydration complete:** Every built-in code hydrates an official `Coding.display` at zero extra QR bytes, and all `examples/*.json` and live WASM decode outputs have **0 clinical `Coding`s lacking a non-empty `display`** (enforced by `bun run docs:check`).
7. **Zero-trap fuzzing passes:** Truncation, bit-flip, random-byte, and malformed-JSON fuzz suites in `codecs/<name>/<name>.test.ts` produce `0` WASM traps.
8. **Docs & vectors checked:** `README.md`, `FORMAT.md`, `MAPPING.md`, and positive + negative `vectors/*.json` are committed and pass `bun run docs:gen && bun run docs:check` with **0 retired terms** (`checkSpecRetiredTerms`).
9. **FHIR-native visualization decoupled:** Card component (`web/components/cards/`) and pure view-model (`web/core/viewer/view-models/`) score and render standard FHIR Bundles via `canRender(bundle)` with zero codec-ID coupling, verified on both custom-codec and `fhir-generic` Bundles and cleanly inspectable in the Universal FHIR Inspector.
10. **Full suite, typecheck & site green:** `bun run typecheck && bun test && bun run build` succeeds cleanly with the new codec published at `/codecs/<name>/`, `/codecs/<name>/profiles/`, `/profiles/`, `/StructureDefinition/*.json`, `/codecs/sha256/<hex>.wasm`, Viewer, Compose, and `llms.txt`.
