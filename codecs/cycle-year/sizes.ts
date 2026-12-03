/**
 * sizes.ts — measurements of the cycle-year codec (markdown on stdout).
 *
 *   bun sizes.ts               everything (about a minute)
 *   bun sizes.ts --no-sensitivity
 *
 * Tuning samples (looked at while designing the model): power-tracker,
 * copper-iud, combined-pill. Every other sample is held out, including the four
 * personas added with the wave-2 fields (calendar-only, smart-cup-hmb, wearable,
 * post-ablation), which were not looked at while modelling those fields.
 */
import { createHash } from "node:crypto";
import { normalize, type CycleYear } from "./model.ts";
import { stringify, toBundle } from "./to-bundle.ts";
import { SAMPLES, coarsen } from "./sample.ts";
import { COARSENINGS, deflateRaw, entropyBits } from "./report.ts";
import { randomModel, alternating, uniformNoise, maxCustom } from "./codec-fixtures.ts";
import { MODULE, TOOLS, call, decodeCard, encodeModel, encodeWith, decodeWith, load, traceCard, PARAM_NAMES, type ParamSet } from "./codec-host.ts";
import { toQr } from "../../src/transport.ts";

export const TUNING = ["power-tracker", "copper-iud", "combined-pill"];
const mod = await load(MODULE);
const tools = await load(TOOLS);
const enc = new TextEncoder();
const json = (m: CycleYear) => JSON.stringify(normalize(m));
const fmt = (n: number) => n.toLocaleString("en-US");

/** QR version for the codec input plus 3 bytes: the codec reference and the 2-byte check (null: does not fit version 40). */
export function qr(cardBytes: number, ecLevel: "L" | "M"): number | null {
  try { return toQr(new Uint8Array(3 + cardBytes).fill(0x55), { ecLevel, maxVersion: 40 }).version; } catch { return null; }
}
/** Lines from the owner: Version 25-L holds 1,250 bytes of card, 30-L 1,703. */
const line = (card: number) => (card + 3 <= 1250 ? "≤ 25-L" : card + 3 <= 1703 ? "≤ 30-L" : "over 30-L");

function median(xs: number[]) { const s = [...xs].sort((a, b) => a - b); return s[s.length >> 1]; }

async function row(name: string, m: CycleYear) {
  const e = encodeModel(mod, json(m));
  if (e.status) return { name, error: e.text };
  const bundle = stringify(toBundle(m));
  const t0 = []; const t1 = []; let mem = 0;
  for (let i = 0; i < 5; i++) { const a = encodeModel(mod, json(m)); t0.push(a.ms); mem = Math.max(mem, a.memoryBytes); const d = decodeCard(mod, e.bytes); t1.push(d.ms); mem = Math.max(mem, d.memoryBytes); if (d.text !== bundle) throw new Error(`${name}: round trip failed`); }
  const tr = JSON.parse(traceCard(tools, e.bytes).text);
  const est = entropyBits(m);
  const estBytes = Math.ceil(Object.values(est).reduce((a, b) => a + b, 0) / 8);
  return { name, card: e.bytes.length, est: estBytes, estCats: est, cats: tr.categories, deflate: await deflateRaw(enc.encode(bundle)), bundle: enc.encode(bundle).length,
    entries: JSON.parse(bundle).entry.length, encMs: median(t0), decMs: median(t1), memMiB: mem / 2 ** 20, mode: tr.mode, termination: tr.terminationBits256 / 2048 };
}

const out: string[] = [];
const p = (s = "") => out.push(s);

const modBytes = new Uint8Array(await Bun.file(MODULE).arrayBuffer());
const toolBytes = new Uint8Array(await Bun.file(TOOLS).arrayBuffer());
p("## Modules\n");
p("| module | bytes | SHA-256 |\n|---|---:|---|");
p(`| cycle-year.wasm | ${fmt(modBytes.length)} | \`${createHash("sha256").update(modBytes).digest("hex")}\` |`);
p(`| cycle-year-tools.wasm | ${fmt(toolBytes.length)} | \`${createHash("sha256").update(toolBytes).digest("hex")}\` |`);

