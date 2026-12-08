/**
 * web/core/viewer/view-models/fhir-generic.ts — Pure TypeScript ViewModel & scorer
 * for the Universal FHIR R4/R5 Bundle inspector.
 *
 * ZERO React, ZERO DOM, ZERO HTML strings, ZERO Node APIs.
 */
import {
  ccLabel,
  computeAge,
  extractNotes,
  extractPatientPhotoDataUri,
  fmtDate,
  fmtDateTime,
  fmtPeriod,
  formatObsValue,
  formatPersonName,
  indexBundle,
  isCodecDerived,
  resolveRef,
} from "../fhir-helpers.ts";

export const BAR_COLORS = [
  "#0E6FB8",
  "#1FA88E",
  "#6E4FA2",
  "#F09623",
  "#6FB43F",
  "#E5443B",
  "#5B6675",
] as const;

export function scoreFhirGeneric(bundle: any): number {
  return bundle && typeof bundle === "object" ? 1 : 0;
}

export interface FhirGenericPatientBanner {
  name: string;
  photoDataUri: string;
  dob: string;
  gender: string;
  id: string;
}

export interface FhirGenericResourceRow {
  id: string;
  summary: string;
  derived: boolean;
  notes: string[];
  date: string;
  value: string;
}

export interface FhirGenericResourceGroup {
  resourceType: string;
  anchorId: string;
  count: number;
  pct: number;
  color: string;
  rows: FhirGenericResourceRow[];
}

export interface FhirGenericViewModel {
  total: number;
  bundleType: string;
  timestamp: string;
  timestampDate: string;
  timestampDateTime: string;
  patient: FhirGenericPatientBanner | null;
  groups: FhirGenericResourceGroup[];
  mixAriaLabel: string;
  jumpItems: { id: string; label: string }[];
}

function codingLabel(cc: any): string {
  if (!cc) return "";
  if (typeof cc === "string") return cc;
  if (cc.text) return String(cc.text);
  const c = Array.isArray(cc.coding) ? cc.coding[0] : cc;
  if (!c) return "";
  return String(
    c.display ||
      (c.code ? `${c.system ? c.system.split("/").pop() + ":" : ""}${c.code}` : ""),
  );
}

function resolveMedLabel(r: any, idx: Map<string, any>): string {
  const direct =
    codingLabel(r.medicationCodeableConcept) || codingLabel(r.medication?.concept);
  if (direct) return direct;
  const medRef = r.medicationReference ?? r.medication?.reference;
  const med = resolveRef(idx, medRef, r);
  if (med) return codingLabel(med.code) || medRef?.display || "Medication";
  return typeof medRef?.display === "string" ? medRef.display : "";
}

function resourceTitle(r: any, idx: Map<string, any>): string {
  if (!r || typeof r !== "object") return "—";
  if (r.resourceType === "Patient") {
    const nameStr = formatPersonName(r);
    const parts = [nameStr, r.birthDate ? `DOB ${r.birthDate}` : "", r.gender].filter(
      Boolean,
    );
    return parts.length ? parts.join(" · ") : "Patient";
  }
  if (r.resourceType === "Practitioner" || r.resourceType === "RelatedPerson") {
    return formatPersonName(r, r.resourceType);
  }
  if (r.resourceType === "Organization") {
    return typeof r.name === "string" && r.name ? r.name : "Organization";
  }
  if (r.resourceType === "Composition") {
    return String(r.title || codingLabel(r.type) || "Composition");
  }
  if (r.resourceType === "Consent") {
    const cat =
      Array.isArray(r.category) && r.category.length ? codingLabel(r.category[0]) : "";
    const scope = codingLabel(r.scope);
    return [cat, scope].filter(Boolean).join(" · ") || "Consent";
  }
  if (r.resourceType === "Provenance") {
    return codingLabel(r.activity) || "Provenance";
  }
  if (r.resourceType === "MedicationRequest" || r.resourceType === "MedicationStatement") {
    const med = resolveMedLabel(r, idx);
    if (med) return med;
  }
  if (r.resourceType === "DeviceUseStatement" && r.device) {
    const dev = resolveRef(idx, r.device, r);
    if (dev) return String(dev.deviceName?.[0]?.name || codingLabel(dev.type) || "Device");
  }
  if (r.resourceType === "Goal") {
    return codingLabel(r.description) || "Goal";
  }
  return (
    codingLabel(r.code) ||
    codingLabel(r.vaccineCode) ||
    resolveMedLabel(r, idx) ||
    codingLabel(r.type) ||
    (r.deviceName?.[0]?.name ? String(r.deviceName[0].name) : "") ||
    (r.title ? String(r.title) : "") ||
    "—"
  );
}

function resourceDate(r: any): string {
  if (!r || typeof r !== "object") return "";
  if (r.effectiveDateTime) return String(r.effectiveDateTime);
  if (r.effectivePeriod) return fmtPeriod(r.effectivePeriod);
  if (r.performedDateTime) return String(r.performedDateTime);
  if (r.performedPeriod) return fmtPeriod(r.performedPeriod);
  if (r.occurrenceDateTime) return String(r.occurrenceDateTime);
  if (r.onsetDateTime) return String(r.onsetDateTime);
  if (r.recordedDate) return String(r.recordedDate);
  if (r.recorded) return String(r.recorded);
  if (r.authoredOn) return String(r.authoredOn);
  if (r.dateTime) return String(r.dateTime);
  if (r.date) return String(r.date);
  if (r.period) return fmtPeriod(r.period);
  return "";
}

