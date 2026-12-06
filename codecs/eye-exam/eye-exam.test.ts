import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { brotliCompressSync, constants as zlibConstants, deflateRawSync } from "node:zlib";
import { pack, parse, parseEnvelope } from "../../src/card.ts";
import { callCodecExport, CodecError, encodeCodec, hex, hexToBytes, readCodecInfo, runCodec, sha256 } from "../../src/host.ts";
import { bytesToDigits, cardBytesFromText, digitsToBytes, toQr } from "../../src/transport.ts";
import { auditWasm } from "../../src/wasm-audit.ts";
import { checkSpecRetiredTerms } from "../../site/shared/terms.ts";
import { qrVersionViewer } from "../../tools/gen-docs.ts";
import { prepareBundle } from "../fhir-generic/prepare.ts";
import { fromDecodedOutput, snellenFromLogMarHundredths, toDecodedOutput } from "./model.ts";
import type { EyeExamRecord } from "./model.d.ts";

const ST = { OK: 0, MALFORMED: 1, UNSUPPORTED: 2, LIMIT: 3 } as const;
const wasm = new Uint8Array(await Bun.file(new URL("./eye-exam.wasm", import.meta.url)).arrayBuffer());
const mod = await WebAssembly.compile(wasm);
const hash = await sha256(wasm);
const hashHex = hex(hash);
const fhirGenericMod = await WebAssembly.compile(
  new Uint8Array(await Bun.file(new URL("../fhir-generic/fhir-generic.wasm", import.meta.url)).arrayBuffer()),
);

const encodeModel = (model: EyeExamRecord) => callCodecExport(mod, "shc_encode", JSON.stringify(model));
const encodeModelJson = (json: string) => callCodecExport(mod, "shc_encode", json);
const decodeWire = (wire: Uint8Array, maxInputBytes?: number) =>
  callCodecExport(mod, "shc_decode", wire, maxInputBytes !== undefined ? { maxInputBytes } : undefined);

