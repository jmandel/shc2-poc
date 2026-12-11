// Content-addressed MKV1 Merkle object store & fetcher for Browser and Bun/Node.
//
// Zero top-level `node:*` imports so browser bundles stay 100% browser-safe.
// Layered resolution:
//   1. In-memory Map<sha256, Uint8Array>
//   2. Optional local directory (Bun runtime) or Browser Cache API / IndexedDB
//   3. Issuer well-known endpoint: <iss>/.well-known/shc2-packs/<sha256>.bin
//   4. Configured fallback mirror(s), e.g. /packs/<sha256>.bin
//
// Every fetched or cached blob is strictly verified against its expected SHA-256
// using WebCrypto (`crypto.subtle.digest("SHA-256", ...)`) before trusting a single byte.

import { asBufferSource, concatBytes, hex, type FetchLike } from "./encoding.ts";
import { sha256Sync } from "./sha256.ts";

export const MKV1_MAGIC = new Uint8Array([0x4d, 0x4b, 0x56, 0x31]); // "MKV1"
export const MKV1_VERSION = 1;
export const MKV1_HEADER_LEN = 7;
export const MKV1_ENCODING_RAW = 0;
export const MKV1_ENCODING_BROTLI = 1;

export const SHA256_HEX_RE = /^[0-9a-f]{64}$/;

export type MerkleObjectKind =
  | "manifest"
  | "schema"
  | "vocab"
  | "prior"
  | "table"
  | "view"
  | "dict"
  | "text_model";

export type MerklePayloadEncoding = "raw" | "brotli";

export const MKV1_KIND_BY_CODE: Readonly<Record<number, MerkleObjectKind>> = {
  1: "manifest",
  2: "schema",
  3: "vocab",
  4: "prior",
  5: "table",
  6: "view",
  7: "dict",
  8: "text_model",
};

export const MKV1_CODE_BY_KIND: Readonly<Record<MerkleObjectKind, number>> = {
  manifest: 1,
  schema: 2,
  vocab: 3,
  prior: 4,
  table: 5,
  view: 6,
  dict: 7,
  text_model: 8,
};

export interface Mkv1Envelope {
  version: number;
  kindCode: number;
  kind: MerkleObjectKind;
  encodingCode: number;
  encoding: MerklePayloadEncoding;
  payload: Uint8Array;
  rawBytes: Uint8Array;
}

/** Flat, single-hop runtime `ManifestObj` (`SPEC.md` §3.1). */
export interface MerkleManifest {
  id: string;
  schema?: string;
  dict?: string;
  text_model?: string;
  vocab: string[];
  prior: string[];
  table: string[];
  view: string[];
}

export interface ManifestChildRef {
  kind: Exclude<MerkleObjectKind, "manifest">;
  sha256: string;
}

export type MerkleObjectSource =
  | "memory"
  | "local"
  | "cache-api"
  | "indexeddb"
  | "issuer"
  | "mirror"
  | "preloaded";

export interface ResolvedMerkleObject {
  sha256: string;
  kind: MerkleObjectKind;
  id?: string;
  size: number;
  source: MerkleObjectSource;
  url?: string;
  verified: true;
}

export interface MerkleFetchTelemetry {
  cacheHits: number;
  networkFetches: number;
  bytesFetched: number;
  totalBytesResolved: number;
  resolvedObjects: ResolvedMerkleObject[];
}

export interface MerkleFetchProgress {
  phase: "manifest" | "objects";
  completedObjects: number;
  totalObjects: number;
  loadedBytes: number;
  totalBytes: number | null;
  /** Number of objects whose exact or header-reported byte size is known so far. */
  knownSizeObjects?: number;
  currentLabel?: string;
  cacheHits: number;
  networkFetches: number;
}

export type MerkleFetchProgressCallback = (ev: MerkleFetchProgress) => void;

export interface FetchObjectOptions {
  issuer?: string;
  kindHint?: MerkleObjectKind;
  idHint?: string;
  onProgress?: MerkleFetchProgressCallback;
  /** Minimum interval (ms) between intermediate chunk progress callbacks (default: 60). */
  progressThrottleMs?: number;
}

export interface FetchManifestOptions {
  issuer?: string;
  inspectManifest?: ManifestInspectorFn;
  brotliDecompress?: BrotliDecompressFn;
  onProgress?: MerkleFetchProgressCallback;
  /** Optional hook invoked immediately as each verified MKV1 object (manifest or child) completes. */
  onObjectReady?: (obj: FetchedMerkleObject, completed: number, total: number) => void | Promise<void>;
  /** Minimum interval (ms) between intermediate chunk progress callbacks (default: 60). */
  progressThrottleMs?: number;
}

export interface FetchedMerkleObject {
  sha256: string;
  bytes: Uint8Array;
  envelope: Mkv1Envelope;
  source: MerkleObjectSource;
  url?: string;
  verified: true;
}

export interface ResolvedManifestBundle {
  manifestHash: string;
  manifest: MerkleManifest;
  childRefs: ManifestChildRef[];
  objects: Map<string, Uint8Array>;
  telemetry: MerkleFetchTelemetry;
}

export type ManifestInspectorFn = (rawMkv1Bytes: Uint8Array) => MerkleManifest | Promise<MerkleManifest>;
export type BrotliDecompressFn = (compressed: Uint8Array) => Uint8Array | Promise<Uint8Array>;

