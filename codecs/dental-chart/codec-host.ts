/**
 * codec-host.ts — runs dental-chart.wasm following CODEC-ABI.md v0.1 and
 * packs/parses content-addressed SHA-256 extension cards (`0x00 || sha256(wasm)`).
 */
import { pack, parse } from "../../src/card.ts";
import { hex, readCodecInfo, runCodec, sha256, type CodecInfo, type CodecRun } from "../../src/host.ts";
export { readCodecInfo, type CodecInfo };
import type { DentalChartInput } from "./model.d.ts";

export const ST = { OK: 0, MALFORMED: 1, UNSUPPORTED: 2, LIMIT: 3 } as const;
export const MODULE_URL = new URL("./dental-chart.wasm", import.meta.url);
export const MAX_OUTPUT = 256 * 1024 * 1024;

export interface RawResult {
  status: number;
  bytes: Uint8Array;
  text: string;
  memoryBytes: number;
  ms: number;
}

export async function loadWasmBytes(url: URL = MODULE_URL): Promise<Uint8Array> {
  return new Uint8Array(await Bun.file(url).arrayBuffer());
}

export async function loadModule(url: URL = MODULE_URL): Promise<{
  bytes: Uint8Array;
  module: WebAssembly.Module;
  hash: Uint8Array;
  hashHex: string;
}> {
  const bytes = await loadWasmBytes(url);
  const module = new WebAssembly.Module(bytes);
  if (WebAssembly.Module.imports(module).length) {
    throw new Error("codec declares imports");
  }
  const hash = await sha256(bytes);
  return { bytes, module, hash, hashHex: hex(hash) };
}

/** Calls `shc_encode` or `shc_decode` on a fresh WASM instance with `input` passed via `shc_alloc`. */
export function call(mod: WebAssembly.Module, fn: "shc_encode" | "shc_decode", input: Uint8Array): RawResult {
  const inst = new WebAssembly.Instance(mod, {});
  const ex = inst.exports as {
    memory: WebAssembly.Memory;
    shc_alloc: (len: number) => number;
    shc_encode: (ptr: number, len: number) => number;
    shc_decode: (ptr: number, len: number) => number;
  };
  const t0 = performance.now();
  const ptr = ex.shc_alloc(input.length) >>> 0;
  if (ptr === 0) throw new Error("shc_alloc failed");
  new Uint8Array(ex.memory.buffer, ptr, input.length).set(input);
  const rec = ex[fn](ptr, input.length) >>> 0;
  const ms = performance.now() - t0;
  const mem = ex.memory.buffer;
  if (rec === 0 || rec + 12 > mem.byteLength) throw new Error("bad result record");
  const dv = new DataView(mem);
  const status = dv.getInt32(rec, true);
  const outPtr = dv.getUint32(rec + 4, true);
  const outLen = dv.getUint32(rec + 8, true);
  if (outPtr + outLen > mem.byteLength) throw new Error("output out of bounds");
  if (outLen > MAX_OUTPUT) throw new Error("output over host 256 MiB rail");
  const bytes = new Uint8Array(mem, outPtr, outLen).slice();
  const binary = status === ST.OK && fn === "shc_encode";
  const text = binary ? "" : new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  return { status, bytes, text, memoryBytes: mem.byteLength, ms };
}

const enc = new TextEncoder();

export function encodeModel(mod: WebAssembly.Module, chart: DentalChartInput | string): RawResult {
  const json = typeof chart === "string" ? chart : JSON.stringify(chart);
  return call(mod, "shc_encode", enc.encode(json));
}

export function decodeInput(mod: WebAssembly.Module, codecInput: Uint8Array): RawResult {
  return call(mod, "shc_decode", codecInput);
}

/** Encodes a DentalChart (or link-only { shlink }) and frames it as a SHA-256 extension card (`0x00 || sha256(wasm) || payload || check2`). */
export async function packDentalCard(
  wasmBytes: Uint8Array,
  mod: WebAssembly.Module,
  chart: DentalChartInput,
): Promise<{ codecInput: Uint8Array; card: Uint8Array; hash: Uint8Array }> {
  const res = encodeModel(mod, chart);
  if (res.status !== ST.OK) {
    throw new Error(`shc_encode failed (status ${res.status}): ${res.text}`);
  }
  const hash = await sha256(wasmBytes);
  const card = pack({ codec: { sha256: hash }, input: res.bytes });
  return { codecInput: res.bytes, card, hash };
}

/** Parses a SHA-256 extension card, verifies hash matches `wasmBytes`, and decodes via `src/host.ts:runCodec`. */
export async function runDentalCard(wasmBytes: Uint8Array, cardBytes: Uint8Array): Promise<CodecRun> {
  const parsed = parse(cardBytes);
  if (!("sha256" in parsed.codec)) {
    throw new Error("expected a content-addressed SHA-256 extension card");
  }
  const want = await sha256(wasmBytes);
  if (hex(parsed.codec.sha256) !== hex(want)) {
    throw new Error("card SHA-256 does not match dental-chart.wasm");
  }
  return runCodec(wasmBytes, parsed.input);
}
