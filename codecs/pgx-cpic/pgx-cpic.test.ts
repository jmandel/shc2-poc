import { describe, expect, test } from "bun:test";
import { deflateRawSync } from "node:zlib";
import { pack, parse } from "../../src/card.ts";
import { CodecError, hex, runCodec, sha256 } from "../../src/host.ts";
import { fromQrText, toQr, toQrText } from "../../src/transport.ts";
import { auditWasm } from "../../src/wasm-audit.ts";
import { callWasm, decodeSha256Card, decodeWireWasm, encodeModelWasm, loadModule, packSha256Card, ST } from "./codec-host.ts";
import type { PgxPanel } from "./model.d.ts";
import { canonicalizePanel, decodeWire, encodePanel, extractPanelFromBundle, GENE_SPECS } from "./model.ts";
import { SAMPLES } from "./samples.ts";

const loaded = await loadModule();
const { bytes: WASM_BYTES, mod: WASM_MOD, hash: WASM_HASH, hashHex: WASM_SHA256 } = loaded;

describe("pgx-cpic WASM static audit & ABI v0.1 compliance", () => {
  test("auditWasm reports 0 violations, 0 imports, integer-only ops, declared max memory", () => {
    const res = auditWasm(WASM_BYTES);
    expect(res.violations).toEqual([]);
    expect(res.memoryMaxPages).toBe(16384);
    expect(WebAssembly.Module.imports(WASM_MOD)).toEqual([]);
    const exports = WebAssembly.Module.exports(WASM_MOD).map((e) => e.name).sort();
    expect(exports).toEqual(["memory", "shc_alloc", "shc_decode", "shc_encode"]);
  });

  test("shc_alloc(0) returns a valid non-zero pointer", () => {
    const inst = new WebAssembly.Instance(WASM_MOD, {});
    const alloc = inst.exports.shc_alloc as (len: number) => number;
    expect(alloc(0) >>> 0).toBeGreaterThan(0);
  });
});

