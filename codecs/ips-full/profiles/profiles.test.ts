import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { callCodecExport, validateBundle } from "../../../src/host.ts";
import { fromBundle, FromBundleStrictError, SHC2_IPS_BUNDLE_PROFILE } from "../from-bundle.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const CODEC_DIR = dirname(HERE);
const RESOURCES_DIR = join(HERE, "fsh-generated", "resources");
const POS_DIR = join(HERE, "fixtures", "positive");
const NEG_DIR = join(HERE, "fixtures", "negative");
const EXAMPLES_DIR = join(CODEC_DIR, "examples");

const wasmBytes = new Uint8Array(readFileSync(join(CODEC_DIR, "ips-full.wasm")));
const wasmMod = await WebAssembly.compile(wasmBytes);

describe("codecs/ips-full/profiles fast CI conformance suite (no Java/SUSHI required)", () => {
  test("profiles.json manifest and all compiled StructureDefinition/ValueSet artifacts are valid with matching canonical URLs", () => {
    const manifestPath = join(HERE, "profiles.json");
    expect(existsSync(manifestPath)).toBe(true);
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
      codec: string;
      fhirVersion: string;
      baseIg: string;
      baseBundleProfile: string;
      closedBundleProfile: string;
      resourcesDir: string;
      positiveDir: string;
      negativeDir: string;
      validateExamples?: boolean;
    };

    expect(manifest.codec).toBe("ips-full");
    expect(manifest.fhirVersion).toBe("4.0.1");
    expect(manifest.baseIg).toBe("hl7.fhir.uv.ips#2.0.1");
    expect(manifest.closedBundleProfile).toBe(SHC2_IPS_BUNDLE_PROFILE);

    const files = readdirSync(RESOURCES_DIR)
      .filter((f) => f.endsWith(".json"))
      .sort();
    expect(files.length).toBe(39);

    let sdCount = 0;
    let vsCount = 0;
    let foundClosedBundleProfile = false;
    let foundResultStatusVs = false;

    for (const file of files) {
      const res = JSON.parse(readFileSync(join(RESOURCES_DIR, file), "utf8")) as {
        resourceType: string;
        id: string;
        url: string;
        fhirVersion?: string;
      };
      expect(["StructureDefinition", "ValueSet"]).toContain(res.resourceType);
      expect(typeof res.id).toBe("string");
      expect(file).toBe(`${res.resourceType}-${res.id}.json`);
      expect(res.url).toBe(`https://lab.smarthealth.cards/${res.resourceType}/${res.id}`);

      if (res.resourceType === "StructureDefinition") {
        sdCount++;
        expect(res.fhirVersion).toBe("4.0.1");
        if (res.url === manifest.closedBundleProfile) foundClosedBundleProfile = true;
      } else {
        vsCount++;
        if (res.id === "shc2-ips-result-obs-status") foundResultStatusVs = true;
      }
    }

    expect(sdCount).toBe(28);
    expect(vsCount).toBe(11);
    expect(foundClosedBundleProfile).toBe(true);
    expect(foundResultStatusVs).toBe(true);
  });

  test("all positive fixtures project with 0 clinicalUnmapped under strict mode and round-trip via ips-full.wasm + CODEC-ABI validateBundle", async () => {
    const posFiles = readdirSync(POS_DIR)
      .filter((f) => f.endsWith(".json"))
      .sort();
    expect(posFiles.length).toBeGreaterThanOrEqual(2);

    for (const file of posFiles) {
      const bundle = JSON.parse(readFileSync(join(POS_DIR, file), "utf8"));
      const snapshot = JSON.stringify(bundle);

      const proj = fromBundle(bundle, { strict: true });
      expect(JSON.stringify(bundle)).toBe(snapshot);
      expect(proj.clinicalUnmapped).toEqual([]);
      expect(proj.mappedEntries).toBe(proj.sourceEntries);

      const enc = await callCodecExport(wasmMod, "shc_encode", JSON.stringify(proj.model));
      expect(enc.status, `shc_encode(${file}) failed: ${enc.text}`).toBe(0);

      const dec = await callCodecExport(wasmMod, "shc_decode", enc.bytes);
      expect(dec.status, `shc_decode(${file}) failed: ${dec.text}`).toBe(0);

      const decodedBundle = JSON.parse(dec.text);
      expect(() => validateBundle(decodedBundle)).not.toThrow();

      // Re-projecting the decoded Bundle under strict mode is also 0-unmapped & wire-canonical
      const proj2 = fromBundle(decodedBundle, { strict: true });
      expect(proj2.clinicalUnmapped).toEqual([]);
      const enc2 = await callCodecExport(wasmMod, "shc_encode", JSON.stringify(proj2.model));
      expect(enc2.status).toBe(0);
      expect(enc2.bytes).toEqual(enc.bytes);
    }
  });

  test("all 13 negative fixtures are refused by fromBundle (both auto-strict via Bundle.meta.profile and explicit strict: true)", () => {
    const negFiles = readdirSync(NEG_DIR)
      .filter((f) => f.endsWith(".json"))
      .sort();
    expect(negFiles.length).toBe(13);

    for (const file of negFiles) {
      const bundle = JSON.parse(readFileSync(join(NEG_DIR, file), "utf8"));
      // Hybrid opt-in: these fixtures declare shc2-ips-bundle in Bundle.meta.profile, so even without opts they MUST throw
      expect(() => fromBundle(bundle), `${file} should be refused via Bundle.meta.profile strict opt-in`).toThrow();
      expect(() => fromBundle(bundle, { strict: true }), `${file} should be refused via { strict: true }`).toThrow();
    }

    // Verify FromBundleStrictError specifically carries structured clinicalUnmapped details
    const telecomNeg = JSON.parse(readFileSync(join(NEG_DIR, "neg-patient-telecom.json"), "utf8"));
    let caught: unknown;
    try {
      fromBundle(telecomNeg);
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(FromBundleStrictError);
    expect((caught as FromBundleStrictError).clinicalUnmapped.some((u) => u.path === "telecom")).toBe(true);
  });

  test("all 5 clinical showcase examples encode -> decode -> pass strict fromBundle with 0 clinicalUnmapped and CODEC-ABI validateBundle", async () => {
    const clinicalExamples = readdirSync(EXAMPLES_DIR)
      .filter((f) => f.endsWith(".model.json") && !f.includes("shlink-only"))
      .sort();
    expect(clinicalExamples.length).toBe(5);

    for (const file of clinicalExamples) {
      const model = JSON.parse(readFileSync(join(EXAMPLES_DIR, file), "utf8"));
      const enc = await callCodecExport(wasmMod, "shc_encode", JSON.stringify(model));
      expect(enc.status, `shc_encode(${file}) failed: ${enc.text}`).toBe(0);

      const dec = await callCodecExport(wasmMod, "shc_decode", enc.bytes);
      expect(dec.status, `shc_decode(${file}) failed: ${dec.text}`).toBe(0);

      const decoded = JSON.parse(dec.text);
      const bundle = decoded.resourceType === "Bundle" ? decoded : decoded.bundle;
      expect(bundle?.resourceType).toBe("Bundle");
      expect(() => validateBundle(bundle)).not.toThrow();

      const proj = fromBundle(bundle, { strict: true });
      expect(proj.clinicalUnmapped).toEqual([]);
      expect(proj.mappedEntries).toBe(proj.sourceEntries);
    }
  });
});
