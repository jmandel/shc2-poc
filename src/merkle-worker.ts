// Dedicated persistent Web Worker host for unified Merkle v1 WASMs:
//   - `decode` engine: `shc2-merkle-decode.wasm` (Viewer: inspectManifest, putObject, decode)
//   - `encode` engine: `shc2-merkle-encode.wasm` (Compose: inspectManifest, putObject, prepare, encode)
//
// Zero main-thread WASM instantiation, Brotli decompression (`shc2_put_object`), `shc2_decode`,
// `shc2_prepare`, or `shc2_encode` in browsers: all heavy work runs inside ONE persistent
// Blob Web Worker whose WASM linear memory stays warm across subsequent card scans, edits,
// and iterative QR budget-thinning loops.
//
// Falls back cleanly to direct `decodeMerkleCard` / `encodeMerkleCard` / `prepareBundle` when
// Web Workers are unavailable (`typeof Worker === "undefined"`) or `opts.useWorker === false`.

import {
  MerkleObjectFetcher,
  normalizeManifestObject,
  normalizeSha256Hex,
  type FetchedMerkleObject,
  type MerkleFetchProgress,
  type MerkleManifest,
} from "./merkle-store.ts";
import {
  decodeMerkleCard,
  encodeMerkleCard,
  MerkleWasmError,
  parseMerkleCardHeader,
  type DecodedMerkleCardResult,
  type DecodeMerkleCardOptions,
  type EncodedMerkleCardResult,
  type EncodeMerkleCardOptions,
  type MerkleCardHeader,
  type MerkleEncodeOptions,
  type MerkleWasmLoadOptions,
} from "./merkle-wasm.ts";
import {
  prepareBundle,
  prepareBundleSync,
  resolvePreparePolicy,
  type PrepareBundleResult,
  type PreparePolicy,
  type ResolvedPreparePolicy,
  type ThinningReport,
} from "./prepare.ts";
import {
  fetchWasmBytes,
  MERKLE_DECODE_WASM_DEFAULT_URL,
  MERKLE_DECODE_WASM_LOCAL_PATH,
  MERKLE_ENCODE_WASM_DEFAULT_URL,
  MERKLE_ENCODE_WASM_LOCAL_PATH,
} from "./wasm-loader.ts";
import type { EmbeddedLink } from "./host.ts";

export type MerkleWorkerEngine = "decode" | "encode";

export type MerkleWorkerProgress =
  | {
      stage: "wasm-download";
      engine: MerkleWorkerEngine;
      loadedBytes: number;
      totalBytes: number | null;
      fromCache: boolean;
    }
  | {
      stage: "wasm-compile";
      engine: MerkleWorkerEngine;
      loadedBytes: number;
      totalBytes: number;
      fromCache: boolean;
    }
  | {
      stage: "fetch";
      fetch: MerkleFetchProgress;
    }
  | {
      stage: "hydrating";
      engine: MerkleWorkerEngine;
      hydratedCount: number;
      totalCount: number;
      currentSha256: string;
      bytes: number;
      skipped: boolean;
    }
  | {
      stage: "decoding";
      engine: MerkleWorkerEngine;
    }
  | {
      stage: "preparing";
      engine: MerkleWorkerEngine;
    }
  | {
      stage: "encoding";
      engine: MerkleWorkerEngine;
    };

export type MerkleWorkerProgressCallback = (progress: MerkleWorkerProgress) => void;

export interface MerkleWorkerInitOptions extends MerkleWasmLoadOptions {
  /** Optional uncompressed WASM size hint (bytes) for deterministic download progress. */
  expectedBytes?: number;
}

export interface DecodeMerkleCardWorkerOptions extends DecodeMerkleCardOptions {
  /** Override Worker usage (default: true whenever Web Worker + Blob URL APIs are available). */
  useWorker?: boolean;
  /** Optional shared or dedicated worker client instance (defaults to persistent singleton). */
  workerClient?: MerkleWorkerClient;
  /** End-to-end streaming progress callback (WASM init, pack fetch, Worker hydration, decode). */
  onWorkerProgress?: MerkleWorkerProgressCallback;
}

export interface EncodeMerkleCardWorkerOptions extends EncodeMerkleCardOptions {
  /** Override Worker usage (default: true whenever Web Worker + Blob URL APIs are available). */
  useWorker?: boolean;
  /** Optional shared or dedicated worker client instance (defaults to persistent singleton). */
  workerClient?: MerkleWorkerClient;
  /** End-to-end streaming progress callback (WASM init, pack fetch, Worker hydration, prepare/encode). */
  onWorkerProgress?: MerkleWorkerProgressCallback;
}

export interface PrepareBundleWorkerOptions {
  useWorker?: boolean;
  workerClient?: MerkleWorkerClient;
  encoderOpts?: MerkleWorkerInitOptions;
  onWorkerProgress?: MerkleWorkerProgressCallback;
}

/* ---------- Inline Self-Contained Blob Web Worker Script ---------- */

