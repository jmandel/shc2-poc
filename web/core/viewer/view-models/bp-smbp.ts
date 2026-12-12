/**
 * web/core/viewer/view-models/bp-smbp.ts — Pure FHIR R4 Home Blood Pressure / SMBP ViewModel.
 *
 * 100% pure TypeScript — zero React, zero DOM, zero HTML strings, zero Node APIs.
 */
import { summaryProjection, type SourceGroup } from "../display-projection.ts";
import {
  bundleResources,
  ccLabel,
  codingsOf,
  computeAge,
  extractNotes,
  findComponentConcept,
  findComponentQuantity,
  fmtDateRange,
  formatObsValue,
  formatPersonName,
  isCodecDerived,
  isFiniteNum,
  profilesOf,
} from "../fhir-helpers.ts";

export type BpStageCode =
  | "hypertensive-crisis"
  | "stage-2-hypertension"
  | "stage-1-hypertension"
  | "elevated"
  | "normal";

export type BpSeverity = "crisis" | "stage2" | "stage1" | "elev" | "normal" | "unk";

export interface BpAverage {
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

export interface BpReading {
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

export interface BpGoal {
  sysMax: number | null;
  diaMax: number | null;
  description: string;
}

export interface BpDevice {
  name: string;
  manufacturer: string;
  model: string;
  serial: string;
  udi: string;
}

export interface UnmappedObs {
  label: string;
  code: string;
  value: string;
  date: string;
}

export interface BpStageInfo {
  label: string;
  sev: BpSeverity;
  icon: string;
}

export interface BpSmbpViewModel {
  sourceGroups: SourceGroup[];
  patientName: string;
  birthDate: string;
  gender: string;
  age: number | null;
  firstDate: string;
  lastDate: string;
  spanText: string;
  device: BpDevice | null;
  deviceLine: string;
  goal: BpGoal | null;
  overall: BpAverage | null;
  recent7d: BpAverage | null;
  amAvg: BpAverage | null;
  pmAvg: BpAverage | null;
  stageCode: BpStageCode | null;
  stageLabel: string;
  stage: BpStageInfo;
  stageDerived: boolean;
  stageViewerEstimated: boolean;
  readings: BpReading[];
  unmapped: UnmappedObs[];
  derivedResourceCount: number;
  provenanceTag: string;
  distinctDays: number;
  crisisReadings: BpReading[];
  stage2Readings: BpReading[];
  irregReadings: BpReading[];
  atGoalCount: number | null;
  atGoalPct: number | null;
  morningDiff: number | null;
  title: string;
}

/* ---------- Pure FHIR scoring (zero codec coupling) ---------- */

/**
 * Pure FHIR Bundle scorer for Home Blood Pressure / SMBP logs.
 * - 100: explicit BP profile, `CodeSystem/bp-smbp`, or LOINC `96607-7` average BP panel.
 * - 85: >= 2 LOINC `85354-9`/`55284-4` BP panel Observations, OR 1 BP panel paired with a
 *   BP monitor Device (`11073:10101#528391`) or BP target Goal (when not a bare IPS vital).
 * - 0: unrelated Bundles (including IPS Bundles with a single routine BP vital).
 */
export function scoreBpSmbp(bundle: any): number {
  if (profilesOf(bundle).some((p) => /StructureDefinition\/shc2-bp-smbp-bundle/i.test(p))) return 100;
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
      if (
        profilesOf(r).some((p) =>
          /StructureDefinition\/(shc2-bp-smbp|bp|smbp|blood-pressure|self-measured-bp|average-smbp)/i.test(p),
        )
      ) {
        return 100;
      }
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

/* ---------- Clinical Classification Helpers ---------- */

function parseLocalTimestamp(iso: string): {
  dateYmd: string;
  timeHm: string;
  epochMin: number;
  todMin: number;
  period: "AM" | "PM" | "Night";
} {
  const m = /^(\d{4}-\d{2}-\d{2})(?:T(\d{2}):(\d{2}))?/.exec(iso);
  if (!m) {
    return { dateYmd: iso.slice(0, 10), timeHm: "", epochMin: 0, todMin: 0, period: "AM" };
  }
  const dateYmd = m[1]!;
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

export function classifyAccAha(
  sys: number,
  dia: number,
): { code: BpStageCode; label: string; short: string; sev: "crisis" | "stage2" | "stage1" | "elev" | "normal" } {
  if (sys >= 180 || dia >= 120) {
    return { code: "hypertensive-crisis", label: "Hypertensive Crisis", short: "Crisis", sev: "crisis" };
  }
  if (sys >= 140 || dia >= 90) {
    return { code: "stage-2-hypertension", label: "Stage 2 Hypertension", short: "Stage 2", sev: "stage2" };
  }
  if (sys >= 130 || dia >= 80) {
    return { code: "stage-1-hypertension", label: "Stage 1 Hypertension", short: "Stage 1", sev: "stage1" };
  }
  if (sys >= 120 && dia < 80) {
    return { code: "elevated", label: "Elevated", short: "Elevated", sev: "elev" };
  }
  return { code: "normal", label: "Normal", short: "Normal", sev: "normal" };
}

export function stageMeta(code: BpStageCode | null, fallbackLabel?: string): BpStageInfo {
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
    start: readings[0]!.iso,
    end: readings[n - 1]!.iso,
    note: `${n} reading${n === 1 ? "" : "s"}`,
    derived: false,
    viewerEstimated: true,
  };
}

/* ---------- Bundle Extraction ---------- */

export function extractBpSmbpViewModel(bundle: any): BpSmbpViewModel {
  const { resources, patient, groups } = summaryProjection(bundle);
  const patientName = patient ? formatPersonName(patient) : "";
  const birthDate = String(patient?.birthDate ?? "");
  const gender = String(patient?.gender ?? "");
  let device: BpDevice | null = null;
  let goal: BpGoal | null = null;

  let overall: BpAverage | null = null;
  let recent7d: BpAverage | null = null;
  let amAvg: BpAverage | null = null;
  let pmAvg: BpAverage | null = null;
  let stageCode: BpStageCode | null = null;
  let stageLabel = "";
  let stageDerived = false;
  const derivedResourceCount = groups.reduce((n, g) => n + g.derived, 0);

  const readings: BpReading[] = [];
  const unmapped: UnmappedObs[] = [];

  for (const r of resources) {
    if (r.resourceType === "Device" && !device) {
      const udi0 = Array.isArray(r.udiCarrier) ? r.udiCarrier[0] : null;
      device = {
        name: String(
          r.deviceName?.[0]?.name || r.modelNumber || r.type?.text || r.type?.coding?.[0]?.display || "",
        ),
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
        if (isFiniteNum(val)) {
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
        const sys = findComponentQuantity(r, ["8480-6", "96608-5"])?.value ?? null;
        const dia = findComponentQuantity(r, ["8462-4", "96609-3"])?.value ?? null;
        if (sys != null && dia != null) {
          const hr = findComponentQuantity(r, ["8867-4"])?.value ?? null;
          const base = {
            sys: Math.round(sys),
            dia: Math.round(dia),
            hr: hr != null ? Math.round(hr) : null,
            start: String(r.effectivePeriod?.start ?? r.effectiveDateTime ?? ""),
            end: String(r.effectivePeriod?.end ?? ""),
            note: extractNotes(r).join(" · "),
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
        const sys = findComponentQuantity(r, ["8480-6"])?.value ?? null;
        const dia = findComponentQuantity(r, ["8462-4"])?.value ?? null;
        if (sys != null && dia != null) {
          const iso = String(r.effectiveDateTime ?? "");
          const ts = parseLocalTimestamp(iso);
          const armRaw = ccLabel(r.bodySite);
          const armShort = /left/i.test(armRaw) ? "Left arm" : /right/i.test(armRaw) ? "Right arm" : armRaw;
          const posRaw = findComponentConcept(r, ["8361-8"]);
          const posShort = /sit/i.test(posRaw)
            ? "Sitting"
            : /ortho|stand/i.test(posRaw)
              ? "Standing"
              : /supine|lying/i.test(posRaw)
                ? "Supine"
                : posRaw;
          const hrQty = findComponentQuantity(r, ["8867-4"]);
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
            hr: hrQty != null ? Math.round(hrQty.value) : null,
            arm: armShort,
            position: posShort,
            cuff: findComponentConcept(r, ["8358-4"]),
            irregularPulse: hasIrregularPulse(r),
            note: extractNotes(r).join(" · "),
          });
        }
      } else {
        const c0 = codes[0];
        unmapped.push({
          label: ccLabel(r.code, "Observation"),
          code: c0 ? `${c0.system ? c0.system.split("/").pop() + ":" : ""}${c0.code}` : "",
          value: formatObsValue(r) || "—",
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
    const lastDay = Math.floor(readings[readings.length - 1]!.epochMin / 1440);
    const firstDay = Math.floor(readings[0]!.epochMin / 1440);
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

  const lastDate = readings[readings.length - 1]?.dateYmd || overall?.end?.slice(0, 10) || "";
  const firstDate = readings[0]?.dateYmd || overall?.start?.slice(0, 10) || "";
  const age = computeAge(birthDate, lastDate);
  const stage = stageMeta(stageCode, stageLabel);

  const distinctDays = new Set(readings.map((r) => r.dateYmd).filter(Boolean)).size;
  const crisisReadings = readings.filter((r) => r.sys >= 180 || r.dia >= 120);
  const stage2Readings = readings.filter((r) => r.sys >= 140 || r.dia >= 90);
  const irregReadings = readings.filter((r) => r.irregularPulse);
  const atGoalCount =
    goal && (goal.sysMax != null || goal.diaMax != null)
      ? readings.filter(
          (r) =>
            (goal!.sysMax == null || r.sys < goal!.sysMax) &&
            (goal!.diaMax == null || r.dia < goal!.diaMax),
        ).length
      : null;
  const atGoalPct =
    atGoalCount != null && readings.length > 0 ? Math.round((atGoalCount / readings.length) * 100) : null;

  const provenanceTag =
    derivedResourceCount > 0
      ? `${derivedResourceCount} codec-derived summar${derivedResourceCount === 1 ? "y" : "ies"}`
      : overall?.viewerEstimated
        ? "Viewer-estimated averages"
        : "";

  const deviceLine = device
    ? [
        device.name,
        device.manufacturer && !device.name.includes(device.manufacturer) ? device.manufacturer : "",
        device.model ? `Model ${device.model}` : "",
      ]
        .filter(Boolean)
        .join(" · ") || "Recorded device"
    : "Not recorded";

  return {
    sourceGroups: groups,
    patientName,
    birthDate,
    gender,
    age,
    firstDate,
    lastDate,
    spanText: firstDate ? fmtDateRange(firstDate, lastDate) : "",
    device,
    deviceLine,
    goal,
    overall,
    recent7d,
    amAvg,
    pmAvg,
    stageCode,
    stageLabel,
    stage,
    stageDerived,
    stageViewerEstimated,
    readings,
    unmapped,
    derivedResourceCount,
    provenanceTag,
    distinctDays,
    crisisReadings,
    stage2Readings,
    irregReadings,
    atGoalCount,
    atGoalPct,
    morningDiff: amAvg && pmAvg ? amAvg.sys - pmAvg.sys : null,
    title: `Home Blood Pressure Log${patientName ? ` — ${patientName}` : ""}`,
  };
}
