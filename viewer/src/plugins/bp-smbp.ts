/**
 * bp-smbp.ts — Home Blood Pressure & Self-Measured Blood Pressure (SMBP) Log viewer plugin.
 *
 * Pure FHIR R4 Bundle consumer: parses Patient, BP monitor Device, target BP Goal,
 * derived LOINC 96607-7 average BP panels & ACC/AHA 2017 category (honestly disclosing
 * `codec-derived` provenance or viewer-estimated fallbacks), and individual LOINC 85354-9
 * blood pressure panel Observations into a clinical-grade SMBP summary with safety alerts,
 * AM vs PM averages, an inline SVG trend chart with ACC/AHA stage bands, and a stacked log table.
 */
import { esc } from "../render.ts";
import type { CodecRenderer, RenderContext, RenderedView, ViewerPlugin } from "../renderers.ts";

const intFmt = new Intl.NumberFormat("en-US");
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

type BpStageCode = "hypertensive-crisis" | "stage-2-hypertension" | "stage-1-hypertension" | "elevated" | "normal";

interface BpAverage {
  kind: "overall" | "7d" | "am" | "pm";
  label: string;
  sys: number;
  dia: number;
  hr: number | null;
  start: string;
  end: string;
  note: string;
  derived: boolean;
  viewerEstimated: boolean;
}

interface BpReading {
  id: string;
  iso: string;
  dateYmd: string;
  timeHm: string;
  epochMin: number;
  todMin: number; // 0..1439 local time-of-day
  period: "AM" | "PM" | "Night";
  sys: number;
  dia: number;
  hr: number | null;
  arm: string;
  position: string;
  cuff: string;
  irregularPulse: boolean;
  note: string;
}

interface BpGoal {
  sysMax: number | null;
  diaMax: number | null;
  description: string;
}

interface BpDevice {
  name: string;
  manufacturer: string;
  model: string;
  serial: string;
  udi: string;
}

interface UnmappedObs {
  label: string;
  code: string;
  value: string;
  date: string;
}

interface BpModel {
  patientName: string;
  birthDate: string;
  gender: string;
  device: BpDevice | null;
  goal: BpGoal | null;
  overall: BpAverage | null;
  recent7d: BpAverage | null;
  amAvg: BpAverage | null;
  pmAvg: BpAverage | null;
  stageCode: BpStageCode | null;
  stageLabel: string;
  stageDerived: boolean;
  stageViewerEstimated: boolean;
  readings: BpReading[];
  unmapped: UnmappedObs[];
  derivedResourceCount: number;
}

/* ---------- Pure FHIR scoring (zero codec coupling) ---------- */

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

function profilesOf(r: any): string[] {
  return Array.isArray(r?.meta?.profile) ? r.meta.profile.filter((p: unknown) => typeof p === "string") : [];
}

/**
 * Pure FHIR Bundle scorer for Home Blood Pressure / SMBP logs.
 * - 100: explicit BP profile, `CodeSystem/bp-smbp`, or LOINC `96607-7` average BP panel.
 * - 85: >= 2 LOINC `85354-9`/`55284-4` BP panel Observations, OR 1 BP panel paired with a
 *   BP monitor Device (`11073:10101#528391`) or BP target Goal (when not a bare IPS vital).
 * - 0: unrelated Bundles (including IPS Bundles with a single routine BP vital).
 */
export function scoreBpSmbp(bundle: any): number {
  const resources = bundleResources(bundle);
  if (resources.length === 0) return 0;

  let bpPanelCount = 0;
  let hasBpDevice = false;
  let hasBpGoal = false;
  let isIpsDoc = false;

  for (const r of resources) {
    if (r.resourceType === "Composition") {
      if (codingsOf(r.type).some((c) => c.code === "60591-5")) isIpsDoc = true;
    } else if (r.resourceType === "Device") {
      if (codingsOf(r.type).some((c) => c.code === "528391" && c.system.includes("11073"))) {
        hasBpDevice = true;
      }
    } else if (r.resourceType === "Goal") {
      const targets = Array.isArray(r.target) ? r.target : [];
      if (targets.some((t: any) => codingsOf(t?.measure).some((c) => c.code === "8480-6" || c.code === "8462-4"))) {
        hasBpGoal = true;
      }
    } else if (r.resourceType === "Observation") {
      if (profilesOf(r).some((p) => /StructureDefinition\/(bp|smbp|blood-pressure)/i.test(p))) return 100;
      const codeList = codingsOf(r.code);
      if (codeList.some((c) => c.system.includes("CodeSystem/bp-smbp"))) return 100;
      if (codeList.some((c) => c.code === "96607-7")) return 100;
      if (codingsOf(r.valueCodeableConcept).some((c) => c.system.includes("CodeSystem/bp-smbp"))) return 100;
      if (codeList.some((c) => c.code === "85354-9" || c.code === "55284-4")) {
        bpPanelCount++;
      }
    }
  }

  if (bpPanelCount >= 2) return 85;
  if (bpPanelCount === 1 && !isIpsDoc && (hasBpDevice || hasBpGoal)) return 85;
  return 0;
}

/* ---------- Helpers ---------- */

function isCodecDerived(r: any): boolean {
  const tags: any[] = Array.isArray(r?.meta?.tag) ? r.meta.tag : [];
  return tags.some(
    (t) =>
      t?.code === "codec-derived" &&
      (String(t?.system ?? "").includes("lab.smarthealth.cards/CodeSystem/codec-provenance") ||
        String(t?.system ?? "").includes("lab.smarthealth.cards/CodeSystem/provenance")),
  );
}

function formatPersonName(patient: any): string {
  const n = Array.isArray(patient?.name) ? patient.name[0] : null;
  if (!n) return "";
  if (n.text) return String(n.text);
  const given = Array.isArray(n.given) ? n.given.filter(Boolean).join(" ") : "";
  const family = n.family ? String(n.family) : "";
  return [given, family].filter(Boolean).join(" ");
}

function fmtDate(ymd?: string): string {
  if (!ymd || !/^\d{4}-\d{2}-\d{2}/.test(ymd)) return ymd ?? "";
  const m = MONTHS[Number(ymd.slice(5, 7)) - 1] ?? ymd.slice(5, 7);
  return `${m} ${Number(ymd.slice(8, 10))}, ${ymd.slice(0, 4)}`;
}

function fmtShortDate(ymd?: string): string {
  if (!ymd || !/^\d{4}-\d{2}-\d{2}/.test(ymd)) return ymd ?? "";
  const m = MONTHS[Number(ymd.slice(5, 7)) - 1] ?? ymd.slice(5, 7);
  return `${m} ${Number(ymd.slice(8, 10))}`;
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
  if (!birthDate || !/^\d{4}-\d{2}-\d{2}$/.test(birthDate)) return null;
  const ref = refDate && /^\d{4}-\d{2}-\d{2}/.test(refDate) ? refDate.slice(0, 10) : new Date().toISOString().slice(0, 10);
  const y = Number(ref.slice(0, 4)) - Number(birthDate.slice(0, 4));
  const age = ref.slice(5, 10) >= birthDate.slice(5, 10) ? y : y - 1;
  return Number.isFinite(age) && age >= 0 && age <= 130 ? age : null;
}

