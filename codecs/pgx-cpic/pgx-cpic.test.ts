import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { deflateRawSync } from "node:zlib";
import { pack, parse } from "../../src/card.ts";
import { callCodecExport, CodecError, encodeCodec, hex, readCodecInfo, runCodec, sha256 } from "../../src/host.ts";
import { fromQrText, toQr, toQrText } from "../../src/transport.ts";
import { auditWasm } from "../../src/wasm-audit.ts";
import { checkSpecRetiredTerms } from "../../site/shared/terms.ts";
import type { PgxPanel } from "./model.d.ts";
import { canonicalizePanel, CPIC_PROVENANCE_TAG, CPIC_SNAPSHOT_LABEL, extractPanelFromBundle, GENE_SPECS } from "./model.ts";

const ST = { OK: 0, MALFORMED: 1, UNSUPPORTED: 2, LIMIT: 3 } as const;
const WASM_BYTES = new Uint8Array(await Bun.file(new URL("./pgx-cpic.wasm", import.meta.url)).arrayBuffer());
const WASM_MOD = await WebAssembly.compile(WASM_BYTES);
const WASM_HASH = await sha256(WASM_BYTES);
const WASM_SHA256 = hex(WASM_HASH);

const callWasm = (fn: "shc_encode" | "shc_decode", input: Uint8Array | string) =>
  callCodecExport(WASM_MOD, fn, input);
const encodeModelWasm = (panel: PgxPanel | string) =>
  callCodecExport(WASM_MOD, "shc_encode", typeof panel === "string" ? panel : JSON.stringify(panel));
const decodeWireWasm = (wire: Uint8Array) => callCodecExport(WASM_MOD, "shc_decode", wire);

async function packSha256Card(panel: PgxPanel) {
  const { bytes: wire } = await encodeCodec(WASM_MOD, panel);
  const card = pack({ codec: { sha256: WASM_HASH }, input: wire });
  const qrText = toQrText(card);
  const qr = toQr(card, { ecLevel: "L", maxVersion: 40 });
  return { wire, card, qrText, qrVersionL: qr.version, sha256Hex: WASM_SHA256 };
}

async function decodeSha256Card(cardOrQrText: Uint8Array | string) {
  const cardBytes = typeof cardOrQrText === "string" ? fromQrText(cardOrQrText) : cardOrQrText;
  const parsed = parse(cardBytes);
  if (!("sha256" in parsed.codec)) throw new Error("expected a SHA-256 extension card (codec ref 0x00 || sha256)");
  const actualHex = hex(parsed.codec.sha256);
  if (actualHex !== WASM_SHA256) throw new Error(`codec SHA-256 mismatch: card=${actualHex}, wasm=${WASM_SHA256}`);
  return runCodec(WASM_MOD, parsed.input);
}

const SAMPLE_IDS = [
  "high-risk-multi",
  "cardio-warfarin",
  "oncology-immuno",
  "all-normal-14",
] as const;

const SAMPLES: { id: (typeof SAMPLE_IDS)[number]; panel: PgxPanel }[] = await Promise.all(
  SAMPLE_IDS.map(async (id) => ({
    id,
    panel: (await Bun.file(new URL(`./examples/${id}.model.json`, import.meta.url)).json()) as PgxPanel,
  })),
);

const HYBRID_SAMPLE: { id: "high-risk-hybrid-shl"; panel: PgxPanel } = {
  id: "high-risk-hybrid-shl",
  panel: (await Bun.file(new URL("./examples/high-risk-hybrid-shl.model.json", import.meta.url)).json()) as PgxPanel,
};

const encodePanelWasm = async (panel: PgxPanel): Promise<Uint8Array> =>
  (await encodeCodec(WASM_MOD, panel)).bytes;

