/**
 * ecg-strip model: closed FHIR R4 card-contents contract for 1–12 simultaneous lossless clinical
 * ECG rhythm strip leads (100% exact integer ADC waveforms in `Observation.valueSampledData`)
 * with optional patient demographics, recording device, rhythm interpretation, provenance note,
 * deterministic Einthoven/Goldberger 6-lead limb reconstruction, and embedded SMART Health Link.
 *
 * Normative TypeScript definition of the JSON card contents encoded by `shc_encode` and emitted
 * by `shc_decode` in `ecg-strip.wasm`.
 * Published at https://lab.smarthealth.cards/codecs/ecg-strip/model.d.ts
 *
 * Codec metadata
 * - Addressing: hash-addressed (`0x00 || sha256(wasm)`)
 * - FHIR target: FHIR R4 (4.0.1), `Bundle.type = "collection"`
 *   (`https://lab.smarthealth.cards/StructureDefinition/shc2-ecg-strip-bundle`, closed base-R4
 *   profiles with ISO/IEEE 11073-10101 MDC `urn:iso:std:iso:11073:10101` lead codes and UCUM `mV`)
 * - Full FHIR Lockdown: `shc_encode` accepts ONLY the canonical card-contents envelope
 *   `{ "bundle"?: Shc2EcgStripBundle, "shlink"?: ShlInput }` and `shc_decode` ALWAYS emits
 *   `{ "bundle": Shc2EcgStripBundle }`, `{ "bundle": Shc2EcgStripBundle, "shlink": ShlInput }`,
 *   or `{ "shlink": ShlInput }`, with bit-for-bit idempotence `shc_encode(shc_decode(wire)) === wire`.
 * - Canonicality & exports: strictly canonical (`canonical: true`; `shc_decode` re-encodes
 *   and rejects non-canonical wire bytes); both `shc_encode` and `shc_decode` exported (`hasEncode: true`)
 * - Wire & precision: 1-byte version/presence header + `shc2_codec_kit::strpool` (`Deflate8k`,
 *   max 4,096 B uncompressed pool) + structured metadata + optional pooled SMART Health Link
 *   (`shc2_codec_kit::shlink`) + per-lead waveforms compressed with best-of-4 integer predictors
 *   (1st-order delta, 2nd-order linear, damped AR(2), 3-tap Q10 delta-LMS) and a 6-context
 *   activity-adaptive 32-bit range coder (`MAX_CARD_BYTES = 4,096`).
 *   100% bit-exact lossless round trip of signed 16-bit integer ADC samples (`-32768..=32767`).
 * - Derived artifacts: optional 6-lead limb reconstruction when `Bundle.entry` contains direct
 *   leads `I` and `II` PLUS all four `codec-derived` limb-lead `Observation`s (`III`, `aVR`, `aVL`,
 *   `aVF`) tagged `https://lab.smarthealth.cards/CodeSystem/codec-provenance#codec-derived` with
 *   `derivedFrom` references to `I` and `II`. `shc_encode` mathematically verifies every sample
 *   against pure-integer Einthoven/Goldberger equations (`III = II - I`, `aVR = -(I + II)/2`,
 *   `aVL = (2*I - II)/2`, `aVF = (2*II - I)/2`, truncating toward zero) and stores only `I` and
 *   `II` on the wire; `shc_decode` deterministically reconstructs the 4 derived `Observation`s.
 * - Entry type: `EcgStripCardContents`
 * - Specifications: [`FORMAT.md`](./FORMAT.md) (wire layout), [`MAPPING.md`](./MAPPING.md)
 *   (FHIR mapping), and [`profiles/`](./profiles/) (compiled closed FHIR R4 StructureDefinitions)
 *
 * Conventions
 * - Closed-profile enforcement: Every object accepts only the closed fields defined in
 *   `codecs/ecg-strip/profiles/`. Contained resources, `implicitRules`, `language`, `text`
 *   narratives, `extension`, `modifierExtension`, primitive `_*` extensions, `entered-in-error`
 *   statuses, duplicate JSON keys, unknown keys, and dangling references are rejected (`MALFORMED`).
 * - Sampling & strip consistency: Every lead `Observation` in a Bundle MUST share the exact same
 *   `effectiveDateTime`, `valueSampledData.period` (matching `round(1_000_000 / sr) / 1000` for
 *   an exact integer `sr` in `50..=1000` Hz), `valueSampledData.factor` (`0.001..=1` mV/LSB, i.e.,
 *   `1..=1000` µV/LSB), sample count (`1..=12000`; total direct samples `<= 24000`), optional
 *   `interpretation`, optional `note`, and optional `device` reference.
 * - Text encoding: Every string MUST be non-empty valid UTF-8 with no embedded NUL (`0x00`) and
 *   no ASCII control characters (`< 0x20` or `0x7F`; `\n`, `\r`, `\t` permitted in `note` and
 *   `interpretation.text`).
 * - Tags: `@minimum` / `@maximum` bound numbers inclusively; `@minItems` / `@maxItems` bound
 *   arrays; `@maxLength` bounds strings in **UTF-8 bytes**; `@code` gives the canonical
 *   terminology binding (`<system>|<code>`).
 *
 * @example
 * ```json
 * {
 *   "bundle": {
 *     "resourceType": "Bundle",
 *     "meta": { "profile": ["https://lab.smarthealth.cards/StructureDefinition/shc2-ecg-strip-bundle"] },
 *     "type": "collection",
 *     "entry": [
 *       {
 *         "fullUrl": "resource:0",
 *         "resource": {
 *           "resourceType": "Patient",
 *           "id": "0",
 *           "meta": { "profile": ["https://lab.smarthealth.cards/StructureDefinition/shc2-ecg-strip-patient"] },
 *           "name": [{ "family": "Alvarez", "given": ["Elena"] }],
 *           "birthDate": "1974-03-19"
 *         }
 *       },
 *       {
 *         "fullUrl": "resource:1",
 *         "resource": {
 *           "resourceType": "Observation",
 *           "id": "1",
 *           "meta": { "profile": ["https://lab.smarthealth.cards/StructureDefinition/shc2-ecg-strip-lead-observation"] },
 *           "status": "final",
 *           "category": [{ "coding": [{ "system": "http://terminology.hl7.org/CodeSystem/observation-category", "code": "procedure", "display": "Procedure" }] }],
 *           "code": { "coding": [{ "system": "urn:iso:std:iso:11073:10101", "code": "131330", "display": "MDC_ECG_ELEC_POTL_II" }], "text": "ECG Lead MLII" },
 *           "subject": { "reference": "resource:0" },
 *           "effectiveDateTime": "2026-04-12T08:15:00Z",
 *           "valueSampledData": {
 *             "origin": { "value": 0, "unit": "mV", "system": "http://unitsofmeasure.org", "code": "mV" },
 *             "period": 2.778,
 *             "factor": 0.005,
 *             "dimensions": 1,
 *             "data": "-78 -79 -78 -81 -81 -80"
 *           }
 *         }
 *       }
 *     ]
 *   }
 * }
 * ```
 */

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
 * and emitted by `ecg-strip.wasm` (`shc_decode`):
 * - `{ "bundle": Shc2EcgStripBundle }` -> clinical ECG strip only
 * - `{ "bundle": Shc2EcgStripBundle, "shlink": ShlInput }` -> clinical ECG strip + embedded link
 * - `{ "shlink": ShlInput }` -> link-only card
 *
 * Bare FHIR `Bundle` objects, empty `{}`, and unknown keys are strictly rejected.
 */
