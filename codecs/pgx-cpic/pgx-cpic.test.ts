import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { deflateRawSync } from "node:zlib";
import { pack, parse } from "../../src/card.ts";
import { callCodecExport, CodecError, encodeCodec, hex, readCodecInfo, runCodec, sha256 } from "../../src/host.ts";
import { fromQrText, toQr, toQrText } from "../../src/transport.ts";
import { auditWasm } from "../../src/wasm-audit.ts";
import { checkSpecRetiredTerms } from "../../web/site/shared/terms.ts";
import type { Shc2PgxCpicCardContents } from "./model.d.ts";
import {
  buildPgxCard,
  canonicalizePanel,
  CPIC_PROVENANCE_TAG,
  CPIC_SNAPSHOT_LABEL,
  extractPanelFromBundle,
  GENE_SPECS,
  SHC2_PGX_PROFILES,
  type PgxPanel,
} from "./test-helpers.ts";

const ST = { OK: 0, MALFORMED: 1, UNSUPPORTED: 2, LIMIT: 3 };
const WASM_BYTES = new Uint8Array(await Bun.file(new URL("./pgx-cpic.wasm", import.meta.url)).arrayBuffer());
const WASM_MOD = await WebAssembly.compile(WASM_BYTES);
const WASM_HASH = await sha256(WASM_BYTES);
const WASM_SHA256 = hex(WASM_HASH);

const callWasm = (fn: "shc_encode" | "shc_decode", input: Uint8Array | string) =>
  callCodecExport(WASM_MOD, fn, input);
const encodeCardWasm = (card: Shc2PgxCpicCardContents | string) =>
  callCodecExport(WASM_MOD, "shc_encode", typeof card === "string" ? card : JSON.stringify(card));
const encodePanelWasm = async (panel: PgxPanel): Promise<Uint8Array> =>
  (await encodeCodec(WASM_MOD, buildPgxCard(panel))).bytes;
const decodeWireWasm = (wire: Uint8Array) => callCodecExport(WASM_MOD, "shc_decode", wire);

async function packSha256Card(card: Shc2PgxCpicCardContents) {
  const { bytes: wire } = await encodeCodec(WASM_MOD, card);
  const packed = pack({ codec: { sha256: WASM_HASH }, input: wire });
  const qrText = toQrText(packed);
  const qr = toQr(packed, { ecLevel: "L", maxVersion: 40 });
  return { wire, card: packed, qrText, qrVersionL: qr.version, sha256Hex: WASM_SHA256 };
}

async function decodeSha256Card(cardOrQrText: Uint8Array | string) {
  const cardBytes = typeof cardOrQrText === "string" ? fromQrText(cardOrQrText) : cardOrQrText;
  const parsed = parse(cardBytes);
  if (!("sha256" in parsed.codec)) throw new Error("expected a SHA-256 extension card (codec ref 0x00 || sha256)");
  const actualHex = hex(parsed.codec.sha256);
  if (actualHex !== WASM_SHA256) throw new Error(`codec SHA-256 mismatch: card=${actualHex}, wasm=${WASM_SHA256}`);
  return runCodec(WASM_MOD, parsed.input);
}

function getImplications(bundle: any): any[] {
  return bundle.entry
    .map((e: any) => e.resource)
    .filter(
      (r: any) =>
        r.resourceType === "Observation" &&
        r.code?.coding?.some((c: any) => c.code === "therapeutic-implication"),
    );
}

function impDrug(obs: any): string {
  const med = obs.component?.find((c: any) => c.code?.coding?.some((k: any) => k.code === "51963-7"));
  return String(med?.valueCodeableConcept?.text ?? "");
}

function impSeverity(obs: any): string {
  return String(obs.interpretation?.[0]?.text ?? "");
}

function impDetailText(obs: any): string {
  const tc = obs.component?.find((c: any) => c.code?.coding?.some((k: any) => k.code === "therapeutic-implication"));
  return String(tc?.valueCodeableConcept?.text ?? "");
}

function impRecommendation(obs: any): string {
  const cc = obs.component?.find((c: any) => c.code?.coding?.some((k: any) => k.code === "conclusion-string"));
  return String(cc?.valueString ?? "");
}

const SAMPLE_IDS = [
  "high-risk-multi",
  "cardio-warfarin",
  "oncology-immuno",
  "all-normal-14",
] as const;

const SAMPLES: { id: (typeof SAMPLE_IDS)[number]; card: Shc2PgxCpicCardContents; panel: PgxPanel }[] =
  await Promise.all(
    SAMPLE_IDS.map(async (id) => {
      const card = (await Bun.file(new URL(`./examples/${id}.json`, import.meta.url)).json()) as Shc2PgxCpicCardContents;
      return { id, card, panel: extractPanelFromBundle(card) };
    }),
  );

