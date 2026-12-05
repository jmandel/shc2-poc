import { describe, expect, test } from "bun:test";
import { deflateRawSync } from "node:zlib";
import { auditWasm } from "../../src/wasm-audit.ts";
import { hex, runCodec, sha256 } from "../../src/host.ts";
import { pack, parse } from "../../src/card.ts";
import { toQr } from "../../src/transport.ts";
import { decodePayload, encodeModel, getCodecInfo, loadModule, loadWasmBytes, ST } from "./codec-host.ts";
import { absent, edqm, loinc, modelFromBundle, snomed } from "./model.ts";
import type { IpsSummaryModel } from "./model.d.ts";
import { SAMPLES } from "./samples.ts";

const wasmBytes = await loadWasmBytes();
const wasmMod = await loadModule();
const wasmHash = await sha256(wasmBytes);

/** Normalize model for comparison after canonical display hydration. */
function stripCanonicalDisplays(m: IpsSummaryModel): any {
  const clone = JSON.parse(JSON.stringify(m));
  const cleanCc = (cc: any) => {
    if (!cc) return;
    if (Array.isArray(cc.coding)) {
      for (const c of cc.coding) delete c.display;
    }
  };
  for (const p of clone.problems ?? []) cleanCc(p.code);
  for (const a of clone.allergies ?? []) {
    cleanCc(a.code);
    cleanCc(a.reaction);
  }
  for (const med of clone.medications ?? []) {
    cleanCc(med.code);
    cleanCc(med.route);
    cleanCc(med.doseForm);
    if (!med.status) med.status = "active";
  }
  for (const im of clone.immunizations ?? []) {
    cleanCc(im.vaccine);
    if (!im.status) im.status = "completed";
  }
  for (const pr of clone.procedures ?? []) {
    cleanCc(pr.code);
    if (!pr.status) pr.status = "completed";
  }
  for (const r of clone.results ?? []) {
    cleanCc(r.code);
    cleanCc(r.valueCodeableConcept);
  }
  for (const d of clone.devices ?? []) {
    cleanCc(d.code);
    if (!d.status) d.status = "active";
  }
  return clone;
}