export type EcgStripCardContents = EcgStripBundleCard | EcgStripShlinkOnlyCard;

/* ── Closed FHIR R4 Bundle ── */

/**
 * Strictly closed FHIR R4 `collection` `Bundle` (`Shc2EcgStripBundle`).
 *
 * Cross-field rules:
 * - Every `entry[i].fullUrl` MUST be unique across the Bundle; every `(resourceType, id)` pair
 *   MUST be unique.
 * - MUST contain exactly 1 `Shc2EcgStripPatient`, `0..1` `Shc2EcgStripDevice`, `1..=12` direct
 *   `Shc2EcgStripLeadObservation` entries (unique leads, identical sample count), and either `0`
 *   or all `4` `Shc2EcgStripDerivedLeadObservation` entries (`III`, `aVR`, `aVL`, `aVF`).
 * - When `4` derived limb leads are present, direct leads MUST be `[I, II]` in exact order and
 *   every derived sample MUST equal the exact integer Einthoven/Goldberger formula.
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
   * Closed Bundle entries (`2..=14` items: 1 Patient + 0..1 Device + 1..12 direct leads, or
   * 1 Patient + 0..1 Device + 2 direct leads I/II + 4 codec-derived limb leads).
   * @minItems 2
   * @maxItems 14
   */
  entry: Shc2EcgStripBundleEntry[];
}

