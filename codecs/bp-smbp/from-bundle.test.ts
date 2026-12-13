import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { roundTripLocalMerkle } from "../../src/merkle-local.ts";
import { fromBundle, FromBundleStrictError } from "./from-bundle.ts";
import type { Shc2BpSmbpBundle, Shc2BpSmbpCardContents } from "./types.ts";

const EXAMPLES_DIR = join(import.meta.dir, "examples");
const SAMPLE_FILES = readdirSync(EXAMPLES_DIR).filter((f) => f.endsWith(".json")).sort();
const AVERAGE_PROFILE = "https://lab.smarthealth.cards/StructureDefinition/shc2-bp-smbp-average";
const CATEGORY_PROFILE = "https://lab.smarthealth.cards/StructureDefinition/shc2-bp-smbp-category";

function isObservation({ resource }: { resource: any }, code: string, label?: string): boolean {
  return resource.resourceType === "Observation" && resource.code.coding.some((c: any) => c.code === code)
    && (!label || resource.code.text?.startsWith(label));
}

function loadSample(file: string): Shc2BpSmbpCardContents {
  return JSON.parse(readFileSync(join(EXAMPLES_DIR, file), "utf8")) as Shc2BpSmbpCardContents;
}

function summaryIds(bundle: Shc2BpSmbpBundle): string[] {
  return bundle.entry
    .filter((e) => {
      const profile = e.resource.meta?.profile?.[0];
      return profile === AVERAGE_PROFILE || profile === CATEGORY_PROFILE;
    })
    .map((e) => e.resource.id!);
}

function readingCount(bundle: { entry: Array<{ resource: any }> }): number {
  return bundle.entry.filter((e) => e.resource.effectiveDateTime !== undefined && e.resource.code?.coding?.[0]?.code === "85354-9").length;
}

/** Removes every closed-profile declaration so the Bundle is projected non-strictly. */
function asOpenBundle(bundle: Shc2BpSmbpBundle): any {
  const open: any = structuredClone(bundle);
  delete open.meta;
  for (const e of open.entry) {
    if (e.resource.meta) delete e.resource.meta.profile;
    if (e.resource.meta && Object.keys(e.resource.meta).length === 0) delete e.resource.meta;
  }
  return open;
}

