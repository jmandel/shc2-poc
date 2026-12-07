/**
 * ips-summary.ts — Clinical visualization plugin for the `ips-summary` SHA-256 extension codec.
 *
 * Pure FHIR R4 IPS Document Bundle consumer: parses Composition (LOINC 60591-5), Patient,
 * Organization, AllergyIntolerance, Condition, MedicationStatement (+ contained Medication),
 * Observation (labs, vitals, blood group), Immunization, Procedure, and Device / DeviceUseStatement
 * into an emergency-ready Patient Banner + Safety Strip, KPI Strip, section jump bar, and
 * structured HL7 IPS clinical tables.
 */
import { bundleResources, codingsOf, esc, pluginCssFor, profilesOf } from "./shared.ts";
import type { CodecRenderer, RenderContext, RenderedView, ViewerPlugin } from "../renderers.ts";

export function scoreIps(bundle: any): number {
  if (
    profilesOf(bundle).some(
      (p) => p.includes("hl7.org/fhir/uv/ips") || p.includes("shc2-ips-bundle"),
    )
  ) {
    return 100;
  }
  const resources = bundleResources(bundle);
  let hasIpsComposition = false;
  for (const r of resources) {
    if (r.resourceType === "Composition") {
      if (
        profilesOf(r).some(
          (p) => p.includes("hl7.org/fhir/uv/ips") || p.includes("shc2-ips-composition"),
        )
      ) {
        return 100;
      }
      if (codingsOf(r.type).some((c) => c.code === "60591-5")) hasIpsComposition = true;
    }
  }
  if (bundle?.type === "document" && hasIpsComposition) return 85;
  return 0;
}

interface CodedLabel {
  display: string;
  code: string;
  systemShort: string;
}

interface AllergyRec {
  substance: CodedLabel;
  type: string;
  category: string;
  criticality: string;
  clinicalStatus: string;
  verificationStatus: string;
  reactions: { text: string; severity: string }[];
  onset: string;
  note: string;
}

interface ProblemRec {
  condition: CodedLabel;
  clinicalStatus: string;
  verificationStatus: string;
  severity: string;
  onset: string;
  abatement: string;
  recordedDate: string;
  note: string;
}

interface MedRec {
  resourceType: "MedicationStatement" | "MedicationRequest";
  medication: CodedLabel;
  doseForm: string;
  status: string;
  intent: string;
  dose: string;
  route: string;
  frequency: string;
  asNeeded: boolean;
  start: string;
  note: string;
}

interface ResultRec {
  test: CodedLabel;
  category: "vital-signs" | "laboratory" | "imaging" | "social-history" | "exam" | "other";
  status: string;
  value: string;
  referenceRange: string;
  interpCode: string;
  interpLabel: string;
  date: string;
  isBloodGroup: boolean;
  note: string;
}

interface ReportRec {
  report: CodedLabel;
  category: string;
  date: string;
  status: string;
  performer: string;
  conclusion: string;
}

interface CarePlanRec {
  title: string;
  status: string;
  description: string;
  start: string;
  author: string;
  activities: { status: string; description: string }[];
}

interface ImmRec {
  vaccine: CodedLabel;
  date: string;
  status: string;
  lotNumber: string;
  note: string;
}

interface ProcRec {
  procedure: CodedLabel;
  date: string;
  status: string;
  note: string;
}

interface DeviceRec {
  device: CodedLabel;
  status: string;
  start: string;
  note: string;
}

interface ConsentRec {
  category: CodedLabel;
  status: string;
  date: string;
  policyRule: string;
  policyUri: string;
  provisionType: "permit" | "deny" | "";
  purposes: string[];
  actions: string[];
}

interface AlertRec {
  code: CodedLabel;
  status: string;
  period: string;
}

interface EmptySectionReason {
  code: string;
  label: string;
}

interface IpsModel {
  title: string;
  date: string;
  subsetted: boolean;
  patient: {
    name: string;
    birthDate: string;
    gender: string;
    identifier: string;
    photoDataUri: string;
  };
  author: string;
  custodian: string;
  bloodGroup: string;
  allergies: AllergyRec[];
  problems: ProblemRec[];
  medications: MedRec[];
  results: ResultRec[];
  reports: ReportRec[];
  carePlans: CarePlanRec[];
  immunizations: ImmRec[];
  procedures: ProcRec[];
  devices: DeviceRec[];
  consents: ConsentRec[];
  alerts: AlertRec[];
  emptyReasons: Record<string, EmptySectionReason>;
}

const countFmt = new Intl.NumberFormat("en-US");

