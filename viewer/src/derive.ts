/**
 * derive.ts — everything the viewer computes from the per-day facts.
 *
 * Nothing here is carried in the Bundle (no precomputed clinical summary travels
 * in it); the page labels all of it as computed.
 *
 * The rules:
 *  - bleeding episodes are built from bleeding-true days, tolerating
 *    a one-day unrecorded gap inside an episode;
 *  - an episode is a period if it has light-or-heavier flow, or (no flow layer)
 *    at least two bleeding days; otherwise it is spotting;
 *  - cycles run onset to onset of successive periods;
 *  - long stretches without bleeding are reported with how much was tracked.
 * Added here:
 *  - a cycle is not used for the length range when its first period touches the
 *    window start (onset may be earlier), or when it is much longer than the
 *    person's other cycles AND contains a long stretch with no entries of any
 *    kind (a period may have gone unlogged);
 *  - bleeds during combined pill / patch / ring are named withdrawal bleeds;
 *  - before/after comparisons around procedures and contraception changes;
 *  - per-cycle fertility signs (LH surge, peak mucus, temperature shift);
 *  - the person's own statements of logging completeness decide whether a cycle can be
 *    trusted, where the record has one, instead of the guesses above;
 *  - after a hysterectomy or endometrial ablation, absent bleeding is expected: no
 *    amenorrhoea, cycle-length or "unlogged period" inferences are made after it;
 *  - the pattern in FIGO terms (figo.ts), measured fluid volume per period, and the person's
 *    screening answers set beside what the log shows.
 */
import { addDays, dayDiff, fmtDate, fmtRange, fmtShort, median } from "./dates.ts";
import { coverageOn, type CoverageFact, type DayRec, type Interval, type ProcedureFact, type ViewModel } from "./transform.ts";
import { BLEEDING_ENDS_AFTER, MENOPAUSAL_CONDITIONS, MUCUS_ORDER, SURGICAL_MENOPAUSE_AFTER } from "./vocab.ts";
import { CRITERIA, figoPattern, pcosIrregular, type Finding } from "./figo.ts";
import { readingsText, vitalMedianText } from "./vitals.ts";

export const PARAMS = {
  /** unrecorded days tolerated inside one bleeding episode */
  episodeGapDays: 1,
  /** stretches without recorded bleeding at least this long are reported */
  noBleedReportDays: 60,
  /** a cycle this many times the person's typical length ... */
  suspectRatio: 1.5,
  /** ... that also holds a run of days with no entries at all at least this long (and at least half the typical length) */
  suspectGapMinDays: 14,
  /** "regular" for rule (2): the other cycles' longest minus shortest at most this share of their median */
  regularSpreadShare: 0.35,
  /** caveat when explicit "no bleeding" covers less than this share of the days between periods */
  explicitNoShare: 0.4,
  /** days before a period counted as "premenstrual" */
  premenstrualDays: 7,
};

export interface Episode {
  kind: "period" | "spotting";
  s: number; e: number; start: string; end: string;
  bleedDays: number; span: number;
  flowKnown: boolean; peakFlow: number | null; heavyDays: number;
  atStart: boolean; atEnd: boolean;
  /** label of a hormonal method (combined pill/patch/ring) covering the onset */
  withdrawal: string | null;
}

export interface Fertility {
  bbtCount: number; mucusCount: number; ovCount: number;
  /** cycle day (1-based) of the first positive LH test */
  lhDay: number | null;
  /** cycle day of the last day of the most fertile mucus type seen (watery or egg white) */
  peakMucusDay: number | null;
  /** cycle day of the first of three higher temperatures (3-over-6 rule) */
  shiftDay: number | null;
  coverline: number | null;
  /** days from the temperature shift to the day before the next period */
  highPhase: number | null;
}

export interface Cycle {
  idx: number;
  period: Episode;
  start: string; s: number;
  next: string | null;
  length: number | null;
  /** for the open last cycle: days from onset to the window end */
  daysSoFar: number;
  startUncertain: boolean;
  suspect: boolean;
  /** why: a long run with no entries at all, no "no bleeding" entries where a period would be expected, the person's own statement that the log is incomplete or uncertain, or a pregnancy recorded inside it */
  suspectWhy: "gap" | "no-negatives" | "stated" | "pregnancy" | null;
  /** a pregnancy recorded inside the cycle (complete or still open at the end of the window) */
  pregnancy: Interval | null;
  /** the completeness statement that decided it, if any */
  statement: CoverageFact | null;
  typical: number | null;
  /** longest run of days with no entries at all, after the period */
  gap: { s: number; e: number; len: number } | null;
  bleedFactDays: number; explicitNoDays: number;
  spotting: Episode[];
  peakPain: number | null;
  fert: Fertility;
  used: boolean;
}

export interface Stretch { s: number; e: number; len: number; factDays: number; explicitNo: number; gap: number; kind: "before-first" | "between" | "since-last" | "whole"; context: Interval[] }

export interface Statement { text: string; caution?: boolean }

/** Measured fluid for one period: per-day values (null = not measured) and the total of the measured days. */
export interface VolumeRow { period: Episode; perDay: { date: string; ml: number | null; flow: number | null }[]; total: number; measuredDays: number; complete: boolean }

/** A screening answer next to what the log shows. */
export interface AnswerCheck { label: string; code: string; date: string; text: string; log: string | null; differs: boolean }

const isCycleBleed = (iv: Interval) => iv.hormonalWithdrawal;

export function longestRun(days: DayRec[], s: number, e: number, pred: (d: DayRec) => boolean) {
  let best: { s: number; e: number; len: number } | null = null, run = -1;
  for (let i = s; i <= e; i++) {
    if (pred(days[i])) { if (run < 0) run = i; const len = i - run + 1; if (!best || len > best.len) best = { s: run, e: i, len }; }
    else run = -1;
  }
  return best;
}

function buildEpisodes(vm: ViewModel): Episode[] {
  const { days, intervals } = vm;
  const bleedIdx = days.map((d, i) => (d.bleeding === true ? i : -1)).filter((i) => i >= 0);
  const groups: number[][] = [];
  for (const i of bleedIdx) {
    const g = groups[groups.length - 1];
    const prev = g?.[g.length - 1];
    const joinable = prev != null && i - prev - 1 <= PARAMS.episodeGapDays && days.slice(prev + 1, i).every((d) => d.bleeding == null);
    if (joinable) g.push(i); else groups.push([i]);
  }
  // Spotting days that lead into a period are their own spotting episode: the period starts on its
  // first light-or-heavier day (the cycle day 1 convention).
  const split: number[][] = [];
  for (const g of groups) {
    const firstReal = g.findIndex((i) => days[i].flow == null || days[i].flow! >= 2);
    const hasFlow = g.some((i) => days[i].flow != null);
    if (hasFlow && firstReal > 0 && g.slice(firstReal).some((i) => (days[i].flow ?? 0) >= 2)) { split.push(g.slice(0, firstReal), g.slice(firstReal)); }
    else split.push(g);
  }
  const last = days.length - 1;
  return split.map((g) => {
    const s = g[0], e = g[g.length - 1];
    const flows = g.map((i) => days[i].flow).filter((f): f is number => f != null);
    const flowKnown = flows.length > 0;
    const peakFlow = flowKnown ? Math.max(...flows) : null;
    const period = flowKnown ? peakFlow! >= 2 : g.length >= 2;
    const start = days[s].date;
    const w = intervals.find((iv) => isCycleBleed(iv) && iv.start <= start && start <= iv.end);
    return {
      kind: period ? "period" : "spotting", s, e, start, end: days[e].date, bleedDays: g.length, span: e - s + 1,
      flowKnown, peakFlow, heavyDays: g.filter((i) => days[i].flow === 4).length, atStart: s === 0, atEnd: e === last,
      withdrawal: w ? w.label : null,
    } as Episode;
  });
}

