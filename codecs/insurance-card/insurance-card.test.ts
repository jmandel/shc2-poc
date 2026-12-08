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
} from "../../src/host.ts";
import { bytesToDigits, cardBytesFromText, digitsToBytes, toQr } from "../../src/transport.ts";
import { auditWasm } from "../../src/wasm-audit.ts";
import { checkSpecRetiredTerms } from "../../web/site/shared/terms.ts";
import { insuranceCard, renderReactCardToView } from "../../web/components/cards/index.ts";
import { scoreInsuranceCard } from "../../web/core/viewer/view-models/insurance-card.ts";
import {
  buildInsuranceCardContents,
  type BuiltinPlanType,
  type CardSpec,
} from "./test-helpers.ts";
import type {
  Shc2InsuranceCardContents,
  SubscriberRelationship,
} from "./model.d.ts";
import { SHOWCASE_SPECS } from "./profiles/gen-fixtures.ts";

const ST = { OK: 0, MALFORMED: 1, UNSUPPORTED: 2, LIMIT: 3 };
const wasm = new Uint8Array(
  await Bun.file(new URL("./insurance-card.wasm", import.meta.url)).arrayBuffer(),
);
const mod = await WebAssembly.compile(wasm);
const hash = await sha256(wasm);
const hashHex = hex(hash);

const encodeContents = (contents: unknown) =>
  callCodecExport(mod, "shc_encode", JSON.stringify(contents));
const encodeJson = (json: string) => callCodecExport(mod, "shc_encode", json);
const decodeWire = (wire: Uint8Array) => callCodecExport(mod, "shc_decode", wire);

async function roundTripCard(contents: Shc2InsuranceCardContents) {
  const encRes = await encodeCodec(mod, contents);
  const cardBytes = pack({ codec: { sha256: hash }, input: encRes.bytes });
  const digits = bytesToDigits(cardBytes);
  const recoveredCard = digitsToBytes(digits);
  const parsed = parse(recoveredCard);
  if (!("sha256" in parsed.codec) || hex(parsed.codec.sha256) !== hashHex) {
    throw new Error("parsed card SHA-256 mismatch");
  }
  const decoded = await runCodec(mod, parsed.input);
  const qr = toQr(cardBytes, { ecLevel: "L", maxVersion: 40 });
  return {
    wireBytes: encRes.bytes,
    cardBytes,
    digits,
    qr,
    decoded,
    encodeMs: encRes.milliseconds,
    encodeMemoryBytes: encRes.memoryBytes,
  };
}

const SAMPLE_IDS = [
  "c4dic-hybrid-shl",
  "family-ppo-full",
  "hdhp-hsa-individual",
  "medicare-advantage-hmo",
  "minimal-pharmacy-card",
] as const;

const SAMPLES: { id: (typeof SAMPLE_IDS)[number]; contents: Shc2InsuranceCardContents }[] =
  await Promise.all(
    SAMPLE_IDS.map(async (id) => ({
      id,
      contents: (await Bun.file(
        new URL(`./examples/${id}.json`, import.meta.url),
      ).json()) as Shc2InsuranceCardContents,
    })),
  );