describe("pgx-cpic 4 clinical showcase samples: SHA-256 card round-trip & CPIC expansion", () => {
  for (const sample of SAMPLES) {
    test(`${sample.id}: JSON example matches samples.ts, WASM == TS wire bytes, 100% lossless FHIR round-trip`, async () => {
      // Example JSON file matches samples.ts
      const exPath = new URL(`./examples/${sample.id}.model.json`, import.meta.url);
      const exJson = await Bun.file(exPath).json();
      expect(exJson).toEqual(sample.panel);

      // WASM shc_encode matches pure TS encodePanel byte-for-byte
      const tsWire = encodePanel(sample.panel);
      const wasmEnc = encodeModelWasm(WASM_MOD, sample.panel);
      expect(wasmEnc.status).toBe(ST.OK);
      expect(wasmEnc.bytes).toEqual(tsWire);

      // TS decodeWire round-trips canonical panel
      expect(decodeWire(tsWire)).toEqual(canonicalizePanel(sample.panel));

      // SHA-256 extension card framing: pack -> QR text -> fromQrText -> parse -> runCodec
      const packed = await packSha256Card(sample.panel, WASM_BYTES);
      expect(packed.card[0]).toBe(0x00); // unregistered SHA-256 codec reference
      expect(hex(packed.card.subarray(1, 33))).toBe(WASM_SHA256);
      expect(packed.qrVersionL).toBeLessThanOrEqual(7); // tiny QR code!

      const decodedFromQr = await decodeSha256Card(packed.qrText, WASM_BYTES);
      const bundle = decodedFromQr.bundle;
      expect(bundle.resourceType).toBe("Bundle");
      expect(bundle.type).toBe("collection");

      // Deterministic byte-for-byte output across independent runs
      const run2 = await runCodec(WASM_BYTES, tsWire);
      expect(JSON.stringify(run2.bundle)).toBe(JSON.stringify(bundle));

      // 100% lossless extraction of patient, lab, testDate, and every gene/diplotype
      const extracted = extractPanelFromBundle(bundle);
      expect(extracted).toEqual(canonicalizePanel(sample.panel));

      // Re-encoding extracted model produces identical wire bytes (canonicality)
      expect(encodeModelWasm(WASM_MOD, extracted).bytes).toEqual(tsWire);

      // Verify FHIR R4 Genomics Reporting structure
      const entries = bundle.entry;
      expect(entries[0].fullUrl).toBe("resource:0");
      expect(entries[0].resource.resourceType).toBe("Patient");
      expect(entries[0].resource.id).toBe("0");

      const reportEntry = entries.find((e: any) => e.resource.resourceType === "DiagnosticReport");
      expect(reportEntry).toBeDefined();
      expect(reportEntry.resource.id).toBe("pgx-report");
      expect(reportEntry.resource.code.coding[0].code).toBe("51969-4");
      expect(reportEntry.resource.effectiveDateTime).toBe(sample.panel.testDate);
      expect(reportEntry.resource.result.length).toBe(sample.panel.results.length * 2);

      // Every reference in DiagnosticReport.result resolves to a fullUrl in the Bundle
      const urlSet = new Set(entries.map((e: any) => e.fullUrl));
      for (const ref of reportEntry.resource.result) {
        expect(urlSet.has(ref.reference)).toBe(true);
      }
      // Every DetectedIssue evidence reference resolves to valid Genotype & Phenotype Observations
      const issues = entries.filter((e: any) => e.resource.resourceType === "DetectedIssue").map((e: any) => e.resource);
      for (const di of issues) {
        expect(di.status).toBe("final");
        expect(di.code.coding[0].code).toBe("DRG");
        expect(["high", "moderate", "low"]).toContain(di.severity);
        expect(di.patient.reference).toBe("resource:0");
        expect(di.evidence[0].detail.length).toBe(2);
        for (const dref of di.evidence[0].detail) {
          expect(urlSet.has(dref.reference)).toBe(true);
        }
      }
    });
  }

  test("high-risk-multi expands exact expected CPIC phenotypes & life-saving drug-gene alerts", async () => {
    const sample = SAMPLES.find((s) => s.id === "high-risk-multi")!;
    const { bundle } = await runCodec(WASM_BYTES, encodePanel(sample.panel));
    const resources = bundle.entry.map((e: any) => e.resource);

    const phenos = new Map<string, string>();
    for (const r of resources) {
      if (r.resourceType === "Observation" && r.code.coding[0].code === "53040-2") {
        phenos.set(r.component[0].valueCodeableConcept.text, r.valueCodeableConcept.text);
      }
    }
    expect(phenos.get("CYP2C19")).toBe("Poor Metabolizer");
    expect(phenos.get("CYP2D6")).toBe("Poor Metabolizer");
    expect(phenos.get("SLCO1B1")).toBe("Poor Function");
    expect(phenos.get("DPYD")).toBe("Intermediate Metabolizer");
    expect(phenos.get("HLA-B*57:01")).toBe("High Risk Positive");

    const issues = resources.filter((r: any) => r.resourceType === "DetectedIssue");
    const highDrugs = issues
      .filter((i: any) => i.severity === "high")
      .map((i: any) => i.evidence[0].code[1].text);
    expect(highDrugs).toContain("clopidogrel");
    expect(highDrugs).toContain("codeine");
    expect(highDrugs).toContain("tramadol");
    expect(highDrugs).toContain("tamoxifen");
    expect(highDrugs).toContain("amitriptyline");
    expect(highDrugs).toContain("simvastatin");
    expect(highDrugs).toContain("fluorouracil");
    expect(highDrugs).toContain("capecitabine");
    expect(highDrugs).toContain("abacavir");
    expect(issues.length).toBeGreaterThanOrEqual(15);
  });

  test("cardio-warfarin expands CYP2C19 Rapid, CYP2C9 Intermediate, VKORC1 High Sensitivity, SLCO1B1 Decreased", async () => {
    const sample = SAMPLES.find((s) => s.id === "cardio-warfarin")!;
    const { bundle } = await runCodec(WASM_BYTES, encodePanel(sample.panel));
    const resources = bundle.entry.map((e: any) => e.resource);
    const issues = resources.filter((r: any) => r.resourceType === "DetectedIssue");

    const warfarinAlerts = issues.filter((i: any) => i.evidence[0].code[1].text === "warfarin");
    expect(warfarinAlerts.length).toBe(2); // CYP2C9 *1/*3 (moderate) + VKORC1 A/A (high)
    expect(warfarinAlerts.some((w: any) => w.severity === "high" && w.evidence[0].code[0].text.includes("VKORC1 A/A"))).toBe(true);
    expect(issues.some((i: any) => i.evidence[0].code[1].text === "voriconazole")).toBe(true);
    expect(issues.some((i: any) => i.evidence[0].code[1].text === "simvastatin")).toBe(true);
  });

  test("oncology-immuno expands DPYD AVOID 5-FU/capecitabine, TPMT/NUDT15 thiopurines, UGT1A1 irinotecan, CYP3A5 tacrolimus", async () => {
    const sample = SAMPLES.find((s) => s.id === "oncology-immuno")!;
    const { bundle } = await runCodec(WASM_BYTES, encodePanel(sample.panel));
    const resources = bundle.entry.map((e: any) => e.resource);
    const issues = resources.filter((r: any) => r.resourceType === "DetectedIssue");

    const byDrug = (drug: string) => issues.filter((i: any) => i.evidence[0].code[1].text === drug);
    expect(byDrug("fluorouracil")[0].severity).toBe("high");
    expect(byDrug("fluorouracil")[0].detail).toContain("AVOID fluorouracil");
    expect(byDrug("capecitabine")[0].severity).toBe("high");
    expect(byDrug("azathioprine").length).toBe(2); // TPMT + NUDT15
    expect(byDrug("irinotecan")[0].severity).toBe("high");
    expect(byDrug("tacrolimus")[0].severity).toBe("moderate");
    expect(byDrug("tacrolimus")[0].detail).toContain("1.5 to 2 times");
  });

  test("all-normal-14 expands all 14 genes with 0 DetectedIssue clinical alerts", async () => {
    const sample = SAMPLES.find((s) => s.id === "all-normal-14")!;
    const { bundle } = await runCodec(WASM_BYTES, encodePanel(sample.panel));
    const resources = bundle.entry.map((e: any) => e.resource);
    const obs = resources.filter((r: any) => r.resourceType === "Observation");
    const issues = resources.filter((r: any) => r.resourceType === "DetectedIssue");
    expect(obs.length).toBe(28); // 14 genotype + 14 phenotype
    expect(issues.length).toBe(0);
    const report = resources.find((r: any) => r.resourceType === "DiagnosticReport");
    expect(report.conclusion).toContain("14 CPIC pharmacogenes analyzed; 0 actionable CPIC drug-gene alerts");
  });
});

