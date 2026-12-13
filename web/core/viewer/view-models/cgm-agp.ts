/**
 * web/core/viewer/view-models/cgm-agp.ts — Pure-TS ViewModel extractor for
 * Ambulatory Glucose Profile (AGP) & CGM Summary Bundles.
 *
 * Pure FHIR R4 Bundle consumer for HL7 CGM IG summary Observations and individual
 * LOINC 99504-3 interstitial glucose Observations. Computes ADA/ATTD clinical KPIs,
 * 5-band Time-in-Range breakdown, 24-hour modal-day AGP percentile curves
 * (5th/25th/50th/75th/95th), and daily glucose sparkline geometry.
 *
 * 100% pure TypeScript — zero React, zero DOM, zero HTML strings, zero Node APIs.
 */
import {
  bundleResources,
  codingsOf,
  computeAge,
  findComponentQuantity,
  fmtDate,
  fmtDateRange,
  fmtInt,
  fmtShortDate,
  formatPersonName,
  percentile,
  profilesOf,
} from "../fhir-helpers.ts";

const CGM_LOINC_CODES = new Set([
  "99504-3",
  "107931-8",
  "97507-8",
  "106793-3",
  "97506-0",
  "104638-2",
  "104636-6",
  "104637-4",
]);

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;

export function scoreCgmAgp(bundle: any): number {
  if (profilesOf(bundle).some((p) => p.includes("shc2-cgm-agp-") || p.includes("hl7.org/fhir/uv/cgm"))) {
    return 100;
  }
  let score = 0;
  for (const r of bundleResources(bundle)) {
    if (r.resourceType !== "Observation") continue;
    if (
      profilesOf(r).some(
        (p) =>
          p.includes("shc2-cgm-agp-") ||
          p.includes("hl7.org/fhir/uv/cgm") ||
          p.includes("hl7.org/uv/cgm"),
      )
    ) {
      return 100;
    }
    for (const c of codingsOf(r.code)) {
      if (CGM_LOINC_CODES.has(c.code)) {
        score = Math.max(score, 85);
      }
    }
  }
  return score;
}

export interface GlucoseReading {
  date: string; // YYYY-MM-DD (local)
  minuteOfDay: number; // 0..1440 (local)
  mgdl: number;
  iso: string;
}

export interface TirBands {
  veryLow: number; // <54
  low: number; // 54-69
  target: number; // 70-180
  high: number; // 181-250
  veryHigh: number; // >250
}

export interface TirBandView {
  label: string;
  range: string;
  pct: number;
  hoursMin: string;
  color: string;
  darkText: boolean;
  target: string;
  status: string;
}

export interface CgmSummary {
  periodStart?: string;
  periodEnd?: string;
  utcOffset?: string;
  meanMgdl: number | null;
  gmiPct: number | null;
  cvPct: number | null;
  daysOfWear: number | null;
  sensorActivePct: number | null;
  tir: TirBands | null;
  incompleteRanges: boolean;
  calculated: string[];
}

export interface AgpBinStats {
  minCenter: number;
  p5: number;
  p25: number;
  p50: number;
  p75: number;
  p95: number;
}

export interface AgpYGuide {
  val: number;
  y: number;
  dy: number;
  color: string;
  dash: string;
  weight: number;
  bold: boolean;
  drawLine: boolean;
}

export interface AgpXTick {
  min: number;
  x: number;
  label: string;
}

export interface AgpChartData {
  width: number;
  height: number;
  padL: number;
  padR: number;
  padT: number;
  padB: number;
  plotW: number;
  plotH: number;
  yMin: number;
  yMax: number;
  y70: number;
  y180: number;
  yBottom: number;
  xTicks: AgpXTick[];
  yGuides: AgpYGuide[];
  bins: AgpBinStats[];
  series: AgpBinStats[];
  outerRibbonPath: string;
  p95Path: string;
  p5Path: string;
  iqrRibbonPath: string;
  p75Path: string;
  p25Path: string;
  p50Path: string;
  lastX: number;
  lastP50Y: number;
  aria: string;
}

export interface DailySinglePoint {
  cx: number;
  cy: number;
  color: string;
}

export interface DailyExcursionRun {
  d: string;
  color: string;
  strokeWidth: number;
}

