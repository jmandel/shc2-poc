/**
 * sample.ts — seeded, deterministic synthetic tracking years (no real person's data).
 *
 *   generate({ persona, seed?, start?, days? }) → CycleLog (normalized)
 *   SAMPLES: the reference personas, each a full year.
 *
 * The physiology engine (cycles, ovulation, BBT, LH, mucus, phase-linked
 * symptoms) and its parameter sources are described in MODEL.md §Samples.
 */
import { importIcs } from "./import-ics.ts";
import { CALENDAR_YEAR_ICS } from "./calendar-sample.ts";
import {
  SYS, addDays, datePart, emptyModel, fromDecimalParts, fromHundredths, normalize,
  type Bleeding, type CodeableConcept, type CustomComponentsSeries, type CycleLog, type Energy, type Interval,
  type MedEntry, type MedicationKind, type Mood, type Mucus, type ObservationEntry, type OvulationTest,
  type SymptomKind, type TempEntry, type TestResult,
} from "./model-lib.ts";

/* ------------------------------------------------------------------ */
/* Deterministic randomness                                            */
/* ------------------------------------------------------------------ */

export function rng(seed: number) {
  let t = seed >>> 0;
  const next = () => {
    t = (t + 0x6d2b79f5) >>> 0;
    let x = Math.imul(t ^ (t >>> 15), 1 | t);
    x ^= x + Math.imul(x ^ (x >>> 7), 61 | x);
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
  const normal = (mean = 0, sd = 1) => {
    const u = Math.max(next(), 1e-12), v = next();
    return mean + sd * Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  };
  return {
    next,
    normal,
    chance: (p: number) => next() < p,
    int: (lo: number, hi: number) => lo + Math.floor(next() * (hi - lo + 1)),
    pick: <T>(a: readonly T[]): T => a[Math.floor(next() * a.length)],
    clamp: (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v)),
  };
}
type Rng = ReturnType<typeof rng>;

/* ------------------------------------------------------------------ */
/* Cycle timeline                                                      */
/* ------------------------------------------------------------------ */

/** One cycle: first day of bleeding (window offset, may be negative), its length, and its ovulation offset within it. */
export interface Cycle {
  start: number;
  length: number;
  /** Day of ovulation relative to cycle start (0-based), or null for an anovulatory cycle. */
  ovulation: number | null;
  /** Flow per bleeding day, as Bleeding levels. */
  flow: Bleeding[];
  /** Peak menstrual pain 0..10 for this cycle. */
  painPeak: number;
}

export interface DayInfo {
  cycle: Cycle | null;
  /** 0-based day within the cycle. */
  cd: number;
  /** Days until the next cycle's first bleeding day (1 = tomorrow). */
  toNext: number;
  /** Days relative to ovulation (0 = ovulation day), or null if anovulatory / unknown. */
  rel: number | null;
  menses: boolean;
}

function timeline(cycles: Cycle[], days: number): DayInfo[] {
  const out: DayInfo[] = [];
  for (let d = 0; d < days; d++) {
    const c = [...cycles].reverse().find((c) => c.start <= d) ?? null;
    if (!c) { out.push({ cycle: null, cd: -1, toNext: 99, rel: null, menses: false }); continue; }
    const cd = d - c.start;
    out.push({ cycle: c, cd, toNext: c.length - cd, rel: c.ovulation == null ? null : cd - c.ovulation, menses: cd < c.flow.length });
  }
  return out;
}

const FLOWS: Record<string, Bleeding[]> = {
  typical: ["moderate", "heavy", "moderate", "light", "light"],
  typicalLong: ["moderate", "heavy", "heavy", "moderate", "light", "spotting"],
  light: ["light", "moderate", "light", "spotting"],
  heavy: ["heavy", "heavy", "heavy", "moderate", "moderate", "light", "spotting"],
  veryHeavy: ["heavy", "heavy", "heavy", "heavy", "moderate", "moderate", "light", "spotting"],
  withdrawal: ["light", "moderate", "light", "spotting"],
};

/** Jitter a flow template: occasionally shorten/lengthen, shift one level. */
function jitterFlow(r: Rng, base: Bleeding[]): Bleeding[] {
  const order: Bleeding[] = ["spotting", "light", "moderate", "heavy"];
  let f = base.map((b) => {
    const i = order.indexOf(b);
    if (i < 0) return b;
    const j = r.clamp(i + (r.chance(0.2) ? (r.chance(0.5) ? 1 : -1) : 0), 0, 3);
    return order[j];
  });
  if (r.chance(0.25) && f.length > 3) f = f.slice(0, -1);
  else if (r.chance(0.2)) f = [...f, "spotting"];
  return f;
}

/* ------------------------------------------------------------------ */
/* Shared physiology helpers                                           */
/* ------------------------------------------------------------------ */

/** Basal body temperature in °C (unrounded) for a day. */
function bbtCelsius(r: Rng, info: DayInfo, p: { base: number; rise: number; noise: number; pregnantFrom?: number; d: number }): number {
  let shift = 0;
  if (p.pregnantFrom != null && p.d >= p.pregnantFrom) shift = p.rise + 0.05;
  else if (info.rel != null && info.cycle) {
    const rel = info.rel;
    if (rel === 0) shift = -0.05; // occasional nadir on ovulation day
    else if (rel === 1) shift = 0.45 * p.rise;
    else if (rel === 2) shift = 0.8 * p.rise;
    else if (rel >= 3) shift = p.rise;
    if (rel >= 3 && info.toNext <= 1) shift = p.rise - 0.2; // pre-menstrual drop
  }
  let v = p.base + shift + r.normal(0, p.noise);
  if (r.chance(0.04)) v += r.pick([0.2, 0.25, 0.3, -0.15]); // disturbed night, late measurement, alcohol
  return v;
}

/** Quantize °C to the device: unit, step in hundredths. Returns integer hundredths in the device unit. */
function quantizeH(celsius: number, unit: "Cel" | "[degF]", step: number): number {
  const v = unit === "Cel" ? celsius : celsius * 9 / 5 + 32;
  return Math.round((v * 100) / step) * step;
}
/** Quantize °C to natural degrees in the device unit. */
const quantize = (celsius: number, unit: "Cel" | "[degF]", step: number): number => fromHundredths(quantizeH(celsius, unit, step));

/** Cervical mucus around ovulation (fertility-awareness charting pattern). */
function mucusFor(r: Rng, info: DayInfo): Mucus | null {
  if (info.menses) return null;
  const rel = info.rel;
  if (rel == null) return r.pick(["dry", "dry", "sticky", "sticky", "creamy"] as Mucus[]); // anovulatory: patchy, non-peak
  if (rel <= -7) return r.chance(0.75) ? "dry" : "sticky";
  if (rel <= -5) return r.pick(["sticky", "sticky", "creamy"] as Mucus[]);
  if (rel <= -3) return r.pick(["creamy", "creamy", "watery"] as Mucus[]);
  if (rel === -2) return r.pick(["watery", "egg-white", "egg-white"] as Mucus[]);
  if (rel === -1 || rel === 0) return r.chance(0.85) ? "egg-white" : "watery";
  if (rel === 1) return r.pick(["watery", "creamy", "sticky"] as Mucus[]);
  if (rel <= 3) return r.pick(["sticky", "sticky", "dry"] as Mucus[]);
  return r.chance(0.8) ? "dry" : "sticky";
}

/** Clearblue-Advanced-style result: estrogen rise days before the LH surge, peak on the surge. */
function ovulationTestFor(r: Rng, info: DayInfo, surgeLen: number): OvulationTest {
  const rel = info.rel;
  if (rel == null) return "negative";
  if (rel >= -1 - (surgeLen - 1) && rel <= -1) return "lh-surge";
  if (rel >= -5 && rel < -1 - (surgeLen - 1)) return r.chance(0.8) ? "estrogen-surge" : "negative";
  return r.chance(0.02) ? "indeterminate" : "negative";
}

type SymptomVal = SymptomKind | CodeableConcept;

interface SymptomRule {
  id: SymptomVal;
  /** Probability of logging the symptom given the day context. */
  p: (i: DayInfo) => number;
}
const pms = (lo: number, hi: number, p: number) => (i: DayInfo) => (i.cycle && i.toNext >= lo && i.toNext <= hi ? p : 0);
const menses = (days: number, p: number) => (i: DayInfo) => (i.cycle && i.cd < days && i.menses ? p * (1 - i.cd / (days + 1)) : 0);
const ovul = (p: number) => (i: DayInfo) => (i.rel != null && i.rel >= -1 && i.rel <= 0 ? p : 0);

function symptomsFor(r: Rng, info: DayInfo, rules: SymptomRule[], badDay: number): SymptomVal[] {
  const out: SymptomVal[] = [];
  for (const rule of rules) {
    const p = Math.min(0.97, rule.p(info) * badDay);
    if (p > 0 && r.chance(p)) out.push(rule.id);
  }
  return out;
}

/** Wearable-style sleep minutes; these personas' apps round to 15 minutes (the model allows any minute). */
const SLEEP_STEP_MIN = 15;
function sleepMinutes(r: Rng, meanMin: number, sdMin: number, weekend: boolean, penalty = 0): number {
  const v = r.normal(meanMin + (weekend ? 40 : 0) - penalty, sdMin);
  return Math.round(r.clamp(v, 180, 660) / SLEEP_STEP_MIN) * SLEEP_STEP_MIN;
}

const weekday = (start: string, d: number) => new Date(addDays(start, d) + "T00:00:00Z").getUTCDay();
const isWeekend = (start: string, d: number) => { const w = weekday(start, d); return w === 0 || w === 6; };

/** Build cycles from a per-cycle sampler, starting before the window so day 0 falls mid-cycle. */
function buildCycles(r: Rng, days: number, firstStart: number, sample: (k: number, start: number) => Omit<Cycle, "start">): Cycle[] {
  const cycles: Cycle[] = [];
  let s = firstStart, k = 0;
  while (s < days) {
    const c = { start: s, ...sample(k, s) };
    cycles.push(c);
    s += c.length;
    k++;
  }
  return cycles;
}

/** Typical ovulatory cycle: luteal 12–14 d, follicular varies (most cycle-length variance is follicular). */
function ovulatory(r: Rng, p: { meanLen: number; sdFollicular: number; flow: Bleeding[]; painPeak: number; luteal?: number }) {
  const luteal = Math.round(r.clamp(r.normal(p.luteal ?? 13, 1.2), 10, 16));
  const follicular = Math.round(r.clamp(r.normal(p.meanLen - luteal, p.sdFollicular), 10, 40));
  return { length: follicular + luteal, ovulation: follicular - 1, flow: jitterFlow(r, p.flow), painPeak: p.painPeak };
}

/** Replace any existing entry on `date` (for single-valued per-day slots), or append. */
function setDay<T>(arr: ObservationEntry<T>[], date: string, value: T) {
  const i = arr.findIndex((e) => e.date === date);
  if (i >= 0) arr[i] = { date, value };
  else arr.push({ date, value });
}
const pushSyms = (arr: ObservationEntry<SymptomVal>[], date: string, ...items: SymptomVal[]) => {
  for (const value of items) arr.push({ date, value });
};

/* ------------------------------------------------------------------ */
/* Personas                                                            */
/* ------------------------------------------------------------------ */

export const PERSONAS = [
  "power-tracker", "copper-iud", "pcos", "minimal", "perimenopause", "combined-pill", "near-empty", "own-vocabulary", "wellness-diary",
  "calendar-only", "smart-cup-hmb", "wearable", "post-ablation", "vitals-follow-up", "timestamped", "bp-twice-daily",
  "med-doses", "bbt-exclusions-and-fever", "text-tags", "offline-displays",
] as const;
export type Persona = (typeof PERSONAS)[number];

export interface GenerateOptions { persona: Persona; seed?: number; start?: string; days?: number }

