/**
 * ecg-strip.ts — Clinical ECG Rhythm Strip visualization plugin.
 *
 * Pure FHIR R4 Bundle consumer for `Observation.valueSampledData` waveforms
 * (100% lossless integer ADC samples). Renders authentic 25 mm/s × 10 mm/mV
 * ECG graph paper SVG strips with a 1 mV × 0.2 s calibration pulse, adaptive
 * R-peak heart-rate estimation, clinical interpretation callout, and provenance.
 */
import { bundleResources, esc, fmtDate, pluginCssFor, profilesOf } from "./shared.ts";
import type { CodecRenderer, RenderContext, RenderedView, ViewerPlugin } from "../renderers.ts";

const SHC2_ECG_BUNDLE_PROFILE = "https://lab.smarthealth.cards/StructureDefinition/shc2-ecg-strip-bundle";
const SHC2_ECG_LEAD_PROFILE = "https://lab.smarthealth.cards/StructureDefinition/shc2-ecg-strip-lead-observation";
const SHC2_ECG_DERIVED_LEAD_PROFILE = "https://lab.smarthealth.cards/StructureDefinition/shc2-ecg-strip-derived-lead-observation";

export function scoreEcgStrip(bundle: any): number {
  const bProfs = profilesOf(bundle);
  if (bProfs.includes(SHC2_ECG_BUNDLE_PROFILE)) return 100;
  const resources = bundleResources(bundle);
  if (
    resources.some((r) => {
      if (r.resourceType !== "Observation") return false;
      const p = profilesOf(r);
      return p.includes(SHC2_ECG_LEAD_PROFILE) || p.includes(SHC2_ECG_DERIVED_LEAD_PROFILE);
    })
  ) {
    return 100;
  }
  return resources.some((r) => r.resourceType === "Observation" && r.valueSampledData != null) ? 85 : 0;
}

const numFmt = new Intl.NumberFormat("en-US");
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

interface PatientInfo {
  name: string;
  birthDate?: string;
}

interface DeviceInfo {
  name: string;
  version?: string;
}

const CODEC_PROVENANCE_SYSTEM = "https://lab.smarthealth.cards/CodeSystem/codec-provenance";
const CLINICAL_LEAD_ORDER: readonly string[] = [
  "I", "II", "III", "aVR", "aVL", "aVF",
  "V1", "V2", "V3", "V4", "V5", "V6",
];
const SIX_LIMB_LEADS: readonly string[] = ["I", "II", "III", "aVR", "aVL", "aVF"];

interface LeadStrip {
  id: string;
  leadName: string;
  mdcCode?: string;
  mdcDisplay?: string;
  derived: boolean;
  recordedAt?: string;
  periodMs: number;
  sampleRateHz: number;
  factorMv: number;
  originMv: number;
  samples: number[];
  mv: number[];
  durationSec: number;
  minMv: number;
  maxMv: number;
  medianMv: number;
  interpretationText?: string;
  interpretationCode?: string;
  interpretationSystem?: string;
  interpretationDisplay?: string;
  notes: string[];
}

interface HrEstimate {
  bpm: number | null;
  rrMinMs: number | null;
  rrMaxMs: number | null;
  rrMedianMs: number | null;
  beats: number;
  irregular: boolean;
}

