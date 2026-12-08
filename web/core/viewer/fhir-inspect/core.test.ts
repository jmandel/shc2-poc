import { describe, expect, test } from "bun:test";
import { detailFor, inspectBundle } from "./index.ts";
import { hiddenLeaves, loadCorpus } from "./test-utils.ts";

const corpus = loadCorpus();

describe("fhir-inspect core", () => {
  test("corpus is non-trivial", () => {
    expect(corpus.length).toBeGreaterThan(50);
  });

  test("nothing hidden: every leaf of every resource in every corpus bundle is surfaced", () => {
    const failures: string[] = [];
    let resources = 0;
    for (const { file, bundle } of corpus) {
      const model = inspectBundle(bundle);
      for (const e of model.index.entries) {
        resources++;
        const detail = detailFor(model, e.key)!;
        const missing = hiddenLeaves(e.resource, detail);
        if (missing.length) failures.push(`${file} ${e.key}: ${missing.slice(0, 5).join("; ")}`);
      }
    }
    expect(resources).toBeGreaterThan(1000);
    expect(failures.slice(0, 20)).toEqual([]);
  }, 120_000);

  test("every reference that resolves gets a target key and reverse link", () => {
    const { bundle } = corpus.find((c) => c.file.includes("insurance-card/examples/family-ppo-full"))!;
    const model = inspectBundle(bundle);
    const cov = model.summaries.find((s) => s.resourceType === "Coverage")!;
    const d = detailFor(model, cov.key)!;
    const resolved = d.refsOut.filter((r) => r.ref.targetKey);
    expect(resolved.length).toBeGreaterThan(0);
    const target = resolved[0]!.ref.targetKey!;
    expect(detailFor(model, target)!.refsIn.some((r) => r.targetKey === cov.key)).toBe(true);
  });

  test("layout groups high-volume types by code with stats", () => {
    const { bundle } = corpus.find((c) => c.file.includes("cgm-agp/examples/libre-14d"))!;
    const model = inspectBundle(bundle);
    const obs = model.sections.flatMap((s) => s.types).find((t) => t.resourceType === "Observation")!;
    expect(obs.count).toBeGreaterThan(4000);
    expect(obs.codeGroups).not.toBeNull();
    const top = obs.codeGroups![0]!;
    expect(top.stats?.n).toBeGreaterThan(1000);
    expect(top.stats!.min).toBeLessThanOrEqual(top.stats!.median);
  });

  test("document bundles get a Composition outline", () => {
    const { bundle } = corpus.find((c) => c.bundle.type === "document")!;
    const model = inspectBundle(bundle);
    expect(model.outline).not.toBeNull();
    expect(model.outline!.nodes.length).toBeGreaterThan(0);
  });

  test("scales linearly: 100x libre-14d (~400k resources) summarises in bounded time", () => {
    const { bundle } = corpus.find((c) => c.file.includes("cgm-agp/examples/libre-14d"))!;
    const entries: any[] = [];
    for (let i = 0; i < 100; i++) {
      for (const e of bundle.entry) {
        const r = e.resource;
        entries.push({ fullUrl: `${e.fullUrl ?? ""}-${i}`, resource: { ...r, id: `${r.id}-${i}` } });
      }
    }
    const big = { resourceType: "Bundle", type: "collection", entry: entries };
    const t0 = performance.now();
    const model = inspectBundle(big);
    const ms = performance.now() - t0;
    expect(model.total).toBe(entries.length);
    // Generous ceiling: catches accidental O(n^2), not micro-regressions.
    expect(ms).toBeLessThan(30_000);
    console.log(`[perf] ${model.total.toLocaleString()} resources summarised in ${Math.round(ms)} ms`);
  }, 120_000);
});
