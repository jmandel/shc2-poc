import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const generated = join(root, "web/generated/packs");

export function compilePacks(output: string, sources = join(root, "packs")) {
  execFileSync("cargo", ["run", "--release", "--locked", "--manifest-path",
    "crates/shc2-merkle/Cargo.toml", "--features", "pack-builder", "--bin", "build_packs",
    "--", output, root, sources], { cwd: root, stdio: ["ignore", "ignore", "inherit"] });
}

// Compile into an empty store. Publish the new index only after its objects
// exist. Never prune a caller's private store or another catalog release.
export function buildPacks(output = generated) {
  if (output !== generated) return compilePacks(output);
  const objects = join(output, "objects");
  mkdirSync(objects, { recursive: true });
  const next = mkdtempSync(join(output, ".build-"));
  try {
    compilePacks(next);
    const fresh = new Set(readdirSync(join(next, "objects")));
    for (const id of fresh) renameSync(join(next, "objects", id), join(objects, id));
    renameSync(join(next, "manifests.json"), join(output, "manifests.json"));
    for (const id of readdirSync(objects)) {
      if (/^[a-f0-9]{64}\.bin$/.test(id) && !fresh.has(id)) rmSync(join(objects, id));
    }
    console.log("Published", fresh.size, "Pack objects");
  } finally {
    rmSync(next, { recursive: true, force: true });
  }
}

if (import.meta.main) buildPacks();