describe("pgx-cpic WASM static audit & ABI v0.2 compliance", () => {
  test("auditWasm reports 0 violations, 0 imports, integer-only ops, declared max memory 256 pages", () => {
    const res = auditWasm(WASM_BYTES);
    expect(res.violations).toEqual([]);
    expect(res.memoryMaxPages).toBe(256);
    expect(WebAssembly.Module.imports(WASM_MOD)).toEqual([]);
    const exports = WebAssembly.Module.exports(WASM_MOD).map((e) => e.name).sort();
    expect(exports).toEqual(["memory", "shc_alloc", "shc_decode", "shc_encode", "shc_info"]);
  });

  test("shc_info() returns exact CODEC-ABI v0.2 metadata from static .rodata", async () => {
    const info = await readCodecInfo(WASM_MOD);
    expect(info).toEqual({
      abi: "0.2",
      name: "pgx-cpic",
      version: "1.1.0",
      fhirVersion: "4.0.1",
      bundleType: "collection",
      canonical: true,
      profileHints: ["http://hl7.org/fhir/uv/genomics-reporting/StructureDefinition/genomics-report"],
      maxMemoryPages: 256,
      hasEncode: true,
    });
  });

  test("shc_alloc(0) returns a valid non-zero pointer", () => {
    const inst = new WebAssembly.Instance(WASM_MOD, {});
    const alloc = inst.exports.shc_alloc as (len: number) => number;
    expect(alloc(0) >>> 0).toBeGreaterThan(0);
  });
});

