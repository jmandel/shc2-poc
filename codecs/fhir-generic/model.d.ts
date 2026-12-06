/**
 * fhir-generic model: version-agnostic FHIR Bundle (R4 / R4B / R5 / R6) with an optional
 * embedded SMART Health Link (`shlink`).
 *
 * Normative TypeScript definition of the JSON input encoded by the `fhir-generic`
 * reference encoders (`encode.ts`, `wire.ts`) and decoded by `fhir-generic.wasm`.
 * Published at https://lab.smarthealth.cards/codecs/fhir-generic/model.d.ts
 *
 * Codec metadata
 * - Addressing: registered, id 1 (`0x01`)
 * - FHIR target: version-agnostic FHIR R4 / R4B / R5 / R6 (`fhirVersion: "any"`),
 *   `Bundle.type = "any"` (preserves any FHIR `Bundle.type` verbatim)
 * - Canonicality & exports: non-canonical (`canonical: false`, multiple Zstd compression
 *   levels or raw JSON may decode to the same Bundle); self-contained WASM (`hasEncode: true`,
 *   exports both `shc_encode` and `shc_decode`); baseline identifier opt-out (`preserveOriginalIds: true`)
 * - Wire & precision: 1-byte `flags` header + optional bit-packed unpooled embedded link
 *   (`shc2_codec_kit::shlink`) + optional FHIR Bundle payload (RFC 8878 Zstd frame with the
 *   embedded 112 KiB `fhir112k.dict` dictionary, or raw UTF-8 JSON when `flags & 0x04`).
 *   Exact UTF-8 JSON pass-through with no numeric quantization or terminology hydration.
 * - Derived artifacts: none (optional encoder-side `prepareBundle` rewrites internal entry
 *   `fullUrl` and `Reference.reference` values to `resource:N` unless `preserveIds: true`)
 * - Entry type: `FhirGenericInput`; decoded output type: `FhirGenericOutput` (bare
 *   `FhirBundle` when only `bundle` was encoded, `{ shlink }` when only `shlink` was encoded,
 *   or `{ bundle, shlink }` when both were encoded)
 * - Specifications: [`FORMAT.md`](./FORMAT.md) (wire layout) and [`MAPPING.md`](./MAPPING.md) (FHIR mapping)
 *
 * Conventions
 * - Pass-through open schema: Unlike closed-model codecs, `FhirBundle` is an open FHIR JSON
 *   object—any valid FHIR properties, extensions, narratives, and contained resources pass
 *   through unchanged. The WASM decoder validates UTF-8, strict RFC 8259 JSON syntax,
 *   `MAX_JSON_DEPTH = 128`, `MAX_OUTPUT_BYTES = 16 MiB` (16,777,216 bytes), and root
 *   `"resourceType": "Bundle"` + `"entry": [...]`.
 * - Closed embedded link schema: The `shlink` object is closed and accepts only the five fields
 *   declared on `ShlPayload`; unknown keys are rejected by `shc2_codec_kit::shlink`.
 * - Absence vs explicit values: Omitting `bundle` or `shlink` omits that section on the wire
 *   (at least one MUST be present). Inside `shlink`, omitting `exp`, `flag`, or `label` clears
 *   its wire presence bit and omits that key on decode.
 * - Reference normalization: By default (`preserveIds: false`), `prepareBundle` assigns
 *   `entry[i].fullUrl = "resource:" + i`, removes top-level `entry[i].resource.id` (preserving
 *   `contained[].id`), and rewrites internal `Reference.reference` values to `"resource:N"`.
 *   Pass `preserveIds: true` to opt out (permitted because `preserveOriginalIds: true`).
 * - Compression bounds: Zstd frames are bounded on decode to `MAX_WINDOW_BYTES = 4 MiB`,
 *   `MAX_BLOCKS = 4,096`, and `MAX_OUTPUT_BYTES = 16 MiB`.
 * - Tags: `@minimum` / `@maximum` bound numbers inclusively; `@minItems` / `@maxItems` bound
 *   arrays; `@maxLength` bounds strings in **UTF-8 bytes** (exact byte length for fixed-size
 *   tokens such as `Base64UrlKey`).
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
 *   },
 *   "shlink": {
 *     "url": "https://shl.example.org/m/9f8e7d6c5b4a3210",
 *     "key": "dGVzdC1zaGxpbmtzLTMyLWJ5dGUta2V5LXZhbHVlLTA",
 *     "flag": "L",
 *     "label": "Patient Summary Link"
 *   }
 * }
 * ```
 */

/* ── Top-level record ── */