const MERKLE_WORKER_SCRIPT = `
const utf8Enc = new TextEncoder();
const utf8Dec = new TextDecoder("utf-8", { fatal: true });
const utf8DecLoose = new TextDecoder("utf-8");

const engines = { decode: null, encode: null };
const initInFlight = { decode: null, encode: null };
const initWaiters = { decode: new Set(), encode: new Set() };

function toHex(bytes) {
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, "0");
  }
  return out;
}

function concatChunks(chunks, totalLen) {
  if (chunks.length === 1) return chunks[0];
  const out = new Uint8Array(totalLen);
  let off = 0;
  for (let i = 0; i < chunks.length; i++) {
    out.set(chunks[i], off);
    off += chunks[i].byteLength;
  }
  return out;
}

function makeWasmError(rawStatus, message) {
  const code =
    rawStatus === -1
      ? "FORMAT"
      : rawStatus === -2
        ? "NOT_FOUND"
        : rawStatus === -3
          ? "INTEGRITY"
          : "INTERNAL";
  const err = new Error(message || ("shc2-merkle WASM error (" + code + ", rc=" + rawStatus + ")"));
  err.code = code;
  err.rawStatus = rawStatus;
  return err;
}

function validateExports(exports, engineName) {
  const label = engineName === "encode" ? "shc2-merkle-encode.wasm" : "shc2-merkle-decode.wasm";
  if (!(exports.memory instanceof WebAssembly.Memory)) {
    throw makeWasmError(-4, label + " missing exported WebAssembly.Memory 'memory'");
  }
  const required = [
    "alloc",
    "dealloc",
    "shc2_result_ptr",
    "shc2_result_len",
    "shc2_put_object",
    "shc2_has_object",
    "shc2_register_alias",
    "shc2_set_a0_baseline",
    "shc2_inspect_header",
    "shc2_decode",
  ];
  if (engineName === "encode") {
    required.push("shc2_encode", "shc2_prepare");
  }
  for (let i = 0; i < required.length; i++) {
    if (typeof exports[required[i]] !== "function") {
      throw makeWasmError(-4, label + " missing required WASM export '" + required[i] + "'");
    }
  }
  return exports;
}

function withBytes(raw, bytes, fn) {
  if (bytes.length === 0) return fn(0, 0);
  const ptr = raw.alloc(bytes.length) >>> 0;
  if (ptr === 0) {
    throw makeWasmError(-4, "WASM alloc(" + bytes.length + ") returned null");
  }
  try {
    new Uint8Array(raw.memory.buffer, ptr, bytes.length).set(bytes);
    return fn(ptr, bytes.length);
  } finally {
    raw.dealloc(ptr, bytes.length);
  }
}

function readResultBytes(raw, lenOverride) {
  const ptr = raw.shc2_result_ptr() >>> 0;
  const len = lenOverride !== undefined ? lenOverride : (raw.shc2_result_len() >>> 0);
  if (len === 0) return new Uint8Array(0);
  return new Uint8Array(raw.memory.buffer, ptr, len).slice();
}

function readResultString(raw, lenOverride) {
  return utf8Dec.decode(readResultBytes(raw, lenOverride));
}

function throwIfError(raw, rc) {
  if (rc < 0) {
    const errBytes = readResultBytes(raw);
    const msg = errBytes.length > 0 ? utf8DecLoose.decode(errBytes) : ("WASM returned error code " + rc);
    throw makeWasmError(rc, msg);
  }
  return rc;
}

function putObjectOnEngine(eng, sha256, bytes) {
  if (eng.loadedHashes.has(sha256)) {
    return { alreadyLoaded: true, bytes: bytes.length };
  }
  const rc = withBytes(eng.raw, bytes, (ptr, len) => eng.raw.shc2_put_object(ptr, len));
  throwIfError(eng.raw, rc);
  const actual = readResultString(eng.raw, rc);
  if (actual !== sha256) {
    throw makeWasmError(-3, "WASM SHA-256 mismatch: expected " + sha256 + ", got " + actual);
  }
  eng.loadedHashes.add(actual);
  return { alreadyLoaded: false, bytes: bytes.length };
}

function broadcastInitProgress(engineName, progress) {
  const waiters = initWaiters[engineName];
  if (!waiters || waiters.size === 0) return;
  for (const reqId of waiters) {
    self.postMessage({ id: reqId, type: "progress", ...progress });
  }
}

async function fetchWasmInWorker(engineName, url, expectedBytes) {
  broadcastInitProgress(engineName, {
    stage: "wasm-download",
    engine: engineName,
    loadedBytes: 0,
    totalBytes: expectedBytes && expectedBytes > 0 ? expectedBytes : null,
    fromCache: false,
  });
  const res = await fetch(url, { method: "GET" });
  if (!res.ok) {
    throw makeWasmError(-4, "Could not load " + url + ": HTTP " + res.status);
  }
  const contentEncoding = res.headers && res.headers.get("content-encoding");
  const contentLengthRaw = res.headers && res.headers.get("content-length");
  const contentLength = contentLengthRaw ? Number(contentLengthRaw) : NaN;
  const hasValidLength = Number.isFinite(contentLength) && contentLength > 0;
  const totalBytes =
    !contentEncoding && hasValidLength
      ? contentLength
      : expectedBytes && expectedBytes > 0
        ? expectedBytes
        : hasValidLength
          ? contentLength
          : null;

  if (!res.body || typeof res.body.getReader !== "function") {
    const bytes = new Uint8Array(await res.arrayBuffer());
    broadcastInitProgress(engineName, {
      stage: "wasm-download",
      engine: engineName,
      loadedBytes: bytes.length,
      totalBytes: bytes.length,
      fromCache: false,
    });
    return bytes;
  }

  broadcastInitProgress(engineName, {
    stage: "wasm-download",
    engine: engineName,
    loadedBytes: 0,
    totalBytes,
    fromCache: false,
  });

  const reader = res.body.getReader();
  const chunks = [];
  let loadedBytes = 0;
  let lastEmit = 0;

  try {
    while (true) {
      const step = await reader.read();
      if (step.done) break;
      if (step.value && step.value.byteLength > 0) {
        const chunk = step.value instanceof Uint8Array ? step.value : new Uint8Array(step.value);
        chunks.push(chunk);
        loadedBytes += chunk.byteLength;
        const now = performance.now();
        if (lastEmit === 0 || now - lastEmit >= 60) {
          lastEmit = now;
          broadcastInitProgress(engineName, {
            stage: "wasm-download",
            engine: engineName,
            loadedBytes,
            totalBytes: totalBytes !== null && loadedBytes > totalBytes ? loadedBytes : totalBytes,
            fromCache: false,
          });
        }
      }
    }
  } finally {
    try { reader.releaseLock(); } catch {}
  }

  const full = concatChunks(chunks, loadedBytes);
  broadcastInitProgress(engineName, {
    stage: "wasm-download",
    engine: engineName,
    loadedBytes: full.length,
    totalBytes: full.length,
    fromCache: false,
  });
  return full;
}

async function ensureEngine(engineName, reqId, opts) {
  if (engines[engineName]) {
    return { eng: engines[engineName], fromCache: true };
  }
  initWaiters[engineName].add(reqId);
  try {
    if (!initInFlight[engineName]) {
      initInFlight[engineName] = (async () => {
        let bytes = opts.wasmBytes ? (opts.wasmBytes instanceof Uint8Array ? opts.wasmBytes : new Uint8Array(opts.wasmBytes)) : null;
        if (!bytes) {
          if (!opts.url) {
            throw makeWasmError(-4, "Merkle worker init requires url or wasmBytes");
          }
          bytes = await fetchWasmInWorker(engineName, opts.url, opts.expectedBytes);
        }
        if (opts.sha256 && globalThis.crypto && globalThis.crypto.subtle) {
          const digest = new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", bytes));
          const actual = toHex(digest);
          const expected = String(opts.sha256).trim().toLowerCase();
          if (actual !== expected) {
            throw makeWasmError(-3, "WASM SHA-256 verification failed (expected " + expected.slice(0, 12) + "..., got " + actual.slice(0, 12) + "...)");
          }
        }
        broadcastInitProgress(engineName, {
          stage: "wasm-compile",
          engine: engineName,
          loadedBytes: bytes.length,
          totalBytes: bytes.length,
          fromCache: false,
        });
        const mod = await WebAssembly.compile(bytes);
        const imports = WebAssembly.Module.imports(mod);
        if (imports.length > 0) {
          throw makeWasmError(-4, "Merkle WASM must declare zero imports");
        }
        const instance = await WebAssembly.instantiate(mod, {});
        const raw = validateExports(instance.exports, engineName);
        const eng = { raw, loadedHashes: new Set() };
        engines[engineName] = eng;
        return eng;
      })().finally(() => {
        initInFlight[engineName] = null;
      });
    }
    const eng = await initInFlight[engineName];
    return { eng, fromCache: false };
  } finally {
    initWaiters[engineName].delete(reqId);
  }
}

async function requireEngine(engineName) {
  if (engines[engineName]) return engines[engineName];
  if (initInFlight[engineName]) {
    return await initInFlight[engineName];
  }
  throw makeWasmError(-4, "Merkle worker engine '" + engineName + "' is not initialized");
}

self.onmessage = async (ev) => {
  const msg = ev.data || {};
  const id = msg.id;
  const engineName = msg.engine === "encode" ? "encode" : "decode";

  try {
    if (msg.cmd === "init") {
      const { eng, fromCache } = await ensureEngine(engineName, id, msg);
      self.postMessage({
        id,
        ok: true,
        fromCache,
        memoryBytes: eng.raw.memory.buffer.byteLength,
      });
      return;
    }

    const eng = await requireEngine(engineName);

    if (msg.cmd === "inspectManifest") {
      const bytes = msg.bytes instanceof Uint8Array ? msg.bytes : new Uint8Array(msg.bytes);
      if (typeof eng.raw.shc2_inspect_manifest !== "function") {
        throw makeWasmError(-4, "WASM module does not export shc2_inspect_manifest");
      }
      const rc = withBytes(eng.raw, bytes, (ptr, len) => eng.raw.shc2_inspect_manifest(ptr, len));
      throwIfError(eng.raw, rc);
      const manifest = JSON.parse(readResultString(eng.raw, rc));
      self.postMessage({ id, ok: true, manifest });
      return;
    }

    if (msg.cmd === "putObject") {
      const bytes = msg.bytes instanceof Uint8Array ? msg.bytes : new Uint8Array(msg.bytes);
      const res = putObjectOnEngine(eng, msg.sha256, bytes);
      self.postMessage({
        id,
        ok: true,
        sha256: msg.sha256,
        alreadyLoaded: res.alreadyLoaded,
        bytes: res.bytes,
        memoryBytes: eng.raw.memory.buffer.byteLength,
      });
      return;
    }

    if (msg.cmd === "decode") {
      const cardBytes = msg.cardBytes instanceof Uint8Array ? msg.cardBytes : new Uint8Array(msg.cardBytes);
      if (Array.isArray(msg.objects) && msg.objects.length > 0) {
        const total = msg.objects.length;
        for (let i = 0; i < total; i++) {
          const item = msg.objects[i];
          const b = item.bytes instanceof Uint8Array ? item.bytes : new Uint8Array(item.bytes);
          const putRes = putObjectOnEngine(eng, item.sha256, b);
          self.postMessage({
            id,
            type: "progress",
            stage: "hydrating",
            engine: engineName,
            hydratedCount: i + 1,
            totalCount: total,
            currentSha256: item.sha256,
            bytes: putRes.bytes,
            skipped: putRes.alreadyLoaded,
          });
        }
      }
      if (Array.isArray(msg.aliasMap)) {
        for (let i = 0; i < msg.aliasMap.length; i++) {
          const pair = msg.aliasMap[i];
          const hashBytes = utf8Enc.encode(pair[1]);
          const rc = withBytes(eng.raw, hashBytes, (ptr, len) => eng.raw.shc2_register_alias(pair[0], ptr, len));
          throwIfError(eng.raw, rc);
        }
      }
      if (msg.a0BaselineHash) {
        const hashBytes = utf8Enc.encode(msg.a0BaselineHash);
        const rc = withBytes(eng.raw, hashBytes, (ptr, len) => eng.raw.shc2_set_a0_baseline(ptr, len));
        throwIfError(eng.raw, rc);
      }

      const hRc = withBytes(eng.raw, cardBytes, (ptr, len) => eng.raw.shc2_inspect_header(ptr, len));
      throwIfError(eng.raw, hRc);
      const header = JSON.parse(readResultString(eng.raw, hRc));

      self.postMessage({ id, type: "progress", stage: "decoding", engine: engineName });

      const t0 = performance.now();
      const rc = withBytes(eng.raw, cardBytes, (ptr, len) => eng.raw.shc2_decode(ptr, len));
      throwIfError(eng.raw, rc);
      const text = readResultString(eng.raw, rc);
      const milliseconds = performance.now() - t0;

      self.postMessage({
        id,
        ok: true,
        text,
        header,
        milliseconds,
        memoryBytes: eng.raw.memory.buffer.byteLength,
      });
      return;
    }

    if (msg.cmd === "prepare") {
      if (typeof eng.raw.shc2_prepare !== "function") {
        throw makeWasmError(-4, "WASM module does not export shc2_prepare");
      }
      self.postMessage({ id, type: "progress", stage: "preparing", engine: engineName });
      const jsonBytes = utf8Enc.encode(msg.jsonText);
      const policyBytes = msg.policyJson ? utf8Enc.encode(msg.policyJson) : new Uint8Array(0);
      const t0 = performance.now();
      const rc = withBytes(eng.raw, jsonBytes, (jPtr, jLen) =>
        withBytes(eng.raw, policyBytes, (pPtr, pLen) => eng.raw.shc2_prepare(jPtr, jLen, pPtr, pLen)),
      );
      throwIfError(eng.raw, rc);
      const text = readResultString(eng.raw, rc);
      const milliseconds = performance.now() - t0;
      self.postMessage({
        id,
        ok: true,
        text,
        milliseconds,
        memoryBytes: eng.raw.memory.buffer.byteLength,
      });
      return;
    }

    if (msg.cmd === "encode") {
      if (typeof eng.raw.shc2_encode !== "function") {
        throw makeWasmError(-4, "WASM module does not export shc2_encode");
      }
      if (Array.isArray(msg.objects) && msg.objects.length > 0) {
        const total = msg.objects.length;
        for (let i = 0; i < total; i++) {
          const item = msg.objects[i];
          const b = item.bytes instanceof Uint8Array ? item.bytes : new Uint8Array(item.bytes);
          const putRes = putObjectOnEngine(eng, item.sha256, b);
          self.postMessage({
            id,
            type: "progress",
            stage: "hydrating",
            engine: engineName,
            hydratedCount: i + 1,
            totalCount: total,
            currentSha256: item.sha256,
            bytes: putRes.bytes,
            skipped: putRes.alreadyLoaded,
          });
        }
      }
      if (msg.a0BaselineHash) {
        const hashBytes = utf8Enc.encode(msg.a0BaselineHash);
        const rc = withBytes(eng.raw, hashBytes, (ptr, len) => eng.raw.shc2_set_a0_baseline(ptr, len));
        throwIfError(eng.raw, rc);
      }
      if (msg.alias !== undefined && msg.alias !== null && msg.manifestHash) {
        const hashBytes = utf8Enc.encode(msg.manifestHash);
        const rc = withBytes(eng.raw, hashBytes, (ptr, len) => eng.raw.shc2_register_alias(msg.alias, ptr, len));
        throwIfError(eng.raw, rc);
      }

      self.postMessage({ id, type: "progress", stage: "encoding", engine: engineName });

      const jsonBytes = utf8Enc.encode(msg.jsonText);
      const manifestBytes = msg.manifestHash ? utf8Enc.encode(msg.manifestHash) : new Uint8Array(0);
      const flags = Number(msg.flags || 0) & 0xff;

      const t0 = performance.now();
      const rc = withBytes(eng.raw, jsonBytes, (jPtr, jLen) =>
        withBytes(eng.raw, manifestBytes, (mPtr, mLen) => eng.raw.shc2_encode(jPtr, jLen, mPtr, mLen, flags)),
      );
      throwIfError(eng.raw, rc);
      const bytes = readResultBytes(eng.raw, rc);
      const milliseconds = performance.now() - t0;

      self.postMessage(
        {
          id,
          ok: true,
          bytes,
          milliseconds,
          memoryBytes: eng.raw.memory.buffer.byteLength,
        },
        [bytes.buffer],
      );
      return;
    }

    throw makeWasmError(-4, "Unknown merkle worker command: " + String(msg.cmd));
  } catch (err) {
    const rawStatus = typeof err?.rawStatus === "number" ? err.rawStatus : -4;
    const message = err && err.message ? String(err.message) : String(err);
    self.postMessage({ id, ok: false, rawStatus, message });
  }
};
`;