/**
 * Closed FHIR R4 `Bundle.entry` wrapper (`fullUrl` and `resource` only).
 */
export interface Shc2EcgStripBundleEntry {
  /**
   * Unique entry URI (`resource:N`, `urn:uuid:...`, or absolute URI), `1..=512` UTF-8 bytes.
   * Decoded output always uses sequential `"resource:N"`.
   * @maxLength 512
   * @example "resource:0"
   */
  fullUrl: string;
  /** Closed FHIR R4 resource conforming to one of the 4 `Shc2EcgStrip*` entry profiles. */
  resource: Shc2EcgStripResource;
}

/**
 * Union of the 4 closed FHIR R4 resource profiles permitted inside `Shc2EcgStripBundle.entry[].resource`.
 */
export type Shc2EcgStripResource =
  | Shc2EcgStripPatient
  | Shc2EcgStripDevice
  | Shc2EcgStripLeadObservation
  | Shc2EcgStripDerivedLeadObservation;

/* ── Closed FHIR R4 Patient & Device resources ── */

/**
 * Closed FHIR R4 `Patient` (`https://lab.smarthealth.cards/StructureDefinition/shc2-ecg-strip-patient`).
 * Exactly 1 `Patient` entry is required in `Shc2EcgStripBundle`; an anonymous anchor omitting
 * both `name` and `birthDate` is permitted.
 */
export interface Shc2EcgStripPatient {
  /** Always `"Patient"`. */
  resourceType: "Patient";
  /** Optional FHIR logical resource ID (`[A-Za-z0-9\-\.]{1,64}`). */
  id?: FhirId;
  /** Optional closed metadata (`profile` only; `tag` forbidden). */
  meta?: Shc2EcgStripMeta;
  /**
   * Optional patient human name (`0..1` item with `family` and/or `given`).
   * @minItems 1
   * @maxItems 1
   */
  name?: Shc2EcgStripHumanName[];
  /**
   * Optional patient date of birth (`YYYY`, `YYYY-MM`, or `YYYY-MM-DD`).
   * Calendar dates in `1900-01-01..=2079-06-06` pack into 2 bytes on the wire.
   */
  birthDate?: EcgDate;
}

/**
 * Closed FHIR R4 `HumanName` carrying `family` and/or `given`.
 * Cross-field rule: At least one of `family` or `given` MUST be present.
 */
export interface Shc2EcgStripHumanName {
  /**
   * Patient family name (`1..=80` UTF-8 bytes, no ASCII control characters).
   * @maxLength 80
   * @example "Alvarez"
   */
  family?: string;
  /**
   * Patient given names (`1..=4` non-empty strings, each `1..=80` UTF-8 bytes).
   * @minItems 1
   * @maxItems 4
   */
  given?: string[];
}

/**
 * Closed FHIR R4 `Device` (`https://lab.smarthealth.cards/StructureDefinition/shc2-ecg-strip-device`).
 * Optional (`0..1`) in `Shc2EcgStripBundle`; when present, every lead `Observation.device` MUST
 * reference this entry.
 */
export interface Shc2EcgStripDevice {
  /** Always `"Device"`. */
  resourceType: "Device";
  /** Optional FHIR logical resource ID (`[A-Za-z0-9\-\.]{1,64}`). */
  id?: FhirId;
  /** Optional closed metadata (`profile` only; `tag` forbidden). */
  meta?: Shc2EcgStripMeta;
  /**
   * Required user-friendly device or software name (`1..1` item).
   * @minItems 1
   * @maxItems 1
   */
  deviceName: Shc2EcgStripDeviceName[];
  /**
   * Optional firmware, software, or database record version (`0..1` item).
   * @minItems 1
   * @maxItems 1
   */
  version?: Shc2EcgStripDeviceVersion[];
}

/** Closed `Device.deviceName` element (`type` fixed to `"user-friendly-name"`). */
export interface Shc2EcgStripDeviceName {
  /**
   * Human-friendly device or source name (`1..=160` UTF-8 bytes, no ASCII control characters).
   * @maxLength 160
   * @example "PhysioNet MIT-BIH Arrhythmia DB"
   */
  name: string;
  /** Always `"user-friendly-name"`. */
  type: "user-friendly-name";
}

