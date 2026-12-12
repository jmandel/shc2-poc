// Compiling a codec WebAssembly module for the pages (runtime.ts), refusing any that declares imports.

export interface CallResult { status: number; statusName: string; bytes: Uint8Array; text: string; ms: number }

export async function compile(wasm: Uint8Array): Promise<WebAssembly.Module> {
  const mod = await WebAssembly.compile(wasm);
  if (WebAssembly.Module.imports(mod).length) throw new Error("codec declares imports");
  return mod;
}
