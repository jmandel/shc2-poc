/**
 * web/core/viewer/view-models/growth-chart.ts — Pure-TS ViewModel & WHO/CDC percentile
 * curve geometry engine for Pediatric Growth Charts.
 *
 * 100% pure TypeScript — zero React, zero DOM, zero HTML strings, zero Node APIs.
 */
import {
  bundleResources,
  ccLabel,
  codingsOf,
  extractNotes,
  fmtDate,
  formatObsValue,
  formatPersonName,
  isCodecDerived,
  isFiniteNum,
  profilesOf,
} from "../fhir-helpers.ts";

/* ---------- Pure FHIR Bundle scorer (zero codec internals) ---------- */

const HEIGHT_CODES = new Set(["8302-2", "8306-3"]);
const WEIGHT_CODES = new Set(["29463-7"]);
const PEDIATRIC_SPECIFIC_CODES = new Set([
  "8306-3",
  "9843-4",
  "85151-9",
  "76516-4",
  "mid-parental-height",
]);

function daysBetween(birthDate: string, visitDate: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}/.test(birthDate) || !/^\d{4}-\d{2}-\d{2}/.test(visitDate)) return null;
  const t0 = Date.parse(birthDate.slice(0, 10) + "T00:00:00Z");
  const t1 = Date.parse(visitDate.slice(0, 10) + "T00:00:00Z");
  if (!Number.isFinite(t0) || !Number.isFinite(t1)) return null;
  return Math.round((t1 - t0) / 86400000);
}

/**
 * Pure FHIR Bundle scorer for pediatric growth charts.
 * Requires longitudinal pediatric growth series (>= 2 dates with height,
 * or pediatric-specific codes 8306-3 / 9843-4 / 85151-9 / 76516-4 / mid-parental-height)
 * and excludes adult-only weight logs (> 21 yr without pediatric markers).
 */
export function scoreGrowthChart(bundle: any): number {
  if (profilesOf(bundle).some((p) => p.includes("growth-chart") || p.includes("pediatric-growth"))) {
    return 100;
  }
  const resources = bundleResources(bundle);
  const anthroDates = new Set<string>();
  const heightDates = new Set<string>();
  let anthroCount = 0;
  let hasPedMarker = false;
  let birthDate = "";
  let earliestAnthroDate = "";

  for (const r of resources) {
    if (profilesOf(r).some((p) => p.includes("growth-chart") || p.includes("pediatric-growth"))) {
      return 100;
    }
    if (r.resourceType === "Patient" && typeof r.birthDate === "string" && !birthDate) {
      birthDate = r.birthDate.slice(0, 10);
      continue;
    }
    if (r.resourceType !== "Observation") continue;
    const codes = codingsOf(r.code);
    const codeSet = new Set(codes.map((c) => c.code));
    const textLow = String(r.code?.text ?? "").toLowerCase();
    const effDate =
      typeof r.effectiveDateTime === "string" && r.effectiveDateTime.length >= 10
        ? r.effectiveDateTime.slice(0, 10)
        : "";

    if (codes.some((c) => PEDIATRIC_SPECIFIC_CODES.has(c.code)) || textLow.includes("mid-parental")) {
      hasPedMarker = true;
    }
    const isHeight = codes.some((c) => HEIGHT_CODES.has(c.code));
    const isWeight = codes.some((c) => WEIGHT_CODES.has(c.code));
    if (isHeight || isWeight) {
      anthroCount++;
      if (effDate) {
        anthroDates.add(effDate);
        if (isHeight) heightDates.add(effDate);
        if (!earliestAnthroDate || effDate < earliestAnthroDate) earliestAnthroDate = effDate;
      }
    }
    if (codeSet.has("9843-4") && effDate) {
      anthroDates.add(effDate);
    }
  }

  if (anthroDates.size >= 2 && hasPedMarker) return 100;
  if (hasPedMarker && anthroCount >= 1) return 85;

  if (heightDates.size >= 2) {
    if (birthDate && earliestAnthroDate) {
      const days = daysBetween(birthDate, earliestAnthroDate);
      if (days != null && days > 21 * 365.25) return 0;
    }
    return 85;
  }
  return 0;
}

/* ---------- WHO (0–24 mo) + CDC (2–18 yr) Reference Tables ---------- */

const REF_AGES_MO = [0, 3, 6, 9, 12, 18, 24, 36, 48, 60, 72, 96, 120, 144, 168, 192, 216];

export interface PercentileTable {
  ages: number[];
  p3: number[];
  p15: number[];
  p50: number[];
  p85: number[];
  p97: number[];
}

