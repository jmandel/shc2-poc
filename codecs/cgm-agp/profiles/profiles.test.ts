import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { callCodecExport, validateBundle } from "../../../src/host.ts";
import { fromBundle, FromBundleStrictError, SHC2_CGM_AGP_BUNDLE_PROFILE } from "../from-bundle.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const CODEC_DIR = dirname(HERE);
const RESOURCES_DIR = join(HERE, "fsh-generated", "resources");
const POS_DIR = join(HERE, "fixtures", "positive");
const NEG_DIR = join(HERE, "fixtures", "negative");
const EXAMPLES_DIR = join(CODEC_DIR, "examples");

const wasmBytes = new Uint8Array(readFileSync(join(CODEC_DIR, "cgm-agp.wasm")));
const wasmMod = await WebAssembly.compile(wasmBytes);

describe("codecs/cgm-agp/profiles fast CI conformance suite (no Java/SUSHI required)", () => {
  test("profiles.json manifest and all compiled StructureDefinition artifacts are valid with matching canonical URLs", () => {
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
      directFhirInput?: boolean;
    };

    expect(manifest.codec).toBe("cgm-agp");
    expect(manifest.fhirVersion).toBe("4.0.1");
    expect(manifest.baseIg).toBe("hl7.fhir.uv.cgm#1.0.0");
    expect(manifest.closedBundleProfile).toBe(SHC2_CGM_AGP_BUNDLE_PROFILE);
    expect(manifest.directFhirInput).toBe(true);
    expect(manifest.validateExamples).toBe(true);

    const files = readdirSync(RESOURCES_DIR)
      .filter((f) => f.endsWith(".json"))
      .sort();
    expect(files.length).toBe(17);

    let foundClosedBundleProfile = false;
    for (const file of files) {
      const res = JSON.parse(readFileSync(join(RESOURCES_DIR, file), "utf8")) as {
        resourceType: string;
        id: string;
        url: string;
        fhirVersion?: string;
      };
      expect(res.resourceType).toBe("StructureDefinition");
      expect(typeof res.id).toBe("string");
      expect(file).toBe(`StructureDefinition-${res.id}.json`);
      expect(res.url).toBe(`https://lab.smarthealth.cards/StructureDefinition/${res.id}`);
      expect(res.fhirVersion).toBe("4.0.1");
      if (res.url === manifest.closedBundleProfile) foundClosedBundleProfile = true;
    }
    expect(foundClosedBundleProfile).toBe(true);
  });

  test("all positive fixtures encode directly via Full FHIR Lockdown, round-trip bit-for-bit, and project with 0 clinicalUnmapped", async () => {
    const posFiles = readdirSync(POS_DIR)
      .filter((f) => f.endsWith(".json"))
      .sort();
    expect(posFiles.length).toBeGreaterThanOrEqual(2);

    for (const file of posFiles) {
      const bundle = JSON.parse(readFileSync(join(POS_DIR, file), "utf8"));
      const snapshot = JSON.stringify(bundle);

      // 1. Direct Full FHIR Lockdown shc_encode({ bundle })
      const directEnc = await callCodecExport(wasmMod, "shc_encode", JSON.stringify({ bundle }));
      expect(directEnc.status, `direct shc_encode(${file}) failed: ${directEnc.text}`).toBe(0);

      const directDec = await callCodecExport(wasmMod, "shc_decode", directEnc.bytes);
      expect(directDec.status, `shc_decode(${file}) failed: ${directDec.text}`).toBe(0);

      const decodedEnvelope = JSON.parse(directDec.text);
      expect(Object.keys(decodedEnvelope)).toEqual(["bundle"]);
      expect(() => validateBundle(decodedEnvelope.bundle)).not.toThrow();

      // 2. Bit-for-bit idempotence: shc_encode(shc_decode(wire)) === wire
      const reEnc = await callCodecExport(wasmMod, "shc_encode", directDec.text);
      expect(reEnc.status, `re-encode(${file}) failed: ${reEnc.text}`).toBe(0);
      expect(reEnc.bytes).toEqual(directEnc.bytes);

      // 3. Strict fromBundle projection produces identical wire bytes with 0 clinicalUnmapped
      const proj = fromBundle(bundle, { strict: true });
      expect(JSON.stringify(bundle)).toBe(snapshot);
      expect(proj.clinicalUnmapped).toEqual([]);

      const projEnc = await callCodecExport(wasmMod, "shc_encode", JSON.stringify(proj.model));
      expect(projEnc.status, `proj shc_encode(${file}) failed: ${projEnc.text}`).toBe(0);
      expect(projEnc.bytes).toEqual(directEnc.bytes);

      // 4. Re-projecting decoded Bundle under strict mode is 0-unmapped & wire-identical
      const proj2 = fromBundle(decodedEnvelope.bundle, { strict: true });
      expect(proj2.clinicalUnmapped).toEqual([]);
      const hasReadings = decodedEnvelope.bundle.entry.some(
        (e: any) => e.resource?.code?.coding?.[0]?.code === "99504-3",
      );
      const ignoredSummaries = proj2.structuralIgnored.filter((i) =>
        i.reason.includes("Derived CGM/AGP summary"),
      );
      if (hasReadings) {
        expect(ignoredSummaries.length).toBe(7);
      } else {
        expect(ignoredSummaries.length).toBe(0);
      }
      expect(proj2.mappedEntries + ignoredSummaries.length).toBe(proj2.sourceEntries);
    }
  }, 180_000);

  test("all 10 negative fixtures are rejected BOTH by WASM shc_encode AND by fromBundle strict mode", async () => {
    const negFiles = readdirSync(NEG_DIR)
      .filter((f) => f.endsWith(".json"))
      .sort();
    expect(negFiles.length).toBe(10);

    for (const file of negFiles) {
      const bundle = JSON.parse(readFileSync(join(NEG_DIR, file), "utf8"));
      const wasmRes = await callCodecExport(wasmMod, "shc_encode", JSON.stringify({ bundle }));
      expect(wasmRes.status, `WASM shc_encode should reject ${file}`).not.toBe(0);
      expect(() => fromBundle(bundle), `${file} should be refused via Bundle.meta.profile strict opt-in`).toThrow();
      expect(() => fromBundle(bundle, { strict: true }), `${file} should be refused via { strict: true }`).toThrow();
    }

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

  test("all 5 showcase examples encode directly -> decode -> re-encode bit-for-bit and pass strict fromBundle", async () => {
    const exampleFiles = readdirSync(EXAMPLES_DIR)
      .filter((f) => f.endsWith(".json"))
      .sort();
    expect(exampleFiles.length).toBe(5);

    for (const file of exampleFiles) {
      const text = readFileSync(join(EXAMPLES_DIR, file), "utf8");
      const enc = await callCodecExport(wasmMod, "shc_encode", text);
      expect(enc.status, `shc_encode(${file}) failed: ${enc.text}`).toBe(0);

      const dec = await callCodecExport(wasmMod, "shc_decode", enc.bytes);
      expect(dec.status, `shc_decode(${file}) failed: ${dec.text}`).toBe(0);

      const enc2 = await callCodecExport(wasmMod, "shc_encode", dec.text);
      expect(enc2.status, `re-encode(${file}) failed: ${enc2.text}`).toBe(0);
      expect(enc2.bytes).toEqual(enc.bytes);

      const decoded = JSON.parse(dec.text);
      expect(decoded.bundle?.resourceType).toBe("Bundle");
      expect(() => validateBundle(decoded.bundle)).not.toThrow();

      const proj = fromBundle(decoded.bundle, { strict: true });
      expect(proj.clinicalUnmapped).toEqual([]);
      const ignoredSummaries = proj.structuralIgnored.filter((i) =>
        i.reason.includes("Derived CGM/AGP summary"),
      );
      expect(ignoredSummaries.length).toBe(7);
      expect(proj.mappedEntries + ignoredSummaries.length).toBe(proj.sourceEntries);
    }
  }, 180_000);
});
