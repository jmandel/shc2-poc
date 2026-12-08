import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { brotliCompressSync, constants as zlibConstants, deflateRawSync } from "node:zlib";
import { pack, parse, parseEnvelope } from "../../src/card.ts";
import {
  callCodecExport,
  CodecError,
  encodeCodec,
  hex,
  hexToBytes,
  readCodecInfo,
  runCodec,
  sha256,
  validateBundle,
} from "../../src/host.ts";
import { cardBytesFromText, fromQrText, toQr, toQrText } from "../../src/transport.ts";
import { auditWasm } from "../../src/wasm-audit.ts";
import { checkSpecRetiredTerms } from "../../web/site/shared/terms.ts";
import { dentalChartCard, renderReactCardToView } from "../../web/components/cards/index.ts";
import { scoreDentalChart } from "../../web/core/viewer/view-models/dental-chart.ts";
import type { Shc2DentalChartCardContents, Shc2DentalChartShLinkOnly, ShlInput } from "./model.d.ts";
import {
  ADA_UNIVERSAL_SYSTEM,
  adaUniversalDisplay,
  bundleToChartSpec,
  canonicalizeSpec,
  chartToBundle,
  chartToCard,
  CODE_SYSTEM,
  CODEC_DERIVED_CODE,
  CODEC_PROVENANCE_SYSTEM,
  computePeriodontalSummary,
  DENTAL_PROFILES,
  EX_TOOTH_SYSTEM,
  SNOMED_DENTAL_CARIES,
  SNOMED_PERIO_POCKET_DEPTH,
  SNOMED_SYSTEM,
  TEETH_INFO,
  type DentalChartSpec,
} from "./test-helpers.ts";

const ST = { OK: 0, MALFORMED: 1, UNSUPPORTED: 2, LIMIT: 3 };
const wasmBytes = new Uint8Array(await Bun.file(new URL("./dental-chart.wasm", import.meta.url)).arrayBuffer());
const wasmMod = await WebAssembly.compile(wasmBytes);
const wasmHash = await sha256(wasmBytes);
const wasmHashHex = hex(wasmHash);

const encodeCard = (card: Shc2DentalChartCardContents | string) =>
  callCodecExport(wasmMod, "shc_encode", typeof card === "string" ? card : JSON.stringify(card));
const decodeInput = (codecInput: Uint8Array) => callCodecExport(wasmMod, "shc_decode", codecInput);

async function packDentalCard(card: Shc2DentalChartCardContents) {
  const res = await encodeCodec(wasmMod, card);
  const packed = pack({ codec: { sha256: wasmHash }, input: res.bytes });
  return { codecInput: res.bytes, card: packed, hash: wasmHash };
}

async function runDentalCard(cardBytes: Uint8Array) {
  const parsed = parse(cardBytes);
  if (!("sha256" in parsed.codec)) {
    throw new Error("expected a content-addressed SHA-256 extension card");
  }
  if (hex(parsed.codec.sha256) !== wasmHashHex) {
    throw new Error("card SHA-256 does not match dental-chart.wasm");
  }
  return runCodec(wasmMod, parsed.input);
}

const SAMPLE_IDS = [
  "healthy-adult",
  "stage3-periodontitis",
  "restorative-implants",
  "caries-recall",
] as const;

const SAMPLES: Record<(typeof SAMPLE_IDS)[number], Shc2DentalChartCardContents> = Object.fromEntries(
  await Promise.all(
    SAMPLE_IDS.map(async (id) => [
      id,
      await Bun.file(new URL(`./examples/${id}.json`, import.meta.url)).json(),
    ]),
  ),
) as Record<(typeof SAMPLE_IDS)[number], Shc2DentalChartCardContents>;

// Verhoeff check-digit validator for SNOMED CT identifiers.
const VD = [
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
  [1, 2, 3, 4, 0, 6, 7, 8, 9, 5],
  [2, 3, 4, 0, 1, 7, 8, 9, 5, 6],
  [3, 4, 0, 1, 2, 8, 9, 5, 6, 7],
  [4, 0, 1, 2, 3, 9, 5, 6, 7, 8],
  [5, 9, 8, 7, 6, 0, 4, 3, 2, 1],
  [6, 5, 9, 8, 7, 1, 0, 4, 3, 2],
  [7, 6, 5, 9, 8, 2, 1, 0, 4, 3],
  [8, 7, 6, 5, 9, 3, 2, 1, 0, 4],
  [9, 8, 7, 6, 5, 4, 3, 2, 1, 0],
];
const VP = [
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
  [1, 5, 7, 6, 2, 8, 3, 0, 9, 4],
  [5, 8, 0, 3, 7, 9, 6, 1, 4, 2],
  [8, 9, 1, 6, 0, 4, 3, 5, 2, 7],
  [9, 4, 5, 3, 1, 2, 6, 8, 7, 0],
  [4, 2, 8, 6, 5, 7, 3, 9, 0, 1],
  [2, 7, 9, 3, 8, 0, 6, 4, 1, 5],
  [7, 0, 4, 6, 9, 1, 3, 2, 5, 8],
];
function isValidSctid(id: string): boolean {
  if (!/^[1-9]\d{5,17}$/.test(id)) return false;
  let c = 0;
  for (let i = 0; i < id.length; i++) {
    const d = Number(id[id.length - 1 - i]);
    c = VD[c]![VP[i % 8]![d]!]!;
  }
  return c === 0;
}