/**
 * Root input accepted by `encodeGenericCard()` and `encodeGenericWire()`:
 * either a bare FHIR `Bundle` (shorthand for `{ bundle }`) or a card-contents envelope
 * carrying `bundle`, `shlink`, or both.
 *
 * Cross-field rule: At least one of `bundle` or `shlink` MUST be provided; passing `{}` is rejected.
 */
export type FhirGenericInput = FhirBundle | FhirGenericEnvelope;

/**
 * Card-contents envelope carrying an optional FHIR `Bundle` and/or an optional embedded
 * SMART Health Link (`shlink`).
 *
 * Cross-field rule: At least one of `bundle` or `shlink` MUST be present.
 */
export interface FhirGenericEnvelope {
  /**
   * Optional FHIR Bundle (R4, R4B, R5, or R6). Sets wire header bit `0x01` (`has_bundle`).
   * Omitted: encodes a link-only card (`flags = 0x02`); `shlink` MUST then be present.
   */
  bundle?: FhirBundle;
  /**
   * Optional embedded SMART Health Link (`shlink`). Sets wire header bit `0x02` (`has_shlink`).
   * Omitted: encodes a Bundle-only card (`flags = 0x01` or `0x05`); `bundle` MUST then be present.
   */
  shlink?: ShlPayload;
}

/**
 * Decoded card-contents JSON emitted by `fhir-generic.wasm` (`shc_decode`, CODEC-ABI v0.2):
 * - Bare `FhirBundle` when `has_bundle == 1` and `has_shlink == 0` (`flags = 0x01` or `0x05`)
 * - `{ shlink }` when `has_bundle == 0` and `has_shlink == 1` (`flags = 0x02`)
 * - `{ bundle, shlink }` when `has_bundle == 1` and `has_shlink == 1` (`flags = 0x03` or `0x07`)
 */
export type FhirGenericOutput =
  | FhirBundle
  | {
      /** Decoded embedded SMART Health Link from a link-only card (`flags = 0x02`). */
      shlink: ShlPayload;
    }
  | {
      /** Decoded FHIR Bundle from a summary-with-link card (`flags = 0x03` or `0x07`). */
      bundle: FhirBundle;
      /** Decoded embedded SMART Health Link accompanying `bundle`. */
      shlink: ShlPayload;
    };

/* ── Clinical payload structures ── */

/**
 * Any FHIR `Bundle` across FHIR R4, R4B, R5, or R6.
 *
 * Open pass-through object: every JSON property encoded into the Bundle is returned verbatim
 * on decode. The WASM decoder requires root `"resourceType": "Bundle"` and `"entry": [...]`,
 * valid UTF-8, strict RFC 8259 syntax, nesting depth `<= 128`, and serialized size `<= 16 MiB`.
 */
export interface FhirBundle {
  /** Required FHIR resource type discriminator; MUST be the exact string `"Bundle"`. */
  resourceType: "Bundle";
  /**
   * FHIR `Bundle.type` (e.g. `"collection"`, `"document"`, `"searchset"`, `"transaction"`).
   * Preserved verbatim on decode (`bundleType: "any"`). Omitted: not emitted.
   */
  type?: string;
  /**
   * Optional logical resource id (`Bundle.id`). Preserved verbatim by `prepareBundle`
   * (only `entry[i].resource.id` is stripped when `preserveIds: false`). Omitted: not emitted.
   */
  id?: string;
  /** Optional FHIR `Bundle.meta` metadata object (profiles, tags, security labels, `lastUpdated`). */
  meta?: Record<string, unknown>;
  /** Optional persistent business identifier (`Bundle.identifier`). */
  identifier?: Record<string, unknown>;
  /**
   * Optional assembly timestamp (`Bundle.timestamp`, FHIR `instant`).
   * @example "2026-03-10T14:30:00Z"
   */
  timestamp?: string;
  /**
   * Optional total match count (`Bundle.total`, FHIR `unsignedInt`, used on `"searchset"` / `"history"` Bundles).
   * @minimum 0
   */
  total?: number;
  /** Optional series of links related to this Bundle (`Bundle.link`). Preserved untouched by `prepareBundle`. */
  link?: FhirBundleLink[];
  /**
   * Required FHIR `Bundle.entry` array. Each entry with a `resource` has its `fullUrl` rewritten
   * to `"resource:" + i` and its top-level `resource.id` removed by `prepareBundle` unless
   * `preserveIds: true`.
   */
  entry: FhirBundleEntry[];
  /**
   * Optional digital signature (`Bundle.signature`). Internal `Reference.reference` values inside
   * `signature` are rewritten to `"resource:N"` by `prepareBundle` unless `preserveIds: true`.
   */
  signature?: Record<string, unknown>;
  /** Open FHIR pass-through: any additional FHIR R4/R4B/R5/R6 `Bundle` elements or extensions. */
  [key: string]: unknown;
}