function resourceValue(r: any, idx: Map<string, any>): string {
  if (!r || typeof r !== "object") return "";
  const obsVal = formatObsValue(r);
  if (obsVal) return obsVal;
  if (r.resourceType === "Composition") {
    const author =
      Array.isArray(r.author) && r.author.length ? resolveRef(idx, r.author[0], r) : null;
    const cust = r.custodian ? resolveRef(idx, r.custodian, r) : null;
    const authorName = author
      ? formatPersonName(author) || String(author.name ?? "")
      : String(r.author?.[0]?.display ?? "");
    const custName = cust ? String(cust.name ?? "") : String(r.custodian?.display ?? "");
    const secs = Array.isArray(r.section) ? `${r.section.length} sections` : "";
    return [
      r.status,
      secs,
      authorName ? `Author: ${authorName}` : "",
      custName ? `Custodian: ${custName}` : "",
    ]
      .filter(Boolean)
      .join(" · ");
  }
  if (r.resourceType === "Consent") {
    const provType = r.provision?.type ? String(r.provision.type).toUpperCase() : "";
    const purposes = Array.isArray(r.provision?.purpose)
      ? r.provision.purpose
          .map((p: any) => String(p?.display || p?.code || ""))
          .filter(Boolean)
          .join(", ")
      : "";
    const actions = Array.isArray(r.provision?.action)
      ? r.provision.action.map((a: any) => ccLabel(a)).filter(Boolean).join(", ")
      : "";
    return [r.status, provType, purposes || actions].filter(Boolean).join(" · ");
  }
  if (r.resourceType === "Provenance") {
    const agents = Array.isArray(r.agent)
      ? r.agent
          .map((a: any) => {
            const who = resolveRef(idx, a?.who, r);
            return who
              ? formatPersonName(who) || String(who.name ?? "")
              : String(a?.who?.display ?? "");
          })
          .filter(Boolean)
          .join(", ")
      : "";
    const sigCount = Array.isArray(r.signature) ? r.signature.length : 0;
    return [agents, sigCount ? `${sigCount} signature${sigCount === 1 ? "" : "s"}` : ""]
      .filter(Boolean)
      .join(" · ");
  }
  if (
    r.resourceType === "DiagnosticReport" &&
    typeof r.conclusion === "string" &&
    r.conclusion
  ) {
    return [r.status, r.conclusion].filter(Boolean).join(" · ");
  }
  if (r.resourceType === "Immunization") {
    const parts = [
      r.status ? String(r.status) : "",
      r.lotNumber ? `Lot ${String(r.lotNumber)}` : "",
      r.performer?.[0]?.actor?.display ? String(r.performer[0].actor.display) : "",
    ].filter(Boolean);
    if (parts.length) return parts.join(" · ");
  }
  if (r.resourceType === "Flag") {
    const cat = Array.isArray(r.category) && r.category.length ? ccLabel(r.category[0]) : "";
    return [r.status, cat].filter(Boolean).join(" · ");
  }
  if (r.status) return String(r.status);
  if (r.clinicalStatus) return codingLabel(r.clinicalStatus);
  return "";
}

export function extractFhirGenericViewModel(bundle: any): FhirGenericViewModel {
  const entries: any[] = Array.isArray(bundle?.entry) ? bundle.entry : [];
  const resources = entries.map((e) => e?.resource).filter(Boolean);
  const idx = indexBundle(bundle);
  const byType = new Map<string, any[]>();
  for (const r of resources) {
    const rt = String(r.resourceType ?? "Resource");
    const bucket = byType.get(rt);
    if (bucket) bucket.push(r);
    else byType.set(rt, [r]);
  }
  const typeCounts = [...byType.entries()].sort(
    (a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]),
  );
  const total = resources.length;
  const timestamp = typeof bundle?.timestamp === "string" ? bundle.timestamp : "";

  const pat = byType.get("Patient")?.[0];
  let patient: FhirGenericPatientBanner | null = null;
  if (pat) {
    const name = formatPersonName(pat, "Patient");
    const photoDataUri = extractPatientPhotoDataUri(pat);
    const age = computeAge(pat.birthDate, timestamp || undefined);
    const dob = pat.birthDate
      ? `${fmtDate(pat.birthDate)}${age != null ? ` (${age}y)` : ""}`
      : "";
    const id = pat.identifier?.[0]?.value ? String(pat.identifier[0].value) : "";
    patient = {
      name,
      photoDataUri,
      dob,
      gender: pat.gender ? String(pat.gender) : "",
      id,
    };
  }

  const groups: FhirGenericResourceGroup[] = typeCounts.map(([rt, list], i) => ({
    resourceType: rt,
    anchorId: `rt-${rt.toLowerCase()}`,
    count: list.length,
    pct: total > 0 ? Number(((list.length / total) * 100).toFixed(2)) : 0,
    color: BAR_COLORS[i % BAR_COLORS.length]!,
    rows: list.map((r) => ({
      id: String(r.id ?? "—"),
      summary: resourceTitle(r, idx),
      derived: isCodecDerived(r),
      notes: extractNotes(r),
      date: resourceDate(r) || "—",
      value: resourceValue(r, idx) || "—",
    })),
  }));

  const mixAriaLabel =
    total > 0
      ? `Resource type breakdown: ${groups.map((g) => `${g.resourceType} ${g.count}`).join(", ")}`
      : "";

  const jumpItems =
    groups.length >= 4
      ? groups.map((g) => ({
          id: g.anchorId,
          label: `${g.resourceType} (${g.count})`,
        }))
      : [];

  return {
    total,
    bundleType: String(bundle?.type ?? "collection"),
    timestamp,
    timestampDate: timestamp ? fmtDate(timestamp) : "",
    timestampDateTime: timestamp ? fmtDateTime(timestamp) : "",
    patient,
    groups,
    mixAriaLabel,
    jumpItems,
  };
}
