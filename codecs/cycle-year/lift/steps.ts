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
 * The owner decides which reductions a card may use. Every step kind is classified by what it
 * does to the data (STEP_KINDS: "omits" leaves something out and carries the rest exactly as
 * recorded; "alters" would carry a value, time or date that was not recorded). Each option (a kind
 * on a part at a rung: optionKey) has a status in APPROVED_STEPS, the one place the owner's
 * decisions are recorded. candidates() offers approved options only, so plan() never proposes
 * another; applyStep() and apply() refuse any other unless called with `experimental: true`
 * (measurement only; the fit page does not use it).
 *
 * Loss classes (the order the planner tries them in):
 *   0 none          representation only (a display text that repeats its code)
 *   1 time of day   times rounded to the minute or 5 minutes, or dropped
 *   2 presentation  display text; the flow scale's "none" fact beside an explicit no-bleeding
 *   3 precision     temperatures to 0.05 / 0.1, sleep to 5 minutes (other rungs rejected)
 *   4 scale         (rejected) ordinal scales collapsed, codes merged into a parent
 *   5 omission      several entries a day thinned to one, explicit negatives, a component, a whole series
 *   6 window        the tracking window shortened from the oldest end
 */
import {
  PER_DAY_SERIES, dayEntries, daySlot as modelDaySlot, perDaySeries, tempDayEntries, tempDaySlot, type DayEntry, type TempEntry, BUILTIN_CONCEPTS, COVERAGE_SERIES, MOOD, R4_VITAL_SIGN_CODES, VITAL_SIGN_PROFILES, WELL_KNOWN_SYSTEMS, addDays, coverageSeriesKey, lastDayOf, normalize, parseConcept,
  type ConceptKey, type Coverage, type CycleYear,
} from "../model.ts";
import { MOOD_MAP } from "../coarsen.ts";

export type LossClass = 0 | 1 | 2 | 3 | 4 | 5 | 6;
export const LOSS_CLASSES: Record<LossClass, string> = {
  0: "none: representation only", 1: "time of day", 2: "presentation", 3: "precision", 4: "scale", 5: "omission", 6: "window",
};
/**
 * Every step kind the planner has had, by what it does to the data. "omits": the card does not carry
 * something that was recorded, and carries the rest exactly as recorded. "alters": the card would
 * carry a value, time or date that was not recorded, presented as if it were. `flag`: arguable, for
 * the owner's review. A time step is classified by its param: "drop" omits, a rung alters.
 */
export const STEP_KINDS: Record<string, { effect: "omits" | "alters"; why: string; flag?: string }> = {
  times: { effect: "omits", why: "with param drop: the time of day is left out and the fact keeps its recorded day" },
  "times-round": { effect: "alters", why: "a time rounded to 5, 15 or 60 minutes is a time that was not recorded" },
  labels: { effect: "omits", why: "a display text is left out; the code stays as recorded", flag: "a receiver may not know an app's own code without its text, so the fact can become unreadable though nothing in it changes" },
  "flow-none": { effect: "omits", why: "the flow fact \"none\" is left out; the bleeding fact \"no bleeding\" stays as recorded", flag: "the receiver no longer sees that \"no bleeding\" was entered on the flow scale" },
  negatives: { effect: "omits", why: "explicit negative entries (no bleeding, pain 0, no intercourse, a custom \"no\") are left out", flag: "a recorded \"no\" becomes \"not recorded\"; absence is not a negative, so the receiver loses a statement, not a value" },
  thin: { effect: "omits", why: "all but one entry of a day (first, last, or the highest whole reading) are left out; the kept entry is exactly as recorded", flag: "the kept entry is real, but the receiver cannot tell other entries existed (the highest reading looks like the only one)" },
  omit: { effect: "omits", why: "a whole series, the source application, or one component of a reading (never of a profiled one such as blood pressure) is left out", flag: "one component of a reading: the rest of the reading may read as complete" },
  window: { effect: "omits", why: "the oldest days of the window are left out with everything dated on them", flag: "an interval or completeness statement that began before the new start is clipped to it, so the card says only that it held from the new start" },
  grid: { effect: "alters", why: "rounds a recorded number (BBT, skin temperature, sleep, volume, custom quantities, reading components such as blood pressure) to a coarser grid" },
  history: { effect: "alters", why: "replaces a recorded date with its month or year" },
  points: { effect: "alters", why: "replaces a recorded mood or energy level with a level of a shorter scale" },
  parent: { effect: "alters", why: "replaces a recorded code with a broader parent code" },
  bands: { effect: "alters", why: "replaces a recorded pain score with a band's representative score" },
  flow: { effect: "alters", why: "replaces a recorded flow level with plain \"bleeding\"", flag: "in FHIR this only leaves out the flow Observation (the bleeding fact \"true\" stays), like flow-none; classed as altering because the card's value changes from a level to \"bleeding\"" },
};
/** The kinds that only omit. */
export const OMITTING_KINDS = Object.keys(STEP_KINDS).filter((k) => STEP_KINDS[k].effect === "omits");
/** What a step does to the data: its kind's effect ("times" by its param). */
export const effectOf = (s: Step): "omits" | "alters" => (s.kind === "times" && s.param !== "drop" ? "alters" : STEP_KINDS[s.kind]?.effect ?? "alters");

