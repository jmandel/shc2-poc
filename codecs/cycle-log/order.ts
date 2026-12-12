// Optional producer convention. No dependency on a particular Pack or encoder.
import recipe from "../../cards/order/cycle-log-v1.json";
import type { Bundle } from "../../src/card-shape.ts";

export const cycleOrderId = recipe.id;
const groups = new Map(recipe.groups.flatMap((types, group) => types.map((type) => [type, group] as const)));
const codingRanks = new Map(Object.entries(recipe.codingRanks));

// Ordinary Unicode scalar order, independent of locale and UTF-16 surrogate order.
function compare(a: string, b: string) {
  if (a === b) return 0;
  const x = Array.from(a),
    y = Array.from(b);
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    const d = x[i]!.codePointAt(0)! - y[i]!.codePointAt(0)!;
    if (d) return d;
  }
  return x.length - y.length;
}

function sortKey(r: any) {
  const group = groups.get(r.resourceType);
  if (group === undefined) throw Error("Unrecognized cycle resource type");
  const date: string =
    r.effectiveDateTime ?? r.effectivePeriod?.start ?? r.performedDateTime ?? r.onsetDateTime ?? "";
  const day = /^\d{4}-\d\d-\d\d(?:T|$)/.test(date) ? date.slice(0, 10) : "";
  const concept = r.code ?? r.medicationCodeableConcept;
  const first = concept?.coding?.[0];
  const code = first ? (first.system ?? "") + "|" + (first.code ?? "") : (concept?.text ?? "");
  const rank =
    r.resourceType === "MedicationStatement"
      ? recipe.medicationRank
      : r.effectivePeriod
        ? recipe.intervalRank
        : (codingRanks.get(code) ?? recipe.otherRank);
  const value = r.valueCodeableConcept?.coding?.[0];
  const sub =
    rank === recipe.medicationRank
      ? recipe.medications.indexOf(code)
      : rank === recipe.symptomRank
        ? recipe.symptoms.indexOf(value?.system + "|" + value?.code)
        : -1;
  const time = [recipe.medicationRank, recipe.bleedingRank, recipe.symptomRank].includes(rank) ? date : "";
  return { group, day, rank, code, date, time, sub: sub < 0 ? Number.MAX_SAFE_INTEGER : sub };
}

/** Source indices in recommended output order. Generate addresses after sorting. */
export function cycleOrder(entries: Bundle["entry"]): number[] {
  return entries
    .map(({ resource }, i) => ({ i, ...sortKey(resource) }))
    .sort(
      (a, b) =>
        a.group - b.group ||
        compare(a.day, b.day) ||
        a.rank - b.rank ||
        compare(a.time, b.time) ||
        a.sub - b.sub ||
        compare(a.code, b.code) ||
        compare(a.date, b.date) ||
        a.i - b.i,
    )
    .map(({ i }) => i);
}
