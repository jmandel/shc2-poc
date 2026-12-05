import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { CodecError, LIMITS, parseDecodedOutput, readCodecInfo, runCodec } from "./host.ts";
import { auditWasm } from "./wasm-audit.ts";
import { runCodecIsolated } from "./worker-host.ts";

// Minimal hand-assembled valid WebAssembly 1.0 builder for host/worker tests.
function uleb(n: number): number[] {
  const out: number[] = [];
  do {
    let b = n & 0x7f;
    n >>>= 7;
    if (n) b |= 0x80;
    out.push(b);
  } while (n);
  return out;
}

function sleb(n: number): number[] {
  const out: number[] = [];
  let more = true;
  while (more) {
    let b = n & 0x7f;
    n >>= 7;
    if ((n === 0 && (b & 0x40) === 0) || (n === -1 && (b & 0x40) !== 0)) {
      more = false;
    } else {
      b |= 0x80;
    }
    out.push(b);
  }
  return out;
}

function section(id: number, body: number[]): number[] {
  return [id, ...uleb(body.length), ...body];
}

function str(s: string): number[] {
  const b = [...new TextEncoder().encode(s)];
  return [...uleb(b.length), ...b];
}

/**
 * Builds a minimal zero-import, zero-float WASM codec module that returns a fixed
 * status/JSON payload from `shc_decode`, optionally exports `shc_info`, and optionally
 * loops forever in `shc_decode` (to test Worker timeout termination).
 */
function buildTestCodecWasm(opts: {
  decodeOutput: string;
  decodeStatus?: number;
  infoJson?: string;
  infiniteLoop?: boolean;
  includeFloat?: boolean;
  extraExport?: string;
}): Uint8Array {
  const decBytes = [...new TextEncoder().encode(opts.decodeOutput)];
  const infoBytes = opts.infoJson ? [...new TextEncoder().encode(opts.infoJson)] : [];

  // Memory layout (1 page min, 4 pages max):
  // 0x0100: input buffer
  // 0x0400: decode result record (12 bytes: status, out_ptr, out_len)
  // 0x0420: info result record (12 bytes: 0, info_ptr, info_len)
  // 0x0500: decode output bytes
  // 0x2000: info output bytes
  const decPtr = 0x0500;
  const infoPtr = 0x2000;
  const decStatus = opts.decodeStatus ?? 0;

  const u32le = (n: number) => [n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff];
  const decRec = [...u32le(decStatus), ...u32le(decPtr), ...u32le(decBytes.length)];
  const infoRec = [...u32le(0), ...u32le(infoPtr), ...u32le(infoBytes.length)];

  // Types:
  // 0: (i32) -> i32  (shc_alloc)
  // 1: (i32, i32) -> i32  (shc_decode)
  // 2: () -> i32  (shc_info / extra)
  const types = [
    3,
    0x60, 1, 0x7f, 1, 0x7f,
    0x60, 2, 0x7f, 0x7f, 1, 0x7f,
    0x60, 0, 1, 0x7f,
  ];

  const hasInfo = Boolean(opts.infoJson);
  const funcTypeIndices = [0, 1];
  if (hasInfo) funcTypeIndices.push(2);
  if (opts.extraExport) funcTypeIndices.push(2);
  const funcs = [funcTypeIndices.length, ...funcTypeIndices];

  // Memory: flags=1 (has max), min=1, max=4
  const mem = [1, 1, 1, 4];

  // Exports
  const expEntries: number[][] = [
    [...str("memory"), 0x02, 0],
    [...str("shc_alloc"), 0x00, 0],
    [...str("shc_decode"), 0x00, 1],
  ];
  let nextIdx = 2;
  if (hasInfo) expEntries.push([...str("shc_info"), 0x00, nextIdx++]);
  if (opts.extraExport) expEntries.push([...str(opts.extraExport), 0x00, nextIdx++]);
  const exportsSec = [expEntries.length, ...expEntries.flat()];

  // Function bodies:
  // alloc: return 0x0100
  const allocBody = [0, 0x41, ...sleb(0x0100), 0x0b];
  // decode: either infinite loop, float opcode, or return 0x0400
  let decodeBody: number[];
  if (opts.infiniteLoop) {
    // loop (void) br 0 end; i32.const 0x0400; end
    decodeBody = [0, 0x03, 0x40, 0x0c, 0x00, 0x0b, 0x41, ...sleb(0x0400), 0x0b];
  } else if (opts.includeFloat) {
    // f32.const 0; drop; i32.const 0x0400; end
    decodeBody = [0, 0x43, 0, 0, 0, 0, 0x1a, 0x41, ...sleb(0x0400), 0x0b];
  } else {
    decodeBody = [0, 0x41, ...sleb(0x0400), 0x0b];
  }
  const bodies: number[][] = [allocBody, decodeBody];
  if (hasInfo) bodies.push([0, 0x41, ...sleb(0x0420), 0x0b]);
  if (opts.extraExport) bodies.push([0, 0x41, 0, 0x0b]);

  const codeSec = [bodies.length, ...bodies.flatMap((b) => [...uleb(b.length), ...b])];

  // Data segments: (mem=0, offset=i32.const, bytes)
  const segs: { offset: number; data: number[] }[] = [
    { offset: 0x0400, data: decRec },
    { offset: decPtr, data: decBytes },
  ];
  if (hasInfo) {
    segs.push({ offset: 0x0420, data: infoRec });
    segs.push({ offset: infoPtr, data: infoBytes });
  }
  const dataSec = [
    segs.length,
    ...segs.flatMap((s) => [0, 0x41, ...sleb(s.offset), 0x0b, ...uleb(s.data.length), ...s.data]),
  ];

  return new Uint8Array([
    0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
    ...section(1, types),
    ...section(3, funcs),
    ...section(5, mem),
    ...section(7, exportsSec),
    ...section(10, codeSec),
    ...section(11, dataSec),
  ]);
}

