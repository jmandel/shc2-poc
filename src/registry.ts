// The experimental codec registry: id -> module, always checked against the pinned SHA-256 recorded in registry.json.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  validateRegistryEntry,
  verifyModuleSha256,
  type RegisteredCodec,
} from "./registry-core.ts";

export * from "./registry-core.ts";

export async function loadRegistry(root: string): Promise<RegisteredCodec[]> {
  const parsed = JSON.parse(readFileSync(join(root, "registry.json"), "utf8"));
  if (!parsed || !Array.isArray(parsed.codecs)) {
    throw new Error("invalid registry.json: missing codecs array");
  }
  return Promise.all(
    parsed.codecs.map(async (raw: unknown) => {
      const entry = validateRegistryEntry(raw);
      if (entry.builtin) {
        return { ...entry, wasm: new Uint8Array(0) };
      }
      const wasm = new Uint8Array(readFileSync(join(root, entry.module!)));
      await verifyModuleSha256(wasm, entry.sha256!, `codec ${entry.id} (${entry.name})`);
      return { ...entry, wasm };
    }),
  );
}
