/**
 * residual.ts — the model's rules the profiles do not state, published next to them.
 *
 * Each entry says why the rule is outside. The pairwise and per-group rules (overlaps, the flow
 * pairing count) are stated with FHIRPath 3.0 defineVariable, which the HL7 validator supports; only
 * the check digit is left. PROFILES.md repeats the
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
];