/** One link relation entry in `Bundle.link`. */
export interface FhirBundleLink {
  /** Link relation code (e.g. `"self"`, `"next"`, `"previous"`). Maps to `Bundle.link.relation`. */
  relation: string;
  /** Target URI for the link relation. Maps to `Bundle.link.url`. */
  url: string;
}

/** One entry in `Bundle.entry`. Open object preserving `search`, `request`, `response`, and extensions. */
export interface FhirBundleEntry {
  /**
   * Entry URI (`Bundle.entry.fullUrl`). Rewritten to `"resource:" + i` by `prepareBundle` when
   * `preserveIds: false` (default) and `resource` is present.
   * @example "resource:0"
   */
  fullUrl?: string;
  /**
   * Contained FHIR resource (`Bundle.entry.resource`). Internal `Reference.reference` values
   * anywhere inside the resource tree are rewritten to `"resource:N"` by `prepareBundle` unless
   * `preserveIds: true`.
   */
  resource?: FhirResource;
  /** Open FHIR pass-through: any additional `Bundle.entry` elements (e.g. `link`, `search`, `request`, `response`). */
  [key: string]: unknown;
}

/** Any FHIR resource inside `Bundle.entry[].resource`. */
export interface FhirResource {
  /** FHIR resource type name (e.g. `"Patient"`, `"Immunization"`, `"Observation"`, `"Composition"`). */
  resourceType: string;
  /**
   * Optional logical id (`Resource.id`). Stripped at the top level of `Bundle.entry[].resource`
   * by `prepareBundle` when `preserveIds: false` (nested `contained[].id` values are never removed).
   */
  id?: string;
  /** Open FHIR pass-through: any additional elements, modifiers, or extensions of this resource. */
  [key: string]: unknown;
}

/* ── Embedded SMART Health Link ── */

/**
 * Embedded SMART Health Link (`shlink`) payload carried in the optional bit-packed link section
 * (`shc2_codec_kit::shlink`, unpooled bit-packed form, zero-padded to a byte boundary).
 *
 * Emits canonical minified JSON on decode with fixed key order:
 * `{"url":"...","key":"..."[,"exp":...][,"flag":"..."][,"label":"..."]}`.
 */
export interface ShlPayload {
  /**
   * Manifest URL for the SMART Health Link (`1..=512` UTF-8 bytes).
   * URLs beginning with `"https://"` set the 1-bit `is_https` wire flag and store only the
   * remainder (`1..=504` UTF-8 bytes; bare `"https://"` with empty remainder is rejected).
   * Non-HTTPS schemes are stored verbatim.
   * @maxLength 512
   * @example "https://shl.example.org/m/9f8e7d6c5b4a3210"
   */
  url: string;
  /**
   * Exact 43-character unpadded base64url encoding of the 32-byte (256-bit) AES-256-GCM
   * decryption key. Encoded as 32 raw bytes on the wire and hydrated canonically on decode.
   * Trailing unused bits of character 42 MUST be zero (`val & 0x03 === 0`).
   */
  key: Base64UrlKey;
  /**
   * Optional link expiration timestamp in whole UNIX epoch seconds (unsigned 64-bit integer,
   * canonical ULEB128 on the wire). Omitted: no expiration (`has_exp = 0`, key omitted on decode).
   * @minimum 0
   * @example 1893456000
   */
  exp?: UnixEpochSeconds;
  /**
   * Optional SMART Health Link flags (`1..=16` UTF-8 bytes when present; empty string rejected).
   * Common values `"L"` (long-term), `"P"` (passcode-required), and `"LP"` pack into a 2-bit
   * wire tag; any other non-empty flag string up to 16 UTF-8 bytes uses the 2-bit custom escape.
   * Omitted: `has_flag = 0` (key omitted on decode).
   * @maxLength 16
   * @example "L"
   * @example "LP"
   */
  flag?: string;
  /**
   * Optional human-readable link label (`1..=128` UTF-8 bytes when present; empty string rejected).
   * Omitted: `has_label = 0` (key omitted on decode).
   * @maxLength 128
   * @example "Patient Summary Link"
   */
  label?: string;
}

/* ── Shared scalar, date & code aliases ── */

/**
 * Canonical 43-character unpadded base64url string (`[A-Za-z0-9_-]{43}`) representing 32 raw
 * key bytes (256 bits) with zero trailing padding bits in character 42.
 * @maxLength 43
 * @example "dGVzdC1zaGxpbmtzLTMyLWJ5dGUta2V5LXZhbHVlLTA"
 */
