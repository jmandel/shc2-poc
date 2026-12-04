/**
 * steps.ts — named, ordered ways to make a cycle-year model smaller, as data.
 *
 *   candidates(model, hints) → the steps that can still be taken, each ladder from mild to severe
 *   applyStep(model, step)   → the reduced model (deterministic; normalize()d; validate()s)
 *
 * A step is { kind, scope, param } plus what the planner needs to rank it: its loss
 * class, its loss units within the class, and a sentence saying what is lost. Steps never
 * leave a completeness statement ("coverage", status complete) asserting more than the
 * reduced card holds: a step that removes or thins a part removes or narrows the
 * statements about it (see narrowCoverage).
 *
 * Loss classes (LIFT.md has the rationale; the order is a proposal for the owner):
 *   0 none          representation only
 *   1 presentation  display text, the scale control a negative was logged with
 *   2 precision     numeric resolution and history dates
 *   3 scale         ordinal scales collapsed, codes merged into a verified parent
 *   4 omission      a whole series (or its explicit negatives), least important first
 *   5 window        the tracking window shortened from the oldest end
 */
import {
  BUILTIN_CONCEPTS, COVERAGE_SERIES, MOOD, R4_VITAL_SIGN_CODES, VITAL_SIGN_PROFILES, WELL_KNOWN_SYSTEMS, addDays, coverageSeriesKey, lastDayOf, normalize, parseConcept,
  type ConceptKey, type Coverage, type CycleYear,
} from "../model.ts";
import { MOOD_MAP } from "../coarsen.ts";

export type LossClass = 0 | 1 | 2 | 3 | 4 | 5;
export const LOSS_CLASSES: Record<LossClass, string> = {
  0: "none: representation only", 1: "presentation", 2: "precision", 3: "scale", 4: "omission", 5: "window",
};
export interface Step {
  kind: "labels" | "flow-none" | "grid" | "history" | "points" | "parent" | "flow" | "bands" | "negatives" | "omit" | "window";
  /** Which part of the card: a series name, "custom:<code>", "history", "window", or "other" / "redundant" for labels. */
  scope: string;
  /** For a step on one component of a components series (a reading such as blood pressure): the component's code. */
  component?: string;
  param?: number | string;
}
export interface RankedStep extends Step { id: string; lossClass: LossClass; loss: number; lost: string }

/**
 * Parts of the card from least to most clinically important (the default priority).
 * Omission (class 4) drops them in this order; the weight of a part (its position, 1-based)
 * also scales the loss units of every finer step on it. One table, easy to change.
 */
export const PRIORITY: { part: string; why: string }[] = [
  { part: "source", why: "provenance (the exporting app); the data do not depend on it" },
  { part: "energy", why: "a 4-point self-rating with no clinical threshold" },
  { part: "mood", why: "a 7-point valence; useful for premenstrual patterns, rarely decisive" },
  { part: "sleep", why: "wellness context; large and noisy, little cycle information" },
  { part: "skinTemp", why: "a wearable's nightly temperature; overlaps BBT where both exist, device-specific" },
  { part: "custom", why: "app- or person-specific series; their meaning rests on labels a receiver may not know" },
  { part: "sex", why: "fertility context; sensitive, and rarely needed by a receiver" },
  { part: "mucus", why: "fertility-awareness sign; meaningful mainly to the person's own method" },
  { part: "symptoms", why: "premenstrual and dysmenorrhea pattern; often summarized by pain" },
  { part: "ovulationTest", why: "ovulation timing; partly recoverable from BBT" },
  { part: "progesteroneTest", why: "confirms ovulation; rare" },
  { part: "bbt", why: "biphasic pattern: ovulation and luteal length" },
  { part: "vitals", why: "measured clinical signs (blood pressure, heart rate, weight, ...) on R4 vital-sign codes: a receiver may act on them, but the card is a cycle record and a clinic usually measures these itself" },
  { part: "medications", why: "analgesics, tranexamic acid, iron: treatment context" },
  { part: "pill", why: "adherence explains breakthrough bleeding on the pill" },
  { part: "volume", why: "the only calibrated amount for heavy menstrual bleeding" },
  { part: "pain", why: "dysmenorrhea severity, a common reason to see a clinician" },
  { part: "answers", why: "the person's own summary answers; a few bytes" },
  { part: "conditions", why: "explain a bleeding pattern (PCOS, fibroids, ...); a few bytes" },
  { part: "procedures", why: "change what bleeding means (ablation, hysterectomy, IUD); a few bytes" },
  { part: "intervals", why: "contraception, pregnancy, lactation change what bleeding means" },
  { part: "pregnancyTest", why: "a positive test changes everything; a few bytes" },
  { part: "bleeding", why: "the guide's core fact; without it the card is not a period-tracking record" },
];

