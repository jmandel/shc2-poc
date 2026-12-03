// Prints the size table for the samples: bun report.ts
import { buildBundle, encode } from "./encoder.ts";
import { SAMPLES } from "./sample.ts";
import { decodeWith, loadModule } from "./wasm.ts";

const wasm = await Bun.file(new URL("./menstrual-history.wasm", import.meta.url)).arrayBuffer();
const mod = loadModule(wasm);

async function deflateRaw(s: string): Promise<number> {
  const stream = new Blob([s]).stream().pipeThrough(new CompressionStream("deflate-raw"));
  return (await new Response(stream).arrayBuffer()).byteLength;
}

console.log(`wasm: ${wasm.byteLength} bytes`);
console.log("| sample | days logged | compact B | Bundle JSON B | deflate-raw B | entries | JSON/compact | deflate/compact | peak mem KiB | decode ms (median of 200, incl. instantiate) |");
console.log("|---|---|---|---|---|---|---|---|---|---|");
for (const [name, h] of Object.entries(SAMPLES)) {
  const bytes = encode(h);
  const r = decodeWith(mod, bytes);
  if (r.status !== 0 || r.text !== JSON.stringify(buildBundle(h))) throw new Error(`mismatch on ${name}`);
  const json = r.text;
  const def = await deflateRaw(json);
  const times: number[] = [];
  for (let i = 0; i < 200; i++) {
    const t0 = performance.now();
    decodeWith(mod, bytes);
    times.push(performance.now() - t0);
  }
  times.sort((a, b) => a - b);
  const entries = JSON.parse(json).entry.length;
  console.log(
    `| ${name} | ${h.days.length} | ${bytes.length} | ${json.length} | ${def} | ${entries} | ${(json.length / bytes.length).toFixed(0)}x | ${(def / bytes.length).toFixed(1)}x | ${r.memoryBytes / 1024} | ${times[100].toFixed(2)} |`,
  );
  if (process.argv.includes("--hex")) console.log(`  ${name}: ${Buffer.from(bytes).toString("hex")}`);
}