export type Approval = "approved" | "rejected" | "provisional" | "unapproved";
/**
 * The owner's decisions: the one place they are recorded. A key is an option (optionKey: kind,
 * part and rung), a kind and part ("grid:bbt"), or a kind ("grid"); the most specific key that is
 * present decides. An option no key covers is unapproved. The planner uses approved (and
 * provisional) options only.
 */
export const APPROVED_STEPS: Record<string, { status: Approval }> = {
  // strictly omission-only: recorded values, times, and dates are never altered
  "times:drop": { status: "approved" },
  thin: { status: "approved" },
  labels: { status: "approved" },
  "flow-none": { status: "approved" },
  negatives: { status: "approved" },
  omit: { status: "approved" },
  window: { status: "approved" },
  // all value-altering steps are rejected (exact 0.01 °C / 0.01 °F temperatures, exact sleep, exact times)
  "times:round": { status: "rejected" },
  grid: { status: "rejected" },
  points: { status: "rejected" },
  bands: { status: "rejected" },
  flow: { status: "rejected" },
  parent: { status: "rejected" },
  history: { status: "rejected" },
};
const TEMP_PARTS = new Set(["bbt", "skinTemp"]);
/** Body-temperature codes of the R4 vital-signs profile (including LOINC 8310-5, which is a custom vital sign distinct from BBT). */
const BODY_TEMPERATURE = new Set(["8310-5", "60834-9", "60835-6", "60836-4", "60838-0", "60955-2", "61009-7", "75539-7", "75987-8", "76010-8", "76011-6", "76278-1", "8309-7", "8328-7", "8329-5", "8330-3", "8331-1", "8332-9", "8333-7", "8334-5", "91371-5", "98657-0", "98663-8"].map((c) => `custom:http://loinc.org|${c}`));
/**
 * An option's keys, most specific first: kind:part:rung, kind:part, kind. The part names the series
 * (and component) the step touches; the rung is in the series' own unit (°C or °F for temperatures,
 * minutes, mL, the custom unit). A body-temperature vital sign also answers to "body-temperature".
 */
export function optionKeys(s: Step): string[] {
  if (s.kind === "times") return s.param === "drop" ? [`times:drop:${s.scope}`, "times:drop"] : [`times:round:${s.param}:${s.scope}`, `times:round:${s.param}`, "times:round"];
  const part = `${s.scope.replace(/^custom:/, "")}${s.component ? `>${s.component}` : ""}`;
  const rung = s.param == null ? null : s.kind === "grid" && TEMP_PARTS.has(s.scope) ? String(Number(s.param) / 100) : String(s.param);
  const keys = [...(rung != null ? [`${s.kind}:${part}:${rung}`] : []), `${s.kind}:${part}`];
  if (s.kind === "grid" && !s.component && BODY_TEMPERATURE.has(s.scope)) keys.push(...(rung != null ? [`grid:body-temperature:${rung}`] : []), "grid:body-temperature");
  return [...keys, s.kind];
}
export const optionKey = (s: Step) => optionKeys(s)[0];
/** An option's approval: the most specific key in APPROVED_STEPS; an option no key covers is unapproved. */
export function approvalOf(s: Step): Approval {
  for (const k of optionKeys(s)) if (APPROVED_STEPS[k]) return APPROVED_STEPS[k].status;
  return "unapproved";
}
export const allowed = (s: Step) => { const a = approvalOf(s); return a === "approved" || a === "provisional"; };
export interface Step {
  kind: "times" | "thin" | "labels" | "flow-none" | "grid" | "history" | "points" | "parent" | "flow" | "bands" | "negatives" | "omit" | "window";
  /** Which part of the card: a series name, "custom:<code>", "history", "window", or "other" / "redundant" for labels. */
  scope: string;
  /** For a step on one component of a components series (a reading such as blood pressure): the component's code. */
  component?: string;
  param?: number | string;
}
export interface RankedStep extends Step { id: string; lossClass: LossClass; loss: number; lost: string; effect: "omits" | "alters"; approval: Approval }

/**
 * Parts of the card from least to most clinically important (the default priority).
 * Omission (class 5) drops them in this order; the weight of a part (its position, 1-based)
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
  { part: "bleeding", why: "the core fact; without it the card is not a period-tracking record" },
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
    : scope === "history" ? "procedures" : scope === "events" ? "answers" : scope === "other" || scope === "redundant" ? "source" : scope;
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

/** The values of a series' days, in either spelling (plain or entries). */
export const vals = (slots: unknown[] | null | undefined, set = false): any[] => (slots ?? []).flatMap((x) => dayEntries(x, set).map((e) => e.value));
/** Concepts a custom series uses (its code and values). */
const customConcepts = (c: any): ConceptKey[] => [c.code, ...(c.shape === "coded" ? vals(c.values, true) : []),
  ...(c.shape === "components" ? c.components.flatMap((k: any, j: number) => [k.code, ...(k.shape === "coded" ? vals(c.values).map((r) => r?.[j]).filter((v: any) => v != null) : [])]) : [])];
