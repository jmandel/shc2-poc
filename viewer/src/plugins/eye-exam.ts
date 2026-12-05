/**
 * eye-exam.ts — Longitudinal Glaucoma, IOP, Visual Acuity & Vision Prescription visualization plugin.
 *
 * Pure FHIR R4 Bundle consumer (zero codec coupling): parses Patient, Practitioner, Organization,
 * Glaucoma Condition, Ophthalmic Drop MedicationStatement, Target IOP Goals (LOINC 79892-6 / 79893-4),
 * Pachymetry CCT Observations (LOINC 79825-6 / 79826-4), lateralized per-visit Observations
 * (IOP, Best-Corrected & Uncorrected LogMAR VA + derived Snellen component, Vertical C/D ratio,
 * Visual Field MD/PSD, and OCT RNFL thickness), plus optional active VisionPrescription resources
 * and Pupillary Distance Observations (LOINC 79886-8).
 */
import { esc } from "../render.ts";
import type { CodecRenderer, RenderContext, RenderedView, ViewerPlugin } from "../renderers.ts";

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

/** Pure FHIR Bundle scorer for ophthalmology / glaucoma eye exam records. */
export function scoreEyeExam(bundle: any): number {
  let score = 0;
  for (const r of bundleResources(bundle)) {
    const profiles: string[] = Array.isArray(r?.meta?.profile) ? r.meta.profile : [];
    if (profiles.some((p) => typeof p === "string" && (p.includes("eye-exam") || p.includes("ophthalmology")))) {
      return 100;
    }
    if (r.resourceType === "Observation") {
      for (const c of codingsOf(r.code)) {
        if (c.system.includes(EYE_EXAM_CS)) return 100;
        if ((c.system.includes("loinc.org") || !c.system) && EYE_EXAM_LOINC.has(c.code)) {
          score = Math.max(score, 95);
        }
        if (c.system.includes("snomed.info") && c.code === "41633001") {
          score = Math.max(score, 95);
        }
      }
    } else if (r.resourceType === "Goal") {
      const targets = Array.isArray(r.target) ? r.target : [];
      for (const t of targets) {
        if (codingsOf(t?.measure).some((c) => c.code === "79892-6" || c.code === "79893-4")) {
          score = Math.max(score, 95);
        }
      }
    }
  }
  return score;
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

function fmtSigned(v: number, digits = 1): string {
  if (!Number.isFinite(v)) return "—";
  const clean = Object.is(v, -0) || Math.abs(v) < 1e-9 ? 0 : v;
  return `${clean > 0 ? "+" : ""}${clean.toFixed(digits)}`;
}

function fmtDate(iso?: string): string {
  if (!iso || !/^\d{4}-\d{2}-\d{2}/.test(iso)) return iso ?? "Not recorded";
  const m = MONTHS[Number(iso.slice(5, 7)) - 1] ?? iso.slice(5, 7);
  return `${m} ${Number(iso.slice(8, 10))}, ${iso.slice(0, 4)}`;
}

function fmtShortDate(iso?: string): string {
  if (!iso || !/^\d{4}-\d{2}-\d{2}/.test(iso)) return iso ?? "";
  const m = MONTHS[Number(iso.slice(5, 7)) - 1] ?? iso.slice(5, 7);
  return `${m} '${iso.slice(2, 4)}`;
}

function computeAge(birthDate?: string, refDate?: string): number | null {
  if (!birthDate || !/^\d{4}-\d{2}-\d{2}/.test(birthDate)) return null;
  const ref = refDate && /^\d{4}-\d{2}-\d{2}/.test(refDate) ? refDate.slice(0, 10) : new Date().toISOString().slice(0, 10);
  const y = Number(ref.slice(0, 4)) - Number(birthDate.slice(0, 4));
  const age = ref.slice(5, 10) >= birthDate.slice(5, 10) ? y : y - 1;
  return age >= 0 && age < 150 ? age : null;
}

function formatPersonName(r: any): string {
  const n = Array.isArray(r?.name) ? r.name[0] : null;
  if (!n) return "";
  if (n.text) return String(n.text);
  const given = Array.isArray(n.given) ? n.given.filter(Boolean).join(" ") : "";
  const family = n.family ? String(n.family) : "";
  return [given, family].filter(Boolean).join(" ");
}

function sanitizeTelHref(phone: string): string | null {
  const cleaned = phone.trim();
  if (!cleaned) return null;
  const href = `tel:${cleaned}`;
  return /^tel:[+\d().\s-]+$/.test(href) ? href : null;
}

function fmtBytesShort(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)} MB`;
  if (n >= 10_000) return `${(n / 1000).toFixed(1)} KB`;
  return `${numFmt.format(n)} B`;
}

function isCodecDerived(r: any): boolean {
  const tags: any[] = Array.isArray(r?.meta?.tag) ? r.meta.tag : [];
  return tags.some(
    (t) => t?.code === "codec-derived" && String(t?.system ?? "").includes("lab.smarthealth.cards/CodeSystem/"),
  );
}

/* ---------- Domain Model & Parser ---------- */

type EyeSide = "OD" | "OS";

interface VaReading {
  logMar: number;
  snellen: string | null;
  snellenDerived: boolean;
}

interface EyeVisitData {
  iop?: number;
  iopMethod?: string;
  vaBc?: VaReading;
  vaUc?: VaReading;
  cd?: number;
  vfMd?: number;
  vfPsd?: number;
  rnfl?: number;
}

interface VisitRow {
  key: string;
  date: string; // YYYY-MM-DD
  time?: string; // HH:MM
  od: EyeVisitData;
  os: EyeVisitData;
  notes: string[];
}

interface DiagnosisInfo {
  display: string;
  code: string;
  clinicalStatus: string;
  verificationStatus: string;
  isRefuted: boolean;
  isSuspect: boolean;
}

interface ExtraFinding {
  label: string;
  value: string;
  date: string;
  side: string;
}

interface EyeRxPrism {
  amount: number;
  base: string;
}

interface EyeRxLensSpec {
  product: "lens" | "contact";
  eye: "right" | "left";
  sphere?: number;
  cylinder?: number;
  axis?: number;
  add?: number;
  prism: EyeRxPrism[];
  power?: number;
  backCurve?: number;
  diameter?: number;
  durationValue?: number;
  durationUnit?: string;
  color?: string;
  brand?: string;
  notes: string[];
}

interface EyeRxGroup {
  status: string;
  dateWritten?: string;
  expires?: string;
  prescriberName?: string;
  prescriberNpi?: string;
  glasses: EyeRxLensSpec[];
  contacts: EyeRxLensSpec[];
}

interface EyePdInfo {
  binocularMm?: number;
  rightMm?: number;
  leftMm?: number;
}

interface EyeExamModel {
  patient: { name: string; birthDate: string; gender: string };
  practitioner: { name: string; npi: string; phone: string };
  organization: { name: string; phone: string };
  diagnosis: DiagnosisInfo | null;
  dropRegimens: string[];
  targetIop: { od: number | null; os: number | null };
  pachymetry: { od: number | null; os: number | null };
  visits: VisitRow[];
  visionPrescriptions: EyeRxGroup[];
  pd: EyePdInfo | null;
  extraFindings: ExtraFinding[];
  tonometryMethods: string[];
  hasDerivedSnellen: boolean;
  derivedResourceCount: number;
}

function inferSide(obs: any): EyeSide | null {
  const bodyCodings = codingsOf(obs?.bodySite);
  if (bodyCodings.some((c) => c.code === "24028007")) return "OD";
  if (bodyCodings.some((c) => c.code === "7771000")) return "OS";
  const bodyText = String(obs?.bodySite?.text ?? "").toLowerCase();
  if (bodyText.includes("right") || /\bod\b/.test(bodyText)) return "OD";
  if (bodyText.includes("left") || /\bos\b/.test(bodyText)) return "OS";
  const codeSet = new Set(codingsOf(obs?.code).map((c) => c.code));
  if (codeSet.has("79892-6") || codeSet.has("79880-1") || codeSet.has("79882-7") || codeSet.has("71485-7") || codeSet.has("79825-6")) return "OD";
  if (codeSet.has("79893-4") || codeSet.has("79881-9") || codeSet.has("79883-5") || codeSet.has("71484-0") || codeSet.has("79826-4")) return "OS";
  return null;
}

function extractSnellen(obs: any): { snellen: string | null; derived: boolean } {
  const comps = Array.isArray(obs?.component) ? obs.component : [];
  for (const comp of comps) {
    const label = String(comp?.code?.text ?? comp?.code?.coding?.[0]?.display ?? "").toLowerCase();
    if (label.includes("snellen") && comp?.valueString) {
      return { snellen: String(comp.valueString), derived: label.includes("derived") };
    }
  }
  return { snellen: null, derived: false };
}

function parseEyeExamBundle(bundle: any): EyeExamModel {
  const entries: any[] = Array.isArray(bundle?.entry) ? bundle.entry : [];
  const resources = bundleResources(bundle);
  const byRef = new Map<string, any>();
  for (const e of entries) {
    const r = e?.resource;
    if (!r || typeof r !== "object") continue;
    if (typeof e.fullUrl === "string") byRef.set(e.fullUrl, r);
    if (typeof r.id === "string" && typeof r.resourceType === "string") {
      byRef.set(`${r.resourceType}/${r.id}`, r);
      byRef.set(`resource:${r.id}`, r);
    }
  }

  const model: EyeExamModel = {
    patient: { name: "", birthDate: "", gender: "" },
    practitioner: { name: "", npi: "", phone: "" },
    organization: { name: "", phone: "" },
    diagnosis: null,
    dropRegimens: [],
    targetIop: { od: null, os: null },
    pachymetry: { od: null, os: null },
    visits: [],
    visionPrescriptions: [],
    pd: null,
    extraFindings: [],
    tonometryMethods: [],
    hasDerivedSnellen: false,
    derivedResourceCount: 0,
  };

  const visitMap = new Map<string, VisitRow>();
  const methodsSet = new Set<string>();

  function getVisit(effective?: string): VisitRow {
    const raw = effective ? String(effective) : "undated";
    const date = /^\d{4}-\d{2}-\d{2}/.test(raw) ? raw.slice(0, 10) : raw;
    const timeMatch = /T(\d{2}:\d{2})/.exec(raw);
    const key = raw;
    let v = visitMap.get(key);
    if (!v) {
      v = { key, date, time: timeMatch ? timeMatch[1] : undefined, od: {}, os: {}, notes: [] };
      visitMap.set(key, v);
    }
    return v;
  }

  const extractNpi = (prac: any): string => {
    const ids = Array.isArray(prac?.identifier) ? prac.identifier : [];
    const npi = ids.find((id: any) => String(id?.system ?? "").includes("us-npi") && id?.value)?.value;
    return npi ? String(npi) : "";
  };

  for (const r of resources) {
    if (isCodecDerived(r)) model.derivedResourceCount++;

    if (r.resourceType === "Patient") {
      model.patient.name = formatPersonName(r);
      if (r.birthDate) model.patient.birthDate = String(r.birthDate);
      if (r.gender) model.patient.gender = String(r.gender);
    } else if (r.resourceType === "Practitioner") {
      if (!model.practitioner.name) {
        model.practitioner.name = formatPersonName(r);
        const npi = extractNpi(r);
        if (npi) model.practitioner.npi = npi;
        const tel = Array.isArray(r.telecom) ? r.telecom.find((t: any) => t?.system === "phone" && t?.value)?.value : null;
        if (tel) model.practitioner.phone = String(tel);
      }
    } else if (r.resourceType === "Organization") {
      if (r.name && !model.organization.name) model.organization.name = String(r.name);
      const tel = Array.isArray(r.telecom) ? r.telecom.find((t: any) => t?.system === "phone" && t?.value)?.value : null;
      if (tel && !model.organization.phone) model.organization.phone = String(tel);
    } else if (r.resourceType === "Condition") {
      const c0 = codingsOf(r.code)[0];
      const display = String(r.code?.text || c0?.display || c0?.code || "Ophthalmic condition");
      const ver = codingsOf(r.verificationStatus)[0]?.code ?? "";
      const clin = codingsOf(r.clinicalStatus)[0]?.code ?? "";
      if (!model.diagnosis) {
        model.diagnosis = {
          display,
          code: c0?.code ?? "",
          clinicalStatus: clin,
          verificationStatus: ver,
          isRefuted: ver === "refuted",
          isSuspect: ver === "provisional" || c0?.code === "373413006",
        };
      }
    } else if (r.resourceType === "MedicationStatement") {
      const text = String(r.medicationCodeableConcept?.text || codingsOf(r.medicationCodeableConcept)[0]?.display || "");
      if (text) model.dropRegimens.push(text);
    } else if (r.resourceType === "Goal") {
      const targets = Array.isArray(r.target) ? r.target : [];
      for (const t of targets) {
        const codes = new Set(codingsOf(t?.measure).map((c) => c.code));
        const val = t?.detailRange?.high?.value ?? t?.detailQuantity?.value;
        if (!isFiniteNum(val)) continue;
        const desc = String(r.description?.text ?? "").toLowerCase();
        if (codes.has("79892-6") || desc.includes("(od") || desc.includes("right eye")) {
          model.targetIop.od = val;
        } else if (codes.has("79893-4") || desc.includes("(os") || desc.includes("left eye")) {
          model.targetIop.os = val;
        }
      }
    } else if (r.resourceType === "VisionPrescription") {
      const expExt = Array.isArray(r.extension)
        ? r.extension.find(
            (e: any) =>
              typeof e?.url === "string" &&
              (e.url.toLowerCase().includes("expirationdate") || e.url.toLowerCase().includes("expires")),
          )
        : null;
      const expires =
        typeof expExt?.valueDate === "string"
          ? expExt.valueDate
          : typeof expExt?.valueDateTime === "string"
            ? expExt.valueDateTime.slice(0, 10)
            : undefined;
      const dateWritten =
        typeof r.dateWritten === "string" ? r.dateWritten : typeof r.created === "string" ? r.created : undefined;
      const prescriberRef = typeof r.prescriber?.reference === "string" ? r.prescriber.reference : undefined;
      const prac = prescriberRef ? byRef.get(prescriberRef) : null;
      const prescriberName =
        (prac?.resourceType === "Practitioner" ? formatPersonName(prac) : "") ||
        (typeof r.prescriber?.display === "string" ? r.prescriber.display.trim() : "") ||
        undefined;
      const prescriberNpi = (prac?.resourceType === "Practitioner" ? extractNpi(prac) : "") || undefined;

      const glasses: EyeRxLensSpec[] = [];
      const contacts: EyeRxLensSpec[] = [];
      const rawSpecs: any[] = Array.isArray(r.lensSpecification) ? r.lensSpecification : [];
      for (const s of rawSpecs) {
        const code = String(s?.product?.coding?.[0]?.code ?? s?.product?.text ?? "lens").toLowerCase();
        const product: "lens" | "contact" = code.includes("contact") ? "contact" : "lens";
        const eye: "right" | "left" = String(s?.eye ?? "right").toLowerCase() === "left" ? "left" : "right";
        const prism: EyeRxPrism[] = Array.isArray(s?.prism)
          ? s.prism
              .filter((p: any) => typeof p?.amount === "number" && typeof p?.base === "string")
              .map((p: any) => ({ amount: p.amount, base: p.base }))
          : [];
        const notes: string[] = Array.isArray(s?.note)
          ? s.note.map((n: any) => (typeof n?.text === "string" ? n.text.trim() : "")).filter(Boolean)
          : [];
        const spec: EyeRxLensSpec = {
          product,
          eye,
          sphere: isFiniteNum(s?.sphere) ? s.sphere : undefined,
          cylinder: isFiniteNum(s?.cylinder) ? s.cylinder : undefined,
          axis: isFiniteNum(s?.axis) ? s.axis : undefined,
          add: isFiniteNum(s?.add) ? s.add : undefined,
          prism,
          power: isFiniteNum(s?.power) ? s.power : undefined,
          backCurve: isFiniteNum(s?.backCurve) ? s.backCurve : undefined,
          diameter: isFiniteNum(s?.diameter) ? s.diameter : undefined,
          durationValue: isFiniteNum(s?.duration?.value) ? s.duration.value : undefined,
          durationUnit:
            typeof s?.duration?.code === "string"
              ? s.duration.code
              : typeof s?.duration?.unit === "string"
                ? s.duration.unit
                : undefined,
          color: typeof s?.color === "string" ? s.color.trim() : undefined,
          brand: typeof s?.brand === "string" ? s.brand.trim() : undefined,
          notes,
        };
        if (product === "contact") contacts.push(spec);
        else glasses.push(spec);
      }
      const sortEye = (a: EyeRxLensSpec, b: EyeRxLensSpec) => (a.eye === b.eye ? 0 : a.eye === "right" ? -1 : 1);
      glasses.sort(sortEye);
      contacts.sort(sortEye);

      model.visionPrescriptions.push({
        status: typeof r.status === "string" ? r.status : "active",
        dateWritten,
        expires,
        prescriberName,
        prescriberNpi,
        glasses,
        contacts,
      });
    } else if (r.resourceType === "Observation") {
      const codes = codingsOf(r.code);
      const codeSet = new Set(codes.map((c) => c.code));
      const val = r.valueQuantity?.value;
      const side = inferSide(r);

      // Pupillary Distance (LOINC 79886-8)
      if (codeSet.has("79886-8")) {
        const info: EyePdInfo = model.pd ?? {};
        if (isFiniteNum(val)) info.binocularMm = val;
        if (Array.isArray(r.component)) {
          for (const c of r.component) {
            const label = String(c?.code?.text ?? c?.code?.coding?.[0]?.display ?? "").toLowerCase();
            const cv = c?.valueQuantity?.value;
            if (!isFiniteNum(cv)) continue;
            if (label.includes("right") || /\bod\b/.test(label)) info.rightMm = cv;
            else if (label.includes("left") || /\bos\b/.test(label)) info.leftMm = cv;
          }
        }
        if (info.binocularMm != null || info.rightMm != null || info.leftMm != null) model.pd = info;
        continue;
      }

      // Pachymetry (CCT)
      if (codeSet.has("79825-6") || codeSet.has("79826-4")) {
        if (isFiniteNum(val)) {
          if (side === "OD" || codeSet.has("79825-6")) model.pachymetry.od = val;
          else if (side === "OS" || codeSet.has("79826-4")) model.pachymetry.os = val;
        }
        continue;
      }

      const isKnownVisitMetric =
        codeSet.has("79892-6") || codeSet.has("79893-4") || codeSet.has("41633001") ||
        codeSet.has("79880-1") || codeSet.has("79881-9") ||
        codeSet.has("79882-7") || codeSet.has("79883-5") ||
        codeSet.has("71485-7") || codeSet.has("71484-0") ||
        codeSet.has("vf-mean-deviation") || codeSet.has("vf-pattern-std-dev") ||
        codeSet.has("oct-rnfl-avg-thickness");

      if (!isKnownVisitMetric || !side || !isFiniteNum(val)) {
        const label = String(r.code?.text || codes[0]?.display || (codes[0]?.code ? `${codes[0].system}:${codes[0].code}` : "Observation"));
        const valStr = isFiniteNum(val)
          ? `${val}${r.valueQuantity?.unit ? ` ${r.valueQuantity.unit}` : ""}`
          : String(r.valueString ?? r.valueCodeableConcept?.text ?? codingsOf(r.valueCodeableConcept)[0]?.display ?? "Not recorded");
        model.extraFindings.push({
          label,
          value: valStr,
          date: r.effectiveDateTime ? String(r.effectiveDateTime).slice(0, 10) : "Not recorded",
          side: side ?? "—",
        });
        continue;
      }

      const visit = getVisit(r.effectiveDateTime);
      const eye = side === "OD" ? visit.od : visit.os;

      if (Array.isArray(r.note)) {
        for (const n of r.note) {
          if (n?.text && !visit.notes.includes(String(n.text))) visit.notes.push(String(n.text));
        }
      }

      if (codeSet.has("79892-6") || codeSet.has("79893-4") || codeSet.has("41633001")) {
        eye.iop = val;
        const mDisp = codingsOf(r.method)[0]?.display || r.method?.text || "";
        if (mDisp) {
          eye.iopMethod = String(mDisp);
          methodsSet.add(String(mDisp));
        }
      } else if (codeSet.has("79880-1") || codeSet.has("79881-9")) {
        const sn = extractSnellen(r);
        if (sn.derived) model.hasDerivedSnellen = true;
        eye.vaBc = { logMar: val, snellen: sn.snellen, snellenDerived: sn.derived };
      } else if (codeSet.has("79882-7") || codeSet.has("79883-5")) {
        const sn = extractSnellen(r);
        if (sn.derived) model.hasDerivedSnellen = true;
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

  model.visits = [...visitMap.values()].sort((a, b) => a.key.localeCompare(b.key));
  model.tonometryMethods = [...methodsSet];
  return model;
}

/* ---------- Clinical Formatting & SVG Charts ---------- */

function classifyCct(um: number | null): { label: string; tone: string } {
  if (um == null) return { label: "Not recorded", tone: "neu" };
  if (um < 520) return { label: "Thin (<520 µm)", tone: "caut" };
  if (um <= 565) return { label: "Average (520–565 µm)", tone: "ok" };
  return { label: "Thick (>565 µm)", tone: "neu" };
}

function fmtVaCell(va?: VaReading): string {
  if (!va) return `<span class="eye-muted">—</span>`;
  const lm = `${fmtSigned(va.logMar, 2)} LogMAR`;
  if (va.snellen) {
    return `<strong>${esc(va.snellen)}</strong> <span class="eye-sub mono">(${esc(lm)})</span>`;
  }
  return `<span class="mono">${esc(lm)}</span>`;
}

function fmtVaCompact(va?: VaReading): string {
  if (!va) return "—";
  return va.snellen ? va.snellen : `${fmtSigned(va.logMar, 2)} LM`;
}

function shortMethod(m?: string): string {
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

function buildIopSvg(model: EyeExamModel): string {
  const pts = model.visits.filter((v) => v.od.iop != null || v.os.iop != null);
  if (pts.length === 0) return "";

  const W = 700;
  const H = 285;
  const pad = { l: 50, r: 96, t: 22, b: 46 };
  const plotW = W - pad.l - pad.r;
  const plotH = H - pad.t - pad.b;

  const allVals: number[] = [];
  for (const v of pts) {
    if (v.od.iop != null) allVals.push(v.od.iop);
    if (v.os.iop != null) allVals.push(v.os.iop);
  }
  if (model.targetIop.od != null) allVals.push(model.targetIop.od);
  if (model.targetIop.os != null) allVals.push(model.targetIop.os);

  const rawMin = Math.min(...allVals, 10);
  const rawMax = Math.max(...allVals, 22);
  const yMin = Math.max(0, Math.floor((rawMin - 3) / 5) * 5);
  const yMax = Math.ceil((rawMax + 3) / 5) * 5;
  const ySpan = Math.max(10, yMax - yMin);

  // Use time scale if dates span > 0 days, else evenly spaced
  const timestamps = pts.map((v) => Date.parse(v.date + "T00:00:00Z"));
  const validTime = timestamps.every(Number.isFinite) && pts.length > 1 && timestamps[timestamps.length - 1]! > timestamps[0]!;
  const tMin = validTime ? timestamps[0]! : 0;
  const tMax = validTime ? timestamps[timestamps.length - 1]! : Math.max(1, pts.length - 1);

  const xOf = (i: number): number => {
    if (pts.length === 1) return pad.l + plotW / 2;
    const frac = validTime ? (timestamps[i]! - tMin) / (tMax - tMin) : i / (pts.length - 1);
    return pad.l + frac * plotW;
  };
  const yOf = (val: number): number => pad.t + plotH - ((val - yMin) / ySpan) * plotH;

  // Grid & Y-axis ticks every 5 mmHg
  let gridSvg = "";
  for (let tick = yMin; tick <= yMax; tick += 5) {
    const y = yOf(tick);
    gridSvg += `<line x1="${pad.l}" y1="${y.toFixed(1)}" x2="${W - pad.r}" y2="${y.toFixed(1)}" stroke="#E4E7EB" stroke-width="1"/>`;
    gridSvg += `<text x="${pad.l - 8}" y="${(y + 4).toFixed(1)}" text-anchor="end" font-size="11" fill="#4B5563" font-family="var(--font-mono)">${tick}</text>`;
  }

  // Normal reference shading (<= 21 mmHg)
  const normTop = yOf(Math.min(21, yMax));
  const normBot = yOf(yMin);
  const normShade =
    21 > yMin
      ? `<rect x="${pad.l}" y="${normTop.toFixed(1)}" width="${plotW}" height="${Math.max(0, normBot - normTop).toFixed(1)}" fill="#EFF6FF" opacity="0.55"/>
         <line x1="${pad.l}" y1="${normTop.toFixed(1)}" x2="${W - pad.r}" y2="${normTop.toFixed(1)}" stroke="#94A3B8" stroke-width="1" stroke-dasharray="2 3"/>
         <text x="${W - pad.r + 6}" y="${(normTop + 3.5).toFixed(1)}" font-size="10" fill="#5B6675" font-family="var(--font-sans)">Normal ≤21</text>`
      : "";

  // Target IOP dashed reference lines (avoid overlapping labels)
  let targetSvg = "";
  const tOd = model.targetIop.od;
  const tOs = model.targetIop.os;
  if (tOd != null && tOs != null && Math.abs(tOd - tOs) < 0.01) {
    const y = yOf(tOd);
    targetSvg += `<line x1="${pad.l}" y1="${y.toFixed(1)}" x2="${W - pad.r}" y2="${y.toFixed(1)}" stroke="#094D80" stroke-width="1.6" stroke-dasharray="6 4"/>`;
    targetSvg += `<text x="${W - pad.r + 6}" y="${(y + 3.5).toFixed(1)}" font-size="10.5" font-weight="700" fill="#094D80" font-family="var(--font-sans)">Target ≤${fmtNum(tOd, 0)}</text>`;
  } else {
    const odY = tOd != null ? yOf(tOd) : null;
    const osY = tOs != null ? yOf(tOs) : null;
    let odLblY = odY ?? 0;
    let osLblY = osY ?? 0;
    if (odY != null && osY != null && Math.abs(odY - osY) < 13) {
      if (odY <= osY) {
        odLblY = odY - 5;
        osLblY = osY + 7;
      } else {
        osLblY = osY - 5;
        odLblY = odY + 7;
      }
    }
    if (tOd != null && odY != null) {
      targetSvg += `<line x1="${pad.l}" y1="${odY.toFixed(1)}" x2="${W - pad.r}" y2="${odY.toFixed(1)}" stroke="#0E6FB8" stroke-width="1.6" stroke-dasharray="6 3"/>`;
      targetSvg += `<text x="${W - pad.r + 6}" y="${(odLblY + 3.5).toFixed(1)}" font-size="10.5" font-weight="700" fill="#0E6FB8" font-family="var(--font-sans)">Target OD ≤${fmtNum(tOd, 0)}</text>`;
    }
    if (tOs != null && osY != null) {
      targetSvg += `<line x1="${pad.l}" y1="${osY.toFixed(1)}" x2="${W - pad.r}" y2="${osY.toFixed(1)}" stroke="#B45309" stroke-width="1.6" stroke-dasharray="2 3"/>`;
      targetSvg += `<text x="${W - pad.r + 6}" y="${(osLblY + 3.5).toFixed(1)}" font-size="10.5" font-weight="700" fill="#B45309" font-family="var(--font-sans)">Target OS ≤${fmtNum(tOs, 0)}</text>`;
    }
  }

  // Line paths (break across missing measurements)
  function buildPath(getter: (v: VisitRow) => number | undefined): string {
    let d = "";
    let penDown = false;
    for (let i = 0; i < pts.length; i++) {
      const val = getter(pts[i]!);
      if (val == null) {
        penDown = false;
        continue;
      }
      d += `${penDown ? "L" : "M"}${xOf(i).toFixed(1)},${yOf(val).toFixed(1)} `;
      penDown = true;
    }
    return d.trim();
  }

  const odPath = buildPath((v) => v.od.iop);
  const osPath = buildPath((v) => v.os.iop);

  // Markers & direct labels on first/last or single visit
  let markersSvg = "";
  for (let i = 0; i < pts.length; i++) {
    const v = pts[i]!;
    const x = xOf(i);
    const isEdge = i === 0 || i === pts.length - 1;
    if (v.od.iop != null) {
      const y = yOf(v.od.iop);
      const over = tOd != null ? v.od.iop > tOd : v.od.iop > 21;
      markersSvg += `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${over ? 5.2 : 4.2}" fill="${over ? "#FFFFFF" : "#0E6FB8"}" stroke="#0E6FB8" stroke-width="${over ? 2.4 : 1.5}"><title>${esc(`OD ${v.date}: ${fmtNum(v.od.iop, 1)} mmHg`)}</title></circle>`;
      if (isEdge) {
        const yOff = v.os.iop != null && Math.abs(v.od.iop - v.os.iop) < 2.2 && v.od.iop >= v.os.iop ? -10 : -9;
        markersSvg += `<text x="${x.toFixed(1)}" y="${(y + yOff).toFixed(1)}" text-anchor="middle" font-size="10.5" font-weight="700" fill="#094D80" font-family="var(--font-mono)">${fmtNum(v.od.iop, 1)}</text>`;
      }
    }
    if (v.os.iop != null) {
      const y = yOf(v.os.iop);
      const over = tOs != null ? v.os.iop > tOs : v.os.iop > 21;
      const r = over ? 5.5 : 4.6;
      markersSvg += `<polygon points="${x.toFixed(1)},${(y - r).toFixed(1)} ${(x + r).toFixed(1)},${y.toFixed(1)} ${x.toFixed(1)},${(y + r).toFixed(1)} ${(x - r).toFixed(1)},${y.toFixed(1)}" fill="${over ? "#FFFFFF" : "#B45309"}" stroke="#B45309" stroke-width="${over ? 2.2 : 1.5}"><title>${esc(`OS ${v.date}: ${fmtNum(v.os.iop, 1)} mmHg`)}</title></polygon>`;
      if (isEdge) {
        const yOff = v.od.iop != null && Math.abs(v.od.iop - v.os.iop) < 2.2 && v.os.iop <= v.od.iop ? 16 : 15;
        markersSvg += `<text x="${x.toFixed(1)}" y="${(y + yOff).toFixed(1)}" text-anchor="middle" font-size="10.5" font-weight="700" fill="#92400E" font-family="var(--font-mono)">${fmtNum(v.os.iop, 1)}</text>`;
      }
    }
  }

  // X-axis labels (thin out to avoid crowding)
  let xLabelsSvg = "";
  const step = Math.max(1, Math.ceil(pts.length / 6));
  for (let i = 0; i < pts.length; i++) {
    if (i !== 0 && i !== pts.length - 1 && i % step !== 0) continue;
    // Skip penultimate label if too close to last
    if (i !== pts.length - 1 && pts.length > 2 && Math.abs(xOf(pts.length - 1) - xOf(i)) < 44) continue;
    const x = xOf(i);
    xLabelsSvg += `<line x1="${x.toFixed(1)}" y1="${pad.t + plotH}" x2="${x.toFixed(1)}" y2="${pad.t + plotH + 5}" stroke="#CBD2D9" stroke-width="1"/>`;
    xLabelsSvg += `<text x="${x.toFixed(1)}" y="${pad.t + plotH + 19}" text-anchor="middle" font-size="10.5" fill="#4B5563" font-family="var(--font-sans)">${esc(fmtShortDate(pts[i]!.date))}</text>`;
  }

  const last = pts[pts.length - 1]!;
  const aria = `Bilateral intraocular pressure trajectory across ${pts.length} exam${pts.length === 1 ? "" : "s"} (${pts[0]!.date} to ${last.date}). Latest IOP: OD ${last.od.iop != null ? fmtNum(last.od.iop, 1) : "not recorded"} mmHg, OS ${last.os.iop != null ? fmtNum(last.os.iop, 1) : "not recorded"} mmHg.`;

  return `<figure class="eye-chart">
<figcaption>
  <strong>Intraocular Pressure (IOP) Trajectory — OD vs OS</strong>
  <span class="eye-legend">
    <span class="eye-lg"><i class="eye-lg-od"></i>OD (Right · solid ●)</span>
    <span class="eye-lg"><i class="eye-lg-os"></i>OS (Left · dashed ◆)</span>
    <span class="eye-lg"><i class="eye-lg-over"></i>Hollow marker = above target / &gt;21 mmHg</span>
  </span>
</figcaption>
<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(aria)}">
  <rect x="0" y="0" width="${W}" height="${H}" fill="#FFFFFF"/>
  ${normShade}
  ${gridSvg}
  <line x1="${pad.l}" y1="${pad.t}" x2="${pad.l}" y2="${pad.t + plotH}" stroke="#94A3B8" stroke-width="1.2"/>
  <line x1="${pad.l}" y1="${pad.t + plotH}" x2="${W - pad.r}" y2="${pad.t + plotH}" stroke="#94A3B8" stroke-width="1.2"/>
  <text x="14" y="${(pad.t + plotH / 2).toFixed(1)}" text-anchor="middle" font-size="11" font-weight="600" fill="#4B5563" transform="rotate(-90 14 ${(pad.t + plotH / 2).toFixed(1)})" font-family="var(--font-sans)">IOP (mmHg)</text>
  ${targetSvg}
  ${odPath ? `<path d="${odPath}" fill="none" stroke="#0E6FB8" stroke-width="2.3" stroke-linejoin="round" stroke-linecap="round"/>` : ""}
  ${osPath ? `<path d="${osPath}" fill="none" stroke="#B45309" stroke-width="2.2" stroke-dasharray="6 3" stroke-linejoin="round" stroke-linecap="round"/>` : ""}
  ${markersSvg}
  ${xLabelsSvg}
</svg>
</figure>`;
}

