// The fit page's rule table, without the DOM: the reduction rules that apply to a record, built from the
// lifter's approved options (candidates), grouped into rules a person can read at a glance, each with its rungs
// where rungs are alternatives (temperature to 0.05 or 0.1 °C; times to the minute, to 5 minutes, or dropped;
// one entry a day: first, last or highest). Rows are applied top to bottom, checked ones only, through the
// lifter's apply() with the explicit ordered list of steps.

import { apply } from "../../codecs/cycle-log/lift/plan.ts";
import { applyStep, candidates, stepId, windowCut, type Step } from "../../codecs/cycle-log/lift/steps.ts";
import { collectEscapeTexts, datedSpan, datePart, dayDiff, perDaySeries, timePart, type CycleLog } from "../../codecs/cycle-log/model.ts";
import { partName } from "./compare.ts";
import { stepTitle } from "./titles.ts";

export interface Rung { key: string; label: string; steps: Step[] }
/** A rule: a label and its rungs (one rung for most rules). `main`: shown by default when it saves enough; otherwise under "More rules". */
export interface Rule { key: string; label: string; rungs: Rung[]; main: boolean }
/** A row of the table as it is set: which rule, which rung, switched on or off. */
export interface RowState { key: string; rung: string; on: boolean }

const lower = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);
const plainStep = (s: Step): Step => ({ kind: s.kind, scope: s.scope, ...(s.component ? { component: s.component } : {}), ...(s.param != null ? { param: s.param } : {}) });

/** A step id read back into a step: "times(mood, drop)", "grid(bbt, 10)", "omit(custom:… > …)". */
export function parseStepId(id: string): Step | null {
  const m = /^([a-z-]+)\((.*?)(?: > (.*?))?(?:, ([^,]+))?\)$/.exec(id);
  if (!m) return null;
  const param = m[4] == null ? undefined : /^\d+$/.test(m[4]) ? Number(m[4]) : m[4];
  return { kind: m[1] as Step["kind"], scope: m[2]!, ...(m[3] ? { component: m[3] } : {}), ...(param != null ? { param } : {}) };
}

/** Every rule that applies to this record, from the lifter's approved options. */
export function catalog(m: CycleLog): Rule[] {
  const ranked = candidates(m, {});
  const lostOf = new Map(ranked.map((c) => [c.id, c.lost]));
  const title = (s: Step) => stepTitle({ ...s, lost: lostOf.get(stepId(s)) ?? "" } as any, m);
  const cs = ranked.map(plainStep);
  const by = (f: (s: Step) => boolean) => cs.filter(f);
  const rules: Rule[] = [];
  const add = (key: string, label: string, rungs: Rung[], main = true) => { if (rungs.some((r) => r.steps.length)) rules.push({ key, label, rungs: rungs.filter((r) => r.steps.length), main }); };
  // times of day, card-wide: strictly omission-only (keep as recorded or drop; never round)
  const times = by((s) => s.kind === "times");
  const timeRung = (p: number | string) => times.filter((s) => s.param === p && s.scope !== "all");
  add("times", "Times of day", [
    { key: "drop", label: "dropped", steps: timeRung("drop") },
  ]);
  for (const sc of [...new Set(times.filter((s) => s.scope !== "all").map((s) => s.scope))]) {
    const sub = (p: number | string) => times.filter((s) => s.scope === sc && s.param === p);
    add(`times:${sc}`, `Times of day of ${sc === "events" ? "answers and procedures" : lower(partName(m, sc))}`, [
      { key: "drop", label: "dropped", steps: sub("drop") },
    ], false);
  }
  add("labels", "App labels", [{ key: "", label: "dropped", steps: by((s) => s.kind === "labels") }]);
  add("flow-none", "Flow “none”", [{ key: "", label: "left out (the “no bleeding” stays)", steps: by((s) => s.kind === "flow-none") }]);
  add("negatives", "Explicit “none” entries", [{ key: "", label: "dropped", steps: by((s) => s.kind === "negatives") }]);
  // one entry a day, per series that has several
  for (const sc of [...new Set(by((s) => s.kind === "thin").map((s) => s.scope))]) {
    const t = (p: string) => by((s) => s.kind === "thin" && s.scope === sc && s.param === p);
    add(`thin:${sc}`, `${partName(m, sc).replace(/ \((vital sign|app series)\)$/, "")}: one entry a day`, [
      { key: "max", label: "the highest", steps: t("max") }, { key: "first", label: "the first", steps: t("first") }, { key: "last", label: "the last", steps: t("last") },
    ]);
  }
  // a whole series (or one component of a reading) left out
  for (const s of by((x) => x.kind === "omit")) add(`omit:${s.scope}${s.component ? `>${s.component}` : ""}`, s.component ? title(s) : `${partName(m, s.scope).replace(/ \((vital sign|app series)\)$/, "")}: left out`, [{ key: "", label: "", steps: [s] }]);
  // the earliest days, cut at successive cycle starts
  const rungs: Rung[] = [];
  let w = m, total = 0;
  for (let k = 0; k < 8; k++) {
    const cut = windowCut(w);
    if (!cut) break;
    total += cut;
    rungs.push({ key: String(total), label: `${total} days`, steps: [{ kind: "window", scope: "window", param: total }] });
    w = applyStep(w, { kind: "window", scope: "window", param: cut });
  }
  add("window", "Earliest days left out", rungs);
  return rules;
}

