/**
 * report.ts — per-sample measurements and an entropy target for the codec.
 *
 *   bun report.ts            markdown tables on stdout
 *   bun report.ts --json     the same numbers as JSON
 *
 * Entropy estimate (a TARGET, not a bound): each category is coded on its own,
 * day by day, with an adaptive Krichevsky–Trofimov (KT, add-½) estimator — the
 * code length an adaptive arithmetic coder actually achieves, learning cost
 * included. For each category the cheaper of order-0 (no context) and order-1
 * (context = the same category's symbol on the previous day) is taken. "Not
 * recorded" is a symbol like any other. Categories never used cost one flag bit.
 * Numbers that are not day series (header, vocab declarations, intervals,
 * procedures) are charged at fixed-width cost. Cross-category structure (BBT
 * rise after an LH surge, symptoms clustered before bleeding, the cycle itself)
 * is NOT exploited, so a codec that predicts from the cycle should beat these
 * numbers; one that does worse is leaving easy bits on the table.
 */
import {
  BLEEDING, BUILTIN_MEDICATIONS, BUILTIN_SYMPTOMS, CODED_SERIES, INTERVAL_KIND, LEVEL_NAMES, PILL_LOG, PROCEDURE, MAX_DAYS,
  BUILTIN_CONDITIONS, CONDITION_INDEX, COVERAGE_SERIES, QUESTION_NAMES, isCodedQuestion, answerNames,
  WELL_KNOWN_SYSTEMS, dayEntries, perDaySeries, mentionedEscapes, normalize, parseConcept, type CycleYear,
} from "./model.ts";
import { stringify, toBundle } from "./to-bundle.ts";
import { SAMPLES, coarsen, type CoarsenOptions } from "./sample.ts";
import { toQr } from "../../src/transport.ts";

/** QR version needed for "1 byte codec reference + payload" of n bytes, via the dense-qr digit transport. */
export function qrVersion(payloadBytes: number, ecLevel: "L" | "M"): number | null {
  try { return toQr(new Uint8Array(1 + payloadBytes).fill(0x55), { ecLevel, maxVersion: 40 }).version; } catch { return null; }
}

export const COARSENINGS: { label: string; opt: CoarsenOptions }[] = [
  { label: "sleep 30 min, mood 5-pt, BBT 0.05", opt: { sleepStep: 30, moodPoints: 5, bbtStep: 5 } },
  { label: "sleep 60 min, mood 3-pt, BBT 0.1", opt: { sleepStep: 60, moodPoints: 3, bbtStep: 10 } },
  { label: "sleep 60 min, mood 3-pt, BBT unchanged", opt: { sleepStep: 60, moodPoints: 3 } },
];

const log2 = Math.log2;

/** Adaptive KT code length (bits) of a symbol sequence over alphabet size k, optional order-1 context. */
export function ktBits(seq: number[], k: number, order1: boolean): number {
  const counts = new Map<number, number[]>();
  let bits = 0, prev = 0;
  for (const s of seq) {
    const ctx = order1 ? prev : 0;
    let c = counts.get(ctx);
    if (!c) { c = Array(k).fill(0); counts.set(ctx, c); }
    const total = c.reduce((a, b) => a + b, 0);
    bits -= log2((c[s] + 0.5) / (total + k / 2));
    c[s]++;
    prev = s;
  }
  return bits;
}
const bestKt = (seq: number[], k: number) => (seq.every((s) => s === 0) ? 1 : 1 + Math.min(ktBits(seq, k, false), ktBits(seq, k, true)));

export interface Breakdown { [category: string]: number }

/** Estimated bits per category for one model. */
const utf8 = (x: string) => new TextEncoder().encode(x).length;
/**
 * Bits to declare a set of concepts outside the built-in tables. Each system
 * other than the well-known ones is spelled out once (UTF-8) and then named by
 * index; a SNOMED CT id or an all-digit code is a decimal number; any other
 * code is UTF-8 text with a length.
 */
