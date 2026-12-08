# TypeScript `model.d.ts` Documentation Style Guide

Standing: Guidance

Every codec in this repository publishes a normative `codecs/<name>/model.d.ts` file (served directly at `https://lab.smarthealth.cards/codecs/<name>/model.d.ts` and `model.d.ts.txt`). All **15 WebAssembly codecs** (`fhir-generic` plus all 14 specialty domain codecs, alongside UTF-8 JSON payloads in built-in `raw`) speak one exact JSON card-contents contract on both `shc_encode` and `shc_decode`:

```json
{ "bundle"?: ClosedFhirBundle, "shlink"?: EmbeddedLink }
```

Every domain codec's `model.d.ts` mirrors its closed FSH/SUSHI `StructureDefinition`s under `codecs/<name>/profiles/` **1:1**—sending apps pass pure closed FHIR R4 `Bundle`s inside `{ "bundle": ... }`, and decoding produces the identical closed FHIR R4 `Bundle` (`shc_encode(shc_decode(wire)) === wire` bit-for-bit idempotent, at zero extra QR wire bytes). Because sending apps, clinical reviewers, IDE tooltips, JSON Schema generators, and LLMs all read `model.d.ts` directly, each file MUST be self-contained, idiomatic, and strictly faithful to the codec's closed FSH profiles, `crates/shc2-codec-kit/src/fhir_bundle.rs`, and Rust encoder/decoder.

[`codecs/bp-smbp/model.d.ts`](../codecs/bp-smbp/model.d.ts), [`codecs/ecg-strip/model.d.ts`](../codecs/ecg-strip/model.d.ts), and [`codecs/cycle-log/model.d.ts`](../codecs/cycle-log/model.d.ts) are reference exemplars for depth, closed-profile parity, and JSDoc precision. This guide distills their conventions into a concise standard for all codecs.

---

## 1. Required File-Top Banner

Every `model.d.ts` MUST begin with a single top-level JSDoc block (`/** ... */`) before the first `export`. Include:

1. **Identity & clinical scope:** Codec name and one-sentence summary of what the card carries.
2. **Normative metadata block:**
   - **Addressing:** `registered` (with numeric id) or `hash-addressed` (`0x00 || sha256(wasm)`).
   - **FHIR target:** FHIR version (e.g., `FHIR R4 (4.0.1)` or `version-agnostic R4 / R4B / R5 / R6`), `Bundle.type` (`collection`, `document`, or `any`), closed Bundle profile URI (`https://lab.smarthealth.cards/StructureDefinition/shc2-<name>-bundle`), and pinned upstream HL7 IG package (`hl7.fhir.uv.ips#2.0.1`, `hl7.fhir.uv.cardx-htn-mng#1.0.0`, `hl7.fhir.uv.cgm#1.0.0`, `hl7.fhir.us.mcode#4.0.0`, `hl7.fhir.us.insurance-card#1.1.0`, `hl7.fhir.us.core#7.0.0`, `hl7.fhir.us.pacio-adi#1.0.0`, `hl7.fhir.uv.genomics-reporting#3.0.0`) or base FHIR R4 (`4.0.1`).
   - **Card-contents contract & canonicality:** State that `shc_encode` and `shc_decode` speak ONLY `{ "bundle"?: ClosedFhirBundle, "shlink"?: ShlInput }` (at least one present; bare top-level `Bundle` rejected), whether `canonical: true` (bit-for-bit idempotent `shc_encode(shc_decode(wire)) === wire`), and `preserveOriginalIds: true` if applicable (`fhir-generic` only).
   - **Wire & precision summary:** Compression/quantization highlights (e.g., exact natural UCUM decimals parsed in integer arithmetic, embedded terminology pack, `shc2-codec-kit::strpool`, O(1)-per-entry streaming bounds).
   - **Derived artifacts:** State whether the decoder synthesizes `codec-derived` summary resources tagged `https://lab.smarthealth.cards/CodeSystem/codec-provenance#codec-derived` (optional on `shc_encode` input, mathematically verified inside WASM whenever supplied, tampered summaries rejected with `MALFORMED`).
   - **Entry type:** Name of the root card-contents type (`{ "bundle"?: ClosedFhirBundle, "shlink"?: ShlInput }`).
   - **Links:** Published URL (`https://lab.smarthealth.cards/codecs/<name>/model.d.ts`) and references to `FORMAT.md`, `MAPPING.md`, and `profiles/`.
