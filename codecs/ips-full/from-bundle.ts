// Sender-side HL7 FHIR R4 IPS (International Patient Summary) Bundle -> `IpsFullModel` projector.
//
// 100% browser-safe TypeScript: zero `node:*` imports, zero filesystem access, zero mutation of inputs.

import {
  buildBundleRefMap,
  checkNarrativeObject,
  checkResourceNarrative,
  codeableConceptLabel,
  extractCodeableConcept,
  extractHumanName,
  firstCoding,
  hasCoding,
  isFhirBundle,
  isRecord,
  normalizeFhirDate,
  recordStructuralMeta,
  sanitizeText,
  summarizeResource,
  type BundleRefMap,
  type FhirResource,
  type FromBundleIgnoredItem,
  type FromBundleProcessor,
  type FromBundleResult,
  type FromBundleUnmappedItem,
  type IndexedBundleEntry,
} from "../../src/from-bundle.ts";
import type {
  AdministrativeGender,
  AdvanceDirective,
  Alert,
  Allergy,
  AllergyCategory,
  AllergyClinicalStatus,
  AllergyCriticality,
  CodeableConcept,
  ConsentStatus,
  DeviceStatus,
  FlagStatus,
  Immunization,
  ImmunizationStatus,
  IpsClinicalModel,
  IpsFullModel,
  MedicalDevice,
  Medication,
  MedicationStatus,
  ObservationEntry,
  ObservationInterpretation,
  Organization,
  Problem,
  ProblemClinicalStatus,
  Procedure,
  ProcedureStatus,
  Quantity,
  ResultCategory,
  Severity,
  VerificationStatus,
} from "./model.d.ts";

const LOINC_SYSTEM = "http://loinc.org";
const SNOMED_SYSTEM = "http://snomed.info/sct";
const OBS_CAT_SYSTEM = "http://terminology.hl7.org/CodeSystem/observation-category";
const OBS_INTERP_SYSTEM = "http://terminology.hl7.org/CodeSystem/v3-ObservationInterpretation";

/** CodeSystems embedded in `ips-full.wasm`'s `TPK1` terminology pack (hydrating official displays on decode). */
const TPK1_CODE_SYSTEMS = new Set([
  "http://snomed.info/sct",
  "http://loinc.org",
  "http://www.nlm.nih.gov/research/umls/rxnorm",
  "http://hl7.org/fhir/sid/icd-10-cm",
  "http://www.whocc.no/atc",
  "http://standardterms.edqm.eu",
  "http://hl7.org/fhir/sid/cvx",
  "https://www.cms.gov/Medicare/Coding/HCPCSReleaseCodeSets",
  "http://hl7.org/fhir/uv/ips/CodeSystem/absent-unknown-uv-ips",
]);

/**
 * Extracts a `CodeableConcept` for `ips-full`. When `text` is already present alongside a coding
 * in one of the `TPK1` embedded systems, omits redundant `coding.display` so in-pack codes avoid
 * spilling FSN/case-variant strings into the string pool while `text` preserves the source wording
 * verbatim even for inactive/out-of-pack codes.
 */
function extractIpsConcept(raw: unknown): CodeableConcept | undefined {
  const cc = extractCodeableConcept(raw);
  if (!cc) return undefined;
  if (cc.text && cc.coding) {
    cc.coding = cc.coding.map((c) => {
      if (c.system && c.code && c.display && TPK1_CODE_SYSTEMS.has(c.system)) {
        return { system: c.system, code: c.code };
      }
      return c;
    });
  }
  return cc;
}

const IPS_DOC_LOINC = "60591-5";

const SECTION_LOINC = {
  allergies: "48765-2",
  medications: "10160-0",
  problems: "11450-4",
  immunizations: "11369-6",
  procedures: "47519-4",
  results: "30954-2",
  vitalSigns: "8716-3",
  devices: "46264-8",
  socialHistory: "29762-2",
  pregnancy: "10162-6",
  advanceDirectives: "42348-3",
  alerts: "104605-1",
} as const;

const CAPS = {
  problems: 64,
  allergies: 64,
  medications: 64,
  immunizations: 64,
  procedures: 64,
  results: 128,
  vitalSigns: 64,
  devices: 32,
  socialHistory: 32,
  pregnancy: 32,
  advanceDirectives: 16,
  alerts: 32,
} as const;

const IPS_CLINICAL_TYPES = new Set([
  "AllergyIntolerance",
  "Condition",
  "MedicationStatement",
  "MedicationRequest",
  "Immunization",
  "Procedure",
  "DeviceUseStatement",
  "Consent",
  "Flag",
]);

const SINGLE_DOMAIN_OBS_CODES = new Set([
  // Blood pressure panels & components
  "85354-9",
  "55284-4",
  "85353-1",
  "8480-6",
  "8462-4",
  "8867-4",
  "96607-7",
  "96608-5",
  "96609-3",
  "bp-category",
  // CGM / glucose & AGP summaries
  "99504-3",
  "15074-8",
  "14745-4",
  "2339-0",
  "97507-8",
  "97506-0",
  "97510-2",
  "104638-2",
  "cgm-summary",
  "mean-glucose-mass-per-volume",
  "times-in-ranges",
  "gmi",
  "cv",
  "days-of-wear",
  "sensor-active-percentage",
]);

const VALID_GENDERS = new Set<AdministrativeGender>(["male", "female", "other", "unknown"]);
const VALID_PROBLEM_CLINICAL = new Set<ProblemClinicalStatus>([
  "active",
  "recurrence",
  "relapse",
  "inactive",
  "remission",
  "resolved",
]);
const VALID_VERIFICATION = new Set<VerificationStatus>([
  "unconfirmed",
  "provisional",
  "differential",
  "confirmed",
  "refuted",
  "entered-in-error",
]);
const VALID_ALLERGY_CLINICAL = new Set<AllergyClinicalStatus>(["active", "inactive", "resolved"]);
const VALID_ALLERGY_CAT = new Set<AllergyCategory>(["food", "medication", "environment", "biologic"]);
const VALID_CRITICALITY = new Set<AllergyCriticality>(["low", "high", "unable-to-assess"]);
const VALID_SEVERITY = new Set<Severity>(["mild", "moderate", "severe"]);
const VALID_MED_STATUS = new Set<MedicationStatus>([
  "active",
  "completed",
  "entered-in-error",
  "intended",
  "stopped",
  "on-hold",
  "unknown",
  "not-taken",
]);
const VALID_IMM_STATUS = new Set<ImmunizationStatus>(["completed", "entered-in-error", "not-done"]);
const VALID_PROC_STATUS = new Set<ProcedureStatus>([
  "preparation",
  "in-progress",
  "not-done",
  "on-hold",
  "stopped",
  "completed",
  "entered-in-error",
  "unknown",
]);
const VALID_DEVICE_STATUS = new Set<DeviceStatus>([
  "active",
  "completed",
  "entered-in-error",
  "intended",
  "stopped",
  "on-hold",
]);
const VALID_CONSENT_STATUS = new Set<ConsentStatus>([
  "draft",
  "proposed",
  "active",
  "rejected",
  "inactive",
  "entered-in-error",
]);
const VALID_FLAG_STATUS = new Set<FlagStatus>(["active", "inactive", "entered-in-error"]);