describe("bp-smbp fromBundle keeps supplied average and category Observations", () => {
  test("every sample comes back unchanged, with every summary entry, and round-trips through the shared codec", async () => {
    expect(SAMPLE_FILES.length).toBe(4);
    for (const file of SAMPLE_FILES) {
      const sample = loadSample(file);
      const ids = summaryIds(sample.bundle);
      expect(ids.length, file).toBe(5);

      const res = fromBundle(sample.bundle);
      expect(res.clinicalUnmapped, file).toEqual([]);
      expect(res.mappedEntries, file).toBe(sample.bundle.entry.length);
      expect(summaryIds(res.model.bundle), file).toEqual(ids);
      expect(res.model.bundle, file).toEqual(sample.bundle);

      const rt = await roundTripLocalMerkle(res.model, "bp-smbp");
      expect(rt.bundle, file).toEqual(res.model.bundle);
    }
  }, 120_000);

  test("non-strict input keeps the summaries, their codec-derived tags, interpretation and derivedFrom", () => {
    const sample = loadSample("controlled-30d.json");
    const res = fromBundle(asOpenBundle(sample.bundle));
    const out = res.model.bundle;
    expect(summaryIds(out)).toEqual(summaryIds(sample.bundle));
    for (const id of summaryIds(sample.bundle)) {
      const src = sample.bundle.entry.find((e) => e.resource.id === id)!;
      const got = out.entry.find((e) => e.resource.id === id)!;
      expect(got.resource, id).toEqual(src.resource);
      expect(got.fullUrl, id).toBe(src.fullUrl);
    }
    expect(res.clinicalUnmapped).toEqual([]);
  });

  test("summary-only: without readings, all four averages and the category are carried as supplied", async () => {
    const sample = loadSample("controlled-30d.json");
    const noReadings: Shc2BpSmbpBundle = {
      ...sample.bundle,
      entry: sample.bundle.entry.filter((e) => !isObservation(e, "85354-9")),
    };
    const res = fromBundle(noReadings);
    expect(res.clinicalUnmapped).toEqual([]);
    expect(res.model.bundle).toEqual(noReadings);
    expect(readingCount(res.model.bundle)).toBe(0);
    const overall = res.model.bundle.entry.find((e) => isObservation(e, "96607-7", "Overall"))!.resource as any;
    // Interpretation and tag are the sender's, not recomputed.
    expect(overall.interpretation[0].coding[0].code).toBe("A");
    expect(overall.meta.tag[0].code).toBe("codec-derived");

    const rt = await roundTripLocalMerkle(res.model, "bp-smbp");
    expect(rt.bundle).toEqual(res.model.bundle);
  }, 60_000);

  test("a summary that disagrees with the readings is kept and reported as a notice; strict input is not refused for it", () => {
    const sample = loadSample("minimal-7d.json");
    const edited = structuredClone(sample.bundle);
    const overall = edited.entry.find((e) => isObservation(e, "96607-7", "Overall"))!.resource as any;
    overall.component[0].valueQuantity.value += 7;

    const res = fromBundle(edited); // declares the closed profile, so strict
    expect(res.model.bundle).toEqual(edited);
    const overallIdx = edited.entry.findIndex((e) => isObservation(e, "96607-7", "Overall"));
    const notices = res.clinicalUnmapped.filter((u) => u.entryIndex === overallIdx);
    expect(notices.length).toBeGreaterThan(0);
    expect(notices.some((u) => (u.path ?? "").startsWith("derivedSummary"))).toBe(true);
  });

  test("period and count discrepancies remain visible after local ID assignment", () => {
    const sample = loadSample("controlled-30d.json");
    const { entry } = sample.bundle;
    const overall = entry.findIndex((e) => isObservation(e, "96607-7", "Overall"));
    const morning = entry.findIndex((e) => isObservation(e, "96607-7", "Morning"));
    (entry[overall]!.resource as any).extension[0].valueInteger++;
    const am = entry[morning]!.resource as any;
    am.effectivePeriod.start = am.effectivePeriod.start.replace(/T\d{2}:\d{2}/, "T00:01");
    const res = fromBundle(sample.bundle);
    expect(res.clinicalUnmapped.some((n) => n.entryIndex === overall && n.path?.startsWith("derivedSummary"))).toBe(true);
    expect(res.clinicalUnmapped.some((n) => n.entryIndex === morning && n.path === "effectivePeriod")).toBe(true);
    expect(res.model.bundle).toEqual(sample.bundle);
  });

  test("a category without derivedFrom points at the average with the same period, and an untagged one stays untagged", () => {
    const sample = loadSample("minimal-7d.json");
    const open = asOpenBundle(sample.bundle);
    const cat = open.entry.find((e: any) => isObservation(e, "acc-aha-2017-bp-category")).resource;
    delete cat.derivedFrom;
    delete cat.meta;
    const res = fromBundle(open);
    const outCat = res.model.bundle.entry.find((e) => isObservation(e, "acc-aha-2017-bp-category"))!.resource as any;
    const overallUrl = res.model.bundle.entry.find((e) => isObservation(e, "96607-7", "Overall"))!.fullUrl;
    expect(outCat.derivedFrom).toEqual([{ reference: overallUrl }]);
    expect(outCat.meta.tag).toBeUndefined();
    expect(res.structuralIgnored.some((i) => i.path === "derivedFrom")).toBe(true);
  });

  test("an average derivedFrom readings keeps the references that point at carried readings", async () => {
    const sample = loadSample("minimal-7d.json");
    const withRefs = structuredClone(sample.bundle);
    const readingUrls = withRefs.entry.filter((e) => isObservation(e, "85354-9")).map((e) => e.fullUrl);
    const overallEntry = withRefs.entry.find((e) => isObservation(e, "96607-7", "Overall"))!;
    const { component, ...rest } = overallEntry.resource as any;
    overallEntry.resource = { ...rest, derivedFrom: readingUrls.map((reference) => ({ reference })), component };

    const res = fromBundle(withRefs);
    expect(res.clinicalUnmapped).toEqual([]);
    expect(res.model.bundle).toEqual(withRefs);
    const rt = await roundTripLocalMerkle(res.model, "bp-smbp");
    expect(rt.bundle).toEqual(res.model.bundle);
  }, 60_000);

  test("strict mode refuses what the profiles cannot hold; non-strict reports it and leaves it out", () => {
    const sample = loadSample("minimal-7d.json");
    const extraMean = {
      fullUrl: "resource:99",
      resource: {
        id: "99",
        resourceType: "Observation",
        status: "final",
        code: { coding: [{ system: "http://loinc.org", code: "96608-5" }] },
        subject: { reference: "resource:0" },
        effectivePeriod: { start: "2026-04-01T07:00:00-05:00", end: "2026-04-07T20:00:00-05:00" },
        valueQuantity: { value: 120, unit: "mmHg", system: "http://unitsofmeasure.org", code: "mm[Hg]" },
      },
    };
    const strictInput = { ...sample.bundle, entry: [...sample.bundle.entry, extraMean] };
    expect(() => fromBundle(strictInput)).toThrow(FromBundleStrictError);

    const res = fromBundle(asOpenBundle(strictInput as Shc2BpSmbpBundle));
    expect(res.clinicalUnmapped.some((u) => u.entryIndex === strictInput.entry.length - 1)).toBe(true);
    expect(res.model.bundle.entry.length).toBe(sample.bundle.entry.length);
    expect(summaryIds(res.model.bundle)).toEqual(summaryIds(sample.bundle));
  });

  test("an average without the required measurement count is reported and left out", () => {
    const sample = loadSample("minimal-7d.json");
    const open = asOpenBundle(sample.bundle);
    const avg7d = open.entry.find((e: any) => isObservation(e, "96607-7", "7-Day")).resource;
    delete avg7d.extension;
    const res = fromBundle(open);
    const idx = open.entry.findIndex((e: any) => isObservation(e, "96607-7", "7-Day"));
    expect(res.clinicalUnmapped.some((u) => u.entryIndex === idx && u.path === "extension")).toBe(true);
    const summaries = res.model.bundle.entry.filter((e) =>
      isObservation(e, "96607-7") || isObservation(e, "acc-aha-2017-bp-category"),
    );
    expect(summaries.map(({ resource }: any) => resource.code.text)).toEqual([
      "Overall Average Blood Pressure",
      "Morning (AM 04:00-11:59) Average Blood Pressure",
      "Afternoon/Evening (PM 12:00-23:59) Average Blood Pressure",
      "ACC/AHA 2017 Blood Pressure Category",
    ]);
  });
});
