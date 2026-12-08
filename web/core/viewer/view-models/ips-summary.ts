/**
 * web/core/viewer/view-models/ips-summary.ts — Pure TypeScript ViewModel & FHIR scorer
 * for HL7 FHIR R4 International Patient Summary (IPS) Bundles.
 *
 * ZERO React, ZERO DOM, ZERO HTML strings, ZERO Node APIs.
 */
import {
  bundleResources,
  codingsOf,
  extractPatientPhotoDataUri,
  formatPersonName,
  hasCode,
  indexBundle,
  joinNotes,
  profilesOf,
  resolveRef,
  safeHttpUrl,
  slugifyId,
} from "../fhir-helpers.ts";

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

export interface CodedLabel {
  display: string;
  code: string;
  systemShort: string;
}

export interface AllergyRec {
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

export interface ProblemRec {
  condition: CodedLabel;
  clinicalStatus: string;
  verificationStatus: string;
  severity: string;
  onset: string;
  abatement: string;
  recordedDate: string;
  note: string;
}

export interface MedRec {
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

export interface ResultRec {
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

export interface ReportRec {
  report: CodedLabel;
  category: string;
  date: string;
  status: string;
  performer: string;
  conclusion: string;
}

export interface CarePlanRec {
  title: string;
  status: string;
  description: string;
  start: string;
  author: string;
  activities: { status: string; description: string }[];
}

export interface ImmRec {
  vaccine: CodedLabel;
  date: string;
  status: string;
  lotNumber: string;
  note: string;
}

export interface ProcRec {
  procedure: CodedLabel;
  date: string;
  status: string;
  note: string;
}

export interface DeviceRec {
  device: CodedLabel;
  status: string;
  start: string;
  note: string;
}

export interface ConsentRec {
  category: CodedLabel;
  status: string;
  date: string;
  policyRule: string;
  policyUri: string;
  provisionType: "permit" | "deny" | "";
  purposes: string[];
  actions: string[];
}

export interface AlertRec {
  code: CodedLabel;
  status: string;
  period: string;
}

export interface EmptySectionReason {
  code: string;
  label: string;
}

export interface IpsJumpItem {
  id: string;
  label: string;
  count: number;
}

export interface IpsSummaryViewModel {
  title: string;
  heading: string;
  slug: string;
  date: string;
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
  denyConsents: ConsentRec[];
  activeBannerAllergies: AllergyRec[];
  hasHighCriticalityAllergy: boolean;
  allergyBannerMode: "alert" | "unknown" | "clear";
  allergyBannerReasonText: string;
  kpis: {
    highAllergies: number;
    activeProblems: number;
    activeMeds: number;
    abnormalResults: number;
    historyTotal: number;
    historySummary: string;
    problemsDetail: string;
    allergiesDetail: string;
    medicationsDetail: string;
  };
  jumpItems: IpsJumpItem[];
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
  const comp =
    typeof q.comparator === "string" && q.comparator.trim() ? `${q.comparator.trim()} ` : "";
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
    bounds =
      lowUnit && lowUnit === highUnit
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
    const isSys = hasCode(c.code, "8480-6");
    const isDia = hasCode(c.code, "8462-4");
    if ((isSys || isDia) && c.valueQuantity?.value != null) {
      const comp =
        typeof c.valueQuantity.comparator === "string" ? c.valueQuantity.comparator.trim() : "";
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

function emptyReasonDisplay(
  code: string,
  fallbackDiv: string,
  itemLabel: string,
): EmptySectionReason {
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

const ABSENT_ALLERGY_CODES = new Set([
  "no-allergy-info",
  "no-known-allergies",
  "no-known-medication-allergies",
  "no-known-environmental-allergies",
  "no-known-food-allergies",
  "716186003", // SNOMED: No known allergy
  "1631000175102", // SNOMED: Patient not asked
]);

export function extractIpsSummaryViewModel(bundle: any): IpsSummaryViewModel {
  const resources = bundleResources(bundle);
  const idx = indexBundle(bundle);
  const refOf = (ref?: string | { reference?: string }, container?: any) =>
    resolveRef(idx, ref, container);

  const comp = resources.find((r) => r.resourceType === "Composition");
  const pat = refOf(comp?.subject) ?? resources.find((r) => r.resourceType === "Patient");
  const authorParts: string[] = [];
  if (Array.isArray(comp?.author)) {
    for (const a of comp.author) {
      const resolved = refOf(a);
      const label = formatActor(resolved, a?.display);
      if (label && !authorParts.includes(label)) authorParts.push(label);
    }
  }
  const authorStr = authorParts.length
    ? authorParts.join(" · ")
    : formatOrg(resources.find((r) => r.resourceType === "Organization"));
  const custodianOrg = refOf(comp?.custodian);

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
        const divText =
          typeof sec.text?.div === "string"
            ? sec.text.div.replace(/<[^>]+>/g, "").trim()
            : "";
        const itemLabel = sectionItemLabels[secCode] || "items";
        emptyReasons[secCode] = emptyReasonDisplay(erCode, divText, itemLabel);
      }
    }
  }

