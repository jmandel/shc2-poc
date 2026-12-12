// Typed TypeScript host wrapper for the unified Merkle v1 WASMs:
//   - `shc2-merkle-decode.wasm` (decoder-only: inspect header/manifest, put/has object, decode)
//   - `shc2-merkle-encode.wasm` (encode+decode superset: adds encode + prepare)
//
// Zero arbitrary-WASM-per-card execution: instantiates the single fixed Merkle engine ONCE
// (lazy singleton) and reuses it across all cards and domains.

import { asBufferSource, hex, type FetchLike } from "./encoding.ts";
import {
  MerkleObjectFetcher,
  normalizeManifestObject,
  normalizeSha256Hex,
  parseManifestObject,
  type MerkleFetchProgressCallback,
  type MerkleFetchTelemetry,
  type MerkleManifest,
} from "./merkle-store.ts";
import {
  prepareBundle,
  resolvePreparePolicy,
  type MerklePrepareCapable,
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
  type WasmProgressCallback,
} from "./wasm-loader.ts";
import type { EmbeddedLink } from "./host.ts";

export const SH2_CARD_MAGIC = new Uint8Array([0x53, 0x48, 0x32]); // "SH2"

export type MerkleHashMode = 0 | 1 | 2 | 3;
export type MerkleHashModeName = "none0" | "alias1" | "prefix16" | "full32";

export interface MerkleCardHeaderFlags {
  useView: boolean;
  useTable: boolean;
  usePrior: boolean;
  useVocabZipf: boolean;
}

export interface MerkleCardHeader {
  magic: "SH2";
  version: number;
  frameFlags: number;
  hashMode: MerkleHashMode;
  hashModeName: MerkleHashModeName;
  payloadCodec: number;
  flags: MerkleCardHeaderFlags;
  manifestHash: string | null;
  manifestPrefix16: string | null;
  manifestAlias: number | null;
  headerBytes: number;
  arithLen: number;
  textLen: number;
  rawLen: number;
}

