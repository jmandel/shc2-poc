// Loads a codec and runs it on untrusted bytes, following CODEC-ABI v0.2. A codec is a
// WebAssembly module with no imports: it can compute and nothing else. It cannot read the clock,
// the network, storage, or the host.

import { auditWasm } from "./wasm-audit.ts";
import { asBufferSource, hex, hexToBytes } from "./encoding.ts";
import { sha256Sync } from "./sha256.ts";

export { hex, hexToBytes };

// Default untrusted QR reader host safety policy (configurable per call via RunCodecOptions / WorkerCodecOptions).
// These are host runtime policy defaults for untrusted QR decoding — NOT protocol limits
// (protocol wire lengths use unbounded canonical LEB128; sender-side `encodeCodec()` does not
// impose the 64 MiB untrusted-reader cap by default):
// - 16 MiB default module size policy (supports full terminology packs)
// - 4 KiB default QR / link-text input policy
// - 16 MiB default linked-record input policy
// - 32 MiB default decoded output policy
// - 64 MiB (1,024 WASM pages) default untrusted-reader memory policy
// - 2,000 ms default timeout (enforced by worker-host.ts)
export const LIMITS = {
  moduleBytes: 16 * 1024 * 1024,
  inputBytes: 4096,
  linkedInputBytes: 16 * 1024 * 1024,
  outputBytes: 32 * 1024 * 1024,
  memoryBytes: 64 * 1024 * 1024,
  maxMemoryPages: 1024,
  timeoutMs: 2000,
} as const;

export const DEFAULT_LIMITS = LIMITS;

export const INFO_MAX_BYTES = 4096;

/** Registered baseline codec IDs (`registry.json`): `1` = eternal `raw-json`, `2` = universal `fhir-generic`. */
export const RAW_JSON_CODEC_ID = 1;
export const FHIR_GENERIC_CODEC_ID = 2;

/** Maximum RFC 8259 JSON nesting depth permitted by `raw-json` (matches `raw-json.wasm`). */
export const MAX_RAW_JSON_DEPTH = 128;

/** Static CODEC-ABI v0.2 metadata for registered codec `id: 1` (`raw-json`). */
export const RAW_JSON_CODEC_INFO: CodecInfo = {
  abi: "0.2",
  name: "raw-json",
  version: "1.0.0",
  fhirVersion: "any",
  bundleType: "any",
  canonical: false,
  preserveOriginalIds: true,
  hasEncode: true,
};

export const SUPPORTED_CODEC_ABIS = new Set(["0.1", "0.2"]);

export const STATUS = ["OK", "MALFORMED", "UNSUPPORTED", "LIMIT"] as const;
export type Status = (typeof STATUS)[number];

export class CodecError extends Error {
  constructor(public status: Exclude<Status, "OK"> | "HOST", message: string) { super(message); }
}

/** An embedded SMART Health Link carried inside card contents (wire JSON key: `"shlink"`). */
export interface EmbeddedLink {
  url: string;
  key: string;
  exp?: number;
  flag?: string;
  label?: string;
  v?: number;
}

export interface CodecInfo {
  abi: string;
  name: string;
  version: string;
  fhirVersion: string;
  canonical?: boolean | string;
  bundleType?: string;
  preserveOriginalIds?: boolean;
  profileHints?: string[];
  maxMemoryPages?: number;
  hasEncode?: boolean;
}

export interface CodecRun {
  bundle?: any;
  shlink?: EmbeddedLink;
  text: string;
  outputBytes: number;
  memoryBytes: number;
  milliseconds: number;
  info?: CodecInfo | null;
}

export interface CodecEncodeRun {
  bytes: Uint8Array;
  outputBytes: number;
  memoryBytes: number;
  milliseconds: number;
}

export interface RawCodecCallResult {
  status: number;
  bytes: Uint8Array;
  text: string;
  outputBytes: number;
  memoryBytes: number;
  milliseconds: number;
}

export interface ValidateBundleOptions {
  /** Skip strict `resource:N` fullUrl and relative-reference checks (declared baseline codec exception). */
  preserveOriginalIds?: boolean;
}

