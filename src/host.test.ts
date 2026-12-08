import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  callAbiExport,
  callCodecExport,
  canDecodeWithoutWasm,
  CodecError,
  decodeRawJsonFastPath,
  DEFAULT_LIMITS,
  encodeCodec,
  encodeRawJsonFastPath,
  FHIR_GENERIC_CODEC_ID,
  hex,
  hexToBytes,
  LIMITS,
  parseDecodedOutput,
  RAW_JSON_CODEC_ID,
  RAW_JSON_CODEC_INFO,
  readCodecInfo,
  runCodec,
  sha256,
  validateBundle,
} from "./host.ts";
import { pack, parse } from "./card.ts";
import { b64uDecode, b64uEncode, concatBytes } from "./encoding.ts";
import { validateRegistryEntry as validateRegistryEntryCore, verifyModuleSha256 } from "./registry-core.ts";
import { loadRegistry, resolve, validateRegistryEntry } from "./registry.ts";
import { bytesToDigits, digitCountForBytes, qrVersionForBytes, toQr, toViewerQr } from "./transport.ts";
import { auditWasm } from "./wasm-audit.ts";
import { runCodecInWorker, runCodecIsolated } from "./worker-host.ts";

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
 * Builds a minimal zero-import WASM codec module that returns a fixed
 * status/JSON payload from `shc_decode`, optionally exports `shc_info`, and optionally
 * triggers traps, infinite loops, float ops, bulk-memory ops, or custom memory limits.
 */
