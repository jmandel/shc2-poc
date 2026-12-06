import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { deflateRawSync } from "node:zlib";
import { pack, parse, parseEnvelope } from "../../src/card.ts";
import { callCodecExport, CodecError, encodeCodec, hex, hexToBytes, readCodecInfo, runCodec, sha256 } from "../../src/host.ts";
import { cardBytesFromText, fromQrText, toQr, toQrText } from "../../src/transport.ts";
import { auditWasm } from "../../src/wasm-audit.ts";
import { checkSpecRetiredTerms } from "../../site/shared/terms.ts";
import type { DentalChart, DentalChartInput, DentalShLinkOnly, ShLink } from "./model.d.ts";
import {
  bundleToModel,
  canonicalizeChart,
  CODE_SYSTEM,
  computePeriodontalSummary,
  FDI_SYSTEM,
  SNOMED_SYSTEM,
  TEETH_INFO,
  UNIVERSAL_SYSTEM,
} from "./model.ts";

const ST = { OK: 0, MALFORMED: 1, UNSUPPORTED: 2, LIMIT: 3 } as const;
const wasmBytes = new Uint8Array(await Bun.file(new URL("./dental-chart.wasm", import.meta.url)).arrayBuffer());
const wasmMod = await WebAssembly.compile(wasmBytes);
const wasmHash = await sha256(wasmBytes);
const wasmHashHex = hex(wasmHash);

const encodeModel = (chart: DentalChartInput | string) =>
  callCodecExport(wasmMod, "shc_encode", typeof chart === "string" ? chart : JSON.stringify(chart));
const decodeInput = (codecInput: Uint8Array) => callCodecExport(wasmMod, "shc_decode", codecInput);

async function packDentalCard(chart: DentalChartInput) {
  const res = await encodeCodec(wasmMod, chart);
  const card = pack({ codec: { sha256: wasmHash }, input: res.bytes });
  return { codecInput: res.bytes, card, hash: wasmHash };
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

const SAMPLES: Record<(typeof SAMPLE_IDS)[number], DentalChart> = Object.fromEntries(
  await Promise.all(
    SAMPLE_IDS.map(async (id) => [
      id,
      canonicalizeChart(await Bun.file(new URL(`./examples/${id}.model.json`, import.meta.url)).json()),
    ]),
  ),
) as Record<(typeof SAMPLE_IDS)[number], DentalChart>;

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
  test("passes auditWasm with 0 violations, lean binary size, and 256 max pages", () => {
    const audit = auditWasm(wasmBytes);
    expect(audit.violations).toEqual([]);
    expect(audit.memoryMaxPages).toBe(256);
    expect(WebAssembly.Module.imports(wasmMod)).toEqual([]);
    expect(wasmBytes.length).toBeLessThan(96_000);
    expect(
      WebAssembly.Module.exports(wasmMod)
        .map((e) => e.name)
        .sort(),
    ).toEqual(["memory", "shc_alloc", "shc_decode", "shc_encode", "shc_info"]);
  });

  test("shc_info() returns exact CODEC-ABI v0.2 metadata from static .rodata", async () => {
    const info = await readCodecInfo(wasmMod);
    expect(info).toEqual({
      abi: "0.2",
      name: "dental-chart",
      version: "0.2.0",
      fhirVersion: "4.0.1",
      bundleType: "collection",
      canonical: true,
      hasEncode: true,
      maxMemoryPages: 256,
    });
  });

  test("all 32 permanent tooth SNOMED CT SCTIDs and dental caries SCTID pass Verhoeff check digit", () => {
    expect(TEETH_INFO.length).toBe(32);
    for (const t of TEETH_INFO) {
      expect(isValidSctid(t.sctid)).toBe(true);
    }
    expect(isValidSctid("80967001")).toBe(true); // Dental caries
  });
});

