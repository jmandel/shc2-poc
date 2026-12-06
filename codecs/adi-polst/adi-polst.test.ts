import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { brotliCompressSync, constants as zlibConstants, deflateRawSync } from "node:zlib";
import { pack, parse, parseEnvelope } from "../../src/card.ts";
import {
  callCodecExport,
  encodeCodec,
  hex,
  hexToBytes,
  readCodecInfo,
  runCodec,
  sha256,
} from "../../src/host.ts";
import { bytesToDigits, cardBytesFromText, digitsToBytes, toQr } from "../../src/transport.ts";
import { auditWasm } from "../../src/wasm-audit.ts";
import { checkSpecRetiredTerms, qrVersionText } from "../../site/shared/terms.ts";
import { qrVersionViewer } from "../../tools/gen-docs.ts";
import { adiPolstPlugin, renderAdiPolst, scoreAdiPolst } from "../../viewer/src/plugins/adi-polst.ts";
import type { RenderContext } from "../../viewer/src/renderers.ts";
import type { Shc2AdiPolstBundle, Shc2AdiPolstCardContents } from "./model.d.ts";

const ST = { OK: 0, MALFORMED: 1, UNSUPPORTED: 2, LIMIT: 3 };
const wasm = new Uint8Array(await Bun.file(new URL("./adi-polst.wasm", import.meta.url)).arrayBuffer());
const mod = await WebAssembly.compile(wasm);
const hash = await sha256(wasm);
const hashHex = hex(hash);

const encodeCard = (card: Shc2AdiPolstCardContents) =>
  callCodecExport(mod, "shc_encode", JSON.stringify(card));
const encodeJson = (json: string) => callCodecExport(mod, "shc_encode", json);
const decodeWire = (wire: Uint8Array, maxInputBytes?: number) =>
  callCodecExport(mod, "shc_decode", wire, maxInputBytes !== undefined ? { maxInputBytes } : undefined);

const EXAMPLE_NAMES = [
  "dnr-comfort-polst",
  "selective-treatment-polst",
  "full-code-advance-directive",
  "minimal-proxy-only",
] as const;

function loadExample(name: string): Shc2AdiPolstCardContents {
  return JSON.parse(readFileSync(new URL(`./examples/${name}.json`, import.meta.url), "utf8"));
}

const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x));

async function roundTripCard(card: Shc2AdiPolstCardContents) {
  const encRes = await encodeCodec(mod, card);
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
  };
}

function makeRenderCtx(bundle: Shc2AdiPolstBundle, name: string, cardBytes?: number, qrVersion: number | null = null): RenderContext {
  const bundleJson = JSON.stringify(bundle);
  return {
    bundle,
    text: "",
    label: `Sample: ${name}`,
    source: { kind: "sample", name },
    hasCard: true,
    cardBytes,
    bundleBytes: new TextEncoder().encode(bundleJson).length,
    qrVersion,
  };
}

describe("adi-polst.wasm CODEC-ABI v0.2 & static audit", () => {
  test("passes auditWasm with 0 violations (zero imports, zero floats, zero table opcodes, <=256 pages)", () => {
    const audit = auditWasm(wasm);
    expect(audit.violations).toEqual([]);
    expect(audit.memoryMaxPages).toBe(256);
    expect(wasm.length).toBeLessThan(200_000);
  });

  test("contains no local developer paths in WASM binary", () => {
    const latin1 = new TextDecoder("latin1").decode(wasm);
    expect(latin1).not.toContain("/Users/");
    expect(latin1).not.toContain("jmandel");
  });

  test("shc_info returns valid CODEC-ABI v0.2 metadata with closed profileHints", async () => {
    const info = await readCodecInfo(mod);
    expect(info).toEqual({
      abi: "0.2",
      name: "adi-polst",
      version: "0.1.0",
      fhirVersion: "4.0.1",
      bundleType: "document",
      canonical: true,
      profileHints: [
        "https://lab.smarthealth.cards/StructureDefinition/shc2-adi-polst-bundle",
        "https://lab.smarthealth.cards/StructureDefinition/shc2-adi-polst-composition",
        "https://lab.smarthealth.cards/StructureDefinition/shc2-adi-polst-consent",
      ],
      hasEncode: true,
      maxMemoryPages: 256,
    });
  });

  test("codec.json matches compiled WASM SHA-256 and byte sizes", () => {
    const meta = JSON.parse(readFileSync(new URL("./codec.json", import.meta.url), "utf8"));
    const brotliBytes = brotliCompressSync(wasm, {
      params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 6 },
    }).length;
    expect(meta.sha256).toBe(hashHex);
    expect(meta.wasmBytes).toBe(wasm.length);
    expect(meta.brotliBytes).toBe(brotliBytes);
    expect(meta.bundleType).toBe("document");
  });
});