/** The steps a set of rows applies, in order. */
export const stepsOf = (rows: RowState[], rules: Map<string, Rule>) => rows.filter((r) => r.on).flatMap((r) => ruleSteps(r, rules));
export function ruleSteps(r: RowState, rules: Map<string, Rule>): Step[] {
  const rule = rules.get(r.key);
  if (rule) return (rule.rungs.find((x) => x.key === r.rung) ?? rule.rungs[0]!).steps;
  // a row of the planner's own steps that matches no rule: its steps, by id
  if (r.key.startsWith("steps:")) return r.key.slice(6).split("|").map(parseStepId).filter((s): s is Step => !!s);
  return [];
}

/**
 * The planner's plan as rows: consecutive steps of one kind and rung become one row; a row whose steps are
 * exactly a rule's rung is that rule. Rows for steps that match no rule carry the step ids themselves.
 */
export function planRows(plan: (Step & { lost?: string })[], rules: Rule[], m: CycleLog): { rows: RowState[]; extra: Rule[] } {
  const lostOf = new Map(plan.map((s) => [stepId(s), s.lost ?? ""]));
  const title = (s: Step) => stepTitle({ ...s, lost: lostOf.get(stepId(s)) ?? "" } as any, m);
  const rows: RowState[] = [], extra: Rule[] = [];
  const groups: Step[][] = [];
  for (const s of plan.map(plainStep)) {
    const g = groups.at(-1);
    const same = g && g[0]!.kind === s.kind && g[0]!.param === s.param && ["times", "grid", "negatives", "flow-none", "labels"].includes(s.kind) && (s.kind !== "grid" || (g[0]!.scope === "sleep") === (s.scope === "sleep"));
    if (same) g!.push(s); else groups.push([s]);
  }
  // the lifter's card-wide time option is every series' option with that rung
  const timed = [...new Set(rules.filter((r) => r.key.startsWith("times:")).map((r) => r.key.slice(6)))];
  const expand = (ss: Step[]) => ss.flatMap((x) => (x.kind === "times" && x.scope === "all" ? timed.map((sc) => ({ ...x, scope: sc })) : [x]));
  const ids = (ss: Step[]) => [...new Set(expand(ss).map(stepId))].sort().join("|");
  for (const g of groups) {
    const hit = rules.flatMap((r) => r.rungs.map((u) => ({ r, u }))).find(({ u }) => ids(u.steps) === ids(g));
    if (hit) {
      // a coarser rung replaces a milder one: a rule already listed takes the later rung, in its first place
      const prev = rows.find((r) => r.key === hit.r.key);
      if (prev) prev.rung = hit.u.key; else rows.push({ key: hit.r.key, rung: hit.u.key, on: true });
      continue;
    }
    const key = `steps:${g.map(stepId).join("|")}`;
    const label = g.length === 1 ? title(g[0]!) : `${title(g[0]!)}, and ${g.length - 1} more of the same kind`;
    extra.push({ key, label, rungs: [{ key: "", label: "", steps: g }], main: true });
    rows.push({ key, rung: "", on: true });
  }
  return { rows, extra };
}