/** Code merges with a verified SNOMED CT parent among the card's own concepts (codes-verified.json, tx.fhir.org). */
export const PARENTS: { scope: "symptoms" | "sex"; from: ConceptKey[]; to: ConceptKey; lost: string }[] = [
  { scope: "symptoms", from: ["279039007"], to: "161891005", lost: "low back pain recorded as backache (279039007 is-a 161891005)" },
  { scope: "sex", from: ["protected", "unprotected"], to: "unspecified", lost: "whether intercourse was protected (63537005 and 2314005 are-a 70256003)" },
];

export interface StepHints {
  /** Parts that stay exact: a part name (PARTS), "custom:<code>", "window" or "labels". */
  pin?: string[];
  /** Step ids, id prefixes, step kinds, or loss classes the planner may not use. */
  forbid?: (string | number)[];
  /**
   * The drop order, first dropped first: part names (PARTS) and "custom:<code>" for one
   * custom series. Listed entries come first, in the order given; every part not listed
   * follows in the default order (PRIORITY). A custom series not listed by its code takes
   * the place of its part ("custom", or "vitals" for an R4 vital-sign code).
   */
  priority?: string[];
  maxLossClass?: LossClass;
}

/** The default parts, least clinically important first. */
export const PARTS: readonly string[] = PRIORITY.map((p) => p.part);
/** The full drop order under hints.priority (see StepHints.priority). */
export function priorityOrder(h: StepHints = {}): string[] {
  const known = (p: string) => PARTS.includes(p) || p.startsWith("custom:");
  const front = [...new Set((h.priority ?? []).filter(known))];
  return [...front, ...PARTS.filter((p) => !front.includes(p))];
}
/** The part a step scope belongs to: "custom:<code>" → "vitals" for an R4 vital-sign code, else "custom"; labels and history map to their part. */
export const partOf = (scope: string) =>
  scope.startsWith("custom:") ? (R4_VITAL_SIGN_CODES.has(scope.slice(7)) ? "vitals" : "custom")
    : scope === "history" ? "procedures" : scope === "other" || scope === "redundant" ? "source" : scope;
/** A scope's weight: its 1-based place in the drop order (a custom series listed by its code takes its own place). */
export function weight(scope: string, h: StepHints = {}): number {
  const order = priorityOrder(h);
  const own = scope.startsWith("custom:") ? order.indexOf(scope) : -1;
  return (own >= 0 ? own : order.indexOf(partOf(scope))) + 1;
}

export const stepId = (s: Step) => `${s.kind}(${s.scope}${s.component ? ` > ${s.component}` : ""}${s.param != null ? `, ${s.param}` : ""})`;

/* ------------------------------------------------------------------ */
/* What a model has                                                    */
/* ------------------------------------------------------------------ */

const some = (a: any[] | null | undefined) => (a ?? []).some((v) => v != null && !(Array.isArray(v) && !v.length));
const BUILTIN_PARTS = ["energy", "mood", "sleep", "sex", "mucus", "symptoms", "ovulationTest", "progesteroneTest", "medications", "pill", "volume", "pain", "pregnancyTest", "bleeding"] as const;
export function presentParts(m: CycleYear): string[] {
  const out: string[] = [];
  if (m.source) out.push("source");
  for (const p of BUILTIN_PARTS) if (some((m as any)[p])) out.push(p);
  if (m.bbt && some(m.bbt.values)) out.push("bbt");
  if (m.skinTemp && some(m.skinTemp.values)) out.push("skinTemp");
  for (const c of m.custom ?? []) out.push(`custom:${c.code}`);
  for (const k of ["answers", "conditions", "procedures", "intervals"] as const) if ((m[k] ?? []).length) out.push(k);
  return out;
}

/** Concepts a custom series uses (its code and values). */
const customConcepts = (c: any): ConceptKey[] => [c.code, ...(c.shape === "coded" ? c.values.flat() : []),
  ...(c.shape === "components" ? c.components.flatMap((k: any, j: number) => [k.code, ...(k.shape === "coded" ? (c.values as any[]).map((r) => r?.[j]).filter((v: any) => v != null) : [])]) : [])];