/* ---------- fertility signs per cycle ---------- */

function fertility(days: DayRec[], s: number, endExcl: number, next: number | null, unit: string | null): Fertility {
  const f: Fertility = { bbtCount: 0, mucusCount: 0, ovCount: 0, lhDay: null, peakMucusDay: null, shiftDay: null, coverline: null, highPhase: null };
  let best = -1;
  for (let i = s; i < endExcl; i++) {
    const d = days[i];
    if (d.bbt != null) f.bbtCount++;
    if (d.ovTest) { f.ovCount++; if (d.ovTest === "lh-surge" && f.lhDay == null) f.lhDay = i - s + 1; }
    if (d.mucus) { f.mucusCount++; best = Math.max(best, MUCUS_ORDER.indexOf(d.mucus)); }
  }
  if (best >= MUCUS_ORDER.indexOf("watery")) {
    for (let i = s; i < endExcl; i++) if (days[i].mucus && MUCUS_ORDER.indexOf(days[i].mucus!) === best) f.peakMucusDay = i - s + 1;
  }
  // 3-over-6: three consecutive daily readings all above the highest of the six readings before them,
  // the third at least 0.2 °C (0.4 °F) above that; if the third falls short, a fourth reading above it suffices.
  const step = unit === "[degF]" ? 0.4 : 0.2;
  const readings: { i: number; v: number }[] = [];
  for (let i = s; i < endExcl; i++) if (days[i].bbt != null && !days[i].bbtExcluded) readings.push({ i, v: days[i].bbt! });
  for (let k = 6; k + 2 < readings.length; k++) {
    const r = readings[k];
    if (r.i - s < 5) continue; // not in the first days of the cycle
    const prev = readings.slice(k - 6, k);
    if (r.i - prev[0].i > 12) continue; // the six lower readings must be recent
    const a = readings[k + 1], b = readings[k + 2];
    if (a.i !== r.i + 1 || b.i !== r.i + 2) continue;
    const cover = Math.max(...prev.map((p) => p.v));
    if (!(r.v > cover && a.v > cover && b.v > cover)) continue;
    const ok = b.v >= cover + step - 1e-9 || (readings[k + 3]?.i === r.i + 3 && readings[k + 3].v > cover);
    if (!ok) continue;
    f.shiftDay = r.i - s + 1;
    f.coverline = cover;
    if (next != null) f.highPhase = next - r.i;
    break;
  }
  return f;
}

export interface Analysis {
  episodes: Episode[];
  periods: Episode[];
  spotting: Episode[];
  cycles: Cycle[];
  cycleStats: { n: number; median: number | null; min: number | null; max: number | null };
  periodStats: { n: number; median: number | null; min: number | null; max: number | null };
  allWithdrawal: boolean;
  stretches: Stretch[];
  phase: (("period" | "pre" | "other") | null)[];
  present: Record<string, number>;
  statements: Statement[];
  /** Per tracked series: days with a value, entries (a day can hold several), days with more than one entry, entries with a time of day. */
  tracking: { label: string; days: number; first: string | null; last: string | null; note: string; entries: number; multiDays: number; timed: number }[];
  notTracked: string[];
  /** the procedure after which bleeding is not expected (hysterectomy, endometrial ablation), if any */
  noBleedingExpected: ProcedureFact | null;
  /** bilateral oophorectomy, if any */
  surgicalMenopause: ProcedureFact | null;
  /** age at the end of the window, when the birth date gives it */
  age: number | null;
  figo: { findings: Finding[]; irregular: boolean; pcos: { met: string[]; evidence: string } | null; pcosNote: string | null; applicable: boolean; why: string | null; scope?: string | null };
  /** a pregnancy or breastfeeding recorded over the end of the window, after the last period began: the time since that period is not a cycle */
  endPause: Interval | null;
  volume: VolumeRow[];
  answers: AnswerCheck[];
  /** sustained temperature rises found across the whole window (used when there are no periods to divide it into cycles) */
  tempRises: { bbt: number[]; skin: number[] };
}