describe("pgx-cpic edge cases: all 14 genes, escape diplotypes, minimal patient, UTF-8", () => {
  test("all built-in diplotypes across all 14 genes round-trip cleanly", async () => {
    for (const spec of GENE_SPECS) {
      for (const entry of spec.diplotypes) {
        const panel: PgxPanel = {
          patient: {},
          testDate: "2026-01-15",
          results: [{ gene: spec.gene, diplotype: entry.diplotype }],
        };
        const wire = encodePanel(panel);
        const wasmEnc = encodeModelWasm(WASM_MOD, panel);
        expect(wasmEnc.status).toBe(ST.OK);
        expect(wasmEnc.bytes).toEqual(wire);

        const { bundle } = await runCodec(WASM_BYTES, wire);
        expect(extractPanelFromBundle(bundle)).toEqual(panel);

        const phenoObs = bundle.entry
          .map((e: any) => e.resource)
          .find((r: any) => r.resourceType === "Observation" && r.code.coding[0].code === "53040-2");
        expect(phenoObs.valueCodeableConcept.text).toBe(entry.phenotype);
      }
    }
  });

  test("custom escape diplotypes & HLA-B*58:01 / HLA-B*15:02 / G6PD alerts + UTF-8 patient/lab names", async () => {
    const panel: PgxPanel = {
      patient: {
        family: "García-Müller",
        given: ["José", "Renée"],
        birthDate: "1985-12-31",
      },
      lab: { name: "Genómica Clínica \"Zürich\" & Co." },
      testDate: "2026-11-30",
      results: [
        { gene: "CYP2D6", diplotype: "*1/*14B" }, // escape diplotype!
        { gene: "HLA-B*58:01", diplotype: "positive" },
        { gene: "HLA-B*15:02", diplotype: "positive" },
        { gene: "G6PD", diplotype: "deficient" },
      ],
    };
    const encRes = encodeModelWasm(WASM_MOD, panel);
    expect(encRes.status).toBe(ST.OK);
    expect(encRes.bytes).toEqual(encodePanel(panel));

    const { bundle } = await runCodec(WASM_BYTES, encRes.bytes);
    expect(extractPanelFromBundle(bundle)).toEqual(canonicalizePanel(panel));

    const resources = bundle.entry.map((e: any) => e.resource);
    const cyp2d6Pheno = resources.find((r: any) => r.resourceType === "Observation" && r.id === "pheno-cyp2d6");
    expect(cyp2d6Pheno.valueCodeableConcept.text).toBe("Indeterminate");

    const highDrugs = resources
      .filter((r: any) => r.resourceType === "DetectedIssue" && r.severity === "high")
      .map((r: any) => r.evidence[0].code[1].text);
    expect(highDrugs).toEqual(["allopurinol", "carbamazepine", "oxcarbazepine", "rasburicase", "primaquine"]);
  });

  test("input results order is canonicalized to identical bytes", () => {
    const a: PgxPanel = {
      patient: {},
      testDate: "2026-03-01",
      results: [
        { gene: "G6PD", diplotype: "normal" },
        { gene: "CYP2C19", diplotype: "*1/*2" },
      ],
    };
    const b: PgxPanel = {
      patient: {},
      testDate: "2026-03-01",
      results: [
        { gene: "CYP2C19", diplotype: "*1/*2" },
        { gene: "G6PD", diplotype: "normal" },
      ],
    };
    expect(encodeModelWasm(WASM_MOD, a).bytes).toEqual(encodeModelWasm(WASM_MOD, b).bytes);
  });
});