/** One quantity column of a components series, as a quantity series (for the rung ladder). */
const column = (c: any, j: number) => ({ scale: c.components[j].scale, values: (c.values as any[]).map((r) => (r ? r[j] : null)) });
const labelsOf = (m: CycleYear, keys: Iterable<ConceptKey>) => [...new Set(keys)].filter((k) => m.labels?.[k] != null);

/** Ladder rungs for a quantity grid, in the series' unit (hundredths for temperatures). */
const LADDERS: Record<string, number[]> = { bbt: [5, 10], skinTemp: [5, 10], sleep: [15, 30, 60], volume: [5, 10] };
const UNIT_TEXT: Record<string, (g: number, m: CycleYear) => string> = {
  bbt: (g, m) => `BBT to ${g / 100} ${m.bbt?.unit === "[degF]" ? "°F" : "°C"}`,
  skinTemp: (g, m) => `wearable temperature to ${g / 100} ${m.skinTemp?.unit === "[degF]" ? "°F" : "°C"}`,
  sleep: (g) => `sleep to ${g} minutes`,
  volume: (g) => `measured volume to ${g} mL`,
};
/** The current grid of a series: the largest rung every value is already on. */
function currentGrid(values: (number | null)[], rungs: number[]): number {
  let g = 1;
  for (const r of rungs) if (values.every((v) => v == null || v % r === 0)) g = r;
  return g;
}
/** Custom quantity rungs: 5 and 10 times powers of ten above the current resolution, keeping two significant digits of the typical value. */
function customRungs(c: any): number[] {
  const vals = (c.values as (number | null)[]).filter((v): v is number => v != null).map((v) => Math.abs(v) / 10 ** c.scale);
  if (!vals.length) return [];
  const typical = [...vals].sort((a, b) => a - b)[vals.length >> 1];
  const res = 10 ** -c.scale;
  const out: number[] = [];
  for (let k = -6; k <= 9; k++) for (const f of [5, 10]) {
    const g = f * 10 ** k;
    if (g > res * 1.0001 && g <= typical / 10 + 1e-12 && !vals.every((v) => Math.abs(v / g - Math.round(v / g)) < 1e-9)) out.push(Number(g.toPrecision(6)));
  }
  return [...new Set(out)].sort((a, b) => a - b);
}

/* ------------------------------------------------------------------ */
/* candidates                                                          */
/* ------------------------------------------------------------------ */

