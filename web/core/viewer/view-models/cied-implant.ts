/**
 * web/core/viewer/view-models/cied-implant.ts — Pure FHIR R4 CIED Implant Wallet Card ViewModel.
 *
 * 100% pure TypeScript — zero React, zero DOM, zero HTML strings, zero Node APIs.
 */
import {
  bundleResources,
  ccLabel,
  codingsOf,
  computeAge,
  extractNotes,
  extractPhone,
  findComponentConcept,
  findComponentQuantity,
  formatObsValue,
  formatPersonName,
  profilesOf,
  safeTelHref,
} from "../fhir-helpers.ts";

export type MriStatus = "safe" | "conditional" | "unsafe" | "unknown";

export interface GeneratorInfo {
  ref: string;
  typeLabel: string;
  typeCode: string;
  manufacturer: string;
  model: string;
  serial: string;
  udiDi: string;
  udiHrf: string;
  status: string;
  implantDate: string;
  implantSite: string;
  mriStatusRaw: MriStatus | null;
}

export interface LeadInfo {
  ref: string;
  id: string;
  chamber: string;
  chamberKey: string;
  leadType: string;
  status: string;
  fhirStatus: string;
  manufacturer: string;
  model: string;
  serial: string;
  implantDate: string;
  polarity: string;
  impedanceOhm: number | null;
  thresholdV: number | null;
  sensingMv: number | null;
}

export interface MriInfo {
  status: MriStatus;
  display: string;
  maxFieldT: number | null;
  wholeBodyAllowed: boolean | null;
  maxSarWkg: number | null;
  mriModeRequired: boolean | null;
  abandonedLeadsPresent: boolean | null;
  note: string;
  date: string;
}

export interface SettingsInfo {
  mode: string;
  lowerRate: number | null;
  upperTrackRate: number | null;
  upperSensorRate: number | null;
  vtZoneBpm: number | null;
  vfZoneBpm: number | null;
  magnetResponse: string;
  date: string;
}

export interface BatteryInfo {
  statusCode: string;
  statusLabel: string;
  remainingPct: number | null;
  longevityYears: number | null;
  atBurdenPct: number | null;
  recentShocks: number | null;
  date: string;
}

export interface UnmappedItem {
  label: string;
  code: string;
  value: string;
}

export interface CiedImplantViewModel {
  patientName: string;
  birthDate: string;
  gender: string;
  age: number | null;
  generator: GeneratorInfo | null;
  leads: LeadInfo[];
  activeLeads: LeadInfo[];
  abandonedLeads: LeadInfo[];
  mri: MriInfo | null;
  mriState: MriStatus;
  mriHeadTag: string;
  mriTitle: string;
  settings: SettingsInfo | null;
  pacemakerDependent: boolean | null;
  battery: BatteryInfo | null;
  orgName: string;
  practitionerName: string;
  practitionerPhone: string;
  practitionerTelHref: string;
  lastDate: string;
  unmapped: UnmappedItem[];
  tags: string[];
  title: string;
}

/* ---------- Pure FHIR scoring (zero codec coupling) ---------- */

const CIED_GEN_SNOMED = new Set([
  "14106009",
  "72506001",
  "704707009",
  "704708004",
  "1204291003",
  "1236894001",
  "470646006",
  "424921004",
]);
const CIED_LEAD_SNOMED = new Set(["360129009", "705939002", "704725002"]);
const CIED_MDC_OBS_CODES = new Set(["730752", "721280", "lead-channel-measurements"]);
const CIED_MDC_PROP_CODES = new Set(["720901", "720966", "720970", "720964", "720965"]);

/**
 * Pure FHIR Bundle scorer for CIED (Pacemaker / ICD / CRT-D) Implant Wallet Cards.
 * Carefully excludes bare IPS Device mentions (e.g. a Device with SNOMED 14106009 and no
 * CIED properties, MRI safety Observation, or MDC IDC observations).
 */
