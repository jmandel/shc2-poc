// Shared browser- and Bun-safe SHA-256-verified WASM fetcher, auditor, and deduplicating cache.
// Intentionally avoids ESM module-meta URLs so IIFE browser bundles stay valid.

import { concatBytes, hex, type FetchLike } from "./encoding.ts";
import { sha256 } from "./host.ts";
import { auditWasm } from "./wasm-audit.ts";

const SHA256_HEX_RE = /^[0-9a-f]{64}$/;

export const MERKLE_DECODE_WASM_DEFAULT_URL = "/wasm/shc2-merkle-decode.wasm";
export const MERKLE_ENCODE_WASM_DEFAULT_URL = "/wasm/shc2-merkle-encode.wasm";
export const MERKLE_DECODE_WASM_LOCAL_PATH = "web/generated/wasm/shc2-merkle-decode.wasm";
export const MERKLE_ENCODE_WASM_LOCAL_PATH = "web/generated/wasm/shc2-merkle-encode.wasm";

export interface WasmSource {
  url: string;
  /** Optional pinned 64-char lowercase hex SHA-256; strictly verified when supplied. */
  sha256?: string;
  label?: string;
  /** Optional repo-relative path for Bun non-HTTP fallback (IIFE-bundle safe). */
  localPath?: string;
  /** Optional uncompressed WASM size in bytes (used as exact denominator when Content-Encoding hides uncompressed length). */
  expectedBytes?: number;
  auditMode?: "codec" | "merkle" | "verifier" | "signer" | false;
  maxMemoryPages?: number;
}

export interface VerifiedWasmSource extends WasmSource {
  sha256: string;
}

export interface WasmLoadProgress {
  phase: "downloading" | "verifying";
  loadedBytes: number;
  totalBytes: number | null;
  fromCache: boolean;
}

export type WasmProgressCallback = (progress: WasmLoadProgress) => void;

function isBrowserHttp(): boolean {
  return typeof location !== "undefined" && /^https?:/.test(location.href);
}

function resolveFetchUrl(rawUrl: string): string {
  if (/^https?:\/\//i.test(rawUrl)) return rawUrl;
  const base = isBrowserHttp() ? location.href : "https://lab.smarthealth.cards/";
  return new URL(rawUrl, base).href;
}

function normalizePin(sha256Hex: string, label: string): string {
  const expected = sha256Hex.trim().toLowerCase();
  if (!SHA256_HEX_RE.test(expected)) {
    throw new Error(`${label} has an invalid SHA-256 pin (expected 64 hex characters)`);
  }
  return expected;
}

function enforceAudit(bytes: Uint8Array, src: WasmSource, label: string): void {
  if (!src.auditMode) return;
  const audit = auditWasm(bytes, {
    mode: src.auditMode,
    ...(src.maxMemoryPages !== undefined ? { maxMemoryPages: src.maxMemoryPages } : {}),
  });
  if (audit.violations.length > 0) {
    throw new Error(`${label} failed static WASM audit: ${audit.violations[0]}`);
  }
}

async function readResponseWithProgress(
  res: Response,
  expectedBytes: number | undefined,
  onProgress?: WasmProgressCallback,
): Promise<Uint8Array> {
  if (!onProgress || !res.body || typeof res.body.getReader !== "function") {
    const bytes = new Uint8Array(await res.arrayBuffer());
    onProgress?.({
      phase: "downloading",
      loadedBytes: bytes.length,
      totalBytes: bytes.length,
      fromCache: false,
    });
    return bytes;
  }

  const contentEncoding = res.headers?.get("content-encoding")?.trim();
  const contentLengthRaw = res.headers?.get("content-length");
  const contentLength = contentLengthRaw ? Number(contentLengthRaw) : NaN;
  const hasValidLength = Number.isFinite(contentLength) && contentLength > 0;
  // When Content-Encoding (gzip/br) is present, Content-Length is the compressed wire size,
  // while res.body.getReader() yields decompressed bytes; prefer exact uncompressed expectedBytes.
  const totalBytes =
    !contentEncoding && hasValidLength
      ? contentLength
      : expectedBytes && expectedBytes > 0
        ? expectedBytes
        : hasValidLength
          ? contentLength
          : null;

  onProgress({
    phase: "downloading",
    loadedBytes: 0,
    totalBytes,
    fromCache: false,
  });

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
        onProgress({
          phase: "downloading",
          loadedBytes,
          totalBytes: totalBytes !== null && loadedBytes > totalBytes ? loadedBytes : totalBytes,
          fromCache: false,
        });
      }
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      /* ignore */
    }
  }

  return chunks.length === 1 ? chunks[0]! : concatBytes(...chunks);
}

/**
 * Fetches a WASM binary (or reads `src.localPath` via `Bun.file` in non-HTTP Bun runtimes when no
 * `fetchFn` is supplied), verifies its SHA-256 digest against `src.sha256`, and optionally runs
 * `auditWasm` when `src.auditMode` is `"codec" | "verifier" | "signer"`.
 */
