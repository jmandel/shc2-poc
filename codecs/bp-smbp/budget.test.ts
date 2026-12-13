import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { BUDGET_STEPS } from "./budget.ts";
import { fromBundle } from "./from-bundle.ts";
import type { Shc2BpSmbpBundle, Shc2BpSmbpCardContents } from "./types.ts";

const EXAMPLES_DIR = join(import.meta.dir, "examples");
const SAMPLE_FILES = readdirSync(EXAMPLES_DIR).filter((f) => f.endsWith(".json")).sort();

function isObservation({ resource }: { resource: any }, code: string, label?: string): boolean {
  return resource.resourceType === "Observation" && resource.code.coding.some((c: any) => c.code === code)
    && (!label || resource.code.text?.startsWith(label));
}

function loadSample(file: string): Shc2BpSmbpCardContents {
  return JSON.parse(readFileSync(join(EXAMPLES_DIR, file), "utf8")) as Shc2BpSmbpCardContents;
}

/** Every `reference` in the Bundle that resolves to no entry (by fullUrl or Type/id). */
function danglingReferences(bundle: Shc2BpSmbpBundle): string[] {
  const targets = new Set<string>();
  for (const e of bundle.entry) {
    targets.add(e.fullUrl);
    if (e.resource.id) targets.add(`${e.resource.resourceType}/${e.resource.id}`);
  }
  const out: string[] = [];
  const walk = (node: unknown, where: string): void => {
    if (Array.isArray(node)) node.forEach((n, i) => walk(n, `${where}[${i}]`));
    else if (node && typeof node === "object") {
      for (const [k, v] of Object.entries(node)) {
        if (k === "reference" && typeof v === "string" && !targets.has(v)) out.push(`${where}: ${v}`);
        else walk(v, `${where}.${k}`);
      }
    }
  };
  for (const e of bundle.entry) walk(e.resource, e.fullUrl);
  return out;
}

function summaries(bundle: Shc2BpSmbpBundle) {
  return bundle.entry.filter((e) => isObservation(e, "96607-7") || isObservation(e, "acc-aha-2017-bp-category"));
}

/** stage2-90d with the overall average derivedFrom every reading, so dropping readings would dangle. */
function stage2WithDerivedFrom(): Shc2BpSmbpCardContents {
  const card = loadSample("stage2-90d.json");
  const readingUrls = card.bundle.entry.filter((e) => isObservation(e, "85354-9")).map((e) => e.fullUrl);
  const overallEntry = card.bundle.entry.find((e) => isObservation(e, "96607-7", "Overall"))!;
  const { component, ...rest } = overallEntry.resource as any;
  overallEntry.resource = { ...rest, derivedFrom: readingUrls.map((reference) => ({ reference })), component };
  return card;
}

describe("bp-smbp budget steps keep the sender's summaries and leave no dangling references", () => {
  test("each step, alone and in sequence, keeps every average and category Observation unchanged", () => {
    for (const file of SAMPLE_FILES) {
      const sample = loadSample(file);
      const before = summaries(sample.bundle);
      expect(before.length, file).toBe(5);
      let cur = sample;
      for (const step of BUDGET_STEPS) {
        const alone = step.apply(sample);
        expect(summaries(alone.model.bundle), `${file}/${step.id}`).toEqual(before);
        expect(danglingReferences(alone.model.bundle), `${file}/${step.id}`).toEqual([]);
        cur = step.apply(cur).model;
        expect(summaries(cur.bundle), `${file}/${step.id} (cumulative)`).toEqual(before);
        expect(danglingReferences(cur.bundle), `${file}/${step.id} (cumulative)`).toEqual([]);
      }
    }
  });

  test("receipts say the summaries were kept when readings are dropped", () => {
    const res = BUDGET_STEPS.find((s) => s.id === "keep-last-30d")!.apply(loadSample("stage2-90d.json"));
    expect(res.changed).toBe(true);
    expect(res.receipt).toContain("kept 5 supplied average/category Observation(s) unchanged");
  });

  test("derivedFrom references to dropped readings are removed, and the receipt says so", () => {
    const card = stage2WithDerivedFrom();
    expect(danglingReferences(card.bundle)).toEqual([]);
    const res = BUDGET_STEPS.find((s) => s.id === "keep-last-30d")!.apply(card);
    expect(res.changed).toBe(true);
    expect(danglingReferences(res.model.bundle)).toEqual([]);
    const overall = res.model.bundle.entry.find((e) => isObservation(e, "96607-7", "Overall"))!.resource as any;
    const keptReadings = res.model.bundle.entry.filter((e) => isObservation(e, "85354-9")).length;
    expect(overall.derivedFrom.length).toBe(keptReadings);
    expect(res.receipt).toMatch(/removed \d+ derivedFrom reference\(s\) to dropped readings/);
    // The trimmed card still projects strictly, summaries included.
    expect(() => fromBundle(res.model.bundle)).not.toThrow();
  });

  test("a category whose average is gone is removed rather than left dangling", () => {
    const card = loadSample("stage2-90d.json");
    // Point the category at a reading that the 30-day step drops.
    const firstReading = card.bundle.entry.find((e) => isObservation(e, "85354-9"))!;
    const cat = card.bundle.entry.find((e) => isObservation(e, "acc-aha-2017-bp-category"))!.resource as any;
    cat.derivedFrom = [{ reference: firstReading.fullUrl }];
    const res = BUDGET_STEPS.find((s) => s.id === "keep-last-30d")!.apply(card);
    expect(danglingReferences(res.model.bundle)).toEqual([]);
    expect(res.model.bundle.entry.some((e) => isObservation(e, "acc-aha-2017-bp-category"))).toBe(false);
    expect(res.receipt).toContain(`removed category Observation(s) ${cat.id}`);
  });
});