/** What a rule left out or rounded between two models, in a short phrase with counts. */
export function effectPhrase(before: CycleLog, after: CycleLog): string {
  const out: string[] = [];
  const spB = datedSpan(before), spA = datedSpan(after);
  const cutStart = spA?.start ?? null;
  const dayShift = spB && spA && spA.start > spB.start ? dayDiff(spB.start, spA.start) : 0;
  if (dayShift > 0) out.push(`${dayShift} days`);
  const groupByDate = (es: { date: string; [key: string]: any }[]) => {
    const by = new Map<string, { date: string; [key: string]: any }[]>();
    for (const e of es) {
      const d = datePart(e.date);
      (by.get(d) ?? by.set(d, []).get(d)!).push(e);
    }
    return by;
  };
  const payload = (e: Record<string, any>) => { const { date: _d, ...rest } = e; return rest; };
  const index = (x: CycleLog) => new Map(perDaySeries(x).map((s) => [s.name, s]));
  const a = index(after);
  let entries = 0, times = 0, rounded = 0, changed = 0, seriesGone = 0;
  for (const sb of perDaySeries(before)) {
    if (!sb.entries.length) continue;
    const sa = a.get(sb.name);
    if (!sa || !sa.entries.length) { seriesGone++; continue; }
    const byB = groupByDate(sb.entries), byA = groupByDate(sa.entries);
    for (const [date, eb] of byB) {
      if (cutStart && date < cutStart) continue;
      const ea = byA.get(date) ?? [];
      if (ea.length < eb.length) entries += eb.length - ea.length;
      const tb = eb.filter((e) => timePart(e.date) != null).length, ta = ea.filter((e) => timePart(e.date) != null).length;
      if (ta < tb) times += tb - ta;
      else if (eb.length === ea.length) for (let k = 0; k < eb.length; k++) {
        const tB = timePart(eb[k]!.date), tA = timePart(ea[k]!.date);
        if (tB !== tA && tA != null) times++;
        if (JSON.stringify(payload(eb[k]!)) !== JSON.stringify(payload(ea[k]!))) {
          if (typeof eb[k]!.value === "number") rounded++; else changed++;
        }
      }
    }
  }
  const ansB = before.answers ?? [], ansA = after.answers ?? [];
  if (ansB.length === ansA.length) {
    const dt = ansB.filter((x) => timePart(x.date) != null).length - ansA.filter((x) => timePart(x.date) != null).length;
    if (dt > 0) times += dt;
  }
  const procB = before.procedures ?? [], procA = after.procedures ?? [];
  if (procB.length === procA.length) {
    const dt = procB.filter((x) => timePart(x.date) != null).length - procA.filter((x) => timePart(x.date) != null).length;
    if (dt > 0) times += dt;
  }
  const labelCount = (m: CycleLog) => {
    const { displays, texts } = collectEscapeTexts(m);
    return new Set([...displays.keys(), ...texts.keys()]).size;
  };
  const labels = labelCount(before) - labelCount(after);
  if (before.source && !after.source) out.push("the source app");
  const lists: [keyof CycleLog, string, string][] = [["conditions", "condition", "conditions"], ["intervals", "span of contraception, pregnancy or breastfeeding", "spans of contraception, pregnancy or breastfeeding"], ["answers", "answer", "answers"], ["procedures", "procedure", "procedures"]];
  for (const [k, one, many] of lists) { const n = ((before[k] as unknown[]) ?? []).length - ((after[k] as unknown[]) ?? []).length; if (n > 0) out.push(`${n} ${n === 1 ? one : many}`); }
  if (seriesGone) out.push(seriesGone === 1 ? "the series" : `${seriesGone} series`);
  if (entries) out.push(`${entries.toLocaleString("en-US")} entr${entries === 1 ? "y" : "ies"}`);
  if (times) out.push(`${times.toLocaleString("en-US")} time${times === 1 ? "" : "s"}`);
  if (rounded) out.push(`${rounded.toLocaleString("en-US")} value${rounded === 1 ? "" : "s"} rounded`);
  if (changed) out.push(`${changed.toLocaleString("en-US")} entr${changed === 1 ? "y" : "ies"} written as a plain “no bleeding”`);
  if (labels > 0) out.push(`${labels} label${labels === 1 ? "" : "s"}`);
  return out.join(", ");
}

/** The model after the checked rows, in order (rounding always from the recorded value: the lifter replays the whole list). */
export const modelAfter = (original: CycleLog, steps: Step[]) => apply(original, steps);