function buildStructureFunctionSvg(model: EyeExamModel): string {
  const rnflPts = model.visits.filter((v) => v.od.rnfl != null || v.os.rnfl != null);
  const vfPts = model.visits.filter((v) => v.od.vfMd != null || v.os.vfMd != null);
  if (rnflPts.length < 2 && vfPts.length < 2) return "";

  const panels: string[] = [];

  function renderPanel(
    title: string,
    unit: string,
    pts: VisitRow[],
    getOd: (v: VisitRow) => number | undefined,
    getOs: (v: VisitRow) => number | undefined,
    yMinFloor: number,
    yMaxCeil: number,
    refLine?: { val: number; label: string },
  ): string {
    const W = 340;
    const H = 190;
    const pad = { l: 46, r: 20, t: 26, b: 36 };
    const pw = W - pad.l - pad.r;
    const ph = H - pad.t - pad.b;

    const vals: number[] = [];
    for (const v of pts) {
      const a = getOd(v);
      const b = getOs(v);
      if (a != null) vals.push(a);
      if (b != null) vals.push(b);
    }
    if (refLine) vals.push(refLine.val);
    const minV = Math.min(yMinFloor, Math.floor(Math.min(...vals) - 2));
    const maxV = Math.max(yMaxCeil, Math.ceil(Math.max(...vals) + 2));
    const span = Math.max(4, maxV - minV);

    const xOf = (i: number) => pad.l + (pts.length === 1 ? pw / 2 : (i / (pts.length - 1)) * pw);
    const yOf = (val: number) => pad.t + ph - ((val - minV) / span) * ph;

    let grid = "";
    const steps = 4;
    for (let s = 0; s <= steps; s++) {
      const tv = minV + (span * s) / steps;
      const y = yOf(tv);
      grid += `<line x1="${pad.l}" y1="${y.toFixed(1)}" x2="${W - pad.r}" y2="${y.toFixed(1)}" stroke="#EEF1F4" stroke-width="1"/>`;
      grid += `<text x="${pad.l - 6}" y="${(y + 3.5).toFixed(1)}" text-anchor="end" font-size="10" fill="#5B6675" font-family="var(--font-mono)">${tv.toFixed(0)}</text>`;
    }

    const refSvg = refLine
      ? `<line x1="${pad.l}" y1="${yOf(refLine.val).toFixed(1)}" x2="${W - pad.r}" y2="${yOf(refLine.val).toFixed(1)}" stroke="#94A3B8" stroke-dasharray="3 3" stroke-width="1"/>
         <text x="${W - pad.r - 2}" y="${(yOf(refLine.val) - 4).toFixed(1)}" text-anchor="end" font-size="9.5" fill="#5B6675">${esc(refLine.label)}</text>`
      : "";

    const pathFor = (fn: (v: VisitRow) => number | undefined) => {
      let d = "";
      let pen = false;
      for (let i = 0; i < pts.length; i++) {
        const val = fn(pts[i]!);
        if (val == null) { pen = false; continue; }
        d += `${pen ? "L" : "M"}${xOf(i).toFixed(1)},${yOf(val).toFixed(1)} `;
        pen = true;
      }
      return d.trim();
    };

    let dots = "";
    for (let i = 0; i < pts.length; i++) {
      const a = getOd(pts[i]!);
      const b = getOs(pts[i]!);
      const x = xOf(i);
      if (a != null) dots += `<circle cx="${x.toFixed(1)}" cy="${yOf(a).toFixed(1)}" r="3.5" fill="#0E6FB8"/>`;
      if (b != null) {
        const y = yOf(b);
        dots += `<polygon points="${x.toFixed(1)},${(y - 4).toFixed(1)} ${(x + 4).toFixed(1)},${y.toFixed(1)} ${x.toFixed(1)},${(y + 4).toFixed(1)} ${(x - 4).toFixed(1)},${y.toFixed(1)}" fill="#B45309"/>`;
      }
    }

    const firstLbl = fmtShortDate(pts[0]!.date);
    const lastLbl = fmtShortDate(pts[pts.length - 1]!.date);
    const aria = `${title} (${unit}) trend across ${pts.length} visits from ${firstLbl} to ${lastLbl}.`;

    return `<div class="eye-mini-card">
      <div class="eye-mini-head"><strong>${esc(title)}</strong><span class="mono">${esc(unit)}</span></div>
      <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(aria)}">
        <rect x="0" y="0" width="${W}" height="${H}" fill="#FFFFFF"/>
        ${grid}
        ${refSvg}
        <path d="${pathFor(getOd)}" fill="none" stroke="#0E6FB8" stroke-width="2"/>
        <path d="${pathFor(getOs)}" fill="none" stroke="#B45309" stroke-width="2" stroke-dasharray="5 3"/>
        ${dots}
        <text x="${pad.l}" y="${H - 10}" font-size="10" fill="#4B5563">${esc(firstLbl)}</text>
        <text x="${W - pad.r}" y="${H - 10}" text-anchor="end" font-size="10" fill="#4B5563">${esc(lastLbl)}</text>
      </svg>
    </div>`;
  }

  if (rnflPts.length >= 2) {
    panels.push(renderPanel("OCT RNFL Average Thickness", "µm", rnflPts, (v) => v.od.rnfl, (v) => v.os.rnfl, 55, 105, { val: 80, label: "Borderline ~80 µm" }));
  }
  if (vfPts.length >= 2) {
    panels.push(renderPanel("Visual Field Mean Deviation (MD)", "dB", vfPts, (v) => v.od.vfMd, (v) => v.os.vfMd, -12, 0, { val: -2, label: "Normal ≥ −2 dB" }));
  }

  return `<div class="eye-mini-grid">${panels.join("\n")}</div>`;
}

