/**
 * steps.ts — named, ordered ways to make a cycle-log model smaller, as data.
 *
 *   candidates(model, hints) → the steps that can still be taken, each ladder from mild to severe
 *   applyStep(model, step)   → the reduced model (deterministic; normalize()d; validate()s)
 *
 * A step is { kind, scope, param } plus what the planner needs to rank it: its loss
 * class, its loss units within the class, and a sentence saying what is lost.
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
  CODED_SERIES, MOOD, PER_DAY_SERIES, R4_VITAL_SIGN_CODES, SKIN_TEMP_RANGE, SYMPTOM_KEY_BY_KIND, SYMPTOM_KIND_BY_KEY, VITAL_SIGN_PROFILES,
  addDays, ccToKey, codingToKey, collectEscapeTexts, datePart, datedSpan, decimalParts, fromHundredths, isBuiltinDisplayKey, isCalendarDate, isCodeableConcept, isTextOnlyKey, keyToCC, normalize, parseConcept, perDaySeries, splitDateTime, timePart, toHundredths,
  type ConceptKey, type CustomComponentsSeries, type CycleLog, type DateTime, type SymptomKind,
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
  window: { effect: "omits", why: "the oldest days of the window are left out with everything dated on them", flag: "an interval that began before the new start is clipped to it, so the card says only that it held from the new start" },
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

const some = (a: unknown[] | null | undefined) => Array.isArray(a) && a.length > 0;
const BUILTIN_PARTS = ["energy", "mood", "sleep", "sex", "mucus", "symptoms", "ovulationTest", "progesteroneTest", "medications", "pill", "volume", "pain", "pregnancyTest", "bleeding"] as const;
export function presentParts(m: CycleLog): string[] {
  const out: string[] = [];
  if (m.source) out.push("source");
  for (const p of BUILTIN_PARTS) if (some((m as any)[p])) out.push(p);
  if (m.bbt && some(m.bbt.entries)) out.push("bbt");
  if (m.skinTemp && some(m.skinTemp.entries)) out.push("skinTemp");
  for (const c of m.custom ?? []) if (some(c.entries)) out.push(`custom:${ccToKey(c.code)}`);
  for (const k of ["answers", "conditions", "procedures", "intervals"] as const) if ((m[k] ?? []).length) out.push(k);
  return out;
}

/** The values of a flat observation/temp entries array. */
export const vals = (entries: { value: any }[] | null | undefined): any[] => (entries ?? []).map((e) => e.value);
/** Concepts a custom series uses (its code, component codes, and coded values). */
const customConcepts = (c: any): ConceptKey[] => {
  if (!c) return [];
  return [
    ccToKey(c.code),
    ...(c.valueType === "coded" ? (c.entries ?? []).map((e: any) => ccToKey(e.value)) : []),
    ...(c.valueType === "components" ? [
      ...(c.components ?? []).map((k: any) => ccToKey(k.code)),
      ...(c.entries ?? []).flatMap((e: any) => (e.components ?? []).flatMap((cv: any) => {
        const ks: ConceptKey[] = [ccToKey(cv.code)];
        if (isCodeableConcept(cv.value)) ks.push(ccToKey(cv.value));
        return ks;
      })),
    ] : []),
  ];
};
/** One quantity column of a components series (for the rung ladder). */
const columnVals = (c: CustomComponentsSeries, compKey: ConceptKey): (number | null)[] =>
  c.entries.map((e) => {
    const cv = e.components.find((x) => ccToKey(x.code) === compKey);
    return cv && typeof cv.value === "number" ? cv.value : null;
  });
const labelsOf = (labelKeys: ReadonlySet<ConceptKey>, keys: Iterable<ConceptKey>) => [...new Set(keys)].filter((k) => labelKeys.has(k));

