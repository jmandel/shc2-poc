import { readFileSync, mkdirSync, writeFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { compileShape, profiles, proposeClosure, type Shape } from "../../src/card-shape.ts";
import { issue, preview } from "../../src/card-issuer.ts";
import { REPO_ROOT, getLocalMerkleRuntime, encodeLocalMerkle, decodeLocalMerkle } from "../../src/merkle-local.ts";
import { catalog, recommendedPack, release, selectPacks } from "../../src/pack-catalog.ts";
import { qrVersionForBytes } from "../../src/transport.ts";
import { diffLex, parseLex } from "../rigidity/json-lex.ts";

const [cmd, file, ...args] = process.argv.slice(2);
const read = (path: string) => readFileSync(path, "utf8");
const json = (path: string) => JSON.parse(read(path));
function load(path: string) {
  const text = read(path);
  const value = JSON.parse(text);
  const bundle = value.resourceType === "Bundle" ? value : value.bundle;
  if (bundle?.resourceType !== "Bundle" || !Array.isArray(bundle.entry)) throw Error("Expected a Bundle: " + path);
  return { bundle, text: value === bundle ? '{"bundle":' + text + "}" : text };
}

function publish(shape: Shape, dir: string) {
  compileShape(shape);
  mkdirSync(dir, { recursive: true });
  for (const sd of Object.values(profiles(shape))) {
    writeFileSync(join(dir, "StructureDefinition-" + sd.id + ".json"), JSON.stringify(sd, null, 2) + "\n");
  }
}

async function main() {
  if (cmd === "publish-all" && file) {
    const dir = join(REPO_ROOT, "cards");
    for (const f of readdirSync(dir)
      .filter((f) => f.endsWith(".json"))
      .sort())
      publish(json(join(dir, f)), file);
    return;
  }
  if (cmd === "draft" && file && args.length) {
    const core = json(file);
    if ("closure" in core) throw Error("Draft from a core file without an existing closure");
    const shape = { ...core, closure: proposeClosure(args.map((f) => load(f).bundle)) };
    compileShape(shape);
    console.log(JSON.stringify(shape, null, 2));
    return;
  }
  if (cmd === "publish" && file && args.length === 1) return publish(json(file), args[0]!);
  if (cmd === "thin" && file && args.length >= 3) {
    const [input, output, ...ids] = args;
    const shape: Shape = json(file);
    const { recipes } = await import("./recipes.ts");
    const steps = recipes[shape.id]?.flat() ?? [];
    const chosen = ids.map((id) => {
      const step = steps.find((s) => s.id === id);
      if (!step) throw Error("Unknown recipe " + id + " for " + shape.id);
      return step;
    });
    const { bundle, text } = load(input!);
    const doc = JSON.parse(text);
    if (diffLex(parseLex(text), parseLex(JSON.stringify(doc))).length)
      throw Error("This object-based recipe cannot preserve the input number spellings");
    const assess = compileShape(shape);
    if (assess(bundle).match !== "strict") throw Error("Lab recipes expect strict input");
    const candidate = preview(bundle, assess, chosen);
    const { changes, assessment, issues } = candidate;
    console.log(JSON.stringify({ changes, assessment, issues }, null, 2));
    if (issues.length || assessment.match === "neither") throw Error("Candidate failed review");
    const selected = { ...doc, bundle: candidate.bundle };
    writeFileSync(output!, JSON.stringify(selected, null, 2) + "\n", { flag: "wx", mode: 0o600 });
    return;
  }
  if ((cmd === "check" || cmd === "encode") && file && args.length >= 2) {
    const [mode, input, output, override] = args;
    if (mode !== "strict" && mode !== "open") throw Error("Expected strict or open");
    if (cmd === "encode" && !output) throw Error("Missing output path");
    const { text, bundle } = load(input!);
    const shape: Shape = json(file);
    const assess = compileShape(shape);
    const pack = override === "base" ? null : (override ?? recommendedPack(shape.id));
    // No transforms here. Use the original JSON for the encoder to preserve decimals.
    const { candidate, result } = await issue(bundle, assess, mode, [], async () => {
      if (cmd === "check") return;
      const runtime = await getLocalMerkleRuntime();
      if (runtime.a0BaselineHash !== catalog.base) throw Error("Installed Base Pack differs from catalog");
      const { cardRaw, manifestHash } = await encodeLocalMerkle(text, pack);
      const expected = pack ? catalog.packs.find((p) => p.name === pack)?.hash : null;
      if (expected !== undefined && manifestHash !== expected) throw Error("Installed Pack differs from catalog");
      const offline =
        !pack ||
        (Object.hasOwn(catalog.uses, shape.id) &&
          selectPacks([shape.id]).packs.some((p) => p.hash === manifestHash));
      const decoded = await decodeLocalMerkle(cardRaw);
      if (diffLex(parseLex(text), parseLex(decoded.text)).length) throw Error("Lossless check failed");
      writeFileSync(output!, cardRaw, { flag: "wx", mode: 0o600 });
      return {
        bytes: cardRaw.length,
        viewerL: qrVersionForBytes(cardRaw.length),
        pack: pack ?? "base",
        auth: "unsigned",
        offlineRelease: offline ? release : null,
      };
    });
    console.log(JSON.stringify({ ...candidate.assessment, ...result }, null, 2));
    return;
  }
  throw Error(
    "Usage: draft CORE.json EXAMPLE... | publish SHAPE.json DIR | publish-all DIR | thin SHAPE.json INPUT OUTPUT STEP... | check SHAPE.json strict|open INPUT | encode SHAPE.json strict|open INPUT OUTPUT [PACK]",
  );
}
main().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