export const DEFAULTS: Record<Persona, { start: string; days: number; seed: number; title: string }> = {
  "power-tracker": { start: "2025-12-01", days: 365, seed: 101, title: "(a) power tracker, fertility awareness then trying to conceive" },
  "copper-iud": { start: "2025-12-08", days: 365, seed: 20260621, title: "(b) copper IUD with temperature and mucus charting, a year" },
  pcos: { start: "2025-10-15", days: 400, seed: 303, title: "(c) irregular cycles suggestive of PCOS" },
  minimal: { start: "2026-01-01", days: 365, seed: 404, title: "(d) minimal Layer-0-only tracker with gaps" },
  perimenopause: { start: "2025-11-20", days: 365, seed: 505, title: "(e) perimenopausal transition" },
  "combined-pill": { start: "2026-01-05", days: 364, seed: 606, title: "(f) combined oral contraceptive, 21/7, pill log" },
  "near-empty": { start: "2026-01-01", days: 365, seed: 707, title: "(g) near-empty: breastfeeding, one bleed logged" },
  "own-vocabulary": { start: "2026-02-01", days: 365, seed: 808, title: "(h) app with its own scales and codes throughout" },
  "wellness-diary": { start: "2026-01-10", days: 365, seed: 909, title: "(i) migraine and wellness diary, few bleeding facts" },
  "calendar-only": { start: "2026-01-01", days: 365, seed: 1010, title: "(j) bleeding days from a calendar export, with completeness statements" },
  "smart-cup-hmb": { start: "2026-01-15", days: 365, seed: 1111, title: "(k) heavy menstrual bleeding measured with a smart cup, fibroids, myomectomy" },
  "wearable": { start: "2026-03-01", days: 365, seed: 1212, title: "(l) wearable-centric: nightly skin temperature deviation and sleep" },
  "post-ablation": { start: "2026-02-01", days: 365, seed: 1313, title: "(m) after endometrial ablation: no bleeding, ovarian cycles continue" },
  "vitals-follow-up": { start: "2026-01-20", days: 365, seed: 1414, title: "(n) hypertension follow-up while tracking cycles: heart rate, weight, blood pressure" },
  timestamped: { start: "2026-01-12", days: 365, seed: 1515, title: "(o) an app that timestamps every entry: habitual times, DST, a trip abroad, symptoms at their own times" },
  "bp-twice-daily": { start: "2026-02-02", days: 365, seed: 1616, title: "(p) home blood pressure morning and evening, with heart rate and a daily antihypertensive" },
  "med-doses": { start: "2026-01-01", days: 365, seed: 1717, title: "(q) endometriosis & heavy bleeding with exact medication doses and wearable skin temperature exclusions" },
  "bbt-exclusions-and-fever": { start: "2026-01-15", days: 365, seed: 1818, title: "(r) fertility awareness BBT with disturbed/excluded readings and separate febrile body temperature (LOINC 8310-5)" },
  "text-tags": { start: "2026-02-01", days: 365, seed: 1919, title: "(s) text-only tags and custom scales without synthetic code-system URIs" },
  "offline-displays": { start: "2026-01-20", days: 365, seed: 2020, title: "(t) clinic record with offline displays and plain-text labels on standard escape codes" },
};

const cc = (system: string, code: string, display?: string, text?: string): CodeableConcept => ({
  coding: [display != null ? { system, code, display } : { system, code }],
  ...(text != null ? { text } : {}),
});
const sctCC = (code: string, display?: string, text?: string): CodeableConcept => cc(SYS.sct, code, display, text);
const txtCC = (text: string): CodeableConcept => ({ text });

const SCT = {
  cramp: "menstrual-cramp" as SymptomKind, backache: "backache" as SymptomKind, headache: "headache" as SymptomKind, migraine: "migraine" as SymptomKind,
  stomachAche: "stomach-ache" as SymptomKind, nausea: "nausea" as SymptomKind, breastTender: "breast-tenderness" as SymptomKind,
  ovulationPain: "ovulation-pain" as SymptomKind, fatigue: "fatigue" as SymptomKind, bloating: "bloating" as SymptomKind,
  depressed: "depressed-mood" as SymptomKind, irritable: "irritable" as SymptomKind, stress: "stress" as SymptomKind, dyspareunia: "dyspareunia" as SymptomKind,
  acne: "acne" as SymptomKind, pelvicPain: "pelvic-pain" as SymptomKind, lowBack: "low-back-pain" as SymptomKind, breastPain: "breast-pain" as SymptomKind,
  moodSwings: "mood-swings" as SymptomKind, anxiety: "anxiety" as SymptomKind, diarrhea: "diarrhea" as SymptomKind, constipation: "constipation" as SymptomKind,
  dizziness: "dizziness" as SymptomKind, craving: "food-craving" as SymptomKind, clots: "vaginal-clots" as SymptomKind, hotFlash: "hot-flash" as SymptomKind,
  nightSweats: "night-sweats" as SymptomKind, insomnia: "insomnia" as SymptomKind, vaginalDryness: "vaginal-dryness" as SymptomKind,
  palpitations: "palpitations" as SymptomKind, incontinence: "urinary-incontinence" as SymptomKind, memory: "memory-lapses" as SymptomKind,
  hairLoss: "hair-loss" as SymptomKind, libidoUp: "increased-libido" as SymptomKind, libidoDown: "reduced-libido" as SymptomKind,
  // escapes (SNOMED CT outside the built-in table; verified in codes-verified.json)
  vaginalItch: sctCC("34363003", "Pruritus of vagina"), hirsutism: sctCC("399939002", "Hirsutism"), jointPain: sctCC("57676002", "Pain of joint"),
};
const MED: Record<string, MedicationKind | CodeableConcept> = {
  ibuprofen: "ibuprofen", naproxen: "naproxen", acetaminophen: "acetaminophen",
  tranexamic: "tranexamic-acid", iron: "iron", folic: "folic-acid", metformin: sctCC("109081006", "Metformin-containing product"),
};

/** Daily mood/energy from phase and a latent "bad day" factor. */
function moodFor(r: Rng, info: DayInfo, badDay: number, baseline = 5): Mood {
  let v = baseline + r.normal(0, 0.8) - (badDay - 1) * 2.2;
  if (info.cycle && info.toNext <= 4) v -= 0.8;
  if (info.menses && info.cd <= 1) v -= 0.6;
  const MOODS: Mood[] = ["very-unpleasant", "unpleasant", "slightly-unpleasant", "neutral", "slightly-pleasant", "pleasant", "very-pleasant"];
  return MOODS[Math.round(Math.min(7, Math.max(1, v))) - 1];
}
function energyFor(r: Rng, info: DayInfo, badDay: number, sleepMin: number | null): Energy {
  let v = 2.6 + r.normal(0, 0.55) - (badDay - 1) * 1.6;
  if (info.menses && info.cd <= 1) v -= 0.7;
  if (info.rel != null && info.rel >= -3 && info.rel <= 0) v += 0.3;
  if (sleepMin != null) v += (sleepMin - 435) / 120;
  const E: Energy[] = ["exhausted", "low", "high", "energized"];
  return E[Math.round(Math.min(4, Math.max(1, v))) - 1];
}

function powerTracker(r: Rng, start: string, days: number): CycleLog {
  const m = emptyModel();
  const dt = (d: number) => addDays(start, d);
  const TTC_FROM = 215; // switches from avoiding (FAM) to trying to conceive
  const cycles = buildCycles(r, days, -r.int(8, 14), () => ovulatory(r, { meanLen: 29, sdFollicular: 2.2, flow: FLOWS.typical, painPeak: 5 }));
  const conceptionCycle = cycles.find((c) => c.start > 300 && c.start + c.length < days - 10);
  let pregnantFrom: number | undefined;
  if (conceptionCycle) {
    conceptionCycle.length = days - conceptionCycle.start + 60;
    pregnantFrom = conceptionCycle.start + conceptionCycle.ovulation! + 1;
  }
  const tl = timeline(cycles, days);
  const posTestDay = conceptionCycle ? conceptionCycle.start + conceptionCycle.ovulation! + 14 : null;

  const rules: SymptomRule[] = [
    { id: SCT.cramp, p: menses(3, 0.9) },
    { id: SCT.lowBack, p: menses(2, 0.45) },
    { id: SCT.fatigue, p: (i) => menses(2, 0.6)(i) + pms(1, 3, 0.35)(i) },
    { id: SCT.headache, p: (i) => pms(1, 2, 0.3)(i) + menses(1, 0.25)(i) + 0.03 },
    { id: SCT.bloating, p: (i) => pms(1, 6, 0.55)(i) + menses(2, 0.4)(i) },
    { id: SCT.breastTender, p: pms(1, 8, 0.6) },
    { id: SCT.acne, p: pms(1, 5, 0.35) },
    { id: SCT.craving, p: pms(1, 5, 0.4) },
    { id: SCT.irritable, p: pms(1, 4, 0.4) },
    { id: SCT.moodSwings, p: pms(1, 3, 0.2) },
    { id: SCT.ovulationPain, p: ovul(0.55) },
    { id: SCT.libidoUp, p: (i) => (i.rel != null && i.rel >= -4 && i.rel <= 0 ? 0.35 : 0) },
    { id: SCT.diarrhea, p: menses(2, 0.2) },
    { id: SCT.stress, p: () => 0.04 },
  ];

  const bleeding: ObservationEntry<Bleeding>[] = [];
  const pain: ObservationEntry<number>[] = [];
  const symptoms: ObservationEntry<SymptomVal>[] = [];
  const bbtEntries: TempEntry[] = [];
  const mucus: ObservationEntry<Mucus>[] = [];
  const ovulationTest: ObservationEntry<OvulationTest>[] = [];
  const progesteroneTest: ObservationEntry<TestResult>[] = [];
  const pregnancyTest: ObservationEntry<TestResult>[] = [];
  const sex: ObservationEntry<"none" | "protected" | "unprotected" | "unspecified">[] = [];
  const sleep: ObservationEntry<number>[] = [];
  const mood: ObservationEntry<Mood>[] = [];
  const energy: ObservationEntry<Energy>[] = [];
  const medications: MedEntry[] = [];

  const mucusPause = [150, 171];
  for (let d = 0; d < days; d++) {
    const info = tl[d];
    if (r.chance(0.04)) continue;
    const date = dt(d);
    const badDay = 1 + Math.max(0, r.normal(0, 0.18));
    const pregnant = pregnantFrom != null && d >= pregnantFrom;
    if (info.menses && !pregnant) bleeding.push({ date, value: info.cycle!.flow[info.cd] });
    else bleeding.push({ date, value: r.chance(0.85) ? "flow-none" : "no-bleeding" });
    let painVal: number | null = null;
    if (info.menses && !pregnant) painVal = Math.round(r.clamp(info.cycle!.painPeak * Math.max(0, 1 - info.cd / 3.2) + r.normal(0, 0.8), 0, 10));
    else if (info.rel === 0 || info.rel === -1) painVal = r.chance(0.5) ? r.int(1, 3) : null;
    else if (r.chance(0.12)) painVal = 0;
    if (painVal != null) pain.push({ date, value: painVal });
    const syms = pregnant ? (r.chance(0.4) ? [SCT.nausea, ...(r.chance(0.5) ? [SCT.fatigue] : []), ...(r.chance(0.5) ? [SCT.breastTender] : [])] : [])
      : symptomsFor(r, info, rules, badDay);
    if (d >= 60 && d <= 64) syms.push(SCT.vaginalItch);
    pushSyms(symptoms, date, ...syms);
    if (r.chance(0.86)) {
      bbtEntries.push({ date, value: quantize(bbtCelsius(r, info, { base: 36.42, rise: 0.38, noise: 0.07, pregnantFrom, d }), "Cel", 1) });
    }
    if (!(d >= mucusPause[0] && d <= mucusPause[1]) && !pregnant && r.chance(0.9)) {
      const mu = mucusFor(r, info);
      if (mu != null) mucus.push({ date, value: mu });
    }
    if (!pregnant && info.rel != null && info.cd >= 7 && info.rel <= 0 && r.chance(0.92)) ovulationTest.push({ date, value: ovulationTestFor(r, info, info.cycle!.start % 3 === 0 ? 2 : 1) });
    if (d >= TTC_FROM && info.rel != null && info.rel >= 7 && info.rel <= 10 && r.chance(0.8))
      progesteroneTest.push({ date, value: r.chance(0.94) ? "positive" : "indeterminate" });
    if (d >= TTC_FROM && info.rel != null && (info.rel === 13 || info.rel === 14) && r.chance(0.6))
      setDay(pregnancyTest, date, pregnant ? "positive" : "negative");
    if (posTestDay != null && (d === posTestDay || d === posTestDay + 2)) setDay(pregnancyTest, date, "positive");
    const fertile = info.rel != null && info.rel >= -6 && info.rel <= 1;
    const sexP = d >= TTC_FROM ? (fertile ? 0.5 : 0.15) : (fertile ? 0.12 : 0.22);
    if (r.chance(sexP) && !info.menses) sex.push({ date, value: d >= TTC_FROM ? "unprotected" : fertile ? "protected" : r.chance(0.8) ? "unprotected" : "unspecified" });
    else if (fertile && d < TTC_FROM && r.chance(0.15)) sex.push({ date, value: "none" });
    const sl = r.chance(0.92) ? sleepMinutes(r, 445, 45, isWeekend(start, d), info.toNext <= 3 ? 20 : 0) : null;
    if (sl != null) sleep.push({ date, value: sl });
    if (r.chance(0.8)) mood.push({ date, value: moodFor(r, info, badDay) });
    if (r.chance(0.75)) energy.push({ date, value: energyFor(r, info, badDay, sl) });
    if ((painVal ?? 0) >= 4 && r.chance(0.8)) medications.push({ date, code: MED.ibuprofen, status: "taken" });
    if (d >= TTC_FROM - 30) medications.push({ date, code: MED.folic, status: r.chance(0.93) ? "taken" : "not-taken" });
  }
  const intervals: Interval[] = [
    { kind: "fertility-awareness", start: dt(0), end: dt(TTC_FROM - 1) },
    { kind: "none", start: dt(TTC_FROM), end: dt(posTestDay != null && posTestDay < days ? posTestDay - 1 : days - 1) },
  ];
  if (posTestDay != null && posTestDay < days) intervals.push({ kind: "pregnant", start: dt(posTestDay), end: dt(days - 1) });
  m.bleeding = bleeding; m.pain = pain; m.symptoms = symptoms;
  if (bbtEntries.length) m.bbt = { unit: "Cel", entries: bbtEntries };
  m.mucus = mucus; m.ovulationTest = ovulationTest; m.progesteroneTest = progesteroneTest; m.pregnancyTest = pregnancyTest;
  m.sex = sex; m.sleep = sleep; m.mood = mood; m.energy = energy; m.medications = medications;
  m.intervals = intervals;
  m.patient = { family: "Mercer", given: ["Elena"], birthDate: "1993-04-17" };
  m.source = { name: "FertilityApp (synthetic)", version: "3.2" };
  m.exportedAt = `${dt(days)}T08:15-05:00`;
  return m;
}

