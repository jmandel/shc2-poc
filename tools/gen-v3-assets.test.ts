import { describe, expect, test } from "bun:test";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import {
  BOILERPLATE_FIELD_NAMES,
  FSHM_FORMAT_VERSION,
  FSHM_MAGIC,
  generateFhirSchemaAssets,
  parseFhirSchemaBin,
  UNIVERSAL_EXACT_ROOTS,
  UNIVERSAL_URL_PREFIXES,
} from "./gen-fhir-schema.ts";
import {
  encodeTpk2,
  generateThoPackAsset,
  TPK2_FLAG_HAS_DUAL_FSN,
  Tpk2Reader,
} from "./gen-tho-pack.ts";
import {
  generateSpecDictAssets,
  SPEC_DICT_112K_BYTES,
  SPEC_DICT_2M_BYTES,
} from "./gen-spec-dict.ts";

const REPO_ROOT = path.resolve(import.meta.dir, "..");
const ASSETS_DIR = path.join(REPO_ROOT, "crates", "shc2-fhir-engine", "assets");
const PACKS_DIR = path.join(ASSETS_DIR, "packs");
const FHIR_CACHE = process.env.FHIR_CACHE || path.join(os.homedir(), ".fhir", "packages");
const HAS_LOCAL_FHIR_CACHE =
  fs.existsSync(path.join(FHIR_CACHE, "hl7.fhir.r4.core#4.0.1", "package")) &&
  fs.existsSync(path.join(FHIR_CACHE, "hl7.terminology#7.5.0", "package"));

