/**
 * codec-host.ts — loads and runs cied-implant.wasm using the CODEC-ABI v0.2 interface
 * (fresh instance per call, 0 imports, shc_alloc -> shc_encode / shc_decode, shc_info).
 */

import { pack, parse } from "../../src/card.ts";
import { hex, readCodecInfo, runCodec, sha256, type CodecInfo } from "../../src/host.ts";
export { readCodecInfo, type CodecInfo };
import { bytesToDigits, digitsToBytes, toQr } from "../../src/transport.ts";
import type { CiedImplant, CodeableConcept, Coding } from "./model.d.ts";
export type { CiedImplant, CodeableConcept, Coding };

export const ST = { OK: 0, MALFORMED: 1, UNSUPPORTED: 2, LIMIT: 3 } as const;
export const MODULE_URL = new URL("./cied-implant.wasm", import.meta.url);
export const MAX_OUTPUT = 256 * 1024 * 1024;

export interface RawCallResult {
  status: number;
  bytes: Uint8Array;
  text: string;
  memoryBytes: number;
  ms: number;
}

export async function loadWasmBytes(url: URL = MODULE_URL): Promise<Uint8Array> {
  return new Uint8Array(await Bun.file(url).arrayBuffer());
}

export async function loadCodec(url: URL = MODULE_URL): Promise<{
  wasm: Uint8Array;
  module: WebAssembly.Module;
  hash: Uint8Array;
  hashHex: string;
}> {
  const wasm = await loadWasmBytes(url);
  const module = new WebAssembly.Module(wasm);
  if (WebAssembly.Module.imports(module).length) {
    throw new Error("cied-implant codec declares imports");
  }
  const hash = await sha256(wasm);
  return { wasm, module, hash, hashHex: hex(hash) };
}

/** Calls `shc_encode` or `shc_decode` on a fresh instance with `input` copied via `shc_alloc`. */
export function callWasm(
  mod: WebAssembly.Module,
  fn: "shc_encode" | "shc_decode",
  input: Uint8Array,
): RawCallResult {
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
  if (input.length > 0) {
    new Uint8Array(ex.memory.buffer, ptr, input.length).set(input);
  }
  const rec = ex[fn](ptr, input.length) >>> 0;
  const ms = performance.now() - t0;
  const mem: ArrayBuffer = ex.memory.buffer;
  if (rec === 0 || rec + 12 > mem.byteLength) throw new Error("bad result record");
  const dv = new DataView(mem);
  const status = dv.getInt32(rec, true);
  const outPtr = dv.getUint32(rec + 4, true);
  const outLen = dv.getUint32(rec + 8, true);
  if (outPtr + outLen > mem.byteLength) throw new Error("output out of bounds");
  if (outLen > MAX_OUTPUT) throw new Error("output exceeds 256 MiB rail");
  const bytes = new Uint8Array(mem, outPtr, outLen).slice();
  const text = status === 0 && fn === "shc_encode" ? "" : new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  return { status, bytes, text, memoryBytes: mem.byteLength, ms };
}

const textEnc = new TextEncoder();

export function encodeModelJson(mod: WebAssembly.Module, modelJson: string): RawCallResult {
  return callWasm(mod, "shc_encode", textEnc.encode(modelJson));
}

export function encodeModel(mod: WebAssembly.Module, model: CiedImplant): RawCallResult {
  return encodeModelJson(mod, JSON.stringify(model));
}

export function decodeWire(mod: WebAssembly.Module, wire: Uint8Array): RawCallResult {
  return callWasm(mod, "shc_decode", wire);
}

/** Full hash-addressed card pipeline: encode -> pack(sha256) -> QR digits -> parse -> runCodec. */
export async function roundTripCard(wasm: Uint8Array, mod: WebAssembly.Module, model: CiedImplant) {
  const hash = await sha256(wasm);
  const encRes = encodeModel(mod, model);
  if (encRes.status !== ST.OK) {
    throw new Error(`shc_encode failed (status ${encRes.status}): ${encRes.text}`);
  }
  const cardBytes = pack({ codec: { sha256: hash }, input: encRes.bytes });
  const digits = bytesToDigits(cardBytes);
  const recoveredCard = digitsToBytes(digits);
  const parsed = parse(recoveredCard);
  if (!("sha256" in parsed.codec) || hex(parsed.codec.sha256) !== hex(hash)) {
    throw new Error("parsed card SHA-256 mismatch");
  }
  const decoded = await runCodec(wasm, parsed.input);
  const qr = toQr(cardBytes, { ecLevel: "L", maxVersion: 40 });
  return {
    wireBytes: encRes.bytes,
    cardBytes,
    digits,
    qr,
    decoded,
    encodeMs: encRes.ms,
  };
}
