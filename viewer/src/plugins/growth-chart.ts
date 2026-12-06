/**
 * growth-chart.ts — Pediatric Growth Curve visualization plugin.
 *
 * Pure FHIR R4 Bundle consumer (zero codec coupling): parses Patient, Practitioner, Organization,
 * Gestational Age at Birth (LOINC 76516-4 / 18185-9), Mid-Parental Target Height, and longitudinal
 * anthropometric Observations — Height/Length (8302-2 / 8306-3), Weight (29463-7), codec-derived
 * BMI (39156-5), Head Circumference (9843-4), and Radiographic Bone Age (85151-9).
 *
 * Renders inline SVG WHO (0–24 mo) / CDC (2–18 yr) percentile curves (3rd/15th/50th/85th/97th),
 * preterm gestational age & mid-parental height header strip, honest codec-derived BMI disclosure,
 * bone age comparison, and a stacked well-child visit table.
 */
import { esc } from "../render.ts";
import type { CodecRenderer, RenderContext, RenderedView, ViewerPlugin } from "../renderers.ts";

/* ---------- Pure FHIR Bundle scorer (zero codec internals) ---------- */

const HEIGHT_CODES = new Set(["8302-2", "8306-3"]);
const WEIGHT_CODES = new Set(["29463-7"]);
const PEDIATRIC_SPECIFIC_CODES = new Set(["8306-3", "9843-4", "85151-9", "76516-4"]);

function bundleResources(bundle: any): any[] {
  if (!bundle || typeof bundle !== "object" || !Array.isArray(bundle.entry)) return [];
  const out: any[] = [];
  for (const e of bundle.entry) {
    if (e?.resource && typeof e.resource === "object") out.push(e.resource);
  }
  return out;
}

function codingsOf(cc: any): { system: string; code: string; display: string }[] {
  if (!cc || typeof cc !== "object" || !Array.isArray(cc.coding)) return [];
  return cc.coding
    .filter((c: any) => c && typeof c === "object")
    .map((c: any) => ({
      system: typeof c.system === "string" ? c.system : "",
      code: typeof c.code === "string" ? c.code : "",
      display: typeof c.display === "string" ? c.display : "",
    }));
}

/**
 * Pure FHIR Bundle scorer for pediatric growth charts.
 * Deliberately requires longitudinal pediatric growth series (>= 2 dates with height,
 * or pediatric-specific codes 8306-3 / 9843-4 / 85151-9 / 76516-4) and excludes adult-only
 * weight logs (> 21 yr without pediatric markers) and single-visit IPS vital snapshots.
 */
