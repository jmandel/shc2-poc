// Before and after, per part of the card: what the reduction did to each series in words a person
// can check against their own app (days carried, resolution, scale levels used, dropped). No DOM.

import { addDays, type CycleYear } from "../../codecs/cycle-year/model.ts";
import { partOf, presentParts } from "../../codecs/cycle-year/lift/steps.ts";
import { labelOf, unitLabel } from "../../viewer/src/vocab.ts";

export const PART_NAMES: Record<string, string> = {
  source: "Source application", energy: "Energy", mood: "Mood", sleep: "Sleep", skinTemp: "Wearable temperature",
  custom: "App-specific series", sex: "Sexual activity", mucus: "Cervical mucus", symptoms: "Symptoms",
  ovulationTest: "Ovulation tests", progesteroneTest: "PdG tests", bbt: "Basal temperature", medications: "Medications",
  pill: "Pill log", volume: "Measured volume", pain: "Pain", answers: "Screening answers", conditions: "Conditions",
  procedures: "Surgical history", intervals: "Contraception, pregnancy, lactation", pregnancyTest: "Pregnancy tests",
  bleeding: "Bleeding", window: "Tracking window", labels: "Display text", history: "Dates before the window", vitals: "Vital signs",
};

const num = new Intl.NumberFormat("en-US");
const plural = (n: number, one: string, many = `${one}s`) => `${num.format(n)} ${n === 1 ? one : many}`;
const has = (v: unknown) => v != null && !(Array.isArray(v) && !v.length);

/** A custom series' name: its label, else the code after the system. */
export function customName(m: CycleYear, code: string): string {
  const i = code.indexOf("|");
  return m.labels?.[code] ?? labelOf(code.slice(0, i), code.slice(i + 1)) ?? code.slice(i + 1);
}
/** The display name of a part (custom series by their label; vital signs marked as such). */
export function partName(m: CycleYear, part: string): string {
  if (!part.startsWith("custom:")) return PART_NAMES[part] ?? part;
  return `${customName(m, part.slice(7))} (${partOf(part) === "vitals" ? "vital sign" : "app series"})`;
}

/** The largest step from a list that every value is a multiple of. */
function grid(values: (number | null)[], steps: number[]): number {
  let g = 1;
  for (const s of steps) if (values.every((v) => v == null || v % s === 0)) g = s;
  return g;
}
const gcd = (a: number, b: number): number => (b ? gcd(b, a % b) : Math.abs(a));
/** Systolic before diastolic, as blood pressure is read; other components keep their order. */
const rank = (code: string) => (code.endsWith("|8480-6") ? 0 : code.endsWith("|8462-4") ? 1 : 2);
const distinct = (a: unknown[]) => new Set(a.filter((v) => v != null).map((v) => JSON.stringify(v))).size;