const HEIGHT_BOYS: PercentileTable = {
  ages: REF_AGES_MO,
  p3:  [46.3, 57.6, 63.6, 67.7, 71.3, 77.2, 82.1, 89.0, 95.4, 101.2, 106.7, 117.0, 126.6, 136.0, 147.8, 159.4, 163.3],
  p15: [48.0, 59.4, 65.5, 69.7, 73.4, 79.6, 84.8, 92.2, 99.1, 105.2, 111.0, 122.1, 132.3, 142.3, 155.4, 166.7, 169.8],
  p50: [49.9, 61.4, 67.6, 72.0, 75.7, 82.3, 87.8, 95.3, 102.5, 109.2, 115.5, 127.6, 138.4, 149.1, 163.8, 173.5, 176.1],
  p85: [51.8, 63.5, 69.8, 74.2, 78.1, 85.0, 90.9, 98.7, 106.4, 113.5, 120.2, 133.1, 144.6, 156.2, 171.6, 180.5, 182.8],
  p97: [53.4, 65.3, 71.6, 76.2, 80.2, 87.3, 93.6, 101.9, 109.9, 117.4, 124.5, 138.2, 150.4, 162.8, 178.4, 186.6, 188.9],
};

const HEIGHT_GIRLS: PercentileTable = {
  ages: REF_AGES_MO,
  p3:  [45.6, 55.8, 61.5, 65.6, 69.2, 75.2, 80.3, 87.4, 94.1, 100.1, 105.5, 116.2, 126.1, 137.4, 148.2, 150.9, 151.3],
  p15: [47.2, 57.7, 63.5, 67.7, 71.4, 77.7, 83.1, 90.7, 97.6, 103.9, 109.8, 121.3, 131.7, 143.8, 154.0, 156.4, 156.8],
  p50: [49.1, 59.8, 65.7, 70.1, 74.0, 80.7, 86.4, 94.1, 101.6, 108.0, 114.6, 127.0, 138.3, 151.2, 160.4, 162.5, 163.1],
  p85: [51.1, 61.9, 68.0, 72.6, 76.6, 83.7, 89.8, 97.6, 105.5, 112.4, 119.5, 132.8, 145.1, 158.4, 166.9, 168.7, 169.3],
  p97: [52.7, 63.8, 70.0, 74.7, 78.9, 86.2, 92.5, 100.9, 109.2, 116.4, 123.9, 138.0, 151.0, 164.6, 172.6, 174.2, 174.8],
};

const WEIGHT_BOYS: PercentileTable = {
  ages: REF_AGES_MO,
  p3:  [2.5, 5.1, 6.4, 7.2, 7.8, 8.9, 9.8, 11.4, 13.0, 14.6, 16.3, 20.1, 24.4, 29.8, 38.4, 48.2, 52.8],
  p15: [2.9, 5.7, 7.1, 8.0, 8.6, 9.8, 10.8, 12.7, 14.5, 16.3, 18.3, 22.5, 27.6, 34.4, 44.2, 54.4, 59.4],
  p50: [3.3, 6.4, 7.9, 8.9, 9.6, 10.9, 12.2, 14.3, 16.3, 18.4, 20.7, 25.6, 32.0, 40.5, 51.0, 61.0, 67.2],
  p85: [3.9, 7.2, 8.9, 9.9, 10.8, 12.3, 13.7, 16.3, 18.7, 21.1, 24.0, 30.2, 38.6, 49.4, 61.4, 72.0, 79.4],
  p97: [4.3, 7.9, 9.7, 10.9, 11.8, 13.5, 15.1, 18.3, 21.2, 24.2, 27.8, 35.8, 46.8, 60.2, 74.0, 86.2, 94.5],
};

const WEIGHT_GIRLS: PercentileTable = {
  ages: REF_AGES_MO,
  p3:  [2.4, 4.6, 5.8, 6.6, 7.1, 8.2, 9.2, 11.0, 12.6, 14.1, 15.8, 19.6, 24.0, 30.2, 38.2, 43.2, 45.2],
  p15: [2.8, 5.2, 6.5, 7.3, 7.9, 9.1, 10.2, 12.2, 14.0, 15.8, 17.7, 22.1, 27.6, 35.0, 43.4, 48.0, 50.0],
  p50: [3.2, 5.8, 7.3, 8.2, 8.9, 10.2, 11.5, 13.9, 15.9, 18.0, 20.2, 25.6, 32.5, 41.5, 49.6, 53.9, 56.2],
  p85: [3.7, 6.6, 8.3, 9.3, 10.2, 11.7, 13.1, 15.9, 18.5, 21.0, 24.0, 30.8, 39.8, 50.8, 59.8, 64.4, 67.2],
  p97: [4.2, 7.4, 9.2, 10.4, 11.3, 13.0, 14.6, 18.0, 21.2, 24.5, 28.4, 37.2, 48.5, 62.0, 72.5, 78.2, 81.5],
};

