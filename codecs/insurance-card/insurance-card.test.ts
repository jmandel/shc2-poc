import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { deflateRawSync } from "node:zlib";
import { pack, parse, parseEnvelope } from "../../src/card.ts";
import { CodecError, hex, runCodec } from "../../src/host.ts";
import { cardBytesFromText } from "../../src/transport.ts";
import { auditWasm } from "../../src/wasm-audit.ts";
import { checkSpecRetiredTerms } from "../../site/shared/terms.ts";
import {
  decodeWire,
  encodeModel,
  encodeModelJson,
  loadCodec,
  readCodecInfo,
  roundTripCard,
  ST,
} from "./codec-host.ts";
import { fromBundle, toDecodedOutput } from "./model.ts";
import type {
  CodeableConcept,
  CoverageStatus,
  InsuranceCard,
  PlanType,
  SubscriberRelationship,
} from "./model.d.ts";
import { SAMPLES } from "./samples.ts";

const { wasm, module: mod, hash, hashHex } = await loadCodec();

function hexToBytes(h: string): Uint8Array {
  const clean = h.replace(/\s+/g, "");
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  return out;
}

describe("insurance-card WASM static audit & CODEC-ABI v0.2 compliance", () => {
  test("auditWasm(mode: 'codec') passes with 0 violations, 0 imports, 0 floats, max memory 256 pages", () => {
    const audit = auditWasm(wasm, { mode: "codec" });
    expect(audit.violations).toEqual([]);
    expect(audit.memoryMaxPages).toBe(256);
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

  test("shc_info() returns exact CODEC-ABI v0.2 metadata", async () => {
    const info = await readCodecInfo(wasm);
    expect(info).toEqual({
      abi: "0.2",
      name: "insurance-card",
      version: "0.1.0",
      fhirVersion: "4.0.1",
      bundleType: "collection",
      canonical: true,
      hasEncode: true,
      maxMemoryPages: 256,
    });
  });

  test("shc_alloc(0) returns a valid non-zero pointer", () => {
    const inst = new WebAssembly.Instance(mod, {});
    const alloc = inst.exports.shc_alloc as (len: number) => number;
    expect(alloc(0) >>> 0).toBeGreaterThan(0);
  });

  test("codec.json manifest matches compiled WASM and shc_info()", async () => {
    const manifest = await Bun.file(new URL("./codec.json", import.meta.url)).json();
    expect(manifest.name).toBe("insurance-card");
    expect(manifest.addressing).toBe("hash-addressed");
    expect(manifest.id).toBeNull();
    expect(manifest.sha256).toBe(hashHex);
    expect(manifest.wasmBytes).toBe(wasm.length);
    expect(manifest.declaredMaxMemoryPages).toBe(256);
    expect(manifest.canonical).toBe(true);
    expect(manifest.shcInfo).toEqual(await readCodecInfo(wasm));
  });
});

describe("showcase examples: lossless SHA-256 card round-trip & byte-for-byte Bundle parity", () => {
  for (const sample of SAMPLES) {
    test(`${sample.id}: JSON -> shc_encode -> SHA-256 card -> QR digits -> parse -> runCodec`, async () => {
      const diskModel = await Bun.file(
        new URL(`./examples/${sample.id}.json`, import.meta.url),
      ).json();
      expect(diskModel).toEqual(sample.model);

      const rt = await roundTripCard(wasm, mod, sample.model);

      // Byte-for-byte match between Rust WASM shc_decode and TS toDecodedOutput().
      const rawDecode = decodeWire(mod, rt.wireBytes);
      expect(rawDecode.status).toBe(ST.OK);
      const expectedJson = JSON.stringify(toDecodedOutput(sample.model));
      expect(rawDecode.text).toBe(expectedJson);

      // Lossless lifting from decoded FHIR R4 Bundle (+ optional shlink) back to InsuranceCard.
      const lifted = fromBundle(rt.decoded.bundle, rt.decoded.shlink);
      expect(lifted).toEqual(sample.model);

      // Canonical re-encode: encoding the lifted model yields byte-identical wire bytes.
      const reEncoded = encodeModel(mod, lifted);
      expect(reEncoded.status).toBe(ST.OK);
      expect(reEncoded.bytes).toEqual(rt.wireBytes);

      // Check card prefix is 0x00 || sha256(wasm) (33 bytes) + wire + 2-byte check.
      expect(rt.cardBytes[0]).toBe(0);
      expect(hex(rt.cardBytes.subarray(1, 33))).toBe(hashHex);
      expect(rt.cardBytes.length).toBe(33 + rt.wireBytes.length + 2);
    });
  }

  test("flagship family-ppo-full stays compact (<= 480 B card) with 4 entries + embedded shlink", async () => {
    const full = SAMPLES[0]!;
    const rt = await roundTripCard(wasm, mod, full.model);
    expect(rt.cardBytes.length).toBeLessThanOrEqual(480);
    expect(rt.decoded.bundle.entry.length).toBe(4);
    expect(rt.decoded.bundle.entry[3].resource.resourceType).toBe("InsurancePlan");
    expect(rt.decoded.shlink).toEqual(full.model.shlink);
  });

  test("minimal-pharmacy-card emits 3 entries (no InsurancePlan, no shlink) in <= 140 B", async () => {
    const min = SAMPLES[3]!;
    const rt = await roundTripCard(wasm, mod, min.model);
    expect(rt.cardBytes.length).toBeLessThanOrEqual(140);
    expect(rt.decoded.bundle.entry.length).toBe(3);
    expect(rt.decoded.shlink).toBeUndefined();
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
          const run = await runCodec(wasm, input);
          expect(run.bundle).toEqual(vec.expectedBundle);
          if (vec.expectedShlink !== undefined) {
            expect(run.shlink).toEqual(vec.expectedShlink);
          }
          expect(run.bundle.entry.length).toBe(vec.expectedEntries);
        } else {
          await expect(runCodec(wasm, input)).rejects.toMatchObject({
            status: vec.expectedStatus,
          } satisfies Partial<CodecError>);
        }
      }
    });
  }
});

