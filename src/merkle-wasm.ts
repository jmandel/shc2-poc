// Typed TypeScript host wrapper for the unified Merkle v1 WASMs:
//   - `shc2-merkle-decode.wasm` (decoder-only: inspect header/manifest, put/has object, decode)
//   - `shc2-merkle-encode.wasm` (encode+decode superset: adds encode)
//
// Zero arbitrary-WASM-per-card execution: instantiates the single fixed Merkle engine ONCE
// (lazy singleton) and reuses it across all cards and domains.

import { asBufferSource, hex, type FetchLike } from "./encoding.ts";
import {
  MerkleObjectFetcher,
  computeSha256Hex,
  normalizeManifestObject,
  normalizeSha256Hex,
  parseManifestObject,
  type MerkleFetchProgressCallback,
  type MerkleFetchTelemetry,
  type MerkleManifest,
} from "./merkle-store.ts";
import {
  fetchWasmBytes,
  MERKLE_DECODE_WASM_DEFAULT_URL,
  MERKLE_DECODE_WASM_LOCAL_PATH,
  MERKLE_ENCODE_WASM_DEFAULT_URL,
  MERKLE_ENCODE_WASM_LOCAL_PATH,
  type WasmProgressCallback,
} from "./wasm-loader.ts";
import type { EmbeddedLink } from "./host.ts";

export const SH2_CARD_MAGIC = new Uint8Array([0x53, 0x48, 0x32]); // "SH2"

export type MerkleHashMode = 0 | 3;
export type MerkleHashModeName = "none0" | "full32";

export interface MerkleCardHeader {
  magic: "SH2";
  version: number;
  frameFlags: number;
  hashMode: MerkleHashMode;
  hashModeName: MerkleHashModeName;
  payloadCodec: number;
  manifestHash: string | null;
  headerBytes: number;
  arithLen: number;
  textLen: number;
  rawLen: number;
}

export interface MerkleEncodeOptions {
  /** 64-char hex manifest SHA-256, or `null` / omitted for A0 baseline mode. */
  manifestHash?: string | null;
}

export interface MerkleWasmLoadOptions {
  /** Pre-loaded raw WASM bytes (bypasses network/disk loading). */
  wasmBytes?: Uint8Array;
  /** Pre-compiled `WebAssembly.Module` (bypasses compilation). */
  module?: WebAssembly.Module;
  /** URL to fetch WASM from (default `/wasm/shc2-merkle-decode.wasm` or `-encode.wasm`). */
  url?: string;
  /** Optional pinned 64-char hex SHA-256 of the WASM binary. */
  sha256?: string;
  /** Optional Bun local fallback path. */
  localPath?: string;
  /** Custom fetch function. */
  fetchFn?: FetchLike;
  /** Optional download/verify progress callback. */
  onProgress?: WasmProgressCallback;
}

export interface DecodeMerkleCardOptions {
  /** Reuse a specific decoder instance instead of the default lazy singleton. */
  decoder?: MerkleWasmDecoder;
  /** Load options if initializing the default singleton decoder. */
  decoderOpts?: MerkleWasmLoadOptions;
  /** Optional issuer domain/URL for `<iss>/.well-known/shc2-packs/<sha256>.bin`. */
  issuer?: string;
  /** Optional A0 baseline manifest hash for `hashMode=0` cards. */
  a0BaselineHash?: string;
  /** Optional streaming pack fetch progress callback. */
  onProgress?: MerkleFetchProgressCallback;
}

export interface DecodedMerkleCardResult {
  /** `JSON.parse(text)`. JS numbers cannot hold every JSON number (`5.50` reads as 5.5). */
  doc: any;
  bundle?: any;
  shlink?: EmbeddedLink;
  /** The decoded card as JSON text, exactly as encoded: number lexemes are preserved. */
  text: string;
  header: MerkleCardHeader;
  manifest: MerkleManifest | null;
  telemetry: MerkleFetchTelemetry;
  milliseconds: number;
}