3. **`Conventions` list:** Concise bullets stating the codec's cross-cutting rules:
   - Closed-profile enforcement (`contained`, `implicitRules`, `language`, `text` narratives unless explicitly generated, unexpected `extension`, `modifierExtension`, primitive `_*` extensions, unknown keys, duplicate JSON keys, and dangling references rejected).
   - Addressing rules (`fullUrl` uniqueness, external `urn:uuid:` / `Type/id` input references accepted, sequential `resource:N` emitted on decode).
   - Date/time formats and valid calendar spans.
   - **Not recorded** (omitted optional field) vs **explicit negative** vs **decode-time defaults**.
   - Coded concept / escape rules (what is hydrated from built-in tables vs carried inline via closed FHIR `CodeableConcept`).
   - Numeric precision / quantization grammar (exact natural JSON decimals matching UCUM units; no scientific notation or `-0`; zero floating-point arithmetic).
   - Array ordering, uniqueness, and deduplication behavior.
   - **JSDoc tag legend:** Clarify whether string length limits are **UTF-8 bytes** (most Rust codecs) or **Unicode code points** (`cycle-log`), and define `@minimum`, `@maximum`, `@minItems`, `@maxItems`, `@maxLength`, `@code`, `@fhir-required`, `@profile-fixed`, `@wire-only`, `@derived-only`, and `@example`.
4. **Minimal runnable JSON example:** A small, valid `@example` snippet illustrating a realistic `{ "bundle": { "resourceType": "Bundle", ... } }` instance of the top-level type.

### Banner Skeleton

```ts
/**
 * <codec-name> model: closed FHIR R4 card-contents contract for <one-sentence clinical scope>.
 *
 * Normative TypeScript definition of the JSON card contents encoded by `shc_encode` and emitted
 * by `shc_decode` in `<codec-name>.wasm`.
 * Published at https://lab.smarthealth.cards/codecs/<codec-name>/model.d.ts
 *
 * Codec metadata
 * - Addressing: hash-addressed (`0x00 || sha256(wasm)`) (or: registered, id 1 / id 2)
 * - FHIR target: FHIR R4 (4.0.1), `Bundle.type = "<collection|document|any>"`
 *   (`https://lab.smarthealth.cards/StructureDefinition/shc2-<codec-name>-bundle`, derived from <IG or base R4>)
 * - Card-contents contract: `shc_encode` and `shc_decode` speak ONLY `{ "bundle"?: <BundleType>,
 *   "shlink"?: ShlInput }` (bare top-level `Bundle` rejected), with bit-for-bit idempotence
 *   `shc_encode(shc_decode(wire)) === wire`
 * - Canonicality: canonical (`canonical: true`; one wire encoding per dataset; non-canonical wire rejected)
 * - Wire & precision: <e.g., exact integer samples / natural UCUM decimals / strpool / termpack>
 * - Derived artifacts: <none, or list optional verified `codec-derived` resources>
 * - Entry type: `<RootCardContentsType>`
 * - Specifications: `FORMAT.md` (wire layout), `MAPPING.md` (FHIR mapping), and `profiles/` (FSH profiles)
 *
 * Conventions
 * - Closed FHIR profiles: Every resource and datatype accepts only the fields declared in
 *   `codecs/<codec-name>/profiles/input/fsh/*.fsh`. Contained resources, `implicitRules`, `language`,
 *   unexpected extensions, `modifierExtension`, primitive `_*` extensions, unknown keys, duplicate keys,
 *   and dangling references are rejected (`MALFORMED`).
 * - Dates: <format and inclusive date span>.
 * - Absence vs explicit values: Omitted optional fields mean "not recorded" (never "no").
 *   <Note any decode-time defaults or explicit negative values.>
 * - Numeric grammar: Exact JSON integers/decimals matching emitted UCUM units (no scientific notation or `-0`).
 * - Tags: `@minimum` / `@maximum` bound numbers inclusively; `@minItems` / `@maxItems` bound
 *   arrays; `@maxLength` bounds strings in **UTF-8 bytes** (or Unicode code points where noted);
 *   `@code` gives the canonical terminology binding (`<system>|<code>`).
 *
 * @example
 * ```json
 * {
 *   "bundle": {
 *     "resourceType": "Bundle",
 *     "meta": { "profile": ["https://lab.smarthealth.cards/StructureDefinition/shc2-<codec-name>-bundle"] },
 *     "type": "collection",
 *     "entry": [ ... ]
 *   }
 * }
 * ```
 */