/** Closed `Device.version` element (`value` only). */
export interface Shc2EcgStripDeviceVersion {
  /**
   * Firmware, software, or record version (`1..=80` UTF-8 bytes, no ASCII control characters).
   * @maxLength 80
   * @example "mitdb/100"
   */
  value: string;
}

/* ── Closed FHIR R4 ECG Lead Observation resources ── */

/**
 * Closed FHIR R4 wire-encoded ECG lead `Observation`
 * (`https://lab.smarthealth.cards/StructureDefinition/shc2-ecg-strip-lead-observation`).
 *
 * Between `1` and `12` unique leads are required in `Shc2EcgStripBundle`.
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
   * 12 standard leads (`I`–`V6`) and Holter leads (`MLII`, `MLIII`) use the 4-bit wire fast path;
   * any other closed `CodeableConcept` (e.g., `V3R`/`V4R`, `V7`, Frank `X`, or `{ text }`)
   * round-trips verbatim via the custom lead escape.
   */
  code: Shc2EcgStripCodeableConcept;
  /** Reference to the single `Patient` entry in the Bundle. */
  subject: Shc2EcgStripReference;
  /** Recording start timestamp (`YYYY`, `YYYY-MM`, `YYYY-MM-DD`, or full FHIR `dateTime`). */
  effectiveDateTime: EcgDateTime;
  /** 1-dimensional lossless signed integer ADC waveform (`origin = 0 mV`). */
  valueSampledData: Shc2EcgStripSampledData;
  /**
   * Optional clinical rhythm interpretation (`0..1` item; must match across all leads).
   * @minItems 1
   * @maxItems 1
   */
  interpretation?: Shc2EcgStripInterpretation[];
  /**
   * Optional attribution or clinical note (`0..1` item; must match across all leads).
   * @minItems 1
   * @maxItems 1
   */
  note?: Shc2EcgStripAnnotation[];
  /** Reference to the `Device` entry in the Bundle (required iff a `Device` entry is present). */
  device?: Shc2EcgStripReference;
}

/**
 * Closed FHIR R4 codec-derived limb-lead `Observation` (`III`, `aVR`, `aVL`, or `aVF`)
 * (`https://lab.smarthealth.cards/StructureDefinition/shc2-ecg-strip-derived-lead-observation`).
 *
 * Optional as a complete set of all `4` leads (`III`, `aVR`, `aVL`, `aVF`) alongside direct leads
 * `["I", "II"]`. Every sample in `valueSampledData.data` is mathematically verified against exact
 * integer Einthoven/Goldberger arithmetic on `shc_encode` and deterministically reconstructed on
 * `shc_decode`.
 */
export interface Shc2EcgStripDerivedLeadObservation {
  /** Always `"Observation"`. */
  resourceType: "Observation";
  /** Optional FHIR logical resource ID (`[A-Za-z0-9\-\.]{1,64}`). */
  id?: FhirId;
  /** Required derived metadata carrying `codec-provenance#codec-derived` tag and optional profile. */
  meta: Shc2EcgStripDerivedMeta;
  /** Always `"final"`. */
  status: "final";
  /**
   * Procedure observation category (`1..1` item fixing `observation-category#procedure`).
   * @minItems 1
   * @maxItems 1
   */
  category: Shc2EcgStripProcedureCategory[];
  /** Built-in ISO/IEEE 11073-10101 MDC code for `III` (`131389`), `aVR` (`131390`), `aVL` (`131391`), or `aVF` (`131392`). */
  code: Shc2EcgStripDerivedLeadCode;
  /** Reference to the single `Patient` entry in the Bundle. */
  subject: Shc2EcgStripReference;
  /** Recording start timestamp (must match direct leads `I` and `II`). */
  effectiveDateTime: EcgDateTime;
  /** Exact Einthoven/Goldberger integer waveform (`origin = 0 mV`; `III` may span `-65535..=65535`). */
  valueSampledData: Shc2EcgStripSampledData;
  /**
   * Optional clinical rhythm interpretation (`0..1` item; must match direct leads).
   * @minItems 1
   * @maxItems 1
   */
  interpretation?: Shc2EcgStripInterpretation[];
  /**
   * Optional attribution or clinical note (`0..1` item; must match direct leads).
   * @minItems 1
   * @maxItems 1
   */
  note?: Shc2EcgStripAnnotation[];
  /** Reference to the `Device` entry in the Bundle (required iff a `Device` entry is present). */
  device?: Shc2EcgStripReference;
  /**
   * Exact 2-element provenance reference list pointing to the direct Lead `I` and Lead `II`
   * `Observation` entries in this Bundle.
   * @minItems 2
   * @maxItems 2
   */
  derivedFrom: Shc2EcgStripReference[];
}

