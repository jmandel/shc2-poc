/**
 * report.ts — per-sample measurements and an entropy target for the codec.
 *
 *   bun report.ts            markdown tables on stdout
 *   bun report.ts --json     the same numbers as JSON
 *
 * Entropy estimate (a TARGET, not a bound): each category is coded on its own,
 * day by day across the model's dated span, with an adaptive Krichevsky–Trofimov
 * (KT, add-½) estimator — the code length an adaptive arithmetic coder actually
 * achieves, learning cost included. For each category the cheaper of order-0 (no
 * context) and order-1 (context = the same category's symbol on the previous
 * day) is taken. "Not recorded" is a symbol like any other. Categories never
 * used cost one flag bit. Numbers that are not day series (header, vocab
 * declarations, intervals, procedures) are charged at fixed-width cost.
 * Cross-category structure (BBT rise after an LH surge, symptoms clustered
 * before bleeding, the cycle itself) is NOT exploited, so a codec that predicts
 * from the cycle should beat these numbers; one that does worse is leaving easy
 * bits on the table.
 */
import {
  BLEEDING, BUILTIN_CONDITIONS, BUILTIN_MEDICATIONS, BUILTIN_SYMPTOMS, CODED_SERIES, CONDITION_INDEX, INTERVAL_KIND,
  LEVEL_NAMES, MAX_DAYS, MEDICATION_KEY_BY_KIND, PILL_LOG, PROCEDURE, QUESTION_NAMES, SYMPTOM_KEY_BY_KIND,
  WELL_KNOWN_SYSTEMS, addDays, answerNames, ccToKey, collectEscapeTexts, datePart, datedSpan, dayDiff, decimalParts,
  isCodedQuestion, isTextOnlyKey, mentionedEscapes, normalize, parseConcept, perDaySeries, textFromKey, timePart,
  type CodeableConcept, type CustomComponentsEntry, type CycleLog,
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
  const coded = list.filter((k) => !isTextOnlyKey(k));
  const textOnly = list.filter(isTextOnlyKey);
  const systems = new Set(coded.map((k) => parseConcept(k).system).filter((x) => x !== "http://snomed.info/sct" && !WELL_KNOWN_SYSTEMS.includes(x)));
  const sysIdx = Math.ceil(log2(WELL_KNOWN_SYSTEMS.length + systems.size + 1));
  const num = (c: string) => Math.ceil(c.length * log2(10)) + 5;
  let bits = 8 + [...systems].reduce((a, x) => a + 8 + 8 * utf8(x), 0);
  for (const k of coded) {
    const { system, code } = parseConcept(k);
    bits += 1 + (system === "http://snomed.info/sct" ? num(code) : sysIdx + (/^\d{1,18}$/.test(code) ? num(code) : 8 + 8 * utf8(code)));
  }
  for (const k of textOnly) {
    bits += 1 + 8 + 8 * utf8(textFromKey(k)!);
  }
  return bits;
}

/** Per-day numeric series (integers or natural decimals): scale to integer grid, then presence + values on gcd grid. */
function numberSeriesBits(values: (number | null)[]): number {
  const raw = values.filter((v): v is number => v != null);
  if (!raw.length) return 1;
  const maxScale = raw.reduce((s, v) => Math.max(s, decimalParts(v, 6)?.scale ?? 0), 0);
  const mult = 10 ** maxScale;
  const ints = values.map((v) => (v == null ? null : Math.round(v * mult)));
  const vals = ints.filter((v): v is number => v != null);
  const g = vals.reduce((a, b) => gcd(a, b), 0) || 1;
  const q = vals.map((v) => v / g);
  const presence = bestKt(ints.map((v) => (v == null ? 0 : 1)), 2);
  const header = 1 + 2 * Math.ceil(log2(g + 1)) + 1 + 32; // grid, first value
  const K = 64;
  const deltaSym = q.slice(1).map((v, i) => (Math.abs(v - q[i]) <= K ? v - q[i] + K : 2 * K + 1));
  const esc = q.slice(1).reduce((a, v, i) => a + (Math.abs(v - q[i]) > K ? 2 * Math.ceil(log2(Math.abs(v - q[i]) + 1)) + 1 : 0), 0);
  const delta = Math.min(ktBits(deltaSym, 2 * K + 2, false), ktBits(deltaSym, 2 * K + 2, true)) + esc;
  const lo = Math.min(...q), hi = Math.max(...q);
  const direct = hi - lo <= 512 ? Math.min(ktBits(q.map((v) => v - lo), hi - lo + 1, false), ktBits(q.map((v) => v - lo), hi - lo + 1, true)) : Infinity;
  return 1 + presence + header + Math.min(delta, direct);
}

