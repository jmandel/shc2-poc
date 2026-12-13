import { describe, expect, test } from "bun:test";
import { compile } from "fhirpath";
import * as r4 from "fhirpath/fhir-context/r4";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { validateBundle } from "../../../src/host.ts";
import { makeMerkleTestCodec } from "../../../src/merkle-local.ts";
import { fromBundle as strictFromBundle } from "../from-bundle.ts";
import { fromBundle, stringifyCardContents } from "../to-bundle.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const CODEC_DIR = dirname(HERE);
const RESOURCES_DIR = join(HERE, "fsh-generated", "resources");
const POS_DIR = join(HERE, "fixtures", "positive");
const NEG_DIR = join(HERE, "fixtures", "negative");

const CLOSED_BUNDLE_PROFILE = "https://lab.smarthealth.cards/StructureDefinition/shc2-cycle-log-bundle";

const { wasmMod, callCodecExport } = makeMerkleTestCodec("cycle-log");

describe("codecs/cycle-log/profiles FSH closed-profile CI suite (no Java/SUSHI required)", () => {
  test("profiles.json manifest and all compiled FSH definitions are valid with matching canonical URLs", () => {
    const manifestPath = join(HERE, "profiles.json");
    expect(existsSync(manifestPath)).toBe(true);
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
      codec: string;
      fhirVersion: string;
      baseIg: string | null;
      baseBundleProfile: string;
      closedBundleProfile: string;
      resourcesDir: string;
      positiveDir: string;
      negativeDir: string;
      validateExamples?: boolean;
      directFhirInput?: boolean;
    };

    expect(manifest.codec).toBe("cycle-log");
    expect(manifest.fhirVersion).toBe("4.0.1");
    expect(manifest.baseIg).toBeNull();
    expect(manifest.closedBundleProfile).toBe(CLOSED_BUNDLE_PROFILE);
    expect(manifest.directFhirInput).toBe(true);

    const files = readdirSync(RESOURCES_DIR)
      .filter((f) => f.endsWith(".json"))
      .sort();
    expect(files.length).toBeGreaterThanOrEqual(15);

    let foundClosedBundleProfile = false;
    let foundCodeSystem = false;
    for (const file of files) {
      const res = JSON.parse(readFileSync(join(RESOURCES_DIR, file), "utf8")) as {
        resourceType: string;
        id: string;
        url: string;
        fhirVersion?: string;
      };
      expect(["StructureDefinition", "ValueSet", "CodeSystem"]).toContain(res.resourceType);
      expect(typeof res.id).toBe("string");
      expect(file).toBe(`${res.resourceType}-${res.id}.json`);
      expect(res.url).toBe(`https://lab.smarthealth.cards/${res.resourceType}/${res.id}`);
      if (res.resourceType === "StructureDefinition") {
        expect(res.fhirVersion).toBe("4.0.1");
      }
      if (res.url === CLOSED_BUNDLE_PROFILE) foundClosedBundleProfile = true;
      if (res.resourceType === "CodeSystem" && res.id === "cycle-log") foundCodeSystem = true;
    }
    expect(foundClosedBundleProfile).toBe(true);
    expect(foundCodeSystem).toBe(true);
  });

  test("all positive fixtures encode directly via Full FHIR Lockdown, round-trip bit-for-bit, and match to-bundle.ts", async () => {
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
      expect(() => validateBundle(decodedEnvelope.bundle, { preserveOriginalIds: true })).not.toThrow();

      // 2. Bit-for-bit idempotence: shc_encode(shc_decode(wire)) === wire
      const reEnc = await callCodecExport(wasmMod, "shc_encode", directDec.text);
      expect(reEnc.status, `re-encode(${file}) failed: ${reEnc.text}`).toBe(0);
      expect(reEnc.bytes).toEqual(directEnc.bytes);

      // 3. Round-trip parity with TypeScript fromBundle -> stringifyCardContents
      const draft = fromBundle(bundle);
      expect(JSON.stringify(bundle)).toBe(snapshot);
      expect(decodedEnvelope.bundle.entry.length).toBe(JSON.parse(stringifyCardContents(draft)).bundle.entry.length);
    }
  });

  test("both published Bundle constraints and the model importer check local IDs by value, independent of position", () => {
    const constraints = [
      [RESOURCES_DIR, "shc2-cycle-log-bundle", "shc2-cy-bdl-local-id"],
      [join(HERE, "generated"), "cycle-log-bundle", "cy-b-local-id"],
    ].map(([dir, profile, key]) => {
      const sd = JSON.parse(readFileSync(join(dir!, `StructureDefinition-${profile}.json`), "utf8"));
      const rule = sd.differential.element[0].constraint.find((x: { key: string }) => x.key === key);
      return compile(rule.expression, r4);
    });
    const b = JSON.parse(readFileSync(join(NEG_DIR, "neg-local-id.json"), "utf8"));
    for (const id of ["99", undefined, "01", "1"]) {
      if (id === undefined) delete b.entry[1].resource.id;
      else b.entry[1].resource.id = id;
      for (const run of constraints) expect(run(b)).toEqual([id === "1"]);
      if (id !== "1") expect(() => fromBundle(b)).toThrow(/resource.id/);
    }
    b.entry.reverse();
    for (const run of constraints) expect(run(b)).toEqual([true]);
    expect(() => fromBundle(b)).not.toThrow();
  });

  test("all negative fixtures are rejected by strict fromBundle", () => {
    const negFiles = readdirSync(NEG_DIR)
      .filter((f) => f.endsWith(".json"))
      .sort();
    expect(negFiles.length).toBeGreaterThanOrEqual(8);

    for (const file of negFiles) {
      const bundle = JSON.parse(readFileSync(join(NEG_DIR, file), "utf8"));
      expect(() => strictFromBundle(bundle, { strict: true }), `strict fromBundle should reject ${file}`).toThrow();
    }
  });

  test("link-only and hybrid clinical+shlink envelopes round-trip bit-for-bit", async () => {
    const shlink = {
      url: "https://shl.example.org/m/k9x2v4p8q1r7n5m3",
      key: "dGVzdC1zaGxpbmtzLTMyLWJ5dGUta2V5LXZhbHVlLTA",
      exp: 1798761600,
      flag: "LP",
      label: "Full OB-GYN Cycle Chart",
    };

    // Link-only
    const linkEnc = await callCodecExport(wasmMod, "shc_encode", JSON.stringify({ shlink }));
    expect(linkEnc.status).toBe(0);
    const linkDec = await callCodecExport(wasmMod, "shc_decode", linkEnc.bytes);
    expect(linkDec.status).toBe(0);
    expect(JSON.parse(linkDec.text)).toEqual({ shlink });
    const linkReEnc = await callCodecExport(wasmMod, "shc_encode", linkDec.text);
    expect(linkReEnc.status).toBe(0);
    expect(linkReEnc.bytes).toEqual(linkEnc.bytes);

    // Hybrid clinical + shlink
    const posBundle = JSON.parse(readFileSync(join(POS_DIR, "pos-minimal-uuid.json"), "utf8"));
    const hybEnc = await callCodecExport(wasmMod, "shc_encode", JSON.stringify({ bundle: posBundle, shlink }));
    expect(hybEnc.status).toBe(0);
    const hybDec = await callCodecExport(wasmMod, "shc_decode", hybEnc.bytes);
    expect(hybDec.status).toBe(0);
    const hybObj = JSON.parse(hybDec.text);
    expect(Object.keys(hybObj)).toEqual(["bundle", "shlink"]);
    expect(hybObj.shlink).toEqual(shlink);
    const hybReEnc = await callCodecExport(wasmMod, "shc_encode", hybDec.text);
    expect(hybReEnc.status).toBe(0);
    expect(hybReEnc.bytes).toEqual(hybEnc.bytes);
  });
});
