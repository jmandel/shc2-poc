/**
 * reductions.ts — the measurements behind REDUCTIONS.md: how much space a card needs to carry
 * everything as recorded, and what each reduction option (approved or not) buys.
 *
 *   bun codecs/cycle-log/lift/reductions.ts            measures; writes reductions/*.json and REDUCTIONS.md
 *   bun codecs/cycle-log/lift/reductions.ts --render   rewrites REDUCTIONS.md from reductions/*.json
 *
 * Every number is a real encode of a persona (or of a synthetic series where no persona exercises
 * a measure enough), using the codec's own trace for the breakdown. Unapproved options are applied
 * with `experimental: true`, which only measurement uses.
 */
import { mkdirSync } from "node:fs";
import { MODULE, TOOLS, encodeModel, load, traceCard } from "../codec-host.ts";
import { MOOD_MAP } from "../coarsen.ts";
import { MOOD, SYMPTOM_KEY_BY_KIND, addDays, ccToKey, countFacts, datePart, datedSpan, isTextOnlyKey, normalize, perDaySeries, textFromKey, timePart, toHundredths, type CycleLog, type SymptomKind } from "../model.ts";
import { SAMPLES } from "../sample.ts";
import { CARD_OVERHEAD, apply, capacity, cardBytesWith, greedy, moduleEncoder, versionFor, type Measured } from "./plan.ts";
import { APPROVED_STEPS, PARENTS, allowed, applyStep, approvalOf, candidates, effectOf, optionKey, roundTime, sameGrid, type RankedStep, type Step } from "./steps.ts";

const OUT = new URL("./reductions/", import.meta.url);
mkdirSync(OUT, { recursive: true });
const mod = await load(MODULE), tools = await load(TOOLS);
const enc = moduleEncoder(mod);
const LINES = [{ name: "22-L", bytes: capacity(22, "L", "viewer") }, { name: "25-L", bytes: capacity(25, "L", "viewer") }];
const bytesOf = (m: CycleLog) => cardBytesWith(enc, m);
const qr = (n: number) => { const v = versionFor(n, "L", "viewer"); return v ? `${v}-L` : "over 40-L"; };
const flagged = (m: CycleLog): CycleLog => ({ ...normalize(m), reduced: true });
const exp = { experimental: true };
const RENDER = Bun.argv.includes("--render");
const saved = async (f: string) => Bun.file(new URL(`${f}.json`, OUT)).json();
const fmt = (n: number, d = 0) => (Number.isFinite(n) ? n.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d }) : "–");
const personas = SAMPLES.map((s) => ({ name: s.name, model: normalize(s.model) }));

/** A step id or option key with system URLs shortened as the trace writes them. */
const shortStep = (id: string) => id.replace(/custom:/g, "").replace(/http:\/\/loinc\.org\|/g, "LOINC ").replace(/https?:\/\/[^|,)>:]*\/([^/|,)>:]+)\|/g, "$1|");

/* ---------------- trace: bits per series, times of day per series ---------------- */