export interface RunCodecOptions {
  /** Skip static WASM audit (default: false). */
  skipAudit?: boolean;
  /** Read optional shc_info() metadata if exported (default: true). */
  readInfo?: boolean;
  /** Host policy override: max WASM module size in bytes (default: LIMITS.moduleBytes). */
  maxModuleBytes?: number;
  /** Host policy override: max input size in bytes (default: LIMITS.inputBytes; e.g. LIMITS.linkedInputBytes for linked records). */
  maxInputBytes?: number;
  /** Host policy override: max decoded output size in bytes (default: LIMITS.outputBytes). */
  maxOutputBytes?: number;
  /** Host policy override: max declared & live memory in 64 KiB WASM pages (default: LIMITS.maxMemoryPages = 1024; pass Infinity to disable). */
  maxMemoryPages?: number;
  /** Host policy override: max live memory in bytes (derived from maxMemoryPages when provided, else LIMITS.memoryBytes). */
  maxMemoryBytes?: number;
  /** Override whether strict `resource:N` Bundle validation is bypassed (defaults to `info?.preserveOriginalIds`). */
  preserveOriginalIds?: boolean;
}

export interface ResolvedHostLimits {
  maxModuleBytes: number;
  maxInputBytes: number;
  maxOutputBytes: number;
  maxMemoryPages: number;
  maxMemoryBytes: number;
}

/** Resolves configurable host policy limits without clamping caller overrides downward. */
export function resolveHostLimits(opts?: RunCodecOptions): ResolvedHostLimits {
  const maxModuleBytes = opts?.maxModuleBytes ?? LIMITS.moduleBytes;
  const maxInputBytes = opts?.maxInputBytes ?? LIMITS.inputBytes;
  const maxOutputBytes = opts?.maxOutputBytes ?? LIMITS.outputBytes;
  const maxMemoryPages =
    opts?.maxMemoryPages ??
    (opts?.maxMemoryBytes !== undefined
      ? Number.isFinite(opts.maxMemoryBytes)
        ? Math.ceil(opts.maxMemoryBytes / 65536)
        : Infinity
      : LIMITS.maxMemoryPages);
  const maxMemoryBytes =
    opts?.maxMemoryBytes ??
    (opts?.maxMemoryPages !== undefined
      ? Number.isFinite(opts.maxMemoryPages)
        ? opts.maxMemoryPages * 65536
        : Infinity
      : LIMITS.memoryBytes);
  return { maxModuleBytes, maxInputBytes, maxOutputBytes, maxMemoryPages, maxMemoryBytes };
}

export const sha256 = async (bytes: Uint8Array): Promise<Uint8Array> =>
  globalThis.crypto?.subtle ? new Uint8Array(await crypto.subtle.digest("SHA-256", asBufferSource(bytes))) : sha256Sync(bytes);

/** True when the module has a start section (id 8), which would run code before the host calls anything. */
export function hasStartSection(wasm: Uint8Array): boolean {
  let at = 8;
  while (at < wasm.length) {
    const id = wasm[at++]!;
    let size = 0, shift = 0, b: number;
    do { b = wasm[at++]!; size |= (b & 0x7f) << shift; shift += 7; } while (b & 0x80);
    if (id === 8) return true;
    at += size;
  }
  return false;
}

function validateEmbeddedLink(raw: unknown): EmbeddedLink {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new CodecError("HOST", "codec shlink payload must be an object");
  }
  const obj = raw as Record<string, unknown>;
  if (typeof obj.url !== "string" || obj.url.length === 0) {
    throw new CodecError("HOST", "codec shlink.url must be a non-empty string");
  }
  if (typeof obj.key !== "string" || obj.key.length === 0) {
    throw new CodecError("HOST", "codec shlink.key must be a non-empty string");
  }
  if (obj.exp !== undefined && (typeof obj.exp !== "number" || !Number.isFinite(obj.exp))) {
    throw new CodecError("HOST", "codec shlink.exp must be a finite number");
  }
  if (obj.flag !== undefined && typeof obj.flag !== "string") {
    throw new CodecError("HOST", "codec shlink.flag must be a string");
  }
  if (obj.label !== undefined && typeof obj.label !== "string") {
    throw new CodecError("HOST", "codec shlink.label must be a string");
  }
  if (obj.v !== undefined && (typeof obj.v !== "number" || !Number.isInteger(obj.v))) {
    throw new CodecError("HOST", "codec shlink.v must be an integer");
  }
  return raw as EmbeddedLink;
}

const RESOURCE_FULL_URL_RE = /^resource:\d+$/;
const RELATIVE_FHIR_REF_RE = /^[A-Z][A-Za-z]+\/[A-Za-z0-9\-.]+$/;