/* ── Closed FHIR R4 datatypes ── */

/** Closed `Meta` for primary resources (`profile` only; `tag` forbidden). */
export interface Shc2EcgStripMeta {
  /**
   * Declared profile canonical URLs (`1..*` non-empty strings, max 256 bytes each).
   * @minItems 1
   */
  profile: string[];
}

/** Closed `Meta` for codec-derived limb-lead Observations (requires `codec-derived` `tag`). */
export interface Shc2EcgStripDerivedMeta {
  /**
   * Optional declared profile canonical URLs (`1..*` non-empty strings, max 256 bytes each).
   * @minItems 1
   */
  profile?: string[];
  /**
   * Required single codec-provenance tag (`codec-provenance#codec-derived`).
   * @minItems 1
   * @maxItems 1
   */
  tag: Shc2EcgStripProvenanceTag[];
}

/** Closed provenance `Coding` fixing `https://lab.smarthealth.cards/CodeSystem/codec-provenance#codec-derived`. */
export interface Shc2EcgStripProvenanceTag {
  /** Always `"https://lab.smarthealth.cards/CodeSystem/codec-provenance"`. */
  system: "https://lab.smarthealth.cards/CodeSystem/codec-provenance";
  /** Always `"codec-derived"`. @code https://lab.smarthealth.cards/CodeSystem/codec-provenance|codec-derived */
  code: "codec-derived";
  /**
   * Optional human-readable provenance display (`1..=160` UTF-8 bytes).
   * @maxLength 160
   * @example "Derived by codec from leads I and II via Einthoven/Goldberger equations"
   */
  display?: string;
}

/** Closed `Observation.category` fixing `observation-category#procedure`. */
export interface Shc2EcgStripProcedureCategory {
  /**
   * Single procedure category coding (`1..1`).
   * @minItems 1
   * @maxItems 1
   */
  coding: Array<{
    /** Always `"http://terminology.hl7.org/CodeSystem/observation-category"`. */
    system: "http://terminology.hl7.org/CodeSystem/observation-category";
    /** Always `"procedure"`. @code http://terminology.hl7.org/CodeSystem/observation-category|procedure */
    code: "procedure";
    /** Optional display label (`1..=160` UTF-8 bytes). @maxLength 160 @example "Procedure" */
    display?: string;
  }>;
}

/**
 * Closed FHIR R4 `Coding` (`system`, `code`, `display` only).
 * Cross-field rule: At least one of `system`, `code`, or `display` MUST be present.
 */
export interface Shc2EcgStripCoding {
  /**
   * CodeSystem URI (`1..=160` UTF-8 bytes, no ASCII control characters).
   * @maxLength 160
   * @example "urn:iso:std:iso:11073:10101"
   */
  system?: string;
  /**
   * Concept code (`1..=80` UTF-8 bytes, no ASCII control characters).
   * @maxLength 80
   * @example "131330"
   */
  code?: string;
  /**
   * Human-readable display label (`1..=160` UTF-8 bytes, no ASCII control characters).
   * @maxLength 160
   * @example "MDC_ECG_ELEC_POTL_II"
   */
  display?: string;
}

/**
 * Closed FHIR R4 `CodeableConcept` for ECG lead `Observation.code`.
 * Cross-field rule: At least one of non-empty `coding` (`1..=4` entries) or `text` MUST be present.
 */
export interface Shc2EcgStripCodeableConcept {
  /**
   * Optional coded representations (`1..=4` entries when present).
   * @minItems 1
   * @maxItems 4
   */
  coding?: Shc2EcgStripCoding[];
  /**
   * Optional human-readable lead label (`1..=240` UTF-8 bytes, no ASCII control characters).
   * @maxLength 240
   * @example "ECG Lead II"
   */
  text?: string;
}