async function roundTripCard(model: EyeExamRecord) {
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

const SAMPLE_IDS = [
  "poag-glaucoma-3yr",
  "normal-tension-glaucoma",
  "post-cataract-va-recovery",
  "glasses-and-contacts-rx",
  "minimal-screening",
] as const;

const SAMPLES: { id: string; model: EyeExamRecord }[] = await Promise.all(
  SAMPLE_IDS.map(async (id) => ({
    id,
    model: (await Bun.file(new URL(`./examples/${id}.json`, import.meta.url)).json()) as EyeExamRecord,
  })),
);

describe("eye-exam WASM static audit & CODEC-ABI v0.2 compliance", () => {
  test("auditWasm passes with 0 violations, 0 imports, no floats, bounded max memory (256 pages)", () => {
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

  test("shc_info() returns exact CODEC-ABI v0.2 metadata from static .rodata", async () => {
    const info = await readCodecInfo(mod);
    expect(info).toEqual({
      abi: "0.2",
      name: "eye-exam",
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
});

describe("showcase samples: lossless SHA-256 card round-trip & byte-for-byte FHIR parity", () => {
  for (const sample of SAMPLES) {
    test(`${sample.id}: JSON -> shc_encode -> SHA-256 card -> QR digits -> parse -> runCodec`, async () => {
      const rt = await roundTripCard(sample.model);

      // Byte-for-byte match between Rust WASM shc_decode and TS toDecodedOutput().
      const rawDecode = await decodeWire(rt.wireBytes);
      expect(rawDecode.status).toBe(ST.OK);
      const expectedOutput = toDecodedOutput(sample.model);
      expect(rawDecode.text).toBe(JSON.stringify(expectedOutput));

      if (sample.model.shlink) {
        expect(rt.decoded.bundle).toEqual(expectedOutput.bundle);
        expect(rt.decoded.shlink).toEqual(expectedOutput.shlink);
      } else {
        expect(rt.decoded.bundle).toEqual(expectedOutput);
        expect(rt.decoded.shlink).toBeUndefined();
      }

      // Lossless lifting from FHIR R4 Bundle (+ optional shlink) back to EyeExamRecord.
      const lifted = fromDecodedOutput(rt.decoded.bundle, rt.decoded.shlink);
      expect(lifted).toEqual(sample.model);

      // Canonical re-encode: encoding the lifted model yields byte-identical wire bytes.
      const reEncoded = await encodeModel(lifted);
      expect(reEncoded.status).toBe(ST.OK);
      expect(reEncoded.bytes).toEqual(rt.wireBytes);

      // Check card prefix is 0x00 || sha256(wasm) (33 bytes) + wire + 2-byte check.
      expect(rt.cardBytes[0]).toBe(0);
      expect(hex(rt.cardBytes.subarray(1, 33))).toBe(hashHex);
      expect(rt.cardBytes.length).toBe(33 + rt.wireBytes.length + 2);
    });
  }

  test("poag-glaucoma-3yr (12 visits + progressive Rx + shlink) fits comfortably in <620 B card", async () => {
    const poag = SAMPLES.find((s) => s.id === "poag-glaucoma-3yr")!;
    const rt = await roundTripCard(poag.model);
    expect(rt.wireBytes.length).toBeLessThanOrEqual(580);
    expect(rt.cardBytes.length).toBeLessThanOrEqual(620);
    expect(rt.decoded.shlink?.url).toBe("https://eyecare.example.org/shl/poag-ramirez-2026");
    const vps = rt.decoded.bundle.entry.filter((e: any) => e.resource.resourceType === "VisionPrescription");
    expect(vps.length).toBe(1);
    expect(vps[0].resource.extension?.[0]?.url).toBe(
      "http://hl7.org/fhir/StructureDefinition/visionprescription-expirationDate",
    );
    expect(vps[0].resource.prescriber?.reference).toBe("resource:1");
  });

  test("glasses-and-contacts-rx (pure Rx card, visits: []) emits 2 VisionPrescriptions + LOINC 79886-8 PD", async () => {
    const rx = SAMPLES.find((s) => s.id === "glasses-and-contacts-rx")!;
    const rt = await roundTripCard(rx.model);
    expect(rt.cardBytes.length).toBeLessThanOrEqual(250);
    const vps = rt.decoded.bundle.entry.filter((e: any) => e.resource.resourceType === "VisionPrescription");
    expect(vps.length).toBe(2);
    const pdObs = rt.decoded.bundle.entry.find(
      (e: any) => e.resource.resourceType === "Observation" && e.resource.code?.coding?.[0]?.code === "79886-8",
    );
    expect(pdObs).toBeDefined();
    expect(pdObs.resource.component.length).toBe(2);
  });
});

describe("edge cases, optical bounds, tonometry escape hatch, Snellen derivation, and ceilings", () => {
  const edgeCases: { name: string; model: EyeExamRecord }[] = [
    {
      name: "minimal anonymous patient, single OD IOP measurement",
      model: {
        patient: {},
        visits: [{ date: "2026-01-01", od: { iopMmHgTenths: 140 } }],
      },
    },
    {
      name: "minimal pure prescription card (visits: [], anonymous patient, 1 lens spec)",
      model: {
        patient: {},
        visits: [],
        prescriptions: [
          {
            dateWritten: "2026-04-10",
            lensSpecifications: [{ product: "lens", eye: "right", sphere: -2.25 }],
          },
        ],
      },
    },
    {
      name: "pure prescription card with per-prescription prescriber & embedded shlink",
      model: {
        patient: { family: "Chen", given: ["Maya"] },
        visits: [],
        prescriptions: [
          {
            dateWritten: "2026-04-10",
            expires: "2026-04-11", // +1 day min offset
            prescriber: { name: "Dr. Sonia Patel, OD", npi: "1234567893" },
            pdMm: 63,
            pdRightMm: 31.5,
            pdLeftMm: 31.5,
            lensSpecifications: [
              { product: "lens", eye: "right", sphere: -2.25, note: "Thin 1.67 AR" },
              { product: "lens", eye: "left", sphere: -2.5, note: "Thin 1.67 AR" },
            ],
          },
        ],
        shlink: {
          url: "https://optometry.example.org/shl/rx-chen-2026",
          key: "dGhpcy1pcy1hLTMyLWJ5dGUtZ2xhdWNvbWEta2V5MDA",
          flag: "P",
          label: "Signed optical prescription PDF",
        },
      },
    },
    {
      name: "extreme optical prescription bounds, all 4 duration units, max 4 prescriptions, dedup & non-dedup",
      model: {
        patient: { family: "Optics", given: ["Boundary"] },
        visits: [],
        prescriptions: [
          {
            dateWritten: "1900-01-01",
            expires: "1911-03-20", // +4095 days max offset
            prescriber: { name: "Dr. Max Offset, OD" },
            pdMm: 45,
            pdRightMm: 20,
            pdLeftMm: 45,
            lensSpecifications: [
              {
                product: "lens",
                eye: "right",
                sphere: -25,
                cylinder: -12,
                axis: 1,
                add: 0.25,
                prism: [
                  { amount: 0.25, base: "up" },
                  { amount: 20, base: "in" },
                ],
                color: "Amber",
                brand: "Brand A",
                note: "Note A",
              },
              {
                product: "lens",
                eye: "left",
                sphere: 25,
                cylinder: 12,
                axis: 180,
                add: 5,
                prism: [
                  { amount: 1.75, base: "down" },
                  { amount: 0.5, base: "out" },
                ],
                color: "Amber", // dedup
                brand: "Brand B", // non-dedup
                note: "Note A", // dedup
              },
            ],
          },
          {
            dateWritten: "2026-06-01",
            prescriber: { npi: "0000000000" },
            pdMm: 80,
            lensSpecifications: [
              {
                product: "contact",
                eye: "right",
                power: -25,
                backCurve: 6,
                diameter: 8,
                duration: { value: 1, unit: "d" },
                color: "Clear",
                brand: "Lens X",
                note: "RGP OD",
              },
              {
                product: "contact",
                eye: "left",
                power: 25,
                backCurve: 11,
                diameter: 18,
                duration: { value: 365, unit: "a" },
                color: "Blue tint",
                brand: "Lens X",
                note: "Scleral OS",
              },
            ],
          },
          {
            dateWritten: "2026-06-01",
            lensSpecifications: [
              {
                product: "contact",
                eye: "right",
                power: -1.25,
                backCurve: 8.65,
                diameter: 14.2,
                duration: { value: 2, unit: "wk" },
              },
            ],
          },
          {
            dateWritten: "2155-12-31",
            lensSpecifications: [
              {
                product: "contact",
                eye: "left",
                power: 0,
                duration: { value: 1, unit: "mo" },
              },
            ],
          },
        ],
      },
    },
    {
      name: "tonometryMethod 'other' + custom CodeableConcept escape (coded, coded+text, text-only, repeated unchanged)",
      model: {
        patient: { family: "Escape" },
        visits: [
          {
            date: "2026-01-01",
            od: { iopMmHgTenths: 160, tonometryMethod: "other" },
            os: {
              iopMmHgTenths: 165,
              tonometryMethod: {
                coding: [
                  {
                    system: "http://snomed.info/sct",
                    code: "164715003",
                    display: "Schiotz tonometry",
                  },
                ],
                text: "Schiøtz indentation tonometry",
              },
            },
          },
          {
            date: "2026-02-01",
            od: { iopMmHgTenths: 155, tonometryMethod: "other" }, // unchanged -> 1 bit
            os: {
              iopMmHgTenths: 160,
              tonometryMethod: {
                coding: [
                  {
                    system: "http://snomed.info/sct",
                    code: "164715003",
                    display: "Schiotz tonometry",
                  },
                ],
                text: "Schiøtz indentation tonometry",
              }, // unchanged custom -> 1 bit!
            },
          },
          {
            date: "2026-03-01",
            od: {
              iopMmHgTenths: 150,
              tonometryMethod: { text: "Pascal dynamic contour tonometry" },
            },
            os: {
              iopMmHgTenths: 155,
              tonometryMethod: {
                coding: [{ system: "https://example.org/tono", code: "ora-cc" }],
              },
            },
          },
        ],
      },
    },
    {
      name: "glaucomaDiagnosis CodeableConcept escape (coded SNOMED + ICD-10-CM + text) & LensProduct CodeableConcept escape (coded + text)",
      model: {
        patient: { family: "Patel", given: ["Priya"], birthDate: "1972-09-10" },
        glaucomaDiagnosis: {
          coding: [
            {
              system: "http://snomed.info/sct",
              code: "44454007",
              display: "Pseudoexfoliation glaucoma",
            },
            {
              system: "http://hl7.org/fhir/sid/icd-10-cm",
              code: "H40.1412",
              display: "Capsular glaucoma with pseudoexfoliation of lens, right eye, moderate stage",
            },
          ],
          text: "Pseudoexfoliative glaucoma OD (moderate)",
        },
        visits: [
          {
            date: "2026-04-12",
            od: { iopMmHgTenths: 185, tonometryMethod: "goldmann" },
          },
        ],
        prescriptions: [
          {
            dateWritten: "2026-04-12",
            lensSpecifications: [
              {
                product: {
                  coding: [
                    {
                      system: "http://snomed.info/sct",
                      code: "466699000",
                      display: "Low vision aid",
                    },
                  ],
                  text: "4x Keplerian bioptic telescope",
                },
                eye: "right",
                sphere: -1.5,
                note: "Mounted superior carrier",
              },
              {
                product: { text: "Fresnel press-on prism clip-on" },
                eye: "left",
                prism: [{ amount: 4, base: "out" }],
              },
            ],
          },
        ],
      },
    },
    {
      name: "glaucomaDiagnosis text-only CodeableConcept escape (non-glaucoma ophthalmic condition: keratoconus) + mixed built-in & custom LensProduct",
      model: {
        patient: { family: "Kim", given: ["Min-Jun"] },
        glaucomaDiagnosis: { text: "Bilateral keratoconus with scleral lens fitting" },
        visits: [],
        prescriptions: [
          {
            dateWritten: "2026-04-15",
            lensSpecifications: [
              {
                product: "lens",
                eye: "right",
                sphere: -2.0,
              },
              {
                product: {
                  coding: [{ system: "http://snomed.info/sct", code: "57368009", display: "Scleral contact lens" }],
                },
                eye: "left",
                power: -5.25,
                backCurve: 7.45,
                diameter: 16.5,
              },
            ],
          },
        ],
      },
    },
    {
      name: "extreme numeric bounds, all date-delta tiers, all built-in tonometry methods, non-HTTPS shlink",
      model: {
        patient: {
          family: "Østergård-Müller",
          given: ["Sørén", "A.", "B.", "C."],
          birthDate: "1900-01-01",
          gender: "other",
        },
        clinician: {
          name: "Dr. O'Brien, OD",
          npi: "0000000000",
          phone: "+1-800-555-0199",
        },
        targetIopOdMmHg: 5,
        targetIopOsMmHg: 40,
        pachymetryOdUm: 350,
        pachymetryOsUm: 750,
        glaucomaDiagnosis: "ocular-hypertension",
        dropRegimen: "Netarsudil 0.02% QHS OU; Pilocarpine 2% QID OD",
        visits: [
          {
            date: "1900-01-01",
            od: {
              iopMmHgTenths: 30,
              tonometryMethod: "goldmann",
              vaUncorrectedLogMarHundredths: -30,
              vaCorrectedLogMarHundredths: -20,
              cupToDiscTenths: 1,
              vfMdTenthsDb: -350,
              vfPsdTenthsDb: 0,
              rnflAvgUm: 30,
            },
            os: {
              iopMmHgTenths: 800,
              tonometryMethod: "pneumatonometry",
              vaUncorrectedLogMarHundredths: 300,
              vaCorrectedLogMarHundredths: 230,
              cupToDiscTenths: 10,
              vfMdTenthsDb: 100,
              vfPsdTenthsDb: 200,
              rnflAvgUm: 150,
            },
            note: "Boundary test: quotes \"ok\" & backslash \\ unicode Δ",
          },
          {
            date: "1900-01-01", // delta 0, untimed -> timed
            timeHhMm: "00:00",
            od: {
              iopMmHgTenths: 46, // +16 small delta boundary
              tonometryMethod: "icare-rebound",
              vaUncorrectedLogMarHundredths: -14, // +16
              vaCorrectedLogMarHundredths: -4, // +16
              cupToDiscTenths: 2,
              vfMdTenthsDb: -334, // +16
              vfPsdTenthsDb: 16, // +16
              rnflAvgUm: 46, // +16
            },
          },
          {
            date: "1900-01-01", // delta 0, same-day timed
            timeHhMm: "23:59",
            od: {
              iopMmHgTenths: 30, // -16 small delta boundary
              tonometryMethod: "tonopen",
              vaUncorrectedLogMarHundredths: -30, // -16
              vaCorrectedLogMarHundredths: 18, // +22 large jump -> raw tier
              cupToDiscTenths: 2, // unchanged -> 1 bit
              vfMdTenthsDb: -350, // -16
              vfPsdTenthsDb: 0, // -16
              rnflAvgUm: 30, // -16
            },
          },
          {
            date: "1900-05-09", // delta = 128 days (tier 1 max)
            od: { iopMmHgTenths: 30, tonometryMethod: "non-contact-air", vaCorrectedLogMarHundredths: 48 },
          },
          {
            date: "1900-09-15", // delta = 129 days (tier 2 min)
            od: { iopMmHgTenths: 195, tonometryMethod: "perkins", vaCorrectedLogMarHundredths: 180 },
          },
          {
            date: "1903-11-11", // delta = 1152 days (tier 2 max)
            od: { iopMmHgTenths: 195, vaCorrectedLogMarHundredths: 260 },
          },
          {
            date: "2155-12-31", // delta > 1152 (tier 3, max calendar date)
            os: { iopMmHgTenths: 145, vaCorrectedLogMarHundredths: 12 },
          },
        ],
        shlink: {
          url: "http://local.clinic.test/shl/oct-1",
          key: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAQ",
          flag: "CUSTOM",
        },
      },
    },
    {
      name: "clinician with clinicName + phone only (Organization only, no Practitioner; VisionPrescription omits prescriber)",
      model: {
        patient: { gender: "unknown" },
        clinician: { clinicName: "Community Vision Clinic", phone: "555-0100" },
        glaucomaDiagnosis: "suspect",
        visits: [{ date: "2026-03-01", os: { iopMmHgTenths: 185, cupToDiscTenths: 6 } }],
        prescriptions: [
          {
            dateWritten: "2026-03-01",
            pdMm: 62,
            lensSpecifications: [{ product: "lens", eye: "left", sphere: -1 }],
          },
        ],
      },
    },
    {
      name: "clinician with phone only (Practitioner with telecom)",
      model: {
        patient: { gender: "female" },
        clinician: { phone: "+1-202-555-0111" },
        glaucomaDiagnosis: "pacg",
        visits: [{ date: "2026-03-01", od: { iopMmHgTenths: 420 } }],
      },
    },
    {
      name: "glaucomaDiagnosis secondary + shlink with flag LP",
      model: {
        patient: { family: "Lee" },
        glaucomaDiagnosis: "secondary",
        visits: [{ date: "2026-03-01", od: { iopMmHgTenths: 280, rnflAvgUm: 68 } }],
        shlink: {
          url: "https://example.org/shl/2",
          key: "dGhpcy1pcy1hLTMyLWJ5dGUtZ2xhdWNvbWEta2V5MDA",
          flag: "LP",
        },
      },
    },
    {
      name: "maximum 64 chronological visits",
      model: {
        patient: { family: "Longitudinal", given: ["Max"] },
        visits: Array.from({ length: 64 }, (_, i) => {
          const d = new Date(Date.UTC(2020, 0, 1 + i * 30));
          const date = d.toISOString().slice(0, 10);
          return {
            date,
            od: {
              iopMmHgTenths: 160 + (i % 5) * 5,
              tonometryMethod: "goldmann" as const,
              vaCorrectedLogMarHundredths: 0,
            },
            os: {
              iopMmHgTenths: 155 + (i % 4) * 5,
              tonometryMethod: "goldmann" as const,
              vaCorrectedLogMarHundredths: 0,
            },
          };
        }),
      },
    },
  ];

  for (const tc of edgeCases) {
    test(tc.name, async () => {
      const rt = await roundTripCard(tc.model);
      const raw = await decodeWire(rt.wireBytes);
      expect(raw.status).toBe(ST.OK);
      expect(raw.text).toBe(JSON.stringify(toDecodedOutput(tc.model)));
      expect(fromDecodedOutput(rt.decoded.bundle, rt.decoded.shlink)).toEqual(tc.model);
    });
  }

  test("pure-integer Snellen equivalents match clinical ophthalmic landmarks", () => {
    expect(snellenFromLogMarHundredths(-30)).toBe("20/10");
    expect(snellenFromLogMarHundredths(-20)).toBe("20/12.5");
    expect(snellenFromLogMarHundredths(0)).toBe("20/20");
    expect(snellenFromLogMarHundredths(10)).toBe("20/25");
    expect(snellenFromLogMarHundredths(18)).toBe("20/30");
    expect(snellenFromLogMarHundredths(30)).toBe("20/40");
    expect(snellenFromLogMarHundredths(60)).toBe("20/80");
    expect(snellenFromLogMarHundredths(100)).toBe("20/200");
    expect(snellenFromLogMarHundredths(130)).toBe("20/400");
    expect(snellenFromLogMarHundredths(200)).toBe("CF");
    expect(snellenFromLogMarHundredths(230)).toBe("HM");
    expect(snellenFromLogMarHundredths(270)).toBe("LP");
    expect(snellenFromLogMarHundredths(300)).toBe("NLP");
    expect(snellenFromLogMarHundredths(12)).toBe("20/26");
  });

  test("JSON unicode escapes (\\uXXXX and surrogate pairs) parse identically", async () => {
    const escaped =
      '{"patient":{"family":"caf\\u00e9"},"visits":[{"date":"2026-04-10","od":{"iopMmHgTenths":150},"note":"\\ud83d\\udc41 ok"}]}';
    const enc = await encodeModelJson(escaped);
    expect(enc.status).toBe(ST.OK);
    const dec = await decodeWire(enc.bytes);
    expect(dec.status).toBe(ST.OK);
    const lifted = fromDecodedOutput(JSON.parse(dec.text));
    expect(lifted.patient.family).toBe("café");
    expect(lifted.visits[0]!.note).toBe("👁 ok");
  });
});

describe("malformed / corrupted / truncated / bit-flip / fuzz inputs (0 WASM traps)", () => {
  test("empty input returns MALFORMED", async () => {
    expect((await decodeWire(new Uint8Array(0))).status).toBe(ST.MALFORMED);
  });

  test("oversized input (> 4096 B) returns LIMIT", async () => {
    const big = new Uint8Array(4097);
    big[0] = 0x10;
    expect((await decodeWire(big, Infinity)).status).toBe(ST.LIMIT);
  });

  test("version 0 returns MALFORMED; version 2..15 returns UNSUPPORTED", async () => {
    expect((await decodeWire(new Uint8Array([0x00, 0x00, 0x00, 0x00]))).status).toBe(ST.MALFORMED);
    for (let v = 2; v <= 15; v++) {
      expect((await decodeWire(new Uint8Array([v << 4, 0, 0, 0]))).status).toBe(ST.UNSUPPORTED);
    }
  });

  test("every truncated prefix of every showcase sample returns MALFORMED", async () => {
    for (const sample of SAMPLES) {
      const wire = (await encodeModel(sample.model)).bytes;
      for (let len = 0; len < wire.length; len++) {
        const res = await decodeWire(wire.subarray(0, len));
        expect(res.status).toBe(ST.MALFORMED);
      }
    }
  });

  test("extra trailing byte and non-zero trailing padding bit return MALFORMED", async () => {
    const minimal: EyeExamRecord = {
      patient: {},
      visits: [{ date: "2026-01-01", od: { iopMmHgTenths: 150 } }],
    };
    const wire = (await encodeModel(minimal)).bytes;

    const extended = new Uint8Array(wire.length + 1);
    extended.set(wire);
    expect((await decodeWire(extended)).status).toBe(ST.MALFORMED);

    const padTampered = wire.slice();
    padTampered[padTampered.length - 1] |= 0x01;
    expect((await decodeWire(padTampered)).status).toBe(ST.MALFORMED);

    // Reserved pool mode 3 -> UNSUPPORTED
    const badPoolMode = new Uint8Array([wire[0]!, (3 << 6) | 2, 0x61, 0x00, ...wire.subarray(2)]);
    expect((await decodeWire(badPoolMode)).status).toBe(ST.UNSUPPORTED);
  });

  test("single-bit flips across minimal-screening, glasses-and-contacts-rx, and poag-glaucoma-3yr never trap and stay canonical", async () => {
    for (const id of ["minimal-screening", "glasses-and-contacts-rx", "poag-glaucoma-3yr"]) {
      const sample = SAMPLES.find((s) => s.id === id)!;
      const wire = (await encodeModel(sample.model)).bytes;
      const step = Math.max(1, Math.floor(wire.length / 40));
      for (let byteIdx = 0; byteIdx < wire.length; byteIdx += step) {
        for (let bit = 0; bit < 8; bit++) {
          const flipped = wire.slice();
          flipped[byteIdx] ^= 1 << bit;
          const res = await decodeWire(flipped);
          expect([ST.OK, ST.MALFORMED, ST.UNSUPPORTED, ST.LIMIT]).toContain(res.status);
          if (res.status === ST.OK) {
            const parsed = JSON.parse(res.text);
            const lifted =
              "resourceType" in parsed
                ? fromDecodedOutput(parsed)
                : fromDecodedOutput(parsed.bundle, parsed.shlink);
            const re = await encodeModel(lifted);
            expect(re.status).toBe(ST.OK);
            expect(re.bytes).toEqual(flipped);
          }
        }
      }
    }
  });

  test("card checksum detects single-bit corruption before codec runs", async () => {
    const wire = (await encodeModel(SAMPLES[0]!.model)).bytes;
    const card = pack({ codec: { sha256: hash }, input: wire });
    for (const idx of [0, 10, 33, card.length - 1]) {
      const bad = card.slice();
      bad[idx] ^= 0x01;
      expect(() => parse(bad)).toThrow();
    }
  });

  test("runCodec throws CodecError(MALFORMED/UNSUPPORTED) on bad wire inputs without trapping", async () => {
    await expect(runCodec(mod, new Uint8Array([0x20, 0x00]))).rejects.toMatchObject({
      status: "UNSUPPORTED",
    } satisfies Partial<CodecError>);
    await expect(runCodec(mod, new Uint8Array([0x10]))).rejects.toMatchObject({
      status: "MALFORMED",
    } satisfies Partial<CodecError>);
  });

  test("1000 deterministic pseudo-random fuzz inputs never trap and maintain canonicality if accepted", async () => {
    let seed = 0x7e41_c92b;
    const nextByte = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return (seed >>> 24) & 0xff;
    };
    for (let i = 0; i < 1000; i++) {
      const len = nextByte() % 160;
      const bytes = new Uint8Array(len);
      for (let j = 0; j < len; j++) bytes[j] = nextByte();
      if (len > 0 && (i & 1) === 0) bytes[0] = (bytes[0]! & 0x0f) | 0x10;
      const res = await decodeWire(bytes);
      expect([ST.OK, ST.MALFORMED, ST.UNSUPPORTED, ST.LIMIT]).toContain(res.status);
      if (res.status === ST.OK) {
        const parsed = JSON.parse(res.text);
        const lifted =
          "resourceType" in parsed
            ? fromDecodedOutput(parsed)
            : fromDecodedOutput(parsed.bundle, parsed.shlink);
        const re = await encodeModel(lifted);
        expect(re.status).toBe(ST.OK);
        expect(re.bytes).toEqual(bytes);
      }
    }
  });
});

describe("shc_encode strict validation (never drops or approximates)", () => {
  const base: EyeExamRecord = {
    patient: { family: "Doe" },
    visits: [{ date: "2026-04-10", od: { iopMmHgTenths: 150 } }],
  };
  const baseRx = {
    dateWritten: "2026-04-10",
    lensSpecifications: [{ product: "lens", eye: "right", sphere: -2 }],
  };

  const badJsons: [string, string][] = [
    ["iopMmHgTenths below min (29)", JSON.stringify({ ...base, visits: [{ date: "2026-04-10", od: { iopMmHgTenths: 29 } }] })],
    ["iopMmHgTenths above max (801)", JSON.stringify({ ...base, visits: [{ date: "2026-04-10", od: { iopMmHgTenths: 801 } }] })],
    ["iopMmHgTenths decimal (150.5)", JSON.stringify({ ...base, visits: [{ date: "2026-04-10", od: { iopMmHgTenths: 150.5 } }] })],
    ["tonometryMethod without iopMmHgTenths", JSON.stringify({ ...base, visits: [{ date: "2026-04-10", od: { tonometryMethod: "goldmann", vaCorrectedLogMarHundredths: 0 } }] })],
    ["invalid tonometryMethod string", JSON.stringify({ ...base, visits: [{ date: "2026-04-10", od: { iopMmHgTenths: 150, tonometryMethod: "schiotz" } }] })],
    ["empty tonometryMethod escape object", JSON.stringify({ ...base, visits: [{ date: "2026-04-10", od: { iopMmHgTenths: 150, tonometryMethod: {} } }] })],
    ["tonometryMethod escape duplicating built-in SNOMED", JSON.stringify({ ...base, visits: [{ date: "2026-04-10", od: { iopMmHgTenths: 150, tonometryMethod: { coding: [{ system: "http://snomed.info/sct", code: "389152008" }] } } }] })],
    ["tonometryMethod escape duplicating 'Other tonometry method'", JSON.stringify({ ...base, visits: [{ date: "2026-04-10", od: { iopMmHgTenths: 150, tonometryMethod: { text: "Other tonometry method" } } }] })],
    ["tonometryMethod escape with empty coding array", JSON.stringify({ ...base, visits: [{ date: "2026-04-10", od: { iopMmHgTenths: 150, tonometryMethod: { coding: [] } } }] })],
    ["vaCorrectedLogMarHundredths < -30", JSON.stringify({ ...base, visits: [{ date: "2026-04-10", od: { vaCorrectedLogMarHundredths: -31 } }] })],
    ["vaUncorrectedLogMarHundredths > 300", JSON.stringify({ ...base, visits: [{ date: "2026-04-10", od: { vaUncorrectedLogMarHundredths: 301 } }] })],
    ["cupToDiscTenths 0", JSON.stringify({ ...base, visits: [{ date: "2026-04-10", od: { cupToDiscTenths: 0 } }] })],
    ["cupToDiscTenths 11", JSON.stringify({ ...base, visits: [{ date: "2026-04-10", od: { cupToDiscTenths: 11 } }] })],
    ["vfMdTenthsDb < -350", JSON.stringify({ ...base, visits: [{ date: "2026-04-10", od: { vfMdTenthsDb: -351 } }] })],
    ["vfMdTenthsDb > 100", JSON.stringify({ ...base, visits: [{ date: "2026-04-10", od: { vfMdTenthsDb: 101 } }] })],
    ["vfPsdTenthsDb < 0", JSON.stringify({ ...base, visits: [{ date: "2026-04-10", od: { vfPsdTenthsDb: -1 } }] })],
    ["vfPsdTenthsDb > 200", JSON.stringify({ ...base, visits: [{ date: "2026-04-10", od: { vfPsdTenthsDb: 201 } }] })],
    ["rnflAvgUm < 30", JSON.stringify({ ...base, visits: [{ date: "2026-04-10", od: { rnflAvgUm: 29 } }] })],
    ["rnflAvgUm > 150", JSON.stringify({ ...base, visits: [{ date: "2026-04-10", od: { rnflAvgUm: 151 } }] })],
    ["targetIopOdMmHg < 5", JSON.stringify({ ...base, targetIopOdMmHg: 4 })],
    ["targetIopOsMmHg > 40", JSON.stringify({ ...base, targetIopOsMmHg: 41 })],
    ["pachymetryOdUm < 350", JSON.stringify({ ...base, pachymetryOdUm: 349 })],
    ["pachymetryOsUm > 750", JSON.stringify({ ...base, pachymetryOsUm: 751 })],
    ["invalid glaucomaDiagnosis", JSON.stringify({ ...base, glaucomaDiagnosis: "congenital" })],
    ["empty glaucomaDiagnosis CodeableConcept", JSON.stringify({ ...base, glaucomaDiagnosis: {} })],
    ["glaucomaDiagnosis CodeableConcept with empty coding array", JSON.stringify({ ...base, glaucomaDiagnosis: { coding: [] } })],
    ["glaucomaDiagnosis CodeableConcept with empty Coding entry", JSON.stringify({ ...base, glaucomaDiagnosis: { coding: [{}] } })],
    ["glaucomaDiagnosis CodeableConcept duplicating built-in POAG", JSON.stringify({ ...base, glaucomaDiagnosis: { coding: [{ system: "http://snomed.info/sct", code: "77075001", display: "Primary open angle glaucoma" }] } })],
    ["glaucomaDiagnosis CodeableConcept duplicating built-in none", JSON.stringify({ ...base, glaucomaDiagnosis: { coding: [{ system: "http://snomed.info/sct", code: "23986001", display: "Glaucoma" }], text: "No glaucoma" } })],
    ["empty lensSpecification.product CodeableConcept", JSON.stringify({ ...base, prescriptions: [{ dateWritten: "2026-04-10", lensSpecifications: [{ product: {}, eye: "right" }] }] })],
    ["lensSpecification.product CodeableConcept with empty coding array", JSON.stringify({ ...base, prescriptions: [{ dateWritten: "2026-04-10", lensSpecifications: [{ product: { coding: [] }, eye: "right" }] }] })],
    ["lensSpecification.product CodeableConcept duplicating built-in lens", JSON.stringify({ ...base, prescriptions: [{ dateWritten: "2026-04-10", lensSpecifications: [{ product: { coding: [{ system: "http://terminology.hl7.org/CodeSystem/ex-visionprescriptionproduct", code: "lens", display: "Lens" }] }, eye: "right" }] }] })],
    ["lensSpecification.product CodeableConcept duplicating built-in contact", JSON.stringify({ ...base, prescriptions: [{ dateWritten: "2026-04-10", lensSpecifications: [{ product: { coding: [{ system: "http://terminology.hl7.org/CodeSystem/ex-visionprescriptionproduct", code: "contact" }] }, eye: "right" }] }] })],
    ["empty visits array with no prescriptions", JSON.stringify({ ...base, visits: [] })],
    ["empty prescriptions array", JSON.stringify({ ...base, prescriptions: [] })],
    ["5 prescriptions (> max 4)", JSON.stringify({ ...base, prescriptions: [baseRx, baseRx, baseRx, baseRx, baseRx] })],
    ["0 lensSpecifications", JSON.stringify({ ...base, prescriptions: [{ dateWritten: "2026-04-10", lensSpecifications: [] }] })],
    ["5 lensSpecifications (> max 4)", JSON.stringify({ ...base, prescriptions: [{ dateWritten: "2026-04-10", lensSpecifications: Array.from({ length: 5 }, () => ({ product: "lens", eye: "right" })) }] })],
    ["expires same day as dateWritten", JSON.stringify({ ...base, prescriptions: [{ ...baseRx, expires: "2026-04-10" }] })],
    ["expires before dateWritten", JSON.stringify({ ...base, prescriptions: [{ ...baseRx, expires: "2026-04-09" }] })],
    ["expires > 4095 days after dateWritten", JSON.stringify({ ...base, prescriptions: [{ ...baseRx, dateWritten: "2000-01-01", expires: "2011-03-21" }] })],
    ["empty prescriber object", JSON.stringify({ ...base, prescriptions: [{ ...baseRx, prescriber: {} }] })],
    ["9-digit prescriber NPI", JSON.stringify({ ...base, prescriptions: [{ ...baseRx, prescriber: { npi: "123456789" } }] })],
    ["pdMm below min (44.5)", JSON.stringify({ ...base, prescriptions: [{ ...baseRx, pdMm: 44.5 }] })],
    ["pdMm above max (80.5)", JSON.stringify({ ...base, prescriptions: [{ ...baseRx, pdMm: 80.5 }] })],
    ["pdMm non-0.5 step (63.25)", JSON.stringify({ ...base, prescriptions: [{ ...baseRx, pdMm: 63.25 }] })],
    ["pdRightMm below min (19.5)", JSON.stringify({ ...base, prescriptions: [{ ...baseRx, pdRightMm: 19.5 }] })],
    ["pdLeftMm above max (45.5)", JSON.stringify({ ...base, prescriptions: [{ ...baseRx, pdLeftMm: 45.5 }] })],
    ["sphere non-0.25 step (-2.1)", JSON.stringify({ ...base, prescriptions: [{ dateWritten: "2026-04-10", lensSpecifications: [{ product: "lens", eye: "right", sphere: -2.1 }] }] })],
    ["sphere out of range (-25.25)", JSON.stringify({ ...base, prescriptions: [{ dateWritten: "2026-04-10", lensSpecifications: [{ product: "lens", eye: "right", sphere: -25.25 }] }] })],
    ["cylinder out of range (12.25)", JSON.stringify({ ...base, prescriptions: [{ dateWritten: "2026-04-10", lensSpecifications: [{ product: "lens", eye: "right", cylinder: 12.25 }] }] })],
    ["axis 0", JSON.stringify({ ...base, prescriptions: [{ dateWritten: "2026-04-10", lensSpecifications: [{ product: "lens", eye: "right", axis: 0 }] }] })],
    ["axis 181", JSON.stringify({ ...base, prescriptions: [{ dateWritten: "2026-04-10", lensSpecifications: [{ product: "lens", eye: "right", axis: 181 }] }] })],
    ["axis decimal (90.5)", JSON.stringify({ ...base, prescriptions: [{ dateWritten: "2026-04-10", lensSpecifications: [{ product: "lens", eye: "right", axis: 90.5 }] }] })],
    ["add 0", JSON.stringify({ ...base, prescriptions: [{ dateWritten: "2026-04-10", lensSpecifications: [{ product: "lens", eye: "right", add: 0 }] }] })],
    ["add 5.25", JSON.stringify({ ...base, prescriptions: [{ dateWritten: "2026-04-10", lensSpecifications: [{ product: "lens", eye: "right", add: 5.25 }] }] })],
    ["empty prism array", JSON.stringify({ ...base, prescriptions: [{ dateWritten: "2026-04-10", lensSpecifications: [{ product: "lens", eye: "right", prism: [] }] }] })],
    ["3 prism entries", JSON.stringify({ ...base, prescriptions: [{ dateWritten: "2026-04-10", lensSpecifications: [{ product: "lens", eye: "right", prism: [{ amount: 1, base: "up" }, { amount: 1, base: "in" }, { amount: 1, base: "out" }] }] }] })],
    ["prism amount 20.25", JSON.stringify({ ...base, prescriptions: [{ dateWritten: "2026-04-10", lensSpecifications: [{ product: "lens", eye: "right", prism: [{ amount: 20.25, base: "up" }] }] }] })],
    ["invalid prism base", JSON.stringify({ ...base, prescriptions: [{ dateWritten: "2026-04-10", lensSpecifications: [{ product: "lens", eye: "right", prism: [{ amount: 1, base: "left" }] }] }] })],
    ["backCurve out of range (5.99)", JSON.stringify({ ...base, prescriptions: [{ dateWritten: "2026-04-10", lensSpecifications: [{ product: "contact", eye: "right", backCurve: 5.99 }] }] })],
    ["backCurve 3 decimal places (8.555)", JSON.stringify({ ...base, prescriptions: [{ dateWritten: "2026-04-10", lensSpecifications: [{ product: "contact", eye: "right", backCurve: 8.555 }] }] })],
    ["diameter non-0.1 step (14.25)", JSON.stringify({ ...base, prescriptions: [{ dateWritten: "2026-04-10", lensSpecifications: [{ product: "contact", eye: "right", diameter: 14.25 }] }] })],
    ["duration invalid unit", JSON.stringify({ ...base, prescriptions: [{ dateWritten: "2026-04-10", lensSpecifications: [{ product: "contact", eye: "right", duration: { value: 1, unit: "h" } }] }] })],
    ["duration value 366", JSON.stringify({ ...base, prescriptions: [{ dateWritten: "2026-04-10", lensSpecifications: [{ product: "contact", eye: "right", duration: { value: 366, unit: "d" } }] }] })],
    ["-0.0 in optical decimal", '{"patient":{},"visits":[],"prescriptions":[{"dateWritten":"2026-04-10","lensSpecifications":[{"product":"lens","eye":"right","sphere":-0.0}]}]}'],
    ["scientific notation in optical decimal", '{"patient":{},"visits":[],"prescriptions":[{"dateWritten":"2026-04-10","lensSpecifications":[{"product":"lens","eye":"right","sphere":-2.5e0}]}]}'],
    ["65 visits (> max 64)", JSON.stringify({ ...base, visits: Array.from({ length: 65 }, () => ({ date: "2026-04-10", od: { iopMmHgTenths: 150 } })) })],
    ["non-chronological visit dates", JSON.stringify({ ...base, visits: [{ date: "2026-04-10", od: { iopMmHgTenths: 150 } }, { date: "2026-04-09", od: { iopMmHgTenths: 150 } }] })],
    ["non-chronological same-day times", JSON.stringify({ ...base, visits: [{ date: "2026-04-10", timeHhMm: "14:00", od: { iopMmHgTenths: 150 } }, { date: "2026-04-10", timeHhMm: "09:00", od: { iopMmHgTenths: 150 } }] })],
    ["untimed visit after timed visit on same day", JSON.stringify({ ...base, visits: [{ date: "2026-04-10", timeHhMm: "09:00", od: { iopMmHgTenths: 150 } }, { date: "2026-04-10", od: { iopMmHgTenths: 150 } }] })],
    ["invalid timeHhMm (24:00)", JSON.stringify({ ...base, visits: [{ date: "2026-04-10", timeHhMm: "24:00", od: { iopMmHgTenths: 150 } }] })],
    ["invalid leap date (2025-02-29)", JSON.stringify({ ...base, visits: [{ date: "2025-02-29", od: { iopMmHgTenths: 150 } }] })],
    ["empty eye object", JSON.stringify({ ...base, visits: [{ date: "2026-04-10", od: {} }] })],
    ["visit with neither od nor os", JSON.stringify({ ...base, visits: [{ date: "2026-04-10", note: "No eyes" }] })],
    ["empty clinician object", JSON.stringify({ ...base, clinician: {} })],
    ["9-digit NPI", JSON.stringify({ ...base, clinician: { npi: "123456789" } })],
    ["empty patient.given array", JSON.stringify({ ...base, patient: { given: [] } })],
    ["invalid patient.gender", JSON.stringify({ ...base, patient: { gender: "nonbinary" } })],
    ["unknown top-level key", JSON.stringify({ ...base, extra: true })],
    ["duplicate JSON key", '{"patient":{},"patient":{},"visits":[{"date":"2026-04-10","od":{"iopMmHgTenths":150}}]}'],
    ["negative zero -0", '{"patient":{},"visits":[{"date":"2026-04-10","od":{"vaCorrectedLogMarHundredths":-0}}]}'],
    ["scientific notation integer", '{"patient":{},"visits":[{"date":"2026-04-10","od":{"iopMmHgTenths":1.5e2}}]}'],
    ["control char in note", JSON.stringify({ ...base, visits: [{ date: "2026-04-10", od: { iopMmHgTenths: 150 }, note: "a\nb" }] })],
    ["non-canonical shlink key trailing bits", JSON.stringify({ ...base, shlink: { url: "https://example.org/a", key: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAf" } })],
    ["invalid JSON", "{not json"],
  ];

  for (const [label, json] of badJsons) {
    test(`rejects ${label}`, async () => {
      const res = await encodeModelJson(json);
      expect(res.status).toBe(ST.MALFORMED);
    });
  }
});

describe("checked test vectors & retired-terms compliance", () => {
  for (const file of [
    "minimal-screening.json",
    "glasses-and-contacts-rx.json",
    "poag-and-negative.json",
  ]) {
    test(`vectors/${file} verifies against eye-exam.wasm`, async () => {
      const raw = JSON.parse(readFileSync(new URL(`./vectors/${file}`, import.meta.url), "utf8"));
      const items: any[] = Array.isArray(raw.vectors) ? raw.vectors : [raw];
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

  test("0 retired terms across README.md, FORMAT.md, MAPPING.md, and model.d.ts", () => {
    for (const doc of ["README.md", "FORMAT.md", "MAPPING.md", "model.d.ts"]) {
      const text = readFileSync(new URL(`./${doc}`, import.meta.url), "utf8");
      expect(checkSpecRetiredTerms(text)).toEqual([]);
    }
  });
});

describe("benchmark summary table", () => {
  test("prints exact byte comparison table (including fhir-generic id: 1) and WASM stats", async () => {
    const br = brotliCompressSync(wasm, { params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 11 } });
    const rows = [];
    for (const s of SAMPLES) {
      const rt = await roundTripCard(s.model);
      const bundleJson = JSON.stringify(rt.decoded.bundle);
      const fhirBytes = new TextEncoder().encode(bundleJson).length;
      const deflateBytes = deflateRawSync(bundleJson, { level: 9 }).length;
      const prepared = prepareBundle(rt.decoded.bundle).bundle;
      const genericInput = s.model.shlink
        ? { bundle: prepared, shlink: rt.decoded.shlink }
        : prepared;
      const { bytes: genPayload } = await encodeCodec(fhirGenericMod, genericInput);
      const genCard = pack({ codec: { id: 1 }, input: genPayload });
      const genQrL = qrVersionViewer(genCard.length, "L");
      const qrL = qrVersionViewer(rt.cardBytes.length, "L");
      const qrM = qrVersionViewer(rt.cardBytes.length, "M");
      rows.push({
        sample: s.id,
        entries: rt.decoded.bundle.entry.length,
        fhirJsonBytes: fhirBytes,
        deflateBytes,
        fhirGenericCardBytes: genCard.length,
        fhirGenericQrL: genQrL ? `V${genQrL}-L` : ">V40-L",
        wireBytes: rt.wireBytes.length,
        sha256CardBytes: rt.cardBytes.length,
        ratio: `${(fhirBytes / rt.cardBytes.length).toFixed(1)}x`,
        qrViewerLM: `Version ${qrL}-L / Version ${qrM}-M`,
      });
    }
    console.log(
      `\neye-exam.wasm: ${wasm.length} bytes (${br.length} B brotli) | sha256: ${hashHex}`,
    );
    console.table(rows);
    expect(rows.length).toBe(5);
  });
});
