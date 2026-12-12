import { bundleRecipe, type ThinningStep } from "../../src/card-issuer.ts";
import { BUDGET_STEPS as ecg } from "../../codecs/ecg-strip/budget.ts";
import { BUDGET_STEPS as cgm } from "../../codecs/cgm-agp/budget.ts";
import { BUDGET_STEPS as ips, labWindow } from "../../codecs/ips-full/budget.ts";

// Demonstration policy for synthetic data only. Keep undated events, other
// resources and explicit identities. Do not infer dates from partial precision.
export function cycleWindow(days: number): ThinningStep {
  if (!Number.isInteger(days) || days < 1) throw Error("Expected positive day count");
  return {
    id: "cycle-last-" + days + "-calendar-days",
    apply(bundle) {
      const dates = bundle.entry.map(({ resource: r }) => {
        if (!["Observation", "MedicationStatement"].includes(r.resourceType)) return null;
        const d = r.effectiveDateTime?.match(/^(\d{4}-\d\d-\d\d)(T|$)/)?.[1];
        return d ? Date.parse(d + "T00:00:00Z") : null;
      });
      const latest = dates.reduce<number>((n, d) => (d === null ? n : Math.max(n, d)), -Infinity);
      const start = latest - (days - 1) * 86400000;
      const entry = bundle.entry.filter((_, i) => dates[i] == null || dates[i]! >= start);
      const count = bundle.entry.length - entry.length;
      if (!count) return { bundle, receipt: "Already within window" };
      const tag = [...(bundle.meta?.tag ?? [])];
      if (
        !tag.some(
          (t) =>
            t.code === "SUBSETTED" && t.system === "http://terminology.hl7.org/CodeSystem/v3-ObservationValue",
        )
      )
        tag.push({ system: "http://terminology.hl7.org/CodeSystem/v3-ObservationValue", code: "SUBSETTED" });
      return {
        bundle: { ...bundle, entry, meta: { ...bundle.meta, tag } },
        receipt:
          "Omitted " +
          count +
          " dated observations or medication statements before " +
          new Date(start).toISOString().slice(0, 10),
      };
    },
  };
}

// Alternative issuer policies, each applied to the untouched source.
// The order is for this experiment, never a recommendation about clinical utility.
const recipe = (steps: readonly import("../../src/budget.ts").BudgetStep<any>[], id: string) => {
  const step = steps.find((s) => s.id === id);
  if (!step) throw Error("Unknown step: " + id);
  return bundleRecipe(step);
};
const reduceRate = recipe(ecg, "downsample-to-250hz");
const latestLabs = bundleRecipe(labWindow(true));
export const recipes: Record<string, ThinningStep[][]> = {
  "ecg-strip": [[reduceRate], [recipe(ecg, "downsample-half-rate")], [recipe(ecg, "quantize-10uv"), reduceRate]],
  "cgm-agp": [[recipe(cgm, "thin-15m-uniform")]],
  "ips-full": [[latestLabs], [recipe(ips, "keep-latest-per-vaccine"), latestLabs]],
  "cycle-log": [180, 90, 60, 30].map((days) => [cycleWindow(days)]),
};