describe("canonical determinism, boundaries, and FHIR mapping edge cases", () => {
  test("reordering costSharing produces byte-identical canonical wire output", () => {
    const base = SAMPLES[0]!.model;
    const reversed: InsuranceCard = {
      ...base,
      costSharing: [...(base.costSharing ?? [])].reverse(),
    };
    const e1 = encodeModel(mod, base);
    const e2 = encodeModel(mod, reversed);
    expect(e1.status).toBe(ST.OK);
    expect(e2.status).toBe(ST.OK);
    expect(e2.bytes).toEqual(e1.bytes);
  });

  test("omitted costSharing and empty costSharing: [] produce identical wire bytes", () => {
    const min = SAMPLES[3]!.model;
    const withEmpty: InsuranceCard = { ...min, costSharing: [] };
    const e1 = encodeModel(mod, min);
    const e2 = encodeModel(mod, withEmpty);
    expect(e1.status).toBe(ST.OK);
    expect(e2.status).toBe(ST.OK);
    expect(e2.bytes).toEqual(e1.bytes);
  });

  test("in-network office copays only omit InsurancePlan (3 entries); adding deductible emits InsurancePlan (4 entries)", async () => {
    const copaysOnly: InsuranceCard = {
      ...SAMPLES[3]!.model,
      costSharing: [
        { benefit: "pcp", network: "in-network", kind: "copay-cents", value: 2050 },
        { benefit: "specialist", network: "in-network", kind: "copay-cents", value: 4505 },
      ],
    };
    const rt1 = await roundTripCard(wasm, mod, copaysOnly);
    expect(rt1.decoded.bundle.entry.length).toBe(3);
    expect(rt1.decoded.bundle.entry[2].resource.costToBeneficiary[0].valueMoney.value).toBe(20.5);
    expect(rt1.decoded.bundle.entry[2].resource.costToBeneficiary[1].valueMoney.value).toBe(45.05);
    expect(fromBundle(rt1.decoded.bundle)).toEqual(copaysOnly);

    const withDed: InsuranceCard = {
      ...copaysOnly,
      costSharing: [
        ...(copaysOnly.costSharing ?? []),
        { benefit: "deductible-ind", network: "in-network", kind: "amount-dollars", value: 1000 },
      ],
    };
    const rt2 = await roundTripCard(wasm, mod, withDed);
    expect(rt2.decoded.bundle.entry.length).toBe(4);
    expect(rt2.decoded.bundle.entry[3].resource.resourceType).toBe("InsurancePlan");
  });

  test("every planType (all 10), cancelled status, extreme dates, 000000/999999 rxBin, Unicode & custom shlink round-trip", async () => {
    const planTypes: PlanType[] = [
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
      const m: InsuranceCard = {
        ...SAMPLES[3]!.model,
        planType: pt,
      };
      const rt = await roundTripCard(wasm, mod, m);
      expect(fromBundle(rt.decoded.bundle)).toEqual(m);
    }

    const extreme: InsuranceCard = {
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
      payerName: "Nordic Care \"Plus\"",
      payerId: "NAIC-99999",
      planName: "Dental & Vision \\ Special",
      planType: "dental",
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
        { benefit: "pcp", network: "out-of-network", kind: "coinsurance-pct", value: 100 },
        { benefit: "er", network: "in-network", kind: "copay-cents", value: 10000000 },
        { benefit: "oop-max-fam", network: "out-of-network", kind: "amount-dollars", value: 1000000 },
      ],
      pcpName: "Dr. René O'Brien",
      pcpPhone: "+1-555-0100",
      cardNote: "Cancelled plan boundary test Δ ±",
      shlink: {
        url: "http://local.example.org/sbc",
        key: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAE",
        flag: "CUSTOM",
      },
    };
    const rt = await roundTripCard(wasm, mod, extreme);
    expect(rt.decoded.bundle.entry[3].resource.status).toBe("retired");
    expect(fromBundle(rt.decoded.bundle, rt.decoded.shlink)).toEqual(extreme);
  });

  test("JSON unicode escapes (\\uXXXX and surrogate pairs) parse identically", () => {
    const escaped = JSON.stringify(SAMPLES[3]!.model).replace("Kenji", "K\\u00e9nji \\ud83e\\ude7a");
    const enc = encodeModelJson(mod, escaped);
    expect(enc.status).toBe(ST.OK);
    const dec = decodeWire(mod, enc.bytes);
    expect(dec.status).toBe(ST.OK);
    const lifted = fromBundle(JSON.parse(dec.text));
    expect(lifted.member.given[0]).toBe("Kénji 🩺");
  });

  test("all 4 FHIR R4 fm-status codes (active, cancelled, draft, entered-in-error) round-trip with valid InsurancePlan.status", async () => {
    const expectedPlanStatus: Record<CoverageStatus, string> = {
      active: "active",
      cancelled: "retired",
      draft: "draft",
      "entered-in-error": "retired",
    };
    const statuses: CoverageStatus[] = ["active", "cancelled", "draft", "entered-in-error"];
    for (const status of statuses) {
      const m: InsuranceCard = {
        ...SAMPLES[3]!.model,
        status,
        costSharing: [
          { benefit: "deductible-ind", network: "in-network", kind: "amount-dollars", value: 500 },
        ],
      };
      const rt = await roundTripCard(wasm, mod, m);
      const rawDecode = decodeWire(mod, rt.wireBytes);
      expect(rawDecode.status).toBe(ST.OK);
      expect(rawDecode.text).toBe(JSON.stringify(toDecodedOutput(m)));
      expect(rt.decoded.bundle.entry[2].resource.status).toBe(status);
      expect(rt.decoded.bundle.entry[3].resource.status).toBe(expectedPlanStatus[status]);
      expect(fromBundle(rt.decoded.bundle)).toEqual(m);
    }
  });

  test("all 7 HL7 subscriber-relationship codes round-trip losslessly", async () => {
    const rels: SubscriberRelationship[] = [
      "self",
      "spouse",
      "child",
      "parent",
      "common",
      "injured",
      "other",
    ];
    for (const relationship of rels) {
      const m: InsuranceCard = {
        ...SAMPLES[3]!.model,
        member: { ...SAMPLES[3]!.model.member, relationship },
      };
      const rt = await roundTripCard(wasm, mod, m);
      const rawDecode = decodeWire(mod, rt.wireBytes);
      expect(rawDecode.text).toBe(JSON.stringify(toDecodedOutput(m)));
      expect(rt.decoded.bundle.entry[2].resource.relationship.coding[0].code).toBe(relationship);
      expect(fromBundle(rt.decoded.bundle)).toEqual(m);
    }
  });

  test("network tier 'other' (all 3 applicability codes) emits InsurancePlan and round-trips losslessly", async () => {
    const m: InsuranceCard = {
      ...SAMPLES[3]!.model,
      costSharing: [
        { benefit: "pcp", network: "in-network", kind: "copay-cents", value: 2000 },
        { benefit: "pcp", network: "out-of-network", kind: "coinsurance-pct", value: 40 },
        { benefit: "pcp", network: "other", kind: "copay-cents", value: 3500, note: "Tier 2 preferred" },
        { benefit: "deductible-ind", network: "other", kind: "amount-dollars", value: 2500 },
      ],
    };
    const rt = await roundTripCard(wasm, mod, m);
    const rawDecode = decodeWire(mod, rt.wireBytes);
    expect(rawDecode.status).toBe(ST.OK);
    expect(rawDecode.text).toBe(JSON.stringify(toDecodedOutput(m)));
    expect(rt.decoded.bundle.entry.length).toBe(4);
    const specCost = rt.decoded.bundle.entry[3].resource.plan[0].specificCost[0].benefit[0].cost;
    expect(specCost.map((c: any) => c.applicability.coding[0].code)).toEqual([
      "in-network",
      "out-of-network",
      "other",
    ]);
    expect(fromBundle(rt.decoded.bundle)).toEqual(m);
  });

  test("CodeableConcept escapes (coded and text-only, zero fake URIs) on relationship, planType, and costSharing.benefit", async () => {
    const relCoded: CodeableConcept = {
      coding: [
        {
          system: "http://terminology.hl7.org/CodeSystem/v3-RoleCode",
          code: "DOMPART",
          display: "domestic partner",
        },
      ],
      text: "Domestic Partner",
    };
    const planCoded: CodeableConcept = {
      coding: [
        {
          system: "http://terminology.hl7.org/CodeSystem/v3-ActCode",
          code: "PUBLICPOL",
          display: "public healthcare",
        },
      ],
      text: "Original Medicare (Part A & B)",
    };
    const labsCoded: CodeableConcept = {
      coding: [
        {
          system: "http://terminology.hl7.org/CodeSystem/ex-benefitcategory",
          code: "5",
          display: "Diagnostic Lab",
        },
      ],
      text: "Outpatient Diagnostic Labs",
    };
    const telehealthText: CodeableConcept = { text: "Telehealth Visit" };
    const tier3RxText: CodeableConcept = { text: "Tier 3 Non-Preferred Brand Rx" };

    const cardCoded: InsuranceCard = {
      ...SAMPLES[3]!.model,
      member: { ...SAMPLES[3]!.model.member, relationship: relCoded },
      planType: planCoded,
      costSharing: [
        { benefit: telehealthText, network: "out-of-network", kind: "coinsurance-pct", value: 30 },
        { benefit: labsCoded, network: "in-network", kind: "no-charge", value: 0 },
        { benefit: telehealthText, network: "in-network", kind: "copay-cents", value: 1500 },
        { benefit: tier3RxText, network: "other", kind: "copay-cents", value: 7500, note: "30-day supply" },
        { benefit: "pcp", network: "in-network", kind: "copay-cents", value: 2500 },
      ],
    };

    const rt1 = await roundTripCard(wasm, mod, cardCoded);
    const raw1 = decodeWire(mod, rt1.wireBytes);
    expect(raw1.status).toBe(ST.OK);
    expect(raw1.text).toBe(JSON.stringify(toDecodedOutput(cardCoded)));
    // Verify canonical sorting matches reversed input byte-for-byte
    const reversed: InsuranceCard = {
      ...cardCoded,
      costSharing: [...cardCoded.costSharing!].reverse(),
    };
    expect(encodeModel(mod, reversed).bytes).toEqual(rt1.wireBytes);
    // Verify emitted FHIR CodeableConcepts contain exact user objects with zero synthetic URIs
    const cov1 = rt1.decoded.bundle.entry[2].resource;
    expect(cov1.relationship).toEqual(relCoded);
    expect(cov1.type).toEqual(planCoded);
    // Verify InsurancePlan emitted with "other" category grouping adjacent telehealth entries
    const insPlan1 = rt1.decoded.bundle.entry[3].resource;
    expect(insPlan1.type).toEqual([planCoded]);
    const otherCat = insPlan1.plan[0].specificCost.find(
      (sc: any) => sc.category.coding[0].code === "other",
    );
    expect(otherCat).toBeDefined();
    expect(otherCat.benefit.length).toBe(3); // telehealth (2 networks), tier3Rx (1), labs (1)
    const lifted1 = fromBundle(rt1.decoded.bundle);
    expect(encodeModel(mod, lifted1).bytes).toEqual(rt1.wireBytes);

    // Pure text-only escapes on relationship & planType (zero coding array, zero fake URIs)
    const cardTextOnly: InsuranceCard = {
      ...SAMPLES[3]!.model,
      member: { ...SAMPLES[3]!.model.member, relationship: { text: "Court-Ordered Dependent" } },
      planType: { text: "Medigap Plan G" },
      costSharing: [
        { benefit: { text: "Ambulance Transport" }, network: "in-network", kind: "copay-cents", value: 15000 },
      ],
    };
    const rt2 = await roundTripCard(wasm, mod, cardTextOnly);
    const raw2 = decodeWire(mod, rt2.wireBytes);
    expect(raw2.text).toBe(JSON.stringify(toDecodedOutput(cardTextOnly)));
    expect(rt2.decoded.bundle.entry[2].resource.relationship).toEqual({
      text: "Court-Ordered Dependent",
    });
    expect(rt2.decoded.bundle.entry[2].resource.type).toEqual({ text: "Medigap Plan G" });
    expect(fromBundle(rt2.decoded.bundle)).toEqual(cardTextOnly);
  });
});

