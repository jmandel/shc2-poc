/**
 * ecg-strip model: 1–12 simultaneous lossless ECG rhythm strip leads (100% exact integer ADC
 * waveforms) with optional patient demographics, device source, clinical interpretation, and note.
 *
 * Normative TypeScript definition of the JSON input encoded and decoded by `ecg-strip.wasm`.
 * Published at https://lab.smarthealth.cards/codecs/ecg-strip/model.d.ts
 *
 * Codec metadata
 * - Addressing: hash-addressed (`0x00 || sha256(wasm)`)
 * - FHIR target: FHIR R4 (4.0.1), `Bundle.type = "collection"`
 * - Canonicality & exports: strictly canonical (`canonical: true`; `shc_decode` re-encodes
 *   and rejects non-canonical wire bytes); both `shc_encode` and `shc_decode` exported (`hasEncode: true`)
 * - Wire & precision: 1-byte version/presence header + `shc2_codec_kit::strpool` (`Deflate8k`,
 *   max 4,096 B uncompressed pool) + structured metadata + optional pooled SMART Health Link
 *   (`shc2_codec_kit::shlink`) + per-lead waveforms compressed with best-of-4 integer predictors
 *   (1st-order delta, 2nd-order linear, damped AR(2), 3-tap Q10 delta-LMS) and a 6-context
 *   activity-adaptive 32-bit range coder (`MAX_CARD_BYTES = 4,096`).
 *   100% bit-exact lossless round trip of signed 16-bit integer ADC samples (`-32768..=32767`).
 * - Derived artifacts: optional 6-lead limb reconstruction (`deriveLimbLeads: true` with leads
 *   `["I", "II"]`) deterministically synthesizes `III`, `aVR`, `aVL`, and `aVF` `Observation`s using
 *   pure-integer Einthoven/Goldberger arithmetic, tagged
 *   `https://lab.smarthealth.cards/CodeSystem/codec-provenance#codec-derived` with `derivedFrom`
 *   references to `I` and `II`. When `deriveLimbLeads` is omitted or `false`, no derived resources
 *   are synthesized.
 * - Entry type: `EcgStripInput` (`EcgStrip` or `{ shlink: ShlInput }`). Decoded output (`shc_decode`):
 *   bare FHIR R4 `Bundle` (`type: "collection"`) when clinical-only; `{ bundle, shlink }` when
 *   clinical + `shlink`; or `{ shlink }` when `{ shlink }`-only.
 * - Specifications: [`FORMAT.md`](./FORMAT.md) (wire layout) and [`MAPPING.md`](./MAPPING.md) (FHIR mapping)
 *
 * Conventions
 * - Dates & timestamps: `recordedAt` accepts valid FHIR `dateTime` ASCII strings (`4..=40` bytes);
 *   exact UTC instants `YYYY-MM-DDThh:mm:ssZ` in `1970..=2105` pack into 4 bytes. `patient.birthDate`
 *   accepts valid FHIR `date` strings (`YYYY`, `YYYY-MM`, or `YYYY-MM-DD`); dates in
 *   `1900-01-01..=2079-06-06` pack into 2 bytes.
 * - Absence vs explicit values: Omitted optional fields mean "not recorded" and omit the
 *   corresponding FHIR elements—except `patient`, where omission still emits a minimal
 *   `{"resourceType":"Patient","id":"0"}` anchor referenced by each lead's `Observation.subject`.
 * - Numeric grammar: Every numeric field (`sampleRateHz`, `microvoltsPerUnit`, and every entry in
 *   `samples`) MUST be an exact JSON integer (no fractional digits or scientific notation).
 * - Ordering & uniqueness: `leads` preserves input lead order in `Bundle.entry[]`; lead names MUST
 *   be unique within a strip and all leads MUST have the exact same sample count.
 * - Strings & closed objects: All strings are non-empty valid UTF-8 with no embedded NUL (`0x00`)
 *   bytes and no unescaped ASCII control characters (`< 0x20`). Objects reject unknown keys,
 *   duplicate keys, and `null` values.
 * - Tags: `@minimum` / `@maximum` bound numbers inclusively; `@minItems` / `@maxItems` bound
 *   arrays; `@maxLength` bounds strings in **UTF-8 bytes**; `@code` gives the canonical
 *   terminology binding (`<system>|<code>`).
 *
 * @example
 * ```json
 * {
 *   "patient": { "family": "Alvarez", "given": ["Elena"], "birthDate": "1974-03-19" },
 *   "source": { "name": "Single-Lead ECG Recorder", "version": "1.0" },
 *   "recordedAt": "2026-04-12T08:15:00Z",
 *   "sampleRateHz": 360,
 *   "microvoltsPerUnit": 5,
 *   "interpretation": {
 *     "system": "http://snomed.info/sct",
 *     "code": "426783006",
 *     "display": "Sinus rhythm"
 *   },
 *   "leads": [
 *     { "lead": "MLII", "samples": [-78, -79, -78, -81, -81, -80] }
 *   ]
 * }
 * ```
 */

