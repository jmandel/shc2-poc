// One pass with one manifest for each input. Never choose between experimental encodings.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { warm } from "../runtime.ts";
import { corpus } from "../corpora.ts";
import { extras, digest } from "../next/inputs.ts";
import { parseLex, diffLex } from "../../rigidity/json-lex.ts";
import { packMerkleCard } from "../../../src/card.ts";
import { REPO_ROOT } from "../../../src/merkle-local.ts";
const [root, out, ...modes] = process.argv.slice(2) as [string, string, ...string[]];
const { rt, metadata } = await warm(root);
const rows = [];
for (const mode of modes) {
  const source = mode === "samples" || mode === "independent" ? await corpus(mode) : extras(mode);
  const pinned = new Map(
    readFileSync(join(REPO_ROOT, "measurements", "next", "base", mode + ".csv"), "utf8")
      .trim()
      .split("\n")
      .slice(1)
      .map((l) => {
        const [id, , sha, , size] = l.split(",");
        return [id, { sha, size: Number(size) }] as const;
      })
  );
  for await (const { family, name, text } of source) {
    const id = family + "/" + name;
    const ref = pinned.get(id);
    if (!ref || ref.sha !== digest(text)) throw Error("Unpaired input " + id);
    // The research priority is compact records and their immediate QR boundaries.
    if (
      process.env.PACK_PILOT
        ? !["bp-smbp", "growth-chart"].includes(family)
        : mode !== "samples" && ref.size > 2879
    )
      continue;
    const { bytes, breakdown: b } = rt.encoder.encodeCard(text, {
      manifestHash: rt.manifestHashForDomain(family),
    });
    const { text: decoded } = rt.decoder.decodeCardRaw(bytes);
    if (!b || diffLex(parseLex(text), parseLex(decoded)).length) throw Error("Round-trip mismatch " + id);
    rows.push({
      mode,
      id,
      family,
      sha: ref.sha,
      size: packMerkleCard(bytes).length,
      text: b.textBytes,
      hits: b.predictionHits,
      misses: b.predictionMisses,
      pred: b.predictionBits,
      escape: b.escapeBits,
    });
  }
}
writeFileSync(out, JSON.stringify({ metadata, rows }));
console.log(
  out,
  rows.length,
  rows.reduce((s, r) => s + r.size, 0),
  metadata.storeBytes
);
