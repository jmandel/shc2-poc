import { readdirSync, readFileSync } from "fs";
import { MerkleWasmEncoder } from "../../../src/merkle-wasm.ts";
import { join } from "path";
// Repo root, from docs/codec-v2/repros/ — so a worktree tests its own build.
const root = join(import.meta.dir, "../../../") ;
export const manifests = JSON.parse(readFileSync(root + "web/generated/packs/manifests.json", "utf8")).manifests;
export async function mk() {
  const enc = await MerkleWasmEncoder.create({ wasmBytes: new Uint8Array(readFileSync(root + "web/generated/wasm/shc2-merkle-encode.wasm")) });
  for (const f of readdirSync(root + "web/generated/packs/objects")) enc.putObject(new Uint8Array(readFileSync(root + "web/generated/packs/objects/" + f)));
  return enc;
}
function canon(v: any): any { if (Array.isArray(v)) return v.map(canon); if (v && typeof v === "object") return Object.fromEntries(Object.keys(v).sort().map(k => [k, canon(v[k])])); return v; }
export function diffPaths(a: any, b: any, p = "", out: string[] = []): string[] {
  if (out.length > 8) return out;
  if (JSON.stringify(canon(a)) === JSON.stringify(canon(b))) return out;
  if (a && b && typeof a === "object" && typeof b === "object" && Array.isArray(a) === Array.isArray(b)) {
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) diffPaths(a[k], b[k], p + "." + k, out);
    if (Array.isArray(a) && a.length !== b.length) out.push(`${p} len ${a.length} vs ${b.length}`);
  } else out.push(`${p}: ${JSON.stringify(a)?.slice(0, 120)} => ${JSON.stringify(b)?.slice(0, 120)}`);
  return out;
}
export function rt(enc: MerkleWasmEncoder, doc: any, codec: string) {
  try {
    const { bytes } = enc.encodeCard(doc, { manifestHash: manifests[codec] });
    let dec: any;
    try { dec = enc.decodeCard(bytes).doc; } catch (e: any) { return { bytes: bytes.length, ok: false, err: "DECODE " + e.message.slice(0, 200) }; }
    const d = diffPaths(doc, dec);
    return { bytes: bytes.length, ok: d.length === 0, diff: d };
  } catch (e: any) { return { bytes: -1, ok: false, err: "ENCODE " + e.message.slice(0, 200) }; }
}