const HYBRID_CARD = (await Bun.file(
  new URL("./examples/high-risk-hybrid-shl.json", import.meta.url),
).json()) as Shc2PgxCpicCardContents;
const HYBRID_SAMPLE = {
  id: "high-risk-hybrid-shl" as const,
  card: HYBRID_CARD,
  panel: extractPanelFromBundle(HYBRID_CARD),
};

describe("pgx-cpic v3 WASM static audit & ABI v0.2 compliance", () => {
  test("auditWasm reports 0 violations, 0 imports, integer-only ops, host-policy bounded memory", () => {
    const res = auditWasm(WASM_BYTES, { mode: "codec", maxMemoryPages: 1024 });
    expect(res.violations).toEqual([]);
    expect(res.memoryMaxPages).toBeUndefined();
    expect(WebAssembly.Module.imports(WASM_MOD)).toEqual([]);
    const exports = WebAssembly.Module.exports(WASM_MOD).map((e) => e.name).sort();
    expect(exports).toEqual(["memory", "shc_alloc", "shc_decode", "shc_encode", "shc_info"]);
    const latin1 = new TextDecoder("latin1").decode(WASM_BYTES);
    expect(latin1).not.toContain("/home/");
    expect(latin1).not.toContain("/Users/");
  });

  test("shc_info() returns exact CODEC-ABI v0.2 v3 metadata from static .rodata", async () => {
    const info = await readCodecInfo(WASM_MOD);
    expect(info).toEqual({
      abi: "0.2",
      name: "pgx-cpic",
      version: "3.0.0",
      fhirVersion: "4.0.1",
      bundleType: "collection",
      canonical: false,
      preserveOriginalIds: true,
      profileHints: [
        SHC2_PGX_PROFILES.bundle,
        "http://hl7.org/fhir/uv/genomics-reporting/StructureDefinition/genomic-report",
        "http://hl7.org/fhir/uv/genomics-reporting/StructureDefinition/genotype",
        "http://hl7.org/fhir/uv/genomics-reporting/StructureDefinition/therapeutic-implication",
      ],
      maxMemoryPages: 1024,
      hasEncode: true,
    });
  });

  test("shc_alloc(0) returns a valid non-zero pointer", () => {
    const inst = new WebAssembly.Instance(WASM_MOD, {});
    const alloc = inst.exports.shc_alloc as (len: number) => number;
    expect(alloc(0) >>> 0).toBeGreaterThan(0);
  });
});

