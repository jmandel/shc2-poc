/**
 * daypanel.ts — the day panel: one day of the record, beside the charts (wide screens: a docked,
 * sticky column; narrow screens: a fixed-height sheet at the bottom whose content scrolls).
 *
 * Its rows are fixed for a record: one per series the record carries anywhere, in the same order for
 * every day, with "not recorded" where that day has nothing, so stepping through days never changes
 * its size. Hover previews a day (pointer devices); a click, tap, Enter or Space pins it; Left/Right
 * step a day, Up/Down a cycle (same cycle day), Home/End go to the ends of the cycle; Escape or Close
 * unpins and returns focus to the cell. The selected day is outlined in every day-based chart.
 */
import { fmtDate, fmtRange } from "./dates.ts";
import type { Analysis } from "./derive.ts";
import { stampText, type DayRec, type Entry, type Stamp, type ViewModel } from "./transform.ts";
import { bleedWords } from "./render.ts";
import { ENERGY_NAMES, FLOW_NAMES, MOOD_NAMES, MUCUS_NAMES, OVTEST_NAMES, SEX_NAMES, TEST_NAMES } from "./vocab.ts";

const esc = (s: unknown) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const hm = (min: number) => `${Math.floor(min / 60)} h ${String(Math.round(min % 60)).padStart(2, "0")}`;
const WEEKDAY = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/**
 * A row: the day's value of one series, and, through `key`, the day's entries of that series. A day with one
 * entry shows the value with its time; a day with several shows each entry in time order (untimed first), each
 * with its time, wrapping inside the row, so the rows themselves never change.
 */
interface Row {
  label: string;
  value: (d: DayRec, i: number) => string | null;
  /** the series' entries in DayRec.entries */
  key?: string;
  /** one entry in words */
  fmt?: (e: Entry) => string;
  /** a set series (symptoms, medications): several untimed items are one value, listed together */
  set?: boolean;
}
/** The cycle a day falls in, and its cycle day (computed), or null before the first period. */
export function cycleDay(a: Analysis, i: number): { k: number; day: number; short: string } | null {
  for (let k = a.cycles.length - 1; k >= 0; k--) {
    const c = a.cycles[k]!;
    if (c.s > i) continue;
    if (i >= c.s + (c.length ?? c.daysSoFar)) return null;
    return { k, day: i - c.s + 1, short: `cycle day ${i - c.s + 1} ${c.length != null ? `of ${c.length}` : "(cycle open)"}, computed` };
  }
  return null;
}

/**
 * The rows this record gets: only series the record carries somewhere, the same rows in the same
 * order for every day. Bleeding and flow come first, then the rest by how many days have a value,
 * so on a small screen with large text the rows shown first are the ones most often filled in.
 */
