// Byte accounting from the codec's own trace (cy_trace in cycle-log-tools.wasm). No DOM; tested in
// trace.test.ts. Costs in the trace are in 1/256 bit.

import {
  BUILTIN_CONDITIONS, BUILTIN_MEDICATIONS, BUILTIN_SYMPTOMS, CONDITION_KIND, MEDICATION_KIND, SYMPTOM_KIND,
  collectEscapeTexts, datedSpan, datePart, dayDiff, type CycleLog,
} from "../../../codecs/cycle-log/model-lib.ts";
import { CHECK_BYTES } from "../../../src/card.ts";
import { TERMS } from "./terms.ts";
import { knownLabels } from "../../core/viewer/vocab.ts";

export interface TraceSymbol { cat: string; day: number; days?: number; what: string; cost: number }
export interface Trace {
  bytes: number;
  symbols: TraceSymbol[];
  categories: Record<string, number>;
  modelledBits256: number;
  cardBits256: number;
  terminationBits256: number;
  mode: string;
}

/**
 * Display names for the trace's categories. The pages take the list of categories from the trace
 * itself; a category not named here is shown by its trace name, spelled out (see categoryName).
 */
export const CATEGORY_NAMES: Record<string, string> = {
  header: "Header (coding mode, window)",
  patient: "Identity",
  intervals: TERMS.intervals,
  procedures: TERMS.procedures,
  /* the trace's bleeding category also holds the period onsets and cycle lengths, coded first */
  bleeding: TERMS.bleeding,
  pain: "Pain",
  symptoms: "Symptoms",
  bbt: "Basal temperature",
  skinTemp: "Skin temperature",
  volume: "Measured volume",
  source: TERMS.source,
  conditions: "Reported conditions",
  answers: "Screening answers",
  mucus: "Cervical mucus",
  ovulationTest: TERMS.ovulationTest,
  progesteroneTest: TERMS.progesteroneTest,
  pregnancyTest: TERMS.pregnancyTest,
  sex: "Sexual activity",
  mood: "Mood",
  energy: "Energy",
  sleep: "Sleep",
  pill: "Pill log",
  medications: "Medications",
  custom: "Custom series",
  times: "Times of day",
  declarations: "Declarations (new concepts, systems, labels)",
  termination: "Termination",
};
/** "skinTemp" -> "Skin temp", "prior-procedures" -> "Prior procedures". */
export const categoryName = (cat: string) =>
  CATEGORY_NAMES[cat] ?? cat.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[-_]/g, " ").replace(/^./, (c) => c.toUpperCase()).replace(/ ([A-Z])(?=[a-z])/g, (_m, c: string) => ` ${c.toLowerCase()}`);