```

---

## 2. Canonical Section Ordering

Organize every `model.d.ts` top-down using uniform `/* ── Section Name ── */` dividers so a reader sees the card-contents entry point immediately and drills down into closed Bundle, resource, and datatype details:

```ts
/* ── Top-level card-contents envelope ── */
/* ── Closed FHIR R4 Bundle & entry envelope ── */
/* ── Closed FHIR R4 resource profiles ── */
/* ── Closed FHIR R4 datatypes & coded concepts ── */
/* ── Embedded SMART Health Link ── */
/* ── Shared scalar, date & code aliases ── */
/* ── Helper, derived & host types (not part of codec input) ── */
```

- **Always put the top-level card-contents type first.** Never bury the entry interface (`{ bundle?, shlink? }`) at the bottom of the file behind helper types.
- **Always include `/* ── Embedded SMART Health Link ── */` and `shlink?: ShlInput`.** Every SHC2 codec (15/15) MUST declare `{ "bundle"?: ..., "shlink"?: ShlInput }` on its root card-contents type (at least one present; bare top-level `Bundle` rejected), enforced by [`tools/enum-lint.ts`](../tools/enum-lint.ts) and the live WASM `shlink` smoke check in `bun run docs:check`.
- **Keep `codec-derived` resource profiles in the Bundle entry union.** Because `shc_encode` optionally accepts and mathematically verifies `codec-derived` resources inside `Bundle.entry[]`, declare those closed FHIR resource interfaces alongside the other closed entry profiles (explicitly noting in JSDoc that they are optional on input, verified inside WASM, and tagged `codec-derived`).
- **Fence off non-input helper/host types clearly.** If a file also exports non-input host metadata, clinical knowledge tables, or encoder option types (e.g., `EncodeOptions`, `CodecInfo`), group them at the end under `/* ── Helper, derived & host types (not part of codec input) ── */` and annotate any derived-only enums with `@derived-only` (stating explicitly in JSDoc that they are NOT accepted as codec input).

---

## 3. JSDoc Standards

Every exported `interface`, `type`, property, and literal union member MUST have a JSDoc comment (`/** ... */`).

### What Every Property Comment Should Answer

| Aspect | Rule | Example |
|---|---|---|
| **Clinical meaning** | State what the field represents in plain clinical terms; never just repeat the identifier. | `Closed FHIR R4 wire-encoded ECG lead Observation carrying lossless signed integer ADC samples.` |
| **Units & quantization** | State exact UCUM/physical unit, allowed step size, and integer vs decimal requirement. | `Sphere power in diopters, exact 0.25 D steps (-25.00..+25.00), UCUM "[diop]".` |
| **Bounds** | Include exact inclusive bounds via `@minimum`, `@maximum`, `@minItems`, `@maxItems`, and UTF-8 byte or code-point caps. | `/** Maximum 128 UTF-8 bytes. @maxLength 128 */` |
| **FHIR mapping** | Name the target FHIR profile and element path (plus extension URI if non-obvious). | `Maps to Shc2EcgStripLeadObservation.valueSampledData.data (unit "mV").` |
| **Terminology URI** | Cite canonical CodeSystem URI (`http://snomed.info/sct`, `http://loinc.org`, `http://unitsofmeasure.org`, `urn:iso:std:iso:11073:10101`, etc.). | `/** Limb lead I (MDC_ECG_ELEC_POTL_I). @code urn:iso:std:iso:11073:10101\|131329 */` |
| **Optionality & defaults** | Clarify whether omission means "not recorded" or applies a profile-fixed value on decode. | `Omitted: not recorded (never treated as negative).` |
| **Ordering & cross-field rules** | Document uniqueness, sort order, mutual exclusivity, and parent/sibling dependencies. | `Every Reference.reference MUST resolve to an entry in this Bundle.` |