export function rowsFor(vm: ViewModel, a: Analysis): Row[] {
  const has = (k: string) => (a.present[k] ?? 0) > 0;
  const unit = vm.bbtUnit === "[degF]" ? "°F" : "°C";
  const rows: Row[] = [];
  const temp = (v: number) => `${v.toFixed(2)} ${unit}`;
  const exclSuffix = (e: Entry | undefined) => (e?.excluded ? ` (excluded${e.excludeReason ? `: ${e.excludeReason.toLowerCase()}` : ""})` : "");
  const tempEntry = (e: Entry) => `${temp(e.num!)}${exclSuffix(e)}`;
  const bleedEntry = (e: Entry) => { const v = e.value as { bleeding: boolean | null; flow: number | null }; return v.bleeding === false ? (v.flow === 0 ? "No (recorded), flow none" : "No (recorded)") : v.flow != null && v.flow > 0 ? FLOW_NAMES[v.flow]! : "Yes, amount not given"; };
  const several = (k: string) => (d: DayRec) => (d.entries[k]?.length ?? 0) > 1;
  rows.push({ label: "Bleeding", value: (d) => (d.bleedDisagree ? "Entries for this day disagree" : d.bleeding === true ? "Yes" : d.bleeding === false ? "No (recorded)" : d.bleedInferred ? "No (inferred: the log is stated to be complete)" : null), key: "bleeding", fmt: bleedEntry });
  if (has("flow")) rows.push({ label: "Flow", value: (d) => (d.flow != null ? `${FLOW_NAMES[d.flow]!}${several("bleeding")(d) && d.bleeding ? " (the day's heaviest)" : ""}` : null) });
  if (has("volume")) rows.push({ label: "Measured fluid", value: (d) => (d.volume != null ? `${d.volume} mL${several("volume")(d) ? " (the day's total)" : ""}` : null), key: "volume", fmt: (e) => `${e.num} mL` });
  if (has("pain")) rows.push({ label: "Pain, 0–10", value: (d) => (d.pain != null ? (d.pain === 0 ? "0 (no pain)" : String(d.pain)) : null), key: "pain", fmt: (e) => (e.num === 0 ? "0 (no pain)" : String(e.num)) });
  if (has("symptoms")) rows.push({ label: "Symptoms", value: (d) => (d.symptoms.length ? d.symptoms.map((s) => vm.labels.get(s)?.label ?? s).join(", ") : null), key: "symptoms", fmt: (e) => e.text, set: true });
  if (has("bbt")) rows.push({ label: "Basal temperature", value: (d) => (d.bbt != null ? `${temp(d.bbt)}${exclSuffix(d.entries.bbt?.find((e) => !e.excluded) ?? d.entries.bbt?.[0])}` : null), key: "bbt", fmt: tempEntry });
  if (has("skinTemp") && vm.skinTemp) {
    const su = vm.skinTemp.unit === "[degF]" ? "°F" : "°C";
    const st = (v: number) => `${vm.skinTemp!.kind === "deviation" && v > 0 ? "+" : ""}${v.toFixed(2)} ${su}`;
    rows.push({ label: vm.skinTemp.kind === "deviation" ? "Skin temperature, from baseline" : "Skin temperature", value: (d) => (d.skinTemp != null ? `${st(d.skinTemp)}${exclSuffix(d.entries.skinTemp?.find((e) => !e.excluded) ?? d.entries.skinTemp?.[0])}` : null), key: "skinTemp", fmt: (e) => `${st(e.num!)}${exclSuffix(e)}` });
  }
  const coded = (k: "mucus" | "ovTest" | "pdgTest" | "pregTest" | "sex" | "mood" | "energy", label: string, names: Record<string, string> | readonly string[]) => {
    if (has(k)) rows.push({ label, value: (d) => (d[k] != null ? (names as any)[d[k] as any] ?? null : null), key: k, fmt: (e) => (names as any)[e.value as any] ?? String(e.value) });
  };
  coded("mucus", "Cervical mucus", MUCUS_NAMES);
  coded("ovTest", "Ovulation test", OVTEST_NAMES);
  coded("pdgTest", "PdG test", TEST_NAMES);
  coded("pregTest", "Pregnancy test", TEST_NAMES);
  coded("sex", "Sexual activity", SEX_NAMES);
  coded("mood", "Mood", MOOD_NAMES);
  coded("energy", "Energy", ENERGY_NAMES);
  if (has("sleep")) rows.push({ label: "Sleep", value: (d) => (d.sleep != null ? hm(d.sleep) : null), key: "sleep", fmt: (e) => hm(e.num!) });
  if (has("pill")) rows.push({ label: "Contraceptive pill", value: (d) => (d.pill != null ? (d.pill ? "Taken" : "Missed") : null), key: "pill", fmt: (e) => (e.value ? "Taken" : "Missed") });
  if (has("meds")) rows.push({ label: "Medications", value: (d) => (d.meds.length ? d.meds.map((m) => `${m.label}${m.dose ? ` ${m.dose}` : ""}${m.taken ? "" : " (not taken)"}`).join(", ") : null), key: "meds", fmt: (e) => e.text, set: true });
  if (vm.intervals.length) rows.push({ label: "Context", value: (d) => { const iv = vm.intervals.filter((x) => x.start <= d.date && d.date <= x.end); return iv.length ? iv.map((x) => x.label).join(", ") : null; } });
  // several facts on one day: in order of their times, each with its time
  const byTime = <T extends { time?: Stamp | null }>(xs: T[]) => [...xs].sort((a, b) => (a.time?.minutes ?? 1e9) - (b.time?.minutes ?? 1e9));
  const tAt = (t: Stamp | null | undefined) => (t ? ` (at ${stampText(t, vm.usualOffset)})` : "");
  if (vm.procedures.length) rows.push({ label: "Procedure", value: (d) => { const p = byTime(vm.procedures.filter((x) => x.date === d.date)); return p.length ? p.map((x) => `${x.label}${tAt(x.time)}`).join(", ") : null; } });
  if (vm.answers.length) rows.push({ label: "Answered", value: (d) => { const x = byTime(vm.answers.filter((y) => y.date === d.date)); return x.length ? x.map((y) => `${y.label}: ${y.text}${tAt(y.time)}`).join("; ") : null; } });
  // vital signs: one row per series, a reading as a person reads it (blood pressure systolic/diastolic)
  for (const s of vm.otherSeries.filter((x) => x.vital)) rows.push({ label: s.label, value: (d) => d.vitals[s.key]?.join("; ") ?? null, key: s.key, fmt: (e) => e.text });
  if (vm.otherSeries.some((x) => !x.vital) || vm.otherEntries.some((o) => o.date)) rows.push({ label: "Other", value: (d) => (d.other.length ? d.other.join("; ") : null) });
  // Bleeding and flow first; the rest by the number of days with a value (stable for ties)
  const filled = new Map(rows.map((r) => [r, vm.days.reduce((n, d, i) => n + (r.value(d, i) != null ? 1 : 0), 0)]));
  const lead = rows.filter((r) => r.label === "Bleeding" || r.label === "Flow");
  const rest = rows.filter((r) => !lead.includes(r)).map((r, k) => ({ r, k })).sort((x, y) => filled.get(y.r)! - filled.get(x.r)! || x.k - y.k).map((x) => x.r);
  return [...lead, ...rest];
}