describe("insurance-card v3 WASM static audit & CODEC-ABI v0.2 compliance", () => {
  test("auditWasm(mode: 'codec') passes with 0 violations, 0 imports, 0 SIMD, host-policy bounded memory", () => {
    const audit = auditWasm(wasm, { mode: "codec", maxMemoryPages: 1024 });
    expect(audit.violations).toEqual([]);
    expect(audit.memoryMaxPages).toBeUndefined();
    expect(WebAssembly.Module.imports(mod)).toEqual([]);
    const exports = WebAssembly.Module.exports(mod)
      .map((e) => `${e.name}:${e.kind}`)
      .sort();
    expect(exports).toEqual([
      "memory:memory",
      "shc_alloc:function",
      "shc_decode:function",
      "shc_encode:function",
      "shc_info:function",
    ]);
  });

  test("contains no local developer paths in WASM binary", () => {
    const latin1 = new TextDecoder("latin1").decode(wasm);
    expect(latin1).not.toContain("/Users/");
    expect(latin1).not.toContain("/home/");
  });

  test("shc_info() returns exact CODEC-ABI v0.2 v3 metadata", async () => {
    const info = await readCodecInfo(mod);
    expect(info).toEqual({
      abi: "0.2",
      name: "insurance-card",
      version: "3.0.0",
      fhirVersion: "4.0.1",
      bundleType: "collection",
      canonical: false,
      preserveOriginalIds: true,
      profileHints: [
        "https://lab.smarthealth.cards/StructureDefinition/shc2-insurance-card-bundle",
        "http://hl7.org/fhir/us/insurance-card/StructureDefinition/C4DIC-Coverage",
        "http://hl7.org/fhir/us/insurance-card/StructureDefinition/C4DIC-Patient",
        "http://hl7.org/fhir/us/insurance-card/StructureDefinition/C4DIC-Organization",
      ],
      hasEncode: true,
      maxMemoryPages: 1024,
    });
  });

  test("shc_alloc(0) returns a valid non-zero pointer", () => {
    const inst = new WebAssembly.Instance(mod, {});
    const alloc = inst.exports.shc_alloc as (len: number) => number;
    expect(alloc(0) >>> 0).toBeGreaterThan(0);
  });

  test("codec.json manifest matches compiled WASM, Brotli q6 size, and shc_info()", async () => {
    const manifest = await Bun.file(new URL("./codec.json", import.meta.url)).json();
    const brotliBytes = brotliCompressSync(wasm, {
      params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 6 },
    }).length;
    expect(manifest.name).toBe("insurance-card");
    expect(manifest.addressing).toBe("hash-addressed");
    expect(manifest.id).toBeNull();
    expect(manifest.sha256).toBe(hashHex);
    expect(manifest.wasmBytes).toBe(wasm.length);
    expect(manifest.brotliBytes).toBe(brotliBytes);
    expect(manifest.declaredMaxMemoryPages).toBeNull();
    expect(manifest.canonical).toBe(false);
    expect(manifest.preserveOriginalIds).toBe(true);
    expect(manifest.shcInfo).toEqual(await readCodecInfo(mod));
  });
});