/**
 * ISO/IEEE 11073-10101 MDC code for a derived limb lead (`III`, `aVR`, `aVL`, or `aVF`).
 * @profile-fixed
 */
export type DerivedLimbMdcCode =
  /** Limb lead III (`MDC_ECG_ELEC_POTL_III`). @code urn:iso:std:iso:11073:10101|131389 */
  | "131389"
  /** Augmented right arm lead aVR (`MDC_ECG_ELEC_POTL_AVR`). @code urn:iso:std:iso:11073:10101|131390 */
  | "131390"
  /** Augmented left arm lead aVL (`MDC_ECG_ELEC_POTL_AVL`). @code urn:iso:std:iso:11073:10101|131391 */
  | "131391"
  /** Augmented left foot lead aVF (`MDC_ECG_ELEC_POTL_AVF`). @code urn:iso:std:iso:11073:10101|131392 */
  | "131392";

/** Closed `CodeableConcept` for a codec-derived limb lead (`III`, `aVR`, `aVL`, or `aVF`). */
export interface Shc2EcgStripDerivedLeadCode {
  /**
   * Single ISO/IEEE 11073-10101 MDC coding (`1..1`).
   * @minItems 1
   * @maxItems 1
   * @profile-fixed
   */
  coding: Array<{
    /** Always `"urn:iso:std:iso:11073:10101"`. */
    system: "urn:iso:std:iso:11073:10101";
    /**
     * MDC code for `III`, `aVR`, `aVL`, or `aVF`.
     * @profile-fixed
     */
    code: DerivedLimbMdcCode;
    /** Optional MDC display (`MDC_ECG_ELEC_POTL_III`, `_AVR`, `_AVL`, `_AVF`). @maxLength 160 */
    display?: string;
  }>;
  /** Optional text label (`"ECG Lead III"`, `"ECG Lead aVR"`, `"ECG Lead aVL"`, `"ECG Lead aVF"`). @maxLength 240 */
  text?: string;
}

/**
 * Closed FHIR R4 `CodeableConcept` for `Observation.interpretation[0]`.
 * Cross-field rule: At least one of `coding[0].code` or `text` MUST be present.
 */
export interface Shc2EcgStripInterpretation {
  /**
   * Optional single rhythm coding (`1..1` when present).
   * @minItems 1
   * @maxItems 1
   */
  coding?: Shc2EcgStripCoding[];
  /**
   * Optional free-text rhythm summary (`1..=240` UTF-8 bytes).
   * @maxLength 240
   * @example "Normal sinus rhythm (~74 bpm)"
   */
  text?: string;
}

/** Closed `SampledData.origin` fixing `0 mV` (`http://unitsofmeasure.org|mV`). */
export interface Shc2EcgStripOriginQuantity {
  /** Always `0`. @minimum 0 @maximum 0 */
  value: 0;
  /** Always `"mV"`. */
  unit: "mV";
  /** Always `"http://unitsofmeasure.org"`. */
  system: "http://unitsofmeasure.org";
  /** Always `"mV"`. @code http://unitsofmeasure.org|mV */
  code: "mV";
}

/**
 * Closed 1-dimensional FHIR R4 `SampledData` carrying lossless signed integer ADC samples.
 */
export interface Shc2EcgStripSampledData {
  /** Fixed zero-volt origin (`0 mV`). */
  origin: Shc2EcgStripOriginQuantity;
  /**
   * Sample period in milliseconds matching `round(1_000_000 / sampleRateHz) / 1000` for an exact
   * integer `sampleRateHz` in `50..=1000` Hz (e.g., `4` for 250 Hz, `2.778` for 360 Hz, `2` for
   * 500 Hz).
   * @minimum 1
   * @maximum 20
   * @example 4
   * @example 2.778
   */
  period: number;
  /**
   * Voltage scale factor in `mV` per ADC unit (`microvoltsPerUnit / 1000` for exact integer
   * `microvoltsPerUnit` in `1..=1000`, at most 3 fractional digits; e.g., `0.005` for 5 µV/LSB).
   * @minimum 0.001
   * @maximum 1
   * @example 0.005
   */
  factor: number;
  /** Always `1`. @minimum 1 @maximum 1 */
  dimensions: 1;
  /**
   * Space-separated canonical base-10 signed integer ADC samples (`1..=12000` samples per lead;
   * direct lead values in `-32768..=32767`; derived lead `III` values in `-65535..=65535`).
   * @pattern ^-?(0|[1-9][0-9]*)( -?(0|[1-9][0-9]*))*$
   * @example "0 4 18 92 -30 5 2 0"
   */
  data: string;
}