function copperIud(r: Rng, start: string, days: number): CycleLog {
  const m = emptyModel();
  const dt = (d: number) => addDays(start, d);
  const IUD = 100;
  const cycles = buildCycles(r, days, 0, (k, s) => {
    if (s < IUD) return ovulatory(r, { meanLen: 28.5, sdFollicular: 1.2, flow: FLOWS.typical, painPeak: r.int(3, 4) });
    const monthsAfter = (s - IUD) / 30;
    const flow = monthsAfter < 3 ? FLOWS.veryHeavy : monthsAfter < 6 ? FLOWS.heavy : FLOWS.typicalLong;
    const painPeak = Math.round(monthsAfter < 3 ? 8 : monthsAfter < 6 ? 7 : 5);
    return ovulatory(r, { meanLen: 29, sdFollicular: 1.8, flow, painPeak });
  });
  const tl = timeline(cycles, days);
  const rules: SymptomRule[] = [
    { id: SCT.irritable, p: (i) => pms(1, 7, 0.55)(i) + menses(2, 0.6)(i) },
    { id: SCT.depressed, p: (i) => pms(1, 7, 0.45)(i) + menses(3, 0.6)(i) },
    { id: SCT.headache, p: pms(1, 4, 0.35) },
    { id: SCT.bloating, p: (i) => pms(1, 7, 0.55)(i) + (i.cd === 0 ? 0.8 : 0) },
    { id: SCT.fatigue, p: pms(1, 6, 0.4) },
  ];
  const bleeding: ObservationEntry<Bleeding>[] = [];
  const pain: ObservationEntry<number>[] = [];
  const symptoms: ObservationEntry<SymptomVal>[] = [];
  const medications: MedEntry[] = [];
  const sex: ObservationEntry<"unspecified">[] = [];
  const bbtEntries: TempEntry[] = [];
  const mucus: ObservationEntry<Mucus>[] = [];
  const ovulationTest: ObservationEntry<OvulationTest>[] = [];
  for (let d = 0; d < days; d++) {
    const info = tl[d];
    const date = dt(d);
    const post = d >= IUD;
    const badDay = 1 + Math.max(0, r.normal(0, 0.12));
    if (info.menses) {
      bleeding.push({ date, value: info.cycle!.flow[info.cd] });
      const pk = info.cycle!.painPeak;
      const pv = Math.max(0, Math.round(pk - info.cd * (pk / 3.2)));
      if (pv > 0) pain.push({ date, value: pv });
      if (post && info.cd <= 1 && info.cycle!.flow[info.cd] === "heavy" && r.chance(0.6)) pushSyms(symptoms, date, SCT.clots);
      if (pv >= 6 && r.chance(0.85)) medications.push({ date, code: MED.ibuprofen, status: "taken" });
    } else {
      if (post && r.chance(0.03)) bleeding.push({ date, value: "spotting" });
      else if (r.chance(0.62)) bleeding.push({ date, value: "no-bleeding" });
    }
    pushSyms(symptoms, date, ...symptomsFor(r, info, rules, badDay));
    if (post && !info.menses && r.chance(0.05)) {
      sex.push({ date, value: "unspecified" });
      if (r.chance(0.5)) { pushSyms(symptoms, date, SCT.dyspareunia); setDay(pain, date, r.int(3, 5)); }
    }
    if (d < 85 && r.chance(0.55)) {
      bbtEntries.push({ date: `${date}T06:45-05:00`, value: quantize(bbtCelsius(r, info, { base: 36.4, rise: 0.32, noise: 0.06, d }), "Cel", 5) });
      if (info.rel != null && info.rel >= -4 && info.rel <= 1 && r.chance(0.5)) mucus.push({ date, value: info.rel < -1 ? "egg-white" : "creamy" });
      if (info.rel === -1) ovulationTest.push({ date, value: "lh-surge" });
    }
  }
  m.bleeding = bleeding; m.pain = pain; m.symptoms = symptoms; m.medications = medications; m.sex = sex;
  if (bbtEntries.length) m.bbt = { unit: "Cel", entries: bbtEntries };
  m.mucus = mucus; m.ovulationTest = ovulationTest;
  m.procedures = [{ date: dt(IUD), code: "iud-insertion" }];
  m.patient = { family: "Rivera", given: ["Sam"], birthDate: "1994-02-09" };
  m.intervals = [{ kind: "condom", start: dt(0), end: dt(IUD - 1) }, { kind: "copper-iud", start: dt(IUD), end: dt(days - 1) }];
  return m;
}

function pcos(r: Rng, start: string, days: number): CycleLog {
  const m = emptyModel();
  const dt = (d: number) => addDays(start, d);
  const cycles = buildCycles(r, days, -r.int(20, 30), (k) => {
    const ovulates = k === 3;
    const length = ovulates ? 34 : r.int(38, 95);
    const flow = r.chance(0.3) ? FLOWS.veryHeavy : r.chance(0.5) ? FLOWS.light : FLOWS.typicalLong;
    return { length, ovulation: ovulates ? 20 : null, flow: jitterFlow(r, flow), painPeak: r.int(3, 6) };
  });
  const tl = timeline(cycles, days);
  const rules: SymptomRule[] = [
    { id: SCT.cramp, p: menses(3, 0.7) },
    { id: SCT.acne, p: () => 0.08 },
    { id: SCT.fatigue, p: () => 0.07 },
    { id: SCT.depressed, p: () => 0.05 },
    { id: SCT.bloating, p: menses(2, 0.4) },
  ];
  const bbtFrom = 40, bbtTo = 110;
  const bleeding: ObservationEntry<Bleeding>[] = [];
  const pain: ObservationEntry<number>[] = [];
  const symptoms: ObservationEntry<SymptomVal>[] = [];
  const bbtEntries: TempEntry[] = [];
  const ovulationTest: ObservationEntry<OvulationTest>[] = [];
  const pregnancyTest: ObservationEntry<TestResult>[] = [];
  const medications: MedEntry[] = [];
  const sex: ObservationEntry<"protected" | "unprotected">[] = [];
  for (let d = 0; d < days; d++) {
    const info = tl[d];
    const date = dt(d);
    let painVal: number | null = null;
    if (info.menses) {
      bleeding.push({ date, value: info.cycle!.flow[info.cd] });
      if (r.chance(0.7)) { painVal = Math.round(r.clamp(info.cycle!.painPeak * (1 - info.cd / 4) + r.normal(0, 1), 0, 10)); pain.push({ date, value: painVal }); }
    } else if (r.chance(0.12)) bleeding.push({ date, value: "no-bleeding" });
    if (r.chance(0.3)) pushSyms(symptoms, date, ...symptomsFor(r, info, rules, 1));
    if (r.chance(0.01)) pushSyms(symptoms, date, SCT.hirsutism);
    if (d >= bbtFrom && d <= bbtTo && r.chance(0.7)) {
      bbtEntries.push({ date, value: quantize(bbtCelsius(r, info, { base: 36.45, rise: 0.35, noise: 0.09, d }), "[degF]", 1) });
    }
    if (d >= 60 && d <= 150 && !info.menses && r.chance(0.45))
      ovulationTest.push({ date, value: info.rel != null ? ovulationTestFor(r, info, 1) : r.chance(0.3) ? "lh-surge" : r.chance(0.2) ? "indeterminate" : "negative" });
    if (info.cycle && !info.menses && (info.cd === 40 || info.cd === 60) && r.chance(0.8)) setDay(pregnancyTest, date, "negative");
    if (info.cycle && info.cd >= 45 && r.chance(0.02)) setDay(pregnancyTest, date, "negative");
    if (d >= 200 && r.chance(0.92)) medications.push({ date, code: MED.metformin, status: "taken" });
    if ((painVal ?? 0) >= 5) medications.push({ date, code: MED.naproxen, status: "taken" });
    if (r.chance(0.08) && !info.menses) setDay(sex, date, r.chance(0.7) ? "unprotected" : "protected");
  }
  setDay(sex, dt(175), "protected");
  m.bleeding = bleeding; m.pain = pain; m.symptoms = symptoms;
  if (bbtEntries.length) m.bbt = { unit: "[degF]", entries: bbtEntries };
  m.ovulationTest = ovulationTest; m.pregnancyTest = pregnancyTest; m.medications = medications; m.sex = sex;
  m.procedures = [{ date: dt(176), code: "emergency-contraception" }];
  m.conditions = [{ code: "pcos", status: "active", onset: "2019" }];
  m.answers = [{ date: dt(30), question: "periods-per-year", value: 5 }, { date: dt(30), question: "usual-cycle-length", value: "36-90" }];
  m.patient = { family: "Patel", given: ["Priya"], birthDate: "1999-08-22" };
  return m;
}