/* ---------- Runtime Detection & Helpers ---------- */

export function canUseMerkleWorker(): boolean {
  return (
    typeof Worker !== "undefined" &&
    typeof Blob !== "undefined" &&
    typeof URL !== "undefined" &&
    typeof URL.createObjectURL === "function"
  );
}

function isBrowserHttp(): boolean {
  return typeof location !== "undefined" && /^https?:/.test(location.href);
}

function resolveAbsoluteUrl(rawUrl: string): string | null {
  if (/^https?:\/\//i.test(rawUrl)) return rawUrl;
  if (isBrowserHttp()) {
    return new URL(rawUrl, location.href).href;
  }
  return null;
}

function encodeFrameFlags(opts: MerkleEncodeOptions, hasManifest: boolean): number {
  if (opts.flags !== undefined) return opts.flags & 0xff;
  if (
    opts.hashMode === undefined &&
    opts.useView === undefined &&
    opts.useTable === undefined &&
    opts.usePrior === undefined &&
    opts.useVocabZipf === undefined
  ) {
    return 0;
  }
  const hashMode = opts.hashMode ?? (hasManifest ? 3 : 0);
  const useView = opts.useView ?? hasManifest;
  const useTable = opts.useTable ?? hasManifest;
  const usePrior = opts.usePrior ?? hasManifest;
  const useVocabZipf = opts.useVocabZipf ?? hasManifest;
  return (
    (hashMode & 0x03) |
    (useView ? 0x10 : 0) |
    (useTable ? 0x20 : 0) |
    (usePrior ? 0x40 : 0) |
    (useVocabZipf ? 0x80 : 0)
  );
}

function lookupAlias(
  alias: number,
  aliasMap?: ReadonlyMap<number, string> | Readonly<Record<number, string>>,
): string | undefined {
  if (!aliasMap) return undefined;
  if (aliasMap instanceof Map) return aliasMap.get(alias);
  return (aliasMap as Record<number, string>)[alias];
}

function splitDecodedCardDoc(doc: any): { bundle?: any; shlink?: EmbeddedLink } {
  if (doc && typeof doc === "object" && !Array.isArray(doc)) {
    if (doc.resourceType === "Bundle") {
      return { bundle: doc };
    }
    const out: { bundle?: any; shlink?: EmbeddedLink } = {};
    if (doc.bundle !== undefined) out.bundle = doc.bundle;
    if (doc.shlink !== undefined) out.shlink = doc.shlink as EmbeddedLink;
    return out;
  }
  return {};
}

/* ---------- Persistent MerkleWorkerClient ---------- */

interface PendingRequest {
  resolve: (value: any) => void;
  reject: (err: Error) => void;
  onProgress?: MerkleWorkerProgressCallback;
}

/**
 * Persistent Web Worker RPC client holding lazy `"decode"` (`shc2-merkle-decode.wasm`) and
 * `"encode"` (`shc2-merkle-encode.wasm`) WASM instances off the main thread.
 */
export class MerkleWorkerClient {
  private worker: Worker | null = null;
  private blobUrl: string | null = null;
  private nextId = 1;
  private readonly pending = new Map<number, PendingRequest>();

  private readonly engineReady: Record<MerkleWorkerEngine, boolean> = {
    decode: false,
    encode: false,
  };
  private readonly initPromises: Record<MerkleWorkerEngine, Promise<{ fromCache: boolean; memoryBytes: number }> | null> = {
    decode: null,
    encode: null,
  };
  private readonly initProgressListeners: Record<MerkleWorkerEngine, Set<MerkleWorkerProgressCallback>> = {
    decode: new Set(),
    encode: new Set(),
  };
  private readonly loadedHashes: Record<MerkleWorkerEngine, Set<string>> = {
    decode: new Set(),
    encode: new Set(),
  };
  private readonly putInFlight: Record<MerkleWorkerEngine, Map<string, Promise<{ alreadyLoaded: boolean; bytes: number }>>> = {
    decode: new Map(),
    encode: new Map(),
  };

  private ensureWorker(): Worker {
    if (this.worker) return this.worker;
    if (!canUseMerkleWorker()) {
      throw new Error("Web Workers are not available in this environment");
    }
    const blobUrl = URL.createObjectURL(new Blob([MERKLE_WORKER_SCRIPT], { type: "text/javascript" }));
    const worker = new Worker(blobUrl, { type: "module" });
    this.blobUrl = blobUrl;
    this.worker = worker;

    worker.onmessage = (ev: MessageEvent) => {
      const data = ev.data as Record<string, any> | null;
      if (!data || typeof data.id !== "number") return;
      const req = this.pending.get(data.id);
      if (!req) return;

      if (data.type === "progress") {
        req.onProgress?.(data as unknown as MerkleWorkerProgress);
        return;
      }

      this.pending.delete(data.id);
      if (data.ok) {
        req.resolve(data);
      } else {
        const rawStatus = typeof data.rawStatus === "number" ? data.rawStatus : -4;
        req.reject(new MerkleWasmError(rawStatus, String(data.message || "Merkle worker error")));
      }
    };

    worker.onerror = (ev: ErrorEvent) => {
      const err = new MerkleWasmError(-4, ev.message || "Merkle worker crashed");
      this.failAllAndReset(err);
    };

    return worker;
  }

  private failAllAndReset(err: Error): void {
    const all = Array.from(this.pending.values());
    this.pending.clear();
    this.terminateWorkerOnly();
    for (const req of all) {
      req.reject(err);
    }
  }

  private terminateWorkerOnly(): void {
    if (this.worker) {
      try {
        this.worker.terminate();
      } catch {
        /* ignore */
      }
      this.worker = null;
    }
    if (this.blobUrl) {
      try {
        URL.revokeObjectURL(this.blobUrl);
      } catch {
        /* ignore */
      }
      this.blobUrl = null;
    }
    this.engineReady.decode = false;
    this.engineReady.encode = false;
    this.initPromises.decode = null;
    this.initPromises.encode = null;
    this.loadedHashes.decode.clear();
    this.loadedHashes.encode.clear();
    this.putInFlight.decode.clear();
    this.putInFlight.encode.clear();
  }

  private rpc<T>(
    payload: Record<string, unknown>,
    transfer?: Transferable[],
    onProgress?: MerkleWorkerProgressCallback,
  ): Promise<T> {
    const worker = this.ensureWorker();
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve, reject, onProgress });
      try {
        if (transfer && transfer.length > 0) {
          worker.postMessage({ ...payload, id }, transfer);
        } else {
          worker.postMessage({ ...payload, id });
        }
      } catch (e) {
        this.pending.delete(id);
        reject(e instanceof Error ? e : new Error(String(e)));
      }
    });
  }

  /** Returns true if the specified WASM engine is already instantiated in the persistent Worker. */
  isEngineReady(engine: MerkleWorkerEngine): boolean {
    return this.engineReady[engine] && this.worker !== null;
  }

  /** Returns true if the given SHA-256 MKV1 object is already hydrated inside the Worker's WASM store. */
  hasLoadedObject(engine: MerkleWorkerEngine, sha256: string): boolean {
    return this.loadedHashes[engine].has(normalizeSha256Hex(sha256));
  }

  /**
   * Lazily initializes `"decode"` (`shc2-merkle-decode.wasm`) or `"encode"` (`shc2-merkle-encode.wasm`)
   * inside the persistent Worker. Concurrent calls share one in-flight download/compile and fan out
   * live `wasm-download` / `wasm-compile` progress callbacks to every caller.
   */
  async init(
    engine: MerkleWorkerEngine,
    opts: MerkleWorkerInitOptions = {},
    onProgress?: MerkleWorkerProgressCallback,
  ): Promise<{ fromCache: boolean; memoryBytes: number }> {
    if (this.engineReady[engine] && this.worker) {
      onProgress?.({
        stage: "wasm-compile",
        engine,
        loadedBytes: 0,
        totalBytes: 0,
        fromCache: true,
      });
      return { fromCache: true, memoryBytes: 0 };
    }

    if (onProgress) {
      this.initProgressListeners[engine].add(onProgress);
    }

    if (this.initPromises[engine]) {
      try {
        return await this.initPromises[engine]!;
      } finally {
        if (onProgress) this.initProgressListeners[engine].delete(onProgress);
      }
    }

    const dispatchInitProgress: MerkleWorkerProgressCallback = (ev) => {
      for (const fn of this.initProgressListeners[engine]) {
        try {
          fn(ev);
        } catch {
          /* ignore listener errors */
        }
      }
    };

    const defaults =
      engine === "encode"
        ? {
            url: MERKLE_ENCODE_WASM_DEFAULT_URL,
            localPath: MERKLE_ENCODE_WASM_LOCAL_PATH,
            label: "shc2-merkle-encode.wasm",
          }
        : {
            url: MERKLE_DECODE_WASM_DEFAULT_URL,
            localPath: MERKLE_DECODE_WASM_LOCAL_PATH,
            label: "shc2-merkle-decode.wasm",
          };

    const promise = (async () => {
      let wasmBytesCopy: Uint8Array | undefined;
      let workerUrl: string | undefined;

      if (opts.wasmBytes) {
        wasmBytesCopy = opts.wasmBytes.slice();
      } else {
        const absUrl = resolveAbsoluteUrl(opts.url ?? defaults.url);
        const canWorkerFetchDirectly = Boolean(absUrl) && !opts.fetchFn && isBrowserHttp();
        if (canWorkerFetchDirectly) {
          workerUrl = absUrl!;
        } else {
          // Non-HTTP Bun runtime (localPath) or custom mock fetchFn: fetch bytes on host, compile inside Worker!
          const loaded = await fetchWasmBytes(
            {
              url: opts.url ?? defaults.url,
              sha256: opts.sha256,
              localPath: opts.localPath ?? defaults.localPath,
              expectedBytes: opts.expectedBytes,
              label: defaults.label,
              auditMode: false,
            },
            opts.fetchFn,
            (wp) => {
              if (wp.phase === "downloading") {
                dispatchInitProgress({
                  stage: "wasm-download",
                  engine,
                  loadedBytes: wp.loadedBytes,
                  totalBytes: wp.totalBytes,
                  fromCache: wp.fromCache,
                });
              }
            },
          );
          wasmBytesCopy = loaded.slice();
        }
      }

      const transfer: Transferable[] = wasmBytesCopy ? [wasmBytesCopy.buffer] : [];
      const res = await this.rpc<{ fromCache: boolean; memoryBytes: number }>(
        {
          cmd: "init",
          engine,
          ...(workerUrl ? { url: workerUrl } : {}),
          ...(wasmBytesCopy ? { wasmBytes: wasmBytesCopy } : {}),
          ...(opts.sha256 ? { sha256: opts.sha256 } : {}),
          ...(opts.expectedBytes ? { expectedBytes: opts.expectedBytes } : {}),
        },
        transfer,
        dispatchInitProgress,
      );
      this.engineReady[engine] = true;
      return { fromCache: res.fromCache, memoryBytes: res.memoryBytes };
    })().finally(() => {
      this.initPromises[engine] = null;
      this.initProgressListeners[engine].clear();
    });

    this.initPromises[engine] = promise;
    try {
      return await promise;
    } finally {
      if (onProgress) this.initProgressListeners[engine].delete(onProgress);
    }
  }

  /** Inspects a raw (possibly Brotli-compressed) MKV1 manifest blob inside the Worker. */
  async inspectManifest(engine: MerkleWorkerEngine, rawMkv1Bytes: Uint8Array): Promise<MerkleManifest> {
    const copy = rawMkv1Bytes.slice();
    const res = await this.rpc<{ manifest: unknown }>(
      { cmd: "inspectManifest", engine, bytes: copy },
      [copy.buffer],
    );
    return normalizeManifestObject(res.manifest);
  }

  /**
   * Hydrates a single MKV1 object into the Worker's persistent WASM `MerkleStore` off the main thread.
   * Deduplicates in-flight transfers and skips copying altogether if already hydrated!
   */
  async putObject(
    engine: MerkleWorkerEngine,
    sha256Hex: string,
    rawMkv1Bytes: Uint8Array,
  ): Promise<{ alreadyLoaded: boolean; bytes: number }> {
    const norm = normalizeSha256Hex(sha256Hex);
    if (this.loadedHashes[engine].has(norm)) {
      return { alreadyLoaded: true, bytes: rawMkv1Bytes.length };
    }
    const existing = this.putInFlight[engine].get(norm);
    if (existing) return existing;

    // Copy once before transferring so caller's cache retains an intact Uint8Array!
    const copy = rawMkv1Bytes.slice();
    const p = this.rpc<{ alreadyLoaded: boolean; bytes: number }>(
      { cmd: "putObject", engine, sha256: norm, bytes: copy },
      [copy.buffer],
    )
      .then((res) => {
        this.loadedHashes[engine].add(norm);
        return { alreadyLoaded: res.alreadyLoaded, bytes: res.bytes };
      })
      .finally(() => {
        this.putInFlight[engine].delete(norm);
      });
    this.putInFlight[engine].set(norm, p);
    return p;
  }

  /** Runs `shc2_decode` inside the Worker (optionally batch-hydrating any uncached `objects`). */
  async decode(
    engine: MerkleWorkerEngine,
    params: {
      cardBytes: Uint8Array;
      objects?: Array<{ sha256: string; bytes: Uint8Array }>;
      aliasMap?: Array<[number, string]>;
      a0BaselineHash?: string;
    },
    onProgress?: MerkleWorkerProgressCallback,
  ): Promise<{ doc: any; text: string; header: MerkleCardHeader; milliseconds: number; memoryBytes: number }> {
    const cardCopy = params.cardBytes.slice();
    const transfer: Transferable[] = [cardCopy.buffer];
    const copiedObjects = params.objects?.map((o) => {
      const norm = normalizeSha256Hex(o.sha256);
      const copy = o.bytes.slice();
      transfer.push(copy.buffer);
      return { sha256: norm, bytes: copy };
    });

    const res = await this.rpc<{
      text: string;
      header: MerkleCardHeader;
      milliseconds: number;
      memoryBytes: number;
    }>(
      {
        cmd: "decode",
        engine,
        cardBytes: cardCopy,
        ...(copiedObjects ? { objects: copiedObjects } : {}),
        ...(params.aliasMap ? { aliasMap: params.aliasMap } : {}),
        ...(params.a0BaselineHash ? { a0BaselineHash: params.a0BaselineHash } : {}),
      },
      transfer,
      onProgress,
    );

    if (copiedObjects) {
      for (const o of copiedObjects) this.loadedHashes[engine].add(o.sha256);
    }

    return {
      doc: JSON.parse(res.text),
      text: res.text,
      header: res.header,
      milliseconds: res.milliseconds,
      memoryBytes: res.memoryBytes,
    };
  }

  /** Runs Rust `shc2_prepare` inside the Worker (`encode` engine). */
  async prepare(
    docOrJson: unknown,
    policy?: PreparePolicy | ResolvedPreparePolicy,
    onProgress?: MerkleWorkerProgressCallback,
  ): Promise<{ doc: any; text: string; milliseconds: number }> {
    const jsonText = typeof docOrJson === "string" ? docOrJson : JSON.stringify(docOrJson);
    const policyJson = policy ? JSON.stringify(resolvePreparePolicy(policy)) : "";
    const res = await this.rpc<{ text: string; milliseconds: number }>(
      {
        cmd: "prepare",
        engine: "encode",
        jsonText,
        policyJson,
      },
      undefined,
      onProgress,
    );
    return {
      doc: JSON.parse(res.text),
      text: res.text,
      milliseconds: res.milliseconds,
    };
  }

  /** Runs `shc2_encode` inside the Worker (`encode` engine). */
  async encode(
    params: {
      docOrJson: unknown;
      manifestHash: string | null;
      encodeOpts?: MerkleEncodeOptions;
      objects?: Array<{ sha256: string; bytes: Uint8Array }>;
      alias?: number;
      a0BaselineHash?: string;
    },
    onProgress?: MerkleWorkerProgressCallback,
  ): Promise<{ bytes: Uint8Array; milliseconds: number; memoryBytes: number }> {
    const jsonText = typeof params.docOrJson === "string" ? params.docOrJson : JSON.stringify(params.docOrJson);
    const manifestNorm =
      params.manifestHash && params.manifestHash.trim().length > 0
        ? normalizeSha256Hex(params.manifestHash, "manifestHash")
        : null;
    const flags = encodeFrameFlags(params.encodeOpts ?? {}, manifestNorm !== null);

    const transfer: Transferable[] = [];
    const copiedObjects = params.objects?.map((o) => {
      const norm = normalizeSha256Hex(o.sha256);
      const copy = o.bytes.slice();
      transfer.push(copy.buffer);
      return { sha256: norm, bytes: copy };
    });

    const res = await this.rpc<{
      bytes: Uint8Array;
      milliseconds: number;
      memoryBytes: number;
    }>(
      {
        cmd: "encode",
        engine: "encode",
        jsonText,
        manifestHash: manifestNorm,
        flags,
        ...(copiedObjects ? { objects: copiedObjects } : {}),
        ...(params.alias !== undefined ? { alias: params.alias } : {}),
        ...(params.a0BaselineHash ? { a0BaselineHash: params.a0BaselineHash } : {}),
      },
      transfer,
      onProgress,
    );

    if (copiedObjects) {
      for (const o of copiedObjects) this.loadedHashes.encode.add(o.sha256);
    }

    return {
      bytes: res.bytes instanceof Uint8Array ? res.bytes : new Uint8Array(res.bytes),
      milliseconds: res.milliseconds,
      memoryBytes: res.memoryBytes,
    };
  }

  /** Terminates the Worker and clears all cached engine state. */
  dispose(): void {
    this.failAllAndReset(new Error("MerkleWorkerClient disposed"));
  }
}

