import type {
  EcgStripBundleCard,
  EcgStripCardContents,
  Shc2EcgStripBundle,
  Shc2EcgStripBundleEntry,
  Shc2EcgStripCodeableConcept,
  Shc2EcgStripDerivedLeadObservation,
  Shc2EcgStripDevice,
  Shc2EcgStripInterpretation,
  Shc2EcgStripLeadObservation,
  Shc2EcgStripPatient,
  ShlInput,
} from "./types.ts";

export type {
  DerivedLimbMdcCode,
  EcgDate,
  EcgDateTime,
  EcgStripBundleCard,
  EcgStripCardContents,
  EcgStripShlinkOnlyCard,
  FhirId,
  Shc2EcgStripAnnotation,
  Shc2EcgStripBundle,
  Shc2EcgStripBundleEntry,
  Shc2EcgStripCodeableConcept,
  Shc2EcgStripCoding,
  Shc2EcgStripDerivedLeadCode,
  Shc2EcgStripDerivedLeadObservation,
  Shc2EcgStripDerivedMeta,
  Shc2EcgStripDevice,
  Shc2EcgStripDeviceName,
  Shc2EcgStripDeviceVersion,
  Shc2EcgStripHumanName,
  Shc2EcgStripInterpretation,
  Shc2EcgStripLeadObservation,
  Shc2EcgStripMeta,
  Shc2EcgStripOriginQuantity,
  Shc2EcgStripPatient,
  Shc2EcgStripProcedureCategory,
  Shc2EcgStripProvenanceTag,
  Shc2EcgStripReference,
  Shc2EcgStripResource,
  Shc2EcgStripSampledData,
  ShlInput,
} from "./types.ts";

export type LeadName =
  | "I" | "II" | "III" | "aVR" | "aVL" | "aVF"
  | "V1" | "V2" | "V3" | "V4" | "V5" | "V6"
  | "MLII" | "MLIII";

export const LEAD_NAMES: readonly LeadName[] = [
  "I", "II", "III", "aVR", "aVL", "aVF",
  "V1", "V2", "V3", "V4", "V5", "V6",
  "MLII", "MLIII",
] as const;

export const SHC2_ECG_PROFILES = {
  bundle: "https://lab.smarthealth.cards/StructureDefinition/shc2-ecg-strip-bundle",
  patient: "https://lab.smarthealth.cards/StructureDefinition/shc2-ecg-strip-patient",
  device: "https://lab.smarthealth.cards/StructureDefinition/shc2-ecg-strip-device",
  leadObservation: "https://lab.smarthealth.cards/StructureDefinition/shc2-ecg-strip-lead-observation",
  derivedLeadObservation: "https://lab.smarthealth.cards/StructureDefinition/shc2-ecg-strip-derived-lead-observation",
} as const;

export const SYS_MDC = "urn:iso:std:iso:11073:10101";
export const SYS_UCUM = "http://unitsofmeasure.org";
export const SYS_OBS_CAT = "http://terminology.hl7.org/CodeSystem/observation-category";
export const CODEC_PROVENANCE_SYSTEM = "https://lab.smarthealth.cards/CodeSystem/codec-provenance";

/** ISO/IEEE 11073-10101 (MDC) electrical potential code and display per lead. */
export const LEAD_MDC: Record<LeadName, { code: string; display: string }> = {
  I: { code: "131329", display: "MDC_ECG_ELEC_POTL_I" },
  II: { code: "131330", display: "MDC_ECG_ELEC_POTL_II" },
  III: { code: "131389", display: "MDC_ECG_ELEC_POTL_III" },
  aVR: { code: "131390", display: "MDC_ECG_ELEC_POTL_AVR" },
  aVL: { code: "131391", display: "MDC_ECG_ELEC_POTL_AVL" },
  aVF: { code: "131392", display: "MDC_ECG_ELEC_POTL_AVF" },
  V1: { code: "131331", display: "MDC_ECG_ELEC_POTL_V1" },
  V2: { code: "131332", display: "MDC_ECG_ELEC_POTL_V2" },
  V3: { code: "131333", display: "MDC_ECG_ELEC_POTL_V3" },
  V4: { code: "131334", display: "MDC_ECG_ELEC_POTL_V4" },
  V5: { code: "131335", display: "MDC_ECG_ELEC_POTL_V5" },
  V6: { code: "131336", display: "MDC_ECG_ELEC_POTL_V6" },
  MLII: { code: "131330", display: "MDC_ECG_ELEC_POTL_II" },
  MLIII: { code: "131389", display: "MDC_ECG_ELEC_POTL_III" },
};