export function dayBody(vm: ViewModel, a: Analysis, rows: Row[], i: number): string {
  const d = vm.days[i]!;
  const wd = WEEKDAY[new Date(d.date + "T00:00:00Z").getUTCDay()];
  const nr = vm.reduced ? "not on this card" : "not recorded";
  // Three short lines, the same on every day of a record so the rows below never move: the day
  // between its arrows; the weekday and cycle day; the cycle buttons and Close.
  const cd = a.cycles.length ? cycleDay(a, i) : null;
  const prevCycle = stepTarget(a, i, -1), nextCycle = stepTarget(a, i, 1);
  const cycBtns = a.cycles.length >= 2 ? `<span class="dp-nav"><button type="button" class="small" data-dp="prevcycle" aria-label="Same cycle day, previous cycle"${prevCycle == null ? " disabled" : ""}>◀ Cycle</button><button type="button" class="small" data-dp="nextcycle" aria-label="Same cycle day, next cycle"${nextCycle == null ? " disabled" : ""}>Cycle ▶</button></span>` : "<span></span>";
  const cycText = a.cycles.length ? ` · ${cd ? esc(cd.short) : "outside the cycles found"}` : "";
  // the day's times as written: when they all carry one offset other than the record's usual one, it is said once here
  const offs = new Set([...Object.values(d.entries).flat().map((e) => e.time?.offset), ...vm.procedures.filter((p) => p.date === d.date).map((p) => p.time?.offset), ...vm.answers.filter((x) => x.date === d.date).map((x) => x.time?.offset)].filter((o): o is string => !!o));
  const dayOffset = offs.size === 1 ? [...offs][0]! : null;
  const view: ViewModel = dayOffset && dayOffset !== vm.usualOffset ? { ...vm, usualOffset: dayOffset } : vm;
  const offText = view !== vm ? ` · times in UTC${dayOffset!.replace("-", "−")}` : "";
  return `<div class="dp-top"><div class="dp-day"><button type="button" class="small" data-dp="prev" aria-label="Previous day"${i === 0 ? " disabled" : ""}>◀</button><h2 id="dp-title">${esc(fmtDate(d.date))}</h2><button type="button" class="small" data-dp="next" aria-label="Next day"${i === vm.days.length - 1 ? " disabled" : ""}>▶</button></div>
<p class="dp-info"><span class="dp-wd">${wd}</span>${cycText}${offText}</p>
<div class="dp-actions">${cycBtns}<button type="button" class="small" data-dp="close">Close</button></div></div>
<dl class="dp-rows">${rows.map((r) => `<div><dt>${esc(r.label)}</dt>${rowValue(view, r, d, i, nr)}</div>`).join("")}</dl>`;
}