const FAST_PROBLEM_SEVERITY: Record<string, { kw: Severity; disp: string }> = {
  "255604002": { kw: "mild", disp: "Mild" },
  "6736007": { kw: "moderate", disp: "Moderate" },
  "24484000": { kw: "severe", disp: "Severe" },
};

const FAST_INTERP: Record<string, string> = {
  N: "Normal",
  H: "High",
  L: "Low",
  HH: "Critical high",
  LL: "Critical low",
  A: "Abnormal",
};

const PREGNANCY_OBS_LOINC = new Set([
  "82810-3", // Pregnancy status
  "11778-8", // Delivery date Estimated
  "11779-6",
  "11780-4",
  "11636-8", // Births live
  "11637-6",
  "11638-4",
  "11639-2",
  "11640-0",
  "11977-6", // Parity
  "11996-6", // Gravidity
  "8665-2", // Last menstrual period
]);

function normalizeQuantityValue(raw: unknown): number | undefined {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return undefined;
  if (Object.is(raw, -0) || Math.abs(raw) < 1e-12) return 0;
  // ips-full Decimal supports up to 12 fractional digits without scientific notation.
  const rounded = Number(raw.toFixed(12));
  if (!Number.isFinite(rounded)) return undefined;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function extractQuantity(raw: unknown): Quantity | undefined {
  if (!isRecord(raw)) return undefined;
  const value = normalizeQuantityValue(raw.value);
  if (value === undefined) return undefined;
  const unit = sanitizeText(raw.code ?? raw.unit, { maxBytes: 64, stripControlChars: true }) ?? "1";
  return { value, unit };
}

function extractAuthorOrg(
  entry: IndexedBundleEntry | undefined,
  refMap: BundleRefMap,
  mapped: Set<number>,
  clinicalUnmapped: FromBundleUnmappedItem[],
  structuralIgnored: FromBundleIgnoredItem[],
): Organization | undefined {
  if (!entry) return undefined;
  const res = entry.resource;
  if (entry.entryIndex >= 0) {
    mapped.add(entry.entryIndex);
    checkResourceNarrative(res, entry.entryIndex, clinicalUnmapped, structuralIgnored);
    recordStructuralMeta(res, entry.entryIndex, structuralIgnored);
  }

  if (entry.resourceType === "Organization") {
    const name = sanitizeText(res.name, { maxBytes: 512 });
    if (!name) return undefined;
    let country: string | undefined;
    if (Array.isArray(res.address)) {
      for (const addr of res.address) {
        if (isRecord(addr)) {
          country = sanitizeText(addr.country, { maxBytes: 64 });
          if (country) break;
        }
      }
    }
    return country ? { name, country } : { name };
  }

  if (entry.resourceType === "Practitioner") {
    const hn = extractHumanName(res.name, { maxNameBytes: 256, maxGiven: 4 });
    const fullName = [hn.given?.join(" "), hn.family].filter(Boolean).join(" ").trim();
    const name = sanitizeText(fullName, { maxBytes: 512 });
    if (!name) return undefined;
    return { name };
  }

  if (entry.resourceType === "PractitionerRole") {
    const orgEntry = refMap.resolve(res.organization, res);
    if (orgEntry) {
      const org = extractAuthorOrg(orgEntry, refMap, mapped, clinicalUnmapped, structuralIgnored);
      if (org) {
        const pracEntry = refMap.resolve(res.practitioner, res);
        if (pracEntry && pracEntry.entryIndex >= 0) {
          mapped.add(pracEntry.entryIndex);
          checkResourceNarrative(pracEntry.resource, pracEntry.entryIndex, clinicalUnmapped, structuralIgnored);
          recordStructuralMeta(pracEntry.resource, pracEntry.entryIndex, structuralIgnored);
        }
        return org;
      }
    }
    const pracEntry = refMap.resolve(res.practitioner, res);
    if (pracEntry) {
      return extractAuthorOrg(pracEntry, refMap, mapped, clinicalUnmapped, structuralIgnored);
    }
    const label = Array.isArray(res.code) ? codeableConceptLabel(res.code[0]) : undefined;
    const name = sanitizeText(label, { maxBytes: 512 });
    return name ? { name } : undefined;
  }

  if (entry.resourceType === "Device") {
    let name: string | undefined;
    if (Array.isArray(res.deviceName)) {
      for (const dn of res.deviceName) {
        if (isRecord(dn)) {
          name = sanitizeText(dn.name, { maxBytes: 512 });
          if (name) break;
        }
      }
    }
    if (!name) {
      name = sanitizeText(
        [res.manufacturer, res.modelNumber].filter((x) => typeof x === "string" && x.trim()).join(" ") ||
          codeableConceptLabel(res.type),
        { maxBytes: 512 },
      );
    }
    return name ? { name } : undefined;
  }

  return undefined;
}

function markSupportingRefs(
  res: FhirResource,
  refMap: BundleRefMap,
  mapped: Set<number>,
  clinicalUnmapped: FromBundleUnmappedItem[],
  structuralIgnored: FromBundleIgnoredItem[],
): void {
  const supportingTypes = new Set(["Organization", "Practitioner", "PractitionerRole", "Medication"]);
  const maybeMark = (ref: unknown) => {
    const target = refMap.resolve(ref, res);
    if (!target || target.entryIndex < 0 || mapped.has(target.entryIndex)) return;
    if (!supportingTypes.has(target.resourceType)) return;
    mapped.add(target.entryIndex);
    checkResourceNarrative(target.resource, target.entryIndex, clinicalUnmapped, structuralIgnored);
    recordStructuralMeta(target.resource, target.entryIndex, structuralIgnored);
    if (target.resourceType === "PractitionerRole") {
      maybeMark(target.resource.organization);
      maybeMark(target.resource.practitioner);
    }
  };

  for (const field of [
    "asserter",
    "recorder",
    "requester",
    "informationSource",
    "managingOrganization",
    "organization",
    "manufacturer",
    "custodian",
  ]) {
    maybeMark(res[field]);
  }
  for (const arrayField of ["author", "performer"]) {
    const arr = res[arrayField];
    if (!Array.isArray(arr)) continue;
    for (const item of arr) {
      if (isRecord(item) && isRecord(item.actor)) {
        maybeMark(item.actor);
      } else {
        maybeMark(item);
      }
    }
  }
}

function extractSeverity(raw: unknown): Severity | CodeableConcept | undefined {
  const cc = extractCodeableConcept(raw);
  if (!cc) return undefined;
  if (!cc.text && cc.coding?.length === 1) {
    const c0 = cc.coding[0]!;
    if (c0.system === SNOMED_SYSTEM && c0.code) {
      const fast = FAST_PROBLEM_SEVERITY[c0.code];
      if (fast && (!c0.display || c0.display.toLowerCase() === fast.disp.toLowerCase())) {
        return fast.kw;
      }
    }
  }
  return cc;
}

function extractInterpretation(raw: unknown): ObservationInterpretation | CodeableConcept | undefined {
  const first = Array.isArray(raw) ? raw[0] : raw;
  const cc = extractCodeableConcept(first);
  if (!cc) return undefined;
  if (!cc.text && cc.coding?.length === 1) {
    const c0 = cc.coding[0]!;
    if (c0.system === OBS_INTERP_SYSTEM && c0.code && c0.code in FAST_INTERP) {
      const official = FAST_INTERP[c0.code]!;
      if (!c0.display || c0.display.toLowerCase() === official.toLowerCase()) {
        return c0.code as ObservationInterpretation;
      }
    }
  }
  return cc;
}

function extractResultCategory(raw: unknown): ResultCategory | CodeableConcept | undefined {
  const first = Array.isArray(raw) ? raw[0] : raw;
  const cc = extractCodeableConcept(first);
  if (!cc) return undefined;
  if (!cc.text && cc.coding?.length === 1) {
    const c0 = cc.coding[0]!;
    if (c0.system === OBS_CAT_SYSTEM) {
      if (c0.code === "laboratory" && (!c0.display || c0.display.toLowerCase() === "laboratory")) {
        return undefined; // default laboratory
      }
      if (c0.code === "imaging" && (!c0.display || c0.display.toLowerCase() === "imaging")) {
        return "imaging";
      }
    }
  }
  return cc;
}

function mapMedicationStatus(res: FhirResource): MedicationStatus {
  const raw = typeof res.status === "string" ? res.status.trim() : "";
  if (res.resourceType === "MedicationRequest") {
    switch (raw) {
      case "active":
        return "active";
      case "on-hold":
        return "on-hold";
      case "completed":
        return "completed";
      case "stopped":
      case "cancelled":
        return "stopped";
      case "draft":
        return "intended";
      case "entered-in-error":
        return "entered-in-error";
      case "unknown":
        return "unknown";
      default:
        return "active";
    }
  }
  if (VALID_MED_STATUS.has(raw as MedicationStatus)) {
    return raw as MedicationStatus;
  }
  return "active";
}

function formatComponentsToString(components: unknown[]): string | undefined {
  const parts: string[] = [];
  for (const comp of components) {
    if (!isRecord(comp)) continue;
    const label = codeableConceptLabel(comp.code);
    let valStr: string | undefined;
    if (isRecord(comp.valueQuantity) && typeof comp.valueQuantity.value === "number") {
      const unit = sanitizeText(comp.valueQuantity.unit ?? comp.valueQuantity.code, { maxBytes: 32 });
      valStr = unit ? `${comp.valueQuantity.value} ${unit}` : String(comp.valueQuantity.value);
    } else if (isRecord(comp.valueCodeableConcept)) {
      valStr = codeableConceptLabel(comp.valueCodeableConcept);
    } else if (typeof comp.valueString === "string" && comp.valueString.trim()) {
      valStr = comp.valueString.trim();
    } else if (typeof comp.valueBoolean === "boolean") {
      valStr = String(comp.valueBoolean);
    }
    if (valStr) {
      parts.push(label ? `${label}: ${valStr}` : valStr);
    }
  }
  if (parts.length === 0) return undefined;
  return sanitizeText(parts.join("; "), { maxBytes: 512 });
}

function classifyObservationSection(
  res: FhirResource,
  sectionLoinc: string | undefined,
): "results" | "vitalSigns" | "socialHistory" | "pregnancy" {
  if (sectionLoinc === SECTION_LOINC.vitalSigns) return "vitalSigns";
  if (sectionLoinc === SECTION_LOINC.socialHistory) return "socialHistory";
  if (sectionLoinc === SECTION_LOINC.pregnancy) return "pregnancy";
  if (sectionLoinc === SECTION_LOINC.results) return "results";

  if (Array.isArray(res.category)) {
    for (const cat of res.category) {
      if (hasCoding(cat, ["vital-signs"])) return "vitalSigns";
      if (hasCoding(cat, ["social-history"])) return "socialHistory";
    }
  }
  if (hasCoding(res.code, PREGNANCY_OBS_LOINC)) return "pregnancy";
  return "results";
}

function isIpsComposition(res: FhirResource): boolean {
  return res.resourceType === "Composition" && hasCoding(res.type, [IPS_DOC_LOINC]);
}

export function canProjectIpsBundle(bundle: unknown): number {
  if (!isFhirBundle(bundle) || !Array.isArray(bundle.entry) || bundle.entry.length === 0) {
    return 0;
  }

  const refMap = buildBundleRefMap(bundle);
  if (refMap.entries.length === 0) return 0;

  let hasIpsComp = false;
  let hasAnyComp = false;
  let hasPatient = false;
  const clinicalTypes = new Set<string>();
  let obsCount = 0;
  let singleDomainObsCount = 0;

  for (const e of refMap.entries) {
    if (isIpsComposition(e.resource)) {
      hasIpsComp = true;
      hasAnyComp = true;
    } else if (e.resourceType === "Composition") {
      hasAnyComp = true;
    } else if (e.resourceType === "Patient") {
      hasPatient = true;
    } else if (IPS_CLINICAL_TYPES.has(e.resourceType)) {
      clinicalTypes.add(e.resourceType);
    } else if (e.resourceType === "Observation") {
      obsCount++;
      const isSingleDomain =
        hasCoding(e.resource.code, SINGLE_DOMAIN_OBS_CODES) ||
        (Array.isArray(e.resource.component) &&
          e.resource.component.some((c) => isRecord(c) && hasCoding(c.code, ["8480-6", "8462-4"])));
      if (isSingleDomain) singleDomainObsCount++;
    }
  }

  if (hasIpsComp) {
    return bundle.type === "document" && hasPatient ? 95 : 90;
  }
  if (hasAnyComp && bundle.type === "document" && hasPatient && clinicalTypes.size >= 1) {
    return 85;
  }

  // Reject single-domain CGM or BP-only collection bundles (no Composition, no non-Observation clinical IPS types).
  if (!hasAnyComp && clinicalTypes.size === 0 && obsCount > 0 && singleDomainObsCount === obsCount) {
    return 0;
  }

  if (hasPatient && clinicalTypes.size >= 2) {
    return 70;
  }
  if (hasPatient && clinicalTypes.size === 1) {
    return 55;
  }
  return 0;
}

export function fromBundle(bundle: unknown): FromBundleResult<IpsFullModel> {
  if (!isFhirBundle(bundle)) {
    throw new Error("Input is not a FHIR Bundle");
  }

  const refMap = buildBundleRefMap(bundle);
  const sourceEntries = Array.isArray(bundle.entry) ? bundle.entry.length : 0;
  const clinicalUnmapped: FromBundleUnmappedItem[] = [];
  const structuralIgnored: FromBundleIgnoredItem[] = [];
  const mappedEntries = new Set<number>();

  // 1. Composition
  const compEntry =
    refMap.entries.find((e) => isIpsComposition(e.resource)) ??
    refMap.entries.find((e) => e.resourceType === "Composition");

  const entrySectionLoinc = new Map<number, string>();
  const sectionOrderedIndices = new Map<string, number[]>();

  if (compEntry) {
    mappedEntries.add(compEntry.entryIndex);
    checkResourceNarrative(compEntry.resource, compEntry.entryIndex, clinicalUnmapped, structuralIgnored);
    recordStructuralMeta(compEntry.resource, compEntry.entryIndex, structuralIgnored);

    if (Array.isArray(compEntry.resource.section)) {
      for (let sIdx = 0; sIdx < compEntry.resource.section.length; sIdx++) {
        const sec = compEntry.resource.section[sIdx];
        if (!isRecord(sec)) continue;
        checkNarrativeObject(
          sec.text,
          "Composition",
          compEntry.entryIndex,
          `section[${sIdx}].text`,
          clinicalUnmapped,
          structuralIgnored,
        );
        const secCode = firstCoding(sec.code)?.code;
        if (secCode && Array.isArray(sec.entry)) {
          const list = sectionOrderedIndices.get(secCode) ?? [];
          for (const ref of sec.entry) {
            const target = refMap.resolve(ref, compEntry.resource);
            if (target && target.entryIndex >= 0) {
              if (!entrySectionLoinc.has(target.entryIndex)) {
                entrySectionLoinc.set(target.entryIndex, secCode);
              }
              if (!list.includes(target.entryIndex)) {
                list.push(target.entryIndex);
              }
            }
          }
          sectionOrderedIndices.set(secCode, list);
        }
      }
    }
  }

  // 2. Summary date
  const rawDate = compEntry?.resource.date ?? bundle.timestamp;
  let summaryDate = normalizeFhirDate(rawDate, { stripMidnightUtc: true });
  if (!summaryDate) {
    summaryDate = "1970-01-01";
    clinicalUnmapped.push({
      ...(compEntry ? { entryIndex: compEntry.entryIndex } : {}),
      resourceType: compEntry ? "Composition" : "Bundle",
      path: compEntry ? "date" : "timestamp",
      reason: "Summary date missing or unparseable; defaulted to 1970-01-01",
    });
  }

  // 3. Patient
  const patEntry =
    (compEntry ? refMap.resolve(compEntry.resource.subject, compEntry.resource) : undefined) ??
    refMap.entries.find((e) => e.resourceType === "Patient");

  let family = "Unknown";
  let given: string[] = ["Unknown"];
  let birthDate = "1900-01-01";
  let gender: AdministrativeGender = "unknown";
  let identifier: string | undefined;

  if (patEntry && patEntry.resourceType === "Patient") {
    const pRes = patEntry.resource;
    mappedEntries.add(patEntry.entryIndex);
    checkResourceNarrative(pRes, patEntry.entryIndex, clinicalUnmapped, structuralIgnored);
    recordStructuralMeta(pRes, patEntry.entryIndex, structuralIgnored);
    markSupportingRefs(pRes, refMap, mappedEntries, clinicalUnmapped, structuralIgnored);

    const hn = extractHumanName(pRes.name, { maxNameBytes: 512, maxGiven: 8 });
    if (hn.family) {
      family = hn.family;
    } else {
      clinicalUnmapped.push({
        entryIndex: patEntry.entryIndex,
        resourceType: "Patient",
        path: "name.family",
        reason: "Patient family name missing; defaulted to 'Unknown'",
      });
    }
    if (hn.given && hn.given.length > 0) {
      given = hn.given;
    } else {
      clinicalUnmapped.push({
        entryIndex: patEntry.entryIndex,
        resourceType: "Patient",
        path: "name.given",
        reason: "Patient given name missing; defaulted to ['Unknown']",
      });
    }

    const parsedDob = normalizeFhirDate(pRes.birthDate, { stripMidnightUtc: true });
    if (parsedDob) {
      birthDate = parsedDob;
    } else {
      clinicalUnmapped.push({
        entryIndex: patEntry.entryIndex,
        resourceType: "Patient",
        path: "birthDate",
        reason: "Patient birthDate missing; defaulted to '1900-01-01'",
      });
    }

    if (typeof pRes.gender === "string" && VALID_GENDERS.has(pRes.gender as AdministrativeGender)) {
      gender = pRes.gender as AdministrativeGender;
    }

    if (Array.isArray(pRes.identifier)) {
      let mrVal: string | undefined;
      let firstVal: string | undefined;
      for (const ident of pRes.identifier) {
        if (!isRecord(ident)) continue;
        const val = sanitizeText(ident.value, { maxBytes: 512 });
        if (!val) continue;
        if (!firstVal) firstVal = val;
        if (!mrVal && hasCoding(ident.type, ["MR"])) {
          mrVal = val;
        }
      }
      identifier = mrVal ?? firstVal;
    }
  } else {
    clinicalUnmapped.push({
      resourceType: "Patient",
      reason: "No Patient resource found in Bundle; placeholder patient populated",
    });
  }

  // 4. Author & Custodian
  let author: Organization | undefined;
  let authorEntryIndex: number | undefined;
  if (compEntry && Array.isArray(compEntry.resource.author) && compEntry.resource.author.length > 0) {
    const firstAuthorRef = compEntry.resource.author[0];
    const resolved = refMap.resolve(firstAuthorRef, compEntry.resource);
    if (resolved) {
      author = extractAuthorOrg(resolved, refMap, mappedEntries, clinicalUnmapped, structuralIgnored);
      authorEntryIndex = resolved.entryIndex;
    }
    if (!author && isRecord(firstAuthorRef)) {
      const disp = sanitizeText(firstAuthorRef.display, { maxBytes: 512 });
      if (disp) author = { name: disp };
    }
    // Mark additional author references as consumed supporting resources if present
    for (let i = 1; i < compEntry.resource.author.length; i++) {
      const extra = refMap.resolve(compEntry.resource.author[i], compEntry.resource);
      if (extra && extra.entryIndex >= 0 && !mappedEntries.has(extra.entryIndex)) {
        mappedEntries.add(extra.entryIndex);
        checkResourceNarrative(extra.resource, extra.entryIndex, clinicalUnmapped, structuralIgnored);
        recordStructuralMeta(extra.resource, extra.entryIndex, structuralIgnored);
      }
    }
  }
  if (!author) {
    const firstOrg = refMap.entries.find((e) => e.resourceType === "Organization");
    if (firstOrg) {
      author = extractAuthorOrg(firstOrg, refMap, mappedEntries, clinicalUnmapped, structuralIgnored);
      authorEntryIndex = firstOrg.entryIndex;
    }
  }
  if (!author) {
    author = { name: "Unknown Author" };
  }

  let custodian: Organization | undefined;
  if (compEntry && compEntry.resource.custodian) {
    const custResolved = refMap.resolve(compEntry.resource.custodian, compEntry.resource);
    if (custResolved) {
      if (custResolved.entryIndex !== authorEntryIndex) {
        const custOrg = extractAuthorOrg(custResolved, refMap, mappedEntries, clinicalUnmapped, structuralIgnored);
        if (custOrg && (custOrg.name !== author.name || custOrg.country !== author.country)) {
          custodian = custOrg;
        }
      }
    } else if (isRecord(compEntry.resource.custodian)) {
      const disp = sanitizeText(compEntry.resource.custodian.display, { maxBytes: 512 });
      if (disp && disp !== author.name) {
        custodian = { name: disp };
      }
    }
  }

  // Helper to collect entries in Composition section order first, then any remaining matching Bundle entries.
  const orderedEntriesFor = (
    sectionCode: string | undefined,
    predicate: (entry: IndexedBundleEntry) => boolean,
  ): IndexedBundleEntry[] => {
    const out: IndexedBundleEntry[] = [];
    const seen = new Set<number>();
    if (sectionCode) {
      for (const idx of sectionOrderedIndices.get(sectionCode) ?? []) {
        const e = refMap.entries.find((x) => x.entryIndex === idx);
        if (e && predicate(e) && !seen.has(e.entryIndex)) {
          seen.add(e.entryIndex);
          out.push(e);
        }
      }
    }
    for (const e of refMap.entries) {
      if (predicate(e) && !seen.has(e.entryIndex)) {
        seen.add(e.entryIndex);
        out.push(e);
      }
    }
    return out;
  };

  // 5. Allergies (`AllergyIntolerance`)
  const allergies: Allergy[] = [];
  for (const e of orderedEntriesFor(SECTION_LOINC.allergies, (x) => x.resourceType === "AllergyIntolerance")) {
    const res = e.resource;
    if (allergies.length >= CAPS.allergies) {
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: e.resourceType,
        reason: `Exceeded ips-full maximum of ${CAPS.allergies} allergies`,
        summary: summarizeResource(res),
      });
      continue;
    }
    const code = extractIpsConcept(res.code);
    if (!code) {
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: e.resourceType,
        path: "code",
        reason: "AllergyIntolerance missing code; skipped",
        summary: summarizeResource(res),
      });
      continue;
    }

    mappedEntries.add(e.entryIndex);
    checkResourceNarrative(res, e.entryIndex, clinicalUnmapped, structuralIgnored);
    recordStructuralMeta(res, e.entryIndex, structuralIgnored);
    markSupportingRefs(res, refMap, mappedEntries, clinicalUnmapped, structuralIgnored);

    const item: Allergy = { code };
    const cs = firstCoding(res.clinicalStatus)?.code;
    if (cs && VALID_ALLERGY_CLINICAL.has(cs as AllergyClinicalStatus)) {
      item.clinicalStatus = cs as AllergyClinicalStatus;
    }
    if (Array.isArray(res.category)) {
      for (const cat of res.category) {
        if (typeof cat === "string" && VALID_ALLERGY_CAT.has(cat as AllergyCategory)) {
          item.category = cat as AllergyCategory;
          break;
        }
      }
    }
    if (typeof res.criticality === "string" && VALID_CRITICALITY.has(res.criticality as AllergyCriticality)) {
      item.criticality = res.criticality as AllergyCriticality;
    }
    if (Array.isArray(res.reaction) && isRecord(res.reaction[0])) {
      const r0 = res.reaction[0];
      if (Array.isArray(r0.manifestation) && r0.manifestation.length > 0) {
        const manif = extractIpsConcept(r0.manifestation[0]);
        if (manif) item.reaction = manif;
      }
      if (typeof r0.severity === "string" && VALID_SEVERITY.has(r0.severity as Severity)) {
        item.severity = r0.severity as Severity;
      }
    }
    const onset = normalizeFhirDate(
      res.onsetDateTime ?? (isRecord(res.onsetPeriod) ? res.onsetPeriod.start : undefined),
      { stripMidnightUtc: true },
    );
    if (onset) item.onset = onset;

    allergies.push(item);
  }

  // 6. Problems (`Condition`)
  const problems: Problem[] = [];
  for (const e of orderedEntriesFor(SECTION_LOINC.problems, (x) => x.resourceType === "Condition")) {
    const res = e.resource;
    if (problems.length >= CAPS.problems) {
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: e.resourceType,
        reason: `Exceeded ips-full maximum of ${CAPS.problems} problems`,
        summary: summarizeResource(res),
      });
      continue;
    }
    const code = extractIpsConcept(res.code);
    if (!code) {
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: e.resourceType,
        path: "code",
        reason: "Condition missing code; skipped",
        summary: summarizeResource(res),
      });
      continue;
    }

    mappedEntries.add(e.entryIndex);
    checkResourceNarrative(res, e.entryIndex, clinicalUnmapped, structuralIgnored);
    recordStructuralMeta(res, e.entryIndex, structuralIgnored);
    markSupportingRefs(res, refMap, mappedEntries, clinicalUnmapped, structuralIgnored);

    const item: Problem = { code };
    const cs = firstCoding(res.clinicalStatus)?.code;
    if (cs && VALID_PROBLEM_CLINICAL.has(cs as ProblemClinicalStatus)) {
      item.clinicalStatus = cs as ProblemClinicalStatus;
    }
    const vs = firstCoding(res.verificationStatus)?.code;
    if (vs && VALID_VERIFICATION.has(vs as VerificationStatus)) {
      item.verificationStatus = vs as VerificationStatus;
    }
    const sev = extractSeverity(res.severity);
    if (sev) item.severity = sev;

    const onset = normalizeFhirDate(
      res.onsetDateTime ??
        (isRecord(res.onsetPeriod) ? res.onsetPeriod.start : undefined) ??
        res.recordedDate,
      { stripMidnightUtc: true },
    );
    if (onset) item.onset = onset;

    if (res.abatementDateTime || isRecord(res.abatementPeriod)) {
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: "Condition",
        path: res.abatementDateTime ? "abatementDateTime" : "abatementPeriod",
        reason: "Condition abatement date not carried by ips-full Problem model",
        summary: summarizeResource(res),
      });
    }
    if (Array.isArray(res.note) && res.note.some((n) => isRecord(n) && typeof n.text === "string" && n.text.trim())) {
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: "Condition",
        path: "note",
        reason: "Condition free-text note not carried by ips-full Problem model",
        summary: summarizeResource(res),
      });
    }

    problems.push(item);
  }

  // 7. Medications (`MedicationStatement` and `MedicationRequest`)
  const medications: Medication[] = [];
  for (const e of orderedEntriesFor(
    SECTION_LOINC.medications,
    (x) => x.resourceType === "MedicationStatement" || x.resourceType === "MedicationRequest",
  )) {
    const res = e.resource;
    if (medications.length >= CAPS.medications) {
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: e.resourceType,
        reason: `Exceeded ips-full maximum of ${CAPS.medications} medications`,
        summary: summarizeResource(res),
      });
      continue;
    }

    let code = extractIpsConcept(res.medicationCodeableConcept);
    let doseForm: CodeableConcept | undefined;

    if (!code && res.medicationReference) {
      const medEntry = refMap.resolve(res.medicationReference, res);
      if (medEntry && medEntry.resourceType === "Medication") {
        if (medEntry.entryIndex >= 0) {
          mappedEntries.add(medEntry.entryIndex);
          checkResourceNarrative(medEntry.resource, medEntry.entryIndex, clinicalUnmapped, structuralIgnored);
          recordStructuralMeta(medEntry.resource, medEntry.entryIndex, structuralIgnored);
          markSupportingRefs(medEntry.resource, refMap, mappedEntries, clinicalUnmapped, structuralIgnored);
        }
        code = extractIpsConcept(medEntry.resource.code);
        doseForm = extractIpsConcept(medEntry.resource.form);
      }
      if (!code && isRecord(res.medicationReference)) {
        const disp = sanitizeText(res.medicationReference.display, { maxBytes: 512 });
        if (disp) code = { text: disp };
      }
    }

    if (!code) {
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: e.resourceType,
        path: "medication[x]",
        reason: `${e.resourceType} missing medication code/reference; skipped`,
        summary: summarizeResource(res),
      });
      continue;
    }

    mappedEntries.add(e.entryIndex);
    checkResourceNarrative(res, e.entryIndex, clinicalUnmapped, structuralIgnored);
    recordStructuralMeta(res, e.entryIndex, structuralIgnored);
    markSupportingRefs(res, refMap, mappedEntries, clinicalUnmapped, structuralIgnored);

    const status = mapMedicationStatus(res);
    const item: Medication = { code, status };

    const dosageList = Array.isArray(res.dosage)
      ? res.dosage
      : Array.isArray(res.dosageInstruction)
        ? res.dosageInstruction
        : [];
    const d0 = isRecord(dosageList[0]) ? dosageList[0] : undefined;
    if (d0) {
      if (Array.isArray(d0.doseAndRate) && isRecord(d0.doseAndRate[0])) {
        const dose = extractQuantity(d0.doseAndRate[0].doseQuantity);
        if (dose) item.dose = dose;
      }
      const route = extractIpsConcept(d0.route);
      if (route) item.route = route;

      let freq = sanitizeText(d0.text, { maxBytes: 512 });
      if (!freq && d0.asNeededBoolean === true) {
        freq = "as needed";
      } else if (!freq && isRecord(d0.asNeededCodeableConcept)) {
        freq = sanitizeText(codeableConceptLabel(d0.asNeededCodeableConcept), { maxBytes: 512 });
      } else if (!freq && isRecord(d0.timing) && isRecord(d0.timing.code)) {
        freq = sanitizeText(codeableConceptLabel(d0.timing.code), { maxBytes: 512 });
      }
      if (freq) item.frequency = freq;
    }

    if (doseForm) item.doseForm = doseForm;

    const start = normalizeFhirDate(
      (isRecord(res.effectivePeriod) ? res.effectivePeriod.start : undefined) ??
        res.effectiveDateTime ??
        res.authoredOn,
      { stripMidnightUtc: true },
    );
    if (start) item.start = start;

    let noteText: string | undefined;
    if (Array.isArray(res.note)) {
      const parts: string[] = [];
      for (const n of res.note) {
        if (isRecord(n)) {
          const t = sanitizeText(n.text, { maxBytes: 512 });
          if (t) parts.push(t);
        }
      }
      if (parts.length > 0) noteText = sanitizeText(parts.join("; "), { maxBytes: 512 });
    }
    if (!noteText && Array.isArray(res.reasonCode)) {
      const reasons: string[] = [];
      for (const rc of res.reasonCode) {
        const label = codeableConceptLabel(rc);
        if (label) reasons.push(label);
      }
      if (reasons.length > 0) {
        noteText = sanitizeText(`Indication: ${reasons.join(", ")}`, { maxBytes: 512 });
      }
    }
    if (noteText) item.note = noteText;

    medications.push(item);
  }

  // 8. Immunizations
  const immunizations: Immunization[] = [];
  for (const e of orderedEntriesFor(SECTION_LOINC.immunizations, (x) => x.resourceType === "Immunization")) {
    const res = e.resource;
    if (immunizations.length >= CAPS.immunizations) {
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: e.resourceType,
        reason: `Exceeded ips-full maximum of ${CAPS.immunizations} immunizations`,
        summary: summarizeResource(res),
      });
      continue;
    }
    const vaccine = extractIpsConcept(res.vaccineCode);
    const date = normalizeFhirDate(res.occurrenceDateTime ?? res.occurrenceString, { stripMidnightUtc: true });
    if (!vaccine || !date) {
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: e.resourceType,
        path: !vaccine ? "vaccineCode" : "occurrenceDateTime",
        reason: !vaccine ? "Immunization missing vaccineCode; skipped" : "Immunization missing valid occurrence date; skipped",
        summary: summarizeResource(res),
      });
      continue;
    }

    mappedEntries.add(e.entryIndex);
    checkResourceNarrative(res, e.entryIndex, clinicalUnmapped, structuralIgnored);
    recordStructuralMeta(res, e.entryIndex, structuralIgnored);
    markSupportingRefs(res, refMap, mappedEntries, clinicalUnmapped, structuralIgnored);

    const status =
      typeof res.status === "string" && VALID_IMM_STATUS.has(res.status as ImmunizationStatus)
        ? (res.status as ImmunizationStatus)
        : "completed";
    const lotNumber = sanitizeText(res.lotNumber, { maxBytes: 64 });
    immunizations.push({
      vaccine,
      date,
      status,
      ...(lotNumber ? { lotNumber } : {}),
    });
  }

  // 9. Procedures
  const procedures: Procedure[] = [];
  for (const e of orderedEntriesFor(SECTION_LOINC.procedures, (x) => x.resourceType === "Procedure")) {
    const res = e.resource;
    if (procedures.length >= CAPS.procedures) {
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: e.resourceType,
        reason: `Exceeded ips-full maximum of ${CAPS.procedures} procedures`,
        summary: summarizeResource(res),
      });
      continue;
    }
    const code = extractIpsConcept(res.code);
    const date = normalizeFhirDate(
      res.performedDateTime ?? (isRecord(res.performedPeriod) ? res.performedPeriod.start : undefined),
      { stripMidnightUtc: true },
    );
    if (!code || !date) {
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: e.resourceType,
        path: !code ? "code" : "performedDateTime",
        reason: !code ? "Procedure missing code; skipped" : "Procedure missing valid performed date; skipped",
        summary: summarizeResource(res),
      });
      continue;
    }

    mappedEntries.add(e.entryIndex);
    checkResourceNarrative(res, e.entryIndex, clinicalUnmapped, structuralIgnored);
    recordStructuralMeta(res, e.entryIndex, structuralIgnored);
    markSupportingRefs(res, refMap, mappedEntries, clinicalUnmapped, structuralIgnored);

    const status =
      typeof res.status === "string" && VALID_PROC_STATUS.has(res.status as ProcedureStatus)
        ? (res.status as ProcedureStatus)
        : "completed";
    procedures.push({ code, date, status });
  }

  // 10. Observations (`results`, `vitalSigns`, `socialHistory`, `pregnancy`)
  const results: ObservationEntry[] = [];
  const vitalSigns: ObservationEntry[] = [];
  const socialHistory: ObservationEntry[] = [];
  const pregnancy: ObservationEntry[] = [];

  const obsBucketInfo = {
    results: { arr: results, cap: CAPS.results, sectionCode: SECTION_LOINC.results, allowCategory: true },
    vitalSigns: { arr: vitalSigns, cap: CAPS.vitalSigns, sectionCode: SECTION_LOINC.vitalSigns, allowCategory: false },
    socialHistory: { arr: socialHistory, cap: CAPS.socialHistory, sectionCode: SECTION_LOINC.socialHistory, allowCategory: false },
    pregnancy: { arr: pregnancy, cap: CAPS.pregnancy, sectionCode: SECTION_LOINC.pregnancy, allowCategory: false },
  } as const;

  // Preserve section ordering across the 4 Observation sections, then remaining Observations
  const seenObs = new Set<number>();
  const orderedObs: IndexedBundleEntry[] = [];
  for (const secCode of [
    SECTION_LOINC.results,
    SECTION_LOINC.vitalSigns,
    SECTION_LOINC.socialHistory,
    SECTION_LOINC.pregnancy,
  ]) {
    for (const idx of sectionOrderedIndices.get(secCode) ?? []) {
      const e = refMap.entries.find((x) => x.entryIndex === idx);
      if (e && e.resourceType === "Observation" && !seenObs.has(e.entryIndex)) {
        seenObs.add(e.entryIndex);
        orderedObs.push(e);
      }
    }
  }
  for (const e of refMap.entries) {
    if (e.resourceType === "Observation" && !seenObs.has(e.entryIndex)) {
      seenObs.add(e.entryIndex);
      orderedObs.push(e);
    }
  }

  for (const e of orderedObs) {
    const res = e.resource;
    const bucketKey = classifyObservationSection(res, entrySectionLoinc.get(e.entryIndex));
    const bucket = obsBucketInfo[bucketKey];

    if (bucket.arr.length >= bucket.cap) {
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: e.resourceType,
        reason: `Exceeded ips-full maximum of ${bucket.cap} entries in ${bucketKey}`,
        summary: summarizeResource(res),
      });
      continue;
    }

    const code = extractIpsConcept(res.code);
    if (!code) {
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: e.resourceType,
        path: "code",
        reason: "Observation missing code; skipped",
        summary: summarizeResource(res),
      });
      continue;
    }

    let date = normalizeFhirDate(
      res.effectiveDateTime ??
        (isRecord(res.effectivePeriod) ? res.effectivePeriod.start : undefined) ??
        res.effectiveInstant ??
        res.issued,
      { stripMidnightUtc: true },
    );
    if (!date) {
      date = summaryDate;
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: e.resourceType,
        path: "effectiveDateTime",
        reason: "Observation missing effective date; defaulted to summary date",
        summary: summarizeResource(res),
      });
    }

    mappedEntries.add(e.entryIndex);
    checkResourceNarrative(res, e.entryIndex, clinicalUnmapped, structuralIgnored);
    recordStructuralMeta(res, e.entryIndex, structuralIgnored);
    markSupportingRefs(res, refMap, mappedEntries, clinicalUnmapped, structuralIgnored);

    const obs: ObservationEntry = { code, date };
    const vq = extractQuantity(res.valueQuantity);
    if (vq) {
      obs.valueQuantity = vq;
    } else if (res.valueCodeableConcept) {
      const vcc = extractIpsConcept(res.valueCodeableConcept);
      if (vcc) obs.valueCodeableConcept = vcc;
    } else if (typeof res.valueString === "string") {
      const vs = sanitizeText(res.valueString, { maxBytes: 512 });
      if (vs) obs.valueString = vs;
    } else if (typeof res.valueBoolean === "boolean") {
      obs.valueString = String(res.valueBoolean);
    } else if (typeof res.valueInteger === "number" && Number.isFinite(res.valueInteger)) {
      obs.valueString = String(res.valueInteger);
    } else if (Array.isArray(res.component) && res.component.length > 0) {
      const flattened = formatComponentsToString(res.component);
      if (flattened) {
        obs.valueString = flattened;
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: e.resourceType,
          path: "component",
          reason: "Multi-component Observation flattened to valueString",
          summary: `${codeableConceptLabel(res.code) ?? "Observation"}: ${flattened}`,
        });
      }
    }

    const interp = extractInterpretation(res.interpretation);
    if (interp) obs.interpretation = interp;

    if (bucket.allowCategory) {
      const cat = extractResultCategory(res.category);
      if (cat) obs.category = cat;
    }

    bucket.arr.push(obs);
  }

  // 11. Medical Devices (`DeviceUseStatement` + referenced `Device`, plus any standalone `Device`)
  const devices: MedicalDevice[] = [];
  for (const e of orderedEntriesFor(SECTION_LOINC.devices, (x) => x.resourceType === "DeviceUseStatement")) {
    const res = e.resource;
    if (devices.length >= CAPS.devices) {
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: e.resourceType,
        reason: `Exceeded ips-full maximum of ${CAPS.devices} devices`,
        summary: summarizeResource(res),
      });
      continue;
    }
    const devEntry = refMap.resolve(res.device, res);
    let code: CodeableConcept | undefined;
    if (devEntry && devEntry.resourceType === "Device") {
      if (devEntry.entryIndex >= 0) {
        mappedEntries.add(devEntry.entryIndex);
        checkResourceNarrative(devEntry.resource, devEntry.entryIndex, clinicalUnmapped, structuralIgnored);
        recordStructuralMeta(devEntry.resource, devEntry.entryIndex, structuralIgnored);
        markSupportingRefs(devEntry.resource, refMap, mappedEntries, clinicalUnmapped, structuralIgnored);
      }
      code = extractIpsConcept(devEntry.resource.type);
      if (!code && Array.isArray(devEntry.resource.deviceName) && isRecord(devEntry.resource.deviceName[0])) {
        const dn = sanitizeText(devEntry.resource.deviceName[0].name, { maxBytes: 512 });
        if (dn) code = { text: dn };
      }
    } else if (isRecord(res.device)) {
      const disp = sanitizeText(res.device.display, { maxBytes: 512 });
      if (disp) code = { text: disp };
    }
    if (!code) {
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: e.resourceType,
        path: "device",
        reason: "DeviceUseStatement missing resolvable Device.type; skipped",
        summary: summarizeResource(res),
      });
      continue;
    }

    mappedEntries.add(e.entryIndex);
    checkResourceNarrative(res, e.entryIndex, clinicalUnmapped, structuralIgnored);
    recordStructuralMeta(res, e.entryIndex, structuralIgnored);
    markSupportingRefs(res, refMap, mappedEntries, clinicalUnmapped, structuralIgnored);

    const status =
      typeof res.status === "string" && VALID_DEVICE_STATUS.has(res.status as DeviceStatus)
        ? (res.status as DeviceStatus)
        : "active";
    const start = normalizeFhirDate(
      (isRecord(res.timingPeriod) ? res.timingPeriod.start : undefined) ??
        res.timingDateTime ??
        res.recordedOn,
      { stripMidnightUtc: true },
    );
    devices.push({ code, status, ...(start ? { start } : {}) });
  }

  for (const e of refMap.entries) {
    if (e.resourceType !== "Device" || mappedEntries.has(e.entryIndex)) continue;
    if (devices.length >= CAPS.devices) {
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: e.resourceType,
        reason: `Exceeded ips-full maximum of ${CAPS.devices} devices`,
        summary: summarizeResource(e.resource),
      });
      continue;
    }
    let code = extractIpsConcept(e.resource.type);
    if (!code && Array.isArray(e.resource.deviceName) && isRecord(e.resource.deviceName[0])) {
      const dn = sanitizeText(e.resource.deviceName[0].name, { maxBytes: 512 });
      if (dn) code = { text: dn };
    }
    if (!code) continue;
    mappedEntries.add(e.entryIndex);
    checkResourceNarrative(e.resource, e.entryIndex, clinicalUnmapped, structuralIgnored);
    recordStructuralMeta(e.resource, e.entryIndex, structuralIgnored);
    devices.push({ code, status: "active" });
  }

  // 12. Advance Directives (`Consent`)
  const advanceDirectives: AdvanceDirective[] = [];
  for (const e of orderedEntriesFor(SECTION_LOINC.advanceDirectives, (x) => x.resourceType === "Consent")) {
    const res = e.resource;
    if (advanceDirectives.length >= CAPS.advanceDirectives) {
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: e.resourceType,
        reason: `Exceeded ips-full maximum of ${CAPS.advanceDirectives} advance directives`,
        summary: summarizeResource(res),
      });
      continue;
    }
    const code =
      (Array.isArray(res.category) ? extractIpsConcept(res.category[0]) : undefined) ??
      extractIpsConcept(res.scope) ?? { text: "Advance Directive" };

    mappedEntries.add(e.entryIndex);
    checkResourceNarrative(res, e.entryIndex, clinicalUnmapped, structuralIgnored);
    recordStructuralMeta(res, e.entryIndex, structuralIgnored);
    markSupportingRefs(res, refMap, mappedEntries, clinicalUnmapped, structuralIgnored);

    const status =
      typeof res.status === "string" && VALID_CONSENT_STATUS.has(res.status as ConsentStatus)
        ? (res.status as ConsentStatus)
        : "active";
    const date = normalizeFhirDate(res.dateTime, { stripMidnightUtc: true });
    const note = sanitizeText(
      (isRecord(res.policyRule) ? res.policyRule.text : undefined) ??
        (isRecord(res.provision) ? res.provision.text : undefined),
      { maxBytes: 512 },
    );
    advanceDirectives.push({
      code,
      status,
      ...(date ? { date } : {}),
      ...(note ? { note } : {}),
    });
  }

  // 13. Alerts (`Flag`)
  const alerts: Alert[] = [];
  for (const e of orderedEntriesFor(SECTION_LOINC.alerts, (x) => x.resourceType === "Flag")) {
    const res = e.resource;
    if (alerts.length >= CAPS.alerts) {
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: e.resourceType,
        reason: `Exceeded ips-full maximum of ${CAPS.alerts} alerts`,
        summary: summarizeResource(res),
      });
      continue;
    }
    const code = extractIpsConcept(res.code);
    if (!code) {
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: e.resourceType,
        path: "code",
        reason: "Flag missing code; skipped",
        summary: summarizeResource(res),
      });
      continue;
    }

    mappedEntries.add(e.entryIndex);
    checkResourceNarrative(res, e.entryIndex, clinicalUnmapped, structuralIgnored);
    recordStructuralMeta(res, e.entryIndex, structuralIgnored);
    markSupportingRefs(res, refMap, mappedEntries, clinicalUnmapped, structuralIgnored);

    const status =
      typeof res.status === "string" && VALID_FLAG_STATUS.has(res.status as FlagStatus)
        ? (res.status as FlagStatus)
        : "active";
    const start = normalizeFhirDate(isRecord(res.period) ? res.period.start : undefined, {
      stripMidnightUtc: true,
    });
    alerts.push({ code, status, ...(start ? { start } : {}) });
  }

  // 14. Sweep any remaining unmapped entries in the Bundle
  for (const e of refMap.entries) {
    if (mappedEntries.has(e.entryIndex)) continue;
    // Skip entries already reported above due to cap/missing field
    const alreadyReported = clinicalUnmapped.some(
      (u) => u.entryIndex === e.entryIndex && u.path === undefined,
    );
    if (alreadyReported) continue;

    checkResourceNarrative(e.resource, e.entryIndex, clinicalUnmapped, structuralIgnored);
    clinicalUnmapped.push({
      entryIndex: e.entryIndex,
      resourceType: e.resourceType,
      reason: `Resource type ${e.resourceType} is not supported by ips-full compact model`,
      summary: summarizeResource(e.resource),
    });
  }

  const model: IpsClinicalModel = {
    patient: {
      family,
      given,
      birthDate,
      gender,
      ...(identifier ? { identifier } : {}),
    },
    author,
    ...(custodian ? { custodian } : {}),
    date: summaryDate,
    ...(problems.length > 0 ? { problems } : {}),
    ...(allergies.length > 0 ? { allergies } : {}),
    ...(medications.length > 0 ? { medications } : {}),
    ...(immunizations.length > 0 ? { immunizations } : {}),
    ...(procedures.length > 0 ? { procedures } : {}),
    ...(results.length > 0 ? { results } : {}),
    ...(vitalSigns.length > 0 ? { vitalSigns } : {}),
    ...(devices.length > 0 ? { devices } : {}),
    ...(socialHistory.length > 0 ? { socialHistory } : {}),
    ...(pregnancy.length > 0 ? { pregnancy } : {}),
    ...(advanceDirectives.length > 0 ? { advanceDirectives } : {}),
    ...(alerts.length > 0 ? { alerts } : {}),
  };

  return {
    codecName: "ips-full",
    igLabel: "HL7 FHIR R4 International Patient Summary (IPS 2.0.1)",
    model,
    clinicalUnmapped,
    structuralIgnored,
    sourceEntries,
    mappedEntries: mappedEntries.size,
  };
}

export const IPS_FROM_BUNDLE: FromBundleProcessor<IpsFullModel> = {
  codecName: "ips-full",
  igLabel: "HL7 FHIR R4 International Patient Summary (IPS 2.0.1)",
  canProject: canProjectIpsBundle,
  fromBundle,
};