export function analyse(vm: ViewModel): Analysis {
  const { days } = vm;
  const last = days.length - 1;
  const episodes = buildEpisodes(vm);
  const periods = episodes.filter((e) => e.kind === "period");
  const spotting = episodes.filter((e) => e.kind === "spotting");

  // ---- cycles ----
  const cycles: Cycle[] = periods.map((p, i) => {
    const nx = periods[i + 1] ?? null;
    const endExcl = nx ? nx.s : last + 1;
    let bleedFactDays = 0, explicitNoDays = 0, peakPain: number | null = null;
    for (let k = p.s; k < endExcl; k++) {
      const d = days[k];
      if (d.bleeding != null) bleedFactDays++;
      if (d.bleeding === false) explicitNoDays++;
      if (d.pain != null) peakPain = Math.max(peakPain ?? 0, d.pain);
    }
    const gap = p.e + 1 <= endExcl - 1 ? longestRun(days, p.e + 1, endExcl - 1, (d) => d.n === 0) : null;
    return {
      idx: i + 1, period: p, start: p.start, s: p.s, next: nx ? nx.start : null, length: nx ? nx.s - p.s : null,
      daysSoFar: last - p.s + 1, startUncertain: p.atStart, suspect: false, suspectWhy: null,
      pregnancy: vm.intervals.find((iv) => iv.group === "pregnancy" && iv.start <= days[endExcl - 1].date && iv.end >= p.start) ?? null,
      statement: null, typical: null, gap, bleedFactDays, explicitNoDays,
      spotting: spotting.filter((sp) => sp.s > p.e && sp.s < endExcl), peakPain,
      fert: fertility(days, p.s, endExcl, nx ? nx.s : null, vm.bbtUnit), used: false,
    };
  });
  const complete = cycles.filter((c) => c.length != null && !c.startUncertain);
  // The person's statements about the bleeding log decide, where the record has them: a cycle any of
  // whose days falls in a range stated to be incomplete (or uncertain) is not counted; one wholly
  // inside ranges stated to be complete is counted as measured.
  const stated = (c: Cycle) => {
    let allComplete = true;
    for (let k = c.s; k < c.s + c.length!; k++) {
      const st = coverageOn(vm, "bleeding", days[k].date);
      if (st === "incomplete" || st === "unsure") return { verdict: "unreliable" as const, statement: vm.coverage.find((x) => (x.series === "bleeding" || x.series === "all") && x.status === st && x.start <= days[k].date && days[k].date <= x.end) ?? null };
      if (st !== "complete") allComplete = false;
    }
    return { verdict: allComplete ? ("complete" as const) : null, statement: null };
  };
  for (const c of complete) {
    const others = complete.filter((o) => o !== c).map((o) => o.length!);
    const typ = others.length >= 2 ? median(others)! : null;
    c.typical = typ;
    // a bleed-to-bleed interval with a pregnancy in it is not a menstrual cycle
    if (c.pregnancy) { c.suspect = true; c.suspectWhy = "pregnancy"; continue; }
    const st = stated(c);
    if (st.verdict === "unreliable") { c.suspect = true; c.suspectWhy = "stated"; c.statement = st.statement; continue; }
    if (st.verdict === "complete") continue;
    if (typ == null || c.length! < PARAMS.suspectRatio * typ) continue;
    // (1) a run with no entries of any kind long enough to hide a period
    if ((c.gap?.len ?? 0) >= Math.max(PARAMS.suspectGapMinDays, Math.round(typ / 2))) { c.suspect = true; c.suspectWhy = "gap"; continue; }
    // (2) otherwise regular cycles, and not one "no bleeding" entry where the missing period would fall
    const regular = others.length >= 3 && Math.max(...others) - Math.min(...others) <= PARAMS.regularSpreadShare * typ;
    let negatives = 0;
    for (let k = c.s + Math.round(typ / 2); k < c.s + c.length! - Math.round(typ / 2); k++) if (days[k].bleeding === false) negatives++;
    if (regular && negatives === 0) { c.suspect = true; c.suspectWhy = "no-negatives"; }
  }
  for (const c of complete) c.used = !c.suspect;
  const lengths = cycles.filter((c) => c.used).map((c) => c.length!);
  const cycleStats = { n: lengths.length, median: median(lengths), min: lengths.length ? Math.min(...lengths) : null, max: lengths.length ? Math.max(...lengths) : null };
  const fullPeriods = periods.filter((p) => !p.atStart && !p.atEnd);
  const spans = fullPeriods.map((p) => p.span);
  const periodStats = { n: spans.length, median: median(spans), min: spans.length ? Math.min(...spans) : null, max: spans.length ? Math.max(...spans) : null };
  const allWithdrawal = periods.length > 0 && periods.every((p) => p.withdrawal);

  // ---- phases (for symptom / wellbeing summaries) ----
  const phase: ("period" | "pre" | "other" | null)[] = days.map(() => null);
  for (const c of cycles) {
    const endExcl = c.next ? c.s + c.length! : last + 1;
    for (let k = c.s; k < endExcl; k++) phase[k] = "other";
    for (let k = c.period.s; k <= c.period.e; k++) phase[k] = "period";
  }
  for (const c of cycles) if (c.next) {
    const n = c.s + c.length!;
    for (let k = Math.max(c.period.e + 1, n - PARAMS.premenstrualDays); k < n; k++) phase[k] = "pre";
  }

  // ---- surgical history and in-window procedures that change what absent bleeding means ----
  const allProcs = [...vm.surgicalHistory, ...vm.procedures];
  const noBleedingExpected = allProcs.filter((p) => BLEEDING_ENDS_AFTER.has(p.kind)).at(-1) ?? null;
  const surgicalMenopause = allProcs.filter((p) => SURGICAL_MENOPAUSE_AFTER.has(p.kind)).at(-1) ?? null;

  // ---- stretches with no bleeding recorded ----
  const stretches: Stretch[] = [];
  const bleedIdx = days.map((d, i) => (d.bleeding === true ? i : -1)).filter((i) => i >= 0);
  const addStretch = (s: number, e: number, kind: Stretch["kind"]) => {
    const len = e - s + 1;
    if (len < PARAMS.noBleedReportDays) return;
    let factDays = 0, explicitNo = 0;
    for (let k = s; k <= e; k++) { if (days[k].n > 0) factDays++; if (days[k].bleeding === false) explicitNo++; }
    // after a hysterectomy or ablation, a long stretch without bleeding is expected, not a finding
    if (noBleedingExpected && days[s].date >= lastDayOf(noBleedingExpected.date) && kind !== "whole") return;
    const from = days[s].date, to = days[e].date;
    const context = vm.intervals.filter((iv) => iv.start <= to && iv.end >= from && iv.kind !== "none" && iv.kind !== "condom" && iv.kind !== "fertility-awareness");
    stretches.push({ s, e, len, factDays, explicitNo, gap: longestRun(days, s, e, (d) => d.n === 0)?.len ?? 0, kind, context });
  };
  if (!bleedIdx.length) addStretch(0, last, "whole");
  else {
    addStretch(0, bleedIdx[0] - 1, "before-first");
    for (let k = 1; k < bleedIdx.length; k++) addStretch(bleedIdx[k - 1] + 1, bleedIdx[k] - 1, "between");
    addStretch(bleedIdx[bleedIdx.length - 1] + 1, last, "since-last");
  }

  // ---- what was tracked ----
  const count = (f: (d: DayRec) => boolean) => days.filter(f);
  const firstLast = (ds: DayRec[]) => [ds[0]?.date ?? null, ds[ds.length - 1]?.date ?? null] as const;
  const present: Record<string, number> = {};
  const tracking: Analysis["tracking"] = [];
  // the entries behind each tracked series (flow is counted with bleeding's entries that carry an amount)
  const ENTRY_KEY: Record<string, string> = { flow: "bleeding" };
  const track = (id: string, label: string, f: (d: DayRec) => boolean, note: (ds: DayRec[]) => string) => {
    const ds = count(f);
    present[id] = ds.length;
    if (!ds.length) return;
    const [a, b] = firstLast(ds);
    const es = ds.map((d) => (d.entries[ENTRY_KEY[id] ?? id] ?? []).filter((e) => id !== "flow" || (e.value as any)?.flow != null));
    // a set series' items untimed on one day are one entry each but not "several entries" of one thing
    // a set series' distinct untimed items are one day's set; its repeats and timed items are several entries
    const multi = es.filter((x) => x.length > 1 && (!(id === "symptoms" || id === "meds") || x.some((e) => e.time) || new Set(x.map((e) => e.text)).size < x.length)).length;
    const entries = es.reduce((n, x) => n + Math.max(1, x.length), 0);
    const timed = es.reduce((n, x) => n + x.filter((e) => e.time).length, 0);
    // every entry counts, a repeat as often as it was recorded
    tracking.push({ label, days: ds.length, first: a, last: b, note: note(ds), entries, multiDays: multi, timed });
  };
  const n = (ds: DayRec[], f: (d: DayRec) => boolean) => ds.filter(f).length;
  track("bleeding", "Bleeding (yes/no)", (d) => d.bleeding != null, (ds) => `${n(ds, (d) => d.bleeding === true)} bleeding, ${n(ds, (d) => d.bleeding === false)} explicit no bleeding${n(ds, (d) => d.bleedDisagree) ? `, ${plural(n(ds, (d) => d.bleedDisagree), "day")} whose entries disagree (counted as bleeding)` : ""}`);
  track("flow", "Flow amount", (d) => d.flow != null, (ds) => `${n(ds, (d) => d.flow === 0)} explicit "no flow"`);
  track("pain", "Pain score 0–10", (d) => d.pain != null, (ds) => `${n(ds, (d) => d.pain === 0)} explicit 0`);
  track("symptoms", "Symptoms", (d) => d.symptoms.length > 0, (ds) => `${new Set(ds.flatMap((d) => d.symptoms)).size} different`);
  track("bbt", "Basal temperature", (d) => d.bbt != null, () => `in ${vm.bbtUnit === "[degF]" ? "°F" : "°C"}`);
  track("mucus", "Cervical mucus", (d) => d.mucus != null, () => "");
  track("ovTest", "Ovulation (LH) tests", (d) => d.ovTest != null, (ds) => `${n(ds, (d) => d.ovTest === "lh-surge")} positive`);
  track("pdgTest", "Progesterone (PdG) tests", (d) => d.pdgTest != null, (ds) => `${n(ds, (d) => d.pdgTest === "positive")} positive`);
  track("pregTest", "Pregnancy tests", (d) => d.pregTest != null, (ds) => `${n(ds, (d) => d.pregTest === "positive")} positive`);
  track("sex", "Sexual activity", (d) => d.sex != null, (ds) => `${n(ds, (d) => d.sex === "none")} explicit "none"`);
  track("mood", "Mood", (d) => d.mood != null, () => "");
  track("energy", "Energy", (d) => d.energy != null, () => "");
  track("sleep", "Sleep duration", (d) => d.sleep != null, () => "");
  track("pill", "Contraceptive pill log", (d) => d.pill != null, (ds) => `${n(ds, (d) => d.pill === false)} missed`);
  track("meds", "Other medications", (d) => d.meds.length > 0, (ds) => `${new Set(ds.flatMap((d) => d.meds.map((m) => m.key))).size} different`);
  track("volume", "Measured menstrual fluid", (d) => d.volume != null, (ds) => `${ds.reduce((s, d) => s + d.volume!, 0).toLocaleString("en-US")} mL in all`);
  track("skinTemp", vm.skinTemp?.kind === "absolute" ? "Nightly skin temperature" : "Nightly skin temperature (deviation from baseline)", (d) => d.skinTemp != null, () => (vm.skinTemp?.unit === "[degF]" ? "°F" : "°C"));
  const NAMES: Record<string, string> = {
    bleeding: "bleeding", flow: "flow amount", volume: "measured volume", pain: "pain score", symptoms: "symptoms", bbt: "basal temperature", skinTemp: "skin temperature",
    mucus: "cervical mucus", ovTest: "ovulation tests", pdgTest: "progesterone (PdG) tests", pregTest: "pregnancy tests", sex: "sexual activity", mood: "mood", energy: "energy",
    sleep: "sleep", pill: "pill log", meds: "medications",
  };
  const notTracked = Object.keys(NAMES).filter((k) => !present[k]).map((k) => NAMES[k]);
  present.intervals = vm.intervals.length;
  present.procedures = vm.procedures.length;

  present.answers = vm.answers.length;
  present.conditions = vm.conditions.length;

  const age = vm.patient.birthDate ? ageAt(vm.patient.birthDate, vm.window.end) : null;
  // pregnancy or breastfeeding over the end of the window, begun after the last period started
  const lastStart = periods.at(-1)?.start ?? vm.window.start;
  const endPause = vm.intervals.filter((iv) => (iv.group === "pregnancy" || iv.group === "lactation") && iv.end >= vm.window.end && iv.start >= lastStart).at(-1) ?? null;
  const a: Analysis = {
    episodes, periods, spotting, cycles, cycleStats, periodStats, allWithdrawal, stretches, phase, present, statements: [], tracking, notTracked,
    noBleedingExpected, surgicalMenopause, age, endPause,
    figo: { findings: [], irregular: false, pcos: null, pcosNote: null, applicable: false, why: null },
    volume: volumeRows(vm, periods), answers: [], tempRises: { bbt: risesAcross(days.map((d) => (d.bbtExcluded ? null : d.bbt)), vm.bbtUnit === "[degF]" ? 0.4 : 0.2), skin: risesAcross(days.map((d) => (d.skinTempExcluded ? null : d.skinTemp)), vm.skinTemp?.unit === "[degF]" ? 0.4 : 0.2) },
  };
  a.figo = pattern(vm, a);
  a.answers = checkAnswers(vm, a);
  a.statements = summarise(vm, a);
  return a;
}

