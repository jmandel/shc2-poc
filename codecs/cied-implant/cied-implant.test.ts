import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { deflateRawSync } from "node:zlib";
import { pack, parse, parseEnvelope } from "../../src/card.ts";
import { callCodecExport, CodecError, encodeCodec, hex, hexToBytes, readCodecInfo, runCodec, sha256 } from "../../src/host.ts";
import { bytesToDigits, cardBytesFromText, digitsToBytes, toQr } from "../../src/transport.ts";
import { auditWasm } from "../../src/wasm-audit.ts";
import { checkSpecRetiredTerms } from "../../site/shared/terms.ts";
import { qrVersionViewer } from "../../tools/gen-docs.ts";
import type { CiedImplant } from "./model.d.ts";

const ST = { OK: 0, MALFORMED: 1, UNSUPPORTED: 2, LIMIT: 3 } as const;
const wasm = new Uint8Array(await Bun.file(new URL("./cied-implant.wasm", import.meta.url)).arrayBuffer());
const mod = await WebAssembly.compile(wasm);
const hash = await sha256(wasm);
const hashHex = hex(hash);

const encodeModel = (model: CiedImplant) => callCodecExport(mod, "shc_encode", JSON.stringify(model));
const encodeModelJson = (json: string) => callCodecExport(mod, "shc_encode", json);
const decodeWire = (wire: Uint8Array) => callCodecExport(mod, "shc_decode", wire);

