/**
 * cgm-agp.ts — Ambulatory Glucose Profile (AGP) & CGM Summary visualization plugin.
 *
 * Pure FHIR R4 Bundle consumer for HL7 CGM IG summary Observations and individual
 * LOINC 99504-3 interstitial glucose Observations. Renders ADA/ATTD clinical KPIs,
 * 5-band Time-in-Range bar + targets, a 24-hour modal-day AGP percentile SVG chart
 * (5th/25th/50th/75th/95th), and a responsive daily glucose trace grid.
 */
import { bundleResources, codingsOf, esc, fmtDate, pluginCssFor, profilesOf } from "./shared.ts";
import type { CodecRenderer, RenderContext, RenderedView, ViewerPlugin } from "../renderers.ts";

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

const numFmt = new Intl.NumberFormat("en-US");
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

interface GlucoseReading {
  date: string; // YYYY-MM-DD (local)
  minuteOfDay: number; // 0..1440 (local)
  mgdl: number;
  iso: string;
}

interface TirBands {
  veryLow: number; // <54
  low: number; // 54-69
  target: number; // 70-180
  high: number; // 181-250
  veryHigh: number; // >250
}

interface CgmSummary {
  periodStart?: string;
  periodEnd?: string;
  utcOffset?: string;
  meanMgdl: number | null;
  gmiPct: number | null;
  cvPct: number | null;
  daysOfWear: number | null;
  sensorActivePct: number | null;
  tir: TirBands | null;
}

function fmtShortDate(ymd: string): string {
  if (!/^\d{4}-\d{2}-\d{2}/.test(ymd)) return ymd;
  const m = MONTHS[Number(ymd.slice(5, 7)) - 1] ?? ymd.slice(5, 7);
  return `${m} ${Number(ymd.slice(8, 10))}`;
}

function fmtWeekday(ymd: string): string {
  const t = Date.parse(ymd + "T00:00:00Z");
  if (!Number.isFinite(t)) return "";
  return WEEKDAYS[new Date(t).getUTCDay()] ?? "";
}

function fmtDateRange(start?: string, end?: string): string {
  const s = start?.slice(0, 10);
  const e = end?.slice(0, 10);
  if (!s && !e) return "";
  if (!e || s === e) return fmtDate(s);
  if (s && s.slice(0, 4) === e.slice(0, 4)) return `${fmtShortDate(s)} – ${fmtDate(e)}`;
  return `${fmtDate(s)} – ${fmtDate(e)}`;
}

function computeAge(birthDate?: string, refDate?: string): number | null {
  if (!birthDate || !/^\d{4}-\d{2}-\d{2}/.test(birthDate)) return null;
  const ref = refDate && /^\d{4}-\d{2}-\d{2}/.test(refDate) ? refDate.slice(0, 10) : new Date().toISOString().slice(0, 10);
  const y = Number(ref.slice(0, 4)) - Number(birthDate.slice(0, 4));
  return ref.slice(5, 10) >= birthDate.slice(5, 10) ? y : y - 1;
}

