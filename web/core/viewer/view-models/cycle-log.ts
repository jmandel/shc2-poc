/**
 * web/core/viewer/view-models/cycle-log.ts — Pure-TS helpers, day-panel logic,
 * calendar/heatmap extraction, and SVG layout math for CycleLogCard.
 *
 * Builds directly on web/core/viewer/{transform,derive,figo,vitals,vocab,dates}.ts.
 * 100% pure TypeScript — zero React, zero DOM, zero HTML strings, zero Node APIs.
 */
import { TERMS } from "../../../site/shared/terms.ts";
import { fmtDate, fmtRange, fmtShort, median, MONTHS } from "../dates.ts";
import {
  fmtPartial,
  PARAMS,
  pauseWord,
  risesAcross,
  type Analysis,
  type Cycle,
} from "../derive.ts";
import {
  recordEndDate,
  stampText,
  type DayRec,
  type Entry,
  type Interval,
  type OtherSeries,
  type Stamp,
  type ViewModel,
} from "../transform.ts";
import { numericParts } from "../vitals.ts";
import {
  ENERGY_NAMES,
  FLOW_NAMES,
  MOOD_NAMES,
  MUCUS_NAMES,
  OVTEST_NAMES,
  SEX_NAMES,
  TEST_NAMES,
  unitLabel,
} from "../vocab.ts";

/* ---------- Visual Palette & Basic Formatters ---------- */

export const FLOW_FILL = ["#ffffff", "#f1d3cc", "#d4877a", "#a8463a", "#33100b"] as const;
export const FLOW_WORDS = ["no flow", "spotting", "light flow", "moderate flow", "heavy flow"] as const;
export const CYCLE_INK = "#1d2733";
export const CYCLE_MUTED = "#5b6673";
export const CYCLE_LINE = "#2c4a6e";

const WEEKDAY = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
const numFmt = new Intl.NumberFormat("en-US");

export const fmtCount = (n: number): string => numFmt.format(n);
export const plural = (n: number, one: string, many = one + "s"): string =>
  `${n} ${n === 1 ? one : many}`;
export const recWord = (vm: ViewModel): string => (vm.reduced ? "on this card" : "recorded");
export const reducedLine = (vm: ViewModel): string =>
  vm.reduced
    ? " The record was reduced to fit: what follows is what the card holds, which may be coarser or less than was logged."
    : "";
export const hm = (min: number): string =>
  `${Math.floor(min / 60)} h ${String(Math.round(min % 60)).padStart(2, "0")}`;

