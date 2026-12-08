/**
 * codec-groups.ts — Canonical clinical grouping & display order for all 14 hash-addressed
 * domain codecs, shared across static pages, Viewer, Compose, and build tools.
 * Pure data module (no Node or DOM imports).
 */

export interface ClinicalCodecGroup {
  readonly id: string;
  readonly label: string;
  readonly description: string;
  readonly codecs: readonly string[];
}

export const CLINICAL_CODEC_GROUPS: readonly ClinicalCodecGroup[] = [
  {
    id: "summaries-directives",
    label: "Patient summaries, directives & coverage",
    description: "Core cross-setting clinical summaries, advance directives, and insurance cards.",
    codecs: ["ips-full", "adi-polst", "insurance-card"],
  },
  {
    id: "logs-waveforms",
    label: "Longitudinal logs & physiological waveforms",
    description: "Dense time-series records, wearable traces, and multi-visit clinical measurements.",
    codecs: ["cycle-log", "cgm-agp", "bp-smbp", "ecg-strip", "growth-chart"],
  },
  {
    id: "specialty-genomics",
    label: "Specialty clinical passports & genomics",
    description: "Structured specialty assessments, implanted devices, oncology, and genetics.",
    codecs: ["oncology-mcode", "cied-implant", "pgx-cpic", "genetic-pedigree", "eye-exam", "dental-chart"],
  },
] as const;

/** Flat canonical display order of all 14 domain codecs (derived from CLINICAL_CODEC_GROUPS). */
export const DOMAIN_CODECS_ORDERED: readonly string[] = CLINICAL_CODEC_GROUPS.flatMap((g) => g.codecs);

const DOMAIN_ORDER_MAP = new Map(DOMAIN_CODECS_ORDERED.map((name, idx) => [name, idx]));

/** Returns canonical clinical sort rank for a domain codec name (unknown codecs sort last). */
export function domainCodecRank(name: string): number {
  return DOMAIN_ORDER_MAP.get(name) ?? 999;
}

/** Returns the clinical group containing a domain codec name, or undefined for baseline codecs. */
export function clinicalGroupForCodec(name: string): ClinicalCodecGroup | undefined {
  return CLINICAL_CODEC_GROUPS.find((g) => g.codecs.includes(name));
}