### Formatting Rules for JSDoc Tags

- **Numeric bounds:** Place `@minimum` and `@maximum` on their own lines at the bottom of the JSDoc block so schema extractors parse them cleanly.
- **Array bounds:** Use `@minItems` / `@maxItems` for bounded arrays; also mention element-level bounds in prose when elements are strings or tuples.
- **String length units:** Never leave length units ambiguous.
  - When the validator bounds **UTF-8 bytes** (most Rust `strpool` codecs), state `1..=N UTF-8 bytes` in prose (and explain in the banner whether `@maxLength` denotes UTF-8 bytes or Unicode code points).
  - Note disallowed characters when enforced (e.g., `No ASCII control characters (< 0x20 or 0x7F)` or `No embedded NUL bytes`).
- **Terminology `@code` tags on union members:** Document each member of a closed FHIR code union with its clinical meaning and `@code` tag:
  ```ts
  /** Built-in MDC ECG lead codes (`Observation.code.coding[].code`, `urn:iso:std:iso:11073:10101`). */
  export type EcgMdcLeadCode =
    /** Limb lead I (`MDC_ECG_ELEC_POTL_I`). @code urn:iso:std:iso:11073:10101|131329 */
    | "131329"
    /** Limb lead II (`MDC_ECG_ELEC_POTL_II`). @code urn:iso:std:iso:11073:10101|131330 */
    | "131330";
  ```
- **Inline `@example` tags:** Include 1–3 concise, valid `@example` lines on custom string formats (dates, timestamps, UTC offsets, UCUM units, NPIs, base64url keys, system URIs).

### Normative Enum Annotations, `CodeableConcept` Escapes & Universal `shlink` (CI Lint Gate)

[`tools/enum-lint.ts`](../tools/enum-lint.ts) (run automatically by `bun run docs:check`) statically parses every `codecs/<name>/model.d.ts` and enforces three mandatory rules:

1. **Universal `{ bundle?, shlink? }` card-contents declaration:** Every codec's root card-contents interface (or discriminated union) MUST declare `{ "bundle"?: ..., "shlink"?: ShlInput }` (at least one present; bare top-level `Bundle` rejected across all 15/15 codecs), supporting `{ bundle }`, `{ bundle, shlink }`, and `{ shlink }` when link-only cards are supported.
2. **Complete FHIR R4 `required` ValueSets (`@fhir-required` / `@profile-fixed`):**
   - Never truncate a FHIR R4 `required` ValueSet (`Patient.gender`, `Condition.clinicalStatus`, `Condition.verificationStatus`, `AllergyIntolerance.*`, `MedicationStatement.status`, `Immunization.status`, `Procedure.status`, `DeviceUseStatement.status`, `Consent.status`, `Flag.status`, `Coverage.status`, `InsurancePlan...applicability`, `VisionPrescription.*`, `FamilyMemberHistory.status`, etc.) silently.
   - Annotate complete required ValueSet enums with `@fhir-required` and canonical `@code <CodeSystemURI>|<code>` tags on every member so `tools/enum-lint.ts` verifies 100% code coverage automatically.
   - When a closed FSH profile narrows a FHIR `required` ValueSet (for example, excluding `entered-in-error` or fixing a clinical status to active/completed), annotate it `@profile-fixed` and cross-reference `profiles/` and `MAPPING.md`.