describe("pgx-cpic negative, truncation, corruption & fuzz tests (0 WASM traps)", () => {
  test("truncated wire bytes return clean MALFORMED status", () => {
    const valid = encodePanel(SAMPLES[0]!.panel);
    for (let len = 0; len < valid.length; len++) {
      const res = decodeWireWasm(WASM_MOD, valid.subarray(0, len));
      expect(res.status).toBe(ST.MALFORMED);
    }
  });

  test("trailing byte rejected as MALFORMED", () => {
    const valid = encodePanel(SAMPLES[0]!.panel);
    const extra = new Uint8Array(valid.length + 1);
    extra.set(valid);
    extra[valid.length] = 0x00;
    expect(decodeWireWasm(WASM_MOD, extra).status).toBe(ST.MALFORMED);
  });

  test("unsupported format version returns UNSUPPORTED (status 2)", () => {
    const valid = encodePanel(SAMPLES[0]!.panel);
    const badVer = valid.slice();
    badVer[0] = (badVer[0]! & 0x1f) | 0x20; // version 1
    expect(decodeWireWasm(WASM_MOD, badVer).status).toBe(ST.UNSUPPORTED);
  });

  test("non-canonical padding bits and non-canonical escape rejected as MALFORMED", () => {
    // 1 gene (VKORC1 = 2 bits) -> 6 unused padding bits in byte 5
    const wire = encodePanel({
      patient: {},
      testDate: "2026-01-01",
      results: [{ gene: "VKORC1", diplotype: "G/G" }],
    });
    const badPad = wire.slice();
    badPad[5]! |= 0x80; // set high padding bit
    expect(decodeWireWasm(WASM_MOD, badPad).status).toBe(ST.MALFORMED);

    // Non-canonical escape duplicating built-in "G/G" (VKORC1 escape code = 3)
    const badEsc = new Uint8Array([0, wire[1]!, wire[2]!, wire[3]!, wire[4]!, 3, 3, 0x47, 0x2f, 0x47]);
    expect(decodeWireWasm(WASM_MOD, badEsc).status).toBe(ST.MALFORMED);

    // Invalid HLA diplotype code 3 (only 0, 1, 2=escape valid for 2-bit HLA)
    const hlaWire = encodePanel({
      patient: {},
      testDate: "2026-01-01",
      results: [{ gene: "HLA-B*57:01", diplotype: "negative" }],
    });
    const badHla = hlaWire.slice();
    badHla[5] = 3;
    expect(decodeWireWasm(WASM_MOD, badHla).status).toBe(ST.MALFORMED);
  });

  test("card-level 2-byte SHA-256 check detects single-bit flips & truncation before codec runs", async () => {
    const { card } = await packSha256Card(SAMPLES[0]!.panel, WASM_BYTES);
    expect(() => parse(card.subarray(0, card.length - 1))).toThrow();
    for (let i = 0; i < card.length; i += 7) {
      const flipped = card.slice();
      flipped[i]! ^= 0x01;
      expect(() => parse(flipped)).toThrow();
    }
  });

  test("shc_encode rejects malformed JSON, unknown fields, duplicate genes, empty results, bad dates", () => {
    const badInputs = [
      "{",
      "{}",
      JSON.stringify({ patient: {}, testDate: "2026-02-30", results: [{ gene: "CYP2C19", diplotype: "*1/*1" }] }),
      JSON.stringify({ patient: {}, testDate: "2026-01-01", results: [] }),
      JSON.stringify({ patient: {}, testDate: "2026-01-01", results: [{ gene: "CYP2C19", diplotype: "*1/*1" }, { gene: "CYP2C19", diplotype: "*2/*2" }] }),
      JSON.stringify({ patient: {}, testDate: "2026-01-01", results: [{ gene: "UNKNOWN_GENE", diplotype: "*1/*1" }] }),
      JSON.stringify({ patient: {}, testDate: "2026-01-01", extraField: "nope", results: [{ gene: "CYP2C19", diplotype: "*1/*1" }] }),
    ];
    for (const bad of badInputs) {
      expect(encodeModelWasm(WASM_MOD, bad).status).toBe(ST.MALFORMED);
    }
  });

  test("deterministic PRNG fuzzing (500 random wire inputs + 200 random JSON inputs): 0 traps", () => {
    let seed = 0x5eed1234;
    const nextByte = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return (seed >>> 24) & 0xff;
    };
    for (let i = 0; i < 500; i++) {
      const len = nextByte() % 80;
      const buf = new Uint8Array(len);
      for (let j = 0; j < len; j++) buf[j] = nextByte();
      const res = decodeWireWasm(WASM_MOD, buf);
      expect([ST.OK, ST.MALFORMED, ST.UNSUPPORTED, ST.LIMIT]).toContain(res.status);
    }
    for (let i = 0; i < 200; i++) {
      const len = nextByte() % 120;
      const buf = new Uint8Array(len);
      for (let j = 0; j < len; j++) buf[j] = nextByte();
      const res = callWasm(WASM_MOD, "shc_encode", buf);
      expect([ST.OK, ST.MALFORMED, ST.UNSUPPORTED, ST.LIMIT]).toContain(res.status);
    }
  });

  test("runCodec surfaces CodecError cleanly on bad wire input", async () => {
    await expect(runCodec(WASM_BYTES, new Uint8Array([0, 1, 2]))).rejects.toThrow(CodecError);
  });
});

