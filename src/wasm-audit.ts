// Static audit of a codec or verifier .wasm against CODEC-ABI v0.2 / VERIFY-ABI v0.1
// sandbox and limit rules. Zero dependencies.
//
// What it checks:
//  - magic/version, every section well-formed and in bounds;
//  - import section: absent or zero entries; no start section (id 8);
//  - memory section: exactly one non-shared 32-bit linear memory; no hardcoded static
//    memory ceiling at the protocol level (default maxMemoryPages = Infinity). Hosts
//    that choose to enforce a static memory ceiling pass a finite opts.maxMemoryPages
//    (and optionally requireDeclaredMemoryMax: true);
//  - type section: WebAssembly 1.0 numeric value types only (i32, i64, f32, f64 — no v128 or reference types);
//  - global section: WebAssembly 1.0 numeric value types only, init expressions scanned like code;
//  - code section: local declarations numeric-only (i32, i64, f32, f64), and every instruction of
//    every function body decoded with its immediates. Anything outside
//    WebAssembly 1.0 + mutable-globals + sign-extension + non-trapping float-to-int conversions
//    (0xFC 0-7) + bulk-memory (memory ops only: memory.init, data.drop, memory.copy, memory.fill)
//    + multi-value is reported: 0xFC 12-14 (table.init, elem.drop, table.copy), 0xFD (SIMD),
//    0xFE (threads/atomics), reference-type and table instructions (0x25, 0x26, 0x1C, 0xD0-0xD2,
//    0xFC 15-17), exception handling / tail calls / any unknown opcode (unknown = violation).
//  - file size <= maxModuleBytes (default Infinity — host runtime policy, not a protocol limit);
//    no unexpected exports beyond the allowed ABI set.
// What it does NOT check:
//  - element and data segment offset expressions (only their presence in the
//    section list is reported); custom sections are ignored;
//  - semantic validation (stack typing, branch depths, index bounds) - that is
//    left to WebAssembly.Module(), which the host also runs;
//  - runtime limits (output size, memory growth) - those are tested dynamically.

export interface AuditResult {
  violations: string[];
  sections: number[];
  memoryMaxPages?: number;
  functionCount: number;
  instructionCount: number;
  opcodesSeen: Set<string>;
}

export interface AuditOptions {
  /** Which ABI export set to allow: "codec", "merkle", "verifier", "signer", or "any" (default: "any"). */
  mode?: "codec" | "merkle" | "verifier" | "signer" | "any";
  /** Host policy: maximum allowed module size in bytes (default: Infinity — no protocol ceiling; pass a finite value to enforce host policy). */
  maxModuleBytes?: number;
  /** Host policy: maximum allowed initial/declared memory pages (default: Infinity — no protocol ceiling; pass a finite value to enforce host policy). */
  maxMemoryPages?: number;
  /** Host policy: when true (and maxMemoryPages is finite), also reject modules whose memory section omits a declared maximum (default: false). */
  requireDeclaredMemoryMax?: boolean;
}

const ALLOWED_VAL_TYPES = new Set([0x7f, 0x7e, 0x7d, 0x7c]); // i32, i64, f32, f64

const CODEC_EXPORTS = new Map<string, number>([
  ["memory", 2],
  ["shc_alloc", 0],
  ["shc_decode", 0],
  ["shc_encode", 0],
  ["shc_info", 0],
]);

const MERKLE_EXPORTS = new Map<string, number>([
  ["memory", 2],
  ["alloc", 0],
  ["dealloc", 0],
  ["shc2_decode", 0],
  ["shc2_encode", 0],
  ["shc2_has_object", 0],
  ["shc2_inspect_header", 0],
  ["shc2_inspect_manifest", 0],
  ["shc2_prepare", 0],
  ["shc2_put_object", 0],
  ["shc2_register_alias", 0],
  ["shc2_result_len", 0],
  ["shc2_result_ptr", 0],
  ["shc2_set_a0_baseline", 0],
]);

const VERIFIER_EXPORTS = new Map<string, number>([
  ["memory", 2],
  ["shc_alloc", 0],
  ["shc_verify", 0],
]);

const SIGNER_EXPORTS = new Map<string, number>([
  ["memory", 2],
  ["shc_alloc", 0],
  ["shc_sign_seed", 0],
]);

const ANY_EXPORTS = new Map<string, number>([
  ...CODEC_EXPORTS,
  ...MERKLE_EXPORTS,
  ...VERIFIER_EXPORTS,
  ...SIGNER_EXPORTS,
]);