describe("dental-chart WASM ABI & audit", () => {
  test("passes auditWasm with 0 violations, unbounded linear memory (host-enforced), and 0 host paths", () => {
    const audit = auditWasm(wasmBytes, { mode: "codec", maxMemoryPages: 1024 });
    expect(audit.violations).toEqual([]);
    expect(audit.memoryMaxPages).toBeUndefined();
    expect(WebAssembly.Module.imports(wasmMod)).toEqual([]);
    expect(new TextDecoder("latin1").decode(wasmBytes)).not.toContain("/home/");
    expect(new TextDecoder("latin1").decode(wasmBytes)).not.toContain("/Users/");
    expect(
      WebAssembly.Module.exports(wasmMod)
        .map((e) => e.name)
        .sort(),
    ).toEqual(["memory", "shc_alloc", "shc_decode", "shc_encode", "shc_info"]);
  });

  test("shc_info() returns exact CODEC-ABI v0.2 v3 metadata from static .rodata", async () => {
    const info = await readCodecInfo(wasmMod);
    expect(info).toEqual({
      abi: "0.2",
      name: "dental-chart",
      version: "3.0.0",
      fhirVersion: "4.0.1",
      bundleType: "collection",
      canonical: false,
      preserveOriginalIds: true,
      profileHints: [
        "https://lab.smarthealth.cards/StructureDefinition/shc2-dental-chart-bundle",
        "https://lab.smarthealth.cards/StructureDefinition/shc2-dental-chart-perio-summary",
        "https://lab.smarthealth.cards/StructureDefinition/shc2-dental-chart-tooth-status",
        "https://lab.smarthealth.cards/StructureDefinition/shc2-dental-chart-perio",
        "https://lab.smarthealth.cards/StructureDefinition/shc2-dental-chart-restoration",
        "https://lab.smarthealth.cards/StructureDefinition/shc2-dental-chart-caries",
      ],
      hasEncode: true,
      maxMemoryPages: 1024,
    });
  });

  test("all 32 permanent tooth SNOMED CT SCTIDs plus perio pocket depth and caries SCTIDs pass Verhoeff check", () => {
    expect(TEETH_INFO.length).toBe(32);
    for (const t of TEETH_INFO) {
      expect(isValidSctid(t.sctid)).toBe(true);
    }
    expect(isValidSctid(SNOMED_PERIO_POCKET_DEPTH)).toBe(true); // 286546002 Depth of periodontal pocket
    expect(isValidSctid(SNOMED_DENTAL_CARIES)).toBe(true); // 80967001 Dental caries
  });
});