export interface MerkleObjectFetcherOptions {
  /** Optional issuer domain or URL (e.g. "lab.smarthealth.cards" or "https://lab.smarthealth.cards"). */
  issuer?: string;
  /** Fallback mirror base URLs (default: ["/packs"] in browser HTTP, [] in Bun/Node). */
  mirrors?: string[];
  /** Custom fetch implementation (defaults to `globalThis.fetch`). */
  fetchFn?: FetchLike;
  /** Enable persistent Browser Cache API / IndexedDB caching (default: true in browser). */
  enableBrowserCache?: boolean;
  /** Cache / IndexedDB database name (default: "shc2-merkle-packs-v1"). */
  cacheName?: string;
  /** Optional local filesystem directory containing `<sha256>.bin` files (Bun/Node). */
  localDir?: string;
  /** Optional hook (e.g. `decoder.inspectManifest`) to decode Brotli-compressed manifests in browsers. */
  inspectManifest?: ManifestInspectorFn;
  /** Optional Brotli decompressor callback (falls back to `node:zlib` dynamically in Bun/Node). */
  brotliDecompress?: BrotliDecompressFn;
  /** Optional preloaded raw `MKV1` objects to seed the in-memory store. */
  initialObjects?: Iterable<Uint8Array> | ReadonlyMap<string, Uint8Array>;
}

/** Raised whenever a fetched or cached object fails SHA-256 verification. */
export class MerkleIntegrityError extends Error {
  readonly expectedHash: string;
  readonly actualHash: string;
  readonly source: MerkleObjectSource;
  readonly url?: string;

  constructor(opts: {
    expectedHash: string;
    actualHash: string;
    source: MerkleObjectSource;
    url?: string;
  }) {
    const loc = opts.url ? ` from ${opts.url}` : ` from ${opts.source}`;
    super(
      `MKV1 SHA-256 integrity verification failed${loc}: expected ${opts.expectedHash}, got ${opts.actualHash}`,
    );
    this.name = "MerkleIntegrityError";
    this.expectedHash = opts.expectedHash;
    this.actualHash = opts.actualHash;
    this.source = opts.source;
    this.url = opts.url;
  }
}

/** Raised when an MKV1 object cannot be located from cache, issuer, or mirrors. */
export class MerkleNotFoundError extends Error {
  readonly sha256: string;
  readonly triedUrls: string[];

  constructor(sha256: string, triedUrls: string[], detail?: string) {
    const suffix = detail ? `: ${detail}` : "";
    const tried = triedUrls.length > 0 ? ` (tried ${triedUrls.join(", ")})` : "";
    super(`MKV1 object ${sha256} not found${tried}${suffix}`);
    this.name = "MerkleNotFoundError";
    this.sha256 = sha256;
    this.triedUrls = triedUrls;
  }
}

const utf8Decoder = new TextDecoder("utf-8", { fatal: true });

export function normalizeSha256Hex(hashHex: string, label = "SHA-256 hash"): string {
  const clean = hashHex.trim().toLowerCase();
  if (!SHA256_HEX_RE.test(clean)) {
    throw new Error(`Invalid ${label}: expected 64 lowercase hex characters, got ${JSON.stringify(hashHex)}`);
  }
  return clean;
}

/** Computes SHA-256 digest via WebCrypto (`crypto.subtle`), falling back to `sha256Sync` only if unavailable. */
export async function computeSha256Hex(bytes: Uint8Array): Promise<string> {
  if (globalThis.crypto?.subtle) {
    const digest = await globalThis.crypto.subtle.digest("SHA-256", asBufferSource(bytes));
    return hex(new Uint8Array(digest));
  }
  return hex(sha256Sync(bytes));
}

/** Strictly verifies `SHA-256(bytes) === expectedHashHex`, throwing `MerkleIntegrityError` on any mismatch. */
export async function verifyObjectSha256(
  bytes: Uint8Array,
  expectedHashHex: string,
  source: MerkleObjectSource = "mirror",
  url?: string,
): Promise<string> {
  const expected = normalizeSha256Hex(expectedHashHex);
  const actual = await computeSha256Hex(bytes);
  if (actual !== expected) {
    throw new MerkleIntegrityError({ expectedHash: expected, actualHash: actual, source, url });
  }
  return actual;
}

/** Parses and validates the 7-byte `MKV1` binary envelope header (`SPEC.md` §2.1). */
export function parseMkv1Envelope(bytes: Uint8Array): Mkv1Envelope {
  if (bytes.length < MKV1_HEADER_LEN) {
    throw new Error(`Invalid MKV1 object: truncated header (${bytes.length} < ${MKV1_HEADER_LEN} bytes)`);
  }
  if (
    bytes[0] !== MKV1_MAGIC[0] ||
    bytes[1] !== MKV1_MAGIC[1] ||
    bytes[2] !== MKV1_MAGIC[2] ||
    bytes[3] !== MKV1_MAGIC[3]
  ) {
    throw new Error(
      `Invalid MKV1 magic: expected "MKV1", got 0x${hex(bytes.subarray(0, 4))}`,
    );
  }
  const version = bytes[4]!;
  if (version !== MKV1_VERSION) {
    throw new Error(`Unsupported MKV1 version: ${version} (expected ${MKV1_VERSION})`);
  }
  const kindCode = bytes[5]!;
  const kind = MKV1_KIND_BY_CODE[kindCode];
  if (!kind) {
    throw new Error(`Unknown MKV1 object kind: ${kindCode}`);
  }
  const encodingCode = bytes[6]!;
  if (encodingCode !== MKV1_ENCODING_RAW && encodingCode !== MKV1_ENCODING_BROTLI) {
    throw new Error(`Unknown MKV1 payload encoding: ${encodingCode}`);
  }
  return {
    version,
    kindCode,
    kind,
    encodingCode,
    encoding: encodingCode === MKV1_ENCODING_BROTLI ? "brotli" : "raw",
    payload: bytes.subarray(MKV1_HEADER_LEN),
    rawBytes: bytes,
  };
}

/* ---------- Minimal RFC 8949 Deterministic CBOR Decoder (for raw/decompressed MKV1 payloads) ---------- */