/* ---------- the derived summary ---------- */

const plural = (n: number, one: string, many = one + "s") => `${n} ${n === 1 ? one : many}`;
const rangeTxt = (st: { median: number | null; min: number | null; max: number | null; n: number }, unit = "days") =>
  st.min === st.max ? `${st.min} ${unit}` : `median ${st.median} ${unit}, range ${st.min}–${st.max}`;

export function summarise(vm: ViewModel, a: Analysis): Statement[] {
  const { days } = vm;
  const out: Statement[] = [];
  const say = (text: string, caution = false) => out.push({ text, caution });
  const date = (i: number) => days[i].date;
  const bleedWord = a.allWithdrawal ? "withdrawal bleed" : "period";
  const cycWord = a.allWithdrawal ? "bleed-to-bleed interval" : "cycle";
  // A reduced card may hold less than was logged: absence on it is never "not recorded".
  const R = vm.reduced;
  const rec = R ? "on this card" : "recorded";
  if (R) say("This record was reduced to fit: entries may have been removed or made coarser. Everything below describes what this card holds; a series or value missing here may have been tracked and removed.", true);

  // 1. Cycles.
  if (a.noBleedingExpected) {
    const p = a.noBleedingExpected;
    const after = a.periods.filter((x) => x.start > lastDayOf(p.date));
    say(`${cap(p.label)} ${p.date.length < 10 ? "in" : "on"} ${fmtPartial(p.date)}${vm.surgicalHistory.includes(p) ? ", before this record" : ""}: bleeding is not expected after it, so its absence is not amenorrhoea and not menopause. ${after.length ? `${plural(after.length, "period")} recorded after it.` : "No periods recorded after it."}${a.spotting.length ? ` ${plural(a.spotting.reduce((n, x) => n + x.bleedDays, 0), "spotting day")} recorded.` : ""}`);
    if (p.kind === "endometrial-ablation" && !a.surgicalMenopause) {
      const r = a.tempRises.bbt.length >= 2 ? a.tempRises.bbt : a.tempRises.skin.length >= 2 ? a.tempRises.skin : [];
      if (r.length >= 2) {
        const gaps = r.slice(1).map((x, i) => x - r[i]!);
        say(`${r === a.tempRises.bbt ? "Basal" : "Skin"} temperature shows ${r.length} sustained rises (3-over-6 rule), a median of ${median(gaps)} days apart: consistent with ovarian cycles continuing. The ablation removes the lining, not the ovaries.`);
      }
    }
  } else if (!a.periods.length) {
    const sp = a.spotting.length ? ` (${plural(a.spotting.length, "spotting episode")} only)` : "";
    say(`No ${bleedWord}s ${R ? "on this card" : "recorded in the window"}${sp}.`);
  } else {
    const st = a.cycleStats;
    const excluded = a.cycles.filter((c) => c.length != null && !c.used);
    if (st.n) {
      let t = `${plural(a.periods.length, bleedWord)}; ${plural(st.n, cycWord)} measured: ${rangeTxt(st)}`;
      if (st.n >= 2) t += ` (longest minus shortest ${plural(st.max! - st.min!, "day")})`;
      t += ".";
      say(t);
    } else say(`${plural(a.periods.length, bleedWord)}; no complete ${cycWord} to measure.`);
    for (const c of excluded) {
      if (c.suspectWhy === "stated" && c.statement) say(`${cap(cycWord)} starting ${fmtDate(c.start)} measured ${c.length} days, but the bleeding log for ${fmtRange(c.statement.start, c.statement.end)} is stated to be ${c.statement.status === "unsure" ? "uncertain" : "incomplete"}; its length is unreliable and not counted.`, true);
      if (c.suspectWhy === "gap") say(`${cap(cycWord)} starting ${fmtDate(c.start)} measured ${c.length} days but contains ${c.gap!.len} days with no entries of any kind (${fmtRange(date(c.gap!.s), date(c.gap!.e))}); a ${bleedWord} may have gone unlogged. Not counted in the range.`, true);
      if (c.suspectWhy === "pregnancy") say(`${cap(cycWord)} starting ${fmtDate(c.start)} measured ${c.length} days, with a pregnancy recorded in it (${fmtRange(c.pregnancy!.start, c.pregnancy!.end)}); it is not a cycle length and is not counted.`, true);
      if (c.suspectWhy === "no-negatives") say(`${cap(cycWord)} starting ${fmtDate(c.start)} measured ${c.length} days, about ${(c.length! / c.typical!).toFixed(1)} times the usual ${c.typical} days, with no "no bleeding" entry where a ${bleedWord} would be expected; a ${bleedWord} may have gone unlogged. Not counted in the range.`, true);
    }
    const unc = a.cycles.find((c) => c.startUncertain && c.length != null);
    if (unc) say(`The first ${bleedWord} begins on the first day of the window, so it may have started earlier; the ${cycWord} from it (${unc.length} days or more) is not counted.`);
    const lastP = a.periods[a.periods.length - 1];
    const sinceLast = a.stretches.some((x) => x.kind === "since-last");
    const pause = a.endPause;
    if (pause) say(`Last ${bleedWord} began ${fmtDate(lastP.start)}. ${pauseWord(pause)} is recorded from ${fmtDate(pause.start)} to the end of the record, so the ${days.length - lastP.s} days from that ${bleedWord} to the end of the window are not a ${cycWord} length.`);
    else if (sinceLast) { /* the stretch statement below says it */ }
    else if (!lastP.atEnd) say(`Last ${bleedWord} began ${fmtDate(lastP.start)}, ${days.length - lastP.s} days before the end of the window.`);
    else say(`A ${bleedWord} that began ${fmtDate(lastP.start)} was still recorded on the last day of the window.`);
    // Sparse tracking between periods: lengths rest on every period having been logged, unless the log is stated to be complete.
    let between = 0, explicitNo = 0, inferred = 0;
    for (const c of a.cycles) if (c.next) for (let k = c.period.e + 1; k < c.s + c.length!; k++) { between++; if (days[k].bleeding === false) explicitNo++; if (days[k].bleedInferred) inferred++; }
    if (between >= 30 && inferred >= between * 0.5)
      say(`Between ${bleedWord}s, the bleeding log is stated to be complete on ${inferred} of ${between} days, so unlogged days there are taken as no bleeding (shown as inferred, never as recorded).`);
    else if (between >= 30 && explicitNo < between * PARAMS.explicitNoShare)
      say(R
        ? `Between ${bleedWord}s, "no bleeding" is on this card for ${explicitNo} of ${between} days (explicit "no bleeding" days may have been removed to fit); the other days have no bleeding entry on the card, so ${cycWord} lengths assume every ${bleedWord} is on it.`
        : `Between ${bleedWord}s, "no bleeding" was recorded on ${explicitNo} of ${between} days; the other days have no bleeding entry, so ${cycWord} lengths assume every ${bleedWord} was logged.`, explicitNo < between * 0.1);
    if (a.allWithdrawal) say(`All bleeds fall during ${a.periods[0].withdrawal!.toLowerCase()} use: these are withdrawal bleeds, not menstrual cycles.`);
  }

  // 2. Period length and flow.
  if (a.periodStats.n) say(`${cap(bleedWord)} length (first to last bleeding day): ${rangeTxt(a.periodStats)}.`);
  if (a.volume.length) {
    const totals = a.volume.map((r) => r.total);
    const partial = a.volume.filter((r) => r.measuredDays < r.perDay.length).length;
    say(`Measured menstrual fluid in ${plural(totals.length, bleedWord)}: ${totals.length > 1 ? `median ${median(totals)} mL per ${bleedWord}, range ${Math.min(...totals)}–${Math.max(...totals)} mL` : `${totals[0]} mL`}, adding the measured days${partial ? ` (${partial} ${partial === 1 ? `${bleedWord} has` : `${bleedWord}s have`} a bleeding day without a measurement)` : ""}. This is fluid, of which blood is only part; see "Measured menstrual fluid".`);
  }
  if (a.periods.length && vm.days.some((d) => d.flow != null)) {
    const withHeavy = a.periods.filter((p) => p.heavyDays > 0);
    if (withHeavy.length) say(`Heavy flow ${rec} in ${withHeavy.length} of ${a.periods.length} ${bleedWord}s (${plural(withHeavy.reduce((s, p) => s + p.heavyDays, 0), "heavy day")} in total).`);
    else say(`No heavy-flow days ${rec}; peak flow per ${bleedWord} was at most ${["none", "spotting", "light", "moderate", "heavy"][Math.max(...a.periods.map((p) => p.peakFlow ?? 0))]}.`);
  } else if (a.periods.length) say(R
    ? `Flow amount is not on this card (the record was reduced, so it may have been tracked and removed). Heaviness cannot be assessed, and a one-day bleed cannot be told from a short period.`
    : `Flow amount was not recorded (bleeding yes/no only), so heaviness cannot be assessed.`, R);
  if (a.spotting.length) {
    const ds = a.spotting.slice(0, 4).map((s) => fmtShort(s.start)).join(", ");
    const noFlow = R && !vm.days.some((d) => d.flow != null);
    say(`${plural(a.spotting.length, "spotting episode")}${a.periods.length ? ` between ${bleedWord}s` : ""} (${ds}${a.spotting.length > 4 ? ", …" : ""})${noFlow ? `; with no flow amounts on this card, these are one-day bleeds` : ""}.`);
  }

  // 3. Changes around procedures and contraception changes.
  for (const ch of changePoints(vm)) {
    const before = a.periods.filter((p) => p.e < ch.i && !p.atStart);
    const after = a.periods.filter((p) => p.s >= ch.i && !p.atEnd);
    const parts: string[] = [];
    if (before.length >= 2 && after.length >= 2) {
      const mb = median(before.map((p) => p.span))!, ma = median(after.map((p) => p.span))!;
      if (Math.abs(ma - mb) >= 2) parts.push(`${bleedWord} length median ${ma} days (before: ${mb})`);
      if (vm.days.some((d) => d.flow != null)) {
        const hb = median(before.map((p) => p.heavyDays))!, ha = median(after.map((p) => p.heavyDays))!;
        if (Math.abs(ha - hb) >= 1) parts.push(`heavy days per ${bleedWord} ${ha} (before: ${hb})`);
      }
      const pp = (ps: typeof before) => ps.map((p) => Math.max(-1, ...days.slice(p.s, p.e + 1).map((d) => d.pain ?? -1))).filter((v) => v >= 0);
      const pb = pp(before), pa = pp(after);
      if (pb.length >= 2 && pa.length >= 2 && Math.abs(median(pa)! - median(pb)!) >= 2) parts.push(`peak pain during ${bleedWord}s ${median(pa)} (before: ${median(pb)})`);
      const cl = (lo: number, hi: number) => a.cycles.filter((c) => c.used && c.s >= lo && c.s + c.length! <= hi).map((c) => c.length!);
      const cb = cl(0, ch.i), ca = cl(ch.i, days.length);
      if (cb.length >= 2 && ca.length >= 2 && Math.abs(median(ca)! - median(cb)!) >= 4) parts.push(`${cycWord} length median ${median(ca)} days (before: ${median(cb)})`);
    }
    const spBefore = a.spotting.filter((s) => s.s < ch.i).length, spAfter = a.spotting.filter((s) => s.s >= ch.i).length;
    if (spAfter >= 3 && spAfter >= 3 * Math.max(1, spBefore)) parts.push(`${plural(spAfter, "spotting episode")} after (before: ${spBefore})`);
    if (parts.length) say(`Since ${ch.what} on ${fmtDate(ch.date)}: ${parts.join("; ")}.`);
    else if (ch.always) say(`${cap(ch.what)} on ${fmtDate(ch.date)}.`);
  }

  // 4. Recorded context: methods, pregnancy, breastfeeding, procedures.
  const ctx = [
    ...vm.intervals.map((iv) => ({ d: iv.start, t: `${iv.label} ${iv.start === iv.end ? fmtDate(iv.start) : fmtRange(iv.start, iv.end)}${iv.end === vm.window.end ? " (to end of window)" : ""}` })),
    ...vm.procedures.map((p) => ({ d: p.date, t: `${p.label} ${fmtDate(p.date)}` })),
  ].sort((x, y) => (x.d < y.d ? -1 : 1));
  if (ctx.length) say(`Contraception, pregnancy, breastfeeding and procedures: ${ctx.map((c) => c.t).join("; ")}.`);

  // 5. Long stretches with no bleeding recorded.
  for (const s of a.stretches) {
    const span = fmtRange(date(s.s), date(s.e));
    const inf = inferredIn(vm, s.s, s.e);
    const doubt = vm.coverage.filter((c) => (c.series === "bleeding" || c.series === "all") && c.status !== "complete" && c.start <= date(s.e) && c.end >= date(s.s));
    if (doubt.length) {
      say(`No bleeding ${rec} for ${s.len} days (${span}), but the bleeding log for ${doubt.map((c) => fmtRange(c.start, c.end)).join(" and ")} is stated to be ${doubt[0].status === "unsure" ? "uncertain" : "incomplete"}: whether there was bleeding then is unknown.`, true);
      continue;
    }
    if (inf + s.explicitNo >= s.len * 0.9 && inf > 0) {
      say(`No bleeding for ${s.len} days (${span}): the bleeding log for this time is stated to be complete${s.explicitNo ? `, and "no bleeding" is ${rec} on ${s.explicitNo} days` : ""}.`);
      continue;
    }
    const where = s.kind === "whole" ? "in the whole window" : s.kind === "before-first" ? `before the first ${rec} bleeding` : s.kind === "since-last" ? `since the last ${rec} bleeding, to the end of the window` : "";
    let t = `No bleeding ${rec} for ${s.len} days${where ? " " + where : ""} (${span}). `;
    if (s.factDays === 0) t += R ? `No entries on this card in that span; it is unknown whether there was bleeding.` : `No daily entries at all in that span; it is unknown whether there was bleeding.`;
    else {
      t += `Entries ${R ? "on this card " : ""}on ${s.factDays} of those days`;
      t += s.explicitNo ? `, explicit "no bleeding" on ${s.explicitNo}` : `, none of them an explicit "no bleeding"`;
      if (s.gap >= 14) t += `; longest run without any entry ${s.gap} days`;
      t += ".";
    }
    if (s.context.length) t += ` Overlaps: ${[...new Set(s.context.map((c) => c.label.toLowerCase()))].join(", ")}.`;
    say(t, s.factDays < s.len / 2);
  }

  // 5. Pregnancy.
  const posPreg = days.filter((d) => d.pregTest === "positive");
  if (posPreg.length) say(`Positive pregnancy test${posPreg.length > 1 ? "s" : ""} on ${posPreg.map((d) => fmtDate(d.date)).join(", ")}.`);

  // 6. Pill log.
  const pillDays = days.filter((d) => d.pill != null);
  if (pillDays.length) {
    const missed = pillDays.filter((d) => d.pill === false);
    let t = `Contraceptive pill log${R ? " on this card" : ""}: taken on ${pillDays.length - missed.length} days, recorded as missed on ${missed.length}`;
    if (missed.length) t += ` (${missed.map((d) => fmtShort(d.date)).join(", ")})`;
    t += ".";
    if (missed.length && a.spotting.length) {
      const near = missed.filter((m) => a.spotting.some((s) => { const k = s.s - vm.index(m.date); return k >= 0 && k <= 7; }));
      if (near.length) t += ` Spotting began within 7 days after ${near.length} of the missed pills.`;
    }
    say(t);
  }

  // 7. Fertility signs.
  const charted = a.cycles.filter((c) => c.fert.bbtCount >= 10 && c.next);
  if (charted.length) {
    const shifted = charted.filter((c) => c.fert.shiftDay != null);
    let t = `Basal temperature charted in ${plural(charted.length, "complete cycle")}; a sustained rise (3-over-6 rule) was found in ${shifted.length}.`;
    const hp = shifted.map((c) => c.fert.highPhase!).filter((x) => x != null);
    if (hp.length) t += ` High-temperature phase ${hp.length > 1 ? `median ${median(hp)} days (${Math.min(...hp)}–${Math.max(...hp)})` : `${hp[0]} days`}.`;
    if (R) t += " On a reduced card the temperatures may be rounded, which can move or hide a rise.";
    say(t);
  }
  const lhCycles = a.cycles.filter((c) => c.fert.ovCount > 0);
  if (lhCycles.length) {
    const pos = lhCycles.filter((c) => c.fert.lhDay != null);
    const totalPos = days.filter((d) => d.ovTest === "lh-surge").length;
    let t = `Ovulation tests in ${plural(lhCycles.length, "cycle")}; positive in ${pos.length}`;
    if (pos.length) t += ` (first positive on cycle day ${rangeOf(pos.map((c) => c.fert.lhDay!))})`;
    t += ".";
    const posCycles = pos.length || 1;
    if (totalPos >= 3 * posCycles && totalPos >= 6) t += ` ${totalPos} positive results in all, often on several days per cycle.`;
    say(t);
  }

  // 8. Wearable skin temperature.
  const skinN = days.filter((d) => d.skinTemp != null).length;
  if (skinN) {
    const charted = a.cycles.filter((c) => c.next && days.slice(c.s, c.s + c.length!).filter((d) => d.skinTemp != null).length >= 10).length;
    say(`Nightly skin temperature (${vm.skinTemp!.kind === "deviation" ? "deviation from the device's own baseline" : "absolute"}) on ${plural(skinN, "night")}${charted ? `; charted for ${plural(charted, "cycle")} under "Fertility signs", apart from basal temperature` : ""}.`);
  }

  // 9. Vital signs, as numbers only (no classification).
  const vitals = vm.otherSeries.filter((x) => x.vital);
  if (vitals.length) say(`Vital signs${R ? " on this card (readings may have been rounded or removed to fit)" : ""}: ${vitals.map((s) => `${s.label.toLowerCase()} ${readingsText(s)}${vitalMedianText(s) ? ` (median ${vitalMedianText(s)}${s.values.length > new Set(s.values.map((v) => v.date)).size ? " per reading" : ""})` : ""}`).join("; ")}. Shown under "Vital signs".`);
  // 10. Things recorded outside the viewer's categories.
  const others = vm.otherSeries.filter((x) => !x.vital);
  if (others.length) say(`Also ${rec}: ${others.map((x) => x.label).join("; ")}. Shown under "Other entries".`);
  if (vm.otherEntries.length) say(`${plural(vm.otherEntries.length, "value")} outside this viewer's lists (for example "${vm.otherEntries[0].text}"); listed under "Other entries".`);
  if (vm.issues.length) say(`${plural(vm.issues.length, "inconsistency", "inconsistencies")} in the record; listed under "Other entries".`, true);
  return out;
}