/** A row's value on a day: one value with its time, or the day's entries in time order, each with its time. */
function rowValue(vm: ViewModel, r: Row, d: DayRec, i: number, nr: string): string {
  const v = r.value(d, i);
  if (v == null) return `<dd class="nr">${nr}</dd>`;
  const es = r.key ? d.entries[r.key] ?? [] : [];
  const at = (t: Stamp | null) => (t ? ` <span class="dp-time">at ${esc(stampText(t, vm.usualOffset))}</span>` : "");
  // several distinct untimed items of a set series are one value; anything else with more than one entry is listed,
  // a repeat as often as it was recorded (two pain scores of 5 are two entries), and nothing is merged
  const repeats = r.set && new Set(es.map((e) => JSON.stringify(e.value ?? e.text))).size < es.length;
  const list = es.length > 1 && r.fmt && (!r.set || repeats || es.some((e) => e.time));
  if (!list) return `<dd>${esc(v)}${es.length === 1 || (r.set && es.length) ? at(es[0]!.time) : ""}</dd>`;
  const mixed = es.some((e) => e.time) && es.some((e) => !e.time);
  const disagree = r.key === "bleeding" && d.bleedDisagree ? `<span class="dp-disagree">Entries for this day disagree:</span> ` : "";
  return `<dd>${disagree}<span class="sr">${es.length} entries: </span><ul class="dp-entries">${es.map((e) => `<li>${esc(r.fmt!(e))}${e.time ? at(e.time) : mixed ? ` <span class="dp-time">(no time)</span>` : ""}</li>`).join("")}</ul></dd>`;
}

/** The same cycle day in the previous (-1) or next (+1) cycle, or null when there is none. */
export function stepTarget(a: Analysis, i: number, dir: -1 | 1): number | null {
  const cd = cycleDay(a, i);
  if (!cd) {
    // before the first period: the next cycle is the first one
    if (dir === 1 && a.cycles.length && i < a.cycles[0]!.s) return a.cycles[0]!.s;
    return null;
  }
  const n = a.cycles[cd.k + dir];
  if (!n) return null;
  return n.s + Math.min(cd.day - 1, (n.length ?? n.daysSoFar) - 1);
}

/** Before a day is chosen. Docked (wide screens): what the panel is for and the record in one line,
 *  in the panel's footprint. Narrow screens show only the one-line bar (CSS picks which). */
export function idleBody(vm: ViewModel, a: Analysis): string {
  return `<p class="dp-bar">Tap a day to see its entries.</p><div class="dp-top"><h2 id="dp-title">One day</h2></div>
<div class="dp-idle-full"><p>Select a day in the calendar, the cycles or a chart to see everything recorded on it. Then step with the buttons or the arrow keys: ◀ ▶ (Left, Right) move a day; ◀ Cycle and Cycle ▶ (Up, Down) go to the same cycle day in the cycle before or after.</p>
<p class="note">${esc(fmtRange(vm.window.start, vm.window.end))}: ${a.periods.length} period${a.periods.length === 1 ? "" : "s"}, ${vm.days.filter((d) => d.n > 0).length} days with entries.</p></div>`;
}

/* ---------------- the controller ---------------- */

interface State { vm: ViewModel; a: Analysis; rows: Row[]; pinned: number | null; shown: number | null; cell: HTMLElement | null }
let st: State | null = null;

const el = () => document.getElementById("day");
const live = () => document.getElementById("dp-live");

export function attachDayPanel(vm: ViewModel, a: Analysis): void {
  st = { vm, a, rows: rowsFor(vm, a), pinned: null, shown: null, cell: null };
  const p = el();
  if (!p) return;
  p.hidden = false;
  p.dataset.state = "idle";
  p.innerHTML = `<div class="dp-body">${idleBody(vm, a)}</div><p class="sr" id="dp-live" aria-live="polite"></p>`;
  // keyboard: the first calendar day is in the tab order
  document.querySelector<HTMLElement>(".cal [data-i]")?.setAttribute("tabindex", "0");
  for (const c of document.querySelectorAll<HTMLElement>(".cal [data-i], .strip [data-i]")) if (!c.hasAttribute("tabindex")) c.setAttribute("tabindex", "-1");
}

export function detachDayPanel(): void {
  st = null;
  const p = el();
  if (p) { p.hidden = true; p.innerHTML = ""; }
}

function render(i: number | null) {
  if (!st) return;
  const body = el()?.querySelector(".dp-body");
  if (!body) return;
  if (st.shown === i) return;
  st.shown = i;
  body.innerHTML = i == null ? idleBody(st.vm, st.a) : dayBody(st.vm, st.a, st.rows, i);
  // narrow screens: "idle" is the one-line bar, "day" the sheet
  el()!.dataset.state = i == null ? "idle" : "day";
  mark(i);
}

