// Standardized sender-side budget fitting contract for SHC2 dense QR cards.
//
// Lets senders measure and progressively narrow a codec's typed model to fit a target QR
// version (default Version 25, EC level L) using explicit, pure, idempotent, clinically
// classified steps, while accounting for reserved bytes when a narrowed card should pair
// with an embedded SMART Health Link (`shlink`) to the full remote record.

import { type QrEcLevel } from "./qr.ts";
import { qrVersionForBytes } from "./transport.ts";
import {
  prepareBundle,
  type MerklePrepareCapable,
  type PreparePolicy,
  type ThinningChangeItem,
  type ThinningReport,
} from "./prepare.ts";

/** Semantic classification of how a budget step reduces card size. */
export type BudgetLossKind =
  | "lossless-semantic"
  | "omission-only"
  | "coarsening"
  | "hybrid-offload";

/** Ordering rank from least invasive (`0`) to most invasive (`3`). */
export const BUDGET_LOSS_RANK: Record<BudgetLossKind, number> = {
  "lossless-semantic": 0,
  "omission-only": 1,
  "coarsening": 2,
  "hybrid-offload": 3,
};

/** Clinical risk classification for applying a budget step. */
export type BudgetClinicalRisk = "none" | "low" | "moderate" | "high";

/** Ordering rank from lowest clinical risk (`0`) to highest clinical risk (`3`). */
export const BUDGET_RISK_RANK: Record<BudgetClinicalRisk, number> = {
  none: 0,
  low: 1,
  moderate: 2,
  high: 3,
};

/** Default clinical risk derived from `BudgetLossKind` when a step omits `clinicalRisk`. */
export const DEFAULT_RISK_BY_LOSS_KIND: Record<BudgetLossKind, BudgetClinicalRisk> = {
  "lossless-semantic": "none",
  "omission-only": "low",
  "coarsening": "moderate",
  "hybrid-offload": "high",
};

/** Result returned by a single pure, idempotent `BudgetStep.apply(model)` call. */
export interface BudgetStepResult<M> {
  model: M;
  changed: boolean;
  receipt: string;
}

/** One declarative, pure, idempotent sender-side budget reduction step for model `M`. */
export interface BudgetStep<M> {
  id: string;
  label: string;
  description: string;
  lossKind: BudgetLossKind;
  clinicalRisk?: BudgetClinicalRisk;
  setsSubsetted: boolean;
  apply(model: M): BudgetStepResult<M>;
}

/**
 * Resolves the effective clinical risk for a budget step, falling back cleanly
 * to `DEFAULT_RISK_BY_LOSS_KIND[step.lossKind]` when `clinicalRisk` is omitted.
 */
export function resolveStepClinicalRisk(
  step: Pick<BudgetStep<unknown>, "lossKind" | "clinicalRisk">,
): BudgetClinicalRisk {
  return step.clinicalRisk ?? DEFAULT_RISK_BY_LOSS_KIND[step.lossKind];
}

/**
 * Returns a new array of budget steps stably ordered from lowest to highest clinical risk:
 * 1. `BUDGET_RISK_RANK[resolveStepClinicalRisk(step)]` (`none` < `low` < `moderate` < `high`)
 * 2. `BUDGET_LOSS_RANK[step.lossKind]` (`lossless-semantic` < `omission-only` < `coarsening` < `hybrid-offload`)
 * 3. Original declared order (stable tie-breaker)
 *
 * Never mutates the input array.
 */
export function orderBudgetStepsByRisk<M>(steps: readonly BudgetStep<M>[]): BudgetStep<M>[] {
  return steps
    .map((step, index) => ({ step, index }))
    .sort((a, b) => {
      const riskDiff =
        BUDGET_RISK_RANK[resolveStepClinicalRisk(a.step)] -
        BUDGET_RISK_RANK[resolveStepClinicalRisk(b.step)];
      if (riskDiff !== 0) return riskDiff;
      const lossDiff = BUDGET_LOSS_RANK[a.step.lossKind] - BUDGET_LOSS_RANK[b.step.lossKind];
      if (lossDiff !== 0) return lossDiff;
      return a.index - b.index;
    })
    .map((item) => item.step);
}

