// Seeded, deterministic generator of synthetic menstrual-history years.
// No real person's data.

import { dateOf, dayIndex, type DayLog, type Flow, type MenstrualHistory, type Severity, type Symptom } from "./encoder.ts";

export function rng(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (lo: number, hi: number) => lo + Math.floor(next() * (hi - lo + 1));
  const chance = (p: number) => next() < p;
  return { next, int, chance };
}
type Rng = ReturnType<typeof rng>;

interface Options {
  seed: number;
  startDate: string;
  days: number;
  cycle: (r: Rng) => number; // cycle length in days
  periodLen: (r: Rng) => number;
  heavy?: boolean;
  spottingPerCycle?: number; // probability of a mid-cycle spotting episode
  preSpotting?: number; // probability of a spotting day before the period
  symptoms?: "none" | "some" | "heavy";
  untracked?: [number, number][]; // day offsets, inclusive
  firstPeriodOffset?: number;
}

function flowCurve(r: Rng, len: number, heavy: boolean): Flow[] {
  const out: Flow[] = [];
  for (let j = 0; j < len; j++) {
    const pos = j / Math.max(1, len - 1);
    let level: number; // 1 light, 2 medium, 3 heavy
    if (j === 0) level = heavy ? 3 : 2;
    else if (pos <= 0.35) level = heavy ? 3 : r.chance(0.6) ? 3 : 2;
    else if (pos <= 0.7) level = heavy ? (r.chance(0.5) ? 3 : 2) : 2;
    else level = 1;
    if (r.chance(0.1)) level = Math.max(1, Math.min(3, level + (r.chance(0.5) ? 1 : -1)));
    out.push((["light", "medium", "heavy"] as const)[level - 1]);
  }
  return out;
}

export function generate(o: Options): MenstrualHistory {
  const r = rng(o.seed);
  const start = dayIndex(o.startDate);
  const logs = new Map<number, DayLog>();
  const log = (d: number) => logs.get(d) ?? logs.set(d, { date: dateOf(start + d) }).get(d)!;
  const isUntracked = (d: number) => (o.untracked ?? []).some(([a, b]) => d >= a && d <= b);
  const sym = (d: number, s: Symptom, sev: Severity) => {
    if (d < 0 || d >= o.days || isUntracked(d)) return;
    const l = log(d);
    (l.symptoms ??= {})[s] = Math.max(l.symptoms[s] ?? 0, sev) as Severity;
  };
  const sev = (): Severity => (r.chance(0.5) ? 1 : r.chance(0.7) ? 2 : 3);

  let p = o.firstPeriodOffset ?? r.int(0, 20);
  while (p < o.days) {
    const len = o.periodLen(r);
    const curve = flowCurve(r, len, !!o.heavy);
    for (let j = 0; j < len; j++) {
      const d = p + j;
      if (d >= o.days || isUntracked(d)) continue;
      log(d).flow = curve[j];
    }
    if (o.preSpotting && r.chance(o.preSpotting) && p - 1 >= 0 && !isUntracked(p - 1) && !logs.get(p - 1)?.flow)
      log(p - 1).flow = "spotting";
    const cyc = o.cycle(r);
    if (o.spottingPerCycle && r.chance(o.spottingPerCycle)) {
      const s = p + Math.floor(cyc / 2) + r.int(-2, 1);
      const n = r.int(1, 2);
      for (let k = 0; k < n; k++) if (s + k < o.days && !isUntracked(s + k)) log(s + k).flow = "spotting";
    }
    if (o.symptoms && o.symptoms !== "none") {
      // cramps on the first one to three days
      const cr = r.int(1, o.symptoms === "heavy" ? 3 : 2);
      for (let k = 0; k < cr; k++) sym(p + k, "cramps", k === 0 ? (o.symptoms === "heavy" ? 3 : 2) : sev());
      if (r.chance(0.4)) sym(p - 1, "headache", sev());
      if (o.symptoms === "heavy") {
        for (let k = 3; k >= 1; k--) sym(p - k, "breastPain", sev());
        for (let k = 2; k >= 0; k--) sym(p - k, "bloating", sev());
        for (let k = 0; k < 2; k++) sym(p + k, "fatigue", sev());
        if (r.chance(0.7)) for (let k = 4; k >= 2; k--) sym(p - k, "moodSwings", sev());
        if (r.chance(0.6)) sym(p, "lowBackPain", sev());
        if (r.chance(0.5)) sym(p - r.int(2, 6), "acne", 1);
      }
    }
    p += cyc;
  }
  // never log anything on untracked days (spotting may have landed adjacent; that is fine)
  const days = [...logs.entries()].filter(([d]) => d < o.days && !isUntracked(d)).sort((a, b) => a[0] - b[0]).map(([, l]) => l);
  return {
    startDate: o.startDate,
    endDate: dateOf(start + o.days - 1),
    untracked: (o.untracked ?? []).map(([a, b]) => ({ start: dateOf(start + a), end: dateOf(start + b) })),
    days,
  };
}

/** The small worked example in FORMAT.md. */
export const EXAMPLE: MenstrualHistory = {
  startDate: "2025-01-01",
  endDate: "2025-02-28",
  untracked: [{ start: "2025-02-20", end: "2025-02-28" }],
  days: [
    { date: "2025-01-03", flow: "medium", symptoms: { cramps: 2 } },
    { date: "2025-01-04", flow: "heavy", symptoms: { cramps: 1 } },
    { date: "2025-01-05", flow: "heavy" },
    { date: "2025-01-06", flow: "medium" },
    { date: "2025-01-07", flow: "light" },
    { date: "2025-01-17", flow: "spotting" },
    { date: "2025-01-31", flow: "medium", symptoms: { cramps: 2 } },
    { date: "2025-02-01", flow: "heavy" },
    { date: "2025-02-02", flow: "medium" },
    { date: "2025-02-03", flow: "light" },
  ],
};

export const SAMPLES: Record<string, MenstrualHistory> = {
  regular: generate({
    seed: 1,
    startDate: "2025-01-01",
    days: 365,
    cycle: (r) => r.int(27, 29),
    periodLen: (r) => r.int(4, 6),
    symptoms: "some",
  }),
  irregular: generate({
    seed: 2,
    startDate: "2025-03-15",
    days: 365,
    cycle: (r) => r.int(23, 47),
    periodLen: (r) => r.int(3, 8),
    spottingPerCycle: 0.35,
    preSpotting: 0.4,
    symptoms: "some",
  }),
  "long-gap": generate({
    seed: 3,
    startDate: "2025-06-01",
    days: 365,
    cycle: (r) => r.int(26, 31),
    periodLen: (r) => r.int(4, 6),
    symptoms: "some",
    untracked: [
      [120, 195],
      [300, 309],
    ],
  }),
  "heavy-tracking": generate({
    seed: 4,
    startDate: "2024-01-01",
    days: 366,
    cycle: (r) => r.int(25, 30),
    periodLen: (r) => r.int(6, 8),
    heavy: true,
    preSpotting: 0.6,
    spottingPerCycle: 0.2,
    symptoms: "heavy",
  }),
  empty: { startDate: "2025-01-01", endDate: "2025-12-31", untracked: [], days: [] },
};