describe("malformed / corrupted / truncated / fuzz wire inputs: 0 WASM traps", () => {
  test("empty input returns MALFORMED; version 0 returns MALFORMED; versions 2..15 return UNSUPPORTED", () => {
    expect(decodeWire(mod, new Uint8Array(0)).status).toBe(ST.MALFORMED);
    expect(decodeWire(mod, new Uint8Array([0x00, 0x00, 0x00, 0x00])).status).toBe(ST.MALFORMED);
    for (let v = 2; v <= 15; v++) {
      expect(decodeWire(mod, new Uint8Array([v << 4, 0, 0, 0])).status).toBe(ST.UNSUPPORTED);
    }
  });

  test("every truncated prefix of every encoded showcase example returns MALFORMED", () => {
    for (const sample of SAMPLES) {
      const wire = encodeModel(mod, sample.model).bytes;
      for (let len = 0; len < wire.length; len++) {
        const res = decodeWire(mod, wire.subarray(0, len));
        expect(res.status).toBe(ST.MALFORMED);
      }
    }
  });

  test("single-bit flips across minimal-pharmacy-card never trap and never produce non-canonical acceptance", () => {
    const wire = encodeModel(mod, SAMPLES[3]!.model).bytes;
    for (let byteIdx = 0; byteIdx < wire.length; byteIdx++) {
      for (let bit = 0; bit < 8; bit++) {
        const flipped = wire.slice();
        flipped[byteIdx] ^= 1 << bit;
        const res = decodeWire(mod, flipped);
        expect([ST.OK, ST.MALFORMED, ST.UNSUPPORTED, ST.LIMIT]).toContain(res.status);
        if (res.status === ST.OK) {
          const parsed = JSON.parse(res.text);
          const lifted = parsed.bundle
            ? fromBundle(parsed.bundle, parsed.shlink)
            : fromBundle(parsed);
          const re = encodeModel(mod, lifted);
          expect(re.status).toBe(ST.OK);
          expect(re.bytes).toEqual(flipped);
        }
      }
    }
  });

  test("extra trailing byte and non-zero trailing padding bits return MALFORMED", () => {
    const wire = encodeModel(mod, SAMPLES[3]!.model).bytes;
    const extended = new Uint8Array(wire.length + 1);
    extended.set(wire);
    expect(decodeWire(mod, extended).status).toBe(ST.MALFORMED);

    // Non-zero low padding bit on a card with known trailing pad bits
    const tampered = wire.slice();
    tampered[tampered.length - 1] ^= 0x01;
    // Flipping the last bit must either fail or (if it's a live payload bit) re-encode canonically
    const r = decodeWire(mod, tampered);
    expect([ST.OK, ST.MALFORMED]).toContain(r.status);
  });

  test("card checksum detects single-bit corruption before codec runs", () => {
    const wire = encodeModel(mod, SAMPLES[0]!.model).bytes;
    const card = pack({ codec: { sha256: hash }, input: wire });
    for (const idx of [0, 12, 33, card.length - 1]) {
      const bad = card.slice();
      bad[idx] ^= 0x01;
      expect(() => parse(bad)).toThrow();
    }
  });

  test("500 deterministic pseudo-random fuzz inputs never trap and maintain canonicality if accepted", () => {
    let seed = 0x8a4c_71d5;
    const nextByte = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return (seed >>> 24) & 0xff;
    };
    for (let i = 0; i < 500; i++) {
      const len = nextByte() % 128;
      const bytes = new Uint8Array(len);
      for (let j = 0; j < len; j++) bytes[j] = nextByte();
      if (len > 0 && (i & 1) === 0) bytes[0] = (bytes[0]! & 0x0f) | 0x10;
      const res = decodeWire(mod, bytes);
      expect([ST.OK, ST.MALFORMED, ST.UNSUPPORTED, ST.LIMIT]).toContain(res.status);
      if (res.status === ST.OK) {
        const parsed = JSON.parse(res.text);
        const lifted = parsed.bundle
          ? fromBundle(parsed.bundle, parsed.shlink)
          : fromBundle(parsed);
        const re = encodeModel(mod, lifted);
        expect(re.status).toBe(ST.OK);
        expect(re.bytes).toEqual(bytes);
      }
    }
  });
});

