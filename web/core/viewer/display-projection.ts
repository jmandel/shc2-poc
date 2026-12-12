import { isCodecDerived } from "./fhir-helpers.ts";

// Read-only extraction for BP and IPS displays. This layer neither decides
// profile conformance nor generates input for issuance or compression.
export interface SourceGroup {
  type: string;
  indices: number[];
  derived: number;
}
const patientScoped = new Set([
  "Observation",
  "Composition",
  "Condition",
  "AllergyIntolerance",
  "MedicationStatement",
  "MedicationRequest",
  "Immunization",
  "Procedure",
  "Goal",
]);

function unknownSemantics(root: unknown) {
  const stack = [root];
  while (stack.length) {
    const item = stack.pop();
    if (!item || typeof item !== "object") continue;
    if ("modifierExtension" in item)
      return "This record contains a modifier extension the summary cannot interpret.";
    if ("implicitRules" in item) return "This record requires additional interpretation rules.";
    for (const child of Object.values(item)) if (child && typeof child === "object") stack.push(child);
  }
  return "";
}

/** Index each occurrence, in supplied order. A numeric resource id alone
 * never authorizes an index reference. Absolute references are exact. */
export function displayProjection(bundle: any) {
  const entries = Array.isArray(bundle?.entry) ? bundle.entry : [];
  const groups = new Map<string, SourceGroup>();
  const rows = new Map<string, any[]>();
  const resources: any[] = [];
  const urls = new Map<string, any>();
  const bases = new Map<any, string>();
  let issue = unknownSemantics(bundle);
  for (const [i, e] of entries.entries()) {
    const r = e?.resource;
    if (!r || typeof r.resourceType !== "string") continue;
    const type: string = r.resourceType;
    if (!rows.has(type)) {
      rows.set(type, []);
      groups.set(type, { type, indices: [], derived: 0 });
    }
    rows.get(type)!.push(r);
    resources.push(r);
    const group = groups.get(type)!;
    group.indices.push(i);
    if (isCodecDerived(r)) group.derived++;
    const url = typeof e.fullUrl === "string" ? e.fullUrl : "resource:" + i;
    if (urls.has(url)) issue ||= "More than one entry has the same address.";
    urls.set(url, r);
    const base = url.match(/^(https?:\/\/.+\/)[A-Z][A-Za-z0-9]+\/[A-Za-z0-9.-]+$/)?.[1];
    if (base) bases.set(r, base);
  }
  function resolve(ref: unknown, container?: any, identityOnly = false) {
    const value = typeof ref === "string" ? ref : (ref as any)?.reference;
    if (typeof value !== "string" || !value) return null;
    if (value.startsWith("#")) {
      const matches = Array.isArray(container?.contained)
        ? container.contained.filter((c: any) => c?.id === value.slice(1))
        : [];
      return matches.length === 1 ? matches[0] : null;
    }
    const base = bases.get(container);
    const relative = value.replace(/^\.\//, "");
    const path =
      base && /^[A-Z][A-Za-z0-9]+\/[A-Za-z0-9.-]+(?:\/_history\/[A-Za-z0-9.-]+)?$/.test(relative)
        ? base + relative
        : value;
    const history = path.match(/^(https?:\/\/.+)\/_history\/([A-Za-z0-9.-]+)$/);
    if (!history) return urls.get(path) ?? null;
    // A historic version can establish patient identity. Do not use fields
    // from that version unless this Bundle actually contains that version.
    const target = urls.get(history[1]!);
    return identityOnly || target?.meta?.versionId === history[2] ? (target ?? null) : null;
  }
  function ofType(type: string): any[] {
    return rows.get(type) ?? [];
  }
  const patients = ofType("Patient");
  const patient = patients[0];
  if (patients.length > 1) issue ||= "This record has more than one patient.";
  if (ofType("Composition").length > 1) issue ||= "This record contains multiple compositions.";
  for (const r of resources) {
    if (!patientScoped.has(r.resourceType)) continue;
    const subject = r.subject ?? r.patient;
    if (subject?.reference && (!patient || resolve(subject, r, true) !== patient)) {
      issue ||= "A patient reference is unresolved or points outside this record.";
      break;
    }
  }
  return {
    resources,
    patient,
    ofType,
    resolve: (ref: unknown, container?: any) => resolve(ref, container),
    groups: [...groups.values()],
    issue,
  };
}

export function summaryProjection(bundle: any) {
  const projection = displayProjection(bundle);
  if (projection.issue) throw Error(projection.issue);
  return projection;
}