const HC_AGES_MO = [0, 3, 6, 9, 12, 18, 24, 36];
const HC_BOYS: PercentileTable = {
  ages: HC_AGES_MO,
  p3:  [32.1, 38.3, 41.0, 42.6, 43.6, 45.0, 45.8, 47.0],
  p15: [33.1, 39.3, 42.0, 43.6, 44.7, 46.1, 46.9, 48.1],
  p50: [34.5, 40.5, 43.3, 45.0, 46.1, 47.4, 48.3, 49.5],
  p85: [35.8, 41.8, 44.6, 46.3, 47.4, 48.8, 49.7, 50.9],
  p97: [36.9, 42.9, 45.6, 47.4, 48.5, 49.9, 50.8, 52.1],
};
const HC_GIRLS: PercentileTable = {
  ages: HC_AGES_MO,
  p3:  [31.7, 37.3, 39.9, 41.5, 42.5, 43.8, 44.6, 45.8],
  p15: [32.7, 38.3, 40.9, 42.5, 43.6, 44.9, 45.8, 47.0],
  p50: [33.9, 39.5, 42.2, 43.8, 44.9, 46.2, 47.2, 48.5],
  p85: [35.1, 40.8, 43.5, 45.1, 46.2, 47.6, 48.6, 49.9],
  p97: [36.1, 41.9, 44.6, 46.2, 47.3, 48.7, 49.7, 51.1],
};

export function interpCurve(ages: number[], vals: number[], ageMo: number): number {
  if (ageMo <= ages[0]!) return vals[0]!;
  const last = ages.length - 1;
  if (ageMo >= ages[last]!) return vals[last]!;
  for (let i = 0; i < last; i++) {
    const a0 = ages[i]!;
    const a1 = ages[i + 1]!;
    if (ageMo >= a0 && ageMo <= a1) {
      const t = (ageMo - a0) / (a1 - a0);
      return vals[i]! + t * (vals[i + 1]! - vals[i]!);
    }
  }
  return vals[last]!;
}

export interface CentileBand {
  label: string;
  extreme: "low" | "high" | null;
}

export function estimateCentileBand(tbl: PercentileTable, ageMo: number, val: number): CentileBand {
  const c3 = interpCurve(tbl.ages, tbl.p3, ageMo);
  const c15 = interpCurve(tbl.ages, tbl.p15, ageMo);
  const c50 = interpCurve(tbl.ages, tbl.p50, ageMo);
  const c85 = interpCurve(tbl.ages, tbl.p85, ageMo);
  const c97 = interpCurve(tbl.ages, tbl.p97, ageMo);
  if (val < c3) return { label: "<3rd %ile (est.)", extreme: "low" };
  if (val < c15) return { label: "3rd–15th %ile (est.)", extreme: null };
  if (val < c50) return { label: "15th–50th %ile (est.)", extreme: null };
  if (val <= c85) return { label: "50th–85th %ile (est.)", extreme: null };
  if (val <= c97) return { label: "85th–97th %ile (est.)", extreme: null };
  return { label: ">97th %ile (est.)", extreme: "high" };
}

/* ---------- Formatting helpers ---------- */

export function fmtNum(v: number, digits = 1): string {
  if (!Number.isFinite(v)) return "—";
  const clean = Object.is(v, -0) || Math.abs(v) < 1e-9 ? 0 : v;
  return clean.toFixed(digits);
}

export function fmtAgeMonths(mo: number): string {
  if (!Number.isFinite(mo) || mo < 0) return "—";
  if (mo < 0.2) return "Birth";
  if (mo < 24) return `${mo.toFixed(mo < 3 ? 1 : 0).replace(/\.0$/, "")} mo`;
  const yrs = Math.floor(mo / 12);
  const remMo = Math.round(mo - yrs * 12);
  if (remMo === 12) return `${yrs + 1} yr`;
  return remMo > 0 ? `${yrs} yr ${remMo} mo` : `${yrs} yr`;
}

export function fmtGestationalAge(gaDays: number): string {
  const wk = Math.floor(gaDays / 7);
  const d = Math.round(gaDays - wk * 7);
  return d > 0 ? `${wk}w ${d}d (${gaDays} d)` : `${wk} wk`;
}

export function chooseAgeMaxMo(maxAgeMo: number): { maxMo: number; stepMo: number; useYears: boolean } {
  if (maxAgeMo <= 6.5) return { maxMo: 6, stepMo: 1, useYears: false };
  if (maxAgeMo <= 12.5) return { maxMo: 12, stepMo: 2, useYears: false };
  if (maxAgeMo <= 24.5) return { maxMo: 24, stepMo: 3, useYears: false };
  if (maxAgeMo <= 36.5) return { maxMo: 36, stepMo: 6, useYears: false };
  if (maxAgeMo <= 60.5) return { maxMo: 60, stepMo: 12, useYears: true };
  if (maxAgeMo <= 144.5) return { maxMo: 144, stepMo: 24, useYears: true };
  return { maxMo: 216, stepMo: 24, useYears: true };
}

/* ---------- Strongly Typed ViewModel Structures ---------- */

export interface GrowthVisit {
  date: string;
  ageDays: number | null;
  ageMonths: number | null;
  heightCm?: number;
  heightPosture?: "recumbent" | "standing";
  weightKg?: number;
  bmi?: number;
  bmiDerived?: boolean;
  headCircCm?: number;
  boneAgeMonths?: number;
  notes: string[];
}