/* ---------- Active Vision Prescriptions Section ---------- */

function fmtDiopter(v?: number): string {
  if (v == null || !Number.isFinite(v)) return "—";
  if (Math.abs(v) < 0.001) return "PLANO";
  return `${v > 0 ? "+" : ""}${v.toFixed(2)}`;
}

function fmtAdd(v?: number): string {
  if (v == null || !Number.isFinite(v)) return "—";
  return `${v >= 0 ? "+" : ""}${v.toFixed(2)}`;
}

function fmtAxis(v?: number): string {
  if (v == null || !Number.isFinite(v)) return "—";
  return `${String(Math.round(v)).padStart(3, "0")}°`;
}

function fmtPrismList(prisms: EyeRxPrism[]): string {
  if (!prisms.length) return "—";
  return prisms
    .map((p) => {
      const b = p.base.toLowerCase();
      const abbr = b === "up" ? "BU" : b === "down" ? "BD" : b === "in" ? "BI" : b === "out" ? "BO" : p.base.toUpperCase();
      return `${p.amount.toFixed(2)}Δ ${abbr}`;
    })
    .join(" · ");
}

function fmtRxDuration(val?: number, unit?: string): string {
  if (val == null) return "";
  const u = (unit ?? "").toLowerCase();
  if (val === 1 && (u === "d" || u === "day")) return "Daily (1 d)";
  if ((val === 14 && u === "d") || (val === 2 && u === "wk")) return "Biweekly (2 wk)";
  if (val === 1 && (u === "mo" || u === "month")) return "Monthly (1 mo)";
  if (u === "d") return `${val} day${val === 1 ? "" : "s"}`;
  if (u === "wk") return `${val} wk`;
  if (u === "mo") return `${val} mo`;
  return `${val} ${unit ?? ""}`.trim();
}