export interface EncodeMerkleCardOptions {
  /** Reuse a specific encoder instance instead of the default lazy singleton. */
  encoder?: MerkleWasmEncoder;
  /** Load options if initializing the default singleton encoder. */
  encoderOpts?: MerkleWasmLoadOptions;
  /** Optional issuer domain/URL when fetching manifest packs. */
  issuer?: string;
  /** Optional A0 baseline manifest hash to preload when encoding with `manifestHash: null`. */
  a0BaselineHash?: string;
  /** Optional streaming pack fetch progress callback. */
  onProgress?: MerkleFetchProgressCallback;
}

/** Byte counts are exact. Bit counts are estimates within the arithmetic stream. */
export interface MerkleBreakdown {
  headerBytes: number;
  arithBytes: number;
  textBytes: number;
  rawBytes: number;
  totalBytes: number;
  predictionHits: number;
  predictionMisses: number;
  predictionBits: number;
  escapeBits: number;
  costs?: { path: string; kind: string; bits: number }[];
}

export interface EncodedMerkleCardResult {
  breakdown?: MerkleBreakdown;
  bytes: Uint8Array;
  header: MerkleCardHeader;
  manifest: MerkleManifest | null;
  telemetry: MerkleFetchTelemetry;
  milliseconds: number;
}

export type MerkleWasmErrorCode = "FORMAT" | "NOT_FOUND" | "INTEGRITY" | "INTERNAL" | "TRAP";

export class MerkleWasmError extends Error {
  readonly code: MerkleWasmErrorCode;
  readonly rawStatus: number;

  constructor(rawStatus: number, message: string) {
    const code: MerkleWasmErrorCode =
      rawStatus === -1
        ? "FORMAT"
        : rawStatus === -2
          ? "NOT_FOUND"
          : rawStatus === -3
            ? "INTEGRITY"
            : rawStatus === -5
              ? "TRAP"
              : "INTERNAL";
    super(message || `shc2-merkle WASM error (${code}, rc=${rawStatus})`);
    this.name = "MerkleWasmError";
    this.code = code;
    this.rawStatus = rawStatus;
  }
}

interface RawMerkleWasmExports {
  memory: WebAssembly.Memory;
  alloc: (len: number) => number;
  dealloc: (ptr: number, len: number) => void;
  shc2_result_ptr: () => number;
  shc2_result_len: () => number;
  shc2_put_object: (ptr: number, len: number) => number;
  shc2_has_object: (hashPtr: number, hashLen: number) => number;
  shc2_set_a0_baseline: (hashPtr: number, hashLen: number) => number;
  shc2_inspect_header: (cardPtr: number, cardLen: number) => number;
  shc2_inspect_manifest?: (ptr: number, len: number) => number;
  shc2_decode: (cardPtr: number, cardLen: number) => number;
  shc2_last_breakdown?: () => number;
  shc2_encode?: (
    jsonPtr: number,
    jsonLen: number,
    manifestPtr: number,
    manifestLen: number,
  ) => number;
}

const utf8Enc = new TextEncoder();
const utf8Dec = new TextDecoder("utf-8", { fatal: true });
const utf8DecLoose = new TextDecoder("utf-8");

/** Returns `true` when `bytes` begins with the 3-byte `SH2` Merkle v1 card magic. */
export function isMerkleCardBytes(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 9 &&
    bytes[0] === SH2_CARD_MAGIC[0] &&
    bytes[1] === SH2_CARD_MAGIC[1] &&
    bytes[2] === SH2_CARD_MAGIC[2]
  );
}

/**
 * Pure-TS synchronous parser for the `SH2` Merkle v1 single-stream card header (`SPEC.md` §4).
 * Lets hosts inspect manifest hash / mode / flags immediately without waiting for WASM or packs.
 */