/** Closed `Annotation` carrying `text` only (`1..=240` UTF-8 bytes). */
export interface Shc2EcgStripAnnotation {
  /**
   * Attribution or clinical note text (`1..=240` UTF-8 bytes).
   * @maxLength 240
   * @example "PhysioNet MIT-BIH Arrhythmia DB 100 (MLII) @ 00:10 (10s, ODC-By 1.0)"
   */
  text: string;
}

/** Closed internal `Reference` (`reference` only; MUST resolve to an entry in the Bundle). */
export interface Shc2EcgStripReference {
  /**
   * Internal Bundle reference (`resource:N`, `urn:uuid:...`, or `ResourceType/id`), `1..=512` UTF-8 bytes.
   * @maxLength 512
   * @example "resource:0"
   */
  reference: string;
}

/* ── Embedded SMART Health Link ── */

/**
 * Embedded SMART Health Link payload (`shc2-codec-kit::shlink`) carried either alongside a closed
 * `Shc2EcgStripBundle` (`{ bundle, shlink }`) or standalone (`{ shlink }`).
 */
export interface ShlInput {
  /**
   * Manifest URL (`1..=512` UTF-8 bytes, no ASCII control characters).
   * Leading `https://` is elided to 1 bit on the wire; the remaining body is pooled in `strpool`.
   * @maxLength 512
   * @example "https://cardiology.example.org/shl/holter-2026"
   */
  url: string;
  /**
   * 32-byte symmetric decryption key encoded as an exact 43-character unpadded base64url string
   * with canonical zero trailing padding bits (stored as 32 raw bytes in the bitstream).
   * @maxLength 43
   * @example "dGVzdC1zaGxpbmtzLTMyLWJ5dGUta2V5LXZhbHVlLTA"
   */
  key: string;
  /**
   * Optional link expiration timestamp in UNIX epoch seconds (unsigned integer, ULEB128 on wire).
   * @minimum 0
   * @example 1802000000
   */
  exp?: number;
  /**
   * Optional SMART Health Link flags (`1..=16` UTF-8 bytes, no ASCII control characters;
   * `"L"`, `"P"`, and `"LP"` pack into 2 bits without using the string pool).
   * @maxLength 16
   * @example "L"
   */
  flag?: string;
  /**
   * Optional short human-readable label (`1..=128` UTF-8 bytes, no ASCII control characters).
   * @maxLength 128
   * @example "Full 12-Lead ECG & Holter Report PDF"
   */
  label?: string;
  /**
   * Optional SMART Health Link payload version (`1` or `null`, ignored on wire).
   */
  v?: 1 | null;
}

/* ── Shared scalar & temporal aliases ── */

/**
 * Valid FHIR R4 logical resource ID (`[A-Za-z0-9\-\.]{1,64}`).
 * @maxLength 64
 * @pattern ^[A-Za-z0-9\-\.]{1,64}$
 * @example "0"
 */
export type FhirId = string;

/**
 * Valid FHIR `dateTime` ASCII string (`4..=40` bytes): `YYYY`, `YYYY-MM`, `YYYY-MM-DD`, or
 * `YYYY-MM-DDThh:mm:ss[.fff](Z|(+|-)hh:mm)`. Exact UTC instants `YYYY-MM-DDThh:mm:ssZ` in
 * `1970..=2105` pack into 4 bytes (`u32` LE Unix epoch); all other valid forms use `str_pool`.
 * @maxLength 40
 * @example "2026-04-12T08:15:00Z"
 * @example "2026-04-12T08:15:00.250-04:00"
 */
export type EcgDateTime = string;

/**
 * Valid FHIR `date` ASCII string (`4..=10` bytes): `YYYY`, `YYYY-MM`, or `YYYY-MM-DD`.
 * Calendar dates `YYYY-MM-DD` in `1900-01-01..=2079-06-06` pack into a 2-byte day offset;
 * partial or out-of-range dates use `str_pool`.
 * @maxLength 10
 * @example "1974-03-19"
 * @example "1974-03"
 */
export type EcgDate = string;
