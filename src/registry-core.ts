// Browser- and Bun-safe registry validation and resolution helpers (zero Node.js imports).
import {
  isReservedHashCodecId,
  RESERVED_HASH_CODEC_ID_MAX,
  RESERVED_HASH_CODEC_ID_MIN,
  type CodecRef,
} from "./card.ts";
import { hex } from "./encoding.ts";
import { sha256 } from "./host.ts";

export const SHA256_HEX_RE = /^[0-9a-f]{64}$/;
const DIGEST_ALG_RE = /^[a-z0-9][a-z0-9-]{1,31}$/;
const DIGEST_HEX_RE = /^[0-9a-f]{64,}$/;
const KNOWN_DIGEST_HEX_LEN: Record<string, number> = {
  sha256: 64,
  "sha3-256": 64,
  "blake3-256": 64,
  sha384: 96,
  "sha3-384": 96,
  sha512: 128,
  "sha3-512": 128,
};

export interface RegistryEntry {
  id: number;
  name: string;
  /** True for envelope-level built-in codecs (such as `id: 1`, `raw`) that require zero WASM. */
  builtin?: boolean;
  /** Relative path to the WASM module (required unless `builtin: true`). */
  module?: string;
  /** Mandatory pinned SHA-256 of the module bytes (64 lowercase hex characters; required unless `builtin: true`). */
  sha256?: string;
  /** Optional multi-algorithm digest pins (e.g., `{ sha256, "sha3-256", "blake3-256" }`). */
  digests?: Record<string, string>;
  canonical?: boolean;
  format?: string;
  summary: string;
}

/** Alias for `RegistryEntry`. */
export type CodecEntry = RegistryEntry;

export interface RegisteredCodec extends RegistryEntry {
  wasm: Uint8Array;
}

/** Validates a raw `registry.json` codec entry, requiring a 64-char lowercase hex `sha256` pin for all WASM codecs. */
export function validateRegistryEntry(raw: unknown): RegistryEntry {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("invalid registry entry: expected an object");
  }
  const c = raw as Record<string, unknown>;
  if (typeof c.id !== "number" || !Number.isInteger(c.id) || c.id < 1) {
    throw new Error(`invalid registry entry id: ${String(c.id)}`);
  }
  if (isReservedHashCodecId(c.id)) {
    throw new Error(
      `codec id ${c.id} is reserved for future hash-addressed algorithms (${RESERVED_HASH_CODEC_ID_MIN}..${RESERVED_HASH_CODEC_ID_MAX})`,
    );
  }
  if (typeof c.name !== "string" || c.name.length === 0) {
    throw new Error(`codec ${c.id}: missing required name`);
  }
  if (c.builtin !== undefined && typeof c.builtin !== "boolean") {
    throw new Error(`codec ${c.id} (${c.name}): builtin must be a boolean`);
  }
  if (!c.builtin) {
    if (typeof c.module !== "string" || c.module.length === 0) {
      throw new Error(`codec ${c.id} (${c.name}): missing required module path`);
    }
    if (typeof c.sha256 !== "string" || !SHA256_HEX_RE.test(c.sha256)) {
      throw new Error(
        `codec ${c.id} (${c.name}): missing or invalid sha256 pin (expected 64 lowercase hex characters)`,
      );
    }
  } else {
    if (c.module !== undefined && (typeof c.module !== "string" || c.module.length === 0)) {
      throw new Error(`codec ${c.id} (${c.name}): optional module path must be a non-empty string`);
    }
    if (c.sha256 !== undefined && (typeof c.sha256 !== "string" || !SHA256_HEX_RE.test(c.sha256))) {
      throw new Error(`codec ${c.id} (${c.name}): optional sha256 pin must be 64 lowercase hex characters`);
    }
  }
  if (c.digests !== undefined) {
    if (!c.digests || typeof c.digests !== "object" || Array.isArray(c.digests)) {
      throw new Error(`codec ${c.id} (${c.name}): digests must be a plain object`);
    }
    for (const [alg, digestVal] of Object.entries(c.digests as Record<string, unknown>)) {
      if (!DIGEST_ALG_RE.test(alg)) {
        throw new Error(`codec ${c.id} (${c.name}): invalid digest algorithm name "${alg}"`);
      }
      if (typeof digestVal !== "string" || !DIGEST_HEX_RE.test(digestVal) || digestVal.length % 2 !== 0) {
        throw new Error(
          `codec ${c.id} (${c.name}): invalid digest for "${alg}" (expected even-length lowercase hex >= 64 chars)`,
        );
      }
      const expectedLen = KNOWN_DIGEST_HEX_LEN[alg];
      if (expectedLen !== undefined && digestVal.length !== expectedLen) {
        throw new Error(
          `codec ${c.id} (${c.name}): invalid "${alg}" digest length (expected ${expectedLen} hex chars, got ${digestVal.length})`,
        );
      }
    }
  }
  return c as unknown as RegistryEntry;
}

/** Verifies module bytes against an expected 64-char lowercase hex SHA-256 digest. */
export async function verifyModuleSha256(
  bytes: Uint8Array,
  expectedSha256: string,
  label?: string,
): Promise<string> {
  if (!SHA256_HEX_RE.test(expectedSha256)) {
    throw new Error(
      `${label ? `${label}: ` : ""}invalid expected sha256 pin (expected 64 lowercase hex characters)`,
    );
  }
  const actual = hex(await sha256(bytes));
  if (actual !== expectedSha256) {
    throw new Error(
      `${label ? `${label}: ` : ""}module does not match the registered sha256 pin (expected ${expectedSha256}, got ${actual})`,
    );
  }
  return actual;
}

export async function resolve(registry: RegisteredCodec[], ref: CodecRef): Promise<RegisteredCodec> {
  const found =
    "id" in ref
      ? registry.find((c) => c.id === ref.id)
      : registry.find((c) => c.sha256 === hex(ref.sha256));
  if (!found) {
    throw new Error(
      "id" in ref
        ? `codec ${ref.id} is not in the registry`
        : "codec named by hash is not available; a host would fetch it and check the hash",
    );
  }
  if (found.builtin) {
    return found;
  }
  const expectedPin = "id" in ref ? found.sha256 : hex(ref.sha256);
  await verifyModuleSha256(found.wasm, found.sha256!, `codec ${found.id} (${found.name})`);
  if (expectedPin !== found.sha256) {
    throw new Error(`codec ${found.id} (${found.name}): requested hash does not match registered pin`);
  }
  return found;
}