3. **Escape hatches on every non-required clinical enum (`CodeableConcept`):**
   - Every clinical slot backed by a FHIR `CodeableConcept` (`extensible` / `preferred` / `example` / open) MUST accept arbitrary closed FHIR `CodeableConcept` values (`{ coding?: Coding[]; text?: string }`, zero synthetic URIs, offline `display`/`text` preserved verbatim) rather than bare `"other"`.
   - Never conflate a FHIR `required` status enum with a `CodeableConcept` reason (keep `status` and `statusReason` distinct).
   - On the wire, reserve the highest code point (`2^k - 1`) in an enum's `k`-bit field as the `strpool` escape sentinel (**0 extra bits** whenever spare slots exist).
   - Annotate pure wire-mode or unit-selector enums with `@wire-only`, and non-input derived enums with `@derived-only`, so the linter cleanly distinguishes them from clinical enums.

```ts
/**
 * Complete FHIR R4 required ValueSet (`MedicationStatement.status`).
 * @fhir-required
 */
export type MedicationStatus =
  /** @code http://hl7.org/fhir/CodeSystem/medication-statement-status|active */
  | "active"
  /** @code http://hl7.org/fhir/CodeSystem/medication-statement-status|completed */
  | "completed"
  /** @code http://hl7.org/fhir/CodeSystem/medication-statement-status|entered-in-error */
  | "entered-in-error"
  /** @code http://hl7.org/fhir/CodeSystem/medication-statement-status|intended */
  | "intended"
  /** @code http://hl7.org/fhir/CodeSystem/medication-statement-status|stopped */
  | "stopped"
  /** @code http://hl7.org/fhir/CodeSystem/medication-statement-status|on-hold */
  | "on-hold"
  /** @code http://hl7.org/fhir/CodeSystem/medication-statement-status|unknown */
  | "unknown"
  /** @code http://hl7.org/fhir/CodeSystem/medication-statement-status|not-taken */
  | "not-taken";

/**
 * Closed FHIR R4 `CodeableConcept` supporting both built-in fast-path codings (e.g., SNOMED CT /
 * LOINC) and arbitrary escape codings / text routed losslessly through `strpool`.
 */
export interface Shc2ClosedCodeableConcept {
  /** Coded representations (`0..1` item in closed profiles that carry one primary coding). */
  coding?: Shc2ClosedCoding[];
  /** Human-readable text (preserved verbatim for offline readability). */
  text?: string;
}

/**
 * Pure wire-index convenience helper union (not a FHIR input property; FHIR inputs use
 * `Shc2PgxCpicGeneStudiedComponent` with HGNC `CodeableConcept` coding or escape).
 * @wire-only
 */
export type PgxGene =
  /** Index 0 · `CYP2C19`. @code http://www.genenames.org|HGNC:2621 */
  | "CYP2C19"
  /** Index 1 · `CYP2D6`. @code http://www.genenames.org|HGNC:2625 */
  | "CYP2D6";

/**
 * Narrowed by closed FSH profile constraint excluding `entered-in-error` (see `profiles/` & `MAPPING.md`).
 * @profile-fixed
 */
export type ProfileFixedConsentStatus =
  /** @code http://hl7.org/fhir/consent-state-codes|active */
  | "active"
  /** @code http://hl7.org/fhir/consent-state-codes|inactive */
  | "inactive";
```

---

## 4. TypeScript Type Design Best Practices

1. **Pure ambient declarations only (no runtime initializers):**
   A `.d.ts` file MUST contain only type declarations (`export interface`, `export type`, or `export declare const` when a companion `.ts` module exports that runtime value). Never write `export const FOO = [...] as const;` with a value initializer in a `.d.ts` file—that fails `tsc` ambient declaration checks. Prefer pure literal union types (e.g., `export type ConditionClinicalStatus = "active" | "recurrence" | "relapse" | "inactive" | "remission" | "resolved"`).
2. **Use semantic type aliases without changing JSON types:**
   Aliasing `string` or `number` into documented domain types (`FhirId`, `FhirDate`, `FhirInstant`, `UcumUnit`, `Base64UrlKey`, `UnixEpochSeconds`, `NpiNumber`) makes signatures self-documenting in hover tooltips while remaining 100% structurally identical to `string` or `number` for all JSON payloads.
3. **Prefer narrow literal unions and fixed tuples:**
   Use `"up" | "down" | "in" | "out"`, `"final"`, or `"collection"` whenever the closed profile restricts values.
