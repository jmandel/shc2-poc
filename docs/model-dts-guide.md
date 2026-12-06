# TypeScript `model.d.ts` Documentation Style Guide

Standing: Guidance

Every codec in this repository publishes a normative `codecs/<name>/model.d.ts` file (served directly at `https://lab.smarthealth.cards/codecs/<name>/model.d.ts` and `model.d.ts.txt`). Because sending apps, clinical reviewers, IDE tooltips, and LLMs all read `model.d.ts` directly—often before opening `FORMAT.md` or `MAPPING.md`—each file MUST be self-contained, idiomatic, and strictly faithful to the codec's encoder and FHIR mapping.

[`codecs/cycle-log/model.d.ts`](../codecs/cycle-log/model.d.ts) is the reference exemplar for depth, clarity, and JSDoc precision. This guide distills its conventions into a concise standard for all codecs.

---

## 1. Required File-Top Banner

Every `model.d.ts` MUST begin with a single top-level JSDoc block (`/** ... */`) before the first `export`. Include:

1. **Identity & clinical scope:** Codec name and one-sentence summary of what the card carries.
2. **Normative metadata block:**
   - **Addressing:** `registered` (with numeric id) or `hash-addressed` (`0x00 || sha256(wasm)`).
   - **FHIR target:** FHIR version (e.g., `FHIR R4 (4.0.1)` or `version-agnostic R4 / R4B / R5 / R6`), `Bundle.type` (`collection`, `document`, or `any`), and target IG / profile URI(s) if applicable.
   - **Canonicality & exports:** `canonical: true` (one wire encoding per dataset; decoder rejects non-canonical bytes) or `canonical: false`, plus `hasEncode: false` if decode-only or `preserveOriginalIds: true` if applicable.
   - **Wire & provenance summary:** Compression/quantization highlights (e.g., fixed-point decimals, embedded terminology pack, `shc2-codec-kit::strpool`) and whether the decoder synthesizes derived FHIR resources tagged `codec-derived`.
   - **Entry point & output shapes:** Name of the root input type (which MUST declare optional `shlink?: ShlInput`), plus decoded output shapes: bare `Bundle` (clinical only), `{ bundle, shlink }` (clinical + embedded link), and `{ shlink }` (when link-only cards are supported).
   - **Links:** Published URL (`https://lab.smarthealth.cards/codecs/<name>/model.d.ts`) and references to `FORMAT.md` and `MAPPING.md`.
3. **`Conventions` list:** Concise bullets stating the codec's cross-cutting rules:
   - Date/time formats and valid calendar spans.
   - **Not recorded** (omitted optional field) vs **explicit negative** vs **decode-time defaults**.
   - Coded concept / escape rules (what is hydrated from embedded tables vs carried inline via `BuiltInKeyword | CodeableConcept`).
   - Numeric precision / quantization grammar (integers vs fixed-step decimals; no scientific notation or `-0`).
   - Array ordering, uniqueness, and deduplication behavior.
   - Closed-object policy (unknown keys rejected, except open pass-through codecs like `fhir-generic`).
   - **JSDoc tag legend:** Clarify whether string length limits are **UTF-8 bytes** (most Rust codecs) or **Unicode code points** (`cycle-log`), and define `@minimum`, `@maximum`, `@minItems`, `@maxItems`, `@maxLength`, `@code`, `@fhir-required`, `@profile-fixed`, `@wire-only`, `@derived-only`, and `@example`.
4. **Minimal runnable JSON example:** A small, valid `@example` snippet illustrating a realistic input object for the top-level type.

### Banner Skeleton