export async function fetchVerifiedWasm(
  src: VerifiedWasmSource,
  fetchFn?: FetchLike,
  onProgress?: WasmProgressCallback,
): Promise<Uint8Array> {
  const label = src.label ?? src.url;
  const expected = normalizePin(src.sha256, label);

  let bytes: Uint8Array;
  if (fetchFn || isBrowserHttp()) {
    const url = resolveFetchUrl(src.url);
    onProgress?.({
      phase: "downloading",
      loadedBytes: 0,
      totalBytes: src.expectedBytes && src.expectedBytes > 0 ? src.expectedBytes : null,
      fromCache: false,
    });
    const res = await (fetchFn ?? fetch)(url, { method: "GET" });
    if (!res.ok) {
      throw new Error(`Could not load ${label} (${url}): HTTP ${res.status}`);
    }
    bytes = await readResponseWithProgress(res, src.expectedBytes, onProgress);
  } else {
    const bunRuntime = (
      globalThis as { Bun?: { file: (path: string) => { arrayBuffer: () => Promise<ArrayBuffer> } } }
    ).Bun;
    if (src.localPath && bunRuntime) {
      bytes = new Uint8Array(await bunRuntime.file(src.localPath).arrayBuffer());
    } else if (/^https?:\/\//i.test(src.url) && typeof fetch === "function") {
      onProgress?.({
        phase: "downloading",
        loadedBytes: 0,
        totalBytes: src.expectedBytes && src.expectedBytes > 0 ? src.expectedBytes : null,
        fromCache: false,
      });
      const res = await fetch(src.url, { method: "GET" });
      if (!res.ok) {
        throw new Error(`Could not load ${label} (${src.url}): HTTP ${res.status}`);
      }
      bytes = await readResponseWithProgress(res, src.expectedBytes, onProgress);
    } else {
      throw new Error(`Cannot load ${label} in this environment`);
    }
  }

  onProgress?.({
    phase: "verifying",
    loadedBytes: bytes.length,
    totalBytes: bytes.length,
    fromCache: false,
  });

  const actual = hex(await sha256(bytes));
  if (actual !== expected) {
    throw new Error(
      `${label} failed SHA-256 verification (expected ${expected.slice(0, 12)}…, got ${actual.slice(0, 12)}…)`,
    );
  }

  enforceAudit(bytes, src, label);
  return bytes;
}

/**
 * Fetches a WASM binary (or reads `src.localPath` via `Bun.file` in non-HTTP Bun runtimes).
 * When `src.sha256` is supplied, strictly verifies the SHA-256 pin via `fetchVerifiedWasm`.
 * Used for fixed runtime engine WASMs (`shc2-merkle-decode.wasm`, `shc2-merkle-encode.wasm`)
 * with optional pinning.
 */
export async function fetchWasmBytes(
  src: WasmSource,
  fetchFn?: FetchLike,
  onProgress?: WasmProgressCallback,
): Promise<Uint8Array> {
  if (src.sha256) {
    return fetchVerifiedWasm(src as VerifiedWasmSource, fetchFn, onProgress);
  }
  const label = src.label ?? src.url;
  let bytes: Uint8Array;
  if (fetchFn || isBrowserHttp()) {
    const url = resolveFetchUrl(src.url);
    onProgress?.({
      phase: "downloading",
      loadedBytes: 0,
      totalBytes: src.expectedBytes && src.expectedBytes > 0 ? src.expectedBytes : null,
      fromCache: false,
    });
    const res = await (fetchFn ?? fetch)(url, { method: "GET" });
    if (!res.ok) {
      throw new Error(`Could not load ${label} (${url}): HTTP ${res.status}`);
    }
    bytes = await readResponseWithProgress(res, src.expectedBytes, onProgress);
  } else {
    const bunRuntime = (
      globalThis as { Bun?: { file: (path: string) => { arrayBuffer: () => Promise<ArrayBuffer> } } }
    ).Bun;
    if (src.localPath && bunRuntime) {
      bytes = new Uint8Array(await bunRuntime.file(src.localPath).arrayBuffer());
    } else if (/^https?:\/\//i.test(src.url) && typeof fetch === "function") {
      onProgress?.({
        phase: "downloading",
        loadedBytes: 0,
        totalBytes: src.expectedBytes && src.expectedBytes > 0 ? src.expectedBytes : null,
        fromCache: false,
      });
      const res = await fetch(src.url, { method: "GET" });
      if (!res.ok) {
        throw new Error(`Could not load ${label} (${src.url}): HTTP ${res.status}`);
      }
      bytes = await readResponseWithProgress(res, src.expectedBytes, onProgress);
    } else {
      throw new Error(`Cannot load ${label} in this environment`);
    }
  }
  enforceAudit(bytes, src, label);
  return bytes;
}

/**
 * SHA-256-keyed cache for verified WASM bytes and compiled `WebAssembly.Module` instances.
 * Deduplicates concurrent in-flight fetches/compilations for the same SHA-256 pin and only
 * populates the cache after SHA-256 verification (and optional static audit) succeeds.
 */
