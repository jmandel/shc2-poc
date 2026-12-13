import { TransportInHeader } from "../cards/CardPrimitives.tsx";
import { useEffect, type ReactNode } from "react";
import { NotFromCodec } from "../../core/viewer/contract.ts";
import type { RenderContext, ResolvedPlugin } from "../../core/viewer/renderers.ts";
import {
  renderReactCardToView,
  resolveReactCards,
  type ReactCardPlugin,
} from "../cards/index.ts";

export interface CardHostResolution {
  pluginId: string;
  matches: ResolvedPlugin[];
  downloadName: string;
  shareCaption?: { caption: string; filename: string };
  hasDayPanel: boolean;
  handlesFlags: boolean;
  handlesDenyConsents: boolean;
  hasReducedNote: boolean;
  hasIpsDirectives: boolean;
  reactCard: ReactCardPlugin;
}

export function resolveCardHost(
  ctx: RenderContext,
  requestedPluginId: string | null,
  codecHint: string | undefined,
): CardHostResolution {
  const reactMatches = resolveReactCards(ctx.bundle, codecHint);
  let chosen =
    (requestedPluginId ? reactMatches.find((m) => m.id === requestedPluginId) : undefined) ??
    reactMatches[0]!;

  // Verify card can extract its view model (for cycle-log strict NotFromCodec fallback on pasted JSON)
  if (chosen.id === "cycle-log" && ctx.source.kind === "json") {
    try {
      chosen.card.downloadName(ctx);
    } catch (err) {
      const fallback = reactMatches.find((m) => m.id !== chosen.id && m.isGeneric);
      if (err instanceof NotFromCodec && fallback) {
        chosen = fallback;
      } else {
        throw err;
      }
    }
  }

  const card = chosen.card;
  const matches: ResolvedPlugin[] = reactMatches.map((m) => ({
    id: m.id,
    label: m.label,
    priority: m.priority,
    isGeneric: m.isGeneric,
    renderer: (c: RenderContext) => renderReactCardToView(m.card, c),
  }));

  return {
    pluginId: chosen.id,
    matches,
    downloadName: card.downloadName(ctx),
    shareCaption: card.shareCaption?.(ctx),
    hasDayPanel: Boolean(card.hasDayPanel),
    handlesFlags: Boolean(card.handlesFlags),
    handlesDenyConsents: Boolean(card.handlesDenyConsents),
    hasReducedNote: chosen.id === "cycle-log",
    hasIpsDirectives: chosen.id === "ips-summary",
    reactCard: card,
  };
}

export function CardHost({
  ctx,
  resolution,
  recActions,
  afterHeader,
}: {
  ctx: RenderContext;
  resolution: CardHostResolution;
  recActions: ReactNode;
  afterHeader: ReactNode;
}) {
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
    <TransportInHeader.Provider value={!!recActions}>
      <CardComponent ctx={ctx} recActions={recActions} afterHeader={afterHeader} />
    </TransportInHeader.Provider>
  );
}
