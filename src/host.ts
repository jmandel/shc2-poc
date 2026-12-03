// Loads a codec and runs it on untrusted bytes, following CODEC-ABI.md (v0.1). A codec is a
// WebAssembly module with no imports: it can compute and nothing else. It cannot read the clock,
// the network, storage, or the host.

// Safety rails, set far above anything a real card needs (the largest sample is a 1 MB Bundle from a
// 225 KB module using 8 MiB). They exist to stop a broken or hostile module, not to shape the format.
export const LIMITS = { moduleBytes: 8 * 1024 * 1024, inputBytes: 4096, outputBytes: 256 * 1024 * 1024, memoryBytes: 1024 * 1024 * 1024 };
export const STATUS = ["OK", "MALFORMED", "UNSUPPORTED", "LIMIT"] as const;
export type Status = (typeof STATUS)[number];

export class CodecError extends Error {
  constructor(public status: Exclude<Status, "OK"> | "HOST", message: string) { super(message); }
}

export interface CodecRun { bundle: any; outputBytes: number; memoryBytes: number; milliseconds: number }

export const sha256 = async (bytes: Uint8Array) => new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
export const hex = (bytes: Uint8Array) => [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");

/** True when the module has a start section (id 8), which would run code before the host calls anything. */
function hasStartSection(wasm: Uint8Array): boolean {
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

export async function runCodec(wasm: Uint8Array, input: Uint8Array): Promise<CodecRun> {
  const refuse = (message: string): never => { throw new CodecError("HOST", message); };
  if (wasm.length > LIMITS.moduleBytes) refuse("codec module is too large");
  if (input.length > LIMITS.inputBytes) refuse("input is larger than any QR code holds");
  const module = await WebAssembly.compile(wasm);
  const imports = WebAssembly.Module.imports(module);
  if (imports.length) refuse(`codec declares imports (${imports.map((i) => `${i.module}.${i.name}`).join(", ")})`);
  if (hasStartSection(wasm)) refuse("codec has a start function");
  // A fresh instance for every card: nothing carries over from one to the next.
  const { exports } = await WebAssembly.instantiate(module, {});
  const memory = exports.memory as WebAssembly.Memory;
  const alloc = exports.shc_alloc as (len: number) => number;
  const decode = exports.shc_decode as (ptr: number, len: number) => number;
  if (!(memory instanceof WebAssembly.Memory) || typeof alloc !== "function" || typeof decode !== "function") refuse("codec does not export memory, shc_alloc and shc_decode");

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
  const status = view.getInt32(record, true), outPtr = view.getUint32(record + 4, true), outLen = view.getUint32(record + 8, true);
  if (outLen > LIMITS.outputBytes || outPtr + outLen > memoryBytes) refuse("codec returned a bad output range");
  const text = new TextDecoder("utf-8", { fatal: true }).decode(new Uint8Array(memory.buffer, outPtr, outLen));
  if (status !== 0) throw new CodecError(STATUS[status] && status > 0 ? (STATUS[status] as Exclude<Status, "OK">) : "HOST", text);
  const bundle = JSON.parse(text);
  if (bundle?.resourceType !== "Bundle" || !Array.isArray(bundle.entry)) refuse("codec output is not a FHIR Bundle");
  return { bundle, outputBytes: outLen, memoryBytes, milliseconds };
}
// Not enforced here: the time budget. WebAssembly called from JavaScript runs to completion, so a
// production host runs the codec in a Worker it can terminate, or in a runtime with fuel metering.