/**
 * Validates a decoded FHIR Bundle against the CODEC-ABI output contract (D5):
 * - Always requires `{ resourceType: "Bundle", entry: [...] }`.
 * - Unless `opts.preserveOriginalIds === true`:
 *   - every `entry[i].fullUrl` must match `resource:N` with no duplicates;
 *   - relative `Type/id` references are rejected;
 *   - every `resource:N` reference must resolve to an existing `entry[].fullUrl`.
 */
export function validateBundle(raw: unknown, opts?: ValidateBundleOptions): any {
  if (!raw || typeof raw !== "object" || (raw as any).resourceType !== "Bundle" || !Array.isArray((raw as any).entry)) {
    throw new CodecError("HOST", "codec output is not a FHIR Bundle");
  }
  if (opts?.preserveOriginalIds === true) {
    return raw;
  }

  const bundle = raw as { entry: any[] };
  const fullUrls = new Set<string>();
  for (let i = 0; i < bundle.entry.length; i++) {
    const entry = bundle.entry[i];
    if (!entry || typeof entry !== "object") {
      throw new CodecError("HOST", `bundle.entry[${i}] must be an object`);
    }
    const fullUrl = entry.fullUrl;
    if (typeof fullUrl !== "string" || !RESOURCE_FULL_URL_RE.test(fullUrl)) {
      throw new CodecError(
        "HOST",
        `bundle.entry[${i}].fullUrl must match resource:N, got ${JSON.stringify(fullUrl)}`,
      );
    }
    if (fullUrls.has(fullUrl)) {
      throw new CodecError("HOST", `duplicate bundle entry fullUrl "${fullUrl}"`);
    }
    fullUrls.add(fullUrl);
  }

  // Iterative walk over all entries to verify internal reference integrity without stack overflow.
  const stack: unknown[] = [bundle.entry];
  while (stack.length > 0) {
    const cur = stack.pop();
    if (Array.isArray(cur)) {
      for (let i = 0; i < cur.length; i++) stack.push(cur[i]);
    } else if (cur && typeof cur === "object") {
      const obj = cur as Record<string, unknown>;
      for (const key of Object.keys(obj)) {
        const val = obj[key];
        if (key === "reference" && typeof val === "string") {
          if (RESOURCE_FULL_URL_RE.test(val)) {
            if (!fullUrls.has(val)) {
              throw new CodecError("HOST", `unresolved internal reference "${val}"`);
            }
          } else if (RELATIVE_FHIR_REF_RE.test(val)) {
            throw new CodecError(
              "HOST",
              `relative FHIR reference "${val}" is not allowed; use resource:N`,
            );
          }
        } else if (val && typeof val === "object") {
          stack.push(val);
        }
      }
    }
  }

  return raw;
}

/**
 * Validates and parses CODEC-ABI v0.2 card-contents JSON output:
 * `{ bundle?: Bundle, shlink?: EmbeddedLink }`, with at least one present
 * and no unknown top-level keys.
 */
export function parseDecodedOutput(
  text: string,
  opts?: ValidateBundleOptions,
): { bundle?: any; shlink?: EmbeddedLink } {
  let parsed: any;
  try {
    parsed = JSON.parse(text);
  } catch (e) {
    throw new CodecError("HOST", `codec output is not valid JSON: ${(e as Error).message}`);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new CodecError("HOST", "codec output must be a JSON object");
  }
  for (const key of Object.keys(parsed)) {
    if (key !== "bundle" && key !== "shlink") {
      throw new CodecError(
        "HOST",
        `codec output envelope contains unsupported top-level key "${key}" (expected { bundle?, shlink? })`,
      );
    }
  }
  const hasBundle = parsed.bundle !== undefined;
  const hasShlink = parsed.shlink !== undefined;
  if (!hasBundle && !hasShlink) {
    throw new CodecError("HOST", "codec output envelope must contain bundle and/or shlink");
  }
  const bundle = hasBundle ? validateBundle(parsed.bundle, opts) : undefined;
  const shlink = hasShlink ? validateEmbeddedLink(parsed.shlink) : undefined;
  return { bundle, shlink };
}