export const CODEC_DERIVED_TAG = {
  system: CODEC_PROVENANCE_SYSTEM,
  code: "codec-derived",
  display: "Derived by the sender's software from leads I and II via Einthoven/Goldberger equations",
} as const;

export const DERIVED_LIMB_LEADS: readonly ("III" | "aVR" | "aVL" | "aVF")[] = [
  "III",
  "aVR",
  "aVL",
  "aVF",
] as const;

export const ECG_LIMITS = {
  minSampleRateHz: 50,
  maxSampleRateHz: 1000,
  minMicrovoltsPerUnit: 1,
  maxMicrovoltsPerUnit: 1000,
  minLeads: 1,
  maxLeads: 12,
  minSamplesPerLead: 1,
  maxSamplesPerLead: 12000,
  maxTotalSamples: 24000,
  minSampleValue: -32768,
  maxSampleValue: 32767,
} as const;

/** Exact period in milliseconds matching `ecg-strip.wasm`: `round(1_000_000 / sr) / 1000`. */
export function periodMsFromSampleRate(sampleRateHz: number): number {
  const pm = Math.floor((1_000_000 + Math.floor(sampleRateHz / 2)) / sampleRateHz);
  return pm / 1000;
}

/** Exact integer sample rate in Hz (`50..=1000`) inverted from `valueSampledData.period` (ms). */
export function sampleRateFromPeriodMs(periodMs: number): number | null {
  if (!Number.isFinite(periodMs) || periodMs < 1 || periodMs > 20) return null;
  const pm = Math.round(periodMs * 1000);
  if (Math.abs(periodMs * 1000 - pm) > 1e-6) return null;
  const fs0 = Math.floor((1_000_000 + Math.floor(pm / 2)) / pm);
  for (const cand of [fs0 - 1, fs0, fs0 + 1]) {
    if (cand >= ECG_LIMITS.minSampleRateHz && cand <= ECG_LIMITS.maxSampleRateHz) {
      const expected = Math.floor((1_000_000 + Math.floor(cand / 2)) / cand);
      if (expected === pm) return cand;
    }
  }
  return null;
}

/**
 * Pure-integer Einthoven/Goldberger limb-lead reconstruction matching `ecg-strip.wasm` bit-for-bit:
 * - `III[n] = II[n] - I[n]`
 * - `aVR[n] = -(I[n] + II[n]) / 2` (truncating toward zero)
 * - `aVL[n] = (2 * I[n] - II[n]) / 2` (truncating toward zero)
 * - `aVF[n] = (2 * II[n] - I[n]) / 2` (truncating toward zero)
 */
export function deriveLimbLeadSamples(
  leadI: readonly number[],
  leadII: readonly number[],
): Record<"III" | "aVR" | "aVL" | "aVF", number[]> {
  const n = Math.min(leadI.length, leadII.length);
  const III = new Array<number>(n);
  const aVR = new Array<number>(n);
  const aVL = new Array<number>(n);
  const aVF = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    const l1 = leadI[i]!;
    const l2 = leadII[i]!;
    const v3 = l2 - l1;
    const vR = Math.trunc(-(l1 + l2) / 2);
    const vL = Math.trunc((2 * l1 - l2) / 2);
    const vF = Math.trunc((2 * l2 - l1) / 2);
    III[i] = v3 === 0 ? 0 : v3;
    aVR[i] = vR === 0 ? 0 : vR;
    aVL[i] = vL === 0 ? 0 : vL;
    aVF[i] = vF === 0 ? 0 : vF;
  }
  return { III, aVR, aVL, aVF };
}