export const bits = (cost256: number) => cost256 / 256;
export const bytes = (cost256: number) => cost256 / 2048;
/** One decimal, as the pages show costs. */
const one = new Intl.NumberFormat("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
export const fmtBits = (cost256: number) => one.format(cost256 / 256);
export const fmtBytes = (cost256: number) => one.format(cost256 / 2048);

export function parseTrace(json: string): Trace {
  return JSON.parse(json) as Trace;
}

export interface CategoryRow { cat: string; name: string; cost: number; symbols: number }

/** Per-category totals from the per-symbol list, largest first. Categories with no symbols are left out. */
export function categoryRows(t: Trace): CategoryRow[] {
  const rows = new Map<string, CategoryRow>();
  for (const s of t.symbols) {
    const r = rows.get(s.cat) ?? { cat: s.cat, name: categoryName(s.cat), cost: 0, symbols: 0 };
    r.cost += s.cost; r.symbols++;
    rows.set(s.cat, r);
  }
  return [...rows.values()].sort((a, b) => b.cost - a.cost);
}

/**
 * How the card's bytes add up: one codec-reference byte, the ideal cost of every coded symbol,
 * the range coder's termination (usually a few bits saved by dropping trailing zero bytes), and the
 * card's 2-byte check (src/card.ts).
 */
export interface Reconciliation {
  codecRefBits: number;
  checkBytes: number;
  symbolBits256: number;
  categoryBits256: number;
  terminationBits256: number;
  inputBytes: number;
  cardBytes: number;
  /** Every check that must hold for the page's numbers to be the codec's numbers. */
  ok: boolean;
  problems: string[];
}

export function reconcile(t: Trace, inputBytes: number, codecRefBytes = 1, checkBytes = CHECK_BYTES): Reconciliation {
  const symbolBits256 = t.symbols.reduce((a, s) => a + s.cost, 0);
  const categoryBits256 = Object.values(t.categories).reduce((a, b) => a + b, 0);
  const problems: string[] = [];
  if (symbolBits256 !== categoryBits256) problems.push(`symbols sum to ${symbolBits256}/256 bits but categories to ${categoryBits256}/256`);
  if (categoryBits256 !== t.modelledBits256) problems.push("categories do not sum to the modelled total");
  if (t.cardBits256 !== inputBytes * 2048) problems.push(`trace card size ${t.cardBits256 / 2048} B differs from the encoded ${inputBytes} B`);
  if (t.modelledBits256 + t.terminationBits256 !== t.cardBits256) problems.push("modelled bits plus termination do not equal the card");
  if (t.bytes !== inputBytes) problems.push("trace byte count differs from the card");
  for (const [cat, total] of Object.entries(t.categories)) {
    const sum = t.symbols.filter((s) => s.cat === cat).reduce((a, s) => a + s.cost, 0);
    if (sum !== total) problems.push(`${cat}: symbols ${sum} vs category ${total}`);
  }
  return { codecRefBits: codecRefBytes * 8, checkBytes, symbolBits256, categoryBits256, terminationBits256: t.terminationBits256, inputBytes, cardBytes: inputBytes + codecRefBytes + checkBytes, ok: problems.length === 0, problems };
}

/* ------------------------------------------------------------------ */
/* Cycles                                                              */
/* ------------------------------------------------------------------ */

const BLEED = new Set(["bleeding", "light", "moderate", "heavy"]);
/** The codec's episode gap (FORMAT.md 4.5): bleeding within 7 days belongs to the same episode. */
export const EPISODE_GAP = 7;

/** Period onsets as the codec defines them: a bleed day with no bleed day in the 7 days before (0-based offsets from datedSpan(m).start). */
export function onsets(m: CycleLog): number[] {
  const sp = datedSpan(m);
  if (!sp) return [];
  const bleedDates = [
    ...new Set((m.bleeding ?? []).filter((e) => typeof e.value === "string" && BLEED.has(e.value)).map((e) => datePart(e.date))),
  ].sort();
  const out: number[] = [];
  let lastBleed = -Infinity;
  for (const date of bleedDates) {
    const d = dayDiff(sp.start, date);
    if (d - lastBleed > EPISODE_GAP) out.push(d);
    lastBleed = d;
  }
  return out;
}

export interface CycleSpan { index: number; label: string; from: number; to: number; complete: boolean }

/** Day ranges: before the first onset (if any days), then one span per onset to the day before the next. */
export function cycleSpans(m: CycleLog): CycleSpan[] {
  const sp = datedSpan(m);
  if (!sp) return [];
  const on = onsets(m);
  const out: CycleSpan[] = [];
  if (on.length === 0) return [{ index: 0, label: "whole window (no period onset)", from: 0, to: sp.days - 1, complete: false }];
  if (on[0]! > 0) out.push({ index: 0, label: "before the first period", from: 0, to: on[0]! - 1, complete: false });
  on.forEach((d, i) => {
    const next = on[i + 1];
    out.push({ index: i + 1, label: `cycle ${i + 1}`, from: d, to: next != null ? next - 1 : sp.days - 1, complete: next != null });
  });
  return out;
}

export function cycleOfDay(spans: CycleSpan[], day: number): CycleSpan | undefined {
  return spans.find((c) => day >= c.from && day <= c.to);
}

export interface CycleRow { span: CycleSpan; cost: number; symbols: number; byCat: Record<string, number> }

/** Bits per cycle, by the day each symbol describes (a run of unrecorded days counts where it starts). Whole-card symbols (day −1) are excluded. */
export function cycleRows(t: Trace, spans: CycleSpan[]): { rows: CycleRow[]; wholeCard: number; wholeCardSymbols: number } {
  const rows = spans.map((span) => ({ span, cost: 0, symbols: 0, byCat: {} as Record<string, number> }));
  let wholeCard = 0, wholeCardSymbols = 0;
  for (const s of t.symbols) {
    if (s.day < 0) { wholeCard += s.cost; wholeCardSymbols++; continue; }
    const i = spans.findIndex((c) => s.day >= c.from && s.day <= c.to);
    const r = rows[i];
    if (!r) { wholeCard += s.cost; wholeCardSymbols++; continue; }
    r.cost += s.cost; r.symbols++;
    r.byCat[s.cat] = (r.byCat[s.cat] ?? 0) + s.cost;
  }
  return { rows, wholeCard, wholeCardSymbols };
}

/** Symbols that describe a given day: the day's own symbols and any run of unrecorded days that covers it. */
export function symbolsForDay(t: Trace, day: number): { s: TraceSymbol; i: number; run: boolean }[] {
  const out: { s: TraceSymbol; i: number; run: boolean }[] = [];
  t.symbols.forEach((s, i) => {
    if (s.day < 0) return;
    const len = s.days ?? 1;
    if (day >= s.day && day < s.day + len) out.push({ s, i, run: len > 1 });
  });
  return out;
}

/** Concept glosses for trace text: built-in symptom, medication and condition names, and the card's own labels. */
export function glossary(m: CycleLog): Map<string, string> {
  const g = new Map<string, string>();
  for (let i = 0; i < BUILTIN_SYMPTOMS.length; i++) {
    g.set(BUILTIN_SYMPTOMS[i]!.id, BUILTIN_SYMPTOMS[i]!.label);
    g.set(SYMPTOM_KIND[i]!, BUILTIN_SYMPTOMS[i]!.label);
  }
  for (let i = 0; i < BUILTIN_MEDICATIONS.length; i++) {
    g.set(BUILTIN_MEDICATIONS[i]!.id, BUILTIN_MEDICATIONS[i]!.label);
    g.set(MEDICATION_KIND[i]!, BUILTIN_MEDICATIONS[i]!.label);
  }
  for (let i = 0; i < BUILTIN_CONDITIONS.length; i++) {
    g.set(BUILTIN_CONDITIONS[i]!.id, BUILTIN_CONDITIONS[i]!.label);
    g.set(CONDITION_KIND[i]!, BUILTIN_CONDITIONS[i]!.label);
  }
  // the viewer's verified labels (vital signs, escapes the samples use), by bare code as the trace spells them
  for (const [k, label] of knownLabels()) { const code = k.slice(k.indexOf("|") + 1); if (!g.has(code)) g.set(code, label); }
  const { displays, texts } = collectEscapeTexts(m);
  for (const [k, v] of displays) {
    g.set(k, v);
    const code = k.slice(k.indexOf("|") + 1);
    if (!g.has(code)) g.set(code, v);
  }
  for (const [k, v] of texts) {
    g.set(k, v);
    const code = k.slice(k.indexOf("|") + 1);
    if (!g.has(code)) g.set(code, v);
  }
  return g;
}

/* ------------------------------------------------------------------ */
/* Instructive moments                                                  */
/* ------------------------------------------------------------------ */

export interface Moment { title: string; symbol: TraceSymbol; index: number; note: string }

const isFact = (s: TraceSymbol) => s.day >= 0 && !s.days && !/not recorded/.test(s.what);

/**
 * Picks a few symbols worth pointing at, all from the trace itself:
 *  - the cheapest and the most expensive recorded day-level facts;
 *  - the first and the cheapest predicted cycle length;
 *  - a surprise: the most expensive spotting day, missed pill, or not-taken medication.
 */
export function moments(t: Trace): Moment[] {
  const out: Moment[] = [];
  const idx = (s: TraceSymbol) => t.symbols.indexOf(s);
  const facts = t.symbols.filter(isFact);
  if (facts.length) {
    const cheap = facts.reduce((a, b) => (b.cost < a.cost ? b : a));
    const dear = facts.reduce((a, b) => (b.cost > a.cost ? b : a));
    out.push({ title: "Cheapest recorded fact", symbol: cheap, index: idx(cheap), note: "the model expected exactly this" });
    out.push({ title: "Most expensive recorded fact", symbol: dear, index: idx(dear), note: "the model gave this a low probability" });
  }
  const runs = t.symbols.filter((s) => (s.days ?? 1) >= 7);
  if (runs.length) {
    const bestRun = runs.reduce((a, b) => ((b.days ?? 1) > (a.days ?? 1) ? b : a));
    out.push({ title: "Longest quiet stretch", symbol: bestRun, index: idx(bestRun), note: `${bestRun.days} unrecorded days folded together at ${(bestRun.cost / 256 / (bestRun.days ?? 1)).toFixed(2)} bits/day` });
  }
  const decls = t.symbols.filter((s) => s.cat === "declarations");
  if (decls.length) {
    const d0 = decls[0]!;
    out.push({ title: "First concept declaration", symbol: d0, index: idx(d0), note: "spelled out once; later uses refer back to it" });
  }
  const surprises = t.symbols.filter((s) => s.day >= 0 && /spotting|: missed|not-taken|excluded/.test(s.what));
  if (surprises.length) {
    const s = surprises.reduce((a, b) => (b.cost > a.cost ? b : a));
    const peers = t.symbols.filter((x) => x.cat === s.cat && isFact(x)).map((x) => x.cost).sort((a, b) => a - b);
    const median = peers[peers.length >> 1] ?? 0;
    out.push({ title: "A surprise", symbol: s, index: idx(s), note: `the median recorded ${categoryName(s.cat).toLowerCase()} day costs ${fmtBits(median)} bits` });
  }
  return out;
}

/** Recorded facts and their cost in one category: count, total, mean, and how the first and last thirds compare. */
export function learningCurve(t: Trace, cat: string): { n: number; total: number; firstThird: number; lastThird: number } | null {
  const facts = t.symbols.filter((s) => s.cat === cat && isFact(s));
  if (facts.length < 9) return null;
  const k = Math.floor(facts.length / 3);
  const mean = (xs: TraceSymbol[]) => xs.reduce((a, s) => a + s.cost, 0) / xs.length;
  return { n: facts.length, total: facts.reduce((a, s) => a + s.cost, 0), firstThird: mean(facts.slice(0, k)), lastThird: mean(facts.slice(-k)) };
}