export function parseMerkleCardHeader(cardBytes: Uint8Array): MerkleCardHeader {
  if (!isMerkleCardBytes(cardBytes)) {
    throw new Error("Invalid SH2 Merkle card: missing 'SH2' magic or truncated card");
  }
  const frameFlags = cardBytes[3]!;
  if (frameFlags !== 0x04 && frameFlags !== 0xf7) throw new Error("Unsupported SH2 header");
  const hashMode = frameFlags === 0x04 ? 0 : 3;
  const payloadCodec = 1;

  let hashModeName: MerkleHashModeName;
  let manifestHash: string | null = null;
  let pos = 4;

  if (hashMode === 0) {
    hashModeName = "none0";
    if (cardBytes.length < pos + 1 || cardBytes[pos] !== 0) {
      throw new Error("Invalid or truncated SH2 none0 header");
    }
    pos += 1;
  } else {
    hashModeName = "full32";
    if (cardBytes.length < pos + 32) throw new Error("Truncated SH2 full32 header");
    manifestHash = hex(cardBytes.subarray(pos, pos + 32));
    pos += 32;
  }

  const headerBytes = pos;
  const arithLen = cardBytes.length - headerBytes;
  if (arithLen < 4) {
    throw new Error("Truncated SH2 range-coded stream (< 4 flush bytes)");
  }

  return {
    magic: "SH2",
    version: 1,
    frameFlags,
    hashMode,
    hashModeName,
    payloadCodec,
    manifestHash,
    headerBytes,
    arithLen,
    textLen: 0,
    rawLen: 0,
  };
}

async function instantiatePureWasm(
  opts: MerkleWasmLoadOptions,
  defaults: { url: string; localPath: string; label: string },
): Promise<{ instance: WebAssembly.Instance; module: WebAssembly.Module }> {
  let module: WebAssembly.Module;
  if (opts.module) {
    if (opts.sha256) throw Error("Supply bytes to verify a WASM digest");
    module = opts.module;
  } else {
    const bytes =
      (opts.wasmBytes && new Uint8Array(opts.wasmBytes)) ??
      (await fetchWasmBytes(
        {
          url: opts.url ?? defaults.url,
          sha256: opts.sha256,
          localPath: opts.localPath ?? defaults.localPath,
          label: defaults.label,
          auditMode: false,
        },
        opts.fetchFn,
        opts.onProgress,
      ));
    if (opts.wasmBytes && opts.sha256 && await computeSha256Hex(bytes) !== normalizeSha256Hex(opts.sha256))
      throw Error("WASM SHA-256 verification failed");
    module = await WebAssembly.compile(asBufferSource(bytes));
  }

  const imports = WebAssembly.Module.imports(module);
  if (imports.length > 0) {
    throw new Error(
      `${defaults.label} must declare zero WASM imports (found ${imports.map((i) => `${i.module}.${i.name}`).join(", ")})`,
    );
  }
  const instance = await WebAssembly.instantiate(module, {});
  return { instance, module };
}

function validateBaseExports(exports: WebAssembly.Exports, label: string): RawMerkleWasmExports {
  const raw = exports as unknown as Partial<RawMerkleWasmExports>;
  if (!(raw.memory instanceof WebAssembly.Memory)) {
    throw new Error(`${label} missing exported WebAssembly.Memory 'memory'`);
  }
  const required = [
    "alloc",
    "dealloc",
    "shc2_result_ptr",
    "shc2_result_len",
    "shc2_put_object",
    "shc2_has_object",
    "shc2_set_a0_baseline",
    "shc2_inspect_header",
    "shc2_decode",
  ] as const;
  for (const name of required) {
    if (typeof raw[name] !== "function") {
      throw new Error(`${label} missing required WASM export '${name}'`);
    }
  }
  return raw as RawMerkleWasmExports;
}

/**
 * Typed host wrapper over `shc2-merkle-decode.wasm` (single persistent instance, zero imports).
 */
export class MerkleWasmDecoder {
  protected raw: RawMerkleWasmExports;
  protected readonly loadedHashes = new Set<string>();
  readonly module: WebAssembly.Module;
  private readonly label: string;
  /** Everything loaded into the instance, replayed into a fresh instance after a trap. */
  private readonly journalObjects = new Map<string, Uint8Array>();
  private journalBaseline: string | null = null;
  /** Number of times a trapped instance was replaced (for tests and telemetry). */
  restarts = 0;

  constructor(instance: WebAssembly.Instance, module: WebAssembly.Module, label = "shc2-merkle-decode.wasm") {
    this.raw = validateBaseExports(instance.exports, label);
    this.module = module;
    this.label = label;
  }

