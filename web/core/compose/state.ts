/**
 * compose/src/state.ts — Composer state model, preset lookup helpers, and initial state factory.
 *
 * 100% DOM-free and browser/Bun safe.
 */
import {
  DOMAIN_PRESETS,
  GENERIC_PRESETS,
  SHL_TARGETS,
  type DomainPreset,
  type GenericPreset,
  type ShlTargetPreset,
} from "./presets.ts";
import type { PrepareStats } from "../../../codecs/fhir-generic/prepare.ts";
import type { ThinningReport } from "../../../src/prepare.ts";
import type { HashBucketPayload } from "../../../src/auth.ts";
import type { FromBundleResult } from "../../../src/from-bundle.ts";
import type { QrCode } from "../../../src/qr.ts";
import type { ComposeHandoffPayload } from "../../site/shared/demo-store.ts";
import type { BudgetMode, BudgetTarget, BudgetUiAnalysis } from "./budget.ts";

export const DOMAIN_CODEC_COUNT = new Set(DOMAIN_PRESETS.map((d) => d.codecName)).size;
export const CUSTOM_ID = "custom";
export const CUSTOM_STARTER_JSON = JSON.stringify(
  {
    resourceType: "Bundle",
    type: "collection",
    timestamp: "2026-04-15T10:00:00Z",
    entry: [
      {
        fullUrl: "https://clinic.example.org/fhir/Patient/pat-demo-42",
        resource: {
          resourceType: "Patient",
          id: "pat-demo-42",
          name: [{ family: "Rivera", given: ["Elena"] }],
          birthDate: "1986-07-19",
          gender: "female",
        },
      },
      {
        fullUrl: "https://clinic.example.org/fhir/Observation/obs-a1c-42",
        resource: {
          resourceType: "Observation",
          id: "obs-a1c-42",
          status: "final",
          code: {
            coding: [
              {
                system: "http://loinc.org",
                code: "4548-4",
                display: "Hemoglobin A1c/Hemoglobin.total in Blood",
              },
            ],
          },
          subject: { reference: "https://clinic.example.org/fhir/Patient/pat-demo-42" },
          effectiveDateTime: "2026-04-10",
          valueQuantity: { value: 5.6, unit: "%", system: "http://unitsofmeasure.org", code: "%" },
        },
      },
    ],
  },
  null,
  2,
);

export type LinkMode = "off" | "summary-with-link" | "link-only";
export type CardAuthType = "unsigned" | "hash-listed" | "signed-es384" | "signed";
export type EncodingEngine = "merkle" | "legacy";
export type PrepareMode = "verbatim" | "prepared";

export interface MerkleComposeMeta {
  manifestDomain: string;
  manifestId: string | null;
  manifestHash: string | null;
  hashModeName: string;
  cacheHits: number;
  networkFetches: number;
  bytesFetched: number;
  objectCount: number;
}

export interface HashListBucketInfo {
  prefix: string;
  hashHex: string;
  payload: HashBucketPayload;
  bucketJson: string;
  publishedLocal: boolean;
}

export interface LinkedRecordInfo {
  mode: "bound-local" | "static-demo";
  slug: string | null;
  url: string;
  flag: string;
  remoteCodecName: string;
  remoteCardBytes: number | null;
  publishedLocal: boolean;
  signMs: number | null;
}

export interface ComposedOutput {
  cardBytes: Uint8Array;
  innerBody: Uint8Array;
  authBytes: number;
  codecRefBytes: number;
  shlinkBytes: number;
  payloadBytes: number;
  checkBytes: number;
  origFhirBytes: number;
  entries: number;
  offlineSummary: string;
  preparedJsonBytes: number;
  prepareStats: PrepareStats;
  thinningReport?: ThinningReport;
  merkle?: MerkleComposeMeta;
  compressionLabel: "zstd-wasm" | "merkle-wasm" | "domain" | "domain-wasm" | "link-only";
  wasmEncodeMs: number | null;
  qr: QrCode | null;
  qrL: number | null;
  qrM: number | null;
  digits: string;
  linkText: string;
  viewerHref: string;
  isLinkOnly: boolean;
  signMs: number | null;
  bucket: HashListBucketInfo | null;
  linkedRecord: LinkedRecordInfo | null;
}

export interface ExternalSampleRef {
  codec: string;
  sample: string;
  title?: string;
}