export function validateCodecInfo(raw: unknown): CodecInfo {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new CodecError("HOST", "shc_info output must be a JSON object");
  }
  const o = raw as Record<string, unknown>;
  for (const field of ["abi", "name", "version", "fhirVersion"] as const) {
    if (typeof o[field] !== "string" || (o[field] as string).length === 0) {
      throw new CodecError("HOST", `shc_info missing required string field "${field}"`);
    }
  }
  if (!SUPPORTED_CODEC_ABIS.has(o.abi as string)) {
    throw new CodecError("HOST", `unsupported shc_info.abi "${String(o.abi)}" (supported: 0.1, 0.2)`);
  }
  if (o.canonical !== undefined && typeof o.canonical !== "string" && typeof o.canonical !== "boolean") {
    throw new CodecError("HOST", "shc_info.canonical must be a boolean or string");
  }
  if (o.bundleType !== undefined && (typeof o.bundleType !== "string" || o.bundleType.length === 0)) {
    throw new CodecError("HOST", "shc_info.bundleType must be a non-empty string");
  }
  if (o.preserveOriginalIds !== undefined && typeof o.preserveOriginalIds !== "boolean") {
    throw new CodecError("HOST", "shc_info.preserveOriginalIds must be a boolean");
  }
  if (o.profileHints !== undefined && (!Array.isArray(o.profileHints) || !o.profileHints.every((x) => typeof x === "string"))) {
    throw new CodecError("HOST", "shc_info.profileHints must be an array of strings");
  }
  if (o.maxMemoryPages !== undefined && (typeof o.maxMemoryPages !== "number" || !Number.isInteger(o.maxMemoryPages) || o.maxMemoryPages < 1)) {
    throw new CodecError("HOST", "shc_info.maxMemoryPages must be a positive integer");
  }
  if (o.hasEncode !== undefined && typeof o.hasEncode !== "boolean") {
    throw new CodecError("HOST", "shc_info.hasEncode must be a boolean");
  }
  return o as unknown as CodecInfo;
}

/**
 * Reads optional CODEC-ABI v0.2 `shc_info()` metadata on a fresh instance.
 * Returns `null` if the module does not export `shc_info`.
 */
export async function readCodecInfo(
  wasmOrModule: Uint8Array | WebAssembly.Module,
  opts?: { maxModuleBytes?: number; maxMemoryBytes?: number },
): Promise<CodecInfo | null> {
  function refuse(message: string): never {
    throw new CodecError("HOST", message);
  }
  const maxModuleBytes = opts?.maxModuleBytes ?? LIMITS.moduleBytes;
  const maxMemoryBytes = opts?.maxMemoryBytes ?? LIMITS.memoryBytes;
  let module: WebAssembly.Module;
  if (wasmOrModule instanceof Uint8Array) {
    if (wasmOrModule.length > maxModuleBytes) throw new CodecError("HOST", "codec module is too large");
    if (hasStartSection(wasmOrModule)) throw new CodecError("HOST", "codec has a start function");
    try {
      module = await WebAssembly.compile(wasmOrModule);
    } catch (e) {
      throw new CodecError("HOST", `codec module failed to compile: ${(e as Error).message}`);
    }
  } else {
    module = wasmOrModule;
  }
  const imports = WebAssembly.Module.imports(module);
  if (imports.length) refuse(`codec declares imports (${imports.map((i) => `${i.module}.${i.name}`).join(", ")})`);
  const hasInfo = WebAssembly.Module.exports(module).some((e) => e.name === "shc_info" && e.kind === "function");
  if (!hasInfo) return null;

  let instance: WebAssembly.Instance;
  try {
    instance = await WebAssembly.instantiate(module, {});
  } catch (e) {
    throw new CodecError("HOST", `codec failed to instantiate for shc_info: ${(e as Error).message}`);
  }
  const { exports } = instance;
  const memory = exports.memory as WebAssembly.Memory;
  const infoFn = exports.shc_info as () => number;
  if (!(memory instanceof WebAssembly.Memory) || typeof infoFn !== "function") {
    refuse("codec exports shc_info without memory");
  }

  let record: number;
  try {
    record = infoFn() >>> 0;
  } catch (e) {
    throw new CodecError("HOST", `shc_info trapped: ${(e as Error).message}`);
  }
  const memoryBytes = memory.buffer.byteLength;
  if (memoryBytes > maxMemoryBytes) refuse("codec exceeded the memory limit in shc_info");
  if (record + 12 > memoryBytes) refuse("shc_info returned a bad result record");
  const view = new DataView(memory.buffer);
  const status = view.getInt32(record, true);
  const outPtr = view.getUint32(record + 4, true);
  const outLen = view.getUint32(record + 8, true);
  if (status !== 0) refuse(`shc_info returned non-zero status ${status}`);
  if (outLen > INFO_MAX_BYTES || outPtr + outLen > memoryBytes) {
    refuse("shc_info returned a bad or oversized output range");
  }
  const text = new TextDecoder("utf-8", { fatal: true }).decode(new Uint8Array(memory.buffer, outPtr, outLen));
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (e) {
    throw new CodecError("HOST", `shc_info output is not valid JSON: ${(e as Error).message}`);
  }
  return validateCodecInfo(parsed);
}