/** One quantity column of a components series, as a quantity series (for the rung ladder). */
const column = (c: any, j: number) => ({ scale: c.components[j].scale, values: vals(c.values).map((r) => (r ? r[j] : null)) });
const labelsOf = (m: CycleYear, keys: Iterable<ConceptKey>) => [...new Set(keys)].filter((k) => m.labels?.[k] != null);

/** Ladder rungs for a quantity grid, in the series' unit (hundredths for temperatures). */
const LADDERS: Record<string, number[]> = { bbt: [5, 10], skinTemp: [5, 10], sleep: [5, 15, 30, 60], volume: [5, 10] };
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
/** Custom quantity rungs: 1, 2 and 5 times powers of ten above the current resolution, at most a tenth of the typical value. */
function customRungs(c: any): number[] {
  const xs = vals(c.values).filter((v): v is number => v != null).map((v) => Math.abs(v) / 10 ** c.scale);
  if (!xs.length) return [];
  const typical = [...xs].sort((a, b) => a - b)[xs.length >> 1];
  const res = 10 ** -c.scale;
  const out: number[] = [];
  for (let k = -6; k <= 9; k++) for (const f of [1, 2, 5]) {
    const g = f * 10 ** k;
    if (g > res * 1.0001 && g <= typical / 10 + 1e-12 && !xs.every((v) => Math.abs(v / g - Math.round(v / g)) < 1e-9)) out.push(Number(g.toPrecision(6)));
  }
  return [...new Set(out)].sort((a, b) => a - b);
}

/* ------------------------------------------------------------------ */
/* candidates                                                          */
/* ------------------------------------------------------------------ */

/**
 * Every approved step that can still be taken on this model, with its loss class, loss units and what
 * it loses. Several rungs of one ladder may be offered. `opts.unapproved` adds the unapproved options
 * too (measurement only: plan() never passes it).
 */