```ts
/**
 * <codec-name> model: <one-sentence clinical scope>.
 *
 * Normative TypeScript definition of the JSON input encoded by `<codec-name>.wasm`
 * (or the reference encoder for decode-only codecs).
 * Published at https://lab.smarthealth.cards/codecs/<codec-name>/model.d.ts
 *
 * Codec metadata
 * - Addressing: hash-addressed (or: registered, id 1)
 * - FHIR target: FHIR R4 (4.0.1), Bundle.type = "<collection|document|any>" (<IG / profile URL>)
 * - Canonicality: canonical (one encoding per dataset; non-canonical wire payloads rejected)
 * - Wire & precision: <e.g., exact integer samples / fixed-step decimals / strpool / termpack>
 * - Derived artifacts: <none, or list codec-derived resources>
 * - Entry type: `<RootType>` (and decoded output shape if `shlink` is supported)
 * - Specifications: `FORMAT.md` (wire layout) and `MAPPING.md` (FHIR mapping)
 *
 * Conventions
 * - Dates: <format and inclusive date span>.
 * - Absence vs explicit values: Omitted optional fields mean "not recorded" (never "no").
 *   <Note any decode-time defaults or explicit negative values.>
 * - Ordering & uniqueness: <e.g., arrays sorted canonically on encode / strict chronological input>.
 * - Unknown properties: Objects accept only the fields listed here; extra keys are rejected.
 * - Tags: `@minimum` / `@maximum` bound numbers inclusively; `@minItems` / `@maxItems` bound
 *   arrays; `@maxLength` bounds strings (state UTF-8 bytes vs Unicode code points explicitly);
 *   `@code` gives the canonical terminology binding (`<system>|<code>` or `<code>` when the
 *   parent type declares the system).
 *
 * @example
 * ```json
 * {
 *   "...": "minimal valid instance of <RootType>"
 * }
 * ```
 */
```

---

## 2. Canonical Section Ordering

Organize every `model.d.ts` top-down using uniform `/* ── Section Name ── */` dividers so a reader sees the entry point immediately and drills down into details:

```ts
/* ── Top-level record ── */
/* ── Patient & header metadata ── */
/* ── Clinical payload structures ── */
/* ── Coded concepts, enumerations & escapes ── */
/* ── Embedded SMART Health Link ── */
/* ── Shared scalar, date & code aliases ── */
/* ── Helper, derived & host types (not part of codec input) ── */
```

- **Always put the top-level input type first.** Never bury the entry interface at the bottom of the file behind helper types.
- **Always include `/* ── Embedded SMART Health Link ── */` and `shlink?: ShlInput`.** Every SHC2 codec (15/15) MUST declare an optional top-level `shlink?: ShlInput` (or equivalent `ShLink` interface) on its root input type, enforced by [`tools/enum-lint.ts`](../tools/enum-lint.ts) and the live WASM `shlink` smoke check in `bun run docs:check`.
- **Fence off non-input types clearly.** If a file also exports derived summary structs (e.g., `CgmSummaryMetrics`, `PeriodontalSummary`), clinical knowledge metadata (e.g., `CpicDrugAlert`, `GeneSpec`), or encoder/ABI option types (e.g., `EncodeOptions`, `CodecInfo`), group them at the end under `/* ── Helper, derived & host types (not part of codec input) ── */` and annotate any derived-only enums with `@derived-only` (stating explicitly in JSDoc that they are NOT accepted as codec input).

---

## 3. JSDoc Standards

Every exported `interface`, `type`, property, and literal union member MUST have a JSDoc comment (`/** ... */`).

### What Every Property Comment Should Answer

| Aspect | Rule | Example |
|---|---|---|
| **Clinical meaning** | State what the field represents in plain clinical terms; never just repeat the identifier. | `Basal body temperature readings (waking readings; distinct from general body temperature).` |
| **Units & quantization** | State exact UCUM/physical unit, allowed step size, and integer vs decimal requirement. | `Sphere power in diopters, exact 0.25 D steps (-25.00..+25.00).` |
| **Bounds** | Include exact inclusive bounds via `@minimum`, `@maximum`, `@minItems`, `@maxItems`, and UTF-8 byte or code-point caps. | `/** Maximum 128 UTF-8 bytes. @maxLength 128 */` |
| **FHIR mapping** | Name the target FHIR resource and element path (plus profile/extension URI if non-obvious). | `Maps to Observation.valueSampledData.data (unit "mV").` |
| **Terminology URI** | Cite canonical CodeSystem URI (`http://snomed.info/sct`, `http://loinc.org`, `http://unitsofmeasure.org`, `urn:iso:std:iso:11073:10101`, etc.). | `/** Menstrual cramp. @code http://snomed.info/sct\|431416001 */` |
| **Optionality & defaults** | Clarify whether omission means "not recorded", emits nothing, or applies a decode-time default. | `Omitted: defaults to "active" on decode (MedicationStatement.status).` |
| **Ordering & cross-field rules** | Document uniqueness, sort order, mutual exclusivity, and parent/sibling dependencies. | `Only allowed when status is "present" or "implant".` |

### Formatting Rules for JSDoc Tags