function minimal(r: Rng, start: string, days: number): CycleLog {
  const m = emptyModel();
  const dt = (d: number) => addDays(start, d);
  const cycles = buildCycles(r, days, -r.int(5, 20), () => ovulatory(r, { meanLen: 30, sdFollicular: 2.5, flow: FLOWS.typical, painPeak: 0 }));
  const tl = timeline(cycles, days);
  const gaps: [number, number][] = [[120, 165], [280, 296]];
  const bleeding: ObservationEntry<Bleeding>[] = [];
  for (let d = 0; d < days; d++) {
    if (gaps.some(([a, b]) => d >= a && d <= b)) continue;
    const info = tl[d];
    const date = dt(d);
    if (info.menses) { if (r.chance(0.9)) bleeding.push({ date, value: "bleeding" }); }
    else if (info.cd === info.cycle!.flow.length && r.chance(0.6)) bleeding.push({ date, value: "no-bleeding" });
    else if (r.chance(0.03)) bleeding.push({ date, value: "no-bleeding" });
  }
  m.bleeding = bleeding;
  return m;
}

function perimenopause(r: Rng, start: string, days: number): CycleLog {
  const m = emptyModel();
  const dt = (d: number) => addDays(start, d);
  const plan = [23, 26, 41, 22, 55, 24, 68, 31, 46, 90];
  const cycles = buildCycles(r, days, -r.int(5, 15), (k) => {
    const length = plan[k % plan.length] + r.int(-2, 2);
    const flow = length <= 26 ? FLOWS.heavy : length > 50 ? FLOWS.veryHeavy : FLOWS.typicalLong;
    return { length, ovulation: length >= 24 && length <= 46 && r.chance(0.6) ? length - 14 : null, flow: jitterFlow(r, flow), painPeak: r.int(2, 5) };
  });
  const tl = timeline(cycles, days);
  const bleeding: ObservationEntry<Bleeding>[] = [];
  const pain: ObservationEntry<number>[] = [];
  const symptoms: ObservationEntry<SymptomVal>[] = [];
  const sleep: ObservationEntry<number>[] = [];
  const mood: ObservationEntry<Mood>[] = [];
  const medications: MedEntry[] = [];
  for (let d = 0; d < days; d++) {
    const info = tl[d];
    const date = dt(d);
    const progress = d / days;
    if (info.menses) {
      bleeding.push({ date, value: info.cycle!.flow[info.cd] });
      if (info.cycle!.flow[info.cd] === "heavy" && r.chance(0.45)) pushSyms(symptoms, date, SCT.clots);
      if (r.chance(0.6)) pain.push({ date, value: Math.round(r.clamp(info.cycle!.painPeak * (1 - info.cd / 4) + r.normal(0, 1), 0, 10)) });
      if (info.cd <= 2 && info.cycle!.flow[info.cd] === "heavy" && r.chance(0.5)) medications.push({ date, code: MED.tranexamic, status: "taken" });
    } else if (r.chance(0.2)) bleeding.push({ date, value: "no-bleeding" });
    else if (r.chance(0.01)) bleeding.push({ date, value: "spotting" });
    const hot = r.chance(0.18 + 0.45 * progress);
    const sweats = r.chance(0.1 + 0.35 * progress);
    if (hot) pushSyms(symptoms, date, SCT.hotFlash);
    if (sweats) pushSyms(symptoms, date, SCT.nightSweats);
    if (r.chance(sweats ? 0.5 : 0.12)) pushSyms(symptoms, date, SCT.insomnia);
    if (r.chance(0.06 + (info.toNext <= 5 ? 0.25 : 0))) pushSyms(symptoms, date, SCT.moodSwings);
    if (r.chance(0.05)) pushSyms(symptoms, date, SCT.memory);
    if (r.chance(0.03)) pushSyms(symptoms, date, SCT.palpitations);
    if (r.chance(0.02 + 0.06 * progress)) pushSyms(symptoms, date, SCT.vaginalDryness);
    if (r.chance(0.04)) pushSyms(symptoms, date, SCT.jointPain);
    if (r.chance(0.06)) pushSyms(symptoms, date, SCT.anxiety);
    if (info.menses && info.cd <= 2 && r.chance(0.6)) pushSyms(symptoms, date, SCT.cramp);
    if (r.chance(0.94)) sleep.push({ date, value: sleepMinutes(r, 400, 50, isWeekend(start, d), sweats ? 55 : 0) });
    if (r.chance(0.5)) mood.push({ date, value: moodFor(r, info, sweats ? 1.3 : 1, 4.5) });
    if (r.chance(0.05)) medications.push({ date, code: MED.acetaminophen, status: "taken" });
    if (d >= 150 && r.chance(0.85)) medications.push({ date, code: MED.iron, status: "taken" });
  }
  m.bleeding = bleeding; m.pain = pain; m.symptoms = symptoms; m.sleep = sleep; m.mood = mood; m.medications = medications;
  m.conditions = [{ code: "perimenopause", status: "active", onset: "2025" }];
  m.patient = { family: "Kowalski", given: ["Hannah"], birthDate: "1976-03" };
  return m;
}

function combinedPill(r: Rng, start: string, days: number): CycleLog {
  const m = emptyModel();
  const dt = (d: number) => addDays(start, d);
  const packStart = -r.int(0, 6);
  const bleed = new Map<number, Bleeding>();
  for (let p = packStart; p < days; p += 28) {
    const startOff = r.pick([2, 3, 3, 3, 4]);
    const flow = jitterFlow(r, FLOWS.withdrawal);
    flow.forEach((f, i) => bleed.set(p + 21 + startOff + i, f));
  }
  const missed = new Set<number>();
  for (let k = 0; k < 4; k++) missed.add(r.int(20, days - 30));
  let bt = -1;
  const pill: ObservationEntry<"taken" | "missed">[] = [];
  const bleeding: ObservationEntry<Bleeding>[] = [];
  const pain: ObservationEntry<number>[] = [];
  const symptoms: ObservationEntry<SymptomVal>[] = [];
  const sex: ObservationEntry<"protected" | "unprotected">[] = [];
  const mood: ObservationEntry<Mood>[] = [];
  for (let d = 0; d < days; d++) {
    const date = dt(d);
    const pd = (((d - packStart) % 28) + 28) % 28;
    const active = pd < 21;
    if (active) {
      if (missed.has(d)) { pill.push({ date, value: "missed" }); bt = d + r.int(2, 4); }
      else if (r.chance(0.97)) pill.push({ date, value: "taken" });
    }
    const wf = bleed.get(d);
    if (wf != null && r.chance(0.93)) {
      bleeding.push({ date, value: wf });
      const first = !bleed.has(d - 1);
      if (first && r.chance(0.4)) pain.push({ date, value: r.int(1, 3) });
      if (first && r.chance(0.35)) pushSyms(symptoms, date, SCT.cramp);
    } else if (wf == null && bt >= 0 && d >= bt && d < bt + 2) {
      bleeding.push({ date, value: "spotting" });
    } else if (wf == null && r.chance(0.05)) bleeding.push({ date, value: "no-bleeding" });
    if (r.chance(0.04)) pushSyms(symptoms, date, SCT.headache);
    else if (!active && r.chance(0.12)) pushSyms(symptoms, date, SCT.headache);
    if (r.chance(0.03)) pushSyms(symptoms, date, SCT.nausea);
    if (r.chance(0.12)) sex.push({ date, value: r.chance(0.85) ? "unprotected" : "protected" });
    if (r.chance(0.35)) mood.push({ date, value: moodFor(r, { cycle: null, cd: 0, toNext: 99, rel: null, menses: false }, 1) });
  }
  m.pill = pill; m.bleeding = bleeding; m.pain = pain; m.symptoms = symptoms; m.sex = sex; m.mood = mood;
  m.intervals = [{ kind: "combined-pill", start: dt(0), end: dt(days - 1) }];
  m.patient = { family: "Chen", given: ["Maya"], birthDate: "2001-11-05" };
  return m;
}

function nearEmpty(r: Rng, start: string, days: number): CycleLog {
  const m = emptyModel();
  const dt = (d: number) => addDays(start, d);
  const first = 255 + r.int(0, 15);
  m.bleeding = [
    { date: dt(first), value: "light" },
    { date: dt(first + 1), value: "moderate" },
    { date: dt(first + 2), value: "light" },
  ];
  m.intervals = [
    { kind: "breastfeeding", start: dt(0), end: dt(300) },
    { kind: "lactational-amenorrhea", start: dt(0), end: dt(170) },
  ];
  return m;
}

/* ---- personas outside the built-in vocabulary ---------------------- */

const APP = "https://flowly.invalid/fhir/CodeSystem/flowly"; // reserved TLD (RFC 2606); example.org URLs are a validator error
const DIARY = "https://diary.invalid/codes";
const RXN = "http://www.nlm.nih.gov/research/umls/rxnorm";
const SEVERITY = [sctCC("255604002", "Mild"), sctCC("6736007", "Moderate severity"), sctCC("24484000", "Severe")]; // SNOMED CT Mild, Moderate severity, Severe

function ownVocabulary(r: Rng, start: string, days: number): CycleLog {
  const m = emptyModel();
  const dt = (d: number) => addDays(start, d);
  const cycles = buildCycles(r, days, -r.int(3, 12), () => ovulatory(r, { meanLen: 30, sdFollicular: 2.4, flow: FLOWS.typical, painPeak: 6 }));
  const tl = timeline(cycles, days);

  const ENERGY_WORDS = ["drained", "low", "ok", "good", "great"];
  const EMO = ["happy", "calm", "energetic", "anxious", "irritated", "sad", "sensitive", "overwhelmed"];
  const energyEntries: ObservationEntry<CodeableConcept>[] = [];
  const emotionEntries: ObservationEntry<CodeableConcept>[] = [];
  const crampSevEntries: ObservationEntry<CodeableConcept>[] = [];
  const headSevEntries: ObservationEntry<CodeableConcept>[] = [];
  const cervixEntries: ObservationEntry<CodeableConcept>[] = [];
  const wristEntries: TempEntry[] = [];
  const bleeding: ObservationEntry<Bleeding>[] = [];
  const symptoms: ObservationEntry<SymptomVal>[] = [];
  const sleep: ObservationEntry<number>[] = [];
  const sex: ObservationEntry<"protected" | CodeableConcept>[] = [];
  const medications: MedEntry[] = [];

  for (let d = 0; d < days; d++) {
    const info = tl[d];
    const date = dt(d);
    const pre = info.cycle != null && info.toNext <= 5;
    if (info.menses) bleeding.push({ date, value: info.cycle!.flow[info.cd] });
    else if (r.chance(0.5)) bleeding.push({ date, value: "flow-none" });
    let crampSevToday: CodeableConcept | null = null;
    if (info.menses && info.cd <= 2 && r.chance(0.85)) {
      pushSyms(symptoms, date, SCT.cramp);
      crampSevToday = SEVERITY[Math.min(2, Math.max(0, 2 - info.cd + (r.chance(0.3) ? -1 : 0)))];
      crampSevEntries.push({ date, value: crampSevToday });
    }
    let headSevToday: CodeableConcept | null = null;
    if ((pre || info.cd === 0) && r.chance(0.3)) {
      pushSyms(symptoms, date, SCT.headache);
      headSevToday = r.pick(SEVERITY.slice(0, 2));
      headSevEntries.push({ date, value: headSevToday });
    }
    if (pre && r.chance(0.35)) pushSyms(symptoms, date, cc(APP, "brain-fog", "Brain fog"));
    if (r.chance(0.04)) pushSyms(symptoms, date, sctCC("68962001", "Muscle pain")); // muscle pain
    if (info.menses && r.chance(0.1)) pushSyms(symptoms, date, sctCC("422400008", "Vomiting")); // vomiting
    if (pre && r.chance(0.5)) pushSyms(symptoms, date, SCT.bloating);
    if (r.chance(0.8)) {
      const lvl = Math.round(Math.min(5, Math.max(1, 3.4 + r.normal(0, 0.8) - (pre ? 0.9 : 0) - (info.menses && info.cd <= 1 ? 1 : 0))));
      energyEntries.push({ date, value: cc(APP, `energy-${lvl}`, `${lvl} of 5 (${ENERGY_WORDS[lvl - 1]})`) });
      const picks = new Set<string>();
      for (let k = r.int(1, 3); k > 0; k--) picks.add(r.pick(pre ? EMO.slice(3) : EMO.slice(0, 5)));
      for (const e of picks) emotionEntries.push({ date, value: cc(APP, `emotion-${e}`, e[0].toUpperCase() + e.slice(1)) });
    }
    if (!info.menses && r.chance(0.4)) {
      const pos = info.rel != null && Math.abs(info.rel) <= 2 ? "high" : r.chance(0.6) ? "low" : "medium";
      cervixEntries.push({ date, value: cc(APP, `cervix-${pos}`, pos[0].toUpperCase() + pos.slice(1)) });
    }
    if (r.chance(0.9)) wristEntries.push({ date, value: fromHundredths(Math.round((info.rel != null && info.rel > 1 ? 0.3 : -0.1) * 100 + r.normal(0, 12))) });
    if (r.chance(0.93)) sleep.push({ date, value: Math.round(r.clamp(r.normal(440, 40), 200, 640)) });
    if (r.chance(0.12) && !info.menses) sex.push({ date, value: r.chance(0.2) ? cc(APP, "sex-solo", "Solo sex / masturbation") : "protected" });
    if (crampSevToday && crampSevToday !== SEVERITY[0]) medications.push({ date, code: cc(RXN, "197805", "ibuprofen 400 MG Oral Tablet"), status: r.chance(0.9) ? "taken" : "not-taken" });
    if (headSevToday && r.chance(0.6)) medications.push({ date, code: cc(RXN, "849574", "naproxen sodium 220 MG Oral Tablet"), status: "taken" });
  }
  m.bleeding = bleeding; m.symptoms = symptoms; m.sleep = sleep; m.sex = sex; m.medications = medications;
  m.custom = [
    { code: cc(APP, "energy", "Energy (5-point)"), valueType: "coded", entries: energyEntries },
    { code: cc(APP, "emotions", "Emotions"), valueType: "coded", entries: emotionEntries },
    { code: sctCC("431416001"), valueType: "coded", entries: crampSevEntries },
    { code: sctCC("25064002"), valueType: "coded", entries: headSevEntries },
    { code: cc(APP, "cervix-position", "Cervix position"), valueType: "coded", entries: cervixEntries },
  ];
  m.skinTemp = { kind: "deviation", unit: "Cel", entries: wristEntries };
  m.patient = { family: "Testperson", given: ["Jordan", "Lee"], birthDate: "1988-11" };
  m.intervals = [{ code: cc(SYS.loinc, "8659-5"), value: cc(SYS.loinc, "LA27913-5", "Diaphragm or cervical cap"), start: dt(0), end: dt(days - 1) }];
  return m;
}

