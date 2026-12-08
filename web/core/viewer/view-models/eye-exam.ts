/**
 * web/core/viewer/view-models/eye-exam.ts — Pure FHIR R4 Ophthalmology & Glaucoma ViewModel.
 *
 * 100% pure TypeScript — zero React, zero DOM, zero HTML strings, zero Node APIs.
 */
import {
  bundleResources,
  ccLabel,
  codingsOf,
  computeAge,
  extractNotes,
  extractNpi,
  extractPhone,
  fmtDateRange,
  formatObsValue,
  formatPersonName,
  hasCode,
  indexBundle,
  isCodecDerived,
  isFiniteNum,
  MONTHS,
  profilesOf,
  resolveRef,
  safeTelHref,
} from "../fhir-helpers.ts";
import {
  fmtPdInline,
  parsePupillaryDistance,
  parseVisionPrescriptions,
  type ParsedVisionRx,
  type PdInfo,
} from "./vision-rx-shared.ts";

/* ---------- Pure FHIR Bundle scorer (zero codec internals) ---------- */

const EYE_EXAM_CS = "lab.smarthealth.cards/CodeSystem/eye-exam";
const EYE_EXAM_LOINC = new Set([
  "79892-6", // IOP OD
  "79893-4", // IOP OS
  "79880-1", // VA best corrected OD
  "79881-9", // VA best corrected OS
  "79882-7", // VA uncorrected OD
  "79883-5", // VA uncorrected OS
  "71485-7", // Cup-disc ratio OD
  "71484-0", // Cup-disc ratio OS
  "79825-6", // Pachymetry OD
  "79826-4", // Pachymetry OS
]);

/** Pure FHIR Bundle scorer for ophthalmology / glaucoma eye exam records. */
export function scoreEyeExam(bundle: any): number {
  let score = 0;
  let hasExamProfile = false;
  let hasNonRxExamContent = false;
  for (const r of bundleResources(bundle)) {
    if (profilesOf(r).some((p) => p.includes("eye-exam") || p.includes("ophthalmology"))) {
      hasExamProfile = true;
    }
    if (r.resourceType === "Observation") {
      const codes = codingsOf(r.code);
      const isPdOnly = codes.some((c) => c.code === "8639-7" || c.code === "79886-8");
      if (!isPdOnly) hasNonRxExamContent = true;
      for (const c of codes) {
        if (c.system.includes(EYE_EXAM_CS)) return 100;
        if ((c.system.includes("loinc.org") || !c.system) && EYE_EXAM_LOINC.has(c.code)) {
          score = Math.max(score, 95);
        }
        if (c.system.includes("snomed.info") && c.code === "41633001") {
          score = Math.max(score, 95);
        }
      }
    } else if (r.resourceType === "Goal") {
      for (const t of Array.isArray(r.target) ? r.target : []) {
        if (hasCode(t?.measure, "79892-6") || hasCode(t?.measure, "79893-4")) {
          hasNonRxExamContent = true;
          score = Math.max(score, 95);
        }
      }
    } else if (r.resourceType === "Condition" || r.resourceType === "MedicationStatement") {
      hasNonRxExamContent = true;
    }
  }
  if (hasExamProfile && hasNonRxExamContent) return 100;
  return score;
}

/* ---------- Domain Formatting Helpers ---------- */

export function fmtNum(v: number, digits = 1): string {
  if (!Number.isFinite(v)) return "—";
  const clean = Object.is(v, -0) || Math.abs(v) < 1e-9 ? 0 : v;
  return clean.toFixed(digits);
}

export function fmtSigned(v: number, digits = 1): string {
  if (!Number.isFinite(v)) return "—";
  const clean = Object.is(v, -0) || Math.abs(v) < 1e-9 ? 0 : v;
  return `${clean > 0 ? "+" : ""}${clean.toFixed(digits)}`;
}

/** Compact `Mon 'YY` label for multi-year longitudinal glaucoma chart axes. */
export function fmtMonthYear(iso?: string): string {
  if (!iso || !/^\d{4}-\d{2}-\d{2}/.test(iso)) return iso ?? "";
  const m = MONTHS[Number(iso.slice(5, 7)) - 1] ?? iso.slice(5, 7);
  return `${m} '${iso.slice(2, 4)}`;
}