function fmtPdLabel(pd: EyePdInfo | null): string {
  if (!pd) return "";
  if (pd.rightMm != null && pd.leftMm != null) {
    const sum = pd.binocularMm ?? pd.rightMm + pd.leftMm;
    return `OD ${pd.rightMm.toFixed(1)} / OS ${pd.leftMm.toFixed(1)} mm (total ${sum.toFixed(1)} mm)`;
  }
  if (pd.binocularMm != null) return `${pd.binocularMm.toFixed(1)} mm (binocular)`;
  if (pd.rightMm != null) return `OD ${pd.rightMm.toFixed(1)} mm`;
  if (pd.leftMm != null) return `OS ${pd.leftMm.toFixed(1)} mm`;
  return "";
}

function buildVisionRxSection(model: EyeExamModel): string {
  if (model.visionPrescriptions.length === 0) return "";

  const pdText = fmtPdLabel(model.pd);

  const cards = model.visionPrescriptions.map((rx) => {
    const productTitle =
      rx.glasses.length && rx.contacts.length
        ? "Eyeglasses & Contact Lenses"
        : rx.contacts.length
          ? "Contact Lenses"
          : "Eyeglasses";

    const metaBits: string[] = [];
    if (rx.dateWritten) metaBits.push(`<span><strong>Written:</strong> ${esc(fmtDate(rx.dateWritten))}</span>`);
    if (rx.expires) metaBits.push(`<span><strong>Expires:</strong> ${esc(fmtDate(rx.expires))}</span>`);
    if (rx.prescriberName) {
      metaBits.push(
        `<span><strong>Prescriber:</strong> ${esc(rx.prescriberName)}${rx.prescriberNpi ? ` <span class="mono">(NPI ${esc(rx.prescriberNpi)})</span>` : ""}</span>`,
      );
    }
    if (pdText && rx.glasses.length > 0) {
      metaBits.push(`<span><strong>PD:</strong> <span class="mono">${esc(pdText)}</span></span>`);
    }

    const tables: string[] = [];
    if (rx.glasses.length > 0) {
      const hasAdd = rx.glasses.some((s) => s.add != null);
      const hasPrism = rx.glasses.some((s) => s.prism.length > 0);
      const rows = rx.glasses
        .map(
          (s) => `<tr>
  <th scope="row">${s.eye === "right" ? "OD (Right)" : "OS (Left)"}</th>
  <td data-label="Sphere" class="mono eye-rx-pwr">${esc(fmtDiopter(s.sphere))}</td>
  <td data-label="Cylinder" class="mono">${esc(fmtDiopter(s.cylinder))}</td>
  <td data-label="Axis" class="mono">${esc(fmtAxis(s.axis))}</td>
  ${hasAdd ? `<td data-label="Add" class="mono">${esc(fmtAdd(s.add))}</td>` : ""}
  ${hasPrism ? `<td data-label="Prism" class="mono">${esc(fmtPrismList(s.prism))}</td>` : ""}
</tr>`,
        )
        .join("\n");
      tables.push(`<div class="tablewrap stacks"><table>
<thead><tr>
  <th>Eye</th>
  <th>Sphere</th>
  <th>Cylinder</th>
  <th>Axis</th>
  ${hasAdd ? "<th>Add</th>" : ""}
  ${hasPrism ? "<th>Prism</th>" : ""}
</tr></thead>
<tbody>${rows}</tbody>
</table></div>`);
    }

    if (rx.contacts.length > 0) {
      const hasCyl = rx.contacts.some((s) => s.cylinder != null || s.axis != null);
      const hasAdd = rx.contacts.some((s) => s.add != null);
      const hasPrism = rx.contacts.some((s) => s.prism.length > 0);
      const rows = rx.contacts
        .map((s) => {
          const mainPwr = s.power ?? s.sphere;
          const details = [s.brand, fmtRxDuration(s.durationValue, s.durationUnit), s.color ? `Tint: ${s.color}` : ""].filter(Boolean);
          return `<tr>
  <th scope="row">${s.eye === "right" ? "OD (Right)" : "OS (Left)"}</th>
  <td data-label="Power / SPH" class="mono eye-rx-pwr">${esc(fmtDiopter(mainPwr))}</td>
  ${hasCyl ? `<td data-label="Cylinder" class="mono">${esc(fmtDiopter(s.cylinder))}</td><td data-label="Axis" class="mono">${esc(fmtAxis(s.axis))}</td>` : ""}
  ${hasAdd ? `<td data-label="Add" class="mono">${esc(fmtAdd(s.add))}</td>` : ""}
  ${hasPrism ? `<td data-label="Prism" class="mono">${esc(fmtPrismList(s.prism))}</td>` : ""}
  <td data-label="BC" class="mono">${s.backCurve != null ? `${s.backCurve.toFixed(2)} mm` : "—"}</td>
  <td data-label="DIA" class="mono">${s.diameter != null ? `${s.diameter.toFixed(1)} mm` : "—"}</td>
  <td data-label="Brand &amp; Schedule">${esc(details.join(" · ") || "—")}</td>
</tr>`;
        })
        .join("\n");
      tables.push(`<div class="tablewrap stacks"><table>
<thead><tr>
  <th>Eye</th>
  <th>Power / SPH</th>
  ${hasCyl ? "<th>Cylinder</th><th>Axis</th>" : ""}
  ${hasAdd ? "<th>Add</th>" : ""}
  ${hasPrism ? "<th>Prism</th>" : ""}
  <th>BC</th>
  <th>DIA</th>
  <th>Brand &amp; Schedule</th>
</tr></thead>
<tbody>${rows}</tbody>
</table></div>`);
    }

    // Collect dispensing notes (deduplicated when OD == OS)
    const noteItems: string[] = [];
    for (const [grp, label] of [
      [rx.glasses, "Eyeglasses"],
      [rx.contacts, "Contacts"],
    ] as const) {
      const odN = grp.find((s) => s.eye === "right")?.notes.join("; ") ?? "";
      const osN = grp.find((s) => s.eye === "left")?.notes.join("; ") ?? "";
      if (odN && osN && odN === osN) {
        noteItems.push(`<span><strong>${label} notes:</strong> ${esc(odN)}</span>`);
      } else {
        if (odN) noteItems.push(`<span><strong>${label} OD:</strong> ${esc(odN)}</span>`);
        if (osN) noteItems.push(`<span><strong>${label} OS:</strong> ${esc(osN)}</span>`);
      }
    }

    return `<div class="eye-rx-card">
  <div class="eye-rx-head">
    <strong>${esc(productTitle)}</strong>
    <span class="eye-pill eye-pill-ok">${esc(rx.status.charAt(0).toUpperCase() + rx.status.slice(1))}</span>
  </div>
  ${metaBits.length ? `<div class="eye-rx-meta">${metaBits.join("")}</div>` : ""}
  ${tables.join("\n")}
  ${noteItems.length ? `<div class="eye-rx-notes">${noteItems.join(" · ")}</div>` : ""}
</div>`;
  });

  const pdOnlyRow =
    pdText && !model.visionPrescriptions.some((rx) => rx.glasses.length > 0)
      ? `<p class="eye-rx-pd-note"><strong>Pupillary Distance (LOINC 79886-8):</strong> <span class="mono">${esc(pdText)}</span></p>`
      : "";

  return `<section id="vision-prescriptions">
<h2>Active Vision Prescriptions</h2>
<div class="eye-rx-list">${cards.join("\n")}</div>
${pdOnlyRow}
</section>`;
}

