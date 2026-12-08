import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { brotliCompressSync, constants as zlibConstants } from "node:zlib";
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
import { bytesToDigits, cardBytesFromText, digitsToBytes, toQr } from "../../src/transport.ts";
import { auditWasm } from "../../src/wasm-audit.ts";
import { checkSpecRetiredTerms } from "../../web/site/shared/terms.ts";
import { eyeExamCard, renderReactCardToView, visionRxCard } from "../../web/components/cards/index.ts";
import { scoreEyeExam } from "../../web/core/viewer/view-models/eye-exam.ts";
import { scoreVisionRx } from "../../web/core/viewer/view-models/vision-rx.ts";
import { BUDGET_STEPS } from "./budget.ts";
import type { Shc2EyeExamCardContents } from "./model.d.ts";
import {
  buildEyeExamCard,
  EYE_EXAM_PROFILES,
  snellenFromLogMarHundredths,
  type TestEyeExamSpec,
} from "./test-helpers.ts";

const ST = { OK: 0, MALFORMED: 1, UNSUPPORTED: 2, LIMIT: 3 };
const wasm = new Uint8Array(await Bun.file(new URL("./eye-exam.wasm", import.meta.url)).arrayBuffer());
const mod = await WebAssembly.compile(wasm);
const hash = await sha256(wasm);
const hashHex = hex(hash);

const encodeCard = (card: Shc2EyeExamCardContents) =>
  callCodecExport(mod, "shc_encode", JSON.stringify(card));
const encodeJson = (json: string) => callCodecExport(mod, "shc_encode", json);
const decodeWire = (wire: Uint8Array, maxInputBytes?: number) =>
  callCodecExport(
    mod,
    "shc_decode",
    wire,
    maxInputBytes !== undefined ? { maxInputBytes } : undefined,
  );