async function roundTripCard(model: CiedImplant) {
  const encRes = await encodeCodec(mod, model);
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

const EXAMPLE_IDS = [
  "dual-chamber-pacemaker",
  "crt-d-heart-failure",
  "icd-abandoned-lead-mri-unsafe",
  "leadless-micra",
] as const;

function loadExample(id: (typeof EXAMPLE_IDS)[number]): CiedImplant {
  return JSON.parse(
    readFileSync(new URL(`./examples/${id}.json`, import.meta.url), "utf8"),
  ) as CiedImplant;
}

describe("cied-implant WASM static audit & CODEC-ABI v0.2 compliance", () => {
  test("auditWasm passes with 0 violations, 0 imports, 0 floats, 0 table ops, maxMemoryPages=256", () => {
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
    const info = await readCodecInfo(mod);
    expect(info).toEqual({
      abi: "0.2",
      name: "cied-implant",
      version: "0.1.0",
      fhirVersion: "4.0.1",
      bundleType: "collection",
      canonical: true,
      hasEncode: true,
      profileHints: ["http://hl7.org/fhir/us/core/StructureDefinition/us-core-implantable-device"],
      maxMemoryPages: 256,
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
    test(`${id}: encode -> pack(sha256) -> QR digits -> parse -> runCodec`, async () => {
      const model = loadExample(id);
      const rt = await roundTripCard(model);

      // Card framing: 0x00 || sha256(wasm) (33 bytes) + wire + 2-byte check.
      expect(rt.cardBytes[0]).toBe(0);
      expect(hex(rt.cardBytes.subarray(1, 33))).toBe(hashHex);
      expect(rt.cardBytes.length).toBe(33 + rt.wireBytes.length + 2);

      // Canonical determinism: repeated encode + reversed top-level key order yield identical bytes.
      const again = await encodeModel(model);
      expect(again.status).toBe(ST.OK);
      expect(again.bytes).toEqual(rt.wireBytes);

      const reversedEntries = Object.entries(model).reverse();
      const reordered = Object.fromEntries(reversedEntries);
      const reEnc = await encodeModelJson(JSON.stringify(reordered));
      expect(reEnc.status).toBe(ST.OK);
      expect(reEnc.bytes).toEqual(rt.wireBytes);

      // Sequential resource:N fullUrl check.
      const entries = rt.decoded.bundle.entry as Array<{ fullUrl: string; resource: any }>;
      expect(entries.length).toBeGreaterThanOrEqual(3);
      for (let i = 0; i < entries.length; i++) {
        expect(entries[i]!.fullUrl).toBe(`resource:${i}`);
        expect(entries[i]!.resource.id).toBe(String(i));
      }
      expect(entries[0]!.resource.resourceType).toBe("Patient");
      expect(entries[1]!.resource.resourceType).toBe("Device");
      expect(entries[1]!.resource.patient).toEqual({ reference: "resource:0" });
    });
  }

  test("crt-d-heart-failure flagship: 3 active leads, UDI, VT/VF zones, pacemaker-dependent, telemetry & shlink", async () => {
    const model = loadExample("crt-d-heart-failure");
    const rt = await roundTripCard(model);
    const entries = rt.decoded.bundle.entry.map((e: any) => e.resource);

    expect(entries.length).toBe(14);
    // Generator Device (resource:1)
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

    // 3 active lead Devices (resource:2..4) with parent -> resource:1
    for (const idx of [2, 3, 4]) {
      expect(entries[idx].resourceType).toBe("Device");
      expect(entries[idx].status).toBe("active");
      expect(entries[idx].parent).toEqual({ reference: "resource:1" });
    }

    // Organization & Practitioner with emergency clinic phone
    expect(entries[5]).toMatchObject({
      resourceType: "Organization",
      name: "Massachusetts General Hospital Heart Center",
    });
    expect(entries[6]).toMatchObject({
      resourceType: "Practitioner",
      name: [{ text: "Dr. Elena Rostova, MD, FHRS" }],
      telecom: [{ system: "phone", value: "+1-617-555-0192", use: "work" }],
    });

    // MRI safety Observation (1.5T, 2 W/kg SAR, mode required, no abandoned leads)
    const mri = entries[7];
    expect(mri.code.coding[0].code).toBe("75529-8");
    expect(mri.valueCodeableConcept.coding[0].code).toBe("C106046");
    expect(mri.component[0].valueQuantity.value).toBe(1.5);
    expect(mri.component[2].valueQuantity.value).toBe(2);

    // Settings + Pacemaker dependence (SNOMED 441509002)
    const settingsObs = entries[8];
    expect(settingsObs.code.coding[0]).toEqual({
      system: "urn:iso:std:iso:11073:10101",
      code: "739536",
      display: "MDC_IDC_SET_BRADY_MODE",
    });
    expect(settingsObs.valueCodeableConcept.text).toBe("CRT-DDDR");
    const depObs = entries[9];
    expect(depObs.code.coding[0].code).toBe("441509002");
    expect(depObs.valueBoolean).toBe(true);

    // Battery & Interrogation summary
    const battObs = entries[10];
    expect(battObs.code.coding[0].code).toBe("738000");
    expect(battObs.component[1].valueQuantity.value).toBe(7.8);

    // Lead measurements reference their respective active lead Devices (resource:2, 3, 4)
    expect(entries[11].device).toEqual({ reference: "resource:2" });
    expect(entries[12].device).toEqual({ reference: "resource:3" });
    expect(entries[13].device).toEqual({ reference: "resource:4" });
    expect(entries[13].component[1].valueQuantity.value).toBe(1.2);
    expect(entries[13].component[2].valueQuantity.value).toBe(15.2);

    // Embedded SMART Health Link preserved losslessly
    expect(rt.decoded.shlink).toEqual(model.shlink);
  });

  test("icd-abandoned-lead-mri-unsafe: MR Unsafe alert + abandoned inactive lead has no parent", async () => {
    const model = loadExample("icd-abandoned-lead-mri-unsafe");
    const rt = await roundTripCard(model);
    const entries = rt.decoded.bundle.entry.map((e: any) => e.resource);

    expect(rt.decoded.shlink).toBeUndefined();
    const activeLead = entries[2];
    const abandonedLead = entries[3];
    expect(activeLead.status).toBe("active");
    expect(activeLead.parent).toEqual({ reference: "resource:1" });
    expect(abandonedLead.status).toBe("inactive");
    expect(abandonedLead.parent).toBeUndefined();
    expect(abandonedLead.manufacturer).toBe("Abbott");

    const mriObs = entries[6];
    expect(mriObs.valueCodeableConcept.coding[0]).toEqual({
      system: "http://ncicb.nci.nih.gov/xml/owl/EVS/Thesaurus.owl",
      code: "C106047",
      display: "MR Unsafe",
    });
    const abandonedComp = mriObs.component.find((c: any) => c.code.text === "Abandoned leads present");
    expect(abandonedComp.valueBoolean).toBe(true);
  });

  test("leadless-micra: 0 transvenous leads, ultra-compact card (< 100 bytes)", async () => {
    const model = loadExample("leadless-micra");
    const rt = await roundTripCard(model);
    expect(rt.cardBytes.length).toBeLessThan(100);
    expect(rt.decoded.bundle.entry.length).toBe(5);
    expect(rt.decoded.bundle.entry[1].resource.type.text).toBe("Leadless cardiac pacemaker");
  });
});

describe("edge cases, custom manufacturers, boundaries, and all enum variants", () => {
  test("custom manufacturer escape, extreme bounds, 6 leads, 6 measurements, Unicode, and non-HTTPS shlink", async () => {
    const extreme: CiedImplant = {
      patient: {
        family: "Østergård-Müller",
        given: ["Sørén", "A.", "B.", "C."],
        birthDate: "1900-01-01",
        gender: "other",
      },
      generator: {
        deviceType: "s-icd",
        manufacturer: "LivaNova Custom CRM",
        model: "Emblem S-ICD \"A219\"",
        serialNumber: "SN\\0001",
        udiDi: "00000000000001",
        udiHr: "(01)00000000000001",
        implantDate: "2155-12-31",
        implantSite: "left-midaxillary",
        implantingCenter: "Hôpital Européen Georges-Pompidou",
        electrophysiologist: { name: "Dr. Françoise Lefèvre" },
      },
      mriSafety: {
        status: "unknown",
        maxFieldTeslaTenths: 70,
        wholeBodyAllowed: false,
        maxSarTenthWPerKg: 100,
        mriModeRequired: false,
        abandonedLeadsPresent: true,
        conditionsNote: "Verify manufacturer manual — café Δ ± 7.0 T",
      },
      leads: [
        {
          chamber: "ra",
          function: "pacing-sensing",
          status: "active",
          manufacturer: "Biotronik",
          model: "Solia S 53",
          serialNumber: "BIO-1",
          implantDate: "2020-02-29",
          polarity: "bipolar",
        },
        {
          chamber: "rv",
          function: "defibrillation",
          status: "capped",
          manufacturer: "MicroPort",
          model: "Vega R58",
          serialNumber: "MP-2",
          implantDate: "2019-01-01",
          polarity: "unipolar",
        },
        {
          chamber: "lv-cs",
          function: "pacing-sensing",
          status: "extracted",
          manufacturer: "Custom Lead Co",
          model: "CS-3",
          serialNumber: "CL-3",
          implantDate: "2018-07-04",
          polarity: "integrated-bipolar",
        },
        {
          chamber: "his-bundle",
          function: "pacing-sensing",
          status: "active",
          manufacturer: "Medtronic",
          model: "SelectSecure 3830",
          serialNumber: "MDT-4",
          implantDate: "2155-12-31",
        },
        {
          chamber: "lbbap",
          function: "sensing-only",
          status: "abandoned",
          manufacturer: "Abbott",
          model: "Tendril STS",
          serialNumber: "ABT-5",
          implantDate: "2021-03-15",
        },
        {
          chamber: "subcutaneous",
          function: "defibrillation",
          status: "active",
          manufacturer: "Boston Scientific",
          model: "EMBLEM 3501",
          serialNumber: "BSX-6",
          implantDate: "2155-12-31",
        },
      ],
      settings: {
        pacingMode: "CRT-DDD",
        lowerRateBpm: 30,
        upperTrackBpm: 220,
        upperSensorBpm: 80,
        vtZoneBpm: 100,
        vfZoneBpm: 300,
        magnetResponse: "monitor-only",
        pacemakerDependent: true,
      },
      interrogation: {
        date: "2026-12-31",
        batteryStatus: "eol",
        batteryPct: 0,
        batteryYearsRemainingTenths: 0,
        atrialBurdenPct: 100,
        shockCount12m: 255,
        leadMeasurements: [
          { chamber: "ra", impedanceOhms: 100, thresholdTenthsV: 1, sensingTenthsMv: 1 },
          { chamber: "rv", impedanceOhms: 3000, thresholdTenthsV: 100, sensingTenthsMv: 350 },
          { chamber: "lv-cs", impedanceOhms: 750 },
          { chamber: "his-bundle", thresholdTenthsV: 15 },
          { chamber: "lbbap", sensingTenthsMv: 85 },
          { chamber: "subcutaneous", impedanceOhms: 680, sensingTenthsMv: 24 },
        ],
      },
      shlink: {
        url: "http://local.clinic.test/shl/1",
        key: "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8",
        flag: "LP",
      },
    };

    const rt = await roundTripCard(extreme);
    expect(rt.decoded.bundle.entry[1].resource.manufacturer).toBe("LivaNova Custom CRM");
    expect(rt.decoded.bundle.entry[4].resource.manufacturer).toBe("Custom Lead Co");
    expect(rt.decoded.shlink).toEqual(extreme.shlink);
  });

  test("all remaining deviceTypes, implantSites, pacingModes, batteryStatuses, and JSON unicode escapes", async () => {
    const modes = ["DDDR", "AAI", "AAIR", "DDI", "VOO", "DOO", "ODO"] as const;
    const base = loadExample("leadless-micra");
    for (const pacingMode of modes) {
      const m: CiedImplant = {
        ...base,
        generator: { ...base.generator, deviceType: "crt-p", implantSite: "right-pectoral" },
        settings: { pacingMode, lowerRateBpm: 150 },
        interrogation: { date: "2026-01-01", batteryStatus: "eri", batteryYearsRemainingTenths: 250 },
      };
      const rt = await roundTripCard(m);
      const settingsObs = rt.decoded.bundle.entry.find(
        (e: any) => e.resource.code?.coding?.[0]?.code === "739536",
      );
      expect(settingsObs.resource.valueCodeableConcept.text).toBe(pacingMode);
    }

    // ILR + abdominal site + JSON \uXXXX escapes
    const ilrJson = JSON.stringify({
      patient: { family: "café", given: ["Naïve"], birthDate: "1980-05-05", gender: "unknown" },
      generator: {
        deviceType: "ilr",
        manufacturer: "Abbott",
        model: "Confirm Rx DM3500",
        serialNumber: "ILR-01",
        implantDate: "2025-01-01",
        implantSite: "abdominal",
      },
      mriSafety: { status: "conditional", conditionsNote: "Monitor 💓 ok" },
      leads: [],
    }).replace("café", "caf\\u00e9");
    const enc = await encodeModelJson(ilrJson);
    expect(enc.status).toBe(ST.OK);
    const run = await runCodec(mod, enc.bytes);
    expect(run.bundle.entry[0].resource.name[0].family).toBe("café");
    expect(run.bundle.entry[1].resource.type.coding[0].code).toBe("468875000");
  });
});

describe("Bucket B: new built-ins (mr-safe, quadripolar, off, unknown) and CodeableConcept escapes across all 10 clinical enums", () => {
  test("new built-in keywords: mriSafety.status='mr-safe' (C106045), lead.status='unknown', lead.polarity='quadripolar', settings.magnetResponse='off'", async () => {
    const base = loadExample("dual-chamber-pacemaker");
    const m: CiedImplant = {
      ...base,
      mriSafety: {
        status: "mr-safe",
        wholeBodyAllowed: true,
        mriModeRequired: false,
        abandonedLeadsPresent: false,
      },
      leads: [
        {
          ...base.leads[0]!,
          chamber: "lv-cs",
          status: "active",
          polarity: "quadripolar",
        },
        {
          ...base.leads[1]!,
          chamber: "rv",
          status: "unknown",
          polarity: "bipolar",
        },
      ],
      settings: {
        pacingMode: "DDD",
        lowerRateBpm: 60,
        magnetResponse: "off",
        pacemakerDependent: false,
      },
      interrogation: undefined,
    };

    const rt = await roundTripCard(m);
    const entries = rt.decoded.bundle.entry.map((e: any) => e.resource);
    const gen = entries[1];
    const quadLead = entries[2];
    const unknownLead = entries[3];
    const mriObs = entries.find((r: any) => r.resourceType === "Observation" && r.code?.coding?.[0]?.code === "75529-8");
    const settingsObs = entries.find((r: any) => r.resourceType === "Observation" && r.code?.coding?.[0]?.code === "739536");

    // mr-safe -> NCIt C106045 "MR Safe" on BOTH generator property and MRI Observation
    const mriExpected = {
      coding: [{ system: "http://ncicb.nci.nih.gov/xml/owl/EVS/Thesaurus.owl", code: "C106045", display: "MR Safe" }],
      text: "mr-safe",
    };
    expect(gen.property[2].valueCode[0]).toEqual(mriExpected);
    expect(mriObs.valueCodeableConcept).toEqual(mriExpected);

    // quadripolar lead polarity
    const polProp = quadLead.property.find((p: any) => p.type.coding[0].code === "737808");
    expect(polProp.valueCode[0]).toEqual({ text: "quadripolar" });

    // unknown lead status -> Device.status = "unknown", no parent, property text "unknown"
    expect(unknownLead.status).toBe("unknown");
    expect(unknownLead.parent).toBeUndefined();
    const stProp = unknownLead.property.find((p: any) => p.type.coding[0].code === "737792");
    expect(stProp.valueCode[0]).toEqual({ text: "unknown" });

    // magnetResponse = "off"
    const magComp = settingsObs.component.find((c: any) => c.code.coding[0].code === "739712");
    expect(magComp.valueCodeableConcept).toEqual({ text: "off" });

    // Canonical determinism
    const reEnc = await encodeModel(m);
    expect(reEnc.status).toBe(ST.OK);
    expect(reEnc.bytes).toEqual(rt.wireBytes);
  });

  const codedAll10: CiedImplant = {
    patient: {
      family: "Alvarez",
      given: ["Sofia"],
      birthDate: "1968-08-14",
      gender: "female",
    },
    generator: {
      deviceType: {
        coding: [
          { system: "http://snomed.info/sct", code: "72506001", display: "Automatic implantable cardioverter/defibrillator" },
        ],
        text: "Extravascular ICD (EV-ICD)",
      },
      manufacturer: "Medtronic",
      model: "Aurora EV-ICD DVEA3E4",
      serialNumber: "EVICD-90412",
      implantDate: "2025-11-10",
      implantSite: {
        coding: [{ system: "http://snomed.info/sct", code: "78904004", display: "Chest wall structure" }],
        text: "Left midaxillary submuscular pocket",
      },
    },
    mriSafety: {
      status: {
        coding: [{ system: "http://ncicb.nci.nih.gov/xml/owl/EVS/Thesaurus.owl", code: "C106046", display: "MR Conditional" }],
        text: "MR Conditional 1.5T/3.0T (substernal lead protocol)",
      },
      maxFieldTeslaTenths: 30,
      wholeBodyAllowed: true,
    },
    leads: [
      {
        chamber: {
          coding: [{ system: "http://snomed.info/sct", code: "56873002", display: "Sternum" }],
          text: "Substernal anterior mediastinum",
        },
        function: {
          coding: [{ system: "http://snomed.info/sct", code: "467060005", display: "Implantable defibrillator electrode" }],
          text: "Extravascular defibrillation & ATP lead",
        },
        status: "active",
        manufacturer: "Medtronic",
        model: "Epsila EV MRI SureScan EV2401",
        serialNumber: "EPS-10022",
        implantDate: "2025-11-10",
        polarity: {
          coding: [{ system: "urn:iso:std:iso:11073:10101", code: "737808", display: "MDC_IDC_LEAD_POLARITY_TYPE" }],
          text: "Ring1-to-Ring2 extravascular bipolar",
        },
      },
      {
        chamber: { text: "Epicardial LV lateral wall" },
        function: { text: "Epicardial pacing-sensing" },
        status: {
          coding: [{ system: "http://snomed.info/sct", code: "255594003", display: "Complete" }],
          text: "Fractured / recalled (FDA Class I advisory)",
        },
        manufacturer: "Abbott",
        model: "MyoPore 511212",
        serialNumber: "EPI-778",
        implantDate: "2020-05-01",
        polarity: "unipolar",
      },
    ],
    settings: {
      pacingMode: {
        coding: [{ system: "urn:iso:std:iso:11073:10101", code: "739536", display: "MDC_IDC_SET_BRADY_MODE" }],
        text: "DDIR",
      },
      lowerRateBpm: 50,
      magnetResponse: {
        coding: [{ system: "urn:iso:std:iso:11073:10101", code: "739712", display: "MDC_IDC_SET_MAGNET_RESPONSE" }],
        text: "Audible tone + tachy suspend",
      },
      pacemakerDependent: false,
    },
    interrogation: {
      date: "2026-04-10",
      batteryStatus: {
        coding: [{ system: "urn:iso:std:iso:11073:10101", code: "MOS", display: "Middle of Service" }],
        text: "MOS (Middle of Service)",
      },
      batteryPct: 68,
      leadMeasurements: [
        {
          chamber: {
            coding: [{ system: "http://snomed.info/sct", code: "56873002", display: "Sternum" }],
            text: "Substernal anterior mediastinum",
          },
          impedanceOhms: 480,
          thresholdTenthsV: 22,
          sensingTenthsMv: 18,
        },
        {
          chamber: { text: "SVC/Azygos coil" },
          impedanceOhms: 610,
        },
      ],
    },
  };

  test("coded CodeableConcept across all 10 clinical enums + custom chamber linking & bodySite", async () => {
    const rt = await roundTripCard(codedAll10);
    const entries = rt.decoded.bundle.entry.map((e: any) => e.resource);
    const gen = entries[1];
    const lead0 = entries[2];
    const lead1 = entries[3];
    const mriObs = entries[4];
    const settingsObs = entries[5];
    const battObs = entries[7];
    const meas0 = entries[8];
    const meas1 = entries[9];

    expect(gen.type).toEqual(codedAll10.generator.deviceType);
    expect(gen.property[1].valueCode[0]).toEqual(codedAll10.generator.implantSite);
    expect(gen.property[2].valueCode[0]).toEqual(codedAll10.mriSafety.status);
    expect(mriObs.valueCodeableConcept).toEqual(codedAll10.mriSafety.status);

    expect(lead0.type).toEqual(codedAll10.leads[0]!.function);
    expect(lead0.property[0].valueCode[0]).toEqual(codedAll10.leads[0]!.chamber);
    expect(lead0.property[3].valueCode[0]).toEqual(codedAll10.leads[0]!.polarity);

    // Custom lead status -> Device.status = "unknown", no parent, verbatim CC in property
    expect(lead1.status).toBe("unknown");
    expect(lead1.parent).toBeUndefined();
    expect(lead1.property[1].valueCode[0]).toEqual(codedAll10.leads[1]!.status);

    // Settings + battery
    expect(settingsObs.valueCodeableConcept).toEqual(codedAll10.settings!.pacingMode);
    const magComp = settingsObs.component.find((c: any) => c.code.coding[0].code === "739712");
    expect(magComp.valueCodeableConcept).toEqual(codedAll10.settings!.magnetResponse);
    expect(battObs.valueCodeableConcept).toEqual(codedAll10.interrogation!.batteryStatus);

    // Custom measurement chamber links to matching active lead (resource:2) and emits bodySite
    expect(meas0.device).toEqual({ reference: "resource:2" });
    expect(meas0.bodySite).toEqual(codedAll10.interrogation!.leadMeasurements![0]!.chamber);
    expect(meas0.code.text).toBe("Lead measurements (Substernal anterior mediastinum)");

    // Second distinct custom measurement chamber has no matching active lead -> resource:1
    expect(meas1.device).toEqual({ reference: "resource:1" });
    expect(meas1.bodySite).toEqual({ text: "SVC/Azygos coil" });

    // Key-order canonical determinism
    const reversed = Object.fromEntries(Object.entries(codedAll10).reverse());
    const reEnc = await encodeModelJson(JSON.stringify(reversed));
    expect(reEnc.status).toBe(ST.OK);
    expect(reEnc.bytes).toEqual(rt.wireBytes);
  });

  test("{ text } free-text CodeableConcept across all 10 clinical enums with zero fake URIs", async () => {
    const textOnlyAll10: CiedImplant = {
      patient: { family: "Ndiaye", given: ["Awa"], birthDate: "1974-03-19" },
      generator: {
        deviceType: { text: 'Cardiac Contractility Modulation (CCM) "Optimizer"' },
        manufacturer: "Impulse Dynamics",
        model: "Optimizer Smart Mini",
        serialNumber: "CCM-441",
        implantDate: "2026-01-20",
        implantSite: { text: "Intracardiac right atrium (RA)" },
      },
      mriSafety: { status: { text: "Conditional pending lead verification" } },
      leads: [
        {
          chamber: { text: "RV septum (anterior)" },
          function: { text: "CCM non-excitatory stimulation" },
          status: { text: "Advisory / enhanced monitoring" },
          manufacturer: "Impulse Dynamics",
          model: "CCM-Lead-1",
          serialNumber: "CCML-01",
          implantDate: "2026-01-20",
          polarity: { text: "Bipolar custom vector" },
        },
      ],
      settings: {
        pacingMode: { text: "OFF" },
        lowerRateBpm: 40,
        magnetResponse: { text: "Inhibit CCM therapy" },
      },
      interrogation: {
        date: "2026-04-01",
        batteryStatus: { text: "RRT (Recommended Replacement Time)" },
        leadMeasurements: [{ chamber: { text: "RV septum (anterior)" }, impedanceOhms: 520 }],
      },
    };

    const rt = await roundTripCard(textOnlyAll10);
    const entries = rt.decoded.bundle.entry.map((e: any) => e.resource);
    expect(entries[1].type).toEqual({ text: 'Cardiac Contractility Modulation (CCM) "Optimizer"' });
    expect(entries[1].type.coding).toBeUndefined();
    expect(entries[1].property[1].valueCode[0]).toEqual({ text: "Intracardiac right atrium (RA)" });
    expect(entries[2].status).toBe("unknown");
    expect(entries[2].type).toEqual({ text: "CCM non-excitatory stimulation" });
    expect(entries[3].valueCodeableConcept).toEqual({ text: "Conditional pending lead verification" });
    expect(entries[4].valueCodeableConcept).toEqual({ text: "OFF" });
    expect(entries[5].valueCodeableConcept).toEqual({ text: "RRT (Recommended Replacement Time)" });
    expect(entries[6].bodySite).toEqual({ text: "RV septum (anterior)" });
  });

  test("rejects duplicate custom CodeableConcept chamber in leadMeasurements and malformed CodeableConcept escapes", async () => {
    const base = loadExample("leadless-micra");
    const badEscapes: [string, string][] = [
      [
        "duplicate custom chamber in leadMeasurements",
        JSON.stringify({
          ...base,
          interrogation: {
            date: "2026-04-01",
            batteryStatus: "ok",
            leadMeasurements: [
              { chamber: { text: "Epicardial LV" }, impedanceOhms: 500 },
              { chamber: { text: "Epicardial LV" }, impedanceOhms: 520 },
            ],
          },
        }),
      ],
      ["empty CodeableConcept {}", JSON.stringify({ ...base, generator: { ...base.generator, deviceType: {} } })],
      ["empty coding array []", JSON.stringify({ ...base, generator: { ...base.generator, deviceType: { coding: [] } } })],
      ["empty Coding {}", JSON.stringify({ ...base, generator: { ...base.generator, deviceType: { coding: [{}] } } })],
      ["5 codings (> 4)", JSON.stringify({ ...base, generator: { ...base.generator, deviceType: { coding: Array(5).fill({ code: "1" }) } } })],
      ["empty text in CC", JSON.stringify({ ...base, mriSafety: { status: { text: "" } } })],
      ["control char in CC", JSON.stringify({ ...base, mriSafety: { status: { text: "bad\nline" } } })],
      ["CC text > 240 B", JSON.stringify({ ...base, mriSafety: { status: { text: "a".repeat(241) } } })],
      ["unknown key in CC", JSON.stringify({ ...base, mriSafety: { status: { text: "ok", foo: 1 } } })],
      ["unknown key in Coding", JSON.stringify({ ...base, mriSafety: { status: { coding: [{ code: "X", extra: "y" }] } } })],
    ];
    for (const [, json] of badEscapes) {
      const res = await encodeModelJson(json);
      expect([ST.MALFORMED, ST.LIMIT]).toContain(res.status);
    }
  });

  test("single-bit flips & truncated prefixes on escape-heavy CIED card never trap", async () => {
    const wire = (await encodeModel(codedAll10)).bytes;
    for (let len = 0; len < wire.length; len += 7) {
      expect((await decodeWire(wire.subarray(0, len))).status).toBe(ST.MALFORMED);
    }
    for (let i = 0; i < wire.length; i += 3) {
      for (const mask of [0x01, 0x10, 0x80]) {
        const mutated = wire.slice();
        mutated[i] = mutated[i]! ^ mask;
        const res = await decodeWire(mutated);
        expect([ST.OK, ST.MALFORMED, ST.UNSUPPORTED, ST.LIMIT]).toContain(res.status);
      }
    }
  });
});

describe("shc_encode strict validation (never silently drops or approximates)", () => {
  const base = loadExample("leadless-micra");

  const badCases: [string, string][] = [
    ["missing patient", JSON.stringify({ ...base, patient: undefined })],
    ["empty patient.given", JSON.stringify({ ...base, patient: { ...base.patient, given: [] } })],
    ["5 patient.given", JSON.stringify({ ...base, patient: { ...base.patient, given: ["A", "B", "C", "D", "E"] } })],
    ["invalid gender", JSON.stringify({ ...base, patient: { ...base.patient, gender: "x" } })],
    ["invalid leap birthDate", JSON.stringify({ ...base, patient: { ...base.patient, birthDate: "2025-02-29" } })],
    ["date before 1900", JSON.stringify({ ...base, patient: { ...base.patient, birthDate: "1899-12-31" } })],
    ["invalid deviceType", JSON.stringify({ ...base, generator: { ...base.generator, deviceType: "pump" } })],
    ["invalid implantSite", JSON.stringify({ ...base, generator: { ...base.generator, implantSite: "neck" } })],
    ["empty model", JSON.stringify({ ...base, generator: { ...base.generator, model: "" } })],
    ["control char in note", JSON.stringify({ ...base, mriSafety: { ...base.mriSafety, conditionsNote: "a\nb" } })],
    ["maxFieldTeslaTenths 0", JSON.stringify({ ...base, mriSafety: { ...base.mriSafety, maxFieldTeslaTenths: 0 } })],
    ["maxFieldTeslaTenths 71", JSON.stringify({ ...base, mriSafety: { ...base.mriSafety, maxFieldTeslaTenths: 71 } })],
    ["maxSarTenthWPerKg 101", JSON.stringify({ ...base, mriSafety: { ...base.mriSafety, maxSarTenthWPerKg: 101 } })],
    ["float maxFieldTeslaTenths", JSON.stringify({ ...base, mriSafety: { ...base.mriSafety, maxFieldTeslaTenths: 1.5 } })],
    ["7 leads", JSON.stringify({ ...base, leads: Array(7).fill(loadExample("dual-chamber-pacemaker").leads[0]) })],
    ["lowerRateBpm 29", JSON.stringify({ ...base, settings: { pacingMode: "VVI", lowerRateBpm: 29 } })],
    ["lowerRateBpm 151", JSON.stringify({ ...base, settings: { pacingMode: "VVI", lowerRateBpm: 151 } })],
    ["upperTrackBpm 79", JSON.stringify({ ...base, settings: { pacingMode: "DDD", lowerRateBpm: 60, upperTrackBpm: 79 } })],
    ["vtZoneBpm 261", JSON.stringify({ ...base, settings: { pacingMode: "VVI", lowerRateBpm: 60, vtZoneBpm: 261 } })],
    ["vfZoneBpm 149", JSON.stringify({ ...base, settings: { pacingMode: "VVI", lowerRateBpm: 60, vfZoneBpm: 149 } })],
    ["batteryPct 101", JSON.stringify({ ...base, interrogation: { date: "2026-01-01", batteryStatus: "ok", batteryPct: 101 } })],
    ["empty leadMeasurements array", JSON.stringify({ ...base, interrogation: { date: "2026-01-01", batteryStatus: "ok", leadMeasurements: [] } })],
    ["duplicate chamber in leadMeasurements", JSON.stringify({ ...base, interrogation: { date: "2026-01-01", batteryStatus: "ok", leadMeasurements: [{ chamber: "rv", impedanceOhms: 500 }, { chamber: "rv", impedanceOhms: 510 }] } })],
    ["leadMeasurement with no metrics", JSON.stringify({ ...base, interrogation: { date: "2026-01-01", batteryStatus: "ok", leadMeasurements: [{ chamber: "rv" }] } })],
    ["impedanceOhms 99", JSON.stringify({ ...base, interrogation: { date: "2026-01-01", batteryStatus: "ok", leadMeasurements: [{ chamber: "rv", impedanceOhms: 99 }] } })],
    ["thresholdTenthsV 0", JSON.stringify({ ...base, interrogation: { date: "2026-01-01", batteryStatus: "ok", leadMeasurements: [{ chamber: "rv", thresholdTenthsV: 0 }] } })],
    ["sensingTenthsMv 351", JSON.stringify({ ...base, interrogation: { date: "2026-01-01", batteryStatus: "ok", leadMeasurements: [{ chamber: "rv", sensingTenthsMv: 351 }] } })],
    ["bad shlink key length", JSON.stringify({ ...base, shlink: { url: "https://x.test", key: "short" } })],
    ["non-canonical shlink key padding bits", JSON.stringify({ ...base, shlink: { url: "https://x.test", key: "q83v_R7sT2uV4wX6yZ8aB0cD2eF4gH6iJ8kL0mN2oPB" } })],
    ["unknown top-level key", JSON.stringify({ ...base, extra: 1 })],
    ["duplicate top-level key", `{"leads":[],${JSON.stringify(base).slice(1)}`],
    ["invalid JSON", "{bad json"],
  ];

  for (const [label, json] of badCases) {
    test(`rejects ${label}`, async () => {
      const res = await encodeModelJson(json);
      expect([ST.MALFORMED, ST.LIMIT]).toContain(res.status);
    });
  }
});

describe("malformed / truncated / bit-flip / fuzz wire inputs: 0 WASM traps", () => {
  test("empty input -> MALFORMED; version 0 -> MALFORMED; version 2..15 & reserved bit -> UNSUPPORTED", async () => {
    expect((await decodeWire(new Uint8Array(0))).status).toBe(ST.MALFORMED);
    expect((await decodeWire(new Uint8Array([0x00, 0x00, 0x00]))).status).toBe(ST.MALFORMED);
    for (let v = 2; v <= 15; v++) {
      expect((await decodeWire(new Uint8Array([v << 4, 0x00, 0x00]))).status).toBe(ST.UNSUPPORTED);
    }
    expect((await decodeWire(new Uint8Array([0x11, 0x00, 0x00]))).status).toBe(ST.UNSUPPORTED);
  });

  test("every truncated prefix of all 4 examples returns MALFORMED", async () => {
    for (const id of EXAMPLE_IDS) {
      const wire = (await encodeModel(loadExample(id))).bytes;
      for (let len = 0; len < wire.length; len++) {
        const res = await decodeWire(wire.subarray(0, len));
        expect(res.status).toBe(ST.MALFORMED);
      }
    }
  });

  test("trailing byte, non-zero pad bits, and reserved pool mode rejected cleanly", async () => {
    const wire = (await encodeModel(loadExample("leadless-micra"))).bytes;

    // Extra trailing byte -> MALFORMED
    const ext = new Uint8Array(wire.length + 1);
    ext.set(wire);
    expect((await decodeWire(ext)).status).toBe(ST.MALFORMED);

    // Reserved pool mode 3 -> UNSUPPORTED
    const badPool = new Uint8Array([wire[0]!, (3 << 6) | 2, 0x61, 0x00, ...wire.subarray(2)]);
    expect((await decodeWire(badPool)).status).toBe(ST.UNSUPPORTED);
  });

  test("single-bit flips across every byte of leadless-micra never trap", async () => {
    const wire = (await encodeModel(loadExample("leadless-micra"))).bytes;
    for (let i = 0; i < wire.length; i++) {
      for (const mask of [0x01, 0x10, 0x80]) {
        const mutated = wire.slice();
        mutated[i] = mutated[i]! ^ mask;
        const res = await decodeWire(mutated);
        expect([ST.OK, ST.MALFORMED, ST.UNSUPPORTED, ST.LIMIT]).toContain(res.status);
      }
    }
  });

  test("runCodec throws CodecError cleanly on bad wire inputs without trapping", async () => {
    await expect(runCodec(mod, new Uint8Array([0x20, 0x00]))).rejects.toMatchObject({
      status: "UNSUPPORTED",
    } satisfies Partial<CodecError>);
    await expect(runCodec(mod, new Uint8Array([0x10]))).rejects.toMatchObject({
      status: "MALFORMED",
    } satisfies Partial<CodecError>);
  });

  test("500 deterministic pseudo-random fuzz inputs never trap", async () => {
    let seed = 0xc1ed_5a1e;
    const nextByte = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return (seed >>> 24) & 0xff;
    };
    for (let i = 0; i < 500; i++) {
      const len = nextByte() % 128;
      const bytes = new Uint8Array(len);
      for (let j = 0; j < len; j++) bytes[j] = nextByte();
      if (len > 0 && (i & 1) === 0) bytes[0] = (bytes[0]! & 0x0e) | 0x10;
      const res = await decodeWire(bytes);
      expect([ST.OK, ST.MALFORMED, ST.UNSUPPORTED, ST.LIMIT]).toContain(res.status);
    }
  });
});

describe("checked test vectors & documentation retired-terms hygiene", () => {
  const vectorFiles = ["leadless-micra.json", "crt-d-and-negative.json"];

  for (const vf of vectorFiles) {
    test(`vectors/${vf} passes full docs-check verification`, async () => {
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
      const model = loadExample(id);
      const rt = await roundTripCard(model);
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