function fmtBytesShort(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)} MB`;
  if (n >= 10_000) return `${Math.round(n / 1000)} KB`;
  return `${countFmt.format(n)} B`;
}

function shortSystem(system?: string): string {
  if (!system) return "";
  if (system.includes("snomed.info")) return "SNOMED";
  if (system.includes("loinc.org")) return "LOINC";
  if (system.includes("edqm.eu")) return "EDQM";
  if (system.includes("rxnorm")) return "RxNorm";
  if (system.includes("icd-10")) return "ICD-10";
  if (system.includes("whocc.no/atc")) return "ATC";
  if (system.includes("/cvx")) return "CVX";
  if (system.includes("HCPCS") || system.includes("hcpcs")) return "HCPCS";
  if (system.includes("absent-unknown")) return "IPS";
  const tail = system.split("/").pop() ?? "";
  return tail.length > 14 ? tail.slice(0, 14) : tail;
}

function extractCoded(cc: any, fallback = "—"): CodedLabel {
  if (!cc) return { display: fallback, code: "", systemShort: "" };
  if (typeof cc === "string") return { display: cc, code: "", systemShort: "" };
  const c0 = Array.isArray(cc.coding) ? cc.coding[0] : null;
  const display = String(cc.text || c0?.display || c0?.code || fallback);
  const code = c0?.code ? String(c0.code) : "";
  const systemShort = shortSystem(c0?.system);
  return { display, code, systemShort };
}

function formatPersonName(p: any): string {
  const n = Array.isArray(p?.name) ? p.name[0] : null;
  if (!n) return "";
  if (n.text) return String(n.text);
  const prefix = Array.isArray(n.prefix) ? n.prefix.filter(Boolean).join(" ") : "";
  const given = Array.isArray(n.given) ? n.given.filter(Boolean).join(" ") : "";
  const family = n.family ? String(n.family) : "";
  const suffix = Array.isArray(n.suffix) ? n.suffix.filter(Boolean).join(", ") : "";
  const main = [prefix, given, family].filter(Boolean).join(" ");
  return suffix ? `${main}, ${suffix}` : main;
}

function formatUnit(unit: string): string {
  if (!unit) return "";
  return unit
    .replace("mm[Hg]", "mmHg")
    .replace("mL/min/{1.73_m2}", "mL/min/1.73m²")
    .replace(/^ug$/i, "µg")
    .replace(/^ug\//i, "µg/");
}

function formatQuantityValue(q: any): string {
  if (!q || q.value == null) return "";
  const comp = typeof q.comparator === "string" && q.comparator.trim() ? `${q.comparator.trim()} ` : "";
  const unit = formatUnit(String(q.unit ?? q.code ?? ""));
  return `${comp}${q.value}${unit ? ` ${unit}` : ""}`.trim();
}

function formatReferenceRange(raw: any): string {
  const rr = Array.isArray(raw) ? raw[0] : null;
  if (!rr) return "";
  const lowVal = rr.low?.value != null ? String(rr.low.value) : "";
  const highVal = rr.high?.value != null ? String(rr.high.value) : "";
  const lowUnit = formatUnit(String(rr.low?.unit ?? rr.low?.code ?? ""));
  const highUnit = formatUnit(String(rr.high?.unit ?? rr.high?.code ?? ""));
  let bounds = "";
  if (lowVal && highVal) {
    bounds = lowUnit && lowUnit === highUnit
      ? `${lowVal}–${highVal} ${lowUnit}`
      : `${lowVal}${lowUnit ? ` ${lowUnit}` : ""}–${highVal}${highUnit ? ` ${highUnit}` : ""}`;
  } else if (lowVal) {
    bounds = `≥ ${lowVal}${lowUnit ? ` ${lowUnit}` : ""}`;
  } else if (highVal) {
    bounds = `≤ ${highVal}${highUnit ? ` ${highUnit}` : ""}`;
  }
  const text = typeof rr.text === "string" ? rr.text.trim() : "";
  if (text && bounds && !text.includes(bounds)) return `ref ${bounds} (${text})`;
  if (text) return `ref ${text}`;
  if (bounds) return `ref ${bounds}`;
  return "";
}

function formatObsComponents(components: any[]): { value: string; interp?: any } {
  let sys: { val: string; unit: string } | null = null;
  let dia: { val: string; unit: string } | null = null;
  const others: string[] = [];
  let firstInterp: any;

  for (const c of components) {
    if (!c) continue;
    if (!firstInterp && c.interpretation?.[0]?.coding?.[0]) {
      firstInterp = c.interpretation[0].coding[0];
    }
    const codings = Array.isArray(c.code?.coding) ? c.code.coding : [];
    const isSys = codings.some((x: any) => x?.code === "8480-6");
    const isDia = codings.some((x: any) => x?.code === "8462-4");
    if ((isSys || isDia) && c.valueQuantity?.value != null) {
      const comp = typeof c.valueQuantity.comparator === "string" ? c.valueQuantity.comparator.trim() : "";
      const val = `${comp}${c.valueQuantity.value}`;
      const unit = formatUnit(String(c.valueQuantity.unit ?? c.valueQuantity.code ?? ""));
      if (isSys && !sys) {
        sys = { val, unit };
        continue;
      }
      if (isDia && !dia) {
        dia = { val, unit };
        continue;
      }
    }

    const label = extractCoded(c.code, "").display;
    let valStr = "";
    if (c.valueQuantity?.value != null) {
      valStr = formatQuantityValue(c.valueQuantity);
    } else if (c.valueCodeableConcept) {
      valStr = extractCoded(c.valueCodeableConcept, "").display;
    } else if (c.valueString != null) {
      valStr = String(c.valueString);
    }
    if (valStr) others.push(label ? `${label}: ${valStr}` : valStr);
  }

  const parts: string[] = [];
  if (sys && dia) {
    const unit = sys.unit || dia.unit;
    parts.push(unit ? `${sys.val}/${dia.val} ${unit}` : `${sys.val}/${dia.val}`);
  } else {
    if (sys) parts.push(`Systolic: ${sys.val}${sys.unit ? ` ${sys.unit}` : ""}`);
    if (dia) parts.push(`Diastolic: ${dia.val}${dia.unit ? ` ${dia.unit}` : ""}`);
  }
  parts.push(...others);
  return { value: parts.length ? parts.join("; ") : "—", interp: firstInterp };
}

function emptyReasonDisplay(code: string, fallbackDiv: string, itemLabel: string): EmptySectionReason {
  switch (code) {
    case "unavailable":
      return { code, label: fallbackDiv || `Unavailable — no ${itemLabel} information available` };
    case "notasked":
      return { code, label: fallbackDiv || `Not Asked — patient not asked about ${itemLabel}` };
    case "closed":
      return { code, label: fallbackDiv || `Closed — ${itemLabel} list closed` };
    case "nilknown":
      return { code, label: fallbackDiv || `No known ${itemLabel}` };
    default:
      return { code: code || "nilknown", label: fallbackDiv || `No known ${itemLabel}` };
  }
}

function emptyReasonKpiText(reason: EmptySectionReason | undefined, defaultText: string): string {
  if (!reason) return defaultText;
  if (reason.code === "unavailable") return "Unavailable";
  if (reason.code === "notasked") return "Not Asked";
  if (reason.code === "closed") return "Closed";
  return defaultText;
}

function formatOrg(o: any): string {
  if (!o) return "";
  const name = o.name ? String(o.name) : "";
  const country = o.address?.[0]?.country ? String(o.address[0].country) : "";
  return country && name ? `${name} (${country})` : name;
}

function extractNotes(r: any): string {
  return Array.isArray(r?.note) ? r.note.map((n: any) => n?.text).filter(Boolean).join("; ") : "";
}

function formatActor(res: any, fallbackDisplay?: string): string {
  if (res?.resourceType === "Organization") return formatOrg(res);
  if (res?.resourceType === "Practitioner") return formatPersonName(res);
  return fallbackDisplay ? String(fallbackDisplay) : "";
}

function interpDisplay(code: string, fallbackDisplay: string): { code: string; label: string } {
  const c = code.toUpperCase();
  const map: Record<string, string> = {
    HH: "Critical High",
    H: "High",
    LL: "Critical Low",
    L: "Low",
    A: "Abnormal",
    AA: "Critical Abnormal",
    N: "Normal",
  };
  return { code: c, label: map[c] ?? (fallbackDisplay || c) };
}

function capFirst(s: string): string {
  if (!s) return "";
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function parseBundle(bundle: any): IpsModel {
  const entries: any[] = Array.isArray(bundle?.entry) ? bundle.entry : [];
  const resources = entries.map((e) => e?.resource).filter(Boolean);

  const byRef = new Map<string, any>();
  for (const e of entries) {
    const r = e?.resource;
    if (!r) continue;
    if (e.fullUrl) byRef.set(String(e.fullUrl), r);
    if (r.resourceType && r.id) byRef.set(`${r.resourceType}/${r.id}`, r);
  }
  const resolveRef = (ref?: string) => (ref ? byRef.get(ref) : undefined);

  const comp = resources.find((r) => r.resourceType === "Composition");
  const pat = resolveRef(comp?.subject?.reference) ?? resources.find((r) => r.resourceType === "Patient");
  const authorParts: string[] = [];
  if (Array.isArray(comp?.author)) {
    for (const a of comp.author) {
      const resolved = resolveRef(a?.reference);
      const label = formatActor(resolved, a?.display);
      if (label && !authorParts.includes(label)) authorParts.push(label);
    }
  }
  const authorStr = authorParts.length
    ? authorParts.join(" · ")
    : formatOrg(resources.find((r) => r.resourceType === "Organization"));
  const custodianOrg = resolveRef(comp?.custodian?.reference);

  const emptyReasons: Record<string, EmptySectionReason> = {};
  const sectionItemLabels: Record<string, string> = {
    "48765-2": "allergies",
    "10160-0": "medications",
    "11450-4": "problems",
  };
  if (Array.isArray(comp?.section)) {
    for (const sec of comp.section) {
      const secCode = String(sec?.code?.coding?.[0]?.code ?? "");
      if (secCode && sec?.emptyReason) {
        const erCode = String(sec.emptyReason.coding?.[0]?.code ?? "").toLowerCase();
        const divText = typeof sec.text?.div === "string" ? sec.text.div.replace(/<[^>]+>/g, "").trim() : "";
        const itemLabel = sectionItemLabels[secCode] || "items";
        emptyReasons[secCode] = emptyReasonDisplay(erCode, divText, itemLabel);
      }
    }
  }

  // Allergies (separate IPS absent/unknown sentinels from actual recorded allergies)
  const ABSENT_ALLERGY_CODES = new Set([
    "no-allergy-info",
    "no-known-allergies",
    "no-known-medication-allergies",
    "no-known-environmental-allergies",
    "no-known-food-allergies",
    "716186003", // SNOMED: No known allergy
    "1631000175102", // SNOMED: Patient not asked
  ]);
  const isAbsentAllergy = (r: any): boolean => {
    const codings: any[] = Array.isArray(r?.code?.coding) ? r.code.coding : [];
    return codings.some(
      (c) =>
        (typeof c?.system === "string" && c.system.includes("absent-unknown-uv-ips")) ||
        (typeof c?.code === "string" && ABSENT_ALLERGY_CODES.has(c.code)),
    );
  };
  const allergyResources = resources.filter((r) => r.resourceType === "AllergyIntolerance");
  const absentAllergyRes = allergyResources.find(isAbsentAllergy);
  if (absentAllergyRes && !emptyReasons["48765-2"]) {
    const absCode = String(absentAllergyRes.code?.coding?.[0]?.code ?? "");
    const absLabel = extractCoded(absentAllergyRes.code, "No information about allergies").display;
    const inferred =
      absCode === "no-allergy-info" ? "unavailable" : absCode === "1631000175102" ? "notasked" : "nilknown";
    emptyReasons["48765-2"] = { code: inferred, label: absLabel };
  }
  const allergies: AllergyRec[] = allergyResources
    .filter((r) => !isAbsentAllergy(r))
    .map((r) => {
      const reactions = (Array.isArray(r.reaction) ? r.reaction : []).map((rx: any) => {
        const manis = Array.isArray(rx.manifestation) ? rx.manifestation.map((m: any) => extractCoded(m, "").display).filter(Boolean) : [];
        return {
          text: manis.join(", ") || String(rx.description ?? ""),
          severity: String(rx.severity ?? ""),
        };
      }).filter((rx: any) => rx.text || rx.severity);
      return {
        substance: extractCoded(r.code, "Allergen"),
        type: String(r.type ?? ""),
        category: Array.isArray(r.category) ? r.category.join(", ") : "",
        criticality: String(r.criticality ?? ""),
        clinicalStatus: String(r.clinicalStatus?.coding?.[0]?.code ?? r.clinicalStatus?.text ?? ""),
        verificationStatus: String(r.verificationStatus?.coding?.[0]?.code ?? ""),
        reactions,
        onset: String(r.onsetDateTime ?? r.recordedDate ?? ""),
        note: extractNotes(r),
      };
    });

  // Conditions / Problems
  const problems: ProblemRec[] = resources
    .filter((r) => r.resourceType === "Condition")
    .map((r) => ({
      condition: extractCoded(r.code, "Condition"),
      clinicalStatus: String(r.clinicalStatus?.coding?.[0]?.code ?? r.clinicalStatus?.text ?? ""),
      verificationStatus: String(r.verificationStatus?.coding?.[0]?.code ?? ""),
      severity: extractCoded(r.severity, "").display,
      onset: String(r.onsetDateTime ?? r.onsetPeriod?.start ?? ""),
      abatement: String(r.abatementDateTime ?? r.abatementPeriod?.start ?? ""),
      recordedDate: String(r.recordedDate ?? ""),
      note: extractNotes(r),
    }));

  // Medications (MedicationStatement + MedicationRequest, resolving top-level or contained Medication)
  const medications: MedRec[] = resources
    .filter((r) => r.resourceType === "MedicationStatement" || r.resourceType === "MedicationRequest")
    .map((r) => {
      const isRequest = r.resourceType === "MedicationRequest";
      let medConcept = r.medicationCodeableConcept;
      let doseForm = "";
      if (!medConcept && r.medicationReference?.reference) {
        const ref = String(r.medicationReference.reference);
        const resolvedMed = ref.startsWith("#") && Array.isArray(r.contained)
          ? r.contained.find((c: any) => c?.id === ref.slice(1))
          : resolveRef(ref);
        if (resolvedMed) {
          medConcept = resolvedMed.code;
          if (resolvedMed.form) doseForm = extractCoded(resolvedMed.form, "").display;
        }
      }
      const dosageArr = isRequest ? r.dosageInstruction : r.dosage;
      const d0 = Array.isArray(dosageArr) ? dosageArr[0] : null;
      const dq = d0?.doseAndRate?.[0]?.doseQuantity;
      const dose = dq && dq.value != null ? formatQuantityValue(dq) : "";
      const route = d0?.route ? extractCoded(d0.route, "").display : "";
      const frequency = d0?.text ? String(d0.text) : "";
      const asNeeded = d0?.asNeededBoolean === true;
      const start = String(
        isRequest
          ? r.authoredOn ?? ""
          : r.effectivePeriod?.start ?? r.effectiveDateTime ?? "",
      );
      const note = extractNotes(r);
      return {
        resourceType: isRequest ? "MedicationRequest" : "MedicationStatement",
        medication: extractCoded(medConcept, "Medication"),
        doseForm,
        status: String(r.status ?? ""),
        intent: isRequest ? String(r.intent ?? "") : "",
        dose,
        route,
        frequency,
        asNeeded,
        start,
        note,
      };
    });

  // Observations (Results, Vitals, Social History, Pregnancy + Blood Group extraction), sorted newest first
  let bloodGroup = "";
  const results: ResultRec[] = resources
    .filter((r) => r.resourceType === "Observation")
    .map((r) => {
      const test = extractCoded(r.code, "Observation");
      const catCode = String(r.category?.[0]?.coding?.[0]?.code ?? "");
      const category: ResultRec["category"] =
        catCode === "vital-signs"
          ? "vital-signs"
          : catCode === "laboratory"
            ? "laboratory"
            : catCode === "imaging"
              ? "imaging"
              : catCode === "social-history"
                ? "social-history"
                : catCode === "exam"
                  ? "exam"
                  : "other";

      let value = "—";
      let compInterp: any;
      if (r.valueQuantity && r.valueQuantity.value != null) {
        value = formatQuantityValue(r.valueQuantity);
      } else if (r.valueCodeableConcept) {
        value = extractCoded(r.valueCodeableConcept, "—").display;
      } else if (r.valueString != null) {
        value = String(r.valueString);
      } else if (typeof r.valueBoolean === "boolean") {
        value = r.valueBoolean ? "Yes" : "No";
      } else if (r.valueDateTime) {
        value = String(r.valueDateTime);
      } else if (Array.isArray(r.component) && r.component.length > 0) {
        const compRes = formatObsComponents(r.component);
        value = compRes.value;
        compInterp = compRes.interp;
      }

      const rawInterp = r.interpretation?.[0]?.coding?.[0] ?? compInterp;
      const { code: interpCode, label: interpLabel } = rawInterp
        ? interpDisplay(String(rawInterp.code ?? ""), String(rawInterp.display ?? ""))
        : { code: "", label: "" };

      const isBloodGroup = test.code === "882-1" || test.code === "883-9" || test.code === "10331-7" || /abo and rh|blood group/i.test(test.display);
      if (isBloodGroup && value !== "—" && !bloodGroup) {
        bloodGroup = value;
      }

      return {
        test,
        category,
        status: String(r.status ?? ""),
        value,
        referenceRange: formatReferenceRange(r.referenceRange),
        interpCode,
        interpLabel,
        date: String(r.effectiveDateTime ?? r.effectivePeriod?.start ?? ""),
        isBloodGroup,
        note: extractNotes(r),
      };
    })
    .sort((a, b) => b.date.localeCompare(a.date));

  // Diagnostic Reports (Imaging, Cardiology, Pathology)
  const reports: ReportRec[] = resources
    .filter((r) => r.resourceType === "DiagnosticReport")
    .map((r) => {
      const perfParts = (Array.isArray(r.performer) ? r.performer : [])
        .map((p: any) => formatActor(resolveRef(p?.reference), p?.display))
        .filter(Boolean);
      const catLabel = Array.isArray(r.category) && r.category[0] ? extractCoded(r.category[0], "").display : "";
      return {
        report: extractCoded(r.code, "Diagnostic Report"),
        category: catLabel,
        date: String(r.effectiveDateTime ?? r.effectivePeriod?.start ?? r.issued ?? "").slice(0, 10),
        status: String(r.status ?? ""),
        performer: perfParts.join(" · "),
        conclusion: String(r.conclusion ?? ""),
      };
    })
    .sort((a, b) => b.date.localeCompare(a.date));

  // Care Plans
  const carePlans: CarePlanRec[] = resources
    .filter((r) => r.resourceType === "CarePlan")
    .map((r) => {
      const activities = (Array.isArray(r.activity) ? r.activity : [])
        .map((act: any) => ({
          status: String(act?.detail?.status ?? ""),
          description: String(act?.detail?.description ?? extractCoded(act?.detail?.code, "").display ?? ""),
        }))
        .filter((a: any) => a.description);
      const authorLabel = formatActor(resolveRef(r.author?.reference), r.author?.display);
      return {
        title: String(r.title || extractCoded(r.category?.[0], "Care Plan").display || "Care Plan"),
        status: String(r.status ?? ""),
        description: String(r.description ?? ""),
        start: String(r.period?.start ?? r.created ?? "").slice(0, 10),
        author: authorLabel,
        activities,
      };
    });

  // Immunizations
  const immunizations: ImmRec[] = resources
    .filter((r) => r.resourceType === "Immunization")
    .map((r) => ({
      vaccine: extractCoded(r.vaccineCode, "Vaccine"),
      date: String(r.occurrenceDateTime ?? r.occurrenceString ?? ""),
      status: String(r.status ?? ""),
      lotNumber: r.lotNumber ? String(r.lotNumber) : "",
      note: extractNotes(r),
    }));

  // Procedures
  const procedures: ProcRec[] = resources
    .filter((r) => r.resourceType === "Procedure")
    .map((r) => ({
      procedure: extractCoded(r.code, "Procedure"),
      date: String(r.performedDateTime ?? r.performedPeriod?.start ?? ""),
      status: String(r.status ?? ""),
      note: extractNotes(r),
    }));

  // Devices (join DeviceUseStatement -> Device, plus any standalone Devices not referenced)
  const usedDeviceIds = new Set<string>();
  const devices: DeviceRec[] = [];
  for (const r of resources.filter((x) => x.resourceType === "DeviceUseStatement")) {
    const devRef = String(r.device?.reference ?? "");
    const dev = resolveRef(devRef);
    if (dev?.id) usedDeviceIds.add(String(dev.id));
    devices.push({
      device: dev ? extractCoded(dev.type, dev.deviceName?.[0]?.name || "Medical device") : { display: devRef || "Medical device", code: "", systemShort: "" },
      status: String(r.status ?? ""),
      start: String(r.timingPeriod?.start ?? r.timingDateTime ?? ""),
      note: extractNotes(r),
    });
  }
  for (const d of resources.filter((x) => x.resourceType === "Device" && !usedDeviceIds.has(String(x.id ?? "")))) {
    devices.push({
      device: extractCoded(d.type, d.deviceName?.[0]?.name || "Medical device"),
      status: String(d.status ?? "active"),
      start: "",
      note: "",
    });
  }

  // Advance Directives & Privacy Consents
  const consents: ConsentRec[] = resources
    .filter((r) => r.resourceType === "Consent")
    .map((r) => {
      const cat = Array.isArray(r.category) && r.category[0] ? extractCoded(r.category[0], "Consent / Directive") : { display: "Consent / Directive", code: "", systemShort: "" };
      const policyRule = r.policyRule ? extractCoded(r.policyRule, "").display : "";
      const rawUri = Array.isArray(r.policy) && typeof r.policy[0]?.uri === "string" ? r.policy[0].uri.trim() : "";
      const policyUri = /^https?:\/\//i.test(rawUri) ? rawUri : "";
      const rawProvType = String(r.provision?.type ?? "").toLowerCase();
      const provisionType: ConsentRec["provisionType"] = rawProvType === "deny" ? "deny" : rawProvType === "permit" ? "permit" : "";
      const purposes = (Array.isArray(r.provision?.purpose) ? r.provision.purpose : [])
        .map((p: any) => String(p?.display || p?.code || "").trim())
        .filter(Boolean);
      const actions = (Array.isArray(r.provision?.action) ? r.provision.action : [])
        .map((a: any) => extractCoded(a, "").display)
        .filter(Boolean);
      return {
        category: cat,
        status: String(r.status ?? ""),
        date: String(r.dateTime ?? "").slice(0, 10),
        policyRule,
        policyUri,
        provisionType,
        purposes,
        actions,
      };
    });

  // Alerts (Flag)
  const alerts: AlertRec[] = resources
    .filter((r) => r.resourceType === "Flag")
    .map((r) => {
      const start = r.period?.start ? String(r.period.start).slice(0, 10) : "";
      const end = r.period?.end ? String(r.period.end).slice(0, 10) : "";
      const period = start && end ? `${start} – ${end}` : start || end;
      return {
        code: extractCoded(r.code, "Alert"),
        status: String(r.status ?? "active"),
        period,
      };
    });

  // Safe base64 Patient.photo data URI (allowlisted image MIME types only)
  let photoDataUri = "";
  const p0 = Array.isArray(pat?.photo) ? pat.photo[0] : null;
  if (p0 && typeof p0.data === "string" && typeof p0.contentType === "string") {
    const ct = p0.contentType.split(";")[0]!.trim().toLowerCase();
    const b64 = p0.data.replace(/\s+/g, "");
    if ((ct === "image/jpeg" || ct === "image/png" || ct === "image/webp") && b64.length > 0 && b64.length <= 500_000 && /^[A-Za-z0-9+/=]+$/.test(b64)) {
      photoDataUri = `data:${ct};base64,${b64}`;
    }
  }

  const subsetted = (Array.isArray(bundle?.meta?.tag) ? bundle.meta.tag : []).some(
    (t: any) => t?.code === "SUBSETTED" && (!t?.system || t.system === "http://terminology.hl7.org/CodeSystem/v3-ObservationValue"),
  );

  return {
    title: String(comp?.title ?? "International Patient Summary"),
    date: String(comp?.date ?? bundle?.timestamp ?? "").slice(0, 10),
    subsetted,
    patient: {
      name: pat ? formatPersonName(pat) : "",
      birthDate: pat?.birthDate ? String(pat.birthDate) : "",
      gender: pat?.gender ? String(pat.gender) : "",
      identifier: pat?.identifier?.[0]?.value ? String(pat.identifier[0].value) : "",
      photoDataUri,
    },
    author: authorStr,
    custodian: formatOrg(custodianOrg),
    bloodGroup,
    allergies,
    problems,
    medications,
    results,
    reports,
    carePlans,
    immunizations,
    procedures,
    devices,
    consents,
    alerts,
    emptyReasons,
  };
}

function renderCodeChip(cl: CodedLabel): string {
  if (!cl.code) return "";
  const prefix = cl.systemShort ? `${cl.systemShort} ` : "";
  return `<span class="ips-code mono">${esc(prefix + cl.code)}</span>`;
}

function renderSafetyStrip(m: IpsModel): string {
  const idParts: string[] = [];
  if (m.patient.birthDate) idParts.push(`<span><span class="ips-lbl">DOB</span> <strong>${esc(m.patient.birthDate)}</strong></span>`);
  if (m.patient.gender) idParts.push(`<span><span class="ips-lbl">Sex</span> <strong>${esc(capFirst(m.patient.gender))}</strong></span>`);
  if (m.patient.identifier) idParts.push(`<span><span class="ips-lbl">ID</span> <code class="ips-id">${esc(m.patient.identifier)}</code></span>`);
  if (m.date) idParts.push(`<span><span class="ips-lbl">Summary date</span> <strong>${esc(m.date)}</strong></span>`);
  if (m.author) idParts.push(`<span><span class="ips-lbl">Author</span> <strong>${esc(m.author)}</strong></span>`);
  if (m.custodian && m.custodian !== m.author) idParts.push(`<span><span class="ips-lbl">Custodian</span> ${esc(m.custodian)}</span>`);

  const photoHtml = m.patient.photoDataUri
    ? `<img class="ips-photo" src="${esc(m.patient.photoDataUri)}" alt="${esc(m.patient.name ? `Portrait of ${m.patient.name}` : "Patient photo")}" />`
    : "";

  const patientCard = `<div class="ips-banner">
  ${photoHtml}
  <div class="ips-banner-id">
    <div class="ips-id-grid">${idParts.join("")}</div>
  </div>
  ${m.bloodGroup ? `<div class="ips-blood" role="note" aria-label="Blood group">
    <span class="ips-blood-k">BLOOD GROUP</span>
    <strong class="ips-blood-v">${esc(m.bloodGroup)}</strong>
  </div>` : ""}