  /**
   * Runs one call into the instance. A WASM trap leaves an instance unusable, so on a trap the
   * instance is replaced by a fresh one with every loaded object and baseline replayed,
   * and the call fails with `MerkleWasmError` (code -5); later calls work normally.
   */
  protected guard<T>(fn: () => T): T {
    try {
      return fn();
    } catch (e) {
      if (!(e instanceof WebAssembly.RuntimeError)) throw e;
      this.restore();
      throw new MerkleWasmError(-5, `WASM trap (${e.message}); instance restored`);
    }
  }

  private restore(): void {
    const instance = new WebAssembly.Instance(this.module, {});
    this.raw = validateBaseExports(instance.exports, this.label);
    this.restarts++;
    for (const bytes of this.journalObjects.values()) {
      this.withBytes(bytes, (ptr, len) => this.raw.shc2_put_object(ptr, len));
    }
    if (this.journalBaseline) {
      const hb = utf8Enc.encode(this.journalBaseline);
      this.withBytes(hb, (ptr, len) => this.raw.shc2_set_a0_baseline(ptr, len));
    }
  }

  static async create(opts: MerkleWasmLoadOptions = {}): Promise<MerkleWasmDecoder> {
    const { instance, module } = await instantiatePureWasm(opts, {
      url: MERKLE_DECODE_WASM_DEFAULT_URL,
      localPath: MERKLE_DECODE_WASM_LOCAL_PATH,
      label: "shc2-merkle-decode.wasm",
    });
    return new MerkleWasmDecoder(instance, module, "shc2-merkle-decode.wasm");
  }

  /** Current WASM linear memory size in bytes. */
  get memoryBytes(): number {
    return this.raw.memory.buffer.byteLength;
  }

  /** Whether this WASM instance also includes encode exports. */
  get hasEncode(): boolean {
    return typeof this.raw.shc2_encode === "function";
  }

  /** Whether this WASM instance exports `shc2_inspect_manifest`. */
  get hasInspectManifest(): boolean {
    return typeof this.raw.shc2_inspect_manifest === "function";
  }

  protected withBytes<T>(bytes: Uint8Array, fn: (ptr: number, len: number) => T): T {
    if (bytes.length === 0) return fn(0, 0);
    const ptr = this.raw.alloc(bytes.length) >>> 0;
    if (ptr === 0) {
      throw new MerkleWasmError(-4, `WASM alloc(${bytes.length}) returned null`);
    }
    try {
      new Uint8Array(this.raw.memory.buffer, ptr, bytes.length).set(bytes);
      return fn(ptr, bytes.length);
    } finally {
      this.raw.dealloc(ptr, bytes.length);
    }
  }

  protected readResultBytes(lenOverride?: number): Uint8Array {
    const ptr = this.raw.shc2_result_ptr() >>> 0;
    const len = lenOverride !== undefined ? lenOverride : (this.raw.shc2_result_len() >>> 0);
    if (len === 0) return new Uint8Array(0);
    return new Uint8Array(this.raw.memory.buffer, ptr, len).slice();
  }

  protected readResultString(lenOverride?: number): string {
    return utf8Dec.decode(this.readResultBytes(lenOverride));
  }

  protected throwIfError(rc: number): number {
    if (rc < 0) {
      const errBytes = this.readResultBytes();
      const msg = errBytes.length > 0 ? utf8DecLoose.decode(errBytes) : `WASM returned error code ${rc}`;
      throw new MerkleWasmError(rc, msg);
    }
    return rc;
  }

  /** Inserts a raw `MKV1` object into the in-WASM `MerkleStore`, returning its 64-char hex SHA-256. */
  putObject(rawMkv1Bytes: Uint8Array): string {
    const rc = this.guard(() => this.withBytes(rawMkv1Bytes, (ptr, len) => this.raw.shc2_put_object(ptr, len)));
    this.throwIfError(rc);
    const hash = this.readResultString(rc);
    this.loadedHashes.add(hash);
    this.journalObjects.set(hash, rawMkv1Bytes.slice());
    return hash;
  }