export interface GrowthPoint {
  ageMo: number;
  val: number;
  posture?: "recumbent" | "standing";
  date: string;
}

export interface GrowthCurveGeometry {
  idPrefix: string;
  title: string;
  sexLabel: string;
  unit: string;
  useYears: boolean;
  width: number;
  height: number;
  pad: { l: number; r: number; t: number; b: number };
  plotW: number;
  plotH: number;
  yTicks: { val: number; y: number }[];
  xTicks: { ageMo: number; x: number; label: string }[];
  band3to97Path: string;
  band15to85Path: string;
  p97Path: string;
  p85Path: string;
  p50Path: string;
  p15Path: string;
  p3Path: string;
  centileLabels: { lbl: string; y: number; bold: boolean }[];
  whoCdcTransitionX: number | null;
  midParentalMarker: { y: number; labelY: number; text: string } | null;
  correctedPath: string | null;
  correctedDots: { cx: number; cy: number; title: string }[];
  patientPath: string;
  patientDots: {
    x: number;
    y: number;
    recumbent: boolean;
    title: string;
  }[];
  latestLabel: {
    x: number;
    y: number;
    anchor: "start" | "end";
    text: string;
  };
  bandLabel: string;
  ariaLabel: string;
}

export interface GrowthChartViewModel {
  title: string;
  patient: { name: string; birthDate: string; sex: "male" | "female" | "unknown" };
  sexLabel: string;
  provider: { name: string; clinic: string };
  gestationalAgeDays: number | null;
  gestationalAgeExactDays: boolean;
  isPreterm: boolean;
  pretermOffsetMo: number | null;
  pretermWeeksPremature: number | null;
  midParentalHeightCm: number | null;
  midParentalCorridor: { lo: string; hi: string } | null;
  visits: GrowthVisit[];
  visitsDescending: GrowthVisit[];
  derivedBmiCount: number;
  extraFindings: { label: string; value: string; date: string }[];
  tags: string[];
  latestAgeLabel: string | null;
  visitSpanLabel: string;
  latestHeight: { val: number; band: CentileBand | null; posture?: "recumbent" | "standing" } | null;
  latestWeight: { val: number; band: CentileBand | null } | null;
  latestBmi: { val: number; derived: boolean } | null;
  latestHeadCirc: { val: number; band: CentileBand | null } | null;
  latestBoneAge: { months: number; diffText: string } | null;
  extremeFlags: string[];
  curves: GrowthCurveGeometry[];
  hasBmiCol: boolean;
  hasHcCol: boolean;
  hasBoneCol: boolean;
  hasNotesCol: boolean;
  facts: { label: string; value: string; mono?: boolean }[];
}

/* ---------- Curve Geometry Builder ---------- */