</div>`;

  const subsettedBanner = m.subsetted
    ? `<div class="ips-subset-note" role="status">
  <span class="ips-subset-pill">SUBSETTED</span>
  <span>Offline summary subset: within-resource detail (such as free-text notes, reference ranges, or secondary coding translations) was trimmed to fit this QR code. Use the linked record below if present for the complete original document.</span>
</div>`
    : "";

  const denyConsents = m.consents.filter((c) => c.provisionType === "deny");
  const denyBanner = denyConsents.length
    ? `<div class="ips-deny-strip" role="note">
  <span class="ips-deny-pill">⊘ RESTRICTIONS / DENY (${denyConsents.length})</span>
  <span>${denyConsents.map((c) => c.purposes.length ? c.purposes.join(", ") : c.category.display).map(esc).join(" · ")} — <a href="#ips-directives">see directives</a></span>
</div>`
    : "";

  // High-visibility Allergies Alert Banner
  let allergyBanner: string;
  const activeBannerAllergies = m.allergies.filter((a) => a.verificationStatus.toLowerCase() !== "refuted");
  if (!activeBannerAllergies.length) {
    const emptyInfo = m.emptyReasons["48765-2"];
    const isUnknownReason =
      emptyInfo && (emptyInfo.code === "unavailable" || emptyInfo.code === "notasked" || emptyInfo.code === "closed");
    const reasonText =
      emptyInfo?.label || (m.allergies.length > 0 ? "Only refuted allergies recorded" : "No known allergies");
    if (isUnknownReason) {
      allergyBanner = `<div class="ips-allergy-unknown" role="status">
  <span class="ips-unknown-pill">? ALLERGIES</span>
  <strong>${esc(reasonText)}</strong>