  /** Loads an iterable or Map of raw `MKV1` objects into WASM, skipping any already loaded. */
  loadObjects(objects: Iterable<Uint8Array> | ReadonlyMap<string, Uint8Array>): number {
    let inserted = 0;
    if (objects instanceof Map) {
      for (const [hash, bytes] of objects.entries()) {
        const norm = normalizeSha256Hex(hash);
        if (this.loadedHashes.has(norm)) continue;
        const actual = this.putObject(bytes);
        if (actual !== norm) {
          throw new MerkleWasmError(-3, `WASM SHA-256 mismatch: expected ${norm}, got ${actual}`);
        }
        inserted++;
      }
    } else {
      for (const item of objects) {
        if (item instanceof Uint8Array) {
          this.putObject(item);
          inserted++;
        } else {
          const [hash, bytes] = item;
          const norm = normalizeSha256Hex(hash);
          if (this.loadedHashes.has(norm)) continue;
          const actual = this.putObject(bytes);
          if (actual !== norm) {
            throw new MerkleWasmError(-3, `WASM SHA-256 mismatch: expected ${norm}, got ${actual}`);
          }
          inserted++;
        }
      }
    }
    return inserted;
  }

  /** Returns true if the object SHA-256 is already stored in the in-WASM `MerkleStore`. */
  hasObject(hashHex: string): boolean {
    const norm = normalizeSha256Hex(hashHex);
    if (this.loadedHashes.has(norm)) return true;
    const hashBytes = utf8Enc.encode(norm);
    const rc = this.guard(() => this.withBytes(hashBytes, (ptr, len) => this.raw.shc2_has_object(ptr, len)));
    this.throwIfError(rc);
    if (rc === 1) {
      this.loadedHashes.add(norm);
      return true;
    }
    return false;
  }


  /** Sets the A0 baseline manifest hash used when decoding `hashMode = 0` cards. */
  setA0Baseline(hashHex: string): void {
    const norm = normalizeSha256Hex(hashHex);
    const hashBytes = utf8Enc.encode(norm);
    const rc = this.guard(() => this.withBytes(hashBytes, (ptr, len) => this.raw.shc2_set_a0_baseline(ptr, len)));
    this.throwIfError(rc);
    this.journalBaseline = norm;
  }

  /** Parses an `SH2` card header via WASM `shc2_inspect_header` without needing packs loaded. */
  inspectHeader(cardBytes: Uint8Array): MerkleCardHeader {
    const rc = this.guard(() => this.withBytes(cardBytes, (ptr, len) => this.raw.shc2_inspect_header(ptr, len)));
    this.throwIfError(rc);
    const json = this.readResultString(rc);
    return JSON.parse(json) as MerkleCardHeader;
  }

  /**
   * Parses a raw `MKV1` manifest blob (raw or Brotli-compressed) via WASM `shc2_inspect_manifest`.
   * Enables zero-dependency Brotli manifest parsing in web browsers.
   */
  async inspectManifest(rawMkv1Bytes: Uint8Array): Promise<MerkleManifest> {
    if (typeof this.raw.shc2_inspect_manifest === "function") {
      const fn = this.raw.shc2_inspect_manifest;
      const rc = this.guard(() => this.withBytes(rawMkv1Bytes, (ptr, len) => fn(ptr, len)));
      this.throwIfError(rc);
      const parsed = JSON.parse(this.readResultString(rc));
      return normalizeManifestObject(parsed);
    }
    return parseManifestObject(rawMkv1Bytes);
  }

  /** Decodes `SH2` card bytes to its canonical JSON string using loaded packs in the WASM store. */
  decodeCardRaw(cardBytes: Uint8Array): { text: string; milliseconds: number } {
    const t0 = performance.now();
    const rc = this.guard(() => this.withBytes(cardBytes, (ptr, len) => this.raw.shc2_decode(ptr, len)));
    this.throwIfError(rc);
    const text = this.readResultString(rc);
    return { text, milliseconds: performance.now() - t0 };
  }

  /**
   * Decodes `SH2` card bytes. `text` is the exact decoded JSON (number lexemes such as `5.50`,
   * `1e2` or big integers kept); `doc` is `JSON.parse(text)` for convenience and is lossy for those.
   */
  decodeCard(cardBytes: Uint8Array): { doc: any; text: string; milliseconds: number } {
    const { text, milliseconds } = this.decodeCardRaw(cardBytes);
    return { doc: JSON.parse(text), text, milliseconds };
  }
}

