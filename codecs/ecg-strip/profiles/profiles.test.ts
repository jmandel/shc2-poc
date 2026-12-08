import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { callCodecExport, validateBundle } from "../../../src/host.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const CODEC_DIR = dirname(HERE);
const RESOURCES_DIR = join(HERE, "fsh-generated", "resources");
const POS_DIR = join(HERE, "fixtures", "positive");
const NEG_DIR = join(HERE, "fixtures", "negative");
const EXAMPLES_DIR = join(CODEC_DIR, "examples");

const SHC2_ECG_BUNDLE_PROFILE =
  "https://lab.smarthealth.cards/StructureDefinition/shc2-ecg-strip-bundle";

const wasmBytes = new Uint8Array(readFileSync(join(CODEC_DIR, "ecg-strip.wasm")));
const wasmMod = await WebAssembly.compile(wasmBytes);

describe("codecs/ecg-strip/profiles fast CI conformance suite (no Java/SUSHI required)", () => {
  test("profiles.json manifest and all compiled StructureDefinition/CodeSystem artifacts are valid with matching canonical URLs", () => {
    const manifestPath = join(HERE, "profiles.json");
    expect(existsSync(manifestPath)).toBe(true);
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
      codec: string;
      fhirVersion: string;
      baseIg: string | null;
      baseBundleProfile: string | null;
      closedBundleProfile: string;
      resourcesDir: string;
      positiveDir: string;
      negativeDir: string;
      validateExamples?: boolean;
      directFhirInput?: boolean;
    };

    expect(manifest.codec).toBe("ecg-strip");
    expect(manifest.fhirVersion).toBe("4.0.1");
    expect(manifest.baseIg).toBeNull();
    expect(manifest.closedBundleProfile).toBe(SHC2_ECG_BUNDLE_PROFILE);
    expect(manifest.directFhirInput).toBe(true);

    const files = readdirSync(RESOURCES_DIR)
      .filter((f) => f.endsWith(".json"))
      .sort();
    expect(files.length).toBe(15);

    let sdCount = 0;
    let csCount = 0;
    let foundClosedBundleProfile = false;

    for (const file of files) {
      const res = JSON.parse(readFileSync(join(RESOURCES_DIR, file), "utf8")) as {
        resourceType: string;
        id: string;
        url: string;
        fhirVersion?: string;
      };
      expect(["StructureDefinition", "CodeSystem"]).toContain(res.resourceType);
      expect(typeof res.id).toBe("string");
      expect(file).toBe(`${res.resourceType}-${res.id}.json`);
      expect(res.url).toBe(`https://lab.smarthealth.cards/${res.resourceType}/${res.id}`);

      if (res.resourceType === "StructureDefinition") {
        sdCount++;
        expect(res.fhirVersion).toBe("4.0.1");
        if (res.url === manifest.closedBundleProfile) foundClosedBundleProfile = true;
      } else {
        csCount++;
      }
    }

    expect(sdCount).toBe(14);
    expect(csCount).toBe(1);
    expect(foundClosedBundleProfile).toBe(true);
  });

  test("all positive fixtures encode directly via shc_encode({ bundle }), round-trip bit-for-bit, and emit valid Bundles", async () => {
    const posFiles = readdirSync(POS_DIR)
      .filter((f) => f.endsWith(".json"))
      .sort();
    expect(posFiles.length).toBe(3);

    for (const file of posFiles) {
      const bundle = JSON.parse(readFileSync(join(POS_DIR, file), "utf8"));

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
    }
  }, 180_000);

  test("all 10 negative fixtures and tampered codec-derived limb samples are strictly refused by ecg-strip.wasm shc_encode", async () => {
    const negFiles = readdirSync(NEG_DIR)
      .filter((f) => f.endsWith(".json"))
      .sort();
    expect(negFiles.length).toBe(10);

    for (const file of negFiles) {
      const bundle = JSON.parse(readFileSync(join(NEG_DIR, file), "utf8"));
      const encNeg = await callCodecExport(wasmMod, "shc_encode", JSON.stringify({ bundle }));
      expect(encNeg.status, `WASM shc_encode unexpectedly accepted negative fixture ${file}`).not.toBe(0);
    }

    // Tampered derived limb waveform sample must be rejected with MALFORMED (1)
    const derivedBundle = JSON.parse(
      readFileSync(join(POS_DIR, "pos-wearable-6lead-derived.json"), "utf8"),
    );
    const iiiObs = derivedBundle.entry[4].resource;
    const samples = (iiiObs.valueSampledData.data as string).split(" ");
    samples[3] = String(Number(samples[3]) + 1);
    iiiObs.valueSampledData.data = samples.join(" ");
    const encTampered = await callCodecExport(wasmMod, "shc_encode", JSON.stringify({ bundle: derivedBundle }));
    expect(encTampered.status).toBe(1);
  });

  test("all 9 showcase examples encode -> decode -> re-encode bit-for-bit", async () => {
    const exampleFiles = readdirSync(EXAMPLES_DIR)
      .filter((f) => f.endsWith(".json"))
      .sort();
    expect(exampleFiles.length).toBe(9);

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
    }
  }, 180_000);
});
