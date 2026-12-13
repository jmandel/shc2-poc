import { definitions } from "../../../src/definitions.ts";
import type { ClinicalReport } from "../../../src/clinical.ts";
import { BundleIndex, occurrences, positions, signalsOf } from "../../../src/recognition.ts";
import { displayProjection } from "../../core/viewer/display-projection.ts";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { RenderContext, RenderedView } from "../../core/viewer/renderers.ts";
import { bpSmbpCard } from "./BpSmbpCard.tsx";
import { cgmAgpCard } from "./CgmAgpCard.tsx";
import { cycleLogCard } from "./CycleLogCard.tsx";
import { dentalChartCard } from "./DentalChartCard.tsx";
import { ecgStripCard } from "./EcgStripCard.tsx";
import { eyeExamCard } from "./EyeExamCard.tsx";
import { fhirGenericCard } from "./FhirGenericCard.tsx";
import { growthChartCard } from "./GrowthChartCard.tsx";
import { insuranceCard } from "./InsuranceCard.tsx";
import { ipsSummaryCard } from "./IpsSummaryCard.tsx";
import {
  allReactCards,
  getReactCard,
  registerReactCard,
  unregisterReactCard,
  type ReactCardPlugin,
} from "./registry.ts";
import { visionRxCard } from "./VisionRxCard.tsx";

export {
  bpSmbpCard,
  cgmAgpCard,
  cycleLogCard,
  dentalChartCard,
  ecgStripCard,
  eyeExamCard,
  fhirGenericCard,
  growthChartCard,
  insuranceCard,
  ipsSummaryCard,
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
  insuranceCard,
  bpSmbpCard,
  eyeExamCard,
  visionRxCard,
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
  isGeneric: boolean;
  card: ReactCardPlugin;
}

const installed = new Map(definitions.map((d) => [d.id, { shape: d, signals: signalsOf(d) }]));

/** Identify useful presentations from content, then order by purpose and local checks.
 * A declaration or Pack alone never enables a specialized renderer. */
export function resolveReactCards(
  bundle: any,
  pack?: string,
  report?: ClinicalReport,
  index = new BundleIndex(bundle),
): ResolvedReactCard[] {
  registerAllReactCards();
  const checks = new Map(
    report?.kind === "bundle" || report?.kind === "hybrid"
      ? report.checks.map((check) => [check.id, check])
      : [],
  );
  const matched = allReactCards().flatMap((card) => {
    if (card.isGeneric) return [];
    const definition = card.definitionId ? installed.get(card.definitionId) : undefined;
    const signals = definition?.signals.filter((s) => occurrences(index, s) >= (s.minimum ?? 1)) ?? [];
    if (card.definitionId ? !definition || !signals.length : !card.eligible) return [];
    if (card.eligible && !card.eligible(index, signals)) return [];
    const document =
      index.type === "document" &&
      index.first === "Composition" &&
      signals.some((s) => s.resource === "Composition" && positions(index, s).has(0));
    const check = card.definitionId && checks.get(card.definitionId);
    const conformant = !!check && !!check.assessment && check.assessment.match !== "neither";
    return [
      {
        card,
        document,
        conformant,
        declared: conformant && !!check && check.declared.some((m) => !check.failed.includes(m)),
        preferred: !!pack && !!definition?.shape.packs?.includes(pack),
      },
    ];
  });
  // Never combine an ambiguous patient scope or ignore modifier semantics.
  if (matched.length && displayProjection(bundle).issue) matched.length = 0;
  matched.sort((a, b) => {
    for (const key of ["document", "declared", "conformant", "preferred"] as const) {
      if (a[key] !== b[key]) return a[key] ? -1 : 1;
    }
    return a.card.id < b.card.id ? -1 : a.card.id === b.card.id ? 0 : 1;
  });
  return [...matched.map((m) => m.card), fhirGenericCard].map((card) => ({
    id: card.id,
    label: card.label,
    isGeneric: !!card.isGeneric,
    card,
  }));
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