describe("4 clinical showcase samples: Full FHIR Lockdown bit-for-bit round-trip via SHA-256 card", () => {
  for (const id of SAMPLE_IDS) {
    const sampleCard = SAMPLES[id];
    test(`${id}`, async () => {
      const { codecInput, card, hash } = await packDentalCard(sampleCard);
      expect(card[0]).toBe(0x00);
      expect(card.subarray(1, 33)).toEqual(hash);
      expect(card.length).toBe(1 + 32 + codecInput.length + 2);

      // QR numeric carrier round-trip
      const qrText = toQrText(card);
      expect(fromQrText(qrText)).toEqual(card);
      const qr = toQr(card, { ecLevel: "L", maxVersion: 40 });
      expect(qr.version).toBeLessThanOrEqual(15);

      // Parse card & decode through src/host.ts:runCodec
      const parsed = parse(card);
      expect("sha256" in parsed.codec).toBe(true);
      const run1 = await runDentalCard(card);
      const run2 = await runCodec(wasmMod, parsed.input);
      expect(run1.text).toBe(run2.text);
      expect(run1.text.startsWith('{"bundle":{"resourceType":"Bundle"')).toBe(true);
      expect(run1.text).not.toContain("ada-universal-tooth-designation");
      expect(run1.text).not.toContain("736535008");

      const bundle = run1.bundle;
      expect(bundle.resourceType).toBe("Bundle");
      expect(bundle.type).toBe("collection");
      expect(bundle.meta?.profile).toEqual([DENTAL_PROFILES.bundle]);
      expect(() => validateBundle(bundle)).not.toThrow();

      // Bit-for-bit idempotence: shc_encode(shc_decode(wire)) === wire
      const reEnc = await encodeCard(run1.text);
      expect(reEnc.status).toBe(ST.OK);
      expect(reEnc.bytes).toEqual(codecInput);

      // Lossless clinical round-trip
      const spec = bundleToChartSpec(bundle);
      expect(spec).toEqual(bundleToChartSpec((sampleCard as { bundle: any }).bundle));

      // Verify codec-derived Periodontal Summary Observation & all 9 metrics
      const wantSummary = computePeriodontalSummary(spec);
      const summaryObs = bundle.entry
        .map((e: any) => e.resource)
        .find((r: any) => r.resourceType === "Observation" && r.id === "perio-summary");
      expect(summaryObs).toBeDefined();
      expect(summaryObs.meta?.profile).toEqual([DENTAL_PROFILES.perioSummary]);
      expect(summaryObs.meta?.tag).toEqual([
        {
          system: CODEC_PROVENANCE_SYSTEM,
          code: CODEC_DERIVED_CODE,
          display: "Computed deterministically by WASM codec from charted tooth findings",
        },
      ]);
      const getComp = (code: string) =>
        summaryObs.component.find((c: any) =>
          c.code.coding.some((x: any) => x.system === CODE_SYSTEM && x.code === code),
        )?.valueQuantity?.value;
      expect(getComp("teeth-present")).toBe(wantSummary.teethPresent);
      expect(getComp("teeth-missing")).toBe(wantSummary.teethMissing);
      expect(getComp("teeth-implants")).toBe(wantSummary.teethImplants);
      expect(getComp("sites-probed")).toBe(wantSummary.sitesProbed);
      expect(getComp("bop-percent")).toBe(wantSummary.bopPercent);
      expect(getComp("sites-ge-4mm")).toBe(wantSummary.sitesGe4mm);
      expect(getComp("sites-ge-6mm")).toBe(wantSummary.sitesGe6mm);
      expect(getComp("max-probing-depth")).toBe(wantSummary.maxProbingDepthMm);
      expect(getComp("active-caries-teeth")).toBe(wantSummary.activeCariesTeeth);

      // Verify SNOMED CT + HL7 THO ex-tooth (FDI) + HL7 THO ADAUniversalToothDesignationSystem bodySite
      const perioObs = bundle.entry
        .map((e: any) => e.resource)
        .filter((r: any) => r.resourceType === "Observation" && r.id.startsWith("perio-") && r.id !== "perio-summary");
      expect(perioObs.length).toBe(spec.teeth.filter((t) => t.probingMm).length);
      for (const obs of perioObs) {
        expect(obs.meta?.profile).toEqual([DENTAL_PROFILES.perio]);
        expect(obs.code.coding[0].system).toBe(SNOMED_SYSTEM);
        expect(obs.code.coding[0].code).toBe(SNOMED_PERIO_POCKET_DEPTH);
        const codings = obs.bodySite.coding;
        const adaCoding = codings.find((c: any) => c.system === ADA_UNIVERSAL_SYSTEM);
        const uNum = Number(adaCoding.code);
        const info = TEETH_INFO[uNum - 1]!;
        expect(adaCoding.display).toBe(adaUniversalDisplay(info));
        expect(codings.find((c: any) => c.system === SNOMED_SYSTEM).code).toBe(info.sctid);
        expect(codings.find((c: any) => c.system === EX_TOOTH_SYSTEM).code).toBe(info.fdi);
        expect(obs.bodySite.text).toBe(`Tooth #${info.universal} (FDI ${info.fdi})`);
      }

      // Verify viewer plugin scores 100 and renders cleanly with valid RenderContext
      expect(scoreDentalChart(bundle)).toBe(100);
      const rendered = renderReactCardToView(dentalChartCard, {
        bundle,
        text: "",
        source: { kind: "sample", name: id },
        hasCard: true,
        label: id,
        bundleBytes: run1.outputBytes,
        cardBytes: card.length,
        qrVersion: qr.version,
        codecName: "dental-chart",
      });
      expect(rendered.html).toContain("<svg");
      expect(rendered.html).toMatch(/Odontogram|Dental|Periodontal/i);
    });
  }
});