const lowerFirst = (s: string) => (/^[A-Z][a-z]/.test(s) ? s.charAt(0).toLowerCase() + s.slice(1) : s);
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const rangeOf = (xs: number[]) => { const lo = Math.min(...xs), hi = Math.max(...xs); return lo === hi ? `${lo}` : `${lo}–${hi}`; };

function changePoints(vm: ViewModel) {
  const pts: { i: number; date: string; what: string; always: boolean }[] = [];
  for (const p of vm.procedures) {
    if (p.kind === "emergency-contraception") continue; // a one-off event, not a change of method
    pts.push({ i: vm.index(p.date), date: p.date, what: lowerFirst(p.label), always: true });
  }
  for (const iv of vm.intervals) {
    if (iv.group !== "contraception") continue;
    const i = vm.index(iv.start);
    if (i < 14) continue; // began with the window: nothing before it to compare
    if (pts.some((p) => Math.abs(p.i - i) <= 3)) continue; // same change as a procedure
    pts.push({ i, date: iv.start, what: iv.kind === "none" ? "no contraception recorded" : `${lowerFirst(iv.label)} recorded`, always: false });
  }
  return pts.sort((x, y) => x.i - y.i);
}

export { addDays, dayDiff };

/* ---------- helpers for the clinical-context features ---------- */