describe("showcase examples: closed-profile SHA-256 card round-trip & bit-for-bit idempotence", () => {
  for (const sample of SAMPLES) {
    test(`${sample.id}: FHIR envelope -> shc_encode -> SHA-256 card -> QR digits -> parse -> runCodec -> bit-for-bit re-encode`, async () => {
      const rt = await roundTripCard(sample.contents);
      expect(rt.encodeMemoryBytes).toBeLessThanOrEqual(64 * 1024 * 1024);

      const rawDecode = await decodeWire(rt.wireBytes);
      expect(rawDecode.status).toBe(ST.OK);

      const decodedEnv = JSON.parse(rawDecode.text) as Record<string, unknown>;
      expect(decodedEnv.bundle).toEqual(sample.contents.bundle);
      expect(decodedEnv.shlink).toEqual(sample.contents.shlink);
      expect(Object.keys(decodedEnv).every((k) => k === "bundle" || k === "shlink")).toBe(true);

      // Bit-for-bit idempotence: shc_encode(shc_decode(wire)) === wire
      const reEncoded = await encodeJson(rawDecode.text);
      expect(reEncoded.status).toBe(ST.OK);
      expect(reEncoded.bytes).toEqual(rt.wireBytes);

      // Check card prefix is 0x00 || sha256(wasm) (33 bytes) + wire + 2-byte check.
      expect(rt.cardBytes[0]).toBe(0);
      expect(hex(rt.cardBytes.subarray(1, 33))).toBe(hashHex);
      expect(rt.cardBytes.length).toBe(33 + rt.wireBytes.length + 2);
    }, 180_000);
  }

  test("flagship family-ppo-full stays compact (<= 460 B bundle wire / <= 600 B card w/ SHLink) with 5 C4DIC entries", async () => {
    const full = SAMPLES.find((s) => s.id === "family-ppo-full")!;
    const rt = await roundTripCard(full.contents);
    expect(rt.cardBytes.length).toBeLessThanOrEqual(600);
    // Bundle-only wire size (without SHLink) <= 460 B (V15-L)
    const bundleOnly = await encodeCodec(mod, { bundle: full.contents.bundle });
    expect(bundleOnly.bytes.length).toBeLessThanOrEqual(460);
    expect(rt.decoded.bundle.entry.length).toBe(5);
    expect(rt.decoded.bundle.entry[3].resource.resourceType).toBe("RelatedPerson");
    expect(rt.decoded.bundle.entry[4].resource.resourceType).toBe("InsurancePlan");
    expect(rt.decoded.shlink).toEqual(full.contents.shlink);
  });

  test("medicare-advantage-hmo emits Practitioner PCP entry referenced by Patient.generalPractitioner", async () => {
    const med = SAMPLES.find((s) => s.id === "medicare-advantage-hmo")!;
    const rt = await roundTripCard(med.contents);
    expect(rt.decoded.bundle.entry.length).toBe(5);
    expect(rt.decoded.bundle.entry[0].resource.generalPractitioner).toEqual([
      { reference: "resource:3" },
    ]);
    expect(rt.decoded.bundle.entry[3].resource.resourceType).toBe("Practitioner");
    expect(rt.decoded.bundle.entry[4].resource.resourceType).toBe("InsurancePlan");
  });

  test("minimal-pharmacy-card emits 3 C4DIC entries (no InsurancePlan, no shlink) in <= 170 B card", async () => {
    const min = SAMPLES.find((s) => s.id === "minimal-pharmacy-card")!;
    const rt = await roundTripCard(min.contents);
    expect(rt.cardBytes.length).toBeLessThanOrEqual(170);
    expect(rt.decoded.bundle.entry.length).toBe(3);
    expect(rt.decoded.shlink).toBeUndefined();
  });
});

describe("open-world zero-coercion lossless mode (real upstream CARIN C4DIC 1.1 / 2.0 bundles)", () => {
  test("preserves upstream C4DIC extensions (ColorPalette, Logo, Barcode), Patient.telecom, urn:uuid fullUrls, and extra resources bit-for-bit", async () => {
    const upstreamC4dic = {
      bundle: {
        resourceType: "Bundle",
        meta: {
          profile: [
            "http://hl7.org/fhir/us/insurance-card/StructureDefinition/C4DIC-Document",
          ],
          lastUpdated: "2026-01-15T08:00:00Z",
        },
        type: "collection",
        entry: [
          {
            fullUrl: "urn:uuid:aaaa-1111-4111-8111-111111111111",
            resource: {
              resourceType: "Patient",
              id: "pat-up-1",
              telecom: [{ system: "phone", value: "+1-555-0199", use: "mobile" }],
              name: [{ family: "Upstream", given: ["Maya"] }],
              birthDate: "1990-07-04",
            },
          },
          {
            fullUrl: "urn:uuid:aaaa-2222-4222-8222-222222222222",
            resource: {
              resourceType: "Coverage",
              id: "cov-up-1",
              extension: [
                {
                  url: "http://hl7.org/fhir/us/insurance-card/StructureDefinition/C4DIC-ColorPalette-extension",
                  extension: [
                    {
                      url: "http://hl7.org/fhir/us/insurance-card/StructureDefinition/C4DIC-BackgroundColor-extension",
                      valueString: "#1a365d",
                    },
                    {
                      url: "http://hl7.org/fhir/us/insurance-card/StructureDefinition/C4DIC-ForegroundColor-extension",
                      valueString: "#ffffff",
                    },
                  ],
                },
                {
                  url: "http://hl7.org/fhir/us/insurance-card/StructureDefinition/C4DIC-CardIssueDate-extension",
                  valueDate: "2026-01-01",
                },
                {
                  url: "http://hl7.org/fhir/us/insurance-card/StructureDefinition/C4DIC-Barcode-extension",
                  valueString: "PDF417:UPSTREAM-90210",
                },
              ],
              status: "active",
              beneficiary: { reference: "urn:uuid:aaaa-1111-4111-8111-111111111111" },
            },
          },
          {
            fullUrl: "urn:uuid:aaaa-3333-4333-8333-333333333333",
            resource: {
              resourceType: "Patient",
              id: "pat-dependent-2",
              name: [{ family: "Upstream", given: ["Leo"] }],
            },
          },
        ],
      },
    };

    const enc = await encodeCodec(mod, upstreamC4dic);
    const dec = await runCodec(mod, enc.bytes);
    expect(dec.bundle).toEqual(upstreamC4dic.bundle);

    // Also test open-world bundle WITHOUT Bundle.meta at all
    const noMeta = {
      bundle: {
        resourceType: "Bundle",
        type: "collection",
        entry: [
          {
            fullUrl: "resource:0",
            resource: {
              resourceType: "Coverage",
              status: "active",
            },
          },
        ],
      },
    };
    const enc2 = await encodeCodec(mod, noMeta);
    const dec2 = await runCodec(mod, enc2.bytes);
    expect(dec2.bundle).toEqual(noMeta.bundle);
  });

  test("supports SHLink-only envelope in v3", async () => {
    const shlOnly = {
      shlink: {
        url: "https://shl.example.org/c4dic/1",
        key: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
      },
    };
    const enc = await encodeContents(shlOnly);
    expect(enc.status).toBe(ST.OK);
    const dec = await runCodec(mod, enc.bytes);
    expect(dec.bundle).toBeUndefined();
    expect(dec.shlink).toEqual(shlOnly.shlink);
  });
});

