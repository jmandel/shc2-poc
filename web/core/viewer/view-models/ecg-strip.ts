/**
 * web/core/viewer/view-models/ecg-strip.ts — Pure-TS ViewModel extractor for
 * Clinical ECG Rhythm Strip Bundles.
 *
 * Pure FHIR R4 Bundle consumer for `Observation.valueSampledData` waveforms
 * (signed integer ADC samples). Computes authentic 25 mm/s × 10 mm/mV ECG graph
 * paper SVG geometry with a 1 mV × 0.2 s calibration pulse, adaptive R-peak
 * heart-rate estimation, clinical interpretation metadata, and provenance.
 *
 * 100% pure TypeScript — zero React, zero DOM, zero HTML strings, zero Node APIs.
 */
import {
  bundleResources,
  computeAge,
  extractNotes,
  fmtDateTime,
  fmtInt,
  formatPersonName,
  isCodecDerived,
  isFiniteNum,
  percentile,
  profilesOf,
  slugifyId,
} from "../fhir-helpers.ts";

const SHC2_ECG_BUNDLE_PROFILE = "https://lab.smarthealth.cards/StructureDefinition/shc2-ecg-strip-bundle";
const SHC2_ECG_LEAD_PROFILE = "https://lab.smarthealth.cards/StructureDefinition/shc2-ecg-strip-lead-observation";
const SHC2_ECG_DERIVED_LEAD_PROFILE = "https://lab.smarthealth.cards/StructureDefinition/shc2-ecg-strip-derived-lead-observation";

const CLINICAL_LEAD_ORDER: readonly string[] = [
  "I", "II", "III", "aVR", "aVL", "aVF",
  "V1", "V2", "V3", "V4", "V5", "V6",
];
const SIX_LIMB_LEADS: readonly string[] = ["I", "II", "III", "aVR", "aVL", "aVF"];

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

export interface EcgPatientInfo {
  name: string;
  birthDate?: string;
}

export interface EcgDeviceInfo {
  name: string;
  version?: string;
}