/** Outline the day in every chart that has it. */
function mark(i: number | null) {
  for (const e of document.querySelectorAll(".sel-day")) e.classList.remove("sel-day");
  if (i == null) return;
  for (const e of document.querySelectorAll(`#app [data-i="${i}"]`)) e.classList.add("sel-day");
}

/** Hover preview, only where the panel is docked: on narrow screens it would open and close the sheet. */
const docked = () => { const p = el(); return !!p && getComputedStyle(p).position !== "fixed"; };
export function preview(i: number) { if (st && st.pinned == null && docked()) render(i); }
export function endPreview() { if (st && st.pinned == null) render(null); }

/** Pin a day; `from` is the element it was chosen from (focus moves there for keyboard use). */
export function pin(i: number, from?: HTMLElement | null, announce = true) {
  if (!st) return;
  i = Math.max(0, Math.min(st.vm.days.length - 1, i));
  st.pinned = i;
  render(i);
  // focus the same kind of cell for the new day: calendar or cycle strip
  const scope = from?.closest(".cal, ol.cycles, .chart") ?? st.cell?.closest(".cal, ol.cycles, .chart") ?? document.querySelector(".cal");
  const target = scope?.querySelector<HTMLElement>(`[data-i="${i}"]`) ?? document.querySelector<HTMLElement>(`.cal [data-i="${i}"]`);
  if (target) {
    if (st.cell && st.cell !== target && st.cell.matches(".cal [data-i], .strip [data-i]")) st.cell.setAttribute("tabindex", "-1");
    if (target.matches(".cal [data-i], .strip [data-i]")) { target.setAttribute("tabindex", "0"); target.focus({ preventScroll: true }); }
    st.cell = target;
    keepVisible(target);
  }
  if (announce) {
    const d = st.vm.days[i]!;
    const cd = cycleDay(st.a, i);
    // the date, the day's bleeding state, the cycle day, and the other values recorded that day
    const vals = st.rows.slice(1).map((r) => { const v = r.value(d, i); return v == null ? null : `${r.label} ${v}`; }).filter(Boolean);
    live()!.textContent = `${fmtDate(d.date)}: ${bleedWords(d, st.vm.reduced)}${cd ? `, cycle day ${cd.day}` : ""}${vals.length ? `. ${vals.join("; ")}` : ""}`;
  }
}

export function unpin() {
  if (!st) return;
  st.pinned = null;
  render(null);
  st.cell?.focus({ preventScroll: true });
  live()!.textContent = "Day closed";
}

/** Scroll only when the cell is hidden: behind the sheet, or outside the viewport. */
function keepVisible(c: HTMLElement) {
  const r = c.getBoundingClientRect();
  const sheet = el()!;
  const docked = getComputedStyle(sheet).position !== "fixed";
  const bottom = docked ? innerHeight : sheet.getBoundingClientRect().top;
  // when it must scroll, it centres the cell in the space left, so the next steps do not scroll again
  if (r.top < 0 || r.bottom > bottom) scrollBy({ top: r.top + r.height / 2 - bottom / 2, behavior: "instant" as ScrollBehavior });
}

/** Arrow-key targets: a day, a cycle (same cycle day), the ends of the cycle. */
export function stepKey(key: string): number | null {
  if (!st || st.pinned == null) return null;
  const i = st.pinned;
  const cycles = st.a.cycles;
  const ci = [...cycles].map((c, k) => ({ c, k })).reverse().find(({ c }) => c.s <= i);
  const len = (c: (typeof cycles)[number]) => c.length ?? c.daysSoFar;
  switch (key) {
    case "ArrowRight": return i + 1;
    case "ArrowLeft": return i - 1;
    case "ArrowDown": case "ArrowUp": {
      if (!cycles.length) return key === "ArrowDown" ? i + 28 : i - 28;
      return stepTarget(st.a, i, key === "ArrowDown" ? 1 : -1) ?? i;
    }
    case "Home": return ci ? ci.c.s : 0;
    case "End": return ci ? ci.c.s + len(ci.c) - 1 : st.vm.days.length - 1;
  }
  return null;
}

/** After charts are redrawn (resize, a chart opened), mark the shown day again. */
export function remark() { if (st) mark(st.shown); }

export const isPinned = () => st?.pinned != null;
export const pinnedDay = () => st?.pinned ?? null;