export function fmtCycleBytesShort(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)} MB`;
  if (n >= 10_000) return `${Math.round(n / 1000)} KB`;
  return `${numFmt.format(n)} B`;
}

export function bleedClass(d: DayRec): string {
  if (d.bleeding === true) return d.flow != null && d.flow > 0 ? `f${d.flow}` : "fb";
  if (d.bleeding === false) return "f0";
  return "nr";
}

export function bleedWords(d: DayRec, reduced = false): string {
  if (d.bleeding === true) {
    return d.flow != null && d.flow > 0
      ? `bleeding, ${FLOW_WORDS[d.flow]}`
      : "bleeding, amount not given";
  }
  if (d.bleeding === false) return "no bleeding, recorded";
  return reduced ? "bleeding not on this card" : "bleeding not recorded";
}

export function fmtBirth(b: string): string {
  if (/^\d{4}-\d{2}-\d{2}/.test(b)) return fmtDate(b.slice(0, 10));
  if (/^\d{4}-\d{2}$/.test(b)) return `${MONTHS[+b.slice(5, 7) - 1]} ${b.slice(0, 4)}`;
  return b;
}

export function ageOn(b: string, on: string): number | null {
  const y = +on.slice(0, 4) - +b.slice(0, 4);
  if (/^\d{4}-\d{2}-\d{2}$/.test(b)) return on.slice(5) >= b.slice(5, 10) ? y : y - 1;
  if (/^\d{4}-\d{2}$/.test(b)) {
    const bm = b.slice(5, 7);
    const om = on.slice(5, 7);
    if (om === bm) return null;
    return om > bm ? y : y - 1;
  }
  return null;
}

export function niceStep(raw: number): number {
  const p = 10 ** Math.floor(Math.log10(raw || 1));
  return [1, 2, 5, 10].map((k) => k * p).find((x) => x >= raw) ?? raw;
}

export function isVitalPair(s: OtherSeries): boolean {
  const p = numericParts(s);
  return p.length === 2 && p[0]!.unit === p[1]!.unit;
}

export function analyseRises(vm: ViewModel): number[] {
  const bbt = vm.days.some((d) => d.bbt != null);
  return risesAcross(
    vm.days.map((d) => (bbt ? d.bbt : d.skinTemp)),
    (bbt ? vm.bbtUnit : vm.skinTemp?.unit) === "[degF]" ? 0.4 : 0.2,
  );
}

/** Pure text wrapper for SVG lines (returns wrapped lines and total height). */
export function wrapSvgLines(
  text: string,
  fs: number,
  maxW: number,
): { lines: string[]; lh: number; h: number } {
  const per = Math.max(4, Math.floor(maxW / (fs * 0.58)));
  const lines: string[] = [];
  let line = "";
  for (let word of text.split(/\s+/)) {
    while (word.length > per) {
      if (line) {
        lines.push(line);
        line = "";
      }
      lines.push(word.slice(0, per));
      word = word.slice(per);
    }
    if (!line) line = word;
    else if ((line + " " + word).length <= per) line += " " + word;
    else {
      lines.push(line);
      line = word;
    }
  }
  if (line) lines.push(line);
  const lh = fs * 1.2;
  return { lines, lh, h: lines.length * lh };
}

export interface MonthTickData {
  lines: number[];
  labels: { x: number; text: string }[];
}

export function computeMonthTicks(vm: ViewModel, px: number, fs: number, w: number): MonthTickData {
  const month = 30.4 * px;
  const style = month >= fs * 2.6 ? 3 : month >= fs * 1.1 ? 1 : 0;
  const lines: number[] = [];
  const labels: { x: number; text: string }[] = [];
  vm.days.forEach((d, i) => {
    if (d.date.slice(8) !== "01" && i !== 0) return;
    const x = i * px;
    if (d.date.slice(8) === "01") lines.push(x);
    const mo = +d.date.slice(5, 7);
    const name = MONTHS[mo - 1] ?? "";
    const lab = style === 3 ? name : style === 1 ? name[0] ?? "" : mo % 3 === 1 ? name : "";
    if (!lab || x + 2 + fs * 0.75 * lab.length > w) return;
    if (i === 0 && d.date.slice(8) !== "01" && (30 - +d.date.slice(8)) * px < fs * 0.6 * lab.length) {
      return;
    }
    labels.push({ x: x + 2, text: lab });
  });
  return { lines, labels };
}

/* ---------- Snapshot / Overview / Context Extractors ---------- */

export interface SnapshotCategory {
  label: string;
  count: number;
  color: string;
  pct: number;
}

export interface CycleSnapshotData {
  loggedDays: number;
  windowDays: number;
  dayPct: number;
  entryCount: number;
  rcDetail: string;
  totalDataEntries: number;
  categories: SnapshotCategory[];
  hasEpisodes: boolean;
  episodeLabel: string;
  episodeCount: number;
  episodeSub: string;
}

export function extractCycleSnapshot(vm: ViewModel, a: Analysis): CycleSnapshotData {
  const loggedDays = vm.days.filter((d) => d.n > 0).length;
  const dayPct = vm.window.days > 0 ? Math.round((100 * loggedDays) / vm.window.days) : 0;

  const countKeys = (keys: string[]) => {
    let total = 0;
    for (const d of vm.days) {
      for (const k of keys) total += d.entries[k]?.length ?? 0;
    }
    return total;
  };
  const customEntries =
    vm.otherSeries.reduce((s, o) => s + o.values.length, 0) + vm.otherEntries.length;
  const contextEntries =
    vm.conditions.length +
    vm.intervals.length +
    vm.procedures.length +
    vm.surgicalHistory.length +
    vm.answers.length;

  const rawCats = [
    { label: TERMS.bleeding, count: countKeys(["bleeding", "volume"]), color: "#a8463a" },
    { label: "Pain & symptoms", count: countKeys(["pain", "symptoms"]), color: "#d97706" },
    {
      label: "Temperature & fertility",
      count: countKeys(["bbt", "skinTemp", "mucus", "ovTest", "pdgTest", "pregTest"]),
      color: "#0d9488",
    },
    { label: "Wellbeing & sex", count: countKeys(["mood", "energy", "sleep", "sex"]), color: "#2563eb" },
    { label: "Medications & pill", count: countKeys(["meds", "pill"]), color: "#7c3aed" },
    { label: "Vitals & custom", count: customEntries, color: "#0284c7" },
    { label: "Context & answers", count: contextEntries, color: "#64748b" },
  ].filter((c) => c.count > 0);

  const totalDataEntries = rawCats.reduce((s, c) => s + c.count, 0);
  const categories: SnapshotCategory[] = rawCats.map((c) => ({
    ...c,
    pct: totalDataEntries > 0 ? Math.round((100 * c.count) / totalDataEntries) : 0,
  }));

  const rc = vm.resourceCounts ?? {};
  const rcParts: string[] = [];
  if (rc.Observation) rcParts.push(`${numFmt.format(rc.Observation)} Obs`);
  if (rc.MedicationStatement) rcParts.push(`${numFmt.format(rc.MedicationStatement)} Med`);
  if (rc.Procedure) rcParts.push(`${numFmt.format(rc.Procedure)} Proc`);
  if (rc.Condition) rcParts.push(`${numFmt.format(rc.Condition)} Cond`);
  const rcDetail = rcParts.length ? rcParts.join(" · ") : "FHIR R4 Bundle";

  const counted = a.cycles.filter((c) => c.length != null && c.used);
  const lens = counted.map((c) => c.length!);
  const rawMedLen = median(lens);
  const medLen = rawMedLen != null ? Math.round(rawMedLen) : null;
  const bleedDays = a.episodes.reduce((s, e) => s + e.bleedDays, 0);
  const periodCount = a.periods.length;
  const spottingCount = Math.max(0, a.episodes.length - periodCount);
  const periodBleedDays = a.periods.reduce((s, e) => s + e.bleedDays, 0);
  const spottingNote = spottingCount > 0 ? ` · +${spottingCount} spotting` : "";

  return {
    loggedDays,
    windowDays: vm.window.days,
    dayPct,
    entryCount: vm.entryCount,
    rcDetail,
    totalDataEntries,
    categories,
    hasEpisodes: a.episodes.length > 0,
    episodeLabel:
      periodCount > 0
        ? a.allWithdrawal
          ? periodCount === 1
            ? "Withdrawal bleed"
            : "Withdrawal bleeds"
          : periodCount === 1
            ? "Period"
            : "Periods"
        : a.episodes.length === 1
          ? "Spotting episode"
          : "Spotting episodes",
    episodeCount: periodCount > 0 ? periodCount : a.episodes.length,
    episodeSub:
      periodCount > 0
        ? medLen != null
          ? spottingCount > 0
            ? `median ${medLen}d (${Math.min(...lens)}–${Math.max(...lens)}d)${spottingNote}`
            : `median ${medLen}d · range ${Math.min(...lens)}–${Math.max(...lens)}d`
          : `${plural(periodBleedDays, "bleeding day")}${spottingNote}`
        : plural(bleedDays, "spotting day"),
  };
}

export interface EndContextData {
  endDate: string;
  rows: { label: string; value: string }[];
  pauseNote: string | null;
}

export function extractEndContext(vm: ViewModel, a: Analysis): EndContextData | null {
  const end = vm.window.end;
  const endRef = recordEndDate(vm);
  const rows: { label: string; value: string }[] = [];
  const atEnd = (g: Interval["group"]) =>
    endRef ? vm.intervals.filter((iv) => iv.group === g && iv.start <= endRef && iv.end >= endRef) : [];
  const since = (iv: Interval) => `${iv.label}, from ${fmtDate(iv.start)} to the end of the record`;
  const preg = atEnd("pregnancy");
  const lact = atEnd("lactation");
  const contra = atEnd("contraception");
  if (preg.length) rows.push({ label: "Pregnancy", value: preg.map(since).join("; ") });
  if (lact.length) rows.push({ label: "Breastfeeding", value: lact.map(since).join("; ") });
  const anyContra = vm.intervals.filter((iv) => iv.group === "contraception");
  if (contra.length) {
    rows.push({ label: "Contraception", value: contra.map(since).join("; ") });
  } else if (anyContra.length) {
    const last = [...anyContra].sort((x, y) => (x.end < y.end ? -1 : 1)).at(-1)!;
    rows.push({
      label: "Contraception",
      value: `nothing ${recWord(vm)} after ${fmtDate(last.end)} (the last entry: ${last.label.toLowerCase()}, ${fmtRange(last.start, last.end)})`,
    });
  }
  const procs = [...vm.surgicalHistory, ...vm.procedures];
  if (procs.length) {
    const p = procs.at(-1)!;
    rows.push({
      label: "Latest procedure",
      value: `${p.label}, ${fmtPartial(p.date)}${vm.surgicalHistory.includes(p) ? " (before this record)" : ""}`,
    });
  }
  const tests = vm.days.filter((d) => d.pregTest);
  if (tests.length) {
    const t = tests.at(-1)!;
    rows.push({
      label: "Latest pregnancy test",
      value: `${TEST_NAMES[t.pregTest!].toLowerCase()}, ${fmtDate(t.date)}`,
    });
  }
  if (!rows.length) return null;
  const pauseNote = a.endPause
    ? `${pauseWord(a.endPause)} is recorded to the end of the record, so the time since the last ${a.allWithdrawal ? "bleed" : "period"} is not a cycle length; the cycle findings below cover the cycles before it.`
    : null;
  return { endDate: end, rows, pauseNote };
}

export function extractReportedContext(vm: ViewModel): { label: string; value: string }[] {
  const rows: { label: string; value: string }[] = [];
  if (vm.conditions.length) {
    rows.push({
      label: "Reported conditions",
      value: vm.conditions
        .map(
          (c) =>
            `${c.label}${c.known ? "" : " (code not recognised)"}${c.status ? `, ${c.status}` : ""}${c.onset ? `, since ${fmtPartial(c.onset)}` : ""}`,
        )
        .join("; "),
    });
  }
  if (vm.surgicalHistory.length) {
    rows.push({
      label: "Surgery before this record",
      value: vm.surgicalHistory.map((p) => `${p.label}, ${fmtPartial(p.date)}`).join("; "),
    });
  }
  if (vm.source) {
    rows.push({
      label: TERMS.source,
      value: `${vm.source.name}${vm.source.version ? ` ${vm.source.version}` : ""}`,
    });
  }
  return rows;
}

/* ---------- Month Calendar & Cycle-Day Heatmap ---------- */

export interface CalendarCell {
  kind: "out" | "day";
  key: string;
  dayIndex: number;
  className: string;
  ariaLabel: string;
}

export interface CalendarMonthRow {
  ym: string;
  label: string;
  cells: CalendarCell[];
}

export function buildDayCellMeta(
  vm: ViewModel,
  i: number,
  isProc = false,
): { className: string; ariaLabel: string } {
  const d = vm.days[i]!;
  const nb = d.entries.bleeding?.length ?? 0;
  const cls = [
    "c",
    bleedClass(d),
    isProc ? "proc" : "",
    nb > 1 ? "multi" : "",
    d.bleedDisagree ? "disagree" : "",
  ]
    .filter(Boolean)
    .join(" ");
  const ariaLabel = `${fmtDate(d.date)}: ${bleedWords(d, vm.reduced)}${
    nb > 1 ? `, the heaviest of ${nb} bleeding entries` : ""
  }${d.bleedDisagree ? ", entries disagree (bleeding and no bleeding)" : ""}${
    isProc ? ", procedure day" : ""
  }`;
  return { className: cls, ariaLabel };
}

export function extractMonthCalendar(vm: ViewModel): CalendarMonthRow[] {
  if (!vm.days.length) return [];
  const rows: CalendarMonthRow[] = [];
  const first = vm.window.start;
  const last = vm.window.end;
  let y = +first.slice(0, 4);
  let m = +first.slice(5, 7);
  const procDays = new Set(vm.procedures.map((p) => p.date));

  while (`${y}-${String(m).padStart(2, "0")}` <= last.slice(0, 7)) {
    const ym = `${y}-${String(m).padStart(2, "0")}`;
    const nDays = new Date(Date.UTC(y, m, 0)).getUTCDate();
    const cells: CalendarCell[] = [];
    for (let d = 1; d <= nDays; d++) {
      const date = `${ym}-${String(d).padStart(2, "0")}`;
      if (date < first || date > last) {
        cells.push({
          kind: "out",
          key: `out-${date}`,
          dayIndex: -1,
          className: "c out",
          ariaLabel: "",
        });
        continue;
      }
      const i = vm.index(date);
      const meta = buildDayCellMeta(vm, i, procDays.has(date));
      cells.push({
        kind: "day",
        key: date,
        dayIndex: i,
        className: meta.className,
        ariaLabel: meta.ariaLabel,
      });
    }
    const label = m === 1 || ym === first.slice(0, 7) ? `${MONTHS[m - 1]} ${y}` : MONTHS[m - 1]!;
    rows.push({ ym, label, cells });
    m++;
    if (m > 12) {
      m = 1;
      y++;
    }
  }
  return rows;
}

export interface HeatRowInput {
  id: string;
  labelBold?: string;
  unknownCode?: boolean;
  labelRest: string;
  f: (i: number) => number | null;
  agg: "share" | "mean";
}

export interface HeatMatrixData {
  K: number;
  B: number;
  colsTemplate: string;
  bleedWord: string;
  onsetTicks: number[];
  rows: {
    id: string;
    labelBold?: string;
    unknownCode?: boolean;
    labelRest: string;
    fromOnset: string[];
    beforeNext: string[];
  }[];
}

export function computeCycleHeatMatrix(a: Analysis, rows: HeatRowInput[]): HeatMatrixData | null {
  if (!a.cycles.length || !rows.length) return null;
  const complete = a.cycles.filter((c) => c.length != null);
  const K = Math.round(Math.max(7, Math.min(25, (median(complete.map((c) => c.length!)) ?? 24) - 10)));
  const B = complete.length ? 10 : 0;
  const colsTemplate = `repeat(${K},minmax(0,1fr))${B ? ` 0.5em repeat(${B},minmax(0,1fr))` : ""}`;

  const toClass = (v: number | null): string => {
    if (v == null) return "h hx";
    const lvl = v <= 0 ? 0 : v <= 0.2 ? 1 : v <= 0.4 ? 2 : v <= 0.6 ? 3 : v <= 0.8 ? 4 : 5;
    return `h h${lvl}`;
  };
  const agg = (vals: number[], how: HeatRowInput["agg"]) =>
    vals.length ? vals.reduce((s, v) => s + v, 0) / vals.length / (how === "mean" ? 10 : 1) : null;

  const computedRows = rows.map((r) => {
    const fromOnset: string[] = [];
    for (let k = 0; k < K; k++) {
      const vals: number[] = [];
      for (const c of a.cycles) {
        if (k < (c.length ?? c.daysSoFar)) {
          const v = r.f(c.s + k);
          if (r.agg === "share") vals.push(v ? 1 : 0);
          else if (v != null) vals.push(v);
        }
      }
      fromOnset.push(toClass(agg(vals, r.agg)));
    }
    const beforeNext: string[] = [];
    for (let j = B; j >= 1; j--) {
      const vals: number[] = [];
      for (const c of complete) {
        const v = r.f(c.s + c.length! - j);
        if (r.agg === "share") vals.push(v ? 1 : 0);
        else if (v != null) vals.push(v);
      }
      beforeNext.push(toClass(agg(vals, r.agg)));
    }
    return {
      id: r.id,
      labelBold: r.labelBold,
      unknownCode: r.unknownCode,
      labelRest: r.labelRest,
      fromOnset,
      beforeNext,
    };
  });

  return {
    K,
    B,
    colsTemplate,
    bleedWord: a.allWithdrawal ? "bleed" : "period",
    onsetTicks: [1, 7, 14, 21].filter((t) => t <= K),
    rows: computedRows,
  };
}

/* ---------- Day Panel Pure Logic (migrated from viewer/src/daypanel.ts) ---------- */

export interface DayPanelRowDef {
  label: string;
  value: (d: DayRec, i: number) => string | null;
  key?: string;
  fmt?: (e: Entry) => string;
  set?: boolean;
}

export function cycleDay(a: Analysis, i: number): { k: number; day: number; short: string } | null {
  for (let k = a.cycles.length - 1; k >= 0; k--) {
    const c = a.cycles[k]!;
    if (c.s > i) continue;
    if (i >= c.s + (c.length ?? c.daysSoFar)) return null;
    return {
      k,
      day: i - c.s + 1,
      short: `cycle day ${i - c.s + 1} ${c.length != null ? `of ${c.length}` : "(cycle open)"}, computed`,
    };
  }
  return null;
}

export function stepTarget(a: Analysis, i: number, dir: -1 | 1): number | null {
  const cd = cycleDay(a, i);
  if (!cd) {
    if (dir === 1 && a.cycles.length && i < a.cycles[0]!.s) return a.cycles[0]!.s;
    return null;
  }
  const n = a.cycles[cd.k + dir];
  if (!n) return null;
  return n.s + Math.min(cd.day - 1, (n.length ?? n.daysSoFar) - 1);
}

export function stepDayByKey(
  vm: ViewModel,
  a: Analysis,
  pinned: number | null,
  key: string,
): number | null {
  if (pinned == null || vm.days.length === 0) return null;
  const i = pinned;
  const cycles = a.cycles;
  const ci = [...cycles]
    .map((c, k) => ({ c, k }))
    .reverse()
    .find(({ c }) => c.s <= i);
  const len = (c: Cycle) => c.length ?? c.daysSoFar;
  switch (key) {
    case "ArrowRight":
      return Math.min(vm.days.length - 1, i + 1);
    case "ArrowLeft":
      return Math.max(0, i - 1);
    case "ArrowDown":
    case "ArrowUp": {
      if (!cycles.length) {
        const next = key === "ArrowDown" ? i + 28 : i - 28;
        return Math.max(0, Math.min(vm.days.length - 1, next));
      }
      return stepTarget(a, i, key === "ArrowDown" ? 1 : -1) ?? i;
    }
    case "Home":
      return ci ? ci.c.s : 0;
    case "End":
      return ci ? ci.c.s + len(ci.c) - 1 : vm.days.length - 1;
    default:
      return null;
  }
}

export function buildDayPanelRows(vm: ViewModel, a: Analysis): DayPanelRowDef[] {
  const has = (k: string) => (a.present[k] ?? 0) > 0;
  const unit = vm.bbtUnit === "[degF]" ? "°F" : "°C";
  const rows: DayPanelRowDef[] = [];
  const temp = (v: number) => `${v.toFixed(2)} ${unit}`;
  const exclSuffix = (e: Entry | undefined) =>
    e?.excluded ? ` (excluded${e.excludeReason ? `: ${e.excludeReason.toLowerCase()}` : ""})` : "";
  const tempEntry = (e: Entry) => `${temp(e.num!)}${exclSuffix(e)}`;
  const bleedEntry = (e: Entry) => {
    const v = e.value as { bleeding: boolean | null; flow: number | null };
    return v.bleeding === false
      ? v.flow === 0
        ? "No (recorded), flow none"
        : "No (recorded)"
      : v.flow != null && v.flow > 0
        ? FLOW_NAMES[v.flow]!
        : "Yes, amount not given";
  };
  const several = (k: string) => (d: DayRec) => (d.entries[k]?.length ?? 0) > 1;

  rows.push({
    label: "Bleeding",
    value: (d) =>
      d.bleedDisagree
        ? "Entries for this day disagree"
        : d.bleeding === true
          ? "Yes"
          : d.bleeding === false
            ? "No (recorded)"
            : null,
    key: "bleeding",
    fmt: bleedEntry,
  });
  if (has("flow")) {
    rows.push({
      label: "Flow",
      value: (d) =>
        d.flow != null
          ? `${FLOW_NAMES[d.flow]!}${several("bleeding")(d) && d.bleeding ? " (the day's heaviest)" : ""}`
          : null,
    });
  }
  if (has("volume")) {
    rows.push({
      label: "Measured fluid",
      value: (d) =>
        d.volume != null ? `${d.volume} mL${several("volume")(d) ? " (the day's total)" : ""}` : null,
      key: "volume",
      fmt: (e) => `${e.num} mL`,
    });
  }
  if (has("pain")) {
    rows.push({
      label: "Pain, 0–10",
      value: (d) => (d.pain != null ? (d.pain === 0 ? "0 (no pain)" : String(d.pain)) : null),
      key: "pain",
      fmt: (e) => (e.num === 0 ? "0 (no pain)" : String(e.num)),
    });
  }
  if (has("symptoms")) {
    rows.push({
      label: "Symptoms",
      value: (d) =>
        d.symptoms.length ? d.symptoms.map((s) => vm.labels.get(s)?.label ?? s).join(", ") : null,
      key: "symptoms",
      fmt: (e) => e.text,
      set: true,
    });
  }
  if (has("bbt")) {
    rows.push({
      label: "Basal temperature",
      value: (d) =>
        d.bbt != null
          ? `${temp(d.bbt)}${exclSuffix(d.entries.bbt?.find((e) => !e.excluded) ?? d.entries.bbt?.[0])}`
          : null,
      key: "bbt",
      fmt: tempEntry,
    });
  }
  if (has("skinTemp") && vm.skinTemp) {
    const su = vm.skinTemp.unit === "[degF]" ? "°F" : "°C";
    const st = (v: number) => `${vm.skinTemp!.kind === "deviation" && v > 0 ? "+" : ""}${v.toFixed(2)} ${su}`;
    rows.push({
      label: vm.skinTemp.kind === "deviation" ? "Skin temperature, from baseline" : "Skin temperature",
      value: (d) =>
        d.skinTemp != null
          ? `${st(d.skinTemp)}${exclSuffix(d.entries.skinTemp?.find((e) => !e.excluded) ?? d.entries.skinTemp?.[0])}`
          : null,
      key: "skinTemp",
      fmt: (e) => `${st(e.num!)}${exclSuffix(e)}`,
    });
  }
  const coded = (
    k: "mucus" | "ovTest" | "pdgTest" | "pregTest" | "sex" | "mood" | "energy",
    label: string,
    names: Record<string, string> | readonly string[],
  ) => {
    if (has(k)) {
      rows.push({
        label,
        value: (d) => (d[k] != null ? (names as any)[d[k] as any] ?? null : null),
        key: k,
        fmt: (e) => (names as any)[e.value as any] ?? String(e.value),
      });
    }
  };
  coded("mucus", "Cervical mucus", MUCUS_NAMES);
  coded("ovTest", "Ovulation test", OVTEST_NAMES);
  coded("pdgTest", "PdG test", TEST_NAMES);
  coded("pregTest", "Pregnancy test", TEST_NAMES);
  coded("sex", "Sexual activity", SEX_NAMES);
  coded("mood", "Mood", MOOD_NAMES);
  coded("energy", "Energy", ENERGY_NAMES);
  if (has("sleep")) {
    rows.push({
      label: "Sleep",
      value: (d) => (d.sleep != null ? hm(d.sleep) : null),
      key: "sleep",
      fmt: (e) => hm(e.num!),
    });
  }
  if (has("pill")) {
    rows.push({
      label: "Contraceptive pill",
      value: (d) => (d.pill != null ? (d.pill ? "Taken" : "Missed") : null),
      key: "pill",
      fmt: (e) => (e.value ? "Taken" : "Missed"),
    });
  }
  if (has("meds")) {
    rows.push({
      label: "Medications",
      value: (d) =>
        d.meds.length
          ? d.meds.map((m) => `${m.label}${m.dose ? ` ${m.dose}` : ""}${m.taken ? "" : " (not taken)"}`).join(", ")
          : null,
      key: "meds",
      fmt: (e) => e.text,
      set: true,
    });
  }
  if (vm.intervals.length) {
    rows.push({
      label: "Context",
      value: (d) => {
        const iv = vm.intervals.filter((x) => x.start <= d.date && d.date <= x.end);
        return iv.length ? iv.map((x) => x.label).join(", ") : null;
      },
    });
  }
  const byTimeLocal = <T extends { time?: Stamp | null }>(xs: T[]) =>
    [...xs].sort((a, b) => (a.time?.minutes ?? 1e9) - (b.time?.minutes ?? 1e9));
  const tAt = (t: Stamp | null | undefined) => (t ? ` (at ${stampText(t, vm.usualOffset)})` : "");
  if (vm.procedures.length) {
    rows.push({
      label: "Procedure",
      value: (d) => {
        const p = byTimeLocal(vm.procedures.filter((x) => x.date === d.date));
        return p.length ? p.map((x) => `${x.label}${tAt(x.time)}`).join(", ") : null;
      },
    });
  }
  if (vm.answers.length) {
    rows.push({
      label: "Answered",
      value: (d) => {
        const x = byTimeLocal(vm.answers.filter((y) => y.date === d.date));
        return x.length ? x.map((y) => `${y.label}: ${y.text}${tAt(y.time)}`).join("; ") : null;
      },
    });
  }
  for (const s of vm.otherSeries.filter((x) => x.vital)) {
    rows.push({
      label: s.label,
      value: (d) => d.vitals[s.key]?.join("; ") ?? null,
      key: s.key,
      fmt: (e) => e.text,
    });
  }
  if (vm.otherSeries.some((x) => !x.vital) || vm.otherEntries.some((o) => o.date)) {
    rows.push({
      label: "Other",
      value: (d) => (d.other.length ? d.other.join("; ") : null),
    });
  }

  const filled = new Map(
    rows.map((r) => [r, vm.days.reduce((n, d, idx) => n + (r.value(d, idx) != null ? 1 : 0), 0)]),
  );
  const lead = rows.filter((r) => r.label === "Bleeding" || r.label === "Flow");
  const rest = rows
    .filter((r) => !lead.includes(r))
    .map((r, k) => ({ r, k }))
    .sort((x, y) => filled.get(y.r)! - filled.get(x.r)! || x.k - y.k)
    .map((x) => x.r);
  return [...lead, ...rest];
}

export interface DayPanelRowView {
  label: string;
  kind: "nr" | "single" | "list";
  nrText?: string;
  text?: string;
  timeText?: string;
  disagree?: boolean;
  items?: { text: string; timeText?: string; noTime?: boolean }[];
}

export interface DayPanelViewData {
  index: number;
  dateLabel: string;
  weekday: string;
  cycText: string;
  offText: string;
  hasCycleButtons: boolean;
  prevCycle: number | null;
  nextCycle: number | null;
  canPrevDay: boolean;
  canNextDay: boolean;
  rows: DayPanelRowView[];
}

export function extractDayPanelView(
  vm: ViewModel,
  a: Analysis,
  rowDefs: DayPanelRowDef[],
  i: number,
): DayPanelViewData {
  const d = vm.days[i]!;
  const wd = WEEKDAY[new Date(d.date + "T00:00:00Z").getUTCDay()]!;
  const nr = vm.reduced ? "not on this card" : "not recorded";
  const cd = a.cycles.length ? cycleDay(a, i) : null;
  const prevCycle = stepTarget(a, i, -1);
  const nextCycle = stepTarget(a, i, 1);
  const cycText = a.cycles.length ? ` · ${cd ? cd.short : "outside the cycles found"}` : "";

  const offs = new Set(
    [
      ...Object.values(d.entries)
        .flat()
        .map((e) => e.time?.offset),
      ...vm.procedures.filter((p) => p.date === d.date).map((p) => p.time?.offset),
      ...vm.answers.filter((x) => x.date === d.date).map((x) => x.time?.offset),
    ].filter((o): o is string => !!o),
  );
  const dayOffset = offs.size === 1 ? [...offs][0]! : null;
  const usualOffset = dayOffset && dayOffset !== vm.usualOffset ? dayOffset : vm.usualOffset;
  const offText =
    dayOffset && dayOffset !== vm.usualOffset ? ` · times in UTC${dayOffset.replace("-", "−")}` : "";

  const rows: DayPanelRowView[] = rowDefs.map((r) => {
    const v = r.value(d, i);
    if (v == null) return { label: r.label, kind: "nr", nrText: nr };
    const es = r.key ? (d.entries[r.key] ?? []) : [];
    const repeats = r.set && new Set(es.map((e) => JSON.stringify(e.value ?? e.text))).size < es.length;
    const isList = es.length > 1 && Boolean(r.fmt) && (!r.set || repeats || es.some((e) => e.time));
    if (!isList) {
      const t = es.length === 1 || (r.set && es.length) ? es[0]!.time : null;
      return {
        label: r.label,
        kind: "single",
        text: v,
        timeText: t ? stampText(t, usualOffset) : undefined,
      };
    }
    const mixed = es.some((e) => e.time) && es.some((e) => !e.time);
    return {
      label: r.label,
      kind: "list",
      disagree: r.key === "bleeding" && d.bleedDisagree,
      items: es.map((e) => ({
        text: r.fmt!(e),
        timeText: e.time ? stampText(e.time, usualOffset) : undefined,
        noTime: !e.time && mixed,
      })),
    };
  });

  return {
    index: i,
    dateLabel: fmtDate(d.date),
    weekday: wd,
    cycText,
    offText,
    hasCycleButtons: a.cycles.length >= 2,
    prevCycle,
    nextCycle,
    canPrevDay: i > 0,
    canNextDay: i < vm.days.length - 1,
    rows,
  };
}

export function formatDayAnnouncement(
  vm: ViewModel,
  a: Analysis,
  rows: DayPanelRowDef[],
  i: number,
): string {
  const d = vm.days[i]!;
  const cd = cycleDay(a, i);
  const vals = rows
    .slice(1)
    .map((r) => {
      const v = r.value(d, i);
      return v == null ? null : `${r.label} ${v}`;
    })
    .filter(Boolean);
  return `${fmtDate(d.date)}: ${bleedWords(d, vm.reduced)}${cd ? `, cycle day ${cd.day}` : ""}${
    vals.length ? `. ${vals.join("; ")}` : ""
  }`;
}

export { unitLabel };
