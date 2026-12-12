// Run one intervention per process to bound WASM memory.
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { packMerkleCard } from "../../src/card.ts";
import { REPO_ROOT } from "../../src/merkle-local.ts";
import { parseLex, diffLex } from "../rigidity/json-lex.ts";
import { TARGETS } from "../rigidity/samples.ts";
import { corpus } from "./corpora.ts";
import { warm } from "./runtime.ts";

const [label = "candidate", root = REPO_ROOT, feature = "rank"] = process.argv.slice(2);
const { rt, metadata } = await warm(root);
const dir = join(REPO_ROOT, "measurements/proposal-bench");
const mode = feature === "rank-independent" ? "independent" : "samples";
const ref = JSON.parse(readFileSync(join(dir, label + "-" + mode + ".json"), "utf8"));
if (JSON.stringify(metadata) !== JSON.stringify(ref.metadata)) throw Error("Re-run samples with these assets");
let roots: Record<string, string> = {};
const rank = feature === "rank" || feature === "rank-independent";
if (!rank && feature !== "base") {
  const scratch = JSON.parse(
    execFileSync("python", [join(import.meta.dir, "ablate.py"), root, feature, ...Object.keys(metadata.manifests)], {
      encoding: "utf8",
      maxBuffer: 16 * 1024 * 1024,
    })
  );
  roots = scratch.roots;
  for (const hash of Object.values(metadata.manifests)) {
    if (!roots[hash]) throw Error("Missing intervention for manifest " + hash);
  }
  const objects = Object.values<string>(scratch.objects).map((b) => Buffer.from(b, "base64"));
  for (const codec of [rt.encoder, rt.decoder]) {
    codec.loadObjects(objects);
    codec.setA0Baseline(roots[rt.a0BaselineHash]);
  }
}
const rows: { family: string; name: string; sizes: Record<string, number> }[] = [];
for (const { family, name, text } of await corpus(mode)) {
  const sizes: Record<string, number> = {};
  const expected = parseLex(text);
  for (const pack of rank ? TARGETS.map((t) => t.pack) : [feature === "base" ? "a0-baseline" : family]) {
    const full = rt.manifestHashForDomain(pack);
    const manifestHash = full && (roots[full] ?? full);
    let bytes;
    try {
      bytes = rt.encoder.encodeCard(text, { manifestHash }).bytes;
    } catch (error) {
      console.error({ family, name, pack, feature });
      throw error;
    }
    const diff = diffLex(expected, parseLex(rt.decoder.decodeCardRaw(bytes).text));
    if (diff.length) throw Error(JSON.stringify({ family, name, pack, diff }));
    sizes[pack] = packMerkleCard(bytes).length;
  }
  const match = ref.rows.find((r: typeof rows[number]) => r.family === family && r.name === name);
  if (
    match.sha256 !== createHash("sha256").update(text).digest("hex") ||
    match.name !== name ||
    match.family !== family ||
    (rank && sizes[family] !== match.size)
  )
    throw Error("Mismatched inputs");
  rows.push({ family, name, sizes });
}
writeFileSync(join(dir, label + "-" + feature + ".json"), JSON.stringify(rows, null, 2) + "\n");
console.log(
  label,
  feature,
  rows.reduce((s, r) => s + Math.min(...Object.values(r.sizes)), 0)
);