/* ---------- Scoped Styles (.eye-*) ---------- */

const STYLE = `<style>
.eye-ident { display: flex; flex-wrap: wrap; gap: var(--space-1) var(--space-4); margin: 0 0 var(--space-2); font-size: var(--fs-sm); color: var(--fg-2); }
.eye-ident strong { color: var(--fg-1); }
.eye-alert { margin: var(--space-3) 0; padding: var(--space-3) var(--space-4); border: 1.5px solid #B42318; border-left: 6px double #B42318; border-radius: var(--radius-md); background: #FEF2F2; color: var(--fg-1); }
.eye-alert strong { color: #8A1710; display: block; margin-bottom: 2px; }
.eye-status-ok { margin: var(--space-3) 0; padding: var(--space-2) var(--space-4); border: 1px solid #2A7B4F; border-left: 4px solid #2A7B4F; border-radius: var(--radius-md); background: #ECFDF3; color: #165232; font-size: var(--fs-sm); font-weight: 600; }
.eye-banner { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 15rem), 1fr)); gap: var(--space-3); margin: var(--space-4) 0; }
.eye-card { padding: var(--space-3) var(--space-4); border: 1px solid var(--border); border-radius: var(--radius-md); background: var(--surface); min-width: 0; overflow-wrap: anywhere; }
.eye-card-dx { border-left: 4px solid var(--brand); }
.eye-card-dx.eye-refuted { border-left-color: #2A7B4F; background: #F7FCF9; }
.eye-card-dx.eye-suspect { border-left-color: #B47B00; background: #FFFBF0; }
.eye-card-k { display: block; font-size: var(--fs-xs); font-weight: 700; text-transform: uppercase; letter-spacing: 0.05em; color: var(--fg-3); margin-bottom: 4px; }
.eye-card-v { font-size: var(--fs-md); font-weight: 700; color: var(--fg-1); line-height: 1.25; }
.eye-card-sub { font-size: var(--fs-xs); color: var(--fg-2); margin-top: 4px; line-height: 1.45; }
.eye-cct-row { display: flex; flex-wrap: wrap; gap: var(--space-2) var(--space-4); margin-top: 4px; font-size: var(--fs-sm); }
.eye-pill { display: inline-flex; align-items: center; gap: 4px; padding: 1px 8px; border-radius: var(--radius-pill); font-size: var(--fs-xs); font-weight: 700; border: 1px solid var(--border-strong); background: var(--surface-alt); color: var(--fg-2); }
.eye-pill-alert { background: #FDECEB; border-color: #B42318; color: #8A1710; }
.eye-pill-caut { background: #FFF7E0; border-color: #B47B00; color: #6E4900; }
.eye-pill-ok { background: #E6F6EC; border-color: #2A7B4F; color: #165232; }
.eye-pill-derived { border-style: dashed; background: var(--surface); color: var(--fg-2); font-weight: 600; }
.eye-chart { margin: var(--space-4) 0; padding: var(--space-4); border: 1px solid var(--border); border-radius: var(--radius-md); background: var(--surface); }
.eye-chart figcaption { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: baseline; gap: var(--space-2); margin-bottom: var(--space-3); font-size: var(--fs-sm); color: var(--fg-1); }
.eye-chart svg { display: block; width: 100%; height: auto; }
.eye-legend { display: flex; flex-wrap: wrap; gap: var(--space-2) var(--space-3); font-size: var(--fs-xs); color: var(--fg-2); }
.eye-lg { display: inline-flex; align-items: center; gap: 5px; }
.eye-lg-od { display: inline-block; width: 12px; height: 3px; background: #0E6FB8; border-radius: 2px; }
.eye-lg-os { display: inline-block; width: 12px; height: 0; border-top: 2.5px dashed #B45309; }
.eye-lg-over { display: inline-block; width: 9px; height: 9px; border-radius: 50%; border: 2px solid #0E6FB8; background: #FFFFFF; }
.eye-mini-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 17rem), 1fr)); gap: var(--space-3); margin: var(--space-3) 0 var(--space-4); }
.eye-mini-card { padding: var(--space-3); border: 1px solid var(--border); border-radius: var(--radius-md); background: var(--surface); min-width: 0; }
.eye-mini-head { display: flex; justify-content: space-between; align-items: baseline; gap: var(--space-2); margin-bottom: var(--space-2); font-size: var(--fs-xs); color: var(--fg-2); }
.eye-mini-head strong { color: var(--fg-1); font-size: var(--fs-sm); }
.eye-mini-card svg { display: block; width: 100%; height: auto; }
.eye-muted { color: var(--fg-3); }
.eye-sub { font-size: var(--fs-xs); color: var(--fg-2); }
.eye-over { color: #8A1710; font-weight: 700; }
.eye-bilat { display: flex; flex-direction: column; gap: 2px; font-variant-numeric: tabular-nums; }
.eye-eye-lbl { display: inline-block; min-width: 1.7rem; font-size: var(--fs-xs); font-weight: 700; color: var(--fg-3); }
.eye-rx-list { display: flex; flex-direction: column; gap: var(--space-3); margin: var(--space-3) 0; }
.eye-rx-card { padding: var(--space-3) var(--space-4); border: 1px solid var(--border); border-left: 4px solid var(--brand); border-radius: var(--radius-md); background: var(--surface); }
.eye-rx-head { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: var(--space-2); margin-bottom: var(--space-2); }
.eye-rx-head strong { font-size: var(--fs-md); color: var(--fg-1); }
.eye-rx-meta { display: flex; flex-wrap: wrap; gap: var(--space-1) var(--space-4); margin-bottom: var(--space-3); font-size: var(--fs-xs); color: var(--fg-2); }
.eye-rx-meta strong { color: var(--fg-1); }
.eye-rx-pwr { font-weight: 700; color: var(--fg-1); }
.eye-rx-notes { margin-top: var(--space-2); padding: var(--space-2) var(--space-3); border-radius: var(--radius-sm); background: var(--info-wash); font-size: var(--fs-xs); color: var(--fg-1); }
.eye-rx-pd-note { font-size: var(--fs-sm); color: var(--fg-2); margin-top: var(--space-2); }
@media (max-width: 36rem) {
  .eye-chart { padding: var(--space-3) var(--space-2); }
}
</style>`;

