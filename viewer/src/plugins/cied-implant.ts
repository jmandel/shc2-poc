/**
 * cied-implant.ts — Cardiac Implantable Electronic Device (CIED) Wallet Card viewer plugin.
 *
 * Pure FHIR R4 Bundle consumer for Pacemaker / ICD / CRT-D / CRT-P / S-ICD / ILR wallet cards:
 * parses US Core Patient, generator & lead Device resources (US Core Implantable Device, SNOMED CT,
 * ISO/IEEE 11073-10101 MDC IDC properties), MRI Safety Observation, Programmed Pacing/Shock Settings
 * (MDC 730752), Pacemaker Dependence, Battery Longevity & Interrogation Summary (MDC 721280),
 * Lead Electrical Measurements, Implanting Organization, and Electrophysiologist Practitioner.
 */
import { bundleResources, codingsOf, esc, fmtDate, pluginCssFor, profilesOf } from "./shared.ts";
import type { CodecRenderer, RenderContext, RenderedView, ViewerPlugin } from "../renderers.ts";

const intFmt = new Intl.NumberFormat("en-US");

type MriStatus = "safe" | "conditional" | "unsafe" | "unknown";

interface GeneratorInfo {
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

interface LeadInfo {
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

interface MriInfo {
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

interface SettingsInfo {
  mode: string;
  lowerRate: number | null;
  upperTrackRate: number | null;
  upperSensorRate: number | null;
  vtZoneBpm: number | null;
  vfZoneBpm: number | null;
  magnetResponse: string;
  date: string;
}

interface BatteryInfo {
  statusCode: string;
  statusLabel: string;
  remainingPct: number | null;
  longevityYears: number | null;
  atBurdenPct: number | null;
  recentShocks: number | null;
  date: string;
}

interface UnmappedItem {
  label: string;
  code: string;
  value: string;
}

interface CiedModel {
  patientName: string;
  birthDate: string;
  gender: string;
  generator: GeneratorInfo | null;
  leads: LeadInfo[];
  mri: MriInfo | null;
  settings: SettingsInfo | null;
  pacemakerDependent: boolean | null;
  battery: BatteryInfo | null;
  orgName: string;
  practitionerName: string;
  practitionerPhone: string;
  lastDate: string;
  unmapped: UnmappedItem[];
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

function formatPersonName(resource: any): string {
  const n = Array.isArray(resource?.name) ? resource.name[0] : null;
  if (!n) return "";
  if (n.text) return String(n.text);
  const given = Array.isArray(n.given) ? n.given.filter(Boolean).join(" ") : "";
  const family = n.family ? String(n.family) : "";
  return [given, family].filter(Boolean).join(" ");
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

function safeTelHref(raw: string): string | null {
  const cleaned = raw.trim();
  if (!cleaned) return null;
  const candidate = `tel:${cleaned}`;
  if (!/^tel:[+\d().\s-]+$/.test(candidate)) return null;
  if (!/\d{3,}/.test(cleaned)) return null;
  return candidate;
}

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
  if (!vc) return "";
  return String(vc.text || codingsOf(vc)[0]?.display || codingsOf(vc)[0]?.code || "");
}

function humanizeSlug(s: string): string {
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

function parseBundle(bundle: any): CiedModel {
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
      if (!practitionerPhone && Array.isArray(r.telecom)) {
        const ph = r.telecom.find((t: any) => t?.system === "phone" && t?.value);
        if (ph) practitionerPhone = String(ph.value);
      }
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
        if ((cc.includes("mri-max-static-field") || ct.includes("field strength")) && typeof c?.valueQuantity?.value === "number") {
          maxFieldT = c.valueQuantity.value;
        } else if (
          (cc.includes("mri-max-whole-body-sar") || (ct.includes("whole-body") && ct.includes("sar"))) &&
          typeof c?.valueQuantity?.value === "number"
        ) {
          maxSarWkg = c.valueQuantity.value;
        } else if ((cc.includes("mri-whole-body-allowed") || ct.includes("whole-body")) && typeof c?.valueBoolean === "boolean") {
          wholeBodyAllowed = c.valueBoolean;
        } else if ((cc.includes("mri-mode-required") || (ct.includes("mri") && ct.includes("mode"))) && typeof c?.valueBoolean === "boolean") {
          mriModeRequired = c.valueBoolean;
        } else if ((cc.includes("mri-abandoned-leads-present") || ct.includes("abandoned")) && typeof c?.valueBoolean === "boolean") {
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
        note: String(obs.note?.[0]?.text ?? ""),
        date: obsDate,
      };
    } else if (codes.some((c) => c.code === "730752")) {
      const compVal = (code: string): number | null => {
        const hit = comps.find((c) => codingsOf(c?.code).some((x) => x.code === code));
        const v = hit?.valueQuantity?.value;
        return typeof v === "number" && Number.isFinite(v) ? v : null;
      };
      const magComp = comps.find((c) => codingsOf(c?.code).some((x) => x.code === "729472"));
      settings = {
        mode: String(obs.valueCodeableConcept?.text || codingsOf(obs.valueCodeableConcept)[0]?.display || ""),
        lowerRate: compVal("730880"),
        upperTrackRate: compVal("731136"),
        upperSensorRate: compVal("731200"),
        vtZoneBpm: compVal("vt-detection-zone-rate"),
        vfZoneBpm: compVal("vf-detection-zone-rate"),
        magnetResponse: humanizeSlug(String(magComp?.valueCodeableConcept?.text || codingsOf(magComp?.valueCodeableConcept)[0]?.display || "")),
        date: obsDate,
      };
    } else if (codes.some((c) => c.code === "pacemaker-dependent")) {
      if (typeof obs.valueBoolean === "boolean") pacemakerDependent = obs.valueBoolean;
    } else if (codes.some((c) => c.code === "721280")) {
      const compVal = (code: string): number | null => {
        const hit = comps.find((c) => codingsOf(c?.code).some((x) => x.code === code));
        const v = hit?.valueQuantity?.value;
        return typeof v === "number" && Number.isFinite(v) ? v : null;
      };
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
              : String(obs.valueCodeableConcept?.text || vc0?.display || "Recorded");
      battery = {
        statusCode,
        statusLabel,
        remainingPct: compVal("721536"),
        longevityYears: compVal("721472"),
        atBurdenPct: compVal("737696"),
        recentShocks: compVal("737824"),
        date: obsDate,
      };
    } else if (codes.some((c) => c.code === "lead-channel-measurements")) {
      const compVal = (targetCodes: string[]): number | null => {
        const hit = comps.find((c) => codingsOf(c?.code).some((x) => targetCodes.includes(x.code)));
        const v = hit?.valueQuantity?.value;
        return typeof v === "number" && Number.isFinite(v) ? v : null;
      };
      const devRef = String(obs.device?.reference ?? "");
      const bsText = String(obs.bodySite?.text || codingsOf(obs.bodySite)[0]?.display || "").toLowerCase();
      let target = (devRef && leadByRef.get(devRef)) || leads.find((l) => l.status === "active" && bsText && l.chamberKey === bsText);
      const imp = compVal(["lead-impedance", "722432", "722433", "722435", "722436"]);
      const thr = compVal(["lead-pacing-threshold", "722176", "722177", "722179", "722180"]);
      const sns = compVal(["lead-sensing-amplitude", "722051", "722055", "722063", "722067"]);
      if (target) {
        target.impedanceOhm = imp;
        target.thresholdV = thr;
        target.sensingMv = sns;
      } else {
        // Leadless pacemaker or unlinked chamber measurement — show explicitly!
        const parts: string[] = [];
        if (imp != null) parts.push(`Impedance ${imp} Ω`);
        if (thr != null) parts.push(`Threshold ${thr.toFixed(2)} V`);
        if (sns != null) parts.push(`Sensing ${sns.toFixed(1)} mV`);
        const chLabel = String(obs.bodySite?.text || codingsOf(obs.bodySite)[0]?.display || "");
        unmapped.push({
          label: chLabel ? `Lead / Electrode Measurements (${chLabel})` : String(obs.code?.text || "Lead / Electrode Measurements"),
          code: "MDC_IDC_MSMT_LEADCHNL",
          value: parts.join(" · ") || "—",
        });
      }
    } else {
      const c0 = codes[0];
      const val =
        obs.valueQuantity?.value != null
          ? `${obs.valueQuantity.value} ${obs.valueQuantity.unit ?? ""}`.trim()
          : obs.valueCodeableConcept?.text ||
            codingsOf(obs.valueCodeableConcept)[0]?.display ||
            obs.valueString ||
            (typeof obs.valueBoolean === "boolean" ? String(obs.valueBoolean) : "—");
      unmapped.push({
        label: String(obs.code?.text || c0?.display || "Observation"),
        code: c0 ? c0.code : "",
        value: String(val),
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

  return {
    patientName,
    birthDate,
    gender,
    generator,
    leads,
    mri,
    settings,
    pacemakerDependent,
    battery,
    orgName,
    practitionerName,
    practitionerPhone,
    lastDate,
    unmapped,
  };
}

/* ---------- Inline SVG Gauges ---------- */

function buildBatterySvg(battery: BatteryInfo): string {
  const W = 360;
  const H = 104;
  const x0 = 16;
  const barW = W - 32;
  const barY = 34;
  const barH = 22;

  const pct =
    battery.remainingPct != null
      ? Math.max(0, Math.min(100, battery.remainingPct))
      : battery.longevityYears != null
        ? Math.max(0, Math.min(100, Math.round((battery.longevityYears / 10) * 100)))
        : battery.statusCode === "EOL"
          ? 5
          : battery.statusCode === "ERI"
            ? 16
            : 75;

  const markerX = x0 + (pct / 100) * barW;
  const eolW = barW * 0.1;
  const eriW = barW * 0.15;
  const okW = barW * 0.75;

  const headline =
    battery.remainingPct != null
      ? `${battery.remainingPct}%`
      : battery.longevityYears != null
        ? `${battery.longevityYears.toFixed(1)} yrs`
        : battery.statusLabel;

  const aria = `CIED battery longevity gauge: status ${battery.statusLabel}${battery.remainingPct != null ? `, ${battery.remainingPct}% remaining` : ""}${battery.longevityYears != null ? `, estimated ${battery.longevityYears.toFixed(1)} years remaining` : ""}.`;

  return `<div class="cied-viz-card">
  <div class="cied-viz-head">
    <span class="cied-viz-title">Battery Longevity</span>
    <span class="cied-viz-val mono">${esc(battery.statusLabel)} · ${esc(headline)}</span>
  </div>
  <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(aria)}">
    <defs>
      <pattern id="cied-eol-hatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
        <rect width="6" height="6" fill="#fee2e2"/>
        <line x1="0" y1="0" x2="0" y2="6" stroke="#b91c1c" stroke-width="1.5"/>
      </pattern>
    </defs>
    <rect x="${x0}" y="${barY}" width="${eolW.toFixed(1)}" height="${barH}" fill="url(#cied-eol-hatch)" stroke="#b91c1c" stroke-width="1"/>
    <rect x="${(x0 + eolW).toFixed(1)}" y="${barY}" width="${eriW.toFixed(1)}" height="${barH}" fill="#fef3c7" stroke="#b45309" stroke-width="1"/>
    <rect x="${(x0 + eolW + eriW).toFixed(1)}" y="${barY}" width="${okW.toFixed(1)}" height="${barH}" fill="#e0f2fe" stroke="#0E6FB8" stroke-width="1"/>
    <rect x="${x0}" y="${barY}" width="${Math.max(3, markerX - x0).toFixed(1)}" height="${barH}" fill="${battery.statusCode === "EOL" ? "#b91c1c" : battery.statusCode === "ERI" ? "#d97706" : "#094D80"}" fill-opacity="0.32"/>
    <polygon points="${markerX.toFixed(1)},${barY - 2} ${(markerX - 6).toFixed(1)},${barY - 12} ${(markerX + 6).toFixed(1)},${barY - 12}" fill="#1F2933"/>
    <line x1="${markerX.toFixed(1)}" y1="${barY - 2}" x2="${markerX.toFixed(1)}" y2="${barY + barH + 4}" stroke="#1F2933" stroke-width="2.2"/>
    <text x="${(x0 + eolW / 2).toFixed(1)}" y="${barY + barH + 17}" text-anchor="middle" font-size="10" font-weight="700" fill="#991b1b" font-family="var(--font-sans, sans-serif)">EOL</text>
    <text x="${(x0 + eolW + eriW / 2).toFixed(1)}" y="${barY + barH + 17}" text-anchor="middle" font-size="10" font-weight="700" fill="#92400e" font-family="var(--font-sans, sans-serif)">ERI</text>
    <text x="${(x0 + eolW + eriW + okW / 2).toFixed(1)}" y="${barY + barH + 17}" text-anchor="middle" font-size="10" font-weight="700" fill="#094D80" font-family="var(--font-sans, sans-serif)">BOS / Normal Operating Range</text>
    <text x="${x0}" y="${H - 6}" font-size="10" fill="#4B5563" font-family="var(--font-mono, monospace)">0%</text>
    <text x="${x0 + barW}" y="${H - 6}" text-anchor="end" font-size="10" fill="#4B5563" font-family="var(--font-mono, monospace)">100%</text>
  </svg>
  <p class="cied-viz-sub">${battery.longevityYears != null ? `Est. <strong>${battery.longevityYears.toFixed(1)} yrs</strong> remaining` : "Longevity not recorded"}${battery.atBurdenPct != null ? ` · AT/AF burden <strong>${battery.atBurdenPct}%</strong>` : ""}${battery.recentShocks != null ? ` · 12m shocks: <strong>${battery.recentShocks}</strong>` : ""}</p>
</div>`;
}

function buildRateZonesSvg(settings: SettingsInfo): string {
  const W = 400;
  const H = 104;
  const x0 = 18;
  const barW = W - 36;
  const barY = 34;
  const barH = 22;
  const minBpm = 30;
  const maxBpm = Math.max(240, (settings.vfZoneBpm ?? 200) + 30);
  const xAt = (bpm: number) => x0 + (Math.max(0, Math.min(maxBpm - minBpm, bpm - minBpm)) / (maxBpm - minBpm)) * barW;

  const upper = settings.upperTrackRate ?? settings.upperSensorRate;
  let bands = `<rect x="${x0}" y="${barY}" width="${barW}" height="${barH}" fill="#f8fafc" stroke="#cbd5e1"/>`;
  const labels: string[] = [];

  if (settings.lowerRate != null) {
    const lx = xAt(settings.lowerRate);
    const ux = upper != null ? xAt(upper) : lx + 28;
    bands += `<rect x="${lx.toFixed(1)}" y="${barY}" width="${Math.max(4, ux - lx).toFixed(1)}" height="${barH}" fill="#d6eaf7" stroke="#0E6FB8" stroke-width="1.2"/>`;
    bands += `<line x1="${lx.toFixed(1)}" y1="${barY - 6}" x2="${lx.toFixed(1)}" y2="${barY + barH + 4}" stroke="#094D80" stroke-width="2"/>`;
    labels.push(`<text x="${lx.toFixed(1)}" y="${barY - 10}" text-anchor="middle" font-size="10" font-weight="700" fill="#094D80" font-family="var(--font-mono, monospace)">LRL ${settings.lowerRate}</text>`);
    if (upper != null) {
      bands += `<line x1="${ux.toFixed(1)}" y1="${barY - 6}" x2="${ux.toFixed(1)}" y2="${barY + barH + 4}" stroke="#094D80" stroke-width="1.5" stroke-dasharray="3 2"/>`;
      labels.push(`<text x="${ux.toFixed(1)}" y="${barY + barH + 17}" text-anchor="middle" font-size="10" font-weight="600" fill="#094D80" font-family="var(--font-mono, monospace)">Max ${upper}</text>`);
    }
  }

  if (settings.vtZoneBpm != null) {
    const vtx = xAt(settings.vtZoneBpm);
    const vfx = settings.vfZoneBpm != null ? xAt(settings.vfZoneBpm) : x0 + barW;
    bands += `<rect x="${vtx.toFixed(1)}" y="${barY}" width="${Math.max(4, vfx - vtx).toFixed(1)}" height="${barH}" fill="#fef3c7" stroke="#b45309" stroke-width="1.2"/>`;
    labels.push(`<text x="${((vtx + vfx) / 2).toFixed(1)}" y="${barY - 10}" text-anchor="middle" font-size="10" font-weight="700" fill="#92400e" font-family="var(--font-mono, monospace)">VT ${settings.vtZoneBpm}+</text>`);
  }

  if (settings.vfZoneBpm != null) {
    const vfx = xAt(settings.vfZoneBpm);
    const endX = x0 + barW;
    bands += `<rect x="${vfx.toFixed(1)}" y="${barY}" width="${Math.max(6, endX - vfx).toFixed(1)}" height="${barH}" fill="url(#cied-vf-hatch)" stroke="#b91c1c" stroke-width="1.3"/>`;
    labels.push(`<text x="${((vfx + endX) / 2).toFixed(1)}" y="${barY + barH + 17}" text-anchor="middle" font-size="10" font-weight="700" fill="#991b1b" font-family="var(--font-mono, monospace)">VF ${settings.vfZoneBpm}+</text>`);
  }

  const ticks = [40, 80, 120, 160, 200, 240]
    .filter((t) => t <= maxBpm)
    .map((t) => `<text x="${xAt(t).toFixed(1)}" y="${H - 5}" text-anchor="middle" font-size="9.5" fill="#64748b" font-family="var(--font-mono, monospace)">${t}</text>`)
    .join("");

  const aria = `Programmed pacing and shock zones for mode ${settings.mode || "CIED"}: lower rate ${settings.lowerRate ?? "not recorded"} bpm${upper != null ? `, upper rate ${upper} bpm` : ""}${settings.vtZoneBpm != null ? `, VT zone ${settings.vtZoneBpm} bpm` : ""}${settings.vfZoneBpm != null ? `, VF shock zone ${settings.vfZoneBpm} bpm` : ""}.`;

  return `<div class="cied-viz-card">
  <div class="cied-viz-head">
    <span class="cied-viz-title">Programmed Rates &amp; Therapy Zones (bpm)</span>
    <span class="cied-viz-val mono">${esc(settings.mode || "Not recorded")}</span>
  </div>
  <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(aria)}">
    <defs>
      <pattern id="cied-vf-hatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(-45)">
        <rect width="6" height="6" fill="#fee2e2"/>
        <line x1="0" y1="0" x2="0" y2="6" stroke="#b91c1c" stroke-width="1.4"/>
      </pattern>
    </defs>
    ${bands}
    ${labels.join("\n    ")}
    ${ticks}
  </svg>
  <p class="cied-viz-sub">Magnet response: <strong>${esc(settings.magnetResponse || "Not recorded")}</strong>${settings.upperTrackRate != null && settings.upperSensorRate != null && settings.upperTrackRate !== settings.upperSensorRate ? ` · UTR ${settings.upperTrackRate} / USR ${settings.upperSensorRate} bpm` : ""}</p>
</div>`;
}

/* ---------- Scoped Styles (.cied-*) ---------- */

const CSS = `
.cied-who { margin: 0 0 var(--space-2); font-size: var(--fs-base); color: var(--fg-2); display: flex; flex-wrap: wrap; gap: 0.2rem 1rem; }
.cied-who strong { color: var(--fg-1); }

.cied-mri-banner { margin: var(--space-3) 0; padding: var(--space-4); border-radius: var(--radius-md); border: 2px solid var(--border-strong); }
.cied-mri-unsafe { background: #fef2f2; border-color: #b91c1c; border-left: 8px double #991b1b; color: #7f1d1d; }
.cied-mri-conditional { background: #fffbeb; border-color: #d97706; border-left: 8px solid #b45309; color: #78350f; }
.cied-mri-safe { background: #ecfdf5; border-color: #059669; border-left: 8px solid #047857; color: #065f46; }
.cied-mri-unknown { background: #f8fafc; border-color: #475569; border-left: 8px dashed #334155; color: var(--fg-1); }
.cied-mri-head { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: var(--space-2); }
.cied-mri-title { margin: 0; font-size: var(--fs-lg); font-weight: 800; letter-spacing: -0.01em; }
.cied-mri-badge { display: inline-flex; align-items: center; gap: 5px; font-size: var(--fs-xs); font-weight: 800; text-transform: uppercase; letter-spacing: 0.05em; padding: 3px 10px; border-radius: var(--radius-pill); }
.cied-mri-unsafe .cied-mri-badge { background: #991b1b; color: #fff; }
.cied-mri-conditional .cied-mri-badge { background: #b45309; color: #fff; }
.cied-mri-safe .cied-mri-badge { background: #047857; color: #fff; }
.cied-mri-unknown .cied-mri-badge { background: #334155; color: #fff; }
.cied-mri-chips { display: flex; flex-wrap: wrap; gap: 0.4rem; margin-top: var(--space-3); }
.cied-chip { display: inline-flex; align-items: center; gap: 4px; font-size: var(--fs-xs); font-weight: 650; padding: 3px 9px; border-radius: var(--radius-sm); background: rgba(255,255,255,0.85); border: 1px solid rgba(0,0,0,0.16); color: var(--fg-1); }
.cied-chip-danger { background: #fee2e2; border-color: #b91c1c; color: #7f1d1d; }
.cied-mri-note { margin: var(--space-2) 0 0; font-size: var(--fs-sm); color: var(--fg-1); }

.cied-flags { display: flex; flex-direction: column; gap: var(--space-2); margin: var(--space-2) 0 var(--space-3); }
.cied-flag { padding: var(--space-2) var(--space-3); border-radius: var(--radius-sm); border: 1.5px solid #dc2626; border-left: 6px solid #b91c1c; background: #fef2f2; color: #7f1d1d; font-size: var(--fs-sm); font-weight: 700; }
.cied-flag-warn { border-color: #d97706; border-left-color: #b45309; background: #fffbeb; color: #78350f; }

.cied-viz-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 16rem), 1fr)); gap: var(--space-3); margin: var(--space-4) 0; }
.cied-viz-card { padding: var(--space-3) var(--space-4); border: 1px solid var(--border); border-radius: var(--radius-md); background: var(--surface); min-width: 0; }
.cied-viz-head { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: baseline; gap: var(--space-2); margin-bottom: var(--space-2); }
.cied-viz-title { font-size: var(--fs-sm); font-weight: 700; color: var(--fg-1); }
.cied-viz-val { font-size: var(--fs-sm); font-weight: 700; color: var(--brand-ink); }
.cied-viz-card svg { display: block; width: 100%; height: auto; }
.cied-viz-sub { margin: var(--space-2) 0 0; font-size: var(--fs-xs); color: var(--fg-2); }

.cied-gen-card { padding: var(--space-4); border: 1.5px solid var(--border-strong); border-top: 4px solid var(--brand); border-radius: var(--radius-md); background: var(--surface); margin: var(--space-3) 0; }
.cied-gen-top { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: baseline; gap: var(--space-2); margin-bottom: var(--space-3); }
.cied-gen-name { margin: 0; font-size: var(--fs-lg); font-weight: 700; color: var(--fg-1); }
.cied-gen-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 10rem), 1fr)); gap: var(--space-3); }
.cied-kv { min-width: 0; }
.cied-kv .k { display: block; font-size: var(--fs-xs); font-weight: 600; text-transform: uppercase; letter-spacing: 0.04em; color: var(--fg-3); }
.cied-kv .v { display: block; font-size: var(--fs-sm); font-weight: 600; color: var(--fg-1); overflow-wrap: anywhere; margin-top: 2px; }

.cied-st-active { display: inline-block; padding: 1px 7px; border-radius: var(--radius-pill); font-size: var(--fs-xs); font-weight: 700; background: #ecfdf5; color: #115e59; border: 1px solid #0f766e; }
.cied-st-abandoned { display: inline-block; padding: 1px 7px; border-radius: var(--radius-pill); font-size: var(--fs-xs); font-weight: 700; background: #fee2e2; color: #7f1d1d; border: 1.5px solid #b91c1c; }
.cied-st-inactive { display: inline-block; padding: 1px 7px; border-radius: var(--radius-pill); font-size: var(--fs-xs); font-weight: 700; background: var(--bg-alt); color: var(--fg-2); border: 1px solid var(--border-strong); }
.cied-tel { display: inline-flex; align-items: center; gap: 6px; padding: 5px 12px; border-radius: var(--radius-sm); background: var(--brand); color: var(--on-brand); font-weight: 650; font-size: var(--fs-sm); text-decoration: none; min-height: 2.25rem; }
.cied-tel:hover { background: var(--brand-ink); color: var(--on-brand); }
`;

/* ---------- Renderer ---------- */

export const renderCiedImplant: CodecRenderer = (ctx: RenderContext): RenderedView => {
  const m = parseBundle(ctx.bundle);
  const age = computeAge(m.birthDate, m.lastDate);
  const activeLeads = m.leads.filter((l) => l.status === "active");
  const abandonedLeads = m.leads.filter((l) => l.status === "abandoned" || l.status === "capped");

  const mriState: MriStatus = m.mri?.status ?? "unknown";
  const mriHeadTag =
    mriState === "unsafe"
      ? "⛔ MR UNSAFE"
      : mriState === "conditional"
        ? "⚠ MR Conditional"
        : mriState === "safe"
          ? "✓ MR Safe"
          : "⚠ MRI Status Unknown";

  const whoBits: string[] = [];
  if (m.patientName) whoBits.push(`<strong>${esc(m.patientName)}</strong>`);
  if (m.birthDate) whoBits.push(`DOB <span class="mono">${esc(m.birthDate)}</span>${age != null ? ` (${age}y)` : ""}`);
  if (m.gender) whoBits.push(esc(m.gender));
  if (m.lastDate) whoBits.push(`Last interrogation/implant: <span class="mono">${esc(fmtDate(m.lastDate))}</span>`);

  const headerHtml = `<header class="top">
<p class="codec-head-tags">
  <span class="tag">Cardiac Implant (CIED)</span>
  <span class="tag">${esc(mriHeadTag)}</span>
  ${m.settings?.mode ? `<span class="tag mono">${esc(m.settings.mode)}</span>` : ""}
</p>
<h1 tabindex="-1">CIED Implant Wallet Card${m.patientName ? ` — ${esc(m.patientName)}` : ""}</h1>
${whoBits.length ? `<p class="cied-who">${whoBits.join(" · ")}</p>` : ""}
<p class="meta">${esc(ctx.label)}</p>
</header>`;

  // 1. BOLD HIGH-CONTRAST MRI SAFETY BANNER (Life safety first!)
  const mriTitle =
    mriState === "unsafe"
      ? "⛔ MR UNSAFE — DO NOT PERFORM MRI"
      : mriState === "conditional"
        ? "⚠ MR CONDITIONAL — VERIFY SCAN CONDITIONS & PROGRAMMING MODE"
        : mriState === "safe"
          ? "✓ MR SAFE — NO KNOWN MRI HAZARDS"
          : "⚠ MRI SAFETY INFORMATION UNKNOWN — TREAT AS MR UNSAFE UNTIL VERIFIED";

  const mriChips: string[] = [];
  if (m.mri?.maxFieldT != null) mriChips.push(`<span class="cied-chip">Max Static Field: <strong class="mono">${m.mri.maxFieldT} T</strong></span>`);
  if (m.mri?.maxSarWkg != null) mriChips.push(`<span class="cied-chip">Max SAR: <strong class="mono">${m.mri.maxSarWkg} W/kg</strong></span>`);
  if (m.mri?.wholeBodyAllowed != null) {
    mriChips.push(`<span class="cied-chip">Whole-Body Scan: <strong>${m.mri.wholeBodyAllowed ? "Allowed" : "Restricted"}</strong></span>`);
  }
  if (m.mri?.mriModeRequired != null) {
    mriChips.push(`<span class="cied-chip">MRI Mode Required: <strong>${m.mri.mriModeRequired ? "YES — Reprogram before scan" : "No"}</strong></span>`);
  }
  if (m.mri?.abandonedLeadsPresent === true || abandonedLeads.length > 0) {
    mriChips.push(`<span class="cied-chip cied-chip-danger">⛔ Abandoned / Capped Lead Present</span>`);
  } else if (m.mri?.abandonedLeadsPresent === false) {
    mriChips.push(`<span class="cied-chip">✓ No Abandoned Leads</span>`);
  }

  const mriBannerHtml = `<div class="cied-mri-banner cied-mri-${mriState}" role="alert">
  <div class="cied-mri-head">
    <p class="cied-mri-title">${mriTitle}</p>
    <span class="cied-mri-badge">${esc(m.mri?.display || "MRI Safety")}</span>
  </div>
  ${mriChips.length ? `<div class="cied-mri-chips">${mriChips.join("\n")}</div>` : ""}
  ${m.mri?.note ? `<p class="cied-mri-note">${esc(m.mri.note)}</p>` : ""}
</div>`;

  // Secondary clinical alerts
  const flags: string[] = [];
  if (m.pacemakerDependent === true) {
    flags.push(`<div class="cied-flag" role="alert">⚡ PACEMAKER DEPENDENT — Do not inhibit pacing; ensure asynchronous magnet/backup pacing readiness during procedures.</div>`);
  }
  if (m.battery && (m.battery.statusCode === "ERI" || m.battery.statusCode === "EOL")) {
    flags.push(
      `<div class="cied-flag" role="alert">⚠ BATTERY ${esc(m.battery.statusLabel)} — Generator replacement follow-up required${m.battery.longevityYears != null ? ` (est. ${m.battery.longevityYears.toFixed(1)} yrs)` : ""}.</div>`,
    );
  }
  if (m.battery?.recentShocks != null && m.battery.recentShocks > 0) {
    flags.push(
      `<div class="cied-flag cied-flag-warn" role="alert">⚡ ${m.battery.recentShocks} ICD SHOCK${m.battery.recentShocks === 1 ? "" : "S"} DELIVERED IN PAST 12 MONTHS — Review device interrogation log.</div>`,
    );
  }
  const flagsHtml = flags.length ? `<div class="cied-flags">${flags.join("\n")}</div>` : "";

  // KPI strip
  const kpiTiles: string[] = [];
  kpiTiles.push(
    `<div class="kpi-tile"><span class="k">Pacing Mode</span><span class="v mono">${esc(m.settings?.mode || "Not recorded")}</span><span class="d">${m.settings?.lowerRate != null ? `LRL ${m.settings.lowerRate} bpm` : "Rates not recorded"}${m.settings?.vfZoneBpm != null ? ` · VF ${m.settings.vfZoneBpm}+` : ""}</span></div>`,
  );
  kpiTiles.push(
    `<div class="kpi-tile"><span class="k">Pacemaker Dependent</span><span class="v">${m.pacemakerDependent === true ? "YES" : m.pacemakerDependent === false ? "No" : "Not recorded"}</span><span class="d">CIED dependency status</span></div>`,
  );
  kpiTiles.push(
    `<div class="kpi-tile"><span class="k">Battery</span><span class="v mono">${m.battery ? esc(m.battery.remainingPct != null ? `${m.battery.remainingPct}%` : m.battery.statusCode) : "Not recorded"}</span><span class="d">${m.battery ? `${esc(m.battery.statusLabel)}${m.battery.longevityYears != null ? ` · ${m.battery.longevityYears.toFixed(1)} yrs` : ""}` : "No interrogation"}</span></div>`,
  );
  kpiTiles.push(
    `<div class="kpi-tile"><span class="k">Leads</span><span class="v">${m.leads.length === 0 ? "Leadless" : `${activeLeads.length} active`}</span><span class="d">${abandonedLeads.length > 0 ? `⚠ ${abandonedLeads.length} abandoned/capped` : m.leads.length === 0 ? "0 transvenous leads" : `${m.leads.length} total lead${m.leads.length === 1 ? "" : "s"}`}</span></div>`,
  );
  if (ctx.cardBytes != null) {
    kpiTiles.push(
      `<div class="kpi-tile"><span class="k">QR Card Size</span><span class="v">${esc(fmtBytesShort(ctx.cardBytes))}</span><span class="d">${ctx.qrVersion ? `Version ${ctx.qrVersion}-L` : "Compact card"}</span></div>`,
    );
  }
  const kpiHtml = `<div class="kpi-strip" id="cied-summary">\n${kpiTiles.join("\n")}\n</div>`;

  // Inline SVG gauges (Battery + Pacing/Shock Zones)
  const vizCards: string[] = [];
  if (m.battery) vizCards.push(buildBatterySvg(m.battery));
  if (m.settings) vizCards.push(buildRateZonesSvg(m.settings));
  const vizHtml = vizCards.length ? `<div class="cied-viz-grid">${vizCards.join("\n")}</div>` : "";

  // Generator Inventory Card
  const gen = m.generator;
  const genHtml = `<section id="cied-generator">
<h2>Implanted Pulse Generator</h2>
${
  gen
    ? `<div class="cied-gen-card">
  <div class="cied-gen-top">
    <h3 class="cied-gen-name">${esc(gen.typeLabel)}</h3>
    <span class="cied-st-active">${esc(gen.status || "active")}</span>
  </div>
  <div class="cied-gen-grid">
    <div class="cied-kv"><span class="k">Manufacturer</span><span class="v">${esc(gen.manufacturer || "Not recorded")}</span></div>
    <div class="cied-kv"><span class="k">Model</span><span class="v mono">${esc(gen.model || "Not recorded")}</span></div>
    <div class="cied-kv"><span class="k">Serial Number</span><span class="v mono">${esc(gen.serial || "Not recorded")}</span></div>
    <div class="cied-kv"><span class="k">Implant Date</span><span class="v mono">${esc(gen.implantDate ? fmtDate(gen.implantDate) : "Not recorded")}</span></div>
    <div class="cied-kv"><span class="k">Implant Site</span><span class="v">${esc(gen.implantSite || "Not recorded")}</span></div>
    <div class="cied-kv"><span class="k">UDI-DI</span><span class="v mono">${esc(gen.udiDi || "Not recorded")}</span></div>
    ${gen.udiHrf ? `<div class="cied-kv" style="grid-column: 1 / -1"><span class="k">UDI Full Carrier (HRF)</span><span class="v mono">${esc(gen.udiHrf)}</span></div>` : ""}
  </div>
</div>`
    : `<p class="note">No generator Device recorded in this Bundle.</p>`
}
</section>`;

  // Lead Inventory & Measurements Table
  const leadRows = m.leads
    .map((l) => {
      const stCls = l.status === "active" ? "cied-st-active" : l.status === "abandoned" || l.status === "capped" ? "cied-st-abandoned" : "cied-st-inactive";
      const stPrefix = l.status === "abandoned" || l.status === "capped" ? "⚠ " : "";
      const msmtParts: string[] = [];
      if (l.impedanceOhm != null) msmtParts.push(`${l.impedanceOhm} Ω`);
      if (l.thresholdV != null) msmtParts.push(`${l.thresholdV.toFixed(2)} V`);
      if (l.sensingMv != null) msmtParts.push(`${l.sensingMv.toFixed(1)} mV`);
      return `<tr>
  <th scope="row">${esc(l.chamber)}<br/><span class="${stCls}">${stPrefix}${esc(humanizeSlug(l.status))}</span></th>
  <td data-label="Device">${esc([l.manufacturer, l.model].filter(Boolean).join(" ") || "Not recorded")}${l.leadType ? `<br/><small>${esc(l.leadType)}${l.polarity ? ` · ${esc(l.polarity)}` : ""}</small>` : ""}</td>
  <td data-label="Serial" class="mono">${esc(l.serial || "Not recorded")}</td>
  <td data-label="Implanted" class="mono">${esc(l.implantDate ? fmtDate(l.implantDate) : "Not recorded")}</td>
  <td data-label="Electrical (Ω / V / mV)" class="mono">${msmtParts.length ? esc(msmtParts.join(" · ")) : "Not recorded"}</td>
</tr>`;
    })
    .join("\n");

  const leadsHtml = `<section id="cied-leads">
<h2>Leads &amp; Electrical Measurements (${m.leads.length})</h2>
${
  m.leads.length > 0
    ? `<div class="tablewrap stacks"><table>
<thead><tr><th>Chamber &amp; Status</th><th>Lead Model &amp; Type</th><th>Serial</th><th>Implanted</th><th>Electrical (Ω / V / mV)</th></tr></thead>
<tbody>${leadRows}</tbody>
</table></div>`
    : `<p class="note">No transvenous leads recorded (leadless device or leads not recorded).</p>`
}
</section>`;

  // Unmapped / extra measurements (e.g., leadless RV electrode measurements)
  const unmappedHtml =
    m.unmapped.length > 0
      ? `<section id="cied-extra"><h2>Additional Device Measurements (${m.unmapped.length})</h2><div class="tablewrap stacks"><table>
<thead><tr><th>Measurement</th><th>Code</th><th>Value</th></tr></thead>
<tbody>${m.unmapped
          .map(
            (u) =>
              `<tr><th scope="row">${esc(u.label)}</th><td data-label="Code" class="mono">${esc(u.code || "—")}</td><td data-label="Value" class="mono">${esc(u.value)}</td></tr>`,
          )
          .join("\n")}</tbody>
</table></div></section>`
      : "";

  // Clinical Care Team & Center
  const telHref = m.practitionerPhone ? safeTelHref(m.practitionerPhone) : null;
  const phoneHtml = m.practitionerPhone
    ? telHref
      ? `<a class="cied-tel" href="${esc(telHref)}">☎ Call ${esc(m.practitionerPhone)}</a>`
      : `<span class="mono">${esc(m.practitionerPhone)}</span>`
    : "Not recorded";

  const teamHtml = `<section id="cied-team">
<h2>Implanting Center &amp; Electrophysiologist</h2>
<dl class="facts">
  <div><dt>Implanting Center</dt><dd>${esc(m.orgName || "Not recorded")}</dd></div>
  <div><dt>Electrophysiologist</dt><dd>${esc(m.practitionerName || "Not recorded")}</dd></div>
  <div><dt>Clinic Phone</dt><dd>${phoneHtml}</dd></div>
  <div><dt>Last Interrogation</dt><dd class="mono">${esc(m.battery?.date ? fmtDate(m.battery.date) : "Not recorded")}</dd></div>
</dl>
</section>`;

  const html = `${pluginCssFor({ id: "cied-implant", css: CSS })}${headerHtml}\n${mriBannerHtml}\n${flagsHtml}\n${kpiHtml}\n${vizHtml}\n${genHtml}\n${leadsHtml}\n${unmappedHtml}\n${teamHtml}`;

  return {
    html,
    hasDayPanel: false,
    shareCaption: {
      caption: `CIED Wallet Card — ${gen?.typeLabel ?? "Cardiac Implant"} (${mriHeadTag})`,
      filename: "cied-implant-qr.png",
    },
    downloadName: "cied-implant.fhir.json",
  };
};

export const ciedImplantPlugin: ViewerPlugin = {
  id: "cied-implant",
  label: "CIED Implant Wallet Card",
  canRender: scoreCiedImplant,
  render: renderCiedImplant,
  css: CSS,
};
