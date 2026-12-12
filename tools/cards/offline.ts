import { readFileSync } from "node:fs";
import { join } from "node:path";
import { catalog, release } from "../../src/pack-catalog.ts";
import { install, openInstallation } from "./publication.ts";
import { MERKLE_CODEC_ID, parse } from "../../src/card.ts";
import { REPO_ROOT } from "../../src/merkle-local.ts";


const [action, dir, ...args] = process.argv.slice(2);
async function main() {
  if (dir && action === "install") {
    const uses = args.length === 1 && args[0] === "all" ? catalog.packs.map((p) => p.name) : [...new Set(args)];
    console.log(await install(dir, uses, catalog, join(REPO_ROOT, "web/generated/packs/objects")));
    return;
  }
  if (dir && action === "decode" && (args.length === 1 || args.length === 2)) {
    const reader = await openInstallation(dir, args[1] ?? release);
    // CLI accepts only unsigned cards. Authenticated readers check the envelope first.
    const card = parse(readFileSync(args[0]!));
    if (!("id" in card.codec) || card.codec.id !== MERKLE_CODEC_ID) throw Error("Expected an unsigned SH2 card");
    const result = await reader.decode(card.input);
    console.log(result.text);
    return;
  }
  throw Error("Usage: install NEW_DIRECTORY [all|USE...] or decode DIRECTORY UNSIGNED_CARD [RELEASE_SHA256]");
}
main().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
