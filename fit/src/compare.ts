// Before and after, per part of the card: what the reduction did to each series in words a person
// can check against their own app (days carried, resolution, scale levels used, dropped). No DOM.

import { TERMS } from "../../site/shared/terms.ts";
import { ccToKey, collectEscapeTexts, datedSpan, datePart, isTextOnlyKey, perDaySeries, textFromKey, timePart, toHundredths, type CycleLog } from "../../codecs/cycle-log/model.ts";
import { partOf, presentParts } from "../../codecs/cycle-log/lift/steps.ts";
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

/** A custom series' name: text-only text, its plain text or display, else the code after the system. */
export function customName(m: CycleLog, code: string): string {
  if (isTextOnlyKey(code)) return textFromKey(code)!;
  const { displays, texts } = collectEscapeTexts(m);
  const d = texts.get(code) ?? displays.get(code);
  if (d) return d;
  const i = code.indexOf("|");
  if (i < 0) return labelOf("http://snomed.info/sct", code) ?? code;
  return labelOf(code.slice(0, i), code.slice(i + 1)) ?? code.slice(i + 1);
}
/** The display name of a part (custom series by their label; vital signs marked as such). */
export function partName(m: CycleLog, part: string): string {
  if (!part.startsWith("custom:")) return PART_NAMES[part] ?? part;
  return `${customName(m, part.slice(7))} (${partOf(part) === "vitals" ? "vital sign" : "app series"})`;
}

/** "to 0.1 °C": the coarsest of `steps` every value sits on (1 when none), in the unit; `per`: stored units per unit. */
function resolution(xs: number[], steps: number[], per: number, unit: string): string {
  let g = 1;
  for (const st of steps) if (xs.length && xs.every((v) => v % st === 0)) g = st;
  return `to ${Number((g / per).toPrecision(6))} ${unit}`;
}
/** Systolic before diastolic, as blood pressure is read; other components keep their order. */
const rank = (code: string) => (code.endsWith("|8480-6") ? 0 : code.endsWith("|8462-4") ? 1 : 2);

/**
 * One line describing a part of a model, or null when the model does not have it: how much of it there is
 * (days, entries, times of day), never a resolution or a set of levels. A reduction only leaves things out, so
 * what changes between two models is how much is there.
 */