/** Every step that can still be taken on this model, with its loss class, loss units and what it loses. Several rungs of one ladder may be offered. */
export function candidates(m: CycleYear, h: StepHints = {}): RankedStep[] {
  const out: RankedStep[] = [];
  const add = (s: Step, lossClass: LossClass, severity: number, lost: string) => {
    const id = stepId(s);
    const pinned = (h.pin ?? []).some((p) => p === s.scope || (p === partOf(s.scope) && !(s.kind === "labels" && (s.scope === "other" || s.scope === "redundant"))) || (s.kind === "window" && p === "window") || (s.kind === "labels" && p === "labels"));
    const forbidden = (h.forbid ?? []).some((f) => (typeof f === "number" ? f === lossClass : id === f || id.startsWith(f) || s.kind === f));
    if (pinned || forbidden || lossClass > (h.maxLossClass ?? 5)) return;
    const loss = lossClass === 4 ? weight(s.scope, h) - (s.kind === "negatives" ? 0.5 : s.component ? 0.25 : 0) : lossClass === 5 ? severity : severity * weight(s.scope, h);
    out.push({ ...s, id, lossClass, loss, lost });
  };
  // 0 none: labels that only repeat their own code
  const redundant = Object.entries(m.labels ?? {}).filter(([k, l]) => redundantLabel(k, l));
  if (redundant.length) add({ kind: "labels", scope: "redundant" }, 0, 1, `${redundant.length} display text(s) that only repeat their code`);
  // 1 presentation: labels
  for (const c of m.custom ?? []) {
    const ls = labelsOf(m, customConcepts(c));
    if (ls.length) add({ kind: "labels", scope: `custom:${c.code}` }, 1, 1, `${ls.length} display text(s) of custom series ${c.code}; the codes stay`);
  }
  const inCustom = new Set((m.custom ?? []).flatMap(customConcepts));
  const other = Object.keys(m.labels ?? {}).filter((k) => !inCustom.has(k));
  if (other.length) add({ kind: "labels", scope: "other" }, 1, 1, `${other.length} display text(s) of app codes outside custom series (symptoms, values, ...); the codes stay`);
  if ((m.bleeding ?? []).includes("flow-none")) add({ kind: "flow-none", scope: "bleeding" }, 1, 1, `that an explicit "no bleeding" was entered on the flow scale's "none" option (it stays an explicit "no bleeding")`);
  // 2 precision
  for (const s of ["bbt", "skinTemp", "sleep", "volume"] as const) {
    const values: (number | null)[] = s === "bbt" ? m.bbt?.values ?? [] : s === "skinTemp" ? m.skinTemp?.values ?? [] : (m[s] as any) ?? [];
    if (!some(values)) continue;
    const cur = currentGrid(values, LADDERS[s]);
    LADDERS[s].filter((g) => g > cur).forEach((g, i) => add({ kind: "grid", scope: s, param: g }, 2, i + 1, `${UNIT_TEXT[s](g, m)} (was ${s === "bbt" || s === "skinTemp" ? cur / 100 : cur})`));
  }
  for (const c of m.custom ?? []) if (c.shape === "quantity") {
    customRungs(c).forEach((g, i) => add({ kind: "grid", scope: `custom:${c.code}`, param: g }, 2, i + 1, `custom series ${c.code} to steps of ${g} ${c.unit} (was ${10 ** -c.scale})`));
  } else if (c.shape === "components") c.components.forEach((k, j) => {
    if (k.shape === "quantity") customRungs(column(c, j)).forEach((g, i) => add({ kind: "grid", scope: `custom:${c.code}`, component: k.code, param: g }, 2, i + 1,
      `component ${k.code} of ${c.code} to steps of ${g} ${k.unit} (was ${10 ** -k.scale})`));
  });
  const history = [...(m.procedures ?? []).filter((p) => p.date < m.start).map((p) => p.date), ...(m.conditions ?? []).map((c) => c.onset ?? ""), m.patient?.birthDate ?? ""].filter(Boolean);
  if (history.some((d) => d.length === 10)) add({ kind: "history", scope: "history", param: "month" }, 2, 1, "day of month of procedures before the window, condition onsets and the birth date");
  if (history.some((d) => d.length >= 7)) add({ kind: "history", scope: "history", param: "year" }, 2, 2, "month and day of procedures before the window, condition onsets and the birth date");
  // 3 scale
  const moodLevels = new Set((m.mood ?? []).filter((v) => v && (MOOD as readonly string[]).includes(v)));
  if ([...moodLevels].some((v) => !["very-unpleasant", "unpleasant", "neutral", "pleasant", "very-pleasant"].includes(v!))) add({ kind: "points", scope: "mood", param: 5 }, 3, 1, "mood on a 5-point scale (slightly (un)pleasant merged into (un)pleasant)");
  if ([...moodLevels].some((v) => !["unpleasant", "neutral", "pleasant"].includes(v!))) add({ kind: "points", scope: "mood", param: 3 }, 3, 2, "mood on a 3-point scale (unpleasant, neutral, pleasant)");
  if ((m.energy ?? []).some((v) => v === "exhausted" || v === "energized")) add({ kind: "points", scope: "energy", param: 2 }, 3, 1, "energy on a 2-point scale (exhausted → low, energized → high)");
  for (const p of PARENTS) {
    const hit = p.scope === "sex" ? (m.sex ?? []).some((v) => v && p.from.includes(v)) : (m.symptoms ?? []).some((d) => (d ?? []).some((k) => p.from.includes(k)));
    if (hit) add({ kind: "parent", scope: p.scope, param: p.to }, 3, 1, p.lost);
  }
  if ((m.pain ?? []).some((v) => v != null && ![0, 2, 5, 8].includes(v))) add({ kind: "bands", scope: "pain" }, 3, 1, "pain as none / mild / moderate / severe (0, 1–3 → 2, 4–6 → 5, 7–10 → 8)");
  if ((m.bleeding ?? []).some((v) => v === "spotting" || v === "light" || v === "moderate" || v === "heavy")) add({ kind: "flow", scope: "bleeding" }, 3, 1, "flow categories (spotting / light / moderate / heavy become bleeding, amount not recorded)");
  // 4 omission: explicit negatives, then whole parts
  if ((m.bleeding ?? []).some((v) => v === "no-bleeding" || v === "flow-none")) add({ kind: "negatives", scope: "bleeding" }, 4, 1, "explicit no-bleeding days (they become not recorded)");
  if ((m.pain ?? []).some((v) => v === 0)) add({ kind: "negatives", scope: "pain" }, 4, 1, "explicit pain 0 days");
  if ((m.sex ?? []).some((v) => v === "none")) add({ kind: "negatives", scope: "sex" }, 4, 1, "explicit no-intercourse days");
  for (const c of m.custom ?? []) if (c.shape === "boolean" && (c.values as any[]).includes(false) && (c.values as any[]).includes(true)) add({ kind: "negatives", scope: `custom:${c.code}` }, 4, 1, `explicit "no" days of custom series ${c.code}`);
  // one component of a reading, only where no R4 profile fixes the components: a blood pressure without its diastolic no longer conforms and misleads
  for (const c of m.custom ?? []) if (c.shape === "components" && c.components.length > 1 && !VITAL_SIGN_PROFILES[c.code]?.components)
    for (const k of c.components) add({ kind: "omit", scope: `custom:${c.code}`, component: k.code }, 4, 1, `component ${k.code} of every ${c.code} reading`);
  for (const part of presentParts(m)) add({ kind: "omit", scope: part }, 4, 1, `the whole ${part.startsWith("custom:") ? `custom series ${part.slice(7)}` : part === "source" ? "source application" : `${part} series`}`);
  // 5 window: start at the next bleeding onset (whole cycles), else 30 days later
  const cut = windowCut(m);
  if (cut) add({ kind: "window", scope: "window", param: cut }, 5, cut / 30, `the oldest ${cut} days (window starts ${addDays(m.start, cut)})`);
  return out;
}

