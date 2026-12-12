// Publication step after rebuilding the two WASM modules and Pack store.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { REPO_ROOT } from "../../src/merkle-local.ts";
import registry from "../../registry.json";

const digest = (path: string) => createHash("sha256").update(readFileSync(join(REPO_ROOT, path))).digest("hex");
const { manifests, overlays } = JSON.parse(
  readFileSync(join(REPO_ROOT, "web/generated/packs/manifests.json"), "utf8"),
);
const m = registry.merkle;
m.decoderSha256 = digest(m.decoderModule);
m.encoderSha256 = digest(m.encoderModule);
registry.codecs.find((c) => c.name === "fhir")!.sha256 = m.decoderSha256;
m.a0Baseline = manifests.a0_baseline;
m.manifests = Object.keys(overlays).sort().map((key) => ({
  key,
  domain: key === "ips" ? "ips-full" : key === "ips_eu" ? "ips-eu" : key,
  sha256: manifests[key],
  overlayBytes: overlays[key].bytes,
}));
writeFileSync(join(REPO_ROOT, "registry.json"), JSON.stringify(registry, null, 2) + "\n");