export class WasmModuleCache {
  private readonly bytesCache = new Map<string, Uint8Array>();
  private readonly bytesInFlight = new Map<string, Promise<Uint8Array>>();
  private readonly progressListeners = new Map<string, Set<WasmProgressCallback>>();
  private readonly moduleCache = new Map<string, WebAssembly.Module>();
  private readonly moduleInFlight = new Map<string, Promise<WebAssembly.Module>>();
  private readonly auditedModes = new Set<string>();

  private auditKey(sha256Hex: string, src: VerifiedWasmSource): string {
    return `${sha256Hex}|${src.auditMode}|${src.maxMemoryPages ?? ""}`;
  }

  private ensureAudited(sha256Hex: string, bytes: Uint8Array, src: VerifiedWasmSource): void {
    if (!src.auditMode) return;
    const ak = this.auditKey(sha256Hex, src);
    if (this.auditedModes.has(ak)) return;
    enforceAudit(bytes, src, src.label ?? src.url);
    this.auditedModes.add(ak);
  }

  getBytes(
    src: VerifiedWasmSource,
    fetchFn?: FetchLike,
    onProgress?: WasmProgressCallback,
  ): Promise<Uint8Array> {
    const label = src.label ?? src.url;
    let key: string;
    try {
      key = normalizePin(src.sha256, label);
    } catch (e) {
      return Promise.reject(e);
    }

    const cached = this.bytesCache.get(key);
    if (cached) {
      try {
        this.ensureAudited(key, cached, src);
        onProgress?.({
          phase: "verifying",
          loadedBytes: cached.length,
          totalBytes: cached.length,
          fromCache: true,
        });
        return Promise.resolve(cached);
      } catch (e) {
        return Promise.reject(e);
      }
    }

    const inFlight = this.bytesInFlight.get(key);
    if (inFlight) {
      if (onProgress) {
        let set = this.progressListeners.get(key);
        if (!set) {
          set = new Set();
          this.progressListeners.set(key, set);
        }
        set.add(onProgress);
      }
      return inFlight.then((bytes) => {
        this.ensureAudited(key, bytes, src);
        return bytes;
      });
    }

    const listeners = new Set<WasmProgressCallback>();
    if (onProgress) listeners.add(onProgress);
    this.progressListeners.set(key, listeners);

    const dispatchProgress: WasmProgressCallback = (progress) => {
      const active = this.progressListeners.get(key);
      if (!active || active.size === 0) return;
      for (const fn of active) {
        try {
          fn(progress);
        } catch {
          /* ignore listener errors */
        }
      }
    };

    const p = fetchVerifiedWasm(src, fetchFn, dispatchProgress)
      .then((bytes) => {
        this.bytesCache.set(key, bytes);
        if (src.auditMode) {
          this.auditedModes.add(this.auditKey(key, src));
        }
        return bytes;
      })
      .finally(() => {
        this.bytesInFlight.delete(key);
        this.progressListeners.delete(key);
      });
    this.bytesInFlight.set(key, p);
    return p;
  }

  getModule(
    src: VerifiedWasmSource,
    fetchFn?: FetchLike,
    onProgress?: WasmProgressCallback,
  ): Promise<WebAssembly.Module> {
    const label = src.label ?? src.url;
    let key: string;
    try {
      key = normalizePin(src.sha256, label);
    } catch (e) {
      return Promise.reject(e);
    }

    const cachedMod = this.moduleCache.get(key);
    if (cachedMod) {
      const cachedBytes = this.bytesCache.get(key);
      if (cachedBytes) {
        try {
          this.ensureAudited(key, cachedBytes, src);
        } catch (e) {
          return Promise.reject(e);
        }
      }
      return Promise.resolve(cachedMod);
    }

    const inFlight = this.moduleInFlight.get(key);
    if (inFlight) {
      return inFlight.then((mod) => {
        const cachedBytes = this.bytesCache.get(key);
        if (cachedBytes) this.ensureAudited(key, cachedBytes, src);
        return mod;
      });
    }

    const p = this.getBytes(src, fetchFn, onProgress)
      .then(async (bytes) => {
        const mod = await WebAssembly.compile(bytes);
        if (WebAssembly.Module.imports(mod).length > 0) {
          throw new Error(`${label} declares imports`);
        }
        this.moduleCache.set(key, mod);
        return mod;
      })
      .finally(() => {
        this.moduleInFlight.delete(key);
      });
    this.moduleInFlight.set(key, p);
    return p;
  }

  has(sha256Hex: string): boolean {
    const key = sha256Hex.trim().toLowerCase();
    return this.bytesCache.has(key) || this.moduleCache.has(key);
  }

  clear(): void {
    this.bytesCache.clear();
    this.bytesInFlight.clear();
    this.progressListeners.clear();
    this.moduleCache.clear();
    this.moduleInFlight.clear();
    this.auditedModes.clear();
  }
}