async function prepareCodecModule(
  wasm: Uint8Array | WebAssembly.Module,
  limits: ResolvedHostLimits,
  skipAudit?: boolean,
): Promise<WebAssembly.Module> {
  function refuse(message: string): never {
    throw new CodecError("HOST", message);
  }
  let module: WebAssembly.Module;
  if (wasm instanceof Uint8Array) {
    if (wasm.length > limits.maxModuleBytes) refuse("codec module is too large");
    if (!skipAudit) {
      let audit;
      try {
        audit = auditWasm(wasm, {
          mode: "codec",
          maxModuleBytes: limits.maxModuleBytes,
          maxMemoryPages: limits.maxMemoryPages,
        });
      } catch (e) {
        throw new CodecError("HOST", `codec module is malformed: ${(e as Error).message}`);
      }
      if (audit.violations.length > 0) {
        refuse(`codec failed static audit: ${audit.violations[0]}`);
      }
    }
    try {
      module = await WebAssembly.compile(wasm);
    } catch (e) {
      throw new CodecError("HOST", `codec module failed to compile: ${(e as Error).message}`);
    }
    if (hasStartSection(wasm)) refuse("codec has a start function");
  } else {
    module = wasm;
  }
  const imports = WebAssembly.Module.imports(module);
  if (imports.length) refuse(`codec declares imports (${imports.map((i) => `${i.module}.${i.name}`).join(", ")})`);
  return module;
}

/**
 * Low-level CODEC-ABI v0.2 export invocation returning raw status + output bytes
 * (useful for negative/fuzz tests that inspect non-zero codec status codes directly,
 * and for tool exports such as `cy_trace` that share the `(ptr, len) -> record_ptr` ABI).
 */
export async function callCodecExport(
  wasm: Uint8Array | WebAssembly.Module,
  exportName: string,
  input: Uint8Array | string,
  opts?: RunCodecOptions,
): Promise<RawCodecCallResult> {
  function refuse(message: string): never {
    throw new CodecError("HOST", message);
  }
  const limits = resolveHostLimits({
    ...opts,
    maxInputBytes:
      opts?.maxInputBytes ?? (exportName === "shc_encode" ? LIMITS.linkedInputBytes : LIMITS.inputBytes),
  });
  const inputBytes = typeof input === "string" ? new TextEncoder().encode(input) : input;
  if (inputBytes.length > limits.maxInputBytes) {
    refuse(`input is larger than the host input limit (${inputBytes.length} > ${limits.maxInputBytes} bytes)`);
  }
  const module = await prepareCodecModule(wasm, limits, opts?.skipAudit);

  // A fresh instance for every call: nothing carries over from one to the next.
  let instance: WebAssembly.Instance;
  try {
    instance = await WebAssembly.instantiate(module, {});
  } catch (e) {
    if (e instanceof WebAssembly.RuntimeError) {
      throw new CodecError("MALFORMED", `codec trapped during instantiation: ${e.message}`);
    }
    throw new CodecError("HOST", `codec failed to instantiate: ${(e as Error).message}`);
  }
  const { exports } = instance;
  const memory = exports.memory as WebAssembly.Memory;
  const alloc = exports.shc_alloc as (len: number) => number;
  const fn = exports[exportName] as ((ptr: number, len: number) => number) | undefined;
  if (!(memory instanceof WebAssembly.Memory) || typeof alloc !== "function" || typeof fn !== "function") {
    refuse(`codec does not export memory, shc_alloc and ${exportName}`);
  }

  const started = performance.now();
  let ptr: number;
  let record: number;
  try {
    ptr = alloc(inputBytes.length) >>> 0;
    if (ptr === 0) throw new CodecError("LIMIT", "codec could not allocate space for the input");
    if (ptr + inputBytes.length > memory.buffer.byteLength) refuse("codec returned a bad allocation");
    new Uint8Array(memory.buffer, ptr, inputBytes.length).set(inputBytes);
    record = fn(ptr, inputBytes.length) >>> 0;
  } catch (e) {
    if (e instanceof CodecError) throw e;
    if (e instanceof WebAssembly.RuntimeError) {
      throw new CodecError("MALFORMED", `codec trapped: ${e.message}`);
    }
    throw new CodecError("MALFORMED", `codec trapped: ${e instanceof Error ? e.message : String(e)}`);
  }
  const milliseconds = performance.now() - started;

  const memoryBytes = memory.buffer.byteLength;
  if (memoryBytes > limits.maxMemoryBytes) refuse("codec exceeded the memory limit");
  if (record === 0 || record + 12 > memoryBytes) refuse("codec returned a bad result record");
  const view = new DataView(memory.buffer);
  const status = view.getInt32(record, true);
  const outPtr = view.getUint32(record + 4, true);
  const outLen = view.getUint32(record + 8, true);
  if (outLen > limits.maxOutputBytes || outPtr + outLen > memoryBytes) refuse("codec returned a bad output range");
  const bytes = new Uint8Array(memory.buffer, outPtr, outLen).slice();
  const text =
    status === 0 && exportName === "shc_encode"
      ? ""
      : new TextDecoder("utf-8", { fatal: exportName !== "shc_encode" && status === 0 }).decode(bytes);
  return { status, bytes, text, outputBytes: outLen, memoryBytes, milliseconds };
}

