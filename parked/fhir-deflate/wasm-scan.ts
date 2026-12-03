// Static checks of a codec module against ABI v0.1, by parsing the binary.
//
// Covers: header; every section id and order of appearance; the type section
// (no f32/f64/v128/reference value types in any signature); the import section
// (must be absent or empty); the memory section (exactly one memory, not
// shared, not 64-bit, declared maximum present and <= 256 pages); the global
// section (value types and constant initialisers); no start section; the code
// section, where every function body is decoded instruction by instruction
// with its immediates, so every opcode in the module is seen. Any opcode
// outside "WebAssembly 1.0 integer instructions + sign-extension + bulk-memory
// memory ops (0xFC 8..11) + multi-value block types" is rejected: all float
// opcodes (loads/stores, consts, comparisons, arithmetic, conversions,
// reinterprets, saturating truncations 0xFC 0..7), the SIMD prefix 0xFD, the
// threads/atomics prefix 0xFE, reference-type and table instructions, typed
// select, tail calls, exceptions, GC. Element and data segments are skipped
// unparsed (their offset expressions are constants executed at instantiation).
// Custom sections are skipped.

export interface ScanResult {
  sections: number[];
  functions: number;
  instructions: number;
  memory: { min: number; max: number };
  exports: Record<string, number>;
}

class Reader {
  constructor(public b: Uint8Array, public p = 0, public end = b.length) {}
  byte(): number {
    if (this.p >= this.end) throw new Error("unexpected end");
    return this.b[this.p++]!;
  }
  u32(): number {
    let v = 0, shift = 0;
    for (;;) {
      const c = this.byte();
      v += (c & 0x7f) * 2 ** shift;
      if (!(c & 0x80)) break;
      shift += 7;
      if (shift > 28) throw new Error("LEB too long");
    }
    if (v > 0xffffffff) throw new Error("u32 out of range");
    return v;
  }
  sleb(maxBits: number): bigint {
    let v = 0n, shift = 0n, c: number;
    do {
      c = this.byte();
      v |= BigInt(c & 0x7f) << shift;
      shift += 7n;
      if (shift > BigInt(maxBits + 7)) throw new Error("SLEB too long");
    } while (c & 0x80);
    if (c & 0x40) v -= 1n << shift;
    return v;
  }
  skip(n: number) {
    if (this.p + n > this.end) throw new Error("unexpected end");
    this.p += n;
  }
}

const INT_VALTYPES = new Set([0x7f, 0x7e]); // i32, i64

function valtype(t: number, where: string) {
  if (!INT_VALTYPES.has(t)) throw new Error(`forbidden value type 0x${t.toString(16)} in ${where}`);
}

function isFloatOpcode(op: number): boolean {
  return (
    op === 0x2a || op === 0x2b || op === 0x38 || op === 0x39 || // f32/f64 load/store
    op === 0x43 || op === 0x44 || // f32/f64 const
    (op >= 0x5b && op <= 0x66) || // float comparisons
    (op >= 0x8b && op <= 0xa6) || // float arithmetic
    (op >= 0xa8 && op <= 0xab) || // i32.trunc_f*
    (op >= 0xae && op <= 0xbf) // i64.trunc_f*, convert, demote, promote, reinterpret
  );
}

/** Decode one expression up to its final `end`; returns the instruction count. */
function scanExpr(r: Reader, ntypes: number, where: string): number {
  let depth = 1, count = 0;
  while (depth > 0) {
    const at = r.p;
    const op = r.byte();
    count++;
    const bad = (why: string) => new Error(`${where}: ${why} (opcode 0x${op.toString(16)} at byte ${at})`);
    if (isFloatOpcode(op)) throw bad("floating-point instruction");
    if (op === 0xfd) throw bad("SIMD prefix");
    if (op === 0xfe) throw bad("threads/atomics prefix");
    switch (true) {
      case op === 0x00 || op === 0x01 || op === 0x0f || op === 0x1a || op === 0x1b:
        break; // unreachable nop return drop select
      case op === 0x02 || op === 0x03 || op === 0x04: {
        const t = r.b[r.p];
        if (t === 0x40) r.p++;
        else if (t !== undefined && t >= 0x40 && t < 0x80) { r.p++; valtype(t, where); }
        else { const idx = r.sleb(33); if (idx < 0n || idx >= BigInt(ntypes)) throw bad("bad block type index"); }
        depth++;
        break;
      }
      case op === 0x05: break; // else
      case op === 0x0b: depth--; break; // end
      case op === 0x0c || op === 0x0d: r.u32(); break; // br, br_if
      case op === 0x0e: { const n = r.u32(); for (let i = 0; i <= n; i++) r.u32(); break; } // br_table
      case op === 0x10: r.u32(); break; // call
      case op === 0x11: { r.u32(); if (r.byte() !== 0) throw bad("call_indirect table != 0"); break; }
      case op >= 0x20 && op <= 0x24: r.u32(); break; // local/global get/set/tee
      case op >= 0x28 && op <= 0x3e: r.u32(); r.u32(); break; // integer loads/stores: memarg
      case op === 0x3f || op === 0x40: if (r.byte() !== 0) throw bad("memory index != 0"); break;
      case op === 0x41: r.sleb(32); break;
      case op === 0x42: r.sleb(64); break;
      case op >= 0x45 && op <= 0x5a: break; // integer comparisons
      case op >= 0x67 && op <= 0x8a: break; // integer arithmetic
      case op === 0xa7 || op === 0xac || op === 0xad: break; // wrap, extend_i32_s/u
      case op >= 0xc0 && op <= 0xc4: break; // sign-extension
      case op === 0xfc: {
        const sub = r.u32();
        if (sub === 8) { r.u32(); if (r.byte() !== 0) throw bad("memory.init mem != 0"); }
        else if (sub === 9) r.u32();
        else if (sub === 10) { if (r.byte() !== 0 || r.byte() !== 0) throw bad("memory.copy mem != 0"); }
        else if (sub === 11) { if (r.byte() !== 0) throw bad("memory.fill mem != 0"); }
        else throw bad(`0xFC sub-opcode ${sub} (saturating float truncation or table op)`);
        break;
      }
      default:
        throw bad("opcode outside the allowed set");
    }
  }
  return count;
}