</div>`;
    } else {
      allergyBanner = `<div class="ips-allergy-clear" role="status">
  <span class="ips-clear-pill">✓ ALLERGIES</span>
  <strong>${esc(reasonText)}</strong>
</div>`;
    }
  } else {
    const sorted = [...activeBannerAllergies].sort(
      (a, b) => (a.criticality === "high" ? 0 : 1) - (b.criticality === "high" ? 0 : 1),
    );
    const hasHigh = sorted.some((a) => a.criticality === "high");
    const items = sorted.map((a) => {
      const rxText = a.reactions.map((rx) => rx.severity ? `${rx.text} (${rx.severity})` : rx.text).filter(Boolean).join(", ");
      const isHigh = a.criticality === "high";
      const unconfTag = a.verificationStatus === "unconfirmed" ? " (unconfirmed)" : "";
      return `<li class="${isHigh ? "ips-al-hi" : "ips-al-lo"}">${isHigh ? `<span class="ips-crit-hi">HIGH</span> ` : ""}<strong>${esc(a.substance.display)}</strong>${unconfTag ? esc(unconfTag) : ""}${rxText ? ` — ${esc(rxText)}` : ""}</li>`;
    }).join("");
    allergyBanner = `<div class="ips-allergy-alert${hasHigh ? " ips-allergy-high" : ""}" role="alert">
  <div class="ips-al-head">
    <span class="ips-al-badge">${hasHigh ? "⚠ HIGH-CRITICALITY ALLERGIES" : "⚠ RECORDED ALLERGIES"} (${activeBannerAllergies.length})</span>
  </div>
  <ul class="ips-al-list">${items}</ul>
</div>`;
  }

  return `${patientCard}${subsettedBanner}${allergyBanner}${denyBanner}`;
}

function renderAllergiesSection(m: IpsModel): string {
  if (!m.allergies.length) {
    const msg = m.emptyReasons["48765-2"]?.label || "No known allergies recorded in this summary.";
    return `<section id="ips-allergies">