/** Exact packed-card and QR-version measurement for a model state. */
export interface BudgetMeasurement<M> {
  cardBytes: number;
  qrVersion: number | null;
  fits: boolean;
  receipts: string[];
  appliedStepIds: string[];
  subsetted: boolean;
  shlinkRecommended: boolean;
  model: M;
}

/** Callback returning full packed SHC2 card bytes for a given codec model `M`. */
export type EncodeCardBytes<M> = (model: M) => Uint8Array | Promise<Uint8Array>;

/** Options controlling QR version measurement and budget targets. */
export interface BudgetOptions {
  /** Maximum acceptable QR version (`1..40`, default `25`). */
  targetQrVersion?: number;
  /**
   * Extra card bytes to reserve for an embedded `shlink` when `subsetted` is `true`
   * (or unconditionally when `reserveOnOriginal` is `true`). Default `0`.
   */
  reserveShlinkBytes?: number;
  /** Also apply `reserveShlinkBytes` to non-subsetted states (default `false`). */
  reserveOnOriginal?: boolean;
  /**
   * Prefix placed before the numeric payload in the QR byte segment.
   * Default `"https://lab.smarthealth.cards/view/#shc2:/"`.
   */
  viewerPrefix?: string;
  /** QR error-correction level (default `"L"`). */
  ecLevel?: QrEcLevel;
}

/** Options for `fitToBudget`, adding loss-kind, risk-ordering, and clinical-risk ceiling controls. */
export interface FitToBudgetOptions extends BudgetOptions {
  /** Most invasive `BudgetLossKind` allowed (default `"coarsening"`). */
  maxLossKind?: BudgetLossKind;
  /**
   * When `true`, stably orders candidate steps by clinical risk (`orderBudgetStepsByRisk`)
   * before applying them. Default `false` (preserves caller's declared step order).
   */
  orderByRisk?: boolean;
  /**
   * Optional maximum permitted `BudgetClinicalRisk` (`"none" | "low" | "moderate" | "high"`).
   * Steps whose effective clinical risk exceeds this ceiling are skipped.
   */
  maxClinicalRisk?: BudgetClinicalRisk;
}

/** One entry in the `individual` or `cumulative` tables from `evaluateBudgetSteps`. */
export interface BudgetStepEvaluation<M> {
  step: BudgetStep<M>;
  measurement: BudgetMeasurement<M>;
  savedBytes: number;
}

/** Complete step-by-step evaluation of a model against a codec's `BUDGET_STEPS`. */
export interface BudgetEvaluation<M> {
  original: BudgetMeasurement<M>;
  individual: BudgetStepEvaluation<M>[];
  cumulative: BudgetStepEvaluation<M>[];
}

export const DEFAULT_TARGET_QR_VERSION = 25;
export const DEFAULT_VIEWER_PREFIX = "https://lab.smarthealth.cards/view/#shc2:/";
export const DEFAULT_EC_LEVEL: QrEcLevel = "L";
export const DEFAULT_MAX_LOSS_KIND: BudgetLossKind = "coarsening";

/**
 * Computes the exact QR version required to carry `cardBytes` (plus optional `extraBytes`
 * reserved for an embedded `shlink`) using `bytesToDigits` and `encodeQr`.
 * Returns `null` if the payload exceeds QR Version 40 at the requested `ecLevel`.
 */
export function measureCardQrVersion(
  cardBytes: Uint8Array,
  opts?: Pick<BudgetOptions, "viewerPrefix" | "ecLevel"> & { extraBytes?: number },
): number | null {
  const viewerPrefix = opts?.viewerPrefix ?? DEFAULT_VIEWER_PREFIX;
  const ecLevel = opts?.ecLevel ?? DEFAULT_EC_LEVEL;
  const extraBytes = Math.max(0, Math.trunc(opts?.extraBytes ?? 0));
  return qrVersionForBytes(cardBytes.length + extraBytes, { ecLevel, prefix: viewerPrefix });
}

interface ResolvedBudgetOpts {
  targetQrVersion: number;
  reserveShlinkBytes: number;
  reserveOnOriginal: boolean;
  viewerPrefix: string;
  ecLevel: QrEcLevel;
}