export function describePart(m: CycleLog, part: string): string | null {
  if (!presentParts(m).includes(part)) return null;
  const series = (name: string) => perDaySeries(m).find((s) => s.name === name);
  const amount = (name: string, unit = "day") => {
    const s = series(name);
    if (!s) return null;
    const days = new Set(s.entries.map((e) => datePart(e.date))).size;
    const n = s.entries.length, timed = s.entries.filter((e) => timePart(e.date) != null).length;
    return `${n > days ? `${plural(n, "entry", "entries")} on ${plural(days, unit)}` : plural(days, unit)}${timed ? `, ${timed === n ? "all" : num.format(timed)} with a time of day` : ""}`;
  };
  const numbers = (name: string) => (series(name)?.entries ?? []).map((e) => e.value).filter((v): v is number => typeof v === "number");
  const tempRes = (xs: number[], unit: string) => {
    const hs = xs.map((v) => toHundredths(v)).filter((h): h is number => h != null);
    if (hs.length === xs.length) return resolution(hs, [5, 10], 100, unit);
    return `exact ${unit}`;
  };
  switch (part) {
    case "source": return m.source ? `${m.source.name}${m.source.version ? ` ${m.source.version}` : ""}` : null;
    case "bleeding": {
      const byDay = new Map<string, string[]>();
      for (const e of m.bleeding ?? []) {
        const d = datePart(e.date);
        (byDay.get(d) ?? byDay.set(d, []).get(d)!).push(e.value);
      }
      const es = [...byDay.values()];
      const neg = (v: unknown) => v === "no-bleeding" || v === "flow-none";
      const bleed = es.filter((x) => x.some((v) => !neg(v))).length;
      const no = es.filter((x) => x.length && x.every((v) => neg(v))).length;
      const none = es.filter((x) => x.some((v) => v === "flow-none")).length;
      return `${amount("bleeding")}: ${plural(bleed, "bleeding day")}, ${plural(no, "explicit no-bleeding day")}${none ? ` (${num.format(none)} of them entered as flow “none”)` : ""}`;
    }
    case "answers": return plural((m.answers ?? []).length, "answer");
    case "conditions": return plural((m.conditions ?? []).length, "condition");
    case "procedures": return plural((m.procedures ?? []).length, "procedure");
    case "intervals": return plural((m.intervals ?? []).length, "interval");
    // the measures a plan may round (lift's approval table): their resolution beside the amount
    case "sleep": return `${amount(part, "night")}; ${resolution(numbers("sleep"), [5], 1, "minutes")}`;
    case "skinTemp": case "bbt": { const t = m[part]!; return `${amount(part, part === "bbt" ? "day" : "night")}; ${tempRes(numbers(part), t.unit === "[degF]" ? "°F" : "°C")}`; }
    default: {
      if (part.startsWith("custom:")) {
        const c = (m.custom ?? []).find((x) => `custom:${ccToKey(x.code)}` === part);
        if (!c) return null;
        const ck = ccToKey(c.code);
        if (c.valueType === "components") {
          // a reading of several values: readings, and how often each component is missing
          const rs = c.entries;
          const order = c.components.map((k) => ({ key: ccToKey(k.code) })).sort((a, b) => rank(a.key) - rank(b.key));
          const missing = order.map(({ key }) => ({ key, n: rs.filter((r) => !r.components.some((cv) => ccToKey(cv.code) === key)).length })).filter((x) => x.n);
          return `${amount(ck, "day")?.replace(/entr(y|ies)/g, (w) => (w === "entry" ? "reading" : "readings")) ?? ""}${missing.length ? `; ${missing.map((x) => `${customName(m, x.key).replace(/ blood pressure$/, "").toLowerCase()} missing in ${x.n}`).join(", ")}` : ""}`;
        }
        if (c.valueType === "boolean") {
          const vs = c.entries.map((e) => e.value);
          return `${plural(vs.filter((v) => v === true).length, "yes")}, ${plural(vs.filter((v) => v === false).length, "explicit no", "explicit noes")}`;
        }
        // a body temperature kept as a custom series may be rounded like basal temperature
        if (c.valueType === "quantity" && (c.unit === "Cel" || c.unit === "[degF]")) return `${amount(ck)}; ${tempRes(numbers(ck), c.unit === "[degF]" ? "°F" : "°C")}`;
        return amount(ck);
      }
      return amount(part === "medications" ? "medications" : part) ?? plural(0, "day");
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
export function compare(before: CycleLog, after: CycleLog, steps: { kind: string; scope: string; title: string }[] = []): CompareRow[] {
  const rows = compareText(before, after);
  for (const s of steps) for (const part of rowsOfStep(s)) {
    const row = rows.find((r) => r.part === part);
    if (row && !row.by.includes(s.title)) { row.by.push(s.title); row.changed = true; }
  }
  return rows;
}

function compareText(before: CycleLog, after: CycleLog): CompareRow[] {
  const rows: Omit<CompareRow, "by">[] = [];
  const win = (m: CycleLog) => {
    const sp = datedSpan(m);
    return sp ? `${sp.start} to ${sp.end} (${plural(sp.days, "day")})` : "no dated entries";
  };
  rows.push({ part: "window", name: PART_NAMES.window, before: win(before), after: win(after), changed: win(before) !== win(after) });
  const birth = (m: CycleLog) => (m.patient?.birthDate ? `birth date ${m.patient.birthDate.length === 10 ? "to the day" : m.patient.birthDate.length === 7 ? "to the month" : "to the year"}` : null);
  if (birth(before)) rows.push({ part: "patient", name: "Person", before: birth(before), after: birth(after), changed: birth(before) !== birth(after) });
  const parts = [...presentParts(before), ...presentParts(after).filter((p) => !presentParts(before).includes(p))];
  for (const p of parts) {
    const b = describePart(before, p), a = describePart(after, p);
    rows.push({ part: p, name: partName(before.custom?.some((c) => `custom:${ccToKey(c.code)}` === p) ? before : after, p), before: b, after: a, changed: b !== a });
  }
  const labels = (m: CycleLog) => {
    const { displays, texts } = collectEscapeTexts(m);
    return new Set([...displays.keys(), ...texts.keys()]).size;
  };
  if (labels(before)) rows.push({ part: "labels", name: PART_NAMES.labels, before: plural(labels(before), "label"), after: plural(labels(after), "label"), changed: labels(before) !== labels(after) });
  return rows.map((r) => ({ ...r, by: [] }));
}