<h2>Allergies &amp; Intolerances (0)</h2>
<div class="notice"><p>${esc(msg)}</p></div>
</section>`;
  }

  const rows = m.allergies.map((a) => {
    const critCls = a.criticality === "high" ? "ips-b-high" : a.criticality === "low" ? "ips-b-norm" : "ips-b-muted";
    const critTxt = a.criticality ? a.criticality.toUpperCase() : "—";
    const typeCat = [a.type ? capFirst(a.type) : "", a.category ? capFirst(a.category) : ""].filter(Boolean).join(" · ") || "—";
    const verCls = a.verificationStatus === "refuted" ? "ips-b-muted" : a.verificationStatus === "unconfirmed" ? "ips-b-warn" : "ips-b-norm";
    const statusParts: string[] = [];
    if (a.clinicalStatus) statusParts.push(esc(capFirst(a.clinicalStatus)));
    if (a.verificationStatus) {
      statusParts.push(`<span class="ips-badge ${verCls}">${esc(capFirst(a.verificationStatus))}</span>`);
    }
    const statusHtml = statusParts.length ? statusParts.join(" ") : "—";
    const rxHtml = a.reactions.length
      ? a.reactions.map((rx) => `${esc(rx.text)}${rx.severity ? ` <span class="ips-sev-tag ips-sev-${esc(rx.severity)}">${esc(capFirst(rx.severity))}</span>` : ""}`).join("<br>")
      : "—";
    return `<tr>
<th scope="row"><span class="ips-term">${esc(a.substance.display)}</span><br>${renderCodeChip(a.substance)}</th>
<td data-label="Type &amp; category">${esc(typeCat)}</td>
<td data-label="Criticality"><span class="ips-badge ${critCls}">${esc(critTxt)}</span></td>
<td data-label="Status">${statusHtml}</td>
<td data-label="Reaction &amp; severity">${rxHtml}${a.note ? `<div class="ips-med-note">${esc(a.note)}</div>` : ""}</td>
<td data-label="Onset" class="mono">${esc(a.onset || "—")}</td>
</tr>`;
  }).join("\n");

  return `<section id="ips-allergies">
<h2>Allergies &amp; Intolerances (${m.allergies.length})</h2>
<div class="tablewrap stacks"><table>
<thead><tr><th>Substance</th><th>Type &amp; category</th><th>Criticality</th><th>Status</th><th>Reaction &amp; severity</th><th>Onset</th></tr></thead>
<tbody>${rows}</tbody>
</table></div>
</section>`;
}

function renderProblemsSection(m: IpsModel): string {
  if (!m.problems.length) {
    const msg = m.emptyReasons["11450-4"]?.label || "No known active or past problems recorded in this summary.";
    return `<section id="ips-problems">
<h2>Active &amp; Past Problems (0)</h2>
<div class="notice"><p>${esc(msg)}</p></div>
</section>`;
  }

  const rows = m.problems.map((p) => {
    const st = p.clinicalStatus.toLowerCase();
    const stCls = st === "active" ? "ips-b-brand" : st === "resolved" || st === "inactive" ? "ips-b-muted" : "ips-b-warn";
    const verBadge =
      p.verificationStatus && p.verificationStatus !== "confirmed"
        ? ` <span class="ips-badge ips-b-muted">${esc(capFirst(p.verificationStatus))}</span>`
        : "";
    const dateBits: string[] = [];
    if (p.onset) dateBits.push(esc(p.onset));
    if (p.abatement) dateBits.push(`<span class="ips-sub-date">Resolved ${esc(p.abatement)}</span>`);
    if (p.recordedDate) dateBits.push(`<span class="ips-sub-date">Recorded ${esc(p.recordedDate)}</span>`);
    const dateHtml = dateBits.length ? dateBits.join("<br>") : "—";
    return `<tr>
<th scope="row"><span class="ips-term">${esc(p.condition.display)}</span><br>${renderCodeChip(p.condition)}${p.note ? `<div class="ips-med-note">${esc(p.note)}</div>` : ""}</th>
<td data-label="Clinical status"><span class="ips-badge ${stCls}">${esc(p.clinicalStatus ? capFirst(p.clinicalStatus) : "—")}</span>${verBadge}</td>
<td data-label="Severity">${esc(p.severity || "—")}</td>
<td data-label="Dates" class="mono">${dateHtml}</td>
</tr>`;
  }).join("\n");

  return `<section id="ips-problems">
<h2>Active &amp; Past Problems (${m.problems.length})</h2>
<div class="tablewrap stacks"><table>
<thead><tr><th>Problem / diagnosis</th><th>Clinical status</th><th>Severity</th><th>Onset / Dates</th></tr></thead>
<tbody>${rows}</tbody>
</table></div>
</section>`;
}

function renderMedsSection(m: IpsModel): string {
  if (!m.medications.length) {
    const msg = m.emptyReasons["10160-0"]?.label || "No known medications recorded in this summary.";
    return `<section id="ips-meds">
<h2>Medication Summary (0)</h2>
<div class="notice"><p>${esc(msg)}</p></div>
</section>`;
  }

  const rows = m.medications.map((med) => {
    const st = med.status.toLowerCase();
    const stCls = st === "active" ? "ips-b-brand" : "ips-b-muted";
    const intentTag =
      med.resourceType === "MedicationRequest"
        ? ` <span class="ips-cat ips-cat-plan">${esc(med.intent ? capFirst(med.intent) : "Order")}</span>`
        : "";
    const prnTag = med.asNeeded && !/\b(prn|as needed)\b/i.test(med.frequency) ? "PRN" : "";
    const doseFreq = [med.dose, med.frequency, prnTag].filter(Boolean).join(" · ") || "—";
    const routeForm = [med.route, med.doseForm].filter(Boolean).join(" · ") || "—";
    return `<tr>
<th scope="row"><span class="ips-term">${esc(med.medication.display)}</span>${intentTag}<br>${renderCodeChip(med.medication)}</th>
<td data-label="Status"><span class="ips-badge ${stCls}">${esc(med.status ? capFirst(med.status) : "—")}</span></td>
<td data-label="Dose &amp; frequency"><strong>${esc(doseFreq)}</strong>${med.note ? `<div class="ips-med-note">${esc(med.note)}</div>` : ""}</td>
<td data-label="Route &amp; form">${esc(routeForm)}</td>
<td data-label="Start / authored" class="mono">${esc(med.start || "—")}</td>
</tr>`;
  }).join("\n");

  return `<section id="ips-meds">
<h2>Medication Summary (${m.medications.length})</h2>
<div class="tablewrap stacks"><table>
<thead><tr><th>Medication</th><th>Status</th><th>Dose &amp; frequency</th><th>Route &amp; form</th><th>Start / authored</th></tr></thead>
<tbody>${rows}</tbody>
</table></div>
</section>`;
}

function renderResultsSection(m: IpsModel): string {
  if (!m.results.length) return "";

  const rows = m.results.map((r) => {
    const catChip =
      r.category === "vital-signs"
        ? `<span class="ips-cat ips-cat-vital">Vital</span>`
        : r.category === "laboratory"
          ? `<span class="ips-cat ips-cat-lab">Lab</span>`
          : r.category === "imaging"
            ? `<span class="ips-cat ips-cat-rep">Imaging</span>`
            : r.category === "social-history"
              ? `<span class="ips-cat ips-cat-plan">Social</span>`
              : r.category === "exam"
                ? `<span class="ips-cat ips-cat-vital">Obstetric</span>`
                : "";
    const statusChip =
      r.status && r.status !== "final"
        ? ` <span class="ips-badge ips-b-warn">${esc(capFirst(r.status))}</span>`
        : "";

    let interpHtml = "—";
    if (r.interpCode) {
      const c = r.interpCode;
      const isCrit = c === "HH" || c === "LL" || c === "AA";
      const isAbn = c === "H" || c === "L" || c === "A";
      const cls = isCrit ? "ips-b-high" : isAbn ? "ips-b-warn" : "ips-b-norm";
      const arrow = c === "HH" ? "▲▲ " : c === "H" ? "▲ " : c === "LL" ? "▼▼ " : c === "L" ? "▼ " : c === "A" || c === "AA" ? "● " : c === "N" ? "✓ " : "";
      interpHtml = `<span class="ips-badge ${cls}">${arrow}${esc(c)} · ${esc(r.interpLabel)}</span>`;
    }

    return `<tr>
<th scope="row">${catChip} <span class="ips-term">${esc(r.test.display)}</span>${statusChip}<br>${renderCodeChip(r.test)}${r.note ? `<div class="ips-med-note">${esc(r.note)}</div>` : ""}</th>
<td data-label="Result value"><strong class="mono ips-val">${esc(r.value)}</strong>${r.referenceRange ? `<div class="ips-ref-range mono">${esc(r.referenceRange)}</div>` : ""}</td>
<td data-label="Interpretation">${interpHtml}</td>
<td data-label="Date" class="mono ips-nowrap">${esc(r.date || "—")}</td>
</tr>`;
  }).join("\n");

  return `<section id="ips-results">