  // Allergies (separate IPS absent/unknown sentinels from actual recorded allergies)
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
      absCode === "no-allergy-info"
        ? "unavailable"
        : absCode === "1631000175102"
          ? "notasked"
          : "nilknown";
    emptyReasons["48765-2"] = { code: inferred, label: absLabel };
  }
  const allergies: AllergyRec[] = allergyResources
    .filter((r) => !isAbsentAllergy(r))
    .map((r) => {
      const reactions = (Array.isArray(r.reaction) ? r.reaction : [])
        .map((rx: any) => {
          const manis = Array.isArray(rx.manifestation)
            ? rx.manifestation
                .map((m: any) => extractCoded(m, "").display)
                .filter(Boolean)
            : [];
          return {
            text: manis.join(", ") || String(rx.description ?? ""),
            severity: String(rx.severity ?? ""),
          };
        })
        .filter((rx: any) => rx.text || rx.severity);
      return {
        substance: extractCoded(r.code, "Allergen"),
        type: String(r.type ?? ""),
        category: Array.isArray(r.category) ? r.category.join(", ") : "",
        criticality: String(r.criticality ?? ""),
        clinicalStatus: String(
          r.clinicalStatus?.coding?.[0]?.code ?? r.clinicalStatus?.text ?? "",
        ),
        verificationStatus: String(r.verificationStatus?.coding?.[0]?.code ?? ""),
        reactions,
        onset: String(r.onsetDateTime ?? r.recordedDate ?? ""),
        note: joinNotes(r, "; "),
      };
    });

  // Conditions / Problems
  const problems: ProblemRec[] = resources
    .filter((r) => r.resourceType === "Condition")
    .map((r) => ({
      condition: extractCoded(r.code, "Condition"),
      clinicalStatus: String(
        r.clinicalStatus?.coding?.[0]?.code ?? r.clinicalStatus?.text ?? "",
      ),
      verificationStatus: String(r.verificationStatus?.coding?.[0]?.code ?? ""),
      severity: extractCoded(r.severity, "").display,
      onset: String(r.onsetDateTime ?? r.onsetPeriod?.start ?? ""),
      abatement: String(r.abatementDateTime ?? r.abatementPeriod?.start ?? ""),
      recordedDate: String(r.recordedDate ?? ""),
      note: joinNotes(r, "; "),
    }));

  // Medications (MedicationStatement + MedicationRequest, resolving top-level or contained Medication)
  const medications: MedRec[] = resources
    .filter(
      (r) => r.resourceType === "MedicationStatement" || r.resourceType === "MedicationRequest",
    )
    .map((r) => {
      const isRequest = r.resourceType === "MedicationRequest";
      let medConcept = r.medicationCodeableConcept;
      let doseForm = "";
      if (!medConcept && r.medicationReference) {
        const resolvedMed = refOf(r.medicationReference, r);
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
        note: joinNotes(r, "; "),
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

      const isBloodGroup =
        test.code === "882-1" ||
        test.code === "883-9" ||
        test.code === "10331-7" ||
        /abo and rh|blood group/i.test(test.display);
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
        note: joinNotes(r, "; "),
      };
    })
    .sort((a, b) => b.date.localeCompare(a.date));