- **Numeric bounds:** Place `@minimum` and `@maximum` on their own lines at the bottom of the JSDoc block (matching `cycle-log/model.d.ts` so schema extractors can parse them cleanly).
- **Array bounds:** Use `@minItems` / `@maxItems` for bounded arrays; also mention element-level bounds in prose when elements are strings or tuples.
- **String length units:** Never leave length units ambiguous.
  - When the validator bounds **UTF-8 bytes** (Rust `StrBuf` / `strpool` codecs), state `1..=N UTF-8 bytes` in prose (and explain in the banner whether `@maxLength` denotes UTF-8 bytes or Unicode code points).
  - Note disallowed characters when enforced (e.g., `No ASCII control characters (< 0x20 or 0x7F)` or `No embedded NUL bytes`).
- **Terminology `@code` tags on union members:** Document each member of a closed string union with its clinical meaning and `@code` tag:
  ```ts
  /** Standard 12-lead and Holter ECG lead names (ISO/IEEE 11073-10101 `urn:iso:std:iso:11073:10101`). */
  export type LeadName =
    /** Limb lead I (`MDC_ECG_ELEC_POTL_I`). @code urn:iso:std:iso:11073:10101|131329 */
    | "I"
    /** Limb lead II (`MDC_ECG_ELEC_POTL_II`). @code urn:iso:std:iso:11073:10101|131330 */
    | "II";
  ```
- **Inline `@example` tags:** Include 1–3 concise, valid `@example` lines on custom string formats (dates, timestamps, UTC offsets, UCUM units, NPIs, base64url keys, system URIs).

### Normative Enum Annotations, `BuiltInKeyword | CodeableConcept` & `shlink` (CI Lint Gate)

[`tools/enum-lint.ts`](../tools/enum-lint.ts) (run automatically by `bun run docs:check`) statically parses every `codecs/<name>/model.d.ts` and enforces three mandatory rules:

1. **Universal `shlink?: ShlInput` declaration:** Every codec's root input interface (or root union/intersection type) MUST declare `shlink?: ShlInput` (or `shlink: ShlInput` on a link-only branch), supporting clinical-only → bare `Bundle`, clinical + `shlink` → `{ bundle, shlink }`, and `{ shlink }` only → `{ shlink }` when supported.
2. **Complete FHIR R4 `required` ValueSets (`@fhir-required` / `@profile-fixed`):**
   - Never truncate a FHIR R4 `required` ValueSet (`Patient.gender`, `Condition.clinicalStatus`, `Condition.verificationStatus`, `AllergyIntolerance.*`, `MedicationStatement.status`, `Immunization.status`, `Procedure.status`, `DeviceUseStatement.status`, `Consent.status`, `Flag.status`, `Coverage.status`, `InsurancePlan...applicability`, `VisionPrescription.*`, `FamilyMemberHistory.status`, etc.).
   - Annotate complete required ValueSet enums with `@fhir-required` and canonical `@code <CodeSystemURI>|<code>` tags on every member so `tools/enum-lint.ts` verifies 100% code coverage automatically.
   - Only an official IG profile constraint may narrow a FHIR `required` ValueSet—annotate it `@profile-fixed` and document the profile URI and rationale in `MAPPING.md`.
3. **Escape hatches on every non-required clinical enum (`BuiltInKeyword | CodeableConcept`):**
   - Every clinical enum backed by a FHIR `CodeableConcept` (`extensible` / `preferred` / `example` / open) MUST carry a lossless `CodeableConcept` escape hatch (`{ coding?: Coding[]; text?: string }`, zero synthetic URIs, offline `display`/`text` preserved verbatim) rather than bare `"other"`.
   - Never conflate a FHIR `required` status enum with a `CodeableConcept` reason (keep `status` and `statusReason` distinct).
   - Express the escape hatch either on every referencing property (`field?: MyKeyword | CodeableConcept`) or directly in the union (`export type MyConcept = "a" | "b" | CodeableConcept`). On the wire, reserve the highest code point (`2^k - 1`) as the `strpool` escape sentinel (**0 extra bits** whenever spare slots exist).
   - Annotate pure wire-mode or unit-selector enums (e.g., `CgmTimePrecision`, `GlucoseUnit`, `LengthUnit`) with `@wire-only`, and decode-time derived enums with `@derived-only`, so the linter cleanly distinguishes them from clinical enums.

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

/** Built-in fast-path keywords; referencing properties MUST accept `TherapyStopReason | CodeableConcept`. */
export type TherapyStopReason =
  /** Adverse reaction / toxicity. @code http://snomed.info/sct|281647001 */
  | "toxicity"
  /** Disease progression. @code http://snomed.info/sct|271299001 */
  | "progression";

