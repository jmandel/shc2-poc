// Minimal host for codec ABI v0.1: fresh instance per call, empty import object.

export interface DecodeResult {
  status: number;
  bytes: Uint8Array; // copy of the output (Bundle JSON, or a message)
  memoryBytes: number; // linear memory size after the call
}

export function loadModule(bytes: BufferSource): WebAssembly.Module {
  const mod = new WebAssembly.Module(bytes);
  const imports = WebAssembly.Module.imports(mod);
  if (imports.length) throw new Error(`codec declares imports: ${JSON.stringify(imports)}`);
  const exp = Object.fromEntries(WebAssembly.Module.exports(mod).map((e) => [e.name, e.kind]));
  for (const [n, k] of Object.entries({ memory: "memory", shc_alloc: "function", shc_decode: "function" }))
    if (exp[n] !== k) throw new Error(`missing export ${n}`);
  return mod;
}

export function decodeBytes(mod: WebAssembly.Module, input: Uint8Array): DecodeResult {
  const inst = new WebAssembly.Instance(mod, {});
  const { memory, shc_alloc, shc_decode } = inst.exports as any;
  const ptr = shc_alloc(input.length) >>> 0;
  if (ptr === 0) throw new Error("shc_alloc failed");
  new Uint8Array(memory.buffer, ptr, input.length).set(input);
  const rec = shc_decode(ptr, input.length) >>> 0;
  const dv = new DataView(memory.buffer);
  if (rec + 12 > memory.buffer.byteLength) throw new Error("result record out of bounds");
  const status = dv.getInt32(rec, true);
  const outPtr = dv.getUint32(rec + 4, true);
  const outLen = dv.getUint32(rec + 8, true);
  if (outPtr + outLen > memory.buffer.byteLength) throw new Error("output out of bounds");
  return { status, bytes: new Uint8Array(memory.buffer, outPtr, outLen).slice(), memoryBytes: memory.buffer.byteLength };
}

export function decodeWith(mod: WebAssembly.Module, input: Uint8Array) {
  const r = decodeBytes(mod, input);
  return { ...r, text: new TextDecoder("utf-8", { fatal: true }).decode(r.bytes) };
}
