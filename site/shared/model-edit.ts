// Pure model edits for the squeeze lab: take a time span from the end of the window, switch
// categories off, and change the resolution of sleep, mood, temperatures and measured volume. No DOM; tested in
// model-edit.test.ts. The result is always passed through the model's own normalize().

import { addDays, dayDiff, normalize, type CycleYear } from "../../codecs/cycle-year/model.ts";
import { coarsen } from "../../codecs/cycle-year/coarsen.ts";

/** Categories a reader can switch off, in the order the lab lists them. */
export const TOGGLES = [
  { id: "bleeding", label: "Bleeding and flow" },
  { id: "volume", label: "Measured volume" },
  { id: "pain", label: "Pain" },
  { id: "symptoms", label: "Symptoms" },
  { id: "bbt", label: "Basal temperature" },
  { id: "skinTemp", label: "Skin temperature (wearable)" },
  { id: "mucus", label: "Cervical mucus" },
  { id: "tests", label: "Ovulation, progesterone and pregnancy tests" },
  { id: "sex", label: "Sexual activity" },
  { id: "mood", label: "Mood" },
  { id: "energy", label: "Energy" },
  { id: "sleep", label: "Sleep" },
  { id: "pill", label: "Pill log" },
  { id: "medications", label: "Medications" },
  { id: "context", label: "Intervals and procedures" },
  { id: "conditions", label: "Reported conditions" },
  { id: "coverage", label: "Logging-completeness statements" },
  { id: "answers", label: "Screening answers" },
  { id: "custom", label: "Custom series" },
  { id: "source", label: "Source app" },
  { id: "identity", label: "Identity (name, birth date)" },
] as const;
export type ToggleId = (typeof TOGGLES)[number]["id"];

const DAILY: Partial<Record<ToggleId, (keyof CycleYear)[]>> = {
  bleeding: ["bleeding"], volume: ["volume"], pain: ["pain"], mucus: ["mucus"], tests: ["ovulationTest", "progesteroneTest", "pregnancyTest"],
  sex: ["sex"], mood: ["mood"], energy: ["energy"], sleep: ["sleep"], pill: ["pill"],
};

/** True when the model records anything in this category. */
export function hasData(m: CycleYear, id: ToggleId): boolean {
  const daily = DAILY[id];
  if (daily) return daily.some((k) => (m[k] as unknown[]).some((v) => v != null));
  switch (id) {
    case "symptoms": return m.symptoms.some((s) => s.length > 0);
    case "medications": return m.medications.some((s) => s.length > 0);
    case "bbt": return !!m.bbt && m.bbt.values.some((v) => v != null);
    case "skinTemp": return !!m.skinTemp && m.skinTemp.values.some((v) => v != null);
    case "context": return m.intervals.length > 0 || m.procedures.length > 0;
    case "conditions": return m.conditions.length > 0;
    case "coverage": return m.coverage.length > 0;
    case "answers": return m.answers.length > 0;
    case "custom": return m.custom.length > 0;
    case "source": return m.source != null;
    case "identity": return m.patient != null;
  }
  return false;
}

/** Removes every fact in a category. */
function clear(m: CycleYear, id: ToggleId): void {
  const nul = () => Array.from({ length: m.days }, () => null);
  const sets = () => Array.from({ length: m.days }, () => []);
  const daily = DAILY[id];
  if (daily) { for (const k of daily) (m as any)[k] = nul(); return; }
  switch (id) {
    case "symptoms": m.symptoms = sets(); break;
    case "medications": m.medications = sets(); break;
    case "bbt": m.bbt = null; break;
    case "skinTemp": m.skinTemp = null; break;
    case "context": m.intervals = []; m.procedures = []; break;
    case "conditions": m.conditions = []; break;
    case "coverage": m.coverage = []; break;
    case "answers": m.answers = []; break;
    case "custom": m.custom = []; break;
    case "source": m.source = null; break;
    case "identity": m.patient = null; break;
  }
}

export const SPAN_MONTHS = [1, 3, 6, 9, 12] as const;

function addMonths(date: string, months: number): string {
  const [y, mo, d] = date.split("-").map(Number) as [number, number, number];
  const target = new Date(Date.UTC(y, mo - 1 + months, 1));
  const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(d, last));
  return target.toISOString().slice(0, 10);
}