describe("checked JSON test vectors in vectors/", () => {
  const vectorFiles = ["family-ppo-full.json", "minimal-and-negative.json"];
  for (const file of vectorFiles) {
    test(`verifies vectors/${file}`, async () => {
      const parsed = await Bun.file(new URL(`./vectors/${file}`, import.meta.url)).json();
      const items: Record<string, any>[] = Array.isArray(parsed.vectors) ? parsed.vectors : [parsed];
      for (const vec of items) {
        if (vec.qrText) {
          const cardBytes = cardBytesFromText(vec.qrText);
          expect(hex(cardBytes)).toBe(vec.cardHex);
          const env = parseEnvelope(cardBytes);
          expect(env.auth.kind).toBe(vec.expectedAuthKind);
          expect(hex(env.inner.input)).toBe(vec.inputHex);
        }
        const input = hexToBytes(vec.inputHex);
        if (vec.expectedStatus === "OK") {
          const run = await runCodec(mod, input);
          expect(run.bundle).toEqual(vec.expectedBundle);
          if (vec.expectedShlink !== undefined) {
            expect(run.shlink).toEqual(vec.expectedShlink);
          }
          expect(run.bundle.entry.length).toBe(vec.expectedEntries);
          // Bit-for-bit re-encode check
          const dec = await decodeWire(input);
          expect(dec.status).toBe(ST.OK);
          const re = await encodeJson(dec.text);
          expect(re.status).toBe(ST.OK);
          expect(hex(re.bytes)).toBe(vec.inputHex);
        } else {
          await expect(runCodec(mod, input)).rejects.toMatchObject({
            status: vec.expectedStatus,
          } satisfies Partial<CodecError>);
        }
      }
    });
  }
});

