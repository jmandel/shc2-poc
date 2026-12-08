// Browser-side helpers shared by import/, lab/, and explain/: on-demand SHA-256-verified WASM
// loaders, feature checks and HTML escaping. Does NOT pull in persona lists or cycle-log-tools
// unless explicitly requested (import/ only calls loadCodec()).

import { asBufferSource, hexToBytes } from "../../../src/encoding.ts";
import { fetchVerifiedWasm, WasmModuleCache, type VerifiedWasmSource } from "../../../src/wasm-loader.ts";
import type { CycleLog } from "../../../codecs/cycle-log/model-lib.ts";
import { stringifyCardContents } from "../../../codecs/cycle-log/to-bundle.ts";
import { compile, encodeModelJson, type CallResult } from "./codec.ts";
import cycleLogData from "../../generated/cycle-log-data.json" with { type: "json" };
export { esc } from "./html.ts";

const CODEC_SHA256_HEX: string = cycleLogData.codecSha256Hex;
const TOOLS_SHA256_HEX: string = cycleLogData.toolsSha256Hex;

/** Encodes a `CycleLog` draft via closed FHIR R4 `{ "bundle": Bundle, "shlink"?: ShlInput }` card contents. */
export const encodeCard = (mod: WebAssembly.Module, draft: CycleLog): Promise<CallResult> =>
  encodeModelJson(mod, stringifyCardContents(draft));

/** Extracts the minified FHIR R4 `Bundle` JSON string from a decoded `{ "bundle": ... }` card-contents envelope. */
export function unwrapDecodedBundleText(decodedEnvelopeJson: string): string {
  const parsed = JSON.parse(decodedEnvelopeJson) as { bundle?: unknown };
  return parsed.bundle ? JSON.stringify(parsed.bundle) : decodedEnvelopeJson;
}

export { CODEC_SHA256_HEX, TOOLS_SHA256_HEX };
export const CODEC_SHA256: Uint8Array = hexToBytes(CODEC_SHA256_HEX);
export const CYCLE_LOG_REF = { sha256: CODEC_SHA256 };

/** Relative URLs from /codecs/cycle-log/{import,lab,explain}/ to the published WASM binaries. */
export const CODEC_WASM_URL = `../../../codecs/sha256/${CODEC_SHA256_HEX}.wasm`;
export const TOOLS_WASM_URL = "../../../codecs/cycle-log/cycle-log-tools.wasm";

const CODEC_SOURCE: VerifiedWasmSource = {
  url: CODEC_WASM_URL,
  sha256: CODEC_SHA256_HEX,
  label: "cycle-log.wasm",
  localPath: "codecs/cycle-log/cycle-log.wasm",
  auditMode: "codec",
};

const TOOLS_SOURCE: VerifiedWasmSource = {
  url: TOOLS_WASM_URL,
  sha256: TOOLS_SHA256_HEX,
  label: "cycle-log-tools.wasm",
  localPath: "codecs/cycle-log/cycle-log-tools.wasm",
  auditMode: false,
};

export interface CodecModule {
  codec: WebAssembly.Module;
  codecBytes: number;
  codecImports: number;
}
export interface ToolsModule {
  tools: WebAssembly.Module;
  toolsBytes: number;
}
export interface Modules extends CodecModule, ToolsModule {}

const wasmCache = new WasmModuleCache();

/** Clears cached WASM modules (for tests). */
export function clearRuntimeCache(): void {
  wasmCache.clear();
}

/** Lazily fetches, SHA-256 verifies, compiles and caches `cycle-log.wasm`. */
export async function loadCodec(fetchFn?: typeof fetch): Promise<CodecModule> {
  if (fetchFn) {
    const cb = await fetchVerifiedWasm(CODEC_SOURCE, fetchFn);
    const codec = await compile(cb);
    return { codec, codecBytes: cb.length, codecImports: WebAssembly.Module.imports(codec).length };
  }
  const [cb, codec] = await Promise.all([
    wasmCache.getBytes(CODEC_SOURCE),
    wasmCache.getModule(CODEC_SOURCE),
  ]);
  return { codec, codecBytes: cb.length, codecImports: WebAssembly.Module.imports(codec).length };
}

/** Lazily fetches, SHA-256 verifies, compiles and caches `cycle-log-tools.wasm` (for lab/ & explain/). */
export async function loadTools(fetchFn?: typeof fetch): Promise<ToolsModule> {
  if (fetchFn) {
    const tb = await fetchVerifiedWasm(TOOLS_SOURCE, fetchFn);
    const tools = await compile(tb);
    return { tools, toolsBytes: tb.length };
  }
  const [tb, tools] = await Promise.all([
    wasmCache.getBytes(TOOLS_SOURCE),
    wasmCache.getModule(TOOLS_SOURCE),
  ]);
  return { tools, toolsBytes: tb.length };
}

/** Lazily fetches and compiles both `cycle-log.wasm` and `cycle-log-tools.wasm` in parallel. */
export async function loadModules(fetchFn?: typeof fetch): Promise<Modules> {
  const [c, t] = await Promise.all([loadCodec(fetchFn), loadTools(fetchFn)]);
  return { ...c, ...t };
}

/** One line naming what the browser lacks, or null. */
export function missingFeatures(): string | null {
  const missing: string[] = [];
  if (typeof WebAssembly !== "object" || typeof WebAssembly.instantiate !== "function") missing.push("WebAssembly");
  if (typeof CompressionStream !== "function") missing.push("CompressionStream");
  if (typeof DecompressionStream !== "function") missing.push("DecompressionStream");
  return missing.length ? `This page needs ${missing.join(", ")}, which this browser does not provide.` : null;
}

export const num = new Intl.NumberFormat("en-US");

/** Raw DEFLATE (no zlib or gzip header) with the browser's CompressionStream, default level. */
export async function deflateRaw(bytes: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([asBufferSource(bytes)]).stream().pipeThrough(new CompressionStream("deflate-raw"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

export { REPO } from "../nav.ts";