export function candidates(m: CycleYear, h: StepHints = {}, opts: { unapproved?: boolean } = {}): RankedStep[] {
  const out: RankedStep[] = [];
  const add = (s: Step, lossClass: LossClass, severity: number, lost: string) => {
    const approval = approvalOf(s);
    if (!allowed(s) && !opts.unapproved) return;
    const id = stepId(s);
    const pinned = (h.pin ?? []).some((p) => p === s.scope || (p === partOf(s.scope) && !(s.kind === "labels" && (s.scope === "other" || s.scope === "redundant"))) || (s.kind === "window" && p === "window") || (s.kind === "labels" && p === "labels") || (s.kind === "times" && (p === "times" || (s.scope === "all" && p !== "window" && p !== "labels"))));
    const forbidden = (h.forbid ?? []).some((f) => (typeof f === "number" ? f === lossClass : id === f || id.startsWith(f) || s.kind === f));
    if (pinned || forbidden || lossClass > (h.maxLossClass ?? 6)) return;
    const baseW = s.kind === "omit" && s.scope === "source" && m.skinTemp && some(m.skinTemp.values)
      ? Math.max(weight("source", h), weight("skinTemp", h) + 0.1)
      : weight(s.scope, h);
    const loss = lossClass === 5 ? baseW - (s.kind === "thin" ? 0.75 : s.kind === "negatives" ? 0.5 : s.component ? 0.25 : 0) : lossClass === 6 ? severity
      : s.kind === "times" && s.scope === "all" ? severity * timedScopes(m).reduce((a, x) => a + weight(x, h), 0) : severity * baseW;
    out.push({ ...s, id, lossClass, loss, lost, effect: effectOf(s), approval });
  };
  // 1 time of day: dropped; or (unapproved) rounded to a coarser grid; per series, for answers and procedures ("events"), or card-wide ("all")
  const scopes = timedScopes(m);
  for (const sc of [...scopes, ...(scopes.length > 1 ? ["all"] : [])]) {
    const ts = timesOf(m, sc);
    if (!ts.length) continue;
    const name = sc === "all" ? "every time of day on the card" : sc === "events" ? "the times of answers and procedures" : `the times of ${sc.startsWith("custom:") ? `custom series ${sc.slice(7)}` : sc}`;
    TIME_GRID.forEach((g) => { if (ts.some((t) => !onGrid(t, g))) add({ kind: "times", scope: sc, param: g }, 1, g === 1 ? 0.1 : Math.log2(g), g === 1 ? `${name} to the minute (seconds dropped)` : `${name} to the nearest ${g} minutes (seconds dropped)`); });
    add({ kind: "times", scope: sc, param: "drop" }, 1, Math.log2(1440), `${name}: the facts keep their day`);
  }
  // 0 none: labels that only repeat their own code
  const redundant = Object.entries(m.labels ?? {}).filter(([k, l]) => redundantLabel(k, l));
  if (redundant.length) add({ kind: "labels", scope: "redundant" }, 0, 1, `${redundant.length} display text(s) that only repeat their code`);
  // 2 presentation (or 5 omission if any code is opaque or carries a rich free-text label)
  const labelLossClass = (keys: ConceptKey[]): LossClass => keys.some((k) => m.labels?.[k] != null && isProtectedLabel(k, m.labels[k])) ? 5 : 2;
  for (const c of m.custom ?? []) {
    const ls = labelsOf(m, customConcepts(c));
    if (ls.length) add({ kind: "labels", scope: `custom:${c.code}` }, labelLossClass(ls), 1, `${ls.length} display text(s) of custom series ${c.code}; the codes stay`);
  }
  const inCustom = new Set((m.custom ?? []).flatMap(customConcepts));
  const other = Object.keys(m.labels ?? {}).filter((k) => !inCustom.has(k));
  if (other.length) add({ kind: "labels", scope: "other" }, labelLossClass(other), 1, `${other.length} display text(s) of app codes outside custom series (symptoms, values, ...); the codes stay`);
  if (vals(m.bleeding).includes("flow-none")) add({ kind: "flow-none", scope: "bleeding" }, 2, 1, `that an explicit "no bleeding" was entered on the flow scale's "none" option (it stays an explicit "no bleeding")`);
  // 3 precision (unapproved until the owner decides)
  for (const s of ["bbt", "skinTemp", "sleep", "volume"] as const) {
    const values: (number | null)[] = vals(s === "bbt" ? m.bbt?.values : s === "skinTemp" ? m.skinTemp?.values : (m[s] as any));
    if (!some(values)) continue;
    const cur = currentGrid(values, LADDERS[s]);
    LADDERS[s].filter((g) => g > cur).forEach((g, i) => add({ kind: "grid", scope: s, param: g }, 3, i + 1, `${UNIT_TEXT[s](g, m)} (was ${s === "bbt" || s === "skinTemp" ? cur / 100 : cur})`));
  }
  for (const c of m.custom ?? []) if (c.shape === "quantity") {
    customRungs(c).forEach((g, i) => add({ kind: "grid", scope: `custom:${c.code}`, param: g }, 3, i + 1, `custom series ${c.code} to steps of ${g} ${c.unit} (was ${10 ** -c.scale})`));
  } else if (c.shape === "components") c.components.forEach((k, j) => {
    if (k.shape === "quantity") customRungs(column(c, j)).forEach((g, i) => add({ kind: "grid", scope: `custom:${c.code}`, component: k.code, param: g }, 3, i + 1,
      `component ${k.code} of ${c.code} to steps of ${g} ${k.unit} (was ${10 ** -k.scale})`));
  });
  const history = [...(m.procedures ?? []).filter((p) => p.date < m.start).map((p) => p.date), ...(m.conditions ?? []).map((c) => c.onset ?? ""), m.patient?.birthDate ?? ""].filter(Boolean);
  if (history.some((d) => d.length === 10)) add({ kind: "history", scope: "history", param: "month" }, 3, 1, "day of month of procedures before the window, condition onsets and the birth date");
  if (history.some((d) => d.length >= 7)) add({ kind: "history", scope: "history", param: "year" }, 3, 2, "month and day of procedures before the window, condition onsets and the birth date");
  // 4 scale (unapproved until the owner decides)
  const moodLevels = new Set(vals(m.mood).filter((v) => v && (MOOD as readonly string[]).includes(v)));
  if ([...moodLevels].some((v) => !["very-unpleasant", "unpleasant", "neutral", "pleasant", "very-pleasant"].includes(v!))) add({ kind: "points", scope: "mood", param: 5 }, 4, 1, "mood on a 5-point scale (slightly (un)pleasant merged into (un)pleasant)");
  if ([...moodLevels].some((v) => !["unpleasant", "neutral", "pleasant"].includes(v!))) add({ kind: "points", scope: "mood", param: 3 }, 4, 2, "mood on a 3-point scale (unpleasant, neutral, pleasant)");
  if (vals(m.energy).some((v) => v === "exhausted" || v === "energized")) add({ kind: "points", scope: "energy", param: 2 }, 4, 1, "energy on a 2-point scale (exhausted → low, energized → high)");
  for (const p of PARENTS) {
    const hit = p.scope === "sex" ? vals(m.sex).some((v) => v && p.from.includes(v)) : vals(m.symptoms, true).some((k) => p.from.includes(k));
    if (hit) add({ kind: "parent", scope: p.scope, param: p.to }, 4, 1, p.lost);
  }
  if (vals(m.pain).some((v) => v != null && ![0, 2, 5, 8].includes(v))) add({ kind: "bands", scope: "pain" }, 4, 1, "pain as none / mild / moderate / severe (0, 1–3 → 2, 4–6 → 5, 7–10 → 8)");
  if (vals(m.bleeding).some((v) => v === "spotting" || v === "light" || v === "moderate" || v === "heavy")) add({ kind: "flow", scope: "bleeding" }, 4, 1, "flow categories (spotting / light / moderate / heavy become bleeding, amount not recorded)");
  // 5 omission: explicit negatives, then whole parts
  // 4 omission: explicit negatives, then whole parts
  if (vals(m.bleeding).some((v) => v === "no-bleeding" || v === "flow-none")) add({ kind: "negatives", scope: "bleeding" }, 5, 1, "explicit no-bleeding days (they become not recorded)");
  if (vals(m.pain).some((v) => v === 0)) add({ kind: "negatives", scope: "pain" }, 5, 1, "explicit pain 0 days");
  if (vals(m.sex).some((v) => v === "none")) add({ kind: "negatives", scope: "sex" }, 5, 1, "explicit no-intercourse days");
  for (const c of m.custom ?? []) if (c.shape === "boolean" && vals(c.values).includes(false) && vals(c.values).includes(true)) add({ kind: "negatives", scope: `custom:${c.code}` }, 5, 1, `explicit "no" days of custom series ${c.code}`);
  // several entries a day thinned to one (a set series: each item once)
  for (const sr of perDaySeries(m)) {
    if (!sr.slots.some((x) => dayEntries(x, sr.set).length > 1)) continue;
    const scope = (PER_DAY_SERIES as readonly string[]).includes(sr.name) ? sr.name : `custom:${sr.name}`;
    const what = scope.startsWith("custom:") ? `custom series ${sr.name}` : sr.name;
    if (sr.set) { if (sr.slots.some((x) => { const es = dayEntries(x, true); return new Set(es.map((e) => entryKey(e.value, sr.name === "medications"))).size < es.length; }))
      add({ kind: "thin", scope, param: "first" }, 5, 1, `repeats of an item of ${what} on one day (each item kept once, at its first time)`); continue; }
    add({ kind: "thin", scope, param: "first" }, 5, 1, `all but the first entry of ${what} on each day`);
    add({ kind: "thin", scope, param: "last" }, 5, 1, `all but the last entry of ${what} on each day`);
    if (numeric(m, sr.name)) add({ kind: "thin", scope, param: "max" }, 5, 1, `all but the highest entry of ${what} on each day${isReading(m, sr.name) ? " (a whole reading, by the sum of its numbers)" : ""}`);
  }
  // one component of a reading, only where no R4 profile fixes the components: a blood pressure without its diastolic no longer conforms and misleads
  for (const c of m.custom ?? []) if (c.shape === "components" && c.components.length > 1 && !VITAL_SIGN_PROFILES[c.code]?.components)
    for (const k of c.components) add({ kind: "omit", scope: `custom:${c.code}`, component: k.code }, 5, 1, `component ${k.code} of every ${c.code} reading`);
  for (const part of presentParts(m)) add({ kind: "omit", scope: part }, 5, 1, `the whole ${part.startsWith("custom:") ? `custom series ${part.slice(7)}` : part === "source" ? "source application" : `${part} series`}`);
  // 6 window: start at the next bleeding onset (whole cycles), else 30 days later
  const cut = windowCut(m);
  if (cut) add({ kind: "window", scope: "window", param: cut }, 6, cut / 30, `the oldest ${cut} days (window starts ${addDays(m.start, cut)})`);
  return out;
}