export function computeGrowthCurveGeometry(opts: {
  idPrefix: string;
  title: string;
  unit: string;
  table: PercentileTable;
  maxMo: number;
  stepMo: number;
  useYears: boolean;
  points: GrowthPoint[];
  midParentalCm?: number | null;
  sexLabel: string;
  pretermOffsetMo?: number | null;
}): GrowthCurveGeometry | null {
  const {
    idPrefix,
    title,
    unit,
    table,
    maxMo,
    stepMo,
    useYears,
    points,
    midParentalCm,
    sexLabel,
    pretermOffsetMo,
  } = opts;
  if (points.length === 0) return null;

  const width = 680;
  const height = 300;
  const pad = { l: 52, r: 58, t: 22, b: 44 };
  const plotW = width - pad.l - pad.r;
  const plotH = height - pad.t - pad.b;

  const sampleCount = 48;
  const sampleAges: number[] = [];
  for (let i = 0; i <= sampleCount; i++) {
    sampleAges.push((maxMo * i) / sampleCount);
  }

  const sP3 = sampleAges.map((a) => interpCurve(table.ages, table.p3, a));
  const sP15 = sampleAges.map((a) => interpCurve(table.ages, table.p15, a));
  const sP50 = sampleAges.map((a) => interpCurve(table.ages, table.p50, a));
  const sP85 = sampleAges.map((a) => interpCurve(table.ages, table.p85, a));
  const sP97 = sampleAges.map((a) => interpCurve(table.ages, table.p97, a));

  const allVals = [...sP3, ...sP97, ...points.map((p) => p.val)];
  if (midParentalCm != null && maxMo >= 120) allVals.push(midParentalCm);
  const rawMin = Math.min(...allVals);
  const rawMax = Math.max(...allVals);
  const yStep =
    rawMax - rawMin > 100 ? 20 : rawMax - rawMin > 40 ? 10 : rawMax - rawMin > 16 ? 5 : 2;
  const yMin = Math.max(0, Math.floor((rawMin - yStep * 0.4) / yStep) * yStep);
  const yMax = Math.ceil((rawMax + yStep * 0.4) / yStep) * yStep;
  const ySpan = Math.max(yStep, yMax - yMin);

  const xOf = (ageMo: number) => pad.l + (Math.min(maxMo, Math.max(0, ageMo)) / maxMo) * plotW;
  const yOf = (val: number) => pad.t + plotH - ((val - yMin) / ySpan) * plotH;

  const polyline = (vals: number[]) =>
    sampleAges
      .map((a, i) => `${i === 0 ? "M" : "L"}${xOf(a).toFixed(1)},${yOf(vals[i]!).toFixed(1)}`)
      .join(" ");

  const bandPath = (upper: number[], lower: number[]) => {
    const fwd = sampleAges
      .map((a, i) => `${i === 0 ? "M" : "L"}${xOf(a).toFixed(1)},${yOf(upper[i]!).toFixed(1)}`)
      .join(" ");
    const rev = [...sampleAges]
      .reverse()
      .map(
        (a, idx) =>
          `L${xOf(a).toFixed(1)},${yOf(lower[sampleAges.length - 1 - idx]!).toFixed(1)}`,
      )
      .join(" ");
    return `${fwd} ${rev} Z`;
  };

  const yTicks: { val: number; y: number }[] = [];
  for (let yv = yMin; yv <= yMax + 0.001; yv += yStep) {
    yTicks.push({ val: yv, y: yOf(yv) });
  }

  const xTicks: { ageMo: number; x: number; label: string }[] = [];
  for (let m = 0; m <= maxMo + 0.001; m += stepMo) {
    xTicks.push({
      ageMo: m,
      x: xOf(m),
      label: useYears ? `${Math.round(m / 12)}y` : `${m}m`,
    });
  }

  const centileLabels = [
    { lbl: "97th", y: yOf(sP97[sampleCount]!), bold: false },
    { lbl: "85th", y: yOf(sP85[sampleCount]!), bold: false },
    { lbl: "50th", y: yOf(sP50[sampleCount]!), bold: true },
    { lbl: "15th", y: yOf(sP15[sampleCount]!), bold: false },
    { lbl: "3rd", y: yOf(sP3[sampleCount]!), bold: false },
  ];
  for (let i = 1; i < centileLabels.length; i++) {
    if (centileLabels[i]!.y - centileLabels[i - 1]!.y < 11) {
      centileLabels[i]!.y = centileLabels[i - 1]!.y + 11;
    }
  }

  const whoCdcTransitionX =
    maxMo > 24 && table.ages[table.ages.length - 1]! > 36 ? xOf(24) : null;

  let midParentalMarker: GrowthCurveGeometry["midParentalMarker"] = null;
  if (midParentalCm != null && midParentalCm >= yMin && midParentalCm <= yMax) {
    const my = yOf(midParentalCm);
    midParentalMarker = {
      y: my,
      labelY: Math.max(pad.t + 11, my - 5),
      text: `Mid-parental target ${fmtNum(midParentalCm, 1)} cm`,
    };
  }

  let correctedPath: string | null = null;
  const correctedDots: { cx: number; cy: number; title: string }[] = [];
  if (pretermOffsetMo != null && pretermOffsetMo > 0.25) {
    const corrPts = points.filter((p) => p.ageMo <= 24.5 && p.ageMo - pretermOffsetMo >= 0);
    if (corrPts.length >= 2) {
      correctedPath = corrPts
        .map(
          (p, i) =>
            `${i === 0 ? "M" : "L"}${xOf(p.ageMo - pretermOffsetMo).toFixed(1)},${yOf(p.val).toFixed(1)}`,
        )
        .join(" ");
      for (const p of corrPts) {
        correctedDots.push({
          cx: xOf(p.ageMo - pretermOffsetMo),
          cy: yOf(p.val),
          title: `Corrected age (${fmtAgeMonths(p.ageMo - pretermOffsetMo)}): ${fmtNum(p.val, 1)} ${unit}`,
        });
      }
    }
  }

  const patientPath = points
    .map((p, i) => `${i === 0 ? "M" : "L"}${xOf(p.ageMo).toFixed(1)},${yOf(p.val).toFixed(1)}`)
    .join(" ");

  const digits = unit === "kg" ? 2 : 1;
  const patientDots = points.map((p) => ({
    x: xOf(p.ageMo),
    y: yOf(p.val),
    recumbent: p.posture === "recumbent",
    title: `${p.date} (${fmtAgeMonths(p.ageMo)}): ${fmtNum(p.val, digits)} ${unit}${p.posture ? ` [${p.posture}]` : ""}`,
  }));

  const lastPt = points[points.length - 1]!;
  const lx = xOf(lastPt.ageMo);
  const ly = yOf(lastPt.val);
  const anchor: "start" | "end" = lx > width - pad.r - 58 ? "end" : "start";
  const labelDx = anchor === "end" ? -7 : 7;

  const bandEst = estimateCentileBand(table, lastPt.ageMo, lastPt.val);
  const ariaLabel = `${title} (${sexLabel}, WHO/CDC 3rd to 97th percentiles) with ${points.length} measurements from ${fmtAgeMonths(points[0]!.ageMo)} to ${fmtAgeMonths(lastPt.ageMo)}. Latest: ${fmtNum(lastPt.val, digits)} ${unit}, ${bandEst.label}.`;

  return {
    idPrefix,
    title,
    sexLabel,
    unit,
    useYears,
    width,
    height,
    pad,
    plotW,
    plotH,
    yTicks,
    xTicks,
    band3to97Path: bandPath(sP97, sP3),
    band15to85Path: bandPath(sP85, sP15),
    p97Path: polyline(sP97),
    p85Path: polyline(sP85),
    p50Path: polyline(sP50),
    p15Path: polyline(sP15),
    p3Path: polyline(sP3),
    centileLabels,
    whoCdcTransitionX,
    midParentalMarker,
    correctedPath,
    correctedDots,
    patientPath,
    patientDots,
    latestLabel: {
      x: lx + labelDx,
      y: ly - 8,
      anchor,
      text: `${fmtNum(lastPt.val, digits)} ${unit}`,
    },
    bandLabel: bandEst.label,
    ariaLabel,
  };
}