describe("edge cases, optional perio-summary, escapes, shlink, and Unicode", () => {
  test("anonymous empty-teeth chart emits valid FHIR Patient with active=true and round-trips bit-for-bit", async () => {
    const spec: DentalChartSpec = { patient: {}, examDate: "2026-01-01", teeth: [] };
    const { codecInput, card } = await packDentalCard(chartToCard(spec));
    const run = await runDentalCard(card);
    expect(run.bundle.entry[0].resource).toEqual({
      resourceType: "Patient",
      id: "0",
      meta: { profile: [DENTAL_PROFILES.patient] },
      active: true,
    });
    expect(bundleToChartSpec(run.bundle)).toEqual(spec);
    const reEnc = await encodeCard(run.text);
    expect(reEnc.status).toBe(ST.OK);
    expect(reEnc.bytes).toEqual(codecInput);
  });

  test("perio-summary is optional on input (without note) and mathematically verified when present", async () => {
    const spec: DentalChartSpec = {
      patient: { family: "Nolan", given: ["Claire"], birthDate: "1991-06-14" },
      examDate: "2026-04-12",
      teeth: [
        { tooth: 1, status: "missing" },
        {
          tooth: 3,
          status: "present",
          probingMm: [3, 2, 5, 3, 2, 6],
          bop: [false, false, true, false, false, true],
          caries: ["M", "O"],
        },
      ],
    };
    const withoutSummary = chartToCard(spec, { includePerioSummary: false, useUrnUuid: true });
    const enc1 = await encodeCard(withoutSummary);
    expect(enc1.status).toBe(ST.OK);
    const dec1 = await decodeInput(enc1.bytes);
    expect(dec1.status).toBe(ST.OK);
    const parsed = JSON.parse(dec1.text);
    expect(parsed.bundle.entry.some((e: any) => e.resource.id === "perio-summary")).toBe(true);

    // Re-encoding decoded bundle (which includes codec-derived perio-summary) is bit-identical!
    const enc2 = await encodeCard(dec1.text);
    expect(enc2.status).toBe(ST.OK);
    expect(enc2.bytes).toEqual(enc1.bytes);

    // Omitting ADAUniversalToothDesignationSystem display encodes canonically to identical wire bytes
    const omittedAdaDisplay = JSON.parse(dec1.text);
    for (const e of omittedAdaDisplay.bundle.entry) {
      const ada = e.resource?.bodySite?.coding?.find((c: any) => c.system === ADA_UNIVERSAL_SYSTEM);
      if (ada) delete ada.display;
    }
    const encOmitted = await encodeCard(JSON.stringify(omittedAdaDisplay));
    expect(encOmitted.status).toBe(ST.OK);
    expect(encOmitted.bytes).toEqual(enc1.bytes);

    // Non-canonical ADAUniversalToothDesignationSystem display is rejected with MALFORMED
    const badAdaDisplay = JSON.parse(dec1.text);
    const tooth1 = badAdaDisplay.bundle.entry.find((e: any) => e.resource.id === "tooth-1").resource;
    tooth1.bodySite.coding.find((c: any) => c.system === ADA_UNIVERSAL_SYSTEM).display = "Wrong tooth name";
    expect((await encodeCard(JSON.stringify(badAdaDisplay))).status).toBe(ST.MALFORMED);

    // Tampering any derived metric in perio-summary MUST be rejected as MALFORMED
    const metricsToTamper = [
      "teeth-present",
      "teeth-missing",
      "teeth-implants",
      "sites-probed",
      "bop-percent",
      "sites-ge-4mm",
      "sites-ge-6mm",
      "max-probing-depth",
      "active-caries-teeth",
    ];
    for (const metric of metricsToTamper) {
      const tampered = JSON.parse(dec1.text);
      const sumObs = tampered.bundle.entry.find((e: any) => e.resource.id === "perio-summary").resource;
      const comp = sumObs.component.find((c: any) => c.code.coding[0].code === metric);
      comp.valueQuantity.value = comp.valueQuantity.value === 0 ? 1 : comp.valueQuantity.value + 1;
      const r = await encodeCard(JSON.stringify(tampered));
      expect(r.status, `expected tampered ${metric} to fail`).toBe(ST.MALFORMED);
    }
  });

  test("sparse teeth, all 5 statuses, all 7 restorative kinds, extremes, explicit 0 grades, Unicode, and shuffled entry order", async () => {
    const spec: DentalChartSpec = {
      patient: { family: "Müller-García", given: ["José", "Ángel"], birthDate: "1900-01-01" },
      provider: { name: "Dr. Françoise Côté, DMD" },
      examDate: "2099-12-31",
      note: "Parodontologie: contrôle 3 mois — extrêmes testés (0..15 mm, -10..+10 mm)!",
      teeth: [
        { tooth: 1, status: "unerupted" },
        {
          tooth: 3,
          status: "present",
          probingMm: [0, 15, 0, 15, 7, 14],
          marginMm: [-10, 10, -5, 5, 0, -10],
          bop: [true, false, true, false, true, false],
          mobility: 0,
          furcation: 3,
          caries: ["L", "B", "D", "O", "M"],
          restorations: [
            { kind: "sealant", surfaces: ["O"] },
            { kind: "root-canal" },
            { kind: "crown" },
            { kind: "amalgam", surfaces: ["D", "M", "O"] },
          ],
        },
        {
          tooth: 8,
          status: "present",
          probingMm: [2, 1, 2, 2, 1, 2],
          mobility: 3,
          furcation: 0,
          restorations: [{ kind: "veneer", surfaces: ["B"] }],
        },
        {
          tooth: 14,
          status: "implant",
          probingMm: [3, 3, 3, 3, 3, 3],
          bop: [false, false, false, false, false, false],
          restorations: [{ kind: "composite", surfaces: ["O"] }],
        },
        {
          tooth: 19,
          status: "missing",
          restorations: [{ kind: "pontic" }],
        },
        {
          tooth: 32,
          status: "root-tip",
          caries: ["O", "D"],
        },
      ],
    };

    const canonical = canonicalizeSpec(spec);
    const cardObj = chartToCard(spec);
    const { codecInput, card } = await packDentalCard(cardObj);
    const { bundle, text } = await runDentalCard(card);
    expect(bundleToChartSpec(bundle)).toEqual(canonical);

    // Reversed Bundle.entry[] order produces identical canonical wire bytes
    const shuffledBundle = JSON.parse(JSON.stringify((cardObj as { bundle: any }).bundle));
    shuffledBundle.entry.reverse();
    const r2 = await encodeCard({ bundle: shuffledBundle });
    expect(r2.status).toBe(ST.OK);
    expect(r2.bytes).toEqual(codecInput);

    // Bit-for-bit idempotence
    const r3 = await encodeCard(text);
    expect(r3.status).toBe(ST.OK);
    expect(r3.bytes).toEqual(codecInput);
  });

  test("CodeableConcept escapes on status, surfaces (+ I/F/R), and restorative kind (coded + text-only)", async () => {
    const impactedStatus = {
      coding: [{ system: SNOMED_SYSTEM, code: "235104008", display: "Impacted tooth" }],
      text: "Mesio-angular impacted third molar",
    };
    const fracturedStatus = { text: "Vertical crown-root fracture" };
    const onlayKind = {
      coding: [{ system: "http://www.ada.org/cdt", code: "D2643", display: "Onlay - porcelain/ceramic - three surfaces" }],
      text: "Porcelain MOD onlay",
    };
    const tempKind = { text: "Temporary glass ionomer restoration" };
    const customSurfaceCoded = {
      coding: [{ system: SNOMED_SYSTEM, code: "716360003", display: "Structure of surface of cervical margin of tooth" }],
      text: "Subgingival cervical margin",
    };
    const customSurfaceText = { text: "Distal furcation root concavity" };

    const spec: DentalChartSpec = {
      patient: { family: "Chen", given: ["Wei"], birthDate: "1985-03-22" },
      examDate: "2026-06-15",
      teeth: [
        { tooth: 1, status: impactedStatus },
        {
          tooth: 8,
          status: "present",
          caries: ["I", "F", "M"],
          restorations: [
            { kind: "composite", surfaces: ["F", "I"] },
            { kind: tempKind, surfaces: [customSurfaceText] },
          ],
        },
        {
          tooth: 14,
          status: fracturedStatus,
          probingMm: [3, 2, 7, 3, 2, 6],
          caries: ["R", customSurfaceCoded],
          restorations: [
            { kind: onlayKind, surfaces: ["M", "O", "D"] },
            { kind: { text: "Cast post-and-core" } },
          ],
        },
      ],
    };

    const { codecInput, card } = await packDentalCard(chartToCard(spec));
    const run = await runDentalCard(card);
    expect(run.shlink).toBeUndefined();
    expect(run.text.startsWith('{"bundle":{"resourceType":"Bundle"')).toBe(true);

    const byId = (id: string) => run.bundle.entry.find((e: any) => e.resource.id === id)?.resource;

    expect(byId("tooth-1").valueCodeableConcept).toEqual(impactedStatus);
    expect(byId("tooth-14").valueCodeableConcept).toEqual(fracturedStatus);

    const caries8 = byId("caries-8").valueCodeableConcept;
    expect(caries8.coding.map((c: any) => c.code)).toEqual(["surface-M", "surface-I", "surface-F"]);
    expect(caries8.text).toBe("M,I,F");

    const caries14 = byId("caries-14").valueCodeableConcept;
    expect(caries14.coding).toEqual([
      { system: CODE_SYSTEM, code: "surface-R", display: "Root/Cervical" },
      { system: SNOMED_SYSTEM, code: "716360003", display: "Structure of surface of cervical margin of tooth" },
    ]);
    expect(caries14.text).toBe("R,Subgingival cervical margin");

    const rest8_0 = byId("restoration-8-0");
    expect(rest8_0.code.coding[0].code).toBe("restoration-composite");
    expect(rest8_0.valueCodeableConcept.coding.map((c: any) => c.code)).toEqual(["surface-I", "surface-F"]);

    const rest8_1 = byId("restoration-8-1");
    expect(rest8_1.code).toEqual(tempKind);
    expect(rest8_1.valueCodeableConcept).toEqual(customSurfaceText);

    const rest14_0 = byId("restoration-14-0");
    const rest14_1 = byId("restoration-14-1");
    expect([rest14_0.code, rest14_1.code]).toContainEqual(onlayKind);
    expect([rest14_0.code, rest14_1.code]).toContainEqual({ text: "Cast post-and-core" });

    // Bit-for-bit idempotence across all escape hatches!
    const reEnc = await encodeCard(run.text);
    expect(reEnc.status).toBe(ST.OK);
    expect(reEnc.bytes).toEqual(codecInput);
  });

  test("embedded shlink: { bundle, shlink } and { shlink }-only round-trip bit-for-bit", async () => {
    const shlink: ShlInput = {
      url: "https://dental.example.org/shl/cbct-and-radiographs",
      key: "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8",
      exp: 1807574400,
      flag: "LP",
      label: "Full-mouth radiographs & CBCT scan",
    };

    // 1. Clinical + shlink
    const withShlink: Shc2DentalChartCardContents = {
      bundle: (SAMPLES["caries-recall"] as { bundle: any }).bundle,
      shlink,
    };
    const packed1 = await packDentalCard(withShlink);
    const run1 = await runDentalCard(packed1.card);
    expect(run1.text.startsWith('{"bundle":{"resourceType":"Bundle"')).toBe(true);
    expect(run1.bundle).toBeDefined();
    expect(run1.shlink).toEqual(shlink);
    const re1 = await encodeCard(run1.text);
    expect(re1.status).toBe(ST.OK);
    expect(re1.bytes).toEqual(packed1.codecInput);

    // 2. { shlink }-only (with non-HTTPS URL and custom flag)
    const linkOnly: Shc2DentalChartShLinkOnly = {
      shlink: {
        url: "http://clinic.local/shl/dental-archive",
        key: "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8",
        flag: "LPX",
        label: "Local dental archive",
      },
    };
    const packed2 = await packDentalCard(linkOnly);
    const run2 = await runDentalCard(packed2.card);
    expect(run2.text.startsWith('{"shlink":')).toBe(true);
    expect(run2.bundle).toBeUndefined();
    expect(run2.shlink).toEqual(linkOnly.shlink);
    expect(packed2.codecInput.length).toBeLessThan(120);
    const re2 = await encodeCard(run2.text);
    expect(re2.status).toBe(ST.OK);
    expect(re2.bytes).toEqual(packed2.codecInput);
  });

  test("codec.json matches compiled dental-chart.wasm SHA-256 and byte sizes", () => {
    const manifest = JSON.parse(readFileSync(new URL("./codec.json", import.meta.url), "utf8"));
    const expectedBrotli = brotliCompressSync(wasmBytes, {
      params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 6 },
    }).length;
    expect(manifest.sha256).toBe(wasmHashHex);
    expect(manifest.wasmBytes).toBe(wasmBytes.length);
    expect(manifest.brotliBytes).toBe(expectedBrotli);
    expect(manifest.declaredMaxMemoryPages).toBeNull();
    expect(manifest.canonical).toBe(false);
    expect(manifest.preserveOriginalIds).toBe(true);
  });

  test("vectors/*.json verify end-to-end, and docs have 0 retired terms or host paths", async () => {
    const minVec = JSON.parse(readFileSync(new URL("./vectors/minimal-exam.json", import.meta.url), "utf8"));
    const negDoc = JSON.parse(readFileSync(new URL("./vectors/negative-cases.json", import.meta.url), "utf8"));
    for (const vec of [minVec, ...negDoc.vectors]) {
      if (vec.qrText) {
        const cb = cardBytesFromText(vec.qrText);
        expect(hex(cb)).toBe(vec.cardHex);
        const env = parseEnvelope(cb);
        expect(hex(env.inner.input)).toBe(vec.inputHex);
      }
      const raw = vec.inputHex ? hexToBytes(vec.inputHex) : new Uint8Array(0);
      if (vec.expectedStatus === "OK") {
        const enc = await encodeCard(vec.model);
        expect(enc.status).toBe(ST.OK);
        expect(hex(enc.bytes)).toBe(vec.inputHex);
        const run = await runCodec(wasmMod, raw);
        expect(run.bundle).toEqual(vec.expectedBundle);
      } else {
        let err: unknown = null;
        try {
          await runCodec(wasmMod, raw);
        } catch (e) {
          err = e;
        }
        expect(err).toBeInstanceOf(CodecError);
        expect((err as CodecError).status).toBe(vec.expectedStatus);
      }
    }

    for (const rel of ["README.md", "FORMAT.md", "MAPPING.md", "model.d.ts", "profiles/README.md"]) {
      const txt = readFileSync(new URL(`./${rel}`, import.meta.url), "utf8");
      expect(checkSpecRetiredTerms(txt)).toEqual([]);
      expect(txt).not.toContain("/home/");
      expect(txt).not.toContain("/Users/");
    }
  });
});