export function decodeCanonicalCbor(bytes: Uint8Array): unknown {
  let pos = 0;

  const need = (n: number) => {
    if (pos + n > bytes.length) {
      throw new Error(`Truncated CBOR input at offset ${pos} (needed ${n} bytes)`);
    }
  };

  const readUintArg = (ai: number): number => {
    if (ai < 24) return ai;
    if (ai === 24) {
      need(1);
      return bytes[pos++]!;
    }
    if (ai === 25) {
      need(2);
      const v = (bytes[pos]! << 8) | bytes[pos + 1]!;
      pos += 2;
      return v;
    }
    if (ai === 26) {
      need(4);
      const v =
        ((bytes[pos]! << 24) >>> 0) +
        (bytes[pos + 1]! << 16) +
        (bytes[pos + 2]! << 8) +
        bytes[pos + 3]!;
      pos += 4;
      return v;
    }
    if (ai === 27) {
      need(8);
      const dv = new DataView(bytes.buffer, bytes.byteOffset + pos, 8);
      const hi = dv.getUint32(0, false);
      const lo = dv.getUint32(4, false);
      pos += 8;
      const val = hi * 2 ** 32 + lo;
      if (!Number.isSafeInteger(val)) {
        throw new Error(`CBOR uint64 exceeds JS safe integer range at offset ${pos - 8}`);
      }
      return val;
    }
    throw new Error(`Unsupported CBOR additional info ${ai} (indefinite length disallowed in canonical CBOR)`);
  };

  const readItem = (): unknown => {
    need(1);
    const head = bytes[pos++]!;
    const major = head >> 5;
    const ai = head & 0x1f;

    switch (major) {
      case 0:
        return readUintArg(ai);
      case 1:
        return -1 - readUintArg(ai);
      case 2: {
        const len = readUintArg(ai);
        need(len);
        const out = bytes.slice(pos, pos + len);
        pos += len;
        return out;
      }
      case 3: {
        const len = readUintArg(ai);
        need(len);
        const str = utf8Decoder.decode(bytes.subarray(pos, pos + len));
        pos += len;
        return str;
      }
      case 4: {
        const len = readUintArg(ai);
        const arr: unknown[] = new Array(len);
        for (let i = 0; i < len; i++) arr[i] = readItem();
        return arr;
      }
      case 5: {
        const len = readUintArg(ai);
        const obj: Record<string, unknown> = {};
        for (let i = 0; i < len; i++) {
          const key = readItem();
          const val = readItem();
          obj[String(key)] = val;
        }
        return obj;
      }
      case 6: {
        readUintArg(ai); // tag number
        return readItem();
      }
      case 7: {
        if (ai === 20) return false;
        if (ai === 21) return true;
        if (ai === 22 || ai === 23) return null;
        if (ai === 26) {
          need(4);
          const v = new DataView(bytes.buffer, bytes.byteOffset + pos, 4).getFloat32(0, false);
          pos += 4;
          return v;
        }
        if (ai === 27) {
          need(8);
          const v = new DataView(bytes.buffer, bytes.byteOffset + pos, 8).getFloat64(0, false);
          pos += 8;
          return v;
        }
        throw new Error(`Unsupported CBOR simple/float ai=${ai}`);
      }
      default:
        throw new Error(`Invalid CBOR major type ${major}`);
    }
  };

  const value = readItem();
  if (pos !== bytes.length) {
    throw new Error(`Trailing bytes after canonical CBOR item (${bytes.length - pos} extra bytes)`);
  }
  return value;
}

/** Validates and normalizes a raw parsed `ManifestObj` into a typed `MerkleManifest`. */
export function normalizeManifestObject(raw: unknown): MerkleManifest {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("Invalid MKV1 manifest payload: expected map/object");
  }
  const obj = raw as Record<string, unknown>;
  if (typeof obj.id !== "string" || obj.id.length === 0) {
    throw new Error("Invalid MKV1 manifest: missing non-empty string field 'id'");
  }
  const readOptionalHash = (field: "schema" | "dict" | "text_model"): string | undefined => {
    const val = obj[field];
    if (val === undefined || val === null) return undefined;
    if (typeof val !== "string") {
      throw new Error(`Invalid MKV1 manifest: '${field}' must be a hex SHA-256 string`);
    }
    return normalizeSha256Hex(val, `manifest.${field}`);
  };
  const readHashArray = (field: "vocab" | "prior" | "table" | "view"): string[] => {
    const val = obj[field];
    if (val === undefined || val === null) return [];
    if (!Array.isArray(val)) {
      throw new Error(`Invalid MKV1 manifest: '${field}' must be an array of SHA-256 strings`);
    }
    return val.map((item, idx) => {
      if (typeof item !== "string") {
        throw new Error(`Invalid MKV1 manifest: '${field}[${idx}]' must be a hex SHA-256 string`);
      }
      return normalizeSha256Hex(item, `manifest.${field}[${idx}]`);
    });
  };

  const schema = readOptionalHash("schema");
  const dict = readOptionalHash("dict");
  const text_model = readOptionalHash("text_model");
  return {
    id: obj.id,
    ...(schema ? { schema } : {}),
    ...(dict ? { dict } : {}),
    ...(text_model ? { text_model } : {}),
    vocab: readHashArray("vocab"),
    prior: readHashArray("prior"),
    table: readHashArray("table"),
    view: readHashArray("view"),
  };
}

let cachedNodeBrotliDecompress: BrotliDecompressFn | null | undefined;

