// Size report for fhir-deflate and fhir-deflate-dict over the corpus.
//   bun report.ts
// QR versions assume the carried bytes are [1-byte codec id][format byte 0x01][DEFLATE stream],
// in numeric mode (7 bytes -> 17 digits) behind the 6-character byte-mode prefix "shc2:/".

import { toQr } from "../../src/transport.ts";
import { loadCorpus } from "../fhir-deflate/corpus.ts";
import { deflateRaw } from "../fhir-deflate/deflate.ts";
import { platformDeflate, pythonDeflate } from "../fhir-deflate/testlib.ts";

const dict = new Uint8Array(await Bun.file(new URL("./dict.bin", import.meta.url)).arrayBuffer());
const corpus = await loadCorpus();

function qr(deflated: number): string {
  const bytes = new Uint8Array(deflated + 2); // codec id + format byte + stream (content irrelevant to size)
  const v = (ec: "L" | "M") => { try { return String(toQr(bytes, { ecLevel: ec, maxVersion: 40 }).version); } catch { return "-"; } };
  return `${v("L")}/${v("M")}`;
}

const pyPlain = pythonDeflate(corpus.map((f) => f.bytes));
const pyDict = pythonDeflate(corpus.map((f) => f.bytes), dict);

const rows: string[][] = [["file", "role", "JSON", "CS", "zlib-9", "ts", "ts+dict", "zlib-9+dict", "QR L/M: CS", "zlib-9", "ts+dict", "zlib-9+dict"]];
for (const [i, f] of corpus.entries()) {
  const cs = (await platformDeflate(f.bytes)).length;
  const z = pyPlain?.[i]?.length ?? NaN;
  const ts = deflateRaw(f.bytes).length;
  const tsd = deflateRaw(f.bytes, { dict }).length;
  const zd = pyDict?.[i]?.length ?? NaN;
  rows.push([f.name.replace(/-fhirBundle\.json|\.json/, ""), f.role, ...[f.bytes.length, cs, z, ts, tsd, zd].map(String), qr(cs), qr(z), qr(tsd), qr(zd)]);
}
const w = rows[0]!.map((_, c) => Math.max(...rows.map((r) => r[c]!.length)));
for (const r of rows) console.log(`| ${r.map((x, c) => x.padEnd(w[c]!)).join(" | ")} |`);

for (const name of ["../fhir-deflate/fhir-deflate.wasm", "./fhir-deflate-dict.wasm"]) {
  const b = new Uint8Array(await Bun.file(new URL(name, import.meta.url)).arrayBuffer());
  const sha = Buffer.from(new Bun.CryptoHasher("sha256").update(b).digest()).toString("base64url");
  console.log(`${name.split("/").pop()}: ${b.length} bytes, sha256 ${sha}`);
}
const dsha = Buffer.from(new Bun.CryptoHasher("sha256").update(dict).digest()).toString("base64url");
console.log(`dict.bin: ${dict.length} bytes, sha256 ${dsha}`);
