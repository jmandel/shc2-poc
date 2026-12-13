import type { BundleIndex, Signal } from "../../../src/recognition.ts";
import type { ReactNode } from "react";
import type { RenderContext } from "../../core/viewer/renderers.ts";

export interface ReactCardProps {
  ctx: RenderContext;
  recActions: ReactNode;
  afterHeader: ReactNode;
}

export interface ReactCardPlugin {
  id: string;
  label: string;
  definitionId?: string;
  eligible?: (index: BundleIndex, matched: readonly Signal[]) => boolean;
  isGeneric?: boolean;
  handlesFlags?: boolean;
  handlesDenyConsents?: boolean;
  hasDayPanel?: boolean;
  css?: string;
  downloadName: (ctx: RenderContext) => string;
  shareCaption?: (ctx: RenderContext) => { caption: string; filename: string };
  Component: (props: ReactCardProps) => ReactNode;
}

const reactCards = new Map<string, ReactCardPlugin>();

export function registerReactCard(card: ReactCardPlugin): void {
  reactCards.set(card.id, card);
}

export function unregisterReactCard(id: string): void {
  reactCards.delete(id);
}

export function getReactCard(id: string): ReactCardPlugin | undefined {
  return reactCards.get(id);
}

export function allReactCards(): ReactCardPlugin[] {
  return [...reactCards.values()];
}
