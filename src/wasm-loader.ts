// Shared browser- and Bun-safe SHA-256-verified WASM fetcher, auditor, and deduplicating cache.
// Intentionally avoids ESM module-meta URLs so IIFE browser bundles stay valid.

import { hex, type FetchLike } from "./encoding.ts";
import { sha256 } from "./host.ts";
import { auditWasm } from "./wasm-audit.ts";

const SHA256_HEX_RE = /^[0-9a-f]{64}$/;

export interface VerifiedWasmSource {
  url: string;
  sha256: string;
  label?: string;
  /** Optional repo-relative path for Bun non-HTTP fallback (IIFE-bundle safe). */
  localPath?: string;
  auditMode?: "codec" | "verifier" | "signer" | false;
  maxMemoryPages?: number;
}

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

function enforceAudit(bytes: Uint8Array, src: VerifiedWasmSource, label: string): void {
  if (!src.auditMode) return;
  const audit = auditWasm(bytes, {
    mode: src.auditMode,
    ...(src.maxMemoryPages !== undefined ? { maxMemoryPages: src.maxMemoryPages } : {}),
  });
  if (audit.violations.length > 0) {
    throw new Error(`${label} failed static WASM audit: ${audit.violations[0]}`);
  }
}

/**
 * Fetches a WASM binary (or reads `src.localPath` via `Bun.file` in non-HTTP Bun runtimes when no
 * `fetchFn` is supplied), verifies its SHA-256 digest against `src.sha256`, and optionally runs
 * `auditWasm` when `src.auditMode` is `"codec" | "verifier" | "signer"`.
 */
export async function fetchVerifiedWasm(
  src: VerifiedWasmSource,
  fetchFn?: FetchLike,
): Promise<Uint8Array> {
  const label = src.label ?? src.url;
  const expected = normalizePin(src.sha256, label);

  let bytes: Uint8Array;
  if (fetchFn || isBrowserHttp()) {
    const url = resolveFetchUrl(src.url);
    const res = await (fetchFn ?? fetch)(url, { method: "GET" });
    if (!res.ok) {
      throw new Error(`Could not load ${label} (${url}): HTTP ${res.status}`);
    }
    bytes = new Uint8Array(await res.arrayBuffer());
  } else {
    const bunRuntime = (
      globalThis as { Bun?: { file: (path: string) => { arrayBuffer: () => Promise<ArrayBuffer> } } }
    ).Bun;
    if (src.localPath && bunRuntime) {
      bytes = new Uint8Array(await bunRuntime.file(src.localPath).arrayBuffer());
    } else if (/^https?:\/\//i.test(src.url) && typeof fetch === "function") {
      const res = await fetch(src.url, { method: "GET" });
      if (!res.ok) {
        throw new Error(`Could not load ${label} (${src.url}): HTTP ${res.status}`);
      }
      bytes = new Uint8Array(await res.arrayBuffer());
    } else {
      throw new Error(`Cannot load ${label} in this environment`);
    }
  }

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
 * SHA-256-keyed cache for verified WASM bytes and compiled `WebAssembly.Module` instances.
 * Deduplicates concurrent in-flight fetches/compilations for the same SHA-256 pin and only
 * populates the cache after SHA-256 verification (and optional static audit) succeeds.
 */
export class WasmModuleCache {
  private readonly bytesCache = new Map<string, Uint8Array>();
  private readonly bytesInFlight = new Map<string, Promise<Uint8Array>>();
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

  getBytes(src: VerifiedWasmSource, fetchFn?: FetchLike): Promise<Uint8Array> {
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
        return Promise.resolve(cached);
      } catch (e) {
        return Promise.reject(e);
      }
    }

    const inFlight = this.bytesInFlight.get(key);
    if (inFlight) {
      return inFlight.then((bytes) => {
        this.ensureAudited(key, bytes, src);
        return bytes;
      });
    }

    const p = fetchVerifiedWasm(src, fetchFn)
      .then((bytes) => {
        this.bytesCache.set(key, bytes);
        if (src.auditMode) {
          this.auditedModes.add(this.auditKey(key, src));
        }
        return bytes;
      })
      .finally(() => {
        this.bytesInFlight.delete(key);
      });
    this.bytesInFlight.set(key, p);
    return p;
  }

  getModule(src: VerifiedWasmSource, fetchFn?: FetchLike): Promise<WebAssembly.Module> {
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

    const p = this.getBytes(src, fetchFn)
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
    this.moduleCache.clear();
    this.moduleInFlight.clear();
    this.auditedModes.clear();
  }
}