export function scoreGrowthChart(bundle: any): number {
  const resources = bundleResources(bundle);
  const anthroDates = new Set<string>();
  const heightDates = new Set<string>();
  let anthroCount = 0;
  let hasPedMarker = false;
  let birthDate = "";
  let earliestAnthroDate = "";

  for (const r of resources) {
    const profiles: string[] = Array.isArray(r?.meta?.profile) ? r.meta.profile : [];
    if (profiles.some((p) => typeof p === "string" && (p.includes("growth-chart") || p.includes("pediatric-growth")))) {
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
    const effDate = typeof r.effectiveDateTime === "string" && r.effectiveDateTime.length >= 10 ? r.effectiveDateTime.slice(0, 10) : "";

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

  // Without pediatric-specific markers, require longitudinal height (>= 2 dates) in a pediatric/adolescent patient (<= 21 yr)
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

interface PercentileTable {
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

function interpCurve(ages: number[], vals: number[], ageMo: number): number {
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

function estimateCentileBand(tbl: PercentileTable, ageMo: number, val: number): { label: string; extreme: "low" | "high" | null } {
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

/* ---------- Helpers ---------- */

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const numFmt = new Intl.NumberFormat("en-US");

function isFiniteNum(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

function fmtNum(v: number, digits = 1): string {
  if (!Number.isFinite(v)) return "—";
  const clean = Object.is(v, -0) || Math.abs(v) < 1e-9 ? 0 : v;
  return clean.toFixed(digits);
}

function fmtDate(iso?: string): string {
  if (!iso || !/^\d{4}-\d{2}-\d{2}/.test(iso)) return iso ?? "Not recorded";
  const m = MONTHS[Number(iso.slice(5, 7)) - 1] ?? iso.slice(5, 7);
  return `${m} ${Number(iso.slice(8, 10))}, ${iso.slice(0, 4)}`;
}

function daysBetween(birthDate: string, visitDate: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}/.test(birthDate) || !/^\d{4}-\d{2}-\d{2}/.test(visitDate)) return null;
  const t0 = Date.parse(birthDate.slice(0, 10) + "T00:00:00Z");
  const t1 = Date.parse(visitDate.slice(0, 10) + "T00:00:00Z");
  if (!Number.isFinite(t0) || !Number.isFinite(t1)) return null;
  return Math.round((t1 - t0) / 86400000);
}

function fmtAgeMonths(mo: number): string {
  if (!Number.isFinite(mo) || mo < 0) return "—";
  if (mo < 0.2) return "Birth";
  if (mo < 24) return `${mo.toFixed(mo < 3 ? 1 : 0).replace(/\.0$/, "")} mo`;
  const yrs = Math.floor(mo / 12);
  const remMo = Math.round(mo - yrs * 12);
  if (remMo === 12) return `${yrs + 1} yr`;
  return remMo > 0 ? `${yrs} yr ${remMo} mo` : `${yrs} yr`;
}

function fmtGestationalAge(gaDays: number): string {
  const wk = Math.floor(gaDays / 7);
  const d = Math.round(gaDays - wk * 7);
  return d > 0 ? `${wk}w ${d}d (${gaDays} d)` : `${wk} wk`;
}

function formatPersonName(r: any): string {
  const n = Array.isArray(r?.name) ? r.name[0] : null;
  if (!n) return "";
  if (n.text) return String(n.text);
  const given = Array.isArray(n.given) ? n.given.filter(Boolean).join(" ") : "";
  const family = n.family ? String(n.family) : "";
  return [given, family].filter(Boolean).join(" ");
}

function isCodecDerived(r: any): boolean {
  const tags: any[] = Array.isArray(r?.meta?.tag) ? r.meta.tag : [];
  return tags.some(
    (t) => t?.code === "codec-derived" && String(t?.system ?? "").includes("lab.smarthealth.cards/CodeSystem/"),
  );
}

function fmtBytesShort(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)} MB`;
  if (n >= 10_000) return `${(n / 1000).toFixed(1)} KB`;
  return `${numFmt.format(n)} B`;
}

/* ---------- Domain Model & Parser ---------- */

interface GrowthVisit {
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

interface GrowthModel {
  patient: { name: string; birthDate: string; sex: "male" | "female" | "unknown" };
  provider: { name: string; clinic: string };
  gestationalAgeDays: number | null;
  gestationalAgeExactDays: boolean;
  midParentalHeightCm: number | null;
  visits: GrowthVisit[];
  derivedBmiCount: number;
  extraFindings: { label: string; value: string; date: string }[];
}

function parseGrowthBundle(bundle: any): GrowthModel {
  const resources = bundleResources(bundle);
  const model: GrowthModel = {
    patient: { name: "", birthDate: "", sex: "unknown" },
    provider: { name: "", clinic: "" },
    gestationalAgeDays: null,
    gestationalAgeExactDays: false,
    midParentalHeightCm: null,
    visits: [],
    derivedBmiCount: 0,
    extraFindings: [],
  };

  // First pass: Patient, Practitioner, Organization
  for (const r of resources) {
    if (r.resourceType === "Patient") {
      model.patient.name = formatPersonName(r);
      if (r.birthDate) model.patient.birthDate = String(r.birthDate);
      if (r.gender === "male" || r.gender === "female") model.patient.sex = r.gender;
    } else if (r.resourceType === "Practitioner") {
      if (!model.provider.name) model.provider.name = formatPersonName(r);
    } else if (r.resourceType === "Organization") {
      if (r.name && !model.provider.clinic) model.provider.clinic = String(r.name);
    }
  }

  const visitMap = new Map<string, GrowthVisit>();
  function getVisit(dateStr: string): GrowthVisit {
    const key = dateStr.slice(0, 10);
    let v = visitMap.get(key);
    if (!v) {
      const days = model.patient.birthDate ? daysBetween(model.patient.birthDate, key) : null;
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

    // Gestational age at birth
    if (codeSet.has("76516-4") || codeSet.has("18185-9") || r.id === "gestational-age") {
      if (isFiniteNum(val)) {
        if (unit === "d" || unit === "days") {
          model.gestationalAgeDays = val;
          model.gestationalAgeExactDays = true;
        } else {
          model.gestationalAgeDays = Math.round(val * 7);
          model.gestationalAgeExactDays = false;
        }
      }
      continue;
    }

    // Mid-parental target height
    if (r.id === "mid-parental-height" || textLow.includes("mid-parental")) {
      if (isFiniteNum(val)) {
        model.midParentalHeightCm = unit === "mm" ? val / 10 : unit === "m" ? val * 100 : val;
      }
      continue;
    }

    const eff = typeof r.effectiveDateTime === "string" ? r.effectiveDateTime : "";
    const isAnthro =
      codeSet.has("8302-2") || codeSet.has("8306-3") || codeSet.has("29463-7") ||
      codeSet.has("39156-5") || codeSet.has("9843-4") || codeSet.has("85151-9");

    if (!isAnthro || !eff || !isFiniteNum(val)) {
      const label = String(r.code?.text || codes[0]?.display || codes[0]?.code || "Observation");
      const vStr = isFiniteNum(val) ? `${val}${r.valueQuantity?.unit ? ` ${r.valueQuantity.unit}` : ""}` : String(r.valueString ?? "Recorded");
      model.extraFindings.push({ label, value: vStr, date: eff ? eff.slice(0, 10) : "Not recorded" });
      continue;
    }

    const visit = getVisit(eff);
    if (Array.isArray(r.note)) {
      for (const n of r.note) {
        if (n?.text && !visit.notes.includes(String(n.text))) visit.notes.push(String(n.text));
      }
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
      if (derived) model.derivedBmiCount++;
    } else if (codeSet.has("9843-4")) {
      visit.headCircCm = unit === "mm" ? val / 10 : val;
    } else if (codeSet.has("85151-9")) {
      visit.boneAgeMonths = unit === "a" || unit === "yr" ? Math.round(val * 12) : val;
    }
  }

  model.visits = [...visitMap.values()].sort((a, b) => a.date.localeCompare(b.date));
  return model;
}

/* ---------- Inline SVG WHO/CDC Percentile Chart Builder ---------- */

function chooseAgeMaxMo(maxAgeMo: number): { maxMo: number; stepMo: number; useYears: boolean } {
  if (maxAgeMo <= 6.5) return { maxMo: 6, stepMo: 1, useYears: false };
  if (maxAgeMo <= 12.5) return { maxMo: 12, stepMo: 2, useYears: false };
  if (maxAgeMo <= 24.5) return { maxMo: 24, stepMo: 3, useYears: false };
  if (maxAgeMo <= 36.5) return { maxMo: 36, stepMo: 6, useYears: false };
  if (maxAgeMo <= 60.5) return { maxMo: 60, stepMo: 12, useYears: true };
  if (maxAgeMo <= 144.5) return { maxMo: 144, stepMo: 24, useYears: true };
  return { maxMo: 216, stepMo: 24, useYears: true };
}

function buildGrowthCurveSvg(opts: {
  idPrefix: string;
  title: string;
  unit: string;
  table: PercentileTable;
  maxMo: number;
  stepMo: number;
  useYears: boolean;
  points: { ageMo: number; val: number; posture?: "recumbent" | "standing"; date: string }[];
  midParentalCm?: number | null;
  sexLabel: string;
  pretermOffsetMo?: number | null;
}): string {
  const { idPrefix, title, unit, table, maxMo, stepMo, useYears, points, midParentalCm, sexLabel, pretermOffsetMo } = opts;
  if (points.length === 0) return "";

  const W = 680;
  const H = 300;
  const pad = { l: 52, r: 58, t: 22, b: 44 };
  const plotW = W - pad.l - pad.r;
  const plotH = H - pad.t - pad.b;

  // Sample reference curves at fine resolution across [0, maxMo]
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
  const yStep = rawMax - rawMin > 100 ? 20 : rawMax - rawMin > 40 ? 10 : rawMax - rawMin > 16 ? 5 : 2;
  const yMin = Math.max(0, Math.floor((rawMin - yStep * 0.4) / yStep) * yStep);
  const yMax = Math.ceil((rawMax + yStep * 0.4) / yStep) * yStep;
  const ySpan = Math.max(yStep, yMax - yMin);

  const xOf = (ageMo: number) => pad.l + (Math.min(maxMo, Math.max(0, ageMo)) / maxMo) * plotW;
  const yOf = (val: number) => pad.t + plotH - ((val - yMin) / ySpan) * plotH;

  const polyline = (vals: number[]) =>
    sampleAges.map((a, i) => `${i === 0 ? "M" : "L"}${xOf(a).toFixed(1)},${yOf(vals[i]!).toFixed(1)}`).join(" ");

  const bandPath = (upper: number[], lower: number[]) => {
    const fwd = sampleAges.map((a, i) => `${i === 0 ? "M" : "L"}${xOf(a).toFixed(1)},${yOf(upper[i]!).toFixed(1)}`).join(" ");
    const rev = [...sampleAges]
      .reverse()
      .map((a, idx) => `L${xOf(a).toFixed(1)},${yOf(lower[sampleAges.length - 1 - idx]!).toFixed(1)}`)
      .join(" ");
    return `${fwd} ${rev} Z`;
  };

  // Gridlines
  let gridSvg = "";
  for (let yv = yMin; yv <= yMax + 0.001; yv += yStep) {
    const y = yOf(yv);
    gridSvg += `<line x1="${pad.l}" y1="${y.toFixed(1)}" x2="${W - pad.r}" y2="${y.toFixed(1)}" stroke="#EEF1F4" stroke-width="1"/>`;
    gridSvg += `<text x="${pad.l - 8}" y="${(y + 3.5).toFixed(1)}" text-anchor="end" font-size="10.5" fill="#4B5563" font-family="var(--font-mono)">${yv}</text>`;
  }
  for (let m = 0; m <= maxMo + 0.001; m += stepMo) {
    const x = xOf(m);
    gridSvg += `<line x1="${x.toFixed(1)}" y1="${pad.t}" x2="${x.toFixed(1)}" y2="${pad.t + plotH}" stroke="#EEF1F4" stroke-width="1"/>`;
    const lbl = useYears ? `${Math.round(m / 12)}y` : `${m}m`;
    gridSvg += `<text x="${x.toFixed(1)}" y="${pad.t + plotH + 17}" text-anchor="middle" font-size="10.5" fill="#4B5563" font-family="var(--font-sans)">${lbl}</text>`;
  }

  // Right-edge percentile labels (prevent vertical collisions)
  const endCentiles = [
    { lbl: "97th", y: yOf(sP97[sampleCount]!), bold: false },
    { lbl: "85th", y: yOf(sP85[sampleCount]!), bold: false },
    { lbl: "50th", y: yOf(sP50[sampleCount]!), bold: true },
    { lbl: "15th", y: yOf(sP15[sampleCount]!), bold: false },
    { lbl: "3rd", y: yOf(sP3[sampleCount]!), bold: false },
  ];
  for (let i = 1; i < endCentiles.length; i++) {
    if (endCentiles[i]!.y - endCentiles[i - 1]!.y < 11) {
      endCentiles[i]!.y = endCentiles[i - 1]!.y + 11;
    }
  }
  const centileLabelsSvg = endCentiles
    .map(
      (c) =>
        `<text x="${W - pad.r + 6}" y="${(c.y + 3.5).toFixed(1)}" font-size="10" font-weight="${c.bold ? "700" : "500"}" fill="${c.bold ? "#094D80" : "#5B6675"}" font-family="var(--font-sans)">${c.lbl}</text>`,
    )
    .join("");

  // Optional 24-month WHO -> CDC transition hairline
  const whoCdcLine =
    maxMo > 24 && table.ages[table.ages.length - 1]! > 36
      ? `<line x1="${xOf(24).toFixed(1)}" y1="${pad.t}" x2="${xOf(24).toFixed(1)}" y2="${pad.t + plotH}" stroke="#CBD2D9" stroke-width="1" stroke-dasharray="3 3"/>
         <text x="${(xOf(24) + 4).toFixed(1)}" y="${pad.t + 12}" font-size="9" fill="#5B6675" font-family="var(--font-sans)">24m WHO→CDC</text>`
      : "";

  // Optional Mid-Parental Target Height marker on right axis (label placed on left to avoid latest-point overlap)
  let mphSvg = "";
  if (midParentalCm != null && midParentalCm >= yMin && midParentalCm <= yMax) {
    const my = yOf(midParentalCm);
    const rx = W - pad.r;
    const labelY = Math.max(pad.t + 11, my - 5);
    mphSvg = `<line x1="${pad.l}" y1="${my.toFixed(1)}" x2="${rx}" y2="${my.toFixed(1)}" stroke="#6E4FA2" stroke-width="1.3" stroke-dasharray="4 4" opacity="0.8"/>
      <polygon points="${(rx - 2).toFixed(1)},${my.toFixed(1)} ${(rx - 9).toFixed(1)},${(my - 4).toFixed(1)} ${(rx - 9).toFixed(1)},${(my + 4).toFixed(1)}" fill="#6E4FA2"/>
      <text x="${(pad.l + 6).toFixed(1)}" y="${labelY.toFixed(1)}" text-anchor="start" font-size="9.5" font-weight="700" fill="#6E4FA2" font-family="var(--font-sans)">Mid-parental target ${fmtNum(midParentalCm, 1)} cm</text>`;
  }

  // Optional corrected-age preterm dashed trajectory (for visits < 24 mo when preterm)
  let corrPathSvg = "";
  if (pretermOffsetMo != null && pretermOffsetMo > 0.25) {
    const corrPts = points.filter((p) => p.ageMo <= 24.5 && p.ageMo - pretermOffsetMo >= 0);
    if (corrPts.length >= 2) {
      const cd = corrPts
        .map((p, i) => `${i === 0 ? "M" : "L"}${xOf(p.ageMo - pretermOffsetMo).toFixed(1)},${yOf(p.val).toFixed(1)}`)
        .join(" ");
      corrPathSvg = `<path d="${cd}" fill="none" stroke="#B45309" stroke-width="1.7" stroke-dasharray="4 3" opacity="0.9"/>`;
      for (const p of corrPts) {
        const cx = xOf(p.ageMo - pretermOffsetMo);
        const cy = yOf(p.val);
        corrPathSvg += `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="2.8" fill="#FFFFFF" stroke="#B45309" stroke-width="1.5"><title>${esc(`Corrected age (${fmtAgeMonths(p.ageMo - pretermOffsetMo)}): ${fmtNum(p.val, 1)} ${unit}`)}</title></circle>`;
      }
    }
  }

  // Patient chronological curve & markers
  const patPath = points
    .map((p, i) => `${i === 0 ? "M" : "L"}${xOf(p.ageMo).toFixed(1)},${yOf(p.val).toFixed(1)}`)
    .join(" ");

  let patDots = "";
  for (let i = 0; i < points.length; i++) {
    const p = points[i]!;
    const x = xOf(p.ageMo);
    const y = yOf(p.val);
    const tip = `${p.date} (${fmtAgeMonths(p.ageMo)}): ${fmtNum(p.val, unit === "kg" ? 2 : 1)} ${unit}${p.posture ? ` [${p.posture}]` : ""}`;
    if (p.posture === "recumbent") {
      patDots += `<rect x="${(x - 3.6).toFixed(1)}" y="${(y - 3.6).toFixed(1)}" width="7.2" height="7.2" fill="#094D80" stroke="#FFFFFF" stroke-width="1.2"><title>${esc(tip)}</title></rect>`;
    } else {
      patDots += `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="4" fill="#094D80" stroke="#FFFFFF" stroke-width="1.3"><title>${esc(tip)}</title></circle>`;
    }
  }

  // Latest point direct label
  const lastPt = points[points.length - 1]!;
  const lx = xOf(lastPt.ageMo);
  const ly = yOf(lastPt.val);
  const labelAnchor = lx > W - pad.r - 58 ? "end" : "start";
  const labelDx = labelAnchor === "end" ? -7 : 7;
  const lastLblSvg = `<text x="${(lx + labelDx).toFixed(1)}" y="${(ly - 8).toFixed(1)}" text-anchor="${labelAnchor}" font-size="11" font-weight="800" fill="#094D80" font-family="var(--font-mono)">${fmtNum(lastPt.val, unit === "kg" ? 2 : 1)} ${esc(unit)}</text>`;

  const bandEst = estimateCentileBand(table, lastPt.ageMo, lastPt.val);
  const aria = `${title} (${sexLabel}, WHO/CDC 3rd to 97th percentiles) with ${points.length} measurements from ${fmtAgeMonths(points[0]!.ageMo)} to ${fmtAgeMonths(lastPt.ageMo)}. Latest: ${fmtNum(lastPt.val, unit === "kg" ? 2 : 1)} ${unit}, ${bandEst.label}.`;

  return `<figure class="grw-chart">
<figcaption>
  <strong>${esc(title)} <span class="grw-muted">(${esc(sexLabel)})</span></strong>
  <span class="grw-chip">${esc(bandEst.label)}</span>
</figcaption>
<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(aria)}">
  <defs>
    <clipPath id="${esc(idPrefix)}-clip"><rect x="${pad.l}" y="${pad.t}" width="${plotW}" height="${plotH}"/></clipPath>
  </defs>
  <rect x="0" y="0" width="${W}" height="${H}" fill="#FFFFFF"/>
  ${gridSvg}
  <g clip-path="url(#${esc(idPrefix)}-clip)">
    <path d="${bandPath(sP97, sP3)}" fill="#D6EAF7" opacity="0.38"/>
    <path d="${bandPath(sP85, sP15)}" fill="#D6EAF7" opacity="0.52"/>
    <path d="${polyline(sP97)}" fill="none" stroke="#94A3B8" stroke-width="1.1" stroke-dasharray="3 3"/>
    <path d="${polyline(sP85)}" fill="none" stroke="#64748B" stroke-width="1" stroke-dasharray="2 3"/>
    <path d="${polyline(sP50)}" fill="none" stroke="#0E6FB8" stroke-width="1.6" stroke-dasharray="6 3"/>
    <path d="${polyline(sP15)}" fill="none" stroke="#64748B" stroke-width="1" stroke-dasharray="2 3"/>
    <path d="${polyline(sP3)}" fill="none" stroke="#94A3B8" stroke-width="1.1" stroke-dasharray="3 3"/>
    ${whoCdcLine}
    ${mphSvg}
    ${corrPathSvg}
    <path d="${patPath}" fill="none" stroke="#094D80" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round"/>
    ${patDots}
  </g>
  <line x1="${pad.l}" y1="${pad.t}" x2="${pad.l}" y2="${pad.t + plotH}" stroke="#94A3B8" stroke-width="1.2"/>
  <line x1="${pad.l}" y1="${pad.t + plotH}" x2="${W - pad.r}" y2="${pad.t + plotH}" stroke="#94A3B8" stroke-width="1.2"/>
  <text x="15" y="${(pad.t + plotH / 2).toFixed(1)}" text-anchor="middle" font-size="11" font-weight="600" fill="#4B5563" transform="rotate(-90 15 ${(pad.t + plotH / 2).toFixed(1)})" font-family="var(--font-sans)">${esc(unit)}</text>
  <text x="${(pad.l + plotW / 2).toFixed(1)}" y="${H - 8}" text-anchor="middle" font-size="11" fill="#4B5563" font-family="var(--font-sans)">Age (${useYears ? "years" : "months"})</text>
  ${centileLabelsSvg}
  ${lastLblSvg}
</svg>
</figure>`;
}

/* ---------- Scoped Styles (.grw-*) ---------- */

const STYLE = `<style>
.grw-ident { display: flex; flex-wrap: wrap; gap: var(--space-1) var(--space-4); margin: 0 0 var(--space-2); font-size: var(--fs-sm); color: var(--fg-2); }
.grw-ident strong { color: var(--fg-1); }
.grw-alert { margin: var(--space-3) 0; padding: var(--space-3) var(--space-4); border: 1.5px solid #B47B00; border-left: 6px double #B47B00; border-radius: var(--radius-md); background: #FFFBF0; color: var(--fg-1); font-size: var(--fs-sm); }
.grw-alert strong { color: #6E4900; display: block; margin-bottom: 2px; }
.grw-preterm { margin: var(--space-3) 0; padding: var(--space-3) var(--space-4); border: 1px solid #0E6FB8; border-left: 5px solid #0E6FB8; border-radius: var(--radius-md); background: var(--info-wash); color: var(--fg-1); font-size: var(--fs-sm); }
.grw-preterm strong { color: var(--brand-ink); }
.grw-ctx-strip { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 13rem), 1fr)); gap: var(--space-3); margin: var(--space-3) 0 var(--space-4); }
.grw-ctx-card { padding: var(--space-3) var(--space-4); border: 1px solid var(--border); border-radius: var(--radius-md); background: var(--surface); min-width: 0; overflow-wrap: anywhere; }
.grw-ctx-k { display: block; font-size: var(--fs-xs); font-weight: 700; text-transform: uppercase; letter-spacing: 0.05em; color: var(--fg-3); margin-bottom: 3px; }
.grw-ctx-v { font-size: var(--fs-md); font-weight: 750; color: var(--fg-1); font-variant-numeric: tabular-nums; }
.grw-ctx-d { font-size: var(--fs-xs); color: var(--fg-2); margin-top: 2px; }
.grw-derived { display: inline-flex; align-items: center; padding: 1px 7px; border: 1px dashed var(--border-strong); border-radius: var(--radius-pill); font-size: var(--fs-xs); font-weight: 600; color: var(--fg-2); background: var(--surface); vertical-align: middle; }
.grw-chip { display: inline-flex; align-items: center; padding: 2px 9px; border-radius: var(--radius-pill); font-size: var(--fs-xs); font-weight: 700; background: var(--brand-wash); color: var(--brand-ink); }
.grw-muted { color: var(--fg-3); font-weight: 500; }
.grw-charts { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 28rem), 1fr)); gap: var(--space-4); margin: var(--space-4) 0; }
.grw-chart { margin: 0; padding: var(--space-3) var(--space-4); border: 1px solid var(--border); border-radius: var(--radius-md); background: var(--surface); min-width: 0; }
.grw-chart figcaption { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: baseline; gap: var(--space-2); margin-bottom: var(--space-2); font-size: var(--fs-sm); color: var(--fg-1); }
.grw-chart svg { display: block; width: 100%; height: auto; }
.grw-legend-bar { display: flex; flex-wrap: wrap; gap: var(--space-2) var(--space-4); margin: var(--space-2) 0 var(--space-3); font-size: var(--fs-xs); color: var(--fg-2); align-items: center; }
.grw-lg-item { display: inline-flex; align-items: center; gap: 5px; }
.grw-lg-line { display: inline-block; width: 14px; height: 3px; background: #094D80; border-radius: 2px; }
.grw-lg-corr { display: inline-block; width: 14px; height: 0; border-top: 2px dashed #B45309; }
.grw-lg-band { display: inline-block; width: 14px; height: 10px; background: #D6EAF7; border: 1px dashed #64748B; }
.grw-posture { font-size: 0.72rem; color: var(--fg-3); margin-left: 4px; }
@media (max-width: 36rem) {
  .grw-chart { padding: var(--space-3) var(--space-2); }
}
</style>`;

/* ---------- Main Renderer ---------- */

export const renderGrowthChart: CodecRenderer = (ctx: RenderContext): RenderedView => {
  const m = parseGrowthBundle(ctx.bundle);
  const latestVisit = m.visits[m.visits.length - 1];
  const firstVisit = m.visits[0];
  const isGirls = m.patient.sex === "female";
  const sexLabel = m.patient.sex === "female" ? "Girls" : m.patient.sex === "male" ? "Boys" : "Boys ref.";
  const htTable = isGirls ? HEIGHT_GIRLS : HEIGHT_BOYS;
  const wtTable = isGirls ? WEIGHT_GIRLS : WEIGHT_BOYS;
  const hcTable = isGirls ? HC_GIRLS : HC_BOYS;

  const isPreterm = m.gestationalAgeDays != null && m.gestationalAgeDays < 259; // < 37 weeks
  const pretermOffsetMo = isPreterm && m.gestationalAgeDays != null ? (280 - m.gestationalAgeDays) / 30.4375 : null;

  const title = m.patient.name ? `Pediatric Growth Curve — ${m.patient.name}` : "Pediatric Growth Curve";

  // Latest measurements
  const latestOf = <T,>(fn: (v: GrowthVisit) => T | undefined): { visit: GrowthVisit; val: T } | null => {
    for (let i = m.visits.length - 1; i >= 0; i--) {
      const val = fn(m.visits[i]!);
      if (val !== undefined) return { visit: m.visits[i]!, val };
    }
    return null;
  };
  const latHt = latestOf((v) => v.heightCm);
  const latWt = latestOf((v) => v.weightKg);
  const latBmi = latestOf((v) => v.bmi);
  const latHc = latestOf((v) => v.headCircCm);
  const latBone = latestOf((v) => v.boneAgeMonths);

  const htBand = latHt && latHt.visit.ageMonths != null ? estimateCentileBand(htTable, latHt.visit.ageMonths, latHt.val) : null;
  const wtBand = latWt && latWt.visit.ageMonths != null ? estimateCentileBand(wtTable, latWt.visit.ageMonths, latWt.val) : null;

  // Header tags
  const tags: string[] = [
    `<span class="tag">Pediatric Growth Chart</span>`,
    `<span class="tag">${esc(sexLabel)} · WHO/CDC</span>`,
  ];
  if (isPreterm && m.gestationalAgeDays != null) {
    tags.push(`<span class="tag">Preterm ${esc(fmtGestationalAge(m.gestationalAgeDays))}</span>`);
  }
  if (m.derivedBmiCount > 0) {
    tags.push(`<span class="grw-derived">${m.derivedBmiCount} codec-derived BMI</span>`);
  }

  // Identity strip
  const identParts: string[] = [];
  if (m.patient.name) identParts.push(`<span><strong>Patient:</strong> ${esc(m.patient.name)}</span>`);
  if (m.patient.birthDate) identParts.push(`<span><strong>DOB:</strong> <span class="mono">${esc(m.patient.birthDate)}</span></span>`);
  if (latestVisit?.ageMonths != null) identParts.push(`<span><strong>Latest Age:</strong> ${esc(fmtAgeMonths(latestVisit.ageMonths))}</span>`);
  if (m.patient.sex !== "unknown") identParts.push(`<span><strong>Sex:</strong> ${esc(m.patient.sex)}</span>`);
  if (m.provider.name) identParts.push(`<span><strong>Provider:</strong> ${esc(m.provider.name)}</span>`);
  if (m.provider.clinic) identParts.push(`<span><strong>Clinic:</strong> ${esc(m.provider.clinic)}</span>`);

  const headerHtml = `<header class="top">
<p class="codec-head-tags">${tags.join("")}</p>
<h1 tabindex="-1">${esc(title)}</h1>
<div class="grw-ident">${identParts.join("")}</div>
<p class="meta">${esc(ctx.label)}</p>
</header>`;

  // Preterm & extreme centile callouts
  let calloutsHtml = "";
  if (isPreterm && m.gestationalAgeDays != null) {
    const corrWk = Math.round((280 - m.gestationalAgeDays) / 7);
    calloutsHtml += `<div class="grw-preterm" role="status">
  <strong>Preterm Birth Recorded — ${esc(fmtGestationalAge(m.gestationalAgeDays))}</strong>
  (${corrWk} weeks premature): Corrected age dashed line is plotted through 24 months alongside chronological age.
</div>`;
  }

  const extremeFlags: string[] = [];
  if (htBand?.extreme === "low" && latHt) extremeFlags.push(`Height ${fmtNum(latHt.val, 1)} cm is below estimated 3rd percentile`);
  if (htBand?.extreme === "high" && latHt) extremeFlags.push(`Height ${fmtNum(latHt.val, 1)} cm is above estimated 97th percentile`);
  if (wtBand?.extreme === "low" && latWt) extremeFlags.push(`Weight ${fmtNum(latWt.val, 2)} kg is below estimated 3rd percentile`);
  if (wtBand?.extreme === "high" && latWt) extremeFlags.push(`Weight ${fmtNum(latWt.val, 2)} kg is above estimated 97th percentile`);
  if (extremeFlags.length > 0) {
    calloutsHtml += `<div class="grw-alert" role="alert">
  <strong>⚠ Growth Measurement Outside 3rd–97th Reference Band (Viewer-Estimated)</strong>
  <span>${esc(extremeFlags.join(" · "))}. Evaluate growth velocity, mid-parental target, and bone age.</span>
</div>`;
  }

  // Context strip: Gestational Age, Mid-Parental Height, Bone Age
  const ctxCards: string[] = [];
  if (m.gestationalAgeDays != null) {
    ctxCards.push(`<div class="grw-ctx-card">
      <span class="grw-ctx-k">Gestational Age at Birth</span>
      <div class="grw-ctx-v">${esc(fmtGestationalAge(m.gestationalAgeDays))}</div>
      <div class="grw-ctx-d">${isPreterm ? "Preterm (<37 wk)" : "Term (≥37 wk)"} · LOINC 76516-4</div>
    </div>`);
  }
  if (m.midParentalHeightCm != null) {
    const lo = fmtNum(m.midParentalHeightCm - 8.5, 1);
    const hi = fmtNum(m.midParentalHeightCm + 8.5, 1);
    ctxCards.push(`<div class="grw-ctx-card">
      <span class="grw-ctx-k">Mid-Parental Target Height</span>
      <div class="grw-ctx-v">${fmtNum(m.midParentalHeightCm, 1)} cm</div>
      <div class="grw-ctx-d">Genetic target corridor: ${lo}–${hi} cm (±8.5 cm)</div>
    </div>`);
  }
  if (latBone) {
    const chronMo = latBone.visit.ageMonths;
    const diffMo = chronMo != null ? latBone.val - chronMo : null;
    const diffStr =
      diffMo != null
        ? `${diffMo < 0 ? "Delayed" : "Advanced"} ${Math.abs(diffMo / 12).toFixed(1)} yr vs chronological ${fmtAgeMonths(chronMo!)}`
        : `Recorded ${fmtDate(latBone.visit.date)}`;
    ctxCards.push(`<div class="grw-ctx-card">
      <span class="grw-ctx-k">Radiographic Bone Age</span>
      <div class="grw-ctx-v">${esc(fmtAgeMonths(latBone.val))} <small style="font-size:0.7em;color:var(--fg-2);">(${latBone.val} mo)</small></div>
      <div class="grw-ctx-d">${esc(diffStr)} · LOINC 85151-9</div>
    </div>`);
  }
  const ctxStripHtml = ctxCards.length > 0 ? `<div class="grw-ctx-strip">${ctxCards.join("\n")}</div>` : "";

  // KPI strip
  const kpiHtml = `<div class="kpi-strip" id="summary">
<div class="kpi-tile">
  <span class="k">Latest Height / Length</span>
  <span class="v">${latHt ? `${fmtNum(latHt.val, 1)} cm` : "Not recorded"}</span>
  <span class="d">${htBand ? esc(htBand.label) : latHt?.visit.heightPosture ?? "—"}</span>
</div>
<div class="kpi-tile">
  <span class="k">Latest Weight</span>
  <span class="v">${latWt ? `${fmtNum(latWt.val, 2)} kg` : "Not recorded"}</span>
  <span class="d">${wtBand ? esc(wtBand.label) : "—"}</span>
</div>
${latBmi
    ? `<div class="kpi-tile">
  <span class="k">Latest BMI</span>
  <span class="v">${fmtNum(latBmi.val, 1)} <small style="font-size:0.62em;font-weight:500;">kg/m²</small></span>
  <span class="d">${latBmi.visit.bmiDerived ? `<span class="grw-derived">codec-derived</span>` : "Recorded BMI"}</span>
</div>`
    : latHc
      ? `<div class="kpi-tile">
  <span class="k">Head Circumference</span>
  <span class="v">${fmtNum(latHc.val, 1)} cm</span>
  <span class="d">${latHc.visit.ageMonths != null ? esc(estimateCentileBand(hcTable, latHc.visit.ageMonths, latHc.val).label) : "LOINC 9843-4"}</span>
</div>`
      : ""}
<div class="kpi-tile">
  <span class="k">Well-Child Visits</span>
  <span class="v">${m.visits.length}</span>
  <span class="d">${firstVisit && latestVisit && firstVisit.ageMonths != null && latestVisit.ageMonths != null ? `${esc(fmtAgeMonths(firstVisit.ageMonths))} – ${esc(fmtAgeMonths(latestVisit.ageMonths))}` : "Recorded visits"}</span>
</div>
${ctx.cardBytes != null ? `<div class="kpi-tile"><span class="k">QR card size</span><span class="v">${esc(fmtBytesShort(ctx.cardBytes))}</span><span class="d">${ctx.qrVersion ? `Version ${ctx.qrVersion}-L` : "Compact card"}</span></div>` : ""}
</div>`;

  // Shared X-axis age domain across Height-for-Age and Weight-for-Age charts
  const htPts = m.visits
    .filter((v) => v.ageMonths != null && v.heightCm != null)
    .map((v) => ({ ageMo: v.ageMonths!, val: v.heightCm!, posture: v.heightPosture, date: v.date }));
  const wtPts = m.visits
    .filter((v) => v.ageMonths != null && v.weightKg != null)
    .map((v) => ({ ageMo: v.ageMonths!, val: v.weightKg!, date: v.date }));
  const hcPts = m.visits
    .filter((v) => v.ageMonths != null && v.headCircCm != null && v.ageMonths <= 38)
    .map((v) => ({ ageMo: v.ageMonths!, val: v.headCircCm!, date: v.date }));

  const maxAgeMo = Math.max(
    ...htPts.map((p) => p.ageMo),
    ...wtPts.map((p) => p.ageMo),
    6,
  );
  const axis = chooseAgeMaxMo(maxAgeMo);

  const htSvg = buildGrowthCurveSvg({
    idPrefix: "grw-ht",
    title: axis.maxMo <= 24 ? "Length-for-Age" : "Height / Length-for-Age",
    unit: "cm",
    table: htTable,
    maxMo: axis.maxMo,
    stepMo: axis.stepMo,
    useYears: axis.useYears,
    points: htPts,
    midParentalCm: m.midParentalHeightCm,
    sexLabel,
    pretermOffsetMo,
  });

  const wtSvg = buildGrowthCurveSvg({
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

  const hcAxis = chooseAgeMaxMo(Math.min(36, Math.max(...hcPts.map((p) => p.ageMo), 6)));
  const hcSvg =
    hcPts.length >= 2
      ? buildGrowthCurveSvg({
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
        })
      : "";

  const legendBarHtml =
    htSvg || wtSvg
      ? `<div class="grw-legend-bar">
  <span class="grw-lg-item"><i class="grw-lg-line"></i>Patient chronological (■ recumbent · ● standing)</span>
  ${pretermOffsetMo != null && pretermOffsetMo > 0.25 ? `<span class="grw-lg-item"><i class="grw-lg-corr"></i>Preterm corrected age (&lt;24 mo)</span>` : ""}
  <span class="grw-lg-item"><i class="grw-lg-band"></i>3rd–97th &amp; 15th–85th WHO/CDC bands (viewer-estimated reference)</span>
</div>`
      : "";

  const chartsHtml =
    htSvg || wtSvg || hcSvg
      ? `<section id="grw-curves">
<h2>WHO / CDC Percentile Growth Curves</h2>
${legendBarHtml}
<div class="grw-charts">${htSvg}${wtSvg}${hcSvg}</div>
<p class="note">Reference curves combine WHO Child Growth Standards (0–24 mo) and CDC 2000 reference data (2–18 yr). Displayed percentile bands are viewer-estimated for visual orientation and are non-diagnostic.</p>
</section>`
      : "";

  // Honest codec-derived BMI disclosure
  const derivedNoteHtml =
    m.derivedBmiCount > 0
      ? `<div class="notice"><strong>Derived BMI Disclosure:</strong> ${m.derivedBmiCount} BMI observation${m.derivedBmiCount === 1 ? "" : "s"} carry the <span class="grw-derived">codec-derived</span> provenance tag (<span class="mono">LOINC 39156-5</span>), deterministically computed from recorded height and weight for visits at age ≥ 24 months (linked via <span class="mono">derivedFrom</span>).</div>`
      : "";

  // Well-child visit table (.tablewrap.stacks)
  const hasBmi = m.visits.some((v) => v.bmi != null);
  const hasHc = m.visits.some((v) => v.headCircCm != null);
  const hasBone = m.visits.some((v) => v.boneAgeMonths != null);
  const hasNotes = m.visits.some((v) => v.notes.length > 0);

  const rowsHtml = [...m.visits]
    .reverse()
    .map((v) => {
      const cells: string[] = [];
      cells.push(`<th scope="row" class="mono">${esc(v.date)}${v.ageMonths != null ? `<div class="note">${esc(fmtAgeMonths(v.ageMonths))}</div>` : ""}</th>`);
      cells.push(
        `<td data-label="Height / Length" class="mono">${v.heightCm != null ? `${fmtNum(v.heightCm, 1)} cm${v.heightPosture ? `<span class="grw-posture">(${v.heightPosture === "recumbent" ? "lying" : "standing"})</span>` : ""}` : "—"}</td>`,
      );
      cells.push(`<td data-label="Weight" class="mono">${v.weightKg != null ? `${fmtNum(v.weightKg, 2)} kg` : "—"}</td>`);
      if (hasBmi) {
        cells.push(
          `<td data-label="BMI" class="mono">${v.bmi != null ? `${fmtNum(v.bmi, 1)} kg/m²${v.bmiDerived ? ` <span class="grw-derived">derived</span>` : ""}` : "—"}</td>`,
        );
      }
      if (hasHc) {
        cells.push(`<td data-label="Head Circ." class="mono">${v.headCircCm != null ? `${fmtNum(v.headCircCm, 1)} cm` : "—"}</td>`);
      }
      if (hasBone) {
        cells.push(`<td data-label="Bone Age" class="mono">${v.boneAgeMonths != null ? `${esc(fmtAgeMonths(v.boneAgeMonths))} (${v.boneAgeMonths} mo)` : "—"}</td>`);
      }
      if (hasNotes) {
        cells.push(`<td data-label="Note">${v.notes.length > 0 ? esc(v.notes.join("; ")) : "—"}</td>`);
      }
      return `<tr>${cells.join("")}</tr>`;
    })
    .join("\n");

  const tableHtml = `<section id="grw-visits">
<h2>Well-Child Anthropometric Visits (${m.visits.length})</h2>
${derivedNoteHtml}
<div class="tablewrap stacks"><table>
<thead><tr>
  <th>Date &amp; Age</th>
  <th>Height / Length</th>
  <th>Weight</th>
  ${hasBmi ? "<th>BMI</th>" : ""}
  ${hasHc ? "<th>Head Circ.</th>" : ""}
  ${hasBone ? "<th>Bone Age</th>" : ""}
  ${hasNotes ? "<th>Note</th>" : ""}
</tr></thead>
<tbody>${rowsHtml || `<tr><th scope="row">Not recorded</th><td data-label="Height / Length" colspan="2">No growth visits recorded in Bundle</td></tr>`}</tbody>
</table></div>
</section>`;

  const extraHtml =
    m.extraFindings.length > 0
      ? `<details><summary>Additional recorded observations (${m.extraFindings.length})</summary>
<div class="tablewrap stacks"><table>
<thead><tr><th>Observation</th><th>Value</th><th>Date</th></tr></thead>
<tbody>${m.extraFindings
          .map((f) => `<tr><th scope="row">${esc(f.label)}</th><td data-label="Value" class="mono">${esc(f.value)}</td><td data-label="Date" class="mono">${esc(f.date)}</td></tr>`)
          .join("\n")}</tbody>
</table></div>
</details>`
      : "";

  const facts: string[] = [];
  if (m.provider.name) facts.push(`<div><dt>Pediatrician / Clinician</dt><dd>${esc(m.provider.name)}</dd></div>`);
  if (m.provider.clinic) facts.push(`<div><dt>Clinic</dt><dd>${esc(m.provider.clinic)}</dd></div>`);
  if (m.gestationalAgeDays != null) {
    facts.push(`<div><dt>Gestational Age</dt><dd>${esc(fmtGestationalAge(m.gestationalAgeDays))}</dd></div>`);
  }
  if (m.midParentalHeightCm != null) {
    facts.push(`<div><dt>Mid-Parental Target Height</dt><dd class="mono">${fmtNum(m.midParentalHeightCm, 1)} cm</dd></div>`);
  }
  const factsHtml =
    facts.length > 0
      ? `<section id="grw-provenance"><h2>Pediatric Care Context</h2><dl class="facts">${facts.join("")}</dl></section>`
      : "";

  return {
    html: `${STYLE}\n${headerHtml}\n${calloutsHtml}\n${ctxStripHtml}\n${kpiHtml}\n${chartsHtml}\n${tableHtml}\n${extraHtml}\n${factsHtml}`,
    hasDayPanel: false,
    shareCaption: {
      caption: `${title} (${m.visits.length} visit${m.visits.length === 1 ? "" : "s"})`,
      filename: "growth-chart-qr.png",
    },
    downloadName: "growth-chart.fhir.json",
  };
};

export const growthChartPlugin: ViewerPlugin = {
  id: "growth-chart",
  label: "Pediatric Growth Curve",
  canRender: scoreGrowthChart,
  render: renderGrowthChart,
};
