// Files shared by the lab installer and independent publishers.
import { cycleOrderId } from "../../codecs/cycle-log/order.ts";
import { compilePacks } from "../build-packs.ts";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compileShape, profiles, type Shape } from "../../src/card-shape.ts";
import { catalog, prepareOfflineReader, serializeCatalog, type PackCatalog } from "../../src/pack-catalog.ts";
import { computeSha256Hex, MerkleObjectFetcher } from "../../src/merkle-store.ts";
import { REPO_ROOT } from "../../src/merkle-local.ts";
import registry from "../../registry.json";

export function local(localDir: string) {
  return new MerkleObjectFetcher({
    mirrors: [], enableBrowserCache: false, localDir,
    fetchFn: async () => { throw Error("Network disabled"); },
  });
}

function write(dir: string, name: string, value: unknown) {
  writeFileSync(join(dir, name + ".json"), JSON.stringify(value, null, 2) + "\n");
}

export function publishProfiles(shape: Shape, dir: string) {
  compileShape(shape);
  mkdirSync(dir, { recursive: true });
  for (const sd of Object.values(profiles(shape))) write(dir, "StructureDefinition-" + sd.id, sd);
}

// Keep publish-all FHIR-only for validator -ig. A named issuer release
// bundles the optional ordering instructions independently of the decoder.
export function publishShape(shape: Shape, dir: string) {
  if (shape.ordering && (shape.id !== "cycle-log" || shape.ordering !== cycleOrderId))
    throw Error("Unsupported ordering recipe " + shape.ordering);
  publishProfiles(shape, dir);
  if (shape.ordering) {
    const path = join(dir, "order");
    mkdirSync(path, { recursive: true });
    for (const name of ["cycle-log-v1.json", "cycle-log-v1.fixture.json", "README.md"]) {
      writeFileSync(join(path, name), readFileSync(join(REPO_ROOT, "cards/order", name)));
    }
  }
}

export async function install(dir: string, uses: string[], release: PackCatalog, objects: string) {
  const wasm = readFileSync(join(REPO_ROOT, registry.merkle.decoderModule));
  const reader = await prepareOfflineReader(uses, wasm, local(objects), release);
  mkdirSync(dir);
  mkdirSync(join(dir, "objects"));
  for (const [id, bytes] of reader.objects) writeFileSync(join(dir, "objects", id + ".bin"), bytes);
  writeFileSync(join(dir, "decoder.wasm"), reader.wasmBytes);
  writeFileSync(join(dir, "release.json"), serializeCatalog(release));
  write(dir, "selection", { release: reader.release, uses });
  return { release: reader.release, uses, objectCount: reader.objects.size,
    packBytes: reader.bytes, decoderBytes: reader.wasmBytes.length };
}

// The caller supplies a digest obtained independently of the card and directory.
export async function openInstallation(dir: string, pin: string) {
  const bytes = readFileSync(join(dir, "release.json"));
  if (await computeSha256Hex(bytes) !== pin) throw Error("Catalog release digest mismatch");
  const release: PackCatalog = JSON.parse(bytes.toString());
  const selection = JSON.parse(readFileSync(join(dir, "selection.json"), "utf8"));
  if (selection.release !== pin || serializeCatalog(release) !== bytes.toString())
    throw Error("Reader and installed catalog releases differ");
  const reader = await prepareOfflineReader(selection.uses, readFileSync(join(dir, "decoder.wasm")), local(join(dir, "objects")), release);
  return { ...reader, catalog: release };
}

// Compile one reviewed, standalone source against the public Base inputs.
// Nothing is added to the lab registry or the installed shared catalog.
export async function publish(shape: Shape, source: {id: string}, out: string) {
  compileShape(shape);
  if (source.id !== shape.id || ["catalog", "a0-baseline"].includes(source.id))
    throw Error("Use the card type id for the independent Pack");
  const work = mkdtempSync(join(tmpdir(), "shc2-publish-"));
  try {
    write(work, "catalog", [source.id]);
    write(work, source.id, source);
    const store = join(work, "store");
    compilePacks(store, work);
    const { manifests } = JSON.parse(readFileSync(join(store, "manifests.json"), "utf8"));
    if (manifests.a0_baseline !== catalog.base) throw Error("Compiler Base differs from pinned Base");
    const hash = manifests[shape.id];
    const release = { decoder: catalog.decoder, base: catalog.base, packs: [{ name: shape.id, hash }] };
    const receipt = await install(out, [shape.id], release, join(store, "objects"));
    write(out, "shape", shape);
    write(out, "pack", source);
    publishShape(shape, out);
    return { ...receipt, hash };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const [shape, pack, out] = process.argv.slice(2);
  if (!shape || !pack || !out) throw Error("Usage: SHAPE.json PACK.json NEW_DIRECTORY");
  const load = (path: string) => JSON.parse(readFileSync(path, "utf8"));
  console.log(JSON.stringify(await publish(load(shape), load(pack), out), null, 2));
}