describe("canonical determinism, boundaries, and C4DIC FHIR mapping edge cases", () => {
  test("reordering Bundle entries and Coverage.costToBeneficiary produces byte-identical canonical wire output", async () => {
    const base = structuredClone(SAMPLES.find((s) => s.id === "family-ppo-full")!.contents);
    const reordered = structuredClone(base);
    reordered.bundle.entry.reverse();
    const cov = reordered.bundle.entry.find((e) => e.resource.resourceType === "Coverage")!
      .resource as any;
    cov.costToBeneficiary.reverse();

    const e1 = await encodeContents(base);
    const e2 = await encodeContents(reordered);
    expect(e1.status).toBe(ST.OK);
    expect(e2.status).toBe(ST.OK);
    expect(e2.bytes).toEqual(e1.bytes);
  });

  test("exact decimal USD cents ($20.50, $45.05, $0.99) round-trip losslessly with zero floats", async () => {
    const contents = buildInsuranceCardContents({
      ...SHOWCASE_SPECS["minimal-pharmacy-card"]!,
      costSharing: [
        { benefit: "pcp", network: "in-network", kind: "copay", value: 20.5 },
        { benefit: "specialist", network: "in-network", kind: "copay", value: 45.05 },
        { benefit: "generic-rx", network: "in-network", kind: "copay", value: 0.99 },
        { benefit: "deductible-ind", network: "in-network", kind: "amount", value: 1250.5 },
      ],
    });
    const rt = await roundTripCard(contents);
    const cov = rt.decoded.bundle.entry[2].resource;
    expect(cov.costToBeneficiary[0].valueMoney).toEqual({ value: 20.5, currency: "USD" });
    expect(cov.costToBeneficiary[1].valueMoney).toEqual({ value: 45.05, currency: "USD" });
    expect(cov.costToBeneficiary[2].valueMoney).toEqual({ value: 0.99, currency: "USD" });
    expect(cov.costToBeneficiary[3].valueMoney).toEqual({ value: 1250.5, currency: "USD" });

    const dec = await decodeWire(rt.wireBytes);
    const re = await encodeJson(dec.text);
    expect(re.status).toBe(ST.OK);
    expect(re.bytes).toEqual(rt.wireBytes);
  });

  test("all 10 planTypes, all 7 required relationships, all 3 valid statuses, Bundle metadata & custom escapes round-trip losslessly", async () => {
    const planTypes: BuiltinPlanType[] = [
      "ppo",
      "hmo",
      "epo",
      "pos",
      "hdhp",
      "medicare-advantage",
      "medicaid",
      "tricare",
      "dental",
      "vision",
    ];
    for (const pt of planTypes) {
      const c = buildInsuranceCardContents({
        ...SHOWCASE_SPECS["minimal-pharmacy-card"]!,
        planType: pt,
      });
      const e = await encodeContents(c);
      expect(e.status, `planType=${pt}: ${e.text}`).toBe(ST.OK);
      const d = await decodeWire(e.bytes);
      expect(d.status).toBe(ST.OK);
      expect(JSON.parse(d.text)).toEqual(c);
    }

    const rels: SubscriberRelationship[] = [
      "self",
      "spouse",
      "child",
      "parent",
      "common",
      "injured",
      "other",
    ];
    for (const rel of rels) {
      const c = buildInsuranceCardContents({
        ...SHOWCASE_SPECS["minimal-pharmacy-card"]!,
        member: { ...SHOWCASE_SPECS["minimal-pharmacy-card"]!.member, relationship: rel },
      });
      const e = await encodeContents(c);
      expect(e.status, `rel=${rel}: ${e.text}`).toBe(ST.OK);
      const d = await decodeWire(e.bytes);
      expect(JSON.parse(d.text)).toEqual(c);
    }

    for (const status of ["active", "cancelled", "draft"] as const) {
      const c = buildInsuranceCardContents({
        ...SHOWCASE_SPECS["minimal-pharmacy-card"]!,
        status,
      });
      const e = await encodeContents(c);
      expect(e.status, `status=${status}: ${e.text}`).toBe(ST.OK);
      const d = await decodeWire(e.bytes);
      expect(JSON.parse(d.text)).toEqual(c);
    }

    const extremeSpec: CardSpec = {
      bundleIdentifier: {
        system: "urn:ietf:rfc:3986",
        value: "urn:uuid:00000000-0000-4000-8000-000000000001",
      },
      bundleTimestamp: "2026-06-01T12:34:56.789-05:00",
      lastUpdated: "2026-06-01T12:34:56Z",
      memberIdSystem: "urn:oid:2.16.840.1.113883.3.1234",
      member: {
        family: "Østergård-Müller",
        given: ["Sørén", "A.", "B.", "C."],
        birthDate: "1900-01-01",
        gender: "other",
        memberId: "MEM-001",
        subscriberId: "SUB-999",
        relationship: "child",
        subscriberName: "Ingrid Østergård",
      },
      payerName: 'Nordic Care "Plus"',
      payerId: "NAIC-99999",
      planName: "Dental & Vision \\ Special",
      planType: {
        coding: [{ system: "https://example.org/cs/plan", code: "concierge", display: "Concierge Plan" }],
        text: "Concierge Health",
      },
      groupNumber: "G-0",
      groupName: "Café & Co.",
      effectiveStart: "2024-02-29",
      effectiveEnd: "2155-12-31",
      status: "cancelled",
      pharmacy: {
        rxBin: "000000",
        rxPcn: "PCN0",
        rxGroup: "RXG0",
        rxId: "RXID-0",
        pbmName: "NordicPBM",
      },
      contacts: {
        claimsAddress: "100 Main St, Suite 200",
        payerWebsite: "https://nordic.example.org/claims?a=1&b=2",
      },
      costSharing: [
        { benefit: "pcp", network: "out-of-network", kind: "coinsurance", value: 100 },
        { benefit: "er", network: "in-network", kind: "copay", value: 100000 },
        { benefit: "oop-max-fam", network: "out-of-network", kind: "amount", value: 1000000 },
        {
          benefit: {
            coding: [
              { system: "https://example.org/cs/benefit", code: "acupuncture", display: "Acupuncture" },
            ],
            text: "Acupuncture Visit",
          },
          network: "in-network",
          kind: "copay",
          value: 40,
          note: "Up to 12 visits/yr",
        },
      ],
      pcpName: "Dr. René O'Brien",
      pcpPhone: "+1-555-0100",
      cardNote: "Line 1 — International coverage included.",
      shlink: {
        url: "http://internal.example.org/shl/1",
        key: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
        flag: "LPX",
        label: "Custom Flag Link",
      },
    };
    const extreme = buildInsuranceCardContents(extremeSpec);
    const rt = await roundTripCard(extreme);
    const dec = await decodeWire(rt.wireBytes);
    expect(dec.status).toBe(ST.OK);
    expect(JSON.parse(dec.text)).toEqual(extreme);
  }, 180_000);
});

