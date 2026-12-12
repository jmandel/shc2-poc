import { cycleOrderId } from "../../codecs/cycle-log/order.ts";
import { publishProfiles, publishShape } from "./publication.ts";
import { readFileSync, writeFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { compileShape, proposeClosure, type Shape } from "../../src/card-shape.ts";
import { declareProfile } from "./declaration.ts";
import { parseDecodedOutput } from "../../src/host.ts";
import { GENERIC, reviewSelection } from "./selection.ts";
import { writeLex } from "../../src/bundle-json.ts";
import {
  REPO_ROOT,
  getLocalMerkleRuntime,
  encodeLocalMerkle,
  decodeLocalMerkle,
} from "../../src/merkle-local.ts";
import { BASE, issuerPack, packFor } from "./release.ts";
import { qrVersionForBytes } from "../../src/transport.ts";
import { diffLex, parseLex } from "../rigidity/json-lex.ts";

const [cmd, file, ...args] = process.argv.slice(2);
const read = (path: string) => readFileSync(path, "utf8");
const json = (path: string) => JSON.parse(read(path));
function load(path: string, allowLink = false) {
  const text = read(path);
  const value = JSON.parse(text);
  const bundle = value.resourceType === "Bundle" ? value : value.bundle;
  if (allowLink && !bundle && value.shlink) {
    parseLex(text);
    const { shlink } = parseDecodedOutput(text);
    if (!shlink || !/^[A-Za-z0-9_-]{43}$/.test(shlink.key)) throw Error("Expected an unpadded 32-byte key");
    return { bundle: undefined, text };
  }
  if (bundle?.resourceType !== "Bundle") throw Error("Expected a Bundle: " + path);
  return { bundle, text: value === bundle ? '{"bundle":' + text + "}" : text };
}

async function main() {
  if (cmd === "compact-ips" && file && (args.length === 2 || args.length === 3)) {
    const [output, step, option] = args;
    if (option !== undefined && option !== "--clear-profiles") throw Error("Unknown option " + option);
    const { compactIps } = await import("./compact-ips.ts");
    const { text, report } = compactIps(read(file), step!, option === "--clear-profiles");
    if (output !== "--preview") writeFileSync(output!, text + "\n", { flag: "wx", mode: 0o600 });
    console.log(JSON.stringify(report, null, 2));
    return;
  }
  if (cmd === "publish-all" && file) {
    const dir = join(REPO_ROOT, "cards");
    for (const f of readdirSync(dir)
      .filter((f) => f.endsWith(".json"))
      .sort())
      publishProfiles(json(join(dir, f)), file);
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
  if (cmd === "publish" && file && args.length === 1) return publishShape(json(file), args[0]!);
  if ((cmd === "order" || cmd === "thin") && file && args.length >= 3) {
    const [input, output, ...ids] = args;
    const shape: Shape = json(file);
    const { text } = load(input!);
    const doc = parseLex(text);
    if (doc.k !== "obj" || [...doc.v.keys()].some((k) => k !== "bundle" && k !== "shlink"))
      throw Error("Expected an unsigned Bundle or Bundle with link");
    const policy = { cardUse: shape.id, assess: compileShape(shape), mode: "open" as const };
    const preview = async () => {
      if (cmd === "order") {
        if (shape.ordering !== cycleOrderId)
          throw Error("Shape does not declare the supported ordering recipe");
        const [confirmation, addresses] = ids;
        if (
          confirmation !== "incidental" ||
          !["stable", "resource-index"].includes(addresses ?? "") ||
          ids.length !== 2
        )
          throw Error("Confirm incidental order and declare stable or resource-index addresses");
        return reviewSelection(text, {
          ...policy,
          order: { incidental: true, addresses: addresses as "stable" | "resource-index" },
        });
      }
      const { recipes } = await import("./recipes.ts");
      const steps = recipes[shape.id]?.flat() ?? [];
      const chosen = ids.map((id) => {
        const step = steps.find((s) => s.id === id);
        if (!step) throw Error("Unknown recipe " + id + " for " + shape.id);
        return step;
      });
      return reviewSelection(text, { ...policy, steps: chosen });
    };
    const selected = await preview();
    const { changes, ordering, stages, assessment } = selected;
    doc.v.set("bundle", parseLex(selected.text));
    writeFileSync(output!, writeLex(doc, "") + "\n", { flag: "wx", mode: 0o600 });
    console.log(JSON.stringify({ changes, ordering, stages, assessment }, null, 2));
    return;
  }
  if (cmd === "declare" && file && args.length === 3) {
    const [mode, input, output] = args;
    if (mode !== "open" && mode !== "strict") throw Error("Expected strict or open");
    writeFileSync(output!, declareProfile(read(input!), json(file), mode) + "\n", {
      flag: "wx",
      mode: 0o600,
    });
    return;
  }
  if ((cmd === "check" || cmd === "encode") && file && args.length >= 2) {
    const [mode, input, output, override, publication, pin] = args;
    const independent = override === "--publication";
    if (independent ? !publication || !pin || args.length !== 6 || file === GENERIC : args.length > 4)
      throw Error("Expected a shared Pack name, base or --publication DIRECTORY RELEASE_SHA256 for a shape");
    if (mode !== "strict" && mode !== "open") throw Error("Expected strict or open");
    if (cmd === "encode" && !output) throw Error("Missing output path");
    const { text, bundle } = load(input!, file === GENERIC);
    const shape: Shape | undefined = file === GENERIC ? undefined : json(file);
    const cardUse = shape?.id ?? GENERIC;
    const candidate = bundle
      ? reviewSelection(text, {
          cardUse,
          mode,
          assess: shape ? compileShape(shape) : undefined,
        })
      : { assessment: undefined, guidance: [] };
    const pack = override === "base" ? BASE : (override ?? packFor(cardUse));
    // The checked envelope goes straight to the encoder, including original number tokens.
    async function encode() {
      if (cmd === "check") return;
      if (independent) {
        const { publicationEncoder } = await import("./publication-encoder.ts");
        const encodeTrial = await publicationEncoder(publication!, pin!);
        const trial = await encodeTrial(text, cardUse);
        writeFileSync(output!, trial, { flag: "wx", mode: 0o600 });
        return {
          bytes: trial.length,
          viewerL: qrVersionForBytes(trial.length),
          pack: cardUse,
          auth: "unsigned",
          offlineRelease: null,
          independentRelease: pin,
        };
      }
      const runtime = await getLocalMerkleRuntime();
      const { offlineRelease } = issuerPack(cardUse, pack, {
        base: runtime.a0BaselineHash,
        decoder: runtime.decodeWasmSha256,
        hash: runtime.manifestHashForDomain(pack),
      });
      const { cardRaw } = await encodeLocalMerkle(text, pack);
      const decoded = await decodeLocalMerkle(cardRaw);
      if (diffLex(parseLex(text), parseLex(decoded.text)).length) throw Error("Lossless check failed");
      writeFileSync(output!, cardRaw, { flag: "wx", mode: 0o600 });
      return {
        bytes: cardRaw.length,
        viewerL: qrVersionForBytes(cardRaw.length),
        pack: pack === BASE ? "base" : pack,
        auth: "unsigned",
        offlineRelease,
      };
    }
    const result = await encode();
    console.log(
      JSON.stringify(
        {
          ...(candidate.assessment ?? { claim: bundle ? "generic" : "link-only" }),
          guidance: candidate.guidance,
          ...result,
        },
        null,
        2,
      ),
    );
    return;
  }
  throw Error(
    "Usage: compact-ips INPUT OUTPUT|--preview generated|local|both [--clear-profiles] | declare SHAPE.json strict|open INPUT OUTPUT | draft CORE.json EXAMPLE... | publish SHAPE.json DIR | publish-all DIR | order SHAPE.json INPUT OUTPUT incidental resource-index|stable | thin SHAPE.json INPUT OUTPUT STEP... | check SHAPE.json|fhir-generic strict|open INPUT | encode SHAPE.json|fhir-generic strict|open INPUT OUTPUT [PACK|--publication DIRECTORY RELEASE_SHA256]",
  );
}
main().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