function resolveBudgetOpts(opts?: BudgetOptions): ResolvedBudgetOpts {
  const targetQrVersion = opts?.targetQrVersion ?? DEFAULT_TARGET_QR_VERSION;
  if (!Number.isInteger(targetQrVersion) || targetQrVersion < 1 || targetQrVersion > 40) {
    throw new Error(`targetQrVersion must be an integer in 1..40 (got ${String(targetQrVersion)})`);
  }
  const reserveShlinkBytes = opts?.reserveShlinkBytes ?? 0;
  if (!Number.isFinite(reserveShlinkBytes) || reserveShlinkBytes < 0) {
    throw new Error(`reserveShlinkBytes must be >= 0 (got ${String(reserveShlinkBytes)})`);
  }
  return {
    targetQrVersion,
    reserveShlinkBytes: Math.trunc(reserveShlinkBytes),
    reserveOnOriginal: opts?.reserveOnOriginal ?? false,
    viewerPrefix: opts?.viewerPrefix ?? DEFAULT_VIEWER_PREFIX,
    ecLevel: opts?.ecLevel ?? DEFAULT_EC_LEVEL,
  };
}

function effectiveTotalBytes<M>(m: BudgetMeasurement<M>, resolved: ResolvedBudgetOpts): number {
  const extraBytes = m.subsetted || resolved.reserveOnOriginal ? resolved.reserveShlinkBytes : 0;
  return m.cardBytes + extraBytes;
}

function makeMeasurement<M>(
  model: M,
  encoded: Uint8Array,
  appliedStepIds: string[],
  receipts: string[],
  subsetted: boolean,
  resolved: ResolvedBudgetOpts,
): BudgetMeasurement<M> {
  const extraBytes = subsetted || resolved.reserveOnOriginal ? resolved.reserveShlinkBytes : 0;
  const qrVersion = measureCardQrVersion(encoded, {
    viewerPrefix: resolved.viewerPrefix,
    ecLevel: resolved.ecLevel,
    extraBytes,
  });
  const fits = qrVersion !== null && qrVersion <= resolved.targetQrVersion;
  return {
    cardBytes: encoded.length,
    qrVersion,
    fits,
    receipts,
    appliedStepIds,
    subsetted,
    shlinkRecommended: subsetted,
    model,
  };
}

/**
 * Evaluates every step in `steps` both individually (against the original model) and
 * cumulatively (in declared order), returning exact packed-card bytes, QR versions,
 * fit flags, receipts, and byte savings for each.
 */
export async function evaluateBudgetSteps<M>(
  model: M,
  steps: readonly BudgetStep<M>[],
  encodeCardBytes: EncodeCardBytes<M>,
  opts?: BudgetOptions,
): Promise<BudgetEvaluation<M>> {
  const resolved = resolveBudgetOpts(opts);
  const originalEncoded = await encodeCardBytes(model);
  const original = makeMeasurement(model, originalEncoded, [], [], false, resolved);

  const individual: BudgetStepEvaluation<M>[] = [];
  for (const step of steps) {
    const res = step.apply(model);
    if (!res.changed) {
      const measurement: BudgetMeasurement<M> = {
        ...original,
        receipts: [],
        appliedStepIds: [],
        model: res.model,
      };
      individual.push({ step, measurement, savedBytes: 0 });
      continue;
    }
    const encoded = await encodeCardBytes(res.model);
    const measurement = makeMeasurement(
      res.model,
      encoded,
      [step.id],
      [res.receipt],
      step.setsSubsetted,
      resolved,
    );
    individual.push({
      step,
      measurement,
      savedBytes: original.cardBytes - measurement.cardBytes,
    });
  }

  const cumulative: BudgetStepEvaluation<M>[] = [];
  let currentModel = model;
  let currentEncoded = originalEncoded;
  let appliedStepIds: string[] = [];
  let receipts: string[] = [];
  let subsetted = false;
  let currentMeasurement = original;

  for (const step of steps) {
    const res = step.apply(currentModel);
    if (res.changed) {
      currentModel = res.model;
      currentEncoded = await encodeCardBytes(currentModel);
      appliedStepIds = [...appliedStepIds, step.id];
      receipts = [...receipts, res.receipt];
      if (step.setsSubsetted) subsetted = true;
      currentMeasurement = makeMeasurement(
        currentModel,
        currentEncoded,
        appliedStepIds,
        receipts,
        subsetted,
        resolved,
      );
    } else {
      currentMeasurement = {
        ...currentMeasurement,
        appliedStepIds: [...appliedStepIds],
        receipts: [...receipts],
        model: res.model,
      };
    }
    cumulative.push({
      step,
      measurement: currentMeasurement,
      savedBytes: original.cardBytes - currentMeasurement.cardBytes,
    });
  }

  return { original, individual, cumulative };
}

