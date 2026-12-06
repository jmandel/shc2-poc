// Sender-side HL7 FHIR R4 CGM / AGP Bundle -> closed `CgmCardContents` (`{ bundle: Shc2CgmAgpBundle }`) projector.
//
// Supports Hybrid strict opt-in:
// - Auto-strict when `Bundle.meta.profile` declares `SHC2_CGM_AGP_BUNDLE_PROFILE`,
//   or when the caller explicitly passes `{ strict: true }`.
// - Otherwise best-effort projection with honest `clinicalUnmapped[]` reporting.
//
// 100% browser-safe TypeScript: zero `node:*` imports, zero filesystem access, zero mutation of inputs.

import {
  analyzeTimestampOffsets,
  buildBundleRefMap,
  checkExactStatus,
  checkPatientSafetyFields,
  checkResourceNarrative,
  checkResourceSubject,
  codeableConceptLabel,
  extractHumanName,
  extractIsoDate,
  extractObservationTimestamp,
  formatLocalTimestamp,
  hasCodecProvenanceTag,
  hasCoding,
  isFhirBundle,
  isRecord,
  isResourceSubjectValid,
  recordStructuralMeta,
  sanitizeText,
  summarizeResource,
  utf8ByteLength,
  validateQuantity,
  validateSinglePatientScope,
  type BundleRefMap,
  type FhirResource,
  type FromBundleIgnoredItem,
  type FromBundleProcessor,
  type FromBundleResult,
  type FromBundleUnmappedItem,
  type ParsedFhirTimestamp,
} from "../../src/from-bundle.ts";
import type {
  AdministrativeGender,
  CgmCardContents,
  Shc2CgmAgpBundle,
  Shc2CgmAgpBundleEntry,
  Shc2CgmAgpDevice,
  Shc2CgmAgpPatient,
  Shc2CgmAgpSensorReading,
  Shc2CgmIdentifier,
  Shc2CgmUdiCarrier,
} from "./model.d.ts";

/** Canonical URL of the closed SHC2 CGM/AGP Bundle profile that enables strict zero-loss projection opt-in. */
export const SHC2_CGM_AGP_BUNDLE_PROFILE =
  "https://lab.smarthealth.cards/StructureDefinition/shc2-cgm-agp-bundle";
const SHC2_CGM_AGP_PATIENT_PROFILE =
  "https://lab.smarthealth.cards/StructureDefinition/shc2-cgm-agp-patient";
const SHC2_CGM_AGP_DEVICE_PROFILE =
  "https://lab.smarthealth.cards/StructureDefinition/shc2-cgm-agp-device";
const SHC2_CGM_AGP_SENSOR_READING_PROFILE =
  "https://lab.smarthealth.cards/StructureDefinition/shc2-cgm-agp-sensor-reading";

/** Optional projection settings for `fromBundle`. */
export interface CgmFromBundleOptions {
  /**
   * When `true` (or automatically when `Bundle.meta.profile` declares `SHC2_CGM_AGP_BUNDLE_PROFILE`),
   * refuse with `FromBundleStrictError` if any clinical field, entry, extension, dangling reference,
   * or contained resource would be dropped or unmapped.
   */
  strict?: boolean;
}

