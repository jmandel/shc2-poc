import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { deflateRawSync } from "node:zlib";
import { pack, parse, parseEnvelope } from "../../src/card.ts";
import { callCodecExport, CodecError, encodeCodec, hex, hexToBytes, readCodecInfo, runCodec, sha256 } from "../../src/host.ts";
import { bytesToDigits, cardBytesFromText, digitsToBytes, toQr } from "../../src/transport.ts";
import { auditWasm } from "../../src/wasm-audit.ts";
import { checkSpecRetiredTerms } from "../../web/site/shared/terms.ts";
import { qrVersionViewer } from "../../tools/gen-docs.ts";
import { ciedImplantCard, renderReactCardToView } from "../../web/components/cards/index.ts";
import { scoreCiedImplant } from "../../web/core/viewer/view-models/cied-implant.ts";
import type { Shc2CiedImplantCardContents } from "./model.d.ts";

const ST = { OK: 0, MALFORMED: 1, UNSUPPORTED: 2, LIMIT: 3 };
const wasm = new Uint8Array(await Bun.file(new URL("./cied-implant.wasm", import.meta.url)).arrayBuffer());
const mod = await WebAssembly.compile(wasm);
const hash = await sha256(wasm);
const hashHex = hex(hash);

const encodeCard = (card: Shc2CiedImplantCardContents) =>
  callCodecExport(mod, "shc_encode", JSON.stringify(card));
const encodeCardJson = (json: string) => callCodecExport(mod, "shc_encode", json);
const decodeWire = (wire: Uint8Array) => callCodecExport(mod, "shc_decode", wire);
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));

async function roundTripCard(card: Shc2CiedImplantCardContents) {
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

  // Verify strict bit-for-bit idempotence: shc_encode(shc_decode(wire)) === wire
  const rawDec = await decodeWire(encRes.bytes);
  expect(rawDec.status).toBe(ST.OK);
  const reEnc = await encodeCardJson(rawDec.text);
  expect(reEnc.status, `re-encode failed: ${reEnc.text}`).toBe(ST.OK);
  expect(reEnc.bytes).toEqual(encRes.bytes);

  return {
    wireBytes: encRes.bytes,
    cardBytes,
    digits,
    qr,
    decoded,
    rawDecodedJson: rawDec.text,
    encodeMs: encRes.milliseconds,
  };
}

const EXAMPLE_IDS = [
  "dual-chamber-pacemaker",
  "crt-d-heart-failure",
  "icd-abandoned-lead-mri-unsafe",
  "leadless-micra",
] as const;

function loadExample(id: (typeof EXAMPLE_IDS)[number]): Shc2CiedImplantCardContents {
  return JSON.parse(
    readFileSync(new URL(`./examples/${id}.json`, import.meta.url), "utf8"),
  ) as Shc2CiedImplantCardContents;
}