function fmtBytesShort(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)} MB`;
  if (n >= 10_000) return `${(n / 1000).toFixed(1)} KB`;
  return `${intFmt.format(n)} B`;
}

function parseLocalTimestamp(iso: string): { dateYmd: string; timeHm: string; epochMin: number; todMin: number; period: "AM" | "PM" | "Night" } {
  const m = /^(\d{4}-\d{2}-\d{2})(?:T(\d{2}):(\d{2}))?/.exec(iso);
  if (!m) {
    return { dateYmd: iso.slice(0, 10), timeHm: "", epochMin: 0, todMin: 0, period: "AM" };
  }
  const dateYmd = m[1];
  const hh = m[2] != null ? Number(m[2]) : 0;
  const mm = m[3] != null ? Number(m[3]) : 0;
  const timeHm = m[2] != null ? `${m[2]}:${m[3]}` : "";
  const dayMs = Date.parse(`${dateYmd}T00:00:00Z`);
  const dayNum = Number.isFinite(dayMs) ? Math.floor(dayMs / 86_400_000) : 0;
  const todMin = hh * 60 + mm;
  const epochMin = dayNum * 1440 + todMin;
  const period: "AM" | "PM" | "Night" = todMin >= 240 && todMin < 720 ? "AM" : todMin >= 720 ? "PM" : "Night";
  return { dateYmd, timeHm, epochMin, todMin, period };
}

function classifyAccAha(sys: number, dia: number): { code: BpStageCode; label: string; short: string; sev: "crisis" | "stage2" | "stage1" | "elev" | "normal" } {
  if (sys >= 180 || dia >= 120) return { code: "hypertensive-crisis", label: "Hypertensive Crisis", short: "Crisis", sev: "crisis" };
  if (sys >= 140 || dia >= 90) return { code: "stage-2-hypertension", label: "Stage 2 Hypertension", short: "Stage 2", sev: "stage2" };
  if (sys >= 130 || dia >= 80) return { code: "stage-1-hypertension", label: "Stage 1 Hypertension", short: "Stage 1", sev: "stage1" };
  if (sys >= 120 && dia < 80) return { code: "elevated", label: "Elevated", short: "Elevated", sev: "elev" };
  return { code: "normal", label: "Normal", short: "Normal", sev: "normal" };
}

function stageMeta(code: BpStageCode | null, fallbackLabel?: string): { label: string; sev: "crisis" | "stage2" | "stage1" | "elev" | "normal" | "unk"; icon: string } {
  switch (code) {
    case "hypertensive-crisis":
      return { label: fallbackLabel || "Hypertensive Crisis", sev: "crisis", icon: "▲▲" };
    case "stage-2-hypertension":
      return { label: fallbackLabel || "Stage 2 Hypertension", sev: "stage2", icon: "⚠" };
    case "stage-1-hypertension":
      return { label: fallbackLabel || "Stage 1 Hypertension", sev: "stage1", icon: "▲" };
    case "elevated":
      return { label: fallbackLabel || "Elevated", sev: "elev", icon: "●" };
    case "normal":
      return { label: fallbackLabel || "Normal", sev: "normal", icon: "✓" };
    default:
      return { label: fallbackLabel || "Indeterminate", sev: "unk", icon: "?" };
  }
}

function findCompQty(obs: any, codes: string[]): number | null {
  const comps = Array.isArray(obs?.component) ? obs.component : [];
  for (const comp of comps) {
    if (codingsOf(comp?.code).some((c) => codes.includes(c.code))) {
      const v = comp?.valueQuantity?.value;
      if (typeof v === "number" && Number.isFinite(v)) return v;
    }
  }
  return null;
}

function findCompConcept(obs: any, codes: string[]): string {
  const comps = Array.isArray(obs?.component) ? obs.component : [];
  for (const comp of comps) {
    if (codingsOf(comp?.code).some((c) => codes.includes(c.code))) {
      const vcc = comp?.valueCodeableConcept;
      if (!vcc) continue;
      if (vcc.text) return String(vcc.text);
      const c0 = codingsOf(vcc)[0];
      if (c0?.display) return c0.display;
      if (c0?.code) return c0.code;
    }
  }
  return "";
}

function hasIrregularPulse(obs: any): boolean {
  const comps = Array.isArray(obs?.component) ? obs.component : [];
  return comps.some(
    (comp: any) =>
      codingsOf(comp?.code).some((c) => c.code === "irregular-pulse") && comp?.valueBoolean === true,
  );
}

function computeAvg(readings: BpReading[], kind: BpAverage["kind"], label: string): BpAverage | null {
  if (readings.length === 0) return null;
  let sysSum = 0;
  let diaSum = 0;
  let hrSum = 0;
  let hrCount = 0;
  for (const r of readings) {
    sysSum += r.sys;
    diaSum += r.dia;
    if (r.hr != null) {
      hrSum += r.hr;
      hrCount++;
    }
  }
  const n = readings.length;
  return {
    kind,
    label,
    sys: Math.round(sysSum / n),
    dia: Math.round(diaSum / n),
    hr: hrCount > 0 ? Math.round(hrSum / hrCount) : null,
    start: readings[0].iso,
    end: readings[n - 1].iso,
    note: `${n} reading${n === 1 ? "" : "s"}`,
    derived: false,
    viewerEstimated: true,
  };
}

function parseBundle(bundle: any): BpModel {
  const resources = bundleResources(bundle);
  let patientName = "";
  let birthDate = "";
  let gender = "";
  let device: BpDevice | null = null;
  let goal: BpGoal | null = null;

  let overall: BpAverage | null = null;
  let recent7d: BpAverage | null = null;
  let amAvg: BpAverage | null = null;
  let pmAvg: BpAverage | null = null;
  let stageCode: BpStageCode | null = null;
  let stageLabel = "";
  let stageDerived = false;
  let derivedResourceCount = 0;

  const readings: BpReading[] = [];
  const unmapped: UnmappedObs[] = [];

  for (const r of resources) {
    if (isCodecDerived(r)) derivedResourceCount++;

    if (r.resourceType === "Patient") {
      if (!patientName) patientName = formatPersonName(r);
      if (!birthDate && r.birthDate) birthDate = String(r.birthDate);
      if (!gender && r.gender) gender = String(r.gender);
    } else if (r.resourceType === "Device" && !device) {
      const udi0 = Array.isArray(r.udiCarrier) ? r.udiCarrier[0] : null;
      device = {
        name: String(r.deviceName?.[0]?.name || r.modelNumber || r.type?.text || r.type?.coding?.[0]?.display || ""),
        manufacturer: String(r.manufacturer ?? ""),
        model: String(r.modelNumber ?? ""),
        serial: String(r.serialNumber ?? ""),
        udi: String(udi0?.carrierHRF || udi0?.deviceIdentifier || ""),
      };
    } else if (r.resourceType === "Goal" && !goal) {
      const targets = Array.isArray(r.target) ? r.target : [];
      let sysMax: number | null = null;
      let diaMax: number | null = null;
      for (const t of targets) {
        const codes = codingsOf(t?.measure).map((c) => c.code);
        const val = t?.detailQuantity?.value;
        if (typeof val === "number" && Number.isFinite(val)) {
          if (codes.includes("8480-6")) sysMax = val;
          if (codes.includes("8462-4")) diaMax = val;
        }
      }
      if (sysMax != null || diaMax != null) {
        goal = {
          sysMax,
          diaMax,
          description: String(r.description?.text ?? "Target home blood pressure"),
        };
      }
    } else if (r.resourceType === "Observation") {
      const codes = codingsOf(r.code);
      const id = String(r.id ?? "");
      const textLower = String(r.code?.text ?? "").toLowerCase();

      if (codes.some((c) => c.code === "96607-7")) {
        const sys = findCompQty(r, ["8480-6", "96608-5"]);
        const dia = findCompQty(r, ["8462-4", "96609-3"]);
        if (sys != null && dia != null) {
          const hr = findCompQty(r, ["8867-4"]);
          const base = {
            sys: Math.round(sys),
            dia: Math.round(dia),
            hr: hr != null ? Math.round(hr) : null,
            start: String(r.effectivePeriod?.start ?? r.effectiveDateTime ?? ""),
            end: String(r.effectivePeriod?.end ?? ""),
            note: String(r.note?.[0]?.text ?? ""),
            derived: isCodecDerived(r),
            viewerEstimated: false,
          };
          if (id === "bp-average-overall" || textLower.includes("overall")) {
            overall = { ...base, kind: "overall", label: String(r.code?.text || "Overall Average") };
          } else if (id === "bp-average-7d" || textLower.includes("7-day") || textLower.includes("7 day")) {
            recent7d = { ...base, kind: "7d", label: String(r.code?.text || "7-Day Recent Average") };
          } else if (id === "bp-average-am" || textLower.includes("morning") || /\bam\b/.test(textLower)) {
            amAvg = { ...base, kind: "am", label: String(r.code?.text || "Morning (AM) Average") };
          } else if (id === "bp-average-pm" || textLower.includes("evening") || /\bpm\b/.test(textLower)) {
            pmAvg = { ...base, kind: "pm", label: String(r.code?.text || "Evening (PM) Average") };
          } else if (!overall) {
            overall = { ...base, kind: "overall", label: String(r.code?.text || "Average Blood Pressure") };
          }
        }
      } else if (
        id === "bp-category" ||
        codes.some((c) => c.system.includes("CodeSystem/bp-smbp")) ||
        codingsOf(r.valueCodeableConcept).some((c) => c.system.includes("CodeSystem/bp-smbp"))
      ) {
        const vcc = r.valueCodeableConcept;
        const c0 = codingsOf(vcc).find((c) => c.system.includes("CodeSystem/bp-smbp")) ?? codingsOf(vcc)[0];
        const rawCode = c0?.code ?? "";
        if (
          rawCode === "hypertensive-crisis" ||
          rawCode === "stage-2-hypertension" ||
          rawCode === "stage-1-hypertension" ||
          rawCode === "elevated" ||
          rawCode === "normal"
        ) {
          stageCode = rawCode;
        }
        stageLabel = String(vcc?.text || c0?.display || rawCode || "");
        stageDerived = isCodecDerived(r);
      } else if (codes.some((c) => c.code === "85354-9" || c.code === "55284-4")) {
        const sys = findCompQty(r, ["8480-6"]);
        const dia = findCompQty(r, ["8462-4"]);
        if (sys != null && dia != null) {
          const iso = String(r.effectiveDateTime ?? "");
          const ts = parseLocalTimestamp(iso);
          const armCode = codingsOf(r.bodySite)[0];
          const armRaw = String(r.bodySite?.text || armCode?.display || armCode?.code || "");
          const armShort = /left/i.test(armRaw) ? "Left arm" : /right/i.test(armRaw) ? "Right arm" : armRaw;
          const posRaw = findCompConcept(r, ["8361-8"]);
          const posShort = /sit/i.test(posRaw)
            ? "Sitting"
            : /ortho|stand/i.test(posRaw)
              ? "Standing"
              : /supine|lying/i.test(posRaw)
                ? "Supine"
                : posRaw;
          readings.push({
            id: id || `bp-${readings.length}`,
            iso,
            dateYmd: ts.dateYmd,
            timeHm: ts.timeHm,
            epochMin: ts.epochMin,
            todMin: ts.todMin,
            period: ts.period,
            sys: Math.round(sys),
            dia: Math.round(dia),
            hr: (() => {
              const h = findCompQty(r, ["8867-4"]);
              return h != null ? Math.round(h) : null;
            })(),
            arm: armShort,
            position: posShort,
            cuff: findCompConcept(r, ["8358-4"]),
            irregularPulse: hasIrregularPulse(r),
            note: String(r.note?.[0]?.text ?? ""),
          });
        }
      } else {
        const c0 = codes[0];
        const val =
          r.valueQuantity?.value != null
            ? `${r.valueQuantity.value} ${r.valueQuantity.unit ?? ""}`.trim()
            : r.valueCodeableConcept?.text ||
              codingsOf(r.valueCodeableConcept)[0]?.display ||
              r.valueString ||
              (typeof r.valueBoolean === "boolean" ? String(r.valueBoolean) : "—");
        unmapped.push({
          label: String(r.code?.text || c0?.display || c0?.code || "Observation"),
          code: c0 ? `${c0.system ? c0.system.split("/").pop() + ":" : ""}${c0.code}` : "",
          value: String(val),
          date: String(r.effectiveDateTime ?? r.effectivePeriod?.start ?? ""),
        });
      }
    }
  }

  readings.sort((a, b) => a.epochMin - b.epochMin);

  // Viewer-estimated fallbacks when an unprofiled FHIR Bundle omits LOINC 96607-7 summaries
  if (!overall && readings.length > 0) {
    overall = computeAvg(readings, "overall", "Overall Average");
  }
  if (!amAvg && readings.length > 0) {
    const amList = readings.filter((r) => r.period === "AM");
    if (amList.length > 0) amAvg = computeAvg(amList, "am", "Morning (AM) Average");
  }
  if (!pmAvg && readings.length > 0) {
    const pmList = readings.filter((r) => r.period === "PM");
    if (pmList.length > 0) pmAvg = computeAvg(pmList, "pm", "Evening (PM) Average");
  }
  if (!recent7d && readings.length >= 2) {
    const lastDay = Math.floor(readings[readings.length - 1].epochMin / 1440);
    const firstDay = Math.floor(readings[0].epochMin / 1440);
    if (lastDay - firstDay >= 1) {
      const recList = readings.filter((r) => Math.floor(r.epochMin / 1440) >= lastDay - 6);
      if (recList.length > 0) recent7d = computeAvg(recList, "7d", "7-Day Recent Average");
    }
  }

  let stageViewerEstimated = false;
  if (!stageCode && overall) {
    const c = classifyAccAha(overall.sys, overall.dia);
    stageCode = c.code;
    if (!stageLabel) stageLabel = c.label;
    stageViewerEstimated = true;
  }

  return {
    patientName,
    birthDate,
    gender,
    device,
    goal,
    overall,
    recent7d,
    amAvg,
    pmAvg,
    stageCode,
    stageLabel,
    stageDerived,
    stageViewerEstimated,
    readings,
    unmapped,
    derivedResourceCount,
  };
}

/* ---------- Inline SVG 90-day BP Trend Chart ---------- */

function buildTrendSvg(readings: BpReading[], goal: BpGoal | null, overall: BpAverage | null): string {
  if (readings.length === 0) {
    return `<div class="bp-chart"><p class="note">No blood pressure readings recorded in this Bundle.</p></div>`;
  }

  const W = 760;
  const H = 290;
  const padL = 48;
  const padR = 78;
  const padT = 18;
  const padB = 38;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const minSys = Math.min(...readings.map((r) => r.sys));
  const maxSys = Math.max(...readings.map((r) => r.sys));
  const minDia = Math.min(...readings.map((r) => r.dia));
  const maxDia = Math.max(...readings.map((r) => r.dia));

  const yMin = Math.max(40, Math.floor((Math.min(minDia, 60) - 8) / 10) * 10);
  const yMax = Math.max(185, Math.ceil((Math.max(maxSys, goal?.sysMax ?? 140) + 12) / 10) * 10);

  const yAt = (v: number) => padT + ((yMax - v) / (yMax - yMin)) * plotH;

  const t0 = readings[0].epochMin;
  const t1 = readings[readings.length - 1].epochMin;
  const spanMin = Math.max(1, t1 - t0);
  const spanDays = Math.max(1, Math.round(spanMin / 1440) + 1);
  const xAt = (epochMin: number) =>
    readings.length === 1 ? padL + plotW / 2 : padL + ((epochMin - t0) / spanMin) * plotW;

  // ACC/AHA 2017 systolic reference bands
  const bands: { yTop: number; yBot: number; fill: string; label: string; labelColor: string; dash?: boolean }[] = [
    { yTop: yMax, yBot: 180, fill: "url(#bp-crisis-hatch)", label: "Crisis ≥180", labelColor: "#991b1b" },
    { yTop: Math.min(180, yMax), yBot: 140, fill: "#fef2f2", label: "Stage 2 ≥140", labelColor: "#991b1b" },
    { yTop: 140, yBot: 130, fill: "#fff7ed", label: "Stage 1 ≥130", labelColor: "#9a3412" },
    { yTop: 130, yBot: 120, fill: "#fefce8", label: "Elev ≥120", labelColor: "#854d0e" },
    { yTop: 120, yBot: yMin, fill: "#f0f9ff", label: "Normal <120", labelColor: "#094D80" },
  ];

  const bandSvg = bands
    .filter((b) => b.yTop > b.yBot && b.yTop > yMin && b.yBot < yMax)
    .map((b) => {
      const top = yAt(Math.min(b.yTop, yMax));
      const bot = yAt(Math.max(b.yBot, yMin));
      const h = Math.max(0, bot - top);
      const mid = top + h / 2;
      const showLabel = h >= 12;
      return `<rect x="${padL}" y="${top.toFixed(1)}" width="${plotW}" height="${h.toFixed(1)}" fill="${b.fill}"/>${
        showLabel
          ? `<text x="${(padL + plotW + 6).toFixed(1)}" y="${(mid + 3.5).toFixed(1)}" font-size="10" font-weight="600" fill="${b.labelColor}" font-family="var(--font-sans, sans-serif)">${esc(b.label)}</text>`
          : ""
      }`;
    })
    .join("\n");

  // Horizontal threshold lines & Y-axis ticks
  const yTicks: number[] = [];
  const step = yMax - yMin > 160 ? 30 : 20;
  for (let v = Math.ceil(yMin / step) * step; v <= yMax; v += step) yTicks.push(v);
  for (const key of [80, 90, 120, 130, 140, 180]) {
    if (key >= yMin && key <= yMax && !yTicks.includes(key)) yTicks.push(key);
  }
  yTicks.sort((a, b) => a - b);

  const gridSvg = yTicks
    .map((v) => {
      const y = yAt(v);
      const isThresh = v === 140 || v === 130 || v === 120 || v === 180 || v === 80;
      const stroke = v === 180 ? "#b91c1c" : v === 140 ? "#dc2626" : v === 130 ? "#d97706" : v === 80 ? "#0e7c7b" : "#cbd5e1";
      const dash = isThresh ? ` stroke-dasharray="4 3"` : "";
      const opacity = isThresh ? "0.75" : "0.45";
      const showTick = v % 20 === 0 || v === 130;
      return `<line x1="${padL}" y1="${y.toFixed(1)}" x2="${padL + plotW}" y2="${y.toFixed(1)}" stroke="${stroke}" stroke-width="${isThresh ? 1 : 0.75}" stroke-opacity="${opacity}"${dash}/>${
        showTick
          ? `<text x="${padL - 7}" y="${(y + 3.5).toFixed(1)}" text-anchor="end" font-size="10.5" fill="#4B5563" font-family="var(--font-mono, monospace)">${v}</text>`
          : ""
      }`;
    })
    .join("\n");

  // Optional target BP goal reference lines
  let goalSvg = "";
  if (goal?.sysMax != null && goal.sysMax >= yMin && goal.sysMax <= yMax) {
    const gy = yAt(goal.sysMax);
    goalSvg += `<line x1="${padL}" y1="${gy.toFixed(1)}" x2="${padL + plotW}" y2="${gy.toFixed(1)}" stroke="#094D80" stroke-width="1.6" stroke-dasharray="6 3"/>`;
  }
  if (goal?.diaMax != null && goal.diaMax >= yMin && goal.diaMax <= yMax) {
    const dy = yAt(goal.diaMax);
    goalSvg += `<line x1="${padL}" y1="${dy.toFixed(1)}" x2="${padL + plotW}" y2="${dy.toFixed(1)}" stroke="#0e7c7b" stroke-width="1.4" stroke-dasharray="6 3"/>`;
  }

  // Honest gap-aware polyline segments (break across gaps > 4 days, or > 36h for <=14d logs)
  const gapThresholdMin = spanDays <= 14 ? 36 * 60 : 4 * 1440;
  const sysSegs: string[][] = [];
  const diaSegs: string[][] = [];
  let curSys: string[] = [];
  let curDia: string[] = [];

  for (let i = 0; i < readings.length; i++) {
    const r = readings[i];
    if (i > 0 && r.epochMin - readings[i - 1].epochMin > gapThresholdMin) {
      if (curSys.length > 0) sysSegs.push(curSys);
      if (curDia.length > 0) diaSegs.push(curDia);
      curSys = [];
      curDia = [];
    }
    const x = xAt(r.epochMin).toFixed(1);
    curSys.push(`${x},${yAt(r.sys).toFixed(1)}`);
    curDia.push(`${x},${yAt(r.dia).toFixed(1)}`);
  }
  if (curSys.length > 0) sysSegs.push(curSys);
  if (curDia.length > 0) diaSegs.push(curDia);

  const linesSvg = [
    ...sysSegs
      .filter((s) => s.length >= 2)
      .map((s) => `<polyline fill="none" stroke="#094D80" stroke-width="1.75" points="${s.join(" ")}"/>`),
    ...diaSegs
      .filter((s) => s.length >= 2)
      .map(
        (s) =>
          `<polyline fill="none" stroke="#0E7C7B" stroke-width="1.5" stroke-dasharray="5 3" points="${s.join(" ")}"/>`,
      ),
  ].join("\n");

  // Whiskers + points (AM = circle, PM = diamond/square, irregular pulse = alert ring)
  const dense = readings.length > 75;
  const rSys = dense ? 2.4 : 3.4;
  const rDia = dense ? 2.1 : 3.0;
  const pointsSvg = readings
    .map((r) => {
      const x = xAt(r.epochMin);
      const ys = yAt(r.sys);
      const yd = yAt(r.dia);
      const isCrisis = r.sys >= 180 || r.dia >= 120;
      const isHigh = r.sys >= 140 || r.dia >= 90;
      const sysStroke = isCrisis ? "#991b1b" : isHigh ? "#b91c1c" : "#094D80";
      const sysFill = r.period === "AM" ? "#ffffff" : sysStroke;
      const whisker = `<line x1="${x.toFixed(1)}" y1="${ys.toFixed(1)}" x2="${x.toFixed(1)}" y2="${yd.toFixed(1)}" stroke="#94a3b8" stroke-width="${dense ? 0.8 : 1.1}" stroke-opacity="0.55"/>`;
      const sysMark =
        r.period === "PM"
          ? `<rect x="${(x - rSys).toFixed(1)}" y="${(ys - rSys).toFixed(1)}" width="${(rSys * 2).toFixed(1)}" height="${(rSys * 2).toFixed(1)}" fill="${sysFill}" stroke="${sysStroke}" stroke-width="1.3"/>`
          : `<circle cx="${x.toFixed(1)}" cy="${ys.toFixed(1)}" r="${rSys}" fill="${sysFill}" stroke="${sysStroke}" stroke-width="1.4"/>`;
      const diaMark = `<polygon points="${x.toFixed(1)},${(yd - rDia).toFixed(1)} ${(x + rDia).toFixed(1)},${(yd + rDia).toFixed(1)} ${(x - rDia).toFixed(1)},${(yd + rDia).toFixed(1)}" fill="#0E7C7B"/>`;
      const irregRing = r.irregularPulse
        ? `<circle cx="${x.toFixed(1)}" cy="${ys.toFixed(1)}" r="${rSys + 3.5}" fill="none" stroke="#b91c1c" stroke-width="1.6" stroke-dasharray="2 1.5"/>`
        : "";
      return whisker + sysMark + diaMark + irregRing;
    })
    .join("\n");

  // X-axis date ticks (5 evenly spaced)
  const tickCount = Math.min(6, Math.max(2, readings.length));
  const xTicksSvg: string[] = [];
  const seenLabels = new Set<string>();
  for (let i = 0; i < tickCount; i++) {
    const frac = tickCount === 1 ? 0.5 : i / (tickCount - 1);
    const tVal = t0 + frac * spanMin;
    const x = padL + frac * plotW;
    const dStr = new Date(Math.floor(tVal / 1440) * 86_400_000).toISOString().slice(0, 10);
    const lbl = fmtShortDate(dStr);
    if (seenLabels.has(lbl)) continue;
    seenLabels.add(lbl);
    xTicksSvg.push(
      `<line x1="${x.toFixed(1)}" y1="${padT + plotH}" x2="${x.toFixed(1)}" y2="${padT + plotH + 4}" stroke="#94a3b8"/>` +
        `<text x="${x.toFixed(1)}" y="${H - 12}" text-anchor="${i === 0 ? "start" : i === tickCount - 1 ? "end" : "middle"}" font-size="10.5" fill="#4B5563" font-family="var(--font-mono, monospace)">${esc(lbl)}</text>`,
    );
  }

  const ariaSummary = `Blood pressure trend chart across ${readings.length} readings over ${spanDays} days (${fmtDateRange(readings[0].dateYmd, readings[readings.length - 1].dateYmd)}). Systolic range ${minSys} to ${maxSys} mmHg, diastolic range ${minDia} to ${maxDia} mmHg${overall ? `, overall average ${overall.sys}/${overall.dia} mmHg` : ""}.`;

  return `<div class="bp-chart">
