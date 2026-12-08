/**
 * web/core/viewer/renderers.ts — Pure-TS viewer card contract types and cycle-log scorer.
 *
 * All 16 clinical cards (15 domain cards + Universal FHIR Inspector) now live in
 * `web/components/cards/` backed by pure-TS ViewModels in `web/core/viewer/view-models/`.
 */
import { bundleResources, codingsOf } from "./fhir-helpers.ts";
import type { Source } from "./load.ts";

export interface LinkedRecordKpi {
  /** Formatted size of the decrypted remote linked record (e.g. "94.2 KB"). */
  sizeLabel: string;
  /** Cryptographic verification & codec detail (e.g. "✓ ML-DSA-65 verified · fhir-generic"). */
  detail: string;
  /** KPI tile visual tone. */
  tone: "ok" | "accent" | "alert";
}

export interface RenderContext {
  source: Source;
  bundle: any;
  text: string;
  codecId?: number;
  codecName?: string;
  codecSha256?: string;
  label: string;
  hasCard: boolean;
  cardBytes?: number;
  bundleBytes: number;
  qrVersion: number | null;
  linkedKpi?: LinkedRecordKpi;
}

export interface RenderedView {
  html: string;
  hasDayPanel?: boolean;
  shareCaption?: { caption: string; filename: string };
  downloadName: string;
  onMount?: (app: HTMLElement) => void;
  /** True when the plugin already renders active FHIR `Flag` alerts prominently inline. */
  handlesFlags?: boolean;
  /** True when the plugin already renders active FHIR `Consent` `deny` restrictions prominently inline. */
  handlesDenyConsents?: boolean;
}

export type CodecRenderer = (ctx: RenderContext) => RenderedView;

export interface ViewerPlugin {
  id: string;
  label: string;
  /** Pure FHIR Bundle inspection score: 0 = cannot render, 1 = generic fallback, 75..100 = domain match. */
  canRender: (bundle: any, codecNameHint?: string) => number;
  render: CodecRenderer;
  /** Optional scoped CSS stylesheet for this plugin. */
  css?: string;
}

export interface ResolvedPlugin {
  id: string;
  label: string;
  priority: number;
  renderer: CodecRenderer;
  isGeneric: boolean;
  css?: string;
}

/* ---------- Pure FHIR Bundle inspection helper for cycle-log ---------- */

function allResourceCodings(r: any): { system: string; code: string }[] {
  const out: { system: string; code: string }[] = [];
  for (const field of [
    "code",
    "type",
    "valueCodeableConcept",
    "medicationCodeableConcept",
    "vaccineCode",
    "bodySite",
  ]) {
    if (r?.[field]) out.push(...codingsOf(r[field]));
  }
  if (Array.isArray(r?.category)) {
    for (const cat of r.category) out.push(...codingsOf(cat));
  }
  if (Array.isArray(r?.component)) {
    for (const comp of r.component) {
      out.push(...codingsOf(comp?.code));
      out.push(...codingsOf(comp?.valueCodeableConcept));
    }
  }
  return out;
}

const CYCLE_MENSTRUAL_LOINC = new Set([
  "92656-8",
  "8665-2",
  "8659-5",
  "63895-7",
  "2106-3",
  "8332-9",
]);
const CYCLE_MENSTRUAL_SNOMED = new Set([
  "276319003",
  "248978006",
  "21840007",
  "431416001",
  "364316005",
  "161713000",
]);

export function scoreCycleLog(bundle: any, codecNameHint?: string): number {
  let score = 0;
  for (const r of bundleResources(bundle)) {
    for (const c of allResourceCodings(r)) {
      if (c.system.includes("CodeSystem/cycle-log")) return 100;
      if (c.system.includes("cycle.fhir.me/CodeSystem/cycle")) score = Math.max(score, 75);
      if (r.resourceType === "Observation") {
        if (c.system.includes("loinc.org") && CYCLE_MENSTRUAL_LOINC.has(c.code))
          score = Math.max(score, 75);
        if (c.system.includes("snomed.info") && CYCLE_MENSTRUAL_SNOMED.has(c.code))
          score = Math.max(score, 75);
      }
    }
  }
  if (score > 0) return score;
  if (codecNameHint === "cycle-log") return 60;
  return 0;
}
