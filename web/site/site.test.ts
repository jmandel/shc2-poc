import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ALL_CODECS,
  CYCLE_LOG_META,
  EXTENSION_SPECS,
  currentSampleNumbers,
  FHIR_GENERIC_EXAMPLES,
  loadCodecManifest,
  measureExtensions,
  measureFhirGenericSamples,
  REPO_ROOT,
} from "../../tools/codec-catalog.ts";
import { baseIgList, formatBaseIgLabel } from "../../tools/check-profiles.ts";
import { discoverFshProfileCodecs, fshProfilesPage, profilesHubPage } from "../pages/static/ProfilesPage.tsx";
import { measure } from "../pages/static/HomePage.tsx";
import { checkSpecRetiredTerms, retiredTerms } from "./shared/terms.ts";
import * as extensionsShim from "./extensions.ts";
import * as catalogShim from "./catalog.ts";

describe("tools/codec-catalog.ts unified 16-codec catalog & measurement engine", () => {
  test("exports all 16 codecs, 6 fhir-generic examples, 13 extension specs, and CYCLE_LOG_META", () => {
    expect(ALL_CODECS).toHaveLength(16);
    expect(FHIR_GENERIC_EXAMPLES).toHaveLength(6);
    expect(EXTENSION_SPECS).toHaveLength(13);
    expect(new Set<string>(ALL_CODECS)).toEqual(
      new Set<string>(["raw", "fhir-generic", CYCLE_LOG_META.name, ...EXTENSION_SPECS.map((e) => e.name)]),
    );
    expect(CYCLE_LOG_META.title).toBe("Menstrual Cycle & Health Log");
  });

  test("site/extensions.ts and site/catalog.ts re-export the canonical symbols", () => {
    expect(extensionsShim.EXTENSION_SPECS).toBe(EXTENSION_SPECS);
    expect(extensionsShim.measureExtensions).toBe(measureExtensions);
    expect(catalogShim.FHIR_GENERIC_EXAMPLES).toBe(FHIR_GENERIC_EXAMPLES);
  });

  test("loadCodecManifest covers all 16 codecs; currentSampleNumbers measures every codec and Pack", async () => {
    for (const name of ALL_CODECS) {
      const m = loadCodecManifest(name);
      expect(m).not.toBeNull();
      expect(m!.name).toBe(name);
    }
    const { rows } = await measure();
    const { samples: fhirGenericSamples } = await measureFhirGenericSamples();
    const extensions = await measureExtensions();
    const numbers = currentSampleNumbers({ cycleLogRows: rows, fhirGenericSamples, extensions });
    // `fhir-generic` holds the samples of the shared FHIR Codec with no Pack, keyed `fhir`.
    for (const name of ALL_CODECS.map((n) => (n === "fhir-generic" ? "fhir" : n))) {
      const samples = numbers.get(name) ?? [];
      expect(samples.length, name).toBeGreaterThan(0);
      for (const s of samples) {
        expect(s.cardBytes, `${name}/${s.name}`).toBeGreaterThan(0);
        expect(s.fhirBytes, `${name}/${s.name}`).toBeGreaterThan(0);
      }
    }
    // The built-in raw codec carries the card-contents JSON verbatim: 1 B codec id + 2 B check.
    const raw = numbers.get("raw")![0]!;
    expect(raw.cardBytes).toBe(raw.fhirBytes + 3);
  }, 180_000);

  test("measureFhirGenericSamples is memoized and exposes zstdDefaultCardBytes", async () => {
    const p1 = measureFhirGenericSamples(2);
    const p2 = measureFhirGenericSamples(2);
    expect(p1).toBe(p2);
    const res = await p1;
    expect(res.samples).toHaveLength(6);
    const childhood = res.samples.find((s) => s.name === "childhood-immunizations-2020");
    expect(childhood).toBeDefined();
    expect(childhood!.zstdDefaultCardBytes).toBeGreaterThan(0);
    expect(childhood!.entries).toBeGreaterThan(40);
  }, 180_000);

  test("measureExtensions is memoized across calls", async () => {
    const p1 = measureExtensions();
    const p2 = measureExtensions();
    expect(p1).toBe(p2);
    const exts = await p1;
    expect(exts).toHaveLength(13);
  }, 180_000);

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

describe("closed FHIR profiles auto-discovery and check-profiles helpers", () => {
  test("baseIgList handles string, string[], null, undefined, and blank values", () => {
    expect(baseIgList({ baseIg: "hl7.fhir.uv.ips#2.0.1" })).toEqual(["hl7.fhir.uv.ips#2.0.1"]);
    expect(baseIgList({ baseIg: ["hl7.fhir.uv.cardx-htn-mng#1.0.0", "hl7.fhir.us.core#7.0.0"] })).toEqual([
      "hl7.fhir.uv.cardx-htn-mng#1.0.0",
      "hl7.fhir.us.core#7.0.0",
    ]);
    expect(baseIgList({ baseIg: null })).toEqual([]);
    expect(baseIgList({})).toEqual([]);
    expect(baseIgList({ baseIg: "  " })).toEqual([]);
    expect(formatBaseIgLabel({ fhirVersion: "4.0.1", baseIg: null })).toBe("FHIR 4.0.1 (base)");
    expect(formatBaseIgLabel({ fhirVersion: "4.0.1", baseIg: ["ig.a#1.0.0", "ig.b#2.0.0"] })).toBe(
      "ig.a#1.0.0 + ig.b#2.0.0",
    );
  });

  test("discoverFshProfileCodecs finds ips-full and builds canonical files + hub page cleanly", () => {
    const discovered = discoverFshProfileCodecs();
    expect(discovered.length).toBeGreaterThanOrEqual(1);
    const names = discovered.map((c) => c.codec);
    expect(names).toEqual([...names].sort());

    const ips = discovered.find((c) => c.codec === "ips-full");
    expect(ips).toBeDefined();
    expect(ips!.closedBundleId).toBe("shc2-ips-bundle");
    expect(ips!.profileCount).toBeGreaterThan(0);
    expect(ips!.valueSetCount).toBeGreaterThan(0);
    expect(ips!.fshCount).toBeGreaterThan(0);
    expect(ips!.baseIgs).toEqual(["hl7.fhir.uv.ips#2.0.1"]);

    const built = fshProfilesPage(ips!);
    const paths = new Set(built.files.map((f) => f.path));
    expect(paths.has("codecs/ips-full/profiles/profiles.json")).toBe(true);
    expect(paths.has("StructureDefinition/shc2-ips-bundle.json")).toBe(true);
    expect(paths.has("StructureDefinition/shc2-ips-bundle")).toBe(true);
    expect(built.files.some((f) => f.path.startsWith("ValueSet/"))).toBe(true);
    expect(built.files.some((f) => f.path.startsWith("codecs/ips-full/profiles/input/fsh/"))).toBe(true);
    expect(retiredTerms(built.body)).toEqual([]);
    expect(checkSpecRetiredTerms(built.body)).toEqual([]);

    const hubHtml = profilesHubPage({
      fshCodecs: discovered,
    });
    expect(hubHtml).toContain("codecs/ips-full/profiles/");
    expect(hubHtml).toContain("codecs/cycle-log/profiles/");
    expect(hubHtml).toContain("StructureDefinition/shc2-ips-bundle.json");
    expect(retiredTerms(hubHtml)).toEqual([]);
    expect(checkSpecRetiredTerms(hubHtml)).toEqual([]);
  });

  test("discoverFshProfileCodecs supports multi-IG and base-R4 manifests without baseBundleProfile", () => {
    const tmpRoot = mkdtempSync(join(tmpdir(), "shc2-profiles-test-"));
    try {
      const multiDir = join(tmpRoot, "codecs/demo-multi/profiles");
      const baseDir = join(tmpRoot, "codecs/demo-base/profiles");
      mkdirSync(join(multiDir, "fsh-generated/resources"), { recursive: true });
      mkdirSync(join(multiDir, "input/fsh"), { recursive: true });
      mkdirSync(join(baseDir, "fsh-generated/resources"), { recursive: true });

      writeFileSync(
        join(multiDir, "profiles.json"),
        JSON.stringify({
          codec: "demo-multi",
          fhirVersion: "4.0.1",
          baseIg: ["hl7.fhir.uv.cardx-htn-mng#1.0.0", "hl7.fhir.us.core#7.0.0"],
          baseBundleProfile: null,
          closedBundleProfile: "https://lab.smarthealth.cards/StructureDefinition/shc2-demo-multi-bundle",
          resourcesDir: "fsh-generated/resources",
          positiveDir: "fixtures/positive",
          negativeDir: "fixtures/negative",
        }),
      );
      writeFileSync(join(multiDir, "input/fsh/bundle.fsh"), "Profile: Shc2DemoMultiBundle\nParent: Bundle\n");
      writeFileSync(
        join(multiDir, "fsh-generated/resources/StructureDefinition-shc2-demo-multi-bundle.json"),
        JSON.stringify({
          resourceType: "StructureDefinition",
          id: "shc2-demo-multi-bundle",
          name: "Shc2DemoMultiBundle",
          title: "Demo Multi Bundle",
          url: "https://lab.smarthealth.cards/StructureDefinition/shc2-demo-multi-bundle",
          kind: "resource",
          type: "Bundle",
          baseDefinition: "http://hl7.org/fhir/StructureDefinition/Bundle",
        }),
      );

      writeFileSync(
        join(baseDir, "profiles.json"),
        JSON.stringify({
          codec: "demo-base",
          fhirVersion: "4.0.1",
          baseIg: null,
          closedBundleProfile: "https://lab.smarthealth.cards/StructureDefinition/shc2-demo-base-bundle",
          resourcesDir: "fsh-generated/resources",
          positiveDir: "fixtures/positive",
          negativeDir: "fixtures/negative",
        }),
      );
      writeFileSync(
        join(baseDir, "fsh-generated/resources/StructureDefinition-shc2-demo-base-bundle.json"),
        JSON.stringify({
          resourceType: "StructureDefinition",
          id: "shc2-demo-base-bundle",
          name: "Shc2DemoBaseBundle",
          title: "Demo Base Bundle",
          url: "https://lab.smarthealth.cards/StructureDefinition/shc2-demo-base-bundle",
          kind: "resource",
          type: "Bundle",
          baseDefinition: "http://hl7.org/fhir/StructureDefinition/Bundle",
        }),
      );

      const discovered = discoverFshProfileCodecs(tmpRoot);
      expect(discovered.map((c) => c.codec)).toEqual(["demo-base", "demo-multi"]);
      expect(discovered[0]!.baseIgs).toEqual([]);
      expect(discovered[0]!.baseIgLabel).toBe("FHIR 4.0.1 (base)");
      expect(discovered[1]!.baseIgs).toEqual(["hl7.fhir.uv.cardx-htn-mng#1.0.0", "hl7.fhir.us.core#7.0.0"]);

      for (const item of discovered) {
        const pageOut = fshProfilesPage(item);
        expect(pageOut.body).toContain(item.closedBundleId);
        expect(pageOut.files.some((f) => f.path === `StructureDefinition/${item.closedBundleId}.json`)).toBe(true);
      }

      const hub = profilesHubPage({ fshCodecs: discovered });
      expect(hub).toContain("2 codecs");
      expect(hub).toContain("demo-base");
      expect(hub).toContain("demo-multi");
    } finally {
      rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