const rows: any[] = [];
for (const s of SAMPLES) rows.push({ ...(await row(s.name, s.model)), held: !TUNING.includes(s.name) });
for (const c of COARSENINGS) rows.push({ ...(await row(`power-tracker, ${c.label}`, coarsen(SAMPLES[0].model, c.opt))), held: false });

p("\n## Samples\n");
p("Card = codec input bytes (the card adds 3 bytes: a codec reference and a 2-byte check). Estimate = report.ts entropy estimate. QR = version at L / M via `toQr(3 + card, {maxVersion: 40})`.\n");
p("| sample | set | Bundle entries | Bundle B | deflate-raw B | estimate B | **card B** | card / estimate | QR L / M | owner's lines | mode | encode ms | decode ms | peak memory MiB |");
p("|---|---|---:|---:|---:|---:|---:|---:|---|---|---|---:|---:|---:|");
for (const r of rows) {
  if (r.error) { p(`| ${r.name} | | | | | | ${r.error} | | | | | | | |`); continue; }
  p(`| ${r.name} | ${r.held ? "held out" : "tuning"} | ${fmt(r.entries)} | ${fmt(r.bundle)} | ${fmt(r.deflate)} | ${fmt(r.est)} | **${fmt(r.card)}** | ${(r.card / r.est).toFixed(2)} | ${qr(r.card, "L") ?? "–"} / ${qr(r.card, "M") ?? "–"} | ${line(r.card)} | ${r.mode} | ${r.encMs.toFixed(1)} | ${r.decMs.toFixed(1)} | ${r.memMiB.toFixed(1)} |`);
}
const sum = (f: (r: any) => boolean, k: string) => rows.filter((r) => !r.error && f(r) && !r.name.includes(",")).reduce((a, r) => a + r[k], 0);
p(`\nTuning samples: card ${fmt(sum((r) => !r.held, "card"))} B against estimate ${fmt(sum((r) => !r.held, "est"))} B. Held-out samples: card ${fmt(sum((r) => r.held, "card"))} B against estimate ${fmt(sum((r) => r.held, "est"))} B.`);

p("\n## Where the bytes go (trace categories, bytes; estimate in brackets)\n");
const catNames = Object.keys(rows[0].cats).filter((k) => rows.some((r) => !r.error && r.cats[k] / 2048 >= 0.5));
p(`| sample | ${catNames.join(" | ")} |`);
p(`|---|${catNames.map(() => "---:").join("|")}|`);
for (const r of rows) if (!r.error) p(`| ${r.name} | ${catNames.map((k) => { const est = r.estCats[k]; return `${(r.cats[k] / 2048).toFixed(1)}${est != null ? ` (${(est / 8).toFixed(0)})` : ""}`; }).join(" | ")} |`);