async function getRuntimeBrotliDecompress(): Promise<BrotliDecompressFn | null> {
  if (cachedNodeBrotliDecompress !== undefined) return cachedNodeBrotliDecompress;
  // Detect Bun/Node without triggering static browser bundler resolution of `node:zlib`.
  const hasServerRuntime =
    typeof (globalThis as { Bun?: unknown }).Bun !== "undefined" ||
    typeof (globalThis as { process?: { versions?: { node?: string } } }).process?.versions?.node === "string";
  if (!hasServerRuntime) {
    cachedNodeBrotliDecompress = null;
    return null;
  }
  try {
    const modName = "node:" + "zlib";
    const zlib = (await import(/* @vite-ignore */ modName)) as {
      brotliDecompressSync?: (buf: Uint8Array) => Uint8Array;
    };
    if (typeof zlib.brotliDecompressSync === "function") {
      const fn = zlib.brotliDecompressSync;
      cachedNodeBrotliDecompress = (compressed: Uint8Array) => new Uint8Array(fn(compressed));
      return cachedNodeBrotliDecompress;
    }
  } catch {
    // Ignore in browser/edge environments without node:zlib.
  }
  cachedNodeBrotliDecompress = null;
  return null;
}

/**
 * Parses a raw `MKV1` manifest blob (`kind = 1`) into a flat `MerkleManifest`.
 *
 * Uses `opts.inspectManifest` when provided (e.g. `shc2-merkle-decode.wasm`'s `shc2_inspect_manifest`
 * in browsers), or decodes canonical CBOR directly (with `opts.brotliDecompress` or `node:zlib`
 * in Bun/Node when `encoding === 1`).
 */
export async function parseManifestObject(
  rawMkv1Bytes: Uint8Array,
  opts?: {
    inspectManifest?: ManifestInspectorFn;
    brotliDecompress?: BrotliDecompressFn;
  },
): Promise<MerkleManifest> {
  const env = parseMkv1Envelope(rawMkv1Bytes);
  if (env.kind !== "manifest") {
    throw new Error(`Expected MKV1 kind "manifest" (1), got "${env.kind}" (${env.kindCode})`);
  }

  if (opts?.inspectManifest) {
    return normalizeManifestObject(await opts.inspectManifest(rawMkv1Bytes));
  }

  let cborBytes: Uint8Array;
  if (env.encoding === "raw") {
    cborBytes = env.payload;
  } else {
    const decomp = opts?.brotliDecompress ?? (await getRuntimeBrotliDecompress());
    if (!decomp) {
      throw new Error(
        "Cannot decompress Brotli-encoded MKV1 manifest without `inspectManifest` (from shc2-merkle-decode.wasm) or a `brotliDecompress` callback in this browser environment",
      );
    }
    cborBytes = await decomp(env.payload);
  }
  return normalizeManifestObject(decodeCanonicalCbor(cborBytes));
}

/**
 * Extracts the ordered, deduplicated flat single-hop child object references from a `MerkleManifest`
 * (`schema`, `text_model`, `dict`, `vocab[]`, `prior[]`, `table[]`, `view[]`).
 */
export function collectManifestChildRefs(manifest: MerkleManifest): ManifestChildRef[] {
  const seen = new Set<string>();
  const refs: ManifestChildRef[] = [];
  const push = (kind: Exclude<MerkleObjectKind, "manifest">, hash?: string) => {
    if (!hash) return;
    const norm = normalizeSha256Hex(hash);
    if (seen.has(norm)) return;
    seen.add(norm);
    refs.push({ kind, sha256: norm });
  };
  push("schema", manifest.schema);
  push("text_model", manifest.text_model);
  push("dict", manifest.dict);
  for (const h of manifest.vocab) push("vocab", h);
  for (const h of manifest.prior) push("prior", h);
  for (const h of manifest.table) push("table", h);
  for (const h of manifest.view) push("view", h);
  return refs;
}

/* ---------- Browser Cache API & IndexedDB Persistence Layer ---------- */

interface PersistentBlobCache {
  get(sha256: string): Promise<{ bytes: Uint8Array; source: "cache-api" | "indexeddb" } | null>;
  put(sha256: string, bytes: Uint8Array): Promise<void>;
}

const CACHE_KEY_PREFIX = "https://shc2-merkle-cache.local/";

function isBrowserHttp(): boolean {
  return typeof location !== "undefined" && /^https?:/.test(location.href);
}

function createCacheApiStore(cacheName: string): PersistentBlobCache | null {
  if (typeof caches === "undefined" || typeof caches.open !== "function") return null;
  let cachePromise: Promise<Cache> | null = null;
  const open = () => (cachePromise ??= caches.open(cacheName));
  return {
    async get(sha256) {
      try {
        const cache = await open();
        const res = await cache.match(`${CACHE_KEY_PREFIX}${sha256}.bin`);
        if (!res) return null;
        return { bytes: new Uint8Array(await res.arrayBuffer()), source: "cache-api" };
      } catch {
        return null;
      }
    },
    async put(sha256, bytes) {
      try {
        const cache = await open();
        const response = new Response(asBufferSource(bytes), {
          headers: {
            "content-type": "application/octet-stream",
            "cache-control": "public, max-age=31536000, immutable",
          },
        });
        await cache.put(`${CACHE_KEY_PREFIX}${sha256}.bin`, response);
      } catch {
        // Best-effort cache write; ignore storage quota or opaque-origin errors.
      }
    },
  };
}

function createIndexedDbStore(dbName: string): PersistentBlobCache | null {
  if (typeof indexedDB === "undefined" || typeof indexedDB.open !== "function") return null;
  const STORE_NAME = "objects";
  let dbPromise: Promise<IDBDatabase> | null = null;
  const open = (): Promise<IDBDatabase> => {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(dbName, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error ?? new Error("IndexedDB open failed"));
    });
    return dbPromise;
  };
  return {
    async get(sha256) {
      try {
        const db = await open();
        return await new Promise((resolve) => {
          const tx = db.transaction(STORE_NAME, "readonly");
          const req = tx.objectStore(STORE_NAME).get(sha256);
          req.onsuccess = () => {
            const val = req.result;
            if (val instanceof Uint8Array) {
              resolve({ bytes: val, source: "indexeddb" });
            } else if (val instanceof ArrayBuffer) {
              resolve({ bytes: new Uint8Array(val), source: "indexeddb" });
            } else {
              resolve(null);
            }
          };
          req.onerror = () => resolve(null);
        });
      } catch {
        return null;
      }
    },
    async put(sha256, bytes) {
      try {
        const db = await open();
        await new Promise<void>((resolve) => {
          const tx = db.transaction(STORE_NAME, "readwrite");
          tx.objectStore(STORE_NAME).put(bytes, sha256);
          tx.oncomplete = () => resolve();
          tx.onerror = () => resolve();
        });
      } catch {
        // Best-effort cache write.
      }
    },
  };
}