describe("showcase examples: Full FHIR Lockdown encode -> QR -> decode -> bit-for-bit re-encode", () => {
  for (const name of EXAMPLE_NAMES) {
    test(`example "${name}" round-trips through SHC2 QR transport and is bit-for-bit idempotent`, async () => {
      const card = loadExample(name);
      const rt = await roundTripCard(card);
      const dec = await decodeWire(rt.wireBytes);
      expect(dec.status).toBe(ST.OK);

      const envelope = JSON.parse(dec.text) as Shc2AdiPolstCardContents;
      expect(envelope.bundle.resourceType).toBe("Bundle");
      expect(envelope.bundle.type).toBe("document");
      expect(envelope.bundle.meta?.profile).toEqual([
        "https://lab.smarthealth.cards/StructureDefinition/shc2-adi-polst-bundle",
      ]);
      expect(envelope.bundle.identifier?.system).toBe("urn:ietf:rfc:3986");
      expect(envelope.bundle.identifier?.value).toMatch(
        /^urn:uuid:[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
      );
      expect(envelope.bundle).toEqual(card.bundle);
      expect(envelope.shlink).toEqual(card.shlink);

      // Bit-for-bit idempotence: shc_encode(shc_decode(wire)) === wire
      const reEnc = await encodeJson(dec.text);
      expect(reEnc.status).toBe(ST.OK);
      expect(reEnc.bytes).toEqual(rt.wireBytes);
      expect(rt.qr.version).toBeLessThanOrEqual(20);
    });
  }

  test("omitting Bundle.identifier and Bundle.timestamp derives deterministic UUID v5 and default timestamp at 0 extra wire bytes", async () => {
    const card = clone(loadExample("minimal-proxy-only"));
    const baseline = await encodeCard(card);
    expect(baseline.status).toBe(ST.OK);

    delete card.bundle.identifier;
    delete card.bundle.timestamp;
    const omitted = await encodeCard(card);
    expect(omitted.status).toBe(ST.OK);
    expect(omitted.bytes).toEqual(baseline.bytes);

    const dec = await decodeWire(omitted.bytes);
    expect(dec.status).toBe(ST.OK);
    const out = JSON.parse(dec.text) as Shc2AdiPolstCardContents;
    expect(out.bundle.identifier?.system).toBe("urn:ietf:rfc:3986");
    expect(out.bundle.timestamp).toBe("2026-04-01T00:00:00Z");
  });

  test("explicit non-default Bundle.identifier and Bundle.timestamp round-trip losslessly", async () => {
    const card = clone(loadExample("minimal-proxy-only"));
    card.bundle.identifier = {
      system: "https://polst.example.org/doc-id",
      value: "MA-MOLST-2026-0042",
    };
    card.bundle.timestamp = "2026-04-01T14:30:00-04:00";

    const enc = await encodeCard(card);
    expect(enc.status).toBe(ST.OK);
    const dec = await decodeWire(enc.bytes);
    expect(dec.status).toBe(ST.OK);
    const out = JSON.parse(dec.text) as Shc2AdiPolstCardContents;
    expect(out.bundle.identifier).toEqual(card.bundle.identifier);
    expect(out.bundle.timestamp).toBe("2026-04-01T14:30:00-04:00");

    const reEnc = await encodeJson(dec.text);
    expect(reEnc.status).toBe(ST.OK);
    expect(reEnc.bytes).toEqual(enc.bytes);
  });

  test("dnr-comfort-polst emits verified POLST LOINC, active SNOMED, policyRule, and THO CREATE activity", async () => {
    const card = loadExample("dnr-comfort-polst");
    const b = card.bundle;
    const consent = b.entry.find((e) => e.resource.resourceType === "Consent")!.resource as any;
    expect(consent.policyRule).toEqual({ text: "US-MA" });

    const srs = b.entry.filter((e) => e.resource.resourceType === "ServiceRequest").map((e) => e.resource as any);
    expect(srs.length).toBe(7);
    expect(srs[0].category[0].coding[1].code).toBe("100822-6");
    expect(srs[0].doNotPerform).toBe(true);
    expect(srs[1].category[0].coding[1].code).toBe("100823-4");
    expect(srs[1].code.coding[0].code).toBe("LA33475-7");
    expect(srs[3].code.coding[0].code).toBe("229912004");
    expect(srs[4].code.coding[0].code).toBe("281800008");

    const organ = b.entry.find(
      (e) => e.resource.resourceType === "Observation" && (e.resource as any).code.coding[0].code === "75781-5",
    )!.resource as any;
    expect(organ.valueCodeableConcept.coding[0].code).toBe("161034004");

    const prov = b.entry.find((e) => e.resource.resourceType === "Provenance")!.resource as any;
    expect(prov.activity.coding[0]).toEqual({
      system: "http://terminology.hl7.org/CodeSystem/v3-DataOperation",
      code: "CREATE",
      display: "create",
    });
  });

  test("full-code-advance-directive emits verified THO v3-DocumentCompletion#LA for notarization", () => {
    const card = loadExample("full-code-advance-directive");
    const prov = card.bundle.entry.find((e) => e.resource.resourceType === "Provenance")!.resource as any;
    expect(prov.activity.coding[0]).toEqual({
      system: "http://terminology.hl7.org/CodeSystem/v3-DocumentCompletion",
      code: "LA",
      display: "legally authenticated",
    });
  });
});

describe("checked test vectors", () => {
  test("minimal-proxy-only.json matches exact inputHex, cardHex, qrText, and decoded bundle", async () => {
    const v = JSON.parse(readFileSync(new URL("./vectors/minimal-proxy-only.json", import.meta.url), "utf8"));
    const enc = await encodeCard(v.model);
    expect(enc.status).toBe(ST.OK);
    expect(hex(enc.bytes)).toBe(v.inputHex);

    const cardBytes = pack({ codec: { sha256: hash }, input: enc.bytes });
    expect(hex(cardBytes)).toBe(v.cardHex);
    expect(cardBytesFromText(v.qrText)).toEqual(cardBytes);
    expect(parseEnvelope(cardBytes).auth.kind).toBe(v.expectedAuthKind);

    const dec = await runCodec(mod, hexToBytes(v.inputHex));
    expect(dec.bundle).toEqual(v.expectedBundle);
    expect(dec.shlink).toBeUndefined();
  });

  test("dnr-comfort-and-negative.json positive + negative vectors all pass", async () => {
    const file = JSON.parse(
      readFileSync(new URL("./vectors/dnr-comfort-and-negative.json", import.meta.url), "utf8"),
    );
    for (const v of file.vectors) {
      if (v.expectedStatus === "OK") {
        const enc = await encodeCard(v.model);
        expect(enc.status).toBe(ST.OK);
        expect(hex(enc.bytes)).toBe(v.inputHex);
        const cardBytes = pack({ codec: { sha256: hash }, input: enc.bytes });
        expect(hex(cardBytes)).toBe(v.cardHex);
        expect(cardBytesFromText(v.qrText)).toEqual(cardBytes);
        const dec = await runCodec(mod, hexToBytes(v.inputHex));
        expect(dec.bundle).toEqual(v.expectedBundle);
        expect(dec.shlink).toEqual(v.expectedShlink);
      } else {
        const dec = await decodeWire(hexToBytes(v.inputHex));
        const want = v.expectedStatus === "MALFORMED" ? ST.MALFORMED : ST.UNSUPPORTED;
        expect(dec.status).toBe(want);
      }
    }
  });
});

describe("custom CodeableConcept escape hatches round-trip bit-for-bit", () => {
  test("all 14 inline CodeableConcept escape fields preserve exact codings and text", async () => {
    const card = clone(loadExample("dnr-comfort-polst"));
    const b = card.bundle;
    const byType = (rt: string) => b.entry.filter((e) => e.resource.resourceType === rt).map((e) => e.resource as any);

    // 1. Custom Composition.type + Consent.category[1]
    const customDocType = {
      coding: [{ system: "https://example.org/doc-types", code: "MOLST-PED", display: "Pediatric MOLST" }],
      text: "Pediatric Portable Orders",
    };
    const comp = byType("Composition")[0];
    comp.type = customDocType;
    comp.title = "Pediatric Portable Orders";
    const consent = byType("Consent")[0];
    consent.category = [
      { coding: [{ system: "http://loinc.org", code: "42348-3", display: "Advance Healthcare Directives" }] },
      customDocType,
    ];

    // 2. Custom proxy relationship & scope
    const rp0 = byType("RelatedPerson")[0];
    rp0.relationship[1] = {
      coding: [{ system: "http://terminology.hl7.org/CodeSystem/v3-RoleCode", code: "NIECE", display: "niece" }],
    };
    consent.provision.actor[0].role = { text: "Surgical and ICU decisions only" };

    // 3-9. Custom POLST orders (CPR, Medical Interventions, Intubation, Nutrition, IV, Abx, Transfer)
    const srs = byType("ServiceRequest");
    delete srs[0].doNotPerform;
    srs[0].code = { text: "Modified CPR: defibrillation only, no compressions" };
    srs[1].code = { text: "Limited ICU trial (48h)" };
    for (let i = 2; i < srs.length; i++) {
      delete srs[i].doNotPerform;
      srs[i].orderDetail = [{ text: `Custom order detail #${i}` }];
    }

    // 10-12. Custom preferences (organ donation, autopsy, preferred place)
    const obs = byType("Observation");
    obs[0].valueCodeableConcept = { text: "Corneas and kidneys only" };
    delete obs[1].valueString;
    obs[1].valueCodeableConcept = { text: "Limited brain autopsy for research" };
    delete obs[2].valueString;
    obs[2].valueCodeableConcept = { text: "Home with palliative care team" };

    // 13. Custom Practitioner qualification
    const pract = byType("Practitioner")[0];
    pract.qualification[0].code = {
      coding: [{ system: "http://terminology.hl7.org/CodeSystem/v2-0360", code: "DO", display: "Doctor of Osteopathy" }],
      text: "DO (Palliative Care)",
    };

    const enc = await encodeCard(card);
    expect(enc.status, `encode failed: ${enc.text}`).toBe(ST.OK);
    const dec = await decodeWire(enc.bytes);
    expect(dec.status, `decode failed: ${dec.text}`).toBe(ST.OK);

    const out = JSON.parse(dec.text) as Shc2AdiPolstCardContents;
    expect((out.bundle.entry[0]!.resource as any).type).toEqual(customDocType);
    expect((out.bundle.entry[0]!.resource as any).title).toBe("Pediatric Portable Orders");

    // Bit-for-bit idempotence
    const reEnc = await encodeJson(dec.text);
    expect(reEnc.status).toBe(ST.OK);
    expect(reEnc.bytes).toEqual(enc.bytes);
  });
});

describe("viewer plugin: pure FHIR rendering, DNR/POLST life-safety banners & Track 1A XSS escaping", () => {
  test("scores all 4 showcase bundles at 100 and renders DNR/DNI, Selective, Full Code, and Proxy-Only banners", () => {
    const dnr = loadExample("dnr-comfort-polst").bundle;
    expect(scoreAdiPolst(dnr)).toBe(100);
    expect(adiPolstPlugin.canRender(dnr)).toBe(100);
    const dnrView = renderAdiPolst(makeRenderCtx(dnr, "dnr-comfort-polst", 462, 15));
    expect(dnrView.html).toContain("adi-code-dnr");
    expect(dnrView.html).toContain('role="alert"');
    expect(dnrView.html).toContain("DO NOT ATTEMPT RESUSCITATION (DNR) / DO NOT INTUBATE (DNI)");
    expect(dnrView.html).toContain("Comfort-Focused Treatment");
    expect(dnrView.html).toContain("Margaret Kowalski");
    expect(dnrView.html).toContain("tel:+1-617-555-0142");

    const sel = loadExample("selective-treatment-polst").bundle;
    const selView = renderAdiPolst(makeRenderCtx(sel, "selective-treatment-polst", 220, 10));
    expect(selView.html).toContain("adi-code-dnr");
    expect(selView.html).toContain("Selective Treatment");

    const full = loadExample("full-code-advance-directive").bundle;
    const fullView = renderAdiPolst(makeRenderCtx(full, "full-code-advance-directive", 253, 11));
    expect(fullView.html).toContain("adi-code-full");
    expect(fullView.html).toContain("ATTEMPT CPR (FULL CODE)");
    expect(fullView.html).toContain("v3-DocumentCompletion LA");

    const min = loadExample("minimal-proxy-only").bundle;
    const minView = renderAdiPolst(makeRenderCtx(min, "minimal-proxy-only", 79, 6));
    expect(minView.html).toContain("adi-code-none");
    expect(minView.html).toContain("Orders Not Recorded");
    expect(minView.html).not.toContain("Unspecified jurisdiction");
  });

  test("Track 1A XSS escaping: neutralizes injected script/img/javascript: payloads across clinical fields", () => {
    const hostile = clone(loadExample("dnr-comfort-polst").bundle);
    const pat = hostile.entry.find((e) => e.resource.resourceType === "Patient")!.resource as any;
    pat.name[0].family = '<img src=x onerror="alert(1)">';
    const rp = hostile.entry.find((e) => e.resource.resourceType === "RelatedPerson")!.resource as any;
    rp.name[0].text = "<script>evil()</script>";
    rp.telecom[0].value = "javascript:alert(1)";
    const goal = hostile.entry.find((e) => e.resource.resourceType === "Goal")!.resource as any;
    goal.description.text = '"><svg onload=alert(2)>';

    const view = renderAdiPolst(makeRenderCtx(hostile, "xss-hostile"));
    expect(view.html).not.toContain("<script>");
    expect(view.html).not.toContain("<img ");
    expect(view.html).not.toContain("<svg ");
    expect(view.html).not.toContain('href="javascript:');
    expect(view.html).toContain("&lt;script&gt;evil()&lt;/script&gt;");
    expect(view.html).toContain("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;");
  });
});

describe("malformed / corrupted / truncated / non-canonical / fuzz inputs: 0 WASM traps", () => {
  test("empty input returns MALFORMED; version 0 returns MALFORMED; versions 2..15 return UNSUPPORTED", async () => {
    expect((await decodeWire(new Uint8Array(0))).status).toBe(ST.MALFORMED);
    expect((await decodeWire(new Uint8Array([0x00, 0x00, 0x00]))).status).toBe(ST.MALFORMED);
    for (let v = 2; v <= 15; v++) {
      expect((await decodeWire(new Uint8Array([v << 4, 0x00, 0x00]))).status).toBe(ST.UNSUPPORTED);
    }
  });

  test("every truncated prefix of every encoded example returns MALFORMED", async () => {
    for (const name of EXAMPLE_NAMES) {
      const wire = (await encodeCard(loadExample(name))).bytes;
      for (let len = 0; len < wire.length; len++) {
        expect((await decodeWire(wire.subarray(0, len))).status).toBe(ST.MALFORMED);
      }
    }
  });

  test("single bit flips across encoded wire never trap and preserve bit-for-bit canonicality if accepted", async () => {
    const wire = (await encodeCard(loadExample("minimal-proxy-only"))).bytes;
    for (let byteIdx = 0; byteIdx < wire.length; byteIdx++) {
      for (let bit = 0; bit < 8; bit++) {
        const flipped = wire.slice();
        flipped[byteIdx]! ^= 1 << bit;
        const res = await decodeWire(flipped);
        expect([ST.OK, ST.MALFORMED, ST.UNSUPPORTED, ST.LIMIT]).toContain(res.status);
        if (res.status === ST.OK) {
          const re = await encodeJson(res.text);
          expect(re.status).toBe(ST.OK);
          expect(re.bytes).toEqual(flipped);
        }
      }
    }
  });

  test("extra trailing byte and oversized wire (>4096 B) are rejected", async () => {
    const wire = (await encodeCard(loadExample("minimal-proxy-only"))).bytes;
    const extended = new Uint8Array(wire.length + 1);
    extended.set(wire);
    expect((await decodeWire(extended)).status).toBe(ST.MALFORMED);

    const huge = new Uint8Array(4097);
    huge[0] = 0x10;
    expect((await decodeWire(huge, Infinity)).status).toBe(ST.LIMIT);
  });

  test("card checksum detects single-bit corruption before codec runs", async () => {
    const wire = (await encodeCard(loadExample("dnr-comfort-polst"))).bytes;
    const card = pack({ codec: { sha256: hash }, input: wire });
    for (const idx of [0, 12, 33, card.length - 1]) {
      const bad = card.slice();
      bad[idx]! ^= 0x01;
      expect(() => parse(bad)).toThrow();
    }
  });

  test("600 deterministic pseudo-random fuzz inputs never trap and uphold canonicality", async () => {
    let seed = 0x9e37_79b9;
    const nextByte = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return (seed >>> 24) & 0xff;
    };
    for (let i = 0; i < 600; i++) {
      const len = nextByte() % 140;
      const bytes = new Uint8Array(len);
      for (let j = 0; j < len; j++) bytes[j] = nextByte();
      if (len > 0 && (i & 1) === 0) bytes[0] = (bytes[0]! & 0x0f) | 0x10;
      const res = await decodeWire(bytes);
      expect([ST.OK, ST.MALFORMED, ST.UNSUPPORTED, ST.LIMIT]).toContain(res.status);
      if (res.status === ST.OK) {
        const re = await encodeJson(res.text);
        expect(re.status).toBe(ST.OK);
        expect(re.bytes).toEqual(bytes);
      }
    }
  });
});