/** Ladder rungs for a quantity grid, in the series' unit (hundredths for temperatures). */
const LADDERS: Record<string, number[]> = { bbt: [5, 10], skinTemp: [5, 10], sleep: [5, 15, 30, 60], volume: [5, 10] };
const UNIT_TEXT: Record<string, (g: number, m: CycleLog) => string> = {
  bbt: (g, m) => `BBT to ${g / 100} ${m.bbt?.unit === "[degF]" ? "°F" : "°C"}`,
  skinTemp: (g, m) => `wearable temperature to ${g / 100} ${m.skinTemp?.unit === "[degF]" ? "°F" : "°C"}`,
  sleep: (g) => `sleep to ${g} minutes`,
  volume: (g) => `measured volume to ${g} mL`,
};
/** The current grid of a series (integer values, or hundredths for temperatures): the largest rung every value is already on. */
function currentGrid(values: (number | null)[], rungs: number[]): number {
  let g = 1;
  for (const r of rungs) if (values.every((v) => v == null || v % r === 0)) g = r;
  return g;
}
/** Custom quantity rungs: 1, 2 and 5 times powers of ten above the current resolution, at most a tenth of the typical value. */
function customRungs(rawValues: (number | null)[]): { rungs: number[]; scale: number } {
  const nums = rawValues.filter((v): v is number => v != null);
  if (!nums.length) return { rungs: [], scale: 0 };
  let scale = 0;
  for (const v of nums) { const dp = decimalParts(v, 6); if (dp && dp.scale > scale) scale = dp.scale; }
  const xs = nums.map((v) => Math.abs(v));
  const typical = [...xs].sort((a, b) => a - b)[xs.length >> 1];
  const res = 10 ** -scale;
  const out: number[] = [];
  for (let k = -6; k <= 9; k++) for (const f of [1, 2, 5]) {
    const g = Number((f * 10 ** k).toPrecision(6));
    if (g > res * 1.0001 && g <= typical / 10 + 1e-12 && !xs.every((v) => Math.abs(v / g - Math.round(v / g)) < 1e-9)) out.push(g);
  }
  return { rungs: [...new Set(out)].sort((a, b) => a - b), scale };
}

/* ------------------------------------------------------------------ */
/* candidates                                                          */
/* ------------------------------------------------------------------ */

/**
 * Every approved step that can still be taken on this model, with its loss class, loss units and what
 * it loses. Several rungs of one ladder may be offered. `opts.unapproved` adds the unapproved options
 * too (measurement only: plan() never passes it).
 */
