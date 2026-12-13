import type { ClinicalReport } from "../../../src/clinical.ts";
import type { BundleIndex } from "../../../src/recognition.ts";
import { InRecordViewer } from "../cards/CardPrimitives.tsx";
import { useEffect } from "react";
import { NotFromCodec } from "../../core/viewer/contract.ts";
import type { RenderContext, ResolvedPlugin } from "../../core/viewer/renderers.ts";
import { renderReactCardToView, resolveReactCards, type ReactCardPlugin } from "../cards/index.ts";

export interface CardHostResolution {
  pluginId: string;
  matches: ResolvedPlugin[];
  downloadName: string;
  shareCaption?: { caption: string; filename: string };
  handlesFlags: boolean;
  handlesDenyConsents: boolean;
  hasIpsDirectives: boolean;
  reactCard: ReactCardPlugin;
}

export function resolveCardHost(
  ctx: RenderContext,
  requestedPluginId: string | null,
  codecHint: string | undefined,
  report?: ClinicalReport,
  index?: BundleIndex,
): CardHostResolution {
  const reactMatches = resolveReactCards(ctx.bundle, codecHint, report, index);
  // Validate pasted cycle data before offering that presentation in either tab.
  const cycle = reactMatches.find((m) => m.id === "cycle-log");
  if (cycle && ctx.source.kind === "json") {
    try {
      cycle.card.downloadName(ctx);
    } catch (err) {
      if (!(err instanceof NotFromCodec)) throw err;
      reactMatches.splice(reactMatches.indexOf(cycle), 1);
    }
  }
  // Sharing and exporting belong to the original record, independent of the selected tab.
  const primary = reactMatches[0]!;
  const chosen = reactMatches.find((m) => m.id === requestedPluginId) ?? primary;
  const card = chosen.card;
  const matches: ResolvedPlugin[] = reactMatches.map((m) => ({
    id: m.id,
    label: m.label,
    definitionId: m.card.definitionId,
    isGeneric: m.isGeneric,
    renderer: (c: RenderContext) => renderReactCardToView(m.card, c),
  }));

  return {
    pluginId: chosen.id,
    matches,
    downloadName: primary.card.downloadName(ctx),
    shareCaption: primary.card.shareCaption?.(ctx),
    handlesFlags: Boolean(card.handlesFlags),
    handlesDenyConsents: Boolean(card.handlesDenyConsents),
    hasIpsDirectives: chosen.id === "ips-summary",
    reactCard: card,
  };
}

export function CardHost({ ctx, resolution }: { ctx: RenderContext; resolution: CardHostResolution }) {
  useEffect(() => {
    const css = resolution.reactCard.css;
    if (!css) return;
    const styleId = `shc2-card-css-${resolution.pluginId}`;
    let el = document.getElementById(styleId) as HTMLStyleElement | null;
    if (!el) {
      el = document.createElement("style");
      el.id = styleId;
      document.head.appendChild(el);
    }
    if (el.textContent !== css) el.textContent = css;
  }, [resolution.pluginId, resolution.reactCard.css]);

  const CardComponent = resolution.reactCard.Component;
  return (
    <InRecordViewer.Provider value={true}>
      <CardComponent ctx={ctx} recActions={null} afterHeader={null} />
    </InRecordViewer.Provider>
  );
}