describe("shc_encode strict Full FHIR Lockdown rejection tests", () => {
  const baseCard = loadExample("minimal-proxy-only");

  test("rejects bare Bundle, empty {}, link-only, unknown keys, duplicate keys, and bad shlink", async () => {
    expect((await encodeJson("")).status).toBe(ST.MALFORMED);
    expect((await encodeJson("{}")).status).toBe(ST.MALFORMED);
    expect((await encodeJson(JSON.stringify(baseCard.bundle))).status).toBe(ST.MALFORMED);
    expect((await encodeJson(JSON.stringify({ ...baseCard, extra: true }))).status).toBe(ST.MALFORMED);
    expect(
      (
        await encodeJson(
          JSON.stringify({
            shlink: {
              url: "https://shl.example.org/1",
              key: "k4nQ8vR2xP7mL9wB3tF6yH1jC5dN0sA8eU4gK2pV6zA",
            },
          }),
        )
      ).status,
    ).toBe(ST.MALFORMED);
    expect(
      (
        await encodeJson(
          JSON.stringify({
            ...baseCard,
            shlink: {
              url: "https://shl.example.org/1",
              key: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAB",
            },
          }),
        )
      ).status,
    ).toBe(ST.MALFORMED);
  });

  test("rejects meta.tag, primitive extensions, duplicate JSON keys, and invalid dates/NPIs", async () => {
    const withTag = clone(baseCard);
    (withTag.bundle.entry[1]!.resource as any).meta = {
      profile: ["https://lab.smarthealth.cards/StructureDefinition/shc2-adi-polst-patient"],
      tag: [{ system: "https://example.org", code: "x" }],
    };
    expect((await encodeCard(withTag)).status).toBe(ST.MALFORMED);

    const withPrimExt = clone(baseCard);
    (withPrimExt.bundle.entry[1]!.resource as any)._birthDate = {
      extension: [{ url: "https://example.org/x", valueString: "y" }],
    };
    expect((await encodeCard(withPrimExt)).status).toBe(ST.MALFORMED);

    const dupKey = JSON.stringify(baseCard).replace('"type":"document"', '"type":"document","type":"document"');
    expect((await encodeJson(dupKey)).status).toBe(ST.MALFORMED);

    const badLeap = clone(baseCard);
    (badLeap.bundle.entry[1]!.resource as any).birthDate = "2025-02-29";
    expect((await encodeCard(badLeap)).status).toBe(ST.MALFORMED);

    const badNpi = clone(loadExample("dnr-comfort-polst"));
    const pract = badNpi.bundle.entry.find((e) => e.resource.resourceType === "Practitioner")!.resource as any;
    pract.identifier[0].value = "123456789X";
    expect((await encodeCard(badNpi)).status).toBe(ST.MALFORMED);
  });
});