export function candidates(m: CycleLog, h: StepHints = {}, opts: { unapproved?: boolean } = {}): RankedStep[] {
  const out: RankedStep[] = [];
  const add = (s: Step, lossClass: LossClass, severity: number, lost: string) => {
    const approval = approvalOf(s);
    if (!allowed(s) && !opts.unapproved) return;
    const id = stepId(s);
    const pinned = (h.pin ?? []).some((p) => p === s.scope || (p === partOf(s.scope) && !(s.kind === "labels" && (s.scope === "other" || s.scope === "redundant"))) || (s.kind === "window" && p === "window") || (s.kind === "labels" && p === "labels") || (s.kind === "times" && (p === "times" || (s.scope === "all" && p !== "window" && p !== "labels"))));
    const forbidden = (h.forbid ?? []).some((f) => (typeof f === "number" ? f === lossClass : id === f || id.startsWith(f) || s.kind === f));
    if (pinned || forbidden || lossClass > (h.maxLossClass ?? 6)) return;
    const baseW = s.kind === "omit" && s.scope === "source" && m.skinTemp && some(m.skinTemp.entries)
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
  // 0 none: display/text labels on coded escapes that only repeat their own code
  const { displays, texts } = collectEscapeTexts(m);
  const labelKeys = new Set<ConceptKey>([...displays.keys(), ...texts.keys()]);
  const redundant = [...labelKeys].filter((k) => {
    const d = displays.get(k), t = texts.get(k);
    return (d != null && redundantLabel(k, d)) || (t != null && redundantLabel(k, t));
  });
  if (redundant.length) add({ kind: "labels", scope: "redundant" }, 0, 1, `${redundant.length} display/text label(s) that only repeat their code`);
  // 2 presentation (or 5 omission if any code is opaque or carries a rich free-text label); text-only { text } concepts are never stripped
  const labelLossClass = (keys: ConceptKey[]): LossClass => keys.some((k) => {
    const d = displays.get(k), t = texts.get(k);
    return (d != null && isProtectedLabel(k, d)) || (t != null && isProtectedLabel(k, t));
  }) ? 5 : 2;
  for (const c of m.custom ?? []) {
    const ck = ccToKey(c.code);
    const ls = labelsOf(labelKeys, customConcepts(c));
    if (ls.length) add({ kind: "labels", scope: `custom:${ck}` }, labelLossClass(ls), 1, `${ls.length} display/text label(s) of custom series ${ck}; the codes stay`);
  }
  const inCustom = new Set((m.custom ?? []).flatMap(customConcepts));
  const other = [...labelKeys].filter((k) => !inCustom.has(k));
  if (other.length) add({ kind: "labels", scope: "other" }, labelLossClass(other), 1, `${other.length} display/text label(s) of escape codes outside custom series (symptoms, medications, ...); the codes stay`);
  if (vals(m.bleeding).includes("flow-none")) add({ kind: "flow-none", scope: "bleeding" }, 2, 1, `that an explicit "no bleeding" was entered on the flow scale's "none" option (it stays an explicit "no bleeding")`);
  // 3 precision (unapproved until the owner decides)
  for (const s of ["bbt", "skinTemp", "sleep", "volume"] as const) {
    const raw: (number | null)[] = vals(s === "bbt" ? m.bbt?.entries : s === "skinTemp" ? m.skinTemp?.entries : (m[s] as any));
    if (!some(raw)) continue;
    const values = s === "bbt" || s === "skinTemp" ? raw.map((v) => (v == null ? null : toHundredths(v))) : raw;
    const cur = currentGrid(values, LADDERS[s]);
    LADDERS[s].filter((g) => g > cur).forEach((g, i) => add({ kind: "grid", scope: s, param: g }, 3, i + 1, `${UNIT_TEXT[s](g, m)} (was ${s === "bbt" || s === "skinTemp" ? cur / 100 : cur})`));
  }
  for (const c of m.custom ?? []) {
    const ck = ccToKey(c.code);
    if (c.valueType === "quantity") {
      const { rungs, scale } = customRungs(vals(c.entries));
      rungs.forEach((g, i) => add({ kind: "grid", scope: `custom:${ck}`, param: g }, 3, i + 1, `custom series ${ck} to steps of ${g} ${c.unit} (was ${10 ** -scale})`));
    } else if (c.valueType === "components") c.components.forEach((k) => {
      if (k.valueType === "quantity") {
        const kk = ccToKey(k.code);
        const { rungs, scale } = customRungs(columnVals(c, kk));
        rungs.forEach((g, i) => add({ kind: "grid", scope: `custom:${ck}`, component: kk, param: g }, 3, i + 1,
          `component ${kk} of ${ck} to steps of ${g} ${k.unit} (was ${10 ** -scale})`));
      }
    });
  }
  const history = [...(m.procedures ?? []).map((p) => datePart(p.date)), ...(m.conditions ?? []).map((c) => c.onset ?? ""), m.patient?.birthDate ?? ""].filter(Boolean);
  if (history.some((d) => d.length === 10)) add({ kind: "history", scope: "history", param: "month" }, 3, 1, "day of month of procedure dates, condition onsets and the birth date");
  if (history.some((d) => d.length >= 7)) add({ kind: "history", scope: "history", param: "year" }, 3, 2, "month and day of procedure dates, condition onsets and the birth date");
  // 4 scale (unapproved until the owner decides)
  const moodLevels = new Set(vals(m.mood).filter((v): v is string => typeof v === "string" && (MOOD as readonly string[]).includes(v)));
  if ([...moodLevels].some((v) => !["very-unpleasant", "unpleasant", "neutral", "pleasant", "very-pleasant"].includes(v))) add({ kind: "points", scope: "mood", param: 5 }, 4, 1, "mood on a 5-point scale (slightly (un)pleasant merged into (un)pleasant)");
  if ([...moodLevels].some((v) => !["unpleasant", "neutral", "pleasant"].includes(v))) add({ kind: "points", scope: "mood", param: 3 }, 4, 2, "mood on a 3-point scale (unpleasant, neutral, pleasant)");
  if (vals(m.energy).some((v) => v === "exhausted" || v === "energized")) add({ kind: "points", scope: "energy", param: 2 }, 4, 1, "energy on a 2-point scale (exhausted → low, energized → high)");
  for (const p of PARENTS) {
    const hit = p.scope === "sex"
      ? vals(m.sex).some((v) => typeof v === "string" && p.from.includes(v))
      : vals(m.symptoms).some((v: any) => p.from.includes(typeof v === "string" ? SYMPTOM_KEY_BY_KIND[v as SymptomKind] : ccToKey(v)));
    if (hit) add({ kind: "parent", scope: p.scope, param: p.to }, 4, 1, p.lost);
  }
  if (vals(m.pain).some((v) => v != null && ![0, 2, 5, 8].includes(v))) add({ kind: "bands", scope: "pain" }, 4, 1, "pain as none / mild / moderate / severe (0, 1–3 → 2, 4–6 → 5, 7–10 → 8)");
  if (vals(m.bleeding).some((v) => v === "spotting" || v === "light" || v === "moderate" || v === "heavy")) add({ kind: "flow", scope: "bleeding" }, 4, 1, "flow categories (spotting / light / moderate / heavy become bleeding, amount not recorded)");
  // 5 omission: explicit negatives, then whole parts
  if (vals(m.bleeding).some((v) => v === "no-bleeding" || v === "flow-none")) add({ kind: "negatives", scope: "bleeding" }, 5, 1, "explicit no-bleeding days (they become not recorded)");
  if (vals(m.pain).some((v) => v === 0)) add({ kind: "negatives", scope: "pain" }, 5, 1, "explicit pain 0 days");
  if (vals(m.sex).some((v) => v === "none")) add({ kind: "negatives", scope: "sex" }, 5, 1, "explicit no-intercourse days");
  for (const c of m.custom ?? []) if (c.valueType === "boolean" && vals(c.entries).includes(false) && vals(c.entries).includes(true)) add({ kind: "negatives", scope: `custom:${ccToKey(c.code)}` }, 5, 1, `explicit "no" days of custom series ${ccToKey(c.code)}`);
  // several entries a day thinned to one (a set series: each item once)
  for (const sr of perDaySeries(m)) {
    const byDay = groupByDay(sr.entries);
    if (![...byDay.values()].some((es) => es.length > 1)) continue;
    const scope = (PER_DAY_SERIES as readonly string[]).includes(sr.name) ? sr.name : `custom:${sr.name}`;
    const what = scope.startsWith("custom:") ? `custom series ${sr.name}` : sr.name;
    if (isSetSeries(m, sr.name)) {
      if ([...byDay.values()].some((es) => new Set(es.map((e) => entryValueKey(e, sr.name))).size < es.length))
        add({ kind: "thin", scope, param: "first" }, 5, 1, `repeats of an item of ${what} on one day (each item kept once, at its first time)`);
      continue;
    }
    add({ kind: "thin", scope, param: "first" }, 5, 1, `all but the first entry of ${what} on each day`);
    add({ kind: "thin", scope, param: "last" }, 5, 1, `all but the last entry of ${what} on each day`);
    if (numeric(m, sr.name)) add({ kind: "thin", scope, param: "max" }, 5, 1, `all but the highest entry of ${what} on each day${isReading(m, sr.name) ? " (a whole reading, by the sum of its numbers)" : ""}`);
  }
  // one component of a reading, only where no R4 profile fixes the components: a blood pressure without its diastolic no longer conforms and misleads
  for (const c of m.custom ?? []) {
    const ck = ccToKey(c.code);
    if (c.valueType === "components" && c.components.length > 1 && !VITAL_SIGN_PROFILES[ck]?.components)
      for (const k of c.components) add({ kind: "omit", scope: `custom:${ck}`, component: ccToKey(k.code) }, 5, 1, `component ${ccToKey(k.code)} of every ${ck} reading`);
  }
  for (const part of presentParts(m)) add({ kind: "omit", scope: part }, 5, 1, `the whole ${part.startsWith("custom:") ? `custom series ${part.slice(7)}` : part === "source" ? "source application" : `${part} series`}`);
  // 6 window: start at the next bleeding onset (whole cycles), else 30 days later
  const span = datedSpan(m);
  const cut = windowCut(m);
  if (span && cut) add({ kind: "window", scope: "window", param: cut }, 6, cut / 30, `the oldest ${cut} days (timeline starts ${addDays(span.start, cut)})`);
  return out;
}

/** Days to drop from the earliest dated fact so the timeline begins at the next bleeding onset (at least 14 days on, at least 30 days left), else 30. */
export function windowCut(m: CycleLog): number | null {
  const span = datedSpan(m);
  if (!span || span.days <= 30) return null;
  const pos = (v: any) => v === "bleeding" || v === "spotting" || v === "light" || v === "moderate" || v === "heavy";
  const bleedDays = new Set<string>();
  for (const e of m.bleeding ?? []) {
    if (pos(e.value)) bleedDays.add(datePart(e.date));
  }
  for (let d = 14; d <= span.days - 30; d++) {
    const date = addDays(span.start, d);
    if (!bleedDays.has(date)) continue;
    let gap = true;
    for (let k = 1; k <= 7 && d - k >= 0; k++) if (bleedDays.has(addDays(date, -k))) { gap = false; break; }
    if (gap) return d;
  }
  return Math.min(30, span.days - 30) || null;
}

/* ------------------------------------------------------------------ */
/* applyStep                                                           */
/* ------------------------------------------------------------------ */

const round = (v: number, g: number) => Math.floor(v / g + 0.5) * g;
const roundDec = (v: number, g: number): number => {
  const gp = decimalParts(g, 6);
  const dec = gp ? gp.scale : 6;
  const r = Number((Math.floor(v / g + 0.5) * g).toFixed(dec));
  return r === 0 ? 0 : r;
};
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

export function applyStep(model: CycleLog, s: Step, opts: { experimental?: boolean } = {}): CycleLog {
  const refusal = stepRefusal(s, opts);
  if (refusal) throw new Error(refusal);
  const m: CycleLog = structuredClone(normalize(model));
  switch (s.kind) {
    case "times": {
      const mapDate = (d: DateTime): DateTime => {
        const [day, t] = splitDateTime(d);
        if (t == null) return d;
        if (s.param === "drop") return day;
        return `${day}T${roundTime(t, Number(s.param))}`;
      };
      for (const sr of seriesIn(m, s.scope)) sr.set(sr.get().map((e) => ({ ...e, date: mapDate(e.date) })));
      if (s.scope === "all" || s.scope === "events") {
        // answers or procedures that become alike stay separate statements (repeats are never merged)
        if (m.answers) m.answers = m.answers.map((a) => ({ ...a, date: mapDate(a.date) }));
        if (m.procedures) m.procedures = m.procedures.map((p) => ({ ...p, date: mapDate(p.date) }));
      }
      break;
    }
    case "thin": {
      const sr = seriesIn(m, s.scope)[0];
      const byDay = groupByDay(sr.get());
      const out: any[] = [];
      for (const es of byDay.values()) {
        if (es.length <= 1) { out.push(...es); continue; }
        if (sr.isSet) {
          const seen = new Set<string>();
          for (const e of es) {
            const k = entryValueKey(e, sr.name);
            if (!seen.has(k)) { seen.add(k); out.push(e); }
          }
          continue;
        }
        const keep = s.param === "first" ? es[0] : s.param === "last" ? es[es.length - 1] : es.reduce((a, e) => (Number(e.value) > Number(a.value) ? e : a));
        out.push(keep);
      }
      sr.set(out);
      break;
    }
    case "labels": {
      const { displays, texts } = collectEscapeTexts(m);
      const labelKeys = new Set<ConceptKey>([...displays.keys(), ...texts.keys()]);
      const keys = new Set<ConceptKey>(
        s.scope === "redundant"
          ? [...labelKeys].filter((k) => {
            const d = displays.get(k), t = texts.get(k);
            return (d != null && redundantLabel(k, d)) || (t != null && redundantLabel(k, t));
          })
          : s.scope === "other"
            ? [...labelKeys].filter((k) => !new Set((m.custom ?? []).flatMap(customConcepts)).has(k))
            : customConcepts((m.custom ?? []).find((c) => `custom:${ccToKey(c.code)}` === s.scope)),
      );
      stripLabels(m, keys, s.scope === "redundant");
      break;
    }
    case "flow-none":
      if (m.bleeding) m.bleeding = m.bleeding.map((e) => (e.value === "flow-none" ? { ...e, value: "no-bleeding" } : e));
      break;
    case "grid": {
      const g = Number(s.param);
      if (s.scope === "bbt") {
        const lo = m.bbt!.unit === "Cel" ? 3400 : 9300, hi = m.bbt!.unit === "Cel" ? 4200 : 10760;
        m.bbt!.entries = m.bbt!.entries.map((e) => ({ ...e, value: fromHundredths(Math.max(lo, Math.min(hi, round(toHundredths(e.value)!, g)))) }));
      } else if (s.scope === "skinTemp") {
        const [loD, hiD] = SKIN_TEMP_RANGE[m.skinTemp!.kind][m.skinTemp!.unit];
        const lo = Math.round(loD * 100), hi = Math.round(hiD * 100);
        m.skinTemp!.entries = m.skinTemp!.entries.map((e) => ({ ...e, value: fromHundredths(Math.max(lo, Math.min(hi, round(toHundredths(e.value)!, g)))) }));
      } else if (s.scope === "sleep" && m.sleep) m.sleep = m.sleep.map((e) => ({ ...e, value: Math.min(1440, round(e.value, g)) }));
      else if (s.scope === "volume" && m.volume) m.volume = m.volume.map((e) => ({ ...e, value: Math.min(500, round(e.value, g)) }));
      else if (s.component) {
        const c = (m.custom ?? []).find((x) => `custom:${ccToKey(x.code)}` === s.scope) as CustomComponentsSeries;
        c.entries = c.entries.map((e) => ({
          ...e,
          components: e.components.map((cv) => (ccToKey(cv.code) === s.component ? { ...cv, value: roundDec(cv.value as number, g) } : cv)),
        }));
      } else {
        const c: any = (m.custom ?? []).find((x) => `custom:${ccToKey(x.code)}` === s.scope);
        c.entries = c.entries.map((e: any) => ({ ...e, value: roundDec(e.value, g) }));
      }
      break;
    }
    case "history": {
      const len = s.param === "year" ? 4 : 7;
      const cut = (d: string) => d.slice(0, len);
      if (m.procedures) m.procedures = m.procedures.map((p) => (datePart(p.date).length > len ? { ...p, date: cut(datePart(p.date)) } : p));
      if (m.conditions) m.conditions = m.conditions.map((c) => (c.onset && c.onset.length > len ? { ...c, onset: cut(c.onset) } : c));
      if (m.patient?.birthDate && m.patient.birthDate.length > len) m.patient = { ...m.patient, birthDate: cut(m.patient.birthDate) };
      break;
    }
    case "points":
      if (s.scope === "mood" && m.mood) m.mood = m.mood.map((e) => { const i = typeof e.value === "string" ? (MOOD as readonly string[]).indexOf(e.value) : -1; return i < 0 ? e : { ...e, value: MOOD[MOOD_MAP[s.param as 5 | 3][i] - 1] }; });
      else if (m.energy) m.energy = m.energy.map((e) => (typeof e.value === "string" && e.value in ENERGY2 ? { ...e, value: ENERGY2[e.value] as any } : e));
      break;
    case "parent": {
      const p = PARENTS.find((x) => x.scope === s.scope && x.to === s.param)!;
      if (s.scope === "sex" && m.sex) m.sex = m.sex.map((e) => (typeof e.value === "string" && p.from.includes(e.value) ? { ...e, value: p.to as any } : e));
      else if (m.symptoms) m.symptoms = m.symptoms.map((e) => {
        const k = typeof e.value === "string" ? SYMPTOM_KEY_BY_KIND[e.value as SymptomKind] : ccToKey(e.value);
        return p.from.includes(k) ? { ...e, value: SYMPTOM_KIND_BY_KEY.get(p.to) ?? keyToCC(p.to) } : e;
      });
      break;
    }
    case "bands":
      if (m.pain) m.pain = m.pain.map((e) => ({ ...e, value: PAIN_BAND(e.value) }));
      break;
    case "flow":
      if (m.bleeding) m.bleeding = m.bleeding.map((e) => (["spotting", "light", "moderate", "heavy"].includes(e.value) ? { ...e, value: "bleeding" } : e));
      break;
    case "negatives": {
      if (s.scope === "bleeding" && m.bleeding) m.bleeding = m.bleeding.filter((e) => e.value !== "no-bleeding" && e.value !== "flow-none");
      else if (s.scope === "pain" && m.pain) m.pain = m.pain.filter((e) => e.value !== 0);
      else if (s.scope === "sex" && m.sex) m.sex = m.sex.filter((e) => e.value !== "none");
      else {
        const c: any = (m.custom ?? []).find((x) => `custom:${ccToKey(x.code)}` === s.scope);
        if (c) c.entries = c.entries.filter((e: any) => e.value !== false);
      }
      break;
    }
    case "omit": {
      const p = s.scope;
      if (p === "source") delete m.source;
      else if (p === "bbt") delete m.bbt;
      else if (p === "skinTemp") delete m.skinTemp;
      else if (p.startsWith("custom:") && s.component) {
        const c = (m.custom ?? []).find((x) => `custom:${ccToKey(x.code)}` === p) as CustomComponentsSeries;
        c.components = c.components.filter((k) => ccToKey(k.code) !== s.component);
        c.entries = c.entries
          .map((e) => ({ ...e, components: e.components.filter((cv) => ccToKey(cv.code) !== s.component) }))
          .filter((e) => e.components.length > 0);
      }
      else if (p.startsWith("custom:")) m.custom = (m.custom ?? []).filter((c) => `custom:${ccToKey(c.code)}` !== p);
      else delete (m as any)[p];
      break;
    }
    case "window": {
      const span = datedSpan(m);
      const cutDate = typeof s.param === "string" && isCalendarDate(s.param) ? s.param : span ? addDays(span.start, Number(s.param)) : null;
      if (!cutDate) break;
      const keepAfter = <T extends { date: DateTime }>(arr: T[] | undefined): T[] | undefined => arr?.filter((e) => datePart(e.date) >= cutDate);
      for (const f of ["bleeding", "volume", "pain", "symptoms", "mucus", "ovulationTest", "progesteroneTest", "pregnancyTest", "sex", "mood", "energy", "sleep", "pill", "medications"] as const) {
        if ((m as any)[f]) (m as any)[f] = keepAfter((m as any)[f]);
      }
      if (m.bbt) m.bbt.entries = keepAfter(m.bbt.entries)!;
      if (m.skinTemp) m.skinTemp.entries = keepAfter(m.skinTemp.entries)!;
      for (const c of m.custom ?? []) c.entries = keepAfter(c.entries as any) as any;
      if (m.intervals) m.intervals = m.intervals.filter((iv) => iv.end >= cutDate).map((iv) => (iv.start < cutDate ? { ...iv, start: cutDate } : iv));
      if (m.answers) m.answers = keepAfter(m.answers);
      // procedures are independent history and are never clipped by window trimming
      break;
    }
  }
  return normalize(m);
}

/* ---- entries, displays, and times of day ---- */

/** Strip optional display and/or text from coded CodeableConcepts in `m` whose concept key is in `keys`. Never strips `text` on text-only `{ text }` concepts. */
function stripLabels(m: CycleLog, keys: Set<ConceptKey>, redundantOnly = false) {
  if (!keys.size) return;
  const strip = (cc: unknown) => {
    if (!isCodeableConcept(cc) || !("coding" in cc) || !Array.isArray(cc.coding) || cc.coding.length !== 1) return;
    const c = cc.coding[0];
    const k = codingToKey(c);
    if (!keys.has(k)) return;
    if (c.display != null && (!redundantOnly || redundantLabel(k, c.display))) delete c.display;
    if (cc.text != null && (!redundantOnly || redundantLabel(k, cc.text))) delete (cc as any).text;
  };
  for (const e of m.symptoms ?? []) strip(e.value);
  for (const e of m.medications ?? []) strip(e.code);
  for (const t of [m.bbt, m.skinTemp]) for (const e of t?.entries ?? []) strip(e.excludeReason);
  for (const s of CODED_SERIES) for (const e of ((m as any)[s] ?? [])) strip(e.value);
  for (const iv of m.intervals ?? []) if ("code" in iv) { strip(iv.code); strip(iv.value); }
  for (const p of m.procedures ?? []) strip(p.code);
  for (const c of m.conditions ?? []) strip(c.code);
  for (const a of m.answers ?? []) strip(a.value);
  for (const c of m.custom ?? []) {
    strip(c.code);
    if (c.valueType === "coded") for (const e of c.entries) strip(e.value);
    else if (c.valueType === "components") {
      for (const k of c.components) strip(k.code);
      for (const e of c.entries) for (const cv of e.components) { strip(cv.code); strip(cv.value); }
    }
  }
}

/** Group entries by calendar date, preserving order. */
function groupByDay<T extends { date: DateTime }>(entries: T[]): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const e of entries) {
    const d = datePart(e.date);
    const g = out.get(d);
    if (g) g.push(e); else out.set(d, [e]);
  }
  return out;
}