4. **Extract named interfaces for nested FHIR resources and datatypes:**
   Prefer `resource: Shc2DentalChartPatient` over an inline anonymous object so each FHIR resource profile and datatype gets clear, scannable JSDoc and maps 1:1 to its FSH `StructureDefinition`.
5. **Avoid `any`:**
   Use `unknown` for open pass-through maps (e.g., `[key: string]: unknown` in `fhir-generic`'s `FhirBundle`) and exact closed interfaces/unions everywhere else.
6. **Keep exported contracts synchronized across tests and tooling:**
   Keep exported type names, property names, optionality (`?`), and structural shapes aligned with `codecs/<name>/profiles/`, Rust parsers/emitters, `codec.json`, and tests.
7. **Keep derived JSON Schemas in sync:**
   Every codec's `model.d.ts` is the normative source of truth for its derived JSON Schema 2020-12 (`codecs/<name>/model.schema.json`). The shared zero-dependency generator ([`tools/gen-schema.ts`](../tools/gen-schema.ts)) derives `model.schema.json` directly from `model.d.ts` for all 14 non-`cycle-log` codecs and verifies `codecs/cycle-log/model.schema.json` against [`codecs/cycle-log/make-schema.ts`](../codecs/cycle-log/make-schema.ts). After any `model.d.ts` edit, run:
   - `bun run schemas:gen` — regenerates all 14 derived `model.schema.json` files (also run automatically by `bun run docs:gen`) and checks `cycle-log`.
   - `bun run schemas:check` — CI drift gate verifying all 15/15 `model.schema.json` files match disk byte-for-byte (also enforced as Gate 9 of `bun run docs:check`).
   - `bun test tools/gen-schema.test.ts` — validates every real example JSON file across all 15 codecs against its derived schema with zero errors.
   Preserve expected JSDoc tag syntax (`@minimum`, `@maximum`, `@minLength`, `@maxLength`, `@minItems`, `@maxItems`, `@pattern`, `@format`, `@example`, `@code`) and ensure the file-top banner names the root `Entry type: \`<RootType>\``.

---

## 5. Strict Accuracy & Terminology Rules

1. **1:1 closed-FSH parity & zero type drift:**
   Every resource interface, property name, `?` optionality marker, literal union member, numeric range, quantization step, UTF-8 byte cap, default value, and cross-field rule MUST match `codecs/<name>/profiles/input/fsh/*.fsh`, `crates/shc2-codec-kit/src/fhir_bundle.rs`, the codec's Rust parser/emitter, `FORMAT.md`, `MAPPING.md`, and `codec.json` verbatim. If `model.d.ts` and the encoder or FSH profiles disagree, check the Rust/FSH source and tests before documenting—never guess.
2. **Use descriptive protocol terminology everywhere (zero retired terms):**
   Use the canonical descriptive names defined in [`spec/overview.md`](../spec/overview.md) and [`docs/decisions.md`](./decisions.md) (`unsigned card`, `hash-listed card`, `signed card`, `linked record`, `bound linked record`, `card contents`, `embedded link`, `registered codec`, `hash-addressed codec`, `recorded span`, `entry array`, and explicit codec names like `fhir-generic` or `cycle-log`). Every `model.d.ts` MUST produce **0 hits** under `checkSpecRetiredTerms()` in [`web/site/shared/terms.ts`](../web/site/shared/terms.ts).
3. **Document optional verified `codec-derived` provenance honestly:**
   When a codec deterministically synthesizes derived clinical summaries on decode (`bp-smbp` averages/AHA category, `cgm-agp` GMI/TIR/CV/GRI, `pgx-cpic` CPIC therapeutic-implication Observations, `eye-exam` Snellen equivalents, `growth-chart` BMI, `dental-chart` `perio-summary`, `ecg-strip` Einthoven/Goldberger limb leads `III`/`aVR`/`aVL`/`aVF`), state clearly in the banner and on the derived resource interfaces that they carry `https://lab.smarthealth.cards/CodeSystem/codec-provenance#codec-derived`, are optional on `shc_encode` input, and are mathematically verified inside WASM whenever supplied (tampered summaries are rejected with `MALFORMED`).

---

## 6. Before / After Exemplar (`ecg-strip` excerpt)

### Before (unclosed, flat, undocumented draft)

```ts
export type LeadName = "I" | "II" | "III" | "aVR" | "aVL" | "aVF" | "MLII" | "MLIII";

export interface EcgStrip {
  patient?: any;
  recordedAt: string;
  sampleRateHz: number;
  microvoltsPerUnit: number;
  leads: { lead: LeadName; samples: number[] }[];
}
```

### After (closed FHIR R4 `model.d.ts`)

```ts
/* ── Top-level card-contents envelope ── */

/**
 * Clinical ECG rhythm strip card contents carrying a closed FHIR R4 `Bundle` and an optional
 * embedded SMART Health Link (`shlink`).
 */
export interface EcgStripBundleCard {
  /**
   * Closed FHIR R4 `collection` `Bundle` conforming to `Shc2EcgStripBundle`
   * (`https://lab.smarthealth.cards/StructureDefinition/shc2-ecg-strip-bundle`).
   */
  bundle: Shc2EcgStripBundle;
  /**
   * Optional embedded SMART Health Link (`shc2-codec-kit::shlink`) pointing to supplemental
   * high-resolution 12-lead ECG PDFs, full Holter recordings, or external clinical records.
   */
  shlink?: ShlInput;
}

