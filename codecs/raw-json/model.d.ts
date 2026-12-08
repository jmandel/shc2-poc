/**
 * raw-json model: eternal zero-dependency UTF-8 JSON pass-through for any FHIR Bundle
 * (R4 / R4B / R5 / R6) and/or embedded SMART Health Link (`shlink`).
 *
 * Normative TypeScript definition of the card-contents JSON envelope validated and passed through
 * verbatim by `raw-json.wasm` (`shc_encode` / `shc_decode`) and the zero-WASM fast-path
 * (`decodeRawJsonFastPath` / `encodeRawJsonFastPath`).
 * Published at https://lab.smarthealth.cards/codecs/raw-json/model.d.ts
 *
 * Codec metadata
 * - Addressing: registered, id 1 (`0x01`)
 * - FHIR target: version-agnostic FHIR R4 / R4B / R5 / R6 (`fhirVersion: "any"`),
 *   `Bundle.type = "any"` (preserves any FHIR `Bundle.type` verbatim)
 * - Canonicality & exports: non-canonical (`canonical: false`, whitespace and key ordering are
 *   preserved verbatim); self-contained WASM (`hasEncode: true`, exports `shc_encode`, `shc_decode`,
 *   and `shc_info`); identifier opt-out (`preserveOriginalIds: true`)
 * - Wire & precision: verbatim UTF-8 RFC 8259 JSON with zero framing header bytes, zero embedded
 *   dictionaries, zero compression layers, zero heap allocations, and `O(1)` extra RAM streaming
 *   validation (enforcing `MAX_JSON_DEPTH = 128`)
 * - Derived artifacts: none
 * - Entry type: `RawJsonInput`; decoded output type: `RawJsonOutput`
 * - Specifications: [`FORMAT.md`](./FORMAT.md) (wire layout) and [`MAPPING.md`](./MAPPING.md) (FHIR mapping)
 *
 * @example
 * ```json
 * {
 *   "bundle": {
 *     "resourceType": "Bundle",
 *     "type": "collection",
 *     "entry": [
 *       {
 *         "fullUrl": "resource:0",
 *         "resource": {
 *           "resourceType": "Patient",
 *           "name": [{ "family": "Anyperson", "given": ["John"] }],
 *           "birthDate": "1951-01-20"
 *         }
 *       }
 *     ]
 *   }
 * }
 * ```
 */

/* ── Top-level record ── */

/**
 * Card-contents JSON envelope validated and returned verbatim by `raw-json.wasm` (`shc_encode`
 * and `shc_decode`), carrying a FHIR `Bundle`, an embedded SMART Health Link (`shlink`), or both.
 *
 * Cross-field rule: At least one of `bundle` or `shlink` MUST be provided; bare top-level
 * `{ "resourceType": "Bundle", ... }`, `{}`, duplicate keys, and unknown top-level keys are
 * rejected with `MALFORMED`.
 */
export type RawJsonInput =
  | {
      /**
       * FHIR Bundle (R4, R4B, R5, or R6) preserved byte-for-byte verbatim.
       */
      bundle: RawJsonFhirBundle;
      /**
       * Optional embedded SMART Health Link (`shlink`).
       */
      shlink?: RawJsonShlink;
    }
  | {
      /**
       * Optional FHIR Bundle (R4, R4B, R5, or R6) preserved byte-for-byte verbatim.
       */
      bundle?: RawJsonFhirBundle;
      /**
       * Embedded SMART Health Link (`shlink`).
       */
      shlink: RawJsonShlink;
    };

/** Decoded card-contents JSON emitted verbatim by `raw-json` (`shc_decode`). */
export type RawJsonOutput = RawJsonInput;

/* ── Clinical payload structures ── */

/**
 * Any FHIR `Bundle` across FHIR R4, R4B, R5, or R6.
 *
 * Open pass-through object: every JSON property passes through byte-for-byte unchanged.
 * The streaming validator requires root `"resourceType": "Bundle"`, `"entry": [...]`,
 * valid UTF-8, strict RFC 8259 syntax, and nesting depth `<= 128`.
 */
export interface RawJsonFhirBundle {
  /** Required FHIR resource type discriminator; MUST be `"Bundle"`. */
  resourceType: "Bundle";
  /** Optional FHIR `Bundle.type` (e.g. `"collection"`, `"document"`). */
  type?: string;
  /** Optional logical resource id (`Bundle.id`). */
  id?: string;
  /** Optional FHIR `Bundle.meta` metadata object. */
  meta?: Record<string, unknown>;
  /** Optional persistent business identifier (`Bundle.identifier`). */
  identifier?: Record<string, unknown>;
  /**
   * Optional assembly timestamp (`Bundle.timestamp`, FHIR `instant`).
   * @example "2026-03-10T14:30:00Z"
   */
  timestamp?: string;
  /** Required FHIR `Bundle.entry` array. */
  entry: RawJsonBundleEntry[];
  /** Open FHIR pass-through: any additional FHIR R4/R4B/R5/R6 `Bundle` elements or extensions. */
  [key: string]: unknown;
}

/** One entry in `Bundle.entry`. Open pass-through object. */
export interface RawJsonBundleEntry {
  /** Optional entry URI (`Bundle.entry.fullUrl`). */
  fullUrl?: string;
  /** Optional contained FHIR resource (`Bundle.entry.resource`). */
  resource?: RawJsonFhirResource;
  /** Open FHIR pass-through: any additional `Bundle.entry` elements. */
  [key: string]: unknown;
}

/** Any FHIR resource inside `Bundle.entry[].resource`. */
export interface RawJsonFhirResource {
  /** FHIR resource type name (e.g. `"Patient"`, `"Observation"`, `"Composition"`). */
  resourceType: string;
  /** Optional logical resource id (`Resource.id`). */
  id?: string;
  /** Open FHIR pass-through: any additional elements, modifiers, or extensions. */
  [key: string]: unknown;
}

/* ── Embedded SMART Health Link ── */

/**
 * Embedded SMART Health Link (`shlink`) JSON object passed through verbatim inside `{ shlink }`.
 */
export interface RawJsonShlink {
  /**
   * Non-empty manifest or direct-file URL for the SMART Health Link.
   * @minLength 1
   * @example "https://shl.example.org/m/passthrough"
   */
  url: string;
  /**
   * Non-empty base64url decryption key for the SMART Health Link.
   * @minLength 1
   * @example "dGVzdC1zaGxpbmtzLTMyLWJ5dGUta2V5LXZhbHVlLTA"
   */
  key: string;
  /**
   * Optional link expiration timestamp in whole UNIX epoch seconds.
   * @minimum 0
   */
  exp?: number;
  /**
   * Optional SMART Health Link flags (e.g. `"L"`, `"P"`, `"U"`).
   */
  flag?: string;
  /**
   * Optional human-readable link label.
   */
  label?: string;
  /**
   * Optional SMART Health Link protocol version integer.
   * @integer
   */
  v?: number;
}