export function conceptsBits(keys: Iterable<string>): number {
  const list = [...keys];
  const systems = new Set(list.map((k) => parseConcept(k).system).filter((x) => x !== "http://snomed.info/sct" && !WELL_KNOWN_SYSTEMS.includes(x)));
  const sysIdx = Math.ceil(log2(WELL_KNOWN_SYSTEMS.length + systems.size + 1));
  const num = (c: string) => Math.ceil(c.length * log2(10)) + 5;
  let bits = 8 + [...systems].reduce((a, x) => a + 8 + 8 * utf8(x), 0);
  for (const k of list) {
    const { system, code } = parseConcept(k);
    bits += 1 + (system === "http://snomed.info/sct" ? num(code) : sysIdx + (/^\d{1,18}$/.test(code) ? num(code) : 8 + 8 * utf8(code)));
  }
  return bits;
}

/** Per-day integer series: presence + values (direct, or deltas between consecutive readings), on the gcd grid. */
function numberSeriesBits(values: (number | null)[]): number {
  const vals = values.filter((v): v is number => v != null);
  if (!vals.length) return 1;
  const g = vals.reduce((a, b) => gcd(a, b), 0) || 1;
  const q = vals.map((v) => v / g);
  const presence = bestKt(values.map((v) => (v == null ? 0 : 1)), 2);
  const header = 1 + 2 * Math.ceil(log2(g + 1)) + 1 + 32; // grid, first value
  const K = 64;
  const deltaSym = q.slice(1).map((v, i) => (Math.abs(v - q[i]) <= K ? v - q[i] + K : 2 * K + 1));
  const esc = q.slice(1).reduce((a, v, i) => a + (Math.abs(v - q[i]) > K ? 2 * Math.ceil(log2(Math.abs(v - q[i]) + 1)) + 1 : 0), 0);
  const delta = Math.min(ktBits(deltaSym, 2 * K + 2, false), ktBits(deltaSym, 2 * K + 2, true)) + esc;
  const lo = Math.min(...q), hi = Math.max(...q);
  const direct = hi - lo <= 512 ? Math.min(ktBits(q.map((v) => v - lo), hi - lo + 1, false), ktBits(q.map((v) => v - lo), hi - lo + 1, true)) : Infinity;
  return 1 + presence + header + Math.min(delta, direct);
}

/**
 * Estimated bits per category for one model. `declarations` is the cost of
 * leaving the built-ins: every escape concept (once), custom-series headers and
 * labels. The other categories are the per-day data.
 */
/** The model with each day reduced to its first entry (a set: its distinct items), as the per-day estimates expect. */
function firstEntries(full: CycleYear): CycleYear {
  const m: CycleYear = structuredClone(full);
  for (const sr of perDaySeries(m)) {
    const v = sr.slots.map((x) => {
      const es = dayEntries(x, sr.set);
      if (sr.set) return [...new Map(es.map((e) => [JSON.stringify(sr.name === "medications" ? e.value.code : e.value), e.value])).values()];
      return es.length ? es[0].value : null;
    });
    sr.slots.splice(0, sr.slots.length, ...v);
  }
  return m;
}

