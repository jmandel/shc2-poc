// Browser-side helpers shared by import/, lab/, and explain/: on-demand SHA-256-verified WASM
// loaders, feature checks and HTML escaping. Does NOT pull in persona lists or cycle-log-tools
// unless explicitly requested (import/ only calls loadCodec()).

import { hex, sha256 } from "../../src/host.ts";
import { compile } from "./codec.ts";
import { CODEC_SHA256_HEX, TOOLS_SHA256_HEX } from "./generated/codec-pin.ts";

export { CODEC_SHA256_HEX, TOOLS_SHA256_HEX };
export const CODEC_SHA256: Uint8Array = Uint8Array.from(CODEC_SHA256_HEX.match(/../g)!, (h) => parseInt(h, 16));
export const CYCLE_LOG_REF = { sha256: CODEC_SHA256 };

/** Relative URLs from /codecs/cycle-log/{import,lab,explain}/ to the published WASM binaries. */
export const CODEC_WASM_URL = `../../../codecs/sha256/${CODEC_SHA256_HEX}.wasm`;
export const TOOLS_WASM_URL = "../../../codecs/cycle-log/cycle-log-tools.wasm";

function isBrowserHttp(): boolean {
  return typeof location !== "undefined" && /^https?:/.test(location.href);
}

async function fetchVerifiedWasm(
  relUrl: string,
  expectedSha256Hex: string,
  localRelPath: string,
  label: string,
  fetchFn?: typeof fetch,
): Promise<Uint8Array> {
  let bytes: Uint8Array;
  if (fetchFn || isBrowserHttp()) {
    const base = isBrowserHttp() ? location.href : "https://lab.smarthealth.cards/codecs/cycle-log/lab/";
    const url = new URL(relUrl, base).href;
    const res = await (fetchFn ?? fetch)(url, { method: "GET" });
    if (!res.ok) throw new Error(`Could not load ${label} (${url}): HTTP ${res.status}`);
    bytes = new Uint8Array(await res.arrayBuffer());
  } else {
    const bunRuntime = (globalThis as { Bun?: { file: (path: string) => { arrayBuffer: () => Promise<ArrayBuffer> } } }).Bun;
    if (!bunRuntime) throw new Error(`Cannot load ${label} in this environment`);
    bytes = new Uint8Array(await bunRuntime.file(localRelPath).arrayBuffer());
  }
  const actual = hex(await sha256(bytes));
  if (actual !== expectedSha256Hex) {
    throw new Error(`${label} failed SHA-256 verification (expected ${expectedSha256Hex.slice(0, 12)}…, got ${actual.slice(0, 12)}…)`);
  }
  return bytes;
}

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

let codecPromise: Promise<CodecModule> | null = null;
let toolsPromise: Promise<ToolsModule> | null = null;

/** Clears cached WASM module promises (for tests). */
export function clearRuntimeCache(): void {
  codecPromise = null;
  toolsPromise = null;
}

/** Lazily fetches, SHA-256 verifies, compiles and caches `cycle-log.wasm`. */
export function loadCodec(fetchFn?: typeof fetch): Promise<CodecModule> {
  const run = async (): Promise<CodecModule> => {
    const cb = await fetchVerifiedWasm(
      CODEC_WASM_URL,
      CODEC_SHA256_HEX,
      "codecs/cycle-log/cycle-log.wasm",
      "cycle-log.wasm",
      fetchFn,
    );
    const codec = await compile(cb);
    return { codec, codecBytes: cb.length, codecImports: WebAssembly.Module.imports(codec).length };
  };
  if (fetchFn) return run();
  if (!codecPromise) {
    codecPromise = run().catch((e) => {
      codecPromise = null;
      throw e;
    });
  }
  return codecPromise;
}

/** Lazily fetches, SHA-256 verifies, compiles and caches `cycle-log-tools.wasm` (for lab/ & explain/). */
export function loadTools(fetchFn?: typeof fetch): Promise<ToolsModule> {
  const run = async (): Promise<ToolsModule> => {
    const tb = await fetchVerifiedWasm(
      TOOLS_WASM_URL,
      TOOLS_SHA256_HEX,
      "codecs/cycle-log/cycle-log-tools.wasm",
      "cycle-log-tools.wasm",
      fetchFn,
    );
    const tools = await compile(tb);
    return { tools, toolsBytes: tb.length };
  };
  if (fetchFn) return run();
  if (!toolsPromise) {
    toolsPromise = run().catch((e) => {
      toolsPromise = null;
      throw e;
    });
  }
  return toolsPromise;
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

export const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
export const num = new Intl.NumberFormat("en-US");

/** Raw DEFLATE (no zlib or gzip header) with the browser's CompressionStream, default level. */
export async function deflateRaw(bytes: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream("deflate-raw"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

export { REPO } from "../nav.ts";