export interface DailyTraceCard {
  date: string;
  weekday: string;
  shortDate: string;
  fullDate: string;
  mean: number;
  minV: number;
  maxV: number;
  tirPct: number;
  badgeClass: "pill-ok" | "pill-warn" | "pill-alert";
  hypoCount: number;
  hyperCount: number;
  width: number;
  height: number;
  padL: number;
  padT: number;
  plotW: number;
  plotH: number;
  y70: number;
  y180: number;
  y250: number;
  yBot: number;
  xNoon: number;
  singlePoints: DailySinglePoint[];
  basePaths: string[];
  excursionRuns: DailyExcursionRun[];
  aria: string;
}

export interface DailyGridData {
  yMin: number;
  yMax: number;
  days: DailyTraceCard[];
}

export interface CgmAgpViewModel {
  patient: { name: string; birthDate?: string } | null;
  device: { name: string; serialNumber?: string } | null;
  summary: CgmSummary;
  readings: GlucoseReading[];
  rangeText: string;
  age: number | null;
  heading: string;
  slug: string;
  tirTagVariant: "ok" | "warn";
  tirTagText: string;
  minMgdl: number | null;
  maxMgdl: number | null;
  gmiCue: string;
  cvCue: string;
  wearVal: string;
  wearSub: string;
  tirBands: TirBandView[] | null;
  tirBarAria: string;
  agpChart: AgpChartData | null;
  agpEmptyReason: string | null;
  dailyGrid: DailyGridData | null;
  isSubsetted: boolean;
  factRows: [string, string][];
}

function fmtWeekday(ymd: string): string {
  const t = Date.parse(ymd + "T00:00:00Z");
  if (!Number.isFinite(t)) return "";
  return WEEKDAYS[new Date(t).getUTCDay()] ?? "";
}

function fmtHoursMin(pct: number): string {
  const totalMin = Math.round((pct / 100) * 1440);
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  if (h === 0) return `${m}m/d`;
  if (m === 0) return `${h}h/d`;
  return `${h}h ${m}m/d`;
}

function matchesObsCode(obs: any, codes: string[]): boolean {
  if (typeof obs?.id === "string" && codes.includes(obs.id)) return true;
  return codingsOf(obs?.code).some((c) => codes.includes(c.code));
}

function parseLocalIso(iso: string): { date: string; minuteOfDay: number; tz?: string } | null {
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?(Z|[+-]\d{2}:\d{2})?$/.exec(iso.trim());
  if (!m) return null;
  const hour = Number(m[2]);
  const min = Number(m[3]);
  const sec = m[4] ? Number(m[4]) : 0;
  return {
    date: m[1]!,
    minuteOfDay: hour * 60 + min + sec / 60,
    tz: m[5],
  };
}