export function entropyBits(model: CycleYear): Breakdown {
  const full = normalize(model);
  const m = firstEntries(full);
  const n = m.days;
  const out: Breakdown = {};
  out.header = log2(36525) + log2(MAX_DAYS) + 1; // window, and the reduced flag
  // identity: a presence bit; names as length-prefixed UTF-8; birth date as day since 1900 plus 2 bits of precision
  const p = m.patient;
  out.identity = 1 + (p ? 2 + (p.family ? 8 + 8 * utf8(p.family) : 0) + (p.given ?? []).reduce((a, g) => a + 8 + 8 * utf8(g), 0) + (p.birthDate ? 2 + 16 : 0) : 0);
  const escapes = mentionedEscapes(m);
  out.declarations = conceptsBits(escapes)
    + Object.values(m.labels).reduce((a, l) => a + 8 + 8 * utf8(l), 0)
    + m.custom.reduce((a, c) => a + 2 + (c.shape === "quantity" ? 8 + 8 * utf8(c.unit) + 3 : 0)
      + (c.shape === "components" ? 4 + c.components.reduce((b, k) => b + 2 + (k.shape === "quantity" ? 8 + 8 * utf8(k.unit) + 3 : 0), 0) : 0), 0);
  out.bleeding = bestKt(m.bleeding.map((v) => (v == null ? 0 : BLEEDING.indexOf(v) + 1)), BLEEDING.length + 1);
  out.pain = bestKt(m.pain.map((v) => (v == null ? 0 : v + 1)), 12);
  const setBits = (days: string[][]) => {
    const used = [...new Set(days.flat())];
    return used.length ? 1 + used.reduce((a, id) => a + bestKt(days.map((d) => (d.includes(id) ? 1 : 0)), 2), 0) : 1;
  };
  out.symptoms = BUILTIN_SYMPTOMS.length / 8 + setBits(m.symptoms);
  if (m.bbt) out.bbt = 1 + 1 + numberSeriesBits(m.bbt.values); else out.bbt = 1;
  for (const s of CODED_SERIES) {
    const alpha = [...LEVEL_NAMES[s], ...new Set(m[s].filter((v): v is string => v != null && !(LEVEL_NAMES[s] as readonly string[]).includes(v)))];
    out[s] = bestKt(m[s].map((v) => (v == null ? 0 : alpha.indexOf(v) + 1)), alpha.length + 1);
  }
  out.pill = bestKt(m.pill.map((v) => (v == null ? 0 : PILL_LOG.indexOf(v) + 1)), 3);
  out.sleep = numberSeriesBits(m.sleep);
  const meds = [...new Set(m.medications.flat().map((e) => e.code))];
  out.medications = meds.length ? BUILTIN_MEDICATIONS.length + meds.reduce((a, code) => a + bestKt(m.medications.map((d) => { const e = d.find((x) => x.code === code); return e ? (e.status === "taken" ? 1 : 2) : 0; }), 3), 0) : 1;
  const gamma = (x: number) => 2 * Math.floor(log2(x + 1)) + 1;
  out.intervals = gamma(m.intervals.length) + m.intervals.reduce((a, iv) => a + log2(INTERVAL_KIND.length + 1) + log2(n) + log2(n - iv.start), 0);
  // procedures: kind, then the date — a day offset inside the window, or year (+ optional month, day) before it
  out.procedures = gamma(m.procedures.length) + m.procedures.reduce((a, p) => a + log2(PROCEDURE.length + 1) + 1
    + (p.date >= m.start ? log2(n) : 7 + 2 + (p.date.length >= 7 ? 4 : 0) + (p.date.length === 10 ? 5 : 0)), 0);
  out.source = 1 + (m.source ? 8 + 8 * utf8(m.source.name) + 1 + (m.source.version != null ? 8 + 8 * utf8(m.source.version) : 0) : 0);
  // conditions: built-in index (escapes are declared), status (3 values), onset (none / year / +month / +day)
  out.conditions = gamma(m.conditions.length) + m.conditions.reduce((a, c) => a + log2(BUILTIN_CONDITIONS.length + 1) + log2(3)
    + 2 + (c.onset ? 7 + (c.onset.length >= 7 ? 4 : 0) + (c.onset.length === 10 ? 5 : 0) : 0), 0);
  out.coverage = gamma(m.coverage.length) + m.coverage.reduce((a, c) => a + log2(COVERAGE_SERIES.length + 1) + log2(n) + log2(n - c.start) + log2(3), 0);
  out.answers = gamma(m.answers.length) + m.answers.reduce((a, x) => a + log2(QUESTION_NAMES.length) + log2(n)
    + (isCodedQuestion(x.question) ? log2(answerNames(x.question).length + 1) : 7), 0);
  out.volume = numberSeriesBits(m.volume);
  out.skinTemp = m.skinTemp ? 2 + numberSeriesBits(m.skinTemp.values) : 1;
  void CONDITION_INDEX;
  out.custom = gamma(m.custom.length) + m.custom.reduce((a, c) => a + (c.shape === "boolean"
    ? bestKt(c.values.map((v) => (v == null ? 0 : v ? 1 : 2)), 3)
    : c.shape === "coded" ? setBits(c.values)
    : c.shape === "quantity" ? numberSeriesBits(c.values)
    // a reading: whether there is one each day, then each component as its own series over the readings
    : bestKt(c.values.map((r) => (r ? 1 : 0)), 2) + c.components.reduce((a, k, j) => {
      const col = c.values.filter((r) => r != null).map((r) => r![j]);
      return a + (k.shape === "boolean" ? bestKt(col.map((v) => (v == null ? 0 : v ? 1 : 2)), 3)
        : k.shape === "coded" ? setBits(col.map((v) => (v == null ? [] : [v as string])))
        : bestKt(col.map((v) => (v == null ? 0 : 1)), 2) + numberSeriesBits(col.filter((v) => v != null) as number[]));
    }, 0)), 0);
  // further entries and times of day: one flag; per series with further entries their count per day
  // (KT) and about a byte each; per timed series one shared time (minutes and offset) or, per fact,
  // whether it has a time, the minutes as a numeric series, the seconds when any, and the offset changes
  out.times = 1;
  out.entries = 0;
  const offs: string[] = [];
  for (const sr of perDaySeries(full)) {
    const days = sr.slots.map((x) => dayEntries(x, sr.set)).filter((es) => es.length);
    if (!days.length) continue;
    const extra = days.map((es) => (sr.set ? es.length - new Set(es.map((e) => JSON.stringify(sr.name === "medications" ? e.value.code : e.value))).size : es.length - 1));
    if (extra.some((x) => x > 0)) out.entries += 1 + bestKt(extra.map((x) => Math.min(x, 3)), 4) + 8 * extra.reduce((a, b) => a + b, 0);
    else out.entries += 0.1;
    const v = days.flat().map((e) => e.time);
    const ts = v.filter((t): t is string => t != null);
    if (!ts.length) { out.times += 0.1; continue; }
    if (new Set(ts).size === 1 && ts.length === v.length) { out.times += 2 + 11 + 7; continue; }
    const min = ts.map((t) => +t.slice(0, 2) * 60 + +t.slice(3, 5));
    const secs = ts.some((t) => t.length > 12);
    out.times += 2 + bestKt(v.map((t) => (t == null ? 0 : 1)), 2) + numberSeriesBits(min) + (secs ? ts.length * log2(60) : 0);
    offs.push(...ts.map((t) => t.slice(-6)));
  }
  const one = [...full.answers.map((a) => a.time ?? null), ...full.procedures.map((p) => p.time ?? null)].filter((t): t is string => t != null);
  out.times += one.length * (11 + 7);
  out.times += offs.length ? 7 + bestKt(offs.slice(1).map((o, i) => (o === offs[i] ? 0 : 1)), 2) + 7 * offs.slice(1).filter((o, i) => o !== offs[i]).length : 0;
  return out;
}
function gcd(a: number, b: number): number { while (b) [a, b] = [b, a % b]; return Math.abs(a); }