/**
 * Pure wire timestamp precision selector (not a clinical ValueSet).
 * @wire-only
 */
export type CgmTimePrecision = "minute" | "second";

/**
 * Narrowed by official IG profile constraint (see MAPPING.md §Status).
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
   A `.d.ts` file MUST contain only type declarations (`export interface`, `export type`, or `export declare const` when a companion `.ts` module exports that runtime value). Never write `export const FOO = [...] as const;` with a value initializer in a `.d.ts` file—that fails `tsc` ambient declaration checks. Prefer pure literal union types (`export type PgxGene = "CYP2C19" | ...`) and keep runtime constant arrays in `model.ts`.
2. **Use semantic type aliases without changing JSON types:**
   Aliasing `string` or `number` into documented domain types (`IsoDate`, `IsoDateTime`, `FhirDate`, `FhirInstant`, `UcumUnit`, `Base64UrlKey`, `UnixEpochSeconds`, `NpiNumber`) makes signatures self-documenting in hover tooltips while remaining 100% structurally identical to `string` or `number` for all existing callers and JSON payloads.
3. **Prefer narrow literal unions and fixed tuples:**
   Use `"up" | "down" | "in" | "out"`, `0 | 1 | 2 | 3`, or `[number, number, number, number, number, number]` whenever the wire format restricts values or arity.
4. **Extract named interfaces for nested objects:**
   Prefer `patient: DentalPatient` over an inline anonymous object `{ family?: string; given?: string[]; birthDate?: string }` so each sub-field gets clear, scannable JSDoc and reusable types—structurally identical to the inline form.
5. **Avoid `any`:**
   Use `unknown` for open pass-through maps (e.g., `[key: string]: unknown` in `FhirBundle`) and exact unions everywhere else.
6. **Preserve existing exported symbol names and compatibility:**
   When improving an existing `model.d.ts`, keep every currently exported type name, property name, optionality (`?`), and compatible structural shape intact so all imports (`codec-host.ts`, `model.ts`, `samples.ts`, `*.test.ts`, `site/`) compile without breakage.
7. **Keep derived JSON Schemas in sync:**
   Every codec's `model.d.ts` is the normative source of truth for its derived JSON Schema 2020-12 (`codecs/<name>/model.schema.json`). The shared zero-dependency generator ([`tools/gen-schema.ts`](../tools/gen-schema.ts)) derives `model.schema.json` directly from `model.d.ts` for all 14 non-`cycle-log` codecs and verifies `codecs/cycle-log/model.schema.json` against [`codecs/cycle-log/make-schema.ts`](../codecs/cycle-log/make-schema.ts). After any `model.d.ts` edit, run:
   - `bun run schemas:gen` — regenerates all 14 derived `model.schema.json` files (also run automatically by `bun run docs:gen`) and checks `cycle-log`.
   - `bun run schemas:check` — CI drift gate verifying all 15/15 `model.schema.json` files match disk byte-for-byte (also enforced as Gate 9 of `bun run docs:check`).
   - `bun test tools/gen-schema.test.ts` — validates every real example JSON file across all 15 codecs against its derived schema with zero errors.
   Preserve expected JSDoc tag syntax (`@minimum`, `@maximum`, `@minLength`, `@maxLength`, `@minItems`, `@maxItems`, `@pattern`, `@format`, `@example`, `@code`) and ensure the file-top banner names the root `Entry type: \`<RootType>\``.

---

## 5. Strict Accuracy & Terminology Rules

1. **Zero invented fields, zero type drift:**
   Every field name, `?` optionality marker, literal union member, numeric range, quantization step, UTF-8 byte cap, default value, and cross-field rule MUST match the codec's actual encoder/validator (`rust/core/src/{model,wire,codec,bundle}.rs` or `*.ts`), `FORMAT.md`, `MAPPING.md`, and `codec.json` verbatim. If `model.d.ts` and the encoder disagree, check the Rust/TS source and tests before documenting—never guess.
2. **Use descriptive protocol terminology everywhere (zero retired terms):**
   Use the canonical descriptive names defined in [`spec/overview.md`](../spec/overview.md) and [`docs/decisions.md`](./decisions.md) (`unsigned card`, `hash-listed card`, `signed card`, `linked record`, `bound linked record`, `card contents`, `embedded link`, `registered codec`, `hash-addressed codec`, `recorded span`, `entry array`, and explicit codec names like `fhir-generic` or `cycle-log`). Every `model.d.ts` MUST produce **0 hits** under `checkSpecRetiredTerms()` in [`site/shared/terms.ts`](../site/shared/terms.ts).
3. **Document derived-artifact provenance honestly:**
   When a codec computes summary metrics, phenotypes, or clinical alerts on decode (e.g., `cgm-agp`, `pgx-cpic`, `dental-chart`), state clearly in the banner and on derived helper types that those resources are deterministically synthesized on decode—and note whether they carry `https://lab.smarthealth.cards/CodeSystem/codec-provenance#codec-derived`.

---

## 6. Before / After Exemplar (`ecg-strip` excerpt)

### Before (bare, undocumented)

```ts
export type LeadName = "I" | "II" | "III" | "aVR" | "aVL" | "aVF"
  | "V1" | "V2" | "V3" | "V4" | "V5" | "V6" | "MLII" | "MLIII";

export interface EcgLead {
  /** Standard lead name: "I"|"II"|...|"MLIII". */
  lead: LeadName;
  /** Exact signed integer ADC samples (-32768..32767); 100% lossless round trip into Observation.valueSampledData.data. */
  samples: number[];
}