/** The last calendar day a date of any precision (YYYY, YYYY-MM, YYYY-MM-DD) covers. */
export function lastDayOf(d: string): string {
  if (d.length >= 10) return d.slice(0, 10);
  if (d.length === 4) return `${d}-12-31`;
  const [y, m] = d.split("-").map(Number) as [number, number];
  return addDays(`${m === 12 ? y + 1 : y}-${String(m === 12 ? 1 : m + 1).padStart(2, "0")}-01`, -1);
}

/** Whole years of age on `on`, only when the birth date makes it certain (a year alone can be either side of a birthday). */
/** A pregnancy or breastfeeding interval in words that start a sentence. */
export const pauseWord = (iv: Interval) => (iv.group === "pregnancy" ? "A pregnancy" : "Breastfeeding");
/** The two ages possible on `on` when the birth date leaves it uncertain (a year alone, or the birthday's month); null when exact or unknown. */
export function ageRangeAt(birth: string | null, on: string): [number, number] | null {
  if (!birth || ageAt(birth, on) != null) return null;
  if (!/^\d{4}(-\d{2})?$/.test(birth)) return null;
  const y = +on.slice(0, 4) - +birth.slice(0, 4);
  return [y - 1, y];
}
export function ageAt(birth: string, on: string): number | null {
  const y = +on.slice(0, 4) - +birth.slice(0, 4);
  if (/^\d{4}-\d{2}-\d{2}$/.test(birth)) return on.slice(5) >= birth.slice(5, 10) ? y : y - 1;
  if (/^\d{4}-\d{2}$/.test(birth)) { const bm = birth.slice(5, 7), om = on.slice(5, 7); return om === bm ? null : om > bm ? y : y - 1; }
  return null;
}