describe("pgx-cpic 4 clinical showcase samples: Full FHIR Lockdown round-trip & Genomics Reporting 3.0.0 expansion", () => {
  for (const sample of SAMPLES) {
    test(`${sample.id}: lossless SHA-256 FHIR round-trip, bit-for-bit idempotence, and primary-only equivalence`, async () => {
      // 1. Direct encode of full hydrated FHIR card contents
      const wasmEnc = await encodeCardWasm(sample.card);
      expect(wasmEnc.status).toBe(ST.OK);
      const wire = wasmEnc.bytes;

      // 2. Primary-only FHIR Bundle (omitting derived phenotypes/implications) encodes to IDENTICAL wire bytes
      const primaryEnc = await encodeCardWasm(buildPgxCard(sample.panel));
      expect(primaryEnc.status).toBe(ST.OK);
      expect(primaryEnc.bytes).toEqual(wire);

      // 3. SHA-256 extension card framing: pack -> QR text -> fromQrText -> parse -> runCodec
      const packed = await packSha256Card(sample.card);
      expect(packed.card[0]).toBe(0x00);
      expect(hex(packed.card.subarray(1, 33))).toBe(WASM_SHA256);
      expect(packed.qrVersionL).toBeLessThanOrEqual(8);

      const decodedFromQr = await decodeSha256Card(packed.qrText);
      expect(decodedFromQr.shlink).toBeUndefined();
      expect(decodedFromQr.text.startsWith('{"bundle":{"resourceType":"Bundle"')).toBe(true);
      const bundle = decodedFromQr.bundle;
      expect(bundle.resourceType).toBe("Bundle");
      expect(bundle.type).toBe("collection");
      expect(bundle.meta?.profile).toEqual([SHC2_PGX_PROFILES.bundle]);

      // 4. Bit-for-bit idempotence: shc_encode(shc_decode(wire)) === wire
      const reEnc = await encodeCardWasm(decodedFromQr.text);
      expect(reEnc.status).toBe(ST.OK);
      expect(reEnc.bytes).toEqual(wire);

      // 5. Deterministic byte-for-byte output across independent runs
      const run2 = await runCodec(WASM_MOD, wire);
      expect(run2.text).toBe(decodedFromQr.text);

      // 6. 100% lossless extraction of patient, lab, testDate, and every gene/diplotype
      const extracted = extractPanelFromBundle(JSON.parse(decodedFromQr.text));
      expect(extracted).toEqual(canonicalizePanel(sample.panel));

      // 7. Verify FHIR R4 Genomics Reporting 3.0.0 structure
      const entries = bundle.entry;
      expect(entries[0].fullUrl).toBe("resource:0");
      expect(entries[0].resource.resourceType).toBe("Patient");
      expect(entries[0].resource.id).toBe("0");
      expect(entries[0].resource.meta?.profile).toEqual([SHC2_PGX_PROFILES.patient]);

      const reportEntry = entries.find((e: any) => e.resource.resourceType === "DiagnosticReport");
      expect(reportEntry).toBeDefined();
      expect(reportEntry.resource.id).toBe("pgx-report");
      expect(reportEntry.resource.meta?.profile).toEqual([SHC2_PGX_PROFILES.genomicReport]);
      expect(reportEntry.resource.code.coding[0].code).toBe("51969-4");
      expect(reportEntry.resource.effectiveDateTime).toBe(sample.panel.testDate);

      const genoObs = entries
        .map((e: any) => e.resource)
        .filter((r: any) => r.resourceType === "Observation" && r.code.coding[0].code === "84413-4");
      const phenoObs = entries
        .map((e: any) => e.resource)
        .filter((r: any) => r.resourceType === "Observation" && r.code.coding[0].code === "53040-2");
      const imps = getImplications(bundle);
      const issues = entries.filter((e: any) => e.resource.resourceType === "DetectedIssue");

      expect(issues.length).toBe(0); // DetectedIssue completely replaced by therapeutic-implication!
      expect(genoObs.length).toBe(sample.panel.results.length);
      expect(phenoObs.length).toBe(sample.panel.results.length);
      expect(reportEntry.resource.result.length).toBe(genoObs.length + phenoObs.length + imps.length);

      const urlSet = new Set(entries.map((e: any) => e.fullUrl));
      for (const ref of reportEntry.resource.result) {
        expect(urlSet.has(ref.reference)).toBe(true);
      }

      for (const g of genoObs) {
        expect(g.meta?.profile).toEqual([SHC2_PGX_PROFILES.genotype]);
        expect(g.meta?.tag).toBeUndefined();
      }
      for (const ph of phenoObs) {
        expect(ph.meta?.profile).toEqual([SHC2_PGX_PROFILES.phenotype]);
        expect(ph.meta?.tag).toEqual([CPIC_PROVENANCE_TAG]);
      }
      for (const imp of imps) {
        expect(imp.meta?.profile).toEqual([SHC2_PGX_PROFILES.therapeuticImplication]);
        expect(imp.meta?.tag).toEqual([CPIC_PROVENANCE_TAG]);
        expect(imp.status).toBe("final");
        expect(imp.valueCodeableConcept).toBeUndefined();
        expect(["high", "moderate", "low"]).toContain(impSeverity(imp));
        expect(imp.subject.reference).toBe("resource:0");
        expect(imp.derivedFrom.length).toBe(1);
        expect(urlSet.has(imp.derivedFrom[0].reference)).toBe(true);
        expect(imp.note[0].text).toContain(CPIC_SNAPSHOT_LABEL);
        expect(imp.component.length).toBe(3);
      }
    });
  }

  test("high-risk-multi expands exact expected CPIC phenotypes & therapeutic implications", async () => {
    const sample = SAMPLES.find((s) => s.id === "high-risk-multi")!;
    const { bundle } = await runCodec(WASM_MOD, (await encodeCardWasm(sample.card)).bytes);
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

    const imps = getImplications(bundle);
    const highDrugs = imps.filter((i) => impSeverity(i) === "high").map(impDrug);
    expect(highDrugs).toContain("clopidogrel");
    expect(highDrugs).toContain("codeine");
    expect(highDrugs).toContain("tramadol");
    expect(highDrugs).toContain("tamoxifen");
    expect(highDrugs).toContain("amitriptyline");
    expect(highDrugs).toContain("simvastatin");
    expect(highDrugs).toContain("fluorouracil");
    expect(highDrugs).toContain("capecitabine");
    expect(highDrugs).toContain("abacavir");
    expect(imps.length).toBeGreaterThanOrEqual(15);
  });

  test("cardio-warfarin expands CYP2C19 Rapid, CYP2C9 Intermediate, VKORC1 High Sensitivity, SLCO1B1 Decreased", async () => {
    const sample = SAMPLES.find((s) => s.id === "cardio-warfarin")!;
    const { bundle } = await runCodec(WASM_MOD, (await encodeCardWasm(sample.card)).bytes);
    const imps = getImplications(bundle);

    const warfarinImps = imps.filter((i) => impDrug(i) === "warfarin");
    expect(warfarinImps.length).toBe(2);
    expect(warfarinImps.some((w) => impSeverity(w) === "high" && impDetailText(w).includes("VKORC1 A/A"))).toBe(true);
    expect(imps.some((i) => impDrug(i) === "voriconazole")).toBe(true);
    expect(imps.some((i) => impDrug(i) === "simvastatin")).toBe(true);
  });

  test("oncology-immuno expands DPYD AVOID 5-FU/capecitabine, TPMT/NUDT15 thiopurines, UGT1A1 irinotecan, CYP3A5 tacrolimus", async () => {
    const sample = SAMPLES.find((s) => s.id === "oncology-immuno")!;
    const { bundle } = await runCodec(WASM_MOD, (await encodeCardWasm(sample.card)).bytes);
    const imps = getImplications(bundle);

    const byDrug = (drug: string) => imps.filter((i) => impDrug(i) === drug);
    expect(impSeverity(byDrug("fluorouracil")[0])).toBe("high");
    expect(impRecommendation(byDrug("fluorouracil")[0])).toContain("AVOID fluorouracil");
    expect(impSeverity(byDrug("capecitabine")[0])).toBe("high");
    expect(byDrug("azathioprine").length).toBe(2);
    expect(impSeverity(byDrug("irinotecan")[0])).toBe("high");
    expect(impSeverity(byDrug("tacrolimus")[0])).toBe("moderate");
    expect(impRecommendation(byDrug("tacrolimus")[0])).toContain("1.5 to 2 times");
  });

  test("all-normal-14 expands all 14 genes with 0 therapeutic-implication Observations", async () => {
    const sample = SAMPLES.find((s) => s.id === "all-normal-14")!;
    const { bundle } = await runCodec(WASM_MOD, (await encodeCardWasm(sample.card)).bytes);
    const resources = bundle.entry.map((e: any) => e.resource);
    const obs = resources.filter((r: any) => r.resourceType === "Observation");
    const imps = getImplications(bundle);
    expect(obs.length).toBe(28); // 14 genotype + 14 phenotype
    expect(imps.length).toBe(0);
    const report = resources.find((r: any) => r.resourceType === "DiagnosticReport");
    expect(report.conclusion).toContain("14 CPIC pharmacogenes analyzed; 0 actionable CPIC drug-gene therapeutic implications");
  });
});