/**
 * Typed host wrapper over `shc2-merkle-encode.wasm` (superset of `MerkleWasmDecoder`).
 */
export class MerkleWasmEncoder extends MerkleWasmDecoder {
  constructor(instance: WebAssembly.Instance, module: WebAssembly.Module) {
    super(instance, module, "shc2-merkle-encode.wasm");
    if (typeof this.raw.shc2_encode !== "function") {
      throw new Error("shc2-merkle-encode.wasm missing required WASM export 'shc2_encode'");
    }
  }

  static override async create(opts: MerkleWasmLoadOptions = {}): Promise<MerkleWasmEncoder> {
    const { instance, module } = await instantiatePureWasm(opts, {
      url: MERKLE_ENCODE_WASM_DEFAULT_URL,
      localPath: MERKLE_ENCODE_WASM_LOCAL_PATH,
      label: "shc2-merkle-encode.wasm",
    });
    return new MerkleWasmEncoder(instance, module);
  }

  /**
   * Encodes a FHIR Bundle or `{ bundle, shlink? }` card envelope to `SH2` wire bytes. Pass JSON
   * text to keep every number's exact lexeme; an object goes through `JSON.stringify`.
   */
  encodeCard(
    docOrJson: unknown,
    opts: MerkleEncodeOptions = {},
  ): { bytes: Uint8Array; milliseconds: number; breakdown?: MerkleBreakdown } {
    const jsonText = typeof docOrJson === "string" ? docOrJson : JSON.stringify(docOrJson);
    const jsonBytes = utf8Enc.encode(jsonText);
    const manifestNorm =
      opts.manifestHash && opts.manifestHash.trim().length > 0
        ? normalizeSha256Hex(opts.manifestHash, "manifestHash")
        : "";
    const manifestBytes = manifestNorm ? utf8Enc.encode(manifestNorm) : new Uint8Array(0);

    const t0 = performance.now();
    const rc = this.guard(() =>
      this.withBytes(jsonBytes, (jPtr, jLen) =>
        this.withBytes(manifestBytes, (mPtr, mLen) => this.raw.shc2_encode!(jPtr, jLen, mPtr, mLen)),
      ),
    );
    this.throwIfError(rc);
    const bytes = this.readResultBytes(rc);
    const milliseconds = performance.now() - t0;
    if (!this.raw.shc2_last_breakdown) return { bytes, milliseconds };
    const len = this.raw.shc2_last_breakdown();
    this.throwIfError(len);
    return { bytes, milliseconds, breakdown: JSON.parse(this.readResultString(len)) };
  }

}

/* ---------- Lazy Singletons (Zero Per-Card WASM Instantiation) ---------- */

let decoderPin: string | undefined;
let decoderSingleton: Promise<MerkleWasmDecoder> | null = null;
let encoderPin: string | undefined;
let encoderSingleton: Promise<MerkleWasmEncoder> | null = null;

/**
 * Returns the shared lazy singleton `MerkleWasmDecoder` (`shc2-merkle-decode.wasm`).
 * If custom `wasmBytes` or `module` are passed, creates a fresh instance directly instead of
 * polluting the global singleton.
 */
export function getMerkleDecoder(opts?: MerkleWasmLoadOptions): Promise<MerkleWasmDecoder> {
  if (opts?.wasmBytes || opts?.module) {
    return MerkleWasmDecoder.create(opts);
  }
  if (decoderSingleton && opts?.sha256 && opts.sha256 !== decoderPin)
    return Promise.reject(Error("Cached engine digest changed. Reset the engine before switching releases."));
  if (!decoderSingleton) {
    decoderPin = opts?.sha256;
    decoderSingleton = MerkleWasmDecoder.create(opts).catch((err) => {
      decoderSingleton = null;
      throw err;
    });
  }
  return decoderSingleton;
}

/**
 * Returns the shared lazy singleton `MerkleWasmEncoder` (`shc2-merkle-encode.wasm`).
 * If custom `wasmBytes` or `module` are passed, creates a fresh instance directly.
 */