export async function deflateRaw(bytes: Uint8Array): Promise<number> {
  const cs = new CompressionStream("deflate-raw");
  const w = cs.writable.getWriter();
  w.write(bytes); w.close();
  return (await new Response(cs.readable).arrayBuffer()).byteLength;
}

export function factCounts(model: CycleYear) {
  const m = normalize(model);
  const e = (name: string) => { const sr = perDaySeries(m).find((x) => x.name === name)!; return sr.slots.flatMap((x) => dayEntries(x, sr.set)); };
  const bl = e("bleeding");
  return {
    bleedingDays: bl.length, flowFacts: bl.filter((x) => x.value !== "no-bleeding" && x.value !== "bleeding").length, pain: e("pain").length, symptoms: e("symptoms").length,
    bbt: e("bbt").length, mucus: e("mucus").length, ovulationTest: e("ovulationTest").length, pdgTest: e("progesteroneTest").length,
    pregnancyTest: e("pregnancyTest").length, sex: e("sex").length, mood: e("mood").length, energy: e("energy").length, sleep: e("sleep").length,
    medications: e("medications").length, pill: e("pill").length, intervals: m.intervals.length, procedures: m.procedures.length,
    volume: e("volume").length, skinTemp: e("skinTemp").length, conditions: m.conditions.length, coverage: m.coverage.length, answers: m.answers.length,
    custom: m.custom.reduce((a, c) => a + e(c.code).reduce((b, x) => b + (c.shape === "components" ? (x.value as unknown[]).filter((v) => v != null).length : 1), 0), 0),
  };
}

