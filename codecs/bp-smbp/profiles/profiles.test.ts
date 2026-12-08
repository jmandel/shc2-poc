import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { callCodecExport, validateBundle } from "../../../src/host.ts";
import { fromBundle, FromBundleStrictError, SHC2_BP_SMBP_BUNDLE_PROFILE } from "../from-bundle.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const CODEC_DIR = dirname(HERE);
const RESOURCES_DIR = join(HERE, "fsh-generated", "resources");
const POS_DIR = join(HERE, "fixtures", "positive");
const NEG_DIR = join(HERE, "fixtures", "negative");
const EXAMPLES_DIR = join(CODEC_DIR, "examples");

const wasmBytes = new Uint8Array(readFileSync(join(CODEC_DIR, "bp-smbp.wasm")));
const wasmMod = await WebAssembly.compile(wasmBytes);

describe("codecs/bp-smbp/profiles fast CI conformance suite (no Java/SUSHI required)", () => {
  test("profiles.json manifest and all compiled StructureDefinition/CodeSystem/ValueSet artifacts are valid with matching canonical URLs", () => {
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

    expect(manifest.codec).toBe("bp-smbp");
    expect(manifest.fhirVersion).toBe("4.0.1");
    expect(manifest.baseIg).toBe("hl7.fhir.uv.cardx-htn-mng#1.0.0");
    expect(manifest.closedBundleProfile).toBe(SHC2_BP_SMBP_BUNDLE_PROFILE);
    expect(manifest.directFhirInput).toBe(true);

    const files = readdirSync(RESOURCES_DIR)
      .filter((f) => f.endsWith(".json"))
      .sort();
    expect(files.length).toBe(18);

    let sdCount = 0;
    let csCount = 0;
    let vsCount = 0;
    let foundClosedBundleProfile = false;

    for (const file of files) {
      const res = JSON.parse(readFileSync(join(RESOURCES_DIR, file), "utf8")) as {
        resourceType: string;
        id: string;
        url: string;
        fhirVersion?: string;
      };
      expect(["StructureDefinition", "CodeSystem", "ValueSet"]).toContain(res.resourceType);
      expect(typeof res.id).toBe("string");
      expect(file).toBe(`${res.resourceType}-${res.id}.json`);
      expect(res.url).toBe(`https://lab.smarthealth.cards/${res.resourceType}/${res.id}`);

      if (res.resourceType === "StructureDefinition") {
        sdCount++;
        expect(res.fhirVersion).toBe("4.0.1");
        if (res.url === manifest.closedBundleProfile) foundClosedBundleProfile = true;
      } else if (res.resourceType === "CodeSystem") {
        csCount++;
      } else {
        vsCount++;
      }
    }

    expect(sdCount).toBe(14);
    expect(csCount).toBe(2);
    expect(vsCount).toBe(2);
    expect(foundClosedBundleProfile).toBe(true);
  });

  test("all positive fixtures encode directly via shc_encode({ bundle }), round-trip bit-for-bit, and project with 0 clinicalUnmapped", async () => {
    const posFiles = readdirSync(POS_DIR)
      .filter((f) => f.endsWith(".json"))
      .sort();
    expect(posFiles.length).toBe(4);

    for (const file of posFiles) {
      const bundle = JSON.parse(readFileSync(join(POS_DIR, file), "utf8"));
      const snapshot = JSON.stringify(bundle);

      // Direct Full FHIR Lockdown encode -> decode -> bit-for-bit re-encode
      const directEnc = await callCodecExport(wasmMod, "shc_encode", JSON.stringify({ bundle }));
      expect(directEnc.status, `direct shc_encode(${file}) failed: ${directEnc.text}`).toBe(0);

      const dec = await callCodecExport(wasmMod, "shc_decode", directEnc.bytes);
      expect(dec.status, `shc_decode(${file}) failed: ${dec.text}`).toBe(0);

      const decodedEnvelope = JSON.parse(dec.text) as { bundle?: any; shlink?: any };
      expect(Object.keys(decodedEnvelope)).toEqual(["bundle"]);
      expect(decodedEnvelope.bundle?.resourceType).toBe("Bundle");
      expect(() => validateBundle(decodedEnvelope.bundle)).not.toThrow();

      // Bit-for-bit idempotence: shc_encode(shc_decode(wire)) === wire
      const reEnc = await callCodecExport(wasmMod, "shc_encode", dec.text);
      expect(reEnc.status, `re-encode(${file}) failed: ${reEnc.text}`).toBe(0);
      expect(reEnc.bytes).toEqual(directEnc.bytes);

      // Strict fromBundle also yields 0 clinicalUnmapped and identical wire bytes
      const proj = fromBundle(bundle, { strict: true });
      expect(JSON.stringify(bundle)).toBe(snapshot);
      expect(proj.clinicalUnmapped).toEqual([]);
      const projEnc = await callCodecExport(wasmMod, "shc_encode", JSON.stringify(proj.model));
      expect(projEnc.status).toBe(0);
      expect(projEnc.bytes).toEqual(directEnc.bytes);
    }
  }, 180_000);

  test("all 10 negative fixtures are refused by both bp-smbp.wasm shc_encode and strict fromBundle", async () => {
    const negFiles = readdirSync(NEG_DIR)
      .filter((f) => f.endsWith(".json"))
      .sort();
    expect(negFiles.length).toBe(10);

    for (const file of negFiles) {
      const bundle = JSON.parse(readFileSync(join(NEG_DIR, file), "utf8"));

      // Direct WASM lockdown rejection
      const encNeg = await callCodecExport(wasmMod, "shc_encode", JSON.stringify({ bundle }));
      expect(encNeg.status, `WASM shc_encode unexpectedly accepted negative fixture ${file}`).not.toBe(0);

      // Hybrid opt-in: these fixtures declare shc2-bp-smbp-bundle in Bundle.meta.profile
      expect(() => fromBundle(bundle), `${file} should be refused via Bundle.meta.profile strict opt-in`).toThrow();
      expect(() => fromBundle(bundle, { strict: true }), `${file} should be refused via { strict: true }`).toThrow();
    }

    // Verify FromBundleStrictError carries structured clinicalUnmapped details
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

  test("all 4 showcase examples encode -> decode -> re-encode bit-for-bit and pass strict fromBundle with 0 clinicalUnmapped", async () => {
    const exampleFiles = readdirSync(EXAMPLES_DIR)
      .filter((f) => f.endsWith(".json"))
      .sort();
    expect(exampleFiles.length).toBe(4);

    for (const file of exampleFiles) {
      const card = JSON.parse(readFileSync(join(EXAMPLES_DIR, file), "utf8"));
      expect(card.bundle?.resourceType).toBe("Bundle");

      const enc = await callCodecExport(wasmMod, "shc_encode", JSON.stringify(card));
      expect(enc.status, `shc_encode(${file}) failed: ${enc.text}`).toBe(0);

      const dec = await callCodecExport(wasmMod, "shc_decode", enc.bytes);
      expect(dec.status, `shc_decode(${file}) failed: ${dec.text}`).toBe(0);

      const decoded = JSON.parse(dec.text) as { bundle?: any; shlink?: any };
      expect(decoded.bundle?.resourceType).toBe("Bundle");
      expect(() => validateBundle(decoded.bundle)).not.toThrow();

      // Bit-for-bit idempotence
      const enc2 = await callCodecExport(wasmMod, "shc_encode", dec.text);
      expect(enc2.status).toBe(0);
      expect(enc2.bytes).toEqual(enc.bytes);

      const proj = fromBundle(decoded.bundle, { strict: true });
      expect(proj.clinicalUnmapped).toEqual([]);
    }
  }, 180_000);
});