describe("4 clinical showcase samples: 100% lossless round-trip via SHA-256 card", () => {
  for (const id of SAMPLE_IDS) {
    const chart = SAMPLES[id];
    test(`${id}`, async () => {
      // Encode & wrap in SHA-256 extension card (0x00 || sha256(wasm) || input || check2)
      const { codecInput, card, hash } = await packDentalCard(chart);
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
      expect(JSON.stringify(run1.bundle)).toBe(JSON.stringify(run2.bundle));

      const bundle = run1.bundle;
      expect(bundle.resourceType).toBe("Bundle");
      expect(bundle.type).toBe("collection");

      // 100% lossless clinical model round-trip through FHIR R4 Bundle
      const extracted = bundleToModel(bundle);
      expect(extracted).toEqual(chart);

      // Bijective canonicality: re-encoding extracted model produces identical bytes
      const reEnc = await encodeModel(extracted);
      expect(reEnc.status).toBe(ST.OK);
      expect(reEnc.bytes).toEqual(codecInput);

      // Verify zero-float computed Periodontal Summary Observation
      const wantSummary = computePeriodontalSummary(chart);
      const summaryObs = bundle.entry
        .map((e: any) => e.resource)
        .find((r: any) => r.resourceType === "Observation" && r.id === "perio-summary");
      expect(summaryObs).toBeDefined();
      const getComp = (code: string) =>
        summaryObs.component.find((c: any) => c.code.coding.some((x: any) => x.system === CODE_SYSTEM && x.code === code))
          ?.valueQuantity?.value;
      expect(getComp("teeth-present")).toBe(wantSummary.teethPresent);
      expect(getComp("teeth-missing")).toBe(wantSummary.teethMissing);
      expect(getComp("teeth-implants")).toBe(wantSummary.teethImplants);
      expect(getComp("sites-probed")).toBe(wantSummary.sitesProbed);
      expect(getComp("bop-percent")).toBe(wantSummary.bopPercent);
      expect(getComp("sites-ge-4mm")).toBe(wantSummary.sitesGe4mm);
      expect(getComp("sites-ge-6mm")).toBe(wantSummary.sitesGe6mm);
      expect(getComp("max-probing-depth")).toBe(wantSummary.maxProbingDepthMm);
      expect(getComp("active-caries-teeth")).toBe(wantSummary.activeCariesTeeth);

      // Verify SNOMED CT + ISO 3950 FDI + Universal bodySite codings & SNOMED 736535008 probing code
      const perioObs = bundle.entry
        .map((e: any) => e.resource)
        .filter((r: any) => r.resourceType === "Observation" && r.id.startsWith("perio-") && r.id !== "perio-summary");
      expect(perioObs.length).toBe(chart.teeth.filter((t) => t.probingMm).length);
      for (const obs of perioObs) {
        expect(obs.code.coding[0].system).toBe(SNOMED_SYSTEM);
        expect(obs.code.coding[0].code).toBe("736535008");
        const codings = obs.bodySite.coding;
        const uNum = Number(codings.find((c: any) => c.system === UNIVERSAL_SYSTEM).code);
        const info = TEETH_INFO[uNum - 1]!;
        expect(codings.find((c: any) => c.system === SNOMED_SYSTEM).code).toBe(info.sctid);
        expect(codings.find((c: any) => c.system === FDI_SYSTEM).code).toBe(info.fdi);
        expect(obs.bodySite.text).toBe(`Tooth #${info.universal} (FDI ${info.fdi})`);
      }
    });
  }
});