/** One line describing a part of a model, or null when the model does not have it. */
export function describePart(m: CycleYear, part: string): string | null {
  if (!presentParts(m).includes(part)) return null;
  const days = (a: unknown[] | null | undefined) => (a ?? []).filter(has).length;
  switch (part) {
    case "source": return m.source ? `${m.source.name}${m.source.version ? ` ${m.source.version}` : ""}` : null;
    case "bleeding": {
      const b = m.bleeding ?? [];
      const flows = ["heavy", "moderate", "light", "spotting"].filter((f) => b.includes(f as never));
      const bleed = b.filter((v) => v != null && v !== "no-bleeding" && v !== "flow-none").length;
      const neg = b.filter((v) => v === "no-bleeding" || v === "flow-none").length;
      return `${plural(bleed, "bleeding day")}${flows.length ? ` (flow: ${flows.join(", ")})` : " (amount not recorded)"}; ${plural(neg, "explicit no-bleeding day")}`;
    }
    case "pain": {
      const p = (m.pain ?? []).filter((v): v is number => v != null);
      return `${plural(p.length, "day")}; values used: ${[...new Set(p)].sort((a, b) => a - b).join(", ")}`;
    }
    case "mood": case "energy": {
      const a = (m[part] ?? []) as unknown[];
      return `${plural(days(a), "day")}; ${plural(distinct(a), "level")} used`;
    }
    case "sleep": return `${plural(days(m.sleep), "night")}; to ${grid(m.sleep ?? [], [5, 15, 30, 60])} minutes`;
    case "volume": return `${plural(days(m.volume), "day")}; to ${grid(m.volume ?? [], [5, 10])} mL`;
    case "bbt": case "skinTemp": {
      const t = m[part]!;
      const g = grid(t.values ?? [], [5, 10]);
      return `${plural(days(t.values), "day")}; to ${g / 100} ${t.unit === "[degF]" ? "°F" : "°C"}`;
    }
    case "symptoms": return `${plural(days(m.symptoms), "day")}; ${plural(new Set((m.symptoms ?? []).flat().filter(Boolean)).size, "different symptom")}`;
    case "answers": return plural((m.answers ?? []).length, "answer");
    case "conditions": return plural((m.conditions ?? []).length, "condition");
    case "procedures": return plural((m.procedures ?? []).length, "procedure");
    case "intervals": return plural((m.intervals ?? []).length, "interval");
    case "medications": return plural(days(m.medications), "day");
    default: {
      if (part.startsWith("custom:")) {
        const c: any = (m.custom ?? []).find((x) => `custom:${x.code}` === part);
        if (!c) return null;
        const vals = (c.values ?? []) as unknown[];
        if (c.shape === "quantity") {
          const ints = vals.filter((v): v is number => typeof v === "number");
          const step = ints.reduce((a, v) => gcd(a, v), 0) * 10 ** -c.scale;
          return `${plural(ints.length, "day")}; to ${Number(step.toPrecision(6))} ${unitLabel(c.unit)}`;
        }
        if (c.shape === "components") {
          // a reading of several values: days with a reading, and each quantity part's resolution and how often it is missing
          const days = vals.filter((v) => v != null) as unknown[][];
          const order = (c.components as any[]).map((k, j) => ({ k, j })).sort((a, b) => rank(a.k.code) - rank(b.k.code));
          const parts = order.map(({ k, j }) => {
            const xs = days.map((d) => d[j]).filter((x): x is number => typeof x === "number");
            const missing = days.length - days.filter((d) => d[j] != null).length;
            const res = k.shape === "quantity" ? ` to ${Number((xs.reduce((a, v) => gcd(a, v), 0) * 10 ** -(k.scale ?? 0)).toPrecision(6))} ${unitLabel(k.unit)}` : "";
            return `${customName(m, k.code).replace(/ blood pressure$/, "").toLowerCase()}${res}${missing ? ` (missing in ${missing})` : ""}`;
          });
          return `${plural(days.length, "reading")}; ${parts.join(", ")}`;
        }
        if (c.shape === "boolean") return `${plural(vals.filter((v) => v === true).length, "yes day")}, ${plural(vals.filter((v) => v === false).length, "explicit no day")}`;
        return `${plural(days(vals), "day")}; ${plural(new Set(vals.flat().filter(Boolean)).size, "value")} used`;
      }
      return plural(days((m as any)[part]), "day");
    }
  }
}

export interface CompareRow { part: string; name: string; before: string | null; after: string | null; changed: boolean }

/** Every part of either model, the window and the identity first, in the order of the original. */
export function compare(before: CycleYear, after: CycleYear): CompareRow[] {
  const rows: CompareRow[] = [];
  const win = (m: CycleYear) => `${m.start} to ${addDays(m.start, m.days - 1)} (${plural(m.days, "day")})`;
  rows.push({ part: "window", name: PART_NAMES.window, before: win(before), after: win(after), changed: win(before) !== win(after) });
  const birth = (m: CycleYear) => (m.patient?.birthDate ? `birth date ${m.patient.birthDate.length === 10 ? "to the day" : m.patient.birthDate.length === 7 ? "to the month" : "to the year"}` : null);
  if (birth(before)) rows.push({ part: "patient", name: "Person", before: birth(before), after: birth(after), changed: birth(before) !== birth(after) });
  const parts = [...presentParts(before), ...presentParts(after).filter((p) => !presentParts(before).includes(p))];
  for (const p of parts) {
    const b = describePart(before, p), a = describePart(after, p);
    rows.push({ part: p, name: partName(before.custom?.some((c) => `custom:${c.code}` === p) ? before : after, p), before: b, after: a, changed: b !== a });
  }
  const cov = (m: CycleYear) => (m.coverage ?? []).length;
  if (cov(before) || cov(after)) rows.push({ part: "coverage", name: "Completeness statements", before: plural(cov(before), "statement"), after: plural(cov(after), "statement"), changed: JSON.stringify(before.coverage ?? []) !== JSON.stringify(after.coverage ?? []) });
  const labels = (m: CycleYear) => Object.keys(m.labels ?? {}).length;
  if (labels(before)) rows.push({ part: "labels", name: PART_NAMES.labels, before: plural(labels(before), "label"), after: plural(labels(after), "label"), changed: labels(before) !== labels(after) });
  return rows;
}