/** Series where multiple distinct items on one day are normal (thin deduplicates repeated items rather than picking one). */
const isSetSeries = (m: CycleLog, name: string): boolean =>
  name === "symptoms" || name === "medications" || (m.custom ?? []).some((c) => ccToKey(c.code) === name && c.valueType === "coded");

/** The identity of a set-series entry's value (a medication's status and dose are part of it). */
function entryValueKey(e: any, seriesName: string): string {
  if (seriesName === "medications") {
    const code = typeof e.code === "string" ? e.code : ccToKey(e.code);
    return JSON.stringify({ code, status: e.status, ...(e.dose ? { dose: e.dose } : {}) });
  }
  if (isCodeableConcept(e.value)) return ccToKey(e.value);
  return JSON.stringify(e.value);
}

/** The per-day series a step scope names ("all": every one), with access to its entries array. */
function seriesIn(m: CycleLog, scope: string): { name: string; isSet: boolean; get: () => any[]; set: (v: any[]) => void }[] {
  const out: ReturnType<typeof seriesIn> = [];
  for (const sr of perDaySeries(m)) {
    const sc = (PER_DAY_SERIES as readonly string[]).includes(sr.name) ? sr.name : `custom:${sr.name}`;
    if (scope !== "all" && scope !== sc) continue;
    const isSet = isSetSeries(m, sr.name);
    if (sr.name === "bbt" || sr.name === "skinTemp") { const o: any = (m as any)[sr.name]; if (o) out.push({ name: sr.name, isSet: false, get: () => o.entries ?? [], set: (v) => { o.entries = v; } }); }
    else if ((PER_DAY_SERIES as readonly string[]).includes(sr.name)) out.push({ name: sr.name, isSet, get: () => (m as any)[sr.name] ?? [], set: (v) => { (m as any)[sr.name] = v; } });
    else { const c: any = (m.custom ?? []).find((x) => ccToKey(x.code) === sr.name); if (c) out.push({ name: sr.name, isSet, get: () => c.entries ?? [], set: (v) => { c.entries = v; } }); }
  }
  return out;
}
/** Whether a series holds single scalar numbers (never multi-component readings like BP), for "keep the highest". */
function numeric(m: CycleLog, name: string): boolean {
  if (["pain", "sleep", "volume", "bbt", "skinTemp"].includes(name)) return true;
  const c: any = (m.custom ?? []).find((x) => ccToKey(x.code) === name);
  return !!c && c.valueType === "quantity";
}
const isReading = (m: CycleLog, name: string) => (m.custom ?? []).some((c) => ccToKey(c.code) === name && c.valueType === "components");

