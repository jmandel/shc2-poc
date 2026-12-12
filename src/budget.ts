// Descriptions and pure transforms for issuer-approved thinning.
// Orchestration and validation belong to card-issuer.ts.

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