export type Base64UrlKey = string;

/**
 * Non-negative integer timestamp in seconds since the Unix epoch (`1970-01-01T00:00:00Z`),
 * encoded on the wire as canonical ULEB128 (`0..=2^53-1` safe in JS, `u64` in Rust).
 * @minimum 0
 * @example 1893456000
 */
export type UnixEpochSeconds = number;

/* ── Helper, derived & host types (not part of codec input) ── */

/**
 * Options for `prepareBundle()` in `prepare.ts`.
 * Host/encoder API helper — NOT part of the `FhirGenericInput` JSON input model.
 */
export interface PrepareOptions {
  /**
   * Opt out of internal `resource:N` reference normalization.
   * - `false` (default): assigns `entry[i].fullUrl = "resource:" + i`, removes top-level
   *   `entry[i].resource.id`, and rewrites internal `Reference.reference` values to `"resource:N"`.
   * - `true`: deep-clones the Bundle with zero mutations to `fullUrl`, `id`, or `reference`.
   */
  preserveIds?: boolean;
}

/**
 * Summary metrics returned by `prepareBundle()` in `prepare.ts` (all zeros when
 * `preserveIds: true` or when encoding a link-only card with no `bundle`).
 * Host/encoder output helper — NOT part of the `FhirGenericInput` JSON input model.
 */
export interface PrepareStats {
  /** Number of `Bundle.entry` items whose `fullUrl` was rewritten to `"resource:N"`. */
  rewrittenEntries: number;
  /** Number of internal `Reference.reference` strings rewritten to `"resource:N"`. */
  rewrittenRefs: number;
  /** Number of top-level `Bundle.entry[].resource.id` properties removed. */
  strippedIds: number;
  /** UTF-16 JSON string length reduction achieved by `prepareBundle()` (may be negative if `fullUrl` was added). */
  savedBytes: number;
}

/**
 * Options for `encodeGenericCard()` (`encode.ts`) and `encodeGenericWire()` (`wire.ts`).
 * Host/encoder API helper — NOT part of the `FhirGenericInput` JSON input model.
 */
export interface EncodeOptions extends PrepareOptions {
  /**
   * Bundle payload compression mode:
   * - `"zstd"`: RFC 8878 Zstd frame using the embedded 112 KiB multi-version FHIR dictionary
   *   (`fhir112k.dict`), omitting `dict_id`, `checksum`, and `content_size` for minimal framing
   *   (default in `encodeGenericCard()`).
   * - `"none"`: raw uncompressed UTF-8 JSON (`flags |= 0x04`), zero external dependencies
   *   (default in browser-safe `encodeGenericWire()`).
   */
  compress?: "zstd" | "none";
  /**
   * Zstd compression level used by `encodeGenericCard()` when `compress === "zstd"` (default: `19`).
   * @minimum 1
   * @maximum 22
   */
  level?: number;
  /** Optional custom Zstd compressor callback for browser or custom runtimes when `compress === "zstd"`. */
  zstdCompress?: (data: Uint8Array, dictionary: Uint8Array) => Uint8Array;
  /** Optional explicit dictionary bytes (defaults to `codecs/fhir-generic/fhir112k.dict` in `encode.ts`). */
  dictionary?: Uint8Array;
}

/**
 * Output returned by `encodeGenericCard()` and `encodeGenericWire()`.
 * Host/encoder output helper — NOT part of the `FhirGenericInput` JSON input model.
 */
export interface EncodeResult {
  /** Binary wire payload ready for SHC2 card packing or direct `fhir-generic.wasm` decoding. */
  payload: Uint8Array;
  /**
   * Wire header flags byte:
   * - `0x01`: Zstd-compressed Bundle only
   * - `0x02`: embedded SMART Health Link only
   * - `0x03`: embedded SMART Health Link + Zstd-compressed Bundle
   * - `0x05`: raw uncompressed UTF-8 Bundle only
   * - `0x07`: embedded SMART Health Link + raw uncompressed UTF-8 Bundle
   */
  flags: number;
  /** Metrics from `prepareBundle()` (all zeros when `preserveIds: true` or link-only). */
  prepareStats: PrepareStats;
  /** Minified UTF-8 JSON byte length of the prepared Bundle (`0` for link-only cards). */
  bundleJsonBytes: number;
  /** Wire byte length of the Bundle section (`0` for link-only cards). */
  bundleWireBytes: number;
  /** Wire byte length of the byte-aligned bit-packed embedded link section (`0` for Bundle-only cards). */
  shlinkWireBytes: number;
}
