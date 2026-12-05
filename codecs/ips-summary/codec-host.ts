/**
 * codec-host.ts — loads and executes ips-summary.wasm following CODEC-ABI.md v0.1:
 * fresh instance per call, zero imports, input via shc_alloc, 12-byte result record.
 */
import type { IpsSummaryModel } from "./model.d.ts";

export const ST = { OK: 0, MALFORMED: 1, UNSUPPORTED: 2, LIMIT: 3 } as const;
export const MODULE_URL = new URL("./ips-summary.wasm", import.meta.url);
export const MAX_OUTPUT = 256 * 1024 * 1024;

export interface CallResult {
  status: number;
  bytes: Uint8Array;
  text: string;
  memoryBytes: number;
  ms: number;
}

export async function loadWasmBytes(url: URL = MODULE_URL): Promise<Uint8Array> {
  return new Uint8Array(await Bun.file(url).arrayBuffer());
}

export async function loadModule(url: URL = MODULE_URL): Promise<WebAssembly.Module> {
  const bytes = await loadWasmBytes(url);
  const mod = new WebAssembly.Module(bytes);
  if (WebAssembly.Module.imports(mod).length) {
    throw new Error("ips-summary.wasm declares imports");
  }
  return mod;
}

export function call(mod: WebAssembly.Module, fn: "shc_encode" | "shc_decode", input: Uint8Array): CallResult {
  const inst = new WebAssembly.Instance(mod, {});
  const ex = inst.exports as any;
  const t0 = performance.now();
  const ptr = ex.shc_alloc(input.length) >>> 0;
  if (ptr === 0) throw new Error("shc_alloc failed");
  new Uint8Array(ex.memory.buffer, ptr, input.length).set(input);
  const rec = ex[fn](ptr, input.length) >>> 0;
  const ms = performance.now() - t0;
  const mem: ArrayBuffer = ex.memory.buffer;
  if (rec === 0 || rec + 12 > mem.byteLength) throw new Error("bad result record");
  const dv = new DataView(mem);
  const status = dv.getInt32(rec, true);
  const outPtr = dv.getUint32(rec + 4, true);
  const outLen = dv.getUint32(rec + 8, true);
  if (outPtr + outLen > mem.byteLength) throw new Error("output out of bounds");
  if (outLen > MAX_OUTPUT) throw new Error("output exceeds 256 MiB limit");
  const bytes = new Uint8Array(mem, outPtr, outLen).slice();
  const isBinary = status === 0 && fn === "shc_encode";
  const text = isBinary ? "" : new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  return { status, bytes, text, memoryBytes: mem.byteLength, ms };
}

const enc = new TextEncoder();
export const encodeModel = (mod: WebAssembly.Module, model: IpsSummaryModel | string) =>
  call(mod, "shc_encode", enc.encode(typeof model === "string" ? model : JSON.stringify(model)));
export const decodePayload = (mod: WebAssembly.Module, payload: Uint8Array) =>
  call(mod, "shc_decode", payload);

export function getCodecInfo(mod: WebAssembly.Module): Record<string, any> {
  const inst = new WebAssembly.Instance(mod, {});
  const ex = inst.exports as any;
  const rec = ex.shc_info() >>> 0;
  const mem: ArrayBuffer = ex.memory.buffer;
  if (rec === 0 || rec + 12 > mem.byteLength) throw new Error("bad shc_info result record");
  const dv = new DataView(mem);
  const status = dv.getInt32(rec, true);
  if (status !== ST.OK) throw new Error(`shc_info failed with status ${status}`);
  const outPtr = dv.getUint32(rec + 4, true);
  const outLen = dv.getUint32(rec + 8, true);
  if (outPtr + outLen > mem.byteLength) throw new Error("shc_info output out of bounds");
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(new Uint8Array(mem, outPtr, outLen)));
}