<div class="bp-chart-head">
  <span class="bp-chart-title">Systolic &amp; Diastolic Trend (${readings.length} readings · ${spanDays}d)</span>
  <span class="bp-chart-range mono">Sys ${minSys}–${maxSys} · Dia ${minDia}–${maxDia} mmHg</span>
</div>
<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(ariaSummary)}">
  <defs>
    <pattern id="bp-crisis-hatch" width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
      <rect width="8" height="8" fill="#fee2e2"/>
      <line x1="0" y1="0" x2="0" y2="8" stroke="#dc2626" stroke-width="1.5" stroke-opacity="0.35"/>
    </pattern>
  </defs>
  <rect x="${padL}" y="${padT}" width="${plotW}" height="${plotH}" fill="#ffffff" stroke="#cbd5e1"/>
  ${bandSvg}
  ${gridSvg}
  ${goalSvg}
  ${linesSvg}
  ${pointsSvg}
  <line x1="${padL}" y1="${padT + plotH}" x2="${padL + plotW}" y2="${padT + plotH}" stroke="#64748b"/>
  <text x="12" y="${padT + plotH / 2}" transform="rotate(-90 12 ${padT + plotH / 2})" text-anchor="middle" font-size="10.5" font-weight="600" fill="#4B5563" font-family="var(--font-sans, sans-serif)">mmHg</text>
  ${xTicksSvg.join("\n  ")}
