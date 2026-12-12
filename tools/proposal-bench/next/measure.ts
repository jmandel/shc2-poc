// One warm pair of WASMs per process. The parent bounds parallelism and pairs on input SHA-256.
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { packMerkleCard } from "../../../src/card.ts";
import { diffLex, parseLex } from "../../rigidity/json-lex.ts";
import { ctxFor, PERTURBATIONS } from "../../rigidity/perturbations.ts";
import { TARGETS } from "../../rigidity/samples.ts";
import { corpus } from "../corpora.ts";
import { warm } from "../runtime.ts";
import { extras } from "./inputs.ts";

type Input = { family: string; name: string; text: string; variant?: string };
const [root, suite, out, family, name] = process.argv.slice(2) as [string, string, string, string?, string?];
const { rt, metadata } = await warm(root);
const costs: { path: string; kind: string; bits: number }[][] = [];
const cpu = () => {
  const { user, system } = process.threadCpuUsage();
  return (user + system) / 1000;
};

async function* inputs(): AsyncGenerator<Input> {
  if (suite === "mutations") {
    const s = (await TARGETS.find((t) => t.pack === family)!.samples()).find((s) => s.name === name)!;
    const raw = JSON.stringify(s.bundle);
    // Exactly the historical verbatim tests. A null or unchanged object is inapplicable.
    for (const p of PERTURBATIONS) {
      const variant = p.name;
      const v = p.apply(s.bundle, ctxFor(s.name, variant, "test", 20261211));
      if (v == null || (typeof v !== "string" && JSON.stringify(v) === raw)) continue;
      const b = typeof v === "string" ? v : JSON.stringify(v);
      const text =
        '{"bundle":' + b + (s.shlink === undefined ? "" : ',"shlink":' + JSON.stringify(s.shlink)) + "}";
      yield { family: family!, name: name!, variant, text };
    }
  } else if (["samples", "independent", "mixed"].includes(suite)) {
    yield* await corpus(suite);
  } else yield* await extras(suite);
}

const rows = [],
  timing = [];
for await (const { family, name, variant, text } of inputs()) {
  const manifestHash = rt.manifestHashForDomain(family);
  const sha = createHash("sha256").update(text).digest("hex");
  const id = [family, name, variant].filter(Boolean).join("/");
  const { bytes, breakdown } = rt.encoder.encodeCard(text, { manifestHash });
  const size = packMerkleCard(bytes).length;
  const mismatch = diffLex(parseLex(text), parseLex(rt.decoder.decodeCardRaw(bytes).text));
  if (mismatch.length) throw Error("Round trip failed: " + id + " " + mismatch[0]!.path);
  if (!breakdown || breakdown.totalBytes !== bytes.length) throw Error("No accounting: " + id);
  const { headerBytes: header, arithBytes: arith, rawBytes: raw, textBytes: literal } = breakdown;
  if (header + arith + raw + literal !== bytes.length || size !== bytes.length + 3)
    throw Error("Unbalanced: " + id);
  if ("costs" in breakdown && Array.isArray(breakdown.costs)) {
    const bits = breakdown.costs.reduce((s, r) => s + r.bits, 0);
    if (!Number.isFinite(bits) || Math.abs(bits - 8 * (bytes.length - header)) > 0.01)
      throw Error("Cost sum: " + id);
    if (process.env.SAVE_COSTS) costs.push(breakdown.costs);
  }
  rows.push({ id, family, sha, input: Buffer.byteLength(text), size, header, arith, raw, text: literal });
  if (suite === "samples") {
    const enc = [],
      dec = [];
    for (let i = 0; i < 3; i++) {
      const t = cpu();
      const again = rt.encoder.encodeCard(text, { manifestHash });
      enc.push(cpu() - t);
      if (!Buffer.from(bytes).equals(again.bytes)) throw Error("Nondeterministic encoding: " + id);
      const u = cpu();
      rt.decoder.decodeCardRaw(bytes);
      dec.push(cpu() - u);
    }
    timing.push({ id, enc: Math.min(...enc), dec: Math.min(...dec) });
  }
}
if (!rows.length) throw Error("Empty input " + suite);
writeFileSync(out, JSON.stringify({ metadata, rows, timing, peak: rt.decoder.memoryBytes }));
if (costs.length) writeFileSync(out + ".costs", JSON.stringify(costs));