/** Days to drop from the start so the window begins at the next bleeding onset (at least 14 days on, at least 30 days left), else 30. */
export function windowCut(m: CycleYear): number | null {
  if (m.days <= 30) return null;
  const pos = (v: any) => v === "bleeding" || v === "spotting" || v === "light" || v === "moderate" || v === "heavy";
  const b = m.bleeding ?? [];
  for (let d = 14; d <= m.days - 30; d++) {
    if (!pos(b[d])) continue;
    let gap = true;
    for (let k = 1; k <= 7 && d - k >= 0; k++) if (pos(b[d - k])) { gap = false; break; }
    if (gap) return d;
  }
  return Math.min(30, m.days - 30) || null;
}

/* ------------------------------------------------------------------ */
/* applyStep                                                           */
/* ------------------------------------------------------------------ */

const round = (v: number, g: number) => Math.floor(v / g + 0.5) * g;
const ENERGY2: Record<string, string> = { exhausted: "low", low: "low", high: "high", energized: "high" };
const PAIN_BAND = (v: number) => (v === 0 ? 0 : v <= 3 ? 2 : v <= 6 ? 5 : 8);

export function applyStep(model: CycleYear, s: Step): CycleYear {
  const m: CycleYear = structuredClone(normalize(model));
  const removed: string[] = []; // parts removed or thinned (for coverage)
  switch (s.kind) {
    case "labels": {
      const keys = s.scope === "redundant" ? Object.entries(m.labels ?? {}).filter(([k, l]) => redundantLabel(k, l)).map(([k]) => k)
        : s.scope === "other" ? Object.keys(m.labels ?? {}).filter((k) => !new Set((m.custom ?? []).flatMap(customConcepts)).has(k))
        : customConcepts((m.custom ?? []).find((c) => `custom:${c.code}` === s.scope));
      for (const k of keys) delete m.labels![k];
      break;
    }
    case "flow-none": m.bleeding = m.bleeding!.map((v) => (v === "flow-none" ? "no-bleeding" : v)); break;
    case "grid": {
      const g = Number(s.param);
      if (s.scope === "bbt") m.bbt!.values = m.bbt!.values!.map((v) => (v == null ? null : Math.min(m.bbt!.unit === "Cel" ? 4200 : 10760, round(v, g))));
      else if (s.scope === "skinTemp") m.skinTemp!.values = m.skinTemp!.values!.map((v) => (v == null ? null : round(v, g)));
      else if (s.scope === "sleep") m.sleep = m.sleep!.map((v) => (v == null ? null : Math.min(1440, round(v, g))));
      else if (s.scope === "volume") m.volume = m.volume!.map((v) => (v == null ? null : Math.min(500, round(v, g))));
      else if (s.component) {
        const c: any = (m.custom ?? []).find((x) => `custom:${x.code}` === s.scope);
        const j = c.components.findIndex((k: any) => k.code === s.component);
        const unitG = Math.round(g * 10 ** c.components[j].scale);
        c.values = c.values.map((r: any[] | null) => (r == null || r[j] == null ? r : r.map((v, i) => (i === j ? Math.round(round(v as number, unitG)) : v))));
      } else {
        const c: any = (m.custom ?? []).find((x) => `custom:${x.code}` === s.scope);
        const unitG = g * 10 ** c.scale; // grid in the series' integer units
        if (unitG >= 1) c.values = c.values.map((v: number | null) => (v == null ? null : round(v, Math.round(unitG))));
        else { const f = Math.round(1 / unitG); c.values = c.values.map((v: number | null) => (v == null ? null : round(v * f, 1) / f)); }
        c.values = c.values.map((v: number | null) => (v == null ? null : Math.round(v)));
      }
      break;
    }
    case "history": {
      const len = s.param === "year" ? 4 : 7;
      const cut = (d: string) => d.slice(0, len);
      // a coarsened procedure date that would overlap the window keeps its precision; two that become equal merge
      const seen = new Set<string>();
      m.procedures = m.procedures!.map((p) => (p.date < m.start && p.date.length > len && lastDayOf(cut(p.date)) < m.start ? { ...p, date: cut(p.date) } : p))
        .filter((p) => { const k = JSON.stringify(p); if (seen.has(k)) return false; seen.add(k); return true; });
      m.conditions = m.conditions!.map((c) => (c.onset && c.onset.length > (s.param === "year" ? 4 : 7) ? { ...c, onset: cut(c.onset) } : c));
      if (m.patient?.birthDate && m.patient.birthDate.length > (s.param === "year" ? 4 : 7)) m.patient = { ...m.patient, birthDate: cut(m.patient.birthDate) };
      break;
    }
    case "points":
      if (s.scope === "mood") m.mood = m.mood!.map((v) => { const i = v == null ? -1 : (MOOD as readonly string[]).indexOf(v); return i < 0 ? v : MOOD[MOOD_MAP[s.param as 5 | 3][i] - 1]; });
      else m.energy = m.energy!.map((v) => (v != null && v in ENERGY2 ? ENERGY2[v] : v));
      break;
    case "parent": {
      const p = PARENTS.find((x) => x.scope === s.scope && x.to === s.param)!;
      if (s.scope === "sex") m.sex = m.sex!.map((v) => (v && p.from.includes(v) ? p.to : v));
      else m.symptoms = m.symptoms!.map((d) => [...new Set((d ?? []).map((k) => (p.from.includes(k) ? p.to : k)))]);
      break;
    }
    case "bands": m.pain = m.pain!.map((v) => (v == null ? null : PAIN_BAND(v))); break;
    case "flow": m.bleeding = m.bleeding!.map((v) => (v === "spotting" || v === "light" || v === "moderate" || v === "heavy" ? "bleeding" : v)); break;
    case "negatives": {
      if (s.scope === "bleeding") m.bleeding = m.bleeding!.map((v) => (v === "no-bleeding" || v === "flow-none" ? null : v));
      else if (s.scope === "pain") m.pain = m.pain!.map((v) => (v === 0 ? null : v));
      else if (s.scope === "sex") m.sex = m.sex!.map((v) => (v === "none" ? null : v));
      else { const c: any = m.custom!.find((x) => `custom:${x.code}` === s.scope); c.values = c.values.map((v: any) => (v === false ? null : v)); }
      // explicit negatives are not what a "complete" statement promises ("every day on which this happened, I logged it"), so coverage stays
      break;
    }
    case "omit": {
      const p = s.scope;
      if (p === "source") m.source = null;
      else if (p === "bbt") m.bbt = null;
      else if (p === "skinTemp") m.skinTemp = null;
      else if (p.startsWith("custom:") && s.component) {
        const c: any = m.custom!.find((x) => `custom:${x.code}` === p);
        const j = c.components.findIndex((k: any) => k.code === s.component);
        c.components = c.components.filter((_: any, i: number) => i !== j);
        c.values = c.values.map((r: any[] | null) => (r == null ? null : r.filter((_, i) => i !== j)));
        c.values = c.values.map((r: any[] | null) => (r && r.some((v) => v != null) ? r : null));
      }
      else if (p.startsWith("custom:")) m.custom = m.custom!.filter((c) => `custom:${c.code}` !== p);
      else if (["answers", "conditions", "procedures", "intervals"].includes(p)) (m as any)[p] = [];
      else (m as any)[p] = null;
      if (p !== "source") removed.push(p);
      break;
    }
    case "window": {
      const k = Number(s.param);
      const shift = <T>(a: T[] | null | undefined) => (a ? a.slice(k) : a);
      const start = addDays(m.start, k), days = m.days - k;
      for (const f of ["bleeding", "volume", "pain", "symptoms", "mucus", "ovulationTest", "progesteroneTest", "pregnancyTest", "sex", "mood", "energy", "sleep", "pill", "medications"] as const) (m as any)[f] = shift((m as any)[f]);
      if (m.bbt) m.bbt.values = shift(m.bbt.values)!;
      if (m.skinTemp) m.skinTemp.values = shift(m.skinTemp.values)!;
      for (const c of m.custom ?? []) (c as any).values = shift(c.values as any[]);
      m.intervals = m.intervals!.filter((iv) => iv.end >= k).map((iv) => ({ ...iv, start: Math.max(0, iv.start - k), end: iv.end - k }));
      m.answers = m.answers!.filter((a) => a.day >= k).map((a) => ({ ...a, day: a.day - k }));
      // procedures inside the dropped days keep their full date and become history before the window
      m.coverage = m.coverage!.filter((c) => c.end >= k).map((c) => ({ ...c, start: Math.max(0, c.start - k), end: c.end - k }));
      m.start = start; m.days = days;
      break;
    }
  }
  if (removed.length) m.coverage = narrowCoverage(m, removed);
  return normalize(m);
}


