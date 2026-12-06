// SMART Health Links (SHL) JWE encryption/decryption and resolver.
// Zero Node-only imports: uses WebCrypto AES-256-GCM and CompressionStream/DecompressionStream("deflate-raw")
// so it runs identically in browsers and Bun.

import type { EmbeddedLink } from "./host.ts";
import { aes256GcmDecryptFallback } from "./aes-gcm.ts";

export type { EmbeddedLink };

/** Default host policy cap on raw DEFLATE inflation for SHL payloads (32 MiB; overridable via `maxInflateBytes`). */
export const DEFAULT_MAX_INFLATE_BYTES = 32 * 1024 * 1024;
/** Alias for `DEFAULT_MAX_INFLATE_BYTES`. */
export const MAX_SHL_INFLATE_BYTES = DEFAULT_MAX_INFLATE_BYTES;

export interface DecryptShlOptions {
  /** Host policy override: max inflated plaintext bytes for `zip: "DEF"` payloads (default: 32 MiB; pass Infinity to disable). */
  maxInflateBytes?: number;
}

export interface ShlJweDecrypted {
  plaintext: Uint8Array;
  contentType: string;
  /** Alias for `contentType` (kept for backward compatibility). */
  cty: string;
  header: Record<string, any>;
}

export interface ShlManifestFile {
  contentType: string;
  location?: string;
  embedded?: string;
}

export type ShlFile =
  | {
      kind: "shc2";
      contentType: "application/shc2";
      cardBytes: Uint8Array;
      jweHeader?: Record<string, unknown>;
      location?: string;
    }
  | {
      kind: "fhir";
      contentType: string;
      bundle: any;
      bytes: Uint8Array;
      jweHeader?: Record<string, unknown>;
      location?: string;
    }
  | {
      kind: "shc";
      contentType: string;
      jwses: string[];
      bytes: Uint8Array;
      jweHeader?: Record<string, unknown>;
      location?: string;
    }
  | {
      kind: "raw";
      contentType: string;
      bytes: Uint8Array;
      jweHeader?: Record<string, unknown>;
      location?: string;
    };

export interface ShlResolution {
  /** Ordered decrypted files resolved from the SHL (Direct `U`-flag GET or Manifest POST). */
  files: ShlFile[];
  /** Convenience view: raw `application/shc2` card payloads. */
  shc2Cards: Uint8Array[];
  /** Convenience view: parsed `application/fhir+json` FHIR Bundles. */
  fhirBundles: any[];
  /** Convenience view: legacy `.smart-health-card` JWS strings. */
  shcJwses: string[];
  /** Convenience view: every decrypted file's raw bytes, contentType, and JWE header. */
  rawFiles: {
    contentType: string;
    bytes: Uint8Array;
    jweHeader?: Record<string, unknown>;
    location?: string;
  }[];
}

export interface ResolveShlOptions {
  recipient?: string;
  passcode?: string;
  fetchFn?: typeof fetch;
  /** Override current Unix timestamp in seconds (for expiry tests). */
  now?: number;
  /** Host policy override: max inflated plaintext bytes for `zip: "DEF"` payloads (default: 32 MiB; pass Infinity to disable). */
  maxInflateBytes?: number;
  /** Allow insecure `http:` URLs for local development/testing (default: `false`; requires `https:`). */
  allowInsecureHttp?: boolean;
}

const enc = new TextEncoder();
const dec = new TextDecoder("utf-8", { fatal: true });

export function b64uEncode(bytes: Uint8Array): string {
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function b64uSextet(code: number): number {
  if (code >= 65 && code <= 90) return code - 65; // A-Z
  if (code >= 97 && code <= 122) return code - 97 + 26; // a-z
  if (code >= 48 && code <= 57) return code - 48 + 52; // 0-9
  if (code === 45) return 62; // -
  if (code === 95) return 63; // _
  return -1;
}

export function b64uDecode(str: string): Uint8Array {
  const rem = str.length % 4;
  if (rem === 1 || !/^[A-Za-z0-9_-]*$/.test(str)) {
    throw new Error("invalid base64url string");
  }
  if (rem === 2) {
    const lastVal = b64uSextet(str.charCodeAt(str.length - 1));
    if ((lastVal & 0x0f) !== 0) {
      throw new Error("invalid base64url string: non-zero trailing padding bits");
    }
  } else if (rem === 3) {
    const lastVal = b64uSextet(str.charCodeAt(str.length - 1));
    if ((lastVal & 0x03) !== 0) {
      throw new Error("invalid base64url string: non-zero trailing padding bits");
    }
  }
  const padLen = (4 - rem) % 4;
  const b64 = str.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat(padLen);
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function validateShlUrl(rawUrl: string, allowInsecureHttp: boolean, label: string): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`invalid ${label} URL: ${rawUrl}`);
  }
  const okScheme =
    parsed.protocol === "https:" || (allowInsecureHttp && parsed.protocol === "http:");
  if (!okScheme) {
    throw new Error(`${label} URL must use https: (got ${parsed.protocol})`);
  }
  if (parsed.username !== "" || parsed.password !== "") {
    throw new Error(`${label} URL must not contain userinfo credentials`);
  }
  return parsed.toString();
}