/** The short name the codec's trace uses for a concept: LOINC 8867-4, SNOMED CT 25064002, or the system's last segment | code. */
const traceName = (code: string) => {
  if (isTextOnlyKey(code)) return JSON.stringify(textFromKey(code));
  if (/^\d+$/.test(code)) return `SNOMED CT ${code}`;
  if (code.startsWith("http://loinc.org|")) return `LOINC ${code.slice(17)}`;
  const i = code.lastIndexOf("|");
  return i < 0 ? code : `${code.slice(0, i).split("/").pop()}|${code.slice(i + 1)}`;
};
const label = (code: string) => code.replace(/^times: /, "").split(" > ").map((c) => (isTextOnlyKey(c) || c.includes("|") || /^\d+$/.test(c) ? traceName(c) : c)).join(" > ").replace(/^/, code.startsWith("times: ") ? "times: " : "");
/** Bits per part of the card from the codec's trace: built-in series by name, custom series by code, times of day per series. */
function traceBits(m: CycleLog): Map<string, number> {
  const e = encodeModel(mod, JSON.stringify(normalize(m)));
  if (e.status) throw new Error(e.text);
  const t = JSON.parse(traceCard(tools, e.bytes).text);
  const out = new Map<string, number>();
  const add = (k: string, c: number) => out.set(k, (out.get(k) ?? 0) + c / 256);
  const customs = (m.custom ?? []).map((c) => ccToKey(c.code));
  let current = "custom (header)";
  for (const s of t.symbols) {
    if (s.cat === "times") {
      const mm = /^(.*) times of day:/.exec(s.what);
      if (!mm) { add("times: card header", s.cost); continue; }
      const name = mm[1].replace(/^custom /, "");
      const code = customs.find((c) => name === traceName(c) || name.startsWith(`${traceName(c)} `)) ?? name;
      add(`times: ${code}`, s.cost);
      continue;
    }
    if (s.cat === "custom") {
      if (s.what.startsWith("custom series ")) current = customs.find((c) => s.what.startsWith(`custom series ${traceName(c)} `)) ?? s.what;
      add(/^number of custom series/.test(s.what) ? "custom (header)" : current, s.cost);
      continue;
    }
    add(s.cat, s.cost);
  }
  return out;
}
/** Recorded entries (and timed entries) per series. */
function entryCounts(m: CycleLog): Map<string, { n: number; timed: number }> {
  const out = new Map<string, { n: number; timed: number }>();
  for (const sr of perDaySeries(m)) {
    let n = 0, timed = 0;
    for (const e of sr.entries) { n++; if (timePart(e.date) != null) timed++; }
    if (n) out.set(sr.name, { n, timed });
  }
  return out;
}

/* ---------------- 1. space to carry everything ---------------- */

const space: any[] = RENDER ? await saved("space") : personas.map((p) => {
  const bytes = bytesOf(p.model);
  const bits = traceBits(p.model);
  const counts = entryCounts(p.model);
  const rows = [...bits.entries()].map(([part, b]) => {
    const series = part.startsWith("times: ") ? part.slice(7) : part;
    const c = counts.get(series);
    const per = c ? (part.startsWith("times: ") ? c.timed : c.n) : 0;
    return { part, bits: b, bytes: b / 8, entries: per, bitsPerEntry: per ? b / per : null };
  }).filter((r) => r.bits >= 4).sort((a, b) => b.bits - a.bits);
  return { persona: p.name, days: datedSpan(p.model)?.days ?? 0, cardBytes: bytes, qr: qr(bytes), facts: countFacts(p.model), rows };
});

/* ---------------- 2. space versus resolution ---------------- */

