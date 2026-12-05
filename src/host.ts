// Loads a codec and runs it on untrusted bytes, following CODEC-ABI.md (v0.2). A codec is a
// WebAssembly module with no imports: it can compute and nothing else. It cannot read the clock,
// the network, storage, or the host.

import { auditWasm } from "./wasm-audit.ts";
import { sha256Sync } from "./sha256.ts";

// Tightened, unified safety rails (CODEC-ABI v0.2):
// - 16 MiB module ceiling (supports full terminology packs up to ~10 MB)
// - 4 KiB input ceiling (QR physical limit)
// - 16 MiB output ceiling (unified)
// - 64 MiB live memory ceiling (mobile-safe)
// - 2000 ms default timeout (enforced by worker-host.ts)
export const LIMITS = {
  moduleBytes: 16 * 1024 * 1024,
  inputBytes: 4096,
  outputBytes: 16 * 1024 * 1024,
  memoryBytes: 64 * 1024 * 1024,
  timeoutMs: 2000,
} as const;

export const INFO_MAX_BYTES = 4096;

export const STATUS = ["OK", "MALFORMED", "UNSUPPORTED", "LIMIT"] as const;
export type Status = (typeof STATUS)[number];

export class CodecError extends Error {
  constructor(public status: Exclude<Status, "OK"> | "HOST", message: string) { super(message); }
}

export interface ShlPayload {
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
  canonical?: string;
  profileHints?: string[];
  maxMemoryPages?: number;
  hasEncode?: boolean;
}

export interface CodecRun {
  bundle?: any;
  shlink?: ShlPayload;
  text: string;
  outputBytes: number;
  memoryBytes: number;
  milliseconds: number;
  info?: CodecInfo | null;
}

export interface RunCodecOptions {
  /** Skip static WASM audit (default: false). */
  skipAudit?: boolean;
  /** Read optional shc_info() metadata if exported (default: true). */
  readInfo?: boolean;
}

export const sha256 = async (bytes: Uint8Array): Promise<Uint8Array> =>
  globalThis.crypto?.subtle ? new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)) : sha256Sync(bytes);
