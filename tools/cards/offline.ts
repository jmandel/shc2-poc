import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { catalog, catalogText, prepareOfflineReader, release } from "../../src/pack-catalog.ts";
import { MerkleObjectFetcher } from "../../src/merkle-store.ts";
import { MERKLE_CODEC_ID, parse } from "../../src/card.ts";
import { REPO_ROOT } from "../../src/merkle-local.ts";
import registry from "../../registry.json";

const [action, dir, ...args] = process.argv.slice(2);
function local(localDir: string) {
  return new MerkleObjectFetcher({
    mirrors: [],
    enableBrowserCache: false,
    localDir,
    fetchFn: async () => {
      throw Error("Network disabled");
    },
  });
}
async function main() {
  if (dir && action === "install") {
    const uses = args.length === 1 && args[0] === "all" ? Object.keys(catalog.uses) : [...new Set(args)];
    const source = local(join(REPO_ROOT, "web/generated/packs/objects"));
    const reader = await prepareOfflineReader(
      uses,
      readFileSync(join(REPO_ROOT, registry.merkle.decoderModule)),
      source,
    );
    mkdirSync(dir);
    mkdirSync(join(dir, "objects"));
    for (const [id, bytes] of reader.objects) writeFileSync(join(dir, "objects", id + ".bin"), bytes);
    writeFileSync(join(dir, "decoder.wasm"), reader.wasmBytes);
    writeFileSync(join(dir, "release.json"), catalogText);
    writeFileSync(join(dir, "selection.json"), JSON.stringify({ release, uses }, null, 2) + "\n");
    console.log({
      release,
      uses,
      objectCount: reader.objects.size,
      packBytes: reader.bytes,
      decoderBytes: reader.wasmBytes.length,
    });
    return;
  }
  if (dir && action === "decode" && args.length === 1) {
    const selection = JSON.parse(readFileSync(join(dir, "selection.json"), "utf8"));
    if (selection.release !== release || readFileSync(join(dir, "release.json"), "utf8") !== catalogText)
      throw Error("Reader and installed catalog releases differ");
    const reader = await prepareOfflineReader(
      selection.uses,
      readFileSync(join(dir, "decoder.wasm")),
      local(join(dir, "objects")),
    );
    // CLI accepts only unsigned cards. Authenticated readers check the envelope first.
    const card = parse(readFileSync(args[0]!));
    if (!("id" in card.codec) || card.codec.id !== MERKLE_CODEC_ID) throw Error("Expected an unsigned SH2 card");
    const result = await reader.decode(card.input);
    console.log(result.text);
    return;
  }
  throw Error("Usage: install NEW_DIRECTORY [all|USE...] or decode DIRECTORY UNSIGNED_CARD");
}
main().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
