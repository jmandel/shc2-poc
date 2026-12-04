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
  SYS, addDays, emptyModel, fromDecimalParts, fromHundredths, normalize,
  type Bleeding, type CycleLog, type Energy, type Interval, type MedEntry, type Mood, type Mucus, type OvulationTest, type TempDay, type TestResult,
} from "./model.ts";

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

interface SymptomRule {
  id: string;
  /** Probability of logging the symptom given the day context. */
  p: (i: DayInfo) => number;
}
const pms = (lo: number, hi: number, p: number) => (i: DayInfo) => (i.cycle && i.toNext >= lo && i.toNext <= hi ? p : 0);
const menses = (days: number, p: number) => (i: DayInfo) => (i.cycle && i.cd < days && i.menses ? p * (1 - i.cd / (days + 1)) : 0);
const ovul = (p: number) => (i: DayInfo) => (i.rel != null && i.rel >= -1 && i.rel <= 0 ? p : 0);

function symptomsFor(r: Rng, info: DayInfo, rules: SymptomRule[], badDay: number): string[] {
  const out: string[] = [];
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

const pushTo = <T>(map: Record<string, any>, date: string, ...items: T[]) => {
  if (!items.length) return;
  (map[date] ??= []).push(...items);
};

/* ------------------------------------------------------------------ */
/* Personas                                                            */
/* ------------------------------------------------------------------ */

export const PERSONAS = [
  "power-tracker", "copper-iud", "pcos", "minimal", "perimenopause", "combined-pill", "near-empty", "own-vocabulary", "wellness-diary",
  "calendar-only", "smart-cup-hmb", "wearable", "post-ablation", "vitals-follow-up", "timestamped", "bp-twice-daily",
  "med-doses", "bbt-exclusions-and-fever",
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
};

const SCT = {
  cramp: "431416001", backache: "161891005", headache: "25064002", migraine: "37796009", stomachAche: "271681002",
  nausea: "422587007", breastTender: "55222007", ovulationPain: "43548008", fatigue: "84229001", bloating: "116289008",
  depressed: "366979004", irritable: "55929007", stress: "73595000", dyspareunia: "71315007", acne: "11381005",
  pelvicPain: "30473006", lowBack: "279039007", breastPain: "53430007", moodSwings: "18963009", anxiety: "48694002",
  diarrhea: "62315008", constipation: "14760008", dizziness: "404640003", craving: "248132003", clots: "289532003",
  hotFlash: `${SYS.proposed}|hot-flash`, nightSweats: "42984000", insomnia: "193462001", vaginalDryness: "31908003", palpitations: "80313002",
  incontinence: "165232002", memory: "225038006", hairLoss: "56317004", libidoUp: "58436003", libidoDown: "8357008",
  // escapes (SNOMED CT outside the built-in table; verified in codes-verified.json)
  vaginalItch: "34363003", hirsutism: "399939002", jointPain: "57676002",
};
const MED = { ibuprofen: "38268001", naproxen: "11847009", acetaminophen: "90332006", tranexamic: "109006003", iron: "30729008", folic: "6247001", metformin: "109081006" };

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
  // Regular-ish cycles (Bull 2019: mean 29.3 d; follicular varies more than luteal).
  const TTC_FROM = 215; // switches from avoiding (FAM) to trying to conceive
  const cycles = buildCycles(r, days, -r.int(8, 14), () => ovulatory(r, { meanLen: 29, sdFollicular: 2.2, flow: FLOWS.typical, painPeak: 5 }));
  // Conception in the first cycle that starts after ~day 300: no further menses.
  const conceptionCycle = cycles.find((c) => c.start > 300 && c.start + c.length < days - 10);
  let pregnantFrom: number | undefined;
  if (conceptionCycle) {
    conceptionCycle.length = days - conceptionCycle.start + 60; // no next period inside the window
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

  const mucusPause = [150, 171]; // three weeks of not charting mucus (holiday)
  for (let d = 0; d < days; d++) {
    const info = tl[d];
    if (r.chance(0.04)) continue; // whole day not opened
    const date = dt(d);
    const badDay = 1 + Math.max(0, r.normal(0, 0.18));
    const pregnant = pregnantFrom != null && d >= pregnantFrom;
    // Bleeding: logs every opened day; "flow-none" explicitly most days, plain "no-bleeding" sometimes.
    if (info.menses && !pregnant) m.bleeding![date] = info.cycle!.flow[info.cd];
    else m.bleeding![date] = r.chance(0.85) ? "flow-none" : "no-bleeding";
    // Pain: logged daily during menses and after; mid-cycle when symptomatic.
    let painVal: number | null = null;
    if (info.menses && !pregnant) painVal = Math.round(r.clamp(info.cycle!.painPeak * Math.max(0, 1 - info.cd / 3.2) + r.normal(0, 0.8), 0, 10));
    else if (info.rel === 0 || info.rel === -1) painVal = r.chance(0.5) ? r.int(1, 3) : null;
    else if (r.chance(0.12)) painVal = 0;
    if (painVal != null) m.pain![date] = painVal;
    const syms = pregnant ? (r.chance(0.4) ? [SCT.nausea, ...(r.chance(0.5) ? [SCT.fatigue] : []), ...(r.chance(0.5) ? [SCT.breastTender] : [])] : [])
      : symptomsFor(r, info, rules, badDay);
    if (d >= 60 && d <= 64) syms.push(SCT.vaginalItch); // a short episode, escape code
    if (syms.length) m.symptoms![date] = syms;
    // BBT: oral, 0.01 °C, measured on waking; ~15% mornings missed.
    if (r.chance(0.86)) {
      m.bbt ??= { unit: "Cel", values: {} };
      m.bbt.values![date] = quantize(bbtCelsius(r, info, { base: 36.42, rise: 0.38, noise: 0.07, pregnantFrom, d }), "Cel", 1);
    }
    if (!(d >= mucusPause[0] && d <= mucusPause[1]) && !pregnant && r.chance(0.9)) {
      const mu = mucusFor(r, info);
      if (mu != null) m.mucus![date] = mu;
    }
    // Ovulation tests from cycle day 8 until the day after the surge.
    if (!pregnant && info.rel != null && info.cd >= 7 && info.rel <= 0 && r.chance(0.92)) m.ovulationTest![date] = ovulationTestFor(r, info, info.cycle!.start % 3 === 0 ? 2 : 1);
    // PdG strips 7–10 days past ovulation, in the trying-to-conceive months.
    if (d >= TTC_FROM && info.rel != null && info.rel >= 7 && info.rel <= 10 && r.chance(0.8))
      m.progesteroneTest![date] = r.chance(0.94) ? "positive" : "indeterminate";
    // Pregnancy tests: a day or two before an expected period, while trying.
    if (d >= TTC_FROM && info.rel != null && (info.rel === 13 || info.rel === 14) && r.chance(0.6))
      m.pregnancyTest![date] = pregnant ? "positive" : "negative";
    if (posTestDay != null && (d === posTestDay || d === posTestDay + 2)) m.pregnancyTest![date] = "positive";
    // Sex: FAM months use protection in the fertile window; TTC months unprotected, timed.
    const fertile = info.rel != null && info.rel >= -6 && info.rel <= 1;
    const sexP = d >= TTC_FROM ? (fertile ? 0.5 : 0.15) : (fertile ? 0.12 : 0.22);
    if (r.chance(sexP) && !info.menses) m.sex![date] = d >= TTC_FROM ? "unprotected" : fertile ? "protected" : r.chance(0.8) ? "unprotected" : "unspecified";
    else if (fertile && d < TTC_FROM && r.chance(0.15)) m.sex![date] = "none";
    // Wearable sleep (charging nights missing), mood, energy.
    const sl = r.chance(0.92) ? sleepMinutes(r, 445, 45, isWeekend(start, d), info.toNext <= 3 ? 20 : 0) : null;
    if (sl != null) m.sleep![date] = sl;
    if (r.chance(0.8)) m.mood![date] = moodFor(r, info, badDay);
    if (r.chance(0.75)) m.energy![date] = energyFor(r, info, badDay, sl);
    // Medications: ibuprofen on painful days; folic acid daily once trying.
    if ((painVal ?? 0) >= 4 && r.chance(0.8)) pushTo(m.medications!, date, { code: MED.ibuprofen, status: "taken" });
    if (d >= TTC_FROM - 30) pushTo(m.medications!, date, { code: MED.folic, status: r.chance(0.93) ? "taken" : "not-taken" });
  }
  const intervals: Interval[] = [
    { kind: "fertility-awareness", start: dt(0), end: dt(TTC_FROM - 1) },
    { kind: "none", start: dt(TTC_FROM), end: dt(posTestDay != null && posTestDay < days ? posTestDay - 1 : days - 1) },
  ];
  if (posTestDay != null && posTestDay < days) intervals.push({ kind: "pregnant", start: dt(posTestDay), end: dt(days - 1) });
  m.intervals = intervals;
  m.source = { name: "FertilityApp (synthetic)", version: "3.2" };
  m.exportedAt = `${dt(days)}T08:15-05:00`;
  return m;
}

function copperIud(r: Rng, start: string, days: number): CycleLog {
  const m = emptyModel();
  const dt = (d: number) => addDays(start, d);
  const IUD = 100; // 2026-03-18 when start is 2025-12-08 (the guide's IUD_DATE)
  // Pre-insertion: regular 27–30 d, typical flow, pain 3–4. Post: heavier, longer, painful,
  // improving over the following months (Hubacher 2009).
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
  for (let d = 0; d < days; d++) {
    const info = tl[d];
    const date = dt(d);
    const post = d >= IUD;
    const badDay = 1 + Math.max(0, r.normal(0, 0.12));
    if (info.menses) {
      m.bleeding![date] = info.cycle!.flow[info.cd];
      const pk = info.cycle!.painPeak;
      const pain = Math.max(0, Math.round(pk - info.cd * (pk / 3.2)));
      if (pain > 0) m.pain![date] = pain;
      if (post && info.cd <= 1 && info.cycle!.flow[info.cd] === "heavy" && r.chance(0.6)) pushTo(m.symptoms!, date, SCT.clots);
      if (pain >= 6 && r.chance(0.85)) pushTo(m.medications!, date, { code: MED.ibuprofen, status: "taken" });
    } else {
      // Intermenstrual spotting after insertion; unlike heavy, painful menses it does not fade (Hubacher 2009).
      if (post && r.chance(0.03)) m.bleeding![date] = "spotting";
      else if (r.chance(0.62)) m.bleeding![date] = "no-bleeding";
    }
    pushTo(m.symptoms!, date, ...symptomsFor(r, info, rules, badDay));
    // Dyspareunia and sex logged occasionally after insertion (as in the guide's case).
    if (post && !info.menses && r.chance(0.05)) {
      m.sex![date] = "unspecified";
      if (r.chance(0.5)) { pushTo(m.symptoms!, date, SCT.dyspareunia); m.pain![date] = r.int(3, 5); }
    }
    // BBT for the first three cycles only, at a fixed reminder time.
    if (d < 85 && r.chance(0.55)) {
      m.bbt ??= { unit: "Cel", values: {} };
      m.bbt.values![date] = [{ value: quantize(bbtCelsius(r, info, { base: 36.4, rise: 0.32, noise: 0.06, d }), "Cel", 5), time: "06:45-05:00" }];
      if (info.rel != null && info.rel >= -4 && info.rel <= 1 && r.chance(0.5)) m.mucus![date] = info.rel < -1 ? "egg-white" : "creamy";
      if (info.rel === -1) m.ovulationTest![date] = "lh-surge";
    }
  }
  m.procedures = [{ kind: "iud-insertion", date: dt(IUD) }];
  m.patient = { family: "Rivera", given: ["Sam"], birthDate: "1994-02-09" }; // the guide's own synthetic example patient
  m.intervals = [{ kind: "condom", start: dt(0), end: dt(IUD - 1) }, { kind: "copper-iud", start: dt(IUD), end: dt(days - 1) }];
  return m;
}

function pcos(r: Rng, start: string, days: number): CycleLog {
  const m = emptyModel();
  const dt = (d: number) => addDays(start, d);
  // Oligomenorrhea: cycles 38–95 d, mostly anovulatory; one ovulatory cycle.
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
  const bbtFrom = 40, bbtTo = 110; // tried charting for ~10 weeks, then gave up
  for (let d = 0; d < days; d++) {
    const info = tl[d];
    const date = dt(d);
    let painVal: number | null = null;
    if (info.menses) {
      m.bleeding![date] = info.cycle!.flow[info.cd];
      if (r.chance(0.7)) { painVal = Math.round(r.clamp(info.cycle!.painPeak * (1 - info.cd / 4) + r.normal(0, 1), 0, 10)); m.pain![date] = painVal; }
    } else if (r.chance(0.12)) m.bleeding![date] = "no-bleeding";
    if (r.chance(0.3)) pushTo(m.symptoms!, date, ...symptomsFor(r, info, rules, 1));
    if (r.chance(0.01)) pushTo(m.symptoms!, date, SCT.hirsutism);
    if (d >= bbtFrom && d <= bbtTo && r.chance(0.7)) {
      m.bbt ??= { unit: "[degF]", values: {} };
      m.bbt.values![date] = quantize(bbtCelsius(r, info, { base: 36.45, rise: 0.35, noise: 0.09, d }), "[degF]", 1);
    }
    // LH strips during a long gap: elevated baseline LH gives repeated positives without ovulation.
    if (d >= 60 && d <= 150 && !info.menses && r.chance(0.45))
      m.ovulationTest![date] = info.rel != null ? ovulationTestFor(r, info, 1) : r.chance(0.3) ? "lh-surge" : r.chance(0.2) ? "indeterminate" : "negative";
    // Pregnancy tests when a period is "late" (cycle day 40+), negative.
    if (info.cycle && !info.menses && (info.cd === 40 || info.cd === 60) && r.chance(0.8)) m.pregnancyTest![date] = "negative";
    if (info.cycle && info.cd >= 45 && r.chance(0.02)) m.pregnancyTest![date] = "negative";
    if (d >= 200 && r.chance(0.92)) pushTo(m.medications!, date, { code: MED.metformin, status: "taken" });
    if ((painVal ?? 0) >= 5) pushTo(m.medications!, date, { code: MED.naproxen, status: "taken" });
    if (r.chance(0.08) && !info.menses) m.sex![date] = r.chance(0.7) ? "unprotected" : "protected";
  }
  // A condom failure logged as protected sex, then emergency contraception the next morning.
  m.sex![dt(175)] = "protected";
  m.procedures = [{ kind: "emergency-contraception", date: dt(176) }];
  m.conditions = [{ code: "237055002", status: "active", onset: "2019" }];
  m.answers = [{ question: "periods-per-year", date: dt(30), value: 5 }, { question: "usual-cycle-length", date: dt(30), value: "36-90" }];
  return m;
}

function minimal(r: Rng, start: string, days: number): CycleLog {
  const m = emptyModel();
  const dt = (d: number) => addDays(start, d);
  const cycles = buildCycles(r, days, -r.int(5, 20), () => ovulatory(r, { meanLen: 30, sdFollicular: 2.5, flow: FLOWS.typical, painPeak: 0 }));
  const tl = timeline(cycles, days);
  const gaps: [number, number][] = [[120, 165], [280, 296]]; // stopped using the app; one period unlogged
  for (let d = 0; d < days; d++) {
    if (gaps.some(([a, b]) => d >= a && d <= b)) continue;
    const info = tl[d];
    const date = dt(d);
    if (info.menses) { if (r.chance(0.9)) m.bleeding![date] = "bleeding"; }
    else if (info.cd === info.cycle!.flow.length && r.chance(0.6)) m.bleeding![date] = "no-bleeding"; // marks the period over
    else if (r.chance(0.03)) m.bleeding![date] = "no-bleeding";
  }
  return m;
}

function perimenopause(r: Rng, start: string, days: number): CycleLog {
  const m = emptyModel();
  const dt = (d: number) => addDays(start, d);
  // Early-to-late transition: alternating short and long cycles, one ≥60-day gap (STRAW+10).
  const plan = [23, 26, 41, 22, 55, 24, 68, 31, 46, 90];
  const cycles = buildCycles(r, days, -r.int(5, 15), (k) => {
    const length = plan[k % plan.length] + r.int(-2, 2);
    const flow = length <= 26 ? FLOWS.heavy : length > 50 ? FLOWS.veryHeavy : FLOWS.typicalLong;
    return { length, ovulation: length >= 24 && length <= 46 && r.chance(0.6) ? length - 14 : null, flow: jitterFlow(r, flow), painPeak: r.int(2, 5) };
  });
  const tl = timeline(cycles, days);
  for (let d = 0; d < days; d++) {
    const info = tl[d];
    const date = dt(d);
    const progress = d / days; // vasomotor symptoms rise through the year
    if (info.menses) {
      m.bleeding![date] = info.cycle!.flow[info.cd];
      if (info.cycle!.flow[info.cd] === "heavy" && r.chance(0.45)) pushTo(m.symptoms!, date, SCT.clots);
      if (r.chance(0.6)) m.pain![date] = Math.round(r.clamp(info.cycle!.painPeak * (1 - info.cd / 4) + r.normal(0, 1), 0, 10));
      if (info.cd <= 2 && info.cycle!.flow[info.cd] === "heavy" && r.chance(0.5)) pushTo(m.medications!, date, { code: MED.tranexamic, status: "taken" });
    } else if (r.chance(0.2)) m.bleeding![date] = "no-bleeding";
    else if (r.chance(0.01)) m.bleeding![date] = "spotting";
    const hot = r.chance(0.18 + 0.45 * progress);
    const sweats = r.chance(0.1 + 0.35 * progress);
    if (hot) pushTo(m.symptoms!, date, SCT.hotFlash);
    if (sweats) pushTo(m.symptoms!, date, SCT.nightSweats);
    if (r.chance(sweats ? 0.5 : 0.12)) pushTo(m.symptoms!, date, SCT.insomnia);
    if (r.chance(0.06 + (info.toNext <= 5 ? 0.25 : 0))) pushTo(m.symptoms!, date, SCT.moodSwings);
    if (r.chance(0.05)) pushTo(m.symptoms!, date, SCT.memory);
    if (r.chance(0.03)) pushTo(m.symptoms!, date, SCT.palpitations);
    if (r.chance(0.02 + 0.06 * progress)) pushTo(m.symptoms!, date, SCT.vaginalDryness);
    if (r.chance(0.04)) pushTo(m.symptoms!, date, SCT.jointPain);
    if (r.chance(0.06)) pushTo(m.symptoms!, date, SCT.anxiety);
    if (info.menses && info.cd <= 2 && r.chance(0.6)) pushTo(m.symptoms!, date, SCT.cramp);
    if (r.chance(0.94)) m.sleep![date] = sleepMinutes(r, 400, 50, isWeekend(start, d), sweats ? 55 : 0);
    if (r.chance(0.5)) m.mood![date] = moodFor(r, info, sweats ? 1.3 : 1, 4.5);
    if (r.chance(0.05)) pushTo(m.medications!, date, { code: MED.acetaminophen, status: "taken" });
    if (d >= 150 && r.chance(0.85)) pushTo(m.medications!, date, { code: MED.iron, status: "taken" });
  }
  m.conditions = [{ code: "161541000119104", status: "active", onset: "2025" }];
  return m;
}

function combinedPill(r: Rng, start: string, days: number): CycleLog {
  const m = emptyModel();
  const dt = (d: number) => addDays(start, d);
  // 21 active + 7 hormone-free days. The withdrawal bleed starts on pill-free day 3–5
  // (day 4 most often) and lasts about 4–5 days, lighter than a natural period; a missed
  // pill is followed by a few days of breakthrough spotting.
  const packStart = -r.int(0, 6);
  const bleed = new Map<number, Bleeding>();
  for (let p = packStart; p < days; p += 28) {
    const startOff = r.pick([2, 3, 3, 3, 4]); // 0-based offset into the 7-day break
    const flow = jitterFlow(r, FLOWS.withdrawal);
    flow.forEach((f, i) => bleed.set(p + 21 + startOff + i, f));
  }
  const missed = new Set<number>();
  for (let k = 0; k < 4; k++) missed.add(r.int(20, days - 30));
  let bt = -1; // breakthrough spotting after a missed pill
  for (let d = 0; d < days; d++) {
    const date = dt(d);
    const pd = (((d - packStart) % 28) + 28) % 28; // pill day 0..27
    const active = pd < 21;
    if (active) {
      if (missed.has(d)) { m.pill![date] = "missed"; bt = d + r.int(2, 4); }
      else if (r.chance(0.97)) m.pill![date] = "taken";
    }
    const wf = bleed.get(d);
    if (wf != null && r.chance(0.93)) {
      m.bleeding![date] = wf;
      const first = !bleed.has(d - 1);
      if (first && r.chance(0.4)) m.pain![date] = r.int(1, 3);
      if (first && r.chance(0.35)) pushTo(m.symptoms!, date, SCT.cramp);
    } else if (wf == null && bt >= 0 && d >= bt && d < bt + 2) {
      m.bleeding![date] = "spotting";
    } else if (wf == null && r.chance(0.05)) m.bleeding![date] = "no-bleeding";
    if (r.chance(0.04)) pushTo(m.symptoms!, date, SCT.headache);
    else if (!active && r.chance(0.12)) pushTo(m.symptoms!, date, SCT.headache);
    if (r.chance(0.03)) pushTo(m.symptoms!, date, SCT.nausea);
    if (r.chance(0.12)) m.sex![date] = r.chance(0.85) ? "unprotected" : "protected";
    if (r.chance(0.35)) m.mood![date] = moodFor(r, { cycle: null, cd: 0, toNext: 99, rel: null, menses: false }, 1);
  }
  m.intervals = [{ kind: "combined-pill", start: dt(0), end: dt(days - 1) }];
  return m;
}

function nearEmpty(r: Rng, start: string, days: number): CycleLog {
  const m = emptyModel();
  const dt = (d: number) => addDays(start, d);
  // Postpartum, breastfeeding; periods return around day 260 and only that bleed is logged.
  const first = 255 + r.int(0, 15);
  m.bleeding![dt(first)] = "light";
  m.bleeding![dt(first + 1)] = "moderate";
  m.bleeding![dt(first + 2)] = "light";
  m.intervals = [
    { kind: "lactating", start: dt(0), end: dt(300) },
    { kind: "lactational-amenorrhea", start: dt(0), end: dt(170) },
  ];
  return m;
}

/* ---- personas outside the built-in vocabulary ---------------------- */

const APP = "https://flowly.invalid/fhir/CodeSystem/flowly"; // reserved TLD (RFC 2606); example.org URLs are a validator error
const DIARY = "https://diary.invalid/codes";
const RXN = "http://www.nlm.nih.gov/research/umls/rxnorm";
const SEVERITY = ["255604002", "6736007", "24484000"]; // SNOMED CT Mild, Moderate severity, Severe

/**
 * (h) An app with its own scales and concepts: 5-level energy, multi-select
 * emotions, symptom severity per symptom, cervix position, wrist-temperature
 * deviation, RxNorm-coded medications, app-local symptoms, a diaphragm
 * (contraception answer outside the built-in kinds), and minute-precision sleep.
 */
function ownVocabulary(r: Rng, start: string, days: number): CycleLog {
  const m = emptyModel();
  const dt = (d: number) => addDays(start, d);
  const cycles = buildCycles(r, days, -r.int(3, 12), () => ovulatory(r, { meanLen: 30, sdFollicular: 2.4, flow: FLOWS.typical, painPeak: 6 }));
  const tl = timeline(cycles, days);
  const energy = { code: `${APP}|energy`, shape: "coded" as const, values: {} as Record<string, string[]> };
  const EMO = ["happy", "calm", "energetic", "anxious", "irritated", "sad", "sensitive", "overwhelmed"];
  const emotions = { code: `${APP}|emotions`, shape: "coded" as const, values: {} as Record<string, string[]> };
  const crampSev = { code: "431416001", shape: "coded" as const, values: {} as Record<string, string[]> };
  const headSev = { code: "25064002", shape: "coded" as const, values: {} as Record<string, string[]> };
  const cervix = { code: `${APP}|cervix-position`, shape: "coded" as const, values: {} as Record<string, string[]> };
  const wrist = { kind: "deviation" as const, unit: "Cel" as const, values: {} as Record<string, number> };
  for (let d = 0; d < days; d++) {
    const info = tl[d];
    const date = dt(d);
    const pre = info.cycle != null && info.toNext <= 5;
    if (info.menses) m.bleeding![date] = info.cycle!.flow[info.cd];
    else if (r.chance(0.5)) m.bleeding![date] = "flow-none";
    // symptoms: built-in, SNOMED escapes, and an app-local concept
    if (info.menses && info.cd <= 2 && r.chance(0.85)) {
      pushTo(m.symptoms!, date, SCT.cramp);
      crampSev.values[date] = [SEVERITY[Math.min(2, Math.max(0, 2 - info.cd + (r.chance(0.3) ? -1 : 0)))]];
    }
    if ((pre || info.cd === 0) && r.chance(0.3)) { pushTo(m.symptoms!, date, SCT.headache); headSev.values[date] = [r.pick(SEVERITY.slice(0, 2))]; }
    if (pre && r.chance(0.35)) pushTo(m.symptoms!, date, `${APP}|brain-fog`);
    if (r.chance(0.04)) pushTo(m.symptoms!, date, "68962001"); // muscle pain
    if (info.menses && r.chance(0.1)) pushTo(m.symptoms!, date, "422400008"); // vomiting
    if (pre && r.chance(0.5)) pushTo(m.symptoms!, date, SCT.bloating);
    // 5-level energy and emotion multi-select, most days
    if (r.chance(0.8)) {
      const lvl = Math.round(Math.min(5, Math.max(1, 3.4 + r.normal(0, 0.8) - (pre ? 0.9 : 0) - (info.menses && info.cd <= 1 ? 1 : 0))));
      energy.values[date] = [`${APP}|energy-${lvl}`];
      const picks = new Set<string>();
      for (let k = r.int(1, 3); k > 0; k--) picks.add(r.pick(pre ? EMO.slice(3) : EMO.slice(0, 5)));
      emotions.values[date] = [...picks].map((e) => `${APP}|emotion-${e}`);
    }
    if (!info.menses && r.chance(0.4)) cervix.values[date] = [`${APP}|cervix-${info.rel != null && Math.abs(info.rel) <= 2 ? "high" : r.chance(0.6) ? "low" : "medium"}`];
    if (r.chance(0.9)) wrist.values[date] = fromHundredths(Math.round((info.rel != null && info.rel > 1 ? 0.3 : -0.1) * 100 + r.normal(0, 12)));
    if (r.chance(0.93)) m.sleep![date] = Math.round(r.clamp(r.normal(440, 40), 200, 640)); // minute precision
    if (r.chance(0.12) && !info.menses) m.sex![date] = r.chance(0.2) ? `${APP}|sex-solo` : "protected";
    if (crampSev.values[date]?.length && crampSev.values[date][0] !== SEVERITY[0]) pushTo(m.medications!, date, { code: `${RXN}|197805`, status: r.chance(0.9) ? "taken" : "not-taken" }); // ibuprofen 400 MG
    if (headSev.values[date]?.length && r.chance(0.6)) pushTo(m.medications!, date, { code: `${RXN}|849574`, status: "taken" }); // naproxen sodium 220 MG
  }
  m.custom = [energy, emotions, crampSev, headSev, cervix];
  m.skinTemp = wrist;
  m.patient = { family: "Testperson", given: ["Jordan", "Lee"], birthDate: "1988-11" }; // synthetic; month-precision birth date
  m.intervals = [{ code: "http://loinc.org|8659-5", value: "http://loinc.org|LA27913-5", start: dt(0), end: dt(days - 1) }]; // diaphragm or cervical cap
  const labels: Record<string, string> = {
    [`${APP}|energy`]: "Energy (5-point)", [`${APP}|emotions`]: "Emotions", [`${APP}|cervix-position`]: "Cervix position",
    [`${APP}|brain-fog`]: "Brain fog",
    [`${APP}|sex-solo`]: "Solo sex / masturbation",
    [`${APP}|cervix-low`]: "Low", [`${APP}|cervix-medium`]: "Medium", [`${APP}|cervix-high`]: "High",
  };
  ["drained", "low", "ok", "good", "great"].forEach((w, i) => (labels[`${APP}|energy-${i + 1}`] = `${i + 1} of 5 (${w})`));
  for (const e of EMO) labels[`${APP}|emotion-${e}`] = e[0].toUpperCase() + e.slice(1);
  m.labels = labels;
  return m;
}

/**
 * (i) A migraine and wellness diary on the same card: mostly custom series
 * (migraine yes/no every day, triggers, caffeine, steps, resting heart rate),
 * the built-in pain score and sleep, RxNorm medications with a daily
 * supplement and explicit missed doses, and only Layer 0 bleeding on period days.
 */
function wellnessDiary(r: Rng, start: string, days: number): CycleLog {
  const m = emptyModel();
  const dt = (d: number) => addDays(start, d);
  const cycles = buildCycles(r, days, -r.int(3, 20), () => ovulatory(r, { meanLen: 29, sdFollicular: 2, flow: FLOWS.typical, painPeak: 0 }));
  const tl = timeline(cycles, days);
  const migraine = { code: "37796009", shape: "boolean" as const, values: {} as Record<string, boolean> };
  const triggers = { code: `${DIARY}|migraine-triggers`, shape: "coded" as const, values: {} as Record<string, string[]> };
  const caffeine = { code: `${DIARY}|caffeine`, shape: "quantity" as const, unit: "mg", values: {} as Record<string, number> };
  const steps = { code: "http://loinc.org|41950-7", shape: "quantity" as const, unit: "/d", values: {} as Record<string, number> };
  // not LOINC 40443-4: the validator applies the R4 heart-rate vital-signs profile to it
  const rhr = { code: `${DIARY}|resting-heart-rate`, shape: "quantity" as const, unit: "/min", values: {} as Record<string, number> };
  for (let d = 0; d < days; d++) {
    const info = tl[d];
    const date = dt(d);
    if (info.menses && info.cd <= 2 && r.chance(0.8)) m.bleeding![date] = "bleeding"; // logs only the start of each period
    const menstrual = info.cycle != null && (info.cd <= 1 || info.toNext <= 2);
    const attack = r.chance(menstrual ? 0.45 : 0.09);
    if (r.chance(0.9)) migraine.values[date] = attack;
    if (attack) {
      m.pain![date] = r.int(4, 9);
      const t = new Set<string>();
      if (menstrual) t.add("menses");
      for (let k = r.int(0, 2); k > 0; k--) t.add(r.pick(["stress", "poor-sleep", "alcohol", "weather", "skipped-meal", "screen-time"]));
      if (t.size) triggers.values[date] = [...t].map((x) => `${DIARY}|trigger-${x}`);
      if (r.chance(0.85)) pushTo(m.medications!, date, { code: `${RXN}|313161`, status: "taken" }); // sumatriptan 50 MG
    }
    if (r.chance(0.85)) pushTo(m.medications!, date, { code: `${RXN}|198741`, status: r.chance(0.9) ? "taken" : "not-taken" }); // magnesium oxide 400 MG
    if (d >= 120) pushTo(m.medications!, date, { code: `${RXN}|1368932`, status: r.chance(0.92) ? "taken" : "not-taken" }); // riboflavin 400 MG
    if (r.chance(0.8)) caffeine.values[date] = Math.round(r.clamp(r.normal(180, 70), 0, 500) / 5) * 5;
    if (r.chance(0.95)) steps.values[date] = Math.round(r.clamp(r.normal(isWeekend(start, d) ? 6500 : 8800, 2500), 400, 25000));
    if (r.chance(0.95)) rhr.values[date] = Math.round(r.normal(info.rel != null && info.rel > 0 ? 64 : 61, 2));
    if (r.chance(0.95)) m.sleep![date] = Math.round(r.clamp(r.normal(430, 45), 200, 620));
  }
  m.custom = [migraine, triggers, caffeine, steps, rhr];
  m.labels = {
    [`${DIARY}|migraine-triggers`]: "Suspected migraine triggers", [`${DIARY}|caffeine`]: "Caffeine intake", [`${DIARY}|resting-heart-rate`]: "Resting heart rate",
    ...Object.fromEntries(["menses", "stress", "poor-sleep", "alcohol", "weather", "skipped-meal", "screen-time"].map((x) => [`${DIARY}|trigger-${x}`, x[0].toUpperCase() + x.slice(1).replace("-", " ")])),
  };
  return m;
}

/* ---- personas for the clinical-context features -------------------- */

/**
 * (j) A calendar is all the person has: bleeding days imported from a Google
 * Calendar-style export (import-ics.ts) with no explicit negatives, plus two
 * screening answers and a birth year.
 */
function calendarOnly(_r: Rng, start: string, days: number): CycleLog {
  const { model } = importIcs(CALENDAR_YEAR_ICS, { window: { start, days } });
  // Bridge while import-ics.ts is migrated in Wave 2: convert any integer day keys to calendar dates.
  const bleeding: Record<string, Bleeding> = {};
  for (const [k, v] of Object.entries((model as any).bleeding ?? {})) {
    if (v == null) continue;
    bleeding[/^\d+$/.test(k) ? addDays(start, +k) : k] = v as Bleeding;
  }
  const out = emptyModel();
  out.bleeding = bleeding;
  out.answers = [{ question: "usual-cycle-length", date: start, value: "26-32" }, { question: "periods-per-year", date: start, value: 12 }];
  out.patient = { birthDate: "1995" };
  out.source = { name: "Google Calendar" };
  out.exportedAt = "2026-12-31T12:00-06:00";
  return out;
}

/**
 * (k) Heavy menstrual bleeding measured with a smart cup: fluid volume per day
 * (whole mL), clots, fatigue, fibroids and iron-deficiency anaemia reported,
 * tranexamic acid on heavy days, daily iron; a myomectomy part-way through the
 * window after which bleeding and volumes fall.
 */
function smartCupHmb(r: Rng, start: string, days: number): CycleLog {
  const m = emptyModel();
  const dt = (d: number) => addDays(start, d);
  const MYO = 196;
  const cycles = buildCycles(r, days, -r.int(5, 12), (_k, s) => ovulatory(r, { meanLen: 28, sdFollicular: 1.4, flow: s < MYO ? FLOWS.veryHeavy : FLOWS.typicalLong, painPeak: s < MYO ? 7 : 4 }));
  const tl = timeline(cycles, days);
  const before = [38, 62, 55, 34, 18, 9, 5, 3], after = [22, 30, 20, 10, 5, 3, 2];
  for (let d = 0; d < days; d++) {
    const info = tl[d];
    const date = dt(d);
    const pre = d < MYO;
    if (info.menses) {
      const f = info.cycle!.flow[info.cd];
      m.bleeding![date] = f;
      const base = (pre ? before : after)[info.cd] ?? 2;
      if (r.chance(0.9)) m.volume![date] = Math.max(0, Math.round(base * (0.8 + 0.4 * r.next())));
      if (info.cd <= 2 && f === "heavy" && r.chance(0.7)) pushTo(m.symptoms!, date, SCT.clots);
      if (info.cd <= 3 && r.chance(0.6)) pushTo(m.symptoms!, date, SCT.fatigue);
      if (info.cd <= 2) m.pain![date] = Math.round(r.clamp(info.cycle!.painPeak - info.cd * 2 + r.normal(0, 1), 0, 10));
      if (pre && info.cd <= 2 && r.chance(0.9)) pushTo(m.medications!, date, { code: MED.tranexamic, status: "taken" });
    } else if (r.chance(0.4)) m.bleeding![date] = "no-bleeding";
    if (r.chance(0.85)) pushTo(m.medications!, date, { code: MED.iron, status: r.chance(0.92) ? "taken" : "not-taken" });
    if (!info.menses && r.chance(0.12)) pushTo(m.symptoms!, date, SCT.fatigue);
  }
  m.conditions = [{ code: "95315005", status: "active", onset: "2023" }, { code: "87522002", status: "active", onset: "2025-11" }];
  m.procedures = [{ kind: "myomectomy", date: dt(MYO) }];
  m.answers = [{ question: "periods-per-year", date: dt(0), value: 13 }, { question: "usual-cycle-length", date: dt(0), value: "26-32" }];
  m.source = { name: "SmartCup (synthetic)", version: "1.4" };
  return m;
}

/**
 * (l) Wearable-centric: nightly skin temperature deviation from a ring (biphasic,
 * +0.3–0.4 °C luteal rise), minute-precision sleep, and light manual logging
 * (bleeding days without flow detail, occasional cramps).
 */
function wearable(r: Rng, start: string, days: number): CycleLog {
  const m = emptyModel();
  const dt = (d: number) => addDays(start, d);
  const cycles = buildCycles(r, days, -r.int(3, 20), () => ovulatory(r, { meanLen: 30, sdFollicular: 2.2, flow: FLOWS.typical, painPeak: 4 }));
  const tl = timeline(cycles, days);
  const values: Record<string, number> = {};
  let drift = 0;
  for (let d = 0; d < days; d++) {
    const info = tl[d];
    const date = dt(d);
    drift = r.clamp(drift + r.normal(0, 0.01), -0.1, 0.1);
    const luteal = info.rel != null && info.rel >= 2 && info.toNext > 1 ? 0.33 : info.rel === 1 ? 0.15 : 0;
    if (r.chance(0.93)) values[date] = fromHundredths(Math.round((-0.12 + luteal + drift + r.normal(0, 0.08)) * 100));
    if (r.chance(0.94)) m.sleep![date] = Math.round(r.clamp(r.normal(isWeekend(start, d) ? 470 : 425, 40), 200, 640));
    if (info.menses && r.chance(0.85)) m.bleeding![date] = "bleeding";
    if (info.menses && info.cd <= 1 && r.chance(0.5)) pushTo(m.symptoms!, date, SCT.cramp);
  }
  m.skinTemp = { kind: "deviation", unit: "Cel", values };
  m.source = { name: "RingApp (synthetic)", version: "5.1" };
  return m;
}

/**
 * (m) After an endometrial ablation (2023, before the window) with the ovaries
 * intact: no menstrual bleeding (rare spotting), but ovarian cycles continue —
 * biphasic BBT, cyclic breast tenderness, bloating and mood. Adenomyosis reported
 * as resolved. The person states they logged bleeding completely all year.
 */
function postAblation(r: Rng, start: string, days: number): CycleLog {
  const m = emptyModel();
  const dt = (d: number) => addDays(start, d);
  const cycles = buildCycles(r, days, -r.int(3, 20), () => ovulatory(r, { meanLen: 28, sdFollicular: 1.8, flow: ["spotting"], painPeak: 0 }));
  const tl = timeline(cycles, days);
  for (let d = 0; d < days; d++) {
    const info = tl[d];
    const date = dt(d);
    if (info.menses && r.chance(0.25)) m.bleeding![date] = "spotting";
    else if (r.chance(0.15)) m.bleeding![date] = "no-bleeding";
    const pre = info.cycle != null && info.toNext <= 6;
    if (pre && r.chance(0.55)) pushTo(m.symptoms!, date, SCT.breastTender);
    if (pre && r.chance(0.45)) pushTo(m.symptoms!, date, SCT.bloating);
    if (pre && r.chance(0.3)) pushTo(m.symptoms!, date, SCT.irritable);
    if (info.rel != null && Math.abs(info.rel) <= 0 && r.chance(0.4)) pushTo(m.symptoms!, date, SCT.ovulationPain);
    if (r.chance(0.8)) {
      m.bbt ??= { unit: "Cel", values: {} };
      m.bbt.values![date] = quantize(bbtCelsius(r, info, { base: 36.38, rise: 0.36, noise: 0.07, d }), "Cel", 1);
    }
    if (r.chance(0.4)) m.mood![date] = moodFor(r, info, 1 + (pre ? 0.15 : 0));
  }
  m.procedures = [{ kind: "endometrial-ablation", date: "2023-05" }];
  m.conditions = [{ code: "784314006", status: "resolved", onset: "2021" }];
  m.answers = [{ question: "periods-per-year", date: dt(10), value: 0 }, { question: "period-in-last-year", date: dt(10), value: "no" }];
  m.patient = { birthDate: "1984" };
  return m;
}

/**
 * (n) Hypertension follow-up alongside ordinary cycle tracking: a home cuff
 * three or four times a week (blood pressure, 85354-9, as a reading with
 * systolic and diastolic components), resting heart rate most mornings, weight
 * once a week, and a daily antihypertensive. Readings fall over the year as the
 * treatment takes effect; heart rate is a little higher in the luteal phase.
 */
function vitalsFollowUp(r: Rng, start: string, days: number): CycleLog {
  const m = emptyModel();
  const dt = (d: number) => addDays(start, d);
  const cycles = buildCycles(r, days, -r.int(2, 10), () => ovulatory(r, { meanLen: 28, sdFollicular: 2.5, flow: FLOWS.typical, painPeak: 4 }));
  const tl = timeline(cycles, days);
  const LOINC = "http://loinc.org";
  const bp = { code: `${LOINC}|85354-9`, shape: "components" as const,
    components: [{ code: `${LOINC}|8480-6`, shape: "quantity" as const, unit: "mm[Hg]" }, { code: `${LOINC}|8462-4`, shape: "quantity" as const, unit: "mm[Hg]" }],
    values: {} as Record<string, (number | null)[]> };
  const hr = { code: `${LOINC}|8867-4`, shape: "quantity" as const, unit: "/min", values: {} as Record<string, number> };
  const weight = { code: `${LOINC}|29463-7`, shape: "quantity" as const, unit: "kg", values: {} as Record<string, number> };
  for (let d = 0; d < days; d++) {
    const info = tl[d];
    const date = dt(d);
    const t = d / days; // treatment effect over the year
    if (info.menses) m.bleeding![date] = info.cycle!.flow[info.cd];
    if (info.menses && info.cd <= 1 && r.chance(0.6)) m.pain![date] = r.int(2, 6);
    if (info.menses && info.cd <= 1 && r.chance(0.5)) pushTo(m.symptoms!, date, SCT.cramp);
    if (r.chance(0.9)) pushTo(m.medications!, date, { code: "http://www.nlm.nih.gov/research/umls/rxnorm|314076", status: r.chance(0.95) ? "taken" : "not-taken" }); // lisinopril 10 MG
    const luteal = info.rel != null && info.rel > 1 ? 2 : 0;
    if (r.chance(0.85)) hr.values[date] = Math.round(76 - 6 * t + luteal + r.normal(0, 3));
    if (weekday(start, d) === 1 && r.chance(0.9)) weight.values[date] = fromDecimalParts(Math.round((79.2 - 2.5 * t + r.normal(0, 0.4)) * 10), 1);
    if (r.chance(0.5)) {
      const shared = r.normal(0, 6);
      const sys = Math.round(146 - 16 * t + shared + r.normal(0, 4)), dia = Math.round(94 - 10 * t + 0.6 * shared + r.normal(0, 3));
      bp.values[date] = [sys, dia];
    }
  }
  m.custom = [bp, hr, weight];
  m.conditions = [{ code: "59621000", status: "active", onset: "2025-09" }]; // essential hypertension
  m.source = { name: "BP & Cycle (synthetic)", version: "2.0" };
  return m;
}

/**
 * (o) An app that stores the time of every entry (the times are local, with the
 * UTC offset of the day). The person lives in New York (-05:00, -04:00 from
 * 8 March to 31 October 2026) and spends ten days in Lisbon in June (+01:00).
 * BBT on waking, earlier on weekdays than at weekends; ovulation tests in the
 * afternoon; mood, energy, pain and symptoms in an evening check-in; bleeding
 * whenever the app is opened that day; ibuprofen when taken; sex late in the
 * evening. A digital pregnancy-test reader syncs its result with seconds; the
 * onboarding questionnaire and the removal of a hormonal IUD carry their times.
 */
function timestamped(r: Rng, start: string, days: number): CycleLog {
  const m: any = emptyModel();
  const dt = (d: number) => addDays(start, d);
  const cycles = buildCycles(r, days, -r.int(4, 18), () => ovulatory(r, { meanLen: 28, sdFollicular: 2.4, flow: FLOWS.typical, painPeak: 5 }));
  const tl = timeline(cycles, days);
  const pad = (x: number) => String(x).padStart(2, "0");
  /** the local time on day d of minute `min` (and second `sec`), with the day's offset */
  const tod = (d: number, min: number, sec = 0) => {
    const date = dt(d);
    const off = date >= "2026-06-12" && date <= "2026-06-21" ? "+01:00" : date >= "2026-03-08" && date <= "2026-10-31" ? "-04:00" : "-05:00";
    const mm = Math.round(r.clamp(min, 0, 1439));
    return `${pad(Math.floor(mm / 60))}:${pad(mm % 60)}${sec ? ":" + pad(sec) : ""}${off}`;
  };
  /** adds a timed entry to series `map` on `date` (a set series holds one item per entry) */
  const add = (map: Record<string, any>, date: string, value: unknown, time: string) => {
    if (!Array.isArray(map[date]) || !map[date].length || !("value" in map[date][0])) map[date] = [];
    map[date].push({ value, time });
  };
  const rules: SymptomRule[] = [
    { id: SCT.cramp, p: menses(3, 0.85) }, { id: SCT.fatigue, p: (i) => menses(2, 0.5)(i) + pms(1, 3, 0.3)(i) },
    { id: SCT.bloating, p: (i) => pms(1, 5, 0.45)(i) + menses(2, 0.3)(i) }, { id: SCT.breastTender, p: pms(1, 7, 0.5) },
    { id: SCT.headache, p: (i) => pms(1, 2, 0.25)(i) + 0.03 }, { id: SCT.ovulationPain, p: ovul(0.4) },
  ];
  for (let d = 0; d < days; d++) {
    const info = tl[d], weekend = isWeekend(start, d), date = dt(d);
    const checkIn = r.chance(0.82) ? r.normal(weekend ? 1320 : 1290, 35) : null; // evening check-in, most days
    if (r.chance(0.8)) {
      m.bbt ??= { unit: "Cel", values: {} };
      add(m.bbt.values, date, quantize(bbtCelsius(r, info, { base: 36.4, rise: 0.35, noise: 0.08, d }), "Cel", 1), tod(d, weekend ? r.normal(480, 30) : r.normal(385, 8)));
    }
    if (info.menses) {
      const flow = info.cycle!.flow[info.cd];
      // the first day: spotting noticed in the morning, the day's flow logged in the evening
      if (info.cd === 0 && flow !== "spotting" && r.chance(0.6)) { add(m.bleeding, date, "spotting", tod(d, r.normal(450, 40))); add(m.bleeding, date, flow, tod(d, r.normal(1200, 60))); }
      else add(m.bleeding, date, flow, tod(d, r.chance(0.6) ? r.normal(450, 40) : r.int(420, 1380)));
    }
    // symptoms at the time each was noticed: cramps in the morning and again in the evening on heavy days,
    // a headache in the afternoon, the rest at the evening check-in
    for (const id of symptomsFor(r, info, rules, 1)) {
      if (id === SCT.cramp) { add(m.symptoms, date, id, tod(d, r.normal(500, 50))); if (info.cd <= 1 && r.chance(0.5)) add(m.symptoms, date, id, tod(d, r.normal(1260, 60))); }
      else if (id === SCT.headache) add(m.symptoms, date, id, tod(d, r.normal(900, 120)));
      else if (checkIn != null) add(m.symptoms, date, id, tod(d, checkIn + r.int(0, 2)));
    }
    if (checkIn != null) {
      add(m.mood, date, moodFor(r, info, 1), tod(d, checkIn));
      if (r.chance(0.6)) add(m.energy, date, r.pick(["low", "high", "high", "energized"] as const), tod(d, checkIn));
    }
    // pain in the first days of a period: in the morning, and at the check-in
    if (info.menses && info.cd <= 2) {
      const peak = info.cycle!.painPeak * (1 - info.cd / 3);
      if (r.chance(0.7)) add(m.pain, date, Math.round(r.clamp(peak + 1 + r.normal(0, 1), 0, 10)), tod(d, r.normal(500, 50)));
      if (checkIn != null) add(m.pain, date, Math.round(r.clamp(peak + r.normal(0, 1), 0, 10)), tod(d, checkIn));
    }
    if (info.rel != null && info.cd >= 8 && info.rel <= 0 && r.chance(0.85)) add(m.ovulationTest, date, ovulationTestFor(r, info, 1), tod(d, r.normal(900, 45)));
    if (info.menses && info.cd <= 1 && r.chance(0.7)) {
      add(m.medications, date, { code: MED.ibuprofen, status: "taken" }, tod(d, r.normal(540, 60)));
      if (r.chance(0.5)) add(m.medications, date, { code: MED.ibuprofen, status: "taken" }, tod(d, r.normal(1200, 60)));
    }
    if (r.chance(info.rel != null && info.rel >= -4 && info.rel <= 0 ? 0.3 : 0.1)) add(m.sex, date, r.pick(["protected", "unprotected"] as const), tod(d, r.normal(1370, 30)));
  }
  // a pregnancy test after a late period, synced from a digital reader with seconds
  const late = cycles.find((c) => c.start > 200 && c.start < days - 5);
  if (late) add(m.pregnancyTest, dt(late.start - 1), "negative", tod(late.start - 1, 412, 37));
  m.answers = [{ question: "age-at-menarche", date: dt(0), value: 12, time: "20:41-05:00" }, { question: "usual-cycle-length", date: dt(0), value: "26-32", time: "20:42-05:00" }];
  // a hormonal IUD removed in the third week, at a clinic appointment
  m.intervals = [{ kind: "hormonal-iud", start: dt(0), end: dt(16) }];
  m.procedures = [{ kind: "iud-removal", date: dt(17), time: "10:30-05:00" }, { kind: "iud-insertion", date: "2021-04" }];
  m.source = { name: "Daylog (synthetic)", version: "4.0" };
  m.exportedAt = `${dt(days)}T20:45:12-05:00`;
  return m;
}

/**
 * (p) Home blood pressure twice a day: a variant of (n) for a person told to measure
 * morning and evening. A morning reading (about 07:10) on most days and an evening
 * one (about 21:30) on most of those, a little lower; resting heart rate with the
 * morning reading; weight on Mondays; a daily antihypertensive taken in the morning.
 */
function bpTwiceDaily(r: Rng, start: string, days: number): CycleLog {
  const m: any = emptyModel();
  const dt = (d: number) => addDays(start, d);
  const cycles = buildCycles(r, days, -r.int(2, 10), () => ovulatory(r, { meanLen: 29, sdFollicular: 2.5, flow: FLOWS.typical, painPeak: 4 }));
  const tl = timeline(cycles, days);
  const LOINC = "http://loinc.org";
  const pad = (x: number) => String(x).padStart(2, "0");
  const tod = (d: number, min: number) => {
    const date = dt(d), mm = Math.round(r.clamp(min, 0, 1439));
    return `${pad(Math.floor(mm / 60))}:${pad(mm % 60)}${date >= "2026-03-08" && date <= "2026-10-31" ? "-07:00" : "-08:00"}`;
  };
  const bp = { code: `${LOINC}|85354-9`, shape: "components" as const,
    components: [{ code: `${LOINC}|8480-6`, shape: "quantity" as const, unit: "mm[Hg]" }, { code: `${LOINC}|8462-4`, shape: "quantity" as const, unit: "mm[Hg]" }],
    values: {} as Record<string, any> };
  const hr = { code: `${LOINC}|8867-4`, shape: "quantity" as const, unit: "/min", values: {} as Record<string, any> };
  for (let d = 0; d < days; d++) {
    const info = tl[d];
    const date = dt(d);
    const t = d / days;
    if (info.menses) m.bleeding[date] = info.cycle!.flow[info.cd];
    if (info.menses && info.cd <= 1 && r.chance(0.5)) pushTo(m.symptoms, date, SCT.cramp);
    if (r.chance(0.92)) m.medications[date] = [{ value: { code: "http://www.nlm.nih.gov/research/umls/rxnorm|314076", status: r.chance(0.96) ? "taken" : "not-taken" }, time: tod(d, r.normal(445, 15)) }];
    if (r.chance(0.85)) {
      const morning = tod(d, r.normal(430, 12));
      const shared = r.normal(0, 6);
      const reading = (drop: number) => [Math.round(144 - 14 * t - drop + shared + r.normal(0, 4)), Math.round(92 - 9 * t - 0.6 * drop + 0.6 * shared + r.normal(0, 3))];
      const entries: any[] = [{ value: reading(0), time: morning }];
      if (r.chance(0.75)) entries.push({ value: reading(6), time: tod(d, r.normal(1290, 25)) });
      bp.values[date] = entries;
      hr.values[date] = [{ value: Math.round(74 - 5 * t + (info.rel != null && info.rel > 1 ? 2 : 0) + r.normal(0, 3)), time: morning }];
    }
  }
  m.custom = [bp, hr];
  m.conditions = [{ code: "59621000", status: "active", onset: "2025-11" }];
  m.source = { name: "BP & Cycle (synthetic)", version: "2.1" };
  return m;
}

/**
 * (q) Endometriosis and heavy menstrual bleeding with exact medication doses:
 * daily magnesium 400 mg with occasional missed doses, elemental iron 32.5 mg,
 * ibuprofen 400 mg or 600 mg on painful days (often twice daily with times),
 * tranexamic acid 1300 mg on heavy bleeding days, and nightly absolute skin
 * temperature with occasional disturbed/excluded readings.
 */
function medDoses(r: Rng, start: string, days: number): CycleLog {
  const m: any = emptyModel();
  const dt = (d: number) => addDays(start, d);
  const cycles = buildCycles(r, days, -r.int(3, 12), () => ovulatory(r, { meanLen: 28, sdFollicular: 2.0, flow: FLOWS.heavy, painPeak: 8 }));
  const tl = timeline(cycles, days);
  const pad = (x: number) => String(x).padStart(2, "0");
  const tod = (min: number) => {
    const mm = Math.round(r.clamp(min, 0, 1439));
    return `${pad(Math.floor(mm / 60))}:${pad(mm % 60)}-05:00`;
  };
  const MAGNESIUM = `${RXN}|198741`;
  const skinValues: Record<string, TempDay> = {};
  for (let d = 0; d < days; d++) {
    const info = tl[d];
    const date = dt(d);
    let painVal = 0;
    if (info.menses) {
      m.bleeding[date] = info.cycle!.flow[info.cd];
      painVal = Math.round(r.clamp(info.cycle!.painPeak * (1 - info.cd / 5) + r.normal(0, 0.8), 1, 10));
      m.pain[date] = painVal;
      if (info.cd <= 2 && r.chance(0.8)) pushTo(m.symptoms, date, SCT.cramp);
      if (info.cd <= 1 && r.chance(0.5)) pushTo(m.symptoms, date, SCT.pelvicPain);
    } else if (r.chance(0.1)) {
      m.bleeding[date] = "no-bleeding";
    }
    // Medications with exact doses
    const entries: any[] = [];
    if (d >= 30 && r.chance(0.95)) {
      const taken = r.chance(0.96);
      entries.push({ value: { code: MAGNESIUM, status: taken ? "taken" : "not-taken", dose: { value: 400, unit: "mg" } }, time: tod(r.normal(480, 15)) });
    }
    if (d % 2 === 0 && r.chance(0.85)) {
      entries.push({ value: { code: MED.iron, status: "taken", dose: { value: 32.5, unit: "mg" } }, time: tod(r.normal(510, 20)) });
    }
    if (info.menses && info.cycle!.flow[info.cd] === "heavy" && r.chance(0.85)) {
      entries.push({ value: { code: MED.tranexamic, status: "taken", dose: { value: 1300, unit: "mg" } }, time: tod(r.normal(500, 25)) });
      if (r.chance(0.6)) entries.push({ value: { code: MED.tranexamic, status: "taken", dose: { value: 1300, unit: "mg" } }, time: tod(r.normal(1140, 30)) });
    }
    if (painVal >= 6) {
      const mg = painVal >= 8 ? 600 : 400;
      entries.push({ value: { code: MED.ibuprofen, status: "taken", dose: { value: mg, unit: "mg" } }, time: tod(r.normal(540, 30)) });
      if (r.chance(0.5)) entries.push({ value: { code: MED.ibuprofen, status: "taken", dose: { value: 400, unit: "mg" } }, time: tod(r.normal(1020, 40)) });
    }
    if (entries.length) m.medications[date] = entries;
    // Absolute wearable skin temperature with occasional disturbed nights marked excluded
    if (r.chance(0.88)) {
      const base = 36.15 + (info.rel != null && info.rel > 1 ? 0.28 : 0) + r.normal(0, 0.08);
      const vh = quantizeH(base, "Cel", 1);
      if (d === 44) skinValues[date] = [{ value: fromHundredths(vh + 45), excluded: true, excludeReason: "alcohol" }];
      else if (d === 128) skinValues[date] = [{ value: fromHundredths(vh + 38), excluded: true, excludeReason: "poor-sleep" }];
      else if (d === 215) skinValues[date] = [{ value: fromHundredths(vh + 52), excluded: true, excludeReason: `${APP}|heated-pad` }];
      else skinValues[date] = fromHundredths(vh);
    }
  }
  m.skinTemp = { kind: "absolute", unit: "Cel", values: skinValues };
  m.conditions = [{ code: "129103003", status: "active", onset: "2022" }];
  m.labels = { [`${APP}|heated-pad`]: "Heating pad overnight" };
  m.source = { name: "EndoLog (synthetic)", version: "2.0" };
  return m;
}

/**
 * (r) Fertility awareness BBT chart with disturbed/excluded readings and a separate
 * febrile viral illness recorded under LOINC 8310-5 (body temperature), demonstrating
 * exact 0.01 °C preservation, exclusion reasons (built-in, bare, and custom), and
 * strict separation of waking BBT from clinical fever vitals.
 */
function bbtExclusionsAndFever(r: Rng, start: string, days: number): CycleLog {
  const m: any = emptyModel();
  const dt = (d: number) => addDays(start, d);
  const cycles = buildCycles(r, days, -r.int(4, 10), () => ovulatory(r, { meanLen: 29, sdFollicular: 2.1, flow: FLOWS.typical, painPeak: 4 }));
  const tl = timeline(cycles, days);
  const LOINC = "http://loinc.org";
  const bbtValues: Record<string, TempDay> = {};
  const feverValues: Record<string, any> = {};
  const pad = (x: number) => String(x).padStart(2, "0");
  const tod = (min: number) => {
    const mm = Math.round(r.clamp(min, 0, 1439));
    return `${pad(Math.floor(mm / 60))}:${pad(mm % 60)}-05:00`;
  };
  // Specific disturbed days (bump in hundredths of a degree)
  const disturbed: Record<number, { bump: number; reason?: string; timeMin?: number }> = {
    24: { bump: 35, reason: "alcohol", timeMin: 430 },
    61: { bump: 28, reason: "late-wake", timeMin: 575 },
    102: { bump: 42, reason: "travel" },
    147: { bump: 31, reason: "poor-sleep" },
    185: { bump: 25 }, // excluded with no reason stated
    231: { bump: 38, reason: `${APP}|electric-blanket` },
    290: { bump: 22, reason: "stress" },
  };
  // 4-day febrile viral illness (days 118..121): BBT excluded as fever, clinical body temp logged under LOINC 8310-5
  const feverDays: Record<number, number[]> = {
    118: [38.12, 38.64],
    119: [38.95, 39.2],
    120: [38.4],
    121: [37.65],
  };
  for (let d = 0; d < days; d++) {
    const info = tl[d];
    const date = dt(d);
    if (info.menses) m.bleeding[date] = info.cycle!.flow[info.cd];
    else if (r.chance(0.25)) m.bleeding[date] = "no-bleeding";
    if (info.rel != null && info.rel >= -6 && info.rel <= 2 && r.chance(0.85)) {
      const mu = mucusFor(r, info);
      if (mu != null) m.mucus[date] = mu;
    }
    if (info.rel != null && info.rel >= -4 && info.rel <= 1 && r.chance(0.8)) m.ovulationTest[date] = ovulationTestFor(r, info, 1);
    if (d in feverDays) {
      const bbtH = quantizeH(bbtCelsius(r, info, { base: 36.40, rise: 0.36, noise: 0.05, d }), "Cel", 1) + 185;
      bbtValues[date] = [{ value: fromHundredths(bbtH), time: tod(415), excluded: true, excludeReason: "fever" }];
      feverValues[date] = feverDays[d].map((v, i) => ({ value: v, time: tod(i === 0 ? 600 : 1140) }));
      pushTo(m.symptoms, date, SCT.fatigue, SCT.headache);
      m.medications[date] = [{ value: { code: MED.acetaminophen, status: "taken", dose: { value: 500, unit: "mg" } }, time: tod(610) }];
    } else if (d in disturbed) {
      const dist = disturbed[d];
      const baseH = quantizeH(bbtCelsius(r, info, { base: 36.40, rise: 0.36, noise: 0.05, d }), "Cel", 1) + dist.bump;
      const entry: any = { value: fromHundredths(baseH), excluded: true };
      if (dist.timeMin != null) entry.time = tod(dist.timeMin);
      if (dist.reason) entry.excludeReason = dist.reason;
      bbtValues[date] = [entry];
    } else if (r.chance(0.88)) {
      bbtValues[date] = quantize(bbtCelsius(r, info, { base: 36.40, rise: 0.36, noise: 0.06, d }), "Cel", 1);
    }
  }
  m.bbt = { unit: "Cel", values: bbtValues };
  m.custom = [{ code: `${LOINC}|8310-5`, shape: "quantity", unit: "Cel", values: feverValues }];
  m.labels = { [`${APP}|electric-blanket`]: "Electric blanket left on" };
  m.source = { name: "BbtChart (synthetic)", version: "3.1" };
  return m;
}

const BUILDERS: Record<Persona, (r: Rng, start: string, days: number) => CycleLog> = {
  "power-tracker": powerTracker, "copper-iud": copperIud, pcos, minimal, perimenopause, "combined-pill": combinedPill, "near-empty": nearEmpty,
  "own-vocabulary": ownVocabulary, "wellness-diary": wellnessDiary,
  "calendar-only": calendarOnly, "smart-cup-hmb": smartCupHmb, wearable, "post-ablation": postAblation, "vitals-follow-up": vitalsFollowUp,
  timestamped, "bp-twice-daily": bpTwiceDaily,
  "med-doses": medDoses, "bbt-exclusions-and-fever": bbtExclusionsAndFever,
};

export function generate(opts: GenerateOptions): CycleLog {
  const d = DEFAULTS[opts.persona];
  if (!d) throw new Error(`unknown persona ${opts.persona}`);
  const start = opts.start ?? d.start, days = opts.days ?? d.days;
  const endDate = addDays(start, days - 1);
  const m = BUILDERS[opts.persona](rng(opts.seed ?? d.seed), start, days);
  // Personas generate within [start..endDate]; clip anything a smaller `days` cut off.
  m.intervals = (m.intervals ?? []).filter((x) => x.start <= endDate).map((x) => ({ ...x, end: x.end > endDate ? endDate : x.end }));
  m.procedures = (m.procedures ?? []).filter((x) => x.date <= endDate);
  m.answers = (m.answers ?? []).filter((x) => x.date <= endDate);
  return normalize(m);
}

export const SAMPLES: { name: Persona; title: string; model: CycleLog }[] =
  PERSONAS.map((name) => ({ name, title: DEFAULTS[name].title, model: generate({ persona: name }) }));

/* Coarsening lives in its own small module so a page can use it without generating samples. */
export { coarsen, MOOD_MAP, type CoarsenOptions } from "./coarsen.ts";