function fmtBytesShort(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)} MB`;
  if (n >= 10_000) return `${(n / 1000).toFixed(1)} KB`;
  return `${numFmt.format(n)} B`;
}

function fmtHoursMin(pct: number): string {
  const totalMin = Math.round((pct / 100) * 1440);
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  if (h === 0) return `${m}m/d`;
  if (m === 0) return `${h}h/d`;
  return `${h}h ${m}m/d`;
}

function hasCode(obs: any, codes: string[]): boolean {
  if (typeof obs?.id === "string" && codes.includes(obs.id)) return true;
  const codings = Array.isArray(obs?.code?.coding) ? obs.code.coding : [];
  return codings.some((c: any) => typeof c?.code === "string" && codes.includes(c.code));
}

function compValue(obs: any, codes: string[]): number | null {
  const comps = Array.isArray(obs?.component) ? obs.component : [];
  for (const comp of comps) {
    const codings = Array.isArray(comp?.code?.coding) ? comp.code.coding : [];
    if (codings.some((c: any) => typeof c?.code === "string" && codes.includes(c.code))) {
      const v = comp?.valueQuantity?.value;
      if (typeof v === "number" && Number.isFinite(v)) return v;
    }
  }
  return null;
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

function percentile(sorted: number[], p: number): number {
  if (!sorted.length) return 0;
  const idx = (sorted.length - 1) * p;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sorted[lo]!;
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (idx - lo);
}

function parseCgmBundle(resources: any[]): {
  patient: { name: string; birthDate?: string } | null;
  device: { name: string; serialNumber?: string } | null;
  summary: CgmSummary;
  readings: GlucoseReading[];
} {
  const patRes = resources.find((r) => r?.resourceType === "Patient");
  const patNameObj = Array.isArray(patRes?.name) ? patRes.name[0] : null;
  const patName = patNameObj
    ? String(patNameObj.text || [...(Array.isArray(patNameObj.given) ? patNameObj.given : []), patNameObj.family].filter(Boolean).join(" "))
    : "";
  const patient = patRes && (patName || patRes.birthDate)
    ? { name: patName, birthDate: typeof patRes.birthDate === "string" ? patRes.birthDate : undefined }
    : null;

  const devRes = resources.find((r) => r?.resourceType === "Device");
  const devName = String(devRes?.deviceName?.[0]?.name ?? devRes?.modelNumber ?? "").trim();
  const device = devRes && (devName || devRes.serialNumber)
    ? { name: devName || "CGM Sensor", serialNumber: typeof devRes.serialNumber === "string" ? devRes.serialNumber : undefined }
    : null;

  const summary: CgmSummary = {
    meanMgdl: null,
    gmiPct: null,
    cvPct: null,
    daysOfWear: null,
    sensorActivePct: null,
    tir: null,
  };
  const readings: GlucoseReading[] = [];

  for (const r of resources) {
    if (r?.resourceType !== "Observation") continue;

    if (hasCode(r, ["107931-8", "cgm-summary"])) {
      if (r.effectivePeriod?.start) summary.periodStart = String(r.effectivePeriod.start);
      if (r.effectivePeriod?.end) summary.periodEnd = String(r.effectivePeriod.end);
      continue;
    }
    if (hasCode(r, ["97507-8", "mean-glucose-mass-per-volume"])) {
      if (typeof r.valueQuantity?.value === "number") summary.meanMgdl = r.valueQuantity.value;
      if (!summary.periodStart && r.effectivePeriod?.start) summary.periodStart = String(r.effectivePeriod.start);
      if (!summary.periodEnd && r.effectivePeriod?.end) summary.periodEnd = String(r.effectivePeriod.end);
      continue;
    }
    if (hasCode(r, ["97506-0", "gmi"])) {
      if (typeof r.valueQuantity?.value === "number") summary.gmiPct = r.valueQuantity.value;
      continue;
    }
    if (hasCode(r, ["104638-2", "cv"])) {
      if (typeof r.valueQuantity?.value === "number") summary.cvPct = r.valueQuantity.value;
      continue;
    }
    if (hasCode(r, ["104636-6", "days-of-wear"])) {
      if (typeof r.valueQuantity?.value === "number") summary.daysOfWear = r.valueQuantity.value;
      continue;
    }
    if (hasCode(r, ["104637-4", "sensor-active-percentage"])) {
      if (typeof r.valueQuantity?.value === "number") summary.sensorActivePct = r.valueQuantity.value;
      continue;
    }
    if (hasCode(r, ["106793-3", "times-in-ranges"])) {
      const vl = compValue(r, ["104642-4", "time-in-very-low"]);
      const l = compValue(r, ["104641-6", "time-in-low"]);
      const t = compValue(r, ["97510-2", "time-in-target"]);
      const h = compValue(r, ["104640-8", "time-in-high"]);
      const vh = compValue(r, ["104639-0", "time-in-very-high"]);
      if (vl != null || l != null || t != null || h != null || vh != null) {
        summary.tir = {
          veryLow: vl ?? 0,
          low: l ?? 0,
          target: t ?? 0,
          high: h ?? 0,
          veryHigh: vh ?? 0,
        };
      }
      continue;
    }

    // Individual glucose reading (LOINC 99504-3)
    if (hasCode(r, ["99504-3"]) && typeof r.effectiveDateTime === "string" && typeof r.valueQuantity?.value === "number") {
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
    if (summary.meanMgdl == null) summary.meanMgdl = Number(mean.toFixed(1));
    if (summary.gmiPct == null) summary.gmiPct = Number((3.31 + 0.02392 * mean).toFixed(1));
    if (summary.cvPct == null && mean > 0) {
      const variance = readings.reduce((acc, r) => acc + (r.mgdl - mean) ** 2, 0) / readings.length;
      summary.cvPct = Number(((Math.sqrt(variance) / mean) * 100).toFixed(1));
    }
    if (summary.daysOfWear == null) {
      summary.daysOfWear = new Set(readings.map((r) => r.date)).size;
    }
    if (!summary.tir) {
      let vl = 0, l = 0, t = 0, h = 0, vh = 0;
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

/**
 * Render authentic 24-hour Ambulatory Glucose Profile (AGP) Modal-Day SVG chart.
 * Buckets readings into 48 half-hour bins (falls back to 24 hourly bins when sparse),
 * computing 5th, 25th, 50th (median), 75th, and 95th percentiles per time-of-day bin.
 */
function renderAgpSvg(readings: GlucoseReading[]): string {
  if (!readings.length) {
    return `<p class="prose">No individual glucose readings available to construct a 24-hour AGP curve.</p>`;
  }

  const numBins = readings.length >= 240 ? 48 : 24;
  const binWidthMin = 1440 / numBins;
  const bins: number[][] = Array.from({ length: numBins }, () => []);
  for (const r of readings) {
    const idx = Math.min(numBins - 1, Math.max(0, Math.floor(r.minuteOfDay / binWidthMin)));
    bins[idx]!.push(r.mgdl);
  }

  interface BinStats {
    minCenter: number;
    p5: number;
    p25: number;
    p50: number;
    p75: number;
    p95: number;
  }

  const points: BinStats[] = [];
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
    return `<p class="prose">Insufficient readings to build modal-day percentiles.</p>`;
  }

  // Wrap midnight boundary cleanly so ribbons extend smoothly from 00:00 to 24:00
  const firstPt = points[0]!;
  const lastPt = points[points.length - 1]!;
  const midWrap = (a: number, b: number) => (a + b) / 2;
  const edge0: BinStats = {
    minCenter: 0,
    p5: midWrap(firstPt.p5, lastPt.p5),
    p25: midWrap(firstPt.p25, lastPt.p25),
    p50: midWrap(firstPt.p50, lastPt.p50),
    p75: midWrap(firstPt.p75, lastPt.p75),
    p95: midWrap(firstPt.p95, lastPt.p95),
  };
  const edge24: BinStats = { ...edge0, minCenter: 1440 };
  const series = points.length >= 12 ? [edge0, ...points, edge24] : points;

  const W = 780;
  const H = 348;
  const padL = 54;
  const padR = 38;
  const padT = 28;
  const padB = 34;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const yMin = minP5 < 38 ? 20 : 40;
  const yMax = Math.max(350, Math.ceil(maxP95 / 50) * 50);

  const xOf = (min: number) => padL + (min / 1440) * plotW;
  const yOf = (mg: number) => {
    const clamped = Math.min(yMax, Math.max(yMin, mg));
    return padT + plotH - ((clamped - yMin) / (yMax - yMin)) * plotH;
  };

  const ribbonPath = (upper: (p: BinStats) => number, lower: (p: BinStats) => number): string => {
    const top = series.map((p, i) => `${i === 0 ? "M" : "L"}${xOf(p.minCenter).toFixed(1)},${yOf(upper(p)).toFixed(1)}`).join(" ");
    const bot = [...series].reverse().map((p) => `L${xOf(p.minCenter).toFixed(1)},${yOf(lower(p)).toFixed(1)}`).join(" ");
    return `${top} ${bot} Z`;
  };
  const linePath = (fn: (p: BinStats) => number): string =>
    series.map((p, i) => `${i === 0 ? "M" : "L"}${xOf(p.minCenter).toFixed(1)},${yOf(fn(p)).toFixed(1)}`).join(" ");

  const svg: string[] = [];
  // Chart background
  svg.push(`<rect x="${padL}" y="${padT}" width="${plotW}" height="${plotH}" fill="#ffffff" stroke="#d5dae0" stroke-width="1"/>`);

  // Subtle hypo zone tint (<70)
  const y70 = yOf(70);
  const y180 = yOf(180);
  const yBottom = padT + plotH;
  svg.push(`<rect x="${padL}" y="${y70.toFixed(1)}" width="${plotW}" height="${(yBottom - y70).toFixed(1)}" fill="rgba(220, 38, 38, 0.055)"/>`);

  // Shaded green target range (70-180 mg/dL)
  svg.push(`<rect x="${padL}" y="${y180.toFixed(1)}" width="${plotW}" height="${(y70 - y180).toFixed(1)}" fill="rgba(22, 163, 74, 0.11)"/>`);

  // Vertical 3-hour gridlines & X-axis labels
  const xTicks: [number, string][] = [
    [0, "12a"], [180, "3a"], [360, "6a"], [540, "9a"],
    [720, "12p"], [900, "3p"], [1080, "6p"], [1260, "9p"], [1440, "12a"],
  ];
  for (const [m, lbl] of xTicks) {
    const x = xOf(m);
    svg.push(`<line x1="${x.toFixed(1)}" y1="${padT}" x2="${x.toFixed(1)}" y2="${yBottom}" stroke="#e5e7eb" stroke-width="1"/>`);
    svg.push(`<text x="${x.toFixed(1)}" y="${yBottom + 18}" text-anchor="middle" font-family="var(--font-mono), monospace" font-size="11" fill="#4b5563">${lbl}</text>`);
  }

  // Horizontal clinical reference lines & Y-axis labels
  const yGuides: { val: number; color: string; dash: string; weight: number; bold?: boolean }[] = [
    { val: yMin, color: "#cbd5e1", dash: "", weight: 1 },
    { val: 54, color: "#dc2626", dash: "4 3", weight: 1.1 },
    { val: 70, color: "#15803d", dash: "5 3", weight: 1.4, bold: true },
    { val: 180, color: "#15803d", dash: "5 3", weight: 1.4, bold: true },
    { val: 250, color: "#d97706", dash: "4 3", weight: 1.2 },
    { val: yMax, color: "#cbd5e1", dash: "", weight: 1 },
  ];
  for (const g of yGuides) {
    if (g.val < yMin || g.val > yMax) continue;
    const y = yOf(g.val);
    if (g.val !== yMin && g.val !== yMax) {
      svg.push(`<line x1="${padL}" y1="${y.toFixed(1)}" x2="${padL + plotW}" y2="${y.toFixed(1)}" stroke="${g.color}" stroke-width="${g.weight}"${g.dash ? ` stroke-dasharray="${g.dash}"` : ""}/>`);
    }
    const dy = g.val === yMin ? 5.5 : g.val === 54 ? 3 : 4;
    svg.push(`<text x="${padL - 8}" y="${(y + dy).toFixed(1)}" text-anchor="end" font-family="var(--font-mono), monospace" font-size="10.5" font-weight="${g.bold ? "700" : "500"}" fill="${g.bold ? "#166534" : "#4b5563"}">${g.val}</text>`);
  }
  // Y-axis unit label (positioned cleanly above top tick with zero overlap)
  svg.push(`<text x="${padL - 8}" y="12" text-anchor="end" font-family="var(--font-sans), sans-serif" font-size="10" font-weight="600" fill="#5b6675">mg/dL</text>`);

  // Target zone right-side callout label
  svg.push(`<text x="${padL + plotW - 6}" y="${(y180 + 13).toFixed(1)}" text-anchor="end" font-family="var(--font-sans), sans-serif" font-size="10" font-weight="600" fill="#15803d">Target 70–180</text>`);

  // 5th-95th outer percentile ribbon
  svg.push(`<path d="${ribbonPath((p) => p.p95, (p) => p.p5)}" fill="#bae6fd" fill-opacity="0.62"/>`);
  svg.push(`<path d="${linePath((p) => p.p95)}" fill="none" stroke="#38bdf8" stroke-width="1.1" stroke-dasharray="3 2"/>`);
  svg.push(`<path d="${linePath((p) => p.p5)}" fill="none" stroke="#38bdf8" stroke-width="1.1" stroke-dasharray="3 2"/>`);

  // 25th-75th IQR inner ribbon
  svg.push(`<path d="${ribbonPath((p) => p.p75, (p) => p.p25)}" fill="#3b82f6" fill-opacity="0.32"/>`);
  svg.push(`<path d="${linePath((p) => p.p75)}" fill="none" stroke="#2563eb" stroke-width="1" stroke-opacity="0.7"/>`);
  svg.push(`<path d="${linePath((p) => p.p25)}" fill="none" stroke="#2563eb" stroke-width="1" stroke-opacity="0.7"/>`);

  // 50th percentile median curve
  svg.push(`<path d="${linePath((p) => p.p50)}" fill="none" stroke="#1e3a8a" stroke-width="2.6" stroke-linejoin="round" stroke-linecap="round"/>`);

  // Right-edge direct percentile callouts on the 24:00 boundary
  const last = series[series.length - 1]!;
  svg.push(`<circle cx="${xOf(last.minCenter).toFixed(1)}" cy="${yOf(last.p50).toFixed(1)}" r="3" fill="#1e3a8a"/>`);
  svg.push(`<text x="${padL + plotW + 4}" y="${(yOf(last.p50) + 3.5).toFixed(1)}" font-family="var(--font-mono), monospace" font-size="9.5" font-weight="700" fill="#1e3a8a">50%</text>`);

  const aria = `24-hour Ambulatory Glucose Profile modal-day chart across ${numFmt.format(readings.length)} readings showing 5th to 95th percentile band, 25th to 75th interquartile band, and 50th percentile median curve against the 70 to 180 mg/dL target zone.`;
  return `<svg class="cgm-agp-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(aria)}">${svg.join("")}</svg>`;
}

