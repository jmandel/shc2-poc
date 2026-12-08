/**
 * wasm-count.ts — counts executed WebAssembly instructions (CODEC-ABI.md: "at most
 * 100 million WebAssembly instructions", checked at registration).
 *
 * `instrument(bytes)` returns a module in which every instruction of every
 * function body is preceded by `global.get $n; i64.const 1; i64.add; global.set $n`
 * on a new mutable i64 global exported as `__icount`. Reading it after a call gives
 * the exact number of instructions the original module executed (each `end`,
 * `else`, branch and call counts as one). Zero dependencies; handles the opcode
 * set the ABI permits (it throws on anything else).
 */

function leb(n: number): number[] {
  const out: number[] = [];
  do {
    let b = n & 0x7f;
    n = Math.floor(n / 128);
    if (n) b |= 0x80;
    out.push(b);
  } while (n);
  return out;
}

export function instrument(buf: Uint8Array, perFunction = false): Uint8Array {
  let p = 0;
  const uleb = () => {
    let r = 0, s = 0, b;
    do { b = buf[p++]; r += (b & 0x7f) * 2 ** s; s += 7; } while (b & 0x80);
    return r;
  };
  const sleb = () => { let b; do b = buf[p++]; while (b & 0x80); };
  if (buf[0] !== 0 || buf[1] !== 0x61) throw new Error("not wasm");
  p = 8;
  const sections: { id: number; body: Uint8Array }[] = [];
  let nGlobals = 0;
  while (p < buf.length) {
    const id = buf[p++];
    const size = uleb();
    sections.push({ id, body: buf.subarray(p, p + size) });
    if (id === 6) { const save = p; nGlobals = uleb(); p = save; }
    if (id === 2) { const save = p; if (uleb() !== 0) throw new Error("module has imports"); p = save; }
    p += size;
  }
  const G = leb(nGlobals);
  const inc = [0x23, ...G, 0x42, 0x01, 0x7c, 0x24, ...G];
  let nFuncs = 0;
  for (const s of sections) if (s.id === 10) { buf = s.body; p = 0; nFuncs = uleb(); }
  const nNew = perFunction ? nFuncs : 1;
  const newGlobals: number[] = [];
  for (let i = 0; i < nNew; i++) newGlobals.push(0x7e, 0x01, 0x42, 0x00, 0x0b);

  const out: number[] = [0, 0x61, 0x73, 0x6d, 1, 0, 0, 0];
  const emit = (id: number, body: number[] | Uint8Array) => { out.push(id, ...leb(body.length)); for (const b of body) out.push(b); };
  let haveGlobal = false;
  for (const s of sections) {
    if (s.id === 6) {
      // append (global (mut i64) (i64.const 0))
      buf = s.body; p = 0; const n = uleb();
      emit(6, [...leb(n + nNew), ...s.body.subarray(p), ...newGlobals]);
      haveGlobal = true;
    } else if (s.id === 7) {
      if (!haveGlobal) { emit(6, [...leb(nNew), ...newGlobals]); haveGlobal = true; }
      buf = s.body; p = 0; const n = uleb();
      const ex: number[] = [];
      for (let i = 0; i < nNew; i++) {
        const name = new TextEncoder().encode(perFunction ? `__f${i}` : "__icount");
        ex.push(...leb(name.length), ...name, 0x03, ...leb(nGlobals + i));
      }
      emit(7, [...leb(n + nNew), ...s.body.subarray(p), ...ex]);
    } else if (s.id === 10) {
      buf = s.body; p = 0;
      const n = uleb();
      const bodies: number[] = [...leb(n)];
      for (let f = 0; f < n; f++) {
        const size = uleb();
        const end = p + size;
        const start = p;
        const groups = uleb();
        for (let g = 0; g < groups; g++) { uleb(); p++; }
        const nb: number[] = [...buf.subarray(start, p)];
        const GF = perFunction ? leb(nGlobals + f) : G;
        const incF = [0x23, ...GF, 0x42, 0x01, 0x7c, 0x24, ...GF];
        while (p < end) {
          const at = p;
          const op = buf[p++];
          if (op === 0x02 || op === 0x03 || op === 0x04) { const bt = buf[p]; if (bt === 0x40 || (bt >= 0x6f && bt <= 0x7f)) p++; else sleb(); }
          else if (op === 0x0c || op === 0x0d || op === 0x10 || (op >= 0x20 && op <= 0x24)) uleb();
          else if (op === 0x0e) { const k = uleb(); for (let i = 0; i <= k; i++) uleb(); }
          else if (op === 0x11) { uleb(); uleb(); }
          else if (op >= 0x28 && op <= 0x3e) { uleb(); uleb(); }
          else if (op === 0x3f || op === 0x40) p++;
          else if (op === 0x41 || op === 0x42) sleb();
          else if (op === 0x43) p += 4;
          else if (op === 0x44) p += 8;
          else if (op === 0x00 || op === 0x01 || op === 0x05 || op === 0x0b || op === 0x0f || op === 0x1a || op === 0x1b) {}
          else if (op >= 0x45 && op <= 0xc4) {}
          else if (op === 0xfc) { const sub = uleb(); if (sub === 8) { uleb(); p++; } else if (sub === 9 || sub === 13) uleb(); else if (sub === 10) p += 2; else if (sub === 11) p++; else if (sub === 12 || sub === 14) { uleb(); uleb(); } else throw new Error(`0xfc ${sub}`); }
          else throw new Error(`opcode 0x${op.toString(16)}`);
          nb.push(...incF, ...buf.subarray(at, p));
        }
        bodies.push(...leb(nb.length), ...nb);
      }
      emit(10, bodies);
    } else {
      emit(s.id, s.body);
    }
  }
  return new Uint8Array(out);
}
