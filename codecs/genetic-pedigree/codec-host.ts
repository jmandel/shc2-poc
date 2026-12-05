/**
 * codec-host.ts — Loads and executes genetic-pedigree.wasm via CODEC-ABI v0.2,
 * including shc_info() introspection, optional embedded SMART Health Links,
 * and SHA-256 hash-addressed card framing (`0x00 || sha256(wasm)`).
 */
import { pack, parse } from "../../src/card.ts";
import { hex, readCodecInfo, runCodec, sha256, type CodecInfo, type CodecRun } from "../../src/host.ts";
import { fromQrText, toQr, toQrText } from "../../src/transport.ts";
import type { GeneticPedigree } from "./model.d.ts";

export { readCodecInfo, type CodecInfo };

export const ST = { OK: 0, MALFORMED: 1, UNSUPPORTED: 2, LIMIT: 3 } as const;
export const MODULE_URL = new URL("./genetic-pedigree.wasm", import.meta.url);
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

export async function loadModule(url: URL = MODULE_URL): Promise<{
  bytes: Uint8Array;
  mod: WebAssembly.Module;
  hash: Uint8Array;
  hashHex: string;
}> {
  const bytes = await loadWasmBytes(url);
  const mod = new WebAssembly.Module(bytes);
  if (WebAssembly.Module.imports(mod).length) throw new Error("codec declares imports");
  const hash = await sha256(bytes);
  return { bytes, mod, hash, hashHex: hex(hash) };
}

/** Calls `shc_encode` or `shc_decode` on a fresh instance with `input` in its linear memory. */
export function callWasm(
  mod: WebAssembly.Module,
  fn: "shc_encode" | "shc_decode",
  input: Uint8Array,
): RawCallResult {
  const inst = new WebAssembly.Instance(mod, {});
  const ex = inst.exports as Record<string, unknown>;
  const alloc = ex.shc_alloc as (len: number) => number;
  const invoke = ex[fn] as (ptr: number, len: number) => number;
  const memory = ex.memory as WebAssembly.Memory;

  const t0 = performance.now();
  const ptr = alloc(input.length) >>> 0;
  if (ptr === 0) throw new Error("shc_alloc failed");
  new Uint8Array(memory.buffer, ptr, input.length).set(input);
  const rec = invoke(ptr, input.length) >>> 0;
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
  const isBinary = status === 0 && fn === "shc_encode";
  const text = isBinary ? "" : new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  return { status, bytes, text, memoryBytes: mem.byteLength, ms };
}

const enc = new TextEncoder();

export function encodeModelWasm(
  mod: WebAssembly.Module,
  pedigree: GeneticPedigree | string,
): RawCallResult {
  const json = typeof pedigree === "string" ? pedigree : JSON.stringify(pedigree);
  return callWasm(mod, "shc_encode", enc.encode(json));
}

export function decodeWireWasm(mod: WebAssembly.Module, wire: Uint8Array): RawCallResult {
  return callWasm(mod, "shc_decode", wire);
}

/** Packs a `GeneticPedigree` into a hash-addressed card (`0x00 || sha256(wasm) || input || 2-byte check`). */
export async function packSha256Card(
  pedigree: GeneticPedigree,
  wasmBytes?: Uint8Array,
): Promise<{
  wire: Uint8Array;
  card: Uint8Array;
  qrText: string;
  qrVersionL: number;
  qrVersionM: number;
  sha256Hex: string;
}> {
  const bytes = wasmBytes ?? (await loadWasmBytes());
  const mod = new WebAssembly.Module(bytes);
  const hash = await sha256(bytes);
  const encoded = encodeModelWasm(mod, pedigree);
  if (encoded.status !== ST.OK) {
    throw new Error(`shc_encode failed (${encoded.status}): ${encoded.text}`);
  }
  const wire = encoded.bytes;
  const card = pack({ codec: { sha256: hash }, input: wire });
  const qrText = toQrText(card);
  const qrL = toQr(card, { ecLevel: "L", maxVersion: 40 });
  const qrM = toQr(card, { ecLevel: "M", maxVersion: 40 });
  return {
    wire,
    card,
    qrText,
    qrVersionL: qrL.version,
    qrVersionM: qrM.version,
    sha256Hex: hex(hash),
  };
}

/** Decodes a hash-addressed card (or `shc2:/` QR text) through the official host `runCodec`. */
export async function decodeSha256Card(
  cardOrQrText: Uint8Array | string,
  wasmBytes?: Uint8Array,
): Promise<CodecRun> {
  const bytes = wasmBytes ?? (await loadWasmBytes());
  const expectedHex = hex(await sha256(bytes));
  const cardBytes = typeof cardOrQrText === "string" ? fromQrText(cardOrQrText) : cardOrQrText;
  const parsed = parse(cardBytes);
  if (!("sha256" in parsed.codec)) {
    throw new Error("expected a hash-addressed card (codec ref 0x00 || sha256)");
  }
  const actualHex = hex(parsed.codec.sha256);
  if (actualHex !== expectedHex) {
    throw new Error(`codec SHA-256 mismatch: card=${actualHex}, wasm=${expectedHex}`);
  }
  return runCodec(bytes, parsed.input);
}
