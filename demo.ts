// End to end for each synthetic sample: encode the model with the hash-addressed WASM codec,
// prefix the codec SHA-256 hash, turn the card into digits, draw the QR, scan it back with
// zbarimg, decode in WebAssembly, and compare the Bundle with the reference mapping.
//   bun demo.ts
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { normalize } from "./codecs/cycle-log/model-lib.ts";
import { SAMPLES } from "./codecs/cycle-log/sample.ts";
import { stringify, toBundle } from "./codecs/cycle-log/to-bundle.ts";
import { pack, parse } from "./src/card.ts";
import { encodeCodec, hex, runCodec, sha256 } from "./src/host.ts";
import { type QrCode } from "./src/qr.ts";
import { fromQrText, toQr, toQrText } from "./src/transport.ts";

const here = import.meta.dir;
const wasmBytes = new Uint8Array(readFileSync(join(here, "codecs/cycle-log/cycle-log.wasm")));
const wasmSha = await sha256(wasmBytes);
const compiled = await WebAssembly.compile(wasmBytes);
const scratch = join(here, ".scratch");
mkdirSync(scratch, { recursive: true });

function scan(qr: QrCode): string {
  const scale = 4, border = 4, side = (qr.size + 2 * border) * scale;
  const pixels = new Uint8Array(side * side).fill(255);
  qr.modules.forEach((row, y) => row.forEach((dark, x) => {
    if (dark) for (let dy = 0; dy < scale; dy++) pixels.fill(0, ((y + border) * scale + dy) * side + (x + border) * scale, ((y + border) * scale + dy) * side + (x + border + 1) * scale);
  }));
  const file = join(scratch, `qr-${process.pid}.pgm`);
  writeFileSync(file, Buffer.concat([Buffer.from(`P5\n${side} ${side}\n255\n`), pixels]));
  try { return execFileSync("zbarimg", ["--raw", "-q", "-Sdisable", "-Sqrcode.enable", file], { timeout: 20_000 }).toString().trim(); } finally { rmSync(file, { force: true }); }
}

console.log("| sample | Bundle entries | Bundle JSON (bytes) | card (bytes) | QR version at L | decode (ms) |\n|---|---|---|---|---|---|");
for (const sample of SAMPLES) {
  const expected = stringify(toBundle(sample.model));
  const encoded = await encodeCodec(compiled, JSON.stringify(normalize(sample.model)));
  const card = pack({ codec: { sha256: wasmSha }, input: encoded.bytes });
  const qr = toQr(card, { ecLevel: "L", maxVersion: 40 });
  const scanned = scan(qr);
  if (scanned !== toQrText(card)) throw new Error(`${sample.name}: scan mismatch`);
  const received = parse(fromQrText(scanned));
  const run = await runCodec(compiled, received.input);
  if (JSON.stringify(run.bundle) !== expected) throw new Error(`${sample.name}: decoded Bundle differs from the reference`);
  console.log(`| ${sample.name} | ${run.bundle.entry.length.toLocaleString("en-US")} | ${expected.length.toLocaleString("en-US")} | ${card.length.toLocaleString("en-US")} | ${qr.version} | ${run.milliseconds.toFixed(1)} |`);
}
console.log(`\nhash-addressed codec "cycle-log": ${wasmBytes.length.toLocaleString("en-US")} bytes, sha-256 ${hex(wasmSha)}`);
console.log("Every row was encoded, drawn as a QR, scanned with zbarimg, decoded in WebAssembly and compared byte for byte.");
rmSync(scratch, { recursive: true, force: true });
