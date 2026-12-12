// Probe linear memory growth due to lazy Pack resolution with a constant payload.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { REPO_ROOT } from "../../src/merkle-local.ts";
import { warm } from "./runtime.ts";
import { TARGETS } from "../rigidity/samples.ts";

const [label = "candidate", root = REPO_ROOT] = process.argv.slice(2);
const { rt, metadata } = await warm(root);
const read = (family: string) => ({ family, encoder: rt.encoder.memoryBytes, decoder: rt.decoder.memoryBytes });
const rows = [read("preload")];
const text = '{"bundle":{"resourceType":"Bundle","type":"collection"}}';
for (const { pack } of TARGETS) {
  const { bytes } = rt.encoder.encodeCard(text, { manifestHash: rt.manifestHashForDomain(pack) });
  const { text: out } = rt.decoder.decodeCardRaw(bytes);
  if (JSON.parse(out).bundle.type !== "collection") throw Error("Decode failed");
  rows.push(read(pack));
}
console.table(rows);
if (label !== "-")
  writeFileSync(
    join(REPO_ROOT, "measurements/proposal-bench", label + "-memory.json"),
    JSON.stringify({ encoder: metadata.encoder, decoder: metadata.decoder, rows }, null, 2) + "\n"
  );