p("\n## Random and adversarial models\n");
p("Plain = the same walk with every modelled decision at probability 1/2 (the card is never longer, FORMAT.md 5).\n");
p("| model | card B | plain B | work units | Bundle B | deflate-raw B | QR L |");
p("|---|---:|---:|---:|---:|---:|---|");
const adv: [string, CycleYear][] = [["alternating extremes, 365 d", alternating()], ["uniform noise in every built-in, 365 d", uniformNoise(1)], ["32 custom series, random, 60 d", maxCustom(1)]];
for (const [label, m] of adv) {
  const sr = call(tools, "cy_sizes", enc.encode(json(m)));
  const s = sr.status === 0 ? JSON.parse(sr.text) : { plain: NaN, work: NaN, note: sr.text };
  const e = encodeModel(mod, json(m));
  const b = enc.encode(stringify(toBundle(m)));
  p(`| ${label} | ${e.status ? `LIMIT: ${e.text}` : fmt(e.bytes.length)} | ${s.note ? "–" : fmt(s.plain)} | ${fmt(s.work)} | ${fmt(b.length)} | ${fmt(await deflateRaw(b))} | ${e.status ? "–" : qr(e.bytes.length, "L") ?? "–"} |`);
}
{
  const cards: number[] = [], ratio: number[] = [], defl: number[] = []; let lim = 0;
  for (let seed = 1; seed <= 400; seed++) {
    const m = randomModel(seed);
    const e = encodeModel(mod, json(m));
    if (e.status) { lim++; continue; }
    const sr = call(tools, "cy_sizes", enc.encode(json(m)));
    if (sr.status) continue;
    const s = JSON.parse(sr.text);
    cards.push(e.bytes.length); ratio.push(e.bytes.length / s.plain);
    if (seed <= 100) defl.push(e.bytes.length / (await deflateRaw(enc.encode(stringify(toBundle(m))))));
  }
  cards.sort((a, b) => a - b); ratio.sort((a, b) => a - b);
  p(`\nRandom models (generator of cycle-year.test.ts, seeds 1–400): ${cards.length} encoded, ${lim} refused LIMIT. Card bytes median ${median(cards)}, 90th percentile ${cards[Math.floor(cards.length * 0.9)]}, max ${cards.at(-1)}. Card / plain coding: median ${median(ratio).toFixed(2)}, max ${ratio.at(-1)!.toFixed(2)}. Card / deflate-raw of the Bundle (seeds 1–100): median ${median(defl).toFixed(3)}.`);
}

if (!Bun.argv.includes("--no-sensitivity")) {
  p("\n## Sensitivity of the model constants (total card bytes)\n");
  p("Each row changes one constant from its default; every card was also decoded with the same constants and compared with the Bundle.\n");
  const variants: [string, ParamSet][] = [
    ["defaults", {}],
    ["alpha 4 (parent prior 1 count)", { alpha: 4 }], ["alpha 16 (4 counts)", { alpha: 16 }], ["alpha 32", { alpha: 32 }],
    ["halving limit 60", { limit: 60 }], ["halving limit 1023", { limit: 1023 }],
    ["pmin 4", { pmin: 4 }], ["pmin 64", { pmin: 64 }],
    ["episode gap 4 d", { gap: 4 }], ["episode gap 10 d", { gap: 10 }],
    ["cycle predictor: last length", { pred: 0 }], ["cycle predictor: mean of 3", { pred: 1 }],
    ["level tracker 1/4", { ema: 2 }], ["level tracker 1/16", { ema: 4 }],
    ["predictor memory 1/8", { decay: 3 }], ["predictor memory 1/64", { decay: 6 }],
    ["phase features coarse (4)", { phases: 1 }], ["no phase features", { phases: 2 }],
    ["scan 8 items", { scan: 8 }], ["scan 48 items", { scan: 48 }],
  ];
  p(`| variant | tuning (${TUNING.length}) | held out (${SAMPLES.length - TUNING.length}) | ${SAMPLES.map((s) => s.name).join(" | ")} |`);
  p(`|---|---:|---:|${SAMPLES.map(() => "---:").join("|")}|`);
  for (const [label, ps] of variants) {
    const per: Record<string, number> = {};
    for (const s of SAMPLES) {
      const e = encodeWith(tools, json(s.model), ps);
      if (e.status) { per[s.name] = NaN; continue; }
      const d = decodeWith(tools, e.bytes, ps);
      if (d.status || d.text !== stringify(toBundle(s.model))) throw new Error(`${label}: ${s.name} did not round-trip`);
      per[s.name] = e.bytes.length;
    }
    const t = TUNING.reduce((a, n) => a + per[n], 0), h = SAMPLES.filter((s) => !TUNING.includes(s.name)).reduce((a, s) => a + per[s.name], 0);
    p(`| ${label} | ${fmt(t)} | ${fmt(h)} | ${SAMPLES.map((s) => fmt(per[s.name])).join(" | ")} |`);
  }
  void PARAM_NAMES;
}

console.log(out.join("\n"));