/* ── Top-level record ── */

/**
 * Root input model for an `ecg-strip` card: 1–12 simultaneous lossless ECG leads encoded with
 * per-lead adaptive integer prediction and 6-context range coding.
 *
 * Maps to a FHIR R4 `Bundle` (`type: "collection"`) containing a `Patient` (`resource:0`),
 * optional `Device` (`resource:1`), and one `Observation` per lead (`resource:1+i` or
 * `resource:2+i`) carrying `valueSampledData`.
 */
export interface EcgStrip {
  /**
   * Optional patient demographics (`Patient` at `resource:0`).
   * Omitted: emits a bare `{"resourceType":"Patient","id":"0"}` anchor.
   * Cross-field rule: If provided, at least one of `family`, `given`, or `birthDate` MUST be present.
   */
  patient?: EcgPatient;
  /**
   * Optional recording device or app (`Device` at `resource:1`, referenced by each lead's
   * `Observation.device`). Omitted: no `Device` resource is emitted.
   */
  source?: EcgSource;
  /**
   * Recording start timestamp (`Observation.effectiveDateTime` on every emitted lead `Observation`).
   * Exact UTC instants `YYYY-MM-DDThh:mm:ssZ` in `1970..=2105` pack into a 4-byte Unix epoch;
   * any other valid FHIR `dateTime` (`4..=40` ASCII bytes) is stored in the string pool.
   */
  recordedAt: EcgDateTime;
  /**
   * Exact integer sampling frequency in Hz. Maps to `Observation.valueSampledData.period` in
   * milliseconds as `round(1_000_000 / sampleRateHz) / 1000` formatted without trailing zeros
   * (e.g., `250` -> `4`, `360` -> `2.778`, `500` -> `2`).
   * @minimum 50
   * @maximum 1000
   * @example 250
   * @example 360
   * @example 500
   */
  sampleRateHz: number;
  /**
   * Exact integer microvolts per ADC unit (µV/LSB). Maps to `Observation.valueSampledData.factor`
   * in millivolts (`http://unitsofmeasure.org|mV`) as `microvoltsPerUnit / 1000` (e.g., `5` ->
   * `0.005` mV for 200 adu/mV) with `origin = 0 mV`.
   * @minimum 1
   * @maximum 1000
   * @example 5
   */
  microvoltsPerUnit: number;
  /**
   * Optional clinical rhythm interpretation (`Observation.interpretation[0]` on each lead).
   * Omitted: not recorded. Cross-field rule: If provided, at least one of `code` or `text` MUST be set.
   */
  interpretation?: EcgInterpretation;
  /**
   * Optional attribution or provenance note (`Observation.note[0].text` on each lead),
   * `1..=240` UTF-8 bytes. Omitted: not recorded.
   * @maxLength 240
   * @example "PhysioNet MIT-BIH Arrhythmia DB 100 (MLII) @ 00:10"
   */
  note?: string;
  /**
   * Simultaneous ECG leads (`1..=12` entries, emitted in input order).
   * Cross-field rules:
   * - `lead` identifiers (built-in `LeadName` or custom `CodeableConcept`) MUST be unique within the strip.
   * - Every lead MUST have the exact same sample count (`1..=12000`).
   * - Total samples across all leads (`leads.length * samples.length`) MUST be `<= 24000`.
   * - When `deriveLimbLeads` is `true`, `leads` MUST be `["I", "II"]` in exact order (length 2).
   * @minItems 1
   * @maxItems 12
   */
  leads: EcgLead[];
  /**
   * When `true`, `leads` MUST contain exactly leads `"I"` and `"II"` (in that order) from a
   * simultaneous 2-channel limb acquisition (e.g. KardiaMobile 6L or ambulatory limb wearable).
   * Only leads `I` and `II` are stored on the wire; `shc_decode` emits `I` and `II` directly and
   * deterministically reconstructs `III`, `aVR`, `aVL`, and `aVF` via Einthoven's law and
   * Goldberger's equations (`III = II - I`, `aVR = -(I + II) / 2`, `aVL = (2*I - II) / 2`,
   * `aVF = (2*II - I) / 2`, truncating integer division toward zero) tagged `codec-derived`
   * (`https://lab.smarthealth.cards/CodeSystem/codec-provenance#codec-derived`) with `derivedFrom`
   * links to `I` and `II`. Omitted or `false`: only the explicitly supplied `leads` are emitted.
   */
  deriveLimbLeads?: boolean;
  /**
   * Optional embedded SMART Health Link (`shc2-codec-kit::shlink`) pointing to supplemental
   * high-resolution 12-lead ECG PDFs, full Holter recordings, or external clinical records.
   * Omitted: `shc_decode` emits a bare FHIR R4 `Bundle`.
   * Present: `shc_decode` emits card contents `{"bundle": <Bundle>, "shlink": <ShlInput>}`.
   */
  shlink?: ShlInput;
}