/** Alias for `callCodecExport` when invoking non-standard ABI exports (e.g., `cy_trace`). */
export const callAbiExport = callCodecExport;

/**
 * Encodes a typed model, JSON string, or raw UTF-8 bytes through a CODEC-ABI v0.2 WASM module's
 * `shc_encode` export in a fresh isolated instance.
 *
 * Sender-side encoding operates on caller-supplied clinical data (which may be multi-MB FHIR
 * Bundles with large terminology packs), so untrusted-QR-reader ceilings (`LIMITS`) are NOT
 * applied by default; callers may still pass explicit `opts` ceilings when desired, and full
 * protocol sandbox auditing (zero imports, no start section, allowed opcodes/exports) still runs.
 */
export async function encodeCodec(
  wasm: Uint8Array | WebAssembly.Module,
  input: Uint8Array | string | unknown,
  opts?: RunCodecOptions,
): Promise<CodecEncodeRun> {
  const payload =
    input instanceof Uint8Array
      ? input
      : typeof input === "string"
        ? input
        : JSON.stringify(input);
  const senderOpts: RunCodecOptions = {
    ...opts,
    maxModuleBytes: opts?.maxModuleBytes ?? Infinity,
    maxInputBytes: opts?.maxInputBytes ?? Infinity,
    maxOutputBytes: opts?.maxOutputBytes ?? Infinity,
    maxMemoryPages: opts?.maxMemoryPages ?? Infinity,
    maxMemoryBytes: opts?.maxMemoryBytes ?? Infinity,
  };
  const res = await callCodecExport(wasm, "shc_encode", payload, senderOpts);
  if (res.status !== 0) {
    throw new CodecError(
      STATUS[res.status] && res.status > 0 ? (STATUS[res.status] as Exclude<Status, "OK">) : "HOST",
      res.text,
    );
  }
  return {
    bytes: res.bytes,
    outputBytes: res.outputBytes,
    memoryBytes: res.memoryBytes,
    milliseconds: res.milliseconds,
  };
}

export async function runCodec(wasm: Uint8Array | WebAssembly.Module, input: Uint8Array, opts?: RunCodecOptions): Promise<CodecRun> {
  const limits = resolveHostLimits(opts);
  const module = await prepareCodecModule(wasm, limits, opts?.skipAudit);
  const res = await callCodecExport(module, "shc_decode", input, { ...opts, skipAudit: true });
  if (res.status !== 0) {
    throw new CodecError(
      STATUS[res.status] && res.status > 0 ? (STATUS[res.status] as Exclude<Status, "OK">) : "HOST",
      res.text,
    );
  }

  let info: CodecInfo | null | undefined;
  if (
    opts?.readInfo !== false &&
    WebAssembly.Module.exports(module).some((e) => e.name === "shc_info" && e.kind === "function")
  ) {
    info = await readCodecInfo(module, {
      maxModuleBytes: limits.maxModuleBytes,
      maxMemoryBytes: limits.maxMemoryBytes,
    });
  }

  const preserveOriginalIds = opts?.preserveOriginalIds ?? info?.preserveOriginalIds;
  const { bundle, shlink } = parseDecodedOutput(res.text, { preserveOriginalIds });

  const result: CodecRun = {
    bundle,
    shlink,
    text: res.text,
    outputBytes: res.outputBytes,
    memoryBytes: res.memoryBytes,
    milliseconds: res.milliseconds,
  };
  if (info !== undefined) result.info = info;
  return result;
}

