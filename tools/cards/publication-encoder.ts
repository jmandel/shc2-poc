import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { catalog } from "../../src/pack-catalog.ts";
import { local, openInstallation } from "./publication.ts";
import { MERKLE_CODEC_ID, pack, parse } from "../../src/card.ts";
import { computeSha256Hex } from "../../src/merkle-store.ts";
import { MerkleWasmEncoder, encodeMerkleCard } from "../../src/merkle-wasm.ts";
import { REPO_ROOT } from "../../src/merkle-local.ts";
import registry from "../../registry.json";
import { diffLex, parseLex } from "../rigidity/json-lex.ts";

// Encode against an independently published release and verify with its own offline reader.
export async function publicationEncoder(dir: string, pin: string) {
  const reader = await openInstallation(dir, pin);
  assert.equal(reader.catalog.base, catalog.base);
  const wasmBytes = readFileSync(join(REPO_ROOT, registry.merkle.encoderModule));
  assert.equal(await computeSha256Hex(wasmBytes), registry.merkle.encoderSha256);
  const encoder = await MerkleWasmEncoder.create({ wasmBytes });
  const objects = local(join(dir, "objects"));
  return async function encode(text: string, use: string | null) {
    const hash = use === null ? null : reader.catalog.packs.find((p) => p.name === use)?.hash;
    if (hash === undefined) throw Error("Missing Pack for " + use + " in the selected release");
    const encoded = await encodeMerkleCard(text, hash, objects, { encoder, a0BaselineHash: catalog.base });
    const card = pack({ codec: { id: MERKLE_CODEC_ID }, input: encoded.bytes });
    const decoded = await reader.decode(parse(card).input);
    assert.equal(decoded.telemetry.networkFetches, 0);
    assert.deepEqual(diffLex(parseLex(text), parseLex(decoded.text)), []);
    return card;
  };
}