/* ---------- Main Renderer ---------- */

export const renderEyeExam: CodecRenderer = (ctx: RenderContext): RenderedView => {
  const m = parseEyeExamBundle(ctx.bundle);
  const firstVisit = m.visits[0];
  const latestVisit = m.visits[m.visits.length - 1];
  const age = computeAge(m.patient.birthDate, latestVisit?.date);

  const patTitle = m.patient.name ? `Eye Exam & Glaucoma Log — ${m.patient.name}` : "Eye Exam & Glaucoma Log";
  const spanText =
    m.visits.length > 1 && firstVisit && latestVisit
      ? `${fmtDate(firstVisit.date)} – ${fmtDate(latestVisit.date)}`
      : latestVisit
        ? fmtDate(latestVisit.date)
        : "No visits recorded";

  // Find latest non-null values for KPI tiles
  const latestOf = <T,>(fn: (v: VisitRow) => T | undefined): T | undefined => {
    for (let i = m.visits.length - 1; i >= 0; i--) {
      const val = fn(m.visits[i]!);
      if (val !== undefined) return val;
    }
    return undefined;
  };
  const firstOf = <T,>(fn: (v: VisitRow) => T | undefined): T | undefined => {
    for (let i = 0; i < m.visits.length; i++) {
      const val = fn(m.visits[i]!);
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

  // Safety checks: IOP above target (or >= 22 mmHg when no target Goal is defined)
  const alerts: string[] = [];
  if (latIopOd != null) {
    if (m.targetIop.od != null && latIopOd > m.targetIop.od) {
      alerts.push(`OD (Right eye) latest IOP ${fmtNum(latIopOd, 1)} mmHg exceeds target ≤${fmtNum(m.targetIop.od, 0)} mmHg`);
    } else if (m.targetIop.od == null && latIopOd >= 22) {
      alerts.push(`OD (Right eye) elevated IOP ${fmtNum(latIopOd, 1)} mmHg (reference ≤21 mmHg)`);
    }
  }
  if (latIopOs != null) {
    if (m.targetIop.os != null && latIopOs > m.targetIop.os) {
      alerts.push(`OS (Left eye) latest IOP ${fmtNum(latIopOs, 1)} mmHg exceeds target ≤${fmtNum(m.targetIop.os, 0)} mmHg`);
    } else if (m.targetIop.os == null && latIopOs >= 22) {
      alerts.push(`OS (Left eye) elevated IOP ${fmtNum(latIopOs, 1)} mmHg (reference ≤21 mmHg)`);
    }
  }
  const urgentIop = (latIopOd != null && latIopOd >= 30) || (latIopOs != null && latIopOs >= 30);
  const hasTargets = m.targetIop.od != null || m.targetIop.os != null;
  const allAtTarget =
    hasTargets &&
    alerts.length === 0 &&
    ((m.targetIop.od == null || (latIopOd != null && latIopOd <= m.targetIop.od)) &&
      (m.targetIop.os == null || (latIopOs != null && latIopOs <= m.targetIop.os)));

  // Header tags
  const tags: string[] = [`<span class="tag">Ophthalmology &amp; Glaucoma</span>`];
  if (m.diagnosis) {
    const cls = m.diagnosis.isRefuted ? "eye-pill eye-pill-ok" : m.diagnosis.isSuspect ? "eye-pill eye-pill-caut" : "tag";
    tags.push(`<span class="${cls}">${esc(m.diagnosis.display)}</span>`);
  }
  tags.push(`<span class="tag">${m.visits.length} exam${m.visits.length === 1 ? "" : "s"}</span>`);
  if (m.visionPrescriptions.length > 0) {
    const hasG = m.visionPrescriptions.some((rx) => rx.glasses.length > 0);
    const hasC = m.visionPrescriptions.some((rx) => rx.contacts.length > 0);
    const rxLbl = hasG && hasC ? "Eyeglasses + Contacts Rx" : hasC ? "Contacts Rx" : "Eyeglasses Rx";
    tags.push(`<span class="tag">${esc(rxLbl)}</span>`);
  }

  // Identity strip
  const identParts: string[] = [];
  if (m.patient.name) identParts.push(`<span><strong>Patient:</strong> ${esc(m.patient.name)}</span>`);
  if (m.patient.birthDate) {
    identParts.push(`<span><strong>DOB:</strong> <span class="mono">${esc(m.patient.birthDate)}</span>${age != null ? ` (${age} yr)` : ""}</span>`);
  }
  if (m.patient.gender) identParts.push(`<span><strong>Sex:</strong> ${esc(m.patient.gender)}</span>`);
  identParts.push(`<span><strong>Exams:</strong> ${esc(spanText)}</span>`);
  if (m.practitioner.name) identParts.push(`<span><strong>Clinician:</strong> ${esc(m.practitioner.name)}</span>`);
  if (m.organization.name) identParts.push(`<span><strong>Clinic:</strong> ${esc(m.organization.name)}</span>`);

  const headerHtml = `<header class="top">
<p class="codec-head-tags">${tags.join("")}</p>
<h1 tabindex="-1">${esc(patTitle)}</h1>
<div class="eye-ident">${identParts.join("")}</div>
<p class="meta">${esc(ctx.label)}</p>
</header>`;

  // Safety alert / target status
  let alertHtml = "";
  if (alerts.length > 0) {
    alertHtml = `<div class="eye-alert" role="alert">
<strong>⚠ ${urgentIop ? "URGENT: SEVERELY ELEVATED IOP (≥30 mmHg)" : "IOP ABOVE TARGET / ELEVATED"}</strong>
<span>${esc(alerts.join(" · "))}. Review drop adherence and optic nerve status.</span>
</div>`;
  } else if (allAtTarget) {
    const parts: string[] = [];
    if (latIopOd != null && m.targetIop.od != null) parts.push(`OD ${fmtNum(latIopOd, 1)} ≤ ${fmtNum(m.targetIop.od, 0)} mmHg`);
    if (latIopOs != null && m.targetIop.os != null) parts.push(`OS ${fmtNum(latIopOs, 1)} ≤ ${fmtNum(m.targetIop.os, 0)} mmHg`);
    alertHtml = `<div class="eye-status-ok" role="status">✓ Latest IOP at target (${esc(parts.join(" · "))})</div>`;
  }

  // Glaucoma diagnosis, pachymetry & drop regimen banner
  const bannerCards: string[] = [];
  if (m.diagnosis) {
    const dxTone = m.diagnosis.isRefuted ? "eye-refuted" : m.diagnosis.isSuspect ? "eye-suspect" : "";
    const verLabel = m.diagnosis.isRefuted
      ? "Refuted (explicitly absent)"
      : m.diagnosis.verificationStatus
        ? `${m.diagnosis.clinicalStatus ? `${m.diagnosis.clinicalStatus} · ` : ""}${m.diagnosis.verificationStatus}`
        : "Recorded";
    bannerCards.push(`<div class="eye-card eye-card-dx ${dxTone}">
      <span class="eye-card-k">Glaucoma Diagnosis</span>
      <div class="eye-card-v">${esc(m.diagnosis.display)}</div>
      <div class="eye-card-sub">${esc(verLabel)}${m.diagnosis.code ? ` · <span class="mono">SNOMED ${esc(m.diagnosis.code)}</span>` : ""}</div>
    </div>`);
  }

  if (m.pachymetry.od != null || m.pachymetry.os != null) {
    const odClass = classifyCct(m.pachymetry.od);
    const osClass = classifyCct(m.pachymetry.os);
    const thinWarn = (m.pachymetry.od != null && m.pachymetry.od < 520) || (m.pachymetry.os != null && m.pachymetry.os < 520);
    bannerCards.push(`<div class="eye-card">
      <span class="eye-card-k">Pachymetry (Central Corneal Thickness)</span>
      <div class="eye-cct-row">
        <span><strong>OD:</strong> <span class="mono">${m.pachymetry.od != null ? `${fmtNum(m.pachymetry.od, 0)} µm` : "Not recorded"}</span> <span class="eye-pill ${odClass.tone === "caut" ? "eye-pill-caut" : odClass.tone === "ok" ? "eye-pill-ok" : ""}">${esc(odClass.label)}</span></span>
        <span><strong>OS:</strong> <span class="mono">${m.pachymetry.os != null ? `${fmtNum(m.pachymetry.os, 0)} µm` : "Not recorded"}</span> <span class="eye-pill ${osClass.tone === "caut" ? "eye-pill-caut" : osClass.tone === "ok" ? "eye-pill-ok" : ""}">${esc(osClass.label)}</span></span>
      </div>
      ${thinWarn ? `<div class="eye-card-sub">⚠ Thin cornea (&lt;520 µm): Goldmann IOP may underestimate true intraocular pressure.</div>` : ""}
    </div>`);
  }

  if (m.dropRegimens.length > 0) {
    bannerCards.push(`<div class="eye-card">
      <span class="eye-card-k">Ophthalmic Drop Regimen</span>
      <div class="eye-card-v" style="font-size: var(--fs-sm); font-weight: 600;">${esc(m.dropRegimens.join("; "))}</div>
      <div class="eye-card-sub">Route: Ophthalmic · Active medication statement</div>
    </div>`);
  }

  const bannerHtml = bannerCards.length > 0 ? `<div class="eye-banner">${bannerCards.join("\n")}</div>` : "";

  // KPI strip
  const iopDeltaStr =
    m.visits.length > 1 && latIopOd != null && baseIopOd != null && latIopOs != null && baseIopOs != null
      ? `Δ from baseline: OD ${fmtSigned(latIopOd - baseIopOd, 1)}, OS ${fmtSigned(latIopOs - baseIopOs, 1)}`
      : hasTargets
        ? `Target: OD ${m.targetIop.od != null ? `≤${m.targetIop.od}` : "—"} / OS ${m.targetIop.os != null ? `≤${m.targetIop.os}` : "—"}`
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

  const kpiHtml = `<div class="kpi-strip" id="summary">
<div class="kpi-tile">
  <span class="k">Latest IOP (OD / OS)</span>
  <span class="v">${latIopOd != null ? fmtNum(latIopOd, 1) : "—"} / ${latIopOs != null ? fmtNum(latIopOs, 1) : "—"} <small style="font-size:0.65em;font-weight:500;">mmHg</small></span>
  <span class="d">${esc(iopDeltaStr)}</span>
</div>
<div class="kpi-tile">
  <span class="k">Latest Visual Acuity</span>
  <span class="v">${esc(fmtVaCompact(latVaOd))} / ${esc(fmtVaCompact(latVaOs))}</span>
  <span class="d">OD / OS${m.hasDerivedSnellen ? " · Snellen derived from LogMAR" : ""}</span>
</div>
<div class="kpi-tile">
  <span class="k">Cup-to-Disc Ratio</span>
  <span class="v">${latCdOd != null ? fmtNum(latCdOd, 1) : "—"} / ${latCdOs != null ? fmtNum(latCdOs, 1) : "—"}</span>
  <span class="d">${esc(cdSub)}</span>
</div>
${ctx.cardBytes != null ? `<div class="kpi-tile"><span class="k">QR card size</span><span class="v">${esc(fmtBytesShort(ctx.cardBytes))}</span><span class="d">${ctx.qrVersion ? `Version ${ctx.qrVersion}-L` : "Compact card"}</span></div>` : ""}
</div>`;

  // Charts
  const iopChartHtml = buildIopSvg(m);
  const sfChartHtml = buildStructureFunctionSvg(m);

  // Visit table (most recent first or chronological — chronological matches chart left-to-right; show clear order)
  const hasUcVa = m.visits.some((v) => v.od.vaUc != null || v.os.vaUc != null);
  const hasCd = m.visits.some((v) => v.od.cd != null || v.os.cd != null);
  const hasVf = m.visits.some((v) => v.od.vfMd != null || v.os.vfMd != null || v.od.vfPsd != null || v.os.vfPsd != null);
  const hasRnfl = m.visits.some((v) => v.od.rnfl != null || v.os.rnfl != null);
  const hasNotes = m.visits.some((v) => v.notes.length > 0);

  const fmtIopSide = (side: EyeSide, val?: number, method?: string) => {
    if (val == null) return `<div><span class="eye-eye-lbl">${side}</span><span class="eye-muted">—</span></div>`;
    const tgt = side === "OD" ? m.targetIop.od : m.targetIop.os;
    const over = tgt != null ? val > tgt : val >= 22;
    const mStr = method ? ` <span class="eye-sub">${esc(shortMethod(method))}</span>` : "";
    return `<div><span class="eye-eye-lbl">${side}</span><span class="${over ? "eye-over" : ""}">${fmtNum(val, 1)}</span>${over ? ` <span aria-label="above target">▲</span>` : ""}${mStr}</div>`;
  };

  const fmtVfSide = (side: EyeSide, md?: number, psd?: number) => {
    if (md == null && psd == null) return `<div><span class="eye-eye-lbl">${side}</span><span class="eye-muted">—</span></div>`;
    const parts: string[] = [];
    if (md != null) parts.push(`MD ${fmtSigned(md, 1)}`);
    if (psd != null) parts.push(`PSD ${fmtNum(psd, 1)}`);
    return `<div><span class="eye-eye-lbl">${side}</span><span class="mono">${esc(parts.join(" / "))}</span></div>`;
  };

  const visitRows = [...m.visits]
    .reverse()
    .map((v) => {
      const cells: string[] = [];
      cells.push(`<th scope="row" class="mono">${esc(v.date)}${v.time ? `<div class="eye-sub">${esc(v.time)}</div>` : ""}</th>`);
      cells.push(`<td data-label="IOP (mmHg)"><div class="eye-bilat">${fmtIopSide("OD", v.od.iop, v.od.iopMethod)}${fmtIopSide("OS", v.os.iop, v.os.iopMethod)}</div></td>`);
      cells.push(`<td data-label="Best-Corrected VA"><div class="eye-bilat"><div><span class="eye-eye-lbl">OD</span>${fmtVaCell(v.od.vaBc)}</div><div><span class="eye-eye-lbl">OS</span>${fmtVaCell(v.os.vaBc)}</div></div></td>`);
      if (hasUcVa) {
        cells.push(`<td data-label="Uncorrected VA"><div class="eye-bilat"><div><span class="eye-eye-lbl">OD</span>${fmtVaCell(v.od.vaUc)}</div><div><span class="eye-eye-lbl">OS</span>${fmtVaCell(v.os.vaUc)}</div></div></td>`);
      }
      if (hasCd) {
        cells.push(`<td data-label="C/D Ratio"><div class="eye-bilat"><div><span class="eye-eye-lbl">OD</span><span class="mono">${v.od.cd != null ? fmtNum(v.od.cd, 1) : "—"}</span></div><div><span class="eye-eye-lbl">OS</span><span class="mono">${v.os.cd != null ? fmtNum(v.os.cd, 1) : "—"}</span></div></div></td>`);
      }
      if (hasVf) {
        cells.push(`<td data-label="VF MD / PSD (dB)"><div class="eye-bilat">${fmtVfSide("OD", v.od.vfMd, v.od.vfPsd)}${fmtVfSide("OS", v.os.vfMd, v.os.vfPsd)}</div></td>`);
      }
      if (hasRnfl) {
        cells.push(`<td data-label="OCT RNFL (µm)"><div class="eye-bilat"><div><span class="eye-eye-lbl">OD</span><span class="mono">${v.od.rnfl != null ? `${fmtNum(v.od.rnfl, 0)} µm` : "—"}</span></div><div><span class="eye-eye-lbl">OS</span><span class="mono">${v.os.rnfl != null ? `${fmtNum(v.os.rnfl, 0)} µm` : "—"}</span></div></div></td>`);
      }
      if (hasNotes) {
        cells.push(`<td data-label="Clinical Note">${v.notes.length ? esc(v.notes.join("; ")) : `<span class="eye-muted">—</span>`}</td>`);
      }
      return `<tr>${cells.join("")}</tr>`;
    })
    .join("\n");

  const tableHtml = `<section id="eye-visits">
<h2>Longitudinal Eye Exams (${m.visits.length})</h2>
<div class="tablewrap stacks"><table>
<thead><tr>
  <th>Date</th>
  <th>IOP (mmHg)</th>
  <th>Best-Corrected VA</th>
  ${hasUcVa ? "<th>Uncorrected VA</th>" : ""}
  ${hasCd ? "<th>C/D Ratio</th>" : ""}
  ${hasVf ? "<th>VF MD / PSD (dB)</th>" : ""}
  ${hasRnfl ? "<th>OCT RNFL (µm)</th>" : ""}
  ${hasNotes ? "<th>Clinical Note</th>" : ""}
</tr></thead>
<tbody>${visitRows || `<tr><th scope="row">Not recorded</th><td data-label="IOP (mmHg)" colspan="3">No eye exam visits recorded in Bundle</td></tr>`}</tbody>
</table></div>
</section>`;

  // Active Vision Prescriptions (embedded when VisionPrescription resources are present alongside exams)
  const visionRxHtml = buildVisionRxSection(m);

  // Extra unmapped findings (never silently drop unknown observations)
  const extraHtml =
    m.extraFindings.length > 0
      ? `<details><summary>Additional recorded findings (${m.extraFindings.length})</summary>
<div class="tablewrap stacks"><table>
<thead><tr><th>Observation</th><th>Side</th><th>Value</th><th>Date</th></tr></thead>
<tbody>${m.extraFindings
          .map(
            (f) => `<tr><th scope="row">${esc(f.label)}</th><td data-label="Side">${esc(f.side)}</td><td data-label="Value" class="mono">${esc(f.value)}</td><td data-label="Date" class="mono">${esc(f.date)}</td></tr>`,
          )
          .join("\n")}</tbody>
</table></div>
</details>`
      : "";

  // Provenance facts
  const phone = m.organization.phone || m.practitioner.phone;
  const telHref = phone ? sanitizeTelHref(phone) : null;
  const facts: string[] = [];
  if (m.practitioner.name) {
    facts.push(`<div><dt>Ophthalmologist / Optometrist</dt><dd>${esc(m.practitioner.name)}${m.practitioner.npi ? ` · <span class="mono">NPI ${esc(m.practitioner.npi)}</span>` : ""}</dd></div>`);
  }
  if (m.organization.name) facts.push(`<div><dt>Eye Clinic</dt><dd>${esc(m.organization.name)}</dd></div>`);
  if (phone) {
    facts.push(`<div><dt>Clinic Phone</dt><dd>${telHref ? `<a href="${esc(telHref)}">${esc(phone)}</a>` : esc(phone)}</dd></div>`);
  }
  if (m.tonometryMethods.length > 0) {
    facts.push(`<div><dt>Tonometry Method(s)</dt><dd>${esc(m.tonometryMethods.join(", "))}</dd></div>`);
  }
  if (m.hasDerivedSnellen) {
    facts.push(`<div><dt>Visual Acuity Derivation</dt><dd><span class="eye-pill eye-pill-derived">Snellen equivalent (derived)</span> Computed deterministically from exact recorded LogMAR hundredths.</dd></div>`);
  }

  const factsHtml =
    facts.length > 0
      ? `<section id="eye-provenance"><h2>Clinic &amp; Provenance</h2><dl class="facts">${facts.join("")}</dl></section>`
      : "";

  return {
    html: `${STYLE}\n${headerHtml}\n${alertHtml}\n${bannerHtml}\n${kpiHtml}\n${iopChartHtml}\n${sfChartHtml}\n${visionRxHtml}\n${tableHtml}\n${extraHtml}\n${factsHtml}`,
    hasDayPanel: false,
    shareCaption: {
      caption: `${patTitle} (${m.visits.length} exam${m.visits.length === 1 ? "" : "s"})`,
      filename: "eye-exam-qr.png",
    },
    downloadName: "eye-exam.fhir.json",
  };
};

export const eyeExamPlugin: ViewerPlugin = {
  id: "eye-exam",
  label: "Ophthalmology & Glaucoma",
  canRender: scoreEyeExam,
  render: renderEyeExam,
};