describe("cied-implant WASM static audit & CODEC-ABI v0.2 compliance", () => {
  test("auditWasm passes with 0 violations, 0 imports, 0 floats, 0 table ops, host-policy bounded memory", () => {
    const audit = auditWasm(wasm, { mode: "codec" });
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

  test("shc_info() returns exact CODEC-ABI v0.2 v3 metadata with closed + US Core profileHints", async () => {
    const info = await readCodecInfo(mod);
    expect(info).toEqual({
      abi: "0.2",
      name: "cied-implant",
      version: "3.0.0",
      fhirVersion: "4.0.1",
      bundleType: "collection",
      canonical: false,
      preserveOriginalIds: true,
      hasEncode: true,
      profileHints: [
        "https://lab.smarthealth.cards/StructureDefinition/shc2-cied-implant-bundle",
        "http://hl7.org/fhir/us/core/StructureDefinition/us-core-implantable-device",
        "http://hl7.org/fhir/us/core/StructureDefinition/us-core-patient",
      ],
    });
  });

  test("shc_alloc(0) returns a valid non-zero pointer", () => {
    const inst = new WebAssembly.Instance(mod, {});
    const alloc = inst.exports.shc_alloc as (len: number) => number;
    expect(alloc(0) >>> 0).toBeGreaterThan(0);
  });
});

describe("4 clinical sample cards: round-trip, canonical determinism, and FHIR R4 semantics", () => {
  for (const id of EXAMPLE_IDS) {
    test(`${id}: encode -> pack(sha256) -> QR digits -> parse -> runCodec -> bit-for-bit idempotent`, async () => {
      const card = loadExample(id);
      const rt = await roundTripCard(card);

      expect(rt.cardBytes[0]).toBe(0);
      expect(hex(rt.cardBytes.subarray(1, 33))).toBe(hashHex);
      expect(rt.cardBytes.length).toBe(33 + rt.wireBytes.length + 2);

      // Canonical envelope emitted on shc_decode: {"bundle":...} or {"bundle":...,"shlink":...}
      const rawObj = JSON.parse(rt.rawDecodedJson) as Record<string, unknown>;
      expect(rawObj.bundle).toBeDefined();
      expect(Object.keys(rawObj)).toEqual(card.shlink ? ["bundle", "shlink"] : ["bundle"]);

      // Canonical determinism: reversed top-level key order yields identical bytes
      const reordered = Object.fromEntries(Object.entries(card).reverse());
      const reEnc = await encodeCardJson(JSON.stringify(reordered));
      expect(reEnc.status).toBe(ST.OK);
      expect(reEnc.bytes).toEqual(rt.wireBytes);

      // Sequential resource:N fullUrl check & closed derivative meta.profile tags
      expect(rt.decoded.bundle.meta?.profile).toEqual([
        "https://lab.smarthealth.cards/StructureDefinition/shc2-cied-implant-bundle",
      ]);
      const entries = rt.decoded.bundle.entry as Array<{ fullUrl: string; resource: any }>;
      expect(entries.length).toBeGreaterThanOrEqual(3);
      for (let i = 0; i < entries.length; i++) {
        expect(entries[i]!.fullUrl).toBe(`resource:${i}`);
        expect(entries[i]!.resource.id).toBe(String(i));
        expect(entries[i]!.resource.meta?.profile?.[0]).toStartWith(
          "https://lab.smarthealth.cards/StructureDefinition/shc2-cied-implant-",
        );
      }
      expect(entries[0]!.resource.resourceType).toBe("Patient");
      expect(entries[1]!.resource.resourceType).toBe("Device");
      expect(entries[1]!.resource.patient).toEqual({ reference: "resource:0" });
    });
  }

  test("crt-d-heart-failure flagship: 3 active leads, UDI, VT/VF zones, pacemaker-dependent, telemetry & shlink", async () => {
    const card = loadExample("crt-d-heart-failure");
    const rt = await roundTripCard(card);
    const entries = rt.decoded.bundle.entry.map((e: any) => e.resource);

    expect(entries.length).toBe(14);
    const gen = entries[1];
    expect(gen.type.coding[0]).toEqual({
      system: "http://snomed.info/sct",
      code: "704707009",
      display: "Cardiac resynchronization therapy implantable defibrillator",
    });
    expect(gen.udiCarrier[0]).toEqual({
      deviceIdentifier: "00643169769854",
      carrierHRF: "(01)00643169769854(11)250312(21)PZR704219S",
    });
    expect(gen.owner).toEqual({ reference: "resource:5" });

    for (const idx of [2, 3, 4]) {
      expect(entries[idx].resourceType).toBe("Device");
      expect(entries[idx].status).toBe("active");
      expect(entries[idx].parent).toEqual({ reference: "resource:1" });
    }

    expect(entries[5]).toMatchObject({
      resourceType: "Organization",
      active: true,
      name: "Massachusetts General Hospital Heart Center",
    });
    expect(entries[6]).toMatchObject({
      resourceType: "Practitioner",
      name: [{ text: "Dr. Elena Rostova, MD, FHRS" }],
      telecom: [{ system: "phone", value: "+1-617-555-0192", use: "work" }],
    });

    const mri = entries[7];
    expect(mri.code.coding[0].code).toBe("mri-safety-status");
    expect(mri.valueCodeableConcept.coding[0].code).toBe("mr-conditional");
    expect(mri.component[0].valueQuantity.value).toBe(1.5);
    expect(mri.component[2].valueQuantity.value).toBe(2);

    const settingsObs = entries[8];
    expect(settingsObs.code.coding[0]).toEqual({
      system: "urn:iso:std:iso:11073:10101",
      code: "730752",
      display: "MDC_IDC_SET_BRADY_MODE",
    });
    expect(settingsObs.valueCodeableConcept.text).toBe("CRT-DDDR");

    const depObs = entries[9];
    expect(depObs.code.coding[0].code).toBe("pacemaker-dependent");
    expect(depObs.valueBoolean).toBe(true);

    const battObs = entries[10];
    expect(battObs.code.coding[0].code).toBe("721280");
    expect(battObs.component[1].valueQuantity.value).toBe(7.8);

    expect(entries[11].device).toEqual({ reference: "resource:2" });
    expect(entries[12].device).toEqual({ reference: "resource:3" });
    expect(entries[13].device).toEqual({ reference: "resource:4" });
    expect(entries[13].component[1].valueQuantity.value).toBe(1.2);
    expect(entries[13].component[2].valueQuantity.value).toBe(15.2);

    expect(rt.decoded.shlink).toEqual(card.shlink);
  });

  test("icd-abandoned-lead-mri-unsafe: MR Unsafe alert + abandoned inactive lead has no parent", async () => {
    const card = loadExample("icd-abandoned-lead-mri-unsafe");
    const rt = await roundTripCard(card);
    const entries = rt.decoded.bundle.entry.map((e: any) => e.resource);

    expect(rt.decoded.shlink).toBeUndefined();
    expect(entries[2].status).toBe("active");
    expect(entries[2].parent).toEqual({ reference: "resource:1" });
    expect(entries[3].status).toBe("inactive");
    expect(entries[3].parent).toBeUndefined();
    expect(entries[3].manufacturer).toBe("Abbott");

    const mriObs = entries[6];
    expect(mriObs.valueCodeableConcept.coding[0]).toEqual({
      system: "https://lab.smarthealth.cards/CodeSystem/cied-implant",
      code: "mr-unsafe",
      display: "MR Unsafe",
    });
  });

  test("leadless-micra: 0 transvenous leads, ultra-compact card (<= 280 B)", async () => {
    const card = loadExample("leadless-micra");
    const rt = await roundTripCard(card);
    expect(rt.cardBytes.length).toBeLessThanOrEqual(280);
    expect(rt.decoded.bundle.entry.length).toBe(5);
    expect(rt.decoded.bundle.entry[1].resource.type.coding[0].code).toBe("1204291003");
  });
});

describe("cied-implant v3 open-world zero-coercion lossless mode & link-only SHLink", () => {
  test("passes upstream CardX CIED / US Core bundles 100% losslessly with zero coercion", async () => {
    const openWorld = {
      bundle: {
        resourceType: "Bundle",
        meta: {
          profile: ["http://hl7.org/fhir/us/cardx-cied/StructureDefinition/cardx-cied-bundle"],
          tag: [{ system: "https://example.org/tags", code: "upstream-ep" }],
        },
        type: "collection",
        entry: [
          {
            fullUrl: "urn:uuid:11111111-1111-4111-8111-111111111111",
            resource: {
              resourceType: "Patient",
              id: "pat-open-1",
              name: [{ family: "Vance", given: ["Arthur"] }],
              telecom: [{ system: "phone", value: "+1-617-555-0100" }],
              birthDate: "1956-09-27",
            },
          },
          {
            fullUrl: "urn:uuid:22222222-2222-4222-8222-222222222222",
            resource: {
              resourceType: "Device",
              id: "dev-open-1",
              status: "entered-in-error",
              manufacturer: "Boston Scientific",
              serialNumber: "BSX-99012",
              modelNumber: "EMBLEM MRI S-ICD",
              modifierExtension: [
                { url: "https://example.org/StructureDefinition/explanted", valueBoolean: true },
              ],
              extension: [
                { url: "https://example.org/StructureDefinition/custom-cied", valueString: "preserved" },
              ],
            },
          },
          {
            fullUrl: "urn:uuid:33333333-3333-4333-8333-333333333333",
            resource: {
              resourceType: "Condition",
              id: "cond-open-1",
              subject: { reference: "Patient/pat-open-1" },
              code: {
                coding: [
                  {
                    system: "http://snomed.info/sct",
                    code: "49436004",
                    display: "Atrial fibrillation",
                  },
                ],
              },
            },
          },
        ],
      },
    };

    const enc = await encodeCardJson(JSON.stringify(openWorld));
    expect(enc.status, `open-world encode failed: ${enc.text}`).toBe(ST.OK);
    const dec = await decodeWire(enc.bytes);
    expect(dec.status, `open-world decode failed: ${dec.text}`).toBe(ST.OK);
    expect(JSON.parse(dec.text)).toEqual(openWorld);

    // Bit-for-bit idempotence
    const reEnc = await encodeCardJson(dec.text);
    expect(reEnc.status).toBe(ST.OK);
    expect(reEnc.bytes).toEqual(enc.bytes);

    // Also test open-world bundle with NO Bundle.meta at all
    const noMeta = {
      bundle: {
        resourceType: "Bundle",
        type: "collection",
        entry: [
          {
            fullUrl: "resource:0",
            resource: {
              resourceType: "Patient",
              name: [{ family: "NoMetaOpenWorld", given: ["Test"] }],
            },
          },
        ],
      },
    };
    const enc2 = await encodeCardJson(JSON.stringify(noMeta));
    expect(enc2.status).toBe(ST.OK);
    const dec2 = await decodeWire(enc2.bytes);
    expect(dec2.status).toBe(ST.OK);
    expect(JSON.parse(dec2.text)).toEqual(noMeta);
  });

  test("supports link-only { shlink } envelope cleanly via encode_card_envelope / decode_card_envelope", async () => {
    const shlOnly = {
      shlink: {
        url: "https://lab.smarthealth.cards/demo-shl/cied-interrogation.jwe",
        key: "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8",
      },
    };
    const enc = await encodeCardJson(JSON.stringify(shlOnly));
    expect(enc.status).toBe(ST.OK);
    const dec = await decodeWire(enc.bytes);
    expect(dec.status).toBe(ST.OK);
    expect(JSON.parse(dec.text)).toEqual(shlOnly);
  });
});

describe("US Core extras, Bundle.identifier/timestamp, custom CodeableConcept escapes & mr-safe", () => {
  test("preserves Bundle.identifier, Bundle.timestamp, US Core Device extras, mr-safe, and custom manufacturer", async () => {
    const card = clone(loadExample("leadless-micra"));
    card.bundle.identifier = {
      system: "https://lab.smarthealth.cards/cied-cards",
      value: "CARD-2026-0001",
    };
    card.bundle.timestamp = "2026-04-02T12:34:56.789Z";
    const gen = card.bundle.entry[1]!.resource as any;
    gen.manufacturer = "LivaNova Custom CRM";
    gen.distinctIdentifier = "DIST-9988";
    gen.manufactureDate = "2025-01-15";
    gen.expirationDate = "2027-01-15";
    gen.lotNumber = "LOT-42A";
    gen.udiCarrier = [{ deviceIdentifier: "00123456789012", carrierHRF: "(01)00123456789012" }];
    gen.property[2].valueCode[0] = {
      coding: [
        {
          system: "https://lab.smarthealth.cards/CodeSystem/cied-implant",
          code: "mr-safe",
          display: "MR Safe",
        },
      ],
      text: "MR Safe",
    };
    const mri = card.bundle.entry[2]!.resource as any;
    mri.valueCodeableConcept = clone(gen.property[2].valueCode[0]);

    const rt = await roundTripCard(card);
    expect(rt.decoded.bundle.identifier).toEqual(card.bundle.identifier);
    expect(rt.decoded.bundle.timestamp).toBe("2026-04-02T12:34:56.789Z");
    const outGen = rt.decoded.bundle.entry[1].resource;
    expect(outGen.manufacturer).toBe("LivaNova Custom CRM");
    expect(outGen.distinctIdentifier).toBe("DIST-9988");
    expect(outGen.manufactureDate).toBe("2025-01-15");
    expect(outGen.expirationDate).toBe("2027-01-15");
    expect(outGen.lotNumber).toBe("LOT-42A");
    expect(outGen.udiCarrier).toEqual([{ deviceIdentifier: "00123456789012", carrierHRF: "(01)00123456789012" }]);
    expect(rt.decoded.bundle.entry[2].resource.valueCodeableConcept.coding[0].code).toBe("mr-safe");
  });

  test("lossless custom CodeableConcept escapes across all 10 clinical enums round-trip bit-for-bit", async () => {
    const card = clone(loadExample("crt-d-heart-failure"));
    delete card.shlink;
    const gen = card.bundle.entry[1]!.resource as any;
    gen.type = {
      coding: [{ system: "http://snomed.info/sct", code: "1388891000", display: "Extravascular ICD" }],
      text: "Extravascular ICD (EV-ICD)",
    };
    gen.property[1].valueCode[0] = { text: "Left mid-axillary substernal pocket" };
    gen.property[2].valueCode[0] = { text: "Conditional pending lead review" };

    const lead0 = card.bundle.entry[2]!.resource as any;
    lead0.type = { text: "Substernal extravascular lead" };
    lead0.property[0].valueCode[0] = { text: "Anterior mediastinum" };
    lead0.property[3].valueCode[0] = { text: "Quadripolar custom vector" };

    const lead1 = card.bundle.entry[3]!.resource as any;
    lead1.status = "unknown";
    delete lead1.parent;
    lead1.property[1].valueCode[0] = { text: "Advisory / enhanced monitoring" };

    const mri = card.bundle.entry[7]!.resource as any;
    mri.valueCodeableConcept = { text: "Conditional pending lead review" };

    const settings = card.bundle.entry[8]!.resource as any;
    settings.valueCodeableConcept = { text: "AAI-SafeR" };
    settings.component[5].valueCodeableConcept = { text: "Inhibit ATP & shock" };

    const batt = card.bundle.entry[10]!.resource as any;
    batt.valueCodeableConcept = { text: "MOS (Middle of Service)" };

    // Lead measurement 0 matches custom active lead0 chamber -> resource:2
    const meas0 = card.bundle.entry[11]!.resource as any;
    meas0.bodySite = { text: "Anterior mediastinum" };
    meas0.device = { reference: "resource:2" };

    // Lead measurement 1 has no active lead for RV anymore (lead1 is unknown) -> generator resource:1
    const meas1 = card.bundle.entry[12]!.resource as any;
    meas1.device = { reference: "resource:1" };

    const rt = await roundTripCard(card);
    const entries = rt.decoded.bundle.entry.map((e: any) => e.resource);
    expect(entries[1].type).toEqual(gen.type);
    expect(entries[1].property[1].valueCode[0]).toEqual({ text: "Left mid-axillary substernal pocket" });
    expect(entries[2].type).toEqual({ text: "Substernal extravascular lead" });
    expect(entries[2].property[0].valueCode[0]).toEqual({ text: "Anterior mediastinum" });
    expect(entries[3].status).toBe("unknown");
    expect(entries[3].parent).toBeUndefined();
    expect(entries[3].property[1].valueCode[0]).toEqual({ text: "Advisory / enhanced monitoring" });
    expect(entries[7].valueCodeableConcept).toEqual({ text: "Conditional pending lead review" });
    expect(entries[8].valueCodeableConcept).toEqual({ text: "AAI-SafeR" });
    expect(entries[10].valueCodeableConcept).toEqual({ text: "MOS (Middle of Service)" });
    expect(entries[11].device).toEqual({ reference: "resource:2" });
    expect(entries[11].bodySite).toEqual({ text: "Anterior mediastinum" });
    expect(entries[12].device).toEqual({ reference: "resource:1" });
  });
});

describe("shc_encode strict closed-FHIR lockdown rejections", () => {
  const base = loadExample("leadless-micra");

  const mut = (fn: (c: any) => void): string => {
    const c = clone(base);
    fn(c);
    return JSON.stringify(c);
  };

  const badCases: [string, string][] = [
    ["bare FHIR Bundle (missing {bundle} envelope)", JSON.stringify(base.bundle)],
    ["empty object {}", "{}"],
    ["unknown top-level key", JSON.stringify({ ...base, extra: 1 })],
    ["unknown Bundle key", mut((c) => { c.bundle.total = 5; })],
    ["wrong Bundle.type", mut((c) => { c.bundle.type = "document"; })],
    ["meta.tag on Bundle", mut((c) => { c.bundle.meta.tag = [{ system: "https://example.org", code: "x" }]; })],
    ["invalid Bundle.timestamp", mut((c) => { c.bundle.timestamp = "2025-09-18"; })],
    ["2nd Patient entry", mut((c) => { const p2 = clone(c.bundle.entry[0]); p2.fullUrl = "resource:99"; p2.resource.id = "99"; c.bundle.entry.push(p2); })],
    ["Patient missing identifier", mut((c) => { delete c.bundle.entry[0].resource.identifier; })],
    ["Patient.telecom (closed out)", mut((c) => { c.bundle.entry[0].resource.telecom = [{ system: "phone", value: "555" }]; })],
    ["Patient primitive extension _birthDate", mut((c) => { c.bundle.entry[0].resource._birthDate = { extension: [{ url: "http://hl7.org/fhir/StructureDefinition/data-absent-reason", valueCode: "unknown" }] }; })],
    ["Device contained resource", mut((c) => { c.bundle.entry[1].resource.contained = [{ resourceType: "Organization", id: "c1", name: "X" }]; })],
    ["Device unauthorized extension", mut((c) => { c.bundle.entry[1].resource.extension = [{ url: "https://example.org/ext", valueString: "x" }]; })],
    ["Generator status entered-in-error", mut((c) => { c.bundle.entry[1].resource.status = "entered-in-error"; })],
    ["Observation status entered-in-error", mut((c) => { c.bundle.entry[2].resource.status = "entered-in-error"; })],
    ["dangling Reference on MRI Safety.device", mut((c) => { c.bundle.entry[2].resource.device.reference = "resource:99"; })],
    ["mismatched MRI status between Generator and Observation", mut((c) => { c.bundle.entry[2].resource.valueCodeableConcept.coding[0].code = "mr-unsafe"; })],
    ["mismatched effectiveDateTime on MRI Safety", mut((c) => { c.bundle.entry[2].resource.effectiveDateTime = "2025-09-19"; })],
    ["quantity exceeds 0.1 resolution (1.55 T)", mut((c) => { c.bundle.entry[2].resource.component[0].valueQuantity.value = 1.55; })],
    ["quantity out of bounds (7.5 T)", mut((c) => { c.bundle.entry[2].resource.component[0].valueQuantity.value = 7.5; })],
    ["lower rate out of bounds (29 bpm)", mut((c) => { c.bundle.entry[3].resource.component[0].valueQuantity.value = 29; })],
    ["PacemakerDependence without Settings", mut((c) => { c.bundle.entry.splice(3, 1); })],
    ["unsupported Condition entry", mut((c) => { c.bundle.entry.push({ fullUrl: "resource:9", resource: { resourceType: "Condition", subject: { reference: "resource:0" } } }); })],
    ["duplicate JSON key", `{"bundle":${JSON.stringify(base.bundle)},"bundle":${JSON.stringify(base.bundle)}}`],
    ["invalid JSON", "{bad json"],
  ];

  for (const [label, json] of badCases) {
    test(`rejects ${label}`, async () => {
      const res = await encodeCardJson(json);
      expect([ST.MALFORMED, ST.LIMIT]).toContain(res.status);
    });
  }
});

describe("viewer card (web/components/cards/CiedImplantCard.tsx): scoring, MRI alerts, and XSS safety", () => {
  test("scores all 4 decoded showcase bundles at 100 and renders MRI banners, generator, leads, battery & settings", async () => {
    for (const id of EXAMPLE_IDS) {
      const rt = await roundTripCard(loadExample(id));
      expect(scoreCiedImplant(rt.decoded.bundle)).toBe(100);
      const view = renderReactCardToView(ciedImplantCard, {
        source: { kind: "sample", name: id },
        bundle: rt.decoded.bundle,
        text: "",
        label: id,
        hasCard: true,
        cardBytes: rt.cardBytes.length,
        bundleBytes: rt.rawDecodedJson.length,
        qrVersion: rt.qr?.version ?? null,
      });
      expect(view.html).toContain("CIED Implant Wallet Card");
      if (id === "icd-abandoned-lead-mri-unsafe") {
        expect(view.html).toContain("MR UNSAFE");
        expect(view.html).toContain("Abandoned");
      } else {
        expect(view.html).toContain("MR CONDITIONAL");
      }
    }
  });

  test("escapes untrusted HTML/script payloads in patient, device, note, and phone fields (zero XSS)", async () => {
    const card = clone(loadExample("crt-d-heart-failure"));
    (card.bundle.entry[0]!.resource as any).name[0].family = '<script>alert("xss")</script>';
    (card.bundle.entry[6]!.resource as any).telecom[0].value = 'javascript:alert(1)';
    (card.bundle.entry[7]!.resource as any).note[0].text = '<img src=x onerror=alert(1)>';
    const rt = await roundTripCard(card);
    const view = renderReactCardToView(ciedImplantCard, {
      source: { kind: "sample", name: "xss-test" },
      bundle: rt.decoded.bundle,
      text: "",
      label: "xss-test",
      hasCard: true,
      cardBytes: rt.cardBytes.length,
      bundleBytes: rt.rawDecodedJson.length,
      qrVersion: rt.qr?.version ?? null,
    });
    expect(view.html).not.toContain("<script>");
    expect(view.html).not.toContain("<img src=x");
    expect(view.html).not.toContain('href="javascript:');
    expect(view.html).toContain("&lt;script&gt;");
  });
});

describe("malformed / truncated / bit-flip / fuzz wire inputs: 0 WASM traps", () => {
  const makeReusableCaller = () => {
    const inst = new WebAssembly.Instance(mod, {});
    const mem = inst.exports.memory as WebAssembly.Memory;
    const shcAlloc = inst.exports.shc_alloc as (len: number) => number;
    const shcDecode = inst.exports.shc_decode as (ptr: number, len: number) => number;
    const td = new TextDecoder();
    return (data: Uint8Array) => {
      const ptr = shcAlloc(data.length) >>> 0;
      new Uint8Array(mem.buffer, ptr, data.length).set(data);
      const rec = shcDecode(ptr, data.length) >>> 0;
      const dv = new DataView(mem.buffer, rec, 12);
      const status = dv.getUint32(0, true);
      const outPtr = dv.getUint32(4, true);
      const outLen = dv.getUint32(8, true);
      const bytes = new Uint8Array(mem.buffer, outPtr, outLen).slice();
      return { status, bytes, text: td.decode(bytes) };
    };
  };

  test("empty input -> MALFORMED; unsupported R6 schema (0x03) and reserved entropy (0x0d) -> UNSUPPORTED", async () => {
    expect((await decodeWire(new Uint8Array(0))).status).toBe(ST.MALFORMED);
    expect((await decodeWire(new Uint8Array([0x03, 0x00]))).status).toBe(ST.UNSUPPORTED);
    expect((await decodeWire(new Uint8Array([0x0d, 0x00]))).status).toBe(ST.UNSUPPORTED);
  });

  test("every truncated prefix of all 4 examples returns non-OK cleanly", async () => {
    const callDecode = makeReusableCaller();
    for (const id of EXAMPLE_IDS) {
      const wire = (await encodeCard(loadExample(id))).bytes;
      for (let len = 0; len < wire.length; len++) {
        const res = callDecode(wire.subarray(0, len));
        expect(res.status).not.toBe(ST.OK);
      }
    }
  }, 180_000);

  test("trailing byte on valid payload rejected cleanly", async () => {
    const wire = (await encodeCard(loadExample("leadless-micra"))).bytes;
    const ext = new Uint8Array(wire.length + 1);
    ext.set(wire);
    expect((await decodeWire(ext)).status).toBe(ST.MALFORMED);
  });

  test("single-bit flips across every byte of leadless-micra never trap", async () => {
    const callDecode = makeReusableCaller();
    const wire = (await encodeCard(loadExample("leadless-micra"))).bytes;
    for (let i = 0; i < wire.length; i++) {
      for (const mask of [0x01, 0x10, 0x80]) {
        const mutated = wire.slice();
        mutated[i] = mutated[i]! ^ mask;
        const res = callDecode(mutated);
        expect([ST.OK, ST.MALFORMED, ST.UNSUPPORTED, ST.LIMIT]).toContain(res.status);
      }
    }
  }, 180_000);

  test("runCodec throws CodecError cleanly on bad wire inputs without trapping", async () => {
    await expect(runCodec(mod, new Uint8Array([0x03, 0x00]))).rejects.toMatchObject({
      status: "UNSUPPORTED",
    } satisfies Partial<CodecError>);
    await expect(runCodec(mod, new Uint8Array([0x01]))).rejects.toMatchObject({
      status: "MALFORMED",
    } satisfies Partial<CodecError>);
  });

  test("500 deterministic pseudo-random fuzz inputs never trap", () => {
    const callDecode = makeReusableCaller();
    let seed = 0xc1ed_5a1e;
    const nextByte = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return (seed >>> 24) & 0xff;
    };
    for (let i = 0; i < 500; i++) {
      const len = nextByte() % 128;
      const bytes = new Uint8Array(len);
      for (let j = 0; j < len; j++) bytes[j] = nextByte();
      const res = callDecode(bytes);
      expect([ST.OK, ST.MALFORMED, ST.UNSUPPORTED, ST.LIMIT]).toContain(res.status);
    }
  });
});

describe("checked test vectors & documentation retired-terms hygiene", () => {
  const vectorFiles = ["leadless-micra.json", "crt-d-and-negative.json"];

  for (const vf of vectorFiles) {
    test(`vectors/${vf} passes full verification`, async () => {
      const parsed = JSON.parse(
        readFileSync(new URL(`./vectors/${vf}`, import.meta.url), "utf8"),
      );
      const items: Record<string, any>[] = Array.isArray(parsed.vectors) ? parsed.vectors : [parsed];
      for (const vec of items) {
        if (vec.qrText) {
          const cardBytes = cardBytesFromText(vec.qrText);
          expect(hex(cardBytes)).toBe(vec.cardHex);
          const env = parseEnvelope(cardBytes);
          expect(env.auth.kind).toBe(vec.expectedAuthKind);
          expect(hex(env.inner.input)).toBe(vec.inputHex);
        }
        const inputBytes = hexToBytes(vec.inputHex);
        if (vec.expectedStatus === "OK") {
          const run = await runCodec(mod, inputBytes);
          expect(run.bundle).toEqual(vec.expectedBundle);
          if (vec.expectedShlink !== undefined) {
            expect(run.shlink).toEqual(vec.expectedShlink);
          }
          expect(run.bundle.entry.length).toBe(vec.expectedEntries);
        } else {
          await expect(runCodec(mod, inputBytes)).rejects.toMatchObject({
            status: vec.expectedStatus,
          } satisfies Partial<CodecError>);
        }
      }
    });
  }

  test("0 retired protocol terms across model.d.ts and normative markdown docs", () => {
    for (const file of ["model.d.ts", "README.md", "FORMAT.md", "MAPPING.md"]) {
      const url = new URL(`./${file}`, import.meta.url);
      if (!existsSync(url)) continue;
      const text = readFileSync(url, "utf8");
      const hits = checkSpecRetiredTerms(text);
      expect(hits).toEqual([]);
    }
  });
});

describe("benchmark summary table", () => {
  test("prints exact byte comparison and QR versions for all 4 examples", async () => {
    const rows = [];
    for (const id of EXAMPLE_IDS) {
      const card = loadExample(id);
      const rt = await roundTripCard(card);
      const fhirBytes = new TextEncoder().encode(rt.decoded.text).length;
      const deflateBytes = deflateRawSync(rt.decoded.text, { level: 9 }).length;
      const qrL = qrVersionViewer(rt.cardBytes.length, "L");
      const qrM = qrVersionViewer(rt.cardBytes.length, "M");
      rows.push({
        sample: id,
        entries: rt.decoded.bundle.entry.length,
        fhirBytes,
        deflateBytes,
        payloadBytes: rt.wireBytes.length,
        cardBytes: rt.cardBytes.length,
        ratio: `${(fhirBytes / rt.cardBytes.length).toFixed(1)}x`,
        qrViewer: `Version ${qrL}-L / Version ${qrM}-M`,
      });
    }
    console.log(`\ncied-implant.wasm: ${wasm.length} B | sha256: ${hashHex}`);
    console.table(rows);
    expect(rows.length).toBe(4);
  });
});