function fmtDateTime(iso?: string): string {
  if (!iso) return "";
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?(.*)$/.exec(iso);
  if (!m) return fmtDate(iso);
  const mon = MONTHS[Number(m[2]) - 1] ?? m[2];
  const tz = m[7] === "Z" ? " UTC" : m[7] ? ` ${m[7]}` : "";
  const sec = m[6] && m[6] !== "00" ? `:${m[6]}` : "";
  return `${mon} ${Number(m[3])}, ${m[1]} · ${m[4]}:${m[5]}${sec}${tz}`;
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

function parsePatient(resources: any[]): PatientInfo | null {
  const p = resources.find((r) => r?.resourceType === "Patient");
  if (!p) return null;
  const n = Array.isArray(p.name) ? p.name[0] : null;
  const name = n
    ? String(n.text || [...(Array.isArray(n.given) ? n.given : []), n.family].filter(Boolean).join(" "))
    : "";
  const birthDate = typeof p.birthDate === "string" ? p.birthDate : undefined;
  if (!name && !birthDate) return null;
  return { name, birthDate };
}

function parseDevice(resources: any[]): DeviceInfo | null {
  const d = resources.find((r) => r?.resourceType === "Device");
  if (!d) return null;
  const name = String(d.deviceName?.[0]?.name ?? d.modelNumber ?? d.manufacturer ?? "").trim();
  const version = typeof d.version?.[0]?.value === "string" ? d.version[0].value : undefined;
  if (!name && !version) return null;
  return { name: name || "Recording device", version };
}

function percentile(sorted: number[], p: number): number {
  if (!sorted.length) return 0;
  const idx = (sorted.length - 1) * p;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sorted[lo]!;
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (idx - lo);
}

function parseLeads(resources: any[]): LeadStrip[] {
  const out: LeadStrip[] = [];
  for (const r of resources) {
    if (r?.resourceType !== "Observation" || !r.valueSampledData?.data) continue;
    const sd = r.valueSampledData;
    const rawTokens = String(sd.data).trim().split(/\s+/);
    const samples: number[] = [];
    for (const tok of rawTokens) {
      if (!tok) continue;
      const v = Number(tok);
      if (Number.isFinite(v)) samples.push(v);
    }
    if (!samples.length) continue;

    const periodMs = typeof sd.period === "number" && sd.period > 0 ? sd.period : 4;
    const rawFs = 1000 / periodMs;
    const sampleRateHz = Math.abs(rawFs - Math.round(rawFs)) < 0.15 ? Math.round(rawFs) : Number(rawFs.toFixed(1));
    const factorMv = typeof sd.factor === "number" && Number.isFinite(sd.factor) ? sd.factor : 1;
    const originMv = typeof sd.origin?.value === "number" && Number.isFinite(sd.origin.value) ? sd.origin.value : 0;

    const mv = new Array<number>(samples.length);
    let minMv = Infinity;
    let maxMv = -Infinity;
    for (let i = 0; i < samples.length; i++) {
      const val = originMv + samples[i]! * factorMv;
      mv[i] = val;
      if (val < minMv) minMv = val;
      if (val > maxMv) maxMv = val;
    }
    const sorted = [...mv].sort((a, b) => a - b);
    const medianMv = percentile(sorted, 0.5);

    const codeText = typeof r.code?.text === "string" ? r.code.text.trim() : "";
    const coding0 = Array.isArray(r.code?.coding) ? r.code.coding[0] : null;
    const leadName = codeText
      ? codeText.replace(/^ECG\s+Lead\s+/i, "").trim() || codeText
      : String(coding0?.display ?? coding0?.code ?? `Lead ${out.length + 1}`);

    const interp0 = Array.isArray(r.interpretation) ? r.interpretation[0] : null;
    const interpCoding = Array.isArray(interp0?.coding) ? interp0.coding[0] : null;
    const notes = Array.isArray(r.note)
      ? r.note.map((n: any) => (typeof n?.text === "string" ? n.text.trim() : "")).filter(Boolean)
      : [];
    const tags: any[] = Array.isArray(r.meta?.tag) ? r.meta.tag : [];
    const derived =
      profilesOf(r).includes(SHC2_ECG_DERIVED_LEAD_PROFILE) ||
      tags.some(
        (t) =>
          t?.code === "codec-derived" &&
          (!t?.system || t.system === CODEC_PROVENANCE_SYSTEM),
      );

    out.push({
      id: String(r.id ?? out.length),
      leadName,
      mdcCode: typeof coding0?.code === "string" ? coding0.code : undefined,
      mdcDisplay: typeof coding0?.display === "string" ? coding0.display : undefined,
      derived,
      recordedAt: typeof r.effectiveDateTime === "string" ? r.effectiveDateTime : undefined,
      periodMs,
      sampleRateHz,
      factorMv,
      originMv,
      samples,
      mv,
      durationSec: samples.length / sampleRateHz,
      minMv,
      maxMv,
      medianMv,
      interpretationText: typeof interp0?.text === "string" ? interp0.text.trim() : undefined,
      interpretationCode: typeof interpCoding?.code === "string" ? interpCoding.code : undefined,
      interpretationSystem: typeof interpCoding?.system === "string" ? interpCoding.system : undefined,
      interpretationDisplay: typeof interpCoding?.display === "string" ? interpCoding.display : undefined,
      notes,
    });
  }
  return out;
}

function orderLeadsClinically(leads: LeadStrip[]): LeadStrip[] {
  if (leads.length <= 1) return leads;
  const rank = (name: string): number => {
    const idx = CLINICAL_LEAD_ORDER.indexOf(name);
    return idx >= 0 ? idx : 100;
  };
  return leads
    .map((lead, idx) => ({ lead, idx, r: rank(lead.leadName) }))
    .sort((a, b) => (a.r !== b.r ? a.r - b.r : a.idx - b.idx))
    .map((x) => x.lead);
}

function isSixLeadLimbSet(leads: LeadStrip[]): boolean {
  if (leads.length !== SIX_LIMB_LEADS.length) return false;
  return SIX_LIMB_LEADS.every((name, idx) => leads[idx]?.leadName === name);
}

/**
 * Simple Pan-Tompkins-inspired adaptive R-peak detector on a single ECG lead.
 * Handles DC offsets, baseline wander, inverted QRS complexes, and narrow pacemaker spikes.
 */
function estimateHeartRate(mv: number[], fs: number): HrEstimate {
  const n = mv.length;
  if (n < Math.max(20, fs * 1.2) || fs <= 0) {
    return { bpm: null, rrMinMs: null, rrMaxMs: null, rrMedianMs: null, beats: 0, irregular: false };
  }

  // 1. Moving average helper using prefix sums (O(n))
  const movingAvg = (arr: number[], win: number): number[] => {
    const w = Math.max(1, Math.round(win));
    const half = Math.floor(w / 2);
    const pref = new Float64Array(arr.length + 1);
    for (let i = 0; i < arr.length; i++) pref[i + 1] = pref[i]! + arr[i]!;
    const out = new Array<number>(arr.length);
    for (let i = 0; i < arr.length; i++) {
      const lo = Math.max(0, i - half);
      const hi = Math.min(arr.length, i - half + w);
      out[i] = (pref[hi]! - pref[lo]!) / (hi - lo);
    }
    return out;
  };

  // Suppress 1-2 sample ultra-narrow pacemaker spikes while keeping QRS morphology (~22 ms)
  const smooth = movingAvg(mv, Math.max(3, Math.round(fs * 0.022)));
  // Baseline wander removal (~220 ms moving average)
  const base = movingAvg(smooth, Math.max(15, Math.round(fs * 0.22)));
  const bp = new Array<number>(n);
  for (let i = 0; i < n; i++) bp[i] = smooth[i]! - base[i]!;

  // 2. Central derivative squared (emphasizes steep QRS slopes)
  const sq = new Array<number>(n);
  sq[0] = 0;
  sq[n - 1] = 0;
  for (let i = 1; i < n - 1; i++) {
    const d = (bp[i + 1]! - bp[i - 1]!) * 0.5;
    sq[i] = d * d;
  }

  // 3. Moving-window integration (~130 ms captures wide QRS / LBBB / PVC / VTach)
  const mwi = movingAvg(sq, Math.max(5, Math.round(fs * 0.13)));

  // 4. Adaptive threshold from robust signal quantiles
  const sortedMwi = [...mwi].sort((a, b) => a - b);
  const p50 = percentile(sortedMwi, 0.5);
  const p97 = percentile(sortedMwi, 0.97);
  const thresh = p50 + Math.max((p97 - p50) * 0.28, 1e-7);

  // 5. Peak picking with 230 ms physiological refractory period (~260 bpm ceiling)
  const refractory = Math.max(5, Math.round(fs * 0.23));
  const rawPeaks: number[] = [];
  let i = 1;
  while (i < n - 1) {
    if (mwi[i]! > thresh && mwi[i]! >= mwi[i - 1]! && mwi[i]! >= mwi[i + 1]!) {
      // Find the local maximum within the refractory window
      let bestIdx = i;
      let bestVal = mwi[i]!;
      const endWin = Math.min(n - 1, i + refractory);
      for (let j = i + 1; j < endWin; j++) {
        if (mwi[j]! > bestVal) {
          bestVal = mwi[j]!;
          bestIdx = j;
        }
      }
      if (!rawPeaks.length || bestIdx - rawPeaks[rawPeaks.length - 1]! >= refractory) {
        rawPeaks.push(bestIdx);
      } else if (bestVal > mwi[rawPeaks[rawPeaks.length - 1]!]!) {
        rawPeaks[rawPeaks.length - 1] = bestIdx;
      }
      i = bestIdx + refractory;
    } else {
      i++;
    }
  }

  // Refine each peak to the largest |bp| deflection within ±70 ms
  const refineRad = Math.max(3, Math.round(fs * 0.07));
  const peaks: number[] = [];
  for (const p of rawPeaks) {
    let best = p;
    let bestAmp = Math.abs(bp[p]!);
    const lo = Math.max(0, p - refineRad);
    const hi = Math.min(n - 1, p + refineRad);
    for (let j = lo; j <= hi; j++) {
      const amp = Math.abs(bp[j]!);
      if (amp > bestAmp) {
        bestAmp = amp;
        best = j;
      }
    }
    if (!peaks.length || best - peaks[peaks.length - 1]! >= Math.round(fs * 0.2)) {
      peaks.push(best);
    }
  }

  if (peaks.length < 2) {
    return { bpm: null, rrMinMs: null, rrMaxMs: null, rrMedianMs: null, beats: peaks.length, irregular: false };
  }

  const rrs: number[] = [];
  for (let k = 1; k < peaks.length; k++) {
    const dtMs = ((peaks[k]! - peaks[k - 1]!) / fs) * 1000;
    if (dtMs >= 200 && dtMs <= 3000) rrs.push(dtMs);
  }
  if (!rrs.length) {
    return { bpm: null, rrMinMs: null, rrMaxMs: null, rrMedianMs: null, beats: peaks.length, irregular: false };
  }

  const sortedRr = [...rrs].sort((a, b) => a - b);
  const rrMedianMs = percentile(sortedRr, 0.5);
  const rrMinMs = sortedRr[0]!;
  const rrMaxMs = sortedRr[sortedRr.length - 1]!;
  const bpm = Math.round(60000 / rrMedianMs);
  const irregular = rrs.length >= 3 && (rrMaxMs - rrMinMs) / rrMedianMs > 0.22;

  return {
    bpm,
    rrMinMs: Math.round(rrMinMs),
    rrMaxMs: Math.round(rrMaxMs),
    rrMedianMs: Math.round(rrMedianMs),
    beats: peaks.length,
    irregular,
  };
}

/**
 * Render authentic clinical ECG graph paper SVG for one lead.
 * Standard calibration: 25 mm/s horizontal, 10 mm/mV vertical.
 * Splits into 5-second rows (125 mm trace + 10 mm left margin/calibration pulse = 135 mm width).
 */
function renderLeadSvg(lead: LeadStrip, leadIdx: number): string {
  const rowSec = 5;
  const marginLeftMm = 10; // 2 large boxes: holds 1 mV x 0.2 s calibration pulse on row 0
  const traceWidthMm = rowSec * 25; // 125 mm = exact 5.0 s at 25 mm/s
  const totalWidthMm = marginLeftMm + traceWidthMm; // 135 mm (27 large 5 mm boxes)
  const numRows = Math.max(1, Math.ceil(lead.durationSec / rowSec));

  // Baseline-centered at exact 10 mm/mV so DC offsets (e.g. +3.7 mV) remain centered on paper.
  // Keep at least 20 mm above baseline so the 10 mm calibration pulse sits cleanly below the lead/time labels.
  const aboveMv = Math.max(0, lead.maxMv - lead.medianMv);
  const belowMv = Math.max(0, lead.medianMv - lead.minMv);
  const topMm = Math.max(20, Math.ceil((aboveMv * 10 + 6) / 5) * 5);
  const botMm = Math.max(15, Math.ceil((belowMv * 10 + 4) / 5) * 5);
  const rowHeightMm = topMm + botMm; // exact multiple of 5 mm
  const rowGapMm = 5; // 1 large box separator between rows
  const footerMm = 6;
  const totalHeightMm = numRows * rowHeightMm + (numRows - 1) * rowGapMm + footerMm;

  const p1Id = `ecg-g1-${leadIdx}`;
  const p5Id = `ecg-g5-${leadIdx}`;

  const parts: string[] = [];
  parts.push(`<defs>`);
  parts.push(`<pattern id="${p1Id}" width="1" height="1" patternUnits="userSpaceOnUse"><path d="M 1 0 L 0 0 0 1" fill="none" stroke="#f7c8c8" stroke-width="0.14"/></pattern>`);
  parts.push(`<pattern id="${p5Id}" width="5" height="5" patternUnits="userSpaceOnUse"><rect width="5" height="5" fill="url(#${p1Id})"/><path d="M 5 0 L 0 0 0 5" fill="none" stroke="#e58a8a" stroke-width="0.28"/></pattern>`);
  parts.push(`</defs>`);

  // Paper background & 1 mm / 5 mm grid
  parts.push(`<rect x="0" y="0" width="${totalWidthMm}" height="${totalHeightMm}" fill="#fff5f5"/>`);
  parts.push(`<rect x="0" y="0" width="${totalWidthMm}" height="${totalHeightMm - footerMm}" fill="url(#${p5Id})"/>`);

  for (let r = 0; r < numRows; r++) {
    const rowTop = r * (rowHeightMm + rowGapMm);
    const baselineY = rowTop + topMm;
    const tStart = r * rowSec;
    const tEnd = Math.min(lead.durationSec, (r + 1) * rowSec);

    // Subtle divider bar between stacked 5-second rows
    if (r > 0) {
      parts.push(`<rect x="0" y="${rowTop - rowGapMm}" width="${totalWidthMm}" height="${rowGapMm}" fill="#fde8e8"/>`);
      parts.push(`<line x1="0" y1="${rowTop - rowGapMm}" x2="${totalWidthMm}" y2="${rowTop - rowGapMm}" stroke="#d97777" stroke-width="0.32"/>`);
      parts.push(`<line x1="0" y1="${rowTop}" x2="${totalWidthMm}" y2="${rowTop}" stroke="#d97777" stroke-width="0.32"/>`);
    }

    // Subtle baseline tick on left edge
    parts.push(`<line x1="0" y1="${baselineY}" x2="1.2" y2="${baselineY}" stroke="#b91c1c" stroke-width="0.35"/>`);

    // Lead label in upper-left box
    parts.push(`<text x="1.5" y="${rowTop + 3.8}" font-family="var(--font-mono), monospace" font-size="2.7" font-weight="700" fill="#7f1d1d">${esc(lead.leadName)}</text>`);
    if (numRows > 1) {
      parts.push(`<text x="1.5" y="${rowTop + 6.9}" font-family="var(--font-mono), monospace" font-size="2.0" fill="#991b1b">${tStart}–${Math.ceil(tEnd)}s</text>`);
    }

    // Classic 1 mV (10 mm) x 0.2 s (5 mm) square calibration pulse at start of row 0
    if (r === 0) {
      const calPath = `M 1.5 ${baselineY} L 3.0 ${baselineY} L 3.0 ${baselineY - 10} L 8.0 ${baselineY - 10} L 8.0 ${baselineY} L 9.5 ${baselineY}`;
      parts.push(`<path d="${calPath}" fill="none" stroke="#111827" stroke-width="0.48" stroke-linejoin="miter" stroke-linecap="square"/>`);
      parts.push(`<text x="5.5" y="${baselineY + 2.8}" text-anchor="middle" font-family="var(--font-mono), monospace" font-size="1.8" fill="#7f1d1d">1 mV</text>`);
    } else {
      // Continuation indicator
      parts.push(`<path d="M 3.0 ${baselineY} L 9.0 ${baselineY}" fill="none" stroke="#991b1b" stroke-width="0.28" stroke-dasharray="1.0 0.8"/>`);
    }

    // Vertical 1-second markers (every 25 mm = 5 large boxes) and time labels
    const secCount = Math.ceil(tEnd - tStart);
    for (let s = 0; s <= secCount; s++) {
      const x = marginLeftMm + s * 25;
      if (x > totalWidthMm + 0.01) break;
      const tickTop = rowTop + rowHeightMm - 1.8;
      parts.push(`<line x1="${x}" y1="${tickTop}" x2="${x}" y2="${rowTop + rowHeightMm}" stroke="#991b1b" stroke-width="0.32"/>`);
      const anchor = s === secCount && x >= totalWidthMm - 1 ? "end" : "start";
      const tx = anchor === "end" ? x - 0.8 : x + 0.8;
      parts.push(`<text x="${tx}" y="${rowTop + rowHeightMm - 0.9}" text-anchor="${anchor}" font-family="var(--font-mono), monospace" font-size="2.1" fill="#991b1b">${tStart + s}s</text>`);
    }

    // Waveform polyline at exact 25 mm/s and 10 mm/mV
    const i0 = Math.floor(tStart * lead.sampleRateHz);
    const i1 = Math.min(lead.mv.length, Math.ceil((r + 1) * rowSec * lead.sampleRateHz) + 1);
    const pts: string[] = [];
    for (let i = i0; i < i1; i++) {
      const tRel = i / lead.sampleRateHz - tStart;
      if (tRel < -0.001 || tRel > rowSec + 0.001) continue;
      const x = marginLeftMm + Math.min(rowSec, Math.max(0, tRel)) * 25;
      const y = baselineY - (lead.mv[i]! - lead.medianMv) * 10;
      pts.push(`${x.toFixed(2)},${y.toFixed(2)}`);
    }
    if (pts.length > 1) {
      parts.push(`<polyline points="${pts.join(" ")}" fill="none" stroke="#111827" stroke-width="0.45" stroke-linejoin="round" stroke-linecap="round"/>`);
    }
  }

  // Outer border & calibration footer strip inside paper
  const gridBottom = totalHeightMm - footerMm;
  parts.push(`<rect x="0.18" y="0.18" width="${totalWidthMm - 0.36}" height="${gridBottom - 0.36}" fill="none" stroke="#d46a6a" stroke-width="0.36"/>`);
  parts.push(`<rect x="0" y="${gridBottom}" width="${totalWidthMm}" height="${footerMm}" fill="#fff1f2"/>`);
  parts.push(`<line x1="0" y1="${gridBottom}" x2="${totalWidthMm}" y2="${gridBottom}" stroke="#d46a6a" stroke-width="0.32"/>`);
  parts.push(`<text x="2.0" y="${gridBottom + 4.1}" font-family="var(--font-mono), monospace" font-size="2.3" font-weight="600" fill="#7f1d1d">25 mm/s · 10 mm/mV · Lead ${esc(lead.leadName)}${lead.derived ? " (codec-derived)" : ""}</text>`);
  const rightFooter = `${lead.sampleRateHz} Hz · ${numFmt.format(lead.samples.length)} samples · baseline ${lead.medianMv >= 0 ? "+" : ""}${lead.medianMv.toFixed(2)} mV`;
  parts.push(`<text x="${totalWidthMm - 2.0}" y="${gridBottom + 4.1}" text-anchor="end" font-family="var(--font-mono), monospace" font-size="2.1" fill="#991b1b">${esc(rightFooter)}</text>`);

  const aria = `Clinical ECG rhythm strip for Lead ${lead.leadName}${lead.derived ? " (codec-derived)" : ""}, ${lead.durationSec.toFixed(1)} seconds at ${lead.sampleRateHz} Hz, calibrated at 25 mm/s and 10 mm/mV`;
  return `<svg class="ecg-svg" viewBox="0 0 ${totalWidthMm} ${totalHeightMm}" role="img" aria-label="${esc(aria)}">${parts.join("")}</svg>`;
}

const CSS = `
.ecg-who { margin: 0 0 var(--space-2); font-size: var(--fs-md); color: var(--fg-1); }
.ecg-who span { color: var(--fg-2); font-size: var(--fs-sm); }
.ecg-tag-rhythm { background: #fef2f2; border-color: #fca5a5; color: #991b1b; }
.ecg-tag-derived { background: #eff6ff; border-color: #93c5fd; color: #1e40af; }
.ecg-callout {
  margin: var(--space-4) 0; padding: var(--space-3) var(--space-4);
  border: 1px solid var(--border); border-left: 4px solid #b91c1c;
  border-radius: 0 var(--radius-md) var(--radius-md) 0; background: #fff8f8;
}
.ecg-callout-h { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2); margin-bottom: var(--space-1); }
.ecg-callout-label { font-size: var(--fs-xs); font-weight: 700; text-transform: uppercase; letter-spacing: 0.05em; color: #991b1b; }
.ecg-callout-text { margin: 0; font-size: var(--fs-md); font-weight: 600; color: var(--fg-1); }
.ecg-multi-grid {
  display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--space-3); margin: var(--space-3) 0;
}
@media (min-width: 56rem) {
  .ecg-multi-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .ecg-limb-grid { grid-template-rows: repeat(3, auto); grid-auto-flow: column; }
}
.ecg-strip-card {
  min-width: 0; margin: var(--space-4) 0; border: 1px solid #e5b4b4; border-radius: var(--radius-md);
  background: #fff5f5; overflow: hidden;
}
.ecg-multi-grid .ecg-strip-card { margin: 0; }
.ecg-strip-card.ecg-derived-card { border-color: #bfd6f6; }
.ecg-strip-head {
  display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: var(--space-1) var(--space-2);
  padding: var(--space-2) var(--space-3); background: #fee2e2; border-bottom: 1px solid #f5b8b8;
  font-size: var(--fs-sm); color: #7f1d1d;
}
.ecg-strip-card.ecg-derived-card .ecg-strip-head { background: #fdf2f2; border-bottom-color: #ecc8c8; }
.ecg-strip-head-l { display: inline-flex; flex-wrap: wrap; align-items: center; gap: 0.35rem; min-width: 0; }
.ecg-strip-head b { font-family: var(--font-mono); font-size: var(--fs-base); }
.ecg-pill-derived {
  display: inline-block; padding: 0.08rem 0.45rem; border: 1px solid #93c5fd; border-radius: 999px;
  background: #eff6ff; color: #1e40af; font-family: var(--font-mono); font-size: 0.7rem; font-weight: 600;
  line-height: 1.3; white-space: nowrap;
}
.ecg-scroll {
  overflow-x: auto; -webkit-overflow-scrolling: touch; width: 100%; max-width: 100%;
  background: #fff5f5; padding: var(--space-2); box-sizing: border-box;
}
.ecg-paper { min-width: 640px; width: 100%; }
.ecg-multi-grid .ecg-paper { min-width: 440px; }
.ecg-svg { display: block; width: 100%; height: auto; }
.ecg-scroll-hint {
  display: none; margin: 0; padding: var(--space-1) var(--space-3) var(--space-2);
  font-size: var(--fs-xs); color: #991b1b; background: #fff5f5;
}
@media (max-width: 44rem) {
  .ecg-scroll-hint { display: block; }
}
.ecg-derived-note {
  margin: 0 0 var(--space-2); font-size: var(--fs-sm); color: var(--fg-2);
}
.ecg-fidelity {
  margin: var(--space-4) 0; padding: var(--space-3) var(--space-4);
  border: 1px solid var(--border); border-left: 3px solid var(--brand);
  border-radius: 0 var(--radius-md) var(--radius-md) 0; background: var(--info-wash);
  font-size: var(--fs-sm); color: var(--fg-1);
}
.ecg-fidelity p { margin: 0; }
.ecg-kpi-accent { border-top: 3px solid var(--brand); }
`;

export const renderEcgStrip: CodecRenderer = (ctx: RenderContext): RenderedView => {
  const entries: any[] = Array.isArray(ctx.bundle?.entry) ? ctx.bundle.entry : [];
  const resources = entries.map((e) => e?.resource).filter(Boolean);
  const patient = parsePatient(resources);
  const device = parseDevice(resources);
  const leads = orderLeadsClinically(parseLeads(resources));

  const isSixLeadLimb = isSixLeadLimbSet(leads);
  const wiredLeads = leads.filter((l) => !l.derived);
  const derivedLeads = leads.filter((l) => l.derived);
  const derivedCount = derivedLeads.length;
  // Prefer Lead II for R-peak heart-rate estimation on multi-lead strips (standard rhythm lead)
  const primary = leads.find((l) => l.leadName === "II") ?? leads[0] ?? null;
  const hr = primary ? estimateHeartRate(primary.mv, primary.sampleRateHz) : null;
  const totalSamples = leads.reduce((sum, l) => sum + l.samples.length, 0);
  const wiredSamples = wiredLeads.reduce((sum, l) => sum + l.samples.length, 0);
  const ratio = ctx.cardBytes && ctx.cardBytes > 0 ? (ctx.bundleBytes / ctx.cardBytes) : null;

  const rhythmShort = primary?.interpretationDisplay || primary?.interpretationText || "ECG Rhythm Strip";
  const pillLabel = rhythmShort.length > 42 ? rhythmShort.slice(0, 40).trimEnd() + "…" : rhythmShort;

  // Header & patient line
  const age = patient?.birthDate ? computeAge(patient.birthDate, primary?.recordedAt) : null;
  const titlePrefix = isSixLeadLimb ? "6-Lead Limb ECG" : leads.length > 1 ? `${leads.length}-Lead ECG` : "ECG Rhythm Strip";
  const patientTitle = patient?.name ? `${titlePrefix} — ${patient.name}` : `Clinical ${titlePrefix}`;
  const whoBits: string[] = [];
  if (patient?.name) whoBits.push(`<b>${esc(patient.name)}</b>`);
  if (patient?.birthDate) {
    whoBits.push(`<span>DOB ${esc(fmtDate(patient.birthDate))}${age != null ? ` (age ${age})` : ""}</span>`);
  }
  if (primary?.recordedAt) {
    whoBits.push(`<span>Recorded ${esc(fmtDateTime(primary.recordedAt))}</span>`);
  }
  const whoHtml = whoBits.length ? `<p class="ecg-who">${whoBits.join(" · ")}</p>` : "";

  const codecTag = ctx.codecName ? `Codec · ${ctx.codecName}` : "Codec · ecg-strip";
  const leadSummaryTag = !primary
    ? ""
    : isSixLeadLimb
      ? `<span class="tag">6-lead limb</span>`
      : leads.length > 1
        ? `<span class="tag">${leads.length}-lead ECG</span>`
        : `<span class="tag">${esc(`Lead ${primary.leadName}`)}</span>`;
  const derivedTag = derivedCount > 0
    ? `<span class="tag ecg-tag-derived">${derivedCount} codec-derived</span>`
    : "";
  const headerHtml = `<header class="top">
<p class="codec-head-tags"><span class="tag">${esc(codecTag)}</span><span class="tag ecg-tag-rhythm">${esc(pillLabel)}</span>${leadSummaryTag}${derivedTag}</p>
<h1 tabindex="-1">${esc(patientTitle)}</h1>
${whoHtml}
<p class="meta">${esc(ctx.label)}</p>
</header>`;

  // KPI strip
  const swingMv = primary ? primary.maxMv - primary.minMv : 0;
  const hrVal = hr?.bpm != null ? `${hr.bpm} bpm` : "—";
  const hrLeadNote = leads.length > 1 && primary ? ` (Lead ${primary.leadName})` : "";
  const hrSub = hr?.rrMinMs != null && hr.rrMaxMs != null
    ? `Est. from strip${hrLeadNote} · ${hr.beats} beats · R-R ${hr.rrMinMs}–${hr.rrMaxMs} ms${hr.irregular ? " (irregular)" : ""}`
    : "Est. from strip · insufficient beats";
  const rateSub = primary
    ? derivedCount > 0
      ? `${primary.sampleRateHz} Hz · ${wiredLeads.length} wired + ${derivedCount} derived leads (${numFmt.format(wiredSamples)} lossless samples)`
      : leads.length > 1
        ? `${primary.sampleRateHz} Hz · ${leads.length} leads (${numFmt.format(totalSamples)} lossless samples)`
        : `${primary.sampleRateHz} Hz · ${numFmt.format(totalSamples)} lossless samples`
    : "";
  const swingSub = primary
    ? `${leads.length > 1 ? `Lead ${primary.leadName}: ` : ""}${primary.minMv.toFixed(2)} to ${primary.maxMv >= 0 ? "+" : ""}${primary.maxMv.toFixed(2)} mV (${Math.round(primary.factorMv * 1000)} µV/LSB)`
    : "";

  const kpiHtml = primary
    ? `<div class="kpi-strip" id="summary">
<div class="kpi-tile">
  <span class="k">Est. HR (from strip)</span>
  <span class="v">${esc(hrVal)}</span>
  <span class="d">${esc(hrSub)}</span>
</div>
<div class="kpi-tile">
  <span class="k">Duration &amp; rate</span>
  <span class="v">${primary.durationSec.toFixed(1)} s</span>
  <span class="d">${esc(rateSub)}</span>
</div>
<div class="kpi-tile">
  <span class="k">Amplitude swing</span>
  <span class="v">${swingMv.toFixed(2)} mV</span>
  <span class="d">${esc(swingSub)}</span>
</div>
${ctx.cardBytes != null
  ? `<div class="kpi-tile ecg-kpi-accent">
  <span class="k">QR card size</span>
  <span class="v">${numFmt.format(ctx.cardBytes)} B</span>
  <span class="d">${ctx.qrVersion ? `V${ctx.qrVersion}-L · ` : ""}${ratio ? `${ratio.toFixed(1)}× smaller than ${fmtBytesShort(ctx.bundleBytes)} FHIR` : fmtBytesShort(ctx.bundleBytes)}</span>
</div>`
  : `<div class="kpi-tile">
  <span class="k">FHIR Bundle</span>
  <span class="v">${fmtBytesShort(ctx.bundleBytes)}</span>
  <span class="d">${leads.length} ${leads.length === 1 ? "lead" : "leads"} · Observation.valueSampledData</span>
</div>`}
</div>`
    : "";

  // Clinical interpretation callout
  const interpLead = leads.find((l) => l.interpretationText || l.interpretationDisplay);
  const codeBadge = interpLead?.interpretationCode
    ? `<span class="tag">${esc(interpLead.interpretationSystem?.includes("snomed") ? "SNOMED CT" : interpLead.interpretationSystem?.includes("loinc") ? "LOINC" : "Code")} ${esc(interpLead.interpretationCode)}</span>`
    : "";
  const interpHtml = interpLead
    ? `<div class="ecg-callout" role="region" aria-label="Recorded clinical interpretation">
<div class="ecg-callout-h"><span class="ecg-callout-label">Recorded interpretation</span>${codeBadge}</div>
<p class="ecg-callout-text">${esc(interpLead.interpretationText || interpLead.interpretationDisplay || "")}</p>
${interpLead.interpretationText && interpLead.interpretationDisplay && interpLead.interpretationDisplay.toLowerCase() !== interpLead.interpretationText.toLowerCase()
  ? `<p class="note" style="margin:4px 0 0">Coded concept: ${esc(interpLead.interpretationDisplay)}</p>`
  : ""}
</div>`
    : "";

  // ECG paper strips
  const renderCard = (lead: LeadStrip, idx: number): string => {
    const mdcLabel = lead.mdcCode
      ? leads.length > 1
        ? ` <span class="mono">(MDC ${esc(lead.mdcCode)})</span>`
        : ` <span class="mono">(IEEE 11073 MDC ${esc(lead.mdcCode)})</span>`
      : "";
    const derivedBadge = lead.derived ? `<span class="ecg-pill-derived">codec-derived</span>` : "";
    return `<div class="ecg-strip-card${lead.derived ? " ecg-derived-card" : ""}">
  <div class="ecg-strip-head">
    <span class="ecg-strip-head-l"><b>Lead ${esc(lead.leadName)}</b>${mdcLabel}${derivedBadge}</span>
    <span class="mono">25 mm/s · 10 mm/mV · ${lead.durationSec.toFixed(1)} s</span>
  </div>
  <div class="ecg-scroll" tabindex="0" aria-label="Scrollable ECG paper for Lead ${esc(lead.leadName)}">
    <div class="ecg-paper">${renderLeadSvg(lead, idx)}</div>
  </div>
  <p class="ecg-scroll-hint">Swipe horizontally to inspect the full 25 mm/s calibrated trace.</p>
</div>`;
  };

  const sectionHeading = isSixLeadLimb
    ? "6-Lead Limb ECG Paper (I, II, III · aVR, aVL, aVF)"
    : leads.length > 1
      ? `ECG Rhythm Strips (${leads.length} leads)`
      : "ECG Rhythm Strip";
  const derivedIntro = derivedCount > 0
    ? `<p class="ecg-derived-note">Simultaneous limb acquisition: Leads <b>${esc(wiredLeads.map((l) => l.leadName).join(" & "))}</b> are stored losslessly on the wire; Leads <b>${esc(derivedLeads.map((l) => l.leadName).join(", "))}</b> are deterministically reconstructed via Einthoven/Goldberger integer equations and tagged <code>codec-derived</code>.</p>`
    : "";
  const cardsMarkup = leads.length > 1
    ? `<div class="ecg-multi-grid${isSixLeadLimb ? " ecg-limb-grid" : ""}">\n${leads.map(renderCard).join("\n")}\n</div>`
    : leads.map(renderCard).join("\n");

  const stripsHtml = leads.length
    ? `<section id="waveform">
<h2>${esc(sectionHeading)}</h2>
${derivedIntro}
${cardsMarkup}
<p class="note">Standard clinical scale: 1 small box = 1 mm (0.04 s × 0.1 mV); 1 large box = 5 mm (0.20 s × 0.5 mV). The square pulse on the left marks 1.0 mV × 0.20 s. Estimated heart rate is viewer-computed from the waveform for orientation and is not a diagnostic reading.</p>
</section>`
    : `<section id="waveform"><h2>ECG Rhythm Strip</h2><p class="prose">No <code>Observation.valueSampledData</code> waveform entries were found in this FHIR Bundle.</p></section>`;

  // Provenance & fidelity section
  const allNotes = [...new Set(leads.flatMap((l) => l.notes))];
  const factRows: [string, string][] = [];
  if (primary?.recordedAt) factRows.push(["Recorded", fmtDateTime(primary.recordedAt)]);
  if (device) factRows.push(["Source device", `${device.name}${device.version ? ` (${device.version})` : ""}`]);
  if (leads.length) {
    factRows.push([
      "Leads & coding",
      leads
        .map(
          (l) =>
            `${l.leadName}${l.derived ? " [codec-derived]" : ""}${l.mdcCode ? ` — MDC ${l.mdcCode}${l.mdcDisplay ? ` (${l.mdcDisplay})` : ""}` : ""}`,
        )
        .join("; "),
    ]);
    factRows.push([
      "Sampling parameters",
      `${primary!.sampleRateHz} Hz (period ${primary!.periodMs} ms) · factor ${primary!.factorMv} mV/unit · origin ${primary!.originMv} mV`,
    ]);
  }
  if (allNotes.length) factRows.push(["Provenance / notes", allNotes.join(" · ")]);

  const fidelityText = derivedCount > 0
    ? `<b>100% bit-exact lossless (${wiredLeads.length} wired + ${derivedCount} codec-derived leads):</b> all ${numFmt.format(wiredSamples)} signed integer ADC samples for ${esc(wiredLeads.map((l) => `Lead ${l.leadName}`).join(" & "))} are preserved verbatim on the wire with zero lossy filtering; ${esc(derivedLeads.map((l) => l.leadName).join(", "))} are deterministically reconstructed in the codec via exact integer Einthoven/Goldberger equations and tagged <code>codec-derived</code>.`
    : `<b>100% bit-exact lossless:</b> all ${numFmt.format(totalSamples)} signed integer ADC samples are preserved verbatim in <code>Observation.valueSampledData.data</code> with zero lossy filtering or resampling.`;

  const provenanceHtml = `<section id="provenance">
<h2>Waveform fidelity &amp; provenance</h2>
<div class="ecg-fidelity"><p>${fidelityText}</p></div>
${factRows.length ? `<dl class="facts">${factRows.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join("")}</dl>` : ""}
</section>`;

  const html = `${pluginCssFor({ id: "ecg-strip", css: CSS })}${headerHtml}\n${kpiHtml}\n${interpHtml}\n${stripsHtml}\n${provenanceHtml}`;
  const slug = isSixLeadLimb
    ? "6lead-limb"
    : (primary?.leadName ?? "strip").toLowerCase().replace(/[^a-z0-9]+/g, "-");
  const captionLead = isSixLeadLimb
    ? "6-lead limb"
    : primary
      ? `Lead ${primary.leadName}`
      : "FHIR";

  return {
    html,
    hasDayPanel: false,
    shareCaption: {
      caption: `ECG Rhythm Strip (${captionLead}${primary ? `, ${primary.durationSec.toFixed(1)}s` : ""})`,
      filename: `ecg-strip-${slug}-qr.png`,
    },
    downloadName: `ecg-strip-${slug}.fhir.json`,
  };
};

export const ecgStripPlugin: ViewerPlugin = {
  id: "ecg-strip",
  label: "ECG Rhythm Strip",
  canRender: scoreEcgStrip,
  render: renderEcgStrip,
  css: CSS,
};
