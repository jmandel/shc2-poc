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
import { checkSpecRetiredTerms, qrVersionText } from "../../web/site/shared/terms.ts";
import { qrVersionViewer } from "../../tools/gen-docs.ts";
import { adiPolstCard, renderReactCardToView } from "../../web/components/cards/index.ts";
import { scoreAdiPolst } from "../../web/core/viewer/view-models/adi-polst.ts";
import type { RenderContext } from "../../web/core/viewer/renderers.ts";
import type { Shc2AdiPolstBundle, Shc2AdiPolstCardContents } from "./model.d.ts";

const ST = { OK: 0, MALFORMED: 1, UNSUPPORTED: 2, LIMIT: 3 };
const wasm = new Uint8Array(await Bun.file(new URL("./adi-polst.wasm", import.meta.url)).arrayBuffer());
const mod = await WebAssembly.compile(wasm);
const hash = await sha256(wasm);
const hashHex = hex(hash);

const encodeCard = (card: unknown) =>
  callCodecExport(mod, "shc_encode", JSON.stringify(card));
const encodeJson = (json: string) => callCodecExport(mod, "shc_encode", json);
const decodeWire = (wire: Uint8Array, maxInputBytes?: number) =>
  callCodecExport(mod, "shc_decode", wire, maxInputBytes !== undefined ? { maxInputBytes } : undefined);

const EXAMPLE_NAMES = [
  "pacio-adi-pmo-hybrid-shl",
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
    encodeMemoryBytes: encRes.memoryBytes,
  };
}

