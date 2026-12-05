import type { EcgStrip, LeadName } from "./model.d.ts";

export type { EcgInterpretation, EcgLead, EcgPatient, EcgSource, EcgStrip, LeadName } from "./model.d.ts";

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

export function validateEcgStrip(strip: EcgStrip): string[] {
  const errs: string[] = [];
  if (!Number.isInteger(strip.sampleRateHz) || strip.sampleRateHz < ECG_LIMITS.minSampleRateHz || strip.sampleRateHz > ECG_LIMITS.maxSampleRateHz) {
    errs.push(`sampleRateHz must be an integer in ${ECG_LIMITS.minSampleRateHz}..${ECG_LIMITS.maxSampleRateHz}`);
  }
  if (!Number.isInteger(strip.microvoltsPerUnit) || strip.microvoltsPerUnit < ECG_LIMITS.minMicrovoltsPerUnit || strip.microvoltsPerUnit > ECG_LIMITS.maxMicrovoltsPerUnit) {
    errs.push(`microvoltsPerUnit must be an integer in ${ECG_LIMITS.minMicrovoltsPerUnit}..${ECG_LIMITS.maxMicrovoltsPerUnit}`);
  }
  if (!strip.recordedAt || strip.recordedAt.length > 40) {
    errs.push("recordedAt must be a non-empty FHIR dateTime (<= 40 chars)");
  }
  if (!Array.isArray(strip.leads) || strip.leads.length < ECG_LIMITS.minLeads || strip.leads.length > ECG_LIMITS.maxLeads) {
    errs.push(`leads must have ${ECG_LIMITS.minLeads}..${ECG_LIMITS.maxLeads} entries`);
  } else {
    const seen = new Set<string>();
    const expectedLen = strip.leads[0]?.samples.length ?? 0;
    if (expectedLen < ECG_LIMITS.minSamplesPerLead || expectedLen > ECG_LIMITS.maxSamplesPerLead) {
      errs.push(`samples per lead must be in ${ECG_LIMITS.minSamplesPerLead}..${ECG_LIMITS.maxSamplesPerLead}`);
    }
    if (expectedLen * strip.leads.length > ECG_LIMITS.maxTotalSamples) {
      errs.push(`total samples exceed ${ECG_LIMITS.maxTotalSamples}`);
    }
    for (const ch of strip.leads) {
      if (!LEAD_NAMES.includes(ch.lead)) errs.push(`unknown lead ${String(ch.lead)}`);
      if (seen.has(ch.lead)) errs.push(`duplicate lead ${ch.lead}`);
      seen.add(ch.lead);
      if (ch.samples.length !== expectedLen) errs.push(`lead ${ch.lead} sample count mismatch`);
      for (let i = 0; i < ch.samples.length; i++) {
        const v = ch.samples[i]!;
        if (!Number.isInteger(v) || v < ECG_LIMITS.minSampleValue || v > ECG_LIMITS.maxSampleValue) {
          errs.push(`lead ${ch.lead}[${i}] out of i16 range`);
          break;
        }
      }
    }
  }
  return errs;
}