export function scanModule(bytes: Uint8Array): ScanResult {
  const r = new Reader(bytes);
  const magic = [0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00];
  for (const m of magic) if (r.byte() !== m) throw new Error("not a wasm 1.0 module");
  const sections: number[] = [];
  let ntypes = 0, nfuncs = 0, instructions = 0;
  let memory: ScanResult["memory"] | undefined;
  const exports: Record<string, number> = {};
  let lastId = 0;
  const ORDER = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 12, 10, 11]; // datacount sits before code
  while (r.p < r.end) {
    const id = r.byte();
    const size = r.u32();
    const s = new Reader(bytes, r.p, r.p + size);
    if (s.end > bytes.length) throw new Error("section overruns module");
    r.p = s.end;
    sections.push(id);
    if (id !== 0) {
      if (!ORDER.includes(id)) throw new Error(`unknown section ${id}`);
      if (ORDER.indexOf(id) <= ORDER.indexOf(lastId) && lastId !== 0) throw new Error(`section ${id} out of order`);
      lastId = id;
    }
    switch (id) {
      case 0: break;
      case 1: {
        ntypes = s.u32();
        for (let i = 0; i < ntypes; i++) {
          if (s.byte() !== 0x60) throw new Error("bad func type");
          for (let k = 0; k < 2; k++) { const n = s.u32(); for (let j = 0; j < n; j++) valtype(s.byte(), `type ${i}`); }
        }
        break;
      }
      case 2: if (s.u32() !== 0) throw new Error("module has imports"); break;
      case 3: nfuncs = s.u32(); for (let i = 0; i < nfuncs; i++) s.u32(); break;
      case 4: break; // table (funcref, for call_indirect): limits only
      case 5: {
        if (s.u32() !== 1) throw new Error("expected exactly one memory");
        const flags = s.byte();
        if (flags !== 0x01) throw new Error(`memory limits flags 0x${flags.toString(16)}: need a declared maximum, unshared, 32-bit`);
        memory = { min: s.u32(), max: s.u32() };
        if (memory.max > 256) throw new Error(`memory maximum ${memory.max} pages > 256`);
        break;
      }
      case 6: {
        const n = s.u32();
        for (let i = 0; i < n; i++) { valtype(s.byte(), `global ${i}`); s.byte(); instructions += scanExpr(s, ntypes, `global ${i} init`); }
        break;
      }
      case 7: {
        const n = s.u32();
        for (let i = 0; i < n; i++) {
          const len = s.u32();
          const name = new TextDecoder().decode(bytes.subarray(s.p, s.p + len));
          s.skip(len);
          exports[name] = s.byte();
          s.u32();
        }
        break;
      }
      case 8: throw new Error("module has a start section");
      case 9: case 11: case 12: break;
      case 10: {
        const n = s.u32();
        if (n !== nfuncs) throw new Error("code/function count mismatch");
        for (let i = 0; i < n; i++) {
          const len = s.u32();
          const f = new Reader(bytes, s.p, s.p + len);
          s.skip(len);
          const groups = f.u32();
          for (let g = 0; g < groups; g++) { f.u32(); valtype(f.byte(), `locals of func ${i}`); }
          instructions += scanExpr(f, ntypes, `func ${i}`);
          if (f.p !== f.end) throw new Error(`func ${i}: trailing bytes after body`);
        }
        break;
      }
    }
  }
  if (!memory) throw new Error("no memory section");
  return { sections, functions: nfuncs, instructions, memory, exports };
}