export interface Span { key: string; label: string; days: number }

/**
 * The spans offered for a model: N calendar months ending on the window's last day, then the whole
 * window. A span that would be as long as the window is folded into "whole window".
 */
export function spans(m: CycleYear): Span[] {
  const end = addDays(m.start, m.days); // the day after the last day
  const out: Span[] = [];
  for (const n of SPAN_MONTHS) {
    const days = dayDiff(addMonths(end, -n), end);
    if (days >= m.days) break;
    out.push({ key: `${n}m`, label: `${n} month${n > 1 ? "s" : ""} (${days} days)`, days });
  }
  out.push({ key: "all", label: `whole window (${m.days} days)`, days: m.days });
  return out;
}

/**
 * The last `days` days of the window. Intervals and completeness statements are clipped to the new
 * window; answers before it are dropped. Procedures keep their dates: one before the new window is
 * surgical history, which the model carries with its date.
 */
export function lastDays(m: CycleYear, days: number): CycleYear {
  if (!Number.isInteger(days) || days < 1) throw new Error("a span is at least one day");
  if (days >= m.days) return normalize(m);
  const from = m.days - days, to = m.days;
  const cut = <T>(a: T[]) => a.slice(from, to);
  const out: CycleYear = {
    ...m,
    start: addDays(m.start, from),
    days,
    bleeding: cut(m.bleeding), volume: cut(m.volume), pain: cut(m.pain), symptoms: cut(m.symptoms),
    bbt: m.bbt ? { ...m.bbt, values: cut(m.bbt.values) } : null,
    skinTemp: m.skinTemp ? { ...m.skinTemp, values: cut(m.skinTemp.values) } : null,
    coverage: m.coverage.filter((x) => x.end >= from).map((x) => ({ ...x, start: Math.max(x.start, from) - from, end: x.end - from })),
    answers: m.answers.filter((x) => x.day >= from).map((x) => ({ ...x, day: x.day - from })),
    mucus: cut(m.mucus), ovulationTest: cut(m.ovulationTest), progesteroneTest: cut(m.progesteroneTest), pregnancyTest: cut(m.pregnancyTest),
    sex: cut(m.sex), mood: cut(m.mood), energy: cut(m.energy), sleep: cut(m.sleep), pill: cut(m.pill), medications: cut(m.medications),
    intervals: m.intervals.filter((x) => x.end >= from).map((x) => ({ ...x, start: Math.max(x.start, from) - from, end: x.end - from })),
    procedures: m.procedures.map((x) => ({ ...x })),
    custom: m.custom.map((c) => ({ ...c, values: cut(c.values as unknown[]) }) as typeof c),
    labels: { ...m.labels },
  };
  return normalize(out);
}

export interface Resolution {
  /** Sleep step in minutes; 1 keeps the values as recorded. */
  sleepStep: 1 | 15 | 30 | 60;
  moodPoints: 7 | 5 | 3;
  /** Basal temperature grid in hundredths of a degree. */
  bbtStep: 1 | 5 | 10;
  /** Wearable skin temperature grid in hundredths of a degree. */
  skinTempStep: 1 | 5 | 10;
  /** Measured volume grid in mL. */
  volumeStep: 1 | 5 | 10;
}
export const FULL_RESOLUTION: Resolution = { sleepStep: 1, moodPoints: 7, bbtStep: 1, skinTempStep: 1, volumeStep: 1 };

/** Applies the model's `coarsen` helper. A sleep step of 1 leaves sleep as recorded. */
export function applyResolution(m: CycleYear, r: Resolution): CycleYear {
  return coarsen(m, { sleepStep: r.sleepStep === 1 ? undefined : r.sleepStep, moodPoints: r.moodPoints, bbtStep: r.bbtStep, skinTempStep: r.skinTempStep, volumeStep: r.volumeStep });
}

export interface LabSettings { spanDays: number; off: ToggleId[]; resolution: Resolution }

/** Resolution, then span, then categories off. */
export function editModel(m: CycleYear, s: LabSettings): CycleYear {
  const sliced = lastDays(applyResolution(m, s.resolution), s.spanDays);
  const work = structuredClone(sliced);
  for (const id of s.off) clear(work, id);
  return normalize(work);
}
