import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { roundTripLocalMerkle } from "../../src/merkle-local.ts";
import { BUDGET_STEPS } from "./budget.ts";
import { fromBundle } from "./from-bundle.ts";
import { CGM_PROVENANCE_TAG, SHC2_CGM_PROFILES } from "./test-helpers.ts";
import type { CgmCardContents, Shc2CgmAgpBundle, Shc2CgmAgpBundleEntry } from "./types.ts";

const EXAMPLES_DIR = join(import.meta.dir, "examples");
const POS_DIR = join(import.meta.dir, "profiles", "fixtures", "positive");
const PROFILE_BY_LOINC: Record<string, string> = {
  "107931-8": SHC2_CGM_PROFILES.summary,
  "97507-8": SHC2_CGM_PROFILES.meanGlucose,
  "106793-3": SHC2_CGM_PROFILES.timesInRanges,
  "97506-0": SHC2_CGM_PROFILES.gmi,
  "104638-2": SHC2_CGM_PROFILES.cv,
  "104636-6": SHC2_CGM_PROFILES.daysOfWear,
  "104637-4": SHC2_CGM_PROFILES.sensorActivePercentage,
};
const SUMMARY_CODES = Object.keys(PROFILE_BY_LOINC);

function loinc({ resource }: Shc2CgmAgpBundleEntry): string {
  return resource.resourceType === "Observation"
    ? resource.code.coding?.find((c) => c.system === "http://loinc.org")?.code ?? ""
    : "";
}

const SUMMARY_ONLY = BUDGET_STEPS.find((s) => s.id === "thin-summary-only")!;

function loadJson<T>(dir: string, file: string): T {
  return JSON.parse(readFileSync(join(dir, file), "utf8")) as T;
}

function summaryEntries(bundle: Shc2CgmAgpBundle): Shc2CgmAgpBundleEntry[] {
  return bundle.entry.filter((e) => SUMMARY_CODES.includes(loinc(e)));
}

function isReading(e: Shc2CgmAgpBundleEntry): boolean {
  return e.resource.resourceType === "Observation" && "effectiveDateTime" in e.resource;
}

/**
 * The clinic-3d sample with the 7 AGP summaries (as the summary-only step computes them from its readings)
 * placed after the Device, as the closed profile's fixtures order them.
 */
function clinicWithSummaries(): CgmCardContents {
  const sample = loadJson<CgmCardContents>(EXAMPLES_DIR, "clinic-3d-compact.json");
  const summarized = SUMMARY_ONLY.apply(sample).model;
  const head = sample.bundle.entry.filter((e) => !isReading(e));
  const sums = summaryEntries(summarized.bundle);
  const readings = sample.bundle.entry.filter(isReading).map((e, i) => ({
    ...e,
    fullUrl: `resource:${head.length + sums.length + i}`,
    resource: { ...e.resource, id: String(head.length + sums.length + i) },
  }));
  return { bundle: { ...sample.bundle, entry: [...head, ...sums, ...readings] } };
}

describe("cgm-agp fromBundle keeps supplied AGP summary Observations", () => {
  test("samples and closed fixtures come back unchanged and round-trip through the shared codec", async () => {
    const inputs: Array<[string, Shc2CgmAgpBundle]> = [
      ...readdirSync(EXAMPLES_DIR)
        .filter((f) => f.endsWith(".json"))
        .map((f) => [f, loadJson<CgmCardContents>(EXAMPLES_DIR, f).bundle] as [string, Shc2CgmAgpBundle]),
      ...["pos-comprehensive-resource-n.json", "pos-summary-only.json"].map(
        (f) => [f, loadJson<Shc2CgmAgpBundle>(POS_DIR, f)] as [string, Shc2CgmAgpBundle],
      ),
    ];
    for (const [file, bundle] of inputs) {
      const res = fromBundle(bundle);
      expect(res.clinicalUnmapped, file).toEqual([]);
      expect(res.mappedEntries, file).toBe(bundle.entry.length);
      expect(res.model.bundle, file).toEqual(bundle);
      const rt = await roundTripLocalMerkle(res.model, "cgm-agp");
      expect(rt.bundle, file).toEqual(res.model.bundle);
    }
  }, 180_000);

  test("readings plus all 7 summaries: every summary entry is kept, strictly, and round-trips", async () => {
    const card = clinicWithSummaries();
    expect(summaryEntries(card.bundle).map(loinc)).toEqual(SUMMARY_CODES);
    const res = fromBundle(card.bundle);
    expect(res.clinicalUnmapped).toEqual([]);
    expect(res.model.bundle).toEqual(card.bundle);
    const rt = await roundTripLocalMerkle(res.model, "cgm-agp");
    expect(rt.bundle).toEqual(res.model.bundle);
  }, 60_000);

  test("a summary that disagrees with the readings is kept and reported; strict input is not refused for it", () => {
    const card = clinicWithSummaries();
    const gmi = card.bundle.entry.find((e) => loinc(e) === "97506-0")!.resource as any;
    gmi.valueQuantity.value = 9.9;
    const res = fromBundle(card.bundle);
    expect(res.model.bundle).toEqual(card.bundle);
    const gmiIdx = card.bundle.entry.findIndex((e) => loinc(e) === "97506-0");
    expect(res.clinicalUnmapped.some((u) => u.entryIndex === gmiIdx && (u.path ?? "").startsWith("cgmSummary"))).toBe(true);
  });

  test("non-strict: carries what fits (mmol/L mean converted, GMI), reports what the profiles cannot hold", () => {
    const sample = loadJson<CgmCardContents>(EXAMPLES_DIR, "clinic-3d-compact.json");
    const readings = sample.bundle.entry.filter(isReading).slice(0, 12).map((e) => {
      const r: any = structuredClone(e.resource);
      delete r.meta;
      return { fullUrl: `urn:uuid:${r.id}`, resource: { ...r, subject: { reference: "urn:uuid:pat" }, device: undefined } };
    });
    const period = { start: "2024-08-18T16:24:00-05:00", end: "2024-08-18T17:19:00-05:00" };
    const obs = (id: string, code: string, extra: Record<string, unknown>) => ({
      fullUrl: `urn:uuid:${id}`,
      resource: {
        resourceType: "Observation",
        status: "final",
        code: { coding: [{ system: "http://loinc.org", code }] },
        subject: { reference: "urn:uuid:pat" },
        effectivePeriod: period,
        ...extra,
      },
    });
    const bundle = {
      resourceType: "Bundle",
      type: "collection",
      entry: [
        { fullUrl: "urn:uuid:pat", resource: { resourceType: "Patient", name: [{ family: "Okafor" }] } },
        obs("mean", "105273-7", { valueQuantity: { value: 5.5, unit: "mmol/L", code: "mmol/L" } }),
        obs("gmi", "97506-0", { valueQuantity: { value: 5.6, unit: "%", code: "%" } }),
        obs("panel", "107931-8", { hasMember: [{ reference: "urn:uuid:mean" }, { reference: "urn:uuid:gmi" }] }),
        obs("tbr", "104641-6", { valueQuantity: { value: 2, unit: "%", code: "%" } }),
        ...readings,
      ],
    };
    const res = fromBundle(bundle);
    const out = res.model.bundle;
    expect(summaryEntries(out).map(loinc)).toEqual(["97507-8", "97506-0"]);
    const mean = out.entry.find((e) => loinc(e) === "97507-8")!.resource as any;
    expect(mean.valueQuantity).toEqual({ value: 99.1, unit: "mg/dl", system: "http://unitsofmeasure.org", code: "mg/dL" });
    expect(mean.effectivePeriod).toEqual(period);
    expect(mean.meta.tag).toBeUndefined();
    expect(res.clinicalUnmapped.some((u) => u.entryIndex === 3 && u.path === "hasMember")).toBe(true); // panel
    expect(res.clinicalUnmapped.some((u) => u.entryIndex === 4)).toBe(true); // standalone TIR band
    expect(out.entry.filter(isReading).length).toBe(12);
  });
});

