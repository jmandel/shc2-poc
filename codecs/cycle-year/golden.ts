/**
 * golden.ts — SHA-256 of each sample's model JSON and canonical Bundle.
 * `bun golden.ts --write` regenerates golden.json; the tests compare against it,
 * so any change to the generator, the mapping or the canonical form is visible.
 */
import { SAMPLES } from "./sample.ts";
import { stringify, toBundle } from "./to-bundle.ts";

const hex = (s: string) => new Bun.CryptoHasher("sha256").update(s).digest("hex");
export function goldenNow() {
  return Object.fromEntries(SAMPLES.map((s) => {
    const json = stringify(toBundle(s.model));
    return [s.name, { modelSha256: hex(JSON.stringify(s.model)), bundleSha256: hex(json), bundleBytes: json.length }];
  }));
}
if (import.meta.main) {
  const g = goldenNow();
  if (Bun.argv.includes("--write")) await Bun.write(`${import.meta.dir}/golden.json`, JSON.stringify(g, null, 1) + "\n");
  console.log(JSON.stringify(g, null, 1));
}