function parseCgmBundle(resources: any[]): {
  patient: { name: string; birthDate?: string } | null;
  device: { name: string; serialNumber?: string } | null;
  summary: CgmSummary;
  readings: GlucoseReading[];
} {
  const patRes = resources.find((r) => r?.resourceType === "Patient");
  const patName = formatPersonName(patRes);
  const patient =
    patRes && (patName || patRes.birthDate)
      ? { name: patName, birthDate: typeof patRes.birthDate === "string" ? patRes.birthDate : undefined }
      : null;

  const devRes = resources.find((r) => r?.resourceType === "Device");
  const devName = String(devRes?.deviceName?.[0]?.name ?? devRes?.modelNumber ?? "").trim();
  const device =
    devRes && (devName || devRes.serialNumber)
      ? {
          name: devName || "CGM Sensor",
          serialNumber: typeof devRes.serialNumber === "string" ? devRes.serialNumber : undefined,
        }
      : null;

  const summary: CgmSummary = {
    meanMgdl: null,
    gmiPct: null,
    cvPct: null,
    daysOfWear: null,
    sensorActivePct: null,
    tir: null,
    incompleteRanges: false,
    calculated: [],
  };
  const readings: GlucoseReading[] = [];

  for (const r of resources) {
    if (r?.resourceType !== "Observation") continue;

    if (matchesObsCode(r, ["107931-8", "cgm-summary"])) {
      if (r.effectivePeriod?.start) summary.periodStart = String(r.effectivePeriod.start);
      if (r.effectivePeriod?.end) summary.periodEnd = String(r.effectivePeriod.end);
      continue;
    }
    if (matchesObsCode(r, ["97507-8", "mean-glucose-mass-per-volume"])) {
      if (typeof r.valueQuantity?.value === "number") summary.meanMgdl = r.valueQuantity.value;
      if (!summary.periodStart && r.effectivePeriod?.start) summary.periodStart = String(r.effectivePeriod.start);
      if (!summary.periodEnd && r.effectivePeriod?.end) summary.periodEnd = String(r.effectivePeriod.end);
      continue;
    }
    if (matchesObsCode(r, ["97506-0", "gmi"])) {
      if (typeof r.valueQuantity?.value === "number") summary.gmiPct = r.valueQuantity.value;
      continue;
    }
    if (matchesObsCode(r, ["104638-2", "cv"])) {
      if (typeof r.valueQuantity?.value === "number") summary.cvPct = r.valueQuantity.value;
      continue;
    }
    if (matchesObsCode(r, ["104636-6", "days-of-wear"])) {
      if (typeof r.valueQuantity?.value === "number") summary.daysOfWear = r.valueQuantity.value;
      continue;
    }
    if (matchesObsCode(r, ["104637-4", "sensor-active-percentage"])) {
      if (typeof r.valueQuantity?.value === "number") summary.sensorActivePct = r.valueQuantity.value;
      continue;
    }
    if (matchesObsCode(r, ["106793-3", "times-in-ranges"])) {
      const vl = findComponentQuantity(r, ["104642-4", "time-in-very-low"])?.value ?? null;
      const l = findComponentQuantity(r, ["104641-6", "time-in-low"])?.value ?? null;
      const t = findComponentQuantity(r, ["97510-2", "time-in-target"])?.value ?? null;
      const h = findComponentQuantity(r, ["104640-8", "time-in-high"])?.value ?? null;
      const vh = findComponentQuantity(r, ["104639-0", "time-in-very-high"])?.value ?? null;
      // An absent component is not zero. A partial source observation must
      // never produce reassuring target statuses or be silently recomputed.
      if (vl != null && l != null && t != null && h != null && vh != null &&
          [vl, l, t, h, vh].every((n) => Number.isFinite(n) && n >= 0 && n <= 100)) {
        summary.tir = { veryLow: vl, low: l, target: t, high: h, veryHigh: vh };
        summary.incompleteRanges = false;
      } else if (!summary.tir) {
        summary.incompleteRanges = true;
      }
      continue;
    }

    // Individual glucose reading (LOINC 99504-3)
    if (
      matchesObsCode(r, ["99504-3"]) &&
      typeof r.effectiveDateTime === "string" &&
      typeof r.valueQuantity?.value === "number"
    ) {
      const parsed = parseLocalIso(r.effectiveDateTime);
      if (parsed) {
        readings.push({
          date: parsed.date,
          minuteOfDay: parsed.minuteOfDay,
          mgdl: r.valueQuantity.value,
          iso: r.effectiveDateTime,
        });
        if (!summary.utcOffset && parsed.tz) summary.utcOffset = parsed.tz;
      }
    }
  }

  // Fallback computation from individual readings if any summary metrics are absent
  if (readings.length) {
    if (!summary.periodStart) summary.periodStart = readings[0]!.iso;
    if (!summary.periodEnd) summary.periodEnd = readings[readings.length - 1]!.iso;
    const sum = readings.reduce((a, b) => a + b.mgdl, 0);
    const mean = sum / readings.length;
    if (summary.meanMgdl == null) {
      summary.calculated.push("mean glucose");
      summary.meanMgdl = Number(mean.toFixed(1));
    }
    if (summary.gmiPct == null) {
      summary.calculated.push("GMI");
      summary.gmiPct = Number((3.31 + 0.02392 * mean).toFixed(1));
    }
    if (summary.cvPct == null && mean > 0) {
      summary.calculated.push("CV");
      const variance = readings.reduce((acc, r) => acc + (r.mgdl - mean) ** 2, 0) / readings.length;
      summary.cvPct = Number(((Math.sqrt(variance) / mean) * 100).toFixed(1));
    }
    if (summary.daysOfWear == null) {
      summary.calculated.push("days with readings");
      summary.daysOfWear = new Set(readings.map((r) => r.date)).size;
    }
    if (!summary.tir && !summary.incompleteRanges) {
      summary.calculated.push("range percentages by reading count");
      let vl = 0;
      let l = 0;
      let t = 0;
      let h = 0;
      let vh = 0;
      for (const r of readings) {
        if (r.mgdl < 54) vl++;
        else if (r.mgdl < 70) l++;
        else if (r.mgdl <= 180) t++;
        else if (r.mgdl <= 250) h++;
        else vh++;
      }
      const n = readings.length;
      summary.tir = {
        veryLow: Number(((100 * vl) / n).toFixed(1)),
        low: Number(((100 * l) / n).toFixed(1)),
        target: Number(((100 * t) / n).toFixed(1)),
        high: Number(((100 * h) / n).toFixed(1)),
        veryHigh: Number(((100 * vh) / n).toFixed(1)),
      };
    }
  }

  return { patient, device, summary, readings };
}

