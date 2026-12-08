/**
 * raw model: optional FHIR JSON convention for built-in codec `id: 1` (`raw`).
 *
 * `raw` (registered codec id 1, `0x01`) is a built-in zero-WASM, zero-framing raw-bytes
 * identity codec: any arbitrary binary byte sequence (PDF, DICOM, C-CDA XML, WASM, etc.) is valid
 * on the wire. This file documents the optional clinical FHIR JSON convention (`{ bundle?, shlink? }`)
 * recognized by SHC2 clinical readers when UTF-8 JSON of this shape is carried inside a `raw` card.
 * Published at https://lab.smarthealth.cards/codecs/raw/model.d.ts
 *
 * Codec metadata
 * - Addressing: registered, id 1 (`0x01`), built-in (0 B WASM)
 * - Payload: arbitrary raw bytes (zero framing); optional UTF-8 FHIR R4 / R4B / R5 / R6 JSON convention
 * - Canonicality: non-canonical (`canonical: false`, bytes preserved verbatim)
 * - Identifier opt-out: `preserveOriginalIds: true` when carrying FHIR JSON
 * - Derived artifacts: none
 * - Entry type: `RawFhirJsonInput`; decoded FHIR JSON type: `RawFhirJsonOutput`
 * - Specifications: [`FORMAT.md`](./FORMAT.md) (wire layout) and [`MAPPING.md`](./MAPPING.md) (FHIR mapping)
 */

/* ── Optional FHIR JSON convention top-level record ── */

/**
 * Optional clinical FHIR card-contents JSON shape recognized by SHC2 viewers when carried
 * inside a `raw` (`id: 1`) card. Arbitrary non-JSON binary payloads are equally valid for `raw`.
 */
export type RawFhirJsonInput =
  | {
      /**
       * FHIR Bundle (R4, R4B, R5, or R6) preserved byte-for-byte verbatim.
       */
      bundle: RawFhirBundle;
      /**
       * Optional embedded SMART Health Link (`shlink`).
       */
      shlink?: RawShlink;
    }
  | {
      /**
       * Optional FHIR Bundle (R4, R4B, R5, or R6) preserved byte-for-byte verbatim.
       */
      bundle?: RawFhirBundle;
      /**
       * Embedded SMART Health Link (`shlink`).
       */
      shlink: RawShlink;
    };

/** Decoded FHIR JSON envelope when a `raw` card carries the conventional FHIR JSON shape. */
export type RawFhirJsonOutput = RawFhirJsonInput;

/**
 * Any FHIR `Bundle` across FHIR R4, R4B, R5, or R6.
 */
export interface RawFhirBundle {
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
  entry: RawBundleEntry[];
  /** Open FHIR pass-through: any additional FHIR R4/R4B/R5/R6 `Bundle` elements or extensions. */
  [key: string]: unknown;
}

/** One entry in `Bundle.entry`. Open pass-through object. */
export interface RawBundleEntry {
  /** Optional entry URI (`Bundle.entry.fullUrl`). */
  fullUrl?: string;
  /** Optional contained FHIR resource (`Bundle.entry.resource`). */
  resource?: RawFhirResource;
  /** Open FHIR pass-through: any additional `Bundle.entry` elements. */
  [key: string]: unknown;
}

/** Any FHIR resource inside `Bundle.entry[].resource`. */
export interface RawFhirResource {
  /** FHIR resource type name (e.g. `"Patient"`, `"Observation"`, `"Composition"`). */
  resourceType: string;
  /** Optional logical resource id (`Resource.id`). */
  id?: string;
  /** Open FHIR pass-through: any additional elements, modifiers, or extensions. */
  [key: string]: unknown;
}

/**
 * Embedded SMART Health Link (`shlink`) JSON object passed through verbatim inside `{ shlink }`.
 */
export interface RawShlink {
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