<h2>Recent Results &amp; Vitals (${m.results.length})</h2>
<div class="tablewrap stacks"><table>
<thead><tr><th>Test / vital sign</th><th>Value</th><th>Interpretation</th><th>Date</th></tr></thead>
<tbody>${rows}</tbody>
</table></div>
</section>`;
}

function renderReportsSection(m: IpsModel): string {
  if (!m.reports.length) return "";

  const cards = m.reports.map((rep) => {
    const st = rep.status.toLowerCase();
    const stCls = st === "final" ? "ips-b-norm" : st === "preliminary" ? "ips-b-warn" : "ips-b-muted";
    return `<article class="ips-report-card">
<div class="ips-report-head">
  <div>
    <h3 class="ips-report-title">${esc(rep.report.display)}</h3>
    <div class="ips-report-meta">
      ${renderCodeChip(rep.report)}
      ${rep.category ? `<span class="ips-cat ips-cat-rep">${esc(rep.category)}</span>` : ""}
      ${rep.performer ? `<span class="ips-report-perf">${esc(rep.performer)}</span>` : ""}
    </div>
  </div>
  <div class="ips-report-right">
    ${rep.date ? `<span class="mono ips-nowrap ips-report-date">${esc(rep.date)}</span>` : ""}
    <span class="ips-badge ${stCls}">${esc(rep.status ? capFirst(rep.status) : "Final")}</span>
  </div>
</div>
${rep.conclusion ? `<p class="ips-report-conclusion">${esc(rep.conclusion)}</p>` : ""}
</article>`;
  }).join("\n");

  return `<section id="ips-reports">
<h2>Imaging &amp; Diagnostic Reports (${m.reports.length})</h2>
<div class="ips-report-list">${cards}</div>
</section>`;
}

function renderCarePlanSection(m: IpsModel): string {
  if (!m.carePlans.length) return "";

  const blocks = m.carePlans.map((cp) => {
    const st = cp.status.toLowerCase();
    const stCls = st === "active" ? "ips-b-brand" : st === "completed" ? "ips-b-norm" : "ips-b-muted";
    const metaBits = [cp.author ? `Author: ${cp.author}` : "", cp.start ? `Active since ${cp.start}` : ""].filter(Boolean);
    const items = cp.activities
      .map((act) => `<li>${act.status ? `<span class="ips-cat ips-cat-plan">${esc(capFirst(act.status))}</span> ` : ""}${esc(act.description)}</li>`)
      .join("\n");
    return `<article class="ips-careplan-card">
<div class="ips-report-head">
  <div>
    <h3 class="ips-report-title">${esc(cp.title)}</h3>
    ${metaBits.length ? `<div class="ips-report-meta"><span class="ips-report-perf">${esc(metaBits.join(" · "))}</span></div>` : ""}
  </div>
  <span class="ips-badge ${stCls}">${esc(cp.status ? capFirst(cp.status) : "Active")}</span>
</div>
${cp.description ? `<p class="ips-careplan-desc">${esc(cp.description)}</p>` : ""}
${items ? `<ul class="ips-careplan-list">${items}</ul>` : ""}
</article>`;
  }).join("\n");

  return `<section id="ips-careplan">
<h2>Active Care Plan (${m.carePlans.length})</h2>
<div class="ips-report-list">${blocks}</div>
</section>`;
}

function renderImmunizationsSection(m: IpsModel): string {
  if (!m.immunizations.length) return "";

  const rows = m.immunizations.map((im) => `<tr>
<th scope="row"><span class="ips-term">${esc(im.vaccine.display)}</span><br>${renderCodeChip(im.vaccine)}${im.note ? `<div class="ips-med-note">${esc(im.note)}</div>` : ""}</th>
<td data-label="Date" class="mono ips-nowrap">${esc(im.date || "—")}</td>
<td data-label="Status"><span class="ips-badge ${im.status === "completed" ? "ips-b-norm" : "ips-b-muted"}">${esc(im.status ? capFirst(im.status) : "—")}</span></td>
<td data-label="Lot number" class="mono ips-nowrap">${esc(im.lotNumber || "—")}</td>
</tr>`).join("\n");

  return `<section id="ips-imms">
<h2>Immunizations (${m.immunizations.length})</h2>
<div class="tablewrap stacks"><table>
<thead><tr><th>Vaccine</th><th>Date</th><th>Status</th><th class="ips-nowrap">Lot #</th></tr></thead>
<tbody>${rows}</tbody>
</table></div>
</section>`;
}

function renderProceduresSection(m: IpsModel): string {
  if (!m.procedures.length) return "";

  const rows = m.procedures.map((pr) => `<tr>
<th scope="row"><span class="ips-term">${esc(pr.procedure.display)}</span><br>${renderCodeChip(pr.procedure)}${pr.note ? `<div class="ips-med-note">${esc(pr.note)}</div>` : ""}</th>
<td data-label="Date" class="mono">${esc(pr.date || "—")}</td>
<td data-label="Status"><span class="ips-badge ${pr.status === "completed" ? "ips-b-norm" : "ips-b-brand"}">${esc(pr.status ? capFirst(pr.status) : "—")}</span></td>
</tr>`).join("\n");

  return `<section id="ips-procs">
<h2>History of Procedures (${m.procedures.length})</h2>
<div class="tablewrap stacks"><table>
<thead><tr><th>Procedure</th><th>Date</th><th>Status</th></tr></thead>
<tbody>${rows}</tbody>
</table></div>
</section>`;
}

function renderDevicesSection(m: IpsModel): string {
  if (!m.devices.length) return "";

  const rows = m.devices.map((dv) => `<tr>
<th scope="row"><span class="ips-term">${esc(dv.device.display)}</span><br>${renderCodeChip(dv.device)}${dv.note ? `<div class="ips-med-note">${esc(dv.note)}</div>` : ""}</th>
<td data-label="Status"><span class="ips-badge ${dv.status === "active" ? "ips-b-brand" : "ips-b-muted"}">${esc(dv.status ? capFirst(dv.status) : "—")}</span></td>
<td data-label="Start / implanted" class="mono">${esc(dv.start || "—")}</td>
</tr>`).join("\n");

  return `<section id="ips-devices">
<h2>Medical Devices (${m.devices.length})</h2>
<div class="tablewrap stacks"><table>
<thead><tr><th>Device</th><th>Status</th><th>Start date</th></tr></thead>
<tbody>${rows}</tbody>
</table></div>
</section>`;
}

function renderConsentsSection(m: IpsModel): string {
  if (!m.consents.length) return "";

  const rows = m.consents.map((c) => {
    const provBadge =
      c.provisionType === "deny"
        ? `<span class="ips-badge ips-b-high">⊘ DENY</span>`
        : c.provisionType === "permit"
          ? `<span class="ips-badge ips-b-norm">✓ PERMIT</span>`
          : `<span class="ips-badge ips-b-muted">—</span>`;
    const detailBits: string[] = [];
    if (c.purposes.length) {
      detailBits.push(`<div class="ips-chip-row"><span class="ips-lbl">Purpose</span> ${c.purposes.map((p) => `<span class="ips-mini-chip">${esc(p)}</span>`).join(" ")}</div>`);
    }
    if (c.actions.length) {
      detailBits.push(`<div class="ips-chip-row"><span class="ips-lbl">Actions</span> ${c.actions.map((a) => `<span class="ips-mini-chip">${esc(a)}</span>`).join(" ")}</div>`);
    }
    if (c.policyRule) {
      detailBits.push(`<div class="ips-sub-date">Policy rule: ${esc(c.policyRule)}</div>`);
    }
    if (c.policyUri) {
      detailBits.push(`<div class="ips-sub-date">Policy: <a href="${esc(c.policyUri)}" target="_blank" rel="noopener noreferrer">${esc(c.policyUri)}</a></div>`);
    }
    const stCls = c.status.toLowerCase() === "active" ? "ips-b-brand" : "ips-b-muted";
    return `<tr>
<th scope="row"><span class="ips-term">${esc(c.category.display)}</span><br>${renderCodeChip(c.category)}</th>
<td data-label="Provision">${provBadge}</td>
<td data-label="Scope &amp; policy">${detailBits.length ? detailBits.join("") : "—"}</td>
<td data-label="Status"><span class="ips-badge ${stCls}">${esc(c.status ? capFirst(c.status) : "—")}</span></td>
<td data-label="Date" class="mono ips-nowrap">${esc(c.date || "—")}</td>
</tr>`;
  }).join("\n");

  return `<section id="ips-directives">
<h2>Advance Directives &amp; Consents (${m.consents.length})</h2>
<div class="tablewrap stacks"><table>
<thead><tr><th>Directive / category</th><th>Provision</th><th>Purposes, actions &amp; policy</th><th>Status</th><th>Date</th></tr></thead>
<tbody>${rows}</tbody>
</table></div>
</section>`;
}

function renderAlertsSection(m: IpsModel): string {
  if (!m.alerts.length) return "";
  const rows = m.alerts.map((a) => `<tr>
