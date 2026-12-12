import { statSync } from "node:fs";
import { join } from "node:path";
import { TARGETS } from "../rigidity/samples.ts";
import { domainToManifestKey, getLocalMerkleRuntime } from "../../src/merkle-local.ts";

export async function warm(root: string) {
  const rt = await getLocalMerkleRuntime(root);
  const store = new Map<string, Uint8Array>();
  const packBytes: Record<string, number> = {};
  // Historical stores may include retired Packs. Count and load only active roots.
  const manifests: Record<string, string> = {};
  const active = new Set(TARGETS.map((t) => domainToManifestKey(t.pack) ?? "a0_baseline"));
  for (const key of [...active].sort()) {
    const hash = rt.manifests[key];
    if (!hash) throw Error("No manifest for " + key);
    manifests[key] = hash;
    const { objects } = await rt.fetcher.fetchManifestWithChildren(hash, {
      inspectManifest: (b) => rt.encoder.inspectManifest(b),
    });
    packBytes[key] = 0;
    for (const [hash, bytes] of objects) {
      store.set(hash, bytes);
      packBytes[key] += bytes.length;
    }
  }
  for (const codec of [rt.encoder, rt.decoder]) {
    codec.loadObjects(store);
    codec.setA0Baseline(rt.a0BaselineHash);
  }
  const metadata = {
    encoder: rt.encodeWasmSha256,
    decoder: rt.decodeWasmSha256,
    encoderBytes: rt.encodeWasmBytes.length,
    decoderBytes: rt.decodeWasmBytes.length,
    decoderBr: statSync(join(root, "web/generated/wasm/shc2-merkle-decode.wasm.br")).size,
    storeBytes: [...store.values()].reduce((s, b) => s + b.length, 0),
    packBytes,
    manifests,
  };
  return { rt, metadata };
}