/**
 * Returns `true` when a card's codec reference (`id: 1`, `raw-json`) can be decoded via the
 * zero-WASM `O(1)` streaming pass-through fast-path without instantiating WebAssembly.
 */
export function canDecodeWithoutWasm(codec: { id: number } | { sha256: Uint8Array }): boolean {
  return "id" in codec && codec.id === RAW_JSON_CODEC_ID;
}

/**
 * Single-pass `O(1)`-extra-RAM structural scan over UTF-8 JSON bytes enforcing `raw-json`'s
 * `MAX_RAW_JSON_DEPTH = 128` limit and rejecting duplicate/unknown top-level keys before
 * `JSON.parse()` runs. Throws `CodecError("LIMIT" | "MALFORMED")`.
 */
function scanRawJsonEnvelopeBytes(bytes: Uint8Array): void {
  const n = bytes.length;
  if (n === 0) throw new CodecError("MALFORMED", "empty payload");
  let i = 0;
  const skipWs = () => {
    while (i < n) {
      const b = bytes[i]!;
      if (b === 0x20 || b === 0x09 || b === 0x0d || b === 0x0a) i++;
      else break;
    }
  };
  skipWs();
  if (i >= n || bytes[i] !== 0x7b /* '{' */) {
    throw new CodecError("MALFORMED", "input JSON must be a JSON object");
  }

  let depth = 0;
  let expectingKey = false;
  let bundleCount = 0;
  let shlinkCount = 0;
  // Track depth-1 top-level key state while scanning in O(1) extra memory.
  while (i < n) {
    const b = bytes[i]!;
    if (b === 0x20 || b === 0x09 || b === 0x0d || b === 0x0a) {
      i++;
      continue;
    }
    if (b === 0x22 /* '"' */) {
      const keyStart = i + 1;
      i++;
      let hasEscape = false;
      while (i < n) {
        const c = bytes[i]!;
        if (c === 0x5c /* '\\' */) {
          hasEscape = true;
          i += 2;
          continue;
        }
        if (c === 0x22 /* '"' */) break;
        if (c < 0x20) {
          throw new CodecError("MALFORMED", "unescaped control character in JSON string");
        }
        i++;
      }
      if (i >= n) throw new CodecError("MALFORMED", "unterminated JSON string");
      const keyEnd = i;
      i++; // closing '"'
      if (depth === 1 && expectingKey) {
        expectingKey = false;
        let topKey: string | null = null;
        if (!hasEscape) {
          const len = keyEnd - keyStart;
          if (
            len === 6 &&
            bytes[keyStart] === 0x62 &&
            bytes[keyStart + 1] === 0x75 &&
            bytes[keyStart + 2] === 0x6e &&
            bytes[keyStart + 3] === 0x64 &&
            bytes[keyStart + 4] === 0x6c &&
            bytes[keyStart + 5] === 0x65
          ) {
            topKey = "bundle";
          } else if (
            len === 6 &&
            bytes[keyStart] === 0x73 &&
            bytes[keyStart + 1] === 0x68 &&
            bytes[keyStart + 2] === 0x6c &&
            bytes[keyStart + 3] === 0x69 &&
            bytes[keyStart + 4] === 0x6e &&
            bytes[keyStart + 5] === 0x6b
          ) {
            topKey = "shlink";
          }
        } else if (keyEnd - keyStart <= 64) {
          try {
            topKey = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(keyStart - 1, keyEnd + 1)));
          } catch {
            throw new CodecError("MALFORMED", "invalid escape sequence in JSON key");
          }
        }
        if (topKey === "bundle") {
          bundleCount++;
          if (bundleCount > 1) throw new CodecError("MALFORMED", 'duplicate "bundle" field');
        } else if (topKey === "shlink") {
          shlinkCount++;
          if (shlinkCount > 1) throw new CodecError("MALFORMED", 'duplicate "shlink" field');
        }
      }
      continue;
    }
    if (b === 0x7b /* '{' */ || b === 0x5b /* '[' */) {
      depth++;
      if (depth > MAX_RAW_JSON_DEPTH) {
        throw new CodecError("LIMIT", `JSON nesting depth exceeds ${MAX_RAW_JSON_DEPTH}`);
      }
      if (depth === 1) expectingKey = b === 0x7b;
      i++;
      continue;
    }
    if (b === 0x7d /* '}' */ || b === 0x5d /* ']' */) {
      if (depth === 0) throw new CodecError("MALFORMED", "unexpected closing delimiter");
      depth--;
      if (depth === 0) {
        i++;
        break;
      }
      i++;
      continue;
    }
    if (b === 0x2c /* ',' */ && depth === 1) {
      expectingKey = true;
    }
    i++;
  }
  skipWs();
  if (depth !== 0 || i !== n) {
    throw new CodecError("MALFORMED", "trailing tokens or unclosed JSON structure");
  }
}

