/**
 * codec-host.ts — Runs growth-chart.wasm via CODEC-ABI v0.2:
 * fresh instance per call, zero imports, input via shc_alloc, 12-byte result record,
 * plus shc_info() introspection.
 */

import { readCodecInfo, type CodecInfo } from "../../src/host.ts";
export { readCodecInfo, type CodecInfo };

export const ST = { OK: 0, MALFORMED: 1, UNSUPPORTED: 2, LIMIT: 3 } as const;
export const MODULE = new URL("./growth-chart.wasm", import.meta.url);
export const MAX_OUTPUT = 256 * 1024 * 1024;

export interface CallResult {
  status: number;
  bytes: Uint8Array;
  text: string;
  memoryBytes: number;
  ms: number;
}

export async function loadWasmBytes(url: URL = MODULE): Promise<Uint8Array> {
  return new Uint8Array(await Bun.file(url).arrayBuffer());
}

export async function loadModule(url: URL = MODULE): Promise<WebAssembly.Module> {
  const bytes = await loadWasmBytes(url);
  const mod = new WebAssembly.Module(bytes);
  if (WebAssembly.Module.imports(mod).length) {
    throw new Error("growth-chart.wasm declares imports");
  }
  return mod;
}

export function callWasm(
  mod: WebAssembly.Module,
  fn: "shc_encode" | "shc_decode",
  input: Uint8Array,
): CallResult {
  const inst = new WebAssembly.Instance(mod, {});
  const ex = inst.exports as Record<string, unknown>;
  const shcAlloc = ex.shc_alloc as (len: number) => number;
  const targetFn = ex[fn] as (ptr: number, len: number) => number;
  const memory = ex.memory as WebAssembly.Memory;
  const t0 = performance.now();
  const ptr = shcAlloc(input.length) >>> 0;
  if (ptr === 0) throw new Error("shc_alloc failed");
  new Uint8Array(memory.buffer, ptr, input.length).set(input);
  const rec = targetFn(ptr, input.length) >>> 0;
  const ms = performance.now() - t0;
  const mem: ArrayBuffer = memory.buffer;
  if (rec === 0 || rec + 12 > mem.byteLength) throw new Error("bad result record");
  const dv = new DataView(mem);
  const status = dv.getInt32(rec, true);
  const outPtr = dv.getUint32(rec + 4, true);
  const outLen = dv.getUint32(rec + 8, true);
  if (outPtr + outLen > mem.byteLength) throw new Error("output out of bounds");
  if (outLen > MAX_OUTPUT) throw new Error("output exceeds 256 MiB host rail");
  const bytes = new Uint8Array(mem, outPtr, outLen).slice();
  const binary = status === 0 && fn === "shc_encode";
  const text = binary ? "" : new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  return { status, bytes, text, memoryBytes: mem.byteLength, ms };
}

const enc = new TextEncoder();
export const encodeModel = (mod: WebAssembly.Module, modelJson: string): CallResult =>
  callWasm(mod, "shc_encode", enc.encode(modelJson));
export const decodeInput = (mod: WebAssembly.Module, input: Uint8Array): CallResult =>
  callWasm(mod, "shc_decode", input);
