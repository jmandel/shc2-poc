// Assembles the static site for the proof of concept.
//   bun site/build.ts            writes site/dist/
//
// Layout (see DESIGN.md): the viewer at the root, the codec registry and modules, each codec's
// documents, and the CodeSystem. The lab and explainer are added when they exist.

import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { hex, sha256 } from "../src/host.ts";

const root = join(import.meta.dir, "..");
const out = join(import.meta.dir, "dist");

const viewer = Bun.spawnSync(["bun", "build.ts"], { cwd: join(root, "viewer"), stdout: "inherit", stderr: "inherit" });
if (viewer.exitCode !== 0) throw new Error("viewer build failed");

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
cpSync(join(root, "viewer/dist"), out, { recursive: true });
writeFileSync(join(out, ".nojekyll"), "");

// Registry and modules: by id, and by hash.
const registry = JSON.parse(readFileSync(join(root, "registry.json"), "utf8"));
mkdirSync(join(out, "codecs/sha256"), { recursive: true });
const published = [];
for (const codec of registry.codecs) {
  const wasm = new Uint8Array(readFileSync(join(root, codec.module)));
  const digest = hex(await sha256(wasm));
  writeFileSync(join(out, `codecs/${codec.id}.wasm`), wasm);
  writeFileSync(join(out, `codecs/sha256/${digest}.wasm`), wasm);
  const docs = join(out, "codecs", codec.name);
  mkdirSync(docs, { recursive: true });
  const dir = join(root, "codecs", codec.name);
  for (const file of ["FORMAT.md", "MODEL.md", "MAPPING.md", "EXPRESSIVENESS.md", "README.md"]) {
    if (existsSync(join(dir, file))) cpSync(join(dir, file), join(docs, file));
  }
  published.push({ id: codec.id, name: codec.name, sha256: digest, bytes: wasm.length, summary: codec.summary, module: `codecs/${codec.id}.wasm`, documents: `codecs/${codec.name}/` });
}
writeFileSync(join(out, "registry.json"), JSON.stringify({ note: registry.note, codecs: published }, null, 2) + "\n");

// The proposed CodeSystem, at a path that mirrors its canonical URL.
const codeSystem = join(root, "codecs/cycle-year/CodeSystem-cycle-year.json");
if (existsSync(codeSystem)) {
  mkdirSync(join(out, "CodeSystem"), { recursive: true });
  cpSync(codeSystem, join(out, "CodeSystem/cycle-year.json"));
}
// The scanning test: one self-contained page.
const scanTest = await Bun.build({ entrypoints: [join(root, "scan-test/app.ts")], target: "browser", format: "iife" });
if (!scanTest.success) throw new AggregateError(scanTest.logs, "scan-test build failed");
mkdirSync(join(out, "scan-test"), { recursive: true });
writeFileSync(join(out, "scan-test/app.js"), await scanTest.outputs[0]!.text());
cpSync(join(root, "scan-test/index.html"), join(out, "scan-test/index.html"));

for (const file of ["DESIGN.md", "CODEC-ABI.md", "LICENSE"]) cpSync(join(root, file), join(out, file));

console.log(`site/dist: ${published.length} codec(s) [${published.map((c) => `${c.id} ${c.name}`).join(", ")}]`);