async function roundTripCard(card: Shc2EyeExamCardContents) {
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

const SAMPLE_IDS = [
  "poag-glaucoma-3yr",
  "normal-tension-glaucoma",
  "post-cataract-va-recovery",
  "glasses-and-contacts-rx",
  "minimal-screening",
] as const;

const SAMPLES: { id: string; card: Shc2EyeExamCardContents }[] = await Promise.all(
  SAMPLE_IDS.map(async (id) => ({
    id,
    card: (await Bun.file(
      new URL(`./examples/${id}.json`, import.meta.url),
    ).json()) as Shc2EyeExamCardContents,
  })),
);

describe("eye-exam WASM static audit & CODEC-ABI v0.2 compliance", () => {
  test("auditWasm passes with 0 violations, 0 imports, unbounded linear memory (host-enforced), 0 host paths", () => {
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
    const wasmText = new TextDecoder("latin1").decode(wasm);
    expect(wasmText).not.toContain("/home/");
    expect(wasmText).not.toContain("/Users/");
  });

  test("shc_info() returns exact CODEC-ABI v0.2 v3 metadata from static .rodata", async () => {
    const info = await readCodecInfo(mod);
    expect(info).toEqual({
      abi: "0.2",
      name: "eye-exam",
      version: "3.0.0",
      fhirVersion: "4.0.1",
      bundleType: "collection",
      canonical: false,
      preserveOriginalIds: true,
      profileHints: [
        "https://lab.smarthealth.cards/StructureDefinition/shc2-eye-exam-bundle",
        "http://hl7.org/fhir/uv/eyecare/StructureDefinition/observation-iop",
        "http://hl7.org/fhir/uv/eyecare/StructureDefinition/observation-base",
        "http://hl7.org/fhir/uv/eyecare/StructureDefinition/condition-base",
        "http://hl7.org/fhir/uv/eyecare/StructureDefinition/body-structure-eye",
        "https://lab.smarthealth.cards/StructureDefinition/shc2-eye-exam-vision-prescription",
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

  test("codec.json matches compiled eye-exam.wasm bytes and SHA-256", () => {
    const meta = JSON.parse(readFileSync(new URL("./codec.json", import.meta.url), "utf8"));
    expect(meta.sha256).toBe(hashHex);
    expect(meta.wasmBytes).toBe(wasm.length);
    const brLen = brotliCompressSync(wasm, {
      params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 6 },
    }).length;
    expect(meta.brotliBytes).toBe(brLen);
    expect(meta.declaredMaxMemoryPages).toBeNull();
    expect(meta.canonical).toBe(false);
    expect(meta.preserveOriginalIds).toBe(true);
  });
});

describe("showcase samples: Full FHIR Lockdown round-trip & bit-for-bit idempotence", () => {
  for (const sample of SAMPLES) {
    test(`${sample.id}: { bundle, shlink? } -> shc_encode -> SHA-256 card -> QR digits -> shc_decode -> shc_encode bit-for-bit`, async () => {
      const rt = await roundTripCard(sample.card);

      const rawDecode = await decodeWire(rt.wireBytes);
      expect(rawDecode.status).toBe(ST.OK);
      expect(rawDecode.text).toBe(JSON.stringify(sample.card));

      const envelope = JSON.parse(rawDecode.text) as Shc2EyeExamCardContents;
      expect(envelope.bundle.meta?.profile).toEqual([EYE_EXAM_PROFILES.bundle]);
      expect(() => validateBundle(envelope.bundle)).not.toThrow();

      // Bit-for-bit idempotence: shc_encode(shc_decode(wire)) === wire
      const reEnc = await encodeJson(rawDecode.text);
      expect(reEnc.status).toBe(ST.OK);
      expect(reEnc.bytes).toEqual(rt.wireBytes);

      // Card envelope check
      expect(rt.cardBytes[0]).toBe(0);
      expect(hex(rt.cardBytes.subarray(1, 33))).toBe(hashHex);
      expect(rt.cardBytes.length).toBe(33 + rt.wireBytes.length + 2);
    });
  }

  test("poag-glaucoma-3yr carries explicit Pacific timezone offsets, shc2-eye-exam-rx-expiration, and fits comfortably in <=750 B card (<=V25-L)", async () => {
    const poag = SAMPLES.find((s) => s.id === "poag-glaucoma-3yr")!;
    const rt = await roundTripCard(poag.card);
    expect(rt.wireBytes.length).toBeLessThanOrEqual(720);
    expect(rt.cardBytes.length).toBeLessThanOrEqual(750);
    expect(rt.qr.version).toBeLessThanOrEqual(25);
    expect(rt.decoded.shlink).toBeUndefined();

    const vps = rt.decoded.bundle.entry.filter(
      (e: any) => e.resource.resourceType === "VisionPrescription",
    );
    expect(vps.length).toBe(1);
    expect(vps[0].resource.extension?.[0]?.url).toBe(EYE_EXAM_PROFILES.rxExpirationExt);
    expect(vps[0].resource.prescriber?.reference).toBe("resource:1");

    const timedObs = rt.decoded.bundle.entry.filter(
      (e: any) =>
        e.resource.resourceType === "Observation" &&
        typeof e.resource.effectiveDateTime === "string" &&
        e.resource.effectiveDateTime.includes("T"),
    );
    expect(timedObs.length).toBeGreaterThan(20);
    for (const e of timedObs) {
      expect(e.resource.effectiveDateTime).toMatch(/[+-]\d{2}:\d{2}$/);
    }
  });

  test("glasses-and-contacts-rx emits 2 VisionPrescriptions + LOINC 8639-7 PD and scores vision-rx plugin", async () => {
    const rx = SAMPLES.find((s) => s.id === "glasses-and-contacts-rx")!;
    const rt = await roundTripCard(rx.card);
    expect(rt.cardBytes.length).toBeLessThanOrEqual(400);
    expect(rt.qr.version).toBeLessThanOrEqual(25);
    const vps = rt.decoded.bundle.entry.filter(
      (e: any) => e.resource.resourceType === "VisionPrescription",
    );
    expect(vps.length).toBe(2);
    const pdObs = rt.decoded.bundle.entry.find(
      (e: any) =>
        e.resource.resourceType === "Observation" && e.resource.code?.coding?.[0]?.code === "8639-7",
    );
    expect(pdObs).toBeDefined();
    expect(pdObs.resource.component.length).toBe(2);

    // Pure Rx card routes to vision-rx plugin (85 > 0) while glaucoma cards route to eye-exam (100)
    expect(scoreVisionRx(rt.decoded.bundle)).toBe(85);
    expect(scoreEyeExam(rt.decoded.bundle)).toBe(0);
    const view = renderReactCardToView(visionRxCard, {
      source: { kind: "sample", name: "glasses-and-contacts-rx" },
      bundle: rt.decoded.bundle,
      text: "",
      hasCard: true,
      bundleBytes: JSON.stringify(rt.decoded.bundle).length,
      cardBytes: rt.cardBytes.length,
      label: "glasses-and-contacts-rx",
      codecName: "eye-exam",
      qrVersion: rt.qr?.version ?? null,
    });
    expect(view.html).toContain("Mar 15, 2028");
    expect(view.html).toContain("31.5 / 32.0 mm");
  });

  test("eye-exam viewer plugin renders poag-glaucoma-3yr cleanly with expiration date and escapes XSS", async () => {
    const poag = SAMPLES.find((s) => s.id === "poag-glaucoma-3yr")!;
    expect(scoreEyeExam(poag.card.bundle)).toBe(100);
    const view = renderReactCardToView(eyeExamCard, {
      source: { kind: "sample", name: "poag-glaucoma-3yr" },
      bundle: poag.card.bundle,
      text: "",
      hasCard: true,
      bundleBytes: JSON.stringify(poag.card.bundle).length,
      cardBytes: 603,
      label: "poag-glaucoma-3yr",
      codecName: "eye-exam",
      qrVersion: null,
    });
    expect(view.html).toContain("Feb 10, 2028");
    expect(view.html).toContain("64.5 mm");
    expect(view.html).toContain("Primary open angle glaucoma");

    // Track 1A XSS probe: script tags in patient name / visit note / Rx note must be escaped
    const xssCard = buildEyeExamCard({
      patient: { family: '<img src=x onerror="alert(1)">' },
      visits: [
        {
          effectiveDateTime: "2026-04-12",
          od: { iopMmHg: 16 },
          note: "<script>alert(2)</script>",
        },
      ],
    });
    const xssView = renderReactCardToView(eyeExamCard, {
      source: { kind: "sample", name: "xss-test" },
      bundle: xssCard.bundle,
      text: "",
      hasCard: false,
      bundleBytes: 1000,
      label: "xss-test",
      qrVersion: null,
    });
    expect(xssView.html).not.toContain("<script>");
    expect(xssView.html).not.toContain("<img ");
    expect(xssView.html).toContain("&lt;script&gt;");
  });
});

describe("edge cases, optical bounds, timezone offsets, separate Practitioner/Organization, escapes & ceilings", () => {
  const edgeSpecs: { name: string; spec: TestEyeExamSpec }[] = [
    {
      name: "minimal anonymous patient, single OD IOP measurement",
      spec: {
        patient: {},
        visits: [{ effectiveDateTime: "2026-01-01", od: { iopMmHg: 14 } }],
      },
    },
    {
      name: "minimal pure Rx card with 1..1 data-absent-reason: unknown prescriber",
      spec: {
        patient: {},
        prescriptions: [
          {
            dateWritten: "2026-04-10",
            lensSpecifications: [{ product: "lens", eye: "right", sphere: -2.25 }],
          },
        ],
      },
    },
    {
      name: "separate Practitioner phone and Organization phone simultaneously",
      spec: {
        patient: { family: "Chen", given: ["Maya"] },
        practitioners: [{ name: "Dr. Sonia Patel, OD", npi: "1234567893", phone: "+1-617-555-0101" }],
        organization: { name: "Beacon Hill Eye Clinic", phone: "+1-617-555-0199" },
        examPerformer: "practitioner:0",
        visits: [{ effectiveDateTime: "2026-04-10T10:30:00-04:00", od: { iopMmHg: 15.5 } }],
        prescriptions: [
          {
            dateWritten: "2026-04-10",
            expires: "2026-04-11",
            prescriberIndex: 0,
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
      name: "extreme optical Rx bounds, all 4 duration units, max 4 prescriptions, mixed prescribers & DAR unknown",
      spec: {
        patient: { family: "Optics", given: ["Boundary"] },
        practitioners: [{ name: "Dr. Max Offset, OD" }, { npi: "0000000000" }],
        prescriptions: [
          {
            dateWritten: "1900-01-01",
            expires: "1911-03-20", // +4095 days max
            prescriberIndex: 0,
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
                color: "Amber",
                brand: "Brand B",
                note: "Note A",
              },
            ],
          },
          {
            dateWritten: "2026-06-01",
            prescriberIndex: 1,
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
            // DAR unknown prescriber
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
      name: "tonometryMethod 'other' + custom CodeableConcept escape (coded, coded+text, repeated unchanged)",
      spec: {
        patient: { family: "Escape" },
        visits: [
          {
            effectiveDateTime: "2026-01-01",
            od: { iopMmHg: 16, tonometryMethod: "other" },
            os: {
              iopMmHg: 16.5,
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
            effectiveDateTime: "2026-02-01",
            od: { iopMmHg: 15.5, tonometryMethod: "other" },
            os: {
              iopMmHg: 16,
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
            effectiveDateTime: "2026-03-01",
            od: {
              iopMmHg: 15,
              tonometryMethod: {
                coding: [
                  {
                    system: "http://hl7.org/fhir/uv/eyecare/CodeSystem/iop-methods",
                    code: "rebound-tonometry",
                    display: "Rebound tonometry",
                  },
                ],
                text: "iCare HOME2 rebound tonometry",
              },
            },
            os: {
              iopMmHg: 15.5,
              tonometryMethod: {
                coding: [{ system: "https://example.org/tono", code: "ora-cc" }],
              },
            },
          },
        ],
      },
    },
    {
      name: "Eyes on FHIR alignment: unconfirmed glaucoma, habitual VA (SNOMED 397536007), clinical refraction (SNOMED 251794006), and deterministic OD/OS BodyStructure",
      spec: {
        patient: { family: "Bill", given: ["Eve"], birthDate: "1958-12-24", gender: "female" },
        glaucomaDiagnosis: {
          coding: [{ system: "http://snomed.info/sct", code: "23986001", display: "Glaucoma" }],
          text: "Glaucoma",
        },
        dxUnconfirmed: true,
        visits: [
          {
            effectiveDateTime: "2026-06-15T09:30:00+00:00",
            od: {
              iopMmHg: 23.5,
              tonometryMethod: {
                coding: [
                  {
                    system: "http://hl7.org/fhir/uv/eyecare/CodeSystem/iop-methods",
                    code: "rebound-tonometry",
                    display: "Rebound tonometry",
                  },
                ],
              },
              vaHabitualLogMar: 0.1,
              refraction: { sphere: -1.75, cylinder: -0.5, axis: 95 },
            },
            os: {
              vaHabitualLogMar: 0.2,
              refraction: { sphere: -2.0 },
            },
          },
        ],
      },
    },
    {
      name: "custom Condition CodeableConcept escape + custom LensProduct CodeableConcept escape",
      spec: {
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
              display:
                "Capsular glaucoma with pseudoexfoliation of lens, right eye, moderate stage",
            },
          ],
          text: "Pseudoexfoliative glaucoma OD (moderate)",
        },
        visits: [{ effectiveDateTime: "2026-04-12", od: { iopMmHg: 18.5, tonometryMethod: "goldmann" } }],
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
      name: "extreme numeric bounds, all date-delta tiers, extreme timezone offsets (-12:00..+14:00), all 6 tonometry methods, non-HTTPS shlink",
      spec: {
        patient: {
          family: "Østergård-Müller",
          given: ["Sørén", "A.", "B.", "C."],
          birthDate: "1900-01-01",
          gender: "other",
        },
        practitioners: [{ name: "Dr. O'Brien, OD", npi: "0000000000", phone: "+1-800-555-0199" }],
        examPerformer: "practitioner:0",
        targetIopOdMmHg: 5,
        targetIopOsMmHg: 40,
        pachymetryOdUm: 350,
        pachymetryOsUm: 750,
        glaucomaDiagnosis: "ocular-hypertension",
        dropRegimen: "Netarsudil 0.02% QHS OU; Pilocarpine 2% QID OD",
        visits: [
          {
            effectiveDateTime: "1900-01-01",
            od: {
              iopMmHg: 3,
              tonometryMethod: "goldmann",
              vaUncorrectedLogMar: -0.3,
              vaCorrectedLogMar: -0.2,
              cupToDisc: 0.1,
              vfMdDb: -35,
              vfPsdDb: 0,
              rnflAvgUm: 30,
            },
            os: {
              iopMmHg: 80,
              tonometryMethod: "pneumatonometry",
              vaUncorrectedLogMar: 3,
              vaCorrectedLogMar: 2.3,
              cupToDisc: 1,
              vfMdDb: 10,
              vfPsdDb: 20,
              rnflAvgUm: 150,
            },
            note: 'Boundary test: quotes "ok" & backslash \\ unicode Δ',
          },
          {
            effectiveDateTime: "1900-01-01T00:00:00-12:00",
            od: {
              iopMmHg: 4.6,
              tonometryMethod: "icare-rebound",
              vaUncorrectedLogMar: -0.14,
              vaCorrectedLogMar: -0.04,
              cupToDisc: 0.2,
              vfMdDb: -33.4,
              vfPsdDb: 1.6,
              rnflAvgUm: 46,
            },
          },
          {
            effectiveDateTime: "1900-01-01T23:59:00+14:00",
            od: {
              iopMmHg: 3,
              tonometryMethod: "tonopen",
              vaUncorrectedLogMar: -0.3,
              vaCorrectedLogMar: 0.18,
              cupToDisc: 0.2,
              vfMdDb: -35,
              vfPsdDb: 0,
              rnflAvgUm: 30,
            },
          },
          {
            effectiveDateTime: "1900-05-09T09:15:00+05:30", // delta 128 days
            od: { iopMmHg: 3, tonometryMethod: "non-contact-air", vaCorrectedLogMar: 0.48 },
          },
          {
            effectiveDateTime: "1900-09-15T09:15:00+05:45", // delta 129 days
            od: { iopMmHg: 19.5, tonometryMethod: "perkins", vaCorrectedLogMar: 1.8 },
          },
          {
            effectiveDateTime: "1903-11-11T12:00:00+00:00", // delta 1152 days
            od: { iopMmHg: 19.5, vaCorrectedLogMar: 2.6 },
          },
          {
            effectiveDateTime: "2155-12-31", // delta > 1152, max calendar date
            os: { iopMmHg: 14.5, vaCorrectedLogMar: 0.12 },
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
      name: "Organization-only exam performer + VisionPrescription with DAR unknown + glaucoma suspect (SNOMED 833278008)",
      spec: {
        patient: { gender: "unknown" },
        organization: { name: "Community Vision Clinic", phone: "555-0100" },
        examPerformer: "organization",
        glaucomaDiagnosis: "suspect",
        visits: [{ effectiveDateTime: "2026-03-01", os: { iopMmHg: 18.5, cupToDisc: 0.6 } }],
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
      name: "PACG (SNOMED 392288006) + Practitioner with phone only",
      spec: {
        patient: { gender: "female" },
        practitioners: [{ phone: "+1-202-555-0111" }],
        examPerformer: "practitioner:0",
        glaucomaDiagnosis: "pacg",
        visits: [{ effectiveDateTime: "2026-03-01", od: { iopMmHg: 42 } }],
      },
    },
    {
      name: "maximum 64 chronological visits",
      spec: {
        patient: { family: "Longitudinal", given: ["Max"] },
        visits: Array.from({ length: 64 }, (_, i) => {
          const d = new Date(Date.UTC(2020, 0, 1 + i * 30));
          const date = d.toISOString().slice(0, 10);
          return {
            effectiveDateTime: date,
            od: { iopMmHg: 16 + (i % 5) * 0.5, tonometryMethod: "goldmann" as const, vaCorrectedLogMar: 0 },
            os: { iopMmHg: 15.5 + (i % 4) * 0.5, tonometryMethod: "goldmann" as const, vaCorrectedLogMar: 0 },
          };
        }),
      },
    },
  ];

  for (const tc of edgeSpecs) {
    test(tc.name, async () => {
      const card = buildEyeExamCard(tc.spec);
      const rt = await roundTripCard(card);
      const raw = await decodeWire(rt.wireBytes);
      expect(raw.status).toBe(ST.OK);
      expect(raw.text).toBe(JSON.stringify(card));
      const reEnc = await encodeJson(raw.text);
      expect(reEnc.status).toBe(ST.OK);
      expect(reEnc.bytes).toEqual(rt.wireBytes);
    });
  }

  test("unordered Bundle entries with urn:uuid fullUrls & Z offset normalize canonically and round-trip bit-for-bit", async () => {
    const canonical = buildEyeExamCard({
      patient: { family: "Shuffled", given: ["Ada"] },
      practitioners: [{ name: "Dr. Exam, MD" }, { name: "Dr. Rx, OD" }],
      examPerformer: "practitioner:0",
      visits: [
        { effectiveDateTime: "2026-01-10T08:00:00+00:00", od: { iopMmHg: 15 } },
        { effectiveDateTime: "2026-02-10T08:00:00+00:00", od: { iopMmHg: 14.5 } },
      ],
      prescriptions: [
        {
          dateWritten: "2026-02-10",
          prescriberIndex: 1,
          pdMm: 64,
          lensSpecifications: [{ product: "lens", eye: "right", sphere: -1.5 }],
        },
      ],
    });
    const canonEnc = await encodeCard(canonical);
    expect(canonEnc.status).toBe(ST.OK);

    // Shuffle entry order, replace `resource:N` with `urn:uuid:...`, use `Z` for `+00:00`, omit `meta.profile`
    const shuffled = structuredClone(canonical) as any;
    const urlMap = new Map<string, string>();
    shuffled.bundle.entry.forEach((e: any, i: number) => {
      const u = `urn:uuid:00000000-0000-4000-8000-${String(i).padStart(12, "0")}`;
      urlMap.set(e.fullUrl, u);
      e.fullUrl = u;
      delete e.resource.meta;
      delete e.resource.id;
      if (typeof e.resource.effectiveDateTime === "string") {
        e.resource.effectiveDateTime = e.resource.effectiveDateTime.replace("+00:00", "Z");
      }
    });
    const rewriteRefs = (obj: any) => {
      if (!obj || typeof obj !== "object") return;
      if (typeof obj.reference === "string" && urlMap.has(obj.reference)) {
        obj.reference = urlMap.get(obj.reference);
      }
      for (const v of Object.values(obj)) rewriteRefs(v);
    };
    rewriteRefs(shuffled.bundle);
    // Preserve Bundle.meta.profile so v3 stays in closed-profile canonicalization mode
    shuffled.bundle.entry.reverse();

    const shufEnc = await encodeCard(shuffled);
    expect(shufEnc.status).toBe(ST.OK);
    expect(shufEnc.bytes).toEqual(canonEnc.bytes);
  });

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

  test("JSON unicode escapes (\\uXXXX and surrogate pairs) round-trip cleanly", async () => {
    const base = buildEyeExamCard({
      patient: { family: "PLACEHOLDER_FAM" },
      visits: [{ effectiveDateTime: "2026-04-10", od: { iopMmHg: 15 }, note: "PLACEHOLDER_NOTE" }],
    });
    const escaped = JSON.stringify(base)
      .replace("PLACEHOLDER_FAM", "caf\\u00e9")
      .replace("PLACEHOLDER_NOTE", "\\ud83d\\udc41 ok");
    const enc = await encodeJson(escaped);
    expect(enc.status).toBe(ST.OK);
    const dec = await decodeWire(enc.bytes);
    expect(dec.status).toBe(ST.OK);
    const parsed = JSON.parse(dec.text) as Shc2EyeExamCardContents;
    expect((parsed.bundle.entry[0]!.resource as any).name[0].family).toBe("café");
    const obsEntry = parsed.bundle.entry.find((e) => e.resource.resourceType === "Observation")!;
    expect((obsEntry.resource as any).note[0].text).toBe("👁 ok");
  });
});

describe("v3 open-world zero-coercion lossless round-trip & link-only { shlink }", () => {
  test("arbitrary open-world ophthalmic FHIR Bundle (urn:uuid, Procedure, DiagnosticReport, Patient.telecom, custom extensions) round-trips 100% losslessly with zero coercion", async () => {
    const openWorldBundle = {
      resourceType: "Bundle",
      id: "eyecare-open-world-1",
      meta: {
        profile: ["http://hl7.org/fhir/uv/eyecare/StructureDefinition/eyecare-bundle"],
        tag: [{ system: "https://clinic.example.org/tags", code: "comprehensive-exam" }],
      },
      type: "collection",
      timestamp: "2026-04-12T15:30:00Z",
      entry: [
        {
          fullUrl: "urn:uuid:11111111-2222-4333-8444-555555555555",
          resource: {
            resourceType: "Patient",
            id: "pat-open-1",
            name: [{ family: "Vance", given: ["Eleanor"] }],
            telecom: [{ system: "email", value: "eleanor.vance@example.org" }],
            birthDate: "1968-11-04",
            _birthDate: {
              extension: [{ url: "https://clinic.example.org/ext/verified", valueBoolean: true }],
            },
          },
        },
        {
          fullUrl: "urn:uuid:22222222-3333-4444-8555-666666666666",
          resource: {
            resourceType: "DiagnosticReport",
            id: "oct-rnfl-report",
            status: "final",
            code: {
              coding: [{ system: "http://loinc.org", code: "57108-3", display: "Macular OCT" }],
            },
            subject: { reference: "urn:uuid:11111111-2222-4333-8444-555555555555" },
            effectiveDateTime: "2026-04-12",
            conclusion: "Mild superior-temporal RNFL thinning OD; stable OS.",
          },
        },
        {
          fullUrl: "urn:uuid:33333333-4444-4555-8666-777777777777",
          resource: {
            resourceType: "Procedure",
            id: "slt-laser-od",
            status: "completed",
            code: {
              coding: [{ system: "http://snomed.info/sct", code: "426466003", display: "Selective laser trabeculoplasty" }],
            },
            subject: { reference: "urn:uuid:11111111-2222-4333-8444-555555555555" },
            performedDateTime: "2025-10-02",
          },
        },
      ],
    };

    const inputJson = JSON.stringify({ bundle: openWorldBundle });
    const enc = await encodeJson(inputJson);
    expect(enc.status).toBe(ST.OK);
    const dec = await decodeWire(enc.bytes);
    expect(dec.status).toBe(ST.OK);
    const decoded = JSON.parse(dec.text);
    expect(decoded.bundle).toEqual(openWorldBundle);

    // Bit-for-bit idempotence
    const reEnc = await encodeJson(dec.text);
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
            name: [{ family: "Lin", given: ["Mei"] }],
          },
        },
        {
          fullUrl: "urn:uuid:bbbbbbbb-cccc-4ddd-8eee-ffffffffffff",
          resource: {
            resourceType: "AllergyIntolerance",
            id: "allergy-1",
            code: { text: "Sulfonamide ophthalmic drops" },
            patient: { reference: "urn:uuid:aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee" },
          },
        },
      ],
    };
    const enc = await encodeJson(JSON.stringify({ bundle: noMetaBundle }));
    expect(enc.status).toBe(ST.OK);
    const dec = await decodeWire(enc.bytes);
    expect(dec.status).toBe(ST.OK);
    const decoded = JSON.parse(dec.text);
    expect(decoded.bundle).toEqual(noMetaBundle);
    expect(decoded.bundle.meta).toBeUndefined();
  });

  test("link-only { shlink } card round-trips cleanly and idempotently", async () => {
    const linkOnly = {
      shlink: {
        url: "https://eyecare.example.org/shl/oct-archive",
        key: "dGhpcy1pcy1hLTMyLWJ5dGUtZ2xhdWNvbWEta2V5MDA",
        exp: 1802000000,
        flag: "L",
        label: "OCT & Visual Field Archive",
      },
    };
    const enc = await encodeJson(JSON.stringify(linkOnly));
    expect(enc.status).toBe(ST.OK);
    const dec = await decodeWire(enc.bytes);
    expect(dec.status).toBe(ST.OK);
    const parsed = JSON.parse(dec.text);
    expect(parsed.bundle).toBeUndefined();
    expect(parsed.shlink).toEqual(linkOnly.shlink);

    const reEnc = await encodeJson(dec.text);
    expect(reEnc.status).toBe(ST.OK);
    expect(reEnc.bytes).toEqual(enc.bytes);
  });
});

describe("malformed / corrupted / truncated / bit-flip / fuzz wire inputs (0 WASM traps)", () => {
  test("empty input and schemaless+templates (0x10) return MALFORMED; reserved entropy (0x0d) and R6 (0x03) return UNSUPPORTED", async () => {
    expect((await decodeWire(new Uint8Array(0))).status).toBe(ST.MALFORMED);
    expect((await decodeWire(new Uint8Array([0x10, 0x00]))).status).toBe(ST.MALFORMED);
    expect((await decodeWire(new Uint8Array([0x0d, 0x00]))).status).toBe(ST.UNSUPPORTED);
    expect((await decodeWire(new Uint8Array([0x03, 0x00]))).status).toBe(ST.UNSUPPORTED);
  });

  test("sampled truncated prefixes of showcase samples reject cleanly without trapping", async () => {
    for (const id of ["minimal-screening", "glasses-and-contacts-rx"]) {
      const sample = SAMPLES.find((s) => s.id === id)!;
      const wire = (await encodeCard(sample.card)).bytes;
      const step = Math.max(1, Math.floor(wire.length / 25));
      for (let len = 0; len < wire.length; len += step) {
        expect((await decodeWire(wire.subarray(0, len))).status).not.toBe(ST.OK);
      }
    }
  }, 180_000);

  test("extra trailing byte after valid v3 wire stream returns MALFORMED", async () => {
    const minimal = buildEyeExamCard({
      patient: {},
      visits: [{ effectiveDateTime: "2026-01-01", od: { iopMmHg: 15 } }],
    });
    const wire = (await encodeCard(minimal)).bytes;

    const extended = new Uint8Array(wire.length + 1);
    extended.set(wire);
    extended[wire.length] = 0xaa;
    expect((await decodeWire(extended)).status).toBe(ST.MALFORMED);
  });

  test(
    "single-bit flips across showcase samples never trap",
    async () => {
      for (const id of ["minimal-screening", "glasses-and-contacts-rx"]) {
        const sample = SAMPLES.find((s) => s.id === id)!;
        const wire = (await encodeCard(sample.card)).bytes;
        const step = Math.max(1, Math.floor(wire.length / 20));
        for (let byteIdx = 0; byteIdx < wire.length; byteIdx += step) {
          for (let bit = 0; bit < 8; bit++) {
            const flipped = wire.slice();
            flipped[byteIdx] ^= 1 << bit;
            const res = await decodeWire(flipped);
            expect([ST.OK, ST.MALFORMED, ST.UNSUPPORTED, ST.LIMIT]).toContain(res.status);
          }
        }
      }
    },
    15_000,
  );

  test("150 deterministic pseudo-random fuzz inputs never trap", async () => {
    let seed = 0x7e41_c92b;
    const nextByte = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return (seed >>> 24) & 0xff;
    };
    for (let i = 0; i < 150; i++) {
      const len = nextByte() % 160;
      const bytes = new Uint8Array(len);
      for (let j = 0; j < len; j++) bytes[j] = nextByte();
      const res = await decodeWire(bytes);
      expect([ST.OK, ST.MALFORMED, ST.UNSUPPORTED, ST.LIMIT]).toContain(res.status);
    }
  }, 180_000);

  test("runCodec throws CodecError(MALFORMED/UNSUPPORTED) on bad wire inputs without trapping", async () => {
    await expect(runCodec(mod, new Uint8Array([0x0d, 0x00]))).rejects.toMatchObject({
      status: "UNSUPPORTED",
    } satisfies Partial<CodecError>);
    await expect(runCodec(mod, new Uint8Array([0x10, 0x00]))).rejects.toMatchObject({
      status: "MALFORMED",
    } satisfies Partial<CodecError>);
  });
});

describe("shc_encode strict Full FHIR Lockdown validation", () => {
  const baseCard = buildEyeExamCard({
    patient: { family: "Doe" },
    visits: [{ effectiveDateTime: "2026-04-10T09:00:00-05:00", od: { iopMmHg: 15, vaCorrectedLogMar: 0 } }],
    prescriptions: [
      {
        dateWritten: "2026-04-10",
        expires: "2028-04-10",
        lensSpecifications: [{ product: "lens", eye: "right", sphere: -2 }],
      },
    ],
  });

  const mutate = (fn: (c: any) => void): string => {
    const c = structuredClone(baseCard) as any;
    fn(c);
    return JSON.stringify(c);
  };

  const badJsons: [string, string][] = [
    ["bare Bundle without { bundle } envelope", JSON.stringify(baseCard.bundle)],
    ["empty object {}", "{}"],
    ["unknown top-level key", JSON.stringify({ ...baseCard, extra: 1 })],
    ["duplicate JSON key", '{"bundle":null,"bundle":null}'],
    ["Bundle.identifier (closed out)", mutate((c) => { c.bundle.identifier = { value: "x" }; })],
    ["Bundle.timestamp (closed out)", mutate((c) => { c.bundle.timestamp = "2026-04-10T00:00:00Z"; })],
    ["Bundle.meta.tag (forbidden)", mutate((c) => { c.bundle.meta.tag = [{ system: "https://example.org", code: "x" }]; })],
    ["Patient with contained resource", mutate((c) => { c.bundle.entry[0].resource.contained = [{ resourceType: "Organization", id: "o1" }]; })],
    ["Patient with primitive extension _birthDate", mutate((c) => { c.bundle.entry[0].resource._birthDate = { extension: [{ url: "http://hl7.org/fhir/StructureDefinition/data-absent-reason", valueCode: "unknown" }] }; })],
    ["Patient with closed-out telecom", mutate((c) => { c.bundle.entry[0].resource.telecom = [{ system: "phone", value: "555" }]; })],
    ["2nd Patient in Bundle", mutate((c) => { c.bundle.entry.push({ fullUrl: "resource:99", resource: { resourceType: "Patient", id: "99" } }); })],
    ["Observation status entered-in-error", mutate((c) => { c.bundle.entry[2].resource.status = "entered-in-error"; })],
    ["IOP below min (2.9 mmHg)", mutate((c) => { c.bundle.entry[2].resource.valueQuantity.value = 2.9; })],
    ["IOP above max (80.1 mmHg)", mutate((c) => { c.bundle.entry[2].resource.valueQuantity.value = 80.1; })],
    ["IOP excess precision (15.05 mmHg)", mutate((c) => { c.bundle.entry[2].resource.valueQuantity.value = 15.05; })],
    ["IOP wrong UCUM code", mutate((c) => { c.bundle.entry[2].resource.valueQuantity.code = "cm"; })],
    ["Visit timestamp without timezone offset", mutate((c) => { c.bundle.entry[2].resource.effectiveDateTime = "2026-04-10T09:00:00"; })],
    ["Visit timestamp with -00:00", mutate((c) => { c.bundle.entry[2].resource.effectiveDateTime = "2026-04-10T09:00:00-00:00"; })],
    ["Visit timestamp with non-15-min offset +05:10", mutate((c) => { c.bundle.entry[2].resource.effectiveDateTime = "2026-04-10T09:00:00+05:10"; })],
    ["Forged derived Snellen string on VA Observation", mutate((c) => { c.bundle.entry[3].resource.component[0].valueString = "20/40"; })],
    ["Missing 1..1 VisionPrescription.prescriber", mutate((c) => { delete c.bundle.entry[4].resource.prescriber; })],
    ["Non-existent hl7.org visionprescription-expirationDate extension", mutate((c) => { c.bundle.entry[4].resource.extension[0].url = "http://hl7.org/fhir/StructureDefinition/visionprescription-expirationDate"; })],
    ["VisionPrescription sphere not multiple of 0.25 (-2.1)", mutate((c) => { c.bundle.entry[4].resource.lensSpecification[0].sphere = -2.1; })],
    ["VisionPrescription created != dateWritten", mutate((c) => { c.bundle.entry[4].resource.created = "2026-04-09"; })],
    ["VisionPrescription expires == dateWritten (offset 0)", mutate((c) => { c.bundle.entry[4].resource.extension[0].valueDate = "2026-04-10"; })],
    ["Dangling subject reference", mutate((c) => { c.bundle.entry[2].resource.subject.reference = "resource:99"; })],
    ["Unreferenced orphan Practitioner", mutate((c) => { c.bundle.entry.push({ fullUrl: "resource:99", resource: { resourceType: "Practitioner", id: "99", name: [{ text: "Dr. Orphan" }] } }); })],
    ["Unsupported AllergyIntolerance entry", mutate((c) => { c.bundle.entry.push({ fullUrl: "resource:99", resource: { resourceType: "AllergyIntolerance", id: "99", patient: { reference: "resource:0" } } }); })],
    ["Scientific notation in number (1.5e1)", JSON.stringify(baseCard).replace('"value":15,', '"value":1.5e1,')],
    ["Negative zero (-0)", JSON.stringify(baseCard).replace('"value":0,', '"value":-0,')],
  ];

  for (const [label, json] of badJsons) {
    test(`rejects ${label}`, async () => {
      const res = await encodeJson(json);
      expect(res.status, `expected non-zero status for ${label}`).not.toBe(ST.OK);
    });
  }
});

describe("checked test vectors (codecs/eye-exam/vectors/*.json)", () => {
  for (const file of ["minimal-screening.json", "glasses-and-contacts-rx.json"]) {
    test(`vector ${file} matches shc_encode, cardHex, qrText, and shc_decode`, async () => {
      const vec = JSON.parse(readFileSync(new URL(`./vectors/${file}`, import.meta.url), "utf8"));
      const enc = await encodeCard(vec.model);
      expect(enc.status).toBe(ST.OK);
      expect(hex(enc.bytes)).toBe(vec.inputHex);

      const card = pack({ codec: { sha256: hash }, input: enc.bytes });
      expect(hex(card)).toBe(vec.cardHex);
      expect(cardBytesFromText(vec.qrText)).toEqual(card);
      expect(parseEnvelope(card).auth.kind).toBe(vec.expectedAuthKind);

      const decoded = await runCodec(mod, hexToBytes(vec.inputHex));
      expect(decoded.bundle.entry.length).toBe(vec.expectedEntries);
      expect(decoded.bundle).toEqual(vec.expectedBundle);
    });
  }

  test("vectors/poag-and-negative.json: positive + 5 negative vectors", async () => {
    const file = JSON.parse(
      readFileSync(new URL("./vectors/poag-and-negative.json", import.meta.url), "utf8"),
    );
    for (const vec of file.vectors) {
      if (vec.expectedStatus === "OK") {
        const enc = await encodeCard(vec.model);
        expect(enc.status).toBe(ST.OK);
        expect(hex(enc.bytes)).toBe(vec.inputHex);
        const decoded = await runCodec(mod, hexToBytes(vec.inputHex));
        expect(decoded.bundle.entry.length).toBe(vec.expectedEntries);
        expect(decoded.bundle).toEqual(vec.expectedBundle);
        expect(decoded.shlink).toEqual(vec.expectedShlink);
      } else {
        const res = await decodeWire(hexToBytes(vec.inputHex));
        expect(res.status).toBe(ST[vec.expectedStatus as keyof typeof ST]);
      }
    }
  });
});

describe("sender-side FHIR-native budget steps (codecs/eye-exam/budget.ts)", () => {
  test("budget steps reduce wire size, remain strictly valid in eye-exam.wasm, and sort unsorted visits chronologically before slicing", async () => {
    const poag = SAMPLES.find((s) => s.id === "poag-glaucoma-3yr")!.card;
    const rxOnly = SAMPLES.find((s) => s.id === "glasses-and-contacts-rx")!.card;

    const origWire = (await encodeCard(poag)).bytes;
    let cur = poag;
    for (const step of BUDGET_STEPS) {
      const r1 = step.apply(cur);
      expect(r1.changed).toBe(true);
      const r2 = step.apply(r1.model);
      expect(r2.changed).toBe(false); // idempotent
      const enc = await encodeCard(r1.model);
      expect(enc.status, `step ${step.id} produced invalid Bundle: ${enc.text}`).toBe(ST.OK);
      cur = r1.model;
    }
    const finalWire = (await encodeCard(cur)).bytes;
    expect(finalWire.length).toBeLessThan(origWire.length);

    // Pure Rx pruning drops older prescription + its paired PD
    const rxStep = BUDGET_STEPS.find((s) => s.id === "keep-latest-visit-and-rx")!;
    const rxPruned = rxStep.apply(rxOnly);
    expect(rxPruned.changed).toBe(true);
    expect(
      rxPruned.model.bundle.entry.filter((e) => e.resource.resourceType === "VisionPrescription"),
    ).toHaveLength(1);
    expect((await encodeCard(rxPruned.model)).status).toBe(ST.OK);

    // Track 1C: unsorted visit Observations are sorted chronologically before slicing last 3 or latest
    const visitDatesOf = (c: Shc2EyeExamCardContents) =>
      [
        ...new Set(
          c.bundle.entry
            .filter(
              (e) =>
                e.resource.resourceType === "Observation" &&
                typeof e.resource.effectiveDateTime === "string" &&
                e.resource.bodySite !== undefined,
            )
            .map((e) => (e.resource as any).effectiveDateTime as string),
        ),
      ].sort();
    const expectedChron = visitDatesOf(poag);
    const reversed = structuredClone(poag);
    reversed.bundle.entry.reverse();

    const last3 = BUDGET_STEPS.find((s) => s.id === "keep-last-3-visits")!.apply(reversed);
    expect(last3.changed).toBe(true);
    expect(visitDatesOf(last3.model)).toEqual(expectedChron.slice(-3));

    const latest = rxStep.apply(reversed);
    expect(latest.changed).toBe(true);
    expect(visitDatesOf(latest.model)).toEqual(expectedChron.slice(-1));
  }, 180_000);
});

describe("documentation hygiene", () => {
  test("README.md, FORMAT.md, MAPPING.md, and model.d.ts contain zero retired terms and zero host paths", () => {
    for (const file of ["README.md", "FORMAT.md", "MAPPING.md", "model.d.ts"]) {
      const text = readFileSync(new URL(`./${file}`, import.meta.url), "utf8");
      expect(checkSpecRetiredTerms(text)).toEqual([]);
      expect(text).not.toContain("/home/");
      expect(text).not.toContain("/Users/");
    }
  });
});