export interface ComposerState {
  presetId: string;
  encodingEngine: EncodingEngine;
  merkleManifestDomain: string;
  prepareMode: PrepareMode;
  preserveIds: boolean;
  stripEmptyMeta: boolean;
  stripGeneratedNarratives: boolean;
  originalJsonText: string;
  jsonText: string;
  jsonDirty: boolean;
  jsonError: string | null;
  budgetTarget: BudgetTarget;
  budgetMode: BudgetMode;
  budgetManualStepIds: string[];
  budgetResult: BudgetUiAnalysis | null;
  budgetBusy: boolean;
  budgetError: string | null;
  budgetStepsOpen: boolean;
  linkMode: LinkMode;
  shlTargetId: string;
  shlTargetCustomized: boolean;
  shlLabel: string;
  shlLabelCustomized: boolean;
  bindLocalShl: boolean;
  authType: CardAuthType;
  hashListSalt: Uint8Array;
  hashListRevoked: boolean;
  codecBusy: string | null;
  signingBusy: boolean;
  signingError: string | null;
  clearMessage: string | null;
  handoffBanner: string | null;
  loadedExternalSample: ExternalSampleRef | null;
  pendingExternalSample: ExternalSampleRef | null;
  projectionResult: FromBundleResult<any> | null;
  projectedFromFhirJson: string | null;
  openJsonOnMount: boolean;
  output: ComposedOutput | null;
}

const prettyModelCache = new Map<string, string>();

export function prettyDomainModel(dom: DomainPreset): string {
  let cached = prettyModelCache.get(dom.id);
  if (cached !== undefined) return cached;
  try {
    cached = JSON.stringify(JSON.parse(dom.modelJson), null, 2);
  } catch {
    cached = dom.modelJson;
  }
  prettyModelCache.set(dom.id, cached);
  return cached;
}

export function initialGenericPreset(): GenericPreset {
  return GENERIC_PRESETS[0]!;
}

export function initialShlTarget(): ShlTargetPreset {
  return SHL_TARGETS.find((t) => t.id === "ips-ed-trauma") ?? SHL_TARGETS[0]!;
}

export function createInitialState(): ComposerState {
  const gen = initialGenericPreset();
  const target = initialShlTarget();
  return {
    presetId: gen.id,
    encodingEngine: "legacy",
    merkleManifestDomain: "a0-baseline",
    prepareMode: "prepared",
    preserveIds: false,
    stripEmptyMeta: true,
    stripGeneratedNarratives: true,
    originalJsonText: gen.rawJson,
    jsonText: gen.rawJson,
    jsonDirty: false,
    jsonError: null,
    budgetTarget: "off",
    budgetMode: "auto",
    budgetManualStepIds: [],
    budgetResult: null,
    budgetBusy: false,
    budgetError: null,
    budgetStepsOpen: false,
    linkMode: "off",
    shlTargetId: target.id,
    shlTargetCustomized: false,
    shlLabel: target.label,
    shlLabelCustomized: false,
    bindLocalShl: true,
    authType: "unsigned",
    hashListSalt: crypto.getRandomValues(new Uint8Array(16)),
    hashListRevoked: false,
    codecBusy: null,
    signingBusy: false,
    signingError: null,
    clearMessage: null,
    handoffBanner: null,
    loadedExternalSample: null,
    pendingExternalSample: null,
    projectionResult: null,
    projectedFromFhirJson: null,
    openJsonOnMount: false,
    output: null,
  };
}

export function findGenericPreset(id: string): GenericPreset | undefined {
  return GENERIC_PRESETS.find((p) => p.id === id);
}

export function findDomainPreset(id: string): DomainPreset | undefined {
  return DOMAIN_PRESETS.find((p) => p.id === id);
}

export function findShlTarget(id: string): ShlTargetPreset {
  return SHL_TARGETS.find((t) => t.id === id) ?? SHL_TARGETS[0]!;
}

export function activeCodecName(state: ComposerState): string {
  const dom = findDomainPreset(state.presetId);
  return dom ? dom.codecName : "fhir-generic";
}

export function effectiveLinkMode(state: ComposerState): LinkMode {
  const gen = findGenericPreset(state.presetId);
  return gen?.shlinkOnly ? "link-only" : state.linkMode;
}

export function computeJsonDirty(presetId: string, jsonText: string): boolean {
  const gen = findGenericPreset(presetId);
  const dom = findDomainPreset(presetId);
  if (gen) return jsonText !== gen.rawJson;
  if (dom) return jsonText !== prettyDomainModel(dom);
  return true;
}

export function isBudgetActive(state: ComposerState): boolean {
  return state.budgetTarget !== "off" || state.budgetMode === "manual";
}

export function maybeSyncDefaultTargetForPreset(
  state: ComposerState,
  dom: DomainPreset | undefined,
  force = false,
): void {
  if (!dom?.defaultShlTargetId) return;
  if (!force && state.shlTargetCustomized) return;
  const target = SHL_TARGETS.find((t) => t.id === dom.defaultShlTargetId);
  if (!target) return;
  state.shlTargetId = target.id;
  if (force || !state.shlLabelCustomized) {
    state.shlLabel = target.label;
    if (force) state.shlLabelCustomized = false;
  }
}