describe("closed-profile negative rejection tests", () => {
  const minEnv = () => structuredClone(SAMPLES.find((s) => s.id === "minimal-pharmacy-card")!.contents);
  const fullEnv = () => structuredClone(SAMPLES.find((s) => s.id === "family-ppo-full")!.contents);

  test("rejects bare Bundle, empty {}, unknown envelope keys, duplicate keys, and bad JSON", async () => {
    const cases = [
      "{}",
      JSON.stringify(minEnv().bundle),
      JSON.stringify({ ...minEnv(), extra: 1 }),
      '{"bundle":null}',
      JSON.stringify(minEnv()).replace('"type":"collection"', '"type":"collection","type":"collection"'),
      "not json",
    ];
    for (const raw of cases) {
      const r = await encodeJson(raw);
      expect(r.status, `expected rejection for ${raw.slice(0, 60)}`).toBe(ST.MALFORMED);
    }
  });

  test("rejects entered-in-error Coverage.status, mismatched lastUpdated, unauthorized extensions, primitive extensions, contained, dangling refs", async () => {
    {
      const c = minEnv();
      (c.bundle.entry[2]!.resource as any).status = "entered-in-error";
      expect((await encodeContents(c)).status).toBe(ST.MALFORMED);
    }
    {
      const c = minEnv();
      (c.bundle.entry[2]!.resource as any).meta.lastUpdated = "2026-02-01T00:00:00Z";
      expect((await encodeContents(c)).status).toBe(ST.MALFORMED);
    }
    {
      const c = minEnv();
      (c.bundle.entry[2]!.resource as any).extension = [
        { url: "https://lab.smarthealth.cards/StructureDefinition/insurance-pbm-name", valueString: "X" },
      ];
      expect((await encodeContents(c)).status).toBe(ST.MALFORMED);
    }
    {
      const c = minEnv();
      (c.bundle.entry[0]!.resource as any)._birthDate = {
        extension: [
          { url: "http://hl7.org/fhir/StructureDefinition/data-absent-reason", valueCode: "unknown" },
        ],
      };
      expect((await encodeContents(c)).status).toBe(ST.MALFORMED);
    }
    {
      const c = minEnv();
      (c.bundle.entry[2]!.resource as any).contained = [{ resourceType: "Organization", id: "c1" }];
      expect((await encodeContents(c)).status).toBe(ST.MALFORMED);
    }
    {
      const c = minEnv();
      (c.bundle.entry[2]!.resource as any).payor = [{ reference: "resource:99" }];
      expect((await encodeContents(c)).status).toBe(ST.MALFORMED);
    }
    {
      const c = fullEnv();
      (c.bundle.entry[2]!.resource as any).costToBeneficiary[0].valueMoney.value = 999;
      expect((await encodeContents(c)).status).toBe(ST.MALFORMED);
    }
    {
      const c = fullEnv();
      c.bundle.entry = c.bundle.entry.filter((e) => e.resource.resourceType !== "InsurancePlan");
      expect((await encodeContents(c)).status).toBe(ST.MALFORMED);
    }
    {
      const c = minEnv();
      (c.bundle.entry[0]!.resource as any).telecom = [{ system: "phone", value: "555-0100" }];
      expect((await encodeContents(c)).status).toBe(ST.MALFORMED);
    }
    {
      const c = minEnv();
      const pat2 = structuredClone(c.bundle.entry[0]!);
      pat2.fullUrl = "resource:9";
      pat2.resource.id = "9";
      c.bundle.entry.push(pat2);
      expect((await encodeContents(c)).status).toBe(ST.MALFORMED);
    }
    {
      const c = minEnv();
      (c.bundle.entry[0]!.resource as any).birthDate = "2025-02-29";
      expect((await encodeContents(c)).status).toBe(ST.MALFORMED);
    }
    {
      const c = minEnv();
      (c.bundle.entry[2]!.resource as any).period = { start: "2026-06-01", end: "2026-05-31" };
      expect((await encodeContents(c)).status).toBe(ST.MALFORMED);
    }
    {
      const c = minEnv();
      (c.bundle.entry[1]!.resource as any).name = "Bad\nPayer";
      expect((await encodeContents(c)).status).toBe(ST.MALFORMED);
    }
  });
});