function buildAgpChart(readings: GlucoseReading[]): { chart: AgpChartData | null; emptyReason: string | null } {
  if (!readings.length) {
    return {
      chart: null,
      emptyReason: "No individual glucose readings available to construct a 24-hour AGP curve.",
    };
  }

  const numBins = readings.length >= 240 ? 48 : 24;
  const binWidthMin = 1440 / numBins;
  const bins: number[][] = Array.from({ length: numBins }, () => []);
  for (const r of readings) {
    const idx = Math.min(numBins - 1, Math.max(0, Math.floor(r.minuteOfDay / binWidthMin)));
    bins[idx]!.push(r.mgdl);
  }

  const points: AgpBinStats[] = [];
  let maxP95 = 260;
  let minP5 = 65;

  for (let b = 0; b < numBins; b++) {
    const vals = bins[b]!;
    if (!vals.length) continue;
    vals.sort((a, c) => a - c);
    const p5 = percentile(vals, 0.05);
    const p25 = percentile(vals, 0.25);
    const p50 = percentile(vals, 0.5);
    const p75 = percentile(vals, 0.75);
    const p95 = percentile(vals, 0.95);
    if (p95 > maxP95) maxP95 = p95;
    if (p5 < minP5) minP5 = p5;
    points.push({ minCenter: (b + 0.5) * binWidthMin, p5, p25, p50, p75, p95 });
  }

  if (!points.length) {
    return {
      chart: null,
      emptyReason: "Insufficient readings to build modal-day percentiles.",
    };
  }

  const firstPt = points[0]!;
  const lastPt = points[points.length - 1]!;
  const midWrap = (a: number, b: number) => (a + b) / 2;
  const edge0: AgpBinStats = {
    minCenter: 0,
    p5: midWrap(firstPt.p5, lastPt.p5),
    p25: midWrap(firstPt.p25, lastPt.p25),
    p50: midWrap(firstPt.p50, lastPt.p50),
    p75: midWrap(firstPt.p75, lastPt.p75),
    p95: midWrap(firstPt.p95, lastPt.p95),
  };
  const edge24: AgpBinStats = { ...edge0, minCenter: 1440 };
  const series = points.length >= 12 ? [edge0, ...points, edge24] : points;

  const width = 780;
  const height = 348;
  const padL = 54;
  const padR = 38;
  const padT = 28;
  const padB = 34;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;

  const yMin = minP5 < 38 ? 20 : 40;
  const yMax = Math.max(350, Math.ceil(maxP95 / 50) * 50);

  const xOf = (min: number) => padL + (min / 1440) * plotW;
  const yOf = (mg: number) => {
    const clamped = Math.min(yMax, Math.max(yMin, mg));
    return padT + plotH - ((clamped - yMin) / (yMax - yMin)) * plotH;
  };

  const ribbonPath = (upper: (p: AgpBinStats) => number, lower: (p: AgpBinStats) => number): string => {
    const top = series
      .map((p, i) => `${i === 0 ? "M" : "L"}${xOf(p.minCenter).toFixed(1)},${yOf(upper(p)).toFixed(1)}`)
      .join(" ");
    const bot = [...series]
      .reverse()
      .map((p) => `L${xOf(p.minCenter).toFixed(1)},${yOf(lower(p)).toFixed(1)}`)
      .join(" ");
    return `${top} ${bot} Z`;
  };
  const linePath = (fn: (p: AgpBinStats) => number): string =>
    series
      .map((p, i) => `${i === 0 ? "M" : "L"}${xOf(p.minCenter).toFixed(1)},${yOf(fn(p)).toFixed(1)}`)
      .join(" ");

  const xTickDefs: [number, string][] = [
    [0, "12a"],
    [180, "3a"],
    [360, "6a"],
    [540, "9a"],
    [720, "12p"],
    [900, "3p"],
    [1080, "6p"],
    [1260, "9p"],
    [1440, "12a"],
  ];
  const xTicks: AgpXTick[] = xTickDefs.map(([min, label]) => ({
    min,
    x: Number(xOf(min).toFixed(1)),
    label,
  }));

  const rawGuides: { val: number; color: string; dash: string; weight: number; bold?: boolean }[] = [
    { val: yMin, color: "#cbd5e1", dash: "", weight: 1 },
    { val: 54, color: "#dc2626", dash: "4 3", weight: 1.1 },
    { val: 70, color: "#15803d", dash: "5 3", weight: 1.4, bold: true },
    { val: 180, color: "#15803d", dash: "5 3", weight: 1.4, bold: true },
    { val: 250, color: "#d97706", dash: "4 3", weight: 1.2 },
    { val: yMax, color: "#cbd5e1", dash: "", weight: 1 },
  ];
  const yGuides: AgpYGuide[] = rawGuides
    .filter((g) => g.val >= yMin && g.val <= yMax)
    .map((g) => ({
      val: g.val,
      y: Number(yOf(g.val).toFixed(1)),
      dy: g.val === yMin ? 5.5 : g.val === 54 ? 3 : 4,
      color: g.color,
      dash: g.dash,
      weight: g.weight,
      bold: Boolean(g.bold),
      drawLine: g.val !== yMin && g.val !== yMax,
    }));

  const last = series[series.length - 1]!;
  const aria = `24-hour Ambulatory Glucose Profile modal-day chart across ${fmtInt(readings.length)} readings showing 5th to 95th percentile band, 25th to 75th interquartile band, and 50th percentile median curve against the 70 to 180 mg/dL target zone.`;

  return {
    chart: {
      width,
      height,
      padL,
      padR,
      padT,
      padB,
      plotW,
      plotH,
      yMin,
      yMax,
      y70: Number(yOf(70).toFixed(1)),
      y180: Number(yOf(180).toFixed(1)),
      yBottom: padT + plotH,
      xTicks,
      yGuides,
      bins: points,
      series,
      outerRibbonPath: ribbonPath((p) => p.p95, (p) => p.p5),
      p95Path: linePath((p) => p.p95),
      p5Path: linePath((p) => p.p5),
      iqrRibbonPath: ribbonPath((p) => p.p75, (p) => p.p25),
      p75Path: linePath((p) => p.p75),
      p25Path: linePath((p) => p.p25),
      p50Path: linePath((p) => p.p50),
      lastX: Number(xOf(last.minCenter).toFixed(1)),
      lastP50Y: Number(yOf(last.p50).toFixed(1)),
      aria,
    },
    emptyReason: null,
  };
}

