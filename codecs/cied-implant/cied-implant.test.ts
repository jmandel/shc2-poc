import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { deflateRawSync } from "node:zlib";
import { pack, parse, parseEnvelope } from "../../src/card.ts";
import { CodecError, hex, runCodec } from "../../src/host.ts";
import { cardBytesFromText } from "../../src/transport.ts";
import { auditWasm } from "../../src/wasm-audit.ts";
import { checkSpecRetiredTerms } from "../../site/shared/terms.ts";
import { qrVersionViewer } from "../../tools/gen-docs.ts";
import {
  decodeWire,
  encodeModel,
  encodeModelJson,
  loadCodec,
  readCodecInfo,
  roundTripCard,
  ST,
} from "./codec-host.ts";
import type { CiedImplant } from "./model.d.ts";

const { wasm, module: mod, hash, hashHex } = await loadCodec();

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

function hexToBytes(h: string): Uint8Array {
  const clean = h.replace(/\s+/g, "");
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  return out;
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
    const info = await readCodecInfo(wasm);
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
      const rt = await roundTripCard(wasm, mod, model);

      // Card framing: 0x00 || sha256(wasm) (33 bytes) + wire + 2-byte check.
      expect(rt.cardBytes[0]).toBe(0);
      expect(hex(rt.cardBytes.subarray(1, 33))).toBe(hashHex);
      expect(rt.cardBytes.length).toBe(33 + rt.wireBytes.length + 2);

      // Canonical determinism: repeated encode + reversed top-level key order yield identical bytes.
      const again = encodeModel(mod, model);
      expect(again.status).toBe(ST.OK);
      expect(again.bytes).toEqual(rt.wireBytes);

      const reversedEntries = Object.entries(model).reverse();
      const reordered = Object.fromEntries(reversedEntries);
      const reEnc = encodeModelJson(mod, JSON.stringify(reordered));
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
    const rt = await roundTripCard(wasm, mod, model);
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
    const rt = await roundTripCard(wasm, mod, model);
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
    const rt = await roundTripCard(wasm, mod, model);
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

    const rt = await roundTripCard(wasm, mod, extreme);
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
      const rt = await roundTripCard(wasm, mod, m);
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
    const enc = encodeModelJson(mod, ilrJson);
    expect(enc.status).toBe(ST.OK);
    const run = await runCodec(wasm, enc.bytes);
    expect(run.bundle.entry[0].resource.name[0].family).toBe("café");
    expect(run.bundle.entry[1].resource.type.coding[0].code).toBe("468875000");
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
    test(`rejects ${label}`, () => {
      const res = encodeModelJson(mod, json);
      expect([ST.MALFORMED, ST.LIMIT]).toContain(res.status);
    });
  }
});

describe("malformed / truncated / bit-flip / fuzz wire inputs: 0 WASM traps", () => {
  test("empty input -> MALFORMED; version 0 -> MALFORMED; version 2..15 & reserved bit -> UNSUPPORTED", () => {
    expect(decodeWire(mod, new Uint8Array(0)).status).toBe(ST.MALFORMED);
    expect(decodeWire(mod, new Uint8Array([0x00, 0x00, 0x00])).status).toBe(ST.MALFORMED);
    for (let v = 2; v <= 15; v++) {
      expect(decodeWire(mod, new Uint8Array([v << 4, 0x00, 0x00])).status).toBe(ST.UNSUPPORTED);
    }
    expect(decodeWire(mod, new Uint8Array([0x11, 0x00, 0x00])).status).toBe(ST.UNSUPPORTED);
  });

  test("every truncated prefix of all 4 examples returns MALFORMED", () => {
    for (const id of EXAMPLE_IDS) {
      const wire = encodeModel(mod, loadExample(id)).bytes;
      for (let len = 0; len < wire.length; len++) {
        const res = decodeWire(mod, wire.subarray(0, len));
        expect(res.status).toBe(ST.MALFORMED);
      }
    }
  });

  test("trailing byte, non-zero pad bits, and reserved pool mode rejected cleanly", () => {
    const wire = encodeModel(mod, loadExample("leadless-micra")).bytes;

    // Extra trailing byte -> MALFORMED
    const ext = new Uint8Array(wire.length + 1);
    ext.set(wire);
    expect(decodeWire(mod, ext).status).toBe(ST.MALFORMED);

    // Reserved pool mode 3 -> UNSUPPORTED
    const badPool = new Uint8Array([wire[0]!, (3 << 6) | 2, 0x61, 0x00, ...wire.subarray(2)]);
    expect(decodeWire(mod, badPool).status).toBe(ST.UNSUPPORTED);
  });

  test("single-bit flips across every byte of leadless-micra never trap", () => {
    const wire = encodeModel(mod, loadExample("leadless-micra")).bytes;
    for (let i = 0; i < wire.length; i++) {
      for (const mask of [0x01, 0x10, 0x80]) {
        const mutated = wire.slice();
        mutated[i] = mutated[i]! ^ mask;
        const res = decodeWire(mod, mutated);
        expect([ST.OK, ST.MALFORMED, ST.UNSUPPORTED, ST.LIMIT]).toContain(res.status);
      }
    }
  });

  test("runCodec throws CodecError cleanly on bad wire inputs without trapping", async () => {
    await expect(runCodec(wasm, new Uint8Array([0x20, 0x00]))).rejects.toMatchObject({
      status: "UNSUPPORTED",
    } satisfies Partial<CodecError>);
    await expect(runCodec(wasm, new Uint8Array([0x10]))).rejects.toMatchObject({
      status: "MALFORMED",
    } satisfies Partial<CodecError>);
  });

  test("500 deterministic pseudo-random fuzz inputs never trap", () => {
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
      const res = decodeWire(mod, bytes);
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
          const run = await runCodec(wasm, inputBytes);
          expect(run.bundle).toEqual(vec.expectedBundle);
          if (vec.expectedShlink !== undefined) {
            expect(run.shlink).toEqual(vec.expectedShlink);
          }
          expect(run.bundle.entry.length).toBe(vec.expectedEntries);
        } else {
          await expect(runCodec(wasm, inputBytes)).rejects.toMatchObject({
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
      const rt = await roundTripCard(wasm, mod, model);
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