export function scoreCiedImplant(bundle: any): number {
  if (profilesOf(bundle).some((p) => p.includes("shc2-cied-implant-bundle"))) return 100;
  const resources = bundleResources(bundle);
  if (resources.length === 0) return 0;

  let hasUsCoreImplantCied = false;
  let hasCiedDevice = false;
  let hasMdcProp = false;
  let hasMriProp = false;
  let hasMriObs = false;
  let hasMdcObs = false;
  let hasPmDepObs = false;

  for (const r of resources) {
    if (r.resourceType === "Device") {
      const tCodes = codingsOf(r.type).map((c) => c.code);
      const isCiedType = tCodes.some((c) => CIED_GEN_SNOMED.has(c) || CIED_LEAD_SNOMED.has(c));
      if (
        isCiedType ||
        profilesOf(r).some((p) => p.includes("shc2-cied-implant-generator") || p.includes("shc2-cied-implant-lead"))
      ) {
        hasCiedDevice = true;
        if (
          profilesOf(r).some(
            (p) =>
              p.includes("us-core-implantable-device") ||
              p.includes("shc2-cied-implant-generator") ||
              p.includes("shc2-cied-implant-lead"),
          )
        ) {
          hasUsCoreImplantCied = true;
        }
      }
      const props = Array.isArray(r.property) ? r.property : [];
      for (const p of props) {
        const pCodes = codingsOf(p?.type);
        if (pCodes.some((c) => CIED_MDC_PROP_CODES.has(c.code))) hasMdcProp = true;
        if (pCodes.some((c) => c.code === "mri-safety-status" || c.code === "75529-8")) hasMriProp = true;
      }
    } else if (r.resourceType === "Observation") {
      const oCodes = codingsOf(r.code);
      if (oCodes.some((c) => c.code === "mri-safety-status" || c.code === "75529-8")) hasMriObs = true;
      if (oCodes.some((c) => CIED_MDC_OBS_CODES.has(c.code))) hasMdcObs = true;
      if (oCodes.some((c) => c.code === "pacemaker-dependent")) hasPmDepObs = true;
    }
  }

  if (hasUsCoreImplantCied && (hasMdcProp || hasMdcObs || hasMriObs || hasMriProp)) return 100;
  if (hasMdcObs || hasMriObs) return 85;
  if (hasCiedDevice && (hasMdcProp || hasMriProp || hasPmDepObs)) return 85;
  return 0;
}

/* ---------- Helpers ---------- */

function parseMriStatus(cc: any): { status: MriStatus; display: string } {
  const codes = codingsOf(cc);
  const txt = String(cc?.text ?? codes[0]?.display ?? "").toLowerCase();
  if (codes.some((c) => c.code === "mr-unsafe" || c.code === "C106047") || txt.includes("unsafe")) {
    return { status: "unsafe", display: "MR Unsafe" };
  }
  if (codes.some((c) => c.code === "mr-conditional" || c.code === "C106046") || txt.includes("conditional")) {
    return { status: "conditional", display: "MR Conditional" };
  }
  if (codes.some((c) => c.code === "mr-safe" || c.code === "C106045") || txt === "mr safe" || txt === "mr-safe") {
    return { status: "safe", display: "MR Safe" };
  }
  return { status: "unknown", display: "MRI Safety Information Unknown" };
}

function findDevProp(dev: any, codes: string[], textHint?: string): any {
  const props = Array.isArray(dev?.property) ? dev.property : [];
  return props.find((p: any) => {
    const pc = codingsOf(p?.type);
    if (pc.some((c) => codes.includes(c.code))) return true;
    if (textHint && String(p?.type?.text ?? "").toLowerCase().includes(textHint)) return true;
    return false;
  });
}

function propText(prop: any): string {
  const vc = Array.isArray(prop?.valueCode) ? prop.valueCode[0] : null;
  return ccLabel(vc);
}

export function humanizeSlug(s: string): string {
  if (!s) return "";
  const map: Record<string, string> = {
    "left-pectoral": "Left pectoral",
    "right-pectoral": "Right pectoral",
    "left-axillary": "Left axillary (S-ICD)",
    abdominal: "Abdominal",
    "intracardiac-rv": "Intracardiac (RV)",
    "pacing-sensing": "Pacing & Sensing",
    "sensing-only": "Sensing Only",
    defibrillation: "Defibrillation (High-Voltage)",
    "integrated-bipolar": "Integrated bipolar",
    "true-bipolar": "True bipolar",
    bipolar: "Bipolar",
    unipolar: "Unipolar",
    quadripolar: "Quadripolar",
    "async-pacing": "Asynchronous pacing (magnet)",
    "tachy-off": "Tachy therapy suspended (magnet)",
    "monitor-only": "Monitor only",
    off: "Off",
    active: "Active",
    abandoned: "Abandoned",
    capped: "Capped",
    extracted: "Extracted",
  };
  return map[s.toLowerCase()] ?? s;
}

/* ---------- Main Extractor ---------- */