/** Raw DEFLATE compression (RFC 1951), browser and Bun compatible. */
export async function deflateRaw(bytes: Uint8Array): Promise<Uint8Array> {
  const cs = new CompressionStream("deflate-raw");
  const stream = new Blob([bytes]).stream().pipeThrough(cs);
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/**
 * Bounded raw DEFLATE decompression (RFC 1951), browser and Bun compatible.
 * Aborts streaming decompression immediately if output exceeds `maxBytes`
 * (default: `DEFAULT_MAX_INFLATE_BYTES` = 32 MiB; pass `Infinity` to disable).
 */
export async function inflateRaw(
  bytes: Uint8Array,
  maxBytes: number = DEFAULT_MAX_INFLATE_BYTES,
): Promise<Uint8Array> {
  const ds = new DecompressionStream("deflate-raw");
  const stream = new Blob([bytes]).stream().pipeThrough(ds);
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel("inflated payload exceeded limit").catch(() => {});
        throw new Error(`inflated SHL payload exceeds limit (${maxBytes} bytes)`);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.byteLength;
  }
  return out;
}

/** Encodes an `EmbeddedLink` as a `shlink:/...` URI (optionally prefixed with a viewer URL). */
export function encodeShlUri(shl: EmbeddedLink, viewerPrefix = ""): string {
  const encoded = b64uEncode(enc.encode(JSON.stringify(shl)));
  return `${viewerPrefix}shlink:/${encoded}`;
}

/** Decodes a `shlink:/...` URI (with or without a viewer URL prefix) into an `EmbeddedLink`. */
export function decodeShlUri(uri: string): EmbeddedLink {
  const idx = uri.indexOf("shlink:/");
  if (idx < 0) throw new Error('not a shlink:/ URI');
  const payloadStr = uri.slice(idx + "shlink:/".length);
  const parsed = JSON.parse(dec.decode(b64uDecode(payloadStr)));
  if (!parsed || typeof parsed !== "object" || typeof parsed.url !== "string" || typeof parsed.key !== "string") {
    throw new Error("malformed SHL payload: missing url or key");
  }
  return parsed as EmbeddedLink;
}

/**
 * Encrypts plaintext into a spec-compliant SMART Health Links compact JWE:
 * Protected header `{ alg: "dir", enc: "A256GCM", zip?: "DEF", cty }`, 96-bit IV, 128-bit auth tag.
 *
 * Defaults `compress` to `false` when `contentType === "application/shc2"` (already binary/compressed;
 * omits `"zip": "DEF"` from the JWE header) and `true` for other content types.
 */
export async function encryptShlJwe(
  plaintext: Uint8Array,
  keyBytes: Uint8Array,
  contentType: string,
  opts?: { compress?: boolean },
): Promise<string> {
  if (keyBytes.length !== 32) {
    throw new Error(`SHL JWE key must be 32 bytes (256 bits), got ${keyBytes.length}`);
  }
  const baseType = contentType.split(";")[0]!.trim().toLowerCase();
  const compress = opts?.compress ?? (baseType !== "application/shc2");
  const headerObj: Record<string, string> = compress
    ? { alg: "dir", enc: "A256GCM", zip: "DEF", cty: contentType }
    : { alg: "dir", enc: "A256GCM", cty: contentType };
  const protectedB64u = b64uEncode(enc.encode(JSON.stringify(headerObj)));
  const aad = enc.encode(protectedB64u);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const payload = compress ? await deflateRaw(plaintext) : plaintext;

  const aesKey = await crypto.subtle.importKey("raw", keyBytes, { name: "AES-GCM" }, false, ["encrypt"]);
  const sealed = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: "AES-GCM", iv, additionalData: aad, tagLength: 128 },
      aesKey,
      payload,
    ),
  );
  // WebCrypto AES-GCM appends the 16-byte authentication tag to the ciphertext.
  const ct = sealed.subarray(0, sealed.length - 16);
  const tag = sealed.subarray(sealed.length - 16);
  return `${protectedB64u}..${b64uEncode(iv)}.${b64uEncode(ct)}.${b64uEncode(tag)}`;
}

/**
 * Decrypts a SMART Health Links compact JWE (`alg: "dir", enc: "A256GCM"`, optional `zip: "DEF"`).
 * Rejects `zip: "DEF"` on `application/shc2` (cards are already compressed) and enforces
 * `opts.maxInflateBytes` (default: 32 MiB) when inflating `zip: "DEF"` payloads.
 */