describe("cgm-agp budget steps keep supplied summaries and leave no dangling references", () => {
  function danglingReferences(bundle: Shc2CgmAgpBundle): string[] {
    const targets = new Set(bundle.entry.map((e) => e.fullUrl));
    const out: string[] = [];
    const walk = (node: unknown): void => {
      if (Array.isArray(node)) node.forEach(walk);
      else if (node && typeof node === "object") {
        for (const [k, v] of Object.entries(node)) {
          if (k === "reference" && typeof v === "string" && !targets.has(v)) out.push(v);
          else walk(v);
        }
      }
    };
    for (const e of bundle.entry) walk(e.resource);
    return out;
  }

  test("every step keeps the 7 supplied summaries unchanged, alone and in sequence", () => {
    const card = clinicWithSummaries();
    const before = summaryEntries(card.bundle);
    let cur = card;
    for (const step of BUDGET_STEPS) {
      const alone = step.apply(card);
      expect(summaryEntries(alone.model.bundle), step.id).toEqual(before);
      expect(danglingReferences(alone.model.bundle), step.id).toEqual([]);
      cur = step.apply(cur).model;
      expect(summaryEntries(cur.bundle), `${step.id} (cumulative)`).toEqual(before);
      expect(danglingReferences(cur.bundle), `${step.id} (cumulative)`).toEqual([]);
    }
    expect(cur.bundle.entry.filter(isReading).length).toBe(0);
  });

  test("summary-only computes the 7 summaries with the profile, id and codec-derived tag the view expects", async () => {
    const sample = loadJson<CgmCardContents>(EXAMPLES_DIR, "clinic-3d-compact.json");
    const res = SUMMARY_ONLY.apply(sample);
    expect(res.changed).toBe(true);
    expect(SUMMARY_ONLY.lossKind).toBe("coarsening");
    expect(SUMMARY_ONLY.description).toContain("computes the 7");
    const sums = summaryEntries(res.model.bundle);
    expect(sums.map(loinc)).toEqual(SUMMARY_CODES);
    for (const e of sums) {
      expect(e.fullUrl).toBe(`resource:${e.resource.id}`);
      expect(e.resource.meta).toEqual({ profile: [PROFILE_BY_LOINC[loinc(e)]!], tag: [CGM_PROVENANCE_TAG] });
    }
    expect(danglingReferences(res.model.bundle)).toEqual([]);
    // The summary-only card projects strictly and unchanged, tags included, and round-trips.
    const proj = fromBundle(res.model.bundle);
    expect(proj.clinicalUnmapped).toEqual([]);
    expect(proj.model.bundle).toEqual(res.model.bundle);
    const rt = await roundTripLocalMerkle(proj.model, "cgm-agp");
    expect(rt.bundle).toEqual(res.model.bundle);
  }, 60_000);

  test("summary-only replaces an incomplete supplied set and says so", () => {
    const card = clinicWithSummaries();
    card.bundle.entry = card.bundle.entry.filter((e) => loinc(e) !== "97506-0" && loinc(e) !== "107931-8");
    const res = SUMMARY_ONLY.apply(card);
    expect(summaryEntries(res.model.bundle).map(loinc)).toEqual(SUMMARY_CODES);
    expect(res.receipt).toContain("removed 5 supplied summary Observation(s)");
    expect(danglingReferences(res.model.bundle)).toEqual([]);
  });
});