function wellnessDiary(r: Rng, start: string, days: number): CycleLog {
  const m = emptyModel();
  const dt = (d: number) => addDays(start, d);
  const cycles = buildCycles(r, days, -r.int(3, 20), () => ovulatory(r, { meanLen: 29, sdFollicular: 2, flow: FLOWS.typical, painPeak: 0 }));
  const tl = timeline(cycles, days);
  const migraineEntries: ObservationEntry<boolean>[] = [];
  const triggerEntries: ObservationEntry<CodeableConcept>[] = [];
  const caffeineEntries: ObservationEntry<number>[] = [];
  const stepsEntries: ObservationEntry<number>[] = [];
  const rhrEntries: ObservationEntry<number>[] = [];
  const bleeding: ObservationEntry<Bleeding>[] = [];
  const pain: ObservationEntry<number>[] = [];
  const sleep: ObservationEntry<number>[] = [];
  const medications: MedEntry[] = [];
  for (let d = 0; d < days; d++) {
    const info = tl[d];
    const date = dt(d);
    if (info.menses && info.cd <= 2 && r.chance(0.8)) bleeding.push({ date, value: "bleeding" });
    const menstrual = info.cycle != null && (info.cd <= 1 || info.toNext <= 2);
    const attack = r.chance(menstrual ? 0.45 : 0.09);
    if (r.chance(0.9)) migraineEntries.push({ date, value: attack });
    if (attack) {
      pain.push({ date, value: r.int(4, 9) });
      const t = new Set<string>();
      if (menstrual) t.add("menses");
      for (let k = r.int(0, 2); k > 0; k--) t.add(r.pick(["stress", "poor-sleep", "alcohol", "weather", "skipped-meal", "screen-time"]));
      for (const x of t) triggerEntries.push({ date, value: cc(DIARY, `trigger-${x}`, x[0].toUpperCase() + x.slice(1).replace("-", " ")) });
      if (r.chance(0.85)) medications.push({ date, code: cc(RXN, "313161", "sumatriptan 50 MG Oral Tablet"), status: "taken" });
    }
    if (r.chance(0.85)) medications.push({ date, code: cc(RXN, "198741", "magnesium oxide 400 MG Oral Tablet"), status: r.chance(0.9) ? "taken" : "not-taken" });
    if (d >= 120) medications.push({ date, code: cc(RXN, "1368932", "riboflavin 400 MG Oral Tablet"), status: r.chance(0.92) ? "taken" : "not-taken" });
    if (r.chance(0.8)) caffeineEntries.push({ date, value: Math.round(r.clamp(r.normal(180, 70), 0, 500) / 5) * 5 });
    if (r.chance(0.95)) stepsEntries.push({ date, value: Math.round(r.clamp(r.normal(isWeekend(start, d) ? 6500 : 8800, 2500), 400, 25000)) });
    if (r.chance(0.95)) rhrEntries.push({ date, value: Math.round(r.normal(info.rel != null && info.rel > 0 ? 64 : 61, 2)) });
    if (r.chance(0.95)) sleep.push({ date, value: Math.round(r.clamp(r.normal(430, 45), 200, 620)) });
  }
  m.bleeding = bleeding; m.pain = pain; m.sleep = sleep; m.medications = medications;
  m.custom = [
    { code: sctCC("37796009"), valueType: "boolean", entries: migraineEntries },
    { code: cc(DIARY, "migraine-triggers", "Suspected migraine triggers"), valueType: "coded", entries: triggerEntries },
    { code: cc(DIARY, "caffeine", "Caffeine intake"), valueType: "quantity", unit: "mg", entries: caffeineEntries },
    { code: cc(SYS.loinc, "41950-7", "Number of steps in 24 hour Measured"), valueType: "quantity", unit: "/d", entries: stepsEntries },
    { code: cc(DIARY, "resting-heart-rate", "Resting heart rate"), valueType: "quantity", unit: "/min", entries: rhrEntries },
  ];
  m.patient = { family: "Okafor", given: ["Nadia"], birthDate: "1990-09" };
  return m;
}

/* ---- personas for the clinical-context features -------------------- */

function calendarOnly(_r: Rng, start: string, days: number): CycleLog {
  const { model } = importIcs(CALENDAR_YEAR_ICS, { window: { start, days } });
  const out = emptyModel();
  if (model.bleeding?.length) out.bleeding = model.bleeding;
  out.answers = [{ date: start, question: "usual-cycle-length", value: "26-32" }, { date: start, question: "periods-per-year", value: 12 }];
  out.patient = { birthDate: "1995" };
  out.source = { name: "Google Calendar" };
  out.exportedAt = "2026-12-31T12:00-06:00";
  return out;
}

function smartCupHmb(r: Rng, start: string, days: number): CycleLog {
  const m = emptyModel();
  const dt = (d: number) => addDays(start, d);
  const MYO = 196;
  const cycles = buildCycles(r, days, -r.int(5, 12), (_k, s) => ovulatory(r, { meanLen: 28, sdFollicular: 1.4, flow: s < MYO ? FLOWS.veryHeavy : FLOWS.typicalLong, painPeak: s < MYO ? 7 : 4 }));
  const tl = timeline(cycles, days);
  const before = [38, 62, 55, 34, 18, 9, 5, 3], after = [22, 30, 20, 10, 5, 3, 2];
  const bleeding: ObservationEntry<Bleeding>[] = [];
  const volume: ObservationEntry<number>[] = [];
  const symptoms: ObservationEntry<SymptomVal>[] = [];
  const pain: ObservationEntry<number>[] = [];
  const medications: MedEntry[] = [];
  for (let d = 0; d < days; d++) {
    const info = tl[d];
    const date = dt(d);
    const pre = d < MYO;
    if (info.menses) {
      const f = info.cycle!.flow[info.cd];
      bleeding.push({ date, value: f });
      const base = (pre ? before : after)[info.cd] ?? 2;
      if (r.chance(0.9)) volume.push({ date, value: Math.max(0, Math.round(base * (0.8 + 0.4 * r.next()))) });
      if (info.cd <= 2 && f === "heavy" && r.chance(0.7)) pushSyms(symptoms, date, SCT.clots);
      if (info.cd <= 3 && r.chance(0.6)) pushSyms(symptoms, date, SCT.fatigue);
      if (info.cd <= 2) pain.push({ date, value: Math.round(r.clamp(info.cycle!.painPeak - info.cd * 2 + r.normal(0, 1), 0, 10)) });
      if (pre && info.cd <= 2 && r.chance(0.9)) medications.push({ date, code: MED.tranexamic, status: "taken" });
    } else if (r.chance(0.4)) bleeding.push({ date, value: "no-bleeding" });
    if (r.chance(0.85)) medications.push({ date, code: MED.iron, status: r.chance(0.92) ? "taken" : "not-taken" });
    if (!info.menses && r.chance(0.12)) pushSyms(symptoms, date, SCT.fatigue);
  }
  m.bleeding = bleeding; m.volume = volume; m.symptoms = symptoms; m.pain = pain; m.medications = medications;
  m.conditions = [{ code: "uterine-fibroids", status: "active", onset: "2023" }, { code: "iron-deficiency-anemia", status: "active", onset: "2025-11" }];
  m.procedures = [{ date: dt(MYO), code: "myomectomy" }];
  m.answers = [{ date: dt(0), question: "periods-per-year", value: 13 }, { date: dt(0), question: "usual-cycle-length", value: "26-32" }];
  m.patient = { family: "Alvarez", given: ["Camila"], birthDate: "1986-05-14" };
  m.source = { name: "SmartCup (synthetic)", version: "1.4" };
  return m;
}

function wearable(r: Rng, start: string, days: number): CycleLog {
  const m = emptyModel();
  const dt = (d: number) => addDays(start, d);
  const cycles = buildCycles(r, days, -r.int(3, 20), () => ovulatory(r, { meanLen: 30, sdFollicular: 2.2, flow: FLOWS.typical, painPeak: 4 }));
  const tl = timeline(cycles, days);
  const entries: TempEntry[] = [];
  const sleep: ObservationEntry<number>[] = [];
  const bleeding: ObservationEntry<Bleeding>[] = [];
  const symptoms: ObservationEntry<SymptomVal>[] = [];
  let drift = 0;
  for (let d = 0; d < days; d++) {
    const info = tl[d];
    const date = dt(d);
    drift = r.clamp(drift + r.normal(0, 0.01), -0.1, 0.1);
    const luteal = info.rel != null && info.rel >= 2 && info.toNext > 1 ? 0.33 : info.rel === 1 ? 0.15 : 0;
    if (r.chance(0.93)) entries.push({ date, value: fromHundredths(Math.round((-0.12 + luteal + drift + r.normal(0, 0.08)) * 100)) });
    if (r.chance(0.94)) sleep.push({ date, value: Math.round(r.clamp(r.normal(isWeekend(start, d) ? 470 : 425, 40), 200, 640)) });
    if (info.menses && r.chance(0.85)) bleeding.push({ date, value: "bleeding" });
    if (info.menses && info.cd <= 1 && r.chance(0.5)) pushSyms(symptoms, date, SCT.cramp);
  }
  m.sleep = sleep; m.bleeding = bleeding; m.symptoms = symptoms;
  m.skinTemp = { kind: "deviation", unit: "Cel", entries };
  m.patient = { family: "Lindqvist", given: ["Astrid"], birthDate: "1996-01-28" };
  m.source = { name: "RingApp (synthetic)", version: "5.1" };
  return m;
}