export async function decryptShlJwe(
  jwe: string,
  keyBytes: Uint8Array,
  opts?: DecryptShlOptions,
): Promise<ShlJweDecrypted> {
  if (keyBytes.length !== 32) {
    throw new Error(`SHL JWE key must be 32 bytes (256 bits), got ${keyBytes.length}`);
  }
  const parts = jwe.trim().split(".");
  if (parts.length !== 5) {
    throw new Error(`invalid compact JWE: expected 5 dot-separated parts, got ${parts.length}`);
  }
  const [protectedB64u, encryptedKey, ivB64u, ctB64u, tagB64u] = parts as [string, string, string, string, string];
  if (encryptedKey !== "") {
    throw new Error('SHL JWE must use direct encryption (empty encrypted key with alg: "dir")');
  }

  let header: Record<string, any>;
  try {
    header = JSON.parse(dec.decode(b64uDecode(protectedB64u)));
  } catch (e) {
    throw new Error(`invalid JWE protected header: ${(e as Error).message}`);
  }
  if (header.alg !== "dir" || header.enc !== "A256GCM") {
    throw new Error(`unsupported SHL JWE parameters: alg=${header.alg}, enc=${header.enc}`);
  }
  if (header.zip !== undefined && header.zip !== "DEF") {
    throw new Error(`unsupported SHL JWE zip parameter: ${String(header.zip)}`);
  }

  const contentType = typeof header.cty === "string" ? header.cty : "application/octet-stream";
  const baseType = contentType.split(";")[0]!.trim().toLowerCase();
  if (header.zip === "DEF" && baseType === "application/shc2") {
    throw new Error("application/shc2 JWE must not use zip compression");
  }

  const iv = b64uDecode(ivB64u);
  const ct = b64uDecode(ctB64u);
  const tag = b64uDecode(tagB64u);
  if (iv.length !== 12 || tag.length !== 16) {
    throw new Error(`invalid AES-GCM IV (${iv.length} B) or tag (${tag.length} B) length`);
  }

  let raw: Uint8Array;
  try {
    if (globalThis.crypto?.subtle) {
      const combined = new Uint8Array(ct.length + tag.length);
      combined.set(ct, 0);
      combined.set(tag, ct.length);
      const aesKey = await crypto.subtle.importKey("raw", keyBytes, { name: "AES-GCM" }, false, ["decrypt"]);
      raw = new Uint8Array(
        await crypto.subtle.decrypt(
          { name: "AES-GCM", iv, additionalData: enc.encode(protectedB64u), tagLength: 128 },
          aesKey,
          combined,
        ),
      );
    } else {
      raw = aes256GcmDecryptFallback(keyBytes, iv, enc.encode(protectedB64u), ct, tag);
    }
  } catch {
    throw new Error("SHL JWE decryption failed: wrong key or tampered ciphertext");
  }

  const maxInflateBytes = opts?.maxInflateBytes ?? DEFAULT_MAX_INFLATE_BYTES;
  const plaintext = header.zip === "DEF" ? await inflateRaw(raw, maxInflateBytes) : raw;
  return { plaintext, contentType, cty: contentType, header };
}

function classifyFile(
  contentType: string,
  bytes: Uint8Array,
  jweHeader: Record<string, unknown>,
  location: string | undefined,
  out: ShlResolution,
): void {
  const locMeta = location !== undefined ? { location } : {};
  out.rawFiles.push({ contentType, bytes, jweHeader, ...locMeta });
  const baseType = contentType.split(";")[0]!.trim().toLowerCase();
  if (baseType === "application/shc2") {
    out.shc2Cards.push(bytes);
    out.files.push({
      kind: "shc2",
      contentType: "application/shc2",
      cardBytes: bytes,
      jweHeader,
      ...locMeta,
    });
  } else if (baseType === "application/fhir+json") {
    const parsed = JSON.parse(dec.decode(bytes));
    if (parsed?.resourceType === "Bundle") {
      out.fhirBundles.push(parsed);
      out.files.push({
        kind: "fhir",
        contentType,
        bundle: parsed,
        bytes,
        jweHeader,
        ...locMeta,
      });
    } else {
      out.files.push({ kind: "raw", contentType, bytes, jweHeader, ...locMeta });
    }
  } else if (baseType === "application/smart-health-card") {
    const text = dec.decode(bytes).trim();
    const jwses: string[] = [];
    if (text.startsWith("{")) {
      const parsed = JSON.parse(text);
      if (Array.isArray(parsed?.verifiableCredential)) {
        for (const vc of parsed.verifiableCredential) {
          if (typeof vc === "string") {
            jwses.push(vc);
            out.shcJwses.push(vc);
          }
        }
      }
    } else if (text.split(".").length === 3) {
      jwses.push(text);
      out.shcJwses.push(text);
    }
    out.files.push({ kind: "shc", contentType, jwses, bytes, jweHeader, ...locMeta });
  } else {
    out.files.push({ kind: "raw", contentType, bytes, jweHeader, ...locMeta });
  }
}