/**
 * Link-only input accepted by `ecg-strip` when no clinical waveform is embedded.
 * `shc_decode` emits `{"shlink": <ShlInput>}` without a FHIR `Bundle`.
 */
export interface EcgShlinkOnly {
  /** Embedded SMART Health Link payload (`shc2-codec-kit::shlink`). */
  shlink: ShlInput;
}

/**
 * Union of all valid top-level JSON inputs accepted by `ecg-strip.wasm`:
 * - clinical ECG strip only -> bare FHIR R4 `Bundle`
 * - clinical ECG strip + `shlink` -> `{"bundle": <Bundle>, "shlink": <ShlInput>}`
 * - `{ shlink }` only -> `{"shlink": <ShlInput>}`
 */
export type EcgStripInput = EcgStrip | EcgShlinkOnly;

/* ── Patient & header metadata ── */

/**
 * Optional patient identity mapped to `Patient` (`resource:0`).
 *
 * Cross-field rule: When `patient` is present on `EcgStrip`, at least one of `family`, `given`,
 * or `birthDate` MUST be provided (an empty `{}` object is rejected).
 */
export interface EcgPatient {
  /**
   * Patient family name (`Patient.name[0].family`), `1..=80` UTF-8 bytes. Omitted: not recorded.
   * @maxLength 80
   * @example "Alvarez"
   */
  family?: string;
  /**
   * Patient given names (`Patient.name[0].given`), `1..=4` non-empty strings of `1..=80` UTF-8
   * bytes each. Omitted: not recorded (an empty array `[]` is rejected).
   * @minItems 1
   * @maxItems 4
   */
  given?: string[];
  /**
   * Patient birth date (`Patient.birthDate`). Valid FHIR `date` (`YYYY`, `YYYY-MM`, or
   * `YYYY-MM-DD`); full dates in `1900-01-01..=2079-06-06` pack into 2 bytes. Omitted: not recorded.
   */
  birthDate?: EcgDate;
}

/**
 * Recording device or software source mapped to `Device` (`resource:1`, referenced by each
 * lead's `Observation.device`).
 */
export interface EcgSource {
  /**
   * Human-friendly device or app name (`Device.deviceName[0].name`, `type: "user-friendly-name"`),
   * `1..=160` UTF-8 bytes.
   * @maxLength 160
   * @example "PhysioNet MIT-BIH Arrhythmia DB"
   */
  name: string;
  /**
   * Optional firmware, software, or record version (`Device.version[0].value`), `1..=80` UTF-8 bytes.
   * Omitted: `Device.version` is not emitted.
   * @maxLength 80
   * @example "mitdb/100"
   */
  version?: string;
}

/* ── Clinical payload structures ── */

/**
 * One ECG lead waveform mapped to `Observation` (`status: "final"`, `category = procedure`,
 * `valueSampledData` with `dimensions: 1` and `origin = 0 mV`).
 */