/**
 * The rungs of the time-of-day ladder, in minutes; "drop" follows them. A rung's loss is the information it removes
 * from each time: log2 of its grid in minutes (5 min: 2.3 bits, 15: 3.9, 60: 5.9), dropping log2 1440 = 10.5 bits; the
 * minute rung only drops seconds (0.1).
 */
export const TIME_GRID = [1, 5, 15, 60] as const;
/** Scopes with times on this card: built-in series names, custom:<code>, and "events" (answers and procedures). */
export function timedScopes(m: CycleLog): string[] {
  const out: string[] = [];
  for (const sr of perDaySeries(m)) if (sr.entries.some((e) => timePart(e.date) != null)) out.push((PER_DAY_SERIES as readonly string[]).includes(sr.name) ? sr.name : `custom:${sr.name}`);
  if ((m.answers ?? []).some((a) => timePart(a.date) != null) || (m.procedures ?? []).some((p) => timePart(p.date) != null)) out.push("events");
  return out;
}
function timesOf(m: CycleLog, scope: string): string[] {
  if (scope === "all") return timedScopes(m).flatMap((sc) => timesOf(m, sc));
  if (scope === "events") return [...(m.answers ?? []).map((a) => timePart(a.date)), ...(m.procedures ?? []).map((p) => timePart(p.date))].filter((t): t is string => t != null);
  return seriesIn(m, scope).flatMap((sr) => sr.get().map((e) => timePart(e.date))).filter((t): t is string => t != null);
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
/** Whether stripping a label would drop clinical meaning (text-only concept, opaque code, or rich free-text label). */
export const isProtectedLabel = (k: ConceptKey, label: string): boolean => {
  if (isTextOnlyKey(k)) return true;
  const { code } = parseConcept(k);
  if (!isReadableCode(code)) return true;
  if (redundantLabel(k, label)) return false;
  const words = label.trim().split(/\s+/).filter(Boolean);
  return label.trim().length > 24 || words.length >= 4;
};
/** Labels that equal their own code, ignoring case, hyphens and underscores: representation only (class 0). */
export const redundantLabel = (k: ConceptKey, label: string) => {
  if (isTextOnlyKey(k) || isBuiltinDisplayKey(k)) return false;
  const { code } = parseConcept(k);
  const norm = (x: string) => x.toLowerCase().replace(/[-_\s]+/g, " ").trim();
  return isReadableCode(code) && norm(code) === norm(label);
};