describe("edge cases, omitted teeth, all enums, extremes, and Unicode", () => {
  test("minimal empty chart emits valid FHIR Patient and round-trips", async () => {
    const chart: DentalChart = { patient: {}, examDate: "2026-01-01", teeth: [] };
    const { card } = await packDentalCard(chart);
    const { bundle } = await runDentalCard(card);
    expect(bundle.entry[0].resource).toEqual({ resourceType: "Patient", id: "0", active: true });
    expect(bundleToModel(bundle)).toEqual(chart);
  });

  test("sparse teeth, all 5 statuses, all 7 restorative kinds, extremes, explicit 0 grades, Unicode", async () => {
    const chart: DentalChart = {
      patient: { family: "Müller-García", given: ["José", "Ángel"], birthDate: "1900-01-01" },
      provider: { name: "Dr. Françoise Côté, DMD" },
      examDate: "2099-12-31",
      note: "Parodontologie: contrôle 3 mois — extrêmes testés (0..15 mm, -10..+10 mm)!",
      teeth: [
        {
          tooth: 1,
          status: "unerupted",
        },
        {
          tooth: 3,
          status: "present",
          probingMm: [0, 15, 0, 15, 7, 14],
          marginMm: [-10, 10, -5, 5, 0, -10],
          bop: [true, false, true, false, true, false],
          mobility: 0,
          furcation: 3,
          caries: ["L", "B", "D", "O", "M"], // intentionally unsorted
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
          // marginMm omitted, bop omitted -> partial presence mode (pmode=2 / mmode=2 / bmode=2)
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

    const canonical = canonicalizeChart(chart);
    const { codecInput, card } = await packDentalCard(chart);
    const { bundle } = await runDentalCard(card);
    expect(bundleToModel(bundle)).toEqual(canonical);

    // Shuffled tooth order produces identical canonical bytes
    const shuffled: DentalChart = { ...chart, teeth: [...chart.teeth].reverse() };
    const r2 = await encodeModel(shuffled);
    expect(r2.status).toBe(ST.OK);
    expect(r2.bytes).toEqual(codecInput);
  });

  test("CodeableConcept escapes on status, surfaces (+ I/F/R), and restorative kind (coded + text-only)", async () => {
    const impactedStatus = {
      coding: [{ system: "http://snomed.info/sct", code: "65275009", display: "Impacted tooth" }],
      text: "Mesio-angular impacted third molar",
    };
    const fracturedStatus = { text: "Vertical crown-root fracture" };
    const onlayKind = {
      coding: [{ system: "http://www.ada.org/cdt", code: "D2643", display: "Onlay - porcelain/ceramic - three surfaces" }],
      text: "Porcelain MOD onlay",
    };
    const tempKind = { text: "Temporary glass ionomer restoration" };
    const customSurfaceCoded = {
      coding: [{ system: "http://snomed.info/sct", code: "245652002", display: "Cervical surface of tooth" }],
      text: "Subgingival cervical margin",
    };
    const customSurfaceText = { text: "Distal furcation root concavity" };

    const chart: DentalChart = {
      patient: { family: "Chen", given: ["Wei"], birthDate: "1985-03-22" },
      examDate: "2026-06-15",
      teeth: [
        {
          tooth: 1,
          status: impactedStatus,
        },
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

    const { codecInput, card } = await packDentalCard(chart);
    const run = await runDentalCard(card);
    expect(run.shlink).toBeUndefined();
    expect(run.text.startsWith('{"resourceType":"Bundle"')).toBe(true);

    const byId = (id: string) => run.bundle.entry.find((e: any) => e.resource.id === id)?.resource;

    // 1. Custom ToothStatus escapes (coded + text-only)
    expect(byId("tooth-1").valueCodeableConcept).toEqual(impactedStatus);
    expect(byId("tooth-14").valueCodeableConcept).toEqual(fracturedStatus);

    // 2. Expanded built-in surfaces I, F, R + custom CodeableConcept surfaces
    const caries8 = byId("caries-8").valueCodeableConcept;
    expect(caries8.coding.map((c: any) => c.code)).toEqual(["surface-M", "surface-I", "surface-F"]);
    expect(caries8.text).toBe("M,I,F");

    const caries14 = byId("caries-14").valueCodeableConcept;
    expect(caries14.coding).toEqual([
      { system: CODE_SYSTEM, code: "surface-R", display: "Root/Cervical" },
      { system: "http://snomed.info/sct", code: "245652002", display: "Cervical surface of tooth" },
    ]);
    expect(caries14.text).toBe("R,Subgingival cervical margin");

    // 3. RestorativeKind escapes + single custom text-only surface (zero fake URIs)
    const rest8_0 = byId("restoration-8-0");
    expect(rest8_0.code.coding[0].code).toBe("restoration-composite");
    expect(rest8_0.valueCodeableConcept.coding.map((c: any) => c.code)).toEqual(["surface-I", "surface-F"]);

    const rest8_1 = byId("restoration-8-1");
    expect(rest8_1.code).toEqual(tempKind);
    expect(rest8_1.valueCodeableConcept).toEqual(customSurfaceText);

    const rest14_0 = byId("restoration-14-0");
    const rest14_1 = byId("restoration-14-1");
    const rest14Codes = [rest14_0.code, rest14_1.code];
    expect(rest14Codes).toContainEqual(onlayKind);
    expect(rest14Codes).toContainEqual({ text: "Cast post-and-core" });
    const onlayObs = rest14_0.code.text === onlayKind.text ? rest14_0 : rest14_1;
    expect(onlayObs.valueCodeableConcept.text).toBe("M,O,D");

    // Canonical determinism
    const reEnc = await encodeModel(chart);
    expect(reEnc.status).toBe(ST.OK);
    expect(reEnc.bytes).toEqual(codecInput);
  });

  test("embedded shlink: { ...chart, shlink } -> { bundle, shlink } and { shlink }-only -> { shlink }", async () => {
    const shlink: ShLink = {
      url: "https://dental.example.org/shl/cbct-and-radiographs",
      key: "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8",
      exp: 1807574400,
      flag: "LP",
      label: "Full-mouth radiographs & CBCT scan",
    };

    // 1. Clinical + shlink
    const withShlink: DentalChart = {
      ...SAMPLES["caries-recall"],
      shlink,
    };
    const packed1 = await packDentalCard(withShlink);
    const run1 = await runDentalCard(packed1.card);
    expect(run1.text.startsWith('{"bundle":{"resourceType":"Bundle"')).toBe(true);
    expect(run1.bundle).toBeDefined();
    expect(run1.shlink).toEqual(shlink);
    expect(bundleToModel(run1.bundle)).toEqual(SAMPLES["caries-recall"]);

    // 2. { shlink }-only (with non-HTTPS URL and custom flag)
    const linkOnly: DentalShLinkOnly = {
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

    // Partial clinical + shlink (missing examDate/teeth) must be rejected
    const badPartial = { patient: {}, shlink };
    expect((await encodeModel(JSON.stringify(badPartial))).status).toBe(ST.MALFORMED);
  });

  test("vectors/*.json verify end-to-end and docs have 0 retired terms", async () => {
    const manifest = JSON.parse(readFileSync(new URL("./codec.json", import.meta.url), "utf8"));
    expect(manifest.sha256).toBe(wasmHashHex);
    expect(manifest.wasmBytes).toBe(wasmBytes.length);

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
        const enc = await encodeModel(vec.model);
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

    for (const rel of ["README.md", "FORMAT.md", "MAPPING.md", "model.d.ts"]) {
      const txt = readFileSync(new URL(`./${rel}`, import.meta.url), "utf8");
      expect(checkSpecRetiredTerms(txt)).toEqual([]);
    }
  });
});

describe("malformed, corrupted, truncated, unsupported, and fuzz inputs (0 WASM traps)", () => {
  test("rejects empty, version 0, unsupported version, truncated, and trailing bytes cleanly", async () => {
    expect((await decodeInput(new Uint8Array([]))).status).toBe(ST.MALFORMED);
    expect((await decodeInput(new Uint8Array([0]))).status).toBe(ST.MALFORMED);
    expect((await decodeInput(new Uint8Array([2, 1, 2, 3, 4]))).status).toBe(ST.UNSUPPORTED);
    expect((await decodeInput(new Uint8Array([99, 0, 0, 0, 0]))).status).toBe(ST.UNSUPPORTED);

    const { codecInput, card } = await packDentalCard(SAMPLES["stage3-periodontitis"]);

    // Every truncated SHA-256 card is rejected cleanly by card framing check
    for (let len = 0; len < card.length; len++) {
      expect(() => parse(card.subarray(0, len))).toThrow();
    }

    // Every strict prefix of raw codec input never traps; if a prefix happens to be a valid
    // canonical encoding of another chart, re-encoding its decoded Bundle reproduces the prefix identically.
    let malformedPrefixes = 0;
    for (let len = 0; len < codecInput.length; len++) {
      const prefix = codecInput.subarray(0, len);
      const res = await decodeInput(prefix);
      expect([ST.OK, ST.MALFORMED]).toContain(res.status);
      if (res.status === ST.MALFORMED) {
        malformedPrefixes++;
      } else {
        const re = await encodeModel(bundleToModel(JSON.parse(res.text)));
        expect(re.status).toBe(ST.OK);
        expect(re.bytes).toEqual(prefix);
      }
    }
    expect(malformedPrefixes).toBeGreaterThan(codecInput.length / 2);

    // Trailing 0x00 byte is mathematically non-canonical (range-coder strips trailing zeros) and MUST be rejected.
    // Trailing non-zero byte either returns MALFORMED or lands on a distinct canonical chart that bijectively re-encodes to `padded`.
    for (const extra of [0x00, 0x01, 0xff]) {
      const padded = new Uint8Array(codecInput.length + 1);
      padded.set(codecInput);
      padded[codecInput.length] = extra;
      const res = await decodeInput(padded);
      if (extra === 0x00) {
        expect(res.status).toBe(ST.MALFORMED);
      } else {
        expect([ST.OK, ST.MALFORMED]).toContain(res.status);
        if (res.status === ST.OK) {
          const re = await encodeModel(bundleToModel(JSON.parse(res.text)));
          expect(re.status).toBe(ST.OK);
          expect(re.bytes).toEqual(padded);
        }
      }
    }

    // Extra unconsumed string in string pool must be rejected as MALFORMED
    const emptyChart: DentalChart = { patient: {}, examDate: "2026-01-01", teeth: [] };
    const emptyEnc = await encodeModel(emptyChart);
    expect(emptyEnc.status).toBe(ST.OK);
    expect(emptyEnc.bytes[0]).toBe(1); // version 1
    expect(emptyEnc.bytes[1]).toBe(0); // empty pool section
    const withExtraStr = new Uint8Array([
      emptyEnc.bytes[0]!,
      6, // raw pool: "extra\0"
      0x65, 0x78, 0x74, 0x72, 0x61, 0x00,
      ...emptyEnc.bytes.subarray(2),
    ]);
    expect((await decodeInput(withExtraStr)).status).toBe(ST.MALFORMED);

    // Unsupported string pool mode 3 must be rejected as UNSUPPORTED
    const badPoolMode = new Uint8Array([
      emptyEnc.bytes[0]!,
      0b11_000001,
      0x00,
      ...emptyEnc.bytes.subarray(2),
    ]);
    expect((await decodeInput(badPoolMode)).status).toBe(ST.UNSUPPORTED);

    // Corrupting SHA-256 card check bytes fails before codec runs
    const badCard = card.slice();
    badCard[badCard.length - 1]! ^= 0x01;
    expect(() => parse(badCard)).toThrow();

    // Host runCodec surfaces CodecError cleanly on bad codec input
    await expect(runCodec(wasmMod, new Uint8Array([1, 0xff, 0xff, 0xff, 0xff]))).rejects.toBeInstanceOf(CodecError);
  });

  test("200 pseudo-random fuzz inputs never trap WASM", async () => {
    let seed = 0x1234_5678;
    const nextByte = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return (seed >>> 24) & 0xff;
    };
    for (let i = 0; i < 200; i++) {
      const len = i % 160;
      const buf = new Uint8Array(len);
      if (len > 0) buf[0] = i % 5 === 0 ? nextByte() : 1;
      for (let j = 1; j < len; j++) buf[j] = nextByte();
      const res = await decodeInput(buf);
      expect([ST.OK, ST.MALFORMED, ST.UNSUPPORTED, ST.LIMIT]).toContain(res.status);
    }
  });

  test("shc_encode refuses invalid models with MALFORMED (never drops or approximates)", async () => {
    const badInputs: unknown[] = [
      {},
      { patient: {}, examDate: "2026-02-30", teeth: [] },
      { patient: {}, examDate: "1999-12-31", teeth: [] },
      { patient: {}, examDate: "2026-04-01", teeth: [{ tooth: 0, status: "present" }] },
      { patient: {}, examDate: "2026-04-01", teeth: [{ tooth: 33, status: "present" }] },
      {
        patient: {},
        examDate: "2026-04-01",
        teeth: [
          { tooth: 3, status: "present" },
          { tooth: 3, status: "present" },
        ],
      },
      { patient: {}, examDate: "2026-04-01", teeth: [{ tooth: 3, status: "present", probingMm: [16, 2, 2, 2, 2, 2] }] },
      { patient: {}, examDate: "2026-04-01", teeth: [{ tooth: 3, status: "present", marginMm: [-11, 0, 0, 0, 0, 0] }] },
      { patient: {}, examDate: "2026-04-01", teeth: [{ tooth: 1, status: "missing", probingMm: [2, 2, 2, 2, 2, 2] }] },
      { patient: {}, examDate: "2026-04-01", teeth: [{ tooth: 14, status: "implant", caries: ["O"] }] },
      { patient: {}, examDate: "2026-04-01", teeth: [{ tooth: 3, status: "present", caries: [] }] },
      { patient: {}, examDate: "2026-04-01", teeth: [], note: "x".repeat(129) },
      { patient: {}, examDate: "2026-04-01", teeth: [], unknownField: 1 },
    ];
    for (const bad of badInputs) {
      const r = await encodeModel(JSON.stringify(bad));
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
      const fhirBytes = run.outputBytes;
      const fhirText = JSON.stringify(run.bundle);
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
  });
});