export function getMerkleEncoder(opts?: MerkleWasmLoadOptions): Promise<MerkleWasmEncoder> {
  if (opts?.wasmBytes || opts?.module) {
    return MerkleWasmEncoder.create(opts);
  }
  if (encoderSingleton && opts?.sha256 && opts.sha256 !== encoderPin)
    return Promise.reject(Error("Cached engine digest changed. Reset the engine before switching releases."));
  if (!encoderSingleton) {
    encoderPin = opts?.sha256;
    encoderSingleton = MerkleWasmEncoder.create(opts).catch((err) => {
      encoderSingleton = null;
      throw err;
    });
  }
  return encoderSingleton;
}

/** Resets cached decoder/encoder singletons (primarily for tests). */
export function resetMerkleWasmSingletons(): void {
  decoderSingleton = null;
  encoderSingleton = null;
}

/* ---------- High-Level End-to-End Card Decode & Encode Orchestration ---------- */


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

/**
 * End-to-end Merkle v1 card decode:
 *  1. Inspects `SH2` header (`inspectHeader`) to identify manifest hash.
 *  2. Resolves manifest + all missing child `MKV1` objects in parallel via `MerkleObjectFetcher`
 *     (verifying every SHA-256 via WebCrypto).
 *  3. Loads missing objects into the single `shc2-merkle-decode.wasm` instance.
 *  4. Decodes the card and returns `{ doc, bundle, shlink, text, header, manifest, telemetry, milliseconds }`.
 */
export async function decodeMerkleCard(
  cardBytes: Uint8Array,
  fetcher: MerkleObjectFetcher,
  opts: DecodeMerkleCardOptions = {},
): Promise<DecodedMerkleCardResult> {
  const decoder = opts.decoder ?? (await getMerkleDecoder(opts.decoderOpts));
  const header = decoder.inspectHeader(cardBytes);

  let targetManifestHash: string | null = null;
  if (header.hashMode === 3) {
    targetManifestHash = header.manifestHash;
  } else if (header.hashMode === 0 && opts.a0BaselineHash) {
    targetManifestHash = normalizeSha256Hex(opts.a0BaselineHash, "a0BaselineHash");
    decoder.setA0Baseline(targetManifestHash);
  }

  let manifest: MerkleManifest | null = null;
  if (targetManifestHash) {
    const resolved = await fetcher.fetchManifestWithChildren(targetManifestHash, {
      issuer: opts.issuer,
      inspectManifest: (raw) => decoder.inspectManifest(raw),
      onProgress: opts.onProgress,
    });
    manifest = resolved.manifest;
    decoder.loadObjects(resolved.objects);
  }

  const { doc, text, milliseconds } = decoder.decodeCard(cardBytes);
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

export async function encodeMerkleCard(
  doc: unknown,
  manifestHash: string | null,
  fetcher: MerkleObjectFetcher,
  opts: EncodeMerkleCardOptions = {},
): Promise<EncodedMerkleCardResult> {
  const encoder = opts.encoder ?? (await getMerkleEncoder(opts.encoderOpts));

  let manifest: MerkleManifest | null = null;
  const resolvedHash =
    manifestHash && manifestHash.trim().length > 0
      ? normalizeSha256Hex(manifestHash, "manifestHash")
      : null;

  const packHashToLoad = resolvedHash ?? (opts.a0BaselineHash ? normalizeSha256Hex(opts.a0BaselineHash) : null);
  if (packHashToLoad) {
    const resolved = await fetcher.fetchManifestWithChildren(packHashToLoad, {
      issuer: opts.issuer,
      inspectManifest: (raw) => encoder.inspectManifest(raw),
      onProgress: opts.onProgress,
    });
    manifest = resolved.manifest;
    encoder.loadObjects(resolved.objects);
    if (!resolvedHash && opts.a0BaselineHash) {
      encoder.setA0Baseline(packHashToLoad);
    }
  }


  const { bytes, milliseconds, breakdown } = encoder.encodeCard(doc, {
    manifestHash: resolvedHash,
  });

  return {
    bytes,
    header: parseMerkleCardHeader(bytes),
    breakdown,
    manifest,
    telemetry: fetcher.getTelemetry(),
    milliseconds,
  };
}