export interface EcgLead {
  /**
   * ECG lead identifier mapped to `Observation.code`.
   * Accepts a compact built-in `LeadName` (ISO/IEEE 11073-10101 MDC fast path, 0 extra bits)
   * or a FHIR R4 `CodeableConcept` escape (e.g., right-sided precordial `V3R`/`V4R`, posterior
   * `V7`–`V9`, `MCL1`, Frank `X`/`Y`/`Z`, wearable single-lead, or `{ text }`).
   */
  lead: LeadName | CodeableConcept;
  /**
   * Exact signed 16-bit integer ADC samples (`-32768..=32767`; floating-point values rejected).
   * Round-trips 100% losslessly into space-separated base-10 integers in `Observation.valueSampledData.data`.
   * Cross-field rule: Every lead in `EcgStrip.leads` MUST have identical `samples.length`, and
   * `leads.length * samples.length <= 24000`.
   * @minItems 1
   * @maxItems 12000
   * @minimum -32768
   * @maximum 32767
   */
  samples: number[];
}

/**
 * Optional clinical rhythm interpretation mapped to `Observation.interpretation[0]`
 * (FHIR `CodeableConcept` with optional single `coding[0]` and/or `text`).
 *
 * Cross-field rule: When `interpretation` is present, at least one of `code` or `text` MUST be set.
 */
export interface EcgInterpretation {
  /**
   * Optional CodeSystem URI (`Observation.interpretation[0].coding[0].system`), `1..=160` UTF-8 bytes.
   * `http://snomed.info/sct` and `http://loinc.org` use 2-bit wire shorthands; any other URI is
   * stored in the string pool. Omitted: `coding[0].system` is not emitted.
   * @maxLength 160
   * @example "http://snomed.info/sct"
   * @example "http://loinc.org"
   */
  system?: string;
  /**
   * Optional interpretation code (`Observation.interpretation[0].coding[0].code`), `1..=80` UTF-8 bytes.
   * Omitted: `coding[0].code` is not emitted (`text` MUST then be present).
   * @maxLength 80
   * @example "426783006"
   */
  code?: string;
  /**
   * Optional human-readable coding display (`Observation.interpretation[0].coding[0].display`),
   * `1..=160` UTF-8 bytes. Omitted: `coding[0].display` is not emitted.
   * @maxLength 160
   * @example "Sinus rhythm"
   */
  display?: string;
  /**
   * Optional free-text rhythm summary (`Observation.interpretation[0].text`), `1..=240` UTF-8 bytes.
   * Omitted: `interpretation[0].text` is not emitted (`code` MUST then be present).
   * @maxLength 240
   * @example "Normal sinus rhythm (~74 bpm)"
   */
  text?: string;
}

/* ── Coded concepts, enumerations & escapes ── */

/**
 * Standard FHIR R4 `Coding` carried inside a `CodeableConcept` escape hatch on `EcgLead.lead`.
 *
 * Cross-field rule: At least one of `system`, `code`, or `display` MUST be present.
 * Never invent fake code-system URIs; use `{ text }` on `CodeableConcept` when no real
 * terminology system applies, and include offline-readable `display` whenever available.
 */
export interface Coding {
  /**
   * CodeSystem URI (e.g., `"urn:iso:std:iso:11073:10101"`, `"http://snomed.info/sct"`),
   * `1..=160` UTF-8 bytes, no ASCII control characters.
   * @maxLength 160
   * @example "urn:iso:std:iso:11073:10101"
   */
  system?: string;
  /**
   * Concept code within `system`, `1..=80` UTF-8 bytes, no ASCII control characters.
   * @maxLength 80
   * @example "131341"
   */
  code?: string;
  /**
   * Human-readable offline display label, `1..=160` UTF-8 bytes, no ASCII control characters.
   * @maxLength 160
   * @example "MDC_ECG_ELEC_POTL_V4R"
   */
  display?: string;
}

/**
 * Standard FHIR R4 `CodeableConcept` escape hatch accepted on `EcgLead.lead` (wire sentinel `15`)
 * for leads outside the 14 built-in standard/Holter leads (e.g., right-sided precordial `V3R`/`V4R`,
 * posterior `V7`–`V9`, `MCL1`, Frank `X`/`Y`/`Z`, or wearable single-lead labels).
 *
 * Cross-field rules:
 * - At least one of non-empty `coding` (`1..=4` entries) or non-empty `text` MUST be supplied.
 * - MUST NOT canonically duplicate one of the 14 built-in leads' emitted `Observation.code`.
 */
