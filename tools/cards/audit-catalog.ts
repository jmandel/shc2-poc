import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { catalog, prepareOfflineReader, recommendedPack, release, selectPacks } from "../../src/pack-catalog.ts";
import { getLocalMerkleRuntime, encodeLocalMerkle, REPO_ROOT } from "../../src/merkle-local.ts";
import { TARGETS } from "../rigidity/samples.ts";
import { diffLex, parseLex } from "../rigidity/json-lex.ts";
import { qrVersionForBytes } from "../../src/transport.ts";

const runtime = await getLocalMerkleRuntime();
const rows = [];
const prepare = (uses: string[]) => prepareOfflineReader(uses, runtime.decodeWasmBytes, runtime.fetcher);
const base = await prepare([]);
const all = await prepare(catalog.packs.map((p) => p.name));
for (const target of TARGETS) {
  const generic = target.pack === "a0-baseline";
  const use = generic ? [] : [target.pack];
  const reader = generic ? base : await prepare(use);
  const supported = selectPacks(use);
  if (!generic && !supported.packs.some((p) => p.name === target.pack))
    throw Error("Missing support for " + target.pack);
  const cases = [];
  for (const sample of await target.samples()) {
    const text = JSON.stringify({ bundle: sample.bundle, shlink: sample.shlink });
    const selected = await encodeLocalMerkle(text, target.pack);
    const plain = generic ? selected : await encodeLocalMerkle(text, null);
    for (const encoded of new Set([plain, selected])) {
      const decoded = await reader.decode(encoded.bytes);
      if (decoded.telemetry.networkFetches || diffLex(parseLex(text), parseLex(decoded.text)).length)
        throw Error("Offline round trip failed: " + sample.name);
    }
    const version = (n: number) => qrVersionForBytes(n + 40) ?? 41;
    cases.push({
      name: sample.name,
      bytes: selected.cardRaw.length,
      baseBytes: plain.cardRaw.length,
      qrDifference: version(selected.cardRaw.length) - version(plain.cardRaw.length),
    });
  }
  const row = {
    use: target.source,
    pack: target.pack,
    preferred: recommendedPack(target.source),
    installedBytes: reader.bytes,
    objects: reader.objects.size,
    cases,
  };
  rows.push(row);
  console.log(
    target.pack,
    reader.bytes,
    cases.length,
    "offline",
    cases.filter((c) => c.bytes > c.baseBytes).length,
    "larger than Base",
  );
}
writeFileSync(
  join(REPO_ROOT, "measurements/pack-catalog.json"),
  JSON.stringify(
    {
      release,
      decoderBytes: runtime.decodeWasmBytes.length,
      baseBytes: base.bytes,
      allBytes: all.bytes,
      allObjects: all.objects.size,
      rows,
    },
    null,
    2,
  ) + "\n",
);