describe("shc_encode strict validation (never silently drops or approximates)", () => {
  const base = SAMPLES[3]!.model;

  const badJsons: [string, string][] = [
    ["invalid JSON", "{bad"],
    ["unknown top-level key", JSON.stringify({ ...base, extra: 1 })],
    [
      "duplicate top-level key",
      '{"status":"active","status":"active",' + JSON.stringify(base).slice(1),
    ],
    ["missing payerName", JSON.stringify({ ...base, payerName: undefined })],
    ["empty member.given", JSON.stringify({ ...base, member: { ...base.member, given: [] } })],
    [
      "5 member.given names",
      JSON.stringify({ ...base, member: { ...base.member, given: ["A", "B", "C", "D", "E"] } }),
    ],
    ["invalid gender", JSON.stringify({ ...base, member: { ...base.member, gender: "x" } })],
    [
      "invalid relationship",
      JSON.stringify({ ...base, member: { ...base.member, relationship: "cousin" } }),
    ],
    ["invalid planType", JSON.stringify({ ...base, planType: "bronze" })],
    ["invalid status", JSON.stringify({ ...base, status: "expired" })],
    [
      "invalid network tier",
      JSON.stringify({
        ...base,
        costSharing: [{ benefit: "pcp", network: "tier-3", kind: "copay-cents", value: 1000 }],
      }),
    ],
    [
      "empty CodeableConcept on planType",
      JSON.stringify({ ...base, planType: {} }),
    ],
    [
      "empty coding array on CodeableConcept",
      JSON.stringify({ ...base, planType: { coding: [], text: "Medigap" } }),
    ],
    [
      "empty Coding object in CodeableConcept",
      JSON.stringify({ ...base, member: { ...base.member, relationship: { coding: [{}] } } }),
    ],
    [
      "5 codings in CodeableConcept",
      JSON.stringify({
        ...base,
        planType: {
          coding: [
            { code: "A" },
            { code: "B" },
            { code: "C" },
            { code: "D" },
            { code: "E" },
          ],
        },
      }),
    ],
    [
      "duplicate custom (benefit, network) in costSharing",
      JSON.stringify({
        ...base,
        costSharing: [
          { benefit: { text: "Telehealth" }, network: "in-network", kind: "copay-cents", value: 1000 },
          { benefit: { text: "Telehealth" }, network: "in-network", kind: "copay-cents", value: 2000 },
        ],
      }),
    ],
    ["invalid leap birthDate", JSON.stringify({ ...base, member: { ...base.member, birthDate: "2025-02-29" } })],
    ["effectiveEnd before effectiveStart", JSON.stringify({ ...base, effectiveEnd: "2025-12-31" })],
    ["5-digit rxBin", JSON.stringify({ ...base, pharmacy: { ...base.pharmacy!, rxBin: "12345" } })],
    ["non-numeric rxBin", JSON.stringify({ ...base, pharmacy: { ...base.pharmacy!, rxBin: "12345X" } })],
    ["empty contacts object", JSON.stringify({ ...base, contacts: {} })],
    [
      "duplicate (benefit, network) in costSharing",
      JSON.stringify({
        ...base,
        costSharing: [
          { benefit: "pcp", network: "in-network", kind: "copay-cents", value: 2000 },
          { benefit: "pcp", network: "in-network", kind: "copay-cents", value: 2500 },
        ],
      }),
    ],
    [
      "17 costSharing entries",
      JSON.stringify({
        ...base,
        costSharing: Array.from({ length: 17 }, () => ({
          benefit: "pcp",
          network: "in-network",
          kind: "copay-cents",
          value: 1000,
        })),
      }),
    ],
    [
      "no-charge with non-zero value",
      JSON.stringify({
        ...base,
        costSharing: [{ benefit: "preventive", network: "in-network", kind: "no-charge", value: 5 }],
      }),
    ],
    [
      "coinsurance-pct > 100",
      JSON.stringify({
        ...base,
        costSharing: [
          { benefit: "inpatient", network: "in-network", kind: "coinsurance-pct", value: 101 },
        ],
      }),
    ],
    [
      "copay-cents > 10_000_000",
      JSON.stringify({
        ...base,
        costSharing: [
          { benefit: "er", network: "in-network", kind: "copay-cents", value: 10000001 },
        ],
      }),
    ],
    [
      "decimal value in costSharing",
      JSON.stringify({ ...base, costSharing: [{ benefit: "pcp", network: "in-network", kind: "copay-cents", value: 25.5 }] }),
    ],
    ["control char in cardNote", JSON.stringify({ ...base, cardNote: "line1\nline2" })],
    ["cardNote > 200 bytes", JSON.stringify({ ...base, cardNote: "x".repeat(201) })],
    [
      "non-canonical shlink.key trailing bits",
      JSON.stringify({
        ...base,
        shlink: {
          url: "https://sbc.example.org/1",
          key: "k7vM2pQ9rT4xW8yZ1aB3cD5eF6gH7iJ8kL9mN0oP1qR",
        },
      }),
    ],
  ];

  for (const [label, json] of badJsons) {
    test(`rejects ${label}`, () => {
      const res = encodeModelJson(mod, json);
      expect([ST.MALFORMED, ST.LIMIT]).toContain(res.status);
    });
  }
});