export function classifyCct(um: number | null): { label: string; pillClass: string } {
  if (um == null) return { label: "Not recorded", pillClass: "pill" };
  if (um < 520) return { label: "Thin (<520 µm)", pillClass: "pill pill-warn" };
  if (um <= 565) return { label: "Average (520–565 µm)", pillClass: "pill pill-ok" };
  return { label: "Thick (>565 µm)", pillClass: "pill" };
}

export function fmtVaCompact(va?: VaReading): string {
  if (!va) return "—";
  return va.snellen ? va.snellen : `${fmtSigned(va.logMar, 2)} LM`;
}

export function shortMethod(m?: string): string {
  if (!m) return "";
  const low = m.toLowerCase();
  if (low.includes("goldmann")) return "GAT";
  if (low.includes("rebound")) return "Rebound";
  if (low.includes("perkins")) return "Perkins";
  if (low.includes("non-contact")) return "NCT";
  if (low.includes("pneumatic")) return "Pneum";
  if (low.includes("applanation")) return "Applan";
  return m.slice(0, 12);
}

/* ---------- Domain Types ---------- */

export type EyeSide = "OD" | "OS";

export interface VaReading {
  logMar: number;
  snellen: string | null;
  snellenDerived: boolean;
}

export interface EyeVisitData {
  iop?: number;
  iopMethod?: string;
  vaBc?: VaReading;
  vaUc?: VaReading;
  cd?: number;
  vfMd?: number;
  vfPsd?: number;
  rnfl?: number;
}

export interface VisitRow {
  key: string;
  date: string; // YYYY-MM-DD
  time?: string; // HH:MM
  od: EyeVisitData;
  os: EyeVisitData;
  notes: string[];
}

export interface DiagnosisInfo {
  display: string;
  code: string;
  clinicalStatus: string;
  verificationStatus: string;
  isRefuted: boolean;
  isSuspect: boolean;
}

export interface ExtraFinding {
  label: string;
  value: string;
  date: string;
  side: string;
}

export interface EyeExamViewModel {
  patient: { name: string; birthDate: string; gender: string; age: number | null };
  practitioner: { name: string; npi: string; phone: string };
  organization: { name: string; phone: string };
  clinicPhone: string;
  clinicTelHref: string;
  diagnosis: DiagnosisInfo | null;
  dropRegimens: string[];
  targetIop: { od: number | null; os: number | null };
  pachymetry: {
    od: number | null;
    os: number | null;
    odClass: { label: string; pillClass: string };
    osClass: { label: string; pillClass: string };
    thinCorneaWarning: boolean;
  };
  visits: VisitRow[];
  visionPrescriptions: ParsedVisionRx[];
  pd: PdInfo | null;
  pdInline: string;
  extraFindings: ExtraFinding[];
  tonometryMethods: string[];
  hasDerivedSnellen: boolean;
  derivedResourceCount: number;
  title: string;
  spanText: string;
  tags: string[];
  latIopOd?: number;
  latIopOs?: number;
  baseIopOd?: number;
  baseIopOs?: number;
  latVaOd?: VaReading;
  latVaOs?: VaReading;
  latCdOd?: number;
  latCdOs?: number;
  alerts: string[];
  urgentIop: boolean;
  hasTargets: boolean;
  allAtTarget: boolean;
  atTargetParts: string[];
  iopDeltaStr: string;
  cdSub: string;
  hasUcVa: boolean;
  hasCd: boolean;
  hasVf: boolean;
  hasRnfl: boolean;
  hasNotes: boolean;
}

/* ---------- Parsing Helpers ---------- */

function inferSideFromCodings(cc: any): EyeSide | null {
  const codings = codingsOf(cc);
  if (codings.some((c) => c.code === "1290032005" || c.code === "18944008" || c.code === "24028007")) return "OD";
  if (codings.some((c) => c.code === "1290031003" || c.code === "8966001" || c.code === "7771000")) return "OS";
  const text = String(cc?.text ?? codings[0]?.display ?? "").toLowerCase();
  if (text.includes("right") || /\bod\b/.test(text)) return "OD";
  if (text.includes("left") || /\bos\b/.test(text)) return "OS";
  return null;
}