/**
 * Progressively applies permitted budget steps (`BUDGET_LOSS_RANK[step.lossKind] <= BUDGET_LOSS_RANK[maxLossKind]`)
 * in order until the packed card fits `targetQrVersion`.
 *
 * - If the unmodified model already fits, returns it immediately with `appliedStepIds: []`,
 *   `subsetted: false`, and `shlinkRecommended: false`.
 * - If no permitted sequence fits `targetQrVersion`, returns the smallest achieved measurement
 *   with `fits: false`.
 */
export async function fitToBudget<M>(
  model: M,
  steps: readonly BudgetStep<M>[],
  encodeCardBytes: EncodeCardBytes<M>,
  opts?: FitToBudgetOptions,
): Promise<BudgetMeasurement<M>> {
  const resolved = resolveBudgetOpts(opts);
  const maxLossKind = opts?.maxLossKind ?? DEFAULT_MAX_LOSS_KIND;
  const maxRank = BUDGET_LOSS_RANK[maxLossKind];
  const maxRiskRank =
    opts?.maxClinicalRisk !== undefined ? BUDGET_RISK_RANK[opts.maxClinicalRisk] : BUDGET_RISK_RANK.high;
  const candidateSteps = opts?.orderByRisk ? orderBudgetStepsByRisk(steps) : steps;

  const originalEncoded = await encodeCardBytes(model);
  const original = makeMeasurement(model, originalEncoded, [], [], false, resolved);
  if (original.fits) {
    return original;
  }

  let currentModel = model;
  let appliedStepIds: string[] = [];
  let receipts: string[] = [];
  let subsetted = false;
  let best = original;

  for (const step of candidateSteps) {
    if (BUDGET_LOSS_RANK[step.lossKind] > maxRank) {
      continue;
    }
    if (BUDGET_RISK_RANK[resolveStepClinicalRisk(step)] > maxRiskRank) {
      continue;
    }
    const res = step.apply(currentModel);
    if (!res.changed) {
      continue;
    }
    currentModel = res.model;
    appliedStepIds = [...appliedStepIds, step.id];
    receipts = [...receipts, res.receipt];
    if (step.setsSubsetted) {
      subsetted = true;
    }
    const encoded = await encodeCardBytes(currentModel);
    const measurement = makeMeasurement(
      currentModel,
      encoded,
      appliedStepIds,
      receipts,
      subsetted,
      resolved,
    );
    if (measurement.fits) {
      return measurement;
    }
    if (effectiveTotalBytes(measurement, resolved) < effectiveTotalBytes(best, resolved)) {
      best = measurement;
    }
  }

  return best;
}

/**
 * Applies an explicit ordered list of `selectedSteps` to `model` (skipping no-op steps where
 * `changed === false`), encodes the resulting model once, and returns its exact `BudgetMeasurement`.
 */
export async function applyBudgetSteps<M>(
  model: M,
  selectedSteps: readonly BudgetStep<M>[],
  encodeCardBytes: EncodeCardBytes<M>,
  opts?: BudgetOptions,
): Promise<BudgetMeasurement<M>> {
  const resolved = resolveBudgetOpts(opts);
  let currentModel = model;
  const appliedStepIds: string[] = [];
  const receipts: string[] = [];
  let subsetted = false;

  for (const step of selectedSteps) {
    const res = step.apply(currentModel);
    if (!res.changed) continue;
    currentModel = res.model;
    appliedStepIds.push(step.id);
    receipts.push(res.receipt);
    if (step.setsSubsetted) subsetted = true;
  }

  const encoded = await encodeCardBytes(currentModel);
  return makeMeasurement(currentModel, encoded, appliedStepIds, receipts, subsetted, resolved);
}

/**
 * Creates a pure, idempotent, zero-clinical-risk `BudgetStep` wrapping `prepareBundle()`
 * (`lossKind: "omission-only"`, `clinicalRisk: "none"`, `setsSubsetted: false`): it rewrites
 * references and drops ids, empty meta and generated narratives, which the decoder does not restore.
 * Runs before any domain omission/coarsening steps to reclaim bytes from verbose UUID refs,
 * top-level resource IDs, empty `meta: {}`, and auto-generated FHIR narratives.
 */
