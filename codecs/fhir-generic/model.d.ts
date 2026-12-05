/**
 * Input and output model types for Codec #1 (`0x01`, `fhir-generic`).
 *
 * `fhir-generic` is a FHIR-version-agnostic (R4 / R4B / R5 / R6) generic FHIR Bundle +
 * optional `1A` SMART Health Link (`shlink`) codec backed by Zstd + a 112 KiB multi-version
 * FHIR dictionary and a deep `resource:#` reference rewrite engine.
 */

export interface ShlPayload {
  /** HTTPS (or other scheme) manifest URL for the SMART Health Link. */
  url: string;
  /** 43-character unpadded base64url-encoded 256-bit AES-GCM key. */
  key: string;
  /** Optional UNIX epoch expiration timestamp in seconds. */
  exp?: number;
  /** Optional SHL flags (e.g. `"L"`, `"P"`, `"LP"`). */
  flag?: string;
  /** Optional human-readable label (<= 128 UTF-8 bytes). */
  label?: string;
}

/**
 * Any FHIR Bundle (R4, R4B, R5, or R6).
 */
export interface FhirBundle {
  resourceType: "Bundle";
  type?: string;
  id?: string;
  meta?: Record<string, unknown>;
  identifier?: Record<string, unknown>;
  timestamp?: string;
  total?: number;
  link?: Array<{ relation: string; url: string }>;
  entry: Array<{
    fullUrl?: string;
    resource?: {
      resourceType: string;
      id?: string;
      [key: string]: unknown;
    };
    [key: string]: unknown;
  }>;
  signature?: Record<string, unknown>;
  [key: string]: unknown;
}

/**
 * Codec #1 input shape (`1A` target envelope or bare FHIR Bundle).
 * At least one of `bundle` or `shlink` must be provided.
 */
export type FhirGenericInput =
  | FhirBundle
  | {
      bundle?: FhirBundle;
      shlink?: ShlPayload;
    };

/**
 * Codec #1 decoded output shape (CODEC-ABI v0.2):
 *  - Bare FHIR Bundle when only `bundle` was encoded
 *  - `{ shlink }` when only `shlink` was encoded
 *  - `{ bundle, shlink }` when both were encoded
 */
export type FhirGenericOutput =
  | FhirBundle
  | { shlink: ShlPayload }
  | { bundle: FhirBundle; shlink: ShlPayload };

export interface PrepareOptions {
  /** Preserve original `fullUrl`, `resource.id`, and `Reference.reference` values (default: false). */
  preserveIds?: boolean;
}

export interface PrepareStats {
  rewrittenEntries: number;
  rewrittenRefs: number;
  strippedIds: number;
  savedBytes: number;
}

export interface EncodeOptions extends PrepareOptions {
  /**
   * Compression mode:
   *  - `"zstd"` (default in Bun/Node): Zstd level 19 with the embedded 112 KiB multi-version FHIR dictionary.
   *  - `"none"`: Uncompressed UTF-8 JSON (`flags |= 0x04`), works in any browser with zero dependencies.
   */
  compress?: "zstd" | "none";
  /** Zstd compression level when `compress === "zstd"` (default: 19). */
  level?: number;
  /** Optional custom Zstd compressor callback for browser/custom runtimes. */
  zstdCompress?: (data: Uint8Array, dictionary: Uint8Array) => Uint8Array;
  /** Optional explicit dictionary bytes (defaults to `codecs/fhir-generic/fhir112k.dict` in Bun/Node). */
  dictionary?: Uint8Array;
}

export interface EncodeResult {
  /** Compact binary payload ready to pass to `pack(1, payload)` or `runCodec(wasm, payload)`. */
  payload: Uint8Array;
  /** Wire header flags byte (`0x01` bundle, `0x02` shlink, `0x04` raw uncompressed). */
  flags: number;
  /** Statistics from `prepareBundle()` (all zeros when `preserveIds: true` or no bundle). */
  prepareStats: PrepareStats;
  /** Minified UTF-8 JSON byte length of the prepared bundle (0 if shlink-only). */
  bundleJsonBytes: number;
  /** Byte length of the bundle portion on the wire (0 if shlink-only). */
  bundleWireBytes: number;
  /** Byte length of the bit-packed SHLink portion on the wire (0 if bundle-only). */
  shlinkWireBytes: number;
}
