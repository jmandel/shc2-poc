// "Lossless" means lossless: for every Pack sample, a budget step labelled `lossless-semantic` must
// leave the card contents exactly as they were, after a round trip through the shared FHIR Codec
// with the Pack. The shared codec restores nothing a step removes, so a step that drops text,
// codings or entries is `omission-only` (or `coarsening`), never lossless.
import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { roundTripLocalMerkle } from "./merkle-local.ts";
import type { BudgetStep } from "./budget.ts";
import { ALL_CODECS, REPO_ROOT } from "../tools/codec-catalog.ts";

function canonicalJson(val: unknown): string {
  if (val === null || typeof val !== "object") return JSON.stringify(val);
  if (Array.isArray(val)) return `[${val.map(canonicalJson).join(",")}]`;
  const entries = Object.entries(val as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
}

function samples(name: string): { file: string; contents: unknown }[] {
  const dir = join(REPO_ROOT, "codecs", name, "examples");
  return readdirSync(dir)
    .filter((f) => f.endsWith(".json") && !f.endsWith(".model.json"))
    .sort()
    .map((f) => ({ file: f, contents: JSON.parse(readFileSync(join(dir, f), "utf8")) }))
    .filter((s) => s.contents && typeof s.contents === "object" && ("bundle" in s.contents || "shlink" in s.contents));
}

const packsWithSteps = new Map<string, BudgetStep<any>[]>();
for (const name of ALL_CODECS) {
  const path = join(REPO_ROOT, "codecs", name, "budget.ts");
  if (existsSync(path)) packsWithSteps.set(name, (await import(path)).BUDGET_STEPS);
}

describe("budget steps labelled lossless are lossless through the shared FHIR Codec", () => {
  test("at least one Pack has budget steps", () => {
    expect(packsWithSteps.size).toBeGreaterThan(0);
  });

  for (const [name, steps] of packsWithSteps) {
    const lossless = steps.filter((s) => s.lossKind === "lossless-semantic");
    test(`${name}: ${lossless.length} lossless step(s) leave every sample unchanged`, async () => {
      for (const sample of samples(name)) {
        const before = canonicalJson(sample.contents);
        for (const step of lossless) {
          const out = step.apply(structuredClone(sample.contents));
          const domain = name === "fhir-generic" ? null : name;
          const rt = await roundTripLocalMerkle(out.model, domain);
          expect(canonicalJson(rt.doc), `${name}/${sample.file}: step ${step.id}`).toBe(before);
        }
      }
    }, 120_000);
  }
});
