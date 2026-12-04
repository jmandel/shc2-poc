// node-decode.mjs — decodes cards with Node's V8 (a second engine for the
// determinism test). Reads JSON {module, cards: [hex...]} on stdin and prints
// JSON [{status, sha256, length}] in the same order. Zero dependencies.
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";

const input = JSON.parse(readFileSync(0, "utf8"));
const mod = new WebAssembly.Module(readFileSync(input.module));
if (WebAssembly.Module.imports(mod).length) throw new Error("codec declares imports");
const out = [];
for (const hex of input.cards) {
  const card = Buffer.from(hex, "hex");
  const ex = new WebAssembly.Instance(mod, {}).exports;
  const ptr = ex.shc_alloc(card.length) >>> 0;
  new Uint8Array(ex.memory.buffer, ptr, card.length).set(card);
  const rec = ex.shc_decode(ptr, card.length) >>> 0;
  const dv = new DataView(ex.memory.buffer);
  const status = dv.getInt32(rec, true), p = dv.getUint32(rec + 4, true), n = dv.getUint32(rec + 8, true);
  const bytes = new Uint8Array(ex.memory.buffer, p, n);
  out.push({ status, length: n, sha256: createHash("sha256").update(bytes).digest("hex") });
}
process.stdout.write(JSON.stringify(out));