describe("pgx-cpic summary-with-link (shlink) & canonicality", () => {
  test("high-risk-hybrid-shl.json: 14-gene high-risk + embedded SHLink round-trips bit-for-bit", async () => {
    const wasmEnc = await encodeCardWasm(HYBRID_SAMPLE.card);
    expect(wasmEnc.status).toBe(ST.OK);
    const wire = wasmEnc.bytes;

    const packed = await packSha256Card(HYBRID_SAMPLE.card);
    expect(packed.card[0]).toBe(0x00);
    expect(packed.qrVersionL).toBeLessThanOrEqual(11);

    const decoded = await decodeSha256Card(packed.qrText);
    expect(decoded.text.startsWith('{"bundle":{"resourceType":"Bundle"')).toBe(true);
    expect(decoded.shlink).toEqual(HYBRID_SAMPLE.panel.shlink);
    expect(decoded.bundle.resourceType).toBe("Bundle");
    expect(decoded.info?.abi).toBe("0.2");

    const reEnc = await encodeCardWasm(decoded.text);
    expect(reEnc.status).toBe(ST.OK);
    expect(reEnc.bytes).toEqual(wire);

    const resources = decoded.bundle.entry.map((e: any) => e.resource);
    const phenos = resources.filter((r: any) => r.resourceType === "Observation" && r.code.coding[0].code === "53040-2");
    const imps = getImplications(decoded.bundle);
    expect(phenos.length).toBe(14);
    expect(imps.length).toBeGreaterThanOrEqual(20);
    for (const ph of phenos) expect(ph.meta?.tag).toEqual([CPIC_PROVENANCE_TAG]);
    for (const imp of imps) {
      expect(imp.meta?.tag).toEqual([CPIC_PROVENANCE_TAG]);
      expect(imp.note[0].text).toContain(CPIC_SNAPSHOT_LABEL);
    }
  });

  test("shlink supports minimal {url, key}, custom flag, and non-https URL canonically", async () => {
    const panel: PgxPanel = {
      patient: {},
      testDate: "2026-04-12",
      results: [{ gene: "CYP2C19", diplotype: "*2/*2" }],
      shlink: {
        url: "http://localhost:8080/shl/demo",
        key: "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8",
        flag: "LPX",
      },
    };
    const card = buildPgxCard(panel);
    const wasmEnc = await encodeCardWasm(card);
    expect(wasmEnc.status).toBe(ST.OK);
    const wire = wasmEnc.bytes;

    const run = await runCodec(WASM_MOD, wire);
    expect(run.shlink).toEqual(panel.shlink);
    expect(extractPanelFromBundle(JSON.parse(run.text))).toEqual(panel);
    expect((await encodeCardWasm(run.text)).bytes).toEqual(wire);
  });

  test("shlink rejects malformed JSON cleanly and supports SHLink-only envelopes in v3", async () => {
    const baseBundle = buildPgxCard({
      patient: {},
      testDate: "2026-04-12",
      results: [{ gene: "CYP2C19", diplotype: "*1/*1" }],
    }).bundle;
    const validKey = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8";
    const badJson = [
      JSON.stringify({ bundle: baseBundle, shlink: {} }),
      JSON.stringify({ bundle: baseBundle, shlink: { url: "https://example.org/a" } }),
      JSON.stringify({ bundle: baseBundle, shlink: { key: validKey } }),
      JSON.stringify({ bundle: baseBundle, shlink: { url: "https://example.org/a", key: "not-a-43-char-key" } }),
      JSON.stringify({ bundle: baseBundle, shlink: { url: "https://example.org/a", key: validKey, exp: -1 } }),
      JSON.stringify({ bundle: baseBundle, shlink: { url: "https://example.org/a", key: validKey, exp: 1.5 } }),
      JSON.stringify({ bundle: baseBundle, shlink: { url: "https://example.org/a", key: validKey, unknown: "x" } }),
    ];
    for (const s of badJson) {
      expect((await encodeCardWasm(s)).status).toBe(ST.MALFORMED);
    }

    // v3 supports link-only { shlink } envelopes cleanly
    const shlOnly = { shlink: { url: "https://example.org/pgx/shl", key: validKey, flag: "U" } };
    const encOnly = await encodeCardWasm(JSON.stringify(shlOnly));
    expect(encOnly.status).toBe(ST.OK);
    const decOnly = await runCodec(WASM_MOD, encOnly.bytes);
    expect(decOnly.bundle).toBeUndefined();
    expect(decOnly.shlink).toEqual(shlOnly.shlink);
    expect((await encodeCardWasm(decOnly.text)).bytes).toEqual(encOnly.bytes);
  });

  test("v3 open-world zero-coercion lossless mode preserves arbitrary upstream Genomics Reporting Bundles bit-for-bit", async () => {
    const upstreamGenomics = {
      bundle: {
        resourceType: "Bundle",
        meta: {
          profile: [
            "http://hl7.org/fhir/uv/genomics-reporting/StructureDefinition/genomic-report",
          ],
          lastUpdated: "2026-04-01T12:00:00Z",
        },
        type: "collection",
        entry: [
          {
            fullUrl: "urn:uuid:11111111-1111-4111-8111-111111111111",
            resource: {
              resourceType: "Patient",
              id: "pat-open-1",
              telecom: [{ system: "phone", value: "+1-617-555-0199" }],
              name: [{ family: "OpenWorld", given: ["Elena"] }],
              birthDate: "1984-09-12",
            },
          },
          {
            fullUrl: "urn:uuid:22222222-2222-4222-8222-222222222222",
            resource: {
              resourceType: "DetectedIssue",
              id: "di-open-1",
              extension: [
                {
                  url: "https://example.org/fhir/StructureDefinition/pgx-custom-cds-note",
                  valueString: "Zero-coercion passthrough preserved",
                },
              ],
              status: "final",
              code: { text: "Open-world PGx CDS alert" },
              patient: { reference: "urn:uuid:11111111-1111-4111-8111-111111111111" },
            },
          },
        ],
      },
    };
    const enc = await encodeCodec(WASM_MOD, upstreamGenomics);
    const dec = await runCodec(WASM_MOD, enc.bytes);
    expect(dec.bundle).toEqual(upstreamGenomics.bundle);
    expect((await encodeCardWasm(dec.text)).bytes).toEqual(enc.bytes);

    // Also open-world Bundle without meta at all
    const noMeta = {
      bundle: {
        resourceType: "Bundle",
        type: "collection",
        entry: [
          {
            fullUrl: "resource:0",
            resource: { resourceType: "Patient", name: [{ family: "NoMeta" }] },
          },
        ],
      },
    };
    const enc2 = await encodeCodec(WASM_MOD, noMeta);
    const dec2 = await runCodec(WASM_MOD, enc2.bytes);
    expect(dec2.bundle).toEqual(noMeta.bundle);
  });
});