describe("v3 open-world zero-coercion lossless round-trip", () => {
  test("arbitrary open-world dental FHIR Bundle (urn:uuid, ADA CDT Procedure, Patient.telecom, custom extensions) round-trips 100% losslessly with zero coercion", async () => {
    const openWorldBundle = {
      resourceType: "Bundle",
      id: "dental-open-world-1",
      meta: {
        profile: ["https://dental.example.org/StructureDefinition/open-world-dental-record"],
        tag: [{ system: "https://dental.example.org/tags", code: "recall-visit" }],
      },
      type: "collection",
      timestamp: "2026-04-18T14:20:00Z",
      entry: [
        {
          fullUrl: "urn:uuid:11111111-2222-4333-8444-555555555555",
          resource: {
            resourceType: "Patient",
            id: "pat-dental-open",
            name: [{ family: "Patel", given: ["Arjun"] }],
            telecom: [{ system: "phone", value: "+1-617-555-0142" }],
            birthDate: "1979-11-04",
            extension: [{ url: "https://dental.example.org/ext/fluoride-rx", valueBoolean: true }],
          },
        },
        {
          fullUrl: "urn:uuid:22222222-3333-4444-8555-666666666666",
          resource: {
            resourceType: "Procedure",
            id: "srp-quad1",
            status: "completed",
            code: {
              coding: [
                {
                  system: "http://www.ada.org/cdt",
                  code: "D4341",
                  display: "Periodontal scaling and root planing - four or more teeth per quadrant",
                },
              ],
            },
            subject: { reference: "urn:uuid:11111111-2222-4333-8444-555555555555" },
            performedDateTime: "2026-04-18",
          },
        },
        {
          fullUrl: "urn:uuid:33333333-4444-4555-8666-777777777777",
          resource: {
            resourceType: "AllergyIntolerance",
            id: "latex-allergy",
            code: {
              coding: [{ system: "http://snomed.info/sct", code: "300916003", display: "Allergy to latex" }],
            },
            patient: { reference: "urn:uuid:11111111-2222-4333-8444-555555555555" },
          },
        },
      ],
    };

    const enc = await encodeCard(JSON.stringify({ bundle: openWorldBundle }));
    expect(enc.status).toBe(ST.OK);
    const dec = await decodeInput(enc.bytes);
    expect(dec.status).toBe(ST.OK);
    const decoded = JSON.parse(dec.text);
    expect(decoded.bundle).toEqual(openWorldBundle);

    // Bit-for-bit idempotence
    const reEnc = await encodeCard(dec.text);
    expect(reEnc.status).toBe(ST.OK);
    expect(reEnc.bytes).toEqual(enc.bytes);
  });

  test("open-world Bundle with no Bundle.meta at all round-trips 100% losslessly via bijective @ow sentinel", async () => {
    const noMetaBundle = {
      resourceType: "Bundle",
      type: "collection",
      entry: [
        {
          fullUrl: "urn:uuid:aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
          resource: {
            resourceType: "Patient",
            id: "p-no-meta",
            name: [{ family: "Kim", given: ["Min"] }],
          },
        },
      ],
    };
    const enc = await encodeCard(JSON.stringify({ bundle: noMetaBundle }));
    expect(enc.status).toBe(ST.OK);
    const dec = await decodeInput(enc.bytes);
    expect(dec.status).toBe(ST.OK);
    const decoded = JSON.parse(dec.text);
    expect(decoded.bundle).toEqual(noMetaBundle);
    expect(decoded.bundle.meta).toBeUndefined();
  });
});