export interface EcgStrip {
  patient?: EcgPatient;
  source?: EcgSource;
  /** FHIR dateTime / instant (e.g. "2026-05-01T14:30:00Z"). */
  recordedAt: string;
  /** Integer sampling frequency in Hz (50..1000, e.g. 250, 360, 500). */
  sampleRateHz: number;
  /** Exact integer microvolts per ADC step (1..1000, e.g. 5 for 200 adu/mV -> FHIR factor 0.005 mV). */
  microvoltsPerUnit: number;
  interpretation?: EcgInterpretation;
  note?: string;
  leads: EcgLead[];
}
```

### After (gold-standard documented TypeScript)

```ts
/* ── Top-level record ── */

/**
 * Root input model for an `ecg-strip` card: 1–12 simultaneous lossless ECG leads
 * encoded with per-lead adaptive integer prediction and 6-context range coding.
 *
 * Maps to a FHIR R4 `Bundle` (`type: "collection"`) containing a `Patient` (`resource:0`),
 * optional `Device` (`resource:1`), and one `Observation` per lead using `valueSampledData`.
 */
export interface EcgStrip {
  /**
   * Optional patient identity (`Patient` at `resource:0`).
   * Omitted: emits a bare `{"resourceType":"Patient","id":"0"}`.
   * If provided, at least one of `family`, `given`, or `birthDate` MUST be present.
   */
  patient?: EcgPatient;
  /**
   * Optional recording device or app (`Device` at `resource:1`, referenced by each
   * lead `Observation.device`). Omitted: no `Device` resource is emitted.
   */
  source?: EcgSource;
  /**
   * Recording start timestamp (`Observation.effectiveDateTime` on every lead).
   * Exact UTC instants `YYYY-MM-DDThh:mm:ssZ` in `1970..=2105` pack into a 4-byte
   * Unix epoch; any other valid FHIR `dateTime` (`1..=40` ASCII bytes) is stored in
   * the string pool.
   */
  recordedAt: EcgDateTime;
  /**
   * Integer sampling frequency in Hz. Maps to `Observation.valueSampledData.period`
   * in milliseconds as `round(1_000_000 / sampleRateHz) / 1000` (e.g., `250` -> `4`,
   * `360` -> `2.778`, `500` -> `2`).
   * @minimum 50
   * @maximum 1000
   * @example 250
   * @example 500
   */
  sampleRateHz: number;
  /**
   * Exact integer microvolts per ADC unit (µV/LSB). Maps to
   * `Observation.valueSampledData.factor` in mV as `microvoltsPerUnit / 1000`
   * (e.g., `5` -> `0.005` mV for 200 adu/mV) with `origin = 0 mV`.
   * @minimum 1
   * @maximum 1000
   * @example 5
   */
  microvoltsPerUnit: number;
  /**
   * Optional clinical rhythm interpretation (`Observation.interpretation[0]`).
   * Omitted: not recorded. If provided, at least one of `code` or `text` MUST be set.
   */
  interpretation?: EcgInterpretation;
  /**
   * Optional attribution or provenance note (`Observation.note[0].text`), `1..=240` UTF-8 bytes.
   * Omitted: not recorded.
   * @maxLength 240
   * @example "PhysioNet MIT-BIH 100 @ 00:10"
   */
  note?: string;
  /**
   * Simultaneous ECG leads (`1..=12` entries, emitted in input order).
   * Cross-field rules:
   * - Lead names MUST be unique within the strip.
   * - Every lead MUST have the exact same sample count (`1..=12000`).
   * - Total samples across all leads (`leads.length * samples.length`) MUST be `<= 24000`.
   * @minItems 1
   * @maxItems 12
   */
  leads: EcgLead[];
}