export interface CodeableConcept {
  /**
   * Optional coded representations (`1..=4` entries when present; omit when absent).
   * @minItems 1
   * @maxItems 4
   */
  coding?: Coding[];
  /**
   * Optional human-readable lead label preserved offline (`1..=240` UTF-8 bytes, no ASCII control
   * characters).
   * @maxLength 240
   * @example "ECG Lead V4R"
   */
  text?: string;
}

/**
 * Supported ECG lead names mapped to ISO/IEEE 11073-10101 MDC (`urn:iso:std:iso:11073:10101`)
 * on decode: standard 12-lead limb and precordial leads (`I`–`V6`) plus modified limb Holter
 * leads (`MLII`, `MLIII`).
 */
export type LeadName =
  /** Limb lead I (`MDC_ECG_ELEC_POTL_I`). @code urn:iso:std:iso:11073:10101|131329 */
  | "I"
  /** Limb lead II (`MDC_ECG_ELEC_POTL_II`). @code urn:iso:std:iso:11073:10101|131330 */
  | "II"
  /** Limb lead III (`MDC_ECG_ELEC_POTL_III`). @code urn:iso:std:iso:11073:10101|131389 */
  | "III"
  /** Augmented unipolar right arm lead (`MDC_ECG_ELEC_POTL_AVR`). @code urn:iso:std:iso:11073:10101|131390 */
  | "aVR"
  /** Augmented unipolar left arm lead (`MDC_ECG_ELEC_POTL_AVL`). @code urn:iso:std:iso:11073:10101|131391 */
  | "aVL"
  /** Augmented unipolar left foot lead (`MDC_ECG_ELEC_POTL_AVF`). @code urn:iso:std:iso:11073:10101|131392 */
  | "aVF"
  /** Precordial chest lead V1 (`MDC_ECG_ELEC_POTL_V1`). @code urn:iso:std:iso:11073:10101|131331 */
  | "V1"
  /** Precordial chest lead V2 (`MDC_ECG_ELEC_POTL_V2`). @code urn:iso:std:iso:11073:10101|131332 */
  | "V2"
  /** Precordial chest lead V3 (`MDC_ECG_ELEC_POTL_V3`). @code urn:iso:std:iso:11073:10101|131333 */
  | "V3"
  /** Precordial chest lead V4 (`MDC_ECG_ELEC_POTL_V4`). @code urn:iso:std:iso:11073:10101|131334 */
  | "V4"
  /** Precordial chest lead V5 (`MDC_ECG_ELEC_POTL_V5`). @code urn:iso:std:iso:11073:10101|131335 */
  | "V5"
  /** Precordial chest lead V6 (`MDC_ECG_ELEC_POTL_V6`). @code urn:iso:std:iso:11073:10101|131336 */
  | "V6"
  /** Modified limb Holter lead II (`MDC_ECG_ELEC_POTL_II`). @code urn:iso:std:iso:11073:10101|131330 */
  | "MLII"
  /** Modified limb Holter lead III (`MDC_ECG_ELEC_POTL_III`). @code urn:iso:std:iso:11073:10101|131389 */
  | "MLIII";

/* ── Embedded SMART Health Link ── */

/**
 * Embedded SMART Health Link payload (`shc2-codec-kit::shlink`) carried either alongside an
 * `EcgStrip` (`{ bundle, shlink }`) or standalone (`{ shlink }`).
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
   * Omitted: no expiration encoded.
   * @minimum 0
   * @example 1802000000
   */
  exp?: number;
  /**
   * Optional SMART Health Link flags (`1..=16` UTF-8 bytes, no ASCII control characters;
   * `"L"`, `"P"`, and `"LP"` pack into 2 bits without using the string pool).
   * Omitted: no flags encoded.
   * @maxLength 16
   * @example "L"
   */
  flag?: string;
  /**
   * Optional short human-readable label (`1..=128` UTF-8 bytes, no ASCII control characters).
   * Omitted: no label encoded.
   * @maxLength 128
   * @example "Full 12-Lead ECG & Holter Report PDF"
   */
  label?: string;
  /**
   * Optional SMART Health Link payload version (`1` or `null`, ignored on wire).
   */
  v?: 1 | null;
}

/* ── Shared scalar, date & code aliases ── */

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