/**
 * Link-only card contents accepted by `ecg-strip` when no clinical waveform is embedded.
 * `shc_decode` emits `{"shlink": <ShlInput>}` without a FHIR `Bundle`.
 */
export interface EcgStripShlinkOnlyCard {
  /** Embedded SMART Health Link payload (`shc2-codec-kit::shlink`). */
  shlink: ShlInput;
}

/**
 * Canonical CODEC-ABI v0.2 card-contents envelope accepted by `ecg-strip.wasm` (`shc_encode`)
 * and emitted by `ecg-strip.wasm` (`shc_decode`).
 * Bare FHIR `Bundle` objects, empty `{}`, and unknown keys are strictly rejected.
 */
export type EcgStripCardContents = EcgStripBundleCard | EcgStripShlinkOnlyCard;

/* ── Closed FHIR R4 Bundle & entry envelope ── */

/**
 * Strictly closed FHIR R4 `collection` `Bundle` (`Shc2EcgStripBundle`).
 *
 * Cross-field rules:
 * - Every `entry[i].fullUrl` MUST be unique across the Bundle; every `(resourceType, id)` pair
 *   MUST be unique.
 * - MUST contain exactly 1 `Shc2EcgStripPatient`, `0..1` `Shc2EcgStripDevice`, `1..=12` direct
 *   `Shc2EcgStripLeadObservation` entries (unique leads, identical sample count), and either `0`
 *   or all `4` optional `codec-derived` `Shc2EcgStripDerivedLeadObservation` entries (`III`,
 *   `aVR`, `aVL`, `aVF`) mathematically verified against Einthoven/Goldberger formulas.
 * - Every `Reference.reference` MUST resolve to an entry in this Bundle (`fullUrl` or `Type/id`).
 */
export interface Shc2EcgStripBundle {
  /** Always `"Bundle"`. */
  resourceType: "Bundle";
  /** Optional FHIR logical resource ID (`[A-Za-z0-9\-\.]{1,64}`). */
  id?: FhirId;
  /** Optional closed Bundle metadata (`profile` only; `tag` forbidden). */
  meta?: Shc2EcgStripMeta;
  /** Always `"collection"`. */
  type: "collection";
  /**
   * Closed Bundle entries (`2..=14` items).
   * @minItems 2
   * @maxItems 14
   */
  entry: Shc2EcgStripBundleEntry[];
}

/* ── Closed FHIR R4 resource profiles ── */

/**
 * Closed FHIR R4 wire-encoded ECG lead `Observation`
 * (`https://lab.smarthealth.cards/StructureDefinition/shc2-ecg-strip-lead-observation`).
 */
