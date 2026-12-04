// Before and after, per part of the card: what the reduction did to each series in words a person
// can check against their own app (days carried, resolution, scale levels used, dropped). No DOM.

import { TERMS } from "../../site/shared/terms.ts";
import { addDays, type CycleYear } from "../../codecs/cycle-year/model.ts";
import { partOf, presentParts } from "../../codecs/cycle-year/lift/steps.ts";
import { labelOf, unitLabel } from "../../viewer/src/vocab.ts";

export const PART_NAMES: Record<string, string> = {
  // the lab's names (site/shared/model-edit.ts CATEGORIES) and site/shared/terms.ts
  source: TERMS.source, energy: "Energy", mood: "Mood", sleep: "Sleep", skinTemp: "Skin temperature (wearable)",
  custom: "Custom series", sex: "Sexual activity", mucus: "Cervical mucus", symptoms: "Symptoms",
  ovulationTest: "Ovulation tests", progesteroneTest: "Progesterone (PdG) tests", bbt: "Basal temperature", medications: "Medications",
  pill: "Pill log", volume: "Measured volume", pain: "Pain", answers: "Screening answers", conditions: "Reported conditions",
  procedures: TERMS.procedures, intervals: TERMS.intervals, pregnancyTest: "Pregnancy tests",
  bleeding: "Bleeding", window: "Tracking window", labels: "Display text", times: "Times of day", history: "Dates before the window", vitals: "Vital signs",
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
/** "to 0.1 °C"; with a single value, that value (a resolution of one value means nothing). */
function gridText(values: (number | null)[], steps: number[], per: number, unit: string): string {
  const v = [...new Set(values.filter((x): x is number => x != null))];
  if (v.length === 1) return `${values.filter((x) => x != null).length === 1 ? "one value" : "every value"}: ${v[0] / per} ${unit}`;
  return `to ${grid(values, steps) / per} ${unit}`;
}
/**
 * The resolution of stored integers (value × 10^-scale) on the planner's ladder of steps (1, 5, 10,
 * 50, … units): "to 5 mmHg". With one value only, a resolution means nothing (a single 128 is not
 * "to 128 mmHg"), so the value itself is given.
 */
export function resolutionText(xs: number[], scale: number, unit: string): string {
  const f = (v: number) => Number((v * 10 ** -scale).toPrecision(6));
  const values = [...new Set(xs)];
  if (!values.length) return "no values";
  if (values.length === 1) return `${xs.length === 1 ? "one value" : "every value"}: ${f(values[0])} ${unit}`.trimEnd();
  let best = 1;
  for (let k = 1; k <= 1e9; k *= 10) for (const r of [k, 5 * k]) if (xs.every((v) => v % r === 0)) best = Math.max(best, r);
  return `to ${f(best)} ${unit}`.trimEnd();
}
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
      const none = b.filter((v) => v === "flow-none").length;
      return `${plural(bleed, "bleeding day")}${flows.length ? ` (flow: ${flows.join(", ")})` : " (amount not recorded)"}; ${plural(neg, "explicit no-bleeding day")}${none ? ` (${num.format(none)} of them entered as flow “none”)` : ""}`;
    }
    case "pain": {
      const p = (m.pain ?? []).filter((v): v is number => v != null);
      return `${plural(p.length, "day")}; values used: ${[...new Set(p)].sort((a, b) => a - b).join(", ")}`;
    }
    case "mood": case "energy": {
      const a = (m[part] ?? []) as unknown[];
      return `${plural(days(a), "day")}; ${plural(distinct(a), "level")} used`;
    }
    case "sleep": return `${plural(days(m.sleep), "night")}; ${gridText(m.sleep ?? [], [5, 15, 30, 60], 1, "minutes")}`;
    case "volume": return `${plural(days(m.volume), "day")}; ${gridText(m.volume ?? [], [5, 10], 1, "mL")}`;
    case "bbt": case "skinTemp": {
      const t = m[part]!;
      return `${plural(days(t.values), "day")}; ${gridText(t.values ?? [], [5, 10], 100, t.unit === "[degF]" ? "°F" : "°C")}`;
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
          return `${plural(ints.length, "day")}; ${resolutionText(ints, c.scale, unitLabel(c.unit))}`;
        }
        if (c.shape === "components") {
          // a reading of several values: days with a reading, and each quantity part's resolution and how often it is missing
          const days = vals.filter((v) => v != null) as unknown[][];
          const order = (c.components as any[]).map((k, j) => ({ k, j })).sort((a, b) => rank(a.k.code) - rank(b.k.code));
          const cname = (k: any) => customName(m, k.code).replace(/ blood pressure$/, "").toLowerCase();
          // a single reading: its values as they are read (128/82 mmHg), not a resolution
          if (days.length === 1) {
            const q = order.filter(({ k, j }) => k.shape === "quantity" && typeof days[0][j] === "number");
            const val = ({ k, j }: { k: any; j: number }) => Number(((days[0][j] as number) * 10 ** -(k.scale ?? 0)).toPrecision(6));
            const units = new Set(q.map(({ k }) => unitLabel(k.unit)));
            const text = q.length > 1 && units.size === 1 ? `${q.map(val).join("/")} ${[...units][0]} (${q.map(({ k }) => cname(k)).join("/")})` : q.map((o) => `${cname(o.k)} ${val(o)} ${unitLabel(o.k.unit)}`).join(", ");
            return `1 reading${text ? `: ${text}` : ""}`;
          }
          const parts = order.map(({ k, j }) => {
            const xs = days.map((d) => d[j]).filter((x): x is number => typeof x === "number");
            const missing = days.length - days.filter((d) => d[j] != null).length;
            const res = k.shape === "quantity" ? ` ${resolutionText(xs, k.scale ?? 0, unitLabel(k.unit))}` : "";
            return `${cname(k)}${res}${missing ? ` (missing in ${missing})` : ""}`;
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

/** The rows of the comparison a reduction step acts on (its part; dates before the window touch the person, procedures and conditions; display text the labels). */
export function rowsOfStep(s: { kind: string; scope: string }): string[] {
  if (s.kind === "labels") return ["labels"];
  if (s.kind === "window" || s.scope === "window") return ["window"];
  if (s.kind === "history") return ["patient", "procedures", "conditions"];
  return [s.scope];
}

export interface CompareRow { part: string; name: string; before: string | null; after: string | null; changed: boolean; by: string[] }

/**
 * Every part of either model, the window and the identity first, in the order of the original. A row
 * is changed when its description differs, or when a step taken acts on it (a presentation step such
 * as flow "none" read as "no bleeding" changes no count, but it changes what the card says); `by`
 * lists those steps' titles. `steps`: the steps taken, each with a title in words.
 */
export function compare(before: CycleYear, after: CycleYear, steps: { kind: string; scope: string; title: string }[] = []): CompareRow[] {
  const rows = compareText(before, after);
  for (const s of steps) for (const part of rowsOfStep(s)) {
    const row = rows.find((r) => r.part === part);
    if (row && !row.by.includes(s.title)) { row.by.push(s.title); row.changed = true; }
  }
  return rows;
}

function compareText(before: CycleYear, after: CycleYear): CompareRow[] {
  const rows: Omit<CompareRow, "by">[] = [];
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
  if (cov(before) || cov(after)) rows.push({ part: "coverage", name: TERMS.coverage, before: plural(cov(before), "statement"), after: plural(cov(after), "statement"), changed: JSON.stringify(before.coverage ?? []) !== JSON.stringify(after.coverage ?? []) });
  const labels = (m: CycleYear) => Object.keys(m.labels ?? {}).length;
  if (labels(before)) rows.push({ part: "labels", name: PART_NAMES.labels, before: plural(labels(before), "label"), after: plural(labels(after), "label"), changed: labels(before) !== labels(after) });
  return rows.map((r) => ({ ...r, by: [] }));
}