describe("malformed, corrupted, truncated, unsupported, lockdown negative, and fuzz inputs (0 WASM traps)", () => {
  test("rejects empty, schemaless+templates (0x10), reserved entropy (0x0d), R6 (0x03), truncated, and trailing bytes cleanly", async () => {
    expect((await decodeInput(new Uint8Array([]))).status).toBe(ST.MALFORMED);
    expect((await decodeInput(new Uint8Array([0x10, 0x00]))).status).toBe(ST.MALFORMED);
    expect((await decodeInput(new Uint8Array([0x0d, 0x00]))).status).toBe(ST.UNSUPPORTED);
    expect((await decodeInput(new Uint8Array([0x03, 0x00]))).status).toBe(ST.UNSUPPORTED);

    const { codecInput, card } = await packDentalCard(SAMPLES["stage3-periodontitis"]);

    for (let len = 0; len < card.length; len++) {
      expect(() => parse(card.subarray(0, len))).toThrow();
    }

    const step = Math.max(1, Math.floor(codecInput.length / 25));
    for (let len = 0; len < codecInput.length; len += step) {
      const res = await decodeInput(codecInput.subarray(0, len));
      expect(res.status).not.toBe(ST.OK);
    }

    const padded = new Uint8Array(codecInput.length + 1);
    padded.set(codecInput);
    padded[codecInput.length] = 0x55;
    expect((await decodeInput(padded)).status).toBe(ST.MALFORMED);

    const badCard = card.slice();
    badCard[badCard.length - 1]! ^= 0x01;
    expect(() => parse(badCard)).toThrow();

    await expect(runCodec(wasmMod, new Uint8Array([0x0d, 0x00]))).rejects.toMatchObject({
      status: "UNSUPPORTED",
    } satisfies Partial<CodecError>);
    await expect(runCodec(wasmMod, new Uint8Array([0x10, 0x00]))).rejects.toMatchObject({
      status: "MALFORMED",
    } satisfies Partial<CodecError>);
  }, 180_000);

  test("150 pseudo-random fuzz inputs never trap WASM", async () => {
    let seed = 0x1234_5678;
    const nextByte = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return (seed >>> 24) & 0xff;
    };
    for (let i = 0; i < 150; i++) {
      const len = nextByte() % 160;
      const buf = new Uint8Array(len);
      for (let j = 0; j < len; j++) buf[j] = nextByte();
      const res = await decodeInput(buf);
      expect([ST.OK, ST.MALFORMED, ST.UNSUPPORTED, ST.LIMIT]).toContain(res.status);
    }
  }, 180_000);

  test("shc_encode refuses invalid envelopes and closed-profile violations with MALFORMED", async () => {
    const baseBundle = chartToBundle(
      {
        patient: { family: "Test", given: ["Ada"], birthDate: "1990-05-01" },
        examDate: "2026-04-10",
        teeth: [{ tooth: 3, status: "present", probingMm: [2, 2, 2, 2, 2, 2] }],
      },
      { includePerioSummary: false },
    );
    const clone = () => JSON.parse(JSON.stringify(baseBundle));

    const badPayloads: string[] = [
      "{}",
      JSON.stringify(baseBundle), // bare Bundle without {"bundle":...}
      JSON.stringify({ bundle: baseBundle, extraKey: 1 }),
      '{"bundle":{"resourceType":"Bundle","type":"collection","entry":[]},"bundle":{"resourceType":"Bundle","type":"collection","entry":[]}}',
      // Conflicting bodySite codings (tooth #3 SNOMED vs tooth #14 ex-tooth FDI 26)
      (() => {
        const b = clone();
        b.entry[1].resource.bodySite.coding[1].code = "26";
        return JSON.stringify({ bundle: b });
      })(),
      // Mismatched effectiveDateTime between Observations
      (() => {
        const b = clone();
        b.entry[2].resource.effectiveDateTime = "2026-04-11";
        return JSON.stringify({ bundle: b });
      })(),
      // Out-of-range probing depth (16 mm)
      (() => {
        const b = clone();
        b.entry[2].resource.component[0].valueQuantity.value = 16;
        return JSON.stringify({ bundle: b });
      })(),
      // Probing on missing tooth
      (() => {
        const b = clone();
        b.entry[1].resource.valueCodeableConcept.coding[0].code = "missing";
        b.entry[1].resource.valueCodeableConcept.coding[0].display = "Missing";
        b.entry[1].resource.valueCodeableConcept.text = "Missing";
        return JSON.stringify({ bundle: b });
      })(),
      // Unknown extension on Patient
      (() => {
        const b = clone();
        b.entry[0].resource.extension = [{ url: "http://example.org/ext", valueString: "nope" }];
        return JSON.stringify({ bundle: b });
      })(),
      // Unauthorized meta.tag on tooth-status
      (() => {
        const b = clone();
        b.entry[1].resource.meta.tag = [{ system: CODEC_PROVENANCE_SYSTEM, code: CODEC_DERIVED_CODE }];
        return JSON.stringify({ bundle: b });
      })(),
    ];

    for (const payload of badPayloads) {
      const r = await encodeCard(payload);
      expect(r.status).toBe(ST.MALFORMED);
    }
  });
});

describe("benchmark table", () => {
  test("reports exact sizes across all 4 clinical showcase samples", async () => {
    const rows: Record<string, string | number>[] = [];
    for (const id of SAMPLE_IDS) {
      const { codecInput, card } = await packDentalCard(SAMPLES[id]);
      const run = await runDentalCard(card);
      const fhirText = JSON.stringify(run.bundle);
      const fhirBytes = Buffer.byteLength(fhirText);
      const deflateBytes = deflateRawSync(Buffer.from(fhirText), { level: 9 }).length;
      const qr = toQr(card, { ecLevel: "L", maxVersion: 40 });
      rows.push({
        sample: id,
        resources: run.bundle.entry.length,
        fhirBytes,
        deflateBytes,
        codecInputBytes: codecInput.length,
        sha256CardBytes: card.length,
        qrVersionL: `V${qr.version}-L (${qr.size}x${qr.size})`,
        ratioVsFhir: `${Math.round(fhirBytes / card.length)}x`,
        decodeMs: Number(run.milliseconds.toFixed(2)),
      });
    }
    console.log("\nDental Chart WASM:", wasmBytes.length, "bytes, SHA-256:", wasmHashHex);
    console.table(rows);
    expect(rows.length).toBe(4);
  }, 180_000);
});
