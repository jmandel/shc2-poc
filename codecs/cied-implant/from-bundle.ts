// Sender-side HL7 FHIR R4/R5 CIED Bundle -> closed `Shc2CiedImplantCardContents` projector.
//
// 100% browser-safe TypeScript: zero `node:*` imports, zero filesystem access, zero mutation of inputs.

import {
  buildBundleRefMap,
  checkExactStatus,
  checkPatientSafetyFields,
  checkResourceNarrative,
  checkResourceSubject,
  codeableConceptLabel,
  extractCodeableConcept,
  extractHumanName,
  extractIsoDate,
  hasCoding,
  isFhirBundle,
  isRecord,
  recordStructuralMeta,
  sanitizeText,
  summarizeResource,
  truncateUtf8,
  utf8ByteLength,
  validateQuantity,
  validateSinglePatientScope,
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
  LeadDeviceStatus,
  Shc2CiedImplantBattery,
  Shc2CiedImplantBundle,
  Shc2CiedImplantBundleEntry,
  Shc2CiedImplantCardContents,
  Shc2CiedImplantCodeableConcept,
  Shc2CiedImplantDeviceProperty,
  Shc2CiedImplantGenerator,
  Shc2CiedImplantIdentifier,
  Shc2CiedImplantLead,
  Shc2CiedImplantLeadMeasurement,
  Shc2CiedImplantMriComponent,
  Shc2CiedImplantMriSafety,
  Shc2CiedImplantOrganization,
  Shc2CiedImplantPacemakerDependence,
  Shc2CiedImplantPatient,
  Shc2CiedImplantPractitioner,
  Shc2CiedImplantQuantityComponent,
  Shc2CiedImplantSettings,
  Shc2CiedImplantSettingsComponent,
  Shc2CiedImplantUdiCarrier,
} from "./model.d.ts";

/** Canonical URL of the closed SHC2 CIED Implant Bundle profile that enables strict zero-loss projection opt-in. */
export const SHC2_CIED_IMPLANT_BUNDLE_PROFILE =
  "https://lab.smarthealth.cards/StructureDefinition/shc2-cied-implant-bundle";

const PROF_PATIENT = "https://lab.smarthealth.cards/StructureDefinition/shc2-cied-implant-patient";
const PROF_GENERATOR = "https://lab.smarthealth.cards/StructureDefinition/shc2-cied-implant-generator";
const PROF_LEAD = "https://lab.smarthealth.cards/StructureDefinition/shc2-cied-implant-lead";
const PROF_ORG = "https://lab.smarthealth.cards/StructureDefinition/shc2-cied-implant-organization";
const PROF_PRAC = "https://lab.smarthealth.cards/StructureDefinition/shc2-cied-implant-practitioner";
const PROF_MRI = "https://lab.smarthealth.cards/StructureDefinition/shc2-cied-implant-mri-safety";
const PROF_SETTINGS = "https://lab.smarthealth.cards/StructureDefinition/shc2-cied-implant-settings";
const PROF_PM_DEP = "https://lab.smarthealth.cards/StructureDefinition/shc2-cied-implant-pacemaker-dependence";
const PROF_BATTERY = "https://lab.smarthealth.cards/StructureDefinition/shc2-cied-implant-battery";
const PROF_LEAD_MEAS = "https://lab.smarthealth.cards/StructureDefinition/shc2-cied-implant-lead-measurement";

const SYS_SNOMED = "http://snomed.info/sct";
const SYS_MDC = "urn:iso:std:iso:11073:10101";
const SYS_CIED = "https://lab.smarthealth.cards/CodeSystem/cied-implant";
const SYS_UCUM = "http://unitsofmeasure.org";
const SYS_OBS_CAT = "http://terminology.hl7.org/CodeSystem/observation-category";
const SYS_CARDX_CIED = "http://hl7.org/fhir/uv/cardx-cied/CodeSystem/CardXCIED";

const MAX_LEADS = 6;
const MAX_LEAD_MEASUREMENTS = 6;

const VALID_GENDERS = new Set<AdministrativeGender>(["male", "female", "other", "unknown"]);
const VALID_LEAD_FHIR_STATUS = new Set<LeadDeviceStatus>(["active", "inactive", "unknown"]);

const CC_OPTS = {
  maxCodings: 4,
  maxSystem: 128,
  maxCode: 64,
  maxDisplay: 128,
  maxText: 240,
  stripControlChars: true,
} as const;

// Recognized CIED generator SNOMED CT codes
const GENERATOR_SNOMED_CODES = new Set([
  "14106009", // Cardiac pacemaker
  "72506001", // Implantable defibrillator
  "704707009", // CRT-D
  "704708004", // CRT-P
  "1204291003", // Leadless pacemaker
  "1236894001", // S-ICD
  "470646006", // Implantable cardiac monitor (ILR)
]);

// Recognized CIED lead SNOMED CT codes
const LEAD_SNOMED_CODES = new Set([
  "360129009", // Cardiac pacemaker lead
  "705939002", // Internal defibrillator electrode
]);

// CardX / ISO 11073-10101 MDC_IDC_ENUM_DEV_TYPE_* -> canonical SNOMED CT generator CodeableConcept
const MDC_DEV_TYPE_TO_SNOMED: Record<string, { code: string; display: string; text: string }> = {
  "753665": { code: "14106009", display: "Cardiac pacemaker", text: "Cardiac pacemaker" },
  "753666": {
    code: "72506001",
    display: "Implantable defibrillator",
    text: "Implantable cardioverter-defibrillator (ICD)",
  },
  "753667": {
    code: "704707009",
    display: "Cardiac resynchronization therapy implantable defibrillator",
    text: "Cardiac resynchronization therapy defibrillator (CRT-D)",
  },
  "753668": {
    code: "704708004",
    display: "Cardiac resynchronization therapy implantable pacemaker",
    text: "Cardiac resynchronization therapy pacemaker (CRT-P)",
  },
  "753669": {
    code: "470646006",
    display: "Implantable cardiac monitor",
    text: "Implantable loop recorder (ILR)",
  },
  "753670": {
    code: "1236894001",
    display: "Subcutaneous implantable cardioverter defibrillator",
    text: "Subcutaneous implantable cardioverter-defibrillator (S-ICD)",
  },
};

const CIED_OBS_CODES = new Set([
  "mri-safety-status",
  "pacemaker-dependent",
  "lead-channel-measurements",
  "730752", // MDC_IDC_SET_BRADY_MODE
  "721280", // MDC_IDC_MSMT_BATTERY_STATUS
  "IDCO", // CardX IDCO panel
]);

/** Optional projection settings for `fromBundle`. */
export interface CiedFromBundleOptions {
  /**
   * When `true` (or automatically when `Bundle.meta.profile` declares `SHC2_CIED_IMPLANT_BUNDLE_PROFILE`),
   * refuse with `FromBundleStrictError` if any clinical field, entry, extension, or contained
   * resource would be dropped or unmapped.
   */
  strict?: boolean;
}

/** Structured error thrown by `fromBundle` in strict mode when unmapped/unsupported content is present. */
export class FromBundleStrictError extends Error {
  readonly codecName = "cied-implant";
  readonly clinicalUnmapped: FromBundleUnmappedItem[];
  readonly sourceEntries: number;
  readonly mappedEntries: number;

  constructor(
    message: string,
    clinicalUnmapped: FromBundleUnmappedItem[],
    sourceEntries: number,
    mappedEntries: number,
  ) {
    super(message);
    this.name = "FromBundleStrictError";
    this.clinicalUnmapped = clinicalUnmapped;
    this.sourceEntries = sourceEntries;
    this.mappedEntries = mappedEntries;
  }
}

const FHIR_INSTANT_RE =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}:\d{2})$/;

function isValidFhirInstant(raw: unknown): raw is string {
  if (typeof raw !== "string" || raw.length < 20 || raw.length > 64) return false;
  const m = FHIR_INSTANT_RE.exec(raw);
  if (!m) return false;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const hh = Number(m[4]);
  const mm = Number(m[5]);
  const ss = Number(m[6]);
  if (y < 1900 || y > 2155 || mo < 1 || mo > 12 || hh > 23 || mm > 59 || ss > 59) return false;
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return false;
  const tz = m[8]!;
  if (tz !== "Z") {
    if (tz === "-00:00") return false;
    const sign = tz[0] === "-" ? -1 : 1;
    const oh = Number(tz.slice(1, 3));
    const om = Number(tz.slice(4, 6));
    const tot = sign * (oh * 60 + om);
    if (oh > 14 || om > 59 || (oh === 14 && om > 0) || tot < -720 || tot > 840) return false;
  }
  return true;
}

function declaresClosedCiedProfile(bundle: FhirResource): boolean {
  if (!isRecord(bundle.meta) || !Array.isArray(bundle.meta.profile)) return false;
  return bundle.meta.profile.some((p) => p === SHC2_CIED_IMPLANT_BUNDLE_PROFILE);
}

function hasProfileMatch(res: FhirResource, substr: string): boolean {
  if (!isRecord(res.meta) || !Array.isArray(res.meta.profile)) return false;
  return res.meta.profile.some((p) => typeof p === "string" && p.includes(substr));
}

/** Handles both FHIR R4 `Device.type` (single CodeableConcept) and FHIR R5 `Device.type` (CodeableConcept[]). */
function getDeviceTypeConcepts(res: FhirResource): FhirResource[] {
  if (Array.isArray(res.type)) {
    return res.type.filter(isRecord);
  }
  if (isRecord(res.type)) {
    return [res.type];
  }
  return [];
}

function deviceHasPropertyCode(res: FhirResource, system: string, code: string): boolean {
  if (!Array.isArray(res.property)) return false;
  return res.property.some((p) => isRecord(p) && hasCoding(p.type, [code], system));
}

function findDeviceProperty(res: FhirResource, system: string, code: string): FhirResource | undefined {
  if (!Array.isArray(res.property)) return undefined;
  for (const p of res.property) {
    if (isRecord(p) && hasCoding(p.type, [code], system)) {
      return p;
    }
  }
  return undefined;
}

function isLeadDevice(res: FhirResource): boolean {
  if (res.resourceType !== "Device") return false;
  if (hasProfileMatch(res, "shc2-cied-implant-lead") || hasProfileMatch(res, "cied-device-lead")) {
    return true;
  }
  if (deviceHasPropertyCode(res, SYS_MDC, "720966")) return true; // MDC_IDC_LEAD_LOCATION
  if (deviceHasPropertyCode(res, SYS_MDC, "720970")) return true; // MDC_IDC_LEAD_CONNECTION_STATUS
  if (deviceHasPropertyCode(res, SYS_MDC, "720964")) return true; // MDC_IDC_LEAD_IMPLANT_DT
  const types = getDeviceTypeConcepts(res);
  if (types.some((t) => hasCoding(t, LEAD_SNOMED_CODES, SYS_SNOMED))) return true;
  // R5 CardX lead without type/property: has parent referencing a Device
  if (isRecord(res.parent) && typeof res.parent.reference === "string" && res.parent.reference.trim()) {
    return true;
  }
  return false;
}

function isGeneratorDevice(res: FhirResource): boolean {
  if (res.resourceType !== "Device") return false;
  if (isLeadDevice(res)) return false;
  if (hasProfileMatch(res, "shc2-cied-implant-generator")) return true;
  if (
    hasProfileMatch(res, "cardx-cied/StructureDefinition/cied-device") &&
    !hasProfileMatch(res, "cied-device-lead") &&
    !hasProfileMatch(res, "cied-monitor")
  ) {
    return true;
  }
  if (deviceHasPropertyCode(res, SYS_MDC, "720901")) return true; // MDC_IDC_DEV_IMPLANT_DT
  if (deviceHasPropertyCode(res, SYS_CIED, "mri-safety-status")) return true;
  const types = getDeviceTypeConcepts(res);
  for (const t of types) {
    if (hasCoding(t, GENERATOR_SNOMED_CODES, SYS_SNOMED)) return true;
    if (hasCoding(t, Object.keys(MDC_DEV_TYPE_TO_SNOMED), SYS_MDC)) return true;
  }
  return false;
}

function extractIdentifier(raw: unknown): Shc2CiedImplantIdentifier | undefined {
  if (!isRecord(raw)) return undefined;
  const value = sanitizeText(raw.value, { maxBytes: 128, stripControlChars: true });
  if (!value) return undefined;
  const system = sanitizeText(raw.system, { maxBytes: 128, stripControlChars: true });
  return { ...(system ? { system } : {}), value };
}

function ccKey(cc: Shc2CiedImplantCodeableConcept): string {
  const codings = (cc.coding ?? []).map((c) => `${c.system ?? ""}|${c.code ?? ""}|${c.display ?? ""}`);
  return `${codings.join(";")}|${cc.text ?? ""}`;
}

function chamberCanonicalKey(cc: Shc2CiedImplantCodeableConcept): string {
  if (hasCoding(cc, ["753859"], SYS_MDC)) return "builtin:RA";
  if (hasCoding(cc, ["753860"], SYS_MDC)) return "builtin:RV";
  if (hasCoding(cc, ["753858"], SYS_MDC)) return "builtin:LV";
  if (hasCoding(cc, ["chamber-his-bundle"], SYS_CIED)) return "builtin:HIS";
  if (hasCoding(cc, ["chamber-lbbap"], SYS_CIED)) return "builtin:LBBAP";
  if (hasCoding(cc, ["chamber-subcutaneous"], SYS_CIED)) return "builtin:SUBQ";
  return `custom:${ccKey(cc)}`;
}

function mriStatusCanonicalKey(cc: Shc2CiedImplantCodeableConcept): string {
  if (hasCoding(cc, ["mr-conditional"], SYS_CIED)) return "builtin:mr-conditional";
  if (hasCoding(cc, ["mr-unsafe"], SYS_CIED)) return "builtin:mr-unsafe";
  if (hasCoding(cc, ["mr-safe"], SYS_CIED)) return "builtin:mr-safe";
  if (hasCoding(cc, ["mri-safety-unknown"], SYS_CIED)) return "builtin:mri-safety-unknown";
  return `custom:${ccKey(cc)}`;
}

function deriveLeadFhirStatus(leadStatusCc: Shc2CiedImplantCodeableConcept): LeadDeviceStatus {
  if (hasCoding(leadStatusCc, ["753985"], SYS_MDC)) return "active";
  if (
    hasCoding(leadStatusCc, ["753986"], SYS_MDC) ||
    hasCoding(leadStatusCc, ["lead-status-capped", "lead-status-extracted"], SYS_CIED)
  ) {
    return "inactive";
  }
  return "unknown";
}