function buildDailyGrid(readings: GlucoseReading[]): DailyGridData | null {
  if (!readings.length) return null;
  const byDay = new Map<string, GlucoseReading[]>();
  for (const r of readings) {
    (byDay.get(r.date) ?? byDay.set(r.date, []).get(r.date)!).push(r);
  }
  const dayEntries = [...byDay.entries()].sort((a, b) => a[0].localeCompare(b[0]));

  let maxReading = -Infinity;
  for (const r of readings) {
    if (r.mgdl > maxReading) maxReading = r.mgdl;
  }
  const globalMax = Math.max(280, Math.min(400, Math.ceil(maxReading / 50) * 50));
  const yMin = 40;
  const yMax = globalMax;

  const days: DailyTraceCard[] = dayEntries.map(([date, list]) => {
    list.sort((a, b) => a.minuteOfDay - b.minuteOfDay);
    const n = list.length;
    const mean = Math.round(list.reduce((s, r) => s + r.mgdl, 0) / n);
    let minV = Infinity;
    let maxV = -Infinity;
    let inTarget = 0;
    let hypoCount = 0;
    let hyperCount = 0;
    for (const r of list) {
      if (r.mgdl < minV) minV = r.mgdl;
      if (r.mgdl > maxV) maxV = r.mgdl;
      if (r.mgdl >= 70 && r.mgdl <= 180) inTarget++;
      if (r.mgdl < 70) hypoCount++;
      if (r.mgdl > 180) hyperCount++;
    }
    const tirPct = Math.round((100 * inTarget) / n);

    const width = 240;
    const height = 82;
    const padL = 4;
    const padR = 4;
    const padT = 6;
    const padB = 14;
    const plotW = width - padL - padR;
    const plotH = height - padT - padB;
    const xOf = (m: number) => padL + (m / 1440) * plotW;
    const yOf = (v: number) => {
      const c = Math.min(yMax, Math.max(yMin, v));
      return padT + plotH - ((c - yMin) / (yMax - yMin)) * plotH;
    };

    const y70 = Number(yOf(70).toFixed(1));
    const y180 = Number(yOf(180).toFixed(1));
    const y250 = Number(yOf(250).toFixed(1));
    const yBot = padT + plotH;
    const xNoon = Number(xOf(720).toFixed(1));

    const segments: GlucoseReading[][] = [];
    let cur: GlucoseReading[] = [];
    for (const r of list) {
      if (cur.length && r.minuteOfDay - cur[cur.length - 1]!.minuteOfDay > 45) {
        segments.push(cur);
        cur = [r];
      } else {
        cur.push(r);
      }
    }
    if (cur.length) segments.push(cur);

    const singlePoints: DailySinglePoint[] = [];
    const basePaths: string[] = [];
    const excursionRuns: DailyExcursionRun[] = [];

    const zoneColor = (a: GlucoseReading, b: GlucoseReading): string | null => {
      if (a.mgdl < 54 || b.mgdl < 54) return "#7f1d1d";
      if (a.mgdl < 70 || b.mgdl < 70) return "#dc2626";
      if (a.mgdl > 250 || b.mgdl > 250) return "#b45309";
      if (a.mgdl > 180 || b.mgdl > 180) return "#d97706";
      return null;
    };

    for (const seg of segments) {
      if (seg.length === 1) {
        const pt = seg[0]!;
        const color =
          pt.mgdl < 70 ? "#dc2626" : pt.mgdl > 250 ? "#b45309" : pt.mgdl > 180 ? "#d97706" : "#1e3a8a";
        singlePoints.push({
          cx: Number(xOf(pt.minuteOfDay).toFixed(1)),
          cy: Number(yOf(pt.mgdl).toFixed(1)),
          color,
        });
        continue;
      }
      basePaths.push(
        seg
          .map((r, idx) => `${idx === 0 ? "M" : "L"}${xOf(r.minuteOfDay).toFixed(1)},${yOf(r.mgdl).toFixed(1)}`)
          .join(" "),
      );

      let runColor: string | null = null;
      let runCmds: string[] = [];
      const flushRun = () => {
        if (runColor && runCmds.length) {
          excursionRuns.push({
            d: runCmds.join(" "),
            color: runColor,
            strokeWidth: runColor === "#dc2626" || runColor === "#7f1d1d" ? 2 : 1.8,
          });
        }
        runColor = null;
        runCmds = [];
      };
      for (let i = 1; i < seg.length; i++) {
        const a = seg[i - 1]!;
        const b = seg[i]!;
        const col = zoneColor(a, b);
        if (!col) {
          flushRun();
          continue;
        }
        if (col !== runColor) {
          flushRun();
          runColor = col;
          runCmds.push(`M${xOf(a.minuteOfDay).toFixed(1)},${yOf(a.mgdl).toFixed(1)}`);
        }
        runCmds.push(`L${xOf(b.minuteOfDay).toFixed(1)},${yOf(b.mgdl).toFixed(1)}`);
      }
      flushRun();
    }

    const badgeClass: DailyTraceCard["badgeClass"] =
      tirPct >= 70 ? "pill-ok" : tirPct >= 50 ? "pill-warn" : "pill-alert";

    return {
      date,
      weekday: fmtWeekday(date),
      shortDate: fmtShortDate(date),
      fullDate: fmtDate(date),
      mean,
      minV,
      maxV,
      tirPct,
      badgeClass,
      hypoCount,
      hyperCount,
      width,
      height,
      padL,
      padT,
      plotW,
      plotH,
      y70,
      y180,
      y250,
      yBot,
      xNoon,
      singlePoints,
      basePaths,
      excursionRuns,
      aria: `${fmtDate(date)}: mean ${mean} mg/dL, ${tirPct}% time in target, range ${minV} to ${maxV} mg/dL`,
    };
  });

  return { yMin, yMax, days };
}

