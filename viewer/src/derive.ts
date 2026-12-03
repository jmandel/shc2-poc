/**
 * derive.ts — everything the viewer computes from the per-day facts.
 *
 * Nothing here is carried in the Bundle (the guide: "no precomputed clinical
 * summary travels in the Bundle"); the page labels all of it as computed.
 *
 * Kept from the cycle.fhir.me viewers (transform.mjs / view2 derive.mjs):
 *  - bleeding episodes are built from Layer 0 (bleeding true) days, tolerating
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
 *  - per-cycle fertility signs (LH surge, peak mucus, temperature shift).
 */
import { addDays, dayDiff, fmtDate, fmtRange, fmtShort, median } from "./dates.ts";
import type { DayRec, Interval, ViewModel } from "./transform.ts";
import { MUCUS_ORDER } from "./vocab.ts";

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
  /** FIGO 2018 normal frequency (days) */
  figoLow: 24,
  figoHigh: 38,
  /** FIGO normal duration upper bound (days) */
  figoDuration: 8,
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
  /** why: a long run with no entries at all, or no "no bleeding" entries where a period would be expected */
  suspectWhy: "gap" | "no-negatives" | null;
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
  for (let i = s; i < endExcl; i++) if (days[i].bbt != null) readings.push({ i, v: days[i].bbt! });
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
  tracking: { label: string; days: number; first: string | null; last: string | null; note: string }[];
  notTracked: string[];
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
      daysSoFar: last - p.s + 1, startUncertain: p.atStart, suspect: false, suspectWhy: null, typical: null, gap, bleedFactDays, explicitNoDays,
      spotting: spotting.filter((sp) => sp.s > p.e && sp.s < endExcl), peakPain,
      fert: fertility(days, p.s, endExcl, nx ? nx.s : null, vm.bbtUnit), used: false,
    };
  });
  const complete = cycles.filter((c) => c.length != null && !c.startUncertain);
  for (const c of complete) {
    const others = complete.filter((o) => o !== c).map((o) => o.length!);
    const typ = others.length >= 2 ? median(others)! : null;
    c.typical = typ;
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

  // ---- stretches with no bleeding recorded ----
  const stretches: Stretch[] = [];
  const bleedIdx = days.map((d, i) => (d.bleeding === true ? i : -1)).filter((i) => i >= 0);
  const addStretch = (s: number, e: number, kind: Stretch["kind"]) => {
    const len = e - s + 1;
    if (len < PARAMS.noBleedReportDays) return;
    let factDays = 0, explicitNo = 0;
    for (let k = s; k <= e; k++) { if (days[k].n > 0) factDays++; if (days[k].bleeding === false) explicitNo++; }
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
  const track = (id: string, label: string, f: (d: DayRec) => boolean, note: (ds: DayRec[]) => string) => {
    const ds = count(f);
    present[id] = ds.length;
    if (ds.length) { const [a, b] = firstLast(ds); tracking.push({ label, days: ds.length, first: a, last: b, note: note(ds) }); }
  };
  const n = (ds: DayRec[], f: (d: DayRec) => boolean) => ds.filter(f).length;
  track("bleeding", "Bleeding (yes/no)", (d) => d.bleeding != null, (ds) => `${n(ds, (d) => d.bleeding === true)} bleeding, ${n(ds, (d) => d.bleeding === false)} explicit no bleeding`);
  track("flow", "Flow amount", (d) => d.flow != null, (ds) => `${n(ds, (d) => d.flow === 0)} explicit "no flow"`);
  track("pain", "Pain score 0–10", (d) => d.pain != null, (ds) => `${n(ds, (d) => d.pain === 0)} explicit 0`);
  track("symptoms", "Symptoms", (d) => d.symptoms.length > 0, (ds) => `${new Set(ds.flatMap((d) => d.symptoms)).size} different`);
  track("bbt", "Basal temperature", (d) => d.bbt != null, (ds) => { const t = ds.find((d) => d.bbtTime)?.bbtTime; return `${vm.bbtUnit === "[degF]" ? "°F" : "°C"}${t ? `, at ${t}` : ""}`; });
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
  const NAMES: Record<string, string> = {
    bleeding: "bleeding", flow: "flow amount", pain: "pain score", symptoms: "symptoms", bbt: "basal temperature", mucus: "cervical mucus",
    ovTest: "ovulation tests", pdgTest: "PdG tests", pregTest: "pregnancy tests", sex: "sexual activity", mood: "mood", energy: "energy",
    sleep: "sleep", pill: "pill log", meds: "medications",
  };
  const notTracked = Object.keys(NAMES).filter((k) => !present[k]).map((k) => NAMES[k]);
  present.intervals = vm.intervals.length;
  present.procedures = vm.procedures.length;

  const a: Analysis = { episodes, periods, spotting, cycles, cycleStats, periodStats, allWithdrawal, stretches, phase, present, statements: [], tracking, notTracked };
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

  // 1. Cycles.
  if (!a.periods.length) {
    const sp = a.spotting.length ? ` (${plural(a.spotting.length, "spotting episode")} only)` : "";
    say(`No ${bleedWord}s recorded in the window${sp}.`);
  } else {
    const st = a.cycleStats;
    const excluded = a.cycles.filter((c) => c.length != null && !c.used);
    if (st.n) {
      let t = `${plural(a.periods.length, bleedWord)}; ${plural(st.n, cycWord)} measured: ${rangeTxt(st)}`;
      if (st.n >= 2) t += ` (longest minus shortest ${st.max! - st.min!} days)`;
      t += ".";
      if (!a.allWithdrawal && st.median != null && (st.median < PARAMS.figoLow || st.median > PARAMS.figoHigh))
        t += ` Median is outside ${PARAMS.figoLow}–${PARAMS.figoHigh} days (FIGO normal frequency).`;
      say(t);
    } else say(`${plural(a.periods.length, bleedWord)}; no complete ${cycWord} to measure.`);
    for (const c of excluded) {
      if (c.suspectWhy === "gap") say(`${cap(cycWord)} starting ${fmtDate(c.start)} measured ${c.length} days but contains ${c.gap!.len} days with no entries of any kind (${fmtRange(date(c.gap!.s), date(c.gap!.e))}); a ${bleedWord} may have gone unlogged. Not counted in the range.`, true);
      if (c.suspectWhy === "no-negatives") say(`${cap(cycWord)} starting ${fmtDate(c.start)} measured ${c.length} days, about ${(c.length! / c.typical!).toFixed(1)} times the usual ${c.typical} days, with no "no bleeding" entry where a ${bleedWord} would be expected; a ${bleedWord} may have gone unlogged. Not counted in the range.`, true);
    }
    const unc = a.cycles.find((c) => c.startUncertain && c.length != null);
    if (unc) say(`The first ${bleedWord} begins on the first day of the window, so it may have started earlier; the ${cycWord} from it (${unc.length} days or more) is not counted.`);
    const lastP = a.periods[a.periods.length - 1];
    const sinceLast = a.stretches.some((x) => x.kind === "since-last");
    if (sinceLast) { /* the stretch statement below says it */ }
    else if (!lastP.atEnd) say(`Last ${bleedWord} began ${fmtDate(lastP.start)}, ${days.length - lastP.s} days before the end of the window.`);
    else say(`A ${bleedWord} that began ${fmtDate(lastP.start)} was still recorded on the last day of the window.`);
    // Sparse tracking between periods: lengths rest on every period having been logged.
    let between = 0, explicitNo = 0;
    for (const c of a.cycles) if (c.next) for (let k = c.period.e + 1; k < c.s + c.length!; k++) { between++; if (days[k].bleeding === false) explicitNo++; }
    if (between >= 30 && explicitNo < between * PARAMS.explicitNoShare)
      say(`Between ${bleedWord}s, "no bleeding" was recorded on ${explicitNo} of ${between} days; the other days have no bleeding entry, so ${cycWord} lengths assume every ${bleedWord} was logged.`, explicitNo < between * 0.1);
    if (a.allWithdrawal) say(`All bleeds fall during ${a.periods[0].withdrawal!.toLowerCase()} use: these are withdrawal bleeds, not menstrual cycles.`);
  }

  // 2. Period length and flow.
  if (a.periodStats.n) {
    let t = `${cap(bleedWord)} length (first to last bleeding day): ${rangeTxt(a.periodStats)}.`;
    if (a.periodStats.median! > PARAMS.figoDuration) t += ` Median is longer than ${PARAMS.figoDuration} days (FIGO normal duration).`;
    say(t);
  }
  if (a.periods.length && vm.days.some((d) => d.flow != null)) {
    const withHeavy = a.periods.filter((p) => p.heavyDays > 0);
    if (withHeavy.length) say(`Heavy flow recorded in ${withHeavy.length} of ${a.periods.length} ${bleedWord}s (${plural(withHeavy.reduce((s, p) => s + p.heavyDays, 0), "heavy day")} in total).`);
    else say(`No heavy-flow days recorded; peak flow per ${bleedWord} was at most ${["none", "spotting", "light", "moderate", "heavy"][Math.max(...a.periods.map((p) => p.peakFlow ?? 0))]}.`);
  } else if (a.periods.length) say(`Flow amount was not recorded (bleeding yes/no only), so heaviness cannot be assessed.`);
  if (a.spotting.length) {
    const ds = a.spotting.slice(0, 4).map((s) => fmtShort(s.start)).join(", ");
    say(`${plural(a.spotting.length, "spotting episode")} between ${bleedWord}s (${ds}${a.spotting.length > 4 ? ", …" : ""}).`);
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
  if (ctx.length) say(`Recorded context: ${ctx.map((c) => c.t).join("; ")}.`);

  // 5. Long stretches with no bleeding recorded.
  for (const s of a.stretches) {
    const span = fmtRange(date(s.s), date(s.e));
    const where = s.kind === "whole" ? "in the whole window" : s.kind === "before-first" ? `before the first recorded bleeding` : s.kind === "since-last" ? `since the last recorded bleeding, to the end of the window` : "";
    let t = `No bleeding recorded for ${s.len} days${where ? " " + where : ""} (${span}). `;
    if (s.factDays === 0) t += `No daily entries at all in that span; it is unknown whether there was bleeding.`;
    else {
      t += `Entries on ${s.factDays} of those days`;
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
    let t = `Contraceptive pill log: taken on ${pillDays.length - missed.length} days, recorded as missed on ${missed.length}`;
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

  // 8. Things recorded outside the viewer's categories.
  if (vm.otherSeries.length) say(`Also recorded: ${vm.otherSeries.map((x) => x.label).join("; ")}. Shown under "Other entries".`);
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
