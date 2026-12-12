// Run from a checkout with the two pinned WASMs. No central Pack build needed.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { compileShape, proposeClosure, type Bundle } from "../../../src/card-shape.ts";
import { issue } from "../../../src/card-issuer.ts";
import { MERKLE_CODEC_ID, pack, parse } from "../../../src/card.ts";
import { catalog } from "../../../src/pack-catalog.ts";
import { computeSha256Hex } from "../../../src/merkle-store.ts";
import { MerkleWasmEncoder, encodeMerkleCard } from "../../../src/merkle-wasm.ts";
import { REPO_ROOT } from "../../../src/merkle-local.ts";
import { qrVersionForBytes } from "../../../src/transport.ts";
import registry from "../../../registry.json";
import { diffLex, parseLex } from "../../rigidity/json-lex.ts";
import { local, openInstallation, publish } from "../publication.ts";
import { suggest } from "../suggest.ts";
import core from "./core.json";

const out = process.argv[2];
if (!out) throw Error("Usage: bun run card:example NEW_DIRECTORY");
mkdirSync(out);
const read = (name: string) => JSON.parse(readFileSync(join(import.meta.dir, name + ".json"), "utf8"));
const example: Bundle = read("doses");
const shape = { ...core, closure: proposeClosure([example]) };
const assess = compileShape(shape);
const { source, warnings } = suggest(shape, [read("Immunization"), read("kinds")]);
assert.deepEqual(warnings, []);
writeFileSync(join(out, "suggested.json"), JSON.stringify(source, null, 2) + "\n");
// Review step. The society adds relationships and common public constants.
// No ids, names, instruction text or other values mined from examples.
const reviewed = {
  ...source,
  roles: { patient: "Patient" },
  predict: {
    ...source.predict,
    "Immunization.patient": [{ $ref: "patient" }],
  },
};
const dir = join(out, "publication");
const receipt = await publish(shape, reviewed, dir);
assert(!catalog.packs.some((p) => p.hash === receipt.hash));
const reader = await openInstallation(dir, receipt.release);
await assert.rejects(openInstallation(dir, "0".repeat(64)), /digest mismatch/);
const wasmBytes = readFileSync(join(REPO_ROOT, registry.merkle.encoderModule));
assert.equal(await computeSha256Hex(wasmBytes), registry.merkle.encoderSha256);
const encoder = await MerkleWasmEncoder.create({ wasmBytes });
const objects = local(join(dir, "objects"));
async function encode(text: string, hash: string | null) {
  const encoded = await encodeMerkleCard(text, hash, objects, { encoder, a0BaselineHash: catalog.base });
  const card = pack({ codec: { id: MERKLE_CODEC_ID }, input: encoded.bytes });
  const decoded = await reader.decode(parse(card).input);
  assert.equal(decoded.telemetry.networkFetches, 0);
  assert.deepEqual(diffLex(parseLex(text), parseLex(decoded.text)), []);
  return card;
}
const extra: Bundle = structuredClone(example);
extra.entry[1]!.resource.vaccineCode.coding.unshift({system: "https://other.example/local", code: "A1"});
extra.entry[1]!.resource.extension = [{url: "https://other.example/score", valueDecimal: 1.25}];
const missing: Bundle = structuredClone(extra);
delete missing.entry[1]!.resource.occurrenceDateTime;
missing.entry[1]!.resource.occurrenceString = "Date unknown";
const second: Bundle = JSON.parse(readFileSync(join(REPO_ROOT,
  "codecs/fhir-generic/examples/childhood-immunizations-2020.json"), "utf8")).bundle;
assert.notEqual(assess(second).match, "neither");
const reject = async () => { throw Error("Unexpected encode"); };
await assert.rejects(issue(extra, assess, "strict", [], reject), /Cannot issue/);
await assert.rejects(issue(missing, assess, "open", [], reject), /Cannot issue/);
const rows = [];
for (const [mode, bundle] of [["strict", example], ["second", second], ["open", extra], ["generic", missing]] as const) {
  const text = JSON.stringify({bundle}).replace('"valueDecimal":1.25', '"valueDecimal":1.2500');
  const base = await encode(text, null); // publication measurement only
  const card = mode === "generic" ? base :
    (await issue(bundle, assess, mode === "second" ? "open" : mode, [], () => encode(text, receipt.hash))).result;
  writeFileSync(join(out, mode + ".bin"), card);
  writeFileSync(join(out, mode + ".json"), text + "\n");
  rows.push({ mode, unsigned: card.length, base: base.length, viewerLWith40Bytes: qrVersionForBytes(card.length + 40) });
}
const report = JSON.stringify({ ...receipt, rows }, null, 2);
writeFileSync(join(out, "report.json"), report + "\n");
console.log(report);