describe("pgx-cpic size & expansion benchmarks", () => {
  test("prints exact benchmark table across all 4 showcase samples", async () => {
    const rows: Record<string, string | number>[] = [];
    for (const s of SAMPLES) {
      const wire = encodePanel(s.panel);
      const { bundle, outputBytes, milliseconds } = await runCodec(WASM_BYTES, wire);
      const fhirBytes = new TextEncoder().encode(JSON.stringify(bundle));
      const deflateBytes = deflateRawSync(fhirBytes, { level: 9 }).length;
      const shaCard = pack({ codec: { sha256: WASM_HASH }, input: wire });
      const regCard = pack({ codec: { id: 1 }, input: wire });
      const qrSha = toQr(shaCard, { ecLevel: "L", maxVersion: 40 });
      const qrReg = toQr(regCard, { ecLevel: "L", maxVersion: 40 });
      const alerts = bundle.entry.filter((e: any) => e.resource.resourceType === "DetectedIssue").length;

      rows.push({
        sample: s.id,
        genes: s.panel.results.length,
        alerts,
        fhirJSON: outputBytes,
        deflate9: deflateBytes,
        wireBytes: wire.length,
        sha256Card: shaCard.length,
        qrVerL: `V${qrSha.version}-L`,
        regCard: regCard.length,
        regQrL: `V${qrReg.version}-L`,
        expansionVsCard: `${Math.round(outputBytes / shaCard.length)}x`,
        expansionVsWire: `${Math.round(outputBytes / wire.length)}x`,
        decodeMs: Number(milliseconds.toFixed(2)),
      });

      expect(outputBytes).toBe(fhirBytes.length);
      expect(shaCard.length).toBeLessThan(deflateBytes);
    }

    console.log(`\npgx-cpic.wasm: ${WASM_BYTES.length} bytes | SHA-256: ${WASM_SHA256}`);
    console.table(rows);
  });
});