export function selectCodecAndSample(
  state: ComposerState,
  codecRaw?: string,
  sampleRaw?: string,
): boolean {
  const codec = codecRaw?.trim().toLowerCase();
  const sample = sampleRaw?.trim();

  if (codec === "fhir-generic" || codec === "generic" || codec === "baseline") {
    const gen =
      (sample
        ? GENERIC_PRESETS.find(
            (p) => p.name === sample || p.id === sample || p.id === `generic:${sample}`,
          )
        : undefined) ?? GENERIC_PRESETS[0]!;
    state.presetId = gen.id;
    state.originalJsonText = gen.rawJson;
    state.jsonText = gen.rawJson;
    state.jsonDirty = false;
    state.linkMode = gen.shlinkOnly ? "link-only" : "off";
    return true;
  }

  if (codec) {
    const exact = sample
      ? DOMAIN_PRESETS.find((d) => d.codecName === codec && d.sampleName === sample)
      : undefined;
    const dom = exact ?? DOMAIN_PRESETS.find((d) => d.codecName === codec);
    if (dom) {
      state.presetId = dom.id;
      state.originalJsonText = prettyDomainModel(dom);
      state.jsonText = state.originalJsonText;
      state.jsonDirty = false;
      state.linkMode = "off";
      maybeSyncDefaultTargetForPreset(state, dom);
      return true;
    }
  }

  if (sample) {
    const gen = GENERIC_PRESETS.find(
      (p) => p.name === sample || p.id === sample || p.id === `generic:${sample}`,
    );
    if (gen) {
      state.presetId = gen.id;
      state.originalJsonText = gen.rawJson;
      state.jsonText = gen.rawJson;
      state.jsonDirty = false;
      state.linkMode = gen.shlinkOnly ? "link-only" : "off";
      return true;
    }
    const dom = DOMAIN_PRESETS.find((d) => d.sampleName === sample || d.id === sample);
    if (dom) {
      state.presetId = dom.id;
      state.originalJsonText = prettyDomainModel(dom);
      state.jsonText = state.originalJsonText;
      state.jsonDirty = false;
      state.linkMode = "off";
      maybeSyncDefaultTargetForPreset(state, dom);
      return true;
    }
  }

  return false;
}

export function clearBudgetFields(state: ComposerState, restoreJson = false): void {
  state.budgetTarget = "off";
  state.budgetMode = "auto";
  state.budgetManualStepIds = [];
  state.budgetResult = null;
  state.budgetBusy = false;
  state.budgetError = null;
  if (restoreJson) {
    state.jsonText = state.originalJsonText;
    state.jsonDirty = computeJsonDirty(state.presetId, state.jsonText);
  }
}

export function applyPresetSelection(state: ComposerState, presetId: string): { openJson: boolean } {
  state.presetId = presetId;
  state.jsonDirty = false;
  state.jsonError = null;
  state.handoffBanner = null;
  state.loadedExternalSample = null;
  state.pendingExternalSample = null;
  state.projectionResult = null;
  state.projectedFromFhirJson = null;
  state.budgetStepsOpen = false;
  clearBudgetFields(state, false);

  const gen = findGenericPreset(presetId);
  const dom = findDomainPreset(presetId);
  if (gen) {
    state.originalJsonText = gen.rawJson;
    state.jsonText = gen.rawJson;
    if (gen.shlinkOnly) {
      state.linkMode = "link-only";
    } else if (state.linkMode === "link-only") {
      state.linkMode = "off";
    }
    return { openJson: false };
  }
  if (dom) {
    state.originalJsonText = prettyDomainModel(dom);
    state.jsonText = state.originalJsonText;
    if (state.linkMode === "link-only") state.linkMode = "off";
    maybeSyncDefaultTargetForPreset(state, dom);
    return { openJson: false };
  }
  if (presetId === CUSTOM_ID) {
    state.originalJsonText = CUSTOM_STARTER_JSON;
    state.jsonText = CUSTOM_STARTER_JSON;
    state.jsonDirty = true;
    if (state.linkMode === "link-only") state.linkMode = "off";
    return { openJson: true };
  }
  return { openJson: false };
}

export function resetCurrentPreset(state: ComposerState): boolean {
  const gen = findGenericPreset(state.presetId);
  const dom = findDomainPreset(state.presetId);
  if (gen) {
    state.originalJsonText = gen.rawJson;
    state.jsonText = gen.rawJson;
  } else if (dom) {
    state.originalJsonText = prettyDomainModel(dom);
    state.jsonText = state.originalJsonText;
  } else {
    return false;
  }
  clearBudgetFields(state, false);
  state.loadedExternalSample = null;
  state.projectionResult = null;
  state.projectedFromFhirJson = null;
  state.handoffBanner = null;
  state.jsonDirty = false;
  state.jsonError = null;
  return true;
}

