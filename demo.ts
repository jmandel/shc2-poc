// End to end for each synthetic persona: encode the model with the codec, prefix the codec id,
// turn the card into digits, draw the QR, scan it back with zbarimg, look the codec up, run it,
// and compare the Bundle with the reference mapping.
//   bun demo.ts
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { encodeModel, load } from "./codecs/cycle-year/codec-host.ts";
import { normalize } from "./codecs/cycle-year/model.ts";
import { SAMPLES } from "./codecs/cycle-year/sample.ts";
import { stringify, toBundle } from "./codecs/cycle-year/to-bundle.ts";
import { pack, parse } from "./src/card.ts";
import { runCodec } from "./src/host.ts";
import { type QrCode } from "./src/qr.ts";
import { loadRegistry, resolve } from "./src/registry.ts";
import { fromQrText, toQr, toQrText } from "./src/transport.ts";

const here = import.meta.dir;
const registry = await loadRegistry(here);
const codec = registry.find((c) => c.name === "cycle-year")!;
const encoder = await load();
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

console.log("| persona | Bundle entries | Bundle JSON (bytes) | card (bytes) | QR version at L | decode (ms) |\n|---|---|---|---|---|---|");
for (const sample of SAMPLES) {
  const expected = stringify(toBundle(sample.model));
  const encoded = encodeModel(encoder, JSON.stringify(normalize(sample.model)));
  if (encoded.status !== 0) throw new Error(`${sample.name}: encoder refused: ${encoded.text}`);
  const card = pack({ codec: { id: codec.id }, input: encoded.bytes });
  const qr = toQr(card, { ecLevel: "L", maxVersion: 40 });
  const scanned = scan(qr);
  if (scanned !== toQrText(card)) throw new Error(`${sample.name}: scan mismatch`);
  const received = parse(fromQrText(scanned));
  const run = await runCodec((await resolve(registry, received.codec)).wasm, received.input);
  if (JSON.stringify(run.bundle) !== expected) throw new Error(`${sample.name}: decoded Bundle differs from the reference`);
  console.log(`| ${sample.name} | ${run.bundle.entry.length.toLocaleString("en-US")} | ${expected.length.toLocaleString("en-US")} | ${card.length.toLocaleString("en-US")} | ${qr.version} | ${run.milliseconds.toFixed(1)} |`);
}
console.log(`\ncodec ${codec.id} "${codec.name}": ${codec.wasm.length.toLocaleString("en-US")} bytes, sha-256 ${codec.sha256}`);
console.log("Every row was encoded, drawn as a QR, scanned with zbarimg, decoded in WebAssembly and compared byte for byte.");
rmSync(scratch, { recursive: true, force: true });
