import { createHash } from "node:crypto";
import { writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { cpus } from "node:os";
import { packAuthHashCheck, packMerkleCard, parseEnvelope } from "../../src/card.ts";
import { REPO_ROOT } from "../../src/merkle-local.ts";
import { qrVersionForBytes } from "../../src/transport.ts";
import { warm } from "./runtime.ts";
import { corpus } from "./corpora.ts";
import { parseLex, diffLex } from "../rigidity/json-lex.ts";

const [label = "candidate", root = REPO_ROOT, mode = "samples"] = process.argv.slice(2);
const dir = process.env.SHC2_BENCH_OUTPUT ?? join(REPO_ROOT, "measurements/proposal-bench");
mkdirSync(dir, { recursive: true });
const { rt, metadata } = await warm(root);
const inputs = await corpus(mode);
// Use one synchronous WASM call per interval. Thread CPU excludes time spent
// waiting to be scheduled when other benchmarks are running on the host.
function elapsedCpuMs(start: NodeJS.CpuUsage) {
  const { user, system } = process.threadCpuUsage(start);
  return (user + system) / 1000;
}

const rows = [],
  timing = [];
for (const { family, name, text } of inputs) {
  const manifestHash = rt.manifestHashForDomain(family);
  const expected = parseLex(text);
  const { bytes, breakdown } = rt.encoder.encodeCard(text, { manifestHash });
  const diff = diffLex(expected, parseLex(rt.decoder.decodeCardRaw(bytes).text));
  if (diff.length && label !== "main") throw Error(JSON.stringify({ family, name, diff }));
  const card = packMerkleCard(bytes);
  const size = card.length;
  const framed = packAuthHashCheck({
    inner: parseEnvelope(card).inner,
    iss: "issuer.example.org/x",
    salt: new Uint8Array(16),
  });
  if (framed.length !== size + 40) throw Error("Unexpected hash-listed envelope size");
  if (
    breakdown &&
    (breakdown.totalBytes !== bytes.length ||
      breakdown.headerBytes + breakdown.arithBytes + breakdown.textBytes + breakdown.rawBytes !== bytes.length)
  ) {
    throw Error("Invalid byte accounting for " + name);
  }
  const row = {
    family,
    name,
    ...(diff.length ? { mismatch: diff.map((d) => d.path) } : {}),
    sha256: createHash("sha256").update(text).digest("hex"),
    // The next benchmark verifies and optionally saves per-path cost traces.
    // Keep the historical summary numeric so it stays comparable across engines.
    breakdown: breakdown && Object.fromEntries(Object.entries(breakdown).filter(([k]) => k !== "costs")),
    input: Buffer.byteLength(text),
    size,
    qr: qrVersionForBytes(size),
    qr40: qrVersionForBytes(framed.length),
  };
  const enc = [],
    dec = [],
    encCpu = [],
    decCpu = [];
  for (let n = 0; n < 3; ++n) {
    const start = process.threadCpuUsage();
    const trial = rt.encoder.encodeCard(text, { manifestHash });
    encCpu.push(elapsedCpuMs(start));
    enc.push(trial.milliseconds);
    if (!Buffer.from(bytes).equals(trial.bytes)) throw Error("Nondeterministic " + name);
    const decodeStart = process.threadCpuUsage();
    const decoded = rt.decoder.decodeCardRaw(bytes);
    decCpu.push(elapsedCpuMs(decodeStart));
    dec.push(decoded.milliseconds);
  }
  timing.push({
    family,
    name,
    enc: +Math.min(...enc).toFixed(3),
    dec: +Math.min(...dec).toFixed(3),
    ...(mode === "samples" ? { encCpu: Math.min(...encCpu), decCpu: Math.min(...decCpu) } : {}),
  });
  rows.push(row);
}
const save = (suffix: string, value: unknown) =>
  writeFileSync(join(dir, label + "-" + mode + suffix + ".json"), JSON.stringify(value, null, 2) + "\n");
save("", { metadata, rows });
save("-ms", { cpu: cpus()[0].model, bun: Bun.version, timing });
console.log(
  label,
  mode,
  rows.length,
  "cards",
  rows.reduce((s, r) => s + r.size, 0),
  "B",
  rows.filter((r) => r.qr40 && r.qr40 <= 25).length,
  "fit V25 +40",
  metadata.decoderBr,
  "B decoder.br"
);