export function applyProjectionResult(
  state: ComposerState,
  domPreset: DomainPreset,
  result: FromBundleResult<any>,
  sourceFhir: string,
): void {
  const pretty = JSON.stringify(result.model, null, 2);
  state.projectedFromFhirJson = sourceFhir;
  state.projectionResult = result;
  state.presetId = domPreset.id;
  state.originalJsonText = pretty;
  state.jsonText = pretty;
  state.jsonDirty = true;
  state.jsonError = null;
  state.handoffBanner = null;
  state.loadedExternalSample = null;
  if (state.linkMode === "link-only") state.linkMode = "off";
  maybeSyncDefaultTargetForPreset(state, domPreset);
  clearBudgetFields(state, false);
}

export function revertProjectionToFhir(state: ComposerState): boolean {
  const savedFhir = state.projectedFromFhirJson;
  if (!savedFhir) return false;
  state.presetId = CUSTOM_ID;
  state.originalJsonText = savedFhir;
  state.jsonText = savedFhir;
  state.jsonDirty = true;
  state.jsonError = null;
  state.projectionResult = null;
  state.projectedFromFhirJson = null;
  clearBudgetFields(state, false);
  return true;
}

export function applyEmbeddedShlinkToState(
  state: ComposerState,
  shlink: { url?: string; label?: string } | null | undefined,
): boolean {
  const url = shlink?.url?.trim();
  if (!url) return false;
  const matched = SHL_TARGETS.find((t) => {
    if (t.url === url) return true;
    const slug = t.url.split("/demo-shl/")[1];
    return Boolean(slug && url.endsWith(`/demo-shl/${slug}`));
  });
  if (!matched) return false;
  state.linkMode = "summary-with-link";
  state.shlTargetId = matched.id;
  state.shlTargetCustomized = true;
  state.shlLabel = shlink?.label?.trim() || matched.label;
  state.shlLabelCustomized = Boolean(shlink?.label?.trim() && shlink.label.trim() !== matched.label);
  state.bindLocalShl = true;
  return true;
}

export function applyHandoffToState(
  state: ComposerState,
  opts: {
    fromParam?: string | null;
    codecParam?: string;
    sampleParam?: string;
    handoff?: ComposeHandoffPayload | null;
  },
): void {
  const { fromParam, codecParam, sampleParam, handoff } = opts;

  if (fromParam === "view" && handoff) {
    if (
      handoff.kind === "fhir-bundle" &&
      typeof handoff.bundleJson === "string" &&
      handoff.bundleJson.trim().length > 0
    ) {
      state.presetId = CUSTOM_ID;
      try {
        state.jsonText = JSON.stringify(JSON.parse(handoff.bundleJson), null, 2);
      } catch {
        state.jsonText = handoff.bundleJson;
      }
      state.originalJsonText = state.jsonText;
      state.jsonDirty = true;
      state.linkMode = "off";
      applyEmbeddedShlinkToState(state, handoff.shlink);
      state.openJsonOnMount = true;
      state.handoffBanner = handoff.title
        ? `Loaded from Viewer: ${handoff.title} — ready to edit, attach a linked record, or sign.`
        : "Loaded FHIR Bundle from Viewer — ready to edit, attach a linked record, or sign.";
      return;
    }
    if (handoff.kind === "codec-preset" || handoff.codec || handoff.sample) {
      const reqCodec = handoff.codec ?? codecParam;
      const reqSample = handoff.sample ?? sampleParam;
      if (selectCodecAndSample(state, reqCodec, reqSample)) {
        applyEmbeddedShlinkToState(state, handoff.shlink);
        const dom = findDomainPreset(state.presetId);
        if (dom && reqSample && dom.sampleName !== reqSample) {
          state.pendingExternalSample = {
            codec: dom.codecName,
            sample: reqSample,
            title: handoff.title,
          };
          state.handoffBanner = `Loading ${handoff.title || reqSample} (${dom.codecName}) from Viewer…`;
        } else if (handoff.title) {
          state.handoffBanner = `Loaded from Viewer: ${handoff.title}`;
        }
        return;
      }
    }
  }

  if (codecParam || sampleParam) {
    if (selectCodecAndSample(state, codecParam, sampleParam)) {
      const dom = findDomainPreset(state.presetId);
      const gen = findGenericPreset(state.presetId);
      if (dom) {
        if (sampleParam && dom.sampleName !== sampleParam) {
          state.pendingExternalSample = { codec: dom.codecName, sample: sampleParam };
          state.handoffBanner = `Loading ${dom.codecName}/${sampleParam}…`;
        } else {
          state.handoffBanner = `Loaded ${dom.codecName} (${dom.sampleName}) — edit the JSON, attach a linked record, or sign locally.`;
        }
      } else if (gen) {
        state.handoffBanner = `Loaded fhir-generic sample (${gen.name}).`;
      }
    }
  }
}
