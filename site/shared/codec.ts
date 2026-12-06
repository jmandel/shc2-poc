// Thin browser/Bun wrapper around `src/host.ts` (`callCodecExport`) for cycle-log.wasm and
// cycle-log-tools.wasm (`cy_trace`). Keeps the exported API used by lab/, explain/, and import/.

import { callCodecExport, LIMITS, STATUS } from "../../src/host.ts";

export { STATUS };

export interface CallResult { status: number; statusName: string; bytes: Uint8Array; text: string; ms: number }

export async function compile(wasm: Uint8Array): Promise<WebAssembly.Module> {
  const mod = await WebAssembly.compile(wasm);
  if (WebAssembly.Module.imports(mod).length) throw new Error("codec declares imports");
  return mod;
}

export async function call(mod: WebAssembly.Module, fn: string, input: Uint8Array): Promise<CallResult> {
  if (fn === "shc_encode" || fn === "shc_decode") {
    const r = await callCodecExport(mod, fn, input, { maxInputBytes: LIMITS.linkedInputBytes });
    return {
      status: r.status,
      statusName: STATUS[r.status] ?? `status ${r.status}`,
      bytes: r.bytes,
      text: r.text,
      ms: r.milliseconds,
    };
  }
  // Tool-only exports such as `cy_trace` on cycle-log-tools.wasm.
  const inst = await WebAssembly.instantiate(mod, {});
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
  const status = dv.getInt32(rec, true), outPtr = dv.getUint32(rec + 4, true), outLen = dv.getUint32(rec + 8, true);
  if (outPtr + outLen > mem.byteLength || outLen > LIMITS.outputBytes) throw new Error("output out of bounds");
  const bytes = new Uint8Array(mem, outPtr, outLen).slice();
  const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  return { status, statusName: STATUS[status] ?? `status ${status}`, bytes, text, ms };
}

const utf8 = new TextEncoder();
export const encodeModelJson = (mod: WebAssembly.Module, json: string) => call(mod, "shc_encode", utf8.encode(json));
export const decodeInput = (mod: WebAssembly.Module, input: Uint8Array) => call(mod, "shc_decode", input);
export const traceInput = (tools: WebAssembly.Module, input: Uint8Array) => call(tools, "cy_trace", input);