/** Lightweight metadata extractor for download/share naming without computing charts. */
export function extractCgmAgpMeta(bundle: any): { slug: string; rangeText: string } {
  const resources = bundleResources(bundle);
  let periodStart: string | undefined;
  let periodEnd: string | undefined;
  let firstReadingIso: string | undefined;
  let lastReadingIso: string | undefined;

  for (const r of resources) {
    if (r?.resourceType !== "Observation") continue;
    if (matchesObsCode(r, ["107931-8", "cgm-summary"])) {
      if (r.effectivePeriod?.start) periodStart = String(r.effectivePeriod.start);
      if (r.effectivePeriod?.end) periodEnd = String(r.effectivePeriod.end);
    } else if (matchesObsCode(r, ["97507-8", "mean-glucose-mass-per-volume"])) {
      if (!periodStart && r.effectivePeriod?.start) periodStart = String(r.effectivePeriod.start);
      if (!periodEnd && r.effectivePeriod?.end) periodEnd = String(r.effectivePeriod.end);
    } else if (
      matchesObsCode(r, ["99504-3"]) &&
      typeof r.effectiveDateTime === "string" &&
      typeof r.valueQuantity?.value === "number"
    ) {
      if (!firstReadingIso) firstReadingIso = r.effectiveDateTime;
      lastReadingIso = r.effectiveDateTime;
    }
  }
  const start = periodStart ?? firstReadingIso;
  const end = periodEnd ?? lastReadingIso;
  return {
    slug: start ? start.slice(0, 10) : "report",
    rangeText: fmtDateRange(start, end),
  };
}