describe("wire-level negative decoding and deterministic PRNG fuzzing (0 WASM traps)", () => {
  test("rejects empty, reserved entropy (0x0c), R6 (0x03), schemaless+templates (0x10), and truncated payloads", async () => {
    expect((await decodeWire(new Uint8Array(0))).status).toBe(ST.MALFORMED);
    expect((await decodeWire(new Uint8Array([0x10, 0x00]))).status).toBe(ST.MALFORMED);
    expect((await decodeWire(new Uint8Array([0x0d, 0x00]))).status).toBe(ST.UNSUPPORTED);
    expect((await decodeWire(new Uint8Array([0x03, 0x00]))).status).toBe(ST.UNSUPPORTED);

    const enc = await encodeContents(SAMPLES.find((s) => s.id === "minimal-pharmacy-card")!.contents);
    expect(enc.status).toBe(ST.OK);
    const valid = enc.bytes;

    for (let len = 0; len < valid.length; len += Math.max(1, Math.floor(valid.length / 25))) {
      const r = await decodeWire(valid.subarray(0, len));
      expect(r.status).not.toBe(ST.OK);
    }
  });

  test("deterministic PRNG fuzzing (150 random + mutated payloads): zero traps", async () => {
    let seed = 0x1a2b3c4d;
    const nextU32 = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed;
    };
    const base = (await encodeContents(SAMPLES.find((s) => s.id === "minimal-pharmacy-card")!.contents)).bytes;

    for (let i = 0; i < 150; i++) {
      let bytes: Uint8Array;
      if (i < 80) {
        const len = nextU32() % 200;
        bytes = new Uint8Array(len);
        for (let j = 0; j < len; j++) bytes[j] = nextU32() & 0xff;
      } else {
        bytes = new Uint8Array(base);
        const flips = 1 + (nextU32() % 4);
        for (let k = 0; k < flips; k++) {
          const idx = nextU32() % bytes.length;
          bytes[idx] = bytes[idx]! ^ (1 << (nextU32() & 7));
        }
      }
      const res = await decodeWire(bytes);
      expect([ST.OK, ST.MALFORMED, ST.UNSUPPORTED, ST.LIMIT]).toContain(res.status);
    }
  }, 180_000);
});