/* ── Clinical payload structures ── */

/** One ECG lead waveform (`Observation` with `category = procedure` and `valueSampledData`). */
export interface EcgLead {
  /** Standard lead name; maps to `Observation.code` (ISO/IEEE 11073-10101 MDC) and `code.text`. */
  lead: LeadName;
  /**
   * Exact signed 16-bit integer ADC samples (`-32768..=32767`).
   * Round-trips 100% losslessly into space-separated `Observation.valueSampledData.data`.
   * @minItems 1
   * @maxItems 12000
   * @minimum -32768
   * @maximum 32767
   */
  samples: number[];
}

/* ── Coded concepts, enumerations & escapes ── */

/**
 * Supported ECG lead names mapped to ISO/IEEE 11073-10101 MDC (`urn:iso:std:iso:11073:10101`)
 * on decode. Standard limb/precordial leads `I`..`V6` plus modified limb Holter leads `MLII`/`MLIII`.
 */
export type LeadName =
  /** Limb lead I (`MDC_ECG_ELEC_POTL_I`). @code urn:iso:std:iso:11073:10101|131329 */
  | "I"
  /** Limb lead II (`MDC_ECG_ELEC_POTL_II`). @code urn:iso:std:iso:11073:10101|131330 */
  | "II"
  // ... remaining leads III, aVR, aVL, aVF, V1..V6, MLII, MLIII ...
  /** Modified limb lead III (`MDC_ECG_ELEC_POTL_III`). @code urn:iso:std:iso:11073:10101|131389 */
  | "MLIII";

/* ── Shared scalar, date & code aliases ── */

/**
 * FHIR `dateTime` or UTC instant (`1..=40` ASCII bytes).
 * UTC instants `YYYY-MM-DDThh:mm:ssZ` in `1970..=2105` pack into 4 bytes on the wire.
 * @maxLength 40
 * @example "2026-05-01T14:30:00Z"
 */
export type EcgDateTime = string;
```

---

## 7. Author & Reviewer Checklist

Before committing any `codecs/<name>/model.d.ts`:

- [ ] File-top banner includes scope, addressing mode, FHIR version/IG, canonicality, wire/provenance summary, entry type, links to `FORMAT.md` & `MAPPING.md`, conventions, and a minimal runnable JSON `@example`.
- [ ] Sections follow `/* ── ... ── */` top-down ordering with the root input type first and non-input helper types fenced at the bottom.
- [ ] Every exported `interface`, `type`, property, and union member has accurate JSDoc covering clinical meaning, units/quantization, exact bounds, FHIR mapping, CodeSystem URI/`@code`, optionality/default semantics, and cross-field rules.
- [ ] Root input type declares optional `shlink?: ShlInput` (with `/* ── Embedded SMART Health Link ── */` section documented).
- [ ] Every FHIR R4 `required` ValueSet enum is 100% complete (annotated `@fhir-required` + `@code` URIs, or `@profile-fixed` with rationale in `MAPPING.md`).
- [ ] Every open / `CodeableConcept` clinical enum carries a lossless `BuiltInKeyword | CodeableConcept` escape hatch (no bare `"other"` without escape), and pure wire/unit selectors are annotated `@wire-only`.
- [ ] Pure `.d.ts` syntax only (no runtime value initializers, no `any`).
- [ ] Every bound, default, field name, and optionality marker was cross-checked verbatim against the codec's Rust/TS source, `FORMAT.md`, `MAPPING.md`, and `codec.json`.
- [ ] Zero retired terms (`checkSpecRetiredTerms` returns 0 hits).
- [ ] Derived JSON Schema is fresh and validates all real examples (`bun run schemas:gen && bun run schemas:check && bun test tools/gen-schema.test.ts`).
- [ ] Enum lint gate, codec tests, and documentation checks pass (`bun tools/enum-lint.ts`, `bun test`, and `bun run docs:check`).