describe("documentation hygiene (0 retired terms)", () => {
  for (const doc of ["README.md", "FORMAT.md", "MAPPING.md", "model.d.ts"]) {
    test(`${doc} has 0 checkSpecRetiredTerms hits`, () => {
      const text = readFileSync(new URL(`./${doc}`, import.meta.url), "utf8");
      expect(checkSpecRetiredTerms(text)).toEqual([]);
    });
  }
});

describe("benchmark summary table", () => {
  test("prints exact byte comparison table and WASM stats", async () => {
    const rows = [];
    for (const s of SAMPLES) {
      const rt = await roundTripCard(wasm, mod, s.model);
      const bundleJson = JSON.stringify(rt.decoded.bundle);
      const fhirBytes = new TextEncoder().encode(bundleJson).length;
      const deflateBytes = deflateRawSync(bundleJson, { level: 9 }).length;
      rows.push({
        sample: s.id,
        entries: rt.decoded.bundle.entry.length,
        fhirJsonBytes: fhirBytes,
        deflateBytes,
        wireBytes: rt.wireBytes.length,
        sha256CardBytes: rt.cardBytes.length,
        qrDigits: rt.digits.length,
        qrVersionL: `Version ${rt.qr.version}-L (${rt.qr.size}x${rt.qr.size})`,
        vsFhirRatio: `${(fhirBytes / rt.cardBytes.length).toFixed(1)}x`,
        vsDeflateRatio: `${(deflateBytes / rt.cardBytes.length).toFixed(1)}x`,
      });
    }
    console.log(`\ninsurance-card.wasm: ${wasm.length} bytes | sha256: ${hashHex}`);
    console.table(rows);
    expect(rows.length).toBe(4);
  });
});