export interface Shc2EcgStripLeadObservation {
  /** Always `"Observation"`. */
  resourceType: "Observation";
  /** Optional FHIR logical resource ID (`[A-Za-z0-9\-\.]{1,64}`). */
  id?: FhirId;
  /** Optional closed metadata (`profile` only; `meta.tag` forbidden on direct leads). */
  meta?: Shc2EcgStripMeta;
  /** Always `"final"`. */
  status: "final";
  /**
   * Procedure observation category (`1..1` item fixing `observation-category#procedure`).
   * @minItems 1
   * @maxItems 1
   */
  category: Shc2EcgStripProcedureCategory[];
  /**
   * ECG lead identifier (`CodeableConcept`). Canonical ISO/IEEE 11073-10101 MDC codes for the
   * 12 standard limb/precordial leads and Holter leads (`MLII`, `MLIII`) use the 4-bit wire fast path;
   * any other closed `CodeableConcept` round-trips verbatim via the custom lead escape.
   */
  code: Shc2EcgStripCodeableConcept;
  /** Reference to the single `Patient` entry in the Bundle. */
  subject: Shc2EcgStripReference;
  /** Recording start timestamp (`YYYY`, `YYYY-MM`, `YYYY-MM-DD`, or full FHIR `dateTime`). */
  effectiveDateTime: EcgDateTime;
  /** 1-dimensional lossless signed integer ADC waveform (`origin = 0 mV`). */
  valueSampledData: Shc2EcgStripSampledData;
  /** Reference to the `Device` entry in the Bundle (required iff a `Device` entry is present). */
  device?: Shc2EcgStripReference;
}
```

---

## 7. Author & Reviewer Checklist

Before committing any `codecs/<name>/model.d.ts`:

- [ ] File-top banner includes scope, addressing mode, FHIR version/IG, closed Bundle profile URL, `{ bundle?, shlink? }` card-contents contract, canonicality, wire/precision summary, optional verified `codec-derived` summaries, entry type, links to `FORMAT.md`, `MAPPING.md`, & `profiles/`, conventions, and a minimal runnable JSON `@example`.
- [ ] Sections follow `/* ── ... ── */` top-down ordering with the root `{ bundle?, shlink? }` card-contents type first and non-input helper/host types fenced at the bottom.
- [ ] Every closed FHIR resource and datatype interface mirrors `codecs/<name>/profiles/input/fsh/*.fsh` **1:1** (with `directFhirInput: true` in `profiles/profiles.json`).
- [ ] Every exported `interface`, `type`, property, and union member has accurate JSDoc covering clinical meaning, exact natural UCUM units/quantization, inclusive bounds, FHIR mapping, CodeSystem URI/`@code`, optionality/default semantics, and cross-field rules.
- [ ] Root card-contents type declares `{ "bundle"?: ..., "shlink"?: ShlInput }` (with `/* ── Embedded SMART Health Link ── */` section documented; bare top-level `Bundle` rejected).
- [ ] Every FHIR R4 `required` ValueSet enum is 100% complete (annotated `@fhir-required` + `@code` URIs, or `@profile-fixed` with rationale in `profiles/` & `MAPPING.md`).
- [ ] Every open / `CodeableConcept` clinical slot accepts lossless closed FHIR `CodeableConcept` escapes (no bare `"other"` without escape), and pure wire/unit selectors are annotated `@wire-only`.
- [ ] Pure `.d.ts` syntax only (no runtime value initializers, no `any`).
- [ ] Every bound, default, field name, and optionality marker was cross-checked verbatim against `profiles/input/fsh/*.fsh`, `crates/shc2-codec-kit/src/fhir_bundle.rs`, the codec's Rust/TS source, `FORMAT.md`, `MAPPING.md`, and `codec.json`.
- [ ] Zero retired terms (`checkSpecRetiredTerms` returns 0 hits).
- [ ] Derived JSON Schema is fresh and validates all real examples (`bun run schemas:gen && bun run schemas:check && bun test tools/gen-schema.test.ts`).
- [ ] Enum lint gate, 5-stage HL7 FHIR Validator 7.0.5 profile check (`bun tools/check-profiles.ts <name> --compile --tx online`), codec tests, and documentation checks pass (`bun tools/enum-lint.ts`, `bun test`, and `bun run docs:check`).