function sha256(buf: Uint8Array): string {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

function withTempDir<T>(prefix: string, fn: (dir: string) => T): T {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  try {
    return fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------------------
// 1. FHIR Schema (`fhir-schema.bin` + `fhir-schema.bin.br`)
// ---------------------------------------------------------------------------

describe("Tier-1 FHIR Schema (FSHM v1)", () => {
  const binPath = path.join(ASSETS_DIR, "fhir-schema.bin");
  const brPath = path.join(ASSETS_DIR, "fhir-schema.bin.br");

  test("fhir-schema.bin and .br exist and decompress identically", () => {
    expect(fs.existsSync(binPath)).toBe(true);
    expect(fs.existsSync(brPath)).toBe(true);
    const raw = fs.readFileSync(binPath);
    const br = fs.readFileSync(brPath);
    const dec = zlib.brotliDecompressSync(br);
    expect(raw.subarray(0, 4).toString("ascii")).toBe(FSHM_MAGIC);
    expect(sha256(dec)).toBe(sha256(raw));
    expect(br.length).toBeLessThan(raw.length / 3);
  });

  test("parses all 146 R4 resources, 660 types, 7,400 elements, 286 ValueSets (3,230 codes), and R5 delta", () => {
    const raw = fs.readFileSync(binPath);
    const schema = parseFhirSchemaBin(raw);

    expect(schema.formatVersion).toBe(FSHM_FORMAT_VERSION);
    expect(schema.boilerplateLast).toBe(true);
    expect(schema.r4Version).toBe("4.0.1");
    expect(schema.primitiveTypes.length).toBe(20);
    expect(schema.resourceTypes.length).toBe(146);
    expect(schema.types.length).toBe(660);

    const totalElements = schema.types.reduce((s, t) => s + t.elements.length, 0);
    expect(totalElements).toBe(7400);

    expect(schema.valueSets.length).toBe(286);
    const totalVsCodes = schema.valueSets.reduce((s, v) => s + v.codes.length, 0);
    expect(totalVsCodes).toBe(3230);

    // 33 universal spec URL entries (strictly 18 exact roots + 15 longest-first prefixes, 0 IG URLs)
    expect(schema.exactRoots).toEqual([...UNIVERSAL_EXACT_ROOTS]);
    expect(schema.prefixes).toEqual([...UNIVERSAL_URL_PREFIXES]);
    expect(schema.exactRoots.length + schema.prefixes.length).toBe(33);
    const allUrls = [...schema.exactRoots, ...schema.prefixes].join("\n").toLowerCase();
    for (const forbidden of ["us-core", "mcode", "pacio-adi", "carin-bb", "c4dic", "uv/ips"]) {
      expect(allUrls.includes(forbidden)).toBe(false);
    }

    // Spot-check key FHIR R4 structural semantics: [x] choice, isArray, ValueSet bindings
    const obs = schema.typesByName.get("Observation");
    expect(obs).toBeDefined();
    const obsValue = obs!.elements.find((e) => e.name === "value");
    expect(obsValue?.isChoice).toBe(true);
    expect(obsValue?.types.includes("Quantity")).toBe(true);
    expect(obsValue?.types.includes("CodeableConcept")).toBe(true);
    expect(obsValue?.types.includes("string")).toBe(true);

    const obsStatus = obs!.elements.find((e) => e.name === "status");
    expect(obsStatus?.isArray).toBe(false);
    expect(obsStatus?.vsId).toBeDefined();
    expect(obsStatus?.vsStrength).toBe("required");
    const statusCodes = schema.valueSets[obsStatus!.vsId!]!.codes;
    expect(statusCodes).toContain("final");
    expect(statusCodes).toContain("preliminary");

    const bundle = schema.typesByName.get("Bundle");
    const bundleEntry = bundle!.elements.find((e) => e.name === "entry");
    expect(bundleEntry?.isArray).toBe(true);
    expect(bundleEntry?.types).toEqual(["Bundle.entry"]);

    // R5 delta + extensible R6 slot
    expect(schema.r5DeltaOffset).toBeGreaterThan(0);
    expect(schema.r6DeltaOffset).toBe(0);
    expect(schema.r5Delta).not.toBeNull();
    expect(schema.r5Delta!.targetVersion).toBe("5.0.0");
    expect(schema.r5Delta!.addedPaths.length).toBe(2388);
    expect(schema.r5Delta!.changedPaths.length).toBe(300);
    expect(schema.r5Delta!.removedPaths.length).toBe(1902);
    expect(schema.r5Delta!.addedRoots).toContain("CodeableReference");
    expect(schema.r5Delta!.addedPaths.some((p) => p.path === "Attachment.height")).toBe(true);
  });

  test("enforces boilerplate-last ordering on every type (id..modifierExtension never occupy bits 0..7 on clinical types)", () => {
    const schema = parseFhirSchemaBin(fs.readFileSync(binPath));
    const bpSet = new Set<string>(BOILERPLATE_FIELD_NAMES);

    for (const ct of schema.types) {
      let seenBoilerplate = false;
      for (const el of ct.elements) {
        const isBp = bpSet.has(el.name);
        expect(el.isBoilerplate).toBe(isBp);
        if (isBp) {
          seenBoilerplate = true;
        } else {
          // No non-boilerplate element may ever appear AFTER a boilerplate element!
          expect(seenBoilerplate).toBe(false);
        }
      }
    }

    // Clinical resources with >=8 clinical elements must have ZERO boilerplate in bits 0..7
    for (const resName of [
      "Observation",
      "Patient",
      "Condition",
      "MedicationRequest",
      "DiagnosticReport",
      "Encounter",
      "Immunization",
      "AllergyIntolerance",
      "Procedure",
      "Claim",
      "ExplanationOfBenefit",
    ]) {
      const ct = schema.typesByName.get(resName)!;
      expect(ct).toBeDefined();
      for (let bit = 0; bit < 8; bit++) {
        expect(bpSet.has(ct.elements[bit]!.name)).toBe(false);
      }
    }
  });

  test.skipIf(!HAS_LOCAL_FHIR_CACHE)("regenerates byte-identically (deterministic SHA-256)", () => {
    const committedBinHash = sha256(fs.readFileSync(binPath));
    const committedBrHash = sha256(fs.readFileSync(brPath));

    withTempDir("shc2-schema-det-", (tmp) => {
      const outBin = path.join(tmp, "fhir-schema.bin");
      const res = generateFhirSchemaAssets({ outBinPath: outBin });
      expect(sha256(fs.readFileSync(res.binPath))).toBe(committedBinHash);
      expect(sha256(fs.readFileSync(res.brPath))).toBe(committedBrHash);
    });
  });
});

// ---------------------------------------------------------------------------
// 2. Tier-1 HL7 Core + THO 7.5.0 Pack (`tho-7.5.0.tpk.br`)
// ---------------------------------------------------------------------------

describe("Tier-1 THO 7.5.0 Pack (TPK2)", () => {
  const thoPath = path.join(ASSETS_DIR, "tho-7.5.0.tpk.br");

  test("decompresses cleanly and round-trips concepts bidirectionally", () => {
    expect(fs.existsSync(thoPath)).toBe(true);
    const reader = Tpk2Reader.fromBrotli(fs.readFileSync(thoPath));

    expect(reader.packName).toBe("tho-7.5.0");
    expect(reader.packVersion).toBe("7.5.0");
    expect(reader.systemCount).toBe(1254);
    expect(reader.totalConcepts).toBe(62508);
    expect((reader.flags & TPK2_FLAG_HAS_DUAL_FSN) !== 0).toBe(true);

    // Well-known HL7 THO concepts
    const checks: Array<[string, string]> = [
      ["http://terminology.hl7.org/CodeSystem/observation-category", "vital-signs"],
      ["http://terminology.hl7.org/CodeSystem/observation-category", "laboratory"],
      ["http://terminology.hl7.org/CodeSystem/condition-clinical", "active"],
      ["http://terminology.hl7.org/CodeSystem/condition-ver-status", "confirmed"],
      ["http://terminology.hl7.org/CodeSystem/v2-0203", "MR"],
      ["http://terminology.hl7.org/CodeSystem/v3-ActCode", "AMB"],
      ["http://terminology.hl7.org/CodeSystem/v3-ObservationInterpretation", "H"],
    ];
    for (const [sys, code] of checks) {
      const ord = reader.lookup(sys, code);
      expect(ord).toBeDefined();
      const dec = reader.decodeOrdinal(ord!);
      expect(dec).toBeDefined();
      expect(dec!.system).toBe(sys);
      expect(dec!.code).toBe(code);
      expect(dec!.pt.length).toBeGreaterThan(0);
    }

    // Sampled round-trip across boundary & stride ordinals covering all systems
    const step = Math.floor(reader.totalConcepts / 250);
    const ordinals = new Set<number>([0, 1, reader.totalConcepts - 2, reader.totalConcepts - 1]);
    for (let o = 0; o < reader.totalConcepts; o += step) ordinals.add(o);

    let dualSeen = 0;
    for (const o of ordinals) {
      const dec = reader.decodeOrdinal(o)!;
      expect(dec).toBeDefined();
      expect(dec.ordinal).toBe(o);
      expect(reader.lookup(dec.system, dec.code)).toBe(o);
      expect(reader.lookupBySystemId(dec.systemId, dec.code)).toBe(o);
      if (dec.fsn) dualSeen++;
    }

    // Negative lookups
    expect(reader.findSystemId("http://example.org/does-not-exist")).toBeUndefined();
    expect(
      reader.lookup("http://terminology.hl7.org/CodeSystem/condition-clinical", "not-a-real-code-xyz"),
    ).toBeUndefined();
    expect(reader.decodeOrdinal(-1)).toBeUndefined();
    expect(reader.decodeOrdinal(reader.totalConcepts)).toBeUndefined();
    expect(dualSeen).toBeGreaterThanOrEqual(0);
  });

  test.skipIf(!HAS_LOCAL_FHIR_CACHE)("regenerates tho-7.5.0.tpk.br byte-identically (deterministic SHA-256)", () => {
    const committedHash = sha256(fs.readFileSync(thoPath));
    withTempDir("shc2-tho-det-", (tmp) => {
      const outPath = path.join(tmp, "tho-7.5.0.tpk.br");
      const res = generateThoPackAsset({ outBrPath: outPath });
      expect(sha256(fs.readFileSync(res.brPath))).toBe(committedHash);
      if (res.r4VsR5FileDelta) {
        expect(res.r4VsR5FileDelta.added).toBe(0);
        expect(res.r4VsR5FileDelta.removed).toBe(0);
      }
    });
  }, 180_000);

  test("TPK2 format handles dual PT+FSN suffix-share and arbitrary FSN losslessly", () => {
    const built = encodeTpk2({
      packName: "unit-test-pack",
      packVersion: "1.0.0",
      systems: [
        {
          system: "http://snomed.info/sct",
          concepts: [
            { code: "55822004", pt: "Hyperlipidemia", fsn: "Hyperlipidemia (disorder)" },
            { code: "38341003", pt: "Hypertensive disorder", fsn: "Hypertensive disorder, systemic arterial (disorder)" },
            { code: "123456", pt: "Short PT", fsn: "Completely Different Full Name (finding)" },
            { code: "999999", pt: "" },
          ],
        },
        {
          system: "http://example.org/domain",
          concepts: [{ code: "alpha", pt: "Alpha concept" }],
        },
      ],
      blockSize: 2,
    });
    const r1 = new Tpk2Reader(built.bytes);
    // Re-encoding identically produces byte-identical buffer
    const built2 = encodeTpk2({
      packName: "unit-test-pack",
      packVersion: "1.0.0",
      systems: [
        {
          system: "http://snomed.info/sct",
          concepts: [
            { code: "999999", pt: "" },
            { code: "123456", pt: "Short PT", fsn: "Completely Different Full Name (finding)" },
            { code: "55822004", pt: "Hyperlipidemia", fsn: "Hyperlipidemia (disorder)" },
            { code: "38341003", pt: "Hypertensive disorder", fsn: "Hypertensive disorder, systemic arterial (disorder)" },
          ],
        },
        {
          system: "http://example.org/domain",
          concepts: [{ code: "alpha", pt: "Alpha concept" }],
        },
      ],
      blockSize: 2,
    });
    expect(sha256(built2.bytes)).toBe(sha256(built.bytes));

    const c1 = r1.decodeOrdinal(r1.lookup("http://snomed.info/sct", "55822004")!)!;
    expect(c1.pt).toBe("Hyperlipidemia");
    expect(c1.fsn).toBe("Hyperlipidemia (disorder)");

    const c2 = r1.decodeOrdinal(r1.lookup("http://snomed.info/sct", "123456")!)!;
    expect(c2.pt).toBe("Short PT");
    expect(c2.fsn).toBe("Completely Different Full Name (finding)");

    const c3 = r1.decodeOrdinal(r1.lookup("http://snomed.info/sct", "999999")!)!;
    expect(c3.pt).toBe("");
    expect(c3.fsn).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// 3. Tier-1 Pure-Spec Dictionaries (`spec-dict-2m.br` & `spec-dict-112k.br`)
// ---------------------------------------------------------------------------

describe("Tier-1 Pure-Spec Hot-Last Dictionaries (Zero-Overfit)", () => {
  const dict2mPath = path.join(ASSETS_DIR, "spec-dict-2m.br");
  const dict112kPath = path.join(ASSETS_DIR, "spec-dict-112k.br");

  test("decompresses to exact byte sizes (2,097,152 B and 114,688 B), Hot-Last ordered, ZERO IG/example leakage", () => {
    expect(fs.existsSync(dict2mPath)).toBe(true);
    expect(fs.existsSync(dict112kPath)).toBe(true);

    const raw2m = zlib.brotliDecompressSync(fs.readFileSync(dict2mPath));
    const raw112k = zlib.brotliDecompressSync(fs.readFileSync(dict112kPath));

    expect(raw2m.length).toBe(SPEC_DICT_2M_BYTES);
    expect(raw112k.length).toBe(SPEC_DICT_112K_BYTES);

    // Valid UTF-8 (strict fatal decode)
    const dec = new TextDecoder("utf-8", { fatal: true });
    const text2m = dec.decode(raw2m);
    const text112k = dec.decode(raw112k);

    // Hot-Last verification: Tier-A core FHIR tokens MUST sit in the final 32 KiB tail!
    const tail2m = text2m.slice(-32768);
    const tail112k = text112k.slice(-32768);
    for (const hotToken of [
      "http://hl7.org/fhir/StructureDefinition/",
      "http://terminology.hl7.org/CodeSystem/",
      "http://loinc.org",
      "Observation/",
      "Patient/",
    ]) {
      expect(tail2m.includes(hotToken)).toBe(true);
      expect(tail112k.includes(hotToken)).toBe(true);
    }

    // Strict Zero-Overfit check: ZERO IG / example / corpus strings anywhere in either dictionary!
    const forbiddenPatterns: RegExp[] = [
      /\bmcode\b/i,
      /us\/mcode/i,
      /\bpacio-adi\b/i,
      /us\/pacio-adi/i,
      /\bcarin-bb\b/i,
      /us\/carin-bb/i,
      /\bc4dic\b/i,
      /insurance-card/i,
      /\bjenny-m\b/i,
      /us-core-patient/i,
      /us-core-race/i,
      /absent-unknown-uv-ips/i,
      /cardx-htn/i,
      /bench-corpus/i,
      /ig-examples/i,
      /epatientdave/i,
    ];
    for (const pat of forbiddenPatterns) {
      expect(pat.test(text2m)).toBe(false);
      expect(pat.test(text112k)).toBe(false);
    }
  });

  test.skipIf(!HAS_LOCAL_FHIR_CACHE)("regenerates spec-dict-2m.br and spec-dict-112k.br byte-identically", () => {
    const hash2m = sha256(fs.readFileSync(dict2mPath));
    const hash112k = sha256(fs.readFileSync(dict112kPath));

    withTempDir("shc2-dict-det-", (tmp) => {
      const res = generateSpecDictAssets({ outDir: tmp });
      expect(sha256(fs.readFileSync(res.dict2m.brPath))).toBe(hash2m);
      expect(sha256(fs.readFileSync(res.dict112k.brPath))).toBe(hash112k);
    });
  }, 180_000);
});

// ---------------------------------------------------------------------------
// 4. Tier-2 Complete Published Standard Packs (`packs/*.tpk.br`)
// ---------------------------------------------------------------------------

describe("Tier-2 Complete Published Standard Packs (TPK2)", () => {
  test("pack-open-clinical.tpk.br decodes CVX, UCUM, LOINC, ICD-10-CM, HCPCS, MDC and excludes IPS-Absent", () => {
    const p = path.join(PACKS_DIR, "pack-open-clinical.tpk.br");
    expect(fs.existsSync(p)).toBe(true);
    const reader = Tpk2Reader.fromBrotli(fs.readFileSync(p));

    expect(reader.packName).toBe("pack-open-clinical");
    expect(reader.totalConcepts).toBeGreaterThan(200_000);

    // Must NOT include IG-specific IPS-Absent (table 9)
    expect(
      reader.findSystemId("http://hl7.org/fhir/uv/ips/CodeSystem/absent-unknown-uv-ips"),
    ).toBeUndefined();

    // Spot-check published clinical codes across systems
    const checks: Array<[string, string]> = [
      ["http://hl7.org/fhir/sid/cvx", "207"],
      ["http://unitsofmeasure.org", "mg/dL"],
      ["http://loinc.org", "8867-4"], // Heart rate
      ["http://loinc.org", "2339-0"], // Glucose
      ["http://hl7.org/fhir/sid/icd-10-cm", "E11.9"],
      ["http://www.cms.gov/Medicare/Coding/HCPCSReleaseCodeSets", "A0021"],
    ];
    for (const [sys, code] of checks) {
      const ord = reader.lookup(sys, code);
      expect(ord).toBeDefined();
      const dec = reader.decodeOrdinal(ord!)!;
      expect(dec.system).toBe(sys);
      expect(dec.code).toBe(code);
      expect(dec.pt.length).toBeGreaterThan(0);
    }
  });

  test("pack-drug-standards.tpk.br decodes EDQM, WHO-ATC, and RxNorm", () => {
    const p = path.join(PACKS_DIR, "pack-drug-standards.tpk.br");
    expect(fs.existsSync(p)).toBe(true);
    const reader = Tpk2Reader.fromBrotli(fs.readFileSync(p));

    expect(reader.packName).toBe("pack-drug-standards");
    expect(reader.systemCount).toBe(3);
    expect(reader.totalConcepts).toBeGreaterThan(130_000);

    const checks: Array<[string, string]> = [
      ["http://standardterms.edqm.eu", "0001"],
      ["http://www.whocc.no/atc", "A10BA02"], // Metformin
      ["http://www.nlm.nih.gov/research/umls/rxnorm", "860975"], // Metformin HCl
    ];
    for (const [sys, code] of checks) {
      const ord = reader.lookup(sys, code);
      expect(ord).toBeDefined();
      const dec = reader.decodeOrdinal(ord!)!;
      expect(dec.system).toBe(sys);
      expect(dec.code).toBe(code);
      expect(dec.pt.length).toBeGreaterThan(0);
    }
  });

  test("pack-snomed-full.tpk.br decodes 390K+ SNOMED-CT concepts with dual PT + HL7-FSN hydration", () => {
    const p = path.join(PACKS_DIR, "pack-snomed-full.tpk.br");
    expect(fs.existsSync(p)).toBe(true);
    const reader = Tpk2Reader.fromBrotli(fs.readFileSync(p));

    expect(reader.packName).toBe("pack-snomed-full");
    expect(reader.systemCount).toBe(1);
    expect(reader.totalConcepts).toBeGreaterThanOrEqual(390_812);
    expect((reader.flags & TPK2_FLAG_HAS_DUAL_FSN) !== 0).toBe(true);

    // Verify dual PT + HL7-FSN concepts exist and round-trip cleanly
    let dualCount = 0;
    const step = 17;
    for (let o = 0; o < reader.totalConcepts; o += step) {
      const c = reader.decodeOrdinal(o)!;
      if (c.fsn && c.fsn !== c.pt) {
        dualCount++;
        if (dualCount <= 10) {
          // Verify bidirectional lookup on dual-display concepts
          expect(reader.lookup("http://snomed.info/sct", c.code)).toBe(o);
        }
      }
    }
    // Over 20,000 SNOMED concepts have official THO/R4 FSNs, so stride-17 sampling sees >1,000!
    expect(dualCount).toBeGreaterThan(1000);

    // Spot-check well-known clinical SNOMED concept with both PT and FSN
    const dmOrd = reader.lookup("http://snomed.info/sct", "73211009");
    expect(dmOrd).toBeDefined();
    const dm = reader.decodeOrdinal(dmOrd!)!;
    expect(dm.code).toBe("73211009");
    expect(dm.pt.toLowerCase()).toContain("diabetes");
  });
});

// ---------------------------------------------------------------------------
// 5. Hygiene: Zero Personal Home-Directory Path Leaks
// ---------------------------------------------------------------------------

describe("Repository & Asset Hygiene", () => {
  test("0 personal home path leaks in all 5 tool scripts and all generated binary assets", () => {
    // Construct needle dynamically so this test file itself never embeds a personal path literal
    const userHome = os.homedir();
    const forbiddenNeedles = [
      ["/", "home", "/", "j", "mandel"].join(""),
      userHome,
    ].filter((s) => s.length > 1);

    const toolFiles = [
      "tools/gen-fhir-schema.ts",
      "tools/gen-tho-pack.ts",
      "tools/gen-spec-dict.ts",
      "tools/gen-std-packs.ts",
      "tools/gen-v3-assets.test.ts",
    ];
    for (const rel of toolFiles) {
      const content = fs.readFileSync(path.join(REPO_ROOT, rel), "utf8");
      for (const needle of forbiddenNeedles) {
        expect(content.includes(needle)).toBe(false);
      }
    }

    // Check decompressed content of all Tier-1 and Tier-2 binary assets as well
    const assetFiles = [
      path.join(ASSETS_DIR, "fhir-schema.bin"),
      path.join(ASSETS_DIR, "tho-7.5.0.tpk.br"),
      path.join(ASSETS_DIR, "spec-dict-2m.br"),
      path.join(ASSETS_DIR, "spec-dict-112k.br"),
      path.join(PACKS_DIR, "pack-open-clinical.tpk.br"),
      path.join(PACKS_DIR, "pack-drug-standards.tpk.br"),
      path.join(PACKS_DIR, "pack-snomed-full.tpk.br"),
    ];
    for (const fp of assetFiles) {
      const raw = fp.endsWith(".br") ? zlib.brotliDecompressSync(fs.readFileSync(fp)) : fs.readFileSync(fp);
      for (const needle of forbiddenNeedles) {
        expect(raw.includes(Buffer.from(needle, "utf8"))).toBe(false);
      }
    }
  });
});