/* ---------- URL Helpers ---------- */

function buildIssuerObjectUrl(issuer: string, sha256: string): string {
  const trimmed = issuer.trim().replace(/\/+$/, "");
  const base = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  return `${base}/.well-known/shc2-packs/${sha256}.bin`;
}

function buildMirrorObjectUrl(mirror: string, sha256: string): string {
  const trimmed = mirror.trim();
  if (trimmed.includes("{sha256}")) {
    return trimmed.replaceAll("{sha256}", sha256);
  }
  const clean = trimmed.replace(/\/+$/, "");
  if (/^https?:\/\//i.test(clean)) {
    return `${clean}/${sha256}.bin`;
  }
  if (isBrowserHttp()) {
    return new URL(`${clean}/${sha256}.bin`, location.href).href;
  }
  return `${clean}/${sha256}.bin`;
}

type RawChunkCallback = (loadedBytes: number, totalBytes: number | null) => void;

const DEFAULT_PROGRESS_THROTTLE_MS = 60;

function isNetworkSource(source: MerkleObjectSource): boolean {
  return source === "issuer" || source === "mirror";
}

async function readResponseBytesWithProgress(
  res: Response,
  onChunk?: RawChunkCallback,
): Promise<Uint8Array> {
  const contentLengthRaw = res.headers?.get("content-length");
  const contentLength = contentLengthRaw ? Number(contentLengthRaw) : NaN;
  const initialTotal = Number.isFinite(contentLength) && contentLength > 0 ? contentLength : null;

  if (!res.body || typeof res.body.getReader !== "function") {
    const bytes = new Uint8Array(await res.arrayBuffer());
    onChunk?.(bytes.length, bytes.length);
    return bytes;
  }

  onChunk?.(0, initialTotal);
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let loadedBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value && value.byteLength > 0) {
        const chunk = value instanceof Uint8Array ? value : new Uint8Array(value);
        chunks.push(chunk);
        loadedBytes += chunk.byteLength;
        const reportedTotal =
          initialTotal !== null && loadedBytes > initialTotal ? loadedBytes : initialTotal;
        onChunk?.(loadedBytes, reportedTotal);
      }
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      /* ignore */
    }
  }

  const full = chunks.length === 1 ? chunks[0]! : concatBytes(...chunks);
  onChunk?.(full.length, full.length);
  return full;
}

/* ---------- MerkleObjectFetcher ---------- */

/**
 * Content-addressed `MKV1` object fetcher & cache for Browser and Bun/Node.
 *
 * Guarantees:
 * - Every blob is verified via WebCrypto SHA-256 (`SHA-256(bytes) === expectedHash`) before trusting.
 * - Any 1-bit tamper immediately throws `MerkleIntegrityError`.
 * - Concurrent fetches for the same SHA-256 are deduplicated in-flight.
 * - `fetchManifestWithChildren` resolves flat `ManifestObj` children in parallel via `Promise.all`
 *   with live `ReadableStream` byte-level progress and per-object telemetry.
 */
export class MerkleObjectFetcher {
  private readonly memoryCache = new Map<string, Uint8Array>();
  private readonly inFlight = new Map<string, Promise<FetchedMerkleObject>>();
  private readonly inFlightChunkListeners = new Map<string, Set<RawChunkCallback>>();
  private readonly resolvedMap = new Map<string, ResolvedMerkleObject>();
  private readonly persistentCache: PersistentBlobCache | null;

  private readonly defaultIssuer?: string;
  private readonly mirrors: string[];
  private readonly fetchFn?: FetchLike;
  private readonly localDir?: string;
  private inspectManifestHook?: ManifestInspectorFn;
  private readonly brotliDecompressHook?: BrotliDecompressFn;

  private cacheHits = 0;
  private networkFetches = 0;
  private bytesFetched = 0;

  constructor(opts: MerkleObjectFetcherOptions = {}) {
    this.defaultIssuer = opts.issuer;
    this.mirrors = opts.mirrors ?? (isBrowserHttp() ? ["/packs"] : []);
    this.fetchFn = opts.fetchFn;
    this.localDir = opts.localDir;
    this.inspectManifestHook = opts.inspectManifest;
    this.brotliDecompressHook = opts.brotliDecompress;

    const enableBrowserCache = opts.enableBrowserCache ?? isBrowserHttp();
    const cacheName = opts.cacheName ?? "shc2-merkle-packs-v1";
    this.persistentCache = enableBrowserCache
      ? (createCacheApiStore(cacheName) ?? createIndexedDbStore(cacheName))
      : null;

    if (opts.initialObjects) {
      if (opts.initialObjects instanceof Map) {
        for (const [k, bytes] of opts.initialObjects.entries()) {
          const norm = normalizeSha256Hex(k);
          parseMkv1Envelope(bytes);
          this.memoryCache.set(norm, bytes);
        }
      } else {
        for (const item of opts.initialObjects) {
          const bytes = item instanceof Uint8Array ? item : item[1];
          const norm = item instanceof Uint8Array ? hex(sha256Sync(bytes)) : normalizeSha256Hex(item[0]);
          parseMkv1Envelope(bytes);
          this.memoryCache.set(norm, bytes);
        }
      }
    }
  }