/* ---------- Persistent Singleton Client ---------- */

let sharedWorkerClient: MerkleWorkerClient | null = null;

export function getMerkleWorkerClient(): MerkleWorkerClient {
  if (!sharedWorkerClient) {
    sharedWorkerClient = new MerkleWorkerClient();
  }
  return sharedWorkerClient;
}

export function resetMerkleWorkerClient(): void {
  if (sharedWorkerClient) {
    sharedWorkerClient.dispose();
    sharedWorkerClient = null;
  }
}

/* ---------- Pipelined Fetch + Off-Thread Hydration Helpers ---------- */

async function fetchAndHydrateInWorker(
  client: MerkleWorkerClient,
  engine: MerkleWorkerEngine,
  targetManifestHash: string,
  fetcher: MerkleObjectFetcher,
  opts: {
    issuer?: string;
    onWorkerProgress?: MerkleWorkerProgressCallback;
  },
): Promise<MerkleManifest> {
  const onProgress = opts.onWorkerProgress;
  let fetchDone = false;
  let totalObjects = 1;
  let hydratedCount = 0;
  let lastHydratedSha = "";
  let lastHydratedBytes = 0;
  let lastHydratedSkipped = false;
  const hydrationPromises: Promise<void>[] = [];

  const scheduleHydration = (obj: FetchedMerkleObject, total: number) => {
    totalObjects = total;
    const p = client.putObject(engine, obj.sha256, obj.bytes).then((putRes) => {
      hydratedCount++;
      lastHydratedSha = obj.sha256;
      lastHydratedBytes = putRes.bytes;
      lastHydratedSkipped = putRes.alreadyLoaded;
      if (fetchDone) {
        onProgress?.({
          stage: "hydrating",
          engine,
          hydratedCount,
          totalCount: totalObjects,
          currentSha256: obj.sha256,
          bytes: putRes.bytes,
          skipped: putRes.alreadyLoaded,
        });
      }
    });
    hydrationPromises.push(p);
  };

  const resolved = await fetcher.fetchManifestWithChildren(targetManifestHash, {
    issuer: opts.issuer,
    inspectManifest: (raw) => client.inspectManifest(engine, raw),
    onProgress: onProgress ? (ev) => onProgress({ stage: "fetch", fetch: ev }) : undefined,
    onObjectReady: (obj, _completed, total) => {
      // Pipeline shc2_put_object into the Worker immediately while remaining packs download!
      scheduleHydration(obj, total);
    },
  });

  fetchDone = true;
  if (hydratedCount > 0) {
    onProgress?.({
      stage: "hydrating",
      engine,
      hydratedCount,
      totalCount: totalObjects,
      currentSha256: lastHydratedSha,
      bytes: lastHydratedBytes,
      skipped: lastHydratedSkipped,
    });
  }

  await Promise.all(hydrationPromises);
  return resolved.manifest;
}

