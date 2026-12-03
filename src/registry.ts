// The experimental codec registry: id -> module, checked against the hash recorded when the id was assigned.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type CodecRef } from "./card.ts";
import { hex, sha256 } from "./host.ts";

export interface RegisteredCodec { id: number; name: string; module: string; sha256?: string; summary: string; wasm: Uint8Array }

export async function loadRegistry(root: string): Promise<RegisteredCodec[]> {
  const listed = JSON.parse(readFileSync(join(root, "registry.json"), "utf8")).codecs;
  return Promise.all(listed.map(async (c: any) => {
    const wasm = new Uint8Array(readFileSync(join(root, c.module)));
    const actual = hex(await sha256(wasm));
    if (c.sha256 && c.sha256 !== actual) throw new Error(`codec ${c.id} (${c.name}): module does not match the registered hash`);
    return { ...c, sha256: actual, wasm };
  }));
}

export async function resolve(registry: RegisteredCodec[], ref: CodecRef): Promise<RegisteredCodec> {
  const found = "id" in ref ? registry.find((c) => c.id === ref.id) : registry.find((c) => c.sha256 === hex(ref.sha256));
  if (!found) throw new Error("id" in ref ? `codec ${ref.id} is not in the registry` : "codec named by hash is not available; a host would fetch it and check the hash");
  return found;
}
