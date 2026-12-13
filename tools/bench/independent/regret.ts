// This exhaustive choice experiment is isolated from the single-call issuer.
import { readFileSync, writeFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { join } from "node:path";
import { packMerkleCard } from "../../../src/card.ts";
import { TARGETS } from "../../rigidity/samples.ts";
import { parseLex, diffLex } from "../../rigidity/json-lex.ts";
import { corpus } from "../corpora.ts";
import { digest, extras } from "./inputs.ts";
import { warm } from "../runtime.ts";
const [root, dir] = process.argv.slice(2) as [string, string];
const { rt, metadata } = await warm(root);
if (!isDeepStrictEqual(metadata, JSON.parse(readFileSync(join(dir, "assets.json"), "utf8"))))
  throw Error("Results refer to a different build");
const rows = [];
for (const suite of ["samples", "independent", "withheld", "traces"]) {
  const records = suite === "samples" || suite === "independent" ? await corpus(suite) : await extras(suite);
  let count = 0;
  for await (const { family, name, text } of records) {
    count++;
    const sizes: Record<string, number> = {};
    const expected = parseLex(text);
    for (const { pack } of TARGETS) {
      const { bytes } = rt.encoder.encodeCard(text, { manifestHash: rt.manifestHashForDomain(pack) });
      if (diffLex(expected, parseLex(rt.decoder.decodeCardRaw(bytes).text)).length)
        throw Error("Round-trip failure " + suite + " " + pack + " " + name);
      sizes[pack] = packMerkleCard(bytes).length;
    }
    rows.push({ suite, id: family + "/" + name, family, sha: digest(text), sizes });
  }
  console.log("All Pack choices verified", suite, count);
}
writeFileSync(join(dir, "rank.json"), "[\n" + rows.map((r) => JSON.stringify(r)).join(",\n") + "\n]\n");