function postAblation(r: Rng, start: string, days: number): CycleLog {
  const m = emptyModel();
  const dt = (d: number) => addDays(start, d);
  const cycles = buildCycles(r, days, -r.int(3, 20), () => ovulatory(r, { meanLen: 28, sdFollicular: 1.8, flow: ["spotting"], painPeak: 0 }));
  const tl = timeline(cycles, days);
  const bleeding: ObservationEntry<Bleeding>[] = [];
  const symptoms: ObservationEntry<SymptomVal>[] = [];
  const bbtEntries: TempEntry[] = [];
  const mood: ObservationEntry<Mood>[] = [];
  for (let d = 0; d < days; d++) {
    const info = tl[d];
    const date = dt(d);
    if (info.menses && r.chance(0.25)) bleeding.push({ date, value: "spotting" });
    else if (r.chance(0.15)) bleeding.push({ date, value: "no-bleeding" });
    const pre = info.cycle != null && info.toNext <= 6;
    if (pre && r.chance(0.55)) pushSyms(symptoms, date, SCT.breastTender);
    if (pre && r.chance(0.45)) pushSyms(symptoms, date, SCT.bloating);
    if (pre && r.chance(0.3)) pushSyms(symptoms, date, SCT.irritable);
    if (info.rel != null && Math.abs(info.rel) <= 0 && r.chance(0.4)) pushSyms(symptoms, date, SCT.ovulationPain);
    if (r.chance(0.8)) {
      bbtEntries.push({ date, value: quantize(bbtCelsius(r, info, { base: 36.38, rise: 0.36, noise: 0.07, d }), "Cel", 1) });
    }
    if (r.chance(0.4)) mood.push({ date, value: moodFor(r, info, 1 + (pre ? 0.15 : 0)) });
  }
  m.bleeding = bleeding; m.symptoms = symptoms; m.mood = mood;
  if (bbtEntries.length) m.bbt = { unit: "Cel", entries: bbtEntries };
  m.procedures = [{ date: "2023-05", code: "endometrial-ablation" }];
  m.conditions = [{ code: "adenomyosis", status: "resolved", onset: "2021" }];
  m.answers = [{ date: dt(10), question: "periods-per-year", value: 0 }, { date: dt(10), question: "period-in-last-year", value: "no" }];
  m.patient = { family: "Bennett", given: ["Claire"], birthDate: "1984" };
  return m;
}

function vitalsFollowUp(r: Rng, start: string, days: number): CycleLog {
  const m = emptyModel();
  const dt = (d: number) => addDays(start, d);
  const cycles = buildCycles(r, days, -r.int(2, 10), () => ovulatory(r, { meanLen: 28, sdFollicular: 2.5, flow: FLOWS.typical, painPeak: 4 }));
  const tl = timeline(cycles, days);
  const SYS_BP = cc(SYS.loinc, "8480-6", "Systolic blood pressure"), DIA_BP = cc(SYS.loinc, "8462-4", "Diastolic blood pressure");
  const bp: CustomComponentsSeries = {
    code: cc(SYS.loinc, "85354-9", "Blood pressure panel with all children optional"),
    valueType: "components",
    components: [{ code: SYS_BP, valueType: "quantity", unit: "mm[Hg]" }, { code: DIA_BP, valueType: "quantity", unit: "mm[Hg]" }],
    entries: [],
  };
  const hrEntries: ObservationEntry<number>[] = [];
  const weightEntries: ObservationEntry<number>[] = [];
  const bleeding: ObservationEntry<Bleeding>[] = [];
  const pain: ObservationEntry<number>[] = [];
  const symptoms: ObservationEntry<SymptomVal>[] = [];
  const medications: MedEntry[] = [];
  for (let d = 0; d < days; d++) {
    const info = tl[d];
    const date = dt(d);
    const t = d / days;
    if (info.menses) bleeding.push({ date, value: info.cycle!.flow[info.cd] });
    if (info.menses && info.cd <= 1 && r.chance(0.6)) pain.push({ date, value: r.int(2, 6) });
    if (info.menses && info.cd <= 1 && r.chance(0.5)) pushSyms(symptoms, date, SCT.cramp);
    if (r.chance(0.9)) medications.push({ date, code: cc(RXN, "314076", "lisinopril 10 MG Oral Tablet"), status: r.chance(0.95) ? "taken" : "not-taken" });
    const luteal = info.rel != null && info.rel > 1 ? 2 : 0;
    if (r.chance(0.85)) hrEntries.push({ date, value: Math.round(76 - 6 * t + luteal + r.normal(0, 3)) });
    if (weekday(start, d) === 1 && r.chance(0.9)) weightEntries.push({ date, value: fromDecimalParts(Math.round((79.2 - 2.5 * t + r.normal(0, 0.4)) * 10), 1) });
    if (r.chance(0.5)) {
      const shared = r.normal(0, 6);
      const sys = Math.round(146 - 16 * t + shared + r.normal(0, 4)), dia = Math.round(94 - 10 * t + 0.6 * shared + r.normal(0, 3));
      bp.entries.push({ date, components: [{ code: SYS_BP, value: sys }, { code: DIA_BP, value: dia }] });
    }
  }
  m.bleeding = bleeding; m.pain = pain; m.symptoms = symptoms; m.medications = medications;
  m.custom = [
    bp,
    { code: cc(SYS.loinc, "8867-4", "Heart rate"), valueType: "quantity", unit: "/min", entries: hrEntries },
    { code: cc(SYS.loinc, "29463-7", "Body weight"), valueType: "quantity", unit: "kg", entries: weightEntries },
  ];
  m.conditions = [{ code: sctCC("59621000", "Essential hypertension"), status: "active", onset: "2025-09" }];
  m.patient = { family: "Brooks", given: ["Tessa"], birthDate: "1981-07-19" };
  m.source = { name: "BP & Cycle (synthetic)", version: "2.0" };
  return m;
}

function timestamped(r: Rng, start: string, days: number): CycleLog {
  const m = emptyModel();
  const dt = (d: number) => addDays(start, d);
  const cycles = buildCycles(r, days, -r.int(4, 18), () => ovulatory(r, { meanLen: 28, sdFollicular: 2.4, flow: FLOWS.typical, painPeak: 5 }));
  const tl = timeline(cycles, days);
  const pad = (x: number) => String(x).padStart(2, "0");
  const stampAt = (d: number, min: number, sec = 0) => {
    const date = dt(d);
    const off = date >= "2026-06-12" && date <= "2026-06-21" ? "+01:00" : date >= "2026-03-08" && date <= "2026-10-31" ? "-04:00" : "-05:00";
    const mm = Math.round(r.clamp(min, 0, 1439));
    return `${date}T${pad(Math.floor(mm / 60))}:${pad(mm % 60)}${sec ? ":" + pad(sec) : ""}${off}`;
  };
  const rules: SymptomRule[] = [
    { id: SCT.cramp, p: menses(3, 0.85) }, { id: SCT.fatigue, p: (i) => menses(2, 0.5)(i) + pms(1, 3, 0.3)(i) },
    { id: SCT.bloating, p: (i) => pms(1, 5, 0.45)(i) + menses(2, 0.3)(i) }, { id: SCT.breastTender, p: pms(1, 7, 0.5) },
    { id: SCT.headache, p: (i) => pms(1, 2, 0.25)(i) + 0.03 }, { id: SCT.ovulationPain, p: ovul(0.4) },
  ];
  const bbtEntries: TempEntry[] = [];
  const bleeding: ObservationEntry<Bleeding>[] = [];
  const symptoms: ObservationEntry<SymptomVal>[] = [];
  const mood: ObservationEntry<Mood>[] = [];
  const energy: ObservationEntry<Energy>[] = [];
  const pain: ObservationEntry<number>[] = [];
  const ovulationTest: ObservationEntry<OvulationTest>[] = [];
  const medications: MedEntry[] = [];
  const sex: ObservationEntry<"protected" | "unprotected">[] = [];
  const pregnancyTest: ObservationEntry<TestResult>[] = [];
  for (let d = 0; d < days; d++) {
    const info = tl[d], weekend = isWeekend(start, d);
    const checkIn = r.chance(0.82) ? r.normal(weekend ? 1320 : 1290, 35) : null;
    if (r.chance(0.8)) {
      const val = quantize(bbtCelsius(r, info, { base: 36.4, rise: 0.35, noise: 0.08, d }), "Cel", 1);
      bbtEntries.push({ date: stampAt(d, weekend ? r.normal(480, 30) : r.normal(385, 8)), value: val });
    }
    if (info.menses) {
      const flow = info.cycle!.flow[info.cd];
      if (info.cd === 0 && flow !== "spotting" && r.chance(0.6)) {
        bleeding.push({ date: stampAt(d, r.normal(450, 40)), value: "spotting" });
        bleeding.push({ date: stampAt(d, r.normal(1200, 60)), value: flow });
      } else {
        bleeding.push({ date: stampAt(d, r.chance(0.6) ? r.normal(450, 40) : r.int(420, 1380)), value: flow });
      }
    }
    for (const id of symptomsFor(r, info, rules, 1)) {
      if (id === SCT.cramp) {
        symptoms.push({ date: stampAt(d, r.normal(500, 50)), value: id });
        if (info.cd <= 1 && r.chance(0.5)) symptoms.push({ date: stampAt(d, r.normal(1260, 60)), value: id });
      } else if (id === SCT.headache) symptoms.push({ date: stampAt(d, r.normal(900, 120)), value: id });
      else if (checkIn != null) symptoms.push({ date: stampAt(d, checkIn + r.int(0, 2)), value: id });
    }
    if (checkIn != null) {
      const mv = moodFor(r, info, 1);
      mood.push({ date: stampAt(d, checkIn), value: mv });
      if (r.chance(0.6)) {
        const ev = r.pick(["low", "high", "high", "energized"] as const);
        energy.push({ date: stampAt(d, checkIn), value: ev });
      }
    }
    if (info.menses && info.cd <= 2) {
      const peak = info.cycle!.painPeak * (1 - info.cd / 3);
      if (r.chance(0.7)) {
        const pv = Math.round(r.clamp(peak + 1 + r.normal(0, 1), 0, 10));
        pain.push({ date: stampAt(d, r.normal(500, 50)), value: pv });
      }
      if (checkIn != null) {
        const pv = Math.round(r.clamp(peak + r.normal(0, 1), 0, 10));
        pain.push({ date: stampAt(d, checkIn), value: pv });
      }
    }
    if (info.rel != null && info.cd >= 8 && info.rel <= 0 && r.chance(0.85)) {
      const ov = ovulationTestFor(r, info, 1);
      ovulationTest.push({ date: stampAt(d, r.normal(900, 45)), value: ov });
    }
    if (info.menses && info.cd <= 1 && r.chance(0.7)) {
      medications.push({ date: stampAt(d, r.normal(540, 60)), code: MED.ibuprofen, status: "taken" });
      if (r.chance(0.5)) medications.push({ date: stampAt(d, r.normal(1200, 60)), code: MED.ibuprofen, status: "taken" });
    }
    if (r.chance(info.rel != null && info.rel >= -4 && info.rel <= 0 ? 0.3 : 0.1)) {
      const sv = r.pick(["protected", "unprotected"] as const);
      sex.push({ date: stampAt(d, r.normal(1370, 30)), value: sv });
    }
  }
  const late = cycles.find((c) => c.start > 200 && c.start < days - 5);
  if (late) pregnancyTest.push({ date: stampAt(late.start - 1, 412, 37), value: "negative" });
  if (bbtEntries.length) m.bbt = { unit: "Cel", entries: bbtEntries };
  m.bleeding = bleeding; m.symptoms = symptoms; m.mood = mood; m.energy = energy; m.pain = pain;
  m.ovulationTest = ovulationTest; m.medications = medications; m.sex = sex; m.pregnancyTest = pregnancyTest;
  m.answers = [
    { date: `${dt(0)}T20:41-05:00`, question: "age-at-menarche", value: 12 },
    { date: `${dt(0)}T20:42-05:00`, question: "usual-cycle-length", value: "26-32" },
  ];
  m.intervals = [{ kind: "hormonal-iud", start: dt(0), end: dt(16) }];
  m.procedures = [{ date: `${dt(17)}T10:30-05:00`, code: "iud-removal" }, { date: "2021-04", code: "iud-insertion" }];
  m.patient = { family: "Sato", given: ["Mei"], birthDate: "1992-10-03" };
  m.source = { name: "Daylog (synthetic)", version: "4.0" };
  m.exportedAt = `${dt(days)}T20:45:12-05:00`;
  return m;
}

