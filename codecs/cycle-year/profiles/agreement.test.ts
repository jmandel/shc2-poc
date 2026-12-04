/**
 * agreement.test.ts — the two-way test of "conformant means it fits", owned jointly by the
 * profiles and the lifter. One predicate (`agrees` in agreement.ts): a Bundle conforms to the
 * closed profiles exactly when the lifter lifts it exactly with no note. A spelling change, a
 * loss and a refusal are all non-conformant.
 *
 *   R4_DEFINITIONS=<dir> bun test codecs/cycle-year/profiles/agreement.test.ts
 *
 * The lists at the end are the agreed exceptions; PROFILES.md explains each. To see the current
 * values: R4_DEFINITIONS=<dir> bun codecs/cycle-year/profiles/agreement.ts --pins
 */
import { beforeAll, describe, expect, test } from "bun:test";
import { carriers, mutationDisagreements, ruleDisagreements, runMutations, runRuleMutations, runVariants, variantDisagreements, variantExpectations, type Outcome, type VariantRow } from "./agreement.ts";
import { R4_DEFINITIONS } from "./r4.ts";
import { SD_URL, SHAPES } from "./shapes.ts";

const T = { timeout: 900_000 };

describe.skipIf(!R4_DEFINITIONS)("checker and lifter agree", () => {
  let outcomes: Outcome[] = [];
  let rows: VariantRow[] = [];
  beforeAll(async () => { outcomes = (await runMutations()).outcomes; rows = await runVariants(); }, 900_000);

  test("every profile has a decoder-emitted instance to mutate", async () => {
    const cs = await carriers();
    expect(SHAPES.filter((s) => s.type !== "Bundle" && !cs.has(SD_URL(s.name))).map((s) => s.name)).toEqual([]);
  }, T);

  test("every closed-path addition and every modifier value the model cannot hold fails the checker", () => {
    expect(outcomes.length).toBeGreaterThan(2000);
    expect(outcomes.filter((o) => o.conforms && o.kind !== "type" && o.kind !== "value").map((o) => `${o.profile}: ${o.detail}`)).toEqual([]);
  });

  test("a meta.profile naming a sibling profile is generated for every profile and rejected by the checker", () => {
    const sib = outcomes.filter((o) => o.detail.endsWith("naming a sibling profile"));
    expect(sib.length).toBe(SHAPES.length);
    expect(sib.filter((o) => o.conforms).map((o) => o.profile)).toEqual([]);
  });

  test("mechanical additions: conforms ⇔ lifted exactly with no note", () => {
    expect(mutationDisagreements(outcomes)).toEqual(KNOWN_MUTATION_DISAGREEMENTS);
  });

  test("rule-level violations: conforms ⇔ lifted exactly with no note", async () => {
    const os = await runRuleMutations();
    expect(os.filter((o) => o.reasons[0] === "no carrier").map((o) => o.detail)).toEqual([]);
    expect(ruleDisagreements(os)).toEqual(KNOWN_RULE_DISAGREEMENTS);
  }, T);

  test("the lifter's variants: conforms ⇔ lifted exactly with no note, and \"same\" means conformant", () => {
    expect(variantDisagreements(rows)).toEqual(KNOWN_VARIANT_DISAGREEMENTS);
    expect(variantExpectations(rows)).toEqual(KNOWN_VARIANT_EXPECTATIONS);
  });
});

/* ------------------------------------------------------------------ */
/* The agreed exceptions (target: none)                                */
/* ------------------------------------------------------------------ */

/** "<conforms|rejected> / <lift verdict>: <element or value>" of mechanical additions. */
const KNOWN_MUTATION_DISAGREEMENTS: string[] = [];
const KNOWN_RULE_DISAGREEMENTS: string[] = [];
const KNOWN_VARIANT_DISAGREEMENTS: string[] = [];
/** Variants whose "same" expectation (conformant) differs from the checker's verdict on every base it changes. */
const KNOWN_VARIANT_EXPECTATIONS: string[] = [];