function volumeRows(vm: ViewModel, periods: Episode[]): VolumeRow[] {
  if (!vm.days.some((d) => d.volume != null)) return [];
  return periods.map((p) => {
    const perDay = vm.days.slice(p.s, p.e + 1).map((d) => ({ date: d.date, ml: d.volume, flow: d.flow }));
    const measured = perDay.filter((x) => x.ml != null);
    const complete = perDay.every((x) => coverageOn(vm, "volume", x.date) === "complete");
    return { period: p, perDay, total: measured.reduce((s, x) => s + x.ml!, 0), measuredDays: measured.length, complete };
  }).filter((r) => r.measuredDays > 0);
}

/**
 * Sustained rises across a whole series (3-over-6: three consecutive readings above the six before,
 * the third at least `step` higher), each found after the readings have fallen back below the last
 * coverline. Returns the day indices of the rises.
 */
export function risesAcross(vals: (number | null)[], step: number): number[] {
  const readings: { i: number; v: number }[] = [];
  vals.forEach((v, i) => { if (v != null) readings.push({ i, v }); });
  const out: number[] = [];
  let armed = true, cover = Infinity;
  for (let k = 6; k + 2 < readings.length; k++) {
    const r = readings[k]!;
    if (!armed) { if (r.v < cover) armed = true; continue; }
    const prev = readings.slice(k - 6, k);
    if (r.i - prev[0]!.i > 12) continue;
    // the next two readings, allowing a missed day (a wearable or a thermometer is not read every day)
    const a = readings[k + 1]!, b = readings[k + 2]!;
    if (b.i - r.i > 4) continue;
    const c = Math.max(...prev.map((p) => p.v));
    if (!(r.v > c && a.v > c && b.v > c)) continue;
    const d4 = readings[k + 3];
    if (!(b.v >= c + step - 1e-9 || (d4 && d4.i - r.i <= 5 && d4.v > c))) continue;
    out.push(r.i);
    armed = false; cover = c;
  }
  return out;
}