function makeRenderCtx(
  bundle: Shc2AdiPolstBundle,
  name: string,
  cardBytes?: number,
  qrVersion: number | null = null,
): RenderContext {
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

describe("adi-polst.wasm v3 CODEC-ABI v0.2 & static audit", () => {
  test("passes auditWasm with 0 violations (zero imports, zero SIMD, host-policy bounded memory)", () => {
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

  test("shc_info returns valid CODEC-ABI v0.2 v3 metadata with closed profileHints", async () => {
    const info = await readCodecInfo(mod);
    expect(info).toEqual({
      abi: "0.2",
      name: "adi-polst",
      version: "3.0.0",
      fhirVersion: "4.0.1",
      bundleType: "document",
      canonical: false,
      preserveOriginalIds: true,
      profileHints: [
        "https://lab.smarthealth.cards/StructureDefinition/shc2-adi-polst-bundle",
        "https://lab.smarthealth.cards/StructureDefinition/shc2-adi-polst-composition",
        "https://lab.smarthealth.cards/StructureDefinition/shc2-adi-polst-consent",
      ],
      hasEncode: true,
      maxMemoryPages: 1024,
    });
  });

  test("codec.json matches compiled WASM SHA-256 and byte sizes (Brotli q6)", () => {
    const meta = JSON.parse(readFileSync(new URL("./codec.json", import.meta.url), "utf8"));
    const brotliBytes = brotliCompressSync(wasm, {
      params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 6 },
    }).length;
    expect(meta.sha256).toBe(hashHex);
    expect(meta.wasmBytes).toBe(wasm.length);
    expect(meta.brotliBytes).toBe(brotliBytes);
    expect(meta.bundleType).toBe("document");
    expect(meta.declaredMaxMemoryPages).toBeNull();
    expect(meta.canonical).toBe(false);
    expect(meta.preserveOriginalIds).toBe(true);
  });
});

describe("showcase examples: closed-profile encode -> QR -> decode -> bit-for-bit re-encode", () => {
  for (const name of EXAMPLE_NAMES) {
    test(`example "${name}" round-trips losslessly through SHC2 QR transport within 64 MiB RAM`, async () => {
      const card = loadExample(name);
      const rt = await roundTripCard(card);
      expect(rt.encodeMemoryBytes).toBeLessThanOrEqual(64 * 1024 * 1024);

      const dec = await decodeWire(rt.wireBytes);
      expect(dec.status).toBe(ST.OK);

      const envelope = JSON.parse(dec.text) as Shc2AdiPolstCardContents;
      expect(envelope.bundle.resourceType).toBe("Bundle");
      expect(envelope.bundle.type).toBe("document");
      expect(envelope.bundle.meta?.profile).toEqual([
        "https://lab.smarthealth.cards/StructureDefinition/shc2-adi-polst-bundle",
      ]);
      expect(envelope.bundle).toEqual(card.bundle);
      expect(envelope.shlink).toEqual(card.shlink);

      // Bit-for-bit idempotence: shc_encode(shc_decode(wire)) === wire
      const reEnc = await encodeJson(dec.text);
      expect(reEnc.status).toBe(ST.OK);
      expect(reEnc.bytes).toEqual(rt.wireBytes);
      expect(rt.qr.version).toBeLessThanOrEqual(20);
    }, 180_000);
  }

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

  test("dnr-comfort-polst emits verified POLST LOINC, active SNOMED, policyRule, and THO CREATE activity", () => {
    const card = loadExample("dnr-comfort-polst");
    const b = card.bundle;
    const consent = b.entry.find((e) => e.resource.resourceType === "Consent")!.resource as any;
    expect(consent.policyRule).toEqual({ text: "US-MA" });

    const srs = b.entry
      .filter((e) => e.resource.resourceType === "ServiceRequest")
      .map((e) => e.resource as any);
    expect(srs.length).toBe(7);
    expect(srs[0].category[0].coding[1].code).toBe("100822-6");
    expect(srs[0].doNotPerform).toBe(true);
    expect(srs[1].category[0].coding[1].code).toBe("100823-4");
    expect(srs[1].code.coding[0].code).toBe("LA33475-7");
    expect(srs[3].code.coding[0].code).toBe("229912004");
    expect(srs[4].code.coding[0].code).toBe("281800008");

    const organ = b.entry.find(
      (e) =>
        e.resource.resourceType === "Observation" &&
        (e.resource as any).code.coding[0].code === "75781-5",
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
    const prov = card.bundle.entry.find((e) => e.resource.resourceType === "Provenance")!
      .resource as any;
    expect(prov.activity.coding[0]).toEqual({
      system: "http://terminology.hl7.org/CodeSystem/v3-DocumentCompletion",
      code: "LA",
      display: "legally authenticated",
    });
  });
});

describe("open-world zero-coercion lossless mode (real upstream PACIO ADI 2.0 bundles)", () => {
  test("preserves upstream PACIO ADI 2.0 PACP/PMO extensions, additional narratives, urn:uuid fullUrls, and extra resources bit-for-bit", async () => {
    const upstreamPacio = {
      bundle: {
        resourceType: "Bundle",
        meta: {
          profile: [
            "http://hl7.org/fhir/us/pacio-adi/StructureDefinition/ADI-PersonalAdvanceCarePlan",
          ],
          lastUpdated: "2024-03-29T14:25:34.001-05:00",
        },
        identifier: {
          system: "http://example.org/GoodHealthClinic/id",
          value: "20240329-PACP-001",
        },
        type: "document",
        timestamp: "2024-03-29T14:25:34.001-05:00",
        entry: [
          {
            fullUrl: "urn:uuid:11111111-1111-4111-8111-111111111111",
            resource: {
              resourceType: "Composition",
              id: "pacp-comp",
              extension: [
                {
                  url: "http://hl7.org/fhir/us/pacio-adi/StructureDefinition/adi-document-revoke-status",
                  valueCode: "active",
                },
                {
                  url: "http://hl7.org/fhir/us/pacio-adi/StructureDefinition/adi-participant-extension",
                  valueReference: { reference: "urn:uuid:22222222-2222-4222-8222-222222222222" },
                },
              ],
              text: {
                status: "additional",
                div: '<div xmlns="http://www.w3.org/1999/xhtml"><p>Betsy Smith-Johnson PACIO ADI 2.0 Narrative</p></div>',
              },
              status: "final",
              type: {
                coding: [
                  {
                    system: "http://loinc.org",
                    code: "81334-5",
                    display: "Patient Personal advance care plan",
                  },
                ],
              },
              subject: { reference: "urn:uuid:22222222-2222-4222-8222-222222222222" },
              date: "2024-03-29T14:25:34.001-05:00",
              author: [{ reference: "urn:uuid:22222222-2222-4222-8222-222222222222" }],
              title: "Personal Advance Care Plan",
            },
          },
          {
            fullUrl: "urn:uuid:22222222-2222-4222-8222-222222222222",
            resource: {
              resourceType: "Patient",
              id: "pat-betsy",
              name: [{ family: "Smith-Johnson", given: ["Betsy"] }],
              birthDate: "1950-11-15",
            },
          },
          {
            fullUrl: "urn:uuid:33333333-3333-4333-8333-333333333333",
            resource: {
              resourceType: "Observation",
              id: "obs-precond",
              extension: [
                {
                  url: "http://hl7.org/fhir/us/pacio-adi/StructureDefinition/adi-enclosedPrecondition-extension",
                  valueCodeableConcept: { text: "If I am in a persistent vegetative state" },
                },
              ],
              status: "final",
              code: {
                coding: [
                  {
                    system: "http://loinc.org",
                    code: "75780-7",
                    display:
                      "Preferred location to spend final days if possible to choose Narrative - Reported",
                  },
                ],
              },
              subject: { reference: "urn:uuid:22222222-2222-4222-8222-222222222222" },
              valueString: "At home surrounded by family",
            },
          },
          {
            fullUrl: "urn:uuid:44444444-4444-4444-8444-444444444444",
            resource: {
              resourceType: "Condition",
              id: "cond-extra",
              subject: { reference: "urn:uuid:22222222-2222-4222-8222-222222222222" },
              code: { text: "Chronic heart failure" },
            },
          },
        ],
      },
    };

    const enc = await encodeCodec(mod, upstreamPacio);
    const dec = await runCodec(mod, enc.bytes);
    expect(dec.bundle).toEqual(upstreamPacio.bundle);

    // Also test open-world bundle WITHOUT Bundle.meta at all
    const noMeta = {
      bundle: {
        resourceType: "Bundle",
        type: "collection",
        entry: [
          {
            fullUrl: "resource:0",
            resource: {
              resourceType: "Patient",
              name: [{ family: "NoMeta", given: ["Test"] }],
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
        url: "https://shl.example.org/adi/1",
        key: "k4nQ8vR2xP7mL9wB3tF6yH1jC5dN0sA8eU4gK2pV6zA",
      },
    };
    const enc = await encodeCard(shlOnly);
    expect(enc.status).toBe(ST.OK);
    const dec = await runCodec(mod, enc.bytes);
    expect(dec.bundle).toBeUndefined();
    expect(dec.shlink).toEqual(shlOnly.shlink);
  });
});

describe("checked test vectors", () => {
  test("minimal-proxy-only.json matches exact inputHex, cardHex, qrText, and decoded bundle", async () => {
    const v = JSON.parse(
      readFileSync(new URL("./vectors/minimal-proxy-only.json", import.meta.url), "utf8"),
    );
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
    const byType = (rt: string) =>
      b.entry.filter((e) => e.resource.resourceType === rt).map((e) => e.resource as any);

    const customDocType = {
      coding: [
        { system: "https://example.org/doc-types", code: "MOLST-PED", display: "Pediatric MOLST" },
      ],
      text: "Pediatric Portable Orders",
    };
    const comp = byType("Composition")[0];
    comp.type = customDocType;
    comp.title = "Pediatric Portable Orders";
    const consent = byType("Consent")[0];
    consent.category = [
      {
        coding: [
          { system: "http://loinc.org", code: "42348-3", display: "Advance Healthcare Directives" },
        ],
      },
      customDocType,
    ];

    const rp0 = byType("RelatedPerson")[0];
    rp0.relationship[1] = {
      coding: [
        { system: "http://terminology.hl7.org/CodeSystem/v3-RoleCode", code: "NIECE", display: "niece" },
      ],
    };
    consent.provision.actor[0].role = { text: "Surgical and ICU decisions only" };

    const srs = byType("ServiceRequest");
    delete srs[0].doNotPerform;
    srs[0].code = { text: "Modified CPR: defibrillation only, no compressions" };
    srs[1].code = { text: "Limited ICU trial (48h)" };
    for (let i = 2; i < srs.length; i++) {
      delete srs[i].doNotPerform;
      srs[i].orderDetail = [{ text: `Custom order detail #${i}` }];
    }

    const obs = byType("Observation");
    obs[0].valueCodeableConcept = { text: "Corneas and kidneys only" };
    delete obs[1].valueString;
    obs[1].valueCodeableConcept = { text: "Limited brain autopsy for research" };
    delete obs[2].valueString;
    obs[2].valueCodeableConcept = { text: "Home with palliative care team" };

    const pract = byType("Practitioner")[0];
    pract.qualification[0].code = {
      coding: [
        {
          system: "http://terminology.hl7.org/CodeSystem/v2-0360",
          code: "DO",
          display: "Doctor of Osteopathy",
        },
      ],
      text: "DO (Palliative Care)",
    };

    const enc = await encodeCard(card);
    expect(enc.status, `encode failed: ${enc.text}`).toBe(ST.OK);
    const dec = await decodeWire(enc.bytes);
    expect(dec.status, `decode failed: ${dec.text}`).toBe(ST.OK);

    const out = JSON.parse(dec.text) as Shc2AdiPolstCardContents;
    expect(out.bundle).toEqual(card.bundle);

    // Bit-for-bit idempotence
    const reEnc = await encodeJson(dec.text);
    expect(reEnc.status).toBe(ST.OK);
    expect(reEnc.bytes).toEqual(enc.bytes);
  });
});

describe("viewer plugin: pure FHIR rendering, DNR/POLST life-safety banners & Track 1A XSS escaping", () => {
  test("scores all showcase bundles at 100 and renders DNR/DNI, Selective, Full Code, and Proxy-Only banners", () => {
    const dnr = loadExample("dnr-comfort-polst").bundle;
    expect(scoreAdiPolst(dnr)).toBe(100);
    expect(adiPolstCard.canRender(dnr)).toBe(100);
    const dnrView = renderReactCardToView(adiPolstCard, makeRenderCtx(dnr, "dnr-comfort-polst", 722, 19));
    expect(dnrView.html).toContain("adi-code-dnr");
    expect(dnrView.html).toContain('role="alert"');
    expect(dnrView.html).toContain("DO NOT ATTEMPT RESUSCITATION (DNR) / DO NOT INTUBATE (DNI)");
    expect(dnrView.html).toContain("Comfort-Focused Treatment");
    expect(dnrView.html).toContain("Margaret Kowalski");
    expect(dnrView.html).toContain("tel:+1-617-555-0142");

    const sel = loadExample("selective-treatment-polst").bundle;
    const selView = renderReactCardToView(adiPolstCard, makeRenderCtx(sel, "selective-treatment-polst", 435, 15));
    expect(selView.html).toContain("adi-code-dnr");
    expect(selView.html).toContain("Selective Treatment");

    const full = loadExample("full-code-advance-directive").bundle;
    const fullView = renderReactCardToView(adiPolstCard, makeRenderCtx(full, "full-code-advance-directive", 500, 16));
    expect(fullView.html).toContain("adi-code-full");
    expect(fullView.html).toContain("ATTEMPT CPR (FULL CODE)");
    expect(fullView.html).toContain("v3-DocumentCompletion LA");

    const min = loadExample("minimal-proxy-only").bundle;
    const minView = renderReactCardToView(adiPolstCard, makeRenderCtx(min, "minimal-proxy-only", 186, 9));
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

    const view = renderReactCardToView(adiPolstCard, makeRenderCtx(hostile, "xss-hostile"));
    expect(view.html).not.toContain("<script>");
    expect(view.html).not.toContain("<img ");
    expect(view.html).not.toContain("<svg ");
    expect(view.html).not.toContain('href="javascript:');
    expect(view.html).toContain("&lt;script&gt;evil()&lt;/script&gt;");
    expect(view.html).toContain("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;");
  });
});

describe("malformed / corrupted / truncated / fuzz inputs: 0 WASM traps", () => {
  test("empty input returns MALFORMED; reserved entropy (0x0c) and R6 (0x03) return UNSUPPORTED", async () => {
    expect((await decodeWire(new Uint8Array(0))).status).toBe(ST.MALFORMED);
    expect((await decodeWire(new Uint8Array([0x10, 0x00]))).status).toBe(ST.MALFORMED);
    expect((await decodeWire(new Uint8Array([0x0d, 0x00]))).status).toBe(ST.UNSUPPORTED);
    expect((await decodeWire(new Uint8Array([0x03, 0x00]))).status).toBe(ST.UNSUPPORTED);
  });

  test("truncated prefixes of minimal-proxy-only never trap and reject", async () => {
    const wire = (await encodeCard(loadExample("minimal-proxy-only"))).bytes;
    for (let len = 0; len < wire.length; len += Math.max(1, Math.floor(wire.length / 25))) {
      expect((await decodeWire(wire.subarray(0, len))).status).not.toBe(ST.OK);
    }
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

  test("150 deterministic pseudo-random fuzz inputs never trap", async () => {
    let seed = 0x9e37_79b9;
    const nextByte = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return (seed >>> 24) & 0xff;
    };
    for (let i = 0; i < 150; i++) {
      const len = nextByte() % 140;
      const bytes = new Uint8Array(len);
      for (let j = 0; j < len; j++) bytes[j] = nextByte();
      const res = await decodeWire(bytes);
      expect([ST.OK, ST.MALFORMED, ST.UNSUPPORTED, ST.LIMIT]).toContain(res.status);
    }
  }, 180_000);
});

describe("shc_encode strict closed-profile rejection tests", () => {
  const baseCard = loadExample("minimal-proxy-only");

  test("rejects bare Bundle, empty {}, unknown envelope keys, and bad shlink", async () => {
    expect((await encodeJson("")).status).toBe(ST.MALFORMED);
    expect((await encodeJson("{}")).status).toBe(ST.MALFORMED);
    expect((await encodeJson(JSON.stringify(baseCard.bundle))).status).toBe(ST.MALFORMED);
    expect((await encodeJson(JSON.stringify({ ...baseCard, extra: true }))).status).toBe(
      ST.MALFORMED,
    );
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

  test("rejects meta.tag, primitive extensions, duplicate JSON keys, and invalid dates/NPIs in closed-profile mode", async () => {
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

    const dupKey = JSON.stringify(baseCard).replace(
      '"type":"document"',
      '"type":"document","type":"document"',
    );
    expect((await encodeJson(dupKey)).status).toBe(ST.MALFORMED);

    const badLeap = clone(baseCard);
    (badLeap.bundle.entry[1]!.resource as any).birthDate = "2025-02-29";
    expect((await encodeCard(badLeap)).status).toBe(ST.MALFORMED);

    const badNpi = clone(loadExample("dnr-comfort-polst"));
    const pract = badNpi.bundle.entry.find((e) => e.resource.resourceType === "Practitioner")!
      .resource as any;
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
    console.log(`\nadi-polst.wasm (v3): ${wasm.length} B (${brotli} B brotli) | sha256: ${hashHex}`);
    console.table(rows);
    expect(rows.length).toBe(5);
  }, 180_000);
});