function buildTestCodecWasm(opts: {
  decodeOutput: string;
  decodeStatus?: number;
  infoJson?: string;
  infiniteLoop?: boolean;
  trap?: boolean;
  includeFloat?: boolean;
  extraDecodeOps?: number[];
  extraExport?: string;
  exportEncode?: boolean;
  memMinPages?: number;
  memMaxPages?: number | null; // null => omit declared max
  inputPtr?: number;
}): Uint8Array {
  const decBytes = [...new TextEncoder().encode(opts.decodeOutput)];
  const infoBytes = opts.infoJson ? [...new TextEncoder().encode(opts.infoJson)] : [];

  // Memory layout:
  // 0x0400: decode result record (12 bytes: status, out_ptr, out_len)
  // 0x0420: info result record (12 bytes: 0, info_ptr, info_len)
  // 0x0500: decode output bytes
  // 0x2000: info output bytes
  // inputPtr (default 0x0100, or higher e.g. 0x4000 for large inputs)
  const decPtr = 0x0500;
  const infoPtr = 0x2000;
  const inputPtr = opts.inputPtr ?? 0x0100;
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
  if (opts.exportEncode) funcTypeIndices.push(1);
  if (opts.extraExport) funcTypeIndices.push(2);
  const funcs = [funcTypeIndices.length, ...funcTypeIndices];

  // Memory section
  const memMin = opts.memMinPages ?? 1;
  const mem =
    opts.memMaxPages === null
      ? [1, 0, ...uleb(memMin)]
      : [1, 1, ...uleb(memMin), ...uleb(opts.memMaxPages ?? Math.max(4, memMin))];

  // Exports
  const expEntries: number[][] = [
    [...str("memory"), 0x02, 0],
    [...str("shc_alloc"), 0x00, 0],
    [...str("shc_decode"), 0x00, 1],
  ];
  let nextIdx = 2;
  if (hasInfo) expEntries.push([...str("shc_info"), 0x00, nextIdx++]);
  if (opts.exportEncode) expEntries.push([...str("shc_encode"), 0x00, nextIdx++]);
  if (opts.extraExport) expEntries.push([...str(opts.extraExport), 0x00, nextIdx++]);
  const exportsSec = [expEntries.length, ...expEntries.flat()];

  // Function bodies:
  // alloc: return inputPtr
  const allocBody = [0, 0x41, ...sleb(inputPtr), 0x0b];
  // decode: either trap, infinite loop, float opcode, extra ops, or return 0x0400
  let decodeBody: number[];
  if (opts.trap) {
    // unreachable; end
    decodeBody = [0, 0x00, 0x0b];
  } else if (opts.infiniteLoop) {
    // loop (void) br 0 end; i32.const 0x0400; end
    decodeBody = [0, 0x03, 0x40, 0x0c, 0x00, 0x0b, 0x41, ...sleb(0x0400), 0x0b];
  } else if (opts.includeFloat) {
    // f32.const 0; drop; i32.const 0x0400; end
    decodeBody = [0, 0x43, 0, 0, 0, 0, 0x1a, 0x41, ...sleb(0x0400), 0x0b];
  } else if (opts.extraDecodeOps) {
    decodeBody = [0, ...opts.extraDecodeOps, 0x41, ...sleb(0x0400), 0x0b];
  } else {
    decodeBody = [0, 0x41, ...sleb(0x0400), 0x0b];
  }
  const bodies: number[][] = [allocBody, decodeBody];
  if (hasInfo) bodies.push([0, 0x41, ...sleb(0x0420), 0x0b]);
  if (opts.exportEncode) bodies.push([0, 0x41, ...sleb(0x0400), 0x0b]);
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
  test("default host policy limits match v0.2 defaults", () => {
    expect(DEFAULT_LIMITS).toBe(LIMITS);
    expect(LIMITS.moduleBytes).toBe(16 * 1024 * 1024);
    expect(LIMITS.inputBytes).toBe(4096);
    expect(LIMITS.linkedInputBytes).toBe(16 * 1024 * 1024);
    expect(LIMITS.outputBytes).toBe(32 * 1024 * 1024);
    expect(LIMITS.memoryBytes).toBe(64 * 1024 * 1024);
    expect(LIMITS.maxMemoryPages).toBe(1024);
    expect(LIMITS.timeoutMs).toBe(2000);
  });

  test("rejects bare FHIR Bundle and unknown top-level keys in parseDecodedOutput & runCodec", async () => {
    const bundle = { resourceType: "Bundle", type: "collection", entry: [{ fullUrl: "resource:0", resource: { resourceType: "Patient" } }] };
    const bareText = JSON.stringify(bundle);
    expect(() => parseDecodedOutput(bareText)).toThrow(CodecError);
    expect(() => parseDecodedOutput(bareText)).toThrow(/unsupported top-level key "resourceType"/);
    expect(() => parseDecodedOutput(JSON.stringify({ bundle, extra: 1 }))).toThrow(/unsupported top-level key "extra"/);

    const bareWasm = buildTestCodecWasm({ decodeOutput: bareText });
    await expect(runCodec(bareWasm, new Uint8Array([1, 2, 3]))).rejects.toThrow(/unsupported top-level key "resourceType"/);

    const envText = JSON.stringify({ bundle });
    const envWasm = buildTestCodecWasm({ decodeOutput: envText });
    const run = await runCodec(envWasm, new Uint8Array([1, 2, 3]));
    expect(run.bundle).toEqual(bundle);
    expect(run.shlink).toBeUndefined();
    expect(run.text).toBe(envText);
    expect(run.outputBytes).toBe(envText.length);
  });

  test("accepts card contents: { bundle }, { shlink }, and { bundle, shlink }", async () => {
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

    // { bundle, shlink } together (summary with link)
    const w3 = buildTestCodecWasm({ decodeOutput: JSON.stringify({ bundle, shlink }) });
    const r3 = await runCodec(w3, new Uint8Array([1]));
    expect(r3.bundle).toEqual(bundle);
    expect(r3.shlink).toEqual(shlink);
    expect(r3.text).toBe(JSON.stringify({ bundle, shlink }));
  });

  test("rejects malformed card contents (empty, bad shlink, bad bundle)", () => {
    expect(() => parseDecodedOutput("{}")).toThrow(CodecError);
    expect(() => parseDecodedOutput(JSON.stringify({ shlink: { url: "https://a.test" } }))).toThrow(/shlink\.key/);
    expect(() => parseDecodedOutput(JSON.stringify({ bundle: { resourceType: "Patient" } }))).toThrow(/FHIR Bundle/);
  });

  test("Finding #13 / D5: validateBundle enforces resource:N fullUrls, internal ref resolution, and preserveOriginalIds exception", async () => {
    // Valid document bundle with Composition first (no positional rule!) and resolved resource:N refs
    const validDoc = {
      resourceType: "Bundle",
      type: "document",
      entry: [
        {
          fullUrl: "resource:0",
          resource: {
            resourceType: "Composition",
            subject: { reference: "resource:1" },
            author: [{ reference: "https://clinic.example.org/Organization/1" }],
          },
        },
        {
          fullUrl: "resource:1",
          resource: {
            resourceType: "Patient",
            managingOrganization: { reference: "#contained-org" },
          },
        },
      ],
    };
    expect(validateBundle(validDoc)).toEqual(validDoc);

    // Rejects non-resource:N fullUrl
    const badFullUrl = {
      resourceType: "Bundle",
      type: "document",
      entry: [{ fullUrl: "Patient/0", resource: { resourceType: "Patient" } }],
    };
    expect(() => validateBundle(badFullUrl)).toThrow(/must match resource:N/);

    // Rejects duplicate fullUrl
    const dupFullUrl = {
      resourceType: "Bundle",
      type: "collection",
      entry: [
        { fullUrl: "resource:0", resource: { resourceType: "Patient" } },
        { fullUrl: "resource:0", resource: { resourceType: "Observation" } },
      ],
    };
    expect(() => validateBundle(dupFullUrl)).toThrow(/duplicate bundle entry fullUrl/);

    // Rejects relative Type/id reference
    const relRef = {
      resourceType: "Bundle",
      type: "document",
      entry: [
        { fullUrl: "resource:0", resource: { resourceType: "Composition", subject: { reference: "Patient/0" } } },
        { fullUrl: "resource:1", resource: { resourceType: "Patient" } },
      ],
    };
    expect(() => validateBundle(relRef)).toThrow(/relative FHIR reference/);

    // Rejects unresolved resource:N reference
    const danglingRef = {
      resourceType: "Bundle",
      type: "collection",
      entry: [
        { fullUrl: "resource:0", resource: { resourceType: "Observation", subject: { reference: "resource:99" } } },
      ],
    };
    expect(() => validateBundle(danglingRef)).toThrow(/unresolved internal reference "resource:99"/);

    // Baseline exception: preserveOriginalIds: true skips resource:N & relative-ref checks
    expect(validateBundle(badFullUrl, { preserveOriginalIds: true })).toEqual(badFullUrl);
    expect(validateBundle(relRef, { preserveOriginalIds: true })).toEqual(relRef);

    // End-to-end through runCodec and runCodecIsolated when shc_info declares preserveOriginalIds: true
    const preservedWasm = buildTestCodecWasm({
      decodeOutput: JSON.stringify({ bundle: badFullUrl }),
      infoJson: JSON.stringify({
        abi: "0.2",
        name: "fhir-generic-sim",
        version: "1.0.0",
        fhirVersion: "4.0.1",
        canonical: false,
        preserveOriginalIds: true,
      }),
    });
    const rDirect = await runCodec(preservedWasm, new Uint8Array([1]));
    expect(rDirect.bundle).toEqual(badFullUrl);
    const rWorker = await runCodecIsolated(preservedWasm, new Uint8Array([1]));
    expect(rWorker.bundle).toEqual(badFullUrl);

    // Without preserveOriginalIds, both runCodec and runCodecIsolated reject relative fullUrl
    const strictWasm = buildTestCodecWasm({ decodeOutput: JSON.stringify({ bundle: badFullUrl }) });
    await expect(runCodec(strictWasm, new Uint8Array([1]))).rejects.toThrow(/must match resource:N/);
    await expect(runCodecIsolated(strictWasm, new Uint8Array([1]))).rejects.toThrow(/must match resource:N/);
  });

  test("reads shc_info() with new fields and rejects unsupported ABI versions", async () => {
    const info = {
      abi: "0.2",
      name: "demo-codec",
      version: "1.0.0",
      fhirVersion: "4.0.1",
      canonical: true,
      bundleType: "document",
      preserveOriginalIds: false,
      profileHints: ["http://hl7.org/fhir/uv/ips/StructureDefinition/Bundle-uv-ips"],
      maxMemoryPages: 4,
      hasEncode: false,
    };
    const bundle = { resourceType: "Bundle", type: "document", entry: [] };
    const wasmWithInfo = buildTestCodecWasm({ decodeOutput: JSON.stringify({ bundle }), infoJson: JSON.stringify(info) });

    expect(auditWasm(wasmWithInfo, { mode: "codec" }).violations).toEqual([]);
    expect(await readCodecInfo(wasmWithInfo)).toEqual(info);

    const run = await runCodec(wasmWithInfo, new Uint8Array([0]));
    expect(run.info).toEqual(info);

    // Unknown ABI version rejected in readCodecInfo, runCodec, and runCodecIsolated
    const badAbiWasm = buildTestCodecWasm({
      decodeOutput: JSON.stringify({ bundle }),
      infoJson: JSON.stringify({ abi: "0.9", name: "future", version: "1.0.0", fhirVersion: "4.0.1" }),
    });
    await expect(readCodecInfo(badAbiWasm)).rejects.toThrow(/unsupported shc_info\.abi/);
    await expect(runCodec(badAbiWasm, new Uint8Array([0]))).rejects.toThrow(/unsupported shc_info\.abi/);
    await expect(runCodecIsolated(badAbiWasm, new Uint8Array([0]))).rejects.toThrow(/unsupported shc_info\.abi/);

    // Module without shc_info returns null from readCodecInfo
    const wasmNoInfo = buildTestCodecWasm({ decodeOutput: JSON.stringify({ bundle }) });
    expect(await readCodecInfo(wasmNoInfo)).toBeNull();
  });

  test("Findings #6 & #16: auditWasm allows WebAssembly 1.0 floats, enforces memory caps, memory-only 0xFC ops, and rejects SIMD/threads/table.*", async () => {
    const bundle = JSON.stringify({ bundle: { resourceType: "Bundle", type: "collection", entry: [] } });

    // WebAssembly 1.0 floats (f32.const, etc.) are permitted by auditWasm and execute cleanly
    const floatWasm = buildTestCodecWasm({ decodeOutput: bundle, includeFloat: true });
    expect(auditWasm(floatWasm, { mode: "codec" }).violations).toEqual([]);
    const floatRun = await runCodec(floatWasm, new Uint8Array([1]));
    expect(floatRun.bundle).toEqual({ resourceType: "Bundle", type: "collection", entry: [] });

    // SIMD (0xFD), threads/atomics (0xFE), and unexpected exports remain rejected
    const simdWasm = buildTestCodecWasm({ decodeOutput: bundle, extraDecodeOps: [0xfd, 0x00] });
    expect(auditWasm(simdWasm, { mode: "codec" }).violations.some((m) => m.includes("SIMD"))).toBe(true);
    await expect(runCodec(simdWasm, new Uint8Array([1]))).rejects.toThrow(/static audit/);

    const extraExportWasm = buildTestCodecWasm({ decodeOutput: bundle, extraExport: "sneaky_fn" });
    await expect(runCodec(extraExportWasm, new Uint8Array([1]))).rejects.toThrow(/static audit/);

    // Protocol auditWasm imposes no hardcoded memory ceiling by default; explicit maxMemoryPages enforces host policy
    const bigMemWasm = buildTestCodecWasm({ decodeOutput: bundle, memMinPages: 1, memMaxPages: 2048 });
    expect(auditWasm(bigMemWasm, { mode: "codec" }).violations).toEqual([]);
    expect(auditWasm(bigMemWasm, { mode: "codec" }).memoryMaxPages).toBe(2048);
    expect(
      auditWasm(bigMemWasm, { mode: "codec", maxMemoryPages: 1024 }).violations.some((m) =>
        m.includes("2048 pages > 1024"),
      ),
    ).toBe(true);
    expect(auditWasm(bigMemWasm, { mode: "codec", maxMemoryPages: 2048 }).violations).toEqual([]);
    expect(auditWasm(bigMemWasm, { mode: "codec", maxMemoryPages: Infinity }).violations).toEqual([]);

    // Host runCodec enforces LIMITS.maxMemoryPages (1024) as host policy and respects caller overrides without clamping downward
    await expect(runCodec(bigMemWasm, new Uint8Array([1]))).rejects.toThrow(/static audit/);
    const bigMemRun = await runCodec(bigMemWasm, new Uint8Array([1]), { maxMemoryPages: 2048 });
    expect(bigMemRun.bundle).toEqual({ resourceType: "Bundle", type: "collection", entry: [] });

    // Missing declared memory maximum passes default protocol auditWasm and runCodec (bounded at runtime by limits.maxMemoryBytes);
    // hosts that require a static declared cap opt in via requireDeclaredMemoryMax: true
    const unboundedMemWasm = buildTestCodecWasm({ decodeOutput: bundle, memMinPages: 1, memMaxPages: null });
    expect(auditWasm(unboundedMemWasm, { mode: "codec" }).violations).toEqual([]);
    expect(auditWasm(unboundedMemWasm, { mode: "codec", maxMemoryPages: 1024 }).violations).toEqual([]);
    expect(
      auditWasm(unboundedMemWasm, { mode: "codec", maxMemoryPages: 1024, requireDeclaredMemoryMax: true }).violations,
    ).toContain("memory has no declared maximum");
    const unboundedRun = await runCodec(unboundedMemWasm, new Uint8Array([1]));
    expect(unboundedRun.bundle).toEqual({ resourceType: "Bundle", type: "collection", entry: [] });

    // Sender-side encodeCodec does not strangle modules with > 64 MiB declared memory or unbounded memory
    // (unless caller explicitly passes a finite host ceiling)
    const bigEncodeWasm = buildTestCodecWasm({
      decodeOutput: bundle,
      memMinPages: 1,
      memMaxPages: 2048,
      exportEncode: true,
    });
    const encOk = await encodeCodec(bigEncodeWasm, "{}");
    expect(encOk.outputBytes).toBe(bundle.length);
    await expect(encodeCodec(bigEncodeWasm, "{}", { maxMemoryPages: 1024 })).rejects.toThrow(/static audit/);

    const unboundedEncodeWasm = buildTestCodecWasm({
      decodeOutput: bundle,
      memMinPages: 1,
      memMaxPages: null,
      exportEncode: true,
    });
    const encUnboundedOk = await encodeCodec(unboundedEncodeWasm, "{}");
    expect(encUnboundedOk.outputBytes).toBe(bundle.length);

    // Verifier mode has no hardcoded protocol ceiling by default; explicit maxMemoryPages: 256 enforces host policy
    const verifierOverWasm = buildTestCodecWasm({ decodeOutput: bundle, memMinPages: 1, memMaxPages: 512 });
    expect(
      auditWasm(verifierOverWasm, { mode: "verifier" }).violations.some((m) => m.includes("pages")),
    ).toBe(false);
    expect(
      auditWasm(verifierOverWasm, { mode: "verifier", maxMemoryPages: 256 }).violations.some((m) =>
        m.includes("512 pages > 256"),
      ),
    ).toBe(true);

    // 0xFC memory.copy (10) & memory.fill (11) are allowed
    const memCopyWasm = buildTestCodecWasm({
      decodeOutput: bundle,
      // i32.const 0; i32.const 0; i32.const 0; memory.copy 0 0; i32.const 0; i32.const 0; i32.const 0; memory.fill 0
      extraDecodeOps: [0x41, 0, 0x41, 0, 0x41, 0, 0xfc, 10, 0, 0, 0x41, 0, 0x41, 0, 0x41, 0, 0xfc, 11, 0],
    });
    expect(auditWasm(memCopyWasm, { mode: "codec" }).violations).toEqual([]);

    // 0xFC table.init (12), elem.drop (13), and table.copy (14) are rejected
    const tableInitWasm = buildTestCodecWasm({
      decodeOutput: bundle,
      extraDecodeOps: [0xfc, 12, 0, 0],
    });
    expect(auditWasm(tableInitWasm, { mode: "codec" }).violations.some((m) => m.includes("0xFC 12"))).toBe(true);

    const elemDropWasm = buildTestCodecWasm({
      decodeOutput: bundle,
      extraDecodeOps: [0xfc, 13, 0],
    });
    expect(auditWasm(elemDropWasm, { mode: "codec" }).violations.some((m) => m.includes("0xFC 13"))).toBe(true);

    const tableCopyWasm = buildTestCodecWasm({
      decodeOutput: bundle,
      extraDecodeOps: [0xfc, 14, 0, 0],
    });
    expect(auditWasm(tableCopyWasm, { mode: "codec" }).violations.some((m) => m.includes("0xFC 14"))).toBe(true);
  });

  test("Finding #5 & #6: WASM traps map to CodecError(MALFORMED) and configurable maxInputBytes works up to 4+ MiB in both runCodec and worker-host", async () => {
    const trapWasm = buildTestCodecWasm({ decodeOutput: "{}", trap: true });

    let errDirect: unknown;
    try {
      await runCodec(trapWasm, new Uint8Array([1, 2, 3]));
    } catch (e) {
      errDirect = e;
    }
    expect(errDirect).toBeInstanceOf(CodecError);
    expect((errDirect as CodecError).status).toBe("MALFORMED");

    let errWorker: unknown;
    try {
      await runCodecInWorker(trapWasm, new Uint8Array([1, 2, 3]));
    } catch (e) {
      errWorker = e;
    }
    expect(errWorker).toBeInstanceOf(CodecError);
    expect((errWorker as CodecError).status).toBe("MALFORMED");

    // Large linked-record input (5 MiB > 4 MiB, < 16 MiB LIMITS.linkedInputBytes)
    const bigInput = new Uint8Array(5 * 1024 * 1024);
    const largeMemWasm = buildTestCodecWasm({
      decodeOutput: JSON.stringify({ bundle: { resourceType: "Bundle", type: "collection", entry: [] } }),
      memMinPages: 96, // 6 MiB
      memMaxPages: 128, // 8 MiB
      inputPtr: 0x4000,
    });

    // Rejected under default 4096 B QR cap
    await expect(runCodec(largeMemWasm, bigInput)).rejects.toThrow(/host input limit/);
    await expect(runCodecIsolated(largeMemWasm, bigInput)).rejects.toThrow(/host input limit/);

    // Succeeds in BOTH runCodec and worker-host with configurable maxInputBytes (no downward clamping)
    const directLarge = await runCodec(largeMemWasm, bigInput, { maxInputBytes: LIMITS.linkedInputBytes });
    expect(directLarge.bundle?.resourceType).toBe("Bundle");
    const workerLarge = await runCodecInWorker(largeMemWasm, bigInput, { maxInputBytes: LIMITS.linkedInputBytes });
    expect(workerLarge.bundle?.resourceType).toBe("Bundle");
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

describe("Finding #9: registry.ts mandatory sha256 pins", () => {
  test("requires valid 64-char lowercase hex sha256 pin and verifies bytes on loadRegistry and resolve", async () => {
    const dir = mkdtempSync(join(tmpdir(), "shc2-reg-test-"));
    try {
      const wasmBytes = buildTestCodecWasm({
        decodeOutput: JSON.stringify({ bundle: { resourceType: "Bundle", type: "collection", entry: [] } }),
      });
      const goodHash = hex(await sha256(wasmBytes));
      writeFileSync(join(dir, "demo.wasm"), wasmBytes);

      // 1. Missing sha256 pin rejected
      writeFileSync(
        join(dir, "registry.json"),
        JSON.stringify({
          codecs: [{ id: 1, name: "demo", module: "demo.wasm", summary: "test" }],
        }),
      );
      await expect(loadRegistry(dir)).rejects.toThrow(/missing or invalid sha256 pin/);

      // 2. Invalid (uppercase / short) sha256 pin rejected
      expect(() =>
        validateRegistryEntry({ id: 1, name: "demo", module: "demo.wasm", sha256: goodHash.toUpperCase(), summary: "test" }),
      ).toThrow(/missing or invalid sha256 pin/);
      expect(() =>
        validateRegistryEntry({ id: 1, name: "demo", module: "demo.wasm", sha256: "abcd", summary: "test" }),
      ).toThrow(/missing or invalid sha256 pin/);

      // 3. Mismatched sha256 pin rejected on loadRegistry
      const wrongHash = "0".repeat(64);
      writeFileSync(
        join(dir, "registry.json"),
        JSON.stringify({
          codecs: [{ id: 1, name: "demo", module: "demo.wasm", sha256: wrongHash, summary: "test" }],
        }),
      );
      await expect(loadRegistry(dir)).rejects.toThrow(/does not match the registered sha256 pin/);

      // 4. Matching sha256 pin succeeds on loadRegistry and resolve (by id and by hash)
      writeFileSync(
        join(dir, "registry.json"),
        JSON.stringify({
          codecs: [{ id: 1, name: "demo", module: "demo.wasm", sha256: goodHash, summary: "test" }],
        }),
      );
      const reg = await loadRegistry(dir);
      expect(reg.length).toBe(1);
      expect(reg[0]!.sha256).toBe(goodHash);

      const byId = await resolve(reg, { id: 1 });
      expect(byId.name).toBe("demo");
      const hashBytes = new Uint8Array(goodHash.match(/../g)!.map((h) => parseInt(h, 16)));
      const byHash = await resolve(reg, { sha256: hashBytes });
      expect(byHash.name).toBe("demo");

      // 5. Mutated in-memory wasm bytes are still caught by resolve()!
      const tampered = reg.map((c) => ({ ...c, wasm: c.wasm.slice() }));
      tampered[0]!.wasm[tampered[0]!.wasm.length - 1]! ^= 0xff;
      await expect(resolve(tampered, { id: 1 })).rejects.toThrow(/does not match the registered sha256 pin/);
      await expect(resolve(tampered, { sha256: hashBytes })).rejects.toThrow(/does not match the registered sha256 pin/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("encodeCodec, callCodecExport, hexToBytes, and qrVersionForBytes work end-to-end", async () => {
    // hexToBytes round-trip + validation
    const sampleBytes = new Uint8Array([0x00, 0x0a, 0x7f, 0xff]);
    expect(hexToBytes(hex(sampleBytes))).toEqual(sampleBytes);
    expect(hexToBytes(" 000A7fFF ")).toEqual(sampleBytes);
    expect(() => hexToBytes("abc")).toThrow(/invalid hex/);
    expect(() => hexToBytes("zz")).toThrow(/invalid hex/);

    // digitCountForBytes and qrVersionForBytes match bytesToDigits + toQr / toViewerQr
    for (const n of [0, 1, 6, 7, 8, 50, 250, 1200, 2800]) {
      const buf = new Uint8Array(n);
      expect(digitCountForBytes(n)).toBe(bytesToDigits(buf).length);
      if (n > 0) {
        expect(qrVersionForBytes(n, { form: "bare" })).toBe(toQr(buf, { ecLevel: "L", maxVersion: 40 }).version);
        expect(qrVersionForBytes(n, { form: "viewer" })).toBe(toViewerQr(buf, { ecLevel: "L", maxVersion: 40 }).version);
      }
    }
    expect(qrVersionForBytes(5000, { form: "viewer" })).toBeNull();

    // encodeCodec + runCodec round-trip on fhir-generic.wasm (both Uint8Array and pre-compiled WebAssembly.Module)
    const repoRoot = join(import.meta.dir, "..");
    const wasmBytes = new Uint8Array(readFileSync(join(repoRoot, "codecs/fhir-generic/fhir-generic.wasm")));
    const compiled = await WebAssembly.compile(wasmBytes);
    const bundle = {
      resourceType: "Bundle",
      type: "collection",
      entry: [{ fullUrl: "resource:0", resource: { resourceType: "Patient", name: [{ family: "HostTest" }] } }],
    };
    const enc1 = await encodeCodec(wasmBytes, { bundle });
    const enc2 = await encodeCodec(compiled, JSON.stringify({ bundle }));
    expect(enc1.bytes).toEqual(enc2.bytes);
    const dec = await runCodec(compiled, enc1.bytes);
    expect(dec.bundle.entry[0].resource.name[0].family).toBe("HostTest");
    expect(dec.text).toBe(JSON.stringify({ bundle }));

    // Bare Bundle is rejected by fhir-generic shc_encode
    await expect(encodeCodec(compiled, bundle)).rejects.toThrow(CodecError);

    // callCodecExport returns raw non-zero status without throwing
    const bad = await callCodecExport(compiled, "shc_encode", "not-json");
    expect(bad.status).toBe(1);
    expect(bad.text.length).toBeGreaterThan(0);
    await expect(encodeCodec(compiled, "not-json")).rejects.toThrow(CodecError);

    // Generalized callCodecExport / callAbiExport works on custom ABI exports (e.g., cy_trace)
    const toolsWasm = new Uint8Array(readFileSync(join(repoRoot, "codecs/cycle-log/cycle-log-tools.wasm")));
    const toolsMod = await WebAssembly.compile(toolsWasm);
    const cycleWasm = new Uint8Array(readFileSync(join(repoRoot, "codecs/cycle-log/cycle-log.wasm")));
    const cycleMod = await WebAssembly.compile(cycleWasm);
    const minimalCycle = readFileSync(join(repoRoot, "codecs/cycle-log/examples/minimal.model.json"), "utf8");
    const { stringifyCardContents } = await import("../codecs/cycle-log/to-bundle.ts");
    const encodedCycle = await callCodecExport(cycleMod, "shc_encode", stringifyCardContents(JSON.parse(minimalCycle)));
    expect(encodedCycle.status).toBe(0);
    const traced = await callAbiExport(toolsMod, "cy_trace", encodedCycle.bytes);
    expect(traced.status).toBe(0);
    expect(JSON.parse(traced.text)).toHaveProperty("symbols");
  });

  test("src/encoding.ts and src/registry-core.ts primitives work browser-safely", async () => {
    const a = new Uint8Array([0, 1, 2]);
    const b = new Uint8Array([253, 254, 255]);
    const joined = concatBytes(a, new Uint8Array(0), b);
    expect(joined).toEqual(new Uint8Array([0, 1, 2, 253, 254, 255]));
    expect(b64uDecode(b64uEncode(joined))).toEqual(joined);
    expect(() => b64uDecode("A")).toThrow(/invalid base64url/);
    expect(() => b64uDecode("AB")).toThrow(/non-zero trailing padding bits/);
    expect(() => b64uDecode("a$")).toThrow(/not base64url/);

    const digest = hex(await sha256(joined));
    expect(await verifyModuleSha256(joined, digest, "test-mod")).toBe(digest);
    expect(validateRegistryEntryCore).toBe(validateRegistryEntry);
  });
});

describe("raw-json (id: 1) zero-WASM O(1) streaming fast-path", () => {
  test("matches raw-json.wasm across Bundle, SHLink, hybrid, and gzipped .shc2.gz payloads with 0 WASM RAM", async () => {
    expect(RAW_JSON_CODEC_ID).toBe(1);
    expect(FHIR_GENERIC_CODEC_ID).toBe(2);
    expect(canDecodeWithoutWasm({ id: 1 })).toBe(true);
    expect(canDecodeWithoutWasm({ id: 2 })).toBe(false);
    expect(canDecodeWithoutWasm({ sha256: new Uint8Array(32) })).toBe(false);

    const repoRoot = join(import.meta.dir, "..");
    const rawJsonWasm = new Uint8Array(readFileSync(join(repoRoot, "codecs/raw-json/raw-json.wasm")));
    const rawJsonMod = await WebAssembly.compile(rawJsonWasm);
    const minimalText = readFileSync(join(repoRoot, "codecs/raw-json/examples/minimal.json"), "utf8");

    // 1. Encode/decode parity with raw-json.wasm on minimal FHIR Bundle
    const fastEnc = encodeRawJsonFastPath(minimalText);
    const wasmEnc = await encodeCodec(rawJsonMod, minimalText);
    expect(fastEnc.bytes).toEqual(wasmEnc.bytes);
    expect(fastEnc.memoryBytes).toBe(0);

    const card = pack({ codec: { id: RAW_JSON_CODEC_ID }, input: fastEnc.bytes });
    const gz = Bun.gzipSync(new Uint8Array(card));
    const unpacked = parse(Bun.gunzipSync(gz));
    expect(canDecodeWithoutWasm(unpacked.codec)).toBe(true);

    const fastDec = decodeRawJsonFastPath(unpacked.input);
    const wasmDec = await runCodec(rawJsonMod, unpacked.input);
    expect(fastDec.text).toBe(wasmDec.text);
    expect(fastDec.bundle).toEqual(wasmDec.bundle);
    expect(fastDec.info).toEqual(RAW_JSON_CODEC_INFO);
    expect(fastDec.info).toEqual(wasmDec.info);
    expect(fastDec.memoryBytes).toBe(0);

    // 2. SHLink-only & hybrid envelopes
    const shlinkOnly = JSON.stringify({
      shlink: {
        url: "https://shl.example.org/m/fastpath",
        key: "dGVzdC1zaGxpbmtzLTMyLWJ5dGUta2V5LXZhbHVlLTA",
        flag: "U",
        label: "Fast-Path Link",
      },
    });
    const encShl = encodeRawJsonFastPath(shlinkOnly);
    const decShl = decodeRawJsonFastPath(encShl.bytes);
    expect(decShl.bundle).toBeUndefined();
    expect(decShl.shlink?.url).toBe("https://shl.example.org/m/fastpath");
    expect(decShl.memoryBytes).toBe(0);

    // 3. Multi-MB archival payload with maxInputBytes: Infinity (0 WASM instantiation)
    const entries = Array.from({ length: 5000 }, (_, i) => ({
      fullUrl: `urn:uuid:obs-${i}`,
      resource: { resourceType: "Observation", status: "final", code: { text: `obs-${i}` } },
    }));
    const largeJson = JSON.stringify({ bundle: { resourceType: "Bundle", type: "collection", entry: entries } });
    const largeEnc = encodeRawJsonFastPath(largeJson);
    const largeDec = decodeRawJsonFastPath(largeEnc.bytes, {
      maxInputBytes: Infinity,
      maxOutputBytes: Infinity,
    });
    expect(largeDec.bundle.entry).toHaveLength(5000);
    expect(largeDec.memoryBytes).toBe(0);
  });

  test("enforces host limits, depth <= 128 (LIMIT), duplicate keys, invalid UTF-8, and bad envelopes identically to raw-json.wasm", () => {
    const te = new TextEncoder();
    const expectStatus = (input: Uint8Array | string, status: CodecError["status"]) => {
      const bytes = typeof input === "string" ? te.encode(input) : input;
      let caught: unknown;
      try {
        decodeRawJsonFastPath(bytes);
      } catch (e) {
        caught = e;
      }
      expect(caught).toBeInstanceOf(CodecError);
      expect((caught as CodecError).status).toBe(status);
    };

    expectStatus("", "MALFORMED");
    expectStatus("not json", "MALFORMED");
    expectStatus("{}", "MALFORMED");
    expectStatus('{"resourceType":"Bundle","entry":[]}', "MALFORMED");
    expectStatus('{"bundle":{"resourceType":"Bundle","entry":[]},"extra":1}', "MALFORMED");
    expectStatus('{"bundle":{"resourceType":"Bundle","entry":[]},"bundle":{"resourceType":"Bundle","entry":[]}}', "MALFORMED");
    expectStatus('{"\\u0062undle":{"resourceType":"Bundle","entry":[]},"bundle":{"resourceType":"Bundle","entry":[]}}', "MALFORMED");
    expectStatus('{"shlink":{"url":"","key":"abc"}}', "MALFORMED");
    expectStatus('{"bundle":{"resourceType":"Bundle","entry":[]}} trailing', "MALFORMED");
    expectStatus(new Uint8Array([0x7b, 0xff, 0xfe, 0x7d]), "MALFORMED");

    const deep = '{"bundle":{"resourceType":"Bundle","entry":' + "[".repeat(150) + "]".repeat(150) + "}}";
    expectStatus(deep, "LIMIT");

    // Host input limit enforced cleanly
    const okBytes = te.encode('{"bundle":{"resourceType":"Bundle","type":"collection","entry":[]}}');
    let limitErr: unknown;
    try {
      decodeRawJsonFastPath(okBytes, { maxInputBytes: 10 });
    } catch (e) {
      limitErr = e;
    }
    expect(limitErr).toBeInstanceOf(CodecError);
    expect((limitErr as CodecError).status).toBe("HOST");
  });
});