/** Structured error thrown by `fromBundle` in strict mode when unmapped/unsupported content is present. */
export class FromBundleStrictError extends Error {
  readonly codecName = "cgm-agp";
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

const GLUCOSE_RAW_LOINC = new Set([
  "99504-3", // Glucose [Mass/volume] in Interstitial fluid
  "15074-8", // Glucose [Moles/volume] in Blood
  "14745-4", // Glucose [Moles/volume] in Interstitial fluid
  "2339-0", // Glucose [Mass/volume] in Blood
  "2345-7", // Glucose [Mass/volume] in Serum or Plasma
  "41653-7", // Glucose [Mass/volume] in Capillary blood by Glucometer
]);

const GLUCOSE_MASS_LOINC = new Set(["99504-3", "2339-0", "2345-7", "41653-7"]);
const GLUCOSE_MOLAR_LOINC = new Set(["15074-8", "14745-4"]);
const CGM_INTERSTITIAL_LOINC = new Set(["99504-3", "14745-4"]);

const GLUCOSE_UNITS = new Set(["mg/dl", "mmol/l"]);
const GLUCOSE_UNIT_FAMILIES: Readonly<Record<string, string>> = {
  "mg/dl": "mgdl",
  "mmol/l": "mmoll",
  "g/l": "gl",
  "mg/l": "mgl",
};

const VALID_GENDERS = new Set<AdministrativeGender>(["male", "female", "other", "unknown"]);

const DERIVED_AGP_SUMMARY_CODES = new Set([
  // HL7 CGM IG 1.0.0 LOINC summary metric & panel codes
  "107931-8", // CGM summary panel
  "97507-8", // Mean glucose (mass/volume)
  "97508-6", // Mean glucose (moles/volume)
  "106793-3", // CGM time in ranges panel
  "97506-0", // Glucose management indicator (GMI)
  "104638-2", // Coefficient of variation (CV)
  "104636-6", // Days of wear
  "104637-4", // Sensor active percentage
  // Individual TIR LOINC codes (when sent as standalone Observations)
  "104642-4", // Time below range, very low
  "104641-6", // Time below range, low
  "97510-2", // Time in target range
  "104640-8", // Time above range, high
  "104639-0", // Time above range, very high
  "97509-4",
  "97511-0",
  "97512-8",
  "97513-6",
  "104643-2",
  "104644-0",
  // Early HL7 CGM draft summary codes (recognized in best-effort ingestion)
  "cgm-summary",
  "mean-glucose-mass-per-volume",
  "mean-glucose-moles-per-volume",
  "times-in-ranges",
  "gmi",
  "cv",
  "days-of-wear",
  "sensor-active-percentage",
]);

const MMOL_TO_MGDL = 18.0182;
const MAX_READINGS = 16384;
const CODEC_PROVENANCE_SYSTEM = "https://lab.smarthealth.cards/CodeSystem/codec-provenance";

const ALLOWED_BUNDLE_KEYS = new Set([
  "resourceType",
  "id",
  "meta",
  "identifier",
  "type",
  "timestamp",
  "entry",
]);
const ALLOWED_ENTRY_KEYS = new Set(["fullUrl", "resource"]);
const ALLOWED_PATIENT_KEYS = new Set([
  "resourceType",
  "id",
  "meta",
  "identifier",
  "name",
  "gender",
  "birthDate",
]);
const ALLOWED_DEVICE_KEYS = new Set([
  "resourceType",
  "id",
  "meta",
  "identifier",
  "udiCarrier",
  "manufacturer",
  "serialNumber",
  "modelNumber",
  "deviceName",
]);
const ALLOWED_RAW_OBS_KEYS = new Set([
  "resourceType",
  "id",
  "meta",
  "status",
  "category",
  "code",
  "subject",
  "device",
  "effectiveDateTime",
  "valueQuantity",
]);
const ALLOWED_SUMMARY_OBS_KEYS = new Set([
  "resourceType",
  "id",
  "meta",
  "status",
  "category",
  "code",
  "subject",
  "effectivePeriod",
  "valueQuantity",
  "hasMember",
  "component",
]);
const ALLOWED_IDENTIFIER_KEYS = new Set(["system", "value"]);
const ALLOWED_HUMAN_NAME_KEYS = new Set(["family", "given"]);
const ALLOWED_UDI_KEYS = new Set(["deviceIdentifier", "carrierHRF"]);
const ALLOWED_DEVICE_NAME_KEYS = new Set(["name", "type"]);
const ALLOWED_QUANTITY_KEYS = new Set(["value", "unit", "system", "code"]);
const ALLOWED_REFERENCE_KEYS = new Set(["reference"]);

function hasBundleProfile(bundle: FhirResource, profileUrl: string): boolean {
  if (!isRecord(bundle.meta) || !Array.isArray(bundle.meta.profile)) return false;
  return bundle.meta.profile.some((p) => typeof p === "string" && p.trim() === profileUrl);
}

function isValidFhirInstantStr(s: string): boolean {
  return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(s) && s.length <= 64;
}

function hasCgmOrGlucoseCoding(res: FhirResource): boolean {
  return hasCoding(res.code, DERIVED_AGP_SUMMARY_CODES) || hasCoding(res.code, GLUCOSE_RAW_LOINC);
}

function isDerivedCgmSummary(res: FhirResource, refMap?: BundleRefMap): boolean {
  if (res.resourceType !== "Observation") return false;
  if (hasCodecProvenanceTag(res, "codec-derived") && hasCgmOrGlucoseCoding(res)) return true;
  if (hasCoding(res.code, DERIVED_AGP_SUMMARY_CODES)) return true;
  if (
    Array.isArray(res.hasMember) &&
    res.hasMember.length > 0 &&
    !isRecord(res.valueQuantity) &&
    isRecord(res.effectivePeriod)
  ) {
    if (hasCgmOrGlucoseCoding(res)) return true;
    if (refMap) {
      for (const ref of res.hasMember) {
        const target = refMap.resolve(ref, res);
        if (target && target.resourceType === "Observation" && hasCgmOrGlucoseCoding(target.resource)) {
          return true;
        }
      }
    }
  }
  return false;
}

function isRawGlucoseObs(res: FhirResource, refMap?: BundleRefMap): boolean {
  if (res.resourceType !== "Observation") return false;
  if (isDerivedCgmSummary(res, refMap)) return false;
  return hasCoding(res.code, GLUCOSE_RAW_LOINC) && isRecord(res.valueQuantity) && typeof res.valueQuantity.value === "number";
}

function findMatchedGlucoseLoinc(res: FhirResource): string | undefined {
  if (!isRecord(res.code) || !Array.isArray(res.code.coding)) return undefined;
  for (const raw of res.code.coding) {
    if (isRecord(raw) && typeof raw.code === "string" && GLUCOSE_RAW_LOINC.has(raw.code)) {
      return raw.code;
    }
  }
  return undefined;
}

function extractIdentifier(
  raw: unknown,
  opts: {
    strict: boolean;
    entryIndex?: number;
    resourceType: string;
    path: string;
    clinicalUnmapped: FromBundleUnmappedItem[];
  },
): Shc2CgmIdentifier | undefined {
  if (!isRecord(raw)) return undefined;
  if (opts.strict) {
    for (const k of Object.keys(raw)) {
      if (!ALLOWED_IDENTIFIER_KEYS.has(k)) {
        opts.clinicalUnmapped.push({
          entryIndex: opts.entryIndex,
          resourceType: opts.resourceType,
          path: `${opts.path}.${k}`,
          reason: `Unsupported Identifier field "${k}" in strict cgm-agp mode`,
        });
      }
    }
  }
  const value = sanitizeText(raw.value, { maxBytes: 256, stripControlChars: true });
  if (!value) {
    if (opts.strict) {
      opts.clinicalUnmapped.push({
        entryIndex: opts.entryIndex,
        resourceType: opts.resourceType,
        path: `${opts.path}.value`,
        reason: "Identifier missing required non-empty value",
      });
    }
    return undefined;
  }
  if (opts.strict && typeof raw.value === "string" && utf8ByteLength(raw.value.trim()) > 256) {
    opts.clinicalUnmapped.push({
      entryIndex: opts.entryIndex,
      resourceType: opts.resourceType,
      path: `${opts.path}.value`,
      reason: "Identifier.value exceeds 256 UTF-8 byte limit",
    });
  }
  const system = sanitizeText(raw.system, { maxBytes: 256, stripControlChars: true });
  if (opts.strict && raw.system !== undefined && !system) {
    opts.clinicalUnmapped.push({
      entryIndex: opts.entryIndex,
      resourceType: opts.resourceType,
      path: `${opts.path}.system`,
      reason: "Invalid Identifier.system",
    });
  }
  if (opts.strict && typeof raw.system === "string" && utf8ByteLength(raw.system.trim()) > 256) {
    opts.clinicalUnmapped.push({
      entryIndex: opts.entryIndex,
      resourceType: opts.resourceType,
      path: `${opts.path}.system`,
      reason: "Identifier.system exceeds 256 UTF-8 byte limit",
    });
  }
  return system ? { system, value } : { value };
}

/** Recursively scans a JSON subtree in strict mode for extensions, modifierExtensions, primitive `_` extensions, and contained resources. */
function checkStrictTreePurity(
  node: unknown,
  entryIndex: number | undefined,
  resourceType: string,
  basePath: string,
  clinicalUnmapped: FromBundleUnmappedItem[],
): void {
  if (Array.isArray(node)) {
    for (let i = 0; i < node.length; i++) {
      checkStrictTreePurity(node[i], entryIndex, resourceType, `${basePath}[${i}]`, clinicalUnmapped);
    }
    return;
  }
  if (!isRecord(node)) return;
  for (const [k, v] of Object.entries(node)) {
    const p = basePath ? `${basePath}.${k}` : k;
    if (k === "extension" || k === "modifierExtension") {
      clinicalUnmapped.push({
        entryIndex,
        resourceType,
        path: p,
        reason: `Unsupported ${k} is forbidden in closed shc2-cgm-agp profile`,
      });
      continue;
    }
    if (k.startsWith("_")) {
      clinicalUnmapped.push({
        entryIndex,
        resourceType,
        path: p,
        reason: `Primitive extension "${k}" is forbidden in closed shc2-cgm-agp profile`,
      });
      continue;
    }
    if (k === "contained") {
      clinicalUnmapped.push({
        entryIndex,
        resourceType,
        path: p,
        reason: "Contained resources are forbidden in closed shc2-cgm-agp profile",
      });
      continue;
    }
    checkStrictTreePurity(v, entryIndex, resourceType, p, clinicalUnmapped);
  }
}

function checkStrictMeta(
  meta: unknown,
  entryIndex: number | undefined,
  resourceType: string,
  allowCodecDerivedTag: boolean,
  clinicalUnmapped: FromBundleUnmappedItem[],
): void {
  if (meta === undefined) return;
  if (!isRecord(meta)) {
    clinicalUnmapped.push({
      entryIndex,
      resourceType,
      path: "meta",
      reason: "Invalid meta object",
    });
    return;
  }
  for (const k of Object.keys(meta)) {
    if (k === "profile") continue;
    if (k === "tag" && allowCodecDerivedTag) {
      if (!Array.isArray(meta.tag) || meta.tag.length > 1) {
        clinicalUnmapped.push({
          entryIndex,
          resourceType,
          path: "meta.tag",
          reason: "Derived summary meta.tag supports at most 1 codec-derived tag",
        });
      } else if (meta.tag.length === 1) {
        const t = meta.tag[0];
        if (!isRecord(t) || t.system !== CODEC_PROVENANCE_SYSTEM || t.code !== "codec-derived") {
          clinicalUnmapped.push({
            entryIndex,
            resourceType,
            path: "meta.tag",
            reason: "Only codec-provenance#codec-derived tag is allowed on summary Observations",
          });
        }
      }
      continue;
    }
    clinicalUnmapped.push({
      entryIndex,
      resourceType,
      path: `meta.${k}`,
      reason: `Unsupported meta.${k} in closed shc2-cgm-agp profile`,
    });
  }
}

function checkStrictReference(
  ref: unknown,
  refMap: BundleRefMap,
  container: FhirResource,
  entryIndex: number,
  resourceType: string,
  path: string,
  clinicalUnmapped: FromBundleUnmappedItem[],
): void {
  if (!isRecord(ref)) {
    clinicalUnmapped.push({ entryIndex, resourceType, path, reason: "Invalid Reference object" });
    return;
  }
  for (const k of Object.keys(ref)) {
    if (!ALLOWED_REFERENCE_KEYS.has(k)) {
      clinicalUnmapped.push({
        entryIndex,
        resourceType,
        path: `${path}.${k}`,
        reason: `Unsupported Reference field "${k}" in closed shc2-cgm-agp profile`,
      });
    }
  }
  if (typeof ref.reference !== "string" || !ref.reference.trim()) {
    clinicalUnmapped.push({ entryIndex, resourceType, path: `${path}.reference`, reason: "Missing Reference.reference" });
    return;
  }
  const target = refMap.resolve(ref, container);
  if (!target || target.entryIndex < 0) {
    clinicalUnmapped.push({
      entryIndex,
      resourceType,
      path: `${path}.reference`,
      reason: `Dangling or contained reference "${ref.reference}" does not resolve to a Bundle entry`,
    });
  }
}

function checkAllowedKeys(
  obj: FhirResource,
  allowed: ReadonlySet<string>,
  entryIndex: number | undefined,
  resourceType: string,
  clinicalUnmapped: FromBundleUnmappedItem[],
): void {
  for (const k of Object.keys(obj)) {
    if (!allowed.has(k) && !k.startsWith("_") && k !== "extension" && k !== "modifierExtension" && k !== "contained") {
      clinicalUnmapped.push({
        entryIndex,
        resourceType,
        path: k,
        reason: `Unsupported ${resourceType}.${k} field is not representable in closed cgm-agp profile`,
      });
    }
  }
}

function extractMgdl(
  res: FhirResource,
  strict: boolean,
): { mgdl?: number; error?: string } {
  const checked = validateQuantity(res.valueQuantity, {
    label: "Glucose value",
    allowedUnits: GLUCOSE_UNITS,
    unitFamilies: GLUCOSE_UNIT_FAMILIES,
  });
  if (!checked.ok) {
    return { error: checked.reason };
  }

  const hasMolarLoinc = hasCoding(res.code, GLUCOSE_MOLAR_LOINC);
  const hasMassLoinc = hasCoding(res.code, GLUCOSE_MASS_LOINC);
  if (hasMolarLoinc && !hasMassLoinc && checked.normalizedUnit === "mg/dl") {
    return {
      error: `Contradictory molar glucose LOINC (${findMatchedGlucoseLoinc(res) ?? "moles/volume"}) paired with mass unit "${checked.unit}"`,
    };
  }
  if (hasMassLoinc && !hasMolarLoinc && checked.normalizedUnit === "mmol/l") {
    return {
      error: `Contradictory mass glucose LOINC (${findMatchedGlucoseLoinc(res) ?? "mass/volume"}) paired with molar unit "${checked.unit}"`,
    };
  }

  if (strict) {
    if (checked.normalizedUnit !== "mg/dl") {
      return { error: `Strict cgm-agp requires mg/dL readings (got "${checked.unit}")` };
    }
    if (!Number.isInteger(checked.value)) {
      return { error: `Strict cgm-agp requires exact integer mg/dL values (got ${checked.value})` };
    }
    const vq = res.valueQuantity as FhirResource;
    if (vq.system !== "http://unitsofmeasure.org" || vq.code !== "mg/dL") {
      return { error: `Strict cgm-agp requires UCUM system http://unitsofmeasure.org and code "mg/dL"` };
    }
  }

  const mgdl =
    checked.normalizedUnit === "mmol/l"
      ? Math.round(checked.value * MMOL_TO_MGDL)
      : Math.round(checked.value);

  if (mgdl < 20 || mgdl > 600) {
    return { error: `Glucose value ${mgdl} mg/dL outside cgm-agp bounds (20..600 mg/dL)` };
  }
  return { mgdl };
}

function extractDevice(
  res: FhirResource,
  entryIndex: number,
  strict: boolean,
  clinicalUnmapped: FromBundleUnmappedItem[],
): Shc2CgmAgpDevice | undefined {
  if (strict) {
    checkAllowedKeys(res, ALLOWED_DEVICE_KEYS, entryIndex, "Device", clinicalUnmapped);
    checkStrictMeta(res.meta, entryIndex, "Device", false, clinicalUnmapped);
    checkStrictTreePurity(res, entryIndex, "Device", "", clinicalUnmapped);
  }

  let name: string | undefined;
  if (Array.isArray(res.deviceName)) {
    if (strict && res.deviceName.length !== 1) {
      clinicalUnmapped.push({
        entryIndex,
        resourceType: "Device",
        path: "deviceName",
        reason: `Closed cgm-agp Device requires exactly 1 deviceName entry (got ${res.deviceName.length})`,
      });
    }
    for (const dn of res.deviceName) {
      if (isRecord(dn)) {
        if (strict) {
          for (const k of Object.keys(dn)) {
            if (!ALLOWED_DEVICE_NAME_KEYS.has(k)) {
              clinicalUnmapped.push({
                entryIndex,
                resourceType: "Device",
                path: `deviceName.${k}`,
                reason: `Unsupported Device.deviceName.${k} in closed cgm-agp profile`,
              });
            }
          }
          if (dn.type !== "user-friendly-name") {
            clinicalUnmapped.push({
              entryIndex,
              resourceType: "Device",
              path: "deviceName.type",
              reason: `HL7 CGM IG cgm-device requires deviceName.type="user-friendly-name" (got ${String(dn.type)})`,
            });
          }
        }
        name = sanitizeText(dn.name, { maxBytes: 80, stripControlChars: true });
        if (name) break;
      }
    }
  } else if (strict) {
    clinicalUnmapped.push({
      entryIndex,
      resourceType: "Device",
      path: "deviceName",
      reason: "HL7 CGM IG cgm-device requires deviceName",
    });
  }

  const manufacturer = sanitizeText(res.manufacturer, { maxBytes: 64, stripControlChars: true });
  const serialNumber = sanitizeText(res.serialNumber, { maxBytes: 64, stripControlChars: true });
  const modelNumber = sanitizeText(res.modelNumber, { maxBytes: 64, stripControlChars: true });

  if (!name && !strict) {
    name = sanitizeText(
      [res.manufacturer, res.modelNumber].filter((x) => typeof x === "string" && x.trim()).join(" ") ||
        codeableConceptLabel(res.type),
      { maxBytes: 80, stripControlChars: true },
    );
  }

  let identifier: Shc2CgmIdentifier | undefined;
  if (Array.isArray(res.identifier)) {
    if (strict && res.identifier.length !== 1) {
      clinicalUnmapped.push({
        entryIndex,
        resourceType: "Device",
        path: "identifier",
        reason: `Closed cgm-agp Device requires exactly 1 identifier (got ${res.identifier.length})`,
      });
    }
    for (const rawId of res.identifier) {
      identifier = extractIdentifier(rawId, {
        strict,
        entryIndex,
        resourceType: "Device",
        path: "identifier[0]",
        clinicalUnmapped,
      });
      if (identifier) break;
    }
  } else if (strict) {
    clinicalUnmapped.push({
      entryIndex,
      resourceType: "Device",
      path: "identifier",
      reason: "HL7 CGM IG cgm-device requires Device.identifier",
    });
  }

  let udiCarrier: Shc2CgmUdiCarrier | undefined;
  if (Array.isArray(res.udiCarrier)) {
    if (strict && res.udiCarrier.length !== 1) {
      clinicalUnmapped.push({
        entryIndex,
        resourceType: "Device",
        path: "udiCarrier",
        reason: `Closed cgm-agp Device supports at most 1 udiCarrier entry (got ${res.udiCarrier.length})`,
      });
    }
    const rawUdi = res.udiCarrier[0];
    if (isRecord(rawUdi)) {
      if (strict) {
        for (const k of Object.keys(rawUdi)) {
          if (!ALLOWED_UDI_KEYS.has(k)) {
            clinicalUnmapped.push({
              entryIndex,
              resourceType: "Device",
              path: `udiCarrier.${k}`,
              reason: `Unsupported Device.udiCarrier.${k} in closed cgm-agp profile`,
            });
          }
        }
      }
      const di = sanitizeText(rawUdi.deviceIdentifier, { maxBytes: 128, stripControlChars: true });
      const hrf = sanitizeText(rawUdi.carrierHRF, { maxBytes: 128, stripControlChars: true });
      if (di || hrf) {
        udiCarrier = {
          ...(di ? { deviceIdentifier: di } : {}),
          ...(hrf ? { carrierHRF: hrf } : {}),
        };
      } else if (strict) {
        clinicalUnmapped.push({
          entryIndex,
          resourceType: "Device",
          path: "udiCarrier[0]",
          reason: "udiCarrier must contain deviceIdentifier or carrierHRF",
        });
      }
    }
  }

  if (!name) return undefined;
  if (!identifier) {
    if (strict) return undefined;
    // Best-effort fallback for minimal FHIR Device entries lacking Device.identifier
    identifier = { value: serialNumber ?? name };
  }

  return {
    resourceType: "Device",
    id: "1",
    meta: { profile: [SHC2_CGM_AGP_DEVICE_PROFILE] },
    identifier: [identifier],
    ...(udiCarrier ? { udiCarrier: [udiCarrier] } : {}),
    ...(manufacturer ? { manufacturer } : {}),
    ...(serialNumber ? { serialNumber } : {}),
    deviceName: [{ name, type: "user-friendly-name" }],
    ...(modelNumber ? { modelNumber } : {}),
  };
}

function extractDeviceRef(
  res: FhirResource,
  refMap: BundleRefMap,
): { deviceEntryIndex?: number; deviceRefKey?: string } {
  if (!res.device) return {};
  const devTarget = refMap.resolve(res.device, res);
  if (devTarget && devTarget.resourceType === "Device") {
    if (devTarget.entryIndex >= 0) {
      return { deviceEntryIndex: devTarget.entryIndex, deviceRefKey: `entry:${devTarget.entryIndex}` };
    }
    return { deviceRefKey: `contained:${devTarget.id ?? ""}` };
  }
  if (isRecord(res.device) && typeof res.device.reference === "string" && res.device.reference.trim()) {
    return { deviceRefKey: `ref:${res.device.reference.trim()}` };
  }
  if (isRecord(res.device) && typeof res.device.display === "string" && res.device.display.trim()) {
    return { deviceRefKey: `display:${res.device.display.trim()}` };
  }
  return {};
}

export function canProjectCgmBundle(bundle: unknown): number {
  if (!isFhirBundle(bundle) || !Array.isArray(bundle.entry) || bundle.entry.length === 0) {
    return 0;
  }
  const refMap = buildBundleRefMap(bundle);
  const scope = validateSinglePatientScope(refMap);
  if (!scope.ok) return 0;

  let glucoseCount = 0;
  let interstitialCount = 0;
  let summaryCount = 0;
  let hasIpsComp = false;
  let otherClinical = 0;

  for (const e of refMap.entries) {
    if (e.resourceType === "Composition" && hasCoding(e.resource.type, ["60591-5"])) {
      hasIpsComp = true;
    } else if (e.resourceType === "Observation") {
      if (isRawGlucoseObs(e.resource, refMap)) {
        if (
          e.resource.status === "final" &&
          isResourceSubjectValid(e.resource, refMap, scope) &&
          extractObservationTimestamp(e.resource).parsed !== undefined &&
          extractMgdl(e.resource, false).mgdl !== undefined
        ) {
          glucoseCount++;
          if (hasCoding(e.resource.code, CGM_INTERSTITIAL_LOINC)) interstitialCount++;
        }
      } else if (isDerivedCgmSummary(e.resource, refMap)) {
        summaryCount++;
      } else {
        otherClinical++;
      }
    } else if (
      e.resourceType !== "Patient" &&
      e.resourceType !== "Device" &&
      e.resourceType !== "Organization" &&
      e.resourceType !== "Practitioner"
    ) {
      otherClinical++;
    }
  }

  if (glucoseCount === 0) return 0;
  if (hasIpsComp) return 15;
  if ((interstitialCount > 0 || summaryCount > 0) && otherClinical === 0) return 95;
  if (interstitialCount > 0 || summaryCount > 0) return 85;
  if (otherClinical === 0) return 85;
  return 70;
}

interface ExtractedGlucose {
  entryIndex: number;
  resource: FhirResource;
  parsedTs: ParsedFhirTimestamp;
  tsPath: "effectiveDateTime" | "effectiveInstant";
  mgdl: number;
  deviceEntryIndex?: number;
  deviceRefKey?: string;
}

export function fromBundle(
  bundle: unknown,
  options?: CgmFromBundleOptions,
): FromBundleResult<CgmCardContents> {
  if (!isFhirBundle(bundle)) {
    throw new Error("Input is not a FHIR Bundle");
  }

  const declaresClosedProfile = hasBundleProfile(bundle, SHC2_CGM_AGP_BUNDLE_PROFILE);
  const strict = options?.strict === true || declaresClosedProfile;

  const refMap = buildBundleRefMap(bundle);
  const scope = validateSinglePatientScope(refMap);
  if (!scope.ok) {
    throw new Error(scope.reason);
  }

  const sourceEntries = Array.isArray(bundle.entry) ? bundle.entry.length : 0;
  const clinicalUnmapped: FromBundleUnmappedItem[] = [];
  const structuralIgnored: FromBundleIgnoredItem[] = [];
  const mappedEntries = new Set<number>();
  const skippedEntries = new Set<number>();

  // 0. Bundle-level strict checks & optional Bundle.identifier / Bundle.timestamp
  if (strict) {
    checkAllowedKeys(bundle, ALLOWED_BUNDLE_KEYS, undefined, "Bundle", clinicalUnmapped);
    checkStrictMeta(bundle.meta, undefined, "Bundle", false, clinicalUnmapped);
    for (const [k, v] of Object.entries(bundle)) {
      if (k === "entry") continue;
      if (k === "extension" || k === "modifierExtension" || k.startsWith("_")) {
        clinicalUnmapped.push({
          resourceType: "Bundle",
          path: k,
          reason: `Unsupported Bundle.${k} is forbidden in closed shc2-cgm-agp profile`,
        });
      } else if (isRecord(v) || Array.isArray(v)) {
        checkStrictTreePurity(v, undefined, "Bundle", k, clinicalUnmapped);
      }
    }
    if (bundle.type !== "collection") {
      clinicalUnmapped.push({
        resourceType: "Bundle",
        path: "type",
        reason: `Closed shc2-cgm-agp Bundle requires type="collection" (got ${String(bundle.type)})`,
      });
    }
    if (Array.isArray(bundle.entry)) {
      const seenUrls = new Set<string>();
      for (let i = 0; i < bundle.entry.length; i++) {
        const rawEntry = bundle.entry[i];
        if (!isRecord(rawEntry)) continue;
        for (const k of Object.keys(rawEntry)) {
          if (!ALLOWED_ENTRY_KEYS.has(k)) {
            clinicalUnmapped.push({
              entryIndex: i,
              resourceType: "Bundle",
              path: `entry[${i}].${k}`,
              reason: `Unsupported Bundle.entry.${k} in closed shc2-cgm-agp profile`,
            });
          }
        }
        const fu = typeof rawEntry.fullUrl === "string" ? rawEntry.fullUrl.trim() : "";
        if (!fu) {
          clinicalUnmapped.push({
            entryIndex: i,
            resourceType: "Bundle",
            path: `entry[${i}].fullUrl`,
            reason: "Bundle.entry.fullUrl is required in closed shc2-cgm-agp profile",
          });
        } else if (seenUrls.has(fu)) {
          clinicalUnmapped.push({
            entryIndex: i,
            resourceType: "Bundle",
            path: `entry[${i}].fullUrl`,
            reason: `Duplicate Bundle.entry.fullUrl "${fu}"`,
          });
        } else {
          seenUrls.add(fu);
        }
      }
    }
  }

  let bundleIdentifier: Shc2CgmIdentifier | undefined;
  if (bundle.identifier !== undefined) {
    bundleIdentifier = extractIdentifier(bundle.identifier, {
      strict,
      resourceType: "Bundle",
      path: "identifier",
      clinicalUnmapped,
    });
  }

  let bundleTimestamp: string | undefined;
  if (typeof bundle.timestamp === "string" && bundle.timestamp.trim()) {
    const ts = bundle.timestamp.trim();
    if (isValidFhirInstantStr(ts)) {
      bundleTimestamp = ts;
    } else if (strict) {
      clinicalUnmapped.push({
        resourceType: "Bundle",
        path: "timestamp",
        reason: `Invalid Bundle.timestamp FHIR instant "${ts}"`,
      });
    }
  } else if (strict && bundle.timestamp !== undefined) {
    clinicalUnmapped.push({
      resourceType: "Bundle",
      path: "timestamp",
      reason: "Invalid Bundle.timestamp",
    });
  }

  // 1. Patient (always emitted at resource:0 in closed Shc2CgmAgpBundle)
  const patientResource: Shc2CgmAgpPatient = {
    resourceType: "Patient",
    id: "0",
    meta: { profile: [SHC2_CGM_AGP_PATIENT_PROFILE] },
  };
  const patEntry = scope.primaryPatient;
  if (patEntry) {
    const pRes = patEntry.resource;
    mappedEntries.add(patEntry.entryIndex);
    checkResourceNarrative(pRes, patEntry.entryIndex, clinicalUnmapped, structuralIgnored);
    recordStructuralMeta(pRes, patEntry.entryIndex, structuralIgnored);
    checkPatientSafetyFields(pRes, patEntry.entryIndex, "cgm-agp", clinicalUnmapped);

    if (strict) {
      checkAllowedKeys(pRes, ALLOWED_PATIENT_KEYS, patEntry.entryIndex, "Patient", clinicalUnmapped);
      checkStrictMeta(pRes.meta, patEntry.entryIndex, "Patient", false, clinicalUnmapped);
      checkStrictTreePurity(pRes, patEntry.entryIndex, "Patient", "", clinicalUnmapped);
    }

    let patIdentifier: Shc2CgmIdentifier | undefined;
    if (Array.isArray(pRes.identifier)) {
      if (strict && pRes.identifier.length !== 1) {
        clinicalUnmapped.push({
          entryIndex: patEntry.entryIndex,
          resourceType: "Patient",
          path: "identifier",
          reason: `Closed cgm-agp Patient supports at most 1 identifier (got ${pRes.identifier.length})`,
        });
      }
      for (const rawId of pRes.identifier) {
        patIdentifier = extractIdentifier(rawId, {
          strict,
          entryIndex: patEntry.entryIndex,
          resourceType: "Patient",
          path: "identifier[0]",
          clinicalUnmapped,
        });
        if (patIdentifier) break;
      }
    }

    if (strict && Array.isArray(pRes.name)) {
      if (pRes.name.length !== 1) {
        clinicalUnmapped.push({
          entryIndex: patEntry.entryIndex,
          resourceType: "Patient",
          path: "name",
          reason: `Closed cgm-agp Patient supports at most 1 name entry (got ${pRes.name.length})`,
        });
      }
      const n0 = pRes.name[0];
      if (isRecord(n0)) {
        for (const k of Object.keys(n0)) {
          if (!ALLOWED_HUMAN_NAME_KEYS.has(k)) {
            clinicalUnmapped.push({
              entryIndex: patEntry.entryIndex,
              resourceType: "Patient",
              path: `name[0].${k}`,
              reason: `Unsupported Patient.name.${k} in closed cgm-agp profile`,
            });
          }
        }
        if (Array.isArray(n0.given) && n0.given.length > 4) {
          clinicalUnmapped.push({
            entryIndex: patEntry.entryIndex,
            resourceType: "Patient",
            path: "name[0].given",
            reason: `Patient.name.given exceeds 4 entries (got ${n0.given.length})`,
          });
        }
      }
    }

    const hn = extractHumanName(pRes.name, { maxNameBytes: 64, maxGiven: 4, stripControlChars: true });
    const hasName = Boolean(hn.family || (hn.given && hn.given.length > 0));
    const gender =
      typeof pRes.gender === "string" && VALID_GENDERS.has(pRes.gender as AdministrativeGender)
        ? (pRes.gender as AdministrativeGender)
        : undefined;
    if (strict && pRes.gender !== undefined && !gender) {
      clinicalUnmapped.push({
        entryIndex: patEntry.entryIndex,
        resourceType: "Patient",
        path: "gender",
        reason: `Invalid Patient.gender "${String(pRes.gender)}"`,
      });
    }
    const birthDate = extractIsoDate(pRes.birthDate, 1900, 2099);
    if (strict && pRes.birthDate !== undefined && !birthDate) {
      clinicalUnmapped.push({
        entryIndex: patEntry.entryIndex,
        resourceType: "Patient",
        path: "birthDate",
        reason: `Invalid Patient.birthDate "${String(pRes.birthDate)}"`,
      });
    }

    if (patIdentifier) patientResource.identifier = [patIdentifier];
    if (hasName) {
      patientResource.name = [
        {
          ...(hn.family ? { family: hn.family } : {}),
          ...(hn.given && hn.given.length > 0 ? { given: hn.given } : {}),
        },
      ];
    }
    if (gender) patientResource.gender = gender;
    if (birthDate) patientResource.birthDate = birthDate;
  } else if (strict) {
    clinicalUnmapped.push({
      resourceType: "Patient",
      reason: "Closed shc2-cgm-agp Bundle requires exactly 1 Patient entry",
    });
  }

  // 2. Scan Observations: separate derived AGP summaries and raw glucose readings
  const rawReadings: ExtractedGlucose[] = [];

  for (const e of refMap.entries) {
    if (e.resourceType !== "Observation") continue;
    const res = e.resource;

    if (isDerivedCgmSummary(res, refMap)) {
      checkResourceNarrative(res, e.entryIndex, clinicalUnmapped, structuralIgnored);
      if (strict) {
        checkAllowedKeys(res, ALLOWED_SUMMARY_OBS_KEYS, e.entryIndex, "Observation", clinicalUnmapped);
        checkStrictMeta(res.meta, e.entryIndex, "Observation", true, clinicalUnmapped);
        checkStrictTreePurity(res, e.entryIndex, "Observation", "", clinicalUnmapped);
        checkExactStatus(res, e.entryIndex, "status", "final", "cgm-agp", clinicalUnmapped);
        checkResourceSubject(res, e.entryIndex, refMap, scope, clinicalUnmapped);
        if (res.subject !== undefined) {
          checkStrictReference(res.subject, refMap, res, e.entryIndex, "Observation", "subject", clinicalUnmapped);
        }
        if (Array.isArray(res.hasMember)) {
          for (let mi = 0; mi < res.hasMember.length; mi++) {
            checkStrictReference(
              res.hasMember[mi],
              refMap,
              res,
              e.entryIndex,
              "Observation",
              `hasMember[${mi}]`,
              clinicalUnmapped,
            );
          }
        }
      }
      structuralIgnored.push({
        entryIndex: e.entryIndex,
        resourceType: "Observation",
        reason: "Derived CGM/AGP summary observation ignored (re-synthesized by cgm-agp codec)",
      });
      continue;
    }

    if (!isRawGlucoseObs(res, refMap)) continue;

    if (strict) {
      checkAllowedKeys(res, ALLOWED_RAW_OBS_KEYS, e.entryIndex, "Observation", clinicalUnmapped);
      checkStrictMeta(res.meta, e.entryIndex, "Observation", false, clinicalUnmapped);
      checkStrictTreePurity(res, e.entryIndex, "Observation", "", clinicalUnmapped);
      if (res.subject !== undefined) {
        checkStrictReference(res.subject, refMap, res, e.entryIndex, "Observation", "subject", clinicalUnmapped);
      }
      if (res.device !== undefined) {
        checkStrictReference(res.device, refMap, res, e.entryIndex, "Observation", "device", clinicalUnmapped);
      }
      if (isRecord(res.valueQuantity)) {
        for (const k of Object.keys(res.valueQuantity)) {
          if (!ALLOWED_QUANTITY_KEYS.has(k)) {
            clinicalUnmapped.push({
              entryIndex: e.entryIndex,
              resourceType: "Observation",
              path: `valueQuantity.${k}`,
              reason: `Unsupported Observation.valueQuantity.${k} in closed shc2-cgm-agp profile`,
            });
          }
        }
      }
      if (!hasCoding(res.code, ["99504-3"])) {
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          path: "code",
          reason: "Closed shc2-cgm-agp profile requires LOINC 99504-3 for glucose readings",
        });
      }
    }

