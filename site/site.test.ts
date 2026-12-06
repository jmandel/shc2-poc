import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  ALL_CODECS,
  CYCLE_LOG_META,
  EXTENSION_SPECS,
  FHIR_GENERIC_EXAMPLES,
  getMeasuredSamples,
  loadCodecManifest,
  loadMeasurements,
  measureExtensions,
  measureFhirGenericSamples,
  REPO_ROOT,
} from "../tools/codec-catalog.ts";
import * as extensionsShim from "./extensions.ts";
import * as catalogShim from "./catalog.ts";

describe("tools/codec-catalog.ts unified 15-codec catalog & measurement engine", () => {
  test("exports all 15 codecs, 6 fhir-generic examples, 13 extension specs, and CYCLE_LOG_META", () => {
    expect(ALL_CODECS).toHaveLength(15);
    expect(FHIR_GENERIC_EXAMPLES).toHaveLength(6);
    expect(EXTENSION_SPECS).toHaveLength(13);
    expect(new Set<string>(ALL_CODECS)).toEqual(
      new Set<string>(["fhir-generic", CYCLE_LOG_META.name, ...EXTENSION_SPECS.map((e) => e.name)]),
    );
    expect(CYCLE_LOG_META.canonical).toBe(true);
    expect(CYCLE_LOG_META.title).toBe("Menstrual Cycle & Health Log");
  });

  test("site/extensions.ts and site/catalog.ts re-export the canonical symbols", () => {
    expect(extensionsShim.EXTENSION_SPECS).toBe(EXTENSION_SPECS);
    expect(extensionsShim.measureExtensions).toBe(measureExtensions);
    expect(catalogShim.FHIR_GENERIC_EXAMPLES).toBe(FHIR_GENERIC_EXAMPLES);
  });

  test("loadCodecManifest and loadMeasurements cover all 15 codecs", () => {
    const measurements = loadMeasurements();
    expect(measurements.qrForm).toBe("viewer");
    for (const name of ALL_CODECS) {
      const m = loadCodecManifest(name);
      expect(m).not.toBeNull();
      expect(m!.name).toBe(name);
      const samples = getMeasuredSamples(measurements, name);
      expect(samples.length).toBeGreaterThan(0);
    }
  });

  test("measureFhirGenericSamples is memoized and exposes zstdDefaultCardBytes", async () => {
    const p1 = measureFhirGenericSamples(1);
    const p2 = measureFhirGenericSamples(1);
    expect(p1).toBe(p2);
    const res = await p1;
    expect(res.samples).toHaveLength(6);
    const childhood = res.samples.find((s) => s.name === "childhood-immunizations-2020");
    expect(childhood).toBeDefined();
    expect(childhood!.zstdDefaultCardBytes).toBeGreaterThan(0);
    expect(childhood!.entries).toBeGreaterThan(40);
  });

  test("measureExtensions is memoized across calls", async () => {
    const p1 = measureExtensions();
    const p2 = measureExtensions();
    expect(p1).toBe(p2);
    const exts = await p1;
    expect(exts).toHaveLength(13);
  });

  test("site QA scripts moved from site/shared/scripts/ to tools/site-qa/", () => {
    expect(existsSync(join(REPO_ROOT, "site/shared/scripts"))).toBe(false);
    for (const f of [
      "cdp.ts",
      "check-site.ts",
      "review-site.ts",
      "review-viewer.ts",
      "review-fit-import.ts",
      "align-check.js",
      "serve.ts",
    ]) {
      expect(existsSync(join(REPO_ROOT, "tools/site-qa", f))).toBe(true);
    }
  });
});