describe("ips-summary WASM codec ABI & security audit", () => {
  test("passes auditWasm with 0 violations, 0 imports, 512 max memory pages, and exports shc_info()", () => {
    const audit = auditWasm(wasmBytes);
    expect(audit.violations).toEqual([]);
    expect(WebAssembly.Module.imports(wasmMod)).toEqual([]);
    const exports = WebAssembly.Module.exports(wasmMod).map((e) => e.name).sort();
    expect(exports).toEqual(["memory", "shc_alloc", "shc_decode", "shc_encode", "shc_info"]);
    expect(audit.memoryMaxPages).toBe(512);

    const info = getCodecInfo(wasmMod);
    expect(info).toEqual({
      abi: "0.2",
      name: "ips-summary",
      version: "0.2.0",
      fhirVersion: "4.0.1",
      bundleType: "document",
      canonical: true,
      hasEncode: true,
      maxMemoryPages: 512,
    });
  });

  test("round-trips all 4 clinical showcase samples losslessly with hydrated SNOMED/LOINC/EDQM displays", async () => {
    const rows: any[] = [];

    for (const s of SAMPLES) {
      const enc = encodeModel(wasmMod, s.model);
      expect(enc.status).toBe(ST.OK);
      expect(enc.bytes.length).toBeGreaterThan(10);
      expect(enc.bytes.length).toBeLessThanOrEqual(4096);

      // Run through official host runCodec()
      const hostRes = await runCodec(wasmBytes, enc.bytes);
      const bundle = hostRes.bundle;
      expect(bundle.resourceType).toBe("Bundle");
      expect(bundle.type).toBe("document");
      expect(bundle.entry[0].fullUrl).toBe("resource:0");
      expect(bundle.entry[0].resource.resourceType).toBe("Composition");
      expect(bundle.entry[0].resource.type.coding[0].code).toBe("60591-5");
      expect(bundle.entry[0].resource.title).toBe("International Patient Summary");
      expect(bundle.entry[0].resource.subject.reference).toBe("resource:1");
      expect(bundle.entry[0].resource.author[0].reference).toBe("resource:2");

      // D5: Verify EVERY entry fullUrl is sequential resource:N and EVERY internal reference resolves to resource:N
      const urls = new Set<string>();
      for (let idx = 0; idx < bundle.entry.length; idx++) {
        const fu = bundle.entry[idx].fullUrl;
        expect(fu).toBe(`resource:${idx}`);
        urls.add(fu);
      }
      const comp = bundle.entry[0].resource;
      expect(urls.has(comp.subject.reference)).toBe(true);
      expect(urls.has(comp.author[0].reference)).toBe(true);
      expect(urls.has(comp.custodian.reference)).toBe(true);

      const walkRefs = (node: unknown) => {
        if (!node || typeof node !== "object") return;
        if (Array.isArray(node)) {
          for (const item of node) walkRefs(item);
          return;
        }
        const obj = node as Record<string, unknown>;
        if (typeof obj.reference === "string") {
          const ref = obj.reference;
          if (!ref.startsWith("#")) {
            expect(ref).toMatch(/^resource:\d+$/);
            expect(urls.has(ref)).toBe(true);
          }
        }
        for (const v of Object.values(obj)) walkRefs(v);
      };
      walkRefs(bundle);

      for (const sec of comp.section) {
        for (const ref of sec.entry ?? []) {
          expect(ref.reference).toMatch(/^resource:\d+$/);
          expect(urls.has(ref.reference)).toBe(true);
        }
      }

      // Verify mandatory IPS sections exist
      const secCodes = comp.section.map((sec: any) => sec.code.coding[0].code);
      expect(secCodes).toContain("48765-2"); // Allergies
      expect(secCodes).toContain("10160-0"); // Medications
      expect(secCodes).toContain("11450-4"); // Problems

      // Verify empty mandatory sections carry "No known..." + nilknown emptyReason
      if (!s.model.allergies?.length) {
        const sec = comp.section.find((x: any) => x.code.coding[0].code === "48765-2");
        expect(sec.emptyReason.coding[0].code).toBe("nilknown");
        expect(sec.text.div).toContain("No known allergies");
      }

      // Verify every SNOMED / EDQM / LOINC coding received a non-empty official hydrated display!
      for (const e of bundle.entry) {
        const r = e.resource;
        const checkCc = (cc: any) => {
          if (!cc?.coding) return;
          for (const c of cc.coding) {
            expect(typeof c.display).toBe("string");
            expect(c.display.length).toBeGreaterThan(2);
          }
        };
        if (r.resourceType === "Condition") checkCc(r.code);
        if (r.resourceType === "AllergyIntolerance") {
          checkCc(r.code);
          checkCc(r.reaction?.[0]?.manifestation?.[0]);
        }
        if (r.resourceType === "MedicationStatement") {
          if (r.medicationCodeableConcept) checkCc(r.medicationCodeableConcept);
          if (r.contained?.[0]) {
            checkCc(r.contained[0].code);
            checkCc(r.contained[0].form);
          }
          checkCc(r.dosage?.[0]?.route);
        }
        if (r.resourceType === "Immunization") checkCc(r.vaccineCode);
        if (r.resourceType === "Procedure") checkCc(r.code);
        if (r.resourceType === "Observation") {
          checkCc(r.code);
          checkCc(r.valueCodeableConcept);
        }
        if (r.resourceType === "Device") checkCc(r.type);
      }

      // 100% lossless model round-trip
      const recovered = modelFromBundle(bundle);
      expect(stripCanonicalDisplays(recovered)).toEqual(stripCanonicalDisplays(s.model));

      // Strict canonical re-encode check: re-encoding hydrated model gives identical bytes!
      const reEnc = encodeModel(wasmMod, recovered);
      expect(reEnc.status).toBe(ST.OK);
      expect(reEnc.bytes).toEqual(enc.bytes);

      // Pack as SHA-256 content-addressed card (0x00 || sha256(wasm) || payload || check2)
      const card = pack({ codec: { sha256: wasmHash }, input: enc.bytes });
      const parsed = parse(card);
      expect("sha256" in parsed.codec && hex(parsed.codec.sha256)).toBe(hex(wasmHash));
      expect(parsed.input).toEqual(enc.bytes);

      const qr = toQr(card, { ecLevel: "L", maxVersion: 40 });
      const fhirBytes = hostRes.outputBytes;
      const deflateBytes = deflateRawSync(new TextEncoder().encode(JSON.stringify(bundle)), { level: 9 }).length;

      rows.push({
        sample: s.id,
        resources: bundle.entry.length,
        fhirB: fhirBytes,
        deflateB: deflateBytes,
        payloadB: enc.bytes.length,
        cardB: card.length,
        qrVer: `V${qr.version}-L`,
        vsFhir: `${(fhirBytes / card.length).toFixed(1)}x`,
        vsDeflate: `${(deflateBytes / card.length).toFixed(1)}x`,
        decodeMs: `${hostRes.milliseconds.toFixed(2)}ms`,
      });
    }

    console.log(`\n=== ips-summary.wasm (${wasmBytes.length.toLocaleString()} B, sha256=${hex(wasmHash).slice(0, 16)}...) ===`);
    console.table(rows);

    // Sanity check compression claims: complex-multimorbid should achieve massive compression!
    const complexRow = rows.find((r) => r.sample === "complex-multimorbid")!;
    expect(complexRow.cardB).toBeLessThan(400);
    expect(complexRow.fhirB / complexRow.cardB).toBeGreaterThan(80);
  });

  test("round-trips escape concepts, custom displays, text-only CodeableConcepts, multi-codings, and Unicode", async () => {
    const customModel: IpsSummaryModel = {
      patient: {
        family: "Sørensen-Müller",
        given: ["Åsa", "M."],
        birthDate: "1984-02-29",
        gender: "female",
        identifier: "SE-19840229-0001",
      },
      author: {
        name: "Klinikum Zürich & Co.",
        country: "CH",
      },
      date: "2026-06-15T14:30:00Z",
      problems: [
        // Outside-table ICD-10-CM code
        {
          code: {
            coding: [{ system: "http://hl7.org/fhir/sid/icd-10-cm", code: "E11.65", display: "Type 2 diabetes with hyperglycemia" }],
            text: "Uncontrolled T2DM",
          },
          clinicalStatus: "active",
          verificationStatus: "provisional",
          onset: "2025-12",
        },
        // Text-only CodeableConcept
        {
          code: { text: "Recurrent altitude headache" },
          clinicalStatus: "inactive",
        },
        // Embedded SNOMED concept WITH custom display + text
        {
          code: {
            coding: [{ system: "http://snomed.info/sct", code: "44054006", display: "Custom T2DM label" }],
            text: "Diabetes Type II",
          },
          clinicalStatus: "remission",
        },
        // Multi-coding CodeableConcept
        {
          code: {
            coding: [
              { system: "http://snomed.info/sct", code: "59621000", display: "Essential hypertension" },
              { system: "http://hl7.org/fhir/sid/icd-10", code: "I10", display: "Essential (primary) hypertension" },
            ],
          },
        },
      ],
      allergies: [
        {
          code: { text: "Unknown topical cream" },
          clinicalStatus: "active",
          category: "biologic",
          criticality: "unable-to-assess",
          reaction: { text: "Localized redness" },
          severity: "mild",
        },
      ],
      medications: [
        {
          code: {
            coding: [{ system: "http://www.nlm.nih.gov/research/umls/rxnorm", code: "860975", display: "Metformin 500 MG ER Tablet" }],
          },
          status: "intended",
          dose: { value: 12.5, unit: "custom-drops" },
          frequency: "every Tuesday & Thursday",
          note: "Take with food <evening>",
        },
      ],
      immunizations: [
        {
          vaccine: snomed("836377006"),
          date: "2025-10-01",
          status: "not-done",
          lotNumber: "LOT-2025-XYZ",
        },
      ],
      procedures: [
        {
          code: { coding: [{ system: "http://example.org/local-proc", code: "P-99", display: "Custom therapy" }] },
          date: "2026-01",
          status: "in-progress",
        },
      ],
      results: [
        { code: loinc("2345-7"), date: "2026-06-01", valueString: "Borderline elevated", interpretation: "A" },
        { code: loinc("2823-3"), date: "2026-06-01", valueQuantity: { value: -0.05, unit: "mmol/L" }, interpretation: "LL" },
      ],
      devices: [
        { code: { text: "Custom titanium hip implant" }, status: "completed", start: "2020" },
      ],
    };

    const enc = encodeModel(wasmMod, customModel);
    expect(enc.status).toBe(ST.OK);
    const dec = decodePayload(wasmMod, enc.bytes);
    expect(dec.status).toBe(ST.OK);
    const bundle = JSON.parse(dec.text);
    const recovered = modelFromBundle(bundle);

    // Exact match on custom displays, text-only, multi-coding, escape units/frequencies, Unicode, lotNumber, note!
    expect(recovered.patient).toEqual(customModel.patient);
    expect(recovered.author).toEqual(customModel.author);
    expect(recovered.date).toBe(customModel.date);
    expect(recovered.problems).toEqual(customModel.problems);
    expect(recovered.allergies).toEqual(customModel.allergies);
    expect(recovered.medications).toEqual(customModel.medications);
    expect(recovered.immunizations?.[0]?.lotNumber).toBe("LOT-2025-XYZ");
    expect(recovered.immunizations?.[0]?.status).toBe("not-done");
    expect(recovered.procedures).toEqual(customModel.procedures);
    expect(recovered.results?.[0]?.valueString).toBe("Borderline elevated");
    expect(recovered.results?.[1]?.valueQuantity).toEqual({ value: -0.05, unit: "mmol/L" });
    expect(recovered.devices).toEqual(customModel.devices);

    // Check embedded concept hit is much smaller than an escape concept (even with strpool Deflate32k)
    const hitModel: IpsSummaryModel = {
      patient: { family: "Doe", given: ["Jane"], birthDate: "1990-01-01", gender: "female" },
      author: { name: "Clinic" },
      date: "2026-06-15",
      problems: [{ code: snomed("44054006") }],
    };
    const escModel: IpsSummaryModel = {
      patient: { family: "Doe", given: ["Jane"], birthDate: "1990-01-01", gender: "female" },
      author: { name: "Clinic" },
      date: "2026-06-15",
      problems: [{ code: { coding: [{ system: "http://example.org/cs", code: "44054006", display: "Type 2 diabetes mellitus" }] } }],
    };
    const hitEnc = encodeModel(wasmMod, hitModel);
    const escEnc = encodeModel(wasmMod, escModel);
    expect(hitEnc.status).toBe(ST.OK);
    expect(escEnc.status).toBe(ST.OK);
    expect(escEnc.bytes.length - hitEnc.bytes.length).toBeGreaterThan(20);

    // Verify all 4 embedded systems hydrate official canonical displays (including IPS absent-unknown)
    const sysTest: IpsSummaryModel = {
      patient: { family: "Test", given: ["All"], birthDate: "1990-01-01", gender: "unknown" },
      author: { name: "Clinic" },
      date: "2026-06-15",
      allergies: [{ code: absent("no-known-allergies") }],
    };
    const sysEnc = encodeModel(wasmMod, sysTest);
    expect(sysEnc.status).toBe(ST.OK);
    const sysBundle = JSON.parse(decodePayload(wasmMod, sysEnc.bytes).text);
    const ai = sysBundle.entry.find((e: any) => e.resource.resourceType === "AllergyIntolerance").resource;
    expect(ai.code.coding[0].display).toBe("No known allergies");

    // Verify examples/*.model.json files match samples.ts
    for (const s of SAMPLES) {
      const fileUrl = new URL(`./examples/${s.id}.model.json`, import.meta.url);
      const fromDisk = await Bun.file(fileUrl).json();
      expect(fromDisk).toEqual(s.model);
    }
  });

  test("rejects malformed, truncated, corrupted, non-canonical, and random payloads cleanly with 0 WASM traps", () => {
    // Empty payload
    expect(decodePayload(wasmMod, new Uint8Array()).status).toBe(ST.MALFORMED);

    // Unsupported version nibble (version 2) & reserved strpool mode 3
    expect(decodePayload(wasmMod, new Uint8Array([0x20, 0x00, 0x00])).status).toBe(ST.UNSUPPORTED);
    expect(decodePayload(wasmMod, new Uint8Array([0x10, 0xc1, 0x00])).status).toBe(ST.UNSUPPORTED);

    // Unconsumed trailing string in strpool must be rejected as MALFORMED
    {
      const tiny = encodeModel(wasmMod, {
        patient: { family: "A", given: ["B"], birthDate: "1990-01-01", gender: "male" },
        author: { name: "C" },
        date: "2026-06-15",
      }).bytes;
      expect(tiny[1]! >> 6).toBe(0); // raw pool for tiny 6-byte pool ("A\0B\0C\0")
      const low6 = tiny[1]! & 0x3f;
      const withExtraStr = new Uint8Array(tiny.length + 2);
      withExtraStr[0] = tiny[0]!;
      withExtraStr[1] = low6 + 2;
      withExtraStr.set(tiny.subarray(2, 2 + low6), 2);
      withExtraStr[2 + low6] = 0x78; // 'x'
      withExtraStr[2 + low6 + 1] = 0x00;
      withExtraStr.set(tiny.subarray(2 + low6), 2 + low6 + 2);
      expect(decodePayload(wasmMod, withExtraStr).status).toBe(ST.MALFORMED);
    }

    // Every truncated prefix of healthy-minimal must fail cleanly
    const valid = encodeModel(wasmMod, SAMPLES[3]!.model).bytes;
    for (let len = 0; len < valid.length; len++) {
      const r = decodePayload(wasmMod, valid.subarray(0, len));
      expect(r.status).not.toBe(ST.OK);
    }

    // Trailing extra byte must fail cleanly
    const withTrail = new Uint8Array(valid.length + 1);
    withTrail.set(valid);
    expect(decodePayload(wasmMod, withTrail).status).toBe(ST.MALFORMED);

    // 200 deterministic pseudo-random fuzz inputs: 0 traps!
    let seed = 0x12345678;
    const nextByte = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return (seed >>> 24) & 0xff;
    };
    for (let t = 0; t < 200; t++) {
      const len = (t % 96) + 1;
      const buf = new Uint8Array(len);
      for (let i = 0; i < len; i++) buf[i] = nextByte();
      // Mix version 1 headers to exercise deep decoder paths
      if (t % 2 === 0) buf[0] = (0x10) | (buf[0]! & 0x0f);
      const r = decodePayload(wasmMod, buf);
      expect([ST.OK, ST.MALFORMED, ST.UNSUPPORTED, ST.LIMIT]).toContain(r.status);
    }

    // Malformed model JSON rejected cleanly by shc_encode
    expect(encodeModel(wasmMod, "{}").status).toBe(ST.MALFORMED);
    expect(encodeModel(wasmMod, "not json").status).toBe(ST.MALFORMED);
    expect(encodeModel(wasmMod, JSON.stringify({ ...SAMPLES[3]!.model, unknownField: 1 })).status).toBe(ST.MALFORMED);
  });
});