/* ---------- Main ViewModel Extractor ---------- */

export function extractGrowthChartViewModel(bundle: any): GrowthChartViewModel {
  const resources = bundleResources(bundle);
  const patient: GrowthChartViewModel["patient"] = { name: "", birthDate: "", sex: "unknown" };
  const provider = { name: "", clinic: "" };
  let gestationalAgeDays: number | null = null;
  let gestationalAgeExactDays = false;
  let midParentalHeightCm: number | null = null;
  let derivedBmiCount = 0;
  const extraFindings: { label: string; value: string; date: string }[] = [];

  for (const r of resources) {
    if (r.resourceType === "Patient") {
      patient.name = formatPersonName(r);
      if (r.birthDate) patient.birthDate = String(r.birthDate);
      if (r.gender === "male" || r.gender === "female") patient.sex = r.gender;
    } else if (r.resourceType === "Practitioner") {
      if (!provider.name) provider.name = formatPersonName(r);
    } else if (r.resourceType === "Organization") {
      if (r.name && !provider.clinic) provider.clinic = String(r.name);
    }
  }

  const visitMap = new Map<string, GrowthVisit>();
  function getVisit(dateStr: string): GrowthVisit {
    const key = dateStr.slice(0, 10);
    let v = visitMap.get(key);
    if (!v) {
      const days = patient.birthDate ? daysBetween(patient.birthDate, key) : null;
      v = {
        date: key,
        ageDays: days,
        ageMonths: days != null ? days / 30.4375 : null,
        notes: [],
      };
      visitMap.set(key, v);
    }
    return v;
  }

  for (const r of resources) {
    if (r.resourceType !== "Observation") continue;
    const codes = codingsOf(r.code);
    const codeSet = new Set(codes.map((c) => c.code));
    const textLow = String(r.code?.text ?? "").toLowerCase();
    const val = r.valueQuantity?.value;
    const unit = String(r.valueQuantity?.code ?? r.valueQuantity?.unit ?? "").toLowerCase();

    if (codeSet.has("76516-4") || codeSet.has("18185-9") || r.id === "gestational-age") {
      if (isFiniteNum(val)) {
        if (unit === "d" || unit === "days") {
          gestationalAgeDays = val;
          gestationalAgeExactDays = true;
        } else {
          gestationalAgeDays = Math.round(val * 7);
          gestationalAgeExactDays = false;
        }
      }
      continue;
    }

    if (
      codeSet.has("mid-parental-height") ||
      r.id === "mid-parental-height" ||
      textLow.includes("mid-parental")
    ) {
      if (isFiniteNum(val)) {
        midParentalHeightCm = unit === "mm" ? val / 10 : unit === "m" ? val * 100 : val;
      }
      continue;
    }

    const eff = typeof r.effectiveDateTime === "string" ? r.effectiveDateTime : "";
    const isAnthro =
      codeSet.has("8302-2") ||
      codeSet.has("8306-3") ||
      codeSet.has("29463-7") ||
      codeSet.has("39156-5") ||
      codeSet.has("9843-4") ||
      codeSet.has("85151-9");

    if (!isAnthro || !eff || !isFiniteNum(val)) {
      const label = ccLabel(r.code, "Observation");
      const vStr = formatObsValue(r) || "Recorded";
      extraFindings.push({ label, value: vStr, date: eff ? eff.slice(0, 10) : "Not recorded" });
      continue;
    }

    const visit = getVisit(eff);
    for (const n of extractNotes(r)) {
      if (!visit.notes.includes(n)) visit.notes.push(n);
    }

    if (codeSet.has("8306-3")) {
      visit.heightCm = unit === "mm" ? val / 10 : unit === "m" ? val * 100 : val;
      visit.heightPosture = "recumbent";
    } else if (codeSet.has("8302-2")) {
      visit.heightCm = unit === "mm" ? val / 10 : unit === "m" ? val * 100 : val;
      visit.heightPosture = "standing";
    } else if (codeSet.has("29463-7")) {
      visit.weightKg = unit === "g" ? val / 1000 : val;
    } else if (codeSet.has("39156-5")) {
      visit.bmi = val;
      const derived = isCodecDerived(r);
      visit.bmiDerived = derived;
      if (derived) derivedBmiCount++;
    } else if (codeSet.has("9843-4")) {
      visit.headCircCm = unit === "mm" ? val / 10 : val;
    } else if (codeSet.has("85151-9")) {
      visit.boneAgeMonths = unit === "a" || unit === "yr" ? Math.round(val * 12) : val;
    }
  }

  const visits = [...visitMap.values()].sort((a, b) => a.date.localeCompare(b.date));
  const visitsDescending = [...visits].reverse();
  const latestVisit = visits[visits.length - 1];
  const firstVisit = visits[0];

  const isGirls = patient.sex === "female";
  const sexLabel =
    patient.sex === "female" ? "Girls" : patient.sex === "male" ? "Boys" : "Boys ref.";
  const htTable = isGirls ? HEIGHT_GIRLS : HEIGHT_BOYS;
  const wtTable = isGirls ? WEIGHT_GIRLS : WEIGHT_BOYS;
  const hcTable = isGirls ? HC_GIRLS : HC_BOYS;

  const isPreterm = gestationalAgeDays != null && gestationalAgeDays < 259;
  const pretermOffsetMo =
    isPreterm && gestationalAgeDays != null ? (280 - gestationalAgeDays) / 30.4375 : null;
  const pretermWeeksPremature =
    isPreterm && gestationalAgeDays != null ? Math.round((280 - gestationalAgeDays) / 7) : null;

  const title = patient.name ? `Pediatric Growth Curve — ${patient.name}` : "Pediatric Growth Curve";

  const latestOf = <T,>(
    fn: (v: GrowthVisit) => T | undefined,
  ): { visit: GrowthVisit; val: T } | null => {
    for (let i = visits.length - 1; i >= 0; i--) {
      const val = fn(visits[i]!);
      if (val !== undefined) return { visit: visits[i]!, val };
    }
    return null;
  };

  const latHt = latestOf((v) => v.heightCm);
  const latWt = latestOf((v) => v.weightKg);
  const latBmi = latestOf((v) => v.bmi);
  const latHc = latestOf((v) => v.headCircCm);
  const latBone = latestOf((v) => v.boneAgeMonths);

  const htBand =
    latHt && latHt.visit.ageMonths != null
      ? estimateCentileBand(htTable, latHt.visit.ageMonths, latHt.val)
      : null;
  const wtBand =
    latWt && latWt.visit.ageMonths != null
      ? estimateCentileBand(wtTable, latWt.visit.ageMonths, latWt.val)
      : null;
  const hcBand =
    latHc && latHc.visit.ageMonths != null
      ? estimateCentileBand(hcTable, latHc.visit.ageMonths, latHc.val)
      : null;

  const tags: string[] = ["Pediatric Growth Chart", `${sexLabel} · WHO/CDC`];
  if (isPreterm && gestationalAgeDays != null) {
    tags.push(`Preterm ${fmtGestationalAge(gestationalAgeDays)}`);
  }
  if (derivedBmiCount > 0) {
    tags.push(`${derivedBmiCount} codec-derived BMI`);
  }

  const extremeFlags: string[] = [];
  if (htBand?.extreme === "low" && latHt) {
    extremeFlags.push(`Height ${fmtNum(latHt.val, 1)} cm is below estimated 3rd percentile`);
  }
  if (htBand?.extreme === "high" && latHt) {
    extremeFlags.push(`Height ${fmtNum(latHt.val, 1)} cm is above estimated 97th percentile`);
  }
  if (wtBand?.extreme === "low" && latWt) {
    extremeFlags.push(`Weight ${fmtNum(latWt.val, 2)} kg is below estimated 3rd percentile`);
  }
  if (wtBand?.extreme === "high" && latWt) {
    extremeFlags.push(`Weight ${fmtNum(latWt.val, 2)} kg is above estimated 97th percentile`);
  }

  const midParentalCorridor =
    midParentalHeightCm != null
      ? { lo: fmtNum(midParentalHeightCm - 8.5, 1), hi: fmtNum(midParentalHeightCm + 8.5, 1) }
      : null;

  const latestBoneAge = latBone
    ? (() => {
        const chronMo = latBone.visit.ageMonths;
        const diffMo = chronMo != null ? latBone.val - chronMo : null;
        const diffText =
          diffMo != null
            ? `${diffMo < 0 ? "Delayed" : "Advanced"} ${Math.abs(diffMo / 12).toFixed(1)} yr vs chronological ${fmtAgeMonths(chronMo!)}`
            : `Recorded ${fmtDate(latBone.visit.date)}`;
        return { months: latBone.val, diffText };
      })()
    : null;

  const htPts: GrowthPoint[] = visits
    .filter((v) => v.ageMonths != null && v.heightCm != null)
    .map((v) => ({
      ageMo: v.ageMonths!,
      val: v.heightCm!,
      posture: v.heightPosture,
      date: v.date,
    }));
  const wtPts: GrowthPoint[] = visits
    .filter((v) => v.ageMonths != null && v.weightKg != null)
    .map((v) => ({ ageMo: v.ageMonths!, val: v.weightKg!, date: v.date }));
  const hcPts: GrowthPoint[] = visits
    .filter((v) => v.ageMonths != null && v.headCircCm != null && v.ageMonths <= 38)
    .map((v) => ({ ageMo: v.ageMonths!, val: v.headCircCm!, date: v.date }));

  const maxAgeMo = Math.max(...htPts.map((p) => p.ageMo), ...wtPts.map((p) => p.ageMo), 6);
  const axis = chooseAgeMaxMo(maxAgeMo);

  const curves: GrowthCurveGeometry[] = [];
  const htCurve = computeGrowthCurveGeometry({
    idPrefix: "grw-ht",
    title: axis.maxMo <= 24 ? "Length-for-Age" : "Height / Length-for-Age",
    unit: "cm",
    table: htTable,
    maxMo: axis.maxMo,
    stepMo: axis.stepMo,
    useYears: axis.useYears,
    points: htPts,
    midParentalCm: midParentalHeightCm,
    sexLabel,
    pretermOffsetMo,
  });
  if (htCurve) curves.push(htCurve);

  const wtCurve = computeGrowthCurveGeometry({
    idPrefix: "grw-wt",
    title: "Weight-for-Age",
    unit: "kg",
    table: wtTable,
    maxMo: axis.maxMo,
    stepMo: axis.stepMo,
    useYears: axis.useYears,
    points: wtPts,
    sexLabel,
    pretermOffsetMo,
  });
  if (wtCurve) curves.push(wtCurve);

  if (hcPts.length >= 2) {
    const hcAxis = chooseAgeMaxMo(Math.min(36, Math.max(...hcPts.map((p) => p.ageMo), 6)));
    const hcCurve = computeGrowthCurveGeometry({
      idPrefix: "grw-hc",
      title: "Head Circumference-for-Age",
      unit: "cm",
      table: hcTable,
      maxMo: Math.min(36, hcAxis.maxMo),
      stepMo: hcAxis.stepMo,
      useYears: false,
      points: hcPts,
      sexLabel,
      pretermOffsetMo,
    });
    if (hcCurve) curves.push(hcCurve);
  }

  const facts: { label: string; value: string; mono?: boolean }[] = [];
  if (provider.name) facts.push({ label: "Pediatrician / Clinician", value: provider.name });
  if (provider.clinic) facts.push({ label: "Clinic", value: provider.clinic });
  if (gestationalAgeDays != null) {
    facts.push({ label: "Gestational Age", value: fmtGestationalAge(gestationalAgeDays) });
  }
  if (midParentalHeightCm != null) {
    facts.push({
      label: "Mid-Parental Target Height",
      value: `${fmtNum(midParentalHeightCm, 1)} cm`,
      mono: true,
    });
  }

  const visitSpanLabel =
    firstVisit &&
    latestVisit &&
    firstVisit.ageMonths != null &&
    latestVisit.ageMonths != null
      ? `${fmtAgeMonths(firstVisit.ageMonths)} – ${fmtAgeMonths(latestVisit.ageMonths)}`
      : "Recorded visits";

  return {
    title,
    patient,
    sexLabel,
    provider,
    gestationalAgeDays,
    gestationalAgeExactDays,
    isPreterm,
    pretermOffsetMo,
    pretermWeeksPremature,
    midParentalHeightCm,
    midParentalCorridor,
    visits,
    visitsDescending,
    derivedBmiCount,
    extraFindings,
    tags,
    latestAgeLabel: latestVisit?.ageMonths != null ? fmtAgeMonths(latestVisit.ageMonths) : null,
    visitSpanLabel,
    latestHeight: latHt
      ? { val: latHt.val, band: htBand, posture: latHt.visit.heightPosture }
      : null,
    latestWeight: latWt ? { val: latWt.val, band: wtBand } : null,
    latestBmi: latBmi ? { val: latBmi.val, derived: Boolean(latBmi.visit.bmiDerived) } : null,
    latestHeadCirc: latHc ? { val: latHc.val, band: hcBand } : null,
    latestBoneAge,
    extremeFlags,
    curves,
    hasBmiCol: visits.some((v) => v.bmi != null),
    hasHcCol: visits.some((v) => v.headCircCm != null),
    hasBoneCol: visits.some((v) => v.boneAgeMonths != null),
    hasNotesCol: visits.some((v) => v.notes.length > 0),
    facts,
  };
}