/** A measure: a series and its rungs, each applied to a model; bits per value measured on the series' own trace lines. */
interface Measure { measure: string; unit: string; series: string; rungs: { label: string; steps: Step[] }[] }
function measuresOf(m: CycleLog): Measure[] {
  const out: Measure[] = [];
  const cs = candidates(m, {}, { unapproved: true });
  const by = (f: (c: RankedStep) => boolean) => cs.filter(f);
  for (const s of ["bbt", "skinTemp", "sleep", "volume"]) {
    const g = by((c) => c.kind === "grid" && c.scope === s);
    if (!g.length) continue;
    const unit = s === "bbt" ? m.bbt!.unit : s === "skinTemp" ? m.skinTemp!.unit : s === "sleep" ? "min" : "mL";
    const show = (x: any) => (s === "bbt" || s === "skinTemp" ? `${Number(x) / 100}` : `${x}`);
    out.push({ measure: s, unit, series: s, rungs: [...g.map((c) => ({ label: `${show(c.param)} ${unit}`, steps: [c as Step] })), { label: "omit", steps: [{ kind: "omit", scope: s }] }] });
  }
  for (const c of m.custom ?? []) {
    const ck = ccToKey(c.code);
    if (c.valueType === "quantity") {
      const g = by((x) => x.kind === "grid" && x.scope === `custom:${ck}`);
      out.push({ measure: label(ck), unit: c.unit, series: ck, rungs: [...g.map((x) => ({ label: `${x.param} ${c.unit}`, steps: [x as Step] })), { label: "omit", steps: [{ kind: "omit", scope: `custom:${ck}` }] }] });
    } else if (c.valueType === "components") for (const k of c.components) if (k.valueType === "quantity") {
      const kk = ccToKey(k.code);
      const g = by((x) => x.kind === "grid" && x.scope === `custom:${ck}` && x.component === kk);
      out.push({ measure: `${label(ck)} > ${label(kk)}`, unit: k.unit, series: ck, rungs: [...g.map((x) => ({ label: `${x.param} ${k.unit}`, steps: [x as Step] })), { label: "omit (the whole reading series)", steps: [{ kind: "omit", scope: `custom:${ck}` }] }] });
    }
  }
  const scale = (series: string, kind: string, f: (c: RankedStep) => string) => {
    const g = by((c) => c.kind === kind && c.scope === series);
    if (g.length || entryCounts(m).has(series)) out.push({ measure: series, unit: "level", series, rungs: [...g.map((c) => ({ label: f(c), steps: [c as Step] })), { label: "omit", steps: [{ kind: "omit", scope: series }] }] });
  };
  scale("mood", "points", (c) => `${c.param}-point scale`);
  scale("energy", "points", (c) => `${c.param}-point scale`);
  scale("pain", "bands", () => "4 bands (0, 2, 5, 8)");
  const fl = by((c) => c.kind === "flow");
  if (fl.length) out.push({ measure: "bleeding (flow level)", unit: "level", series: "bleeding", rungs: [{ label: "bleeding, amount not recorded", steps: [fl[0] as Step] }] });
  // times of day per timed series
  for (const [series, c] of entryCounts(m)) if (c.timed) {
    const scope = perDaySeries(m).some((x) => x.name === series && (m.custom ?? []).some((cc) => ccToKey(cc.code) === series)) ? `custom:${series}` : series;
    const ts = by((x) => x.kind === "times" && x.scope === scope);
    if (!ts.length) continue;
    out.push({ measure: `times of day: ${label(series)}`, unit: "time", series: `times: ${series}`, rungs: ts.map((x) => ({ label: x.param === "drop" ? "none" : `${x.param} min`, steps: [x as Step] })) });
  }
  return out;
}

/** Persona-independent where possible: each measure on the persona with the most recorded values of it. */
const resolution: any[] = RENDER ? await saved("resolution") : [];
if (!RENDER) {
  const seen = new Map<string, { persona: string; m: CycleLog; meas: Measure; n: number }>();
  for (const p of personas) for (const meas of measuresOf(p.model)) {
    const key = meas.measure.replace(/^times of day: .*/, (x) => x);
    const counts = entryCounts(p.model);
    const base = meas.series.startsWith("times: ") ? meas.series.slice(7) : meas.series;
    const n = meas.series.startsWith("times: ") ? counts.get(base)?.timed ?? 0 : counts.get(base)?.n ?? 0;
    if (!seen.has(key) || seen.get(key)!.n < n) seen.set(key, { persona: p.name, m: p.model, meas, n });
  }
  for (const [measure, { persona, m, meas, n }] of seen) {
    const base = traceBits(m), bytes0 = bytesOf(m);
    const part = meas.series;
    const b0 = base.get(part) ?? 0;
    const rows: any[] = [{ resolution: "as recorded", bitsPerValue: n ? b0 / n : null, seriesBytes: b0 / 8, cardBytes: bytes0 }];
    for (const r of meas.rungs) {
      const after = r.steps.reduce((x, s) => applyStep(x, s, exp), m);
      const tb = r.label.startsWith("omit") ? 0 : traceBits(after).get(part) ?? 0;
      rows.push({ resolution: r.label, option: r.steps.map(optionKey).join(" + "), bitsPerValue: n ? tb / n : null, seriesBytes: tb / 8, cardBytes: bytesOf(flagged(after)) });
    }
    const days = datedSpan(m)?.days ?? 1;
    resolution.push({ measure, unit: meas.unit, persona, values: n, days, perDay: n / days, rows: rows.map((r) => ({ ...r, bytesPerYear: r.bitsPerValue == null ? null : (r.bitsPerValue * n * 365) / days / 8 })) });
  }
}