function makeChamberCc(code: "RA" | "RV" | "LV"): Shc2CiedImplantCodeableConcept {
  if (code === "RA") {
    return {
      coding: [{ system: SYS_MDC, code: "753859", display: "MDC_IDC_ENUM_LEAD_LOCATION_CHAMBER_RA" }],
      text: "Right atrium (RA)",
    };
  }
  if (code === "RV") {
    return {
      coding: [{ system: SYS_MDC, code: "753860", display: "MDC_IDC_ENUM_LEAD_LOCATION_CHAMBER_RV" }],
      text: "Right ventricle (RV)",
    };
  }
  return {
    coding: [{ system: SYS_MDC, code: "753858", display: "MDC_IDC_ENUM_LEAD_LOCATION_CHAMBER_LV" }],
    text: "Left ventricle / coronary sinus (LV)",
  };
}

function leadMdcCodesForChamber(
  chamberCc: Shc2CiedImplantCodeableConcept,
): {
  imp: [string, string];
  thr: [string, string];
  sns: [string, string];
} {
  const key = chamberCanonicalKey(chamberCc);
  if (key === "builtin:RA") {
    return {
      imp: ["722432", "MDC_IDC_MSMT_LEADCHNL_RA_IMPEDANCE_VALUE"],
      thr: ["722176", "MDC_IDC_MSMT_LEADCHNL_RA_PACING_THRESHOLD_AMPLITUDE"],
      sns: ["722051", "MDC_IDC_MSMT_LEADCHNL_RA_SENSING_INTR_AMPL_MEAN"],
    };
  }
  if (key === "builtin:RV") {
    return {
      imp: ["722433", "MDC_IDC_MSMT_LEADCHNL_RV_IMPEDANCE_VALUE"],
      thr: ["722177", "MDC_IDC_MSMT_LEADCHNL_RV_PACING_THRESHOLD_AMPLITUDE"],
      sns: ["722055", "MDC_IDC_MSMT_LEADCHNL_RV_SENSING_INTR_AMPL_MEAN"],
    };
  }
  if (key === "builtin:LV") {
    return {
      imp: ["722435", "MDC_IDC_MSMT_LEADCHNL_LV_IMPEDANCE_VALUE"],
      thr: ["722179", "MDC_IDC_MSMT_LEADCHNL_LV_PACING_THRESHOLD_AMPLITUDE"],
      sns: ["722063", "MDC_IDC_MSMT_LEADCHNL_LV_SENSING_INTR_AMPL_MEAN"],
    };
  }
  return {
    imp: ["722436", "MDC_IDC_MSMT_LEADCHNL_MIXED_IMPEDANCE_VALUE"],
    thr: ["722180", "MDC_IDC_MSMT_LEADCHNL_MIXED_PACING_THRESHOLD_AMPLITUDE"],
    sns: ["722067", "MDC_IDC_MSMT_LEADCHNL_MIXED_SENSING_INTR_AMPL_MEAN"],
  };
}

function roundToTenths(v: number): number {
  return Math.round(v * 10) / 10;
}

function isExactTenths(v: number): boolean {
  return Math.abs(v * 10 - Math.round(v * 10)) < 1e-9;
}

function extractDeviceExtra(
  res: FhirResource,
  entryIndex: number,
  strict: boolean,
  clinicalUnmapped: FromBundleUnmappedItem[],
): {
  udiCarrier?: Shc2CiedImplantUdiCarrier[];
  distinctIdentifier?: string;
  manufactureDate?: string;
  expirationDate?: string;
  lotNumber?: string;
} {
  const out: {
    udiCarrier?: Shc2CiedImplantUdiCarrier[];
    distinctIdentifier?: string;
    manufactureDate?: string;
    expirationDate?: string;
    lotNumber?: string;
  } = {};

  if (Array.isArray(res.udiCarrier) && res.udiCarrier.length > 0) {
    if (res.udiCarrier.length > 1) {
      clinicalUnmapped.push({
        entryIndex,
        resourceType: "Device",
        path: "udiCarrier",
        reason: `Device.udiCarrier has ${res.udiCarrier.length} entries; cied-implant carries first entry only`,
      });
    }
    const u0 = res.udiCarrier[0];
    if (isRecord(u0)) {
      const di = sanitizeText(u0.deviceIdentifier, { maxBytes: 48, stripControlChars: true });
      const hrf = sanitizeText(u0.carrierHRF, { maxBytes: 128, stripControlChars: true });
      if (di) {
        out.udiCarrier = [{ deviceIdentifier: di, ...(hrf ? { carrierHRF: hrf } : {}) }];
      } else if (hrf) {
        clinicalUnmapped.push({
          entryIndex,
          resourceType: "Device",
          path: "udiCarrier[0]",
          reason: "Device.udiCarrier missing required deviceIdentifier (cannot carry carrierHRF alone in cied-implant)",
        });
      }
      for (const uk of Object.keys(u0)) {
        if (uk !== "deviceIdentifier" && uk !== "carrierHRF") {
          clinicalUnmapped.push({
            entryIndex,
            resourceType: "Device",
            path: `udiCarrier[0].${uk}`,
            reason: `Device.udiCarrier.${uk} not carried by cied-implant compact model`,
          });
        }
      }
    }
  }

  if (typeof res.distinctIdentifier === "string") {
    const did = sanitizeText(res.distinctIdentifier, { maxBytes: 64, stripControlChars: true });
    if (did) out.distinctIdentifier = did;
  }
  if (typeof res.manufactureDate === "string") {
    const md = extractIsoDate(res.manufactureDate, 1900, 2155);
    if (md) {
      out.manufactureDate = md;
      if (strict && res.manufactureDate.trim() !== md) {
        clinicalUnmapped.push({
          entryIndex,
          resourceType: "Device",
          path: "manufactureDate",
          reason: "Device.manufactureDate must be YYYY-MM-DD in closed SHC2 CIED profile",
        });
      }
    } else {
      clinicalUnmapped.push({
        entryIndex,
        resourceType: "Device",
        path: "manufactureDate",
        reason: "Device.manufactureDate outside YYYY-MM-DD (1900..2155) range",
      });
    }
  }
  if (typeof res.expirationDate === "string") {
    const ed = extractIsoDate(res.expirationDate, 1900, 2155);
    if (ed) {
      out.expirationDate = ed;
      if (strict && res.expirationDate.trim() !== ed) {
        clinicalUnmapped.push({
          entryIndex,
          resourceType: "Device",
          path: "expirationDate",
          reason: "Device.expirationDate must be YYYY-MM-DD in closed SHC2 CIED profile",
        });
      }
    } else {
      clinicalUnmapped.push({
        entryIndex,
        resourceType: "Device",
        path: "expirationDate",
        reason: "Device.expirationDate outside YYYY-MM-DD (1900..2155) range",
      });
    }
  }
  if (typeof res.lotNumber === "string") {
    const lot = sanitizeText(res.lotNumber, { maxBytes: 48, stripControlChars: true });
    if (lot) out.lotNumber = lot;
  }

  return out;
}

/** Validates R5 DeviceAssociation subjects in addition to R4 single-patient scope. */
function checkDeviceAssociationScope(
  refMap: BundleRefMap,
  primaryPatient: IndexedBundleEntry | undefined,
): { ok: true } | { ok: false; reason: string } {
  for (const e of refMap.entries) {
    if (e.resourceType !== "DeviceAssociation") continue;
    const subj = e.resource.subject;
    if (!isRecord(subj)) continue;
    const resolved = refMap.resolve(subj, e.resource);
    if (resolved) {
      if (resolved.resourceType !== "Patient") {
        return { ok: false, reason: `DeviceAssociation[${e.entryIndex}].subject references non-Patient ${resolved.resourceType}` };
      }
      if (primaryPatient && resolved.entryIndex !== primaryPatient.entryIndex) {
        return { ok: false, reason: "Multi-patient Bundle: DeviceAssociation references a different Patient" };
      }
    } else if (primaryPatient && typeof subj.reference === "string" && subj.reference.trim()) {
      return {
        ok: false,
        reason: `DeviceAssociation[${e.entryIndex}].subject "${subj.reference}" does not match bundled Patient`,
      };
    }
  }
  return { ok: true };
}

export function canProject(bundle: unknown): number {
  if (!isFhirBundle(bundle) || !Array.isArray(bundle.entry) || bundle.entry.length === 0) {
    return 0;
  }
  const refMap = buildBundleRefMap(bundle);
  const scope = validateSinglePatientScope(refMap);
  if (!scope.ok) return 0;
  const daScope = checkDeviceAssociationScope(refMap, scope.primaryPatient);
  if (!daScope.ok) return 0;

  let generatorCount = 0;
  let leadCount = 0;
  let ciedObsCount = 0;
  let hasIpsComp = false;
  let otherClinical = 0;

  for (const e of refMap.entries) {
    const res = e.resource;
    if (e.resourceType === "Composition" && hasCoding(res.type, ["60591-5"])) {
      hasIpsComp = true;
    } else if (e.resourceType === "Device") {
      if (isGeneratorDevice(res)) generatorCount++;
      else if (isLeadDevice(res)) leadCount++;
      else otherClinical++;
    } else if (e.resourceType === "Observation") {
      if (
        hasCoding(res.code, CIED_OBS_CODES) ||
        hasProfileMatch(res, "shc2-cied-implant-") ||
        hasProfileMatch(res, "IdcoObservation")
      ) {
        ciedObsCount++;
      } else {
        otherClinical++;
      }
    } else if (
      e.resourceType !== "Patient" &&
      e.resourceType !== "Organization" &&
      e.resourceType !== "Practitioner"
    ) {
      otherClinical++;
    }
  }

  if (generatorCount === 0 && ciedObsCount === 0) return 0;
  if (hasIpsComp) return 15;
  if (declaresClosedCiedProfile(bundle) && generatorCount === 1 && otherClinical === 0) return 100;
  if (generatorCount === 1 && ciedObsCount > 0 && otherClinical === 0) return 95;
  if (generatorCount >= 1 && (ciedObsCount > 0 || leadCount > 0)) return 85;
  if (generatorCount >= 1) return 70;
  return 60;
}

const STRICT_ALLOWED_FIELDS: Record<string, ReadonlySet<string>> = {
  Patient: new Set(["resourceType", "id", "meta", "identifier", "name", "gender", "birthDate"]),
  Organization: new Set(["resourceType", "id", "meta", "active", "name"]),
  Practitioner: new Set(["resourceType", "id", "meta", "name", "telecom"]),
  Device_Generator: new Set([
    "resourceType",
    "id",
    "meta",
    "udiCarrier",
    "status",
    "distinctIdentifier",
    "manufacturer",
    "manufactureDate",
    "expirationDate",
    "lotNumber",
    "serialNumber",
    "modelNumber",
    "type",
    "property",
    "patient",
    "owner",
  ]),
  Device_Lead: new Set([
    "resourceType",
    "id",
    "meta",
    "udiCarrier",
    "status",
    "distinctIdentifier",
    "manufacturer",
    "manufactureDate",
    "expirationDate",
    "lotNumber",
    "serialNumber",
    "modelNumber",
    "type",
    "property",
    "patient",
    "parent",
  ]),
  Obs_Mri: new Set([
    "resourceType",
    "id",
    "meta",
    "status",
    "category",
    "code",
    "subject",
    "effectiveDateTime",
    "performer",
    "valueCodeableConcept",
    "note",
    "device",
    "component",
  ]),
  Obs_Settings: new Set([
    "resourceType",
    "id",
    "meta",
    "status",
    "category",
    "code",
    "subject",
    "effectiveDateTime",
    "performer",
    "valueCodeableConcept",
    "device",
    "component",
  ]),
  Obs_PmDep: new Set([
    "resourceType",
    "id",
    "meta",
    "status",
    "category",
    "code",
    "subject",
    "effectiveDateTime",
    "performer",
    "valueBoolean",
    "device",
  ]),
  Obs_Battery: new Set([
    "resourceType",
    "id",
    "meta",
    "status",
    "category",
    "code",
    "subject",
    "effectiveDateTime",
    "performer",
    "valueCodeableConcept",
    "device",
    "component",
  ]),
  Obs_LeadMeas: new Set([
    "resourceType",
    "id",
    "meta",
    "status",
    "category",
    "code",
    "subject",
    "effectiveDateTime",
    "performer",
    "bodySite",
    "device",
    "component",
  ]),
};