describe("pgx-cpic edge cases: all 14 genes, escape diplotypes, custom genes, anti-tamper", () => {
  test("all built-in diplotypes across all 14 genes round-trip cleanly and idempotently", () => {
    // Reuse a single WASM instance so Tier-1 SpecDict-2M decompresses once across all 139 diplotypes.
    const inst = new WebAssembly.Instance(WASM_MOD, {});
    const mem = inst.exports.memory as WebAssembly.Memory;
    const alloc = inst.exports.shc_alloc as (n: number) => number;
    const shcEncode = inst.exports.shc_encode as (p: number, n: number) => number;
    const shcDecode = inst.exports.shc_decode as (p: number, n: number) => number;
    const encUtf8 = new TextEncoder();
    const decUtf8 = new TextDecoder();
    const callInst = (fn: (p: number, n: number) => number, inp: Uint8Array) => {
      const p = alloc(inp.length) >>> 0;
      new Uint8Array(mem.buffer, p, inp.length).set(inp);
      const rec = fn(p, inp.length) >>> 0;
      const view = new DataView(mem.buffer);
      const status = view.getUint32(rec, true);
      const outPtr = view.getUint32(rec + 4, true);
      const outLen = view.getUint32(rec + 8, true);
      return { status, bytes: new Uint8Array(mem.buffer.slice(outPtr, outPtr + outLen)) };
    };

    // Pack all 139 built-in diplotypes across 31 multi-gene panels (up to 14 genes per panel)
    // so every single built-in diplotype & phenotype across all 14 genes is verified cleanly in ~3s!
    const maxLen = Math.max(...GENE_SPECS.map((s) => s.diplotypes.length));
    for (let row = 0; row < maxLen; row++) {
      const results: PgxPanel["results"] = [];
      const expectedPhenos = new Map<string, string>();
      for (const spec of GENE_SPECS) {
        if (row < spec.diplotypes.length) {
          const entry = spec.diplotypes[row]!;
          results.push({ gene: spec.gene as PgxPanel["results"][number]["gene"], diplotype: entry.diplotype });
          expectedPhenos.set(spec.gene, entry.phenotype);
        }
      }
      const panel: PgxPanel = { patient: {}, testDate: "2026-01-15", results };
      const enc = callInst(shcEncode, encUtf8.encode(JSON.stringify(buildPgxCard(panel))));
      expect(enc.status).toBe(ST.OK);
      const dec = callInst(shcDecode, enc.bytes);
      expect(dec.status).toBe(ST.OK);
      const decText = decUtf8.decode(dec.bytes);
      const decEnv = JSON.parse(decText);
      expect(extractPanelFromBundle(decEnv)).toEqual(panel);
      const reEnc = callInst(shcEncode, dec.bytes);
      expect(reEnc.status).toBe(ST.OK);
      expect(reEnc.bytes).toEqual(enc.bytes);

      const phenoObsList = decEnv.bundle.entry
        .map((e: any) => e.resource)
        .filter((r: any) => r.resourceType === "Observation" && r.code.coding[0].code === "53040-2");
      expect(phenoObsList.length).toBe(results.length);
      for (const phenoObs of phenoObsList) {
        const gname = phenoObs.component[0].valueCodeableConcept.text;
        expect(phenoObs.valueCodeableConcept.text).toBe(expectedPhenos.get(gname));
      }
    }
  }, 180_000);

  test("custom escape diplotypes & HLA-B*58:01 / HLA-B*15:02 / G6PD implications + UTF-8 patient/lab names", async () => {
    const panel: PgxPanel = {
      patient: {
        family: "García-Müller",
        given: ["José", "Renée"],
        birthDate: "1985-12-31",
      },
      lab: { name: 'Genómica Clínica "Zürich" & Co.' },
      testDate: "2026-11-30",
      results: [
        { gene: "CYP2D6", diplotype: "*1/*14B" },
        { gene: "HLA-B*58:01", diplotype: "positive" },
        { gene: "HLA-B*15:02", diplotype: "positive" },
        { gene: "G6PD", diplotype: "deficient" },
      ],
    };
    const wire = await encodePanelWasm(panel);
    const decoded = await runCodec(WASM_MOD, wire);
    expect(extractPanelFromBundle(JSON.parse(decoded.text))).toEqual(canonicalizePanel(panel));
    expect((await encodeCardWasm(decoded.text)).bytes).toEqual(wire);

    const resources = decoded.bundle.entry.map((e: any) => e.resource);
    const cyp2d6Pheno = resources.find((r: any) => r.resourceType === "Observation" && r.id === "pheno-cyp2d6");
    expect(cyp2d6Pheno.valueCodeableConcept.text).toBe("Indeterminate");

    const highDrugs = getImplications(decoded.bundle)
      .filter((r) => impSeverity(r) === "high")
      .map(impDrug);
    expect(highDrugs).toEqual(["allopurinol", "carbamazepine", "oxcarbazepine", "rasburicase", "primaquine"]);
  });

  test("input genotype order is canonicalized to identical bytes", async () => {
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
    expect(await encodePanelWasm(a)).toEqual(await encodePanelWasm(b));
  });

  test("custom CodeableConcept genes round-trip losslessly with LOINC 48018-6 & Indeterminate phenotype (0 implications)", async () => {
    const mixed: PgxPanel = {
      patient: { family: "Sato", given: ["Kenji"], birthDate: "1981-04-22" },
      lab: { name: "Expanded CPIC Genomics Lab" },
      testDate: "2026-05-10",
      results: [
        { gene: "CYP2C19", diplotype: "*2/*2" },
        {
          gene: {
            coding: [{ system: "http://www.genenames.org", code: "HGNC:4931", display: "HLA-A" }],
            text: "HLA-A*31:01",
          },
          diplotype: "positive",
        },
        {
          gene: {
            coding: [{ system: "http://www.genenames.org", code: "HGNC:2615", display: "CYP2B6" }],
            text: "CYP2B6",
          },
          diplotype: "*6/*6",
        },
        {
          gene: {
            coding: [{ system: "http://www.genenames.org", code: "HGNC:10483", display: "RYR1" }],
          },
          diplotype: "c.1840C>T heterozygous",
        },
        {
          gene: { text: "MT-RNR1" },
          diplotype: "m.1555A>G",
        },
      ],
    };

    const wire = await encodePanelWasm(mixed);
    const decoded = await runCodec(WASM_MOD, wire);

    expect(extractPanelFromBundle(JSON.parse(decoded.text))).toEqual(canonicalizePanel(mixed));
    expect((await encodeCardWasm(decoded.text)).bytes).toEqual(wire);

    const resources = decoded.bundle.entry.map((e: any) => e.resource);
    const imps = getImplications(decoded.bundle);
    expect(imps.length).toBe(6); // CYP2C19 *2/*2 only; custom genes emit 0 implications

    for (let idx = 1; idx <= 4; idx++) {
      const geno = resources.find((r: any) => r.resourceType === "Observation" && r.id === `geno-custom-${idx}`);
      const pheno = resources.find((r: any) => r.resourceType === "Observation" && r.id === `pheno-custom-${idx}`);
      expect(geno).toBeDefined();
      expect(pheno).toBeDefined();
      expect(geno.meta?.tag).toBeUndefined();
      expect(pheno.meta?.tag).toEqual([CPIC_PROVENANCE_TAG]);
      expect(geno.component[0].valueCodeableConcept).toEqual(mixed.results[idx]!.gene);
      expect(geno.valueCodeableConcept).toEqual({ text: mixed.results[idx]!.diplotype });
      expect(pheno.valueCodeableConcept.coding[0].code).toBe("LA11884-6");
      expect(pheno.valueCodeableConcept.text).toBe("Indeterminate");
    }

    // Custom-genes-only panel (gene_mask == 0x8000)
    const customOnly: PgxPanel = {
      patient: {},
      testDate: "2026-05-10",
      results: [
        { gene: { text: "MT-RNR1" }, diplotype: "m.1555A>G" },
        {
          gene: {
            coding: [{ system: "http://www.genenames.org", code: "HGNC:4932", display: "HLA-B" }],
            text: "HLA-B*53:01",
          },
          diplotype: "positive",
        },
      ],
    };
    const wireOnly = await encodePanelWasm(customOnly);
    const decOnly = await runCodec(WASM_MOD, wireOnly);
    expect(extractPanelFromBundle(JSON.parse(decOnly.text))).toEqual(customOnly);
    expect((await encodeCardWasm(decOnly.text)).bytes).toEqual(wireOnly);
    expect(getImplications(decOnly.bundle).length).toBe(0);
  });

  test("anti-tamper: shc_encode rejects tampered derived phenotypes, therapeutic implications, and conclusions", async () => {
    const base = JSON.parse(JSON.stringify(SAMPLES[0]!.card));

    // 1. Tamper phenotype text from Poor Metabolizer -> Normal Metabolizer
    const badPheno = JSON.parse(JSON.stringify(base));
    const ph = badPheno.bundle.entry.find((e: any) => e.resource.id === "pheno-cyp2c19").resource;
    ph.valueCodeableConcept.coding[0] = { system: "http://loinc.org", code: "LA25391-6", display: "Normal metabolizer" };
    ph.valueCodeableConcept.text = "Normal Metabolizer";
    expect((await encodeCardWasm(badPheno)).status).toBe(ST.MALFORMED);

    // 2. Downgrade therapeutic implication severity from high -> low
    const badSev = JSON.parse(JSON.stringify(base));
    const imp1 = badSev.bundle.entry.find((e: any) => e.resource.id === "implication-1").resource;
    imp1.interpretation[0].coding[0] = {
      system: "http://terminology.hl7.org/CodeSystem/v3-ObservationInterpretation",
      code: "A",
      display: "Abnormal",
    };
    imp1.interpretation[0].text = "low";
    expect((await encodeCardWasm(badSev)).status).toBe(ST.MALFORMED);

    // 3. Tamper recommendation text
    const badRec = JSON.parse(JSON.stringify(base));
    const imp2 = badRec.bundle.entry.find((e: any) => e.resource.id === "implication-1").resource;
    const concComp = imp2.component.find((c: any) => c.code.coding[0].code === "conclusion-string");
    concComp.valueString = "Standard dosing is totally fine.";
    expect((await encodeCardWasm(badRec)).status).toBe(ST.MALFORMED);

    // 4. Tamper DiagnosticReport.conclusion
    const badConc = JSON.parse(JSON.stringify(base));
    const rep = badConc.bundle.entry.find((e: any) => e.resource.resourceType === "DiagnosticReport").resource;
    rep.conclusion = "0 actionable alerts.";
    expect((await encodeCardWasm(badConc)).status).toBe(ST.MALFORMED);
  });
});

