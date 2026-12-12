/**
 * compose/src/budget-ui.ts — Pure sender-side QR Budget (`fitToBudget`) registry & analysis engine
 * for the interactive Card Composer (`/compose/`).
 *
 * Imports the 9 pure-TS per-codec `BUDGET_STEPS` modules and `src/budget.ts` (zero Node APIs).
 */
import {
  applyBudgetSteps,
  evaluateBudgetSteps,
  fitToBudget,
  type BudgetMeasurement,
  type BudgetStep,
  type EncodeCardBytes,
} from "../../../src/budget.ts";
import { BUDGET_STEPS as BP_SMBP_STEPS } from "../../../codecs/bp-smbp/budget.ts";
import { BUDGET_STEPS as CGM_AGP_STEPS } from "../../../codecs/cgm-agp/budget.ts";
import { BUDGET_STEPS as ECG_STRIP_STEPS } from "../../../codecs/ecg-strip/budget.ts";
import { BUDGET_STEPS as EYE_EXAM_STEPS } from "../../../codecs/eye-exam/budget.ts";
import { BUDGET_STEPS as FHIR_GENERIC_STEPS } from "../../../codecs/fhir-generic/budget.ts";
import { BUDGET_STEPS as GENETIC_PEDIGREE_STEPS } from "../../../codecs/genetic-pedigree/budget.ts";
import { BUDGET_STEPS as GROWTH_CHART_STEPS } from "../../../codecs/growth-chart/budget.ts";
import { BUDGET_STEPS as IPS_FULL_STEPS } from "../../../codecs/ips-full/budget.ts";
import { BUDGET_STEPS as ONCOLOGY_MCODE_STEPS } from "../../../codecs/oncology-mcode/budget.ts";

export type BudgetTarget = "off" | 22 | 25 | 33;
export type BudgetMode = "auto" | "manual";

export interface BudgetTargetOption {
  value: BudgetTarget;
  label: string;
  sublabel: string;
}

export const BUDGET_TARGETS: readonly BudgetTargetOption[] = [
  { value: "off", label: "Off", sublabel: "Full record" },
  { value: 22, label: "Version 22-L", sublabel: "Classic card" },
  { value: 25, label: "Version 25-L", sublabel: "Phone screen" },
  { value: 33, label: "Version 33-L", sublabel: "Dense phone" },
];

/** All 9 codecs that define pure, declarative sender-side `BUDGET_STEPS`. */
export const CODEC_BUDGET_STEPS: Readonly<Record<string, readonly BudgetStep<any>[]>> = {
  "cgm-agp": CGM_AGP_STEPS,
  "ecg-strip": ECG_STRIP_STEPS,
  "ips-full": IPS_FULL_STEPS,
  "bp-smbp": BP_SMBP_STEPS,
  "eye-exam": EYE_EXAM_STEPS,
  "growth-chart": GROWTH_CHART_STEPS,
  "genetic-pedigree": GENETIC_PEDIGREE_STEPS,
  "oncology-mcode": ONCOLOGY_MCODE_STEPS,
  "fhir-generic": FHIR_GENERIC_STEPS,
};

export function getBudgetStepsForCodec(codecName: string): readonly BudgetStep<any>[] | null {
  return CODEC_BUDGET_STEPS[codecName] ?? null;
}

export function hasBudgetSteps(codecName: string): boolean {
  return Object.prototype.hasOwnProperty.call(CODEC_BUDGET_STEPS, codecName);
}

export type UiLossBadgeKind = "lossless" | "drop-notes" | "filter" | "coarsening";

export interface BudgetLossBadge {
  kind: UiLossBadgeKind;
  label: string;
  cssClass: "is-lossless" | "is-drop-notes" | "is-filter" | "is-coarsening";
}

export function classifyStepLossBadge(step: Pick<BudgetStep<unknown>, "id" | "lossKind">): BudgetLossBadge {
  if (step.lossKind === "lossless-semantic") {
    return { kind: "lossless", label: "Lossless", cssClass: "is-lossless" };
  }
  if (step.lossKind === "omission-only") {
    if (step.id.includes("note")) {
      return { kind: "drop-notes", label: "Drop notes", cssClass: "is-drop-notes" };
    }
    if (/text|narrative/.test(step.id)) {
      return { kind: "drop-notes", label: "Drop text", cssClass: "is-drop-notes" };
    }
    return { kind: "filter", label: "Filter items", cssClass: "is-filter" };
  }
  return { kind: "coarsening", label: "Reduce detail", cssClass: "is-coarsening" };
}

export interface BudgetStepRowView {
  step: BudgetStep<any>;
  badge: BudgetLossBadge;
  applied: boolean;
  changed: boolean;
  receipt: string;
  cardBytes: number;
  qrVersion: number | null;
  savedBytes: number;
}

export interface BudgetUiAnalysis {
  codecName: string;
  mode: BudgetMode;
  targetQrVersion: number | null;
  reserveShlinkBytes: number;
  original: BudgetMeasurement<unknown>;
  active: BudgetMeasurement<unknown>;
  savedBytes: number;
  appliedSteps: BudgetStep<any>[];
  appliedLossBadges: BudgetLossBadge[];
  rows: BudgetStepRowView[];
  shlinkRecommended: boolean;
}