  // Diagnostic Reports (Imaging, Cardiology, Pathology)
  const reports: ReportRec[] = resources
    .filter((r) => r.resourceType === "DiagnosticReport")
    .map((r) => {
      const perfParts = (Array.isArray(r.performer) ? r.performer : [])
        .map((p: any) => formatActor(refOf(p), p?.display))
        .filter(Boolean);
      const catLabel =
        Array.isArray(r.category) && r.category[0]
          ? extractCoded(r.category[0], "").display
          : "";
      return {
        report: extractCoded(r.code, "Diagnostic Report"),
        category: catLabel,
        date: String(r.effectiveDateTime ?? r.effectivePeriod?.start ?? r.issued ?? "").slice(
          0,
          10,
        ),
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
          description: String(
            act?.detail?.description ?? extractCoded(act?.detail?.code, "").display ?? "",
          ),
        }))
        .filter((a: any) => a.description);
      const authorLabel = formatActor(refOf(r.author), r.author?.display);
      return {
        title: String(
          r.title || extractCoded(r.category?.[0], "Care Plan").display || "Care Plan",
        ),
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
      note: joinNotes(r, "; "),
    }));

  // Procedures
  const procedures: ProcRec[] = resources
    .filter((r) => r.resourceType === "Procedure")
    .map((r) => ({
      procedure: extractCoded(r.code, "Procedure"),
      date: String(r.performedDateTime ?? r.performedPeriod?.start ?? ""),
      status: String(r.status ?? ""),
      note: joinNotes(r, "; "),
    }));

  // Devices (join DeviceUseStatement -> Device, plus any standalone Devices not referenced)
  const usedDeviceIds = new Set<string>();
  const devices: DeviceRec[] = [];
  for (const r of resources.filter((x) => x.resourceType === "DeviceUseStatement")) {
    const devRef = String(r.device?.reference ?? "");
    const dev = refOf(r.device, r);
    if (dev?.id) usedDeviceIds.add(String(dev.id));
    devices.push({
      device: dev
        ? extractCoded(dev.type, dev.deviceName?.[0]?.name || "Medical device")
        : { display: devRef || "Medical device", code: "", systemShort: "" },
      status: String(r.status ?? ""),
      start: String(r.timingPeriod?.start ?? r.timingDateTime ?? ""),
      note: joinNotes(r, "; "),
    });
  }
  for (const d of resources.filter(
    (x) => x.resourceType === "Device" && !usedDeviceIds.has(String(x.id ?? "")),
  )) {
    devices.push({
      device: extractCoded(d.type, d.deviceName?.[0]?.name || "Medical device"),
      status: String(d.status ?? "active"),
      start: "",
      note: joinNotes(d, "; "),
    });
  }