export function extractCiedImplantViewModel(bundle: any): CiedImplantViewModel {
  const entries: any[] = Array.isArray(bundle?.entry) ? bundle.entry : [];

  let patientName = "";
  let birthDate = "";
  let gender = "";
  let orgName = "";
  let practitionerName = "";
  let practitionerPhone = "";

  const devices: { ref: string; res: any }[] = [];
  const observations: any[] = [];

  for (const e of entries) {
    const r = e?.resource;
    if (!r || typeof r !== "object") continue;
    const ref = String(e.fullUrl ?? (r.id ? `${r.resourceType}/${r.id}` : ""));

    if (r.resourceType === "Patient") {
      if (!patientName) patientName = formatPersonName(r);
      if (!birthDate && r.birthDate) birthDate = String(r.birthDate);
      if (!gender && r.gender) gender = String(r.gender);
    } else if (r.resourceType === "Organization") {
      if (!orgName && r.name) orgName = String(r.name);
    } else if (r.resourceType === "Practitioner") {
      if (!practitionerName) practitionerName = formatPersonName(r);
      if (!practitionerPhone) practitionerPhone = extractPhone(r);
    } else if (r.resourceType === "Device") {
      devices.push({ ref, res: r });
    } else if (r.resourceType === "Observation") {
      observations.push(r);
    }
  }

  let generator: GeneratorInfo | null = null;
  const leads: LeadInfo[] = [];

  for (const { ref, res } of devices) {
    const tCodes = codingsOf(res.type);
    const isLead =
      Boolean(res.parent?.reference) ||
      profilesOf(res).some((p) => p.includes("shc2-cied-implant-lead")) ||
      tCodes.some((c) => CIED_LEAD_SNOMED.has(c.code)) ||
      Boolean(findDevProp(res, ["720966", "720970"], "chamber"));

    if (!isLead && !generator) {
      const udi0 = Array.isArray(res.udiCarrier) ? res.udiCarrier[0] : null;
      const mriProp = findDevProp(res, ["mri-safety-status"], "mri");
      const mriVc = Array.isArray(mriProp?.valueCode) ? mriProp.valueCode[0] : null;
      generator = {
        ref,
        typeLabel: String(res.type?.text || tCodes[0]?.display || "Cardiac Implantable Device"),
        typeCode: tCodes[0]?.code ?? "",
        manufacturer: String(res.manufacturer ?? ""),
        model: String(res.modelNumber ?? ""),
        serial: String(res.serialNumber ?? ""),
        udiDi: String(udi0?.deviceIdentifier ?? ""),
        udiHrf: String(udi0?.carrierHRF ?? ""),
        status: String(res.status ?? ""),
        implantDate: propText(findDevProp(res, ["720901"], "implant date")),
        implantSite: humanizeSlug(propText(findDevProp(res, ["363698007"], "implant site"))),
        mriStatusRaw: mriVc ? parseMriStatus(mriVc).status : null,
      };
    } else {
      const chamberRaw = propText(findDevProp(res, ["720966"], "chamber"));
      const chamberKey = chamberRaw.toLowerCase();
      const leadStatusRaw = propText(findDevProp(res, ["720970"], "lead status")) || String(res.status ?? "");
      leads.push({
        ref,
        id: String(res.id ?? ""),
        chamber: chamberRaw || "Not recorded",
        chamberKey,
        leadType: humanizeSlug(String(res.type?.text || tCodes[0]?.display || "Lead")),
        status: leadStatusRaw.toLowerCase(),
        fhirStatus: String(res.status ?? ""),
        manufacturer: String(res.manufacturer ?? ""),
        model: String(res.modelNumber ?? ""),
        serial: String(res.serialNumber ?? ""),
        implantDate: propText(findDevProp(res, ["720964"], "implant date")),
        polarity: humanizeSlug(propText(findDevProp(res, ["720965"], "polarity"))),
        impedanceOhm: null,
        thresholdV: null,
        sensingMv: null,
      });
    }
  }

  let mri: MriInfo | null = null;
  let settings: SettingsInfo | null = null;
  let pacemakerDependent: boolean | null = null;
  let battery: BatteryInfo | null = null;
  const unmapped: UnmappedItem[] = [];
  const leadByRef = new Map<string, LeadInfo>();
  for (const l of leads) {
    if (l.ref) leadByRef.set(l.ref, l);
    if (l.id) leadByRef.set(`Device/${l.id}`, l);
  }

  for (const obs of observations) {
    const codes = codingsOf(obs.code);
    const comps: any[] = Array.isArray(obs.component) ? obs.component : [];
    const obsDate = String(obs.effectiveDateTime ?? "");

    if (codes.some((c) => c.code === "mri-safety-status" || c.code === "75529-8")) {
      const parsed = parseMriStatus(obs.valueCodeableConcept);
      let maxFieldT: number | null = null;
      let wholeBodyAllowed: boolean | null = null;
      let maxSarWkg: number | null = null;
      let mriModeRequired: boolean | null = null;
      let abandonedLeadsPresent: boolean | null = null;
      for (const c of comps) {
        const cc = codingsOf(c?.code).map((x) => x.code);
        const ct = String(c?.code?.text ?? "").toLowerCase();
        if (
          (cc.includes("mri-max-static-field") || ct.includes("field strength")) &&
          typeof c?.valueQuantity?.value === "number"
        ) {
          maxFieldT = c.valueQuantity.value;
        } else if (
          (cc.includes("mri-max-whole-body-sar") || (ct.includes("whole-body") && ct.includes("sar"))) &&
          typeof c?.valueQuantity?.value === "number"
        ) {
          maxSarWkg = c.valueQuantity.value;
        } else if (
          (cc.includes("mri-whole-body-allowed") || ct.includes("whole-body")) &&
          typeof c?.valueBoolean === "boolean"
        ) {
          wholeBodyAllowed = c.valueBoolean;
        } else if (
          (cc.includes("mri-mode-required") || (ct.includes("mri") && ct.includes("mode"))) &&
          typeof c?.valueBoolean === "boolean"
        ) {
          mriModeRequired = c.valueBoolean;
        } else if (
          (cc.includes("mri-abandoned-leads-present") || ct.includes("abandoned")) &&
          typeof c?.valueBoolean === "boolean"
        ) {
          abandonedLeadsPresent = c.valueBoolean;
        }
      }
      mri = {
        status: parsed.status,
        display: parsed.display,
        maxFieldT,
        wholeBodyAllowed,
        maxSarWkg,
        mriModeRequired,
        abandonedLeadsPresent,
        note: extractNotes(obs).join(" · "),
        date: obsDate,
      };
    } else if (codes.some((c) => c.code === "730752")) {
      settings = {
        mode: ccLabel(obs.valueCodeableConcept),
        lowerRate: findComponentQuantity(obs, "730880")?.value ?? null,
        upperTrackRate: findComponentQuantity(obs, "731136")?.value ?? null,
        upperSensorRate: findComponentQuantity(obs, "731200")?.value ?? null,
        vtZoneBpm: findComponentQuantity(obs, "vt-detection-zone-rate")?.value ?? null,
        vfZoneBpm: findComponentQuantity(obs, "vf-detection-zone-rate")?.value ?? null,
        magnetResponse: humanizeSlug(findComponentConcept(obs, "729472")),
        date: obsDate,
      };
    } else if (codes.some((c) => c.code === "pacemaker-dependent")) {
      if (typeof obs.valueBoolean === "boolean") pacemakerDependent = obs.valueBoolean;
    } else if (codes.some((c) => c.code === "721280")) {
      const vc0 = codingsOf(obs.valueCodeableConcept)[0];
      const rawCode = String(vc0?.code || obs.valueCodeableConcept?.text || "").toUpperCase();
      const statusCode =
        rawCode === "754113" || rawCode === "BOS" || rawCode === "OK"
          ? "BOS"
          : rawCode === "754115" || rawCode === "RRT" || rawCode === "ERI"
            ? "ERI"
            : rawCode === "754114" || rawCode === "EOS" || rawCode === "EOL"
              ? "EOL"
              : rawCode || "OK";
      const statusLabel =
        statusCode === "BOS"
          ? "BOS (OK)"
          : statusCode === "ERI"
            ? "ERI (Elective Replacement)"
            : statusCode === "EOL"
              ? "EOL (End of Life)"
              : ccLabel(obs.valueCodeableConcept, "Recorded");
      battery = {
        statusCode,
        statusLabel,
        remainingPct: findComponentQuantity(obs, "721536")?.value ?? null,
        longevityYears: findComponentQuantity(obs, "721472")?.value ?? null,
        atBurdenPct: findComponentQuantity(obs, "737696")?.value ?? null,
        recentShocks: findComponentQuantity(obs, "737824")?.value ?? null,
        date: obsDate,
      };
    } else if (codes.some((c) => c.code === "lead-channel-measurements")) {
      const devRef = String(obs.device?.reference ?? "");
      const bsText = ccLabel(obs.bodySite).toLowerCase();
      const target =
        (devRef && leadByRef.get(devRef)) ||
        leads.find((l) => l.status === "active" && bsText && l.chamberKey === bsText);
      const imp =
        findComponentQuantity(obs, ["lead-impedance", "722432", "722433", "722435", "722436"])?.value ?? null;
      const thr =
        findComponentQuantity(obs, ["lead-pacing-threshold", "722176", "722177", "722179", "722180"])?.value ?? null;
      const sns =
        findComponentQuantity(obs, ["lead-sensing-amplitude", "722051", "722055", "722063", "722067"])?.value ?? null;
      if (target) {
        target.impedanceOhm = imp;
        target.thresholdV = thr;
        target.sensingMv = sns;
      } else {
        const parts: string[] = [];
        if (imp != null) parts.push(`Impedance ${imp} Ω`);
        if (thr != null) parts.push(`Threshold ${thr.toFixed(2)} V`);
        if (sns != null) parts.push(`Sensing ${sns.toFixed(1)} mV`);
        const chLabel = ccLabel(obs.bodySite);
        unmapped.push({
          label: chLabel
            ? `Lead / Electrode Measurements (${chLabel})`
            : ccLabel(obs.code, "Lead / Electrode Measurements"),
          code: "MDC_IDC_MSMT_LEADCHNL",
          value: parts.join(" · ") || "—",
        });
      }
    } else {
      const c0 = codes[0];
      unmapped.push({
        label: ccLabel(obs.code, "Observation"),
        code: c0 ? c0.code : "",
        value: formatObsValue(obs) || "—",
      });
    }
  }

  // Fallback MRI info from generator Device.property if MRI Observation absent
  if (!mri && generator?.mriStatusRaw) {
    mri = {
      status: generator.mriStatusRaw,
      display:
        generator.mriStatusRaw === "unsafe"
          ? "MR Unsafe"
          : generator.mriStatusRaw === "conditional"
            ? "MR Conditional"
            : generator.mriStatusRaw === "safe"
              ? "MR Safe"
              : "MRI Safety Information Unknown",
      maxFieldT: null,
      wholeBodyAllowed: null,
      maxSarWkg: null,
      mriModeRequired: null,
      abandonedLeadsPresent: leads.some((l) => l.status === "abandoned" || l.status === "capped") ? true : null,
      note: "",
      date: generator.implantDate,
    };
  }

  const lastDate = battery?.date || settings?.date || mri?.date || generator?.implantDate || "";
  const age = computeAge(birthDate, lastDate);
  const activeLeads = leads.filter((l) => l.status === "active");
  const abandonedLeads = leads.filter((l) => l.status === "abandoned" || l.status === "capped");

  const mriState: MriStatus = mri?.status ?? "unknown";
  const mriHeadTag =
    mriState === "unsafe"
      ? "⛔ MR UNSAFE"
      : mriState === "conditional"
        ? "⚠ MR Conditional"
        : mriState === "safe"
          ? "✓ MR Safe"
          : "⚠ MRI Status Unknown";

  const mriTitle =
    mriState === "unsafe"
      ? "⛔ MR UNSAFE — DO NOT PERFORM MRI"
      : mriState === "conditional"
        ? "⚠ MR CONDITIONAL — VERIFY SCAN CONDITIONS & PROGRAMMING MODE"
        : mriState === "safe"
          ? "✓ MR SAFE — NO KNOWN MRI HAZARDS"
          : "⚠ MRI SAFETY INFORMATION UNKNOWN — TREAT AS MR UNSAFE UNTIL VERIFIED";

  const tags = ["Cardiac Implant (CIED)", mriHeadTag, ...(settings?.mode ? [settings.mode] : [])];
  const title = `CIED Implant Wallet Card${patientName ? ` — ${patientName}` : ""}`;

  return {
    patientName,
    birthDate,
    gender,
    age,
    generator,
    leads,
    activeLeads,
    abandonedLeads,
    mri,
    mriState,
    mriHeadTag,
    mriTitle,
    settings,
    pacemakerDependent,
    battery,
    orgName,
    practitionerName,
    practitionerPhone,
    practitionerTelHref: safeTelHref(practitionerPhone),
    lastDate,
    unmapped,
    tags,
    title,
  };
}