/** Expand a flat entries array into a dense per-day array over `dates` (first value per day, or distinct set items). */
function denseEntries<E extends { date: string }, R>(
  entries: E[] | undefined,
  dates: string[],
  set: boolean,
  extract: (e: E) => R,
  keyOf?: (v: R) => string,
): any[] {
  const byDate = new Map<string, E[]>();
  for (const e of entries ?? []) {
    const d = datePart(e.date);
    let list = byDate.get(d);
    if (!list) byDate.set(d, (list = []));
    list.push(e);
  }
  return dates.map((d) => {
    const es = byDate.get(d);
    if (!es?.length) return set ? [] : null;
    if (set) {
      const m = new Map<string, R>();
      for (const e of es) {
        const v = extract(e);
        const k = keyOf ? keyOf(v) : JSON.stringify(v);
        if (!m.has(k)) m.set(k, v);
      }
      return [...m.values()];
    }
    return extract(es[0]);
  });
}

export function entropyBits(model: CycleLog): Breakdown {
  const full = normalize(model);
  const span = datedSpan(full);
  const n = span?.days ?? 1;
  const dates = span ? Array.from({ length: span.days }, (_, i) => addDays(span.start, i)) : [];
  const out: Breakdown = {};
  out.header = log2(36525) + log2(MAX_DAYS) + 1 + (full.exportedAt ? 1 + 16 + 11 + 7 : 1);
  // identity: a presence bit; names as length-prefixed UTF-8; birth date as day since 1900 plus 2 bits of precision
  const p = full.patient;
  out.identity = 1 + (p ? 2 + (p.family ? 8 + 8 * utf8(p.family) : 0) + (p.given ?? []).reduce((a, g) => a + 8 + 8 * utf8(g), 0) + (p.birthDate ? 2 + 16 : 0) : 0);
  const escapes = mentionedEscapes(full);
  const { displays, texts } = collectEscapeTexts(full);
  out.declarations = conceptsBits(escapes)
    + [...displays.values(), ...texts.values()].reduce((a, l) => a + 8 + 8 * utf8(l), 0)
    + (full.custom ?? []).reduce((a, c) => a + 2 + (c.valueType === "quantity" ? 8 + 8 * utf8(c.unit) + 3 : 0)
      + (c.valueType === "components" ? 4 + c.components.reduce((b, k) => b + 2 + (k.valueType === "quantity" ? 8 + 8 * utf8(k.unit) + 3 : 0), 0) : 0), 0);

  const symKey = (v: string | CodeableConcept) => (typeof v === "string" ? (SYMPTOM_KEY_BY_KIND as any)[v] ?? v : ccToKey(v));
  const medKey = (v: string | CodeableConcept) => (typeof v === "string" ? (MEDICATION_KEY_BY_KIND as any)[v] ?? v : ccToKey(v));
  const bleeding = denseEntries(full.bleeding, dates, false, (e) => e.value);
  const pain = denseEntries(full.pain, dates, false, (e) => e.value);
  const symptoms = denseEntries(full.symptoms, dates, true, (e) => symKey(e.value)) as string[][];
  const sleep = denseEntries(full.sleep, dates, false, (e) => e.value);
  const pill = denseEntries(full.pill, dates, false, (e) => e.value);
  const volume = denseEntries(full.volume, dates, false, (e) => e.value);
  const medications = denseEntries(full.medications, dates, true, (e) => ({ code: medKey(e.code), status: e.status }), (v) => v.code) as { code: string; status: string }[][];

  out.bleeding = bestKt(bleeding.map((v) => (v == null ? 0 : BLEEDING.indexOf(v) + 1)), BLEEDING.length + 1);
  out.pain = bestKt(pain.map((v) => (v == null ? 0 : v + 1)), 12);
  const setBits = (ds: string[][]) => {
    const used = [...new Set(ds.flat())];
    return used.length ? 1 + used.reduce((a, id) => a + bestKt(ds.map((d) => (d.includes(id) ? 1 : 0)), 2), 0) : 1;
  };
  out.symptoms = BUILTIN_SYMPTOMS.length / 8 + setBits(symptoms);
  if (full.bbt) out.bbt = 1 + 1 + numberSeriesBits(denseEntries(full.bbt.entries, dates, false, (e) => e.value)); else out.bbt = 1;
  for (const s of CODED_SERIES) {
    const vals = denseEntries((full as any)[s], dates, false, (e: { date: string; value: string | CodeableConcept }) => (typeof e.value === "string" ? e.value : ccToKey(e.value))) as (string | null)[];
    const alpha = [...LEVEL_NAMES[s], ...new Set(vals.filter((v): v is string => v != null && !(LEVEL_NAMES[s] as readonly string[]).includes(v)))];
    out[s] = bestKt(vals.map((v) => (v == null ? 0 : alpha.indexOf(v) + 1)), alpha.length + 1);
  }
  out.pill = bestKt(pill.map((v) => (v == null ? 0 : PILL_LOG.indexOf(v) + 1)), 3);
  out.sleep = numberSeriesBits(sleep);
  const meds = [...new Set(medications.flat().map((e) => e.code))];
  out.medications = meds.length ? BUILTIN_MEDICATIONS.length + meds.reduce((a, code) => a + bestKt(medications.map((d) => { const e = d.find((x) => x.code === code); return e ? (e.status === "taken" ? 1 : 2) : 0; }), 3), 0) : 1;
  const gamma = (x: number) => 2 * Math.floor(log2(x + 1)) + 1;
  out.intervals = gamma((full.intervals ?? []).length) + (full.intervals ?? []).reduce((a, iv) => {
    const sOff = span ? dayDiff(span.start, iv.start) : 0;
    return a + log2(INTERVAL_KIND.length + 1) + log2(Math.max(1, n)) + log2(Math.max(1, n - sOff));
  }, 0);
  out.procedures = gamma((full.procedures ?? []).length) + (full.procedures ?? []).reduce((a, p) => {
    const dp = datePart(p.date);
    return a + log2(PROCEDURE.length + 1) + 8 + 2 + (dp.length >= 7 ? 4 : 0) + (dp.length === 10 ? 5 : 0);
  }, 0);
  out.source = 1 + (full.source ? 8 + 8 * utf8(full.source.name) + 1 + (full.source.version != null ? 8 + 8 * utf8(full.source.version) : 0) : 0);
  // conditions: built-in index (escapes are declared), status (3 values), onset (none / year / +month / +day)
  out.conditions = gamma((full.conditions ?? []).length) + (full.conditions ?? []).reduce((a, c) => a + log2(BUILTIN_CONDITIONS.length + 1) + log2(3)
    + 2 + (c.onset ? 8 + (c.onset.length >= 7 ? 4 : 0) + (c.onset.length === 10 ? 5 : 0) : 0), 0);
  out.answers = gamma((full.answers ?? []).length) + (full.answers ?? []).reduce((a, x) => a + log2(QUESTION_NAMES.length) + log2(Math.max(1, n))
    + (isCodedQuestion(x.question) ? log2(answerNames(x.question).length + 1) : 7), 0);
  out.volume = numberSeriesBits(volume);
  out.skinTemp = full.skinTemp ? 2 + numberSeriesBits(denseEntries(full.skinTemp.entries, dates, false, (e) => e.value)) : 1;
  void CONDITION_INDEX;
  out.custom = gamma((full.custom ?? []).length) + (full.custom ?? []).reduce((a, c) => {
    if (c.valueType === "boolean") {
      const vals = denseEntries(c.entries, dates, false, (e) => e.value);
      return a + bestKt(vals.map((v) => (v == null ? 0 : v ? 1 : 2)), 3);
    }
    if (c.valueType === "coded") {
      const vals = denseEntries(c.entries, dates, true, (e) => ccToKey(e.value)) as string[][];
      return a + setBits(vals);
    }
    if (c.valueType === "quantity") {
      const vals = denseEntries(c.entries, dates, false, (e) => e.value);
      return a + numberSeriesBits(vals);
    }
    // components reading: whether there is one each day, then each component as its own series over the readings
    const vals = denseEntries(c.entries, dates, false, (e: CustomComponentsEntry) => e) as (CustomComponentsEntry | null)[];
    return a + bestKt(vals.map((r) => (r ? 1 : 0)), 2) + c.components.reduce((acc, k) => {
      const kk = ccToKey(k.code);
      const col = vals.filter((r): r is CustomComponentsEntry => r != null).map((r) => r.components.find((cv) => ccToKey(cv.code) === kk)?.value ?? null);
      return acc + (k.valueType === "boolean" ? bestKt(col.map((v) => (v == null ? 0 : v ? 1 : 2)), 3)
        : k.valueType === "coded" ? setBits(col.map((v) => (v == null ? [] : [ccToKey(v as CodeableConcept)])))
        : bestKt(col.map((v) => (v == null ? 0 : 1)), 2) + numberSeriesBits(col.filter((v) => v != null) as number[]));
    }, 0);
  }, 0);
  // further entries and times of day
  out.times = 1;
  out.entries = 0;
  const offs: string[] = [];
  const customTypes = new Map((full.custom ?? []).map((c) => [ccToKey(c.code), c.valueType]));
  for (const sr of perDaySeries(full)) {
    if (!sr.entries.length) continue;
    const isSet = sr.name === "symptoms" || sr.name === "medications" || customTypes.get(sr.name) === "coded";
    const byDate = new Map<string, any[]>();
    for (const e of sr.entries) {
      const d = datePart(e.date);
      (byDate.get(d) ?? byDate.set(d, []).get(d)!).push(e);
    }
    const dayLists = [...byDate.values()];
    const extra = dayLists.map((es) => (isSet
      ? es.length - new Set(es.map((e) => (sr.name === "medications" ? medKey(e.code) : sr.name === "symptoms" ? symKey(e.value) : ccToKey(e.value)))).size
      : es.length - 1));
    if (extra.some((x) => x > 0)) out.entries += 1 + bestKt(extra.map((x) => Math.min(x, 3)), 4) + 8 * extra.reduce((a, b) => a + b, 0);
    else out.entries += 0.1;
    const v = sr.entries.map((e) => timePart(e.date));
    const ts = v.filter((t): t is string => t != null);
    if (!ts.length) { out.times += 0.1; continue; }
    if (new Set(ts).size === 1 && ts.length === v.length) { out.times += 2 + 11 + 7; continue; }
    const min = ts.map((t) => +t.slice(0, 2) * 60 + +t.slice(3, 5));
    const secs = ts.some((t) => t.length > 12);
    out.times += 2 + bestKt(v.map((t) => (t == null ? 0 : 1)), 2) + numberSeriesBits(min) + (secs ? ts.length * log2(60) : 0);
    offs.push(...ts.map((t) => t.slice(-6)));
  }
  const one = [...(full.answers ?? []).map((a) => timePart(a.date)), ...(full.procedures ?? []).map((p) => timePart(p.date))].filter((t): t is string => t != null);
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

export function factCounts(model: CycleLog) {
  const m = normalize(model);
  const bl = m.bleeding ?? [];
  return {
    bleedingDays: bl.length,
    flowFacts: bl.filter((x) => x.value !== "no-bleeding" && x.value !== "bleeding").length,
    pain: (m.pain ?? []).length,
    symptoms: (m.symptoms ?? []).length,
    bbt: (m.bbt?.entries ?? []).length,
    mucus: (m.mucus ?? []).length,
    ovulationTest: (m.ovulationTest ?? []).length,
    pdgTest: (m.progesteroneTest ?? []).length,
    pregnancyTest: (m.pregnancyTest ?? []).length,
    sex: (m.sex ?? []).length,
    mood: (m.mood ?? []).length,
    energy: (m.energy ?? []).length,
    sleep: (m.sleep ?? []).length,
    medications: (m.medications ?? []).length,
    pill: (m.pill ?? []).length,
    intervals: (m.intervals ?? []).length,
    procedures: (m.procedures ?? []).length,
    volume: (m.volume ?? []).length,
    skinTemp: (m.skinTemp?.entries ?? []).length,
    conditions: (m.conditions ?? []).length,
    answers: (m.answers ?? []).length,
    custom: (m.custom ?? []).reduce((a, c) => a + (c.valueType === "components" ? c.entries.reduce((b, e) => b + e.components.length, 0) : c.entries.length), 0),
  };
}

export async function measure(model: CycleLog) {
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