export interface MerkleEncodeOptions {
  /** 64-char hex manifest SHA-256, or `null` / omitted for A0 baseline mode. */
  manifestHash?: string | null;
  /** Wire hash mode (default: 3 = full32 when manifestHash given, 0 = none0 when omitted). */
  hashMode?: MerkleHashMode;
  /** Override ablation flags (default: all true when manifestHash given, all false for A0). */
  useView?: boolean;
  useTable?: boolean;
  usePrior?: boolean;
  useVocabZipf?: boolean;
  /** Raw `frame_flags` bitmask override (0 = auto). */
  flags?: number;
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
  /** Optional mapping from 1-byte registered manifest alias (1..255) -> 64-char hex SHA-256. */
  aliasMap?: ReadonlyMap<number, string> | Readonly<Record<number, string>>;
  /** Optional list of known manifest SHA-256 hashes used to resolve 16-byte prefixes (`hashMode=2`). */
  knownManifestHashes?: readonly string[];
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

export interface EncodeMerkleCardOptions extends MerkleEncodeOptions {
  /** Reuse a specific encoder instance instead of the default lazy singleton. */
  encoder?: MerkleWasmEncoder;
  /** Load options if initializing the default singleton encoder. */
  encoderOpts?: MerkleWasmLoadOptions;
  /** Optional issuer domain/URL when fetching manifest packs. */
  issuer?: string;
  /** Optional 1-byte alias (1..255) to register before encoding with `hashMode: 1`. */
  alias?: number;
  /** Optional A0 baseline manifest hash to preload when encoding with `manifestHash: null`. */
  a0BaselineHash?: string;
  /** Optional issuer-side preparation/thinning policy applied before encoding. */
  prepare?: PreparePolicy;
  /** Optional streaming pack fetch progress callback. */
  onProgress?: MerkleFetchProgressCallback;
}

export interface EncodedMerkleCardResult {
  bytes: Uint8Array;
  header: MerkleCardHeader;
  manifest: MerkleManifest | null;
  telemetry: MerkleFetchTelemetry;
  thinningReport?: ThinningReport;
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
  shc2_register_alias: (alias: number, hashPtr: number, hashLen: number) => number;
  shc2_set_a0_baseline: (hashPtr: number, hashLen: number) => number;
  shc2_inspect_header: (cardPtr: number, cardLen: number) => number;
  shc2_inspect_manifest?: (ptr: number, len: number) => number;
  shc2_decode: (cardPtr: number, cardLen: number) => number;
  shc2_encode?: (
    jsonPtr: number,
    jsonLen: number,
    manifestPtr: number,
    manifestLen: number,
    flags: number,
  ) => number;
  shc2_prepare?: (
    jsonPtr: number,
    jsonLen: number,
    policyPtr: number,
    policyLen: number,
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
  const hashMode = (frameFlags & 0x03) as MerkleHashMode;
  const payloadCodec = (frameFlags >> 2) & 0x03;
  if (payloadCodec > 1) {
    throw new Error(`Unsupported SH2 payload_codec: ${payloadCodec}`);
  }
  const flags: MerkleCardHeaderFlags = {
    useView: (frameFlags & 0x10) !== 0,
    useTable: (frameFlags & 0x20) !== 0,
    usePrior: (frameFlags & 0x40) !== 0,
    useVocabZipf: (frameFlags & 0x80) !== 0,
  };

  let hashModeName: MerkleHashModeName;
  let manifestHash: string | null = null;
  let manifestPrefix16: string | null = null;
  let manifestAlias: number | null = null;
  let pos = 4;

  if (hashMode === 0) {
    hashModeName = "none0";
    if (cardBytes.length < pos + 1 || cardBytes[pos] !== 0) {
      throw new Error("Invalid or truncated SH2 none0 header");
    }
    pos += 1;
  } else if (hashMode === 1) {
    hashModeName = "alias1";
    if (cardBytes.length < pos + 1) throw new Error("Truncated SH2 alias1 header");
    manifestAlias = cardBytes[pos++]!;
  } else if (hashMode === 2) {
    hashModeName = "prefix16";
    if (cardBytes.length < pos + 16) throw new Error("Truncated SH2 prefix16 header");
    manifestPrefix16 = hex(cardBytes.subarray(pos, pos + 16));
    pos += 16;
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
    flags,
    manifestHash,
    manifestPrefix16,
    manifestAlias,
    headerBytes,
    arithLen,
    textLen: 0,
    rawLen: 0,
  };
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
    return 0; // auto (A4+Full32 when manifest present, A0 when absent)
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

async function instantiatePureWasm(
  opts: MerkleWasmLoadOptions,
  defaults: { url: string; localPath: string; label: string },
): Promise<{ instance: WebAssembly.Instance; module: WebAssembly.Module }> {
  let module: WebAssembly.Module;
  if (opts.module) {
    module = opts.module;
  } else {
    const bytes =
      opts.wasmBytes ??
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
    "shc2_register_alias",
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
  private readonly journalAliases = new Map<number, string>();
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
   * instance is replaced by a fresh one with every loaded object, alias and baseline replayed,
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
    for (const [alias, hash] of this.journalAliases) {
      const hb = utf8Enc.encode(hash);
      this.withBytes(hb, (ptr, len) => this.raw.shc2_register_alias(alias, ptr, len));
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

  /** Whether this WASM instance also includes encode & prepare exports. */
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

  /** Registers a 1-byte manifest alias (`1..=255`) -> 64-char hex SHA-256 in the in-WASM store. */
  registerAlias(alias: number, hashHex: string): void {
    if (!Number.isInteger(alias) || alias < 1 || alias > 255) {
      throw new Error(`Manifest alias must be an integer in 1..255, got ${alias}`);
    }
    const norm = normalizeSha256Hex(hashHex);
    const hashBytes = utf8Enc.encode(norm);
    const rc = this.guard(() => this.withBytes(hashBytes, (ptr, len) => this.raw.shc2_register_alias(alias, ptr, len)));
    this.throwIfError(rc);
    this.journalAliases.set(alias, norm);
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
export class MerkleWasmEncoder extends MerkleWasmDecoder implements MerklePrepareCapable {
  constructor(instance: WebAssembly.Instance, module: WebAssembly.Module) {
    super(instance, module, "shc2-merkle-encode.wasm");
    if (typeof this.raw.shc2_encode !== "function") {
      throw new Error("shc2-merkle-encode.wasm missing required WASM export 'shc2_encode'");
    }
    if (typeof this.raw.shc2_prepare !== "function") {
      throw new Error("shc2-merkle-encode.wasm missing required WASM export 'shc2_prepare'");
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
  ): { bytes: Uint8Array; milliseconds: number } {
    const jsonText = typeof docOrJson === "string" ? docOrJson : JSON.stringify(docOrJson);
    const jsonBytes = utf8Enc.encode(jsonText);
    const manifestNorm =
      opts.manifestHash && opts.manifestHash.trim().length > 0
        ? normalizeSha256Hex(opts.manifestHash, "manifestHash")
        : "";
    const manifestBytes = manifestNorm ? utf8Enc.encode(manifestNorm) : new Uint8Array(0);
    const flags = encodeFrameFlags(opts, manifestNorm.length > 0);

    const t0 = performance.now();
    const rc = this.guard(() =>
      this.withBytes(jsonBytes, (jPtr, jLen) =>
        this.withBytes(manifestBytes, (mPtr, mLen) => this.raw.shc2_encode!(jPtr, jLen, mPtr, mLen, flags)),
      ),
    );
    this.throwIfError(rc);
    const bytes = this.readResultBytes(rc);
    return { bytes, milliseconds: performance.now() - t0 };
  }

  /** Runs Rust `shc2_prepare` on a FHIR Bundle or `{ bundle, shlink? }` envelope. */
  prepareBundle(
    docOrJson: unknown,
    policy?: PreparePolicy | ResolvedPreparePolicy,
  ): { doc: any; text: string; milliseconds: number } {
    const jsonText = typeof docOrJson === "string" ? docOrJson : JSON.stringify(docOrJson);
    const jsonBytes = utf8Enc.encode(jsonText);
    const policyBytes = policy ? utf8Enc.encode(JSON.stringify(resolvePreparePolicy(policy))) : new Uint8Array(0);

    const t0 = performance.now();
    const rc = this.guard(() =>
      this.withBytes(jsonBytes, (jPtr, jLen) =>
        this.withBytes(policyBytes, (pPtr, pLen) => this.raw.shc2_prepare!(jPtr, jLen, pPtr, pLen)),
      ),
    );
    this.throwIfError(rc);
    const text = this.readResultString(rc);
    return { doc: JSON.parse(text), text, milliseconds: performance.now() - t0 };
  }
}

/* ---------- Lazy Singletons (Zero Per-Card WASM Instantiation) ---------- */

let decoderSingleton: Promise<MerkleWasmDecoder> | null = null;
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
  if (!decoderSingleton) {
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
  if (!encoderSingleton) {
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

/**
 * End-to-end Merkle v1 card decode:
 *  1. Inspects `SH2` header (`inspectHeader`) to identify manifest hash/alias/prefix.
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
  } else if (header.hashMode === 1 && header.manifestAlias !== null) {
    const mapped = lookupAlias(header.manifestAlias, opts.aliasMap);
    if (!mapped) {
      throw new Error(
        `SH2 card references unregistered manifest alias ${header.manifestAlias}; supply aliasMap`,
      );
    }
    targetManifestHash = normalizeSha256Hex(mapped, "alias manifest hash");
    decoder.registerAlias(header.manifestAlias, targetManifestHash);
  } else if (header.hashMode === 2 && header.manifestPrefix16 !== null) {
    const prefix = header.manifestPrefix16.toLowerCase();
    const match = opts.knownManifestHashes?.find((h) => h.toLowerCase().startsWith(prefix));
    if (!match) {
      throw new Error(
        `SH2 card references manifest prefix ${prefix}, which was not found in knownManifestHashes`,
      );
    }
    targetManifestHash = normalizeSha256Hex(match, "prefix16 manifest hash");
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

/**
 * End-to-end Merkle v1 card encode:
 *  1. Optionally runs `prepareBundle(doc, opts.prepare, { wasmEncoder })` to produce a prepared
 *     bundle + transparent `ThinningReport`.
 *  2. Resolves `manifestHash` + all child `MKV1` objects via `MerkleObjectFetcher` and loads them
 *     into `shc2-merkle-encode.wasm`.
 *  3. Encodes to `SH2` card bytes and returns `{ bytes, header, manifest, telemetry, thinningReport, milliseconds }`.
 */
export async function encodeMerkleCard(
  doc: unknown,
  manifestHash: string | null,
  fetcher: MerkleObjectFetcher,
  opts: EncodeMerkleCardOptions = {},
): Promise<EncodedMerkleCardResult> {
  const encoder = opts.encoder ?? (await getMerkleEncoder(opts.encoderOpts));

  let payloadDoc: unknown = doc;
  let thinningReport: ThinningReport | undefined;
  if (opts.prepare) {
    if (typeof doc === "string") {
      // JSON text in, JSON text out: number lexemes (`5.50`, `1e2`, big integers) survive.
      thinningReport = prepareBundle(JSON.parse(doc), opts.prepare, { wasmEncoder: encoder }).thinningReport;
      payloadDoc = encoder.prepareBundle(doc, resolvePreparePolicy(opts.prepare)).text;
    } else {
      const prepared = prepareBundle(doc, opts.prepare, { wasmEncoder: encoder });
      payloadDoc = prepared.bundle;
      thinningReport = prepared.thinningReport;
    }
  }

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

  if (opts.hashMode === 1 && opts.alias !== undefined && resolvedHash) {
    encoder.registerAlias(opts.alias, resolvedHash);
  }

  const { bytes, milliseconds } = encoder.encodeCard(payloadDoc, {
    manifestHash: resolvedHash,
    hashMode: opts.hashMode,
    useView: opts.useView,
    useTable: opts.useTable,
    usePrior: opts.usePrior,
    useVocabZipf: opts.useVocabZipf,
    flags: opts.flags,
  });

  return {
    bytes,
    header: parseMerkleCardHeader(bytes),
    manifest,
    telemetry: fetcher.getTelemetry(),
    ...(thinningReport ? { thinningReport } : {}),
    milliseconds,
  };
}