  /** Attaches or updates the manifest inspector hook (e.g. once `shc2-merkle-decode.wasm` is instantiated). */
  setManifestInspector(fn: ManifestInspectorFn | undefined): void {
    this.inspectManifestHook = fn;
  }

  /** Returns true if the verified object is already held in memory. */
  hasObject(hashHex: string): boolean {
    return this.memoryCache.has(normalizeSha256Hex(hashHex));
  }

  /** Returns cached bytes synchronously if already in memory, otherwise `undefined`. */
  getCachedObject(hashHex: string): Uint8Array | undefined {
    return this.memoryCache.get(normalizeSha256Hex(hashHex));
  }

  /**
   * Validates `MKV1` framing and computes (or strictly verifies against `expectedHashHex`)
   * SHA-256 before inserting an object into the in-memory store.
   */
  async putObject(bytes: Uint8Array, expectedHashHex?: string): Promise<string> {
    const env = parseMkv1Envelope(bytes);
    const actual = expectedHashHex
      ? await verifyObjectSha256(bytes, expectedHashHex, "preloaded")
      : await computeSha256Hex(bytes);
    const copy = bytes.slice();
    this.memoryCache.set(actual, copy);
    this.recordResolved({
      sha256: actual,
      kind: env.kind,
      size: copy.length,
      source: "preloaded",
      verified: true,
    });
    if (this.persistentCache) {
      void this.persistentCache.put(actual, copy);
    }
    return actual;
  }

  /**
   * Fetches and strictly verifies a single `MKV1` object by its 64-char hex SHA-256 digest.
   * Layered lookup: memory -> localDir -> Cache API / IndexedDB -> `<iss>/.well-known/shc2-packs/<hash>.bin` -> mirrors.
   */
  async fetchObject(
    hashHex: string,
    opts?: FetchObjectOptions,
  ): Promise<FetchedMerkleObject> {
    const hash = normalizeSha256Hex(hashHex);
    const phase: "manifest" | "objects" = opts?.kindHint === "manifest" ? "manifest" : "objects";
    const label = opts?.idHint ?? opts?.kindHint ?? hash.slice(0, 12);
    const onProgress = opts?.onProgress;
    const throttleMs = opts?.progressThrottleMs ?? DEFAULT_PROGRESS_THROTTLE_MS;
    let lastChunkEmitMs = 0;

    const onChunk: RawChunkCallback | undefined = onProgress
      ? (loadedBytes, totalBytes) => {
          const now = performance.now();
          if (loadedBytes > 0 && lastChunkEmitMs !== 0 && now - lastChunkEmitMs < throttleMs) {
            return;
          }
          if (loadedBytes > 0) {
            lastChunkEmitMs = now;
          }
          onProgress({
            phase,
            completedObjects: 0,
            totalObjects: 1,
            loadedBytes,
            totalBytes,
            knownSizeObjects: totalBytes !== null ? 1 : 0,
            currentLabel: label,
            cacheHits: 0,
            networkFetches: 0,
          });
        }
      : undefined;

    const fetched = await this.fetchObjectInternal(hash, opts, onChunk);
    if (onProgress) {
      const net = isNetworkSource(fetched.source) ? 1 : 0;
      onProgress({
        phase,
        completedObjects: 1,
        totalObjects: 1,
        loadedBytes: fetched.bytes.length,
        totalBytes: fetched.bytes.length,
        knownSizeObjects: 1,
        currentLabel: label,
        cacheHits: net ? 0 : 1,
        networkFetches: net,
      });
    }
    return fetched;
  }

  private async fetchObjectInternal(
    hash: string,
    opts?: { issuer?: string; kindHint?: MerkleObjectKind; idHint?: string },
    onChunk?: RawChunkCallback,
  ): Promise<FetchedMerkleObject> {
    // 1. In-memory cache hit
    const mem = this.memoryCache.get(hash);
    if (mem) {
      const envelope = parseMkv1Envelope(mem);
      this.cacheHits++;
      this.recordResolved({
        sha256: hash,
        kind: envelope.kind,
        ...(opts?.idHint ? { id: opts.idHint } : {}),
        size: mem.length,
        source: "memory",
        verified: true,
      });
      return { sha256: hash, bytes: mem, envelope, source: "memory", verified: true };
    }

    // Deduplicate concurrent fetches for the same hash while still streaming chunk progress
    const existing = this.inFlight.get(hash);
    if (existing) {
      let listeners = this.inFlightChunkListeners.get(hash);
      if (onChunk) {
        if (!listeners) {
          listeners = new Set();
          this.inFlightChunkListeners.set(hash, listeners);
        }
        listeners.add(onChunk);
      }
      try {
        const res = await existing;
        if (opts?.idHint) {
          this.annotateObjectId(hash, opts.idHint);
        }
        return res;
      } finally {
        if (onChunk && listeners) {
          listeners.delete(onChunk);
        }
      }
    }

    const listeners = new Set<RawChunkCallback>();
    if (onChunk) listeners.add(onChunk);
    this.inFlightChunkListeners.set(hash, listeners);

    const dispatchChunk: RawChunkCallback = (loadedBytes, totalBytes) => {
      const active = this.inFlightChunkListeners.get(hash);
      if (!active || active.size === 0) return;
      for (const fn of active) {
        try {
          fn(loadedBytes, totalBytes);
        } catch {
          /* ignore listener errors */
        }
      }
    };

    const promise = this.resolveMiss(hash, opts?.issuer ?? this.defaultIssuer, opts?.idHint, dispatchChunk).finally(
      () => {
        this.inFlight.delete(hash);
        this.inFlightChunkListeners.delete(hash);
      },
    );
    this.inFlight.set(hash, promise);
    return promise;
  }

