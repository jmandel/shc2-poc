// End to end for each sample year: encode, prefix the codec id, turn into digits, draw the QR, scan
// it back with zbarimg, look the codec up, run it, and compare the Bundle with one built separately.
//   bun demo.ts
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { buildBundle, encode } from "./codecs/menstrual-history/encoder.ts";
import { SAMPLES } from "./codecs/menstrual-history/sample.ts";
import { type QrCode } from "./src/qr.ts";
import { pack, parse } from "./src/card.ts";
import { CodecError, runCodec } from "./src/host.ts";
import { loadRegistry, resolve } from "./src/registry.ts";
import { SCHEME, fromQrText, toQr, toQrText } from "./src/transport.ts";

const here = import.meta.dir;
const registry = await loadRegistry(here);
const scratch = join(here, ".scratch");
mkdirSync(scratch, { recursive: true });

function scan(qr: QrCode): string {
  const scale = 6, border = 4, side = (qr.size + 2 * border) * scale;
  const pixels = new Uint8Array(side * side).fill(255);
  qr.modules.forEach((row, y) => row.forEach((dark, x) => {
    if (dark) for (let dy = 0; dy < scale; dy++) pixels.fill(0, ((y + border) * scale + dy) * side + (x + border) * scale, ((y + border) * scale + dy) * side + (x + border + 1) * scale);
  }));
  const file = join(scratch, `qr-${process.pid}.pgm`);
  writeFileSync(file, Buffer.concat([Buffer.from(`P5\n${side} ${side}\n255\n`), pixels]));
  try { return execFileSync("zbarimg", ["--raw", "-q", "-Sdisable", "-Sqrcode.enable", file], { timeout: 10_000 }).toString().trim(); } finally { rmSync(file, { force: true }); }
}

/** Everything a receiving app does with the text a scanner hands it. */
async function receive(text: string) {
  const card = parse(fromQrText(text));
  const codec = await resolve(registry, card.codec);
  return { codec, run: await runCodec(codec.wasm, card.input) };
}

const version = (bytes: Uint8Array, ecLevel: "L" | "M" | "Q") => { try { return `V${toQr(bytes, { ecLevel, maxVersion: 40 }).version}`; } catch { return "none"; } };
const deflate = async (text: string) => new Uint8Array(await new Response(new Blob([text]).stream().pipeThrough(new CompressionStream("deflate-raw"))).arrayBuffer());

const rows: string[] = [];
for (const [name, history] of Object.entries(SAMPLES)) {
  const input = encode(history);
  const expected = JSON.stringify(buildBundle(history));
  const card = pack({ codec: { id: 1 }, input });
  const qr = toQr(card, { ecLevel: "M", maxVersion: 40 });
  const scanned = scan(qr);
  if (scanned !== toQrText(card)) throw new Error(`${name}: scan mismatch`);
  const { codec, run } = await receive(scanned);
  if (JSON.stringify(run.bundle) !== expected) throw new Error(`${name}: bundle mismatch`);
  if (name === "regular") console.log(`regular year: ${input.length} bytes of data + 1 byte codec id = ${card.length} bytes -> "${scanned.slice(0, 24)}…" (${scanned.length} characters) -> QR Version ${qr.version} at level M (${qr.size} modules a side) -> scanned -> codec ${codec.id} "${codec.name}" in ${run.milliseconds.toFixed(1)} ms -> Bundle with ${run.bundle.entry.length} entries, ${run.outputBytes.toLocaleString("en-US")} bytes of JSON\n`);
  // The same Bundle through a general-purpose codec in the same transport: codec id, format byte, DEFLATE.
  const generic = new Uint8Array([2, 1, ...(await deflate(expected))]);
  rows.push(`| ${name} | ${run.bundle.entry.length} | ${expected.length.toLocaleString("en-US")} | ${card.length} | ${version(card, "L")} / ${version(card, "M")} / ${version(card, "Q")} | ${generic.length.toLocaleString("en-US")} | ${version(generic, "L")} / ${version(generic, "M")} / ${version(generic, "Q")} |`);
}
console.log("| sample year | Bundle entries | Bundle JSON (bytes) | dense card (bytes) | QR version at L / M / Q | same Bundle, DEFLATE (bytes) | QR version at L / M / Q |\n|---|---|---|---|---|---|---|");
console.log(rows.join("\n"));
console.log(`\ncodec 1: ${registry[0]!.wasm.length} bytes, sha-256 ${registry[0]!.sha256}. Prefix "${SCHEME}". "none" means no QR version holds it.`);

const outcome = async (label: string, bytes: Uint8Array) =>
  console.log(`  ${label}: ${await receive(toQrText(bytes)).then(() => "accepted", (e) => `refused (${e instanceof CodecError ? e.status + ": " : ""}${(e as Error).message})`)}`);
console.log("\nBad input:");
const good = pack({ codec: { id: 1 }, input: encode(SAMPLES.regular!) });
await outcome("truncated card", good.slice(0, 20));
await outcome("random bytes for codec 1", Uint8Array.from([1, ...crypto.getRandomValues(new Uint8Array(40))]));
await outcome("a future version of the codec's format", Uint8Array.from([1, 2, ...good.slice(2)]));
await outcome("unknown codec id 9", Uint8Array.from([9, 1, 2, 3]));
rmSync(scratch, { recursive: true, force: true });