describe("CODEC-ABI v0.2 host & audit hardening", () => {
  test("unified tightened limits match v0.2 spec", () => {
    expect(LIMITS.moduleBytes).toBe(16 * 1024 * 1024);
    expect(LIMITS.inputBytes).toBe(4096);
    expect(LIMITS.outputBytes).toBe(16 * 1024 * 1024);
    expect(LIMITS.memoryBytes).toBe(64 * 1024 * 1024);
    expect(LIMITS.timeoutMs).toBe(2000);
  });

  test("accepts bare FHIR Bundle and returns text directly", async () => {
    const bundle = { resourceType: "Bundle", type: "collection", entry: [{ fullUrl: "resource:0", resource: { resourceType: "Patient" } }] };
    const text = JSON.stringify(bundle);
    const wasm = buildTestCodecWasm({ decodeOutput: text });

    const run = await runCodec(wasm, new Uint8Array([1, 2, 3]));
    expect(run.bundle).toEqual(bundle);
    expect(run.shlink).toBeUndefined();
    expect(run.text).toBe(text);
    expect(run.outputBytes).toBe(text.length);
  });

  test("accepts 1A decoded card envelopes: { bundle }, { shlink }, and { bundle, shlink }", async () => {
    const bundle = { resourceType: "Bundle", type: "collection", entry: [] };
    const shlink = { url: "https://issuer.example.org/shl/abc", key: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", flag: "U" };

    // { bundle } only
    const w1 = buildTestCodecWasm({ decodeOutput: JSON.stringify({ bundle }) });
    const r1 = await runCodec(w1, new Uint8Array([1]));
    expect(r1.bundle).toEqual(bundle);
    expect(r1.shlink).toBeUndefined();

    // { shlink } only
    const w2 = buildTestCodecWasm({ decodeOutput: JSON.stringify({ shlink }) });
    const r2 = await runCodec(w2, new Uint8Array([1]));
    expect(r2.bundle).toBeUndefined();
    expect(r2.shlink).toEqual(shlink);

    // { bundle, shlink } together (Mode F)
    const w3 = buildTestCodecWasm({ decodeOutput: JSON.stringify({ bundle, shlink }) });
    const r3 = await runCodec(w3, new Uint8Array([1]));
    expect(r3.bundle).toEqual(bundle);
    expect(r3.shlink).toEqual(shlink);
    expect(r3.text).toBe(JSON.stringify({ bundle, shlink }));
  });

  test("rejects malformed envelopes (empty, bad shlink, bad bundle)", () => {
    expect(() => parseDecodedOutput("{}")).toThrow(CodecError);
    expect(() => parseDecodedOutput(JSON.stringify({ shlink: { url: "https://a.test" } }))).toThrow(/shlink\.key/);
    expect(() => parseDecodedOutput(JSON.stringify({ bundle: { resourceType: "Patient" } }))).toThrow(/FHIR Bundle/);
  });

  test("reads optional shc_info() via readCodecInfo and runCodec", async () => {
    const info = {
      abi: "0.2",
      name: "demo-codec",
      version: "1.0.0",
      fhirVersion: "4.0.1",
      canonical: "https://example.org/codecs/demo",
      profileHints: ["http://hl7.org/fhir/uv/ips/StructureDefinition/Bundle-uv-ips"],
      maxMemoryPages: 4,
      hasEncode: false,
    };
    const bundle = { resourceType: "Bundle", type: "collection", entry: [] };
    const wasmWithInfo = buildTestCodecWasm({ decodeOutput: JSON.stringify(bundle), infoJson: JSON.stringify(info) });

    expect(auditWasm(wasmWithInfo, { mode: "codec" }).violations).toEqual([]);
    expect(await readCodecInfo(wasmWithInfo)).toEqual(info);

    const run = await runCodec(wasmWithInfo, new Uint8Array([0]));
    expect(run.info).toEqual(info);

    // Module without shc_info returns null from readCodecInfo
    const wasmNoInfo = buildTestCodecWasm({ decodeOutput: JSON.stringify(bundle) });
    expect(await readCodecInfo(wasmNoInfo)).toBeNull();
  });

  test("auditWasm inside runCodec rejects floats and unexpected exports", async () => {
    const bundle = JSON.stringify({ resourceType: "Bundle", type: "collection", entry: [] });
    const floatWasm = buildTestCodecWasm({ decodeOutput: bundle, includeFloat: true });
    await expect(runCodec(floatWasm, new Uint8Array([1]))).rejects.toThrow(/static audit/);

    const extraExportWasm = buildTestCodecWasm({ decodeOutput: bundle, extraExport: "sneaky_fn" });
    await expect(runCodec(extraExportWasm, new Uint8Array([1]))).rejects.toThrow(/static audit/);
  });

  test("all existing real codecs in codecs/ still pass auditWasm", () => {
    const cycleLogWasm = new Uint8Array(readFileSync(new URL("../codecs/cycle-log/cycle-log.wasm", import.meta.url)));
    expect(auditWasm(cycleLogWasm, { mode: "codec" }).violations).toEqual([]);
  });
});

describe("worker-host.ts isolated execution and hard timeout", () => {
  test("runs valid codec in isolated Worker and returns bundle + shlink + text + info", async () => {
    const payload = {
      bundle: { resourceType: "Bundle", type: "collection", entry: [] },
      shlink: { url: "https://issuer.example.org/shl/1", key: "BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB" },
    };
    const info = { abi: "0.2", name: "worker-test", version: "0.1.0", fhirVersion: "4.0.1" };
    const wasm = buildTestCodecWasm({ decodeOutput: JSON.stringify(payload), infoJson: JSON.stringify(info) });

    const run = await runCodecIsolated(wasm, new Uint8Array([1, 2, 3]), { timeoutMs: 2000 });
    expect(run.bundle).toEqual(payload.bundle);
    expect(run.shlink).toEqual(payload.shlink);
    expect(run.text).toBe(JSON.stringify(payload));
    expect(run.info).toEqual(info);
  });

  test("terminates an infinite-loop WASM codec after timeoutMs with CodecError(LIMIT)", async () => {
    const spinWasm = buildTestCodecWasm({ decodeOutput: "{}", infiniteLoop: true });
    const t0 = performance.now();
    let caught: unknown;
    try {
      await runCodecIsolated(spinWasm, new Uint8Array([1]), { timeoutMs: 80 });
    } catch (e) {
      caught = e;
    }
    const elapsed = performance.now() - t0;
    expect(caught).toBeInstanceOf(CodecError);
    expect((caught as CodecError).status).toBe("LIMIT");
    expect((caught as CodecError).message).toMatch(/time budget/);
    expect(elapsed).toBeLessThan(1000);
  });
});