function bpTwiceDaily(r: Rng, start: string, days: number): CycleLog {
  const m = emptyModel();
  const dt = (d: number) => addDays(start, d);
  const cycles = buildCycles(r, days, -r.int(2, 10), () => ovulatory(r, { meanLen: 29, sdFollicular: 2.5, flow: FLOWS.typical, painPeak: 4 }));
  const tl = timeline(cycles, days);
  const pad = (x: number) => String(x).padStart(2, "0");
  const stampAt = (d: number, min: number) => {
    const date = dt(d), mm = Math.round(r.clamp(min, 0, 1439));
    return `${date}T${pad(Math.floor(mm / 60))}:${pad(mm % 60)}${date >= "2026-03-08" && date <= "2026-10-31" ? "-07:00" : "-08:00"}`;
  };
  const SYS_BP = cc(SYS.loinc, "8480-6", "Systolic blood pressure"), DIA_BP = cc(SYS.loinc, "8462-4", "Diastolic blood pressure");
  const bp: CustomComponentsSeries = {
    code: cc(SYS.loinc, "85354-9", "Blood pressure panel with all children optional"),
    valueType: "components",
    components: [{ code: SYS_BP, valueType: "quantity", unit: "mm[Hg]" }, { code: DIA_BP, valueType: "quantity", unit: "mm[Hg]" }],
    entries: [],
  };
  const hrEntries: ObservationEntry<number>[] = [];
  const bleeding: ObservationEntry<Bleeding>[] = [];
  const symptoms: ObservationEntry<SymptomVal>[] = [];
  const medications: MedEntry[] = [];
  for (let d = 0; d < days; d++) {
    const info = tl[d];
    const date = dt(d);
    const t = d / days;
    if (info.menses) bleeding.push({ date, value: info.cycle!.flow[info.cd] });
    if (info.menses && info.cd <= 1 && r.chance(0.5)) pushSyms(symptoms, date, SCT.cramp);
    if (r.chance(0.92)) {
      const status = r.chance(0.96) ? "taken" : "not-taken";
      medications.push({ date: stampAt(d, r.normal(445, 15)), code: cc(RXN, "314076", "lisinopril 10 MG Oral Tablet"), status });
    }
    if (r.chance(0.85)) {
      const morning = stampAt(d, r.normal(430, 12));
      const shared = r.normal(0, 6);
      const reading = (drop: number) => [
        { code: SYS_BP, value: Math.round(144 - 14 * t - drop + shared + r.normal(0, 4)) },
        { code: DIA_BP, value: Math.round(92 - 9 * t - 0.6 * drop + 0.6 * shared + r.normal(0, 3)) },
      ];
      bp.entries.push({ date: morning, components: reading(0) });
      if (r.chance(0.75)) {
        const eve = reading(6);
        bp.entries.push({ date: stampAt(d, r.normal(1290, 25)), components: eve });
      }
      hrEntries.push({ date: morning, value: Math.round(74 - 5 * t + (info.rel != null && info.rel > 1 ? 2 : 0) + r.normal(0, 3)) });
    }
  }
  m.bleeding = bleeding; m.symptoms = symptoms; m.medications = medications;
  m.custom = [bp, { code: cc(SYS.loinc, "8867-4", "Heart rate"), valueType: "quantity", unit: "/min", entries: hrEntries }];
  m.conditions = [{ code: sctCC("59621000", "Essential hypertension"), status: "active", onset: "2025-11" }];
  m.patient = { family: "Morales", given: ["Sofia"], birthDate: "1979-12" };
  m.source = { name: "BP & Cycle (synthetic)", version: "2.1" };
  return m;
}

function medDoses(r: Rng, start: string, days: number): CycleLog {
  const m = emptyModel();
  const dt = (d: number) => addDays(start, d);
  const cycles = buildCycles(r, days, -r.int(3, 12), () => ovulatory(r, { meanLen: 28, sdFollicular: 2.0, flow: FLOWS.heavy, painPeak: 8 }));
  const tl = timeline(cycles, days);
  const pad = (x: number) => String(x).padStart(2, "0");
  const stampAt = (date: string, min: number) => {
    const mm = Math.round(r.clamp(min, 0, 1439));
    return `${date}T${pad(Math.floor(mm / 60))}:${pad(mm % 60)}-05:00`;
  };
  const MAGNESIUM = cc(RXN, "198741", "magnesium oxide 400 MG Oral Tablet");
  const HEATED_PAD = cc(APP, "heated-pad", "Heating pad overnight");
  const skinEntries: TempEntry[] = [];
  const bleeding: ObservationEntry<Bleeding>[] = [];
  const pain: ObservationEntry<number>[] = [];
  const symptoms: ObservationEntry<SymptomVal>[] = [];
  const medications: MedEntry[] = [];
  for (let d = 0; d < days; d++) {
    const info = tl[d];
    const date = dt(d);
    let painVal = 0;
    if (info.menses) {
      bleeding.push({ date, value: info.cycle!.flow[info.cd] });
      painVal = Math.round(r.clamp(info.cycle!.painPeak * (1 - info.cd / 5) + r.normal(0, 0.8), 1, 10));
      pain.push({ date, value: painVal });
      if (info.cd <= 2 && r.chance(0.8)) pushSyms(symptoms, date, SCT.cramp);
      if (info.cd <= 1 && r.chance(0.5)) pushSyms(symptoms, date, SCT.pelvicPain);
    } else if (r.chance(0.1)) {
      bleeding.push({ date, value: "no-bleeding" });
    }
    if (d >= 30 && r.chance(0.95)) {
      const taken = r.chance(0.96);
      medications.push({ date: stampAt(date, r.normal(480, 15)), code: MAGNESIUM, status: taken ? "taken" : "not-taken", dose: { value: 400, unit: "mg" } });
    }
    if (d % 2 === 0 && r.chance(0.85)) {
      medications.push({ date: stampAt(date, r.normal(510, 20)), code: MED.iron, status: "taken", dose: { value: 32.5, unit: "mg" } });
    }
    if (info.menses && info.cycle!.flow[info.cd] === "heavy" && r.chance(0.85)) {
      medications.push({ date: stampAt(date, r.normal(500, 25)), code: MED.tranexamic, status: "taken", dose: { value: 1300, unit: "mg" } });
      if (r.chance(0.6)) medications.push({ date: stampAt(date, r.normal(1140, 30)), code: MED.tranexamic, status: "taken", dose: { value: 1300, unit: "mg" } });
    }
    if (painVal >= 6) {
      const mg = painVal >= 8 ? 600 : 400;
      medications.push({ date: stampAt(date, r.normal(540, 30)), code: MED.ibuprofen, status: "taken", dose: { value: mg, unit: "mg" } });
      if (r.chance(0.5)) medications.push({ date: stampAt(date, r.normal(1020, 40)), code: MED.ibuprofen, status: "taken", dose: { value: 400, unit: "mg" } });
    }
    if (r.chance(0.88)) {
      const base = 36.15 + (info.rel != null && info.rel > 1 ? 0.28 : 0) + r.normal(0, 0.08);
      const vh = quantizeH(base, "Cel", 1);
      if (d === 44) skinEntries.push({ date, value: fromHundredths(vh + 45), excluded: true, excludeReason: "alcohol" });
      else if (d === 128) skinEntries.push({ date, value: fromHundredths(vh + 38), excluded: true, excludeReason: "poor-sleep" });
      else if (d === 215) skinEntries.push({ date, value: fromHundredths(vh + 52), excluded: true, excludeReason: HEATED_PAD });
      else skinEntries.push({ date, value: fromHundredths(vh) });
    }
  }
  m.bleeding = bleeding; m.pain = pain; m.symptoms = symptoms; m.medications = medications;
  m.skinTemp = { kind: "absolute", unit: "Cel", entries: skinEntries };
  m.conditions = [{ code: "endometriosis", status: "active", onset: "2022" }];
  m.patient = { family: "Haddad", given: ["Layla"], birthDate: "1991-06-11" };
  m.source = { name: "EndoLog (synthetic)", version: "2.0" };
  return m;
}

function bbtExclusionsAndFever(r: Rng, start: string, days: number): CycleLog {
  const m = emptyModel();
  const dt = (d: number) => addDays(start, d);
  const cycles = buildCycles(r, days, -r.int(4, 10), () => ovulatory(r, { meanLen: 29, sdFollicular: 2.1, flow: FLOWS.typical, painPeak: 4 }));
  const tl = timeline(cycles, days);
  const ELECTRIC_BLANKET = cc(APP, "electric-blanket", "Electric blanket left on");
  const bbtEntries: TempEntry[] = [];
  const feverEntries: ObservationEntry<number>[] = [];
  const bleeding: ObservationEntry<Bleeding>[] = [];
  const mucus: ObservationEntry<Mucus>[] = [];
  const ovulationTest: ObservationEntry<OvulationTest>[] = [];
  const symptoms: ObservationEntry<SymptomVal>[] = [];
  const medications: MedEntry[] = [];
  const pad = (x: number) => String(x).padStart(2, "0");
  const stampAt = (date: string, min: number) => {
    const mm = Math.round(r.clamp(min, 0, 1439));
    return `${date}T${pad(Math.floor(mm / 60))}:${pad(mm % 60)}-05:00`;
  };
  const disturbed: Record<number, { bump: number; reason?: TempEntry["excludeReason"]; timeMin?: number }> = {
    24: { bump: 35, reason: "alcohol", timeMin: 430 },
    61: { bump: 28, reason: "late-wake", timeMin: 575 },
    102: { bump: 42, reason: "travel" },
    147: { bump: 31, reason: "poor-sleep" },
    185: { bump: 25 },
    231: { bump: 38, reason: ELECTRIC_BLANKET },
    290: { bump: 22, reason: "stress" },
  };
  const feverDays: Record<number, number[]> = {
    118: [38.12, 38.64],
    119: [38.95, 39.2],
    120: [38.4],
    121: [37.65],
  };
  for (let d = 0; d < days; d++) {
    const info = tl[d];
    const date = dt(d);
    if (info.menses) bleeding.push({ date, value: info.cycle!.flow[info.cd] });
    else if (r.chance(0.25)) bleeding.push({ date, value: "no-bleeding" });
    if (info.rel != null && info.rel >= -6 && info.rel <= 2 && r.chance(0.85)) {
      const mu = mucusFor(r, info);
      if (mu != null) mucus.push({ date, value: mu });
    }
    if (info.rel != null && info.rel >= -4 && info.rel <= 1 && r.chance(0.8)) ovulationTest.push({ date, value: ovulationTestFor(r, info, 1) });
    if (d in feverDays) {
      const bbtH = quantizeH(bbtCelsius(r, info, { base: 36.40, rise: 0.36, noise: 0.05, d }), "Cel", 1) + 185;
      bbtEntries.push({ date: stampAt(date, 415), value: fromHundredths(bbtH), excluded: true, excludeReason: "fever" });
      feverDays[d].forEach((v, i) => feverEntries.push({ date: stampAt(date, i === 0 ? 600 : 1140), value: v }));
      pushSyms(symptoms, date, SCT.fatigue, SCT.headache);
      medications.push({ date: stampAt(date, 610), code: MED.acetaminophen, status: "taken", dose: { value: 500, unit: "mg" } });
    } else if (d in disturbed) {
      const dist = disturbed[d];
      const baseH = quantizeH(bbtCelsius(r, info, { base: 36.40, rise: 0.36, noise: 0.05, d }), "Cel", 1) + dist.bump;
      const entry: TempEntry = {
        date: dist.timeMin != null ? stampAt(date, dist.timeMin) : date,
        value: fromHundredths(baseH),
        excluded: true,
        ...(dist.reason != null ? { excludeReason: dist.reason } : {}),
      };
      bbtEntries.push(entry);
    } else if (r.chance(0.88)) {
      bbtEntries.push({ date, value: quantize(bbtCelsius(r, info, { base: 36.40, rise: 0.36, noise: 0.06, d }), "Cel", 1) });
    }
  }
  m.bleeding = bleeding; m.mucus = mucus; m.ovulationTest = ovulationTest; m.symptoms = symptoms; m.medications = medications;
  m.bbt = { unit: "Cel", entries: bbtEntries };
  m.custom = [{ code: cc(SYS.loinc, "8310-5", "Body temperature"), valueType: "quantity", unit: "Cel", entries: feverEntries }];
  m.patient = { family: "Gallagher", given: ["Fiona"], birthDate: "1995-02-24" };
  m.source = { name: "BbtChart (synthetic)", version: "3.1" };
  return m;
}