function auditStrictClosedProfile(
  bundle: FhirResource,
  refMap: BundleRefMap,
  clinicalUnmapped: FromBundleUnmappedItem[],
): void {
  if (bundle.type !== "collection") {
    clinicalUnmapped.push({
      resourceType: "Bundle",
      path: "type",
      reason: `Bundle.type is "${String(bundle.type ?? "missing")}" (expected "collection" in closed SHC2 CIED profile)`,
    });
  }

  const allowedBundleKeys = new Set([
    "resourceType",
    "id",
    "meta",
    "identifier",
    "type",
    "timestamp",
    "entry",
  ]);
  for (const k of Object.keys(bundle)) {
    if (!allowedBundleKeys.has(k)) {
      clinicalUnmapped.push({
        resourceType: "Bundle",
        path: k,
        reason: `Unsupported Bundle.${k} field in closed SHC2 CIED profile`,
      });
    }
  }
  if (isRecord(bundle.meta)) {
    for (const mk of Object.keys(bundle.meta)) {
      if (mk !== "profile") {
        clinicalUnmapped.push({
          resourceType: "Bundle",
          path: `meta.${mk}`,
          reason: `Unsupported Bundle.meta.${mk} field in closed SHC2 CIED profile`,
        });
      }
    }
  }
  if (bundle.timestamp !== undefined && !isValidFhirInstant(bundle.timestamp)) {
    clinicalUnmapped.push({
      resourceType: "Bundle",
      path: "timestamp",
      reason: "Bundle.timestamp is not a valid FHIR R4 instant in closed SHC2 CIED profile",
    });
  }

  const seenFullUrls = new Set<string>();
  const rawEntries = Array.isArray(bundle.entry) ? bundle.entry : [];
  for (let i = 0; i < rawEntries.length; i++) {
    const ent = rawEntries[i];
    if (!isRecord(ent)) continue;
    for (const ek of Object.keys(ent)) {
      if (ek !== "fullUrl" && ek !== "resource") {
        clinicalUnmapped.push({
          entryIndex: i,
          resourceType: "Bundle",
          path: `entry[${i}].${ek}`,
          reason: `Unsupported Bundle.entry.${ek} field in closed SHC2 CIED profile`,
        });
      }
    }
    if (typeof ent.fullUrl !== "string" || !ent.fullUrl.trim()) {
      clinicalUnmapped.push({
        entryIndex: i,
        resourceType: "Bundle",
        path: `entry[${i}].fullUrl`,
        reason: "Bundle.entry.fullUrl is required in closed SHC2 CIED profile",
      });
    } else if (seenFullUrls.has(ent.fullUrl)) {
      clinicalUnmapped.push({
        entryIndex: i,
        resourceType: "Bundle",
        path: `entry[${i}].fullUrl`,
        reason: `Duplicate Bundle.entry.fullUrl "${ent.fullUrl}" in closed SHC2 CIED profile`,
      });
    } else {
      seenFullUrls.add(ent.fullUrl);
    }
  }

  const walkNode = (node: unknown, entryIndex: number, resourceType: string, path: string): void => {
    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i++) {
        walkNode(node[i], entryIndex, resourceType, `${path}[${i}]`);
      }
      return;
    }
    if (!isRecord(node)) return;

    if (typeof node.reference === "string" && node.reference.trim()) {
      const resolved = refMap.resolve(node);
      if (!resolved || resolved.entryIndex < 0) {
        clinicalUnmapped.push({
          entryIndex,
          resourceType,
          path: path || "reference",
          reason: `Unresolved reference "${node.reference}" in closed SHC2 CIED profile`,
        });
      }
      for (const rk of Object.keys(node)) {
        if (rk !== "reference") {
          clinicalUnmapped.push({
            entryIndex,
            resourceType,
            path: path ? `${path}.${rk}` : rk,
            reason: `Unsupported Reference.${rk} field in closed SHC2 CIED profile`,
          });
        }
      }
    }

    for (const [k, v] of Object.entries(node)) {
      const childPath = path ? `${path}.${k}` : k;
      if (k === "modifierExtension") {
        clinicalUnmapped.push({
          entryIndex,
          resourceType,
          path: childPath,
          reason: `modifierExtension at ${resourceType}.${childPath} is forbidden in closed SHC2 CIED profile`,
        });
        continue;
      }
      if (k === "extension") {
        clinicalUnmapped.push({
          entryIndex,
          resourceType,
          path: childPath,
          reason: `extension at ${resourceType}.${childPath} is forbidden in closed SHC2 CIED profile`,
        });
        continue;
      }
      if (k.startsWith("_")) {
        clinicalUnmapped.push({
          entryIndex,
          resourceType,
          path: childPath,
          reason: `Primitive extension at ${resourceType}.${childPath} is forbidden in closed SHC2 CIED profile`,
        });
        continue;
      }
      walkNode(v, entryIndex, resourceType, childPath);
    }
  };

  for (const e of refMap.entries) {
    const res = e.resource;
    if (Array.isArray(res.contained) && res.contained.length > 0) {
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: e.resourceType,
        path: "contained",
        reason: "Contained resources are forbidden in closed SHC2 CIED profile",
      });
    }

    let keySet: ReadonlySet<string> | undefined = STRICT_ALLOWED_FIELDS[e.resourceType];
    if (e.resourceType === "Device") {
      keySet = isLeadDevice(res) ? STRICT_ALLOWED_FIELDS.Device_Lead : STRICT_ALLOWED_FIELDS.Device_Generator;
    } else if (e.resourceType === "Observation") {
      if (hasCoding(res.code, ["mri-safety-status"], SYS_CIED)) keySet = STRICT_ALLOWED_FIELDS.Obs_Mri;
      else if (hasCoding(res.code, ["730752"], SYS_MDC)) keySet = STRICT_ALLOWED_FIELDS.Obs_Settings;
      else if (hasCoding(res.code, ["pacemaker-dependent"], SYS_CIED)) keySet = STRICT_ALLOWED_FIELDS.Obs_PmDep;
      else if (hasCoding(res.code, ["721280"], SYS_MDC)) keySet = STRICT_ALLOWED_FIELDS.Obs_Battery;
      else if (hasCoding(res.code, ["lead-channel-measurements"], SYS_CIED)) {
        keySet = STRICT_ALLOWED_FIELDS.Obs_LeadMeas;
      }
    }

    if (keySet) {
      for (const k of Object.keys(res)) {
        if (!keySet.has(k) && k !== "contained") {
          clinicalUnmapped.push({
            entryIndex: e.entryIndex,
            resourceType: e.resourceType,
            path: k,
            reason: `Unsupported field ${e.resourceType}.${k} in closed SHC2 CIED profile`,
          });
        }
      }
    }

    if (isRecord(res.meta)) {
      for (const mk of Object.keys(res.meta)) {
        if (mk !== "profile") {
          clinicalUnmapped.push({
            entryIndex: e.entryIndex,
            resourceType: e.resourceType,
            path: `meta.${mk}`,
            reason: `Unsupported meta.${mk} field in closed SHC2 CIED profile`,
          });
        }
      }
    }

    if (e.resourceType === "Patient") {
      if (!Array.isArray(res.identifier) || res.identifier.length !== 1) {
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Patient",
          path: "identifier",
          reason: "Patient.identifier must have exactly 1 entry in closed SHC2 CIED profile",
        });
      }
      if (!Array.isArray(res.name) || res.name.length !== 1) {
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Patient",
          path: "name",
          reason: "Patient.name must have exactly 1 entry in closed SHC2 CIED profile",
        });
      } else if (isRecord(res.name[0]) && res.name[0].text !== undefined) {
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Patient",
          path: "name[0].text",
          reason: "Patient.name.text is forbidden in closed SHC2 CIED profile",
        });
      }
    }

    walkNode(res, e.entryIndex, e.resourceType, "");
  }
}

interface ExtractedLead {
  entryIndex: number;
  fhirStatus: LeadDeviceStatus;
  manufacturer: string;
  serialNumber: string;
  modelNumber: string;
  type: Shc2CiedImplantCodeableConcept;
  chamber: Shc2CiedImplantCodeableConcept;
  leadStatus: Shc2CiedImplantCodeableConcept;
  implantDate: string;
  polarity?: Shc2CiedImplantCodeableConcept;
  extra: ReturnType<typeof extractDeviceExtra>;
}

interface ExtractedLeadMeas {
  chamber: Shc2CiedImplantCodeableConcept;
  impedanceOhm?: number;
  thresholdV?: number;
  sensingMv?: number;
  sourceDate?: string;
}

interface ExtractedMriObsData {
  statusCc: Shc2CiedImplantCodeableConcept;
  effectiveDate?: string;
  note?: string;
  maxStaticFieldT?: number;
  wholeBodyAllowed?: boolean;
  maxWholeBodySar?: number;
  mriModeRequired?: boolean;
  abandonedLeadsPresent?: boolean;
}

interface ExtractedBatteryObsData {
  statusCc: Shc2CiedImplantCodeableConcept;
  effectiveDate: string;
  batteryPct?: number;
  batteryLongevityYr?: number;
  atrialBurdenPct?: number;
  shocksDelivered12m?: number;
}