function inferSide(obs: any, idx: Map<string, any>): EyeSide | null {
  const direct = inferSideFromCodings(obs?.bodySite);
  if (direct) return direct;

  // Standard FHIR R4 bodySite BodyStructure reference extension (e.g. HL7 EyeCare IG)
  const exts = Array.isArray(obs?.bodySite?.extension) ? obs.bodySite.extension : [];
  for (const ext of exts) {
    if (typeof ext?.url === "string" && ext.url.endsWith("/bodySite") && ext.valueReference) {
      const bs = resolveRef(idx, ext.valueReference, obs);
      if (bs?.resourceType === "BodyStructure") {
        const quals = Array.isArray(bs.locationQualifier) ? bs.locationQualifier : [];
        for (const q of quals) {
          const fromQual = inferSideFromCodings(q);
          if (fromQual) return fromQual;
        }
        const fromLoc = inferSideFromCodings(bs.location);
        if (fromLoc) return fromLoc;
        const desc = String(bs.description ?? "").toLowerCase();
        if (desc.includes("right") || /\bod\b/.test(desc)) return "OD";
        if (desc.includes("left") || /\bos\b/.test(desc)) return "OS";
      }
    }
  }

  const codeSet = new Set(codingsOf(obs?.code).map((c) => c.code));
  if (
    codeSet.has("79892-6") ||
    codeSet.has("79880-1") ||
    codeSet.has("79882-7") ||
    codeSet.has("71485-7") ||
    codeSet.has("79825-6")
  ) {
    return "OD";
  }
  if (
    codeSet.has("79893-4") ||
    codeSet.has("79881-9") ||
    codeSet.has("79883-5") ||
    codeSet.has("71484-0") ||
    codeSet.has("79826-4")
  ) {
    return "OS";
  }
  return null;
}

function extractSnellen(obs: any): { snellen: string | null; derived: boolean } {
  for (const comp of Array.isArray(obs?.component) ? obs.component : []) {
    const label = ccLabel(comp?.code).toLowerCase();
    if (label.includes("snellen") && comp?.valueString) {
      return { snellen: String(comp.valueString), derived: label.includes("derived") };
    }
  }
  return { snellen: null, derived: false };
}

/* ---------- Main Extractor ---------- */