/* ---------------- 3. every option on every persona ---------------- */

/** The card after every approved option of classes 0–2 (time drops, labels, flow-none): what the other options are measured against. */
function milderBaseline(m: CycleLog): CycleLog {
  let x = m;
  for (let guard = 0; guard < 50; guard++) {
    const c = candidates(x).find((s) => s.lossClass <= 2 && s.effect === "omits" && !(s.kind === "times" && s.scope === "all"));
    if (!c) break;
    x = applyStep(x, c);
  }
  return x;
}
const near = (a: number) => Math.round(a * 1000) / 1000;
/** What an option changes, from the recorded values: rounding errors, collapsed levels, facts left out. */
function changes(m: CycleLog, s: RankedStep): any {
  const diffs: number[] = [];
  const nums = (vals: number[], g: number, k = 1) => { for (const v of vals) diffs.push(Math.abs(Math.floor(v / g + 0.5) * g - v) / k); };
  const series = (name: string) => perDaySeries(m).find((x) => x.name === name)!;
  const values = (name: string) => series(name).entries.map((e) => e.value);
  if (s.kind === "grid") {
    const g = Number(s.param);
    if (s.scope === "bbt" || s.scope === "skinTemp") nums(values(s.scope).map((v: number) => toHundredths(v)!), g, 100);
    else if (s.scope === "sleep" || s.scope === "volume") nums(values(s.scope), g);
    else {
      const c: any = m.custom!.find((x) => `custom:${ccToKey(x.code)}` === s.scope);
      if (s.component) {
        nums(c.entries.map((e: any) => e.components.find((cv: any) => ccToKey(cv.code) === s.component)?.value).filter((v: any) => v != null), g, 1);
      } else nums(values(ccToKey(c.code)), g, 1);
    }
    const changed = diffs.filter((d) => d > 1e-9).length;
    return { values: diffs.length, changed, maxAbs: near(Math.max(0, ...diffs)), meanAbs: near(diffs.reduce((a, b) => a + b, 0) / Math.max(1, diffs.length)) };
  }
  if (s.kind === "times" && s.param !== "drop") {
    const g = Number(s.param);
    const min = (t: string) => +t.slice(0, 2) * 60 + +t.slice(3, 5) + (t.length === 14 ? +t.slice(6, 8) / 60 : 0);
    const ts: string[] = [];
    const scopes = s.scope === "all" ? null : [s.scope];
    for (const sr of perDaySeries(m)) { const sc = (m.custom ?? []).some((c) => ccToKey(c.code) === sr.name) ? `custom:${sr.name}` : sr.name; if (!scopes || scopes.includes(sc)) for (const e of sr.entries) { const t = timePart(e.date); if (t) ts.push(t); } }
    if (!scopes || s.scope === "events") for (const a of [...(m.answers ?? []), ...(m.procedures ?? [])]) { const t = timePart(a.date); if (t) ts.push(t); }
    for (const t of ts) diffs.push(Math.abs(min(roundTime(t, g)) - min(t)));
    return { values: ts.length, changed: diffs.filter((d) => d > 1e-9).length, maxAbs: near(Math.max(0, ...diffs)), meanAbs: near(diffs.reduce((a, b) => a + b, 0) / Math.max(1, diffs.length)), unit: "min" };
  }
  const collapse = (vs: any[], f: (v: any) => any) => {
    const into: Record<string, Record<string, number>> = {};
    let changed = 0;
    for (const v of vs) { const w = f(v); if (JSON.stringify(w) !== JSON.stringify(v)) changed++; ((into[String(w)] ??= {})[String(v)] ??= 0); into[String(w)][String(v)]++; }
    return { values: vs.length, changed, into };
  };
  if (s.kind === "points" && s.scope === "mood") return collapse(values("mood"), (v) => { const i = (MOOD as readonly string[]).indexOf(v); return i < 0 ? v : MOOD[MOOD_MAP[s.param as 5 | 3][i] - 1]; });
  if (s.kind === "points") { const E: any = { exhausted: "low", low: "low", high: "high", energized: "high" }; return collapse(values("energy"), (v) => E[v] ?? v); }
  if (s.kind === "bands") return collapse(values("pain"), (v) => (v === 0 ? 0 : v <= 3 ? 2 : v <= 6 ? 5 : 8));
  if (s.kind === "flow") return collapse(values("bleeding"), (v) => (["spotting", "light", "moderate", "heavy"].includes(v) ? "bleeding" : v));
  if (s.kind === "parent") { const p = PARENTS.find((x) => x.scope === s.scope && x.to === s.param)!; return collapse(s.scope === "sex" ? values("sex") : values("symptoms").map((c: any) => (typeof c === "string" ? SYMPTOM_KEY_BY_KIND[c as SymptomKind] : ccToKey(c))), (v) => (p.from.includes(v) ? p.to : v)); }
  if (s.kind === "history") {
    const len = s.param === "year" ? 4 : 7;
    const ds = [...(m.procedures ?? []).map((p) => datePart(p.date)), ...(m.conditions ?? []).map((c) => c.onset).filter(Boolean) as string[], ...(m.patient?.birthDate ? [m.patient.birthDate] : [])];
    return { values: ds.length, changed: ds.filter((d) => d.length > len).length };
  }
  const after = applyStep(m, s, exp);
  return { factsLeftOut: countFacts(m) - countFacts(after) };
}
const options: any[] = RENDER ? await saved("options") : personas.map((p) => {
  const bytes = bytesOf(p.model);
  const base = milderBaseline(p.model), baseBytes = bytesOf(flagged(base));
  const baseKeys = new Set(candidates(base, {}, { unapproved: true }).map((c) => c.id));
  const rows = candidates(p.model, {}, { unapproved: true }).map((c) => {
    const alone = bytesOf(flagged(applyStep(p.model, c, exp)));
    const marginal = baseKeys.has(c.id) ? baseBytes - bytesOf(flagged(applyStep(base, c, exp))) : null;
    return { id: c.id, option: optionKey(c), effect: c.effect, approval: c.approval, lossClass: c.lossClass, savedAlone: bytes - alone, pctAlone: ((bytes - alone) / bytes) * 100, savedAfterMilder: marginal, changes: changes(p.model, c), lost: c.lost };
  });
  return { persona: p.name, cardBytes: bytes, baselineBytes: baseBytes, rows };
});