  private async resolveMiss(
    hash: string,
    issuer?: string,
    idHint?: string,
    onChunk?: RawChunkCallback,
  ): Promise<FetchedMerkleObject> {
    // 2. Local directory (Bun runtime, optional)
    if (this.localDir) {
      const localBytes = await this.readLocalObject(hash);
      if (localBytes) {
        await verifyObjectSha256(localBytes, hash, "local", `${this.localDir}/${hash}.bin`);
        const envelope = parseMkv1Envelope(localBytes);
        this.memoryCache.set(hash, localBytes);
        this.cacheHits++;
        this.recordResolved({
          sha256: hash,
          kind: envelope.kind,
          ...(idHint ? { id: idHint } : {}),
          size: localBytes.length,
          source: "local",
          verified: true,
        });
        return { sha256: hash, bytes: localBytes, envelope, source: "local", verified: true };
      }
    }

    // 3. Browser persistent cache (Cache API / IndexedDB) — ALWAYS verify SHA-256 before trusting
    if (this.persistentCache) {
      const cached = await this.persistentCache.get(hash);
      if (cached) {
        const actual = await computeSha256Hex(cached.bytes);
        if (actual === hash) {
          const envelope = parseMkv1Envelope(cached.bytes);
          this.memoryCache.set(hash, cached.bytes);
          this.cacheHits++;
          this.recordResolved({
            sha256: hash,
            kind: envelope.kind,
            ...(idHint ? { id: idHint } : {}),
            size: cached.bytes.length,
            source: cached.source,
            verified: true,
          });
          return {
            sha256: hash,
            bytes: cached.bytes,
            envelope,
            source: cached.source,
            verified: true,
          };
        }
        // Corrupted local cache entry: ignore and re-fetch cleanly from network.
      }
    }

    // 4. Network resolution: issuer well-known first, then fallback mirrors
    const candidates: Array<{ url: string; source: "issuer" | "mirror" }> = [];
    if (issuer && issuer.trim().length > 0) {
      candidates.push({ url: buildIssuerObjectUrl(issuer, hash), source: "issuer" });
    }
    for (const mirror of this.mirrors) {
      if (!mirror || mirror.trim().length === 0) continue;
      const url = buildMirrorObjectUrl(mirror, hash);
      if (!candidates.some((c) => c.url === url)) {
        candidates.push({ url, source: "mirror" });
      }
    }

    const doFetch: FetchLike | undefined =
      this.fetchFn ?? (typeof globalThis.fetch === "function" ? globalThis.fetch.bind(globalThis) : undefined);

    if (!doFetch || candidates.length === 0) {
      throw new MerkleNotFoundError(
        hash,
        candidates.map((c) => c.url),
        candidates.length === 0 ? "no issuer or mirror configured" : "fetch unavailable",
      );
    }

    const triedUrls: string[] = [];
    let lastErr: string | undefined;

    for (const cand of candidates) {
      triedUrls.push(cand.url);
      let res: Response;
      try {
        res = await doFetch(cand.url, { method: "GET" });
      } catch (e) {
        lastErr = e instanceof Error ? e.message : String(e);
        continue;
      }
      if (!res.ok) {
        lastErr = `HTTP ${res.status}`;
        continue;
      }

      let bytes: Uint8Array;
      try {
        bytes = await readResponseBytesWithProgress(res, onChunk);
      } catch (e) {
        lastErr = e instanceof Error ? e.message : String(e);
        onChunk?.(0, null);
        continue;
      }
      // STRICT SHA-256 verification — reject 1-bit tamper immediately!
      await verifyObjectSha256(bytes, hash, cand.source, cand.url);
      const envelope = parseMkv1Envelope(bytes);

      this.memoryCache.set(hash, bytes);
      if (this.persistentCache) {
        void this.persistentCache.put(hash, bytes);
      }

      this.networkFetches++;
      this.bytesFetched += bytes.length;
      this.recordResolved({
        sha256: hash,
        kind: envelope.kind,
        ...(idHint ? { id: idHint } : {}),
        size: bytes.length,
        source: cand.source,
        url: cand.url,
        verified: true,
      });

      return {
        sha256: hash,
        bytes,
        envelope,
        source: cand.source,
        url: cand.url,
        verified: true,
      };
    }

    throw new MerkleNotFoundError(hash, triedUrls, lastErr);
  }

  private async readLocalObject(hash: string): Promise<Uint8Array | null> {
    if (!this.localDir) return null;
    const base = this.localDir.replace(/\/+$/, "");
    const path = `${base}/${hash}.bin`;
    const bunRuntime = (
      globalThis as {
        Bun?: {
          file: (p: string) => {
            exists: () => Promise<boolean>;
            arrayBuffer: () => Promise<ArrayBuffer>;
          };
        };
      }
    ).Bun;
    if (bunRuntime) {
      const f = bunRuntime.file(path);
      if (!(await f.exists())) return null;
      return new Uint8Array(await f.arrayBuffer());
    }
    return null;
  }