export function extractEyeExamViewModel(bundle: any): EyeExamViewModel {
  const resources = bundleResources(bundle);
  const idx = indexBundle(bundle);

  const patient = { name: "", birthDate: "", gender: "" };
  const practitioner = { name: "", npi: "", phone: "" };
  const organization = { name: "", phone: "" };
  let diagnosis: DiagnosisInfo | null = null;
  const dropRegimens: string[] = [];
  const targetIop: { od: number | null; os: number | null } = { od: null, os: null };
  const pachymetryRaw: { od: number | null; os: number | null } = { od: null, os: null };
  const visionPrescriptions = parseVisionPrescriptions(bundle, idx);
  const pd = parsePupillaryDistance(bundle);
  const extraFindings: ExtraFinding[] = [];
  let hasDerivedSnellen = false;
  let derivedResourceCount = 0;

  const visitMap = new Map<string, VisitRow>();
  const methodsSet = new Set<string>();

  function getVisit(effective?: string): VisitRow {
    const raw = effective ? String(effective) : "undated";
    const date = /^\d{4}-\d{2}-\d{2}/.test(raw) ? raw.slice(0, 10) : raw;
    const timeMatch = /T(\d{2}:\d{2})/.exec(raw);
    let v = visitMap.get(raw);
    if (!v) {
      v = { key: raw, date, time: timeMatch ? timeMatch[1] : undefined, od: {}, os: {}, notes: [] };
      visitMap.set(raw, v);
    }
    return v;
  }

  for (const r of resources) {
    if (isCodecDerived(r)) derivedResourceCount++;

    if (r.resourceType === "Patient") {
      patient.name = formatPersonName(r);
      if (r.birthDate) patient.birthDate = String(r.birthDate);
      if (r.gender) patient.gender = String(r.gender);
    } else if (r.resourceType === "Practitioner") {
      if (!practitioner.name) {
        practitioner.name = formatPersonName(r);
        const npi = extractNpi(r);
        if (npi) practitioner.npi = npi;
        const tel = extractPhone(r);
        if (tel) practitioner.phone = tel;
      }
    } else if (r.resourceType === "Organization") {
      if (r.name && !organization.name) organization.name = String(r.name);
      const tel = extractPhone(r);
      if (tel && !organization.phone) organization.phone = tel;
    } else if (r.resourceType === "Condition") {
      const c0 = codingsOf(r.code)[0];
      const display = ccLabel(r.code, "Ophthalmic condition");
      const ver = codingsOf(r.verificationStatus)[0]?.code ?? "";
      const clin = codingsOf(r.clinicalStatus)[0]?.code ?? "";
      if (!diagnosis) {
        diagnosis = {
          display,
          code: c0?.code ?? "",
          clinicalStatus: clin,
          verificationStatus: ver,
          isRefuted: ver === "refuted",
          isSuspect: ver === "provisional" || c0?.code === "833278008",
        };
      }
    } else if (r.resourceType === "MedicationStatement") {
      const text = ccLabel(r.medicationCodeableConcept);
      if (text) dropRegimens.push(text);
    } else if (r.resourceType === "Goal") {
      for (const t of Array.isArray(r.target) ? r.target : []) {
        const codes = new Set(codingsOf(t?.measure).map((c) => c.code));
        const val = t?.detailRange?.high?.value ?? t?.detailQuantity?.value;
        if (!isFiniteNum(val)) continue;
        const desc = String(r.description?.text ?? "").toLowerCase();
        if (codes.has("79892-6") || desc.includes("(od") || desc.includes("right eye")) {
          targetIop.od = val;
        } else if (codes.has("79893-4") || desc.includes("(os") || desc.includes("left eye")) {
          targetIop.os = val;
        }
      }
    } else if (r.resourceType === "Observation") {
      const codes = codingsOf(r.code);
      const codeSet = new Set(codes.map((c) => c.code));
      if (codeSet.has("8639-7") || codeSet.has("79886-8")) continue; // parsed via parsePupillaryDistance

      const val = r.valueQuantity?.value;
      const side = inferSide(r, idx);

      // Pachymetry (CCT)
      if (codeSet.has("79825-6") || codeSet.has("79826-4")) {
        if (isFiniteNum(val)) {
          if (side === "OD" || codeSet.has("79825-6")) pachymetryRaw.od = val;
          else if (side === "OS" || codeSet.has("79826-4")) pachymetryRaw.os = val;
        }
        continue;
      }

      const isKnownVisitMetric =
        codeSet.has("79892-6") ||
        codeSet.has("79893-4") ||
        codeSet.has("41633001") ||
        codeSet.has("79880-1") ||
        codeSet.has("79881-9") ||
        codeSet.has("79882-7") ||
        codeSet.has("79883-5") ||
        codeSet.has("71485-7") ||
        codeSet.has("71484-0") ||
        codeSet.has("vf-mean-deviation") ||
        codeSet.has("vf-pattern-std-dev") ||
        codeSet.has("oct-rnfl-avg-thickness");

      if (!isKnownVisitMetric || !side || !isFiniteNum(val)) {
        const label = ccLabel(r.code, codes[0]?.code ? `${codes[0].system}:${codes[0].code}` : "Observation");
        extraFindings.push({
          label,
          value: formatObsValue(r) || "Not recorded",
          date: r.effectiveDateTime ? String(r.effectiveDateTime).slice(0, 10) : "Not recorded",
          side: side ?? "—",
        });
        continue;
      }

      const visit = getVisit(r.effectiveDateTime);
      const eye = side === "OD" ? visit.od : visit.os;

      for (const txt of extractNotes(r)) {
        if (!visit.notes.includes(txt)) visit.notes.push(txt);
      }

      if (codeSet.has("79892-6") || codeSet.has("79893-4") || codeSet.has("41633001")) {
        eye.iop = val;
        const mDisp = ccLabel(r.method);
        if (mDisp) {
          eye.iopMethod = mDisp;
          methodsSet.add(mDisp);
        }
      } else if (codeSet.has("79880-1") || codeSet.has("79881-9")) {
        const sn = extractSnellen(r);
        if (sn.derived) hasDerivedSnellen = true;
        eye.vaBc = { logMar: val, snellen: sn.snellen, snellenDerived: sn.derived };
      } else if (codeSet.has("79882-7") || codeSet.has("79883-5")) {
        const sn = extractSnellen(r);
        if (sn.derived) hasDerivedSnellen = true;
        eye.vaUc = { logMar: val, snellen: sn.snellen, snellenDerived: sn.derived };
      } else if (codeSet.has("71485-7") || codeSet.has("71484-0")) {
        eye.cd = val;
      } else if (codeSet.has("vf-mean-deviation")) {
        eye.vfMd = val;
      } else if (codeSet.has("vf-pattern-std-dev")) {
        eye.vfPsd = val;
      } else if (codeSet.has("oct-rnfl-avg-thickness")) {
        eye.rnfl = val;
      }
    }
  }

  const visits = [...visitMap.values()].sort((a, b) => a.key.localeCompare(b.key));
  const tonometryMethods = [...methodsSet];

  const firstVisit = visits[0];
  const latestVisit = visits[visits.length - 1];
  const age = computeAge(patient.birthDate, latestVisit?.date);
  const title = patient.name ? `Eye Exam & Glaucoma Log — ${patient.name}` : "Eye Exam & Glaucoma Log";
  const spanText =
    firstVisit && latestVisit ? fmtDateRange(firstVisit.date, latestVisit.date) : "No visits recorded";

  const latestOf = <T,>(fn: (v: VisitRow) => T | undefined): T | undefined => {
    for (let i = visits.length - 1; i >= 0; i--) {
      const val = fn(visits[i]!);
      if (val !== undefined) return val;
    }
    return undefined;
  };
  const firstOf = <T,>(fn: (v: VisitRow) => T | undefined): T | undefined => {
    for (let i = 0; i < visits.length; i++) {
      const val = fn(visits[i]!);
      if (val !== undefined) return val;
    }
    return undefined;
  };

  const latIopOd = latestOf((v) => v.od.iop);
  const latIopOs = latestOf((v) => v.os.iop);
  const baseIopOd = firstOf((v) => v.od.iop);
  const baseIopOs = firstOf((v) => v.os.iop);
  const latVaOd = latestOf((v) => v.od.vaBc ?? v.od.vaUc);
  const latVaOs = latestOf((v) => v.os.vaBc ?? v.os.vaUc);
  const latCdOd = latestOf((v) => v.od.cd);
  const latCdOs = latestOf((v) => v.os.cd);

  const alerts: string[] = [];
  if (latIopOd != null) {
    if (targetIop.od != null && latIopOd > targetIop.od) {
      alerts.push(
        `OD (Right eye) latest IOP ${fmtNum(latIopOd, 1)} mmHg exceeds target ≤${fmtNum(targetIop.od, 0)} mmHg`,
      );
    } else if (targetIop.od == null && latIopOd >= 22) {
      alerts.push(`OD (Right eye) elevated IOP ${fmtNum(latIopOd, 1)} mmHg (reference ≤21 mmHg)`);
    }
  }
  if (latIopOs != null) {
    if (targetIop.os != null && latIopOs > targetIop.os) {
      alerts.push(
        `OS (Left eye) latest IOP ${fmtNum(latIopOs, 1)} mmHg exceeds target ≤${fmtNum(targetIop.os, 0)} mmHg`,
      );
    } else if (targetIop.os == null && latIopOs >= 22) {
      alerts.push(`OS (Left eye) elevated IOP ${fmtNum(latIopOs, 1)} mmHg (reference ≤21 mmHg)`);
    }
  }

  const urgentIop = (latIopOd != null && latIopOd >= 30) || (latIopOs != null && latIopOs >= 30);
  const hasTargets = targetIop.od != null || targetIop.os != null;
  const allAtTarget =
    hasTargets &&
    alerts.length === 0 &&
    (targetIop.od == null || (latIopOd != null && latIopOd <= targetIop.od)) &&
    (targetIop.os == null || (latIopOs != null && latIopOs <= targetIop.os));

  const atTargetParts: string[] = [];
  if (allAtTarget) {
    if (latIopOd != null && targetIop.od != null) {
      atTargetParts.push(`OD ${fmtNum(latIopOd, 1)} ≤ ${fmtNum(targetIop.od, 0)} mmHg`);
    }
    if (latIopOs != null && targetIop.os != null) {
      atTargetParts.push(`OS ${fmtNum(latIopOs, 1)} ≤ ${fmtNum(targetIop.os, 0)} mmHg`);
    }
  }

  const tags: string[] = ["Ophthalmology & Glaucoma"];
  if (diagnosis) tags.push(diagnosis.display);
  tags.push(`${visits.length} exam${visits.length === 1 ? "" : "s"}`);
  if (visionPrescriptions.length > 0) {
    const hasG = visionPrescriptions.some((rx) => rx.glasses.length > 0);
    const hasC = visionPrescriptions.some((rx) => rx.contacts.length > 0);
    tags.push(hasG && hasC ? "Eyeglasses + Contacts Rx" : hasC ? "Contacts Rx" : "Eyeglasses Rx");
  }

  const iopDeltaStr =
    visits.length > 1 && latIopOd != null && baseIopOd != null && latIopOs != null && baseIopOs != null
      ? `Δ from baseline: OD ${fmtSigned(latIopOd - baseIopOd, 1)}, OS ${fmtSigned(latIopOs - baseIopOs, 1)}`
      : hasTargets
        ? `Target: OD ${targetIop.od != null ? `≤${targetIop.od}` : "—"} / OS ${targetIop.os != null ? `≤${targetIop.os}` : "—"}`
        : "Latest bilateral reading";

  const cdAsym = latCdOd != null && latCdOs != null ? Math.abs(latCdOd - latCdOs) : null;
  const cdSub =
    cdAsym != null && cdAsym >= 0.2
      ? `⚠ Asymmetry ${fmtNum(cdAsym, 1)} (≥0.2)`
      : (latCdOd != null && latCdOd >= 0.7) || (latCdOs != null && latCdOs >= 0.7)
        ? "Advanced cupping (≥0.7)"
        : latCdOd != null || latCdOs != null
          ? "Vertical optic disc ratio"
          : "Not recorded";

  const clinicPhone = organization.phone || practitioner.phone;
  const clinicTelHref = safeTelHref(clinicPhone);

  return {
    patient: { ...patient, age },
    practitioner,
    organization,
    clinicPhone,
    clinicTelHref,
    diagnosis,
    dropRegimens,
    targetIop,
    pachymetry: {
      od: pachymetryRaw.od,
      os: pachymetryRaw.os,
      odClass: classifyCct(pachymetryRaw.od),
      osClass: classifyCct(pachymetryRaw.os),
      thinCorneaWarning:
        (pachymetryRaw.od != null && pachymetryRaw.od < 520) ||
        (pachymetryRaw.os != null && pachymetryRaw.os < 520),
    },
    visits,
    visionPrescriptions,
    pd,
    pdInline: fmtPdInline(pd),
    extraFindings,
    tonometryMethods,
    hasDerivedSnellen,
    derivedResourceCount,
    title,
    spanText,
    tags,
    latIopOd,
    latIopOs,
    baseIopOd,
    baseIopOs,
    latVaOd,
    latVaOs,
    latCdOd,
    latCdOs,
    alerts,
    urgentIop,
    hasTargets,
    allAtTarget,
    atTargetParts,
    iopDeltaStr,
    cdSub,
    hasUcVa: visits.some((v) => v.od.vaUc != null || v.os.vaUc != null),
    hasCd: visits.some((v) => v.od.cd != null || v.os.cd != null),
    hasVf: visits.some(
      (v) => v.od.vfMd != null || v.os.vfMd != null || v.od.vfPsd != null || v.os.vfPsd != null,
    ),
    hasRnfl: visits.some((v) => v.od.rnfl != null || v.os.rnfl != null),
    hasNotes: visits.some((v) => v.notes.length > 0),
  };
}