export async function measure(model: CycleYear) {
  const bundle = toBundle(model);
  const json = new TextEncoder().encode(stringify(bundle));
  const bits = entropyBits(model);
  const totalBits = Object.values(bits).reduce((a, b) => a + b, 0);
  const estimateBytes = Math.ceil(totalBits / 8);
  return { facts: factCounts(model), entries: bundle.entry.length, jsonBytes: json.length, deflateBytes: await deflateRaw(json), bits, estimateBytes, declBytes: Math.ceil(bits.declarations / 8), identityBytes: Math.round(bits.identity / 8), qrL: qrVersion(estimateBytes, "L"), qrM: qrVersion(estimateBytes, "M") };
}

if (import.meta.main) {
  const rows = [];
  for (const s of SAMPLES) rows.push({ name: s.name, title: s.title, ...(await measure(s.model)) });
  const power = SAMPLES.find((s) => s.name === "power-tracker")!;
  const coarse = [];
  for (const c of COARSENINGS) coarse.push({ name: `power-tracker, ${c.label}`, title: c.label, ...(await measure(coarsen(power.model, c.opt))) });
  const ring = SAMPLES.find((s) => s.name === "wearable")!;
  for (const [label, opt] of [["skin temp 0.05", { skinTempStep: 5 }], ["skin temp 0.1, sleep 15 min", { skinTempStep: 10, sleepStep: 15 }]] as [string, CoarsenOptions][])
    coarse.push({ name: `wearable, ${label}`, title: label, ...(await measure(coarsen(ring.model, opt))) });
  if (Bun.argv.includes("--json")) { console.log(JSON.stringify([...rows, ...coarse], null, 1)); process.exit(0); }
  const fmt = (n: number) => n.toLocaleString("en-US");
  console.log("## Sizes\n");
  console.log("QR version = what 1 codec-reference byte + the estimated payload needs with the dense-qr digit transport (src/transport.ts toQr).\n");
  console.log("| sample | Bundle entries | minified JSON B | deflate-raw B | entropy estimate B | of which declarations B | of which identity B | QR version at L / M | JSON / estimate | deflate / estimate |");
  console.log("|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|");
  for (const r of [...rows, ...coarse]) console.log(`| ${r.name} | ${fmt(r.entries)} | ${fmt(r.jsonBytes)} | ${fmt(r.deflateBytes)} | ${fmt(r.estimateBytes)} | ${fmt(r.declBytes)} | ${r.identityBytes} | ${r.qrL ?? "–"} / ${r.qrM ?? "–"} | ${fmt(Math.round(r.jsonBytes / r.estimateBytes))}× | ${(r.deflateBytes / r.estimateBytes).toFixed(1)}× |`);
  const fk = Object.keys(rows[0].facts);
  console.log("\n## Facts by category (bleeding = Layer 0 facts; flow = Layer 1 flow facts)\n");
  console.log(`| sample | ${fk.join(" | ")} |`);
  console.log(`|---|${fk.map(() => "---:").join("|")}|`);
  for (const r of rows) console.log(`| ${r.name} | ${fk.map((k) => (r.facts as any)[k]).join(" | ")} |`);
  const bk = Object.keys(rows[0].bits);
  console.log("\n## Entropy estimate by category, bytes (adaptive KT, best of order-0/order-1 per category)\n");
  console.log(`| sample | ${bk.join(" | ")} | total |`);
  console.log(`|---|${bk.map(() => "---:").join("|")}|---:|`);
  for (const r of [...rows, ...coarse]) console.log(`| ${r.name} | ${bk.map((k) => (r.bits[k] / 8).toFixed(1)).join(" | ")} | ${r.estimateBytes} |`);
}