export function createPrepareBudgetStep<M = any>(
  policy?: PreparePolicy,
  opts?: {
    id?: string;
    label?: string;
    description?: string;
    wasmEncoder?: MerklePrepareCapable;
  },
): BudgetStep<M> {
  return {
    id: opts?.id ?? "prepare-compact",
    label: opts?.label ?? "Compact internal references & generated scaffolding",
    description:
      opts?.description ??
      "Rewrites internal entry references to resource:0..N-1 and strips redundant top-level IDs, empty meta objects, and auto-generated FHIR narratives. Clinical data is kept; the original ids, references and generated narratives are not restored on decode.",
    lossKind: "omission-only",
    clinicalRisk: "none",
    setsSubsetted: false,
    apply(model: M): BudgetStepResult<M> {
      const { bundle, thinningReport } = prepareBundle(model, policy, {
        wasmEncoder: opts?.wasmEncoder,
      });
      return {
        model: bundle,
        changed: thinningReport.changed,
        receipt:
          thinningReport.receipts.length > 0
            ? thinningReport.receipts.join("; ")
            : "No redundant references, IDs, empty meta, or generated narratives found",
      };
    },
  };
}

export interface FitBundleWithPreparationOptions<M = any> {
  /** Optional issuer-side preparation policy run before `shc2-merkle` encode (default: verbatim if omitted). */
  preparePolicy?: PreparePolicy;
  /** Optional `shc2-merkle-encode.wasm` instance for WASM-backed `shc2_prepare`. */
  wasmEncoder?: MerklePrepareCapable;
  /** Optional ordered domain thinning `BudgetStep`s evaluated if prepared bundle still exceeds target QR budget. */
  domainSteps?: readonly BudgetStep<M>[];
  /** Encodes a bundle/model into final packed card bytes (e.g. `shc2-merkle` encode). */
  encodeCardBytes: EncodeCardBytes<M>;
  /** Target QR version, SHLink reserve bytes, loss/risk ceilings. */
  budgetOptions?: FitToBudgetOptions;
}

export interface FitBundleWithPreparationResult<M = any> {
  bundle: M;
  thinningReport: ThinningReport;
  measurement: BudgetMeasurement<M>;
}

/**
 * Unified sender-side pipeline that runs optional `prepareBundle()` preparation and (when needed)
 * domain `BudgetStep` thinning BEFORE `shc2-merkle` encode, returning `{ bundle, thinningReport, measurement }`
 * so Compose/Lab UI can transparently display every thinned vs. preserved element.
 */
export async function fitBundleWithPreparation<M = any>(
  bundle: M,
  opts: FitBundleWithPreparationOptions<M>,
): Promise<FitBundleWithPreparationResult<M>> {
  const effectivePolicy: PreparePolicy = opts.preparePolicy ?? { mode: "verbatim" };
  const prepared = prepareBundle(bundle, effectivePolicy, { wasmEncoder: opts.wasmEncoder });

  const steps = opts.domainSteps ?? [];
  const measurement = await fitToBudget(
    prepared.bundle,
    steps,
    opts.encodeCardBytes,
    opts.budgetOptions,
  );

  const extraChanges: ThinningChangeItem[] = [];
  for (let i = 0; i < measurement.appliedStepIds.length; i++) {
    const stepId = measurement.appliedStepIds[i]!;
    const receipt = measurement.receipts[i] ?? stepId;
    extraChanges.push({
      category: "budget-step",
      action: stepId,
      count: 1,
      reason: receipt,
    });
  }

  const finalBytes = new TextEncoder().encode(JSON.stringify(measurement.model)).length;
  const thinningReport: ThinningReport = {
    ...prepared.thinningReport,
    mode:
      measurement.appliedStepIds.length > 0
        ? "thinned"
        : prepared.thinningReport.mode,
    changed: prepared.thinningReport.changed || measurement.appliedStepIds.length > 0,
    preparedBytes: finalBytes,
    savedBytes: prepared.thinningReport.originalBytes - finalBytes,
    changes: [...prepared.thinningReport.changes, ...extraChanges],
    receipts: [...prepared.thinningReport.receipts, ...measurement.receipts],
  };

  return {
    bundle: measurement.model,
    thinningReport,
    measurement,
  };
}