describe("pgx-cpic negative, truncation, corruption & fuzz tests (0 WASM traps)", () => {
  test("truncated wire bytes return clean MALFORMED status", async () => {
    const valid = (await encodeCardWasm(SAMPLES[0]!.card)).bytes;
    for (let len = 0; len < valid.length; len += Math.max(1, Math.floor(valid.length / 25))) {
      const res = await decodeWireWasm(valid.subarray(0, len));
      expect([ST.MALFORMED, ST.UNSUPPORTED]).toContain(res.status);
    }
  }, 180_000);

  test("trailing byte rejected as MALFORMED", async () => {
    const valid = (await encodeCardWasm(SAMPLES[0]!.card)).bytes;
    const extra = new Uint8Array(valid.length + 1);
    extra.set(valid);
    extra[valid.length] = 0x00;
    expect((await decodeWireWasm(extra)).status).toBe(ST.MALFORMED);
  });

  test("v3 reserved entropy (0x0c) and unsupported R6 schema (0x03) return UNSUPPORTED (status 2)", async () => {
    expect((await decodeWireWasm(new Uint8Array(0))).status).toBe(ST.MALFORMED);
    expect((await decodeWireWasm(new Uint8Array([0x0d, 0x00]))).status).toBe(ST.UNSUPPORTED);
    expect((await decodeWireWasm(new Uint8Array([0x03, 0x00]))).status).toBe(ST.UNSUPPORTED);
  });

  test("card-level 2-byte SHA-256 check detects single-bit flips & truncation before codec runs", async () => {
    const { card } = await packSha256Card(SAMPLES[0]!.card);
    expect(() => parse(card.subarray(0, card.length - 1))).toThrow();
    for (let i = 0; i < card.length; i += 7) {
      const flipped = card.slice();
      flipped[i]! ^= 0x01;
      expect(() => parse(flipped)).toThrow();
    }
  });

  test("shc_encode rejects bare Bundle, empty {}, unknown fields, duplicate keys, duplicate genes, bad dates", async () => {
    const validCard = buildPgxCard({
      patient: {},
      testDate: "2026-01-01",
      results: [{ gene: "CYP2C19", diplotype: "*1/*1" }],
    });
    const badInputs = [
      "{",
      "{}",
      JSON.stringify(validCard.bundle), // bare Bundle forbidden under Full FHIR Lockdown!
      JSON.stringify({ ...validCard, extraField: "nope" }),
      '{"bundle":{"resourceType":"Bundle","type":"collection","type":"collection","entry":[]}}',
      JSON.stringify({
        bundle: {
          ...validCard.bundle,
          entry: validCard.bundle.entry.map((e: any) =>
            e.resource.resourceType === "DiagnosticReport"
              ? { ...e, resource: { ...e.resource, effectiveDateTime: "2026-02-30" } }
              : e,
          ),
        },
      }),
    ];
    for (const bad of badInputs) {
      expect((await encodeCardWasm(bad)).status).toBe(ST.MALFORMED);
    }
  });

  test("deterministic PRNG fuzzing (150 random wire inputs + 100 random JSON inputs): 0 traps", async () => {
    let seed = 0x5eed1234;
    const nextByte = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return (seed >>> 24) & 0xff;
    };
    for (let i = 0; i < 150; i++) {
      const len = nextByte() % 80;
      const buf = new Uint8Array(len);
      for (let j = 0; j < len; j++) buf[j] = nextByte();
      const res = await decodeWireWasm(buf);
      expect([ST.OK, ST.MALFORMED, ST.UNSUPPORTED, ST.LIMIT]).toContain(res.status);
    }
    for (let i = 0; i < 100; i++) {
      const len = nextByte() % 120;
      const buf = new Uint8Array(len);
      for (let j = 0; j < len; j++) buf[j] = nextByte();
      const res = await callWasm("shc_encode", buf);
      expect([ST.OK, ST.MALFORMED, ST.UNSUPPORTED, ST.LIMIT]).toContain(res.status);
    }
  }, 180_000);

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
  test("prints exact benchmark table across all 4 bare samples + hybrid SHL sample", async () => {
    const rows: Record<string, string | number>[] = [];
    for (const s of [...SAMPLES, HYBRID_SAMPLE]) {
      const wire = (await encodeCardWasm(s.card)).bytes;
      const { bundle, shlink, text, outputBytes, milliseconds } = await runCodec(WASM_MOD, wire);
      const rawBytes = new TextEncoder().encode(text);
      const deflateBytes = deflateRawSync(rawBytes, { level: 9 }).length;
      const shaCard = pack({ codec: { sha256: WASM_HASH }, input: wire });
      const regCard = pack({ codec: { id: 1 }, input: wire });
      const qrSha = toQr(shaCard, { ecLevel: "L", maxVersion: 40 });
      const qrReg = toQr(regCard, { ecLevel: "L", maxVersion: 40 });
      const imps = getImplications(bundle).length;

      rows.push({
        sample: s.id,
        genes: s.panel.results.length,
        implications: imps,
        shlink: shlink ? "yes" : "-",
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