export interface ComputeBudgetAnalysisParams<M> {
  codecName: string;
  originalModel: M;
  steps: readonly BudgetStep<M>[];
  encodeCardBytes: EncodeCardBytes<M>;
  mode: BudgetMode;
  targetQrVersion: number | null;
  manualStepIds?: readonly string[];
  reserveShlinkBytes?: number;
  reserveOnOriginal?: boolean;
  viewerPrefix?: string;
}

function memoizeEncoder<M>(encodeCardBytes: EncodeCardBytes<M>): EncodeCardBytes<M> {
  const cache = new Map<string, Uint8Array>();
  return async (model: M) => {
    const key = JSON.stringify(model);
    const hit = cache.get(key);
    if (hit) return hit;
    let encoded: Uint8Array;
    try {
      encoded = await encodeCardBytes(model);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/exceeds|LIMIT|too large/i.test(msg)) {
        // Record exceeds single-card WASM limit before budget trimming; report >Version 40-L so fitToBudget continues stepping.
        encoded = new Uint8Array(4097);
      } else {
        throw err;
      }
    }
    cache.set(key, encoded);
    return encoded;
  };
}

/**
 * Evaluates a codec's `BUDGET_STEPS` against `originalModel`, either automatically
 * via `fitToBudget` (when `mode === "auto"` and `targetQrVersion !== null`) or by
 * applying the exact user-checked `manualStepIds` in declared order.
 */
export async function computeBudgetAnalysis<M>(
  params: ComputeBudgetAnalysisParams<M>,
): Promise<BudgetUiAnalysis> {
  const {
    codecName,
    originalModel,
    steps,
    mode,
    targetQrVersion,
    manualStepIds = [],
    reserveShlinkBytes = 0,
    reserveOnOriginal = false,
    viewerPrefix,
  } = params;

  const memoEncode = memoizeEncoder(params.encodeCardBytes);
  const evalTarget = targetQrVersion ?? 25;
  const budgetOpts = {
    targetQrVersion: evalTarget,
    reserveShlinkBytes,
    reserveOnOriginal,
    ...(viewerPrefix !== undefined ? { viewerPrefix } : {}),
    ecLevel: "L" as const,
  };

  // Run full individual + cumulative evaluation (memoized, so zero duplicate WASM calls)
  const evaluation = await evaluateBudgetSteps(originalModel, steps, memoEncode, budgetOpts);

  let active: BudgetMeasurement<M>;
  const activeReceiptByStepId = new Map<string, string>();

  if (mode === "auto" && targetQrVersion !== null) {
    active = await fitToBudget(originalModel, steps, memoEncode, {
      ...budgetOpts,
      targetQrVersion,
    });
  } else if (mode === "manual") {
    const selectedSet = new Set(manualStepIds);
    const selectedSteps = steps.filter((s) => selectedSet.has(s.id));
    active = await applyBudgetSteps(originalModel, selectedSteps, memoEncode, {
      ...budgetOpts,
      targetQrVersion: targetQrVersion ?? 40,
    });
  } else {
    active = evaluation.original;
  }

  for (let i = 0; i < active.appliedStepIds.length; i++) {
    const id = active.appliedStepIds[i]!;
    const rec = active.receipts[i];
    if (rec) activeReceiptByStepId.set(id, rec);
  }

  const appliedSet = new Set(active.appliedStepIds);
  const appliedSteps = steps.filter((s) => appliedSet.has(s.id));

  const seenBadgeKinds = new Set<UiLossBadgeKind>();
  const appliedLossBadges: BudgetLossBadge[] = [];
  for (const s of appliedSteps) {
    const b = classifyStepLossBadge(s);
    if (!seenBadgeKinds.has(b.kind)) {
      seenBadgeKinds.add(b.kind);
      appliedLossBadges.push(b);
    }
  }

  const rows: BudgetStepRowView[] = evaluation.individual.map((entry) => {
    const isApplied = appliedSet.has(entry.step.id);
    const indivChanged = entry.measurement.appliedStepIds.length > 0;
    const receipt =
      activeReceiptByStepId.get(entry.step.id) ??
      (indivChanged ? (entry.measurement.receipts[0] ?? entry.step.description) : "No change");
    return {
      step: entry.step,
      badge: classifyStepLossBadge(entry.step),
      applied: isApplied,
      changed: indivChanged || activeReceiptByStepId.has(entry.step.id),
      receipt,
      cardBytes: entry.measurement.cardBytes,
      qrVersion: entry.measurement.qrVersion,
      savedBytes: entry.savedBytes,
    };
  });

  return {
    codecName,
    mode,
    targetQrVersion,
    reserveShlinkBytes,
    original: evaluation.original,
    active,
    savedBytes: evaluation.original.cardBytes - active.cardBytes,
    appliedSteps,
    appliedLossBadges,
    rows,
    shlinkRecommended: active.subsetted,
  };
}