/* ---------- High-Level Worker-Backed Decode / Encode / Prepare ---------- */

/**
 * End-to-end Merkle v1 card decode running 100% off the main thread in the persistent Worker:
 *  1. Lazily initializes `shc2-merkle-decode.wasm` inside the Worker (streaming WASM progress).
 *  2. Parses `SH2` header synchronously to identify manifest hash/alias/prefix.
 *  3. Fetches & SHA-256-verifies manifest + children in parallel with `ReadableStream` progress,
 *     pipelining each verified blob into the Worker's `shc2_put_object()` immediately as it arrives.
 *  4. Awaits remaining Worker hydrations with per-object progress, then runs `shc2_decode` in Worker.
 *
 * Falls back cleanly to direct `decodeMerkleCard` when `useWorker === false` or `Worker` is unavailable.
 */
export async function decodeMerkleCardInWorker(
  cardBytes: Uint8Array,
  fetcher: MerkleObjectFetcher,
  opts: DecodeMerkleCardWorkerOptions = {},
): Promise<DecodedMerkleCardResult> {
  const useWorker = (opts.useWorker ?? true) && canUseMerkleWorker() && !opts.decoder;
  if (!useWorker) {
    return decodeMerkleCard(cardBytes, fetcher, {
      ...opts,
      onProgress: opts.onWorkerProgress
        ? (ev) => opts.onWorkerProgress!({ stage: "fetch", fetch: ev })
        : opts.onProgress,
      decoderOpts: opts.decoderOpts
        ? {
            ...opts.decoderOpts,
            onProgress: (wp) => {
              opts.decoderOpts?.onProgress?.(wp);
              opts.onWorkerProgress?.({
                stage: wp.phase === "downloading" ? "wasm-download" : "wasm-compile",
                engine: "decode",
                loadedBytes: wp.loadedBytes,
                totalBytes: wp.totalBytes ?? wp.loadedBytes,
                fromCache: wp.fromCache,
              });
            },
          }
        : undefined,
    });
  }

  const client = opts.workerClient ?? getMerkleWorkerClient();
  const onProgress = opts.onWorkerProgress;

  await client.init("decode", opts.decoderOpts, onProgress);

  const parsedHeader = parseMerkleCardHeader(cardBytes);
  let targetManifestHash: string | null = null;
  const aliasEntries: Array<[number, string]> = [];
  let a0HashToRegister: string | undefined;

  if (parsedHeader.hashMode === 3) {
    targetManifestHash = parsedHeader.manifestHash;
  } else if (parsedHeader.hashMode === 1 && parsedHeader.manifestAlias !== null) {
    const mapped = lookupAlias(parsedHeader.manifestAlias, opts.aliasMap);
    if (!mapped) {
      throw new Error(
        `SH2 card references unregistered manifest alias ${parsedHeader.manifestAlias}; supply aliasMap`,
      );
    }
    targetManifestHash = normalizeSha256Hex(mapped, "alias manifest hash");
    aliasEntries.push([parsedHeader.manifestAlias, targetManifestHash]);
  } else if (parsedHeader.hashMode === 2 && parsedHeader.manifestPrefix16 !== null) {
    const prefix = parsedHeader.manifestPrefix16.toLowerCase();
    const match = opts.knownManifestHashes?.find((h) => h.toLowerCase().startsWith(prefix));
    if (!match) {
      throw new Error(
        `SH2 card references manifest prefix ${prefix}, which was not found in knownManifestHashes`,
      );
    }
    targetManifestHash = normalizeSha256Hex(match, "prefix16 manifest hash");
  } else if (parsedHeader.hashMode === 0 && opts.a0BaselineHash) {
    targetManifestHash = normalizeSha256Hex(opts.a0BaselineHash, "a0BaselineHash");
    a0HashToRegister = targetManifestHash;
  }

  let manifest: MerkleManifest | null = null;
  if (targetManifestHash) {
    manifest = await fetchAndHydrateInWorker(client, "decode", targetManifestHash, fetcher, {
      issuer: opts.issuer,
      onWorkerProgress: onProgress,
    });
  }

  const { doc, text, header, milliseconds } = await client.decode(
    "decode",
    {
      cardBytes,
      ...(aliasEntries.length > 0 ? { aliasMap: aliasEntries } : {}),
      ...(a0HashToRegister ? { a0BaselineHash: a0HashToRegister } : {}),
    },
    onProgress,
  );
  const { bundle, shlink } = splitDecodedCardDoc(doc);

  return {
    doc,
    bundle,
    shlink,
    text,
    header,
    manifest,
    telemetry: fetcher.getTelemetry(),
    milliseconds,
  };
}