/**
 * Resolves a SMART Health Link (both `U`-flag direct GET and manifest POST modes),
 * decrypts all JWE payloads, and classifies `application/shc2` cards, FHIR Bundles,
 * legacy `.smart-health-card` JWSes, and raw files while preserving manifest order.
 *
 * In manifest mode, each manifest entry's `contentType` takes precedence over the
 * JWE header's `cty` when present (falling back to `decrypted.contentType` when absent).
 */
export async function resolveShl(
  shl: EmbeddedLink,
  opts?: ResolveShlOptions,
): Promise<ShlResolution> {
  const now = opts?.now ?? Math.floor(Date.now() / 1000);
  if (shl.exp !== undefined && now > shl.exp) {
    throw new Error(`SMART Health Link expired at ${shl.exp}`);
  }
  const keyBytes = b64uDecode(shl.key);
  if (keyBytes.length !== 32) {
    throw new Error(`SHL key must decode to 32 bytes, got ${keyBytes.length}`);
  }
  const flags = shl.flag ?? "";
  if (flags.includes("P") && !opts?.passcode) {
    throw new Error("SMART Health Link requires a passcode");
  }

  const allowInsecureHttp = opts?.allowInsecureHttp ?? false;
  validateShlUrl(shl.url, allowInsecureHttp, "SHL");

  const fetchImpl = opts?.fetchFn ?? fetch;
  const recipient = opts?.recipient ?? "SMART Health Cards Viewer";
  const decryptOpts: DecryptShlOptions | undefined =
    opts?.maxInflateBytes !== undefined ? { maxInflateBytes: opts.maxInflateBytes } : undefined;
  const out: ShlResolution = { files: [], shc2Cards: [], fhirBundles: [], shcJwses: [], rawFiles: [] };

  if (flags.includes("U")) {
    const sep = shl.url.includes("?") ? "&" : "?";
    const directUrl = `${shl.url}${sep}recipient=${encodeURIComponent(recipient)}`;
    const res = await fetchImpl(directUrl, { method: "GET" });
    if (!res.ok) {
      throw new Error(`SHL direct fetch failed: HTTP ${res.status}`);
    }
    const jwe = await res.text();
    const decrypted = await decryptShlJwe(jwe, keyBytes, decryptOpts);
    classifyFile(decrypted.contentType, decrypted.plaintext, decrypted.header, shl.url, out);
    return out;
  }

  // Manifest POST mode.
  const body: Record<string, string> = { recipient };
  if (opts?.passcode) body.passcode = opts.passcode;

  const manifestRes = await fetchImpl(shl.url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!manifestRes.ok) {
    throw new Error(`SHL manifest request failed: HTTP ${manifestRes.status}`);
  }
  const manifest = (await manifestRes.json()) as { files?: ShlManifestFile[] };
  if (!manifest || !Array.isArray(manifest.files)) {
    throw new Error("SHL manifest missing files array");
  }

  for (const entry of manifest.files) {
    let jwe: string;
    let fileLocation: string | undefined;
    if (typeof entry.embedded === "string" && entry.embedded.length > 0) {
      jwe = entry.embedded;
    } else if (typeof entry.location === "string" && entry.location.length > 0) {
      let resolved: string;
      try {
        resolved = new URL(entry.location, shl.url).toString();
      } catch {
        throw new Error(`invalid SHL manifest entry location URL: ${entry.location}`);
      }
      fileLocation = validateShlUrl(resolved, allowInsecureHttp, "SHL manifest entry location");
      const fileRes = await fetchImpl(fileLocation, { method: "GET" });
      if (!fileRes.ok) {
        throw new Error(`SHL file fetch failed (${entry.location}): HTTP ${fileRes.status}`);
      }
      jwe = await fileRes.text();
    } else {
      throw new Error("SHL manifest entry has neither embedded nor location");
    }

    const decrypted = await decryptShlJwe(jwe, keyBytes, decryptOpts);
    // Manifest entry contentType takes precedence over JWE cty per spec/linked-records.md.
    const contentType = entry.contentType || decrypted.contentType;
    if (
      decrypted.header.zip === "DEF" &&
      contentType.split(";")[0]!.trim().toLowerCase() === "application/shc2"
    ) {
      throw new Error("application/shc2 JWE must not use zip compression");
    }
    classifyFile(contentType, decrypted.plaintext, decrypted.header, fileLocation, out);
  }

  return out;
}