export interface LeadStrip {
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

export interface HrEstimate {
  bpm: number | null;
  rrMinMs: number | null;
  rrMaxMs: number | null;
  rrMedianMs: number | null;
  beats: number;
  irregular: boolean;
}

export interface EcgSecTick {
  x: number;
  tickTop: number;
  tickBottom: number;
  textX: number;
  textY: number;
  anchor: "start" | "end";
  label: string;
}

export interface EcgChartRow {
  rowIndex: number;
  rowTop: number;
  baselineY: number;
  tStart: number;
  tEnd: number;
  timeRangeLabel: string | null;
  calPath: string | null;
  continuationPath: string | null;
  secTicks: EcgSecTick[];
  polylinePoints: string;
}

export interface EcgLeadChart {
  lead: LeadStrip;
  pattern1Id: string;
  pattern5Id: string;
  totalWidthMm: number;
  totalHeightMm: number;
  gridBottom: number;
  footerMm: number;
  rowGapMm: number;
  rows: EcgChartRow[];
  leftFooter: string;
  rightFooter: string;
  aria: string;
}

export interface EcgStripViewModel {
  patient: EcgPatientInfo | null;
  device: EcgDeviceInfo | null;
  leads: LeadStrip[];
  wiredLeads: LeadStrip[];
  derivedLeads: LeadStrip[];
  isSixLeadLimb: boolean;
  primary: LeadStrip | null;
  hr: HrEstimate | null;
  totalSamples: number;
  wiredSamples: number;
  rhythmShort: string;
  pillLabel: string;
  age: number | null;
  titlePrefix: string;
  patientTitle: string;
  leadSummaryTag: string | null;
  swingMv: number;
  hrVal: string;
  hrSub: string;
  rateSub: string;
  swingSub: string;
  interpLead: LeadStrip | null;
  interpCodeBadge: string | null;
  sectionHeading: string;
  leadCharts: EcgLeadChart[];
  factRows: [string, string][];
  isSubsetted: boolean;
  slug: string;
  captionLead: string;
}

function parsePatient(resources: any[]): EcgPatientInfo | null {
  const p = resources.find((r) => r?.resourceType === "Patient");
  if (!p) return null;
  const name = formatPersonName(p);
  const birthDate = typeof p.birthDate === "string" ? p.birthDate : undefined;
  if (!name && !birthDate) return null;
  return { name, birthDate };
}

function parseDevice(resources: any[]): EcgDeviceInfo | null {
  const d = resources.find((r) => r?.resourceType === "Device");
  if (!d) return null;
  const name = String(d.deviceName?.[0]?.name ?? d.modelNumber ?? d.manufacturer ?? "").trim();
  const version = typeof d.version?.[0]?.value === "string" ? d.version[0].value : undefined;
  if (!name && !version) return null;
  return { name: name || "Recording device", version };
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
    const factorMv = isFiniteNum(sd.factor) ? sd.factor : 1;
    const originMv = isFiniteNum(sd.origin?.value) ? sd.origin.value : 0;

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
    const notes = extractNotes(r);
    const derived =
      profilesOf(r).includes(SHC2_ECG_DERIVED_LEAD_PROFILE) || isCodecDerived(r);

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
export function estimateHeartRate(mv: number[], fs: number): HrEstimate {
  const n = mv.length;
  if (n < Math.max(20, fs * 1.2) || fs <= 0) {
    return { bpm: null, rrMinMs: null, rrMaxMs: null, rrMedianMs: null, beats: 0, irregular: false };
  }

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

  const smooth = movingAvg(mv, Math.max(3, Math.round(fs * 0.022)));
  const base = movingAvg(smooth, Math.max(15, Math.round(fs * 0.22)));
  const bp = new Array<number>(n);
  for (let i = 0; i < n; i++) bp[i] = smooth[i]! - base[i]!;

  const sq = new Array<number>(n);
  sq[0] = 0;
  sq[n - 1] = 0;
  for (let i = 1; i < n - 1; i++) {
    const d = (bp[i + 1]! - bp[i - 1]!) * 0.5;
    sq[i] = d * d;
  }

  const mwi = movingAvg(sq, Math.max(5, Math.round(fs * 0.13)));

  const sortedMwi = [...mwi].sort((a, b) => a - b);
  const p50 = percentile(sortedMwi, 0.5);
  const p97 = percentile(sortedMwi, 0.97);
  const thresh = p50 + Math.max((p97 - p50) * 0.28, 1e-7);

  const refractory = Math.max(5, Math.round(fs * 0.23));
  const rawPeaks: number[] = [];
  let i = 1;
  while (i < n - 1) {
    if (mwi[i]! > thresh && mwi[i]! >= mwi[i - 1]! && mwi[i]! >= mwi[i + 1]!) {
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

function buildLeadChart(lead: LeadStrip, leadIdx: number): EcgLeadChart {
  const rowSec = 5;
  const marginLeftMm = 10;
  const traceWidthMm = rowSec * 25;
  const totalWidthMm = marginLeftMm + traceWidthMm;
  const numRows = Math.max(1, Math.ceil(lead.durationSec / rowSec));

  const aboveMv = Math.max(0, lead.maxMv - lead.medianMv);
  const belowMv = Math.max(0, lead.medianMv - lead.minMv);
  const topMm = Math.max(20, Math.ceil((aboveMv * 10 + 6) / 5) * 5);
  const botMm = Math.max(15, Math.ceil((belowMv * 10 + 4) / 5) * 5);
  const rowHeightMm = topMm + botMm;
  const rowGapMm = 5;
  const footerMm = 6;
  const totalHeightMm = numRows * rowHeightMm + (numRows - 1) * rowGapMm + footerMm;
  const gridBottom = totalHeightMm - footerMm;

  const rows: EcgChartRow[] = [];
  for (let r = 0; r < numRows; r++) {
    const rowTop = r * (rowHeightMm + rowGapMm);
    const baselineY = rowTop + topMm;
    const tStart = r * rowSec;
    const tEnd = Math.min(lead.durationSec, (r + 1) * rowSec);

    const calPath =
      r === 0
        ? `M 1.5 ${baselineY} L 3.0 ${baselineY} L 3.0 ${baselineY - 10} L 8.0 ${baselineY - 10} L 8.0 ${baselineY} L 9.5 ${baselineY}`
        : null;
    const continuationPath = r > 0 ? `M 3.0 ${baselineY} L 9.0 ${baselineY}` : null;

    const secTicks: EcgSecTick[] = [];
    const secCount = Math.ceil(tEnd - tStart);
    for (let s = 0; s <= secCount; s++) {
      const x = marginLeftMm + s * 25;
      if (x > totalWidthMm + 0.01) break;
      const anchor: "start" | "end" = s === secCount && x >= totalWidthMm - 1 ? "end" : "start";
      secTicks.push({
        x,
        tickTop: rowTop + rowHeightMm - 1.8,
        tickBottom: rowTop + rowHeightMm,
        textX: anchor === "end" ? x - 0.8 : x + 0.8,
        textY: rowTop + rowHeightMm - 0.9,
        anchor,
        label: `${tStart + s}s`,
      });
    }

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

    rows.push({
      rowIndex: r,
      rowTop,
      baselineY,
      tStart,
      tEnd,
      timeRangeLabel: numRows > 1 ? `${tStart}–${Math.ceil(tEnd)}s` : null,
      calPath,
      continuationPath,
      secTicks,
      polylinePoints: pts.length > 1 ? pts.join(" ") : "",
    });
  }

  const leftFooter = `25 mm/s · 10 mm/mV · Lead ${lead.leadName}${lead.derived ? " (codec-derived)" : ""}`;
  const rightFooter = `${lead.sampleRateHz} Hz · ${fmtInt(lead.samples.length)} samples · baseline ${lead.medianMv >= 0 ? "+" : ""}${lead.medianMv.toFixed(2)} mV`;
  const aria = `Clinical ECG rhythm strip for Lead ${lead.leadName}${lead.derived ? " (codec-derived)" : ""}, ${lead.durationSec.toFixed(1)} seconds at ${lead.sampleRateHz} Hz, calibrated at 25 mm/s and 10 mm/mV`;

  return {
    lead,
    pattern1Id: `ecg-g1-${leadIdx}`,
    pattern5Id: `ecg-g5-${leadIdx}`,
    totalWidthMm,
    totalHeightMm,
    gridBottom,
    footerMm,
    rowGapMm,
    rows,
    leftFooter,
    rightFooter,
    aria,
  };
}

export function extractEcgStripViewModel(bundle: any): EcgStripViewModel {
  const resources = bundleResources(bundle);
  const patient = parsePatient(resources);
  const device = parseDevice(resources);
  const leads = orderLeadsClinically(parseLeads(resources));

  const isSixLeadLimb = isSixLeadLimbSet(leads);
  const wiredLeads = leads.filter((l) => !l.derived);
  const derivedLeads = leads.filter((l) => l.derived);
  const derivedCount = derivedLeads.length;
  const primary = leads.find((l) => l.leadName === "II") ?? leads[0] ?? null;
  const hr = primary ? estimateHeartRate(primary.mv, primary.sampleRateHz) : null;
  const totalSamples = leads.reduce((sum, l) => sum + l.samples.length, 0);
  const wiredSamples = wiredLeads.reduce((sum, l) => sum + l.samples.length, 0);

  const rhythmShort = primary?.interpretationDisplay || primary?.interpretationText || "ECG Rhythm Strip";
  const pillLabel = rhythmShort.length > 42 ? rhythmShort.slice(0, 40).trimEnd() + "…" : rhythmShort;

  const age = patient?.birthDate ? computeAge(patient.birthDate, primary?.recordedAt) : null;
  const titlePrefix = isSixLeadLimb
    ? "6-Lead Limb ECG"
    : leads.length > 1
      ? `${leads.length}-Lead ECG`
      : "ECG Rhythm Strip";
  const patientTitle = patient?.name ? `${titlePrefix} — ${patient.name}` : `Clinical ${titlePrefix}`;

  const leadSummaryTag = !primary
    ? null
    : isSixLeadLimb
      ? "6-lead limb"
      : leads.length > 1
        ? `${leads.length}-lead ECG`
        : `Lead ${primary.leadName}`;

  const swingMv = primary ? primary.maxMv - primary.minMv : 0;
  const hrVal = hr?.bpm != null ? `${hr.bpm} bpm` : "—";
  const hrLeadNote = leads.length > 1 && primary ? ` (Lead ${primary.leadName})` : "";
  const hrSub =
    hr?.rrMinMs != null && hr.rrMaxMs != null
      ? `Est. from strip${hrLeadNote} · ${hr.beats} beats · R-R ${hr.rrMinMs}–${hr.rrMaxMs} ms${hr.irregular ? " (irregular)" : ""}`
      : "Est. from strip · insufficient beats";
  const rateSub = primary
    ? derivedCount > 0
      ? `${primary.sampleRateHz} Hz · ${wiredLeads.length} wired + ${derivedCount} derived leads (${fmtInt(wiredSamples)} samples)`
      : leads.length > 1
        ? `${primary.sampleRateHz} Hz · ${leads.length} leads (${fmtInt(totalSamples)} samples)`
        : `${primary.sampleRateHz} Hz · ${fmtInt(totalSamples)} samples`
    : "";
  const swingSub = primary
    ? `${leads.length > 1 ? `Lead ${primary.leadName}: ` : ""}${primary.minMv.toFixed(2)} to ${primary.maxMv >= 0 ? "+" : ""}${primary.maxMv.toFixed(2)} mV (${Math.round(primary.factorMv * 1000)} µV/LSB)`
    : "";

  const interpLead = leads.find((l) => l.interpretationText || l.interpretationDisplay) ?? null;
  const interpCodeBadge = interpLead?.interpretationCode
    ? `${interpLead.interpretationSystem?.includes("snomed") ? "SNOMED CT" : interpLead.interpretationSystem?.includes("loinc") ? "LOINC" : "Code"} ${interpLead.interpretationCode}`
    : null;

  const sectionHeading = isSixLeadLimb
    ? "6-Lead Limb ECG Paper (I, II, III · aVR, aVL, aVF)"
    : leads.length > 1
      ? `ECG Rhythm Strips (${leads.length} leads)`
      : "ECG Rhythm Strip";

  const leadCharts = leads.map((lead, idx) => buildLeadChart(lead, idx));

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

  const isSubsetted = Boolean(
    bundle?.meta?.tag?.some((t: any) => t?.code === "SUBSETTED") ||
      bundle?.meta?.security?.some((t: any) => t?.code === "SUBSETTED"),
  );

  const slug = isSixLeadLimb ? "6lead-limb" : slugifyId(primary?.leadName ?? "strip", "strip");
  const captionLead = isSixLeadLimb ? "6-lead limb" : primary ? `Lead ${primary.leadName}` : "FHIR";

  return {
    patient,
    device,
    leads,
    wiredLeads,
    derivedLeads,
    isSixLeadLimb,
    primary,
    hr,
    totalSamples,
    wiredSamples,
    rhythmShort,
    pillLabel,
    age,
    titlePrefix,
    patientTitle,
    leadSummaryTag,
    swingMv,
    hrVal,
    hrSub,
    rateSub,
    swingSub,
    interpLead,
    interpCodeBadge,
    sectionHeading,
    leadCharts,
    factRows,
    isSubsetted,
    slug,
    captionLead,
  };
}