export function auditWasm(buf: Uint8Array, opts?: AuditOptions): AuditResult {
  const mode = opts?.mode ?? "any";
  const maxModuleBytes = opts?.maxModuleBytes ?? Infinity;
  const maxMemoryPages = opts?.maxMemoryPages ?? Infinity;
  const requireDeclaredMemoryMax = opts?.requireDeclaredMemoryMax ?? false;
  const allowedExports =
    mode === "codec"
      ? CODEC_EXPORTS
      : mode === "merkle"
        ? MERKLE_EXPORTS
        : mode === "verifier"
          ? VERIFIER_EXPORTS
          : mode === "signer"
            ? SIGNER_EXPORTS
            : ANY_EXPORTS;

  const v: string[] = [];
  const res: AuditResult = { violations: v, sections: [], functionCount: 0, instructionCount: 0, opcodesSeen: new Set() };
  let p = 0;
  const byte = () => {
    if (p >= buf.length) throw new Error("unexpected end");
    return buf[p++]!;
  };
  const uleb = () => {
    let r = 0, shift = 0, b: number;
    do {
      b = byte();
      if (shift < 35) r += (b & 0x7f) * 2 ** shift;
      shift += 7;
    } while (b & 0x80);
    return r;
  };
  const sleb = () => {
    let b: number;
    do b = byte();
    while (b & 0x80);
  };
  const valtype = (where: string) => {
    const t = byte();
    if (!ALLOWED_VAL_TYPES.has(t)) v.push(`${where}: disallowed value type 0x${t.toString(16)}`);
  };

  if (buf.length > maxModuleBytes) v.push(`module is ${buf.length} bytes (> ${maxModuleBytes} bytes)`);
  if (buf.length < 8 || buf[0] !== 0 || buf[1] !== 0x61 || buf[2] !== 0x73 || buf[3] !== 0x6d) throw new Error("not wasm");
  if (buf[4] !== 1 || buf[5] || buf[6] || buf[7]) v.push("wasm binary version is not 1");
  p = 8;

  const scanExpr = (end: number, where: string) => {
    let depth = 1;
    while (p < end) {
      const op = byte();
      res.instructionCount++;
      const bad = (what: string) => {
        v.push(`${where}: ${what} (opcode 0x${op.toString(16)}) at byte ${p - 1}`);
      };
      res.opcodesSeen.add(op.toString(16));
      if (op === 0x0b) {
        if (--depth === 0) return;
      } else if (op === 0x02 || op === 0x03 || op === 0x04) {
        depth++;
        const bt = buf[p]!;
        if (bt === 0x40) p++;
        else if (bt >= 0x6f && bt <= 0x7f) valtype(`${where} blocktype`);
        else sleb(); // multi-value type index
      } else if (op === 0x00 || op === 0x01 || op === 0x05 || op === 0x0f || op === 0x1a || op === 0x1b) {
        // unreachable nop else return drop select
      } else if (op === 0x0c || op === 0x0d || op === 0x10) uleb();
      else if (op === 0x0e) {
        const n = uleb();
        for (let i = 0; i <= n; i++) uleb();
      } else if (op === 0x11) {
        uleb();
        if (uleb() !== 0) bad("call_indirect on table != 0 (reference types)");
      } else if (op >= 0x20 && op <= 0x24) uleb();
      else if (op >= 0x28 && op <= 0x3e) {
        // WebAssembly 1.0 memory loads/stores (i32/i64/f32/f64): align, offset
        uleb();
        uleb();
      } else if (op === 0x3f || op === 0x40) {
        if (byte() !== 0) bad("memory index != 0");
      } else if (op === 0x41 || op === 0x42) sleb();
      else if (op === 0x43) {
        // f32.const (4-byte IEEE-754 immediate)
        if (p + 4 > end) {
          v.push(`${where}: truncated f32.const at byte ${p - 1}`);
          return;
        }
        p += 4;
      } else if (op === 0x44) {
        // f64.const (8-byte IEEE-754 immediate)
        if (p + 8 > end) {
          v.push(`${where}: truncated f64.const at byte ${p - 1}`);
          return;
        }
        p += 8;
      } else if (op >= 0x45 && op <= 0x66) {
        // WebAssembly 1.0 integer & float comparisons
      } else if (op >= 0x67 && op <= 0xa6) {
        // WebAssembly 1.0 integer & float arithmetic
      } else if (op >= 0xa7 && op <= 0xbf) {
        // WebAssembly 1.0 numeric conversions & reinterprets
      } else if (op >= 0xc0 && op <= 0xc4) {
        // sign-extension
      } else if (op === 0xfc) {
        const sub = uleb();
        if (sub <= 7) {
          // non-trapping saturating float-to-int truncations (0xFC 0..7)
        } else if (sub === 8) {
          // memory.init: dataidx (uleb), memidx (0x00)
          uleb();
          if (byte() !== 0) bad("memory.init memory index != 0");
        } else if (sub === 9) {
          // data.drop: dataidx (uleb)
          uleb();
        } else if (sub === 10) {
          // memory.copy: dst memidx (0x00), src memidx (0x00)
          if (byte() !== 0 || byte() !== 0) bad("memory.copy memory index != 0");
        } else if (sub === 11) {
          // memory.fill: memidx (0x00)
          if (byte() !== 0) bad("memory.fill memory index != 0");
        } else if (sub === 12 || sub === 14) {
          // table.init / table.copy are disallowed by CODEC-ABI (memory bulk ops only)
          uleb();
          uleb();
          bad(`0xFC ${sub}: table bulk-memory instruction is not allowed`);
        } else if (sub === 13) {
          // elem.drop is disallowed by CODEC-ABI (memory bulk ops only)
          uleb();
          bad(`0xFC ${sub}: elem.drop instruction is not allowed`);
        } else {
          bad(`0xFC ${sub}: table/reference-types or unknown`);
          return;
        }
      } else if (op === 0xfd) {
        bad("SIMD prefix");
        return;
      } else if (op === 0xfe) {
        bad("threads/atomics prefix");
        return;
      } else {
        bad("opcode outside the allowed feature set");
        return; // cannot decode further reliably
      }
    }
    v.push(`${where}: expression does not end inside its bounds`);
  };

  let sawMemorySection = false;
  while (p < buf.length) {
    const id = byte();
    const size = uleb();
    const end = p + size;
    if (end > buf.length) throw new Error("section out of bounds");
    res.sections.push(id);
    if (id === 1) {
      const n = uleb();
      for (let i = 0; i < n; i++) {
        const form = byte();
        if (form !== 0x60) v.push(`type ${i}: form 0x${form.toString(16)}`);
        const np = uleb();
        for (let j = 0; j < np; j++) valtype(`type ${i} param`);
        const nr = uleb();
        for (let j = 0; j < nr; j++) valtype(`type ${i} result`);
      }
    } else if (id === 2) {
      const n = uleb();
      if (n !== 0) v.push(`import section has ${n} entries`);
    } else if (id === 5) {
      sawMemorySection = true;
      const n = uleb();
      if (n !== 1) v.push(`memory section declares ${n} memories`);
      for (let i = 0; i < n; i++) {
        const flags = uleb();
        const minPages = uleb();
        if (flags & 2) v.push("shared memory");
        if (flags & 4) v.push("memory64");
        if (minPages > maxMemoryPages) v.push(`memory initial ${minPages} pages > ${maxMemoryPages}`);
        if (flags & 1) {
          res.memoryMaxPages = uleb();
          if (res.memoryMaxPages > maxMemoryPages) v.push(`memory maximum ${res.memoryMaxPages} pages > ${maxMemoryPages}`);
        } else if (requireDeclaredMemoryMax && Number.isFinite(maxMemoryPages)) {
          v.push("memory has no declared maximum");
        }
      }
    } else if (id === 6) {
      const n = uleb();
      for (let i = 0; i < n; i++) {
        valtype(`global ${i}`);
        byte(); // mutability
        scanExpr(end, `global ${i} init`);
      }
    } else if (id === 7) {
      const n = uleb();
      for (let i = 0; i < n; i++) {
        const len = uleb();
        const name = new TextDecoder().decode(buf.subarray(p, p + len));
        p += len;
        const kind = byte();
        uleb();
        if (allowedExports.get(name) !== kind) v.push(`unexpected export ${name} (kind ${kind})`);
      }
    } else if (id === 8) {
      v.push("start section present");
    } else if (id === 10) {
      const n = uleb();
      res.functionCount = n;
      for (let i = 0; i < n; i++) {
        const bodySize = uleb();
        const bodyEnd = p + bodySize;
        const groups = uleb();
        for (let g = 0; g < groups; g++) {
          uleb();
          valtype(`function ${i} locals`);
        }
        scanExpr(bodyEnd, `function ${i}`);
        if (p !== bodyEnd) v.push(`function ${i}: body length mismatch`);
        p = bodyEnd;
      }
    } else if (id === 4 || id === 9) {
      // table / element: allowed by 1.0, only used for call_indirect; contents not scanned
    } else if (id === 13) v.push("tag section (exception handling)");
    p = end;
  }
  if (
    !sawMemorySection &&
    (mode === "codec" || mode === "verifier" || mode === "signer")
  ) {
    v.push("memory section is missing (module must declare linear memory)");
  }
  return res;
}