<th scope="row"><span class="ips-term">${esc(a.code.display)}</span><br>${renderCodeChip(a.code)}</th>
<td data-label="Status"><span class="ips-badge ips-b-warn">${esc(capFirst(a.status))}</span></td>
<td data-label="Period" class="mono ips-nowrap">${esc(a.period || "—")}</td>
</tr>`).join("\n");

  return `<section id="ips-alerts">
<h2>Clinical Alerts (${m.alerts.length})</h2>
<div class="tablewrap stacks"><table>
<thead><tr><th>Alert</th><th>Status</th><th>Period</th></tr></thead>
<tbody>${rows}</tbody>
</table></div>
</section>`;
}

const CSS = `
.ips-banner { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--space-3); padding: var(--space-3) var(--space-4); border: 1px solid var(--border-strong); border-radius: var(--radius-md); background: var(--bg-alt); margin: var(--space-3) 0; }
.ips-photo { width: 56px; height: 56px; border-radius: 50%; object-fit: cover; border: 2px solid var(--border-strong); flex: 0 0 auto; }
.ips-subset-note { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2); padding: var(--space-2) var(--space-4); border: 1px solid #d97706; border-left: 5px solid #d97706; border-radius: var(--radius-md); background: #fffbeb; color: #78350f; font-size: var(--fs-sm); margin: var(--space-2) 0; }
.ips-subset-pill { display: inline-block; padding: 1px 8px; border-radius: var(--radius-pill); background: #b45309; color: #fff; font-size: var(--fs-xs); font-weight: 800; letter-spacing: 0.04em; }
.ips-deny-strip { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2); padding: var(--space-2) var(--space-4); border: 1px solid #dc2626; border-left: 5px solid #991b1b; border-radius: var(--radius-md); background: #fef2f2; color: #7f1d1d; font-size: var(--fs-sm); margin: var(--space-2) 0; }
.ips-deny-pill { display: inline-block; padding: 1px 8px; border-radius: var(--radius-pill); background: #991b1b; color: #fff; font-size: var(--fs-xs); font-weight: 800; }
.ips-chip-row { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; margin-bottom: 4px; }
.ips-mini-chip { display: inline-block; padding: 1px 6px; border-radius: 4px; background: var(--bg-alt); border: 1px solid var(--border-strong); font-size: 0.72rem; color: var(--fg-1); }
.ips-banner-id { flex: 1 1 20rem; min-width: 0; }
.ips-id-grid { display: flex; flex-wrap: wrap; gap: var(--space-2) var(--space-4); font-size: var(--fs-sm); color: var(--fg-2); align-items: baseline; }
.ips-id-grid strong { color: var(--fg-1); }
.ips-lbl { font-size: var(--fs-xs); font-weight: 650; text-transform: uppercase; letter-spacing: 0.04em; color: var(--fg-3); margin-right: 4px; }
.ips-id { font-size: var(--fs-xs); font-weight: 700; color: var(--fg-1); }
.ips-blood { display: flex; flex-direction: column; justify-content: center; padding: var(--space-2) var(--space-3); border: 2px solid #991b1b; border-radius: var(--radius-md); background: #fef2f2; min-width: 11rem; }
.ips-blood-k { font-size: 0.68rem; font-weight: 800; letter-spacing: 0.06em; color: #991b1b; }
.ips-blood-v { font-size: var(--fs-sm); font-weight: 700; color: #7f1d1d; margin-top: 2px; }
.ips-allergy-alert { border: 1.5px solid #d97706; border-left: 5px solid #d97706; border-radius: var(--radius-md); background: #fffbeb; padding: var(--space-3) var(--space-4); margin: var(--space-3) 0; }
.ips-allergy-high { border-color: #dc2626; border-left: 6px double #b91c1c; background: #fef2f2; }
.ips-al-head { margin-bottom: var(--space-2); }
.ips-al-badge { display: inline-block; padding: 2px 10px; border-radius: var(--radius-sm); font-size: var(--fs-xs); font-weight: 800; letter-spacing: 0.04em; background: #b45309; color: #ffffff; }
.ips-allergy-high .ips-al-badge { background: #991b1b; }
.ips-al-list { list-style: none; padding: 0; margin: 0; display: flex; flex-wrap: wrap; gap: var(--space-2) var(--space-4); font-size: var(--fs-sm); color: var(--fg-1); }
.ips-al-list li { margin: 0; }
.ips-crit-hi { display: inline-block; padding: 0 6px; border-radius: 3px; background: #991b1b; color: #fff; font-size: 0.68rem; font-weight: 800; vertical-align: middle; }
.ips-allergy-clear { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2); padding: var(--space-2) var(--space-4); border: 1.5px solid #0f766e; border-left: 5px solid #0f766e; border-radius: var(--radius-md); background: #f0fdfa; color: #115e59; font-size: var(--fs-sm); margin: var(--space-3) 0; }
.ips-clear-pill { display: inline-block; padding: 1px 8px; border-radius: var(--radius-pill); background: #115e59; color: #fff; font-size: var(--fs-xs); font-weight: 700; }
.ips-allergy-unknown { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2); padding: var(--space-2) var(--space-4); border: 1.5px solid #b45309; border-left: 5px solid #b45309; border-radius: var(--radius-md); background: #fffbeb; color: #78350f; font-size: var(--fs-sm); margin: var(--space-3) 0; }
.ips-unknown-pill { display: inline-block; padding: 1px 8px; border-radius: var(--radius-pill); background: #b45309; color: #fff; font-size: var(--fs-xs); font-weight: 700; }
.ips-ref-range { font-size: 0.72rem; color: var(--fg-3); margin-top: 2px; }
.ips-sub-date { font-size: 0.72rem; color: var(--fg-2); }
.ips-kpi-high { border-color: #dc2626; background: #fef2f2; }
.ips-kpi-high .v { color: #991b1b; }
.ips-kpi-accent { border-color: var(--brand); background: var(--info-wash); }
.ips-kpi-accent .v { color: var(--brand-ink); }
.ips-jump { margin: var(--space-3) 0 var(--space-2); }
.ips-jump ul { list-style: none; padding: 0; margin: 0; display: flex; flex-wrap: wrap; gap: var(--space-2); }
.ips-jump li { margin: 0; }
.ips-jump a { display: inline-flex; align-items: center; gap: 6px; padding: 5px 11px; border: 1px solid var(--border-strong); border-radius: var(--radius-pill); background: var(--surface); color: var(--fg-1); font-size: var(--fs-xs); font-weight: 600; text-decoration: none; }
.ips-jump a:hover { border-color: var(--brand); color: var(--brand-ink); background: var(--brand-wash); }
.ips-jump-n { display: inline-block; padding: 0 6px; border-radius: var(--radius-pill); background: var(--bg-alt); color: var(--fg-2); font-family: var(--font-mono); font-size: 0.72rem; }
.ips-term { font-weight: 650; color: var(--fg-1); }
.ips-code { display: inline-block; font-size: 0.72rem; color: var(--fg-3); margin-top: 2px; }
.ips-badge { display: inline-block; padding: 2px 8px; border-radius: 12px; font-size: var(--fs-xs); font-weight: 700; line-height: 1.35; white-space: normal; overflow-wrap: anywhere; max-width: 100%; }
.ips-b-high { background: #fef2f2; color: #991b1b; border: 1.5px solid #dc2626; }
.ips-b-warn { background: #fffbeb; color: #92400e; border: 1px solid #d97706; }
.ips-b-norm { background: #f0fdfa; color: #115e59; border: 1px solid #0f766e; }
.ips-b-brand { background: var(--info-wash); color: var(--brand-ink); border: 1px solid var(--brand); }
.ips-b-muted { background: var(--bg-alt); color: var(--fg-2); border: 1px solid var(--border-strong); }
.ips-sev-tag { display: inline-block; padding: 0 6px; border-radius: 3px; font-size: 0.72rem; font-weight: 700; margin-left: 4px; }
.ips-sev-severe { background: #991b1b; color: #fff; }
.ips-sev-moderate { background: #fef3c7; color: #78350f; border: 1px solid #d97706; }
.ips-sev-mild { background: var(--bg-alt); color: var(--fg-2); border: 1px solid var(--border-strong); }
.ips-med-note { margin-top: 4px; font-size: var(--fs-xs); color: var(--fg-2); padding-left: 8px; border-left: 2px solid var(--brand); }
.ips-cat { display: inline-block; padding: 0 6px; border-radius: 3px; font-size: 0.68rem; font-weight: 700; text-transform: uppercase; letter-spacing: 0.04em; margin-right: 4px; vertical-align: middle; }
.ips-cat-vital { background: #ede9fe; color: #5b21b6; border: 1px solid #c4b5fd; }
.ips-cat-lab { background: #e0f2fe; color: #075985; border: 1px solid #bae6fd; }
.ips-cat-rep { background: #ecfeff; color: #155e75; border: 1px solid #a5f3fc; margin-left: 6px; }
.ips-cat-plan { background: #eff6ff; color: #1d4ed8; border: 1px solid #bfdbfe; }
.ips-report-list { display: flex; flex-direction: column; gap: var(--space-3); }
.ips-report-card, .ips-careplan-card { border: 1px solid var(--border-strong); border-left: 4px solid var(--brand); border-radius: var(--radius-md); background: var(--surface); padding: var(--space-3) var(--space-4); }
.ips-careplan-card { border-left-color: #0f766e; background: var(--bg-alt); }
.ips-report-head { display: flex; flex-wrap: wrap; align-items: flex-start; justify-content: space-between; gap: var(--space-2) var(--space-4); margin-bottom: var(--space-2); }
.ips-report-title { margin: 0; font-size: var(--fs-md); font-weight: 700; color: var(--fg-1); }
.ips-report-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin-top: 2px; }
.ips-report-perf { font-size: var(--fs-xs); color: var(--fg-2); }
.ips-report-right { display: flex; align-items: center; gap: var(--space-2); }
.ips-report-date { font-size: var(--fs-xs); color: var(--fg-2); font-weight: 600; }
.ips-report-conclusion { margin: var(--space-2) 0 0; font-size: var(--fs-sm); line-height: 1.5; color: var(--fg-1); }
.ips-careplan-desc { margin: var(--space-1) 0 var(--space-2); font-size: var(--fs-sm); color: var(--fg-2); }
.ips-careplan-list { margin: 0; padding-left: 1.2rem; display: flex; flex-direction: column; gap: 6px; font-size: var(--fs-sm); color: var(--fg-1); }
.ips-careplan-list li { line-height: 1.45; }
.ips-val { color: var(--fg-1); font-size: var(--fs-sm); }
.ips-nowrap { white-space: nowrap; }
#ips-allergies table, #ips-problems table, #ips-meds table, #ips-results table, #ips-imms table, #ips-procs table, #ips-devices table, #ips-directives table, #ips-alerts table { width: 100%; }
#ips-allergies td.mono, #ips-problems td.mono, #ips-meds td.mono, #ips-procs td.mono, #ips-devices td.mono, #ips-directives td.mono, #ips-alerts td.mono { white-space: nowrap; }
`;

export const renderIpsSummary: CodecRenderer = (ctx: RenderContext): RenderedView => {
  const m = parseBundle(ctx.bundle);

  const heading = m.patient.name ? `${m.patient.name} — ${m.title}` : m.title;
  const badge = `<p class="codec-head-tags">${ctx.codecName ? `<span class="tag">Codec · ${esc(ctx.codecName)}</span>` : ""}<span class="tag">HL7 FHIR R4 IPS</span></p>`;

  const highAllergies = m.allergies.filter((a) => a.criticality === "high").length;
  const activeProblems = m.problems.filter((p) => p.clinicalStatus.toLowerCase() === "active").length;
  const activeMeds = m.medications.filter((med) => med.status.toLowerCase() === "active").length;
  const abnormalResults = m.results.filter((r) => ["H", "HH", "L", "LL", "A", "AA"].includes(r.interpCode)).length;
  const ratio = ctx.cardBytes && ctx.cardBytes > 0 ? Math.max(1, Math.round(ctx.bundleBytes / ctx.cardBytes)) : null;

  const historyTotal =
    m.results.length + m.reports.length + m.immunizations.length + m.procedures.length + m.devices.length + m.carePlans.length + m.consents.length + m.alerts.length;
  const historyParts = [
    `${m.results.length} results${abnormalResults ? ` (${abnormalResults} abn)` : ""}`,
    ...(m.reports.length ? [`${m.reports.length} reports`] : []),
    `${m.immunizations.length} imm`,
    `${m.procedures.length} proc`,
    `${m.devices.length} dev`,
    ...(m.consents.length ? [`${m.consents.length} dir`] : []),
    ...(m.alerts.length ? [`${m.alerts.length} alerts`] : []),
    ...(m.carePlans.length ? [`${m.carePlans.length} care plan`] : []),
  ];
  const termpackNote =
    ctx.codecName === "ips-full"
      ? "732,411 terms (10 terminologies)"
      : ctx.codecName === "ips-summary"
        ? "8,207 SNOMED/LOINC/EDQM terms"
        : `${fmtBytesShort(ctx.bundleBytes)} FHIR JSON`;

  const kpis = `<div class="kpi-strip" id="summary">
<div class="kpi-tile">
  <span class="k">Problems</span>
  <span class="v">${countFmt.format(m.problems.length)}</span>
  <span class="d">${m.problems.length ? `${activeProblems} active` : esc(emptyReasonKpiText(m.emptyReasons["11450-4"], "No known problems"))}</span>
</div>
<div class="kpi-tile${highAllergies > 0 ? " ips-kpi-high" : ""}">
  <span class="k">Allergies</span>
  <span class="v">${countFmt.format(m.allergies.length)}</span>
  <span class="d">${highAllergies > 0 ? `${highAllergies} high criticality` : m.allergies.length ? "Recorded sensitivities" : esc(emptyReasonKpiText(m.emptyReasons["48765-2"], "No known allergies"))}</span>
</div>
<div class="kpi-tile">
  <span class="k">Medications</span>
  <span class="v">${countFmt.format(m.medications.length)}</span>
  <span class="d">${m.medications.length ? `${activeMeds} active` : esc(emptyReasonKpiText(m.emptyReasons["10160-0"], "No known medications"))}</span>
</div>
<div class="kpi-tile">
  <span class="k">Clinical history</span>
  <span class="v">${countFmt.format(historyTotal)}</span>
  <span class="d">${historyParts.join(" · ")}</span>
</div>
${ctx.cardBytes != null ? `<div class="kpi-tile ips-kpi-accent">
  <span class="k">QR card size</span>
  <span class="v">${countFmt.format(ctx.cardBytes)} B</span>
  <span class="d">${ctx.qrVersion ? `Version ${ctx.qrVersion}-L · ` : ""}${ratio ? `${countFmt.format(ratio)}× smaller · ` : ""}${esc(termpackNote)}</span>
</div>` : ""}
</div>`;

  // Section jump links for every rendered section
  const jumpItems: [string, string, number][] = [
    ["ips-allergies", "Allergies", m.allergies.length],
    ["ips-problems", "Problems", m.problems.length],
    ["ips-meds", "Medications", m.medications.length],
  ];
  if (m.reports.length) jumpItems.push(["ips-reports", "Diagnostic Reports", m.reports.length]);
  if (m.results.length) jumpItems.push(["ips-results", "Results & Vitals", m.results.length]);
  if (m.immunizations.length) jumpItems.push(["ips-imms", "Immunizations", m.immunizations.length]);
  if (m.procedures.length) jumpItems.push(["ips-procs", "Procedures", m.procedures.length]);
  if (m.carePlans.length) jumpItems.push(["ips-careplan", "Care Plan", m.carePlans.length]);
  if (m.devices.length) jumpItems.push(["ips-devices", "Devices", m.devices.length]);
  if (m.consents.length) jumpItems.push(["ips-directives", "Directives", m.consents.length]);
  if (m.alerts.length) jumpItems.push(["ips-alerts", "Alerts", m.alerts.length]);

  const jumpNav = `<nav class="ips-jump" aria-label="IPS clinical sections"><ul>${jumpItems
    .map(([id, label, n]) => `<li><a href="#${id}">${esc(label)} <span class="ips-jump-n">${n}</span></a></li>`)
    .join("")}</ul></nav>`;

  const html = `<header class="top">
${badge}
<h1 tabindex="-1">${esc(heading)}</h1>
<p class="meta">${esc(ctx.label)}</p>
</header>
${pluginCssFor({ id: "ips-summary", css: CSS })}
${renderSafetyStrip(m)}
${kpis}
${jumpNav}
${renderAlertsSection(m)}
${renderAllergiesSection(m)}
${renderProblemsSection(m)}
${renderMedsSection(m)}
${renderReportsSection(m)}
${renderResultsSection(m)}
${renderImmunizationsSection(m)}
${renderProceduresSection(m)}
${renderCarePlanSection(m)}
${renderDevicesSection(m)}
${renderConsentsSection(m)}`;

  const slug = m.patient.name ? m.patient.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") : "patient";
  return {
    html,
    hasDayPanel: false,
    shareCaption: {
      caption: `International Patient Summary${m.date ? ` (${m.date})` : ""}`,
      filename: `ips-summary-${slug || "patient"}-qr.png`,
    },
    downloadName: `ips-summary-${slug || "patient"}.fhir.json`,
  };
};

export const ipsSummaryPlugin: ViewerPlugin = {
  id: "ips-summary",
  label: "Patient Summary (IPS)",
  canRender: scoreIps,
  render: renderIpsSummary,
  css: CSS,
};
