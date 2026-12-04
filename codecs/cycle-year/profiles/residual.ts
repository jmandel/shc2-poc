/**
 * residual.ts — the model's rules the profiles do not state, published next to them.
 *
 * Each entry says why the rule is outside and whether that is inherent to R4 FHIRPath. All three
 * left are pairwise comparisons or a check digit. PROFILES.md repeats the
 * list with the mapping of every rule in CROSS_FIELD_RULES (a test checks both).
 */
export interface Residual {
  id: string;
  rule: string;
  /** Why the profiles cannot state it today. */
  why: string;
  /** inherent: R4 FHIRPath cannot state it at all; change: a small model or codec change would let it be stated. */
  kind: "inherent" | "change";
  /** What would bring it inside, or what covers it outside the profiles. */
  remedy: string;
}

export const RESIDUAL: Residual[] = [
  {
    id: "snomed-check-digit",
    rule: "A SNOMED CT id passes the Verhoeff check digit.",
    why: "FHIRPath has no loops or table lookups; an unrolled expression for 18 digits would run to kilobytes. The profiles check the shape and the partition (cy-coding).",
    kind: "inherent",
    remedy: "Terminology validation covers it: the HL7 validator with a terminology server rejects a SNOMED CT code that does not exist, which is stronger than the check digit.",
  },
  {
    id: "no-overlap-coverage",
    rule: "Coverage statements for the same series do not overlap.",
    why: "A pairwise comparison of periods: R4 FHIRPath has no variables, so an expression cannot compare one entry with another (defineVariable is FHIRPath 3.0; sort is too).",
    kind: "inherent",
    remedy: "Stateable with FHIRPath 3.0 defineVariable, which the HL7 validator supports but R4 does not define. No small model change removes it: overlapping statements with different statuses contradict each other.",
  },
  {
    id: "no-overlap-intervals",
    rule: "Intervals of one state (the same code and value) neither overlap nor touch: the decoder writes their union.",
    why: "A pairwise comparison of periods, as for coverage statements.",
    kind: "inherent",
    remedy: "The model merges such intervals (normalize), so a Bundle that has them says the same days another way: the lifter reports the merge as a spelling change, and the Bundle is not conformant. Stateable with FHIRPath 3.0.",
  },
];
