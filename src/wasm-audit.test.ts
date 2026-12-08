import { describe, expect, test } from "bun:test";
import { auditWasm } from "./wasm-audit.ts";

function uleb(n: number): number[] {
  const out: number[] = [];
  do {
    let b = n & 0x7f;
    n >>>= 7;
    if (n !== 0) b |= 0x80;
    out.push(b);
  } while (n !== 0);
  return out;
}

function section(id: number, body: number[]): number[] {
  return [id, ...uleb(body.length), ...body];
}

function wasmStr(s: string): number[] {
  const bytes = [...new TextEncoder().encode(s)];
  return [...uleb(bytes.length), ...bytes];
}

function buildMinimalModule(opts?: {
  types?: number[];
  imports?: number[];
  funcs?: number[];
  memory?: number[];
  globals?: number[];
  exports?: number[];
  start?: number[];
  code?: number[];
  tags?: number[];
}): Uint8Array {
  const parts: number[] = [0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00];
  const types = opts?.types ?? [1, 0x60, 0, 0];
  parts.push(...section(1, types));
  if (opts?.imports) parts.push(...section(2, opts.imports));
  const funcs = opts?.funcs ?? [1, 0];
  parts.push(...section(3, funcs));
  const memory = opts?.memory ?? [1, 1, 1, 4]; // min 1, max 4
  if (memory.length > 0) parts.push(...section(5, memory));
  if (opts?.globals) parts.push(...section(6, opts.globals));
  const exportsSec =
    opts?.exports ?? [
      2,
      ...wasmStr("memory"), 0x02, 0,
      ...wasmStr("shc_alloc"), 0x00, 0,
    ];
  parts.push(...section(7, exportsSec));
  if (opts?.start) parts.push(...section(8, opts.start));
  if (opts?.tags) parts.push(...section(13, opts.tags));
  const code = opts?.code ?? [1, 2, 0, 0x0b]; // 1 body: 0 locals, end
  parts.push(...section(10, code));
  return new Uint8Array(parts);
}