/**
 * Render responsive grid of compact daily SVG sparklines — one per calendar day.
 */
function renderDailyGrid(readings: GlucoseReading[]): string {
  if (!readings.length) return "";
  const byDay = new Map<string, GlucoseReading[]>();
  for (const r of readings) {
    (byDay.get(r.date) ?? byDay.set(r.date, []).get(r.date)!).push(r);
  }
  const days = [...byDay.entries()].sort((a, b) => a[0].localeCompare(b[0]));

  // Shared vertical ceiling across daily sparklines so days are visually comparable
  const globalMax = Math.max(280, Math.min(400, Math.ceil(Math.max(...readings.map((r) => r.mgdl)) / 50) * 50));
  const yMin = 40;
  const yMax = globalMax;

  const cards = days.map(([date, list]) => {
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

    const W = 240;
    const H = 82;
    const padL = 4;
    const padR = 4;
    const padT = 6;
    const padB = 14;
    const pW = W - padL - padR;
    const pH = H - padT - padB;
    const xOf = (m: number) => padL + (m / 1440) * pW;
    const yOf = (v: number) => {
      const c = Math.min(yMax, Math.max(yMin, v));
      return padT + pH - ((c - yMin) / (yMax - yMin)) * pH;
    };

    const y70 = yOf(70);
    const y180 = yOf(180);
    const y250 = yOf(250);
    const yBot = padT + pH;

    // Split trace segments across gaps > 45 minutes so missing sensor windows stay visibly blank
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

    const paths: string[] = [];
    // Target zone band
    paths.push(`<rect x="${padL}" y="${padT}" width="${pW}" height="${pH}" fill="#ffffff" stroke="#e5e7eb" stroke-width="0.8"/>`);
    paths.push(`<rect x="${padL}" y="${y180.toFixed(1)}" width="${pW}" height="${(y70 - y180).toFixed(1)}" fill="rgba(22, 163, 74, 0.13)"/>`);
    paths.push(`<line x1="${padL}" y1="${y70.toFixed(1)}" x2="${padL + pW}" y2="${y70.toFixed(1)}" stroke="#16a34a" stroke-width="0.7" stroke-dasharray="2 2"/>`);
    paths.push(`<line x1="${padL}" y1="${y180.toFixed(1)}" x2="${padL + pW}" y2="${y180.toFixed(1)}" stroke="#16a34a" stroke-width="0.7" stroke-dasharray="2 2"/>`);
    if (yMax >= 250) {
      paths.push(`<line x1="${padL}" y1="${y250.toFixed(1)}" x2="${padL + pW}" y2="${y250.toFixed(1)}" stroke="#f59e0b" stroke-width="0.6" stroke-dasharray="2 2" stroke-opacity="0.7"/>`);
    }
    // Noon marker
    const xNoon = xOf(720);
    paths.push(`<line x1="${xNoon.toFixed(1)}" y1="${padT}" x2="${xNoon.toFixed(1)}" y2="${yBot}" stroke="#e5e7eb" stroke-width="0.7"/>`);

    // Highlight hypo (<70) and hyper (>180) excursions with subtle vertical shading strips under/over threshold
    for (const seg of segments) {
      if (seg.length === 1) {
        const pt = seg[0]!;
        const col = pt.mgdl < 70 ? "#dc2626" : pt.mgdl > 250 ? "#b45309" : pt.mgdl > 180 ? "#d97706" : "#1e3a8a";
        paths.push(`<circle cx="${xOf(pt.minuteOfDay).toFixed(1)}" cy="${yOf(pt.mgdl).toFixed(1)}" r="1.8" fill="${col}"/>`);
        continue;
      }
      const d = seg.map((r, idx) => `${idx === 0 ? "M" : "L"}${xOf(r.minuteOfDay).toFixed(1)},${yOf(r.mgdl).toFixed(1)}`).join(" ");
      paths.push(`<path d="${d}" fill="none" stroke="#1e3a8a" stroke-width="1.45" stroke-linejoin="round" stroke-linecap="round"/>`);

      // Draw crisp excursion overlays grouped into contiguous runs for hypo (<70) and hyper (>180)
      const zoneColor = (a: GlucoseReading, b: GlucoseReading): string | null => {
        if (a.mgdl < 54 || b.mgdl < 54) return "#7f1d1d";
        if (a.mgdl < 70 || b.mgdl < 70) return "#dc2626";
        if (a.mgdl > 250 || b.mgdl > 250) return "#b45309";
        if (a.mgdl > 180 || b.mgdl > 180) return "#d97706";
        return null;
      };
      let runColor: string | null = null;
      let runCmds: string[] = [];
      const flushRun = () => {
        if (runColor && runCmds.length) {
          paths.push(`<path d="${runCmds.join(" ")}" fill="none" stroke="${runColor}" stroke-width="${runColor === "#dc2626" || runColor === "#7f1d1d" ? "2" : "1.8"}" stroke-linejoin="round" stroke-linecap="round"/>`);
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

    // Mini axis labels
    paths.push(`<text x="${padL + 1}" y="${H - 2}" font-family="var(--font-mono), monospace" font-size="8" fill="#6b7280">12a</text>`);
    paths.push(`<text x="${xNoon.toFixed(1)}" y="${H - 2}" text-anchor="middle" font-family="var(--font-mono), monospace" font-size="8" fill="#6b7280">12p</text>`);
    paths.push(`<text x="${padL + pW - 1}" y="${H - 2}" text-anchor="end" font-family="var(--font-mono), monospace" font-size="8" fill="#6b7280">12a</text>`);

    const badgeClass = tirPct >= 70 ? "cgm-pill-ok" : tirPct >= 50 ? "cgm-pill-warn" : "cgm-pill-alert";
    const flags: string[] = [];
    if (hypoCount > 0) flags.push(`<span class="cgm-flag-low">Low &lt;70</span>`);
    if (hyperCount > 0) flags.push(`<span class="cgm-flag-high">High &gt;180</span>`);

    return `<article class="cgm-day-card">
  <div class="cgm-day-head">
    <strong>${esc(fmtWeekday(date))}, ${esc(fmtShortDate(date))}</strong>
    <span class="cgm-pill ${badgeClass}">TIR ${tirPct}%</span>
  </div>
  <svg class="cgm-day-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(`${fmtDate(date)}: mean ${mean} mg/dL, ${tirPct}% time in target, range ${minV} to ${maxV} mg/dL`)}">${paths.join("")}</svg>
  <div class="cgm-day-foot">
    <span class="mono">Mean <b>${mean}</b> · ${minV}–${maxV}</span>
    <span class="cgm-day-flags">${flags.join(" ")}</span>
  </div>
</article>`;
  });

  return `<section id="daily">
<h2>Daily glucose traces (${days.length} ${days.length === 1 ? "day" : "days"})</h2>
<p class="note">Each panel spans midnight to midnight (local sensor time) on a shared ${yMin}–${yMax} mg/dL scale. Shaded green = 70–180 mg/dL target; red segments highlight readings &lt;70 mg/dL; amber highlights &gt;180 mg/dL.</p>
<div class="cgm-day-grid">${cards.join("\n")}</div>
</section>`;
}

const CSS = `
.cgm-who { margin: 0 0 var(--space-2); font-size: var(--fs-md); color: var(--fg-1); }
.cgm-who span { color: var(--fg-2); font-size: var(--fs-sm); }
.cgm-tag-ok { background: #ecfdf5; border-color: #86efac; color: #166534; }
.cgm-tag-warn { background: #fffbeb; border-color: #fcd34d; color: #92400e; }
.cgm-kpi-accent { border-top: 3px solid var(--brand); }
.cgm-tir-card {
  margin: var(--space-3) 0 var(--space-4); padding: var(--space-4);
  border: 1px solid var(--border); border-radius: var(--radius-md); background: var(--surface);
}
.cgm-tir-bar {
  display: flex; width: 100%; height: 30px; border-radius: 6px; overflow: hidden;
  background: var(--border-subtle); gap: 1.5px; margin-bottom: var(--space-3);
}
.cgm-tir-seg {
  display: flex; align-items: center; justify-content: center; min-width: 2px;
  font-family: var(--font-mono); font-size: var(--fs-xs); font-weight: 700; color: #ffffff;
  overflow: hidden; white-space: nowrap;
}
.cgm-tir-seg.cgm-dark-text { color: #1f2933; }
.cgm-tir-grid {
  display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 9.5rem), 1fr));
  gap: var(--space-2);
}
.cgm-tir-item {
  display: flex; flex-direction: column; gap: 2px;
  padding: var(--space-2) var(--space-3); border: 1px solid var(--border-subtle);
  border-radius: var(--radius-sm); background: var(--bg-alt);
}
.cgm-tir-top { display: flex; align-items: center; gap: 6px; font-size: var(--fs-xs); font-weight: 600; color: var(--fg-1); }
.cgm-swatch { display: inline-block; width: 10px; height: 10px; border-radius: 2px; flex: none; }
.cgm-tir-val { font-family: var(--font-mono); font-size: var(--fs-md); font-weight: 700; color: var(--fg-1); }
.cgm-tir-meta { font-size: var(--fs-xs); color: var(--fg-2); }
.cgm-agp-card {
  margin: var(--space-3) 0 var(--space-4); padding: var(--space-3);
  border: 1px solid var(--border); border-radius: var(--radius-md); background: var(--surface);
}
.cgm-agp-svg { display: block; width: 100%; height: auto; }
.cgm-agp-legend {
  display: flex; flex-wrap: wrap; gap: var(--space-2) var(--space-4);
  margin: var(--space-2) 0 0; padding-top: var(--space-2); border-top: 1px solid var(--border-subtle);
  font-size: var(--fs-xs); color: var(--fg-2);
}
.cgm-agp-lg { display: inline-flex; align-items: center; gap: 6px; }
.cgm-lg-line { display: inline-block; width: 16px; height: 3px; background: #1e3a8a; border-radius: 2px; }
.cgm-lg-iqr { display: inline-block; width: 14px; height: 10px; background: rgba(59, 130, 246, 0.35); border: 1px solid #2563eb; border-radius: 2px; }
.cgm-lg-outer { display: inline-block; width: 14px; height: 10px; background: rgba(186, 230, 253, 0.75); border: 1px dashed #38bdf8; border-radius: 2px; }
.cgm-lg-target { display: inline-block; width: 14px; height: 10px; background: rgba(22, 163, 74, 0.16); border: 1px dashed #15803d; border-radius: 2px; }
.cgm-day-grid {
  display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 14rem), 1fr));
  gap: var(--space-3); margin: var(--space-3) 0;
}
.cgm-day-card {
  border: 1px solid var(--border); border-radius: var(--radius-md); background: var(--surface);
  padding: var(--space-2) var(--space-3); display: flex; flex-direction: column; gap: var(--space-1);
}
.cgm-day-head { display: flex; justify-content: space-between; align-items: center; gap: var(--space-2); font-size: var(--fs-xs); color: var(--fg-1); }
.cgm-day-svg { display: block; width: 100%; height: auto; }
.cgm-day-foot {
  display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 4px;
  font-size: 0.72rem; color: var(--fg-2);
}
.cgm-day-flags { display: inline-flex; gap: 4px; }
.cgm-flag-low { color: #991b1b; font-weight: 600; }
.cgm-flag-high { color: #92400e; font-weight: 600; }
.cgm-pill {
  display: inline-block; padding: 1px 6px; border-radius: var(--radius-pill);
  font-family: var(--font-mono); font-size: 0.7rem; font-weight: 700; white-space: nowrap;
}
.cgm-pill-ok { background: #dcfce7; color: #166534; }
.cgm-pill-warn { background: #fef3c7; color: #92400e; }
.cgm-pill-alert { background: #fee2e2; color: #991b1b; }
.cgm-fidelity {
  margin: var(--space-4) 0; padding: var(--space-3) var(--space-4);
  border: 1px solid var(--border); border-left: 3px solid var(--brand);
  border-radius: 0 var(--radius-md) var(--radius-md) 0; background: var(--info-wash);
  font-size: var(--fs-sm); color: var(--fg-1);
}
.cgm-fidelity p { margin: 0; }
`;

export const renderCgmAgp: CodecRenderer = (ctx: RenderContext): RenderedView => {
  const entries: any[] = Array.isArray(ctx.bundle?.entry) ? ctx.bundle.entry : [];
  const resources = entries.map((e) => e?.resource).filter(Boolean);
  const { patient, device, summary, readings } = parseCgmBundle(resources);

  const rangeText = fmtDateRange(summary.periodStart, summary.periodEnd);
  const age = patient?.birthDate ? computeAge(patient.birthDate, summary.periodEnd) : null;
  const ratio = ctx.cardBytes && ctx.cardBytes > 0 ? Math.round(ctx.bundleBytes / ctx.cardBytes) : null;

  const tirTarget = summary.tir?.target ?? null;
  const tirTagClass = tirTarget != null && tirTarget >= 70 ? "cgm-tag-ok" : "cgm-tag-warn";
  const tirTagText = tirTarget != null ? `TIR ${tirTarget.toFixed(1)}%` : "AGP Report";

  const heading = patient?.name ? `Ambulatory Glucose Profile — ${patient.name}` : "Ambulatory Glucose Profile (CGM)";
  const whoBits: string[] = [];
  if (patient?.name) whoBits.push(`<b>${esc(patient.name)}</b>`);
  if (patient?.birthDate) whoBits.push(`<span>DOB ${esc(fmtDate(patient.birthDate))}${age != null ? ` (age ${age})` : ""}</span>`);
  if (rangeText) whoBits.push(`<span>${esc(rangeText)}</span>`);
  const whoHtml = whoBits.length ? `<p class="cgm-who">${whoBits.join(" · ")}</p>` : "";

  const codecTag = ctx.codecName ? `Codec · ${ctx.codecName}` : "Codec · cgm-agp";
  const headerHtml = `<header class="top">
<p class="codec-head-tags"><span class="tag">${esc(codecTag)}</span><span class="tag ${tirTagClass}">${esc(tirTagText)}</span>${summary.daysOfWear != null ? `<span class="tag">${summary.daysOfWear}-day CGM</span>` : ""}</p>
<h1 tabindex="-1">${esc(heading)}</h1>
${whoHtml}
<p class="meta">${esc(ctx.label)}</p>
</header>`;

  // Clinical KPI strip
  const minMgdl = readings.length ? Math.min(...readings.map((r) => r.mgdl)) : null;
  const maxMgdl = readings.length ? Math.max(...readings.map((r) => r.mgdl)) : null;
  const gmiCue = summary.gmiPct != null ? (summary.gmiPct < 7.0 ? "ADA target <7.0% · Met" : "ADA target <7.0% · Above") : "Estimated A1C equiv.";
  const cvCue = summary.cvPct != null ? (summary.cvPct <= 36.0 ? "Target ≤36% · Stable" : "Target ≤36% · Elevated variability") : "Glucose variability";
  const wearVal = summary.sensorActivePct != null
    ? `${summary.sensorActivePct.toFixed(1)}%`
    : summary.daysOfWear != null
      ? `${summary.daysOfWear} d`
      : "—";
  const wearSub = [
    summary.daysOfWear != null ? `${summary.daysOfWear} wear ${summary.daysOfWear === 1 ? "day" : "days"}` : "",
    summary.sensorActivePct != null ? (summary.sensorActivePct >= 70 ? "Target ≥70% · Sufficient" : "Target ≥70% · Partial") : "",
  ].filter(Boolean).join(" · ") || "Sensor wear";

  const kpiHtml = `<div class="kpi-strip" id="summary">
<div class="kpi-tile">
  <span class="k">Mean glucose</span>
  <span class="v">${summary.meanMgdl != null ? `${summary.meanMgdl.toFixed(1)} mg/dL` : "—"}</span>
  <span class="d">${readings.length ? `${numFmt.format(readings.length)} readings${minMgdl != null && maxMgdl != null ? ` · ${minMgdl}–${maxMgdl}` : ""}` : "LOINC 97507-8"}</span>
</div>
<div class="kpi-tile">
  <span class="k">GMI</span>
  <span class="v">${summary.gmiPct != null ? `${summary.gmiPct.toFixed(1)}%` : "—"}</span>
  <span class="d">${esc(gmiCue)}</span>
</div>
<div class="kpi-tile">
  <span class="k">Variability (CV)</span>
  <span class="v">${summary.cvPct != null ? `${summary.cvPct.toFixed(1)}%` : "—"}</span>
  <span class="d">${esc(cvCue)}</span>
</div>
<div class="kpi-tile">
  <span class="k">Sensor active</span>
  <span class="v">${esc(wearVal)}</span>
  <span class="d">${esc(wearSub)}</span>
</div>
${ctx.cardBytes != null
  ? `<div class="kpi-tile cgm-kpi-accent">
  <span class="k">QR card size</span>
  <span class="v">${numFmt.format(ctx.cardBytes)} B</span>
  <span class="d">${ctx.qrVersion ? `V${ctx.qrVersion}-L · ` : ""}${ratio ? `${numFmt.format(ratio)}× smaller than ${fmtBytesShort(ctx.bundleBytes)} FHIR` : fmtBytesShort(ctx.bundleBytes)}</span>
</div>`
  : ""}
</div>`;

  // 5-Band Time-in-Range section (ADA/ATTD clinical standards)
  let tirHtml = "";
  if (summary.tir) {
    const t = summary.tir;
    const combinedHigh = t.high + t.veryHigh;
    const combinedLow = t.low + t.veryLow;
    const bands = [
      {
        label: "Very High",
        range: ">250 mg/dL",
        pct: t.veryHigh,
        color: "#b45309",
        darkText: false,
        target: "Target <5%",
        status: t.veryHigh < 5 ? "Met" : "Above target",
      },
      {
        label: "High",
        range: "181–250 mg/dL",
        pct: t.high,
        color: "#f59e0b",
        darkText: true,
        target: "Combined >180 <25%",
        status: combinedHigh < 25 ? "Met" : `>180 is ${combinedHigh.toFixed(1)}%`,
      },
      {
        label: "Target Range",
        range: "70–180 mg/dL",
        pct: t.target,
        color: "#16a34a",
        darkText: false,
        target: "Target ≥70%",
        status: t.target >= 70 ? "Met" : "Below target",
      },
      {
        label: "Low",
        range: "54–69 mg/dL",
        pct: t.low,
        color: "#dc2626",
        darkText: false,
        target: "Combined <70 <4%",
        status: combinedLow < 4 ? "Met" : `<70 is ${combinedLow.toFixed(1)}%`,
      },
      {
        label: "Very Low",
        range: "<54 mg/dL",
        pct: t.veryLow,
        color: "#7f1d1d",
        darkText: false,
        target: "Target <1%",
        status: t.veryLow < 1 ? "Met" : "Above target",
      },
    ];

    const segs = bands
      .filter((b) => b.pct > 0)
      .map((b) => `<span class="cgm-tir-seg${b.darkText ? " cgm-dark-text" : ""}" style="width:${b.pct.toFixed(2)}%;background:${b.color}" title="${esc(`${b.label} (${b.range}): ${b.pct.toFixed(1)}%`)}">${b.pct >= 7.5 ? `${b.pct.toFixed(1)}%` : ""}</span>`)
      .join("");

    const legendItems = bands
      .map((b) => `<div class="cgm-tir-item">
  <span class="cgm-tir-top"><i class="cgm-swatch" style="background:${b.color}"></i>${esc(b.label)}</span>
  <span class="cgm-tir-val">${b.pct.toFixed(1)}%</span>
  <span class="cgm-tir-meta">${esc(b.range)} · ${esc(fmtHoursMin(b.pct))}</span>
  <span class="cgm-tir-meta">${esc(b.target)} (${esc(b.status)})</span>
</div>`)
      .join("");

    const barAria = bands.map((b) => `${b.label} ${b.range}: ${b.pct.toFixed(1)}%`).join("; ");
    tirHtml = `<section id="tir">
<h2>Time in Ranges (ADA / ATTD)</h2>
<div class="cgm-tir-card">
  <div class="cgm-tir-bar" role="img" aria-label="${esc(barAria)}">${segs}</div>
  <div class="cgm-tir-grid">${legendItems}</div>
</div>
</section>`;
  }

  // 24-Hour AGP Modal-Day Chart
  const agpHtml = `<section id="agp">
<h2>24-Hour Ambulatory Glucose Profile (AGP)</h2>
<div class="cgm-agp-card">
  ${renderAgpSvg(readings)}
  <div class="cgm-agp-legend">
    <span class="cgm-agp-lg"><i class="cgm-lg-line"></i>50th percentile (median)</span>
    <span class="cgm-agp-lg"><i class="cgm-lg-iqr"></i>25th–75th percentile (IQR)</span>
    <span class="cgm-agp-lg"><i class="cgm-lg-outer"></i>5th–95th percentile</span>
    <span class="cgm-agp-lg"><i class="cgm-lg-target"></i>Target range (70–180 mg/dL)</span>
  </div>
</div>
</section>`;

  // Daily Glucose Trace Grid
  const dailyHtml = renderDailyGrid(readings);

  // Device & Provenance
  const factRows: [string, string][] = [];
  if (rangeText) factRows.push(["Reporting period", `${rangeText}${summary.utcOffset ? ` (UTC${summary.utcOffset})` : ""}`]);
  if (device) factRows.push(["CGM sensor", `${device.name}${device.serialNumber ? ` · S/N ${device.serialNumber}` : ""}`]);
  if (readings.length) factRows.push(["Individual readings", `${numFmt.format(readings.length)} Observations (LOINC 99504-3, interstitial glucose in mg/dL)`]);
  factRows.push(["FHIR profile", "HL7 FHIR R4 CGM Implementation Guide (deterministic summary + lossless time series)"]);

  const footerHtml = `<section id="details">
<h2>Sensor &amp; fidelity details</h2>
<div class="cgm-fidelity"><p><b>100% lossless CGM history:</b> all ${numFmt.format(readings.length)} individual glucose readings are preserved verbatim in FHIR <code>Observation</code> resources alongside deterministically computed HL7 CGM IG summary observations.</p></div>
<dl class="facts">${factRows.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join("")}</dl>
</section>`;

  const html = `${pluginCssFor({ id: "cgm-agp", css: CSS })}${headerHtml}\n${kpiHtml}\n${tirHtml}\n${agpHtml}\n${dailyHtml}\n${footerHtml}`;
  const slug = summary.periodStart ? summary.periodStart.slice(0, 10) : "report";

  return {
    html,
    hasDayPanel: false,
    shareCaption: {
      caption: `CGM Ambulatory Glucose Profile${rangeText ? ` (${rangeText})` : ""}`,
      filename: `cgm-agp-${slug}-qr.png`,
    },
    downloadName: `cgm-agp-${slug}.fhir.json`,
  };
};

export const cgmAgpPlugin: ViewerPlugin = {
  id: "cgm-agp",
  label: "CGM / AGP",
  canRender: scoreCgmAgp,
  render: renderCgmAgp,
  css: CSS,
};