export const hex = (bytes: Uint8Array) => [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");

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

function validateShlPayload(raw: unknown): ShlPayload {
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
  return raw as ShlPayload;
}

function validateBundle(raw: unknown): any {
  if (!raw || typeof raw !== "object" || (raw as any).resourceType !== "Bundle" || !Array.isArray((raw as any).entry)) {
    throw new CodecError("HOST", "codec output is not a FHIR Bundle");
  }
  return raw;
}

/**
 * Validates and parses CODEC-ABI v0.2 JSON output.
 * Accepts either:
 *  1. Bare FHIR R4 Bundle (`{ resourceType: "Bundle", entry: [...] }`)
 *  2. Decoded Card Envelope (`{ bundle?: Bundle, shlink?: ShlPayload }`, at least one present)
 */
export function parseDecodedOutput(text: string): { bundle?: any; shlink?: ShlPayload } {
  let parsed: any;
  try {
    parsed = JSON.parse(text);
  } catch (e) {
    throw new CodecError("HOST", `codec output is not valid JSON: ${(e as Error).message}`);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new CodecError("HOST", "codec output must be a JSON object");
  }
  if ("resourceType" in parsed) {
    return { bundle: validateBundle(parsed), shlink: undefined };
  }
  const hasBundle = parsed.bundle !== undefined;
  const hasShlink = parsed.shlink !== undefined;
  if (!hasBundle && !hasShlink) {
    throw new CodecError("HOST", "codec output envelope must contain bundle and/or shlink");
  }
  const bundle = hasBundle ? validateBundle(parsed.bundle) : undefined;
  const shlink = hasShlink ? validateShlPayload(parsed.shlink) : undefined;
  return { bundle, shlink };
}

function validateCodecInfo(raw: unknown): CodecInfo {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new CodecError("HOST", "shc_info output must be a JSON object");
  }
  const o = raw as Record<string, unknown>;
  for (const field of ["abi", "name", "version", "fhirVersion"] as const) {
    if (typeof o[field] !== "string" || (o[field] as string).length === 0) {
      throw new CodecError("HOST", `shc_info missing required string field "${field}"`);
    }
  }
  if (o.canonical !== undefined && typeof o.canonical !== "string") {
    throw new CodecError("HOST", "shc_info.canonical must be a string");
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
export async function readCodecInfo(wasmOrModule: Uint8Array | WebAssembly.Module): Promise<CodecInfo | null> {
  const refuse = (message: string): never => { throw new CodecError("HOST", message); };
  let module: WebAssembly.Module;
  if (wasmOrModule instanceof Uint8Array) {
    if (wasmOrModule.length > LIMITS.moduleBytes) refuse("codec module is too large");
    if (hasStartSection(wasmOrModule)) refuse("codec has a start function");
    module = await WebAssembly.compile(wasmOrModule);
  } else {
    module = wasmOrModule;
  }
  const imports = WebAssembly.Module.imports(module);
  if (imports.length) refuse(`codec declares imports (${imports.map((i) => `${i.module}.${i.name}`).join(", ")})`);
  const hasInfo = WebAssembly.Module.exports(module).some((e) => e.name === "shc_info" && e.kind === "function");
  if (!hasInfo) return null;

  const { exports } = await WebAssembly.instantiate(module, {});
  const memory = exports.memory as WebAssembly.Memory;
  const infoFn = exports.shc_info as () => number;
  if (!(memory instanceof WebAssembly.Memory) || typeof infoFn !== "function") {
    refuse("codec exports shc_info without memory");
  }

  const record = infoFn() >>> 0;
  const memoryBytes = memory.buffer.byteLength;
  if (memoryBytes > LIMITS.memoryBytes) refuse("codec exceeded the memory limit in shc_info");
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
    refuse(`shc_info output is not valid JSON: ${(e as Error).message}`);
  }
  return validateCodecInfo(parsed);
}

export async function runCodec(wasm: Uint8Array, input: Uint8Array, opts?: RunCodecOptions): Promise<CodecRun> {
  const refuse = (message: string): never => { throw new CodecError("HOST", message); };
  if (wasm.length > LIMITS.moduleBytes) refuse("codec module is too large");
  if (input.length > LIMITS.inputBytes) refuse("input is larger than any QR code holds");
  if (!opts?.skipAudit) {
    let audit;
    try {
      audit = auditWasm(wasm, { mode: "codec", maxModuleBytes: LIMITS.moduleBytes });
    } catch (e) {
      refuse(`codec module is malformed: ${(e as Error).message}`);
    }
    if (audit.violations.length > 0) {
      refuse(`codec failed static audit: ${audit.violations[0]}`);
    }
  }
  const module = await WebAssembly.compile(wasm);
  const imports = WebAssembly.Module.imports(module);
  if (imports.length) refuse(`codec declares imports (${imports.map((i) => `${i.module}.${i.name}`).join(", ")})`);
  if (hasStartSection(wasm)) refuse("codec has a start function");
  // A fresh instance for every card: nothing carries over from one to the next.
  const { exports } = await WebAssembly.instantiate(module, {});
  const memory = exports.memory as WebAssembly.Memory;
  const alloc = exports.shc_alloc as (len: number) => number;
  const decode = exports.shc_decode as (ptr: number, len: number) => number;
  if (!(memory instanceof WebAssembly.Memory) || typeof alloc !== "function" || typeof decode !== "function") {
    refuse("codec does not export memory, shc_alloc and shc_decode");
  }

  const started = performance.now();
  const ptr = alloc(input.length) >>> 0;
  if (ptr === 0) throw new CodecError("LIMIT", "codec could not allocate space for the input");
  if (ptr + input.length > memory.buffer.byteLength) refuse("codec returned a bad allocation");
  new Uint8Array(memory.buffer, ptr, input.length).set(input);
  const record = decode(ptr, input.length) >>> 0;
  const milliseconds = performance.now() - started;

  const memoryBytes = memory.buffer.byteLength;
  if (memoryBytes > LIMITS.memoryBytes) refuse("codec exceeded the memory limit");
  if (record + 12 > memoryBytes) refuse("codec returned a bad result record");
  const view = new DataView(memory.buffer);
  const status = view.getInt32(record, true);
  const outPtr = view.getUint32(record + 4, true);
  const outLen = view.getUint32(record + 8, true);
  if (outLen > LIMITS.outputBytes || outPtr + outLen > memoryBytes) refuse("codec returned a bad output range");
  const text = new TextDecoder("utf-8", { fatal: true }).decode(new Uint8Array(memory.buffer, outPtr, outLen));
  if (status !== 0) {
    throw new CodecError(STATUS[status] && status > 0 ? (STATUS[status] as Exclude<Status, "OK">) : "HOST", text);
  }
  const { bundle, shlink } = parseDecodedOutput(text);

  let info: CodecInfo | null | undefined;
  if (opts?.readInfo !== false && typeof exports.shc_info === "function") {
    info = await readCodecInfo(module);
  }

  const result: CodecRun = { bundle, shlink, text, outputBytes: outLen, memoryBytes, milliseconds };
  if (info !== undefined) result.info = info;
  return result;
}