describe("auditWasm WebAssembly 1.0 floats & sandbox invariants", () => {
  test("allows f32/f64 types, globals, locals, blocktypes, float ops, and 0xFC 0..7 saturating truncations", () => {
    // Type 0: (f32, f64) -> f64; Type 1: (i32) -> i32 (shc_alloc)
    const types = [
      2,
      0x60, 2, 0x7d, 0x7c, 1, 0x7c,
      0x60, 1, 0x7f, 1, 0x7f,
    ];
    // Global 0: immutable f32 = 1.5; Global 1: mutable f64 = 2.5
    const f32Bytes = [0x00, 0x00, 0xc0, 0x3f];
    const f64Bytes = [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x04, 0x40];
    const globals = [
      2,
      0x7d, 0x00, 0x43, ...f32Bytes, 0x0b,
      0x7c, 0x01, 0x44, ...f64Bytes, 0x0b,
    ];

    // Function 0 body exercises f32/f64 locals, blocktype f64, float loads/stores,
    // consts, comparisons, arithmetic, conversions/reinterprets, and 0xFC 0..7 trunc_sat.
    const body0Ops = [
      2, 1, 0x7d, 1, 0x7c, // 1 local f32, 1 local f64
      // block (result f64)
      0x02, 0x7c,
      // f32.const 1.5; f32.load 2 0; f32.add; f32.eq; drop
      0x43, ...f32Bytes, 0x41, 0, 0x2a, 2, 0, 0x92, 0x43, ...f32Bytes, 0x5b, 0x1a,
      // i32.const 0; f32.const 1.5; f32.store 2 0
      0x41, 0, 0x43, ...f32Bytes, 0x38, 2, 0,
      // f32.const 1.5; i32.trunc_sat_f32_s (0xFC 0); drop
      0x43, ...f32Bytes, 0xfc, 0, 0x1a,
      // f64.const 2.5; i64.trunc_sat_f64_u (0xFC 7); drop
      0x44, ...f64Bytes, 0xfc, 7, 0x1a,
      // f64.const 2.5; f64.load 3 0; f64.mul; f64.sqrt
      0x44, ...f64Bytes, 0x41, 0, 0x2b, 3, 0, 0xa2, 0x9f,
      // f64.reinterpret_i64(i64.reinterpret_f64(...))
      0xbd, 0xbf,
      0x0b, // end block
      0x0b, // end fn
    ];
    const body1Ops = [0, 0x41, 0, 0x0b];

    const wasm = buildMinimalModule({
      types,
      funcs: [2, 0, 1],
      globals,
      exports: [
        2,
        ...wasmStr("memory"), 0x02, 0,
        ...wasmStr("shc_alloc"), 0x00, 1,
      ],
      code: [
        2,
        ...uleb(body0Ops.length), ...body0Ops,
        ...uleb(body1Ops.length), ...body1Ops,
      ],
    });

    const audit = auditWasm(wasm, { mode: "codec" });
    expect(audit.violations).toEqual([]);
    expect(audit.functionCount).toBe(2);
    expect(audit.opcodesSeen.has("43")).toBe(true);
    expect(audit.opcodesSeen.has("44")).toBe(true);
    expect(audit.opcodesSeen.has("fc")).toBe(true);
    // Also compiles cleanly in WebAssembly engine
    expect(() => new WebAssembly.Module(wasm as BufferSource)).not.toThrow();
  });

  test("rejects truncated f32.const and f64.const cleanly without over-reading", () => {
    const truncF32 = buildMinimalModule({
      code: [1, 4, 0, 0x43, 0x00, 0x00],
    });
    expect(auditWasm(truncF32, { mode: "codec" }).violations.some((m) => m.includes("truncated f32.const"))).toBe(true);

    const truncF64 = buildMinimalModule({
      code: [1, 6, 0, 0x44, 0x00, 0x00, 0x00, 0x00],
    });
    expect(auditWasm(truncF64, { mode: "codec" }).violations.some((m) => m.includes("truncated f64.const"))).toBe(true);
  });

  test("continues rejecting v128/reference types, imports, start section, tag section, SIMD, threads, table ops, shared memory, and oversized modules", () => {
    // v128 value type in signature
    const v128Type = buildMinimalModule({ types: [1, 0x60, 1, 0x7b, 0] });
    expect(auditWasm(v128Type, { mode: "codec" }).violations.some((m) => m.includes("0x7b"))).toBe(true);

    // funcref value type in locals
    const funcrefLocal = buildMinimalModule({ code: [1, 4, 1, 1, 0x70, 0x0b] });
    expect(auditWasm(funcrefLocal, { mode: "codec" }).violations.some((m) => m.includes("0x70"))).toBe(true);

    // Import section non-empty
    const withImport = buildMinimalModule({
      imports: [1, ...wasmStr("env"), ...wasmStr("x"), 0x00, 0],
    });
    expect(auditWasm(withImport, { mode: "codec" }).violations.some((m) => m.includes("import section"))).toBe(true);

    // Start section present
    const withStart = buildMinimalModule({ start: [0] });
    expect(auditWasm(withStart, { mode: "codec" }).violations).toContain("start section present");

    // Tag section (exception handling)
    const withTags = buildMinimalModule({ tags: [1, 0x00, 0] });
    expect(auditWasm(withTags, { mode: "codec" }).violations.some((m) => m.includes("tag section"))).toBe(true);

    // SIMD (0xFD) and threads/atomics (0xFE)
    const withSimd = buildMinimalModule({ code: [1, 4, 0, 0xfd, 0x00, 0x0b] });
    expect(auditWasm(withSimd, { mode: "codec" }).violations.some((m) => m.includes("SIMD"))).toBe(true);

    const withAtomics = buildMinimalModule({ code: [1, 4, 0, 0xfe, 0x00, 0x0b] });
    expect(auditWasm(withAtomics, { mode: "codec" }).violations.some((m) => m.includes("threads/atomics"))).toBe(true);

    // Table bulk-memory ops (0xFC 12/13/14)
    for (const [sub, extra] of [[12, [0, 0]], [13, [0]], [14, [0, 0]]] as const) {
      const body = [0, 0xfc, sub, ...extra, 0x0b];
      const mod = buildMinimalModule({ code: [1, ...uleb(body.length), ...body] });
      expect(auditWasm(mod, { mode: "codec" }).violations.some((m) => m.includes(`0xFC ${sub}`))).toBe(true);
    }

    // Shared memory, memory64, missing memory section, & maxModuleBytes
    const sharedMem = buildMinimalModule({ memory: [1, 3, 1, 4] });
    expect(auditWasm(sharedMem, { mode: "codec" }).violations).toContain("shared memory");

    const mem64 = buildMinimalModule({ memory: [1, 4, 1] });
    expect(auditWasm(mem64, { mode: "codec" }).violations).toContain("memory64");

    const noMem = buildMinimalModule({ memory: [] });
    expect(auditWasm(noMem, { mode: "codec" }).violations.some((m) => m.includes("memory section is missing"))).toBe(true);

    const clean = buildMinimalModule();
    expect(auditWasm(clean, { mode: "codec" }).violations).toEqual([]);
    expect(auditWasm(clean, { mode: "codec", maxModuleBytes: 16 }).violations.some((m) => m.includes("> 16 bytes"))).toBe(true);
  });

  test("default protocol audit imposes no static memory or module-size ceiling, while explicit host policy options enforce bounds", () => {
    // Unbounded declared memory (flags = 0, min = 1 page, no max) passes default protocol audit AND finite maxMemoryPages unless requireDeclaredMemoryMax is set
    const unbounded = buildMinimalModule({ memory: [1, 0, 1] });
    const unboundedDefault = auditWasm(unbounded, { mode: "codec" });
    expect(unboundedDefault.violations).toEqual([]);
    expect(unboundedDefault.memoryMaxPages).toBeUndefined();
    expect(auditWasm(unbounded, { mode: "verifier" }).violations).toEqual([]);
    expect(auditWasm(unbounded, { mode: "codec", maxMemoryPages: 1024 }).violations).toEqual([]);

    // Explicit host policy requireDeclaredMemoryMax + finite maxMemoryPages rejects missing declared max
    expect(
      auditWasm(unbounded, { mode: "codec", maxMemoryPages: 1024, requireDeclaredMemoryMax: true }).violations,
    ).toContain("memory has no declared maximum");
    expect(
      auditWasm(unbounded, { mode: "verifier", maxMemoryPages: 256, requireDeclaredMemoryMax: true }).violations,
    ).toContain("memory has no declared maximum");

    // Large initial memory (> maxMemoryPages) is caught even without a declared max when host sets finite maxMemoryPages
    const bigInitial = buildMinimalModule({ memory: [1, 0, ...uleb(2048)] });
    expect(auditWasm(bigInitial, { mode: "codec" }).violations).toEqual([]);
    expect(
      auditWasm(bigInitial, { mode: "codec", maxMemoryPages: 1024 }).violations.some((m) =>
        m.includes("2048 pages > 1024"),
      ),
    ).toBe(true);

    // Large declared maximum (4096 pages = 256 MiB) passes default protocol audit, enforced when host sets a lower ceiling
    const bigDeclared = buildMinimalModule({ memory: [1, 1, 1, ...uleb(4096)] });
    const bigDefault = auditWasm(bigDeclared, { mode: "codec" });
    expect(bigDefault.violations).toEqual([]);
    expect(bigDefault.memoryMaxPages).toBe(4096);
    expect(
      auditWasm(bigDeclared, { mode: "codec", maxMemoryPages: 1024 }).violations.some((m) =>
        m.includes("4096 pages > 1024"),
      ),
    ).toBe(true);
    expect(auditWasm(bigDeclared, { mode: "codec", maxMemoryPages: 4096 }).violations).toEqual([]);

    // Default maxModuleBytes is Infinity (no hardcoded protocol ceiling); explicit maxModuleBytes enforces host policy
    const clean = buildMinimalModule();
    expect(auditWasm(clean, { mode: "codec" }).violations).toEqual([]);
    expect(
      auditWasm(clean, { mode: "codec", maxModuleBytes: clean.length - 1 }).violations.some((m) =>
        m.includes(`> ${clean.length - 1} bytes`),
      ),
    ).toBe(true);
  });
});