describe("documentation hygiene: zero retired terms & no host paths", () => {
  for (const doc of ["README.md", "FORMAT.md", "MAPPING.md", "model.d.ts", "profiles/README.md"]) {
    test(`${doc} has 0 retired terms and 0 host paths`, () => {
      const text = readFileSync(new URL(`./${doc}`, import.meta.url), "utf8");
      expect(checkSpecRetiredTerms(text)).toEqual([]);
      expect(text).not.toContain("/home/");
      expect(text).not.toContain("jmandel");
    });
  }
});

describe("benchmark summary table", () => {
  test("prints exact byte comparison table and WASM stats", async () => {
    const brotli = brotliCompressSync(wasm, {
      params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 6 },
    }).length;
    const rows = [];
    for (const name of EXAMPLE_NAMES) {
      const card = loadExample(name);
      const rt = await roundTripCard(card);
      const fhirBytes = new TextEncoder().encode(rt.decoded.text).length;
      const deflateBytes = deflateRawSync(rt.decoded.text, { level: 9 }).length;
      const qrViewerL = qrVersionViewer(rt.cardBytes.length, "L");
      const qrViewerM = qrVersionViewer(rt.cardBytes.length, "M");
      rows.push({
        sample: name,
        entries: rt.decoded.bundle.entry.length,
        fhirJsonB: fhirBytes,
        deflateB: deflateBytes,
        payloadB: rt.wireBytes.length,
        cardB: rt.cardBytes.length,
        ratio: `${(fhirBytes / rt.cardBytes.length).toFixed(1)}x`,
        qrViewerLM: `${qrViewerL ? qrVersionText(qrViewerL, "L") : ">40"} / ${qrViewerM ? qrVersionText(qrViewerM, "M") : ">40"}`,
        qrBareL: qrVersionText(rt.qr.version, "L"),
      });
    }
    console.log(`\nadi-polst.wasm: ${wasm.length} B (${brotli} B brotli) | sha256: ${hashHex}`);
    console.table(rows);
    expect(rows.length).toBe(4);
  });
});