/**
 * Completeness statements after parts were removed. A statement about a removed part is
 * removed (any status: an "incomplete" statement about a series that is no longer on the
 * card says nothing useful, and a "complete" one would be read as "nothing happened").
 * A "complete" statement for "all" covered the removed part too; it is replaced by what it
 * entails for each remaining per-day series on the card (series-specific statements still
 * override it where they apply), so it never asserts completeness of what was dropped.
 */
export function narrowCoverage(m: CycleYear, removed: string[]): Coverage[] {
  const names = (part: string) => {
    if (part.startsWith("custom:")) return [part.slice(7)];
    const out = [part];
    if ((COVERAGE_SERIES as readonly string[]).includes(part)) out.push(coverageSeriesKey(part));
    return out;
  };
  const gone = new Set(removed.flatMap(names));
  let cov = (m.coverage ?? []).filter((c) => !gone.has(c.series));
  const all = cov.filter((c) => c.series === "all" && c.status === "complete");
  if (!all.length) return cov;
  cov = cov.filter((c) => !(c.series === "all" && c.status === "complete"));
  const remaining = [...presentParts(m).filter((p) => (COVERAGE_SERIES as readonly string[]).includes(p)), ...(m.custom ?? []).map((c) => c.code)];
  for (const a of all) for (const series of remaining) {
    // the days of [a.start, a.end] not already covered by a statement for this series
    const own = cov.filter((c) => c.series === series).sort((x, y) => x.start - y.start);
    let d = a.start;
    for (const o of own) { if (o.start > d && d <= a.end) cov.push({ series, start: d, end: Math.min(a.end, o.start - 1), status: "complete" }); d = Math.max(d, o.end + 1); }
    if (d <= a.end) cov.push({ series, start: d, end: a.end, status: "complete" });
  }
  return cov;
}

/** Labels that equal their own code, ignoring case, hyphens and underscores: representation only (class 0 if ever offered). */
export const redundantLabel = (k: ConceptKey, label: string) => {
  const { code, system } = parseConcept(k);
  const norm = (x: string) => x.toLowerCase().replace(/[-_\s]+/g, " ").trim();
  return !WELL_KNOWN_SYSTEMS.includes(system) && !BUILTIN_CONCEPTS.has(k) && norm(code) === norm(label);
};