export function fromBundle(
  bundle: unknown,
  opts?: CiedFromBundleOptions,
): FromBundleResult<Shc2CiedImplantCardContents> {
  if (!isFhirBundle(bundle)) {
    throw new Error("Input is not a FHIR Bundle");
  }

  const strict = opts?.strict === true || (opts?.strict !== false && declaresClosedCiedProfile(bundle));
  const refMap = buildBundleRefMap(bundle);
  const scope = validateSinglePatientScope(refMap);
  if (!scope.ok) {
    throw new Error(scope.reason);
  }
  const daScope = checkDeviceAssociationScope(refMap, scope.primaryPatient);
  if (!daScope.ok) {
    throw new Error(daScope.reason);
  }

  const sourceEntries = Array.isArray(bundle.entry) ? bundle.entry.length : 0;
  const clinicalUnmapped: FromBundleUnmappedItem[] = [];
  const structuralIgnored: FromBundleIgnoredItem[] = [];
  const mappedEntries = new Set<number>();

  // 0. Optional Bundle.identifier and Bundle.timestamp
  const bundleIdentifier = extractIdentifier(bundle.identifier);
  const bundleTimestamp = isValidFhirInstant(bundle.timestamp) ? bundle.timestamp : undefined;
  if (bundle.timestamp !== undefined && !bundleTimestamp) {
    clinicalUnmapped.push({
      resourceType: "Bundle",
      path: "timestamp",
      reason: "Bundle.timestamp is not a valid FHIR R4 instant; omitted",
    });
  }

  // 1. Collect R5 DeviceAssociation metadata by Device entryIndex (non-strict upstream CardX R5 support)
  const assocByDeviceIdx = new Map<
    number,
    { entryIndex: number; implantDate?: string; statusCode?: string }
  >();
  for (const e of refMap.entries) {
    if (e.resourceType !== "DeviceAssociation") continue;
    const res = e.resource;
    const devTarget = refMap.resolve(res.device, res);
    if (devTarget && devTarget.resourceType === "Device" && devTarget.entryIndex >= 0) {
      const periodStart = isRecord(res.period) ? extractIsoDate(res.period.start, 1900, 2155) : undefined;
      let statusCode: string | undefined;
      if (isRecord(res.status) && Array.isArray(res.status.coding)) {
        const c0 = res.status.coding[0];
        if (isRecord(c0) && typeof c0.code === "string") statusCode = c0.code;
      }
      assocByDeviceIdx.set(devTarget.entryIndex, {
        entryIndex: e.entryIndex,
        implantDate: periodStart,
        statusCode,
      });
    }
    checkResourceNarrative(res, e.entryIndex, clinicalUnmapped, structuralIgnored);
    clinicalUnmapped.push({
      entryIndex: e.entryIndex,
      resourceType: "DeviceAssociation",
      reason:
        "FHIR R5 DeviceAssociation is not part of the closed FHIR R4 cied-implant profile (implant date/status projected onto Device.property where available)",
      summary: summarizeResource(res),
    });
  }

  // 2. Patient (REQUIRED by cied-implant.wasm)
  const patEntry = scope.primaryPatient;
  if (!patEntry) {
    throw new Error("Bundle contains no Patient resource (required by cied-implant)");
  }
  const pRes = patEntry.resource;
  mappedEntries.add(patEntry.entryIndex);
  checkResourceNarrative(pRes, patEntry.entryIndex, clinicalUnmapped, structuralIgnored);
  recordStructuralMeta(pRes, patEntry.entryIndex, structuralIgnored);
  checkPatientSafetyFields(pRes, patEntry.entryIndex, "cied-implant", clinicalUnmapped);

  // Patient identifier (system + value required by US Core Patient & cied-implant.wasm)
  let patIdent: { system: string; value: string } | undefined;
  if (Array.isArray(pRes.identifier)) {
    for (let i = 0; i < pRes.identifier.length; i++) {
      const rawId = pRes.identifier[i];
      if (!isRecord(rawId)) continue;
      const sys = sanitizeText(rawId.system, { maxBytes: 128, stripControlChars: true });
      const val = sanitizeText(rawId.value, { maxBytes: 128, stripControlChars: true });
      if (sys && val) {
        if (!patIdent) {
          patIdent = { system: sys, value: val };
          for (const ik of Object.keys(rawId)) {
            if (ik !== "system" && ik !== "value") {
              clinicalUnmapped.push({
                entryIndex: patEntry.entryIndex,
                resourceType: "Patient",
                path: `identifier[${i}].${ik}`,
                reason: `Patient.identifier.${ik} not carried by cied-implant compact model`,
              });
            }
          }
        } else {
          clinicalUnmapped.push({
            entryIndex: patEntry.entryIndex,
            resourceType: "Patient",
            path: `identifier[${i}]`,
            reason: "Additional Patient.identifier not carried (cied-implant carries 1 identifier)",
          });
        }
      }
    }
  }
  if (!patIdent) {
    if (strict) {
      clinicalUnmapped.push({
        entryIndex: patEntry.entryIndex,
        resourceType: "Patient",
        path: "identifier",
        reason: "Patient.identifier with system and value is required in closed SHC2 CIED profile",
      });
    } else {
      throw new Error("Patient.identifier (system + value) is required by cied-implant");
    }
  }

  const hn = extractHumanName(pRes.name, { maxNameBytes: 64, maxGiven: 4, stripControlChars: true });
  if (!hn.family || !hn.given || hn.given.length === 0) {
    if (strict) {
      clinicalUnmapped.push({
        entryIndex: patEntry.entryIndex,
        resourceType: "Patient",
        path: "name",
        reason: "Patient.name requires family and 1..4 given names in closed SHC2 CIED profile",
      });
    } else {
      throw new Error("Patient.name (family + given) is required by cied-implant");
    }
  }
  const patGender =
    typeof pRes.gender === "string" && VALID_GENDERS.has(pRes.gender as AdministrativeGender)
      ? (pRes.gender as AdministrativeGender)
      : undefined;
  if (!patGender) {
    if (strict) {
      clinicalUnmapped.push({
        entryIndex: patEntry.entryIndex,
        resourceType: "Patient",
        path: "gender",
        reason: "Patient.gender is required in closed SHC2 CIED profile",
      });
    } else {
      throw new Error("Patient.gender is required by cied-implant");
    }
  }
  const patBirthDate = extractIsoDate(pRes.birthDate, 1900, 2155);
  if (!patBirthDate) {
    if (strict) {
      clinicalUnmapped.push({
        entryIndex: patEntry.entryIndex,
        resourceType: "Patient",
        path: "birthDate",
        reason: "Patient.birthDate (YYYY-MM-DD in 1900..2155) is required in closed SHC2 CIED profile",
      });
    } else {
      throw new Error("Patient.birthDate (YYYY-MM-DD) is required by cied-implant");
    }
  }

  // Record unmapped Patient fields (telecom, address, etc.)
  for (const pk of Object.keys(pRes)) {
    if (
      !STRICT_ALLOWED_FIELDS.Patient!.has(pk) &&
      pk !== "text" &&
      pk !== "deceasedBoolean" &&
      pk !== "deceasedDateTime" &&
      pk !== "active"
    ) {
      clinicalUnmapped.push({
        entryIndex: patEntry.entryIndex,
        resourceType: "Patient",
        path: pk,
        reason: `Patient.${pk} not carried by cied-implant compact model`,
      });
    }
  }

  // 3. Identify Generator Device & Lead Devices
  const generatorEntries: IndexedBundleEntry[] = [];
  const leadEntries: IndexedBundleEntry[] = [];
  for (const e of refMap.entries) {
    if (e.resourceType !== "Device") continue;
    if (isGeneratorDevice(e.resource)) generatorEntries.push(e);
    else if (isLeadDevice(e.resource)) leadEntries.push(e);
  }
  if (generatorEntries.length === 0) {
    throw new Error("Bundle contains no CIED Pulse Generator Device for cied-implant");
  }
  if (generatorEntries.length > 1) {
    for (let i = 1; i < generatorEntries.length; i++) {
      clinicalUnmapped.push({
        entryIndex: generatorEntries[i]!.entryIndex,
        resourceType: "Device",
        reason: "Additional Pulse Generator Device ignored (cied-implant carries 1 generator)",
        summary: summarizeResource(generatorEntries[i]!.resource),
      });
    }
  }

  const genEntry = generatorEntries[0]!;
  const genRes = genEntry.resource;
  mappedEntries.add(genEntry.entryIndex);
  checkResourceNarrative(genRes, genEntry.entryIndex, clinicalUnmapped, structuralIgnored);
  recordStructuralMeta(genRes, genEntry.entryIndex, structuralIgnored);

  // Check generator status (R4 closed requires status === "active"; R5 CardX omits status on Device)
  if (genRes.status !== undefined) {
    checkExactStatus(genRes, genEntry.entryIndex, "status", "active", "cied-implant", clinicalUnmapped);
  } else if (strict) {
    clinicalUnmapped.push({
      entryIndex: genEntry.entryIndex,
      resourceType: "Device",
      path: "status",
      reason: 'Generator Device.status is missing (expected "active" in closed SHC2 CIED profile)',
    });
  }

  // Check generator patient reference (R4 required; R5 uses DeviceAssociation)
  if (genRes.patient !== undefined) {
    checkResourceSubject(genRes, genEntry.entryIndex, refMap, scope, clinicalUnmapped);
  } else if (strict) {
    clinicalUnmapped.push({
      entryIndex: genEntry.entryIndex,
      resourceType: "Device",
      path: "patient",
      reason: "Generator Device.patient is required in closed SHC2 CIED profile",
    });
  }

  const genMfr = sanitizeText(genRes.manufacturer, { maxBytes: 64, stripControlChars: true });
  const genSerial = sanitizeText(genRes.serialNumber, { maxBytes: 48, stripControlChars: true });
  const genModel = sanitizeText(genRes.modelNumber, { maxBytes: 64, stripControlChars: true });
  if (!genMfr || !genSerial || !genModel) {
    throw new Error("Generator Device missing required manufacturer, serialNumber, or modelNumber");
  }
  const genExtra = extractDeviceExtra(genRes, genEntry.entryIndex, strict, clinicalUnmapped);

  // Generator Device.type (R4 CodeableConcept or R5 CodeableConcept[])
  const genTypeList = getDeviceTypeConcepts(genRes);
  if (genTypeList.length > 1) {
    clinicalUnmapped.push({
      entryIndex: genEntry.entryIndex,
      resourceType: "Device",
      path: "type",
      reason: `FHIR R5 Device.type has ${genTypeList.length} entries; cied-implant carries first entry only`,
    });
  }
  let genTypeCc: Shc2CiedImplantCodeableConcept | undefined;
  if (genTypeList.length > 0) {
    const rawType = genTypeList[0]!;
    // Map CardX MDC device type codes to canonical SNOMED CT in non-strict mode
    if (!strict) {
      for (const [mdcCode, snomedInfo] of Object.entries(MDC_DEV_TYPE_TO_SNOMED)) {
        if (hasCoding(rawType, [mdcCode], SYS_MDC)) {
          genTypeCc = {
            coding: [{ system: SYS_SNOMED, code: snomedInfo.code, display: snomedInfo.display }],
            text: snomedInfo.text,
          };
          break;
        }
      }
    }
    if (!genTypeCc) {
      genTypeCc = extractCodeableConcept(rawType, CC_OPTS);
    }
  }
  if (!genTypeCc) {
    if (strict) {
      clinicalUnmapped.push({
        entryIndex: genEntry.entryIndex,
        resourceType: "Device",
        path: "type",
        reason: "Generator Device.type is required in closed SHC2 CIED profile",
      });
      genTypeCc = { text: "CIED Pulse Generator" };
    } else {
      throw new Error("Generator Device.type is required by cied-implant");
    }
  }

  // Generator properties: implantDate, implantSite, mriSafety
  const genDateProp = findDeviceProperty(genRes, SYS_MDC, "720901");
  const genSiteProp = findDeviceProperty(genRes, SYS_SNOMED, "363698007");
  const genMriProp = findDeviceProperty(genRes, SYS_CIED, "mri-safety-status");

  let genImplantDate: string | undefined;
  if (genDateProp && Array.isArray(genDateProp.valueCode) && isRecord(genDateProp.valueCode[0])) {
    genImplantDate = extractIsoDate(genDateProp.valueCode[0].text, 1900, 2155);
  }
  if (!genImplantDate && !strict) {
    genImplantDate = assocByDeviceIdx.get(genEntry.entryIndex)?.implantDate;
  }
  if (!genImplantDate && !strict) {
    // Fallback to manufactureDate or Bundle.timestamp date only if logged honestly
    const fallbackDate =
      genExtra.manufactureDate ??
      (bundleTimestamp ? extractIsoDate(bundleTimestamp, 1900, 2155) : undefined);
    if (fallbackDate) {
      genImplantDate = fallbackDate;
      clinicalUnmapped.push({
        entryIndex: genEntry.entryIndex,
        resourceType: "Device",
        path: "property[implantDate]",
        reason: `Generator implant date absent in source; approximated using ${fallbackDate} to satisfy cied-implant required property`,
      });
    }
  }
  if (!genImplantDate) {
    if (strict) {
      clinicalUnmapped.push({
        entryIndex: genEntry.entryIndex,
        resourceType: "Device",
        path: "property[implantDate]",
        reason: "Generator Device missing required implant date property (MDC#720901, YYYY-MM-DD)",
      });
      throw new FromBundleStrictError(
        `Strict SHC2 CIED Implant projection refused (${clinicalUnmapped.length} unmapped item(s)): Generator Device missing required implant date property (MDC#720901)`,
        clinicalUnmapped,
        sourceEntries,
        mappedEntries.size,
      );
    }
    throw new Error("Generator Device missing valid implant date (YYYY-MM-DD)");
  }

  let genSiteCc: Shc2CiedImplantCodeableConcept | undefined;
  if (genSiteProp && Array.isArray(genSiteProp.valueCode) && isRecord(genSiteProp.valueCode[0])) {
    genSiteCc = extractCodeableConcept(genSiteProp.valueCode[0], CC_OPTS);
  }
  if (!genSiteCc) {
    if (strict) {
      clinicalUnmapped.push({
        entryIndex: genEntry.entryIndex,
        resourceType: "Device",
        path: "property[implantSite]",
        reason: "Generator implant site property (SCT#363698007) is required in closed SHC2 CIED profile",
      });
    } else {
      clinicalUnmapped.push({
        entryIndex: genEntry.entryIndex,
        resourceType: "Device",
        path: "property[implantSite]",
        reason: "Generator implant site not present in source; emitted as 'Unspecified implant site'",
      });
    }
    genSiteCc = { text: "Unspecified implant site" };
  }

  let genMriCc: Shc2CiedImplantCodeableConcept | undefined;
  if (genMriProp && Array.isArray(genMriProp.valueCode) && isRecord(genMriProp.valueCode[0])) {
    genMriCc = extractCodeableConcept(genMriProp.valueCode[0], CC_OPTS);
  }

  // Record any extra unmapped properties or fields on Generator Device
  if (Array.isArray(genRes.property)) {
    for (const p of genRes.property) {
      if (
        !isRecord(p) ||
        hasCoding(p.type, ["720901"], SYS_MDC) ||
        hasCoding(p.type, ["363698007"], SYS_SNOMED) ||
        hasCoding(p.type, ["mri-safety-status"], SYS_CIED)
      ) {
        continue;
      }
      clinicalUnmapped.push({
        entryIndex: genEntry.entryIndex,
        resourceType: "Device",
        path: "property",
        reason: "Unsupported Generator Device.property not carried by cied-implant compact model",
        summary: codeableConceptLabel(p.type),
      });
    }
  }
  for (const gk of Object.keys(genRes)) {
    if (!STRICT_ALLOWED_FIELDS.Device_Generator!.has(gk) && gk !== "text") {
      clinicalUnmapped.push({
        entryIndex: genEntry.entryIndex,
        resourceType: "Device",
        path: gk,
        reason: `Generator Device.${gk} not carried by cied-implant compact model`,
      });
    }
  }

  // 4. Optional Organization (implanting center)
  let orgName: string | undefined;
  const orgEntries = refMap.entries.filter((e) => e.resourceType === "Organization");
  const ownerOrgEntry = genRes.owner ? refMap.resolve(genRes.owner, genRes) : undefined;
  const chosenOrg =
    (ownerOrgEntry && ownerOrgEntry.resourceType === "Organization" ? ownerOrgEntry : undefined) ??
    (!strict ? orgEntries[0] : undefined);

  if (strict && orgEntries.length > 0 && !ownerOrgEntry) {
    clinicalUnmapped.push({
      entryIndex: genEntry.entryIndex,
      resourceType: "Device",
      path: "owner",
      reason: "Organization entry requires Generator Device.owner reference in closed SHC2 CIED profile",
    });
  }
  if (chosenOrg) {
    const oRes = chosenOrg.resource;
    const cleanedName = sanitizeText(oRes.name, { maxBytes: 96, stripControlChars: true });
    if (oRes.active === false) {
      clinicalUnmapped.push({
        entryIndex: chosenOrg.entryIndex,
        resourceType: "Organization",
        path: "active",
        reason: "Organization.active is false (cied-implant requires active: true); excluded",
      });
    } else if (!cleanedName) {
      clinicalUnmapped.push({
        entryIndex: chosenOrg.entryIndex,
        resourceType: "Organization",
        path: "name",
        reason: "Organization missing name; excluded",
      });
    } else {
      if (strict && oRes.active !== true) {
        clinicalUnmapped.push({
          entryIndex: chosenOrg.entryIndex,
          resourceType: "Organization",
          path: "active",
          reason: "Organization.active must be true in closed SHC2 CIED profile",
        });
      }
      orgName = cleanedName;
      mappedEntries.add(chosenOrg.entryIndex);
      checkResourceNarrative(oRes, chosenOrg.entryIndex, clinicalUnmapped, structuralIgnored);
      recordStructuralMeta(oRes, chosenOrg.entryIndex, structuralIgnored);
      for (const ok of Object.keys(oRes)) {
        if (!STRICT_ALLOWED_FIELDS.Organization!.has(ok) && ok !== "text") {
          clinicalUnmapped.push({
            entryIndex: chosenOrg.entryIndex,
            resourceType: "Organization",
            path: ok,
            reason: `Organization.${ok} not carried by cied-implant compact model`,
          });
        }
      }
    }
  }

  // 5. Optional Practitioner (electrophysiologist)
  let pracName: string | undefined;
  let pracPhone: string | undefined;
  const pracEntries = refMap.entries.filter((e) => e.resourceType === "Practitioner");
  if (pracEntries.length > 0) {
    const chosenPrac = pracEntries[0]!;
    const prRes = chosenPrac.resource;
    let displayName: string | undefined;
    if (Array.isArray(prRes.name) && prRes.name.length > 0 && isRecord(prRes.name[0])) {
      const n0 = prRes.name[0];
      if (typeof n0.text === "string") {
        displayName = sanitizeText(n0.text, { maxBytes: 64, stripControlChars: true });
      }
      if (!displayName && !strict) {
        const parts: string[] = [];
        if (Array.isArray(n0.prefix)) {
          for (const p of n0.prefix) if (typeof p === "string" && p.trim()) parts.push(p.trim());
        }
        if (Array.isArray(n0.given)) {
          for (const g of n0.given) if (typeof g === "string" && g.trim()) parts.push(g.trim());
        }
        if (typeof n0.family === "string" && n0.family.trim()) parts.push(n0.family.trim());
        if (Array.isArray(n0.suffix)) {
          for (const s of n0.suffix) if (typeof s === "string" && s.trim()) parts.push(s.trim());
        }
        displayName = sanitizeText(parts.join(" "), { maxBytes: 64, stripControlChars: true });
      }
      if (strict && (n0.family !== undefined || n0.given !== undefined || !displayName)) {
        clinicalUnmapped.push({
          entryIndex: chosenPrac.entryIndex,
          resourceType: "Practitioner",
          path: "name[0]",
          reason: "Practitioner.name must carry text only in closed SHC2 CIED profile",
        });
      }
    }
    if (displayName) {
      pracName = displayName;
      mappedEntries.add(chosenPrac.entryIndex);
      checkResourceNarrative(prRes, chosenPrac.entryIndex, clinicalUnmapped, structuralIgnored);
      recordStructuralMeta(prRes, chosenPrac.entryIndex, structuralIgnored);

      if (Array.isArray(prRes.telecom)) {
        for (let i = 0; i < prRes.telecom.length; i++) {
          const tc = prRes.telecom[i];
          if (!isRecord(tc)) continue;
          if (!pracPhone && tc.system === "phone" && (tc.use === "work" || (!strict && !tc.use))) {
            const ph = sanitizeText(tc.value, { maxBytes: 32, stripControlChars: true });
            if (ph) {
              pracPhone = ph;
              continue;
            }
          }
          clinicalUnmapped.push({
            entryIndex: chosenPrac.entryIndex,
            resourceType: "Practitioner",
            path: `telecom[${i}]`,
            reason: "Practitioner.telecom entry not carried (cied-implant carries 1 work phone only)",
          });
        }
      }
      for (const pk of Object.keys(prRes)) {
        if (!STRICT_ALLOWED_FIELDS.Practitioner!.has(pk) && pk !== "text") {
          clinicalUnmapped.push({
            entryIndex: chosenPrac.entryIndex,
            resourceType: "Practitioner",
            path: pk,
            reason: `Practitioner.${pk} not carried by cied-implant compact model`,
          });
        }
      }
    }
  }

  // 6. Lead Devices (0..=6)
  const leads: ExtractedLead[] = [];
  for (const le of leadEntries) {
    if (leads.length >= MAX_LEADS) {
      clinicalUnmapped.push({
        entryIndex: le.entryIndex,
        resourceType: "Device",
        reason: `Lead Device exceeds cied-implant maximum of ${MAX_LEADS} leads; omitted`,
        summary: summarizeResource(le.resource),
      });
      continue;
    }
    const lRes = le.resource;
    if (lRes.status === "entered-in-error") {
      clinicalUnmapped.push({
        entryIndex: le.entryIndex,
        resourceType: "Device",
        path: "status",
        reason: 'Lead Device.status is "entered-in-error"; excluded',
        summary: summarizeResource(lRes),
      });
      continue;
    }
    if (lRes.patient !== undefined) {
      if (!checkResourceSubject(lRes, le.entryIndex, refMap, scope, clinicalUnmapped)) {
        continue;
      }
    } else if (strict) {
      clinicalUnmapped.push({
        entryIndex: le.entryIndex,
        resourceType: "Device",
        path: "patient",
        reason: "Lead Device.patient is required in closed SHC2 CIED profile",
      });
    }

    const lMfr = sanitizeText(lRes.manufacturer, { maxBytes: 64, stripControlChars: true });
    const lSerial = sanitizeText(lRes.serialNumber, { maxBytes: 48, stripControlChars: true });
    const lModel = sanitizeText(lRes.modelNumber, { maxBytes: 64, stripControlChars: true });
    if (!lMfr || !lSerial || !lModel) {
      clinicalUnmapped.push({
        entryIndex: le.entryIndex,
        resourceType: "Device",
        reason: "Lead Device missing required manufacturer, serialNumber, or modelNumber; excluded",
        summary: summarizeResource(lRes),
      });
      continue;
    }

    const lTypes = getDeviceTypeConcepts(lRes);
    let lTypeCc = lTypes.length > 0 ? extractCodeableConcept(lTypes[0], CC_OPTS) : undefined;
    if (!lTypeCc) {
      if (strict) {
        clinicalUnmapped.push({
          entryIndex: le.entryIndex,
          resourceType: "Device",
          path: "type",
          reason: "Lead Device.type is required in closed SHC2 CIED profile",
        });
      } else {
        clinicalUnmapped.push({
          entryIndex: le.entryIndex,
          resourceType: "Device",
          path: "type",
          reason: "Lead Device.type absent in source; emitted as 'Cardiac lead (unspecified type)'",
        });
      }
      lTypeCc = { text: "Cardiac lead (unspecified type)" };
    }

    const chProp = findDeviceProperty(lRes, SYS_MDC, "720966");
    const stProp = findDeviceProperty(lRes, SYS_MDC, "720970");
    const dtProp = findDeviceProperty(lRes, SYS_MDC, "720964");
    const polProp = findDeviceProperty(lRes, SYS_MDC, "720965");

    let chamberCc =
      chProp && Array.isArray(chProp.valueCode) ? extractCodeableConcept(chProp.valueCode[0], CC_OPTS) : undefined;
    if (!chamberCc) {
      if (strict) {
        clinicalUnmapped.push({
          entryIndex: le.entryIndex,
          resourceType: "Device",
          path: "property[chamber]",
          reason: "Lead chamber property (MDC#720966) is required in closed SHC2 CIED profile",
        });
      } else {
        clinicalUnmapped.push({
          entryIndex: le.entryIndex,
          resourceType: "Device",
          path: "property[chamber]",
          reason: "Lead chamber location absent in source; emitted as 'Unspecified chamber'",
        });
      }
      chamberCc = { text: "Unspecified chamber" };
    }

    const assoc = assocByDeviceIdx.get(le.entryIndex);
    let leadStatusCc =
      stProp && Array.isArray(stProp.valueCode) ? extractCodeableConcept(stProp.valueCode[0], CC_OPTS) : undefined;
    if (!leadStatusCc) {
      if (strict) {
        clinicalUnmapped.push({
          entryIndex: le.entryIndex,
          resourceType: "Device",
          path: "property[leadStatus]",
          reason: "Lead status property (MDC#720970) is required in closed SHC2 CIED profile",
        });
      }
      if (assoc?.statusCode === "implanted" || (lRes.parent !== undefined && lRes.status !== "inactive")) {
        leadStatusCc = {
          coding: [{ system: SYS_MDC, code: "753985", display: "MDC_IDC_ENUM_LEAD_STATUS_Connected" }],
          text: "active",
        };
      } else if (assoc?.statusCode === "explanted") {
        leadStatusCc = {
          coding: [{ system: SYS_CIED, code: "lead-status-extracted", display: "Extracted" }],
          text: "extracted",
        };
      } else {
        leadStatusCc = {
          coding: [{ system: SYS_CIED, code: "lead-status-unknown", display: "Unknown" }],
          text: "unknown",
        };
      }
    }

    const expectedFhirStatus = deriveLeadFhirStatus(leadStatusCc);
    if (lRes.status !== undefined) {
      if (typeof lRes.status !== "string" || !VALID_LEAD_FHIR_STATUS.has(lRes.status as LeadDeviceStatus)) {
        clinicalUnmapped.push({
          entryIndex: le.entryIndex,
          resourceType: "Device",
          path: "status",
          reason: `Unsupported Lead Device.status "${String(lRes.status)}"`,
        });
      } else if (lRes.status !== expectedFhirStatus) {
        clinicalUnmapped.push({
          entryIndex: le.entryIndex,
          resourceType: "Device",
          path: "status",
          reason: `Lead Device.status "${lRes.status}" disagrees with lead status property (expected "${expectedFhirStatus}")`,
        });
      }
    } else if (strict) {
      clinicalUnmapped.push({
        entryIndex: le.entryIndex,
        resourceType: "Device",
        path: "status",
        reason: "Lead Device.status is required in closed SHC2 CIED profile",
      });
    }

    if (strict) {
      if (expectedFhirStatus === "active") {
        const parentRes = lRes.parent ? refMap.resolve(lRes.parent, lRes) : undefined;
        if (!parentRes || parentRes.entryIndex !== genEntry.entryIndex) {
          clinicalUnmapped.push({
            entryIndex: le.entryIndex,
            resourceType: "Device",
            path: "parent",
            reason: "Active Lead Device must reference Generator via parent in closed SHC2 CIED profile",
          });
        }
      } else if (lRes.parent !== undefined) {
        clinicalUnmapped.push({
          entryIndex: le.entryIndex,
          resourceType: "Device",
          path: "parent",
          reason: "Inactive/unknown Lead Device must omit parent in closed SHC2 CIED profile",
        });
      }
    }

    let leadImplantDate: string | undefined;
    if (dtProp && Array.isArray(dtProp.valueCode) && isRecord(dtProp.valueCode[0])) {
      leadImplantDate = extractIsoDate(dtProp.valueCode[0].text, 1900, 2155);
    }
    if (!leadImplantDate && !strict) {
      leadImplantDate = assoc?.implantDate ?? genImplantDate;
      if (!assoc?.implantDate) {
        clinicalUnmapped.push({
          entryIndex: le.entryIndex,
          resourceType: "Device",
          path: "property[implantDate]",
          reason: `Lead implant date absent in source; defaulted to generator implant date (${genImplantDate})`,
        });
      }
    }
    if (!leadImplantDate) {
      clinicalUnmapped.push({
        entryIndex: le.entryIndex,
        resourceType: "Device",
        path: "property[implantDate]",
        reason: "Lead implant date property (MDC#720964) is required; excluded",
      });
      continue;
    }

    const polarityCc =
      polProp && Array.isArray(polProp.valueCode) ? extractCodeableConcept(polProp.valueCode[0], CC_OPTS) : undefined;

    const lExtra = extractDeviceExtra(lRes, le.entryIndex, strict, clinicalUnmapped);
    mappedEntries.add(le.entryIndex);
    checkResourceNarrative(lRes, le.entryIndex, clinicalUnmapped, structuralIgnored);
    recordStructuralMeta(lRes, le.entryIndex, structuralIgnored);
    for (const lk of Object.keys(lRes)) {
      if (!STRICT_ALLOWED_FIELDS.Device_Lead!.has(lk) && lk !== "text") {
        clinicalUnmapped.push({
          entryIndex: le.entryIndex,
          resourceType: "Device",
          path: lk,
          reason: `Lead Device.${lk} not carried by cied-implant compact model`,
        });
      }
    }

    leads.push({
      entryIndex: le.entryIndex,
      fhirStatus: expectedFhirStatus,
      manufacturer: lMfr,
      serialNumber: lSerial,
      modelNumber: lModel,
      type: lTypeCc,
      chamber: chamberCc,
      leadStatus: leadStatusCc,
      implantDate: leadImplantDate,
      polarity: polarityCc,
      extra: lExtra,
    });
  }

  // 7. Scan Clinical Observations (MRI Safety, Settings, Pacemaker Dependence, Battery, Lead Measurements, or R5 CardX IDCO)
  let mriObsData: ExtractedMriObsData | undefined;

  let settingsData:
    | {
        pacingModeCc: Shc2CiedImplantCodeableConcept;
        effectiveDate?: string;
        lowerRateBpm: number;
        upperTrackBpm?: number;
        upperSensorBpm?: number;
        vtZoneBpm?: number;
        vfZoneBpm?: number;
        magnetResponseCc?: Shc2CiedImplantCodeableConcept;
      }
    | undefined;

  let pmDepData: { value: boolean; effectiveDate?: string } | undefined;

  let batteryData: ExtractedBatteryObsData | undefined;

  const leadMeasByChamber = new Map<string, ExtractedLeadMeas>();

  // Check DiagnosticReport effectiveDateTime for CardX IDCO fallback date
  let diagReportDate: string | undefined;
  for (const e of refMap.entries) {
    if (e.resourceType === "DiagnosticReport") {
      const d = extractIsoDate(e.resource.effectiveDateTime, 1900, 2155);
      if (d && !diagReportDate) diagReportDate = d;
    }
  }

  for (const e of refMap.entries) {
    if (e.resourceType !== "Observation") continue;
    const res = e.resource;

    // 7a. Closed MRI Safety Observation
    if (hasCoding(res.code, ["mri-safety-status"], SYS_CIED)) {
      if (
        !checkResourceSubject(res, e.entryIndex, refMap, scope, clinicalUnmapped) ||
        !checkExactStatus(res, e.entryIndex, "status", "final", "cied-implant", clinicalUnmapped)
      ) {
        continue;
      }
      const valCc = extractCodeableConcept(res.valueCodeableConcept, CC_OPTS);
      if (!valCc) {
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          path: "valueCodeableConcept",
          reason: "MRI Safety Observation missing valueCodeableConcept; excluded",
        });
        continue;
      }
      if (mriObsData) {
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          reason: "Duplicate MRI Safety Observation ignored",
        });
        continue;
      }
      mappedEntries.add(e.entryIndex);
      checkResourceNarrative(res, e.entryIndex, clinicalUnmapped, structuralIgnored);
      recordStructuralMeta(res, e.entryIndex, structuralIgnored);

      const effDate = extractIsoDate(res.effectiveDateTime, 1900, 2155);
      let note: string | undefined;
      if (Array.isArray(res.note) && res.note.length > 0 && isRecord(res.note[0])) {
        const cleaned = sanitizeText(res.note[0].text, { stripControlChars: true });
        if (cleaned) {
          if (utf8ByteLength(cleaned) > 160) {
            note = truncateUtf8(cleaned, 160).trim() || undefined;
            clinicalUnmapped.push({
              entryIndex: e.entryIndex,
              resourceType: "Observation",
              path: "note",
              reason: "MRI Safety note exceeded 160 UTF-8 bytes and was truncated",
            });
          } else {
            note = cleaned;
          }
        }
        if (res.note.length > 1) {
          clinicalUnmapped.push({
            entryIndex: e.entryIndex,
            resourceType: "Observation",
            path: "note",
            reason: `MRI Safety Observation had ${res.note.length} notes; cied-implant carries first note only`,
          });
        }
      }

      const parsedMri: ExtractedMriObsData = {
        statusCc: valCc,
        effectiveDate: effDate,
        note,
      };
      if (Array.isArray(res.component)) {
        for (const comp of res.component) {
          if (!isRecord(comp)) continue;
          if (hasCoding(comp.code, ["mri-max-static-field"], SYS_CIED)) {
            const q = validateQuantity(comp.valueQuantity, { label: "MRI max static field", allowedUnits: new Set(["t"]) });
            if (q.ok && q.value >= 0.1 && q.value <= 7.0 && (!strict || isExactTenths(q.value))) {
              parsedMri.maxStaticFieldT = roundToTenths(q.value);
            } else {
              clinicalUnmapped.push({
                entryIndex: e.entryIndex,
                resourceType: "Observation",
                path: "component[mri-max-static-field]",
                reason: q.ok ? `MRI max static field ${q.value} T out of range (0.1..7.0 T, 0.1 resolution)` : q.reason,
              });
            }
          } else if (hasCoding(comp.code, ["mri-whole-body-allowed"], SYS_CIED) && typeof comp.valueBoolean === "boolean") {
            parsedMri.wholeBodyAllowed = comp.valueBoolean;
          } else if (hasCoding(comp.code, ["mri-max-whole-body-sar"], SYS_CIED)) {
            const q = validateQuantity(comp.valueQuantity, { label: "MRI max SAR", allowedUnits: new Set(["w/kg"]) });
            if (q.ok && q.value >= 0.1 && q.value <= 10.0 && (!strict || isExactTenths(q.value))) {
              parsedMri.maxWholeBodySar = roundToTenths(q.value);
            } else {
              clinicalUnmapped.push({
                entryIndex: e.entryIndex,
                resourceType: "Observation",
                path: "component[mri-max-whole-body-sar]",
                reason: q.ok ? `MRI max SAR ${q.value} W/kg out of range (0.1..10.0 W/kg, 0.1 resolution)` : q.reason,
              });
            }
          } else if (hasCoding(comp.code, ["mri-mode-required"], SYS_CIED) && typeof comp.valueBoolean === "boolean") {
            parsedMri.mriModeRequired = comp.valueBoolean;
          } else if (hasCoding(comp.code, ["mri-abandoned-leads-present"], SYS_CIED) && typeof comp.valueBoolean === "boolean") {
            parsedMri.abandonedLeadsPresent = comp.valueBoolean;
          } else {
            clinicalUnmapped.push({
              entryIndex: e.entryIndex,
              resourceType: "Observation",
              path: "component",
              reason: "Unsupported MRI Safety Observation component",
              summary: codeableConceptLabel(comp.code),
            });
          }
        }
      }
      mriObsData = parsedMri;
      continue;
    }

    // 7b. Programmed Settings Observation (MDC#730752)
    if (hasCoding(res.code, ["730752"], SYS_MDC)) {
      if (
        !checkResourceSubject(res, e.entryIndex, refMap, scope, clinicalUnmapped) ||
        !checkExactStatus(res, e.entryIndex, "status", "final", "cied-implant", clinicalUnmapped)
      ) {
        continue;
      }
      const modeCc = extractCodeableConcept(res.valueCodeableConcept, CC_OPTS);
      if (!modeCc || !Array.isArray(res.component)) {
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          reason: "Settings Observation missing pacing mode or component[]; excluded",
        });
        continue;
      }
      let lowerRateBpm: number | undefined;
      let upperTrackBpm: number | undefined;
      let upperSensorBpm: number | undefined;
      let vtZoneBpm: number | undefined;
      let vfZoneBpm: number | undefined;
      let magnetResponseCc: Shc2CiedImplantCodeableConcept | undefined;

      for (const comp of res.component) {
        if (!isRecord(comp)) continue;
        if (hasCoding(comp.code, ["730880"], SYS_MDC)) {
          const q = validateQuantity(comp.valueQuantity, {
            label: "Lower rate limit",
            allowedUnits: new Set(["/min", "beats/min", "{beats}/min", "bpm"]),
          });
          if (q.ok && Number.isInteger(q.value) && q.value >= 30 && q.value <= 150) {
            lowerRateBpm = q.value;
          } else {
            clinicalUnmapped.push({
              entryIndex: e.entryIndex,
              resourceType: "Observation",
              path: "component[730880]",
              reason: q.ok ? `Lower rate ${q.value} bpm outside 30..150` : q.reason,
            });
          }
        } else if (hasCoding(comp.code, ["731136"], SYS_MDC)) {
          const q = validateQuantity(comp.valueQuantity, {
            label: "Upper tracking rate",
            allowedUnits: new Set(["/min", "beats/min", "{beats}/min", "bpm"]),
          });
          if (q.ok && Number.isInteger(q.value) && q.value >= 80 && q.value <= 220) {
            upperTrackBpm = q.value;
          } else {
            clinicalUnmapped.push({
              entryIndex: e.entryIndex,
              resourceType: "Observation",
              path: "component[731136]",
              reason: q.ok ? `Upper tracking rate ${q.value} bpm outside 80..220` : q.reason,
            });
          }
        } else if (hasCoding(comp.code, ["731200"], SYS_MDC)) {
          const q = validateQuantity(comp.valueQuantity, {
            label: "Upper sensor rate",
            allowedUnits: new Set(["/min", "beats/min", "{beats}/min", "bpm"]),
          });
          if (q.ok && Number.isInteger(q.value) && q.value >= 80 && q.value <= 220) {
            upperSensorBpm = q.value;
          } else {
            clinicalUnmapped.push({
              entryIndex: e.entryIndex,
              resourceType: "Observation",
              path: "component[731200]",
              reason: q.ok ? `Upper sensor rate ${q.value} bpm outside 80..220` : q.reason,
            });
          }
        } else if (hasCoding(comp.code, ["vt-detection-zone-rate"], SYS_CIED)) {
          const q = validateQuantity(comp.valueQuantity, {
            label: "VT zone rate",
            allowedUnits: new Set(["/min", "beats/min", "{beats}/min", "bpm"]),
          });
          if (q.ok && Number.isInteger(q.value) && q.value >= 100 && q.value <= 260) {
            vtZoneBpm = q.value;
          } else {
            clinicalUnmapped.push({
              entryIndex: e.entryIndex,
              resourceType: "Observation",
              path: "component[vt-detection-zone-rate]",
              reason: q.ok ? `VT zone rate ${q.value} bpm outside 100..260` : q.reason,
            });
          }
        } else if (hasCoding(comp.code, ["vf-detection-zone-rate"], SYS_CIED)) {
          const q = validateQuantity(comp.valueQuantity, {
            label: "VF zone rate",
            allowedUnits: new Set(["/min", "beats/min", "{beats}/min", "bpm"]),
          });
          if (q.ok && Number.isInteger(q.value) && q.value >= 150 && q.value <= 300) {
            vfZoneBpm = q.value;
          } else {
            clinicalUnmapped.push({
              entryIndex: e.entryIndex,
              resourceType: "Observation",
              path: "component[vf-detection-zone-rate]",
              reason: q.ok ? `VF zone rate ${q.value} bpm outside 150..300` : q.reason,
            });
          }
        } else if (hasCoding(comp.code, ["729472"], SYS_MDC)) {
          const mrCc = extractCodeableConcept(comp.valueCodeableConcept, CC_OPTS);
          if (mrCc) magnetResponseCc = mrCc;
        } else {
          clinicalUnmapped.push({
            entryIndex: e.entryIndex,
            resourceType: "Observation",
            path: "component",
            reason: "Unsupported Programmed Settings component",
            summary: codeableConceptLabel(comp.code),
          });
        }
      }

      if (lowerRateBpm === undefined) {
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          path: "component",
          reason: "Programmed Settings Observation missing required lower rate limit (MDC#730880); excluded",
        });
        continue;
      }

      mappedEntries.add(e.entryIndex);
      checkResourceNarrative(res, e.entryIndex, clinicalUnmapped, structuralIgnored);
      recordStructuralMeta(res, e.entryIndex, structuralIgnored);
      settingsData = {
        pacingModeCc: modeCc,
        effectiveDate: extractIsoDate(res.effectiveDateTime, 1900, 2155),
        lowerRateBpm,
        upperTrackBpm,
        upperSensorBpm,
        vtZoneBpm,
        vfZoneBpm,
        magnetResponseCc,
      };
      continue;
    }

    // 7c. Pacemaker Dependence Observation
    if (hasCoding(res.code, ["pacemaker-dependent"], SYS_CIED)) {
      if (
        !checkResourceSubject(res, e.entryIndex, refMap, scope, clinicalUnmapped) ||
        !checkExactStatus(res, e.entryIndex, "status", "final", "cied-implant", clinicalUnmapped)
      ) {
        continue;
      }
      if (typeof res.valueBoolean !== "boolean") {
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          path: "valueBoolean",
          reason: "Pacemaker Dependence Observation missing boolean valueBoolean; excluded",
        });
        continue;
      }
      mappedEntries.add(e.entryIndex);
      checkResourceNarrative(res, e.entryIndex, clinicalUnmapped, structuralIgnored);
      recordStructuralMeta(res, e.entryIndex, structuralIgnored);
      pmDepData = {
        value: res.valueBoolean,
        effectiveDate: extractIsoDate(res.effectiveDateTime, 1900, 2155),
      };
      continue;
    }

    // 7d. Battery & Interrogation Summary Observation (MDC#721280)
    if (hasCoding(res.code, ["721280"], SYS_MDC)) {
      if (
        !checkResourceSubject(res, e.entryIndex, refMap, scope, clinicalUnmapped) ||
        !checkExactStatus(res, e.entryIndex, "status", "final", "cied-implant", clinicalUnmapped)
      ) {
        continue;
      }
      const statusCc = extractCodeableConcept(res.valueCodeableConcept, CC_OPTS);
      const effDate = extractIsoDate(res.effectiveDateTime, 1900, 2155);
      if (!statusCc || !effDate) {
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          reason: "Battery Observation missing valueCodeableConcept or valid effectiveDateTime; excluded",
        });
        continue;
      }
      mappedEntries.add(e.entryIndex);
      checkResourceNarrative(res, e.entryIndex, clinicalUnmapped, structuralIgnored);
      recordStructuralMeta(res, e.entryIndex, structuralIgnored);

      const parsedBat: ExtractedBatteryObsData = { statusCc, effectiveDate: effDate };
      if (Array.isArray(res.component)) {
        for (const comp of res.component) {
          if (!isRecord(comp)) continue;
          if (hasCoding(comp.code, ["721536"], SYS_MDC)) {
            const q = validateQuantity(comp.valueQuantity, { label: "Battery %", allowedUnits: new Set(["%"]) });
            if (q.ok && Number.isInteger(q.value) && q.value >= 0 && q.value <= 100) {
              parsedBat.batteryPct = q.value;
            } else {
              clinicalUnmapped.push({
                entryIndex: e.entryIndex,
                resourceType: "Observation",
                path: "component[721536]",
                reason: q.ok ? `Battery % ${q.value} out of 0..100 integer range` : q.reason,
              });
            }
          } else if (hasCoding(comp.code, ["721472"], SYS_MDC)) {
            const q = validateQuantity(comp.valueQuantity, {
              label: "Battery longevity",
              allowedUnits: strict ? new Set(["a"]) : new Set(["a", "yr", "mo"]),
            });
            if (q.ok) {
              const yrs = q.normalizedUnit === "mo" ? roundToTenths(q.value / 12) : roundToTenths(q.value);
              if (yrs >= 0 && yrs <= 25.0 && (!strict || isExactTenths(q.value))) {
                parsedBat.batteryLongevityYr = yrs;
              } else {
                clinicalUnmapped.push({
                  entryIndex: e.entryIndex,
                  resourceType: "Observation",
                  path: "component[721472]",
                  reason: `Battery longevity ${yrs} yr outside 0..25.0 yr`,
                });
              }
            } else {
              clinicalUnmapped.push({
                entryIndex: e.entryIndex,
                resourceType: "Observation",
                path: "component[721472]",
                reason: q.reason,
              });
            }
          } else if (hasCoding(comp.code, ["737696"], SYS_MDC)) {
            const q = validateQuantity(comp.valueQuantity, { label: "AT/AF burden", allowedUnits: new Set(["%"]) });
            if (q.ok && Number.isInteger(q.value) && q.value >= 0 && q.value <= 100) {
              parsedBat.atrialBurdenPct = q.value;
            } else {
              clinicalUnmapped.push({
                entryIndex: e.entryIndex,
                resourceType: "Observation",
                path: "component[737696]",
                reason: q.ok ? `AT/AF burden ${q.value}% out of 0..100 integer range` : q.reason,
              });
            }
          } else if (hasCoding(comp.code, ["737824"], SYS_MDC)) {
            const q = validateQuantity(comp.valueQuantity, {
              label: "Shocks delivered",
              allowedUnits: new Set(["1", "shocks", "{shocks}"]),
            });
            if (q.ok && Number.isInteger(q.value) && q.value >= 0 && q.value <= 255) {
              parsedBat.shocksDelivered12m = q.value;
            } else {
              clinicalUnmapped.push({
                entryIndex: e.entryIndex,
                resourceType: "Observation",
                path: "component[737824]",
                reason: q.ok ? `Shocks delivered ${q.value} out of 0..255 integer range` : q.reason,
              });
            }
          } else {
            clinicalUnmapped.push({
              entryIndex: e.entryIndex,
              resourceType: "Observation",
              path: "component",
              reason: "Unsupported Battery Observation component",
              summary: codeableConceptLabel(comp.code),
            });
          }
        }
      }
      batteryData = parsedBat;
      continue;
    }

    // 7e. Per-Chamber Lead Electrical Measurements Observation
    if (hasCoding(res.code, ["lead-channel-measurements"], SYS_CIED)) {
      if (
        !checkResourceSubject(res, e.entryIndex, refMap, scope, clinicalUnmapped) ||
        !checkExactStatus(res, e.entryIndex, "status", "final", "cied-implant", clinicalUnmapped)
      ) {
        continue;
      }
      const chamberCc = extractCodeableConcept(res.bodySite, CC_OPTS);
      if (!chamberCc || !Array.isArray(res.component) || res.component.length === 0) {
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          reason: "Lead Measurement Observation missing bodySite or component[]; excluded",
        });
        continue;
      }
      const key = chamberCanonicalKey(chamberCc);
      if (leadMeasByChamber.has(key)) {
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          reason: "Duplicate Lead Measurement Observation for the same chamber; excluded",
        });
        continue;
      }
      if (leadMeasByChamber.size >= MAX_LEAD_MEASUREMENTS) {
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          reason: `Lead Measurement exceeds cied-implant maximum of ${MAX_LEAD_MEASUREMENTS} chambers; excluded`,
        });
        continue;
      }

      const lm: ExtractedLeadMeas = {
        chamber: chamberCc,
        sourceDate: extractIsoDate(res.effectiveDateTime, 1900, 2155),
      };
      for (const comp of res.component) {
        if (!isRecord(comp)) continue;
        if (
          hasCoding(comp.code, ["lead-impedance"], SYS_CIED) ||
          hasCoding(comp.code, ["722432", "722433", "722435", "722436"], SYS_MDC)
        ) {
          const q = validateQuantity(comp.valueQuantity, { label: "Lead impedance", allowedUnits: new Set(["ohm"]) });
          if (q.ok && Number.isInteger(q.value) && q.value >= 100 && q.value <= 3000) {
            lm.impedanceOhm = q.value;
          } else {
            clinicalUnmapped.push({
              entryIndex: e.entryIndex,
              resourceType: "Observation",
              path: "component[lead-impedance]",
              reason: q.ok ? `Lead impedance ${q.value} Ohm outside 100..3000` : q.reason,
            });
          }
        } else if (
          hasCoding(comp.code, ["lead-pacing-threshold"], SYS_CIED) ||
          hasCoding(comp.code, ["722176", "722177", "722179", "722180"], SYS_MDC)
        ) {
          const q = validateQuantity(comp.valueQuantity, { label: "Pacing threshold", allowedUnits: new Set(["v"]) });
          if (q.ok && q.value >= 0.1 && q.value <= 10.0 && (!strict || isExactTenths(q.value))) {
            lm.thresholdV = roundToTenths(q.value);
          } else {
            clinicalUnmapped.push({
              entryIndex: e.entryIndex,
              resourceType: "Observation",
              path: "component[lead-pacing-threshold]",
              reason: q.ok ? `Pacing threshold ${q.value} V outside 0.1..10.0 V` : q.reason,
            });
          }
        } else if (
          hasCoding(comp.code, ["lead-sensing-amplitude"], SYS_CIED) ||
          hasCoding(comp.code, ["722051", "722055", "722063", "722067"], SYS_MDC)
        ) {
          const q = validateQuantity(comp.valueQuantity, { label: "Sensing amplitude", allowedUnits: new Set(["mv"]) });
          if (q.ok && q.value >= 0.1 && q.value <= 35.0 && (!strict || isExactTenths(q.value))) {
            lm.sensingMv = roundToTenths(q.value);
          } else {
            clinicalUnmapped.push({
              entryIndex: e.entryIndex,
              resourceType: "Observation",
              path: "component[lead-sensing-amplitude]",
              reason: q.ok ? `Sensing amplitude ${q.value} mV outside 0.1..35.0 mV` : q.reason,
            });
          }
        } else {
          clinicalUnmapped.push({
            entryIndex: e.entryIndex,
            resourceType: "Observation",
            path: "component",
            reason: "Unsupported Lead Measurement component",
            summary: codeableConceptLabel(comp.code),
          });
        }
      }

      if (lm.impedanceOhm === undefined && lm.thresholdV === undefined && lm.sensingMv === undefined) {
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          reason: "Lead Measurement Observation had no valid impedance/threshold/sensing components; excluded",
        });
        continue;
      }

      mappedEntries.add(e.entryIndex);
      checkResourceNarrative(res, e.entryIndex, clinicalUnmapped, structuralIgnored);
      recordStructuralMeta(res, e.entryIndex, structuralIgnored);
      leadMeasByChamber.set(key, lm);
      continue;
    }

    // 7f. Upstream CardX R5 Monolithic IDCO Observation (`CardXCIED#IDCO`) — non-strict projection
    if (!strict && (hasCoding(res.code, ["IDCO"], SYS_CARDX_CIED) || hasProfileMatch(res, "IdcoObservation"))) {
      if (res.status !== "final") {
        checkExactStatus(res, e.entryIndex, "status", "final", "cied-implant", clinicalUnmapped);
        continue;
      }
      checkResourceNarrative(res, e.entryIndex, clinicalUnmapped, structuralIgnored);
      recordStructuralMeta(res, e.entryIndex, structuralIgnored);

      let idcoDate: string | undefined =
        extractIsoDate(res.effectiveDateTime, 1900, 2155) ?? diagReportDate ?? genImplantDate;
      let idcoBatStatus: Shc2CiedImplantCodeableConcept | undefined;
      let idcoBatPct: number | undefined;
      let idcoBatYr: number | undefined;
      let idcoAtBurden: number | undefined;
      let idcoShocks: number | undefined;
      let mappedAnyIdco = false;

      const ensureChamberLm = (ch: "RA" | "RV" | "LV"): ExtractedLeadMeas => {
        const chCc = makeChamberCc(ch);
        const k = chamberCanonicalKey(chCc);
        let cur = leadMeasByChamber.get(k);
        if (!cur) {
          cur = { chamber: chCc };
          leadMeasByChamber.set(k, cur);
        }
        return cur;
      };

      const comps = Array.isArray(res.component) ? res.component : [];
      for (let ci = 0; ci < comps.length; ci++) {
        const comp = comps[ci];
        if (!isRecord(comp)) continue;
        if (hasCoding(comp.code, ["721216"], SYS_MDC)) {
          const d = extractIsoDate(comp.valueDateTime, 1900, 2155);
          if (d) {
            idcoDate = d;
            mappedAnyIdco = true;
            continue;
          }
        } else if (hasCoding(comp.code, ["721280"], SYS_MDC)) {
          const cc = extractCodeableConcept(comp.valueCodeableConcept, CC_OPTS);
          if (cc) {
            idcoBatStatus = cc;
            mappedAnyIdco = true;
            continue;
          }
        } else if (hasCoding(comp.code, ["721536"], SYS_MDC)) {
          const q = validateQuantity(comp.valueQuantity, { label: "IDCO battery %", allowedUnits: new Set(["%"]) });
          if (q.ok && Number.isInteger(q.value) && q.value >= 0 && q.value <= 100) {
            idcoBatPct = q.value;
            mappedAnyIdco = true;
            continue;
          }
        } else if (hasCoding(comp.code, ["721472"], SYS_MDC)) {
          const q = validateQuantity(comp.valueQuantity, {
            label: "IDCO battery longevity",
            allowedUnits: new Set(["a", "yr", "mo"]),
          });
          if (q.ok) {
            const yrs = q.normalizedUnit === "mo" ? roundToTenths(q.value / 12) : roundToTenths(q.value);
            if (yrs >= 0 && yrs <= 25.0) {
              idcoBatYr = yrs;
              mappedAnyIdco = true;
              if (q.normalizedUnit === "mo") {
                clinicalUnmapped.push({
                  entryIndex: e.entryIndex,
                  resourceType: "Observation",
                  path: `component[${ci}]`,
                  reason: `IDCO battery longevity converted from ${q.value} mo to ${yrs} yr (0.1 yr resolution)`,
                });
              }
              continue;
            }
          }
        } else if (hasCoding(comp.code, ["737696"], SYS_MDC)) {
          const q = validateQuantity(comp.valueQuantity, { label: "IDCO AT/AF burden", allowedUnits: new Set(["%"]) });
          if (q.ok && Number.isInteger(q.value) && q.value >= 0 && q.value <= 100) {
            idcoAtBurden = q.value;
            mappedAnyIdco = true;
            continue;
          }
        } else if (hasCoding(comp.code, ["737824"], SYS_MDC)) {
          const q = validateQuantity(comp.valueQuantity, {
            label: "IDCO shocks",
            allowedUnits: new Set(["1", "shocks", "{shocks}"]),
          });
          if (q.ok && Number.isInteger(q.value) && q.value >= 0 && q.value <= 255) {
            idcoShocks = q.value;
            mappedAnyIdco = true;
            continue;
          }
        } else if (hasCoding(comp.code, ["722432", "722433", "722435"], SYS_MDC)) {
          const ch: "RA" | "RV" | "LV" = hasCoding(comp.code, ["722432"], SYS_MDC)
            ? "RA"
            : hasCoding(comp.code, ["722433"], SYS_MDC)
              ? "RV"
              : "LV";
          const q = validateQuantity(comp.valueQuantity, { label: "IDCO impedance", allowedUnits: new Set(["ohm"]) });
          if (q.ok && Number.isInteger(q.value) && q.value >= 100 && q.value <= 3000) {
            ensureChamberLm(ch).impedanceOhm = q.value;
            mappedAnyIdco = true;
            continue;
          }
        } else if (hasCoding(comp.code, ["722176", "722177", "722179"], SYS_MDC)) {
          const ch: "RA" | "RV" | "LV" = hasCoding(comp.code, ["722176"], SYS_MDC)
            ? "RA"
            : hasCoding(comp.code, ["722177"], SYS_MDC)
              ? "RV"
              : "LV";
          const q = validateQuantity(comp.valueQuantity, { label: "IDCO threshold", allowedUnits: new Set(["v"]) });
          if (q.ok && q.value >= 0.1 && q.value <= 10.0) {
            ensureChamberLm(ch).thresholdV = roundToTenths(q.value);
            mappedAnyIdco = true;
            continue;
          }
        } else if (hasCoding(comp.code, ["722051", "722055", "722063"], SYS_MDC)) {
          const ch: "RA" | "RV" | "LV" = hasCoding(comp.code, ["722051"], SYS_MDC)
            ? "RA"
            : hasCoding(comp.code, ["722055"], SYS_MDC)
              ? "RV"
              : "LV";
          const q = validateQuantity(comp.valueQuantity, { label: "IDCO sensing", allowedUnits: new Set(["mv"]) });
          if (q.ok && q.value >= 0.1 && q.value <= 35.0) {
            ensureChamberLm(ch).sensingMv = roundToTenths(q.value);
            mappedAnyIdco = true;
            continue;
          }
        }

        // Unmapped IDCO component — record honestly!
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          path: `component[${ci}]`,
          reason: "CardX IDCO Observation component not carried by cied-implant compact model",
          summary: codeableConceptLabel(comp.code) ?? `component[${ci}]`,
        });
      }

      if (mappedAnyIdco) {
        mappedEntries.add(e.entryIndex);
        if (!batteryData && (idcoBatStatus || leadMeasByChamber.size > 0)) {
          batteryData = {
            statusCc: idcoBatStatus ?? { text: "Battery status unspecified" },
            effectiveDate: idcoDate ?? genImplantDate,
            batteryPct: idcoBatPct,
            batteryLongevityYr: idcoBatYr,
            atrialBurdenPct: idcoAtBurden,
            shocksDelivered12m: idcoShocks,
          };
        }
      }
      continue;
    }
  }

  // 8. Reconcile MRI Safety Observation vs Generator MRI safety property
  if (!mriObsData) {
    const fallbackStatus: Shc2CiedImplantCodeableConcept = genMriCc ?? {
      coding: [{ system: SYS_CIED, code: "mri-safety-unknown", display: "MRI Safety Information Unknown" }],
      text: "MRI Safety Information Unknown",
    };
    if (strict) {
      clinicalUnmapped.push({
        resourceType: "Observation",
        reason: "MRI Safety Observation (cied-implant#mri-safety-status) is required in closed SHC2 CIED profile",
      });
    } else if (!genMriCc) {
      clinicalUnmapped.push({
        resourceType: "Observation",
        path: "mri-safety-status",
        reason: "No MRI safety status present in source Bundle; emitted as 'MRI Safety Information Unknown'",
      });
    }
    mriObsData = { statusCc: fallbackStatus };
  }

  if (!genMriCc) {
    genMriCc = mriObsData.statusCc;
  } else if (mriStatusCanonicalKey(genMriCc) !== mriStatusCanonicalKey(mriObsData.statusCc)) {
    clinicalUnmapped.push({
      resourceType: "Observation",
      path: "valueCodeableConcept",
      reason: "MRI Safety Observation status disagrees with Generator MRI safety property",
    });
  }

  // Cross-field dependencies required by cied-implant.wasm
  if (pmDepData && !settingsData) {
    clinicalUnmapped.push({
      resourceType: "Observation",
      reason: "Pacemaker Dependence Observation requires Programmed Settings Observation in cied-implant; omitted",
    });
    pmDepData = undefined;
  }
  if (leadMeasByChamber.size > 0 && !batteryData) {
    clinicalUnmapped.push({
      resourceType: "Observation",
      reason: "Lead Measurement Observations require a Battery Interrogation Observation in cied-implant; omitted",
    });
    leadMeasByChamber.clear();
  }

  const effectiveObsDate = batteryData ? batteryData.effectiveDate : genImplantDate;
  if (mriObsData.effectiveDate && mriObsData.effectiveDate !== effectiveObsDate) {
    clinicalUnmapped.push({
      resourceType: "Observation",
      path: "effectiveDateTime",
      reason: `MRI Safety effectiveDateTime (${mriObsData.effectiveDate}) differs from expected interrogation/implant date (${effectiveObsDate})`,
    });
  }
  if (settingsData?.effectiveDate && settingsData.effectiveDate !== effectiveObsDate) {
    clinicalUnmapped.push({
      resourceType: "Observation",
      path: "effectiveDateTime",
      reason: `Settings effectiveDateTime (${settingsData.effectiveDate}) differs from expected interrogation/implant date (${effectiveObsDate})`,
    });
  }
  if (pmDepData?.effectiveDate && pmDepData.effectiveDate !== effectiveObsDate) {
    clinicalUnmapped.push({
      resourceType: "Observation",
      path: "effectiveDateTime",
      reason: `PacemakerDependence effectiveDateTime (${pmDepData.effectiveDate}) differs from expected interrogation/implant date (${effectiveObsDate})`,
    });
  }
  for (const lm of leadMeasByChamber.values()) {
    if (lm.sourceDate && lm.sourceDate !== effectiveObsDate) {
      clinicalUnmapped.push({
        resourceType: "Observation",
        path: "effectiveDateTime",
        reason: `LeadMeasurement effectiveDateTime (${lm.sourceDate}) differs from interrogation date (${effectiveObsDate})`,
      });
    }
  }

  // 9. Sweep remaining unmapped entries
  const reportedUnmappedIndices = new Set(
    clinicalUnmapped.filter((u) => u.entryIndex !== undefined).map((u) => u.entryIndex!),
  );
  for (const e of refMap.entries) {
    if (mappedEntries.has(e.entryIndex) || reportedUnmappedIndices.has(e.entryIndex)) {
      continue;
    }
    checkResourceNarrative(e.resource, e.entryIndex, clinicalUnmapped, structuralIgnored);
    clinicalUnmapped.push({
      entryIndex: e.entryIndex,
      resourceType: e.resourceType,
      reason: `Resource type ${e.resourceType} is not supported by cied-implant compact model`,
      summary: summarizeResource(e.resource),
    });
  }

  // 10. Strict closed-profile audit
  if (strict) {
    auditStrictClosedProfile(bundle, refMap, clinicalUnmapped);
    if (clinicalUnmapped.length > 0 || mappedEntries.size < sourceEntries) {
      const preview = clinicalUnmapped
        .slice(0, 5)
        .map((u) => `${u.resourceType}${u.path ? `.${u.path}` : ""}: ${u.reason}`)
        .join("; ");
      throw new FromBundleStrictError(
        `Strict SHC2 CIED Implant projection refused (${clinicalUnmapped.length} unmapped item(s), ${mappedEntries.size}/${sourceEntries} entries mapped): ${preview}`,
        clinicalUnmapped,
        sourceEntries,
        mappedEntries.size,
      );
    }
  }

  // 11. Build canonical closed FHIR R4 Shc2CiedImplantBundle
  const entries: Shc2CiedImplantBundleEntry[] = [];
  let nextIdx = 0;

  // 0: Patient
  const patRes: Shc2CiedImplantPatient = {
    resourceType: "Patient",
    id: "0",
    meta: { profile: [PROF_PATIENT] },
    identifier: [patIdent!],
    name: [{ family: hn.family!, given: hn.given! }],
    gender: patGender!,
    birthDate: patBirthDate!,
  };
  entries.push({ fullUrl: `resource:${nextIdx++}`, resource: patRes });

  const orgIdx = orgName ? 2 + leads.length : undefined;
  const pracIdx = pracName ? 2 + leads.length + (orgIdx !== undefined ? 1 : 0) : undefined;

  // 1: Pulse Generator Device
  const genProps: Shc2CiedImplantDeviceProperty[] = [
    {
      type: {
        coding: [{ system: SYS_MDC, code: "720901", display: "MDC_IDC_DEV_IMPLANT_DT" }],
        text: "Implant date",
      },
      valueCode: [{ text: genImplantDate }],
    },
    {
      type: {
        coding: [{ system: SYS_SNOMED, code: "363698007", display: "Finding site" }],
        text: "Implant site",
      },
      valueCode: [genSiteCc],
    },
    {
      type: {
        coding: [{ system: SYS_CIED, code: "mri-safety-status", display: "MRI safety status" }],
        text: "MRI safety status",
      },
      valueCode: [mriObsData.statusCc],
    },
  ];

  const genOut: Shc2CiedImplantGenerator = {
    resourceType: "Device",
    id: "1",
    meta: { profile: [PROF_GENERATOR] },
    ...(genExtra.udiCarrier ? { udiCarrier: genExtra.udiCarrier } : {}),
    status: "active",
    ...(genExtra.distinctIdentifier ? { distinctIdentifier: genExtra.distinctIdentifier } : {}),
    manufacturer: genMfr,
    ...(genExtra.manufactureDate ? { manufactureDate: genExtra.manufactureDate } : {}),
    ...(genExtra.expirationDate ? { expirationDate: genExtra.expirationDate } : {}),
    ...(genExtra.lotNumber ? { lotNumber: genExtra.lotNumber } : {}),
    serialNumber: genSerial,
    modelNumber: genModel,
    type: genTypeCc,
    property: genProps,
    patient: { reference: "resource:0" },
    ...(orgIdx !== undefined ? { owner: { reference: `resource:${orgIdx}` } } : {}),
  };
  entries.push({ fullUrl: `resource:${nextIdx++}`, resource: genOut });

  // 2..2+leads.length-1: Lead Devices
  for (const l of leads) {
    const lid = String(nextIdx);
    const lProps: Shc2CiedImplantDeviceProperty[] = [
      {
        type: {
          coding: [{ system: SYS_MDC, code: "720966", display: "MDC_IDC_LEAD_LOCATION" }],
          text: "Chamber",
        },
        valueCode: [l.chamber],
      },
      {
        type: {
          coding: [{ system: SYS_MDC, code: "720970", display: "MDC_IDC_LEAD_CONNECTION_STATUS" }],
          text: "Lead status",
        },
        valueCode: [l.leadStatus],
      },
      {
        type: {
          coding: [{ system: SYS_MDC, code: "720964", display: "MDC_IDC_LEAD_IMPLANT_DT" }],
          text: "Implant date",
        },
        valueCode: [{ text: l.implantDate }],
      },
    ];
    if (l.polarity) {
      lProps.push({
        type: {
          coding: [{ system: SYS_MDC, code: "720965", display: "MDC_IDC_LEAD_POLARITY_TYPE" }],
          text: "Polarity",
        },
        valueCode: [l.polarity],
      });
    }
    const leadOut: Shc2CiedImplantLead = {
      resourceType: "Device",
      id: lid,
      meta: { profile: [PROF_LEAD] },
      ...(l.extra.udiCarrier ? { udiCarrier: l.extra.udiCarrier } : {}),
      status: l.fhirStatus,
      ...(l.extra.distinctIdentifier ? { distinctIdentifier: l.extra.distinctIdentifier } : {}),
      manufacturer: l.manufacturer,
      ...(l.extra.manufactureDate ? { manufactureDate: l.extra.manufactureDate } : {}),
      ...(l.extra.expirationDate ? { expirationDate: l.extra.expirationDate } : {}),
      ...(l.extra.lotNumber ? { lotNumber: l.extra.lotNumber } : {}),
      serialNumber: l.serialNumber,
      modelNumber: l.modelNumber,
      type: l.type,
      property: lProps,
      patient: { reference: "resource:0" },
      ...(l.fhirStatus === "active" ? { parent: { reference: "resource:1" } } : {}),
    };
    entries.push({ fullUrl: `resource:${nextIdx++}`, resource: leadOut });
  }

  // Optional Organization
  if (orgName) {
    const orgOut: Shc2CiedImplantOrganization = {
      resourceType: "Organization",
      id: String(nextIdx),
      meta: { profile: [PROF_ORG] },
      active: true,
      name: orgName,
    };
    entries.push({ fullUrl: `resource:${nextIdx++}`, resource: orgOut });
  }

  // Optional Practitioner
  if (pracName) {
    const pracOut: Shc2CiedImplantPractitioner = {
      resourceType: "Practitioner",
      id: String(nextIdx),
      meta: { profile: [PROF_PRAC] },
      name: [{ text: pracName }],
      ...(pracPhone ? { telecom: [{ system: "phone", value: pracPhone, use: "work" }] } : {}),
    };
    entries.push({ fullUrl: `resource:${nextIdx++}`, resource: pracOut });
  }

  const procCategory: Shc2CiedImplantCodeableConcept[] = [
    { coding: [{ system: SYS_OBS_CAT, code: "procedure", display: "Procedure" }] },
  ];
  const examCategory: Shc2CiedImplantCodeableConcept[] = [
    { coding: [{ system: SYS_OBS_CAT, code: "exam", display: "Exam" }] },
  ];
  const performer = pracIdx !== undefined ? [{ reference: `resource:${pracIdx}` }] : undefined;

  // MRI Safety Observation (always present)
  const mriComps: Shc2CiedImplantMriComponent[] = [];
  if (mriObsData.maxStaticFieldT !== undefined) {
    mriComps.push({
      code: {
        coding: [{ system: SYS_CIED, code: "mri-max-static-field", display: "Maximum static magnetic field strength" }],
        text: "Maximum static magnetic field strength",
      },
      valueQuantity: { value: mriObsData.maxStaticFieldT, unit: "T", system: SYS_UCUM, code: "T" },
    });
  }
  if (mriObsData.wholeBodyAllowed !== undefined) {
    mriComps.push({
      code: {
        coding: [{ system: SYS_CIED, code: "mri-whole-body-allowed", display: "Whole-body MRI scan allowed" }],
        text: "Whole-body MRI scan allowed",
      },
      valueBoolean: mriObsData.wholeBodyAllowed,
    });
  }
  if (mriObsData.maxWholeBodySar !== undefined) {
    mriComps.push({
      code: {
        coding: [{ system: SYS_CIED, code: "mri-max-whole-body-sar", display: "Maximum whole-body SAR" }],
        text: "Maximum whole-body SAR",
      },
      valueQuantity: { value: mriObsData.maxWholeBodySar, unit: "W/kg", system: SYS_UCUM, code: "W/kg" },
    });
  }
  if (mriObsData.mriModeRequired !== undefined) {
    mriComps.push({
      code: {
        coding: [{ system: SYS_CIED, code: "mri-mode-required", display: "MRI programming mode required" }],
        text: "MRI programming mode required",
      },
      valueBoolean: mriObsData.mriModeRequired,
    });
  }
  if (mriObsData.abandonedLeadsPresent !== undefined) {
    mriComps.push({
      code: {
        coding: [{ system: SYS_CIED, code: "mri-abandoned-leads-present", display: "Abandoned leads present" }],
        text: "Abandoned leads present",
      },
      valueBoolean: mriObsData.abandonedLeadsPresent,
    });
  }

  const mriOut: Shc2CiedImplantMriSafety = {
    resourceType: "Observation",
    id: String(nextIdx),
    meta: { profile: [PROF_MRI] },
    status: "final",
    category: procCategory,
    code: {
      coding: [{ system: SYS_CIED, code: "mri-safety-status", display: "MRI safety status" }],
      text: "CIED MRI Safety Status",
    },
    subject: { reference: "resource:0" },
    effectiveDateTime: effectiveObsDate,
    ...(performer ? { performer } : {}),
    valueCodeableConcept: mriObsData.statusCc,
    ...(mriObsData.note ? { note: [{ text: mriObsData.note }] } : {}),
    device: { reference: "resource:1" },
    ...(mriComps.length > 0 ? { component: mriComps } : {}),
  };
  entries.push({ fullUrl: `resource:${nextIdx++}`, resource: mriOut });

  // Optional Programmed Settings & Pacemaker Dependence
  if (settingsData) {
    const sComps: Shc2CiedImplantSettingsComponent[] = [
      {
        code: {
          coding: [{ system: SYS_MDC, code: "730880", display: "MDC_IDC_SET_BRADY_LOWRATE" }],
          text: "Lower rate limit",
        },
        valueQuantity: { value: settingsData.lowerRateBpm, unit: "beats/min", system: SYS_UCUM, code: "/min" },
      },
    ];
    if (settingsData.upperTrackBpm !== undefined) {
      sComps.push({
        code: {
          coding: [{ system: SYS_MDC, code: "731136", display: "MDC_IDC_SET_BRADY_MAX_TRACKING_RATE" }],
          text: "Upper tracking rate",
        },
        valueQuantity: { value: settingsData.upperTrackBpm, unit: "beats/min", system: SYS_UCUM, code: "/min" },
      });
    }
    if (settingsData.upperSensorBpm !== undefined) {
      sComps.push({
        code: {
          coding: [{ system: SYS_MDC, code: "731200", display: "MDC_IDC_SET_BRADY_MAX_SENSOR_RATE" }],
          text: "Upper sensor rate",
        },
        valueQuantity: { value: settingsData.upperSensorBpm, unit: "beats/min", system: SYS_UCUM, code: "/min" },
      });
    }
    if (settingsData.vtZoneBpm !== undefined) {
      sComps.push({
        code: {
          coding: [{ system: SYS_CIED, code: "vt-detection-zone-rate", display: "VT detection zone rate" }],
          text: "VT detection zone rate",
        },
        valueQuantity: { value: settingsData.vtZoneBpm, unit: "beats/min", system: SYS_UCUM, code: "/min" },
      });
    }
    if (settingsData.vfZoneBpm !== undefined) {
      sComps.push({
        code: {
          coding: [{ system: SYS_CIED, code: "vf-detection-zone-rate", display: "VF detection zone rate" }],
          text: "VF detection zone rate",
        },
        valueQuantity: { value: settingsData.vfZoneBpm, unit: "beats/min", system: SYS_UCUM, code: "/min" },
      });
    }
    if (settingsData.magnetResponseCc) {
      sComps.push({
        code: {
          coding: [{ system: SYS_MDC, code: "729472", display: "MDC_IDC_SET_MAGNET_RESP" }],
          text: "Magnet response",
        },
        valueCodeableConcept: settingsData.magnetResponseCc,
      });
    }
    const settingsOut: Shc2CiedImplantSettings = {
      resourceType: "Observation",
      id: String(nextIdx),
      meta: { profile: [PROF_SETTINGS] },
      status: "final",
      category: procCategory,
      code: {
        coding: [{ system: SYS_MDC, code: "730752", display: "MDC_IDC_SET_BRADY_MODE" }],
        text: "Programmed pacing mode and rate settings",
      },
      subject: { reference: "resource:0" },
      effectiveDateTime: effectiveObsDate,
      ...(performer ? { performer } : {}),
      valueCodeableConcept: settingsData.pacingModeCc,
      device: { reference: "resource:1" },
      component: sComps,
    };
    entries.push({ fullUrl: `resource:${nextIdx++}`, resource: settingsOut });

    if (pmDepData) {
      const pmOut: Shc2CiedImplantPacemakerDependence = {
        resourceType: "Observation",
        id: String(nextIdx),
        meta: { profile: [PROF_PM_DEP] },
        status: "final",
        category: examCategory,
        code: {
          coding: [{ system: SYS_CIED, code: "pacemaker-dependent", display: "Pacemaker dependent" }],
          text: "Pacemaker dependent",
        },
        subject: { reference: "resource:0" },
        effectiveDateTime: effectiveObsDate,
        ...(performer ? { performer } : {}),
        valueBoolean: pmDepData.value,
        device: { reference: "resource:1" },
      };
      entries.push({ fullUrl: `resource:${nextIdx++}`, resource: pmOut });
    }
  }

  // Optional Battery & Lead Measurements
  if (batteryData) {
    const bComps: Shc2CiedImplantQuantityComponent[] = [];
    if (batteryData.batteryPct !== undefined) {
      bComps.push({
        code: {
          coding: [{ system: SYS_MDC, code: "721536", display: "MDC_IDC_MSMT_BATTERY_REMAINING_PERCENTAGE" }],
          text: "Battery remaining percentage",
        },
        valueQuantity: { value: batteryData.batteryPct, unit: "%", system: SYS_UCUM, code: "%" },
      });
    }
    if (batteryData.batteryLongevityYr !== undefined) {
      bComps.push({
        code: {
          coding: [{ system: SYS_MDC, code: "721472", display: "MDC_IDC_MSMT_BATTERY_REMAINING_LONGEVITY" }],
          text: "Estimated battery longevity remaining",
        },
        valueQuantity: { value: batteryData.batteryLongevityYr, unit: "yr", system: SYS_UCUM, code: "a" },
      });
    }
    if (batteryData.atrialBurdenPct !== undefined) {
      bComps.push({
        code: {
          coding: [{ system: SYS_MDC, code: "737696", display: "MDC_IDC_STAT_AT_BURDEN_PERCENT" }],
          text: "Atrial arrhythmia (AT/AF) burden",
        },
        valueQuantity: { value: batteryData.atrialBurdenPct, unit: "%", system: SYS_UCUM, code: "%" },
      });
    }
    if (batteryData.shocksDelivered12m !== undefined) {
      bComps.push({
        code: {
          coding: [{ system: SYS_MDC, code: "737824", display: "MDC_IDC_STAT_TACHYTHERAPY_SHOCKS_DELIVERED_RECENT" }],
          text: "Defibrillation shocks delivered (12 months)",
        },
        valueQuantity: { value: batteryData.shocksDelivered12m, unit: "shocks", system: SYS_UCUM, code: "1" },
      });
    }

    const batOut: Shc2CiedImplantBattery = {
      resourceType: "Observation",
      id: String(nextIdx),
      meta: { profile: [PROF_BATTERY] },
      status: "final",
      category: procCategory,
      code: {
        coding: [{ system: SYS_MDC, code: "721280", display: "MDC_IDC_MSMT_BATTERY_STATUS" }],
        text: "CIED Battery Status and Interrogation Summary",
      },
      subject: { reference: "resource:0" },
      effectiveDateTime: batteryData.effectiveDate,
      ...(performer ? { performer } : {}),
      valueCodeableConcept: batteryData.statusCc,
      device: { reference: "resource:1" },
      ...(bComps.length > 0 ? { component: bComps } : {}),
    };
    entries.push({ fullUrl: `resource:${nextIdx++}`, resource: batOut });

    for (const lm of leadMeasByChamber.values()) {
      const targetKey = chamberCanonicalKey(lm.chamber);
      let devIdx = 1;
      for (let j = 0; j < leads.length; j++) {
        if (leads[j]!.fhirStatus === "active" && chamberCanonicalKey(leads[j]!.chamber) === targetKey) {
          devIdx = 2 + j;
          break;
        }
      }
      const mdc = leadMdcCodesForChamber(lm.chamber);
      const lmComps: Shc2CiedImplantQuantityComponent[] = [];
      if (lm.impedanceOhm !== undefined) {
        lmComps.push({
          code: {
            coding: [
              { system: SYS_MDC, code: mdc.imp[0], display: mdc.imp[1] },
              { system: SYS_CIED, code: "lead-impedance", display: "Lead impedance" },
            ],
            text: "Lead impedance",
          },
          valueQuantity: { value: lm.impedanceOhm, unit: "Ohm", system: SYS_UCUM, code: "Ohm" },
        });
      }
      if (lm.thresholdV !== undefined) {
        lmComps.push({
          code: {
            coding: [
              { system: SYS_MDC, code: mdc.thr[0], display: mdc.thr[1] },
              { system: SYS_CIED, code: "lead-pacing-threshold", display: "Pacing capture threshold" },
            ],
            text: "Pacing capture threshold",
          },
          valueQuantity: { value: lm.thresholdV, unit: "V", system: SYS_UCUM, code: "V" },
        });
      }
      if (lm.sensingMv !== undefined) {
        lmComps.push({
          code: {
            coding: [
              { system: SYS_MDC, code: mdc.sns[0], display: mdc.sns[1] },
              { system: SYS_CIED, code: "lead-sensing-amplitude", display: "Intrinsic sensing amplitude" },
            ],
            text: "Intrinsic sensing amplitude",
          },
          valueQuantity: { value: lm.sensingMv, unit: "mV", system: SYS_UCUM, code: "mV" },
        });
      }

      const lmOut: Shc2CiedImplantLeadMeasurement = {
        resourceType: "Observation",
        id: String(nextIdx),
        meta: { profile: [PROF_LEAD_MEAS] },
        status: "final",
        category: procCategory,
        code: {
          coding: [{ system: SYS_CIED, code: "lead-channel-measurements", display: "Lead channel electrical measurements" }],
          text: "Lead channel electrical measurements",
        },
        subject: { reference: "resource:0" },
        effectiveDateTime: batteryData.effectiveDate,
        ...(performer ? { performer } : {}),
        bodySite: lm.chamber,
        device: { reference: `resource:${devIdx}` },
        component: lmComps,
      };
      entries.push({ fullUrl: `resource:${nextIdx++}`, resource: lmOut });
    }
  }

  const closedBundle: Shc2CiedImplantBundle = {
    resourceType: "Bundle",
    meta: { profile: [SHC2_CIED_IMPLANT_BUNDLE_PROFILE] },
    ...(bundleIdentifier ? { identifier: bundleIdentifier } : {}),
    type: "collection",
    ...(bundleTimestamp ? { timestamp: bundleTimestamp } : {}),
    entry: entries,
  };

  return {
    codecName: "cied-implant",
    igLabel: "HL7 FHIR R4 Cardiac Implantable Electronic Device (US Core Implantable Device + ISO 11073 MDC IDC)",
    model: { bundle: closedBundle },
    clinicalUnmapped,
    structuralIgnored,
    sourceEntries,
    mappedEntries: mappedEntries.size,
  };
}

export const CIED_IMPLANT_FROM_BUNDLE: FromBundleProcessor<Shc2CiedImplantCardContents> = {
  codecName: "cied-implant",
  igLabel: "HL7 FHIR R4 Cardiac Implantable Electronic Device (US Core Implantable Device + ISO 11073 MDC IDC)",
  canProject,
  fromBundle,
};