/* ---------------- 4. what reaches each size line, under which regime ---------------- */

const ALTERING_KINDS = ["times-round", "grid", "history", "points", "bands", "flow", "parent"] as const;
const kindOf = (s: Step) => (s.kind === "times" && s.param !== "drop" ? "times-round" : s.kind);
/** The planner's greedy order with a given set of allowed options; stops at the line. */
function reach(m: CycleLog, target: number, allow: (s: RankedStep) => boolean) {
  let state = m, bytes = bytesOf(m);
  const steps: { id: string; bytes: number; effect: string }[] = [];
  const applied: Step[] = [];
  // a coarser rung on a part already rounded replaces the earlier one (apply rounds once, from the recorded values)
  const after = (c: Step) => (applied.some((a) => sameGrid(a, c)) ? apply(m, [...applied, c], exp) : applyStep(state, c, exp));
  for (let round = 0; round < 120 && bytes > target; round++) {
    const next = new Map<string, CycleLog>();
    const cands: Measured[] = candidates(state, {}, { unapproved: true }).filter(allow).map((c) => {
      const x = after(c); next.set(c.id, x);
      const b = bytesOf(flagged(x));
      return { ...c, before: bytes, bytes: b, saved: bytes - b, fresh: true };
    });
    const pick = greedy(cands, { model: state, bytes, target, applied: [] });
    if (!pick) break;
    state = next.get(pick.id)!; bytes = pick.bytes; applied.push(pick);
    steps.push({ id: pick.id, bytes, effect: pick.effect });
  }
  return { met: bytes <= target, bytes, steps, omitted: steps.filter((s) => s.id.startsWith("omit(")).map((s) => s.id.slice(5, -1)) };
}
const regimes: any[] = RENDER ? await saved("regimes") : personas.map((p) => {
  const have = new Set(candidates(p.model, {}, { unapproved: true }).filter((c) => c.effect === "alters").map(kindOf));
  const lines = LINES.map((line) => {
    const out: any = { line: line.name, bytes: line.bytes };
    out.omissionsOnly = reach(p.model, line.bytes, (c) => c.effect === "omits" && allowed(c));
    out.asApproved = reach(p.model, line.bytes, (c) => allowed(c));
    if (!out.omissionsOnly.met || out.omissionsOnly.steps.length) {
      out.withOne = Object.fromEntries(ALTERING_KINDS.filter((k) => have.has(k)).map((k) => [k, reach(p.model, line.bytes, (c) => (c.effect === "omits" && allowed(c)) || kindOf(c) === k)]));
      out.everything = reach(p.model, line.bytes, () => true);
    }
    return out;
  });
  return { persona: p.name, cardBytes: bytesOf(p.model), lines };
});

