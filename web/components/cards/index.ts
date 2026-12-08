import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { RenderContext, RenderedView } from "../../core/viewer/renderers.ts";
import { adiPolstCard } from "./AdiPolstCard.tsx";
import { bpSmbpCard } from "./BpSmbpCard.tsx";
import { cgmAgpCard } from "./CgmAgpCard.tsx";
import { ciedImplantCard } from "./CiedImplantCard.tsx";
import { cycleLogCard } from "./CycleLogCard.tsx";
import { dentalChartCard } from "./DentalChartCard.tsx";
import { ecgStripCard } from "./EcgStripCard.tsx";
import { eyeExamCard } from "./EyeExamCard.tsx";
import { fhirGenericCard } from "./FhirGenericCard.tsx";
import { geneticPedigreeCard } from "./GeneticPedigreeCard.tsx";
import { growthChartCard } from "./GrowthChartCard.tsx";
import { insuranceCard } from "./InsuranceCard.tsx";
import { ipsSummaryCard } from "./IpsSummaryCard.tsx";
import { oncologyMcodeCard } from "./OncologyMcodeCard.tsx";
import { pgxCpicCard } from "./PgxCpicCard.tsx";
import {
  allReactCards,
  getReactCard,
  registerReactCard,
  unregisterReactCard,
  type ReactCardPlugin,
} from "./registry.ts";
import { visionRxCard } from "./VisionRxCard.tsx";

export {
  adiPolstCard,
  bpSmbpCard,
  cgmAgpCard,
  ciedImplantCard,
  cycleLogCard,
  dentalChartCard,
  ecgStripCard,
  eyeExamCard,
  fhirGenericCard,
  geneticPedigreeCard,
  growthChartCard,
  insuranceCard,
  ipsSummaryCard,
  oncologyMcodeCard,
  pgxCpicCard,
  visionRxCard,
  allReactCards,
  getReactCard,
  registerReactCard,
  unregisterReactCard,
  type ReactCardPlugin,
};

export const ALL_REACT_CARDS: readonly ReactCardPlugin[] = [
  cycleLogCard,
  ipsSummaryCard,
  cgmAgpCard,
  ecgStripCard,
  adiPolstCard,
  insuranceCard,
  bpSmbpCard,
  eyeExamCard,
  visionRxCard,
  oncologyMcodeCard,
  ciedImplantCard,
  pgxCpicCard,
  geneticPedigreeCard,
  growthChartCard,
  dentalChartCard,
  fhirGenericCard,
];

let registered = false;

export function registerAllReactCards(): void {
  if (registered) return;
  registered = true;
  for (const card of ALL_REACT_CARDS) {
    registerReactCard(card);
  }
}

export interface ResolvedReactCard {
  id: string;
  label: string;
  priority: number;
  isGeneric: boolean;
  card: ReactCardPlugin;
}

const CODEC_TO_CARD_ID: Record<string, string> = {
  "cycle-log": "cycle-log",
  "ips-full": "ips-summary",
  "cgm-agp": "cgm-agp",
  "ecg-strip": "ecg-strip",
  "adi-polst": "adi-polst",
  "insurance-card": "insurance-card",
  "bp-smbp": "bp-smbp",
  "eye-exam": "eye-exam",
  "oncology-mcode": "oncology-mcode",
  "cied-implant": "cied-implant",
  "pgx-cpic": "pgx-cpic",
  "genetic-pedigree": "genetic-pedigree",
  "growth-chart": "growth-chart",
  "dental-chart": "dental-chart",
};

/** Resolve all matching React clinical cards for any FHIR Bundle, ordered by priority. */
export function resolveReactCards(bundle: any, codecName?: string): ResolvedReactCard[] {
  registerAllReactCards();
  const preferredId = codecName ? CODEC_TO_CARD_ID[codecName] : undefined;
  const matched: ResolvedReactCard[] = [];
  for (const card of allReactCards()) {
    if (card.isGeneric) continue;
    const score = card.canRender(bundle, codecName);
    if (score > 0) {
      matched.push({
        id: card.id,
        label: card.label,
        priority: score,
        isGeneric: false,
        card,
      });
    }
  }
  matched.sort((a, b) => {
    if (b.priority !== a.priority) return b.priority - a.priority;
    if (preferredId) {
      if (a.id === preferredId && b.id !== preferredId) return -1;
      if (b.id === preferredId && a.id !== preferredId) return 1;
    }
    return a.id.localeCompare(b.id);
  });
  matched.push({
    id: fhirGenericCard.id,
    label: fhirGenericCard.label,
    priority: 1,
    isGeneric: true,
    card: fhirGenericCard,
  });
  return matched;
}

/** SSR helper for tests that inspect rendered markup of a ReactCardPlugin. */
export function renderReactCardToView(card: ReactCardPlugin, ctx: RenderContext): RenderedView {
  const html = renderToStaticMarkup(
    createElement(card.Component, { ctx, recActions: null, afterHeader: null }),
  );
  return {
    html,
    hasDayPanel: card.hasDayPanel,
    handlesFlags: card.handlesFlags,
    handlesDenyConsents: card.handlesDenyConsents,
    downloadName: card.downloadName(ctx),
    shareCaption: card.shareCaption?.(ctx),
  };
}