/** Days to drop from the start so the window begins at the next bleeding onset (at least 14 days on, at least 30 days left), else 30. */
export function windowCut(m: CycleYear): number | null {
  if (m.days <= 30) return null;
  const pos = (v: any) => v === "bleeding" || v === "spotting" || v === "light" || v === "moderate" || v === "heavy";
  void pos;
  const b = (m.bleeding ?? []).map((x) => dayEntries(x, false).some((e) => pos(e.value)));
  for (let d = 14; d <= m.days - 30; d++) {
    if (!b[d]) continue;
    let gap = true;
    for (let k = 1; k <= 7 && d - k >= 0; k++) if (b[d - k]) { gap = false; break; }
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

/** Why a step may not be applied, or null: an unknown kind, or an unapproved option without `experimental`. */
/** Two grid steps on the same series (and component): a later rung replaces an earlier one, so values are rounded once, from the recorded ones. */
export const sameGrid = (a: Step, b: Step) => a.kind === "grid" && b.kind === "grid" && a.scope === b.scope && (a.component ?? "") === (b.component ?? "");
/** The steps that take effect: a grid step followed by another rung on the same part is replaced by it (rounding twice could move a value further than either rung). */
export const effectiveSteps = (steps: Step[]): Step[] => steps.filter((s, i) => !steps.slice(i + 1).some((t) => sameGrid(s, t)));

export function stepRefusal(s: Step, opts: { experimental?: boolean } = {}): string | null {
  if (!STEP_KINDS[s.kind as string]) return `${stepId(s)}: unknown step kind ${JSON.stringify(s.kind)}`;
  if (opts.experimental || allowed(s)) return null;
  return `${stepId(s)} (${optionKey(s)}) is ${approvalOf(s) === "rejected" ? "rejected" : "not approved"} by the owner`;
}

export function applyStep(model: CycleYear, s: Step, opts: { experimental?: boolean } = {}): CycleYear {
  const refusal = stepRefusal(s, opts);
  if (refusal) throw new Error(refusal);
  const m: CycleYear = structuredClone(normalize(model));
  const removed: string[] = []; // parts removed or thinned (for coverage)
  switch (s.kind) {
    case "times": {
      const g = (t: string | null | undefined) => (t == null ? null : s.param === "drop" ? null : roundTime(t, Number(s.param)));
      const f = (e: DayEntry): DayEntry => ({ ...e, time: g(e.time) });
      for (const sr of seriesIn(m, s.scope)) sr.set(mapSeries(sr.get(), sr.isSet, f, sr.kind));
      if (s.scope === "all" || s.scope === "events") {
        // answers or procedures that become alike stay separate statements (repeats are never merged)
        m.answers = m.answers!.map((a) => { const t = g(a.time); const { time: _, ...rest } = a; return t ? { ...rest, time: t } : rest; });
        m.procedures = m.procedures!.map((p) => { const t = g((p as any).time); const { time: _, ...rest } = p as any; return t ? { ...rest, time: t } : rest; });
      }
      break;
    }
    case "thin": {
      const sr = seriesIn(m, s.scope)[0];
      sr.set(sr.get()!.map((slot) => {
        if (sr.kind === "temp") {
          const es = tempDayEntries(slot as any);
          if (es.length <= 1) return slot;
          const keep = s.param === "first" ? es[0] : s.param === "last" ? es[es.length - 1] : es.reduce((a, e) => (e.value > a.value ? e : a));
          return tempDaySlot([keep]);
        }
        const es = dayEntries(slot, sr.isSet);
        if (es.length <= 1) return slot;
        if (sr.isSet) { const seen = new Set<string>(); return toSlot(es.filter((e) => { const k = entryKey(e.value, sr.kind === "med"); if (seen.has(k)) return false; seen.add(k); return true; }), true); }
        const keep = s.param === "first" ? es[0] : s.param === "last" ? es[es.length - 1] : es.reduce((a, e) => (Number(e.value) > Number(a.value) ? e : a));
        return toSlot([keep], false);
      }));
      removed.push(`thin:${s.scope}`);
      break;
    }
    case "labels": {
      const keys = s.scope === "redundant" ? Object.entries(m.labels ?? {}).filter(([k, l]) => redundantLabel(k, l)).map(([k]) => k)
        : s.scope === "other" ? Object.keys(m.labels ?? {}).filter((k) => !new Set((m.custom ?? []).flatMap(customConcepts)).has(k))
        : customConcepts((m.custom ?? []).find((c) => `custom:${c.code}` === s.scope));
      for (const k of keys) delete m.labels![k];
      break;
    }
    case "flow-none": m.bleeding = mapSeries(m.bleeding, false, (e) => ({ ...e, value: e.value === "flow-none" ? "no-bleeding" : e.value }), "bleeding"); break;
    case "grid": {
      const g = Number(s.param);
      const mv = (f: (v: number) => number) => (e: DayEntry): DayEntry => ({ ...e, value: f(e.value) });
      if (s.scope === "bbt") m.bbt!.values = mapSeries(m.bbt!.values, false, mv((v) => Math.min(m.bbt!.unit === "Cel" ? 4200 : 10760, round(v, g))))!;
      else if (s.scope === "skinTemp") m.skinTemp!.values = mapSeries(m.skinTemp!.values, false, mv((v) => round(v, g)))!;
      else if (s.scope === "sleep") m.sleep = mapSeries(m.sleep, false, mv((v) => Math.min(1440, round(v, g))));
      else if (s.scope === "volume") m.volume = mapSeries(m.volume, false, mv((v) => Math.min(500, round(v, g))));
      else if (s.component) {
        const c: any = (m.custom ?? []).find((x) => `custom:${x.code}` === s.scope);
        const j = c.components.findIndex((k: any) => k.code === s.component);
        const unitG = Math.round(g * 10 ** c.components[j].scale);
        c.values = mapSeries(c.values, false, (e) => ({ ...e, value: e.value[j] == null ? e.value : e.value.map((v: any, i: number) => (i === j ? Math.round(round(v as number, unitG)) : v)) }), "reading");
      } else {
        const c: any = (m.custom ?? []).find((x) => `custom:${x.code}` === s.scope);
        const unitG = g * 10 ** c.scale; // grid in the series' integer units
        const f = unitG >= 1 ? (v: number) => round(v, Math.round(unitG)) : (v: number) => { const k = Math.round(1 / unitG); return round(v * k, 1) / k; };
        c.values = mapSeries(c.values, false, mv((v) => Math.round(f(v))));
      }
      break;
    }
    case "history": {
      const len = s.param === "year" ? 4 : 7;
      const cut = (d: string) => d.slice(0, len);
      // a coarsened procedure date that would overlap the window keeps its precision; two that become equal stay two
      m.procedures = m.procedures!.map((p) => (p.date < m.start && p.date.length > len && lastDayOf(cut(p.date)) < m.start ? { ...p, date: cut(p.date) } : p));
      m.conditions = m.conditions!.map((c) => (c.onset && c.onset.length > (s.param === "year" ? 4 : 7) ? { ...c, onset: cut(c.onset) } : c));
      if (m.patient?.birthDate && m.patient.birthDate.length > (s.param === "year" ? 4 : 7)) m.patient = { ...m.patient, birthDate: cut(m.patient.birthDate) };
      break;
    }
    case "points":
      if (s.scope === "mood") m.mood = mapSeries(m.mood, false, (e) => { const i = (MOOD as readonly string[]).indexOf(e.value); return { ...e, value: i < 0 ? e.value : MOOD[MOOD_MAP[s.param as 5 | 3][i] - 1] }; });
      else m.energy = mapSeries(m.energy, false, (e) => ({ ...e, value: e.value in ENERGY2 ? ENERGY2[e.value] : e.value }));
      break;
    case "parent": {
      const p = PARENTS.find((x) => x.scope === s.scope && x.to === s.param)!;
      const f = (e: DayEntry): DayEntry => ({ ...e, value: p.from.includes(e.value) ? p.to : e.value });
      if (s.scope === "sex") m.sex = mapSeries(m.sex, false, f); else m.symptoms = mapSeries(m.symptoms, true, f);
      break;
    }
    case "bands": m.pain = mapSeries(m.pain, false, (e) => ({ ...e, value: PAIN_BAND(e.value) })); break;
    case "flow": m.bleeding = mapSeries(m.bleeding, false, (e) => ({ ...e, value: ["spotting", "light", "moderate", "heavy"].includes(e.value) ? "bleeding" : e.value }), "bleeding"); break;
    case "negatives": {
      const drop = (neg: (v: any) => boolean) => (e: DayEntry) => (neg(e.value) ? null : e);
      if (s.scope === "bleeding") m.bleeding = mapSeries(m.bleeding, false, drop((v) => v === "no-bleeding" || v === "flow-none"), "bleeding");
      else if (s.scope === "pain") m.pain = mapSeries(m.pain, false, drop((v) => v === 0));
      else if (s.scope === "sex") m.sex = mapSeries(m.sex, false, drop((v) => v === "none"));
      else { const c: any = m.custom!.find((x) => `custom:${x.code}` === s.scope); c.values = mapSeries(c.values, false, drop((v) => v === false)); }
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
        c.values = mapSeries(c.values, false, (e) => { const r = (e.value as any[]).filter((_, i) => i !== j); return r.some((v) => v != null) ? { ...e, value: r } : null; }, "reading");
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
      m.procedures = m.procedures!.map((p) => { if (p.date >= start || (p as any).time == null) return p; const { time: _, ...rest } = p as any; return rest; });
      break;
    }
  }
  if (removed.length) m.coverage = narrowCoverage(m, removed.map((r) => r.replace(/^thin:/, "")));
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

/* ---- entries and times of day ---- */

/** The identity of an entry's value (a medication's status is part of it). */
const entryKey = (v: any, _med?: boolean) => JSON.stringify(v);
/** One day in the model's spelling: the plain form when it can say it, else entries (normalize sorts them). */
const toSlot = (es: DayEntry[], set: boolean): any => modelDaySlot(es, set);
type SeriesKind = "plain" | "bleeding" | "med" | "reading" | "temp";
/**
 * Map every entry of a series. Entries that become alike stay separate entries: they are separate facts
 * (MODEL.md §8), and the model has no rule between the entries of a day.
 */
export function mapSeries(slots: any[] | null | undefined, set: boolean, f: (e: DayEntry) => DayEntry | null, kind: SeriesKind = "plain"): any[] | null | undefined {
  if (!slots) return slots;
  if (kind === "temp") {
    return slots.map((slot) => {
      if (slot == null) return slot;
      const out: TempEntry[] = [];
      for (const e of tempDayEntries(slot)) {
        const x = f(e as any) as any;
        if (x && x.value != null) {
          out.push({
            value: x.value,
            ...(x.time != null ? { time: x.time } : {}),
            ...(e.excluded ? { excluded: true, ...(e.excludeReason ? { excludeReason: e.excludeReason } : {}) } : {}),
          });
        }
      }
      return tempDaySlot(out);
    });
  }
  return slots.map((slot) => {
    if (slot == null) return slot;
    const out: DayEntry[] = [];
    for (const e of dayEntries(slot, set)) { const x = f(e); if (x && x.value != null) out.push(x); }
    return toSlot(out, set);
  });
}
/** The per-day series a step scope names ("all": every one), with access to its days. */
function seriesIn(m: CycleYear, scope: string): { isSet: boolean; kind: SeriesKind; get: () => any[] | null | undefined; set: (v: any) => void }[] {
  const out: ReturnType<typeof seriesIn> = [];
  for (const sr of perDaySeries(m)) {
    const sc = (PER_DAY_SERIES as readonly string[]).includes(sr.name) ? sr.name : `custom:${sr.name}`;
    if (scope !== "all" && scope !== sc) continue;
    const kind: SeriesKind = sr.name === "bleeding" ? "bleeding" : sr.name === "medications" ? "med" : sr.name === "bbt" || sr.name === "skinTemp" ? "temp" : isReading(m, sr.name) ? "reading" : "plain";
    if (sr.name === "bbt" || sr.name === "skinTemp") { const o: any = (m as any)[sr.name]; if (o) out.push({ isSet: false, kind, get: () => o.values, set: (v) => { o.values = v; } }); }
    else if ((PER_DAY_SERIES as readonly string[]).includes(sr.name)) out.push({ isSet: sr.set, kind, get: () => (m as any)[sr.name], set: (v) => { (m as any)[sr.name] = v; } });
    else { const c: any = m.custom!.find((x) => x.code === sr.name); out.push({ isSet: sr.set, kind, get: () => c.values, set: (v) => { c.values = v; } }); }
  }
  return out;
}
/** Whether a series holds single scalar numbers (never multi-component readings like BP), for "keep the highest". */
function numeric(m: CycleYear, name: string): boolean {
  if (["pain", "sleep", "volume", "bbt", "skinTemp"].includes(name)) return true;
  const c: any = (m.custom ?? []).find((x) => x.code === name);
  return !!c && c.shape === "quantity";
}
const isReading = (m: CycleYear, name: string) => (m.custom ?? []).some((c) => c.code === name && c.shape === "components");

/**
 * The rungs of the time-of-day ladder, in minutes; "drop" follows them. A rung's loss is the information it removes
 * from each time: log2 of its grid in minutes (5 min: 2.3 bits, 15: 3.9, 60: 5.9), dropping log2 1440 = 10.5 bits; the
 * minute rung only drops seconds (0.1).
 */
export const TIME_GRID = [1, 5, 15, 60] as const;
/** Scopes with times on this card: built-in series names, custom:<code>, and "events" (answers and in-window procedures). */
export function timedScopes(m: CycleYear): string[] {
  const out: string[] = [];
  for (const sr of perDaySeries(m)) if (sr.slots.some((x) => dayEntries(x, sr.set).some((e) => e.time != null))) out.push((PER_DAY_SERIES as readonly string[]).includes(sr.name) ? sr.name : `custom:${sr.name}`);
  if ((m.answers ?? []).some((a) => a.time) || (m.procedures ?? []).some((p) => (p as any).time)) out.push("events");
  return out;
}
function timesOf(m: CycleYear, scope: string): string[] {
  if (scope === "all") return timedScopes(m).flatMap((sc) => timesOf(m, sc));
  if (scope === "events") return [...(m.answers ?? []).map((a) => a.time), ...(m.procedures ?? []).map((p) => (p as any).time)].filter((t): t is string => !!t);
  return seriesIn(m, scope).flatMap((sr) => (sr.get() ?? []).flatMap((x) => dayEntries(x, sr.isSet).map((e) => e.time))).filter((t): t is string => t != null);
}
const minutesOf = (t: string) => +t.slice(0, 2) * 60 + +t.slice(3, 5) + (t.length === 14 ? +t.slice(6, 8) / 60 : 0);
const onGrid = (t: string, g: number) => t.length === 11 && minutesOf(t) % g === 0;
/** A time rounded to the nearest g minutes (seconds dropped), never past 23:59 (it then rounds down); the offset is kept. */
export function roundTime(t: string, g: number): string {
  let x = Math.round(minutesOf(t) / g) * g;
  if (x >= 1440) x = Math.floor(minutesOf(t) / g) * g;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(Math.floor(x / 60))}:${pad(x % 60)}${t.slice(-6)}`;
}

/** Whether an app code is human-readable (as opposed to an opaque ID like c_42, 0014, or a UUID). */
export const isReadableCode = (code: string): boolean => {
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(code)) return false;
  if (/^[a-z]{0,2}[-_]?[0-9]+$/i.test(code)) return false;
  if (/^[0-9a-f]{12,}$/i.test(code)) return false;
  const words = code.split(/[-_\s/]+/).filter((w) => /[a-z]{3,}/i.test(w));
  return words.length > 0;
};
/** Whether stripping a label would drop clinical meaning (opaque code or rich free-text label). */
export const isProtectedLabel = (k: ConceptKey, label: string): boolean => {
  const { code } = parseConcept(k);
  if (!isReadableCode(code)) return true;
  if (redundantLabel(k, label)) return false;
  const words = label.trim().split(/\s+/).filter(Boolean);
  return label.trim().length > 24 || words.length >= 4;
};
/** Labels that equal their own code, ignoring case, hyphens and underscores: representation only (class 0). */
export const redundantLabel = (k: ConceptKey, label: string) => {
  const { code, system } = parseConcept(k);
  const norm = (x: string) => x.toLowerCase().replace(/[-_\s]+/g, " ").trim();
  return !WELL_KNOWN_SYSTEMS.includes(system) && !BUILTIN_CONCEPTS.has(k) && isReadableCode(code) && norm(code) === norm(label);
};