/** The FIGO pattern and the PCOS-guideline criteria, or why they do not apply. */
function pattern(vm: ViewModel, a: Analysis): Analysis["figo"] {
  const none = { findings: [], irregular: false, pcos: null, pcosNote: null };
  if (a.noBleedingExpected) return { ...none, applicable: false, why: `Bleeding is not expected after the ${a.noBleedingExpected.label.toLowerCase()} (${fmtPartial(a.noBleedingExpected.date)}), so FIGO's bleeding parameters do not describe this record.` };
  if (a.surgicalMenopause) return { ...none, applicable: false, why: `After the ${a.surgicalMenopause.label.toLowerCase()} (${fmtPartial(a.surgicalMenopause.date)}) absent bleeding is surgical menopause.` };
  if (a.allWithdrawal) return { ...none, applicable: false, why: "All bleeds are withdrawal bleeds on hormonal contraception; FIGO's parameters describe menstrual cycles." };
  if (!a.periods.length && !a.spotting.length && !vm.days.some((d) => d.bleeding === false || d.bleedInferred)) return { ...none, applicable: false, why: "No bleeding entries at all, so the pattern cannot be described." };
  const counted = a.cycles.filter((c) => c.used);
  const spot: { cycle: number; position: "early" | "mid" | "late" }[] = [];
  for (const c of counted) for (const sp of c.spotting) {
    const fromEnd = c.s + c.length! - sp.s, fromStart = sp.s - c.period.e;
    spot.push({ cycle: c.idx, position: fromEnd <= 7 ? "late" : fromStart <= 5 ? "early" : "mid" });
  }
  // the longest stretch the record says had no bleeding: whole-window stretches count only when the log is not known to be sparse
  const longest = Math.max(0, ...a.stretches.filter((s) => s.explicitNo + inferredIn(vm, s.s, s.e) >= s.len * 0.5).map((s) => s.len));
  const { findings, irregular } = figoPattern({
    cycleLengths: counted.map((c) => c.length!), periodLengths: a.periods.filter((p) => !p.atStart && !p.atEnd).map((p) => p.span),
    spotting: spot, cyclesWithSpotting: new Set(spot.map((s) => s.cycle)).size, cyclesExamined: counted.length,
    longestNoBleed: longest, age: a.age, ageRange: ageRangeAt(vm.patient.birthDate, vm.window.end), periods: a.periods.length, windowDays: vm.days.length,
  });
  // On a reduced card a finding describes what the card holds, which may be less than was logged.
  if (vm.reduced) for (const x of findings) {
    if (x.value === "none recorded") x.value = "none on this card";
    if (x.value.startsWith("not assessed")) continue;
    x.note = "this rests on what the card still holds, which may be coarser or less than was logged.";
  }
  // What span the findings cover, when a pregnancy or breastfeeding runs to the end of the window.
  const scope = a.endPause && counted.length
    ? `These findings cover the ${plural(counted.length, "counted cycle")} from ${fmtDate(counted[0].start)} to ${fmtDate(days(vm, counted.at(-1)!.s + counted.at(-1)!.length! - 1))}. ${pauseWord(a.endPause)} is recorded from ${fmtDate(a.endPause.start)} to the end of the record; the time since the last period is not a cycle length.`
    : null;
  const periodsComplete = vm.days.every((d) => coverageOn(vm, "bleeding", d.date) === "complete");
  const menopausal = vm.conditions.find((c) => MENOPAUSAL_CONDITIONS.has(c.key) && c.status !== "resolved");
  if (menopausal) return { findings, irregular, pcos: null, pcosNote: `The PCOS guideline's cycle criteria are not applied: ${menopausal.label.toLowerCase()} is reported, and they describe the reproductive years before it.`, applicable: true, why: null, scope };
  const pcos = pcosIrregular({ cycleLengths: counted.map((c) => c.length!), periods: a.periods.length, windowDays: vm.days.length, periodsComplete });
  const young = a.age != null && a.age < 18 ? "The criteria apply from three years after the first period; the record's age is under 18." : null;
  return { findings, irregular, pcos, pcosNote: young, applicable: true, why: null, scope };
}
const days = (vm: ViewModel, i: number) => vm.days[i].date;
const inferredIn = (vm: ViewModel, s: number, e: number) => { let n = 0; for (let k = s; k <= e; k++) if (vm.days[k].bleedInferred) n++; return n; };

/** "2023-05" -> "May 2023"; "2023" -> "2023"; a full date as usual. */
export function fmtPartial(d: string): string {
  if (d.length >= 10) return fmtDate(d.slice(0, 10));
  if (d.length === 7) return `${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][+d.slice(5, 7) - 1]} ${d.slice(0, 4)}`;
  return d;
}

/** Each screening answer, with what the log shows for the same question where the log can show it. */
function checkAnswers(vm: ViewModel, a: Analysis): AnswerCheck[] {
  const counted = a.cycles.filter((c) => c.used).map((c) => c.length!);
  const perYear = vm.days.length >= 330 ? Math.round((a.periods.length * 365) / vm.days.length) : null;
  const bleeding = a.periods.length;
  return vm.answers.map((x) => {
    let log: string | null = null, differs = false;
    if (x.question === "periods-per-year" && x.num != null && perYear != null) {
      log = `${plural(a.periods.length, "period")} logged in ${vm.days.length} days (about ${perYear} a year)`;
      differs = (x.num < CRITERIA.pcosGuideline.cyclesPerYear) !== (perYear < CRITERIA.pcosGuideline.cyclesPerYear) || Math.abs(x.num - perYear) >= 3;
    }
    if (x.question === "usual-cycle-length" && counted.length && counted.length < CRITERIA.minCycles) log = `${plural(counted.length, "counted cycle")}, too few to compare (${CRITERIA.minCycles} needed)`;
    else if (x.question === "usual-cycle-length" && counted.length) {
      const m = median(counted)!;
      log = `median counted cycle ${m} days (${plural(counted.length, "cycle")})`;
      const range: Record<string, [number, number]> = { "<21": [0, 20], "21-25": [21, 25], "26-32": [26, 32], "33-35": [33, 35], "36-90": [36, 90], ">90": [91, 9999] };
      const r = range[x.answer];
      if (r) differs = m < r[0] || m > r[1];
    }
    if (x.question === "period-in-last-year" && bleeding != null && vm.days.length >= 330) {
      log = `${plural(bleeding, "period")} logged in the window`;
      differs = (x.answer === "yes") !== (bleeding > 0);
    }
    return { label: x.label, code: x.code, date: x.date, text: x.text, log, differs };
  });
}

