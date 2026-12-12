// Check the complete reachable object set. A file count cannot detect a missing
// dependency hidden by a leftover object from a previous release.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { catalog, catalogText, prepareOfflineReader, release } from "../src/pack-catalog.ts";
import { MerkleObjectFetcher } from "../src/merkle-store.ts";
import { REPO_ROOT } from "../src/merkle-local.ts";

const site = process.argv.includes("--site");
const root = join(REPO_ROOT, site ? "web/dist" : "web/generated");
const wasm = readFileSync(join(root, "wasm/shc2-merkle-decode.wasm"));
if (site) assert.equal(readFileSync(join(root, "packs/releases", release + ".json"), "utf8"), catalogText);
for (const path of site ? ["packs", ".well-known/shc2-packs"] : ["packs/objects"]) {
  const localDir = join(root, path);
  const source = new MerkleObjectFetcher({
    localDir, mirrors: [], enableBrowserCache: false,
    fetchFn: async () => { throw Error("No network in installation test"); },
  });
  const reader = await prepareOfflineReader(catalog.packs.map((p) => p.name), wasm, source);
  const actual = readdirSync(localDir).filter((f) => f.endsWith(".bin")).sort();
  assert.deepEqual(actual, Array.from(reader.objects.keys(), (id) => id + ".bin").sort());
  console.log(path, reader.objects.size, "verified objects for", reader.release);
}
