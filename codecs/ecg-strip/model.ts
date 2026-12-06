import type { CodeableConcept, EcgStrip, EcgStripInput, LeadName } from "./model.d.ts";

export type {
  CodeableConcept,
  Coding,
  EcgInterpretation,
  EcgLead,
  EcgPatient,
  EcgShlinkOnly,
  EcgSource,
  EcgStrip,
  EcgStripInput,
  LeadName,
  ShlInput,
} from "./model.d.ts";

export const LEAD_NAMES: readonly LeadName[] = [
  "I", "II", "III", "aVR", "aVL", "aVF",
  "V1", "V2", "V3", "V4", "V5", "V6",
  "MLII", "MLIII",
] as const;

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
  system: "https://lab.smarthealth.cards/CodeSystem/codec-provenance",
  code: "codec-derived",
  display: "Derived by codec from leads I and II via Einthoven/Goldberger equations",
} as const;

export const DERIVED_LIMB_LEADS: readonly LeadName[] = ["III", "aVR", "aVL", "aVF"] as const;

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

function leadKey(lead: LeadName | CodeableConcept): string {
  if (typeof lead === "string") return `s:${lead}`;
  return `c:${JSON.stringify({
    coding: lead.coding?.map((c) => ({ system: c.system, code: c.code, display: c.display })),
    text: lead.text,
  })}`;
}

export function validateEcgStrip(input: EcgStripInput): string[] {
  const errs: string[] = [];
  if (!("leads" in input)) {
    if (!input.shlink?.url || !input.shlink?.key) {
      errs.push("shlink-only input requires shlink.url and shlink.key");
    }
    return errs;
  }
  const strip = input;
  if (!Number.isInteger(strip.sampleRateHz) || strip.sampleRateHz < ECG_LIMITS.minSampleRateHz || strip.sampleRateHz > ECG_LIMITS.maxSampleRateHz) {
    errs.push(`sampleRateHz must be an integer in ${ECG_LIMITS.minSampleRateHz}..${ECG_LIMITS.maxSampleRateHz}`);
  }
  if (!Number.isInteger(strip.microvoltsPerUnit) || strip.microvoltsPerUnit < ECG_LIMITS.minMicrovoltsPerUnit || strip.microvoltsPerUnit > ECG_LIMITS.maxMicrovoltsPerUnit) {
    errs.push(`microvoltsPerUnit must be an integer in ${ECG_LIMITS.minMicrovoltsPerUnit}..${ECG_LIMITS.maxMicrovoltsPerUnit}`);
  }
  if (!strip.recordedAt || strip.recordedAt.length > 40) {
    errs.push("recordedAt must be a non-empty FHIR dateTime (<= 40 chars)");
  }
  if (strip.deriveLimbLeads !== undefined && typeof strip.deriveLimbLeads !== "boolean") {
    errs.push("deriveLimbLeads must be a boolean");
  }
  if (!Array.isArray(strip.leads) || strip.leads.length < ECG_LIMITS.minLeads || strip.leads.length > ECG_LIMITS.maxLeads) {
    errs.push(`leads must have ${ECG_LIMITS.minLeads}..${ECG_LIMITS.maxLeads} entries`);
  } else {
    if (strip.deriveLimbLeads === true) {
      if (strip.leads.length !== 2 || strip.leads[0]?.lead !== "I" || strip.leads[1]?.lead !== "II") {
        errs.push('deriveLimbLeads requires leads ["I", "II"] in exact order');
      }
    }
    const seen = new Set<string>();
    const expectedLen = strip.leads[0]?.samples.length ?? 0;
    if (expectedLen < ECG_LIMITS.minSamplesPerLead || expectedLen > ECG_LIMITS.maxSamplesPerLead) {
      errs.push(`samples per lead must be in ${ECG_LIMITS.minSamplesPerLead}..${ECG_LIMITS.maxSamplesPerLead}`);
    }
    if (expectedLen * strip.leads.length > ECG_LIMITS.maxTotalSamples) {
      errs.push(`total samples exceed ${ECG_LIMITS.maxTotalSamples}`);
    }
    for (const ch of strip.leads) {
      const label = typeof ch.lead === "string" ? ch.lead : ch.lead.text ?? ch.lead.coding?.[0]?.code ?? "custom";
      if (typeof ch.lead === "string") {
        if (!LEAD_NAMES.includes(ch.lead)) errs.push(`unknown lead ${String(ch.lead)}`);
      } else {
        const hasCoding = Array.isArray(ch.lead.coding) && ch.lead.coding.length > 0 && ch.lead.coding.length <= 4;
        const hasText = typeof ch.lead.text === "string" && ch.lead.text.length > 0;
        if (!hasCoding && !hasText) errs.push("custom lead CodeableConcept requires coding or text");
      }
      const key = leadKey(ch.lead);
      if (seen.has(key)) errs.push(`duplicate lead ${label}`);
      seen.add(key);
      if (ch.samples.length !== expectedLen) errs.push(`lead ${label} sample count mismatch`);
      for (let i = 0; i < ch.samples.length; i++) {
        const v = ch.samples[i]!;
        if (!Number.isInteger(v) || v < ECG_LIMITS.minSampleValue || v > ECG_LIMITS.maxSampleValue) {
          errs.push(`lead ${label}[${i}] out of i16 range`);
          break;
        }
      }
    }
  }
  return errs;
}