  /**
   * Fetches a flat `MKV1` `ManifestObj` by SHA-256, parses its child hashes, and resolves ALL
   * missing child objects in parallel via `Promise.all` with streaming byte-level progress.
   */
  async fetchManifestWithChildren(
    manifestHashHex: string,
    opts?: FetchManifestOptions,
  ): Promise<ResolvedManifestBundle> {
    const manifestHash = normalizeSha256Hex(manifestHashHex, "manifest SHA-256");
    const onProgress = opts?.onProgress;
    const throttleMs = opts?.progressThrottleMs ?? DEFAULT_PROGRESS_THROTTLE_MS;
    let opCacheHits = 0;
    let opNetworkFetches = 0;
    let lastChunkEmitMs = 0;

    interface TrackedObjectProgress {
      loaded: number;
      total: number | null;
      label: string;
    }
    const tracked = new Map<string, TrackedObjectProgress>();
    const manifestProgress: TrackedObjectProgress = { loaded: 0, total: null, label: "manifest" };
    tracked.set(manifestHash, manifestProgress);

    const emitProgress = (
      phase: "manifest" | "objects",
      completedObjects: number,
      totalObjects: number,
      currentLabel: string | undefined,
      force: boolean,
    ) => {
      if (!onProgress) return;
      if (!force) {
        const now = performance.now();
        if (lastChunkEmitMs !== 0 && now - lastChunkEmitMs < throttleMs) return;
        lastChunkEmitMs = now;
      }
      let loadedBytes = 0;
      let knownSizeObjects = 0;
      let totalSum = 0;
      for (const item of tracked.values()) {
        loadedBytes += item.loaded;
        if (item.total !== null) {
          knownSizeObjects++;
          totalSum += Math.max(item.total, item.loaded);
        } else {
          totalSum += item.loaded;
        }
      }
      onProgress({
        phase,
        completedObjects,
        totalObjects,
        loadedBytes,
        totalBytes: knownSizeObjects > 0 ? totalSum : null,
        knownSizeObjects,
        ...(currentLabel ? { currentLabel } : {}),
        cacheHits: opCacheHits,
        networkFetches: opNetworkFetches,
      });
    };

    const manifestObj = await this.fetchObjectInternal(
      manifestHash,
      { issuer: opts?.issuer, kindHint: "manifest" },
      (loaded, total) => {
        manifestProgress.loaded = loaded;
        if (total !== null) manifestProgress.total = total;
        emitProgress("manifest", 0, 1, "manifest", loaded === 0);
      },
    );

    manifestProgress.loaded = manifestObj.bytes.length;
    manifestProgress.total = manifestObj.bytes.length;
    if (isNetworkSource(manifestObj.source)) opNetworkFetches++;
    else opCacheHits++;
    emitProgress("manifest", 1, 1, "manifest", true);

    const manifest = await parseManifestObject(manifestObj.bytes, {
      inspectManifest: opts?.inspectManifest ?? this.inspectManifestHook,
      brotliDecompress: opts?.brotliDecompress ?? this.brotliDecompressHook,
    });

    manifestProgress.label = manifest.id;
    this.annotateObjectId(manifestHash, manifest.id);

    const childRefs = collectManifestChildRefs(manifest);
    const totalObjects = 1 + childRefs.length;
    await opts?.onObjectReady?.(manifestObj, 1, totalObjects);

    for (const ref of childRefs) {
      tracked.set(ref.sha256, {
        loaded: 0,
        total: null,
        label: `${ref.kind} (${ref.sha256.slice(0, 8)}…)`,
      });
    }

    let completedObjects = 1;
    let readyObjects = 1;
    lastChunkEmitMs = 0;
    emitProgress("objects", completedObjects, totalObjects, manifest.id, true);

    const childResults = await Promise.all(
      childRefs.map(async (ref) => {
        const item = tracked.get(ref.sha256)!;
        const fetched = await this.fetchObjectInternal(
          ref.sha256,
          { issuer: opts?.issuer, kindHint: ref.kind },
          (loaded, total) => {
            item.loaded = loaded;
            if (total !== null) item.total = total;
            emitProgress("objects", completedObjects, totalObjects, item.label, false);
          },
        );
        if (fetched.envelope.kind !== ref.kind) {
          throw new Error(
            `MKV1 kind mismatch for child ${ref.sha256}: manifest declared "${ref.kind}", object header has "${fetched.envelope.kind}"`,
          );
        }
        item.loaded = fetched.bytes.length;
        item.total = fetched.bytes.length;
        if (isNetworkSource(fetched.source)) opNetworkFetches++;
        else opCacheHits++;
        completedObjects++;
        emitProgress("objects", completedObjects, totalObjects, item.label, true);
        readyObjects++;
        await opts?.onObjectReady?.(fetched, readyObjects, totalObjects);
        return fetched;
      }),
    );

    const objects = new Map<string, Uint8Array>();
    objects.set(manifestHash, manifestObj.bytes);
    for (const child of childResults) {
      objects.set(child.sha256, child.bytes);
    }

    return {
      manifestHash,
      manifest,
      childRefs,
      objects,
      telemetry: this.getTelemetry(),
    };
  }

  /** Alias for `fetchManifestWithChildren`. */
  fetchManifestGraph(
    manifestHashHex: string,
    opts?: FetchManifestOptions,
  ): Promise<ResolvedManifestBundle> {
    return this.fetchManifestWithChildren(manifestHashHex, opts);
  }

  private recordResolved(entry: ResolvedMerkleObject): void {
    const prev = this.resolvedMap.get(entry.sha256);
    this.resolvedMap.set(entry.sha256, {
      ...entry,
      ...(entry.id ? { id: entry.id } : prev?.id ? { id: prev.id } : {}),
    });
  }

  private annotateObjectId(sha256: string, id: string): void {
    const prev = this.resolvedMap.get(sha256);
    if (prev) {
      this.resolvedMap.set(sha256, { ...prev, id });
    }
  }

  /** Returns a snapshot of fetch/cache telemetry for UI display and diagnostics. */
  getTelemetry(): MerkleFetchTelemetry {
    const resolvedObjects = Array.from(this.resolvedMap.values()).map((o) => ({ ...o }));
    let totalBytesResolved = 0;
    for (const o of resolvedObjects) totalBytesResolved += o.size;
    return {
      cacheHits: this.cacheHits,
      networkFetches: this.networkFetches,
      bytesFetched: this.bytesFetched,
      totalBytesResolved,
      resolvedObjects,
    };
  }

  /** Resets telemetry counters and resolved-object list without clearing cached blobs. */
  resetTelemetry(): void {
    this.cacheHits = 0;
    this.networkFetches = 0;
    this.bytesFetched = 0;
    this.resolvedMap.clear();
  }

  /** Clears the in-memory object cache (persistent browser cache is unaffected). */
  clearMemoryCache(): void {
    this.memoryCache.clear();
  }
}