/* ---- v4 showcase personas: text-only tags & offline displays ------- */

function textTags(r: Rng, start: string, days: number): CycleLog {
  const m = emptyModel();
  const dt = (d: number) => addDays(start, d);
  const cycles = buildCycles(r, days, -r.int(3, 12), () => ovulatory(r, { meanLen: 30, sdFollicular: 2.4, flow: FLOWS.typical, painPeak: 6 }));
  const tl = timeline(cycles, days);

  const ENERGY_LABELS = ["1 of 5 (drained)", "2 of 5 (low)", "3 of 5 (ok)", "4 of 5 (good)", "5 of 5 (great)"];
  const EMO_LABELS = ["Happy", "Calm", "Energetic", "Anxious", "Irritated", "Sad", "Sensitive", "Overwhelmed"];
  const energyEntries: ObservationEntry<CodeableConcept>[] = [];
  const emotionEntries: ObservationEntry<CodeableConcept>[] = [];
  const cervixEntries: ObservationEntry<CodeableConcept>[] = [];
  const wristEntries: TempEntry[] = [];
  const bleeding: ObservationEntry<Bleeding>[] = [];
  const symptoms: ObservationEntry<SymptomVal>[] = [];
  const sleep: ObservationEntry<number>[] = [];
  const sex: ObservationEntry<"protected" | CodeableConcept>[] = [];
  const medications: MedEntry[] = [];

  for (let d = 0; d < days; d++) {
    const info = tl[d];
    const date = dt(d);
    const pre = info.cycle != null && info.toNext <= 5;
    if (info.menses) bleeding.push({ date, value: info.cycle!.flow[info.cd] });
    else if (r.chance(0.5)) bleeding.push({ date, value: "flow-none" });
    if (info.menses && info.cd <= 2 && r.chance(0.85)) {
      pushSyms(symptoms, date, "menstrual-cramp");
      if (info.cd === 0 && r.chance(0.75)) medications.push({ date, code: "ibuprofen", status: "taken", dose: { value: 400, unit: "mg" } });
    }
    if ((pre || info.cd === 0) && r.chance(0.3)) pushSyms(symptoms, date, "headache");
    if (pre && r.chance(0.35)) pushSyms(symptoms, date, txtCC("Brain fog"));
    if (pre && r.chance(0.5)) pushSyms(symptoms, date, "bloating");
    if (r.chance(0.8)) {
      const lvl = Math.round(Math.min(5, Math.max(1, 3.4 + r.normal(0, 0.8) - (pre ? 0.9 : 0) - (info.menses && info.cd <= 1 ? 1 : 0))));
      energyEntries.push({ date, value: txtCC(ENERGY_LABELS[lvl - 1]) });
      const picks = new Set<string>();
      for (let k = r.int(1, 3); k > 0; k--) picks.add(r.pick(pre ? EMO_LABELS.slice(3) : EMO_LABELS.slice(0, 5)));
      for (const e of picks) emotionEntries.push({ date, value: txtCC(e) });
    }
    if (!info.menses && r.chance(0.4)) {
      const pos = info.rel != null && Math.abs(info.rel) <= 2 ? "High" : r.chance(0.6) ? "Low" : "Medium";
      cervixEntries.push({ date, value: txtCC(pos) });
    }
    if (r.chance(0.9)) wristEntries.push({ date, value: fromHundredths(Math.round((info.rel != null && info.rel > 1 ? 0.3 : -0.1) * 100 + r.normal(0, 12))) });
    if (r.chance(0.93)) sleep.push({ date, value: Math.round(r.clamp(r.normal(440, 40), 200, 640)) });
    if (r.chance(0.12) && !info.menses) sex.push({ date, value: r.chance(0.2) ? txtCC("Solo sex / masturbation") : "protected" });
  }
  m.bleeding = bleeding; m.symptoms = symptoms; m.sleep = sleep; m.sex = sex; m.medications = medications;
  m.custom = [
    { code: txtCC("Energy (5-point)"), valueType: "coded", entries: energyEntries },
    { code: txtCC("Emotions"), valueType: "coded", entries: emotionEntries },
    { code: txtCC("Cervix position"), valueType: "coded", entries: cervixEntries },
  ];
  m.skinTemp = { kind: "deviation", unit: "Cel", entries: wristEntries };
  m.patient = { family: "Testperson", given: ["Alex"], birthDate: "1994-06" };
  m.source = { name: "TagTrack (synthetic)", version: "1.0" };
  return m;
}

function offlineDisplays(r: Rng, start: string, days: number): CycleLog {
  const m = emptyModel();
  const dt = (d: number) => addDays(start, d);
  const cycles = buildCycles(r, days, -r.int(2, 10), () => ovulatory(r, { meanLen: 28, sdFollicular: 2.3, flow: FLOWS.typical, painPeak: 5 }));
  const tl = timeline(cycles, days);
  const LISINOPRIL = cc(RXN, "314076", "Lisinopril 10 MG Oral Tablet", "Blood pressure pill");
  const MAGNESIUM = cc(RXN, "198741", "Magnesium oxide 400 MG Oral Tablet");
  const SUMATRIPTAN = cc(RXN, "313161", "Sumatriptan 50 MG Oral Tablet", "Migraine rescue");
  const VOMITING = sctCC("422400008", "Vomiting");
  const HYPERTENSION = sctCC("59621000", "Essential hypertension", "High blood pressure");
  const BP_PANEL = cc(SYS.loinc, "85354-9", "Blood pressure panel with all children optional");
  const SYS_BP = cc(SYS.loinc, "8480-6", "Systolic blood pressure");
  const DIA_BP = cc(SYS.loinc, "8462-4", "Diastolic blood pressure");
  const BODY_TEMP = cc(SYS.loinc, "8310-5", "Body temperature", "Oral fever check");

  const bp: CustomComponentsSeries = {
    code: BP_PANEL,
    valueType: "components",
    components: [{ code: SYS_BP, valueType: "quantity", unit: "mm[Hg]" }, { code: DIA_BP, valueType: "quantity", unit: "mm[Hg]" }],
    entries: [],
  };
  const feverEntries: ObservationEntry<number>[] = [];
  const bleeding: ObservationEntry<Bleeding>[] = [];
  const pain: ObservationEntry<number>[] = [];
  const symptoms: ObservationEntry<SymptomVal>[] = [];
  const medications: MedEntry[] = [];
  const feverDays: Record<number, number> = { 84: 38.3, 85: 38.7, 86: 37.9, 240: 38.2, 241: 38.5 };

  for (let d = 0; d < days; d++) {
    const info = tl[d];
    const date = dt(d);
    const t = d / days;
    if (info.menses) bleeding.push({ date, value: info.cycle!.flow[info.cd] });
    else if (r.chance(0.15)) bleeding.push({ date, value: "no-bleeding" });
    if (info.menses && info.cd <= 1 && r.chance(0.65)) {
      pain.push({ date, value: r.int(3, 6) });
      pushSyms(symptoms, date, "menstrual-cramp");
      if (r.chance(0.7)) medications.push({ date, code: "ibuprofen", status: "taken", dose: { value: 400, unit: "mg" } });
    }
    if (info.cycle && (info.cd === 0 || info.toNext <= 2) && r.chance(0.35)) {
      pushSyms(symptoms, date, "migraine");
      if (r.chance(0.35)) pushSyms(symptoms, date, VOMITING);
      if (r.chance(0.8)) medications.push({ date, code: SUMATRIPTAN, status: "taken" });
    }
    if (r.chance(0.92)) medications.push({ date, code: LISINOPRIL, status: r.chance(0.96) ? "taken" : "not-taken" });
    if (r.chance(0.75)) medications.push({ date, code: MAGNESIUM, status: "taken", dose: { value: 400, unit: "mg" } });
    if (d in feverDays) {
      feverEntries.push({ date, value: feverDays[d] });
      pushSyms(symptoms, date, "fatigue");
    }
    if (r.chance(0.45)) {
      const shared = r.normal(0, 5);
      const sys = Math.round(142 - 14 * t + shared + r.normal(0, 4));
      const dia = Math.round(90 - 8 * t + 0.6 * shared + r.normal(0, 3));
      bp.entries.push({ date, components: [{ code: SYS_BP, value: sys }, { code: DIA_BP, value: dia }] });
    }
  }
  m.bleeding = bleeding; m.pain = pain; m.symptoms = symptoms; m.medications = medications;
  m.custom = [
    bp,
    { code: BODY_TEMP, valueType: "quantity", unit: "Cel", entries: feverEntries },
  ];
  m.conditions = [
    { code: "endometriosis", status: "active", onset: "2020" },
    { code: HYPERTENSION, status: "active", onset: "2025-06" },
  ];
  m.patient = { family: "Testperson", given: ["Morgan"], birthDate: "1982-09-14" };
  m.source = { name: "ClinicSync (synthetic)", version: "2.4" };
  m.exportedAt = `${dt(days)}T09:30-05:00`;
  return m;
}

const BUILDERS: Record<Persona, (r: Rng, start: string, days: number) => CycleLog> = {
  "power-tracker": powerTracker, "copper-iud": copperIud, pcos, minimal, perimenopause, "combined-pill": combinedPill, "near-empty": nearEmpty,
  "own-vocabulary": ownVocabulary, "wellness-diary": wellnessDiary,
  "calendar-only": calendarOnly, "smart-cup-hmb": smartCupHmb, wearable, "post-ablation": postAblation, "vitals-follow-up": vitalsFollowUp,
  timestamped, "bp-twice-daily": bpTwiceDaily,
  "med-doses": medDoses, "bbt-exclusions-and-fever": bbtExclusionsAndFever,
  "text-tags": textTags, "offline-displays": offlineDisplays,
};

export function generate(opts: GenerateOptions): CycleLog {
  const d = DEFAULTS[opts.persona];
  if (!d) throw new Error(`unknown persona ${opts.persona}`);
  const start = opts.start ?? d.start, days = opts.days ?? d.days;
  const endDate = addDays(start, days - 1);
  const m = BUILDERS[opts.persona](rng(opts.seed ?? d.seed), start, days);
  // Personas generate within [start..endDate]; clip anything a smaller `days` cut off.
  if (m.intervals) m.intervals = m.intervals.filter((x) => x.start <= endDate).map((x) => ({ ...x, end: x.end > endDate ? endDate : x.end }));
  if (m.procedures) m.procedures = m.procedures.filter((x) => datePart(x.date) <= endDate);
  if (m.answers) m.answers = m.answers.filter((x) => datePart(x.date) <= endDate);
  return normalize(m);
}

export const SAMPLES: { name: Persona; title: string; model: CycleLog }[] =
  PERSONAS.map((name) => ({ name, title: DEFAULTS[name].title, model: generate({ persona: name }) }));

/* Coarsening lives in its own small module so a page can use it without generating samples. */
export { coarsen, MOOD_MAP, type CoarsenOptions } from "./coarsen.ts";