/**
 * Runs issuer-side FHIR Bundle preparation (`shc2_prepare`) off the main thread inside the
 * persistent Worker (`encode` engine), returning the prepared bundle + exact `ThinningReport`.
 * Falls back cleanly to pure-TS `prepareBundle` when `Worker` is unavailable.
 */
export async function prepareBundleInWorker<T = any>(
  doc: T,
  policy?: PreparePolicy,
  opts: PrepareBundleWorkerOptions = {},
): Promise<PrepareBundleResult<T>> {
  const resolved = resolvePreparePolicy(policy);
  const tsResult = prepareBundleSync(doc, resolved);
  const isVerbatim =
    resolved.refs === "preserve" &&
    !resolved.stripIds &&
    !resolved.stripEmptyMeta &&
    !resolved.stripGeneratedNarratives;

  const useWorker = (opts.useWorker ?? true) && canUseMerkleWorker();
  if (!useWorker || isVerbatim) {
    return tsResult;
  }

  const client = opts.workerClient ?? getMerkleWorkerClient();
  await client.init("encode", opts.encoderOpts, opts.onWorkerProgress);
  const wasmOut = await client.prepare(doc, resolved, opts.onWorkerProgress);
  const preparedBytes = new TextEncoder().encode(wasmOut.text).length;
  const originalBytes = tsResult.thinningReport.originalBytes;

  return {
    bundle: wasmOut.doc as T,
    thinningReport: {
      ...tsResult.thinningReport,
      engine: "wasm",
      preparedBytes,
      savedBytes: originalBytes - preparedBytes,
    },
  };
}

