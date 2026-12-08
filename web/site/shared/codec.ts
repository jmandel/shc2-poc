// Thin browser/Bun wrapper around `src/host.ts` (`callCodecExport`) for cycle-log.wasm and
// cycle-log-tools.wasm (`cy_trace`). Keeps the exported API used by lab/, explain/, and import/.

import { callCodecExport, LIMITS, STATUS } from "../../../src/host.ts";

export { STATUS };

export interface CallResult { status: number; statusName: string; bytes: Uint8Array; text: string; ms: number }

export async function compile(wasm: Uint8Array): Promise<WebAssembly.Module> {
  const mod = await WebAssembly.compile(wasm);
  if (WebAssembly.Module.imports(mod).length) throw new Error("codec declares imports");
  return mod;
}

export async function call(mod: WebAssembly.Module, fn: string, input: Uint8Array): Promise<CallResult> {
  const r = await callCodecExport(mod, fn, input, { maxInputBytes: LIMITS.linkedInputBytes });
  return {
    status: r.status,
    statusName: STATUS[r.status] ?? `status ${r.status}`,
    bytes: r.bytes,
    text: r.text,
    ms: r.milliseconds,
  };
}

const utf8 = new TextEncoder();
export const encodeModelJson = (mod: WebAssembly.Module, json: string) => call(mod, "shc_encode", utf8.encode(json));
export const decodeInput = (mod: WebAssembly.Module, input: Uint8Array) => call(mod, "shc_decode", input);
export const traceInput = (tools: WebAssembly.Module, input: Uint8Array) => call(tools, "cy_trace", input);