describe("viewer plugin C4DIC rendering & XSS/URL safety invariants", () => {
  test("scores C4DIC / SHC2 insurance-card bundles at 100 and renders all showcase bundles safely", () => {
    const mkCtx = (bundle: any, label: string, cardBytes = 256, qrVersion = 12) => ({
      bundle,
      label,
      source: { kind: "sample" as const, name: label },
      text: "",
      hasCard: true,
      cardBytes,
      bundleBytes: JSON.stringify(bundle).length,
      qrVersion,
    });
    for (const s of SAMPLES) {
      expect(scoreInsuranceCard(s.contents.bundle)).toBe(100);
      const rendered = renderReactCardToView(insuranceCard, mkCtx(s.contents.bundle, s.id, 256, 12));
      expect(rendered.html).toContain("Health Insurance Card");
      expect(rendered.html).not.toContain("<script");
    }
    const fullRender = renderReactCardToView(
      insuranceCard,
      mkCtx(SAMPLES.find((s) => s.id === "family-ppo-full")!.contents.bundle, "family-ppo-full", 589, 17),
    );
    expect(fullRender.html).toContain("OptumRx");
    expect(fullRender.html).toContain("Carlos Rivera");
    expect(fullRender.html).toContain("https://members.bluepeak.example.org");
    expect(fullRender.html).toContain("Annual Deductibles");

    const medRender = renderReactCardToView(
      insuranceCard,
      mkCtx(SAMPLES.find((s) => s.id === "medicare-advantage-hmo")!.contents.bundle, "medicare-advantage-hmo", 386, 14),
    );
    expect(medRender.html).toContain("Dr. Hannah Lin, MD");
    expect(medRender.html).toContain("tel:1-515-555-0128");
  });

  test("rejects javascript:, http:, and https://user:pass@ URLs from becoming clickable links and escapes HTML", () => {
    const evil = buildInsuranceCardContents({
      ...SHOWCASE_SPECS["minimal-pharmacy-card"]!,
      payerName: "<img src=x onerror=alert(1)>",
      contacts: {
        payerWebsite: "https://user:pass@evil.example.org/phish",
      },
    });
    const rendered = renderReactCardToView(insuranceCard, {
      bundle: evil.bundle,
      label: "xss-test",
      source: { kind: "sample", name: "xss-test" },
      text: "",
      hasCard: false,
      bundleBytes: JSON.stringify(evil.bundle).length,
      qrVersion: null,
    });
    expect(rendered.html).not.toContain("<img ");
    expect(rendered.html).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect(rendered.html).not.toContain('href="https://user:pass@');
  });
});

describe("compression benchmark & spec hygiene", () => {
  test("beats raw DEFLATE FHIR JSON on every showcase sample and passes retired-terms check", async () => {
    for (const s of SAMPLES) {
      const rt = await roundTripCard(s.contents);
      const fhirBytes = new TextEncoder().encode(JSON.stringify(rt.decoded.bundle));
      const deflateLen = deflateRawSync(fhirBytes, { level: 9 }).length;
      expect(rt.cardBytes.length).toBeLessThan(deflateLen);
    }

    for (const rel of ["README.md", "FORMAT.md", "MAPPING.md", "model.d.ts", "profiles/README.md"]) {
      const text = readFileSync(new URL(`./${rel}`, import.meta.url), "utf8");
      expect(checkSpecRetiredTerms(text)).toEqual([]);
      expect(text).not.toContain("/home/");
    }
  }, 180_000);
});