describe("pgx-cpic 4 clinical showcase samples: SHA-256 card round-trip & CPIC expansion", () => {
  for (const sample of SAMPLES) {
    test(`${sample.id}: 100% lossless pooled SHA-256 FHIR round-trip`, async () => {
      // WASM shc_encode produces canonical pooled wire bytes
      const wasmEnc = await encodeModelWasm(sample.panel);
      expect(wasmEnc.status).toBe(ST.OK);
      const wire = wasmEnc.bytes;

      // SHA-256 extension card framing: pack -> QR text -> fromQrText -> parse -> runCodec
      const packed = await packSha256Card(sample.panel);
      expect(packed.card[0]).toBe(0x00); // unregistered SHA-256 codec reference
      expect(hex(packed.card.subarray(1, 33))).toBe(WASM_SHA256);
      expect(packed.qrVersionL).toBeLessThanOrEqual(7); // tiny QR code!

      const decodedFromQr = await decodeSha256Card(packed.qrText);
      expect(decodedFromQr.shlink).toBeUndefined();
      expect(decodedFromQr.text.startsWith('{"resourceType":"Bundle"')).toBe(true);
      const bundle = decodedFromQr.bundle;
      expect(bundle.resourceType).toBe("Bundle");
      expect(bundle.type).toBe("collection");

      // Deterministic byte-for-byte output across independent runs
      const run2 = await runCodec(WASM_MOD, wire);
      expect(JSON.stringify(run2.bundle)).toBe(JSON.stringify(bundle));

      // 100% lossless extraction of patient, lab, testDate, and every gene/diplotype
      const extracted = extractPanelFromBundle(bundle);
      expect(extracted).toEqual(canonicalizePanel(sample.panel));

      // Re-encoding extracted model produces identical wire bytes (canonicality)
      expect((await encodeModelWasm(extracted)).bytes).toEqual(wire);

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
      // Verify Derived-Artifact Provenance on synthesized phenotype Observations (53040-2),
      // while leaving recorded genotype Observations (84413-4) without codec-derived tags
      const genoObs = entries
        .map((e: any) => e.resource)
        .filter((r: any) => r.resourceType === "Observation" && r.code.coding[0].code === "84413-4");
      const phenoObs = entries
        .map((e: any) => e.resource)
        .filter((r: any) => r.resourceType === "Observation" && r.code.coding[0].code === "53040-2");
      expect(genoObs.length).toBe(sample.panel.results.length);
      expect(phenoObs.length).toBe(sample.panel.results.length);
      for (const g of genoObs) {
        expect(g.meta).toBeUndefined();
      }
      for (const ph of phenoObs) {
        expect(ph.meta?.tag).toEqual([CPIC_PROVENANCE_TAG]);
      }

      // Every DetectedIssue has derived-artifact provenance + CPIC snapshot version and valid evidence refs
      const issues = entries.filter((e: any) => e.resource.resourceType === "DetectedIssue").map((e: any) => e.resource);
      for (const di of issues) {
        expect(di.meta?.tag).toEqual([CPIC_PROVENANCE_TAG]);
        expect(di.detail).toContain(CPIC_SNAPSHOT_LABEL);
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
    const { bundle } = await runCodec(WASM_MOD, await encodePanelWasm(sample.panel));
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
    const { bundle } = await runCodec(WASM_MOD, await encodePanelWasm(sample.panel));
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
    const { bundle } = await runCodec(WASM_MOD, await encodePanelWasm(sample.panel));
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
    const { bundle } = await runCodec(WASM_MOD, await encodePanelWasm(sample.panel));
    const resources = bundle.entry.map((e: any) => e.resource);
    const obs = resources.filter((r: any) => r.resourceType === "Observation");
    const issues = resources.filter((r: any) => r.resourceType === "DetectedIssue");
    expect(obs.length).toBe(28); // 14 genotype + 14 phenotype
    expect(issues.length).toBe(0);
    const report = resources.find((r: any) => r.resourceType === "DiagnosticReport");
    expect(report.conclusion).toContain("14 CPIC pharmacogenes analyzed; 0 actionable CPIC drug-gene alerts");
  });
});

describe("pgx-cpic 1A embedded shlink hybrid showcase & canonicality", () => {
  test("high-risk-hybrid-shl.model.json: 14-gene high-risk + embedded SHLink round-trips in 1A envelope", async () => {
    const wasmEnc = await encodeModelWasm(HYBRID_SAMPLE.panel);
    expect(wasmEnc.status).toBe(ST.OK);
    const wire = wasmEnc.bytes;

    const packed = await packSha256Card(HYBRID_SAMPLE.panel);
    expect(packed.card[0]).toBe(0x00);
    expect(packed.qrVersionL).toBeLessThanOrEqual(12);

    const decoded = await decodeSha256Card(packed.qrText);
    expect(decoded.text.startsWith('{"bundle":{"resourceType":"Bundle"')).toBe(true);
    expect(decoded.shlink).toEqual(HYBRID_SAMPLE.panel.shlink);
    expect(decoded.bundle.resourceType).toBe("Bundle");
    expect(decoded.info?.abi).toBe("0.2");

    // 100% lossless round-trip extraction of panel + shlink from 1A envelope
    const rawEnvelope = JSON.parse(decoded.text);
    const extracted = extractPanelFromBundle(rawEnvelope);
    expect(extracted).toEqual(canonicalizePanel(HYBRID_SAMPLE.panel));
    expect((await encodeModelWasm(extracted)).bytes).toEqual(wire);

    // Verify all 14 genes, phenotype provenance tags, and high-risk CPIC alerts with snapshot version
    const resources = decoded.bundle.entry.map((e: any) => e.resource);
    const phenos = resources.filter((r: any) => r.resourceType === "Observation" && r.code.coding[0].code === "53040-2");
    const issues = resources.filter((r: any) => r.resourceType === "DetectedIssue");
    expect(phenos.length).toBe(14);
    expect(issues.length).toBeGreaterThanOrEqual(20);
    for (const ph of phenos) expect(ph.meta?.tag).toEqual([CPIC_PROVENANCE_TAG]);
    for (const di of issues) {
      expect(di.meta?.tag).toEqual([CPIC_PROVENANCE_TAG]);
      expect(di.detail).toContain(CPIC_SNAPSHOT_LABEL);
    }
  });

  test("shlink supports minimal {url, key}, custom flag, and non-https/non-43-char fallback keys canonically", async () => {
    const panel: PgxPanel = {
      patient: {},
      testDate: "2026-04-12",
      results: [{ gene: "CYP2C19", diplotype: "*2/*2" }],
      shlink: {
        url: "http://localhost:8080/shl/demo",
        key: "custom-non-b64url-test-key",
        flag: "LPX",
      },
    };
    const wasmEnc = await encodeModelWasm(panel);
    expect(wasmEnc.status).toBe(ST.OK);
    const wire = wasmEnc.bytes;

    const run = await runCodec(WASM_MOD, wire);
    expect(run.shlink).toEqual(panel.shlink);
    expect(extractPanelFromBundle(JSON.parse(run.text))).toEqual(panel);
    expect((await encodeModelWasm(extractPanelFromBundle(JSON.parse(run.text)))).bytes).toEqual(wire);
  });

  test("shlink rejects malformed JSON & non-canonical wire encodings cleanly", async () => {
    const base = { patient: {}, testDate: "2026-04-12", results: [{ gene: "CYP2C19", diplotype: "*1/*1" }] };
    const badJson = [
      JSON.stringify({ ...base, shlink: {} }),
      JSON.stringify({ ...base, shlink: { url: "https://example.org/a" } }),
      JSON.stringify({ ...base, shlink: { key: "abc" } }),
      JSON.stringify({ ...base, shlink: { url: "https://example.org/a", key: "abc", exp: -1 } }),
      JSON.stringify({ ...base, shlink: { url: "https://example.org/a", key: "abc", exp: 1.5 } }),
      JSON.stringify({ ...base, shlink: { url: "https://example.org/a", key: "abc", unknown: "x" } }),
    ];
    for (const s of badJson) {
      expect((await encodeModelWasm(s)).status).toBe(ST.MALFORMED);
    }

    // Helper: bare has [header=0x00, empty_pool=0x00, ...structured]
    const bare = await encodePanelWasm(base as PgxPanel);
    const enc = new TextEncoder();
    const rawPool = (...strs: string[]) => {
      const parts: number[] = [];
      for (const s of strs) {
        parts.push(...enc.encode(s), 0);
      }
      return [parts.length, ...parts]; // MODE_RAW (0 << 6 | len)
    };

    // Construct non-canonical wire: https:// without SHL_FLAG_HTTPS bit set
    const nonCanonHttps = new Uint8Array([
      bare[0]! | 0x10,
      ...rawPool("https://a.example"),
      ...bare.subarray(2),
      0x00, // sflags: no HTTPS flag
      3,
      ...enc.encode("key"),
    ]);
    expect((await decodeWireWasm(nonCanonHttps)).status).toBe(ST.MALFORMED);

    // Non-canonical wire: 43-char canonical base64url key stored without SHL_FLAG_RAW_KEY32 bit
    const b64Key = "cGd4LWNwaWMtMjAyNi1zaGwtbWwtZHNhLTY1LWtleSE";
    const nonCanonKey = new Uint8Array([
      bare[0]! | 0x10,
      ...rawPool("a.example"),
      ...bare.subarray(2),
      0x10, // HTTPS set, RAW_KEY32 clear
      43,
      ...enc.encode(b64Key),
    ]);
    expect((await decodeWireWasm(nonCanonKey)).status).toBe(ST.MALFORMED);

    // Reserved sflags bit 7 set
    const badSflags = new Uint8Array([
      bare[0]! | 0x10,
      ...rawPool("a.example"),
      ...bare.subarray(2),
      0x80,
      3,
      ...enc.encode("key"),
    ]);
    expect((await decodeWireWasm(badSflags)).status).toBe(ST.MALFORMED);

    // Non-canonical custom flag duplicating common flag "L"
    const nonCanonFlag = new Uint8Array([
      bare[0]! | 0x10,
      ...rawPool("a.example", "L"),
      ...bare.subarray(2),
      0x10 | 0x02 | 0x60, // HTTPS + FLAG + kind=3 (custom)
      3,
      ...enc.encode("key"),
    ]);
    expect((await decodeWireWasm(nonCanonFlag)).status).toBe(ST.MALFORMED);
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
        const wasmEnc = await encodeModelWasm(panel);
        expect(wasmEnc.status).toBe(ST.OK);
        const wire = wasmEnc.bytes;

        const { bundle } = await runCodec(WASM_MOD, wire);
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
    const encRes = await encodeModelWasm(panel);
    expect(encRes.status).toBe(ST.OK);

    const { bundle } = await runCodec(WASM_MOD, encRes.bytes);
    expect(extractPanelFromBundle(bundle)).toEqual(canonicalizePanel(panel));

    const resources = bundle.entry.map((e: any) => e.resource);
    const cyp2d6Pheno = resources.find((r: any) => r.resourceType === "Observation" && r.id === "pheno-cyp2d6");
    expect(cyp2d6Pheno.valueCodeableConcept.text).toBe("Indeterminate");

    const highDrugs = resources
      .filter((r: any) => r.resourceType === "DetectedIssue" && r.severity === "high")
      .map((r: any) => r.evidence[0].code[1].text);
    expect(highDrugs).toEqual(["allopurinol", "carbamazepine", "oxcarbazepine", "rasburicase", "primaquine"]);
  });

  test("input results order is canonicalized to identical bytes", async () => {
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
    expect((await encodeModelWasm(a)).bytes).toEqual((await encodeModelWasm(b)).bytes);
  });

  test("custom CodeableConcept genes (HLA-A*31:01, CYP2B6, RYR1, text-only MT-RNR1) round-trip losslessly with LOINC 48018-6 & Indeterminate phenotype (0 alerts)", async () => {
    // 1. Mixed built-in + custom genes
    const mixed: PgxPanel = {
      patient: { family: "Sato", given: ["Kenji"], birthDate: "1981-04-22" },
      lab: { name: "Expanded CPIC Genomics Lab" },
      testDate: "2026-05-10",
      results: [
        { gene: "CYP2C19", diplotype: "*2/*2" },
        {
          gene: {
            coding: [{ system: "http://www.genenames.org/geneId", code: "HGNC:4931", display: "HLA-A" }],
            text: "HLA-A*31:01",
          },
          diplotype: "positive",
        },
        {
          gene: {
            coding: [{ system: "http://www.genenames.org/geneId", code: "HGNC:2615", display: "CYP2B6" }],
            text: "CYP2B6",
          },
          diplotype: "*6/*6",
        },
        {
          gene: {
            coding: [{ system: "http://www.genenames.org/geneId", code: "HGNC:10483", display: "RYR1" }],
          },
          diplotype: "c.1840C>T heterozygous",
        },
        {
          gene: { text: "MT-RNR1" },
          diplotype: "m.1555A>G",
        },
      ],
    };

    const encMixed = await encodeModelWasm(mixed);
    expect(encMixed.status).toBe(ST.OK);
    const { bundle } = await runCodec(WASM_MOD, encMixed.bytes);

    // Exact lossless extraction & canonical re-encode
    const extracted = extractPanelFromBundle(bundle);
    expect(extracted).toEqual(canonicalizePanel(mixed));
    expect((await encodeModelWasm(extracted)).bytes).toEqual(encMixed.bytes);

    const resources = bundle.entry.map((e: any) => e.resource);
    const report = resources.find((r: any) => r.resourceType === "DiagnosticReport");
    expect(report.result.length).toBe(5 * 2);
    expect(report.conclusion).toContain("5 CPIC pharmacogenes analyzed");

    // Verify custom genotype & phenotype observations emit exact LOINC 48018-6 CodeableConcept and Indeterminate phenotype
    for (let idx = 1; idx <= 4; idx++) {
      const geno = resources.find((r: any) => r.resourceType === "Observation" && r.id === `geno-custom-${idx}`);
      const pheno = resources.find((r: any) => r.resourceType === "Observation" && r.id === `pheno-custom-${idx}`);
      expect(geno).toBeDefined();
      expect(pheno).toBeDefined();
      expect(geno.meta).toBeUndefined();
      expect(pheno.meta?.tag).toEqual([CPIC_PROVENANCE_TAG]);
      expect(geno.component[0].code.coding[0].code).toBe("48018-6");
      expect(geno.component[0].valueCodeableConcept).toEqual(mixed.results[idx]!.gene);
      expect(geno.valueCodeableConcept).toEqual({ text: mixed.results[idx]!.diplotype });
      expect(pheno.component[0].valueCodeableConcept).toEqual(mixed.results[idx]!.gene);
      expect(pheno.valueCodeableConcept.coding[0].code).toBe("LA11884-6");
      expect(pheno.valueCodeableConcept.text).toBe("Indeterminate");
      expect(pheno.interpretation[0].coding[0].code).toBe("IND");
    }

    // Only built-in CYP2C19 *2/*2 produces CPIC alerts (6 alerts); custom genes emit 0 alerts
    const issues = resources.filter((r: any) => r.resourceType === "DetectedIssue");
    expect(issues.length).toBe(6);

    // 2. Custom-genes-only panel (0 built-in genes, gene_mask == 0x8000)
    const customOnly: PgxPanel = {
      patient: {},
      testDate: "2026-05-10",
      results: [
        { gene: { text: "MT-RNR1" }, diplotype: "m.1555A>G" },
        {
          gene: {
            coding: [{ system: "http://www.genenames.org/geneId", code: "HGNC:4932", display: "HLA-B" }],
            text: "HLA-B*53:01",
          },
          diplotype: "positive",
        },
      ],
    };
    const encOnly = await encodeModelWasm(customOnly);
    expect(encOnly.status).toBe(ST.OK);
    const { bundle: bOnly } = await runCodec(WASM_MOD, encOnly.bytes);
    expect(extractPanelFromBundle(bOnly)).toEqual(customOnly);
    expect((await encodeModelWasm(extractPanelFromBundle(bOnly))).bytes).toEqual(encOnly.bytes);
    const issuesOnly = bOnly.entry.filter((e: any) => e.resource.resourceType === "DetectedIssue");
    expect(issuesOnly.length).toBe(0);
  });
});

describe("pgx-cpic negative, truncation, corruption & fuzz tests (0 WASM traps)", () => {
  test("truncated wire bytes return clean MALFORMED status", async () => {
    const valid = await encodePanelWasm(SAMPLES[0]!.panel);
    for (let len = 0; len < valid.length; len++) {
      const res = await decodeWireWasm(valid.subarray(0, len));
      expect(res.status).toBe(ST.MALFORMED);
    }
  });

  test("trailing byte rejected as MALFORMED", async () => {
    const valid = await encodePanelWasm(SAMPLES[0]!.panel);
    const extra = new Uint8Array(valid.length + 1);
    extra.set(valid);
    extra[valid.length] = 0x00;
    expect((await decodeWireWasm(extra)).status).toBe(ST.MALFORMED);
  });

  test("unsupported format version returns UNSUPPORTED (status 2)", async () => {
    const valid = await encodePanelWasm(SAMPLES[0]!.panel);
    const badVer = valid.slice();
    badVer[0] = (badVer[0]! & 0x1f) | 0x20; // version 1
    expect((await decodeWireWasm(badVer)).status).toBe(ST.UNSUPPORTED);
  });

  test("non-canonical padding bits, escape, extra pool string, and reserved pool mode", async () => {
    // 1 gene (VKORC1 = 2 bits), no strings -> [header=0, empty_pool=0, td0, td1, gm0, gm1, dip]
    const wire = await encodePanelWasm({
      patient: {},
      testDate: "2026-01-01",
      results: [{ gene: "VKORC1", diplotype: "G/G" }],
    });
    const badPad = wire.slice();
    badPad[6]! |= 0x80; // set high padding bit
    expect((await decodeWireWasm(badPad)).status).toBe(ST.MALFORMED);

    // Non-canonical escape duplicating built-in "G/G" (VKORC1 escape code = 3)
    const badEsc = new Uint8Array([0, 4, 0x47, 0x2f, 0x47, 0x00, wire[2]!, wire[3]!, wire[4]!, wire[5]!, 3]);
    expect((await decodeWireWasm(badEsc)).status).toBe(ST.MALFORMED);

    // Invalid HLA diplotype code 3 (only 0, 1, 2=escape valid for 2-bit HLA)
    const hlaWire = await encodePanelWasm({
      patient: {},
      testDate: "2026-01-01",
      results: [{ gene: "HLA-B*57:01", diplotype: "negative" }],
    });
    const badHla = hlaWire.slice();
    badHla[6] = 3;
    expect((await decodeWireWasm(badHla)).status).toBe(ST.MALFORMED);

    // Extra unconsumed string in pool -> MALFORMED
    const extraPool = new Uint8Array([0, 6, 0x65, 0x78, 0x74, 0x72, 0x61, 0x00, ...wire.subarray(2)]);
    expect((await decodeWireWasm(extraPool)).status).toBe(ST.MALFORMED);

    // Reserved pool mode 3 -> UNSUPPORTED
    const badPoolMode = new Uint8Array([0, (3 << 6) | 2, 0x61, 0x00, ...wire.subarray(2)]);
    expect((await decodeWireWasm(badPoolMode)).status).toBe(ST.UNSUPPORTED);
  });

  test("card-level 2-byte SHA-256 check detects single-bit flips & truncation before codec runs", async () => {
    const { card } = await packSha256Card(SAMPLES[0]!.panel);
    expect(() => parse(card.subarray(0, card.length - 1))).toThrow();
    for (let i = 0; i < card.length; i += 7) {
      const flipped = card.slice();
      flipped[i]! ^= 0x01;
      expect(() => parse(flipped)).toThrow();
    }
  });

  test("shc_encode rejects malformed JSON, unknown fields, duplicate genes, empty results, bad dates", async () => {
    const badInputs = [
      "{",
      "{}",
      JSON.stringify({ patient: {}, testDate: "2026-02-30", results: [{ gene: "CYP2C19", diplotype: "*1/*1" }] }),
      JSON.stringify({ patient: {}, testDate: "2026-01-01", results: [] }),
      JSON.stringify({ patient: {}, testDate: "2026-01-01", results: [{ gene: "CYP2C19", diplotype: "*1/*1" }, { gene: "CYP2C19", diplotype: "*2/*2" }] }),
      JSON.stringify({ patient: {}, testDate: "2026-01-01", results: [{ gene: "UNKNOWN_GENE", diplotype: "*1/*1" }] }),
      JSON.stringify({ patient: {}, testDate: "2026-01-01", results: [{ gene: {}, diplotype: "*1/*1" }] }),
      JSON.stringify({ patient: {}, testDate: "2026-01-01", results: [{ gene: { coding: [] }, diplotype: "*1/*1" }] }),
      JSON.stringify({ patient: {}, testDate: "2026-01-01", results: [{ gene: { coding: [{}] }, diplotype: "*1/*1" }] }),
      JSON.stringify({ patient: {}, testDate: "2026-01-01", results: [{ gene: { text: "CYP2C19" }, diplotype: "*1/*1" }] }),
      JSON.stringify({
        patient: {},
        testDate: "2026-01-01",
        results: [
          {
            gene: { coding: [{ system: "http://www.genenames.org/geneId", code: "HGNC:2621", display: "CYP2C19" }], text: "CYP2C19" },
            diplotype: "*1/*1",
          },
        ],
      }),
      JSON.stringify({
        patient: {},
        testDate: "2026-01-01",
        results: [
          { gene: { text: "MT-RNR1" }, diplotype: "m.1555A>G" },
          { gene: { text: "MT-RNR1" }, diplotype: "reference" },
        ],
      }),
      JSON.stringify({ patient: {}, testDate: "2026-01-01", extraField: "nope", results: [{ gene: "CYP2C19", diplotype: "*1/*1" }] }),
    ];
    for (const bad of badInputs) {
      expect((await encodeModelWasm(bad)).status).toBe(ST.MALFORMED);
    }
  });

  test("deterministic PRNG fuzzing (500 random wire inputs + 200 random JSON inputs): 0 traps", async () => {
    let seed = 0x5eed1234;
    const nextByte = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return (seed >>> 24) & 0xff;
    };
    for (let i = 0; i < 500; i++) {
      const len = nextByte() % 80;
      const buf = new Uint8Array(len);
      for (let j = 0; j < len; j++) buf[j] = nextByte();
      const res = await decodeWireWasm(buf);
      expect([ST.OK, ST.MALFORMED, ST.UNSUPPORTED, ST.LIMIT]).toContain(res.status);
    }
    for (let i = 0; i < 200; i++) {
      const len = nextByte() % 120;
      const buf = new Uint8Array(len);
      for (let j = 0; j < len; j++) buf[j] = nextByte();
      const res = await callWasm("shc_encode", buf);
      expect([ST.OK, ST.MALFORMED, ST.UNSUPPORTED, ST.LIMIT]).toContain(res.status);
    }
  });

  test("runCodec surfaces CodecError cleanly on bad wire input", async () => {
    await expect(runCodec(WASM_MOD, new Uint8Array([0, 1, 2]))).rejects.toThrow(CodecError);
  });

  test("0 retired terms across README.md, FORMAT.md, MAPPING.md, and model.d.ts", () => {
    for (const doc of ["README.md", "FORMAT.md", "MAPPING.md", "model.d.ts"]) {
      const text = readFileSync(new URL(`./${doc}`, import.meta.url), "utf8");
      expect(checkSpecRetiredTerms(text)).toEqual([]);
    }
  });
});

describe("pgx-cpic size & expansion benchmarks", () => {
  test("prints exact benchmark table across all 4 bare samples + 1A hybrid SHL sample", async () => {
    const rows: Record<string, string | number>[] = [];
    for (const s of [...SAMPLES, HYBRID_SAMPLE]) {
      const wire = await encodePanelWasm(s.panel);
      const { bundle, shlink, text, outputBytes, milliseconds } = await runCodec(WASM_MOD, wire);
      const rawBytes = new TextEncoder().encode(text);
      const deflateBytes = deflateRawSync(rawBytes, { level: 9 }).length;
      const shaCard = pack({ codec: { sha256: WASM_HASH }, input: wire });
      const regCard = pack({ codec: { id: 1 }, input: wire });
      const qrSha = toQr(shaCard, { ecLevel: "L", maxVersion: 40 });
      const qrReg = toQr(regCard, { ecLevel: "L", maxVersion: 40 });
      const alerts = bundle.entry.filter((e: any) => e.resource.resourceType === "DetectedIssue").length;

      rows.push({
        sample: s.id,
        genes: s.panel.results.length,
        alerts,
        shlink: shlink ? "1A" : "-",
        jsonBytes: outputBytes,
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

      expect(outputBytes).toBe(rawBytes.length);
      expect(shaCard.length).toBeLessThan(deflateBytes);
    }

    console.log(`\npgx-cpic.wasm: ${WASM_BYTES.length} bytes | SHA-256: ${WASM_SHA256}`);
    console.table(rows);
  });
});
