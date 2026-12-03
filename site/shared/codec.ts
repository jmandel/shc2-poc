// Runs cycle-year.wasm and cycle-year-tools.wasm in the page the way CODEC-ABI.md describes: no
// imports, a fresh instance for every call, input through shc_alloc, a 12-byte result record.
// Asynchronous instantiation, because browsers refuse synchronous compilation of large modules on
// the main thread. Works unchanged in Bun, which the tests use.

export const STATUS = ["OK", "MALFORMED", "UNSUPPORTED", "LIMIT"] as const;

export interface CallResult { status: number; statusName: string; bytes: Uint8Array; text: string; ms: number }

export async function compile(wasm: Uint8Array): Promise<WebAssembly.Module> {
  const mod = await WebAssembly.compile(wasm);
  if (WebAssembly.Module.imports(mod).length) throw new Error("codec declares imports");
  return mod;
}

const BINARY_OUTPUT = new Set(["shc_encode"]);

export async function call(mod: WebAssembly.Module, fn: string, input: Uint8Array): Promise<CallResult> {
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
  if (outPtr + outLen > mem.byteLength || outLen > 4 * 1024 * 1024) throw new Error("output out of bounds");
  const bytes = new Uint8Array(mem, outPtr, outLen).slice();
  const text = status === 0 && BINARY_OUTPUT.has(fn) ? "" : new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  return { status, statusName: STATUS[status] ?? `status ${status}`, bytes, text, ms };
}

const utf8 = new TextEncoder();
export const encodeModelJson = (mod: WebAssembly.Module, json: string) => call(mod, "shc_encode", utf8.encode(json));
export const decodeInput = (mod: WebAssembly.Module, input: Uint8Array) => call(mod, "shc_decode", input);
export const traceInput = (tools: WebAssembly.Module, input: Uint8Array) => call(tools, "cy_trace", input);