/* ---------------- write ---------------- */

if (!RENDER) for (const [f, d] of Object.entries({ space, resolution, options, regimes })) await Bun.write(new URL(`${f}.json`, OUT), JSON.stringify(d, null, 1));

const md: string[] = [];
const p = (s = "") => md.push(s);
p("# Reductions: space and resolution");
p("");
p("Generated by `reductions.ts` (`bun codecs/cycle-log/lift/reductions.ts`); the data are in `reductions/*.json`. Card bytes include the 3-byte codec reference and check. Size lines with the viewer link at level L: " + LINES.map((l) => `Version ${l.name} = ${fmt(l.bytes)} bytes`).join(", ") + ". Unapproved options were applied for measurement only.");
p("");
p("## 1. Space to carry everything as recorded");
p("");
p("| persona | days | facts | card bytes | QR | largest parts (bytes) |");
p("|---|---:|---:|---:|---|---|");
for (const s of space) p(`| ${s.persona} | ${s.days} | ${fmt(s.facts)} | ${fmt(s.cardBytes)} | ${s.qr} | ${s.rows.slice(0, 4).map((r) => `${label(r.part)} ${fmt(r.bytes)}`).join(", ")} |`);
p("");
p("Per part, from the codec's trace: bytes, recorded entries, bits per entry. A `times:` line is the times of day of that series (bits per timed entry).");
for (const s of space) {
  p("");
  p(`**${s.persona}**, ${fmt(s.cardBytes)} bytes (${s.qr})`);
  p("");
  p("| part | bytes | entries | bits per entry |");
  p("|---|---:|---:|---:|");
  for (const r of s.rows) p(`| ${label(r.part)} | ${fmt(r.bytes, 1)} | ${r.entries ? fmt(r.entries) : ""} | ${r.bitsPerEntry != null ? fmt(r.bitsPerEntry, 1) : ""} |`);
}
p("");
p("## 2. Space versus resolution, per measure");
p("");
p("Each measure on the persona with the most recorded values of it; every measure is exercised by at least one persona, so no synthetic series was needed. Bits per value from the series' own trace lines; bytes a year = bits per value × the persona's values per day × 365 / 8. Card bytes: the whole card after that option alone. The column for clinical significance is left for the evidence review.");
for (const r of resolution) {
  p("");
  const reading = r.measure.includes(" > ");
  p(`**${label(r.measure)}** (${r.unit}), measured on ${r.persona}: ${fmt(r.values)} ${reading ? "readings" : "values"} in ${r.days} days (${fmt(r.perDay, 2)} a day)${reading ? "; bits are per whole reading (every component), the rung rounds this component only" : ""}`);
  p("");
  p("| resolution | bits per value | bytes a year | card bytes | clinically significant difference |");
  p("|---|---:|---:|---:|---|");
  for (const x of r.rows) p(`| ${x.resolution} | ${x.bitsPerValue != null ? fmt(x.bitsPerValue, 2) : "–"} | ${x.bytesPerYear != null ? fmt(x.bytesPerYear) : "–"} | ${fmt(x.cardBytes)} | |`);
}
p("");
p("## 3. Every option on every persona");
p("");
p("Saved alone: on the untouched card. After milder: on the card after every approved time-of-day drop, label drop and flow-none drop (blank where the option no longer applies there). Negative savings make the card larger. Changes: for rounding, values changed of values, the largest and the mean absolute difference; for scales, values changed; for omissions, facts left out.");
for (const o of options) {
  p("");
  p(`**${o.persona}**, ${fmt(o.cardBytes)} bytes; after milder omissions ${fmt(o.baselineBytes)} bytes`);
  p("");
  p("| option | effect | approval | saved alone | % | saved after milder | changes |");
  p("|---|---|---|---:|---:|---:|---|");
  for (const r of o.rows) {
    const c = r.changes;
    const ch = c.factsLeftOut != null ? `${fmt(c.factsLeftOut)} facts left out` : c.maxAbs != null ? `${fmt(c.changed)} of ${fmt(c.values)} changed; max ${c.maxAbs}${c.unit ? ` ${c.unit}` : ""}, mean ${c.meanAbs}` : `${fmt(c.changed)} of ${fmt(c.values)} changed`;
    p(`| ${shortStep(r.option)} | ${r.effect} | ${r.approval} | ${fmt(r.savedAlone)} | ${fmt(r.pctAlone, 1)} | ${r.savedAfterMilder != null ? fmt(r.savedAfterMilder) : ""} | ${ch} |`);
  }
}
p("");
p("## 4. What reaches each size line, under which regime");
p("");
p("The planner's order with a given set of options allowed: the lowest loss class that saves bytes first, whole parts least important first, until the card fits (not a proven minimum). Omissions only: the approved omissions. As approved: every approved option (APPROVED_STEPS). With one altering kind: the approved omissions plus every rung of that kind, approved or not. Everything: every option. Personas whose untouched card fits both lines are not listed.");
const partName = (id: string) => label(id.replace(/^omit\((custom:)?/, "").replace(/\)$/, ""));
for (const r of regimes) {
  if (r.lines.every((l: any) => !l.omissionsOnly.steps.length)) continue;
  p("");
  p(`**${r.persona}**, ${fmt(r.cardBytes)} bytes (${qr(r.cardBytes)})`);
  p("");
  p("| line | regime | result | parts omitted | steps |");
  p("|---|---|---|---|---|");
  for (const l of r.lines) {
    if (!l.omissionsOnly.steps.length) { p(`| ${l.line} | – | fits untouched | | |`); continue; }
    const regs: [string, any][] = [["omissions only", l.omissionsOnly], ["as approved", l.asApproved], ...ALTERING_KINDS.filter((k) => l.withOne?.[k]).map((k) => [`with ${k}`, l.withOne[k]] as [string, any]), ["everything", l.everything]];
    for (const [name, x] of regs) p(`| ${l.line} | ${name} | ${x.met ? "fits" : "does not fit"}, ${fmt(x.bytes)} B, ${x.steps.length} steps | ${x.omitted.map(partName).join(", ") || "none"} | ${x.steps.map((s: any) => shortStep(s.id)).join("; ")} |`);
  }
}
p("");
p("## 5. What each altering kind buys");
p("");
p("Best saving alone: the largest saving of any rung of the kind on any persona, on the untouched card. Spares a part: lines where the kind, added to today's options, fits with fewer parts omitted than omissions alone (the parts it spares).");
p("");
p("| kind | best saving alone | median saving alone (personas where it applies) | spares a part |");
p("|---|---|---:|---|");
for (const k of ALTERING_KINDS) {
  const rows = options.flatMap((o: any) => o.rows.filter((x: any) => x.effect === "alters" && (k === "times-round" ? x.option.startsWith("times:round") : x.option.startsWith(`${k}:`) || x.option === k)).map((x: any) => ({ ...x, persona: o.persona, card: o.cardBytes })));
  if (!rows.length) { p(`| ${k} | not applicable on any persona | | |`); continue; }
  const best = rows.reduce((a: any, b: any) => (b.savedAlone > a.savedAlone ? b : a));
  const perPersona = [...new Set(rows.map((x: any) => x.persona))].map((pn) => Math.max(...rows.filter((x: any) => x.persona === pn).map((x: any) => x.pctAlone))).sort((a, b) => a - b);
  const med = perPersona[perPersona.length >> 1];
  const spares: string[] = [];
  for (const r of regimes) for (const l of r.lines) {
    const w = l.withOne?.[k];
    if (!w || !l.omissionsOnly.steps.length) continue;
    const gone = l.omissionsOnly.omitted.filter((x: string) => !w.omitted.includes(x));
    if ((w.met && !l.omissionsOnly.met) || gone.length) spares.push(`${r.persona} ${l.line}: ${gone.map(partName).join(", ") || "fits where omission alone does not"}`);
  }
  p(`| ${k} | ${fmt(best.savedAlone)} B (${fmt(best.pctAlone, 1)} %), ${shortStep(best.option)} on ${best.persona} | ${fmt(med, 1)} % | ${spares.join("; ") || "none"} |`);
}
p("");
p("Where an option makes the card larger (negative saving alone):");
p("");
p("| persona | option | bytes |");
p("|---|---|---:|");
for (const o of options) for (const x of o.rows) if (x.savedAlone < 0) p(`| ${o.persona} | ${shortStep(x.option)} | ${fmt(x.savedAlone)} |`);
p("");
p("## Interactions");
p("");
p("- Times of day shared across series: series logged at one check-in share their times, and the codec codes a shared time once. Rounding or dropping the times of one series breaks the sharing, so a per-series time rung can be worth less than its table value or make the card larger (the negative rows above: mood and energy on timestamped, blood pressure on bp-twice-daily); card-wide time rungs keep the sharing.");
p("- Predictions: the codec predicts many values from the cycle (period day, days before a period) and from the previous value. Leaving out bleeding makes power-tracker's card larger (the other series lose their cycle context); a coarser grid on a value the codec predicts well (caffeine on wellness-diary) can cost more than it saves.");
p("- Order: savings are not additive. Section 3's \"after milder\" column is measured after the approved time, label and flow-none options; section 4 shows the sums along the planner's path.");
p("");
p("## The approval table as it stands");
p("");
p("| key | status |");
p("|---|---|");
for (const [k, v] of Object.entries(APPROVED_STEPS)) p(`| ${k} | ${v.status} |`);
await Bun.write(new URL("./REDUCTIONS.md", import.meta.url), md.join("\n") + "\n");
console.log("wrote REDUCTIONS.md and reductions/*.json");
void effectOf; void addDays; void CARD_OVERHEAD;