/**
 * End-to-end Merkle v1 card encode running 100% off the main thread in the persistent Worker:
 *  1. Lazily initializes `shc2-merkle-encode.wasm` inside the Worker (streaming WASM progress).
 *  2. Optionally runs `shc2_prepare` inside the Worker to build a prepared bundle + `ThinningReport`.
 *  3. Fetches & SHA-256-verifies manifest + child packs in parallel with `ReadableStream` progress,
 *     pipelining each verified blob into the Worker's `shc2_put_object()` immediately as it arrives
 *     (and skipping already-hydrated packs across subsequent edits & budget-thinning trials!).
 *  4. Runs `shc2_encode` inside the Worker and returns `{ bytes, header, manifest, telemetry, thinningReport, milliseconds }`.
 *
 * Falls back cleanly to direct `encodeMerkleCard` when `useWorker === false` or `Worker` is unavailable.
 */
export async function encodeMerkleCardInWorker(
  doc: unknown,
  manifestHash: string | null,
  fetcher: MerkleObjectFetcher,
  opts: EncodeMerkleCardWorkerOptions = {},
): Promise<EncodedMerkleCardResult> {
  const useWorker = (opts.useWorker ?? true) && canUseMerkleWorker() && !opts.encoder;
  if (!useWorker) {
    return encodeMerkleCard(doc, manifestHash, fetcher, {
      ...opts,
      onProgress: opts.onWorkerProgress
        ? (ev) => opts.onWorkerProgress!({ stage: "fetch", fetch: ev })
        : opts.onProgress,
      encoderOpts: opts.encoderOpts
        ? {
            ...opts.encoderOpts,
            onProgress: (wp) => {
              opts.encoderOpts?.onProgress?.(wp);
              opts.onWorkerProgress?.({
                stage: wp.phase === "downloading" ? "wasm-download" : "wasm-compile",
                engine: "encode",
                loadedBytes: wp.loadedBytes,
                totalBytes: wp.totalBytes ?? wp.loadedBytes,
                fromCache: wp.fromCache,
              });
            },
          }
        : undefined,
    });
  }

  const client = opts.workerClient ?? getMerkleWorkerClient();
  const onProgress = opts.onWorkerProgress;

  await client.init("encode", opts.encoderOpts, onProgress);

  let payloadDoc: unknown = doc;
  let thinningReport: ThinningReport | undefined;
  if (opts.prepare) {
    const prepared = await prepareBundleInWorker(doc, opts.prepare, {
      useWorker: true,
      workerClient: client,
      encoderOpts: opts.encoderOpts,
      onWorkerProgress: onProgress,
    });
    payloadDoc = prepared.bundle;
    thinningReport = prepared.thinningReport;
  }

  let manifest: MerkleManifest | null = null;
  const resolvedHash =
    manifestHash && manifestHash.trim().length > 0
      ? normalizeSha256Hex(manifestHash, "manifestHash")
      : null;

  const packHashToLoad = resolvedHash ?? (opts.a0BaselineHash ? normalizeSha256Hex(opts.a0BaselineHash) : null);
  if (packHashToLoad) {
    manifest = await fetchAndHydrateInWorker(client, "encode", packHashToLoad, fetcher, {
      issuer: opts.issuer,
      onWorkerProgress: onProgress,
    });
  }

  const { bytes, milliseconds } = await client.encode(
    {
      docOrJson: payloadDoc,
      manifestHash: resolvedHash,
      encodeOpts: {
        manifestHash: resolvedHash,
        hashMode: opts.hashMode,
        useView: opts.useView,
        useTable: opts.useTable,
        usePrior: opts.usePrior,
        useVocabZipf: opts.useVocabZipf,
        flags: opts.flags,
      },
      alias: opts.hashMode === 1 ? opts.alias : undefined,
      a0BaselineHash: !resolvedHash && packHashToLoad ? packHashToLoad : undefined,
    },
    onProgress,
  );

  return {
    bytes,
    header: parseMerkleCardHeader(bytes),
    manifest,
    telemetry: fetcher.getTelemetry(),
    ...(thinningReport ? { thinningReport } : {}),
    milliseconds,
  };
}