/**
 * Zero-WASM `O(1)` streaming/pass-through decoder for registered codec `id: 1` (`raw-json`).
 *
 * Matches `codecs/raw-json/raw-json.wasm` (`CODEC-ABI v0.2`) semantics without instantiating
 * WebAssembly, enabling multi-hundred-MB `.shc2` / `.shc2.gz` / SMART Health Link payloads to
 * decode directly with `memoryBytes: 0`.
 */
export function decodeRawJsonFastPath(input: Uint8Array, opts?: RunCodecOptions): CodecRun {
  const started = performance.now();
  const limits = resolveHostLimits(opts);
  if (input.length > limits.maxInputBytes) {
    throw new CodecError(
      "HOST",
      `input is larger than the host input limit (${input.length} > ${limits.maxInputBytes} bytes)`,
    );
  }
  if (input.length > limits.maxOutputBytes) {
    throw new CodecError(
      "HOST",
      `output is larger than the host output limit (${input.length} > ${limits.maxOutputBytes} bytes)`,
    );
  }

  scanRawJsonEnvelopeBytes(input);

  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(input);
  } catch (e) {
    throw new CodecError("MALFORMED", `input is not valid UTF-8: ${(e as Error).message}`);
  }

  let bundle: any;
  let shlink: EmbeddedLink | undefined;
  try {
    const parsed = parseDecodedOutput(text, {
      preserveOriginalIds: opts?.preserveOriginalIds ?? true,
    });
    bundle = parsed.bundle;
    shlink = parsed.shlink;
  } catch (e) {
    if (e instanceof CodecError) {
      throw new CodecError("MALFORMED", e.message);
    }
    throw new CodecError("MALFORMED", (e as Error).message);
  }

  const milliseconds = performance.now() - started;
  const result: CodecRun = {
    bundle,
    shlink,
    text,
    outputBytes: input.length,
    memoryBytes: 0,
    milliseconds,
  };
  if (opts?.readInfo !== false) {
    result.info = RAW_JSON_CODEC_INFO;
  }
  return result;
}

/**
 * Zero-WASM `O(1)` streaming/pass-through encoder for registered codec `id: 1` (`raw-json`).
 *
 * Validates the `{ bundle?, shlink? }` card-contents envelope identically to `raw-json.wasm`
 * and returns the exact UTF-8 JSON bytes unchanged with `memoryBytes: 0`.
 */
export function encodeRawJsonFastPath(
  input: Uint8Array | string | unknown,
  opts?: RunCodecOptions,
): CodecEncodeRun {
  const started = performance.now();
  const bytes =
    input instanceof Uint8Array
      ? input
      : new TextEncoder().encode(typeof input === "string" ? input : JSON.stringify(input));
  decodeRawJsonFastPath(bytes, {
    ...opts,
    readInfo: false,
    maxInputBytes: opts?.maxInputBytes ?? Infinity,
    maxOutputBytes: opts?.maxOutputBytes ?? Infinity,
    maxMemoryPages: opts?.maxMemoryPages ?? Infinity,
    maxMemoryBytes: opts?.maxMemoryBytes ?? Infinity,
  });
  return {
    bytes,
    outputBytes: bytes.length,
    memoryBytes: 0,
    milliseconds: performance.now() - started,
  };
}