</svg>
<div class="bp-legend" aria-label="Chart legend">
  <span class="bp-leg"><i class="bp-dot-am"></i> Systolic (AM)</span>
  <span class="bp-leg"><i class="bp-dot-pm"></i> Systolic (PM)</span>
  <span class="bp-leg"><i class="bp-dot-dia"></i> Diastolic</span>
  <span class="bp-leg"><i class="bp-dot-hi"></i> Stage 2 / Crisis (≥140/90)</span>
  <span class="bp-leg"><i class="bp-dot-irreg"></i> Irregular pulse</span>
  ${goal?.sysMax != null ? `<span class="bp-leg"><i class="bp-dot-goal"></i> Goal (&lt;${goal.sysMax}/${goal.diaMax ?? "—"})</span>` : ""}
</div>
</div>`;
}

/* ---------- Scoped Styles (.bp-*) ---------- */

const STYLE = `<style>
.bp-who { margin: 0 0 var(--space-2); font-size: var(--fs-base); color: var(--fg-2); display: flex; flex-wrap: wrap; gap: 0.2rem 1rem; }
.bp-who strong { color: var(--fg-1); }
.bp-derived { display: inline-flex; align-items: center; gap: 4px; font-size: var(--fs-xs); font-weight: 600; color: var(--fg-2); background: var(--bg-alt); border: 1px dashed var(--border-strong); border-radius: var(--radius-pill); padding: 1px 8px; }
.bp-stage-pill { display: inline-flex; align-items: center; gap: 5px; font-size: var(--fs-xs); font-weight: 700; border-radius: var(--radius-pill); padding: 2px 10px; border: 1.5px solid var(--border-strong); }
.bp-stage-crisis { background: #fee2e2; border-color: #b91c1c; color: #7f1d1d; }
.bp-stage-stage2 { background: #fef2f2; border-color: #dc2626; color: #991b1b; }
.bp-stage-stage1 { background: #fff7ed; border-color: #d97706; color: #9a3412; }
.bp-stage-elev { background: #fefce8; border-color: #ca8a04; color: #854d0e; }
.bp-stage-normal { background: #ecfdf5; border-color: #0f766e; color: #115e59; }
.bp-stage-unk { background: var(--bg-alt); border-color: var(--border-strong); color: var(--fg-2); }

.bp-alerts { display: flex; flex-direction: column; gap: var(--space-2); margin: var(--space-3) 0; }
.bp-alert { padding: var(--space-3) var(--space-4); border-radius: var(--radius-md); border: 1.5px solid var(--border-strong); border-left: 6px double #b91c1c; background: #fef2f2; color: var(--fg-1); }
.bp-alert-warn { border-color: #d97706; border-left: 6px solid #b45309; background: #fffbeb; }
.bp-alert-ok { border-color: #0f766e; border-left: 6px solid #0f766e; background: #f0fdfa; }
.bp-alert-title { margin: 0; font-size: var(--fs-sm); font-weight: 700; color: var(--fg-1); }
.bp-alert-sub { margin: 0.25rem 0 0; font-size: var(--fs-sm); color: var(--fg-2); }

.bp-ampm-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 14rem), 1fr)); gap: var(--space-3); margin: var(--space-3) 0; }
.bp-ampm-card { padding: var(--space-3) var(--space-4); border: 1px solid var(--border); border-radius: var(--radius-md); background: var(--surface); min-width: 0; }
.bp-ampm-head { display: flex; justify-content: space-between; align-items: baseline; gap: var(--space-2); flex-wrap: wrap; }
.bp-ampm-k { font-size: var(--fs-xs); font-weight: 700; text-transform: uppercase; letter-spacing: 0.04em; color: var(--fg-2); }
.bp-ampm-v { font-size: var(--fs-xl); font-weight: 700; font-family: var(--font-mono); font-variant-numeric: tabular-nums; color: var(--fg-1); margin: 0.2rem 0; }
.bp-ampm-meta { font-size: var(--fs-xs); color: var(--fg-2); margin: 0; }

.bp-chart { margin: var(--space-4) 0; padding: var(--space-3); border: 1px solid var(--border); border-radius: var(--radius-md); background: var(--surface); }
.bp-chart-head { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: baseline; gap: var(--space-2); margin-bottom: var(--space-2); }
.bp-chart-title { font-size: var(--fs-sm); font-weight: 700; color: var(--fg-1); }
.bp-chart-range { font-size: var(--fs-xs); color: var(--fg-2); font-variant-numeric: tabular-nums; }
.bp-chart svg { display: block; width: 100%; height: auto; }
.bp-legend { display: flex; flex-wrap: wrap; gap: 0.35rem 1rem; margin-top: var(--space-2); font-size: var(--fs-xs); color: var(--fg-2); }
.bp-leg { display: inline-flex; align-items: center; gap: 0.35rem; }
.bp-dot-am { width: 9px; height: 9px; border-radius: 50%; border: 2px solid #094D80; background: #fff; display: inline-block; }
.bp-dot-pm { width: 9px; height: 9px; background: #094D80; display: inline-block; }
.bp-dot-dia { width: 0; height: 0; border-left: 5px solid transparent; border-right: 5px solid transparent; border-bottom: 9px solid #0E7C7B; display: inline-block; }
.bp-dot-hi { width: 9px; height: 9px; border-radius: 50%; background: #b91c1c; display: inline-block; }
.bp-dot-irreg { width: 11px; height: 11px; border-radius: 50%; border: 2px dashed #b91c1c; display: inline-block; }
.bp-dot-goal { width: 14px; height: 0; border-top: 2px dashed #094D80; display: inline-block; }

.bp-val { font-family: var(--font-mono); font-weight: 700; font-variant-numeric: tabular-nums; white-space: nowrap; }
.bp-badge { display: inline-block; font-size: 0.72rem; font-weight: 700; padding: 1px 6px; border-radius: var(--radius-sm); margin-left: 4px; vertical-align: middle; }
.bp-irreg { display: inline-block; font-size: 0.72rem; font-weight: 700; padding: 1px 6px; border-radius: var(--radius-sm); background: #fee2e2; color: #7f1d1d; border: 1px solid #dc2626; }
.bp-period-tag { display: inline-block; font-size: 0.7rem; font-weight: 700; padding: 0 5px; border-radius: 3px; background: var(--bg-alt); border: 1px solid var(--border); color: var(--fg-2); margin-left: 4px; }
</style>`;

/* ---------- Renderer ---------- */

export const renderBpSmbp: CodecRenderer = (ctx: RenderContext): RenderedView => {
  const m = parseBundle(ctx.bundle);
  const lastDate = m.readings[m.readings.length - 1]?.dateYmd || m.overall?.end?.slice(0, 10) || "";
  const firstDate = m.readings[0]?.dateYmd || m.overall?.start?.slice(0, 10) || "";
  const age = computeAge(m.birthDate, lastDate);
  const st = stageMeta(m.stageCode, m.stageLabel);

  // Count distinct days, crisis readings, stage 2 readings, irregular pulses, readings at goal
  const distinctDays = new Set(m.readings.map((r) => r.dateYmd).filter(Boolean)).size;
  const crisisReadings = m.readings.filter((r) => r.sys >= 180 || r.dia >= 120);
  const stage2Readings = m.readings.filter((r) => r.sys >= 140 || r.dia >= 90);
  const irregReadings = m.readings.filter((r) => r.irregularPulse);
  const atGoalCount =
    m.goal && (m.goal.sysMax != null || m.goal.diaMax != null)
      ? m.readings.filter(
          (r) =>
            (m.goal!.sysMax == null || r.sys < m.goal!.sysMax) &&
            (m.goal!.diaMax == null || r.dia < m.goal!.diaMax),
        ).length
      : null;

  // Header
  const whoBits: string[] = [];
  if (m.patientName) whoBits.push(`<strong>${esc(m.patientName)}</strong>`);
  if (m.birthDate) {
    whoBits.push(`DOB <span class="mono">${esc(m.birthDate)}</span>${age != null ? ` (${age}y)` : ""}`);
  }
  if (m.gender) whoBits.push(esc(m.gender));
  if (firstDate) whoBits.push(`Span: ${esc(fmtDateRange(firstDate, lastDate))}`);

  const provenanceTag =
    m.derivedResourceCount > 0
      ? `<span class="bp-derived">${m.derivedResourceCount} codec-derived summar${m.derivedResourceCount === 1 ? "y" : "ies"}</span>`
      : m.overall?.viewerEstimated
        ? `<span class="bp-derived">Viewer-estimated averages</span>`
        : "";

  const headerHtml = `<header class="top">
<p class="codec-head-tags">
  <span class="tag">Home Blood Pressure (SMBP)</span>
  <span class="bp-stage-pill bp-stage-${st.sev}">${st.icon} ${esc(st.label)}</span>
  ${provenanceTag}
</p>
<h1 tabindex="-1">Home Blood Pressure Log${m.patientName ? ` — ${esc(m.patientName)}` : ""}</h1>
${whoBits.length ? `<p class="bp-who">${whoBits.join(" · ")}</p>` : ""}
<p class="meta">${esc(ctx.label)}</p>
</header>`;

  // Clinical safety callouts
  const alerts: string[] = [];
  if (crisisReadings.length > 0 || m.stageCode === "hypertensive-crisis") {
    const peak = crisisReadings.reduce((a, b) => (b.sys > a.sys ? b : a), crisisReadings[0]);
    alerts.push(
      `<div class="bp-alert" role="alert"><p class="bp-alert-title">▲▲ HYPERTENSIVE CRISIS READING RECORDED (≥180/120 mmHg)</p><p class="bp-alert-sub">${crisisReadings.length} crisis-range reading${crisisReadings.length === 1 ? "" : "s"}${peak ? `; peak <strong class="mono">${peak.sys}/${peak.dia} mmHg</strong> on ${esc(fmtDate(peak.dateYmd))}` : ""}. Prompt clinical evaluation warranted.</p></div>`,
    );
  } else if (m.stageCode === "stage-2-hypertension" || stage2Readings.length > 0) {
    const peak = stage2Readings.reduce((a, b) => (b.sys > a.sys ? b : a), stage2Readings[0]);
    const isAvgS2 = m.stageCode === "stage-2-hypertension";
    alerts.push(
      `<div class="bp-alert${isAvgS2 ? "" : " bp-alert-warn"}" role="alert"><p class="bp-alert-title">⚠ ${isAvgS2 ? "STAGE 2 HYPERTENSION AVERAGE (≥140/90 mmHg)" : `${stage2Readings.length} STAGE 2-RANGE READING${stage2Readings.length === 1 ? "" : "S"} (≥140/90 mmHg)`}</p><p class="bp-alert-sub">${m.overall ? `Overall mean <strong class="mono">${m.overall.sys}/${m.overall.dia} mmHg</strong>` : ""}${peak ? ` · Peak reading <strong class="mono">${peak.sys}/${peak.dia} mmHg</strong> (${esc(fmtDate(peak.dateYmd))})` : ""}${m.goal?.sysMax != null ? ` · Goal &lt;${m.goal.sysMax}/${m.goal.diaMax ?? "—"} mmHg` : ""}.</p></div>`,
    );
  }

  if (irregReadings.length > 0) {
    const dates = irregReadings
      .slice(-4)
      .map((r) => fmtShortDate(r.dateYmd))
      .join(", ");
    alerts.push(
      `<div class="bp-alert bp-alert-warn" role="alert"><p class="bp-alert-title">⚠ IRREGULAR PULSE DETECTED (${irregReadings.length} reading${irregReadings.length === 1 ? "" : "s"})</p><p class="bp-alert-sub">Monitor flagged irregular pulse on ${esc(dates)}${irregReadings.length > 4 ? ` (+${irregReadings.length - 4} earlier)` : ""}. Consider ECG rhythm evaluation if clinically indicated.</p></div>`,
    );
  }

  if (alerts.length === 0 && m.stageCode === "normal" && m.overall) {
    alerts.push(
      `<div class="bp-alert bp-alert-ok" role="status"><p class="bp-alert-title">✓ NORMAL HOME BLOOD PRESSURE AVERAGE (&lt;120/80 mmHg)</p><p class="bp-alert-sub">Overall mean <strong class="mono">${m.overall.sys}/${m.overall.dia} mmHg</strong> across ${m.readings.length} readings with no crisis readings or irregular pulse flags.</p></div>`,
    );
  }

  const alertsHtml = alerts.length ? `<div class="bp-alerts">${alerts.join("\n")}</div>` : "";

  // KPI strip
  const kpiTiles: string[] = [];
  if (m.overall) {
    const srcLabel = m.overall.derived ? "ACC/AHA 2017 · codec-derived" : m.overall.viewerEstimated ? "Viewer estimate (non-diagnostic)" : "LOINC 96607-7";
    kpiTiles.push(
      `<div class="kpi-tile"><span class="k">Overall Average</span><span class="v mono">${m.overall.sys}/${m.overall.dia}</span><span class="d">mmHg${m.overall.hr != null ? ` · HR ${m.overall.hr}/min` : ""} · ${esc(srcLabel)}</span></div>`,
    );
  } else {
    kpiTiles.push(`<div class="kpi-tile"><span class="k">Overall Average</span><span class="v">Not recorded</span><span class="d">No readings</span></div>`);
  }

  if (m.recent7d) {
    const deltaSys = m.overall ? m.recent7d.sys - m.overall.sys : null;
    const deltaStr = deltaSys != null ? ` (${deltaSys >= 0 ? "+" : ""}${deltaSys} sys vs overall)` : "";
    kpiTiles.push(
      `<div class="kpi-tile"><span class="k">7-Day Recent</span><span class="v mono">${m.recent7d.sys}/${m.recent7d.dia}</span><span class="d">mmHg${esc(deltaStr)}</span></div>`,
    );
  }

  if (m.goal && (m.goal.sysMax != null || m.goal.diaMax != null)) {
    const pct = atGoalCount != null && m.readings.length > 0 ? Math.round((atGoalCount / m.readings.length) * 100) : null;
    kpiTiles.push(
      `<div class="kpi-tile"><span class="k">Target Goal</span><span class="v mono">&lt;${m.goal.sysMax ?? "—"}/${m.goal.diaMax ?? "—"}</span><span class="d">${pct != null ? `${pct}% of readings at goal (${atGoalCount}/${m.readings.length})` : "mmHg target"}</span></div>`,
    );
  } else {
    kpiTiles.push(
      `<div class="kpi-tile"><span class="k">Readings</span><span class="v">${intFmt.format(m.readings.length)}</span><span class="d">${distinctDays > 0 ? `Across ${distinctDays} day${distinctDays === 1 ? "" : "s"}` : "LOINC 85354-9"}</span></div>`,
    );
  }

  if (ctx.cardBytes != null) {
    kpiTiles.push(
      `<div class="kpi-tile"><span class="k">QR Card Size</span><span class="v">${esc(fmtBytesShort(ctx.cardBytes))}</span><span class="d">${ctx.qrVersion ? `Version ${ctx.qrVersion}-L` : "Compact card"}</span></div>`,
    );
  }

  const kpiHtml = `<div class="kpi-strip" id="bp-summary">\n${kpiTiles.join("\n")}\n</div>`;

  // AM vs PM Average cards
  const amPmCards: string[] = [];
  if (m.amAvg || m.pmAvg) {
    const renderWindow = (w: BpAverage | null, title: string, windowDesc: string) => {
      if (!w) {
        return `<div class="bp-ampm-card"><div class="bp-ampm-head"><span class="bp-ampm-k">${esc(title)}</span></div><div class="bp-ampm-v">Not recorded</div><p class="bp-ampm-meta">${esc(windowDesc)}</p></div>`;
      }
      const cls = classifyAccAha(w.sys, w.dia);
      const badge = w.derived ? `<span class="bp-derived">codec-derived</span>` : w.viewerEstimated ? `<span class="bp-derived">viewer est.</span>` : "";
      const cleanNote = w.note
        ? w.note.replace(/\s*\(\d{2}:\d{2}\s*[–-]\s*\d{2}:\d{2}\)/g, "").replace(/\s{2,}/g, " ").trim()
        : "";
      return `<div class="bp-ampm-card">
  <div class="bp-ampm-head"><span class="bp-ampm-k">${esc(title)}</span>${badge}</div>
  <div class="bp-ampm-v">${w.sys}/${w.dia} <small style="font-size:var(--fs-sm);font-weight:500;color:var(--fg-2)">mmHg</small> <span class="bp-stage-pill bp-stage-${cls.sev}">${esc(cls.short)}</span></div>
  <p class="bp-ampm-meta">${esc(windowDesc)}${w.hr != null ? ` · Mean HR ${w.hr}/min` : ""}${cleanNote ? ` · ${esc(cleanNote)}` : ""}</p>
</div>`;
    };
    amPmCards.push(renderWindow(m.amAvg, "Morning (AM) Average", "04:00–11:59 local"));
    amPmCards.push(renderWindow(m.pmAvg, "Evening (PM) Average", "12:00–23:59 local"));
  }
  const morningDiff = m.amAvg && m.pmAvg ? m.amAvg.sys - m.pmAvg.sys : null;
  const surgeNote =
    morningDiff != null && Math.abs(morningDiff) >= 8
      ? `<p class="note">${morningDiff > 0 ? `Morning systolic averages <strong>+${morningDiff} mmHg higher</strong> than evening (AM–PM difference).` : `Evening systolic averages <strong>+${Math.abs(morningDiff)} mmHg higher</strong> than morning.`}</p>`
      : "";
  const amPmHtml = amPmCards.length
    ? `<section id="bp-ampm"><h2>Morning (AM) vs. Evening (PM) Averages</h2><div class="bp-ampm-grid">${amPmCards.join("\n")}</div>${surgeNote}</section>`
    : "";

  // SVG trend chart
  const chartHtml = `<section id="bp-trend"><h2>Blood Pressure Trend</h2>${buildTrendSvg(m.readings, m.goal, m.overall)}</section>`;

  // Readings table (newest first)
  const descReadings = [...m.readings].reverse();
  const renderRow = (r: BpReading) => {
    const cls = classifyAccAha(r.sys, r.dia);
    const contextBits = [r.arm, r.position, r.cuff ? `${r.cuff} cuff` : ""].filter(Boolean).join(" · ");
    const pulseHtml =
      r.hr != null
        ? `<span class="mono">${r.hr} /min</span>${r.irregularPulse ? ` <span class="bp-irreg">⚠ Irregular</span>` : ""}`
        : r.irregularPulse
          ? `<span class="bp-irreg">⚠ Irregular</span>`
          : "Not recorded";
    return `<tr>
  <th scope="row" class="mono">${esc(r.dateYmd || "Not recorded")}${r.timeHm ? ` ${esc(r.timeHm)}` : ""}<span class="bp-period-tag">${r.period}</span></th>
  <td data-label="BP (mmHg)"><span class="bp-val">${r.sys}/${r.dia}</span> <span class="bp-badge bp-stage-${cls.sev}">${esc(cls.short)}</span></td>
  <td data-label="Pulse">${pulseHtml}</td>
  <td data-label="Arm &amp; Technique">${contextBits ? esc(contextBits) : "Not recorded"}</td>
  <td data-label="Note">${r.note ? esc(r.note) : "—"}</td>
</tr>`;
  };

  const recentLimit = 30;
  const primaryRows = descReadings.slice(0, recentLimit).map(renderRow).join("\n");
  const olderRows = descReadings.slice(recentLimit).map(renderRow).join("\n");

  const tableHtml = `<section id="bp-readings">
<h2>Recorded Readings (${intFmt.format(m.readings.length)})</h2>
<div class="tablewrap stacks"><table>
<thead><tr><th>Date &amp; Time</th><th>BP (mmHg)</th><th>Pulse</th><th>Arm &amp; Technique</th><th>Note</th></tr></thead>
<tbody>${primaryRows || `<tr><th scope="row">Not recorded</th><td data-label="BP (mmHg)">—</td><td data-label="Pulse">—</td><td data-label="Arm &amp; Technique">—</td><td data-label="Note">No BP readings in Bundle</td></tr>`}</tbody>
</table></div>
${
  olderRows
    ? `<details><summary>Show ${intFmt.format(descReadings.length - recentLimit)} earlier readings (${esc(fmtDateRange(descReadings[descReadings.length - 1].dateYmd, descReadings[recentLimit].dateYmd))})</summary>
<div class="tablewrap stacks"><table>
<thead><tr><th>Date &amp; Time</th><th>BP (mmHg)</th><th>Pulse</th><th>Arm &amp; Technique</th><th>Note</th></tr></thead>
<tbody>${olderRows}</tbody>
</table></div></details>`
    : ""
}
</section>`;

  // Additional unmapped observations (never silently drop!)
  const unmappedHtml =
    m.unmapped.length > 0
      ? `<section id="bp-other"><h2>Additional Observations (${m.unmapped.length})</h2><div class="tablewrap stacks"><table>
<thead><tr><th>Observation</th><th>Code</th><th>Value</th><th>Date</th></tr></thead>
<tbody>${m.unmapped
          .map(
            (u) =>
              `<tr><th scope="row">${esc(u.label)}</th><td data-label="Code" class="mono">${esc(u.code || "—")}</td><td data-label="Value">${esc(u.value)}</td><td data-label="Date" class="mono">${esc(u.date || "Not recorded")}</td></tr>`,
          )
          .join("\n")}</tbody>
</table></div></section>`
      : "";

  // Device & Provenance facts
  const facts: string[] = [];
  if (m.device) {
    const devLine = [m.device.name, m.device.manufacturer && !m.device.name.includes(m.device.manufacturer) ? m.device.manufacturer : "", m.device.model ? `Model ${m.device.model}` : ""]
      .filter(Boolean)
      .join(" · ");
    facts.push(`<div><dt>BP Monitor</dt><dd>${esc(devLine || "Recorded device")}</dd></div>`);
    if (m.device.serial) facts.push(`<div><dt>Serial Number</dt><dd class="mono">${esc(m.device.serial)}</dd></div>`);
    if (m.device.udi) facts.push(`<div><dt>UDI</dt><dd class="mono">${esc(m.device.udi)}</dd></div>`);
  } else {
    facts.push(`<div><dt>BP Monitor</dt><dd>Not recorded</dd></div>`);
  }
  if (m.overall?.note) {
    facts.push(`<div><dt>Summary Span</dt><dd>${esc(m.overall.note)}</dd></div>`);
  }
  facts.push(
    `<div><dt>Guideline &amp; Provenance</dt><dd>${
      m.derivedResourceCount > 0
        ? `ACC/AHA 2017 blood pressure staging and window averages tagged <code class="mono">codec-derived</code> (${m.derivedResourceCount} summary resources computed deterministically from raw readings).`
        : m.overall?.viewerEstimated || m.stageViewerEstimated
          ? `Averages and ACC/AHA 2017 category are viewer-computed estimates from individual readings (non-diagnostic).`
          : `Directly recorded FHIR R4 blood pressure Observations.`
    }</dd></div>`,
  );

  const factsHtml = `<section id="bp-provenance"><h2>Device &amp; Provenance</h2><dl class="facts">${facts.join("\n")}</dl></section>`;

  const html = `${STYLE}\n${headerHtml}\n${alertsHtml}\n${kpiHtml}\n${amPmHtml}\n${chartHtml}\n${tableHtml}\n${unmappedHtml}\n${factsHtml}`;

  return {
    html,
    hasDayPanel: false,
    shareCaption: {
      caption: `Home BP Log${m.overall ? ` — Avg ${m.overall.sys}/${m.overall.dia} mmHg (${st.label})` : ""}`,
      filename: "bp-smbp-qr.png",
    },
    downloadName: "bp-smbp.fhir.json",
  };
};

export const bpSmbpPlugin: ViewerPlugin = {
  id: "bp-smbp",
  label: "Home Blood Pressure (SMBP)",
  canRender: scoreBpSmbp,
  render: renderBpSmbp,
};