export function extractCgmAgpViewModel(bundle: any): CgmAgpViewModel {
  const resources = bundleResources(bundle);
  const { patient, device, summary, readings } = parseCgmBundle(resources);

  const rangeText = fmtDateRange(summary.periodStart, summary.periodEnd);
  const age = patient?.birthDate ? computeAge(patient.birthDate, summary.periodEnd) : null;

  const tirTarget = summary.tir?.target ?? null;
  const tirTagVariant: "ok" | "warn" = tirTarget != null && tirTarget >= 70 ? "ok" : "warn";
  const tirTagText = tirTarget != null ? `TIR ${tirTarget.toFixed(1)}%` : "AGP Report";

  const heading = patient?.name
    ? `Ambulatory Glucose Profile — ${patient.name}`
    : "Ambulatory Glucose Profile (CGM)";

  let minMgdl: number | null = null;
  let maxMgdl: number | null = null;
  if (readings.length) {
    minMgdl = Infinity;
    maxMgdl = -Infinity;
    for (const r of readings) {
      if (r.mgdl < minMgdl) minMgdl = r.mgdl;
      if (r.mgdl > maxMgdl) maxMgdl = r.mgdl;
    }
  }

  const gmiCue =
    summary.gmiPct != null
      ? summary.gmiPct < 7.0
        ? "ADA target <7.0% · Met"
        : "ADA target <7.0% · Above"
      : "Estimated A1C equiv.";
  const cvCue =
    summary.cvPct != null
      ? summary.cvPct <= 36.0
        ? "Target ≤36% · Stable"
        : "Target ≤36% · Elevated variability"
      : "Glucose variability";
  const wearVal =
    summary.sensorActivePct != null
      ? `${summary.sensorActivePct.toFixed(1)}%`
      : summary.daysOfWear != null
        ? `${summary.daysOfWear} d`
        : "—";
  const wearSub =
    [
      summary.daysOfWear != null ? `${summary.daysOfWear} wear ${summary.daysOfWear === 1 ? "day" : "days"}` : "",
      summary.sensorActivePct != null
        ? summary.sensorActivePct >= 70
          ? "Target ≥70% · Sufficient"
          : "Target ≥70% · Partial"
        : "",
    ]
      .filter(Boolean)
      .join(" · ") || "Sensor wear";

  let tirBands: TirBandView[] | null = null;
  let tirBarAria = "";
  if (summary.tir) {
    const t = summary.tir;
    const combinedHigh = t.high + t.veryHigh;
    const combinedLow = t.low + t.veryLow;
    tirBands = [
      {
        label: "Very High",
        range: ">250 mg/dL",
        pct: t.veryHigh,
        hoursMin: fmtHoursMin(t.veryHigh),
        color: "#b45309",
        darkText: false,
        target: "Target <5%",
        status: t.veryHigh < 5 ? "Met" : "Above target",
      },
      {
        label: "High",
        range: "181–250 mg/dL",
        pct: t.high,
        hoursMin: fmtHoursMin(t.high),
        color: "#f59e0b",
        darkText: true,
        target: "Combined >180 <25%",
        status: combinedHigh < 25 ? "Met" : `>180 is ${combinedHigh.toFixed(1)}%`,
      },
      {
        label: "Target Range",
        range: "70–180 mg/dL",
        pct: t.target,
        hoursMin: fmtHoursMin(t.target),
        color: "#16a34a",
        darkText: false,
        target: "Target ≥70%",
        status: t.target >= 70 ? "Met" : "Below target",
      },
      {
        label: "Low",
        range: "54–69 mg/dL",
        pct: t.low,
        hoursMin: fmtHoursMin(t.low),
        color: "#dc2626",
        darkText: false,
        target: "Combined <70 <4%",
        status: combinedLow < 4 ? "Met" : `<70 is ${combinedLow.toFixed(1)}%`,
      },
      {
        label: "Very Low",
        range: "<54 mg/dL",
        pct: t.veryLow,
        hoursMin: fmtHoursMin(t.veryLow),
        color: "#7f1d1d",
        darkText: false,
        target: "Target <1%",
        status: t.veryLow < 1 ? "Met" : "Above target",
      },
    ];
    tirBarAria = tirBands.map((b) => `${b.label} ${b.range}: ${b.pct.toFixed(1)}%`).join("; ");
  }

  const agp = buildAgpChart(readings);
  const dailyGrid = buildDailyGrid(readings);

  const isSubsetted = Boolean(
    bundle?.meta?.tag?.some((t: any) => t?.code === "SUBSETTED") ||
      bundle?.meta?.security?.some((t: any) => t?.code === "SUBSETTED"),
  );

  const factRows: [string, string][] = [];
  if (rangeText) {
    factRows.push(["Reporting period", `${rangeText}${summary.utcOffset ? ` (UTC${summary.utcOffset})` : ""}`]);
  }
  if (device) {
    factRows.push(["CGM sensor", `${device.name}${device.serialNumber ? ` · S/N ${device.serialNumber}` : ""}`]);
  }
  if (readings.length) {
    factRows.push([
      "Individual readings",
      `${fmtInt(readings.length)} Observations (LOINC 99504-3, interstitial glucose in mg/dL)`,
    ]);
  }
  factRows.push(["FHIR profile", "HL7 FHIR R4 CGM Implementation Guide (summary + glucose readings)"]);

  const slug = summary.periodStart ? summary.periodStart.slice(0, 10) : "report";

  return {
    patient,
    device,
    summary,
    readings,
    rangeText,
    age,
    heading,
    slug,
    tirTagVariant,
    tirTagText,
    minMgdl,
    maxMgdl,
    gmiCue,
    cvCue,
    wearVal,
    wearSub,
    tirBands,
    tirBarAria,
    agpChart: agp.chart,
    agpEmptyReason: agp.emptyReason,
    dailyGrid,
    isSubsetted,
    factRows,
  };
}
