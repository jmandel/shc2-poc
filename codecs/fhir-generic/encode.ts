/**
 * TypeScript encoder for Codec #1 (`0x01`, `fhir-generic`).
 *
 * Uses Bun/Node's native `node:zlib.zstdCompressSync` at level 19 with the trained 112 KiB
 * multi-version FHIR dictionary (`fhir112k.dict`), omitting dict_id, checksum, and content_size
 * from the Zstd frame header for minimal QR payload size.
 *
 * Also supports `compress: "none"` (raw UTF-8 JSON, `flags |= 0x04`) and `preserveIds: true`
 * (opt-out of default `resource:#` reference rewriting).
 */

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import * as zlib from "node:zlib";
import { encodeGenericWire, encodeShlinkBits, FLAG_HAS_BUNDLE, FLAG_HAS_SHLINK, FLAG_RAW_UNCOMPRESSED } from "./wire.ts";
import { prepareBundle } from "./prepare.ts";
import type { EncodeOptions, EncodeResult, FhirGenericInput } from "./model.d.ts";

export { encodeGenericWire, encodeShlinkBits, prepareBundle, FLAG_HAS_BUNDLE, FLAG_HAS_SHLINK, FLAG_RAW_UNCOMPRESSED };

const HERE = dirname(fileURLToPath(import.meta.url));
const DEFAULT_DICT_PATH = join(HERE, "fhir112k.dict");

let cachedDict: Uint8Array | null = null;

/** Load and cache the committed 112 KiB multi-version FHIR Zstd dictionary. */
export function loadFhirDict(dictPath: string = DEFAULT_DICT_PATH): Uint8Array {
  if (dictPath === DEFAULT_DICT_PATH && cachedDict) {
    return cachedDict;
  }
  const bytes = new Uint8Array(readFileSync(dictPath));
  if (dictPath === DEFAULT_DICT_PATH) {
    cachedDict = bytes;
  }
  return bytes;
}

/**
 * Compress bytes with Zstd using the 112 KiB FHIR dictionary and minimal framing
 * (`dictIDFlag=0`, `checksumFlag=0`, `contentSizeFlag=0`).
 */
export function zstdCompressWithFhirDict(
  data: Uint8Array,
  dictionary: Uint8Array = loadFhirDict(),
  level = 19,
): Uint8Array {
  const c = zlib.constants as Record<string, number>;
  const compressed: Buffer = (zlib as any).zstdCompressSync(data, {
    dictionary,
    params: {
      [c.ZSTD_c_compressionLevel!]: level,
      [c.ZSTD_c_contentSizeFlag!]: 0,
      [c.ZSTD_c_checksumFlag!]: 0,
      [c.ZSTD_c_dictIDFlag!]: 0,
    },
  });
  return new Uint8Array(compressed.buffer, compressed.byteOffset, compressed.byteLength);
}

/**
 * Encode a FHIR Bundle (R4/R4B/R5/R6) and/or `1A` SMART Health Link into Codec #1 binary payload
 * plus full encoding & `prepareBundle()` metrics.
 *
 * Defaults:
 *  - `preserveIds: false` (deep `resource:#` rewriting ON)
 *  - `compress: "zstd"` (level 19 w/ embedded 112 KiB multi-version FHIR dictionary)
 */
export function encodeGenericCard(input: FhirGenericInput, opts?: EncodeOptions): EncodeResult {
  const compress = opts?.compress ?? "zstd";
  const level = opts?.level ?? 19;

  if (compress === "zstd") {
    const dictionary = opts?.dictionary ?? loadFhirDict();
    const zstdCompress =
      opts?.zstdCompress ?? ((data: Uint8Array, dict: Uint8Array) => zstdCompressWithFhirDict(data, dict, level));
    return encodeGenericWire(input, {
      ...opts,
      compress: "zstd",
      dictionary,
      zstdCompress,
    });
  }

  return encodeGenericWire(input, {
    ...opts,
    compress: "none",
  });
}

/** Convenience wrapper returning only the encoded `Uint8Array` payload. */
export function encodeGenericPayload(input: FhirGenericInput, opts?: EncodeOptions): Uint8Array {
  return encodeGenericCard(input, opts).payload;
}