export interface EcgStripBuilderSpec {
  patient?: { family?: string; given?: string[]; birthDate?: string };
  source?: { name: string; version?: string };
  recordedAt: string;
  sampleRateHz: number;
  microvoltsPerUnit: number;
  interpretation?: { system?: string; code?: string; display?: string; text?: string };
  note?: string;
  leads: Array<{ lead: LeadName | Shc2EcgStripCodeableConcept; samples: number[] }>;
  deriveLimbLeads?: boolean;
  shlink?: ShlInput;
}

/** Build a canonical closed FHIR R4 `EcgStripBundleCard` matching `Shc2EcgStripBundle`. */
export function buildEcgStripCard(spec: EcgStripBuilderSpec): EcgStripBundleCard {
  const entries: Shc2EcgStripBundleEntry[] = [];

  // Entry 0: Patient
  const patientRes: Shc2EcgStripPatient = {
    resourceType: "Patient",
    id: "0",
    meta: { profile: [SHC2_ECG_PROFILES.patient] },
  };
  if (spec.patient) {
    if (spec.patient.family || (spec.patient.given && spec.patient.given.length > 0)) {
      const hn: { family?: string; given?: string[] } = {};
      if (spec.patient.family) hn.family = spec.patient.family;
      if (spec.patient.given && spec.patient.given.length > 0) hn.given = [...spec.patient.given];
      patientRes.name = [hn];
    }
    if (spec.patient.birthDate) {
      patientRes.birthDate = spec.patient.birthDate;
    }
  }
  entries.push({ fullUrl: "resource:0", resource: patientRes });

  let nextId = 1;

  // Optional Entry 1: Device
  const hasDevice = spec.source !== undefined;
  if (spec.source) {
    const devRes: Shc2EcgStripDevice = {
      resourceType: "Device",
      id: "1",
      meta: { profile: [SHC2_ECG_PROFILES.device] },
      deviceName: [{ name: spec.source.name, type: "user-friendly-name" }],
    };
    if (spec.source.version) {
      devRes.version = [{ value: spec.source.version }];
    }
    entries.push({ fullUrl: "resource:1", resource: devRes });
    nextId = 2;
  }

  const period = periodMsFromSampleRate(spec.sampleRateHz);
  const factor = spec.microvoltsPerUnit / 1000;

  const makeInterpretation = (): Shc2EcgStripInterpretation[] | undefined => {
    if (!spec.interpretation) return undefined;
    const it: Shc2EcgStripInterpretation = {};
    if (spec.interpretation.system || spec.interpretation.code || spec.interpretation.display) {
      const coding: { system?: string; code?: string; display?: string } = {};
      if (spec.interpretation.system) coding.system = spec.interpretation.system;
      if (spec.interpretation.code) coding.code = spec.interpretation.code;
      if (spec.interpretation.display) coding.display = spec.interpretation.display;
      it.coding = [coding];
    }
    if (spec.interpretation.text) it.text = spec.interpretation.text;
    return [it];
  };

  const interpArr = makeInterpretation();
  const noteArr = spec.note ? [{ text: spec.note }] : undefined;

  const makeBuiltinCode = (name: LeadName): Shc2EcgStripCodeableConcept => ({
    coding: [{ system: SYS_MDC, code: LEAD_MDC[name].code, display: LEAD_MDC[name].display }],
    text: `ECG Lead ${name}`,
  });

  // Direct wire-encoded leads
  for (let k = 0; k < spec.leads.length; k++) {
    const ch = spec.leads[k]!;
    const oid = String(nextId + k);
    const obs: Shc2EcgStripLeadObservation = {
      resourceType: "Observation",
      id: oid,
      meta: { profile: [SHC2_ECG_PROFILES.leadObservation] },
      status: "final",
      category: [{ coding: [{ system: SYS_OBS_CAT, code: "procedure", display: "Procedure" }] }],
      code: typeof ch.lead === "string" ? makeBuiltinCode(ch.lead) : structuredClone(ch.lead),
      subject: { reference: "resource:0" },
      effectiveDateTime: spec.recordedAt,
      valueSampledData: {
        origin: { value: 0, unit: "mV", system: SYS_UCUM, code: "mV" },
        period,
        factor,
        dimensions: 1,
        data: ch.samples.join(" "),
      },
    };
    if (interpArr) obs.interpretation = structuredClone(interpArr);
    if (noteArr) obs.note = structuredClone(noteArr);
    if (hasDevice) obs.device = { reference: "resource:1" };
    entries.push({ fullUrl: `resource:${oid}`, resource: obs });
  }

  // Optional 4 codec-derived Einthoven/Goldberger limb leads
  if (spec.deriveLimbLeads) {
    const sI = spec.leads[0]?.samples ?? [];
    const sII = spec.leads[1]?.samples ?? [];
    const derived = deriveLimbLeadSamples(sI, sII);
    const refI = `resource:${nextId}`;
    const refII = `resource:${nextId + 1}`;
    for (let d = 0; d < DERIVED_LIMB_LEADS.length; d++) {
      const name = DERIVED_LIMB_LEADS[d]!;
      const oid = String(nextId + 2 + d);
      const obs: Shc2EcgStripDerivedLeadObservation = {
        resourceType: "Observation",
        id: oid,
        meta: {
          profile: [SHC2_ECG_PROFILES.derivedLeadObservation],
          tag: [{ ...CODEC_DERIVED_TAG }],
        },
        status: "final",
        category: [{ coding: [{ system: SYS_OBS_CAT, code: "procedure", display: "Procedure" }] }],
        code: {
          coding: [
            {
              system: SYS_MDC,
              code: LEAD_MDC[name].code as "131389" | "131390" | "131391" | "131392",
              display: LEAD_MDC[name].display,
            },
          ],
          text: `ECG Lead ${name}`,
        },
        subject: { reference: "resource:0" },
        effectiveDateTime: spec.recordedAt,
        valueSampledData: {
          origin: { value: 0, unit: "mV", system: SYS_UCUM, code: "mV" },
          period,
          factor,
          dimensions: 1,
          data: derived[name].join(" "),
        },
        derivedFrom: [{ reference: refI }, { reference: refII }],
      };
      if (interpArr) obs.interpretation = structuredClone(interpArr);
      if (noteArr) obs.note = structuredClone(noteArr);
      if (hasDevice) obs.device = { reference: "resource:1" };
      entries.push({ fullUrl: `resource:${oid}`, resource: obs });
    }
  }

  const bundle: Shc2EcgStripBundle = {
    resourceType: "Bundle",
    meta: { profile: [SHC2_ECG_PROFILES.bundle] },
    type: "collection",
    entry: entries,
  };

  return spec.shlink ? { bundle, shlink: spec.shlink } : { bundle };
}

/** Lightweight JS sanity checker for `EcgStripCardContents`. */
export function validateEcgStripCard(input: EcgStripCardContents): string[] {
  const errs: string[] = [];
  if (!("bundle" in input)) {
    if (!input.shlink?.url || !input.shlink?.key) {
      errs.push("shlink-only card requires shlink.url and shlink.key");
    }
    return errs;
  }
  const b = input.bundle;
  if (b.resourceType !== "Bundle" || b.type !== "collection") {
    errs.push("bundle must be a FHIR R4 collection Bundle");
  }
  const patients = b.entry.filter((e) => e.resource.resourceType === "Patient");
  if (patients.length !== 1) errs.push(`expected exactly 1 Patient, got ${patients.length}`);
  const obs = b.entry.filter((e) => e.resource.resourceType === "Observation");
  if (obs.length === 0) errs.push("expected at least 1 lead Observation");
  return errs;
}