    const subjectOk = checkResourceSubject(res, e.entryIndex, refMap, scope, clinicalUnmapped);
    const statusOk = checkExactStatus(res, e.entryIndex, "status", "final", "cgm-agp", clinicalUnmapped);
    if (!subjectOk || !statusOk) {
      skippedEntries.add(e.entryIndex);
      continue;
    }

    const { parsed: parsedTs, path: tsPath } = extractObservationTimestamp(res);
    if (!parsedTs) {
      skippedEntries.add(e.entryIndex);
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: "Observation",
        path: tsPath,
        reason: "Glucose observation missing valid ISO timestamp (1970..2099); skipped",
        summary: summarizeResource(res),
      });
      continue;
    }

    const { mgdl, error } = extractMgdl(res, strict);
    if (mgdl === undefined) {
      skippedEntries.add(e.entryIndex);
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: "Observation",
        path: "valueQuantity",
        reason: `${error ?? "Invalid glucose value"}; skipped`,
        summary: summarizeResource(res),
      });
      continue;
    }

    const { deviceEntryIndex, deviceRefKey } = extractDeviceRef(res, refMap);

    rawReadings.push({
      entryIndex: e.entryIndex,
      resource: res,
      parsedTs,
      tsPath,
      mgdl,
      deviceEntryIndex,
      deviceRefKey,
    });
  }

  if (rawReadings.length === 0) {
    if (strict && clinicalUnmapped.length > 0) {
      const preview = clinicalUnmapped
        .slice(0, 3)
        .map((u) => `${u.resourceType}${u.path ? `.${u.path}` : ""}: ${u.reason}`)
        .join("; ");
      throw new FromBundleStrictError(
        `Strict cgm-agp projection refused ${clinicalUnmapped.length} unmapped clinical item(s): ${preview}`,
        clinicalUnmapped,
        sourceEntries,
        mappedEntries.size,
      );
    }
    throw new Error("Bundle contains no valid finalized glucose readings for cgm-agp");
  }

  // 3. Analyze UTC offsets, guard against mixed naive/explicit timestamps, sort, pick precision, dedupe, cap to 16384
  const offsetSummary = analyzeTimestampOffsets(rawReadings.map((r) => r.parsedTs));
  const offsetMinutes = offsetSummary.dominantOffsetMinutes;
  const sign = offsetMinutes < 0 ? "-" : "+";
  const absOff = Math.abs(offsetMinutes);
  const utcOffset = `${sign}${String(Math.floor(absOff / 60)).padStart(2, "0")}:${String(absOff % 60).padStart(2, "0")}`;

  let offsetEligible = rawReadings;
  if (offsetSummary.hasMixedNaiveAndExplicit) {
    offsetEligible = [];
    for (const r of rawReadings) {
      if (!r.parsedTs.hasExplicitOffset) {
        skippedEntries.add(r.entryIndex);
        clinicalUnmapped.push({
          entryIndex: r.entryIndex,
          resourceType: "Observation",
          path: r.tsPath,
          reason: `Naive (no-offset) timestamp cannot be unambiguously aligned with explicit UTC offset ${utcOffset} without silently shifting time; excluded`,
          summary: summarizeResource(r.resource),
        });
      } else {
        offsetEligible.push(r);
      }
    }
  } else if (offsetSummary.explicitCount === 0 && offsetSummary.naiveCount > 0) {
    clinicalUnmapped.push({
      resourceType: "Observation",
      path: "effectiveDateTime",
      reason: "Glucose reading timestamps lacked explicit UTC offsets; emitted with +00:00",
    });
  }

  offsetEligible.sort((a, b) => a.parsedTs.utcSeconds - b.parsedTs.utcSeconds || a.entryIndex - b.entryIndex);

  // Use second precision if any reading carries non-zero seconds or two distinct readings share the same minute.
  let needsSecondPrecision = offsetEligible.some((r) => r.parsedTs.hasSeconds && r.parsedTs.second !== 0);
  if (!needsSecondPrecision) {
    for (let i = 1; i < offsetEligible.length; i++) {
      const prev = offsetEligible[i - 1]!.parsedTs.utcSeconds;
      const cur = offsetEligible[i]!.parsedTs.utcSeconds;
      if (cur !== prev && Math.floor(cur / 60) === Math.floor(prev / 60)) {
        needsSecondPrecision = true;
        break;
      }
    }
  }
  const timePrecision: "minute" | "second" = needsSecondPrecision ? "second" : "minute";

  const deduped: Array<ExtractedGlucose & { formattedTime: string; tickSec: number }> = [];
  for (const r of offsetEligible) {
    const tickSec =
      timePrecision === "minute" ? Math.floor(r.parsedTs.utcSeconds / 60) * 60 : r.parsedTs.utcSeconds;
    // Closed Shc2CgmAgpSensorReading always emits explicit :SS seconds (YYYY-MM-DDTHH:MM:SS±HH:MM).
    const formattedTime = formatLocalTimestamp(tickSec, offsetMinutes, "second");
    if (!formattedTime) {
      skippedEntries.add(r.entryIndex);
      clinicalUnmapped.push({
        entryIndex: r.entryIndex,
        resourceType: "Observation",
        path: r.tsPath,
        reason: "Timestamp falls outside cgm-agp range (1970..2099) after UTC offset conversion; skipped",
        summary: summarizeResource(r.resource),
      });
      continue;
    }
    const prev = deduped[deduped.length - 1];
    if (prev && prev.formattedTime === formattedTime) {
      skippedEntries.add(r.entryIndex);
      clinicalUnmapped.push({
        entryIndex: r.entryIndex,
        resourceType: "Observation",
        path: r.tsPath,
        reason: `Duplicate timestamp ${formattedTime} dropped (cgm-agp requires strictly increasing timestamps)`,
        summary: `${r.mgdl} mg/dL at ${formattedTime}`,
      });
      continue;
    }
    deduped.push({ ...r, formattedTime, tickSec });
  }

  let kept = deduped;
  if (deduped.length > MAX_READINGS) {
    const overflow = deduped.slice(0, deduped.length - MAX_READINGS);
    for (const o of overflow) {
      skippedEntries.add(o.entryIndex);
      clinicalUnmapped.push({
        entryIndex: o.entryIndex,
        resourceType: "Observation",
        reason: `Oldest reading trimmed to satisfy cgm-agp maximum of ${MAX_READINGS} readings`,
        summary: `${o.mgdl} mg/dL at ${o.formattedTime}`,
      });
    }
    kept = deduped.slice(deduped.length - MAX_READINGS);
  }

  if (kept.length === 0) {
    throw new Error("Bundle contains no valid finalized glucose readings for cgm-agp");
  }

  const keptReferencedDeviceEntries = new Set<number>();
  const keptDeviceRefKeys = new Set<string>();

  for (const r of kept) {
    mappedEntries.add(r.entryIndex);
    checkResourceNarrative(r.resource, r.entryIndex, clinicalUnmapped, structuralIgnored);
    recordStructuralMeta(r.resource, r.entryIndex, structuralIgnored);

    if (r.deviceEntryIndex !== undefined) keptReferencedDeviceEntries.add(r.deviceEntryIndex);
    if (r.deviceRefKey) keptDeviceRefKeys.add(r.deviceRefKey);

    if (!hasCoding(r.resource.code, CGM_INTERSTITIAL_LOINC)) {
      const matchedCode = findMatchedGlucoseLoinc(r.resource) ?? "non-interstitial";
      clinicalUnmapped.push({
        entryIndex: r.entryIndex,
        resourceType: "Observation",
        path: "code",
        reason: `Non-interstitial glucose LOINC (${matchedCode}) projected into cgm-agp, which decodes readings as interstitial glucose (LOINC 99504-3)`,
        summary: summarizeResource(r.resource),
      });
    }
  }

  // 4. Device (optional; prefer one referenced by kept glucose observations; log multi-device re-attribution)
  let deviceResource: Shc2CgmAgpDevice | undefined;
  const deviceEntries = refMap.entries.filter((e) => e.resourceType === "Device");
  const devEntry =
    deviceEntries.find((e) => keptReferencedDeviceEntries.has(e.entryIndex)) ??
    deviceEntries[0];
  if (devEntry) {
    const extracted = extractDevice(devEntry.resource, devEntry.entryIndex, strict, clinicalUnmapped);
    if (extracted) {
      deviceResource = extracted;
      mappedEntries.add(devEntry.entryIndex);
      checkResourceNarrative(devEntry.resource, devEntry.entryIndex, clinicalUnmapped, structuralIgnored);
      recordStructuralMeta(devEntry.resource, devEntry.entryIndex, structuralIgnored);
    }
  }
  if (strict && deviceEntries.length > 1) {
    clinicalUnmapped.push({
      resourceType: "Device",
      reason: `Closed shc2-cgm-agp Bundle allows at most 1 Device entry (got ${deviceEntries.length})`,
    });
  }
  if (keptDeviceRefKeys.size > 1) {
    clinicalUnmapped.push({
      resourceType: "Observation",
      path: "device",
      reason: `Multiple distinct devices (${keptDeviceRefKeys.size}) referenced across glucose readings; cgm-agp assigns a single Device to all readings`,
    });
  }

  // 5. Sweep remaining unmapped entries
  const ignoredEntryIndices = new Set(
    structuralIgnored.filter((i) => i.entryIndex !== undefined && !i.path).map((i) => i.entryIndex!),
  );
  const reportedUnmappedIndices = new Set(
    clinicalUnmapped.filter((u) => u.entryIndex !== undefined).map((u) => u.entryIndex!),
  );

  for (const e of refMap.entries) {
    if (
      mappedEntries.has(e.entryIndex) ||
      skippedEntries.has(e.entryIndex) ||
      ignoredEntryIndices.has(e.entryIndex) ||
      reportedUnmappedIndices.has(e.entryIndex)
    ) {
      continue;
    }
    checkResourceNarrative(e.resource, e.entryIndex, clinicalUnmapped, structuralIgnored);
    clinicalUnmapped.push({
      entryIndex: e.entryIndex,
      resourceType: e.resourceType,
      reason: `Resource type ${e.resourceType} is not supported by cgm-agp closed FHIR profile`,
      summary: summarizeResource(e.resource),
    });
  }

  if (strict && clinicalUnmapped.length > 0) {
    const preview = clinicalUnmapped
      .slice(0, 3)
      .map((u) => `${u.resourceType}${u.path ? `.${u.path}` : ""}: ${u.reason}`)
      .join("; ");
    throw new FromBundleStrictError(
      `Strict cgm-agp projection refused ${clinicalUnmapped.length} unmapped clinical item(s): ${preview}`,
      clinicalUnmapped,
      sourceEntries,
      mappedEntries.size,
    );
  }

  // Build closed Shc2CgmAgpBundle card contents (primary clinical resources; shc_decode synthesizes AGP summaries).
  const entries: Shc2CgmAgpBundleEntry[] = [];
  let nextIdx = 0;
  entries.push({ fullUrl: `resource:${nextIdx++}`, resource: patientResource });
  if (deviceResource) {
    entries.push({ fullUrl: `resource:${nextIdx++}`, resource: deviceResource });
  }
  for (let i = 0; i < kept.length; i++) {
    const r = kept[i]!;
    const readingObs: Shc2CgmAgpSensorReading = {
      resourceType: "Observation",
      id: `g-${i}`,
      meta: { profile: [SHC2_CGM_AGP_SENSOR_READING_PROFILE] },
      status: "final",
      category: [
        {
          coding: [
            {
              system: "http://terminology.hl7.org/CodeSystem/observation-category",
              code: "laboratory",
              display: "Laboratory",
            },
          ],
        },
      ],
      code: {
        coding: [
          {
            system: "http://loinc.org",
            code: "99504-3",
            display: "Glucose [Mass/volume] in Interstitial fluid",
          },
        ],
      },
      subject: { reference: "resource:0" },
      ...(deviceResource ? { device: { reference: "resource:1" } } : {}),
      effectiveDateTime: r.formattedTime,
      valueQuantity: {
        value: r.mgdl,
        unit: "mg/dl",
        system: "http://unitsofmeasure.org",
        code: "mg/dL",
      },
    };
    entries.push({ fullUrl: `resource:${nextIdx++}`, resource: readingObs });
  }

  const closedBundle: Shc2CgmAgpBundle = {
    resourceType: "Bundle",
    meta: { profile: [SHC2_CGM_AGP_BUNDLE_PROFILE] },
    ...(bundleIdentifier ? { identifier: bundleIdentifier } : {}),
    type: "collection",
    ...(bundleTimestamp ? { timestamp: bundleTimestamp } : {}),
    entry: entries,
  };

  const model: CgmCardContents = { bundle: closedBundle };

  return {
    codecName: "cgm-agp",
    igLabel: "HL7 FHIR R4 Continuous Glucose Monitoring (CGM IG 1.0.0 / AGP)",
    model,
    clinicalUnmapped,
    structuralIgnored,
    sourceEntries,
    mappedEntries: mappedEntries.size,
  };
}

export const CGM_AGP_FROM_BUNDLE: FromBundleProcessor<CgmCardContents> = {
  codecName: "cgm-agp",
  igLabel: "HL7 FHIR R4 Continuous Glucose Monitoring (CGM IG 1.0.0 / AGP)",
  canProject: canProjectCgmBundle,
  fromBundle,
};