  // Advance Directives & Privacy Consents
  const consents: ConsentRec[] = resources
    .filter((r) => r.resourceType === "Consent")
    .map((r) => {
      const cat =
        Array.isArray(r.category) && r.category[0]
          ? extractCoded(r.category[0], "Consent / Directive")
          : { display: "Consent / Directive", code: "", systemShort: "" };
      const policyRule = r.policyRule ? extractCoded(r.policyRule, "").display : "";
      const policyUri = Array.isArray(r.policy) ? safeHttpUrl(r.policy[0]?.uri) : "";
      const rawProvType = String(r.provision?.type ?? "").toLowerCase();
      const provisionType: ConsentRec["provisionType"] =
        rawProvType === "deny" ? "deny" : rawProvType === "permit" ? "permit" : "";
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

  const title = String(comp?.title ?? "International Patient Summary");
  const date = String(comp?.date ?? bundle?.timestamp ?? "").slice(0, 10);
  const patient = {
    name: pat ? formatPersonName(pat) : "",
    birthDate: pat?.birthDate ? String(pat.birthDate) : "",
    gender: pat?.gender ? String(pat.gender) : "",
    identifier: pat?.identifier?.[0]?.value ? String(pat.identifier[0].value) : "",
    photoDataUri: extractPatientPhotoDataUri(pat),
  };

  const heading = patient.name ? `${patient.name} — ${title}` : title;
  const slug = slugifyId(patient.name, "patient");

  const denyConsents = consents.filter((c) => c.provisionType === "deny");
  const activeBannerAllergies = allergies
    .filter((a) => a.verificationStatus.toLowerCase() !== "refuted")
    .sort((a, b) => (a.criticality === "high" ? 0 : 1) - (b.criticality === "high" ? 0 : 1));
  const hasHighCriticalityAllergy = activeBannerAllergies.some((a) => a.criticality === "high");

  const allergyEmptyInfo = emptyReasons["48765-2"];
  const isUnknownAllergyReason = Boolean(
    allergyEmptyInfo &&
      (allergyEmptyInfo.code === "unavailable" ||
        allergyEmptyInfo.code === "notasked" ||
        allergyEmptyInfo.code === "closed"),
  );
  const allergyBannerMode: "alert" | "unknown" | "clear" =
    activeBannerAllergies.length > 0
      ? "alert"
      : isUnknownAllergyReason
        ? "unknown"
        : "clear";
  const allergyBannerReasonText =
    allergyEmptyInfo?.label ||
    (allergies.length > 0 ? "Only refuted allergies recorded" : "No known allergies");

  const highAllergies = allergies.filter((a) => a.criticality === "high").length;
  const activeProblems = problems.filter(
    (p) => p.clinicalStatus.toLowerCase() === "active",
  ).length;
  const activeMeds = medications.filter((med) => med.status.toLowerCase() === "active").length;
  const abnormalResults = results.filter((r) =>
    ["H", "HH", "L", "LL", "A", "AA"].includes(r.interpCode),
  ).length;

  const historyTotal =
    results.length +
    reports.length +
    immunizations.length +
    procedures.length +
    devices.length +
    carePlans.length +
    consents.length +
    alerts.length;
  const historyParts = [
    `${results.length} results${abnormalResults ? ` (${abnormalResults} abn)` : ""}`,
    ...(reports.length ? [`${reports.length} reports`] : []),
    `${immunizations.length} imm`,
    `${procedures.length} proc`,
    `${devices.length} dev`,
    ...(consents.length ? [`${consents.length} dir`] : []),
    ...(alerts.length ? [`${alerts.length} alerts`] : []),
    ...(carePlans.length ? [`${carePlans.length} care plan`] : []),
  ];

  const jumpItems: IpsJumpItem[] = [
    { id: "ips-allergies", label: "Allergies", count: allergies.length },
    { id: "ips-problems", label: "Problems", count: problems.length },
    { id: "ips-meds", label: "Medications", count: medications.length },
  ];
  if (reports.length)
    jumpItems.push({ id: "ips-reports", label: "Diagnostic Reports", count: reports.length });
  if (results.length)
    jumpItems.push({ id: "ips-results", label: "Results & Vitals", count: results.length });
  if (immunizations.length)
    jumpItems.push({ id: "ips-imms", label: "Immunizations", count: immunizations.length });
  if (procedures.length)
    jumpItems.push({ id: "ips-procs", label: "Procedures", count: procedures.length });
  if (carePlans.length)
    jumpItems.push({ id: "ips-careplan", label: "Care Plan", count: carePlans.length });
  if (devices.length)
    jumpItems.push({ id: "ips-devices", label: "Devices", count: devices.length });
  if (consents.length)
    jumpItems.push({ id: "ips-directives", label: "Directives", count: consents.length });
  if (alerts.length)
    jumpItems.push({ id: "ips-alerts", label: "Alerts", count: alerts.length });

  return {
    title,
    heading,
    slug,
    date,
    patient,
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
    denyConsents,
    activeBannerAllergies,
    hasHighCriticalityAllergy,
    allergyBannerMode,
    allergyBannerReasonText,
    kpis: {
      highAllergies,
      activeProblems,
      activeMeds,
      abnormalResults,
      historyTotal,
      historySummary: historyParts.join(" · "),
      problemsDetail: problems.length
        ? `${activeProblems} active`
        : emptyReasonKpiText(emptyReasons["11450-4"], "No known problems"),
      allergiesDetail:
        highAllergies > 0
          ? `${highAllergies} high criticality`
          : allergies.length
            ? "Recorded sensitivities"
            : emptyReasonKpiText(emptyReasons["48765-2"], "No known allergies"),
      medicationsDetail: medications.length
        ? `${activeMeds} active`
        : emptyReasonKpiText(emptyReasons["10160-0"], "No known medications"),
    },
    jumpItems,
  };
}
