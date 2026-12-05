/**
 * codec-host.ts — runs cycle-log.wasm / cycle-log-tools.wasm the way CODEC-ABI.md
 * describes: a fresh instance per call, no imports, input through shc_alloc, a
 * 12-byte result record. Used by the tests and sizes.ts.
 */
export const ST = { OK: 0, MALFORMED: 1, UNSUPPORTED: 2, LIMIT: 3 } as const;
export const MODULE = new URL("./cycle-log.wasm", import.meta.url);
export const TOOLS = new URL("./cycle-log-tools.wasm", import.meta.url);
/** This project's host safety rails (CODEC-ABI.md): memory and output. */
export const MAX_MEMORY = 64 * 1024 * 1024;
export const MAX_OUTPUT = 256 * 1024 * 1024;

export interface Result { status: number; bytes: Uint8Array; text: string; memoryBytes: number; ms: number }

export async function load(url: URL = MODULE): Promise<WebAssembly.Module> {
  const bytes = new Uint8Array(await Bun.file(url).arrayBuffer());
  const mod = new WebAssembly.Module(bytes);
  if (WebAssembly.Module.imports(mod).length) throw new Error("codec declares imports");
  return mod;
}

/** Calls `fn(ptr, len, ...extra)` on a fresh instance with `input` in its memory. */
export function call(mod: WebAssembly.Module, fn: string, input: Uint8Array, extra: number[] = []): Result {
  const inst = new WebAssembly.Instance(mod, {});
  const ex = inst.exports as any;
  const t0 = performance.now();
  const ptr = ex.shc_alloc(input.length) >>> 0;
  if (ptr === 0) throw new Error("shc_alloc failed");
  new Uint8Array(ex.memory.buffer, ptr, input.length).set(input);
  const rec = ex[fn](ptr, input.length, ...extra) >>> 0;
  const ms = performance.now() - t0;
  const mem: ArrayBuffer = ex.memory.buffer;
  if (rec === 0 || rec + 12 > mem.byteLength) throw new Error("bad result record");
  const dv = new DataView(mem);
  const status = dv.getInt32(rec, true), outPtr = dv.getUint32(rec + 4, true), outLen = dv.getUint32(rec + 8, true);
  if (outPtr + outLen > mem.byteLength) throw new Error("output out of bounds");
  if (outLen > MAX_OUTPUT) throw new Error("output over the host's 256 MiB rail");
  const bytes = new Uint8Array(mem, outPtr, outLen).slice();
  const binary = status === 0 && ["shc_encode", "cy_encode_p", "cy_encode_mode"].includes(fn);
  const text = binary ? "" : new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  return { status, bytes, text, memoryBytes: mem.byteLength, ms };
}

const enc = new TextEncoder();
export const encodeModel = (mod: WebAssembly.Module, modelJson: string) => call(mod, "shc_encode", enc.encode(modelJson));
export const decodeCard = (mod: WebAssembly.Module, card: Uint8Array) => call(mod, "shc_decode", card);
export const traceCard = (tools: WebAssembly.Module, card: Uint8Array) => call(tools, "cy_trace", card);
/** Calls `shc_info()` on a fresh instance and returns the parsed CODEC-ABI v0.2 metadata object. */
export function readInfo(mod: WebAssembly.Module): Record<string, unknown> {
  const inst = new WebAssembly.Instance(mod, {});
  const ex = inst.exports as any;
  const rec = ex.shc_info() >>> 0;
  const mem: ArrayBuffer = ex.memory.buffer;
  if (rec === 0 || rec + 12 > mem.byteLength) throw new Error("bad shc_info result record");
  const dv = new DataView(mem);
  const status = dv.getInt32(rec, true), outPtr = dv.getUint32(rec + 4, true), outLen = dv.getUint32(rec + 8, true);
  if (status !== 0) throw new Error(`shc_info returned status ${status}`);
  if (outLen > 4096 || outPtr + outLen > mem.byteLength) throw new Error("shc_info output out of bounds");
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(new Uint8Array(mem, outPtr, outLen)));
}
/** Sensitivity runs: model constants in Params order, -1 = default. */
export const PARAM_NAMES = ["alpha", "limit", "pmin", "gap", "pred", "ema", "decay", "phases", "scan"] as const;
export type ParamSet = Partial<Record<(typeof PARAM_NAMES)[number], number>>;
const pv = (p: ParamSet) => PARAM_NAMES.map((k) => p[k] ?? -1);
export const encodeWith = (tools: WebAssembly.Module, modelJson: string, p: ParamSet) => call(tools, "cy_encode_p", enc.encode(modelJson), pv(p));
export const decodeWith = (tools: WebAssembly.Module, card: Uint8Array, p: ParamSet) => call(tools, "cy_decode_p", card, pv(p));
