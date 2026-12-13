// Run on trusted local builds only. Clients verify these pins before compilation.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { deepStrictEqual, strictEqual } from "node:assert";

const root = join(import.meta.dir, "..");
export function preparationIndex() {
  const entries = ["bp", "cgm", "cycle", "ecg", "eye", "generic", "growth", "ips"].map((name) => {
    const file = name + ".wasm";
    const bytes = readFileSync(join(root, "web/generated/wasm/prepare", file));
    const module = new WebAssembly.Module(bytes);
    deepStrictEqual(WebAssembly.Module.imports(module), []);
    const x = new WebAssembly.Instance(module).exports as any;
    deepStrictEqual(Object.keys(x).sort(), ["apply", "describe", "input", "memory", "output_ptr"]);
    const size = x.describe();
    const definition = JSON.parse(
      new TextDecoder().decode(new Uint8Array(x.memory.buffer, x.output_ptr(), size))
    );
    strictEqual(definition.abi, 1);
    deepStrictEqual(
      definition,
      JSON.parse(
        readFileSync(join(root, "crates/shc2-prepare/definitions", definition.cardUse + ".json"), "utf8")
      )
    );
    return [
      definition.cardUse,
      { file, sha256: createHash("sha256").update(bytes).digest("hex"), bytes: bytes.length },
    ];
  });
  const modules = Object.fromEntries(entries);
  strictEqual(Object.keys(modules).length, entries.length);
  return { abi: 1, modules };
}
if (import.meta.main) {
  const path = join(root, "preparation.json");
  const actual = preparationIndex();
  if (process.argv.includes("--pin")) writeFileSync(path, JSON.stringify(actual, null, 2) + "\n");
  else deepStrictEqual(actual, JSON.parse(readFileSync(path, "utf8")));
}
