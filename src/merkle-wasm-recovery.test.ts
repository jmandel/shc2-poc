// H3: malformed cards fail with an error result (no trap); if the instance ever traps, the host
// replaces it and later calls work.
import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "fs";
import { join } from "path";
import { MerkleWasmEncoder, MerkleWasmError } from "./merkle-wasm.ts";

const root = join(import.meta.dir, "..");
const packs = join(root, "web/generated/packs");
const manifests = JSON.parse(readFileSync(join(packs, "manifests.json"), "utf8")).manifests as Record<string, string>;

async function encoder(): Promise<MerkleWasmEncoder> {
  const enc = await MerkleWasmEncoder.create({ wasmBytes: new Uint8Array(readFileSync(join(root, "web/generated/wasm/shc2-merkle-encode.wasm"))) });
  for (const f of readdirSync(join(packs, "objects"))) enc.putObject(new Uint8Array(readFileSync(join(packs, "objects", f))));
  return enc;
}

const sample = readFileSync(join(root, "codecs/bp-smbp/examples/minimal-7d.json"), "utf8");

describe("WASM host recovery", () => {
  test("malformed cards give errors, not traps", async () => {
    const enc = await encoder();
    const { bytes } = enc.encodeCard(sample, { manifestHash: manifests["bp-smbp"] });
    let seed = 12345;
    const rnd = (n: number) => { seed = (seed * 1103515245 + 12345) >>> 0; return seed % n; };
    for (let i = 0; i < 60; i++) {
      const c = bytes.slice(0, 36 + rnd(bytes.length - 36));
      const flipped = bytes.slice();
      flipped[36 + rnd(bytes.length - 36)] ^= 1 << rnd(8);
      for (const card of [c, flipped]) {
        try { enc.decodeCard(card); } catch (e) { expect(e).toBeInstanceOf(MerkleWasmError); }
      }
    }
    expect(enc.restarts).toBe(0);
    expect(enc.decodeCard(bytes).text.length).toBeGreaterThan(0);
  }, 120_000);

  test("a trapped instance is replaced and keeps its packs", async () => {
    const enc = await encoder();
    const { bytes } = enc.encodeCard(sample, { manifestHash: manifests["bp-smbp"] });
    const before = enc.decodeCard(bytes).text;
    // Force a trap: an out-of-bounds pointer into linear memory.
    const anyEnc = enc as unknown as { guard<T>(f: () => T): T; raw: { shc2_decode(p: number, l: number): number } };
    let err: unknown;
    try { anyEnc.guard(() => anyEnc.raw.shc2_decode(0xfffffff0, 64)); } catch (e) { err = e; }
    expect(err).toBeInstanceOf(MerkleWasmError);
    expect((err as MerkleWasmError).code).toBe("TRAP");
    expect(enc.restarts).toBe(1);
    expect(enc.decodeCard(bytes).text).toBe(before);
    expect(enc.encodeCard(sample, { manifestHash: manifests["bp-smbp"] }).bytes).toEqual(bytes);
  }, 120_000);
});
