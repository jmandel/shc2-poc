/**
 * web/core/viewer/renderers.ts — Pure-TS viewer card contract types.
 *
 * Clinical cards and the Universal FHIR Inspector live in
 * `web/components/cards/` backed by pure-TS ViewModels in `web/core/viewer/view-models/`.
 */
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

export interface ResolvedPlugin {
  definitionId?: string;
  id: string;
  label: string;
  renderer: CodecRenderer;
  isGeneric: boolean;
  css?: string;
}
