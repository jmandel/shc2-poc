// Browser-side helpers shared by the lab and the explainer: embedded data, feature checks and HTML
// escaping. The site header and footer are in the static page (site/nav.ts fills them at build time).

import type { CycleLog } from "../../codecs/cycle-log/model.ts";
import { compile } from "./codec.ts";
import { CODEC_SHA256_HEX, MODULES, PERSONAS } from "./generated/data.ts";

export { CODEC_SHA256_HEX };
export const CODEC_SHA256: Uint8Array = Uint8Array.from(CODEC_SHA256_HEX.match(/../g)!, (h) => parseInt(h, 16));
export const CYCLE_LOG_REF = { sha256: CODEC_SHA256 };
export const PERSONA_LIST = PERSONAS.map(({ name, title, outOfVocabulary }) => ({ name, title, outOfVocabulary }));

const fromB64 = (b64: string) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
async function gunzip(b64: string): Promise<Uint8Array> {
  const stream = new Blob([fromB64(b64)]).stream().pipeThrough(new DecompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

const modelCache = new Map<string, CycleLog>();
export async function personaModel(name: string): Promise<CycleLog> {
  const hit = modelCache.get(name);
  if (hit) return structuredClone(hit);
  const p = PERSONAS.find((x) => x.name === name);
  if (!p) throw new Error(`unknown persona ${name}`);
  const m = JSON.parse(new TextDecoder().decode(await gunzip(p.gz))) as CycleLog;
  modelCache.set(name, m);
  return structuredClone(m);
}

export interface Modules { codec: WebAssembly.Module; tools: WebAssembly.Module; codecBytes: number; toolsBytes: number; codecImports: number }
let modules: Promise<Modules> | null = null;
export function loadModules(): Promise<Modules> {
  modules ??= (async () => {
    const [cb, tb] = await Promise.all([gunzip(MODULES.codec), gunzip(MODULES.tools)]);
    const [codec, tools] = await Promise.all([compile(cb), compile(tb)]);
    return { codec, tools, codecBytes: cb.length, toolsBytes: tb.length, codecImports: WebAssembly.Module.imports(codec).length };
  })();
  return modules;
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
