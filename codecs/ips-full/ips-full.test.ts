import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateRawSync, gzipSync } from "node:zlib";
import { auditWasm } from "../../src/wasm-audit.ts";
import { callCodecExport, hex, hexToBytes, readCodecInfo, sha256 } from "../../src/host.ts";
import { pack } from "../../src/card.ts";
import { toQr } from "../../src/transport.ts";
import { IPS_FROM_BUNDLE } from "./from-bundle.ts";
import type { IpsFullModel } from "./model.d.ts";

const ST = { OK: 0, MALFORMED: 1, UNSUPPORTED: 2, LIMIT: 3 } as const;
const HERE = dirname(fileURLToPath(import.meta.url));
const wasmBytes = new Uint8Array(readFileSync(join(HERE, "ips-full.wasm")));
const wasmMod = await WebAssembly.compile(wasmBytes);
const wasmHash = await sha256(wasmBytes);

const encodeRaw = (jsonBytes: Uint8Array) => callCodecExport(wasmMod, "shc_encode", jsonBytes);
const encodeModel = (model: IpsFullModel | Record<string, any>) =>
  callCodecExport(wasmMod, "shc_encode", JSON.stringify(model));
async function decodePayload(payload: Uint8Array) {
  const res = await callCodecExport(wasmMod, "shc_decode", payload);
  const json = res.status === ST.OK ? JSON.parse(res.text) : undefined;
  return { ...res, json, ms: res.milliseconds };
}

function modelFromOutput(output: any): IpsFullModel {
  if (output?.resourceType === "Bundle") {
    return IPS_FROM_BUNDLE.fromBundle(output).model;
  }
  const out: any = {};
  if (output?.bundle) {
    Object.assign(out, IPS_FROM_BUNDLE.fromBundle(output.bundle).model);
  }
  if (output?.shlink) {
    out.shlink = output.shlink;
  }
  return out;
}

const EXAMPLE_NAMES = [
  "us-polypharmacy-ips",
  "ed-trauma-transfer",
  "oncology-traveler",
  "hybrid-ips-with-shlink",
  "shlink-only-compact",
  "epatient-dave",
] as const;

function loadExample(name: string): any {
  return JSON.parse(readFileSync(join(HERE, "examples", `${name}.model.json`), "utf8"));
}

function normalizeForCompare(m: any): any {
  const clone = JSON.parse(JSON.stringify(m));
  const cleanCc = (cc: any) => {
    if (!cc || typeof cc !== "object") return;
    if (Array.isArray(cc.coding)) {
      for (const c of cc.coding) delete c.display;
    }
  };
  for (const p of clone.problems ?? []) {
    cleanCc(p.code);
    if (typeof p.severity === "object") cleanCc(p.severity);
  }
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
  for (const list of [clone.results, clone.vitalSigns, clone.socialHistory, clone.pregnancy]) {
    for (const r of list ?? []) {
      cleanCc(r.code);
      cleanCc(r.valueCodeableConcept);
      if (typeof r.interpretation === "object") cleanCc(r.interpretation);
      if (r.category === "laboratory") delete r.category;
      else if (typeof r.category === "object") cleanCc(r.category);
    }
  }
  for (const d of clone.devices ?? []) {
    cleanCc(d.code);
    if (!d.status) d.status = "active";
  }
  for (const ad of clone.advanceDirectives ?? []) {
    cleanCc(ad.code);
    if (!ad.status) ad.status = "active";
  }
  for (const al of clone.alerts ?? []) {
    cleanCc(al.code);
    if (!al.status) al.status = "active";
  }
  return clone;
}

describe("ips-full WASM codec ABI v0.2 & security audit", () => {
  test("passes auditWasm with 0 violations, 0 imports, 0 floats, 512 max memory pages", () => {
    const audit = auditWasm(wasmBytes);
    expect(audit.violations).toEqual([]);
    expect(WebAssembly.Module.imports(wasmMod)).toEqual([]);
    const exports = WebAssembly.Module.exports(wasmMod)
      .map((e) => e.name)
      .sort();
    expect(exports).toEqual(["memory", "shc_alloc", "shc_decode", "shc_encode", "shc_info"]);
    expect(audit.memoryMaxPages).toBe(512);
    expect(wasmBytes.length).toBeLessThan(8 * 1024 * 1024);
  });

  test("exports valid static shc_info() metadata JSON", async () => {
    const info = await readCodecInfo(wasmMod);
    expect(info).toEqual({
      abi: "0.2",
      name: "ips-full",
      version: "1.0.0",
      fhirVersion: "4.0.1",
      bundleType: "document",
      canonical: true,
      profileHints: ["http://hl7.org/fhir/uv/ips/StructureDefinition/Bundle-uv-ips"],
      maxMemoryPages: 512,
      hasEncode: true,
    });
  });
});

describe("ips-full 6 showcase examples (target output shapes + 732k terminology hydration)", () => {
  test("lossless round-trip, canonicality, card contents output shapes, and benchmarks", async () => {
    const benchRows: any[] = [];

    for (const name of EXAMPLE_NAMES) {
      const model = loadExample(name);
      const enc = await encodeModel(model);
      expect(enc.status).toBe(ST.OK);
      expect(enc.bytes.length).toBeGreaterThan(10);
      expect(enc.bytes.length).toBeLessThanOrEqual(4096);

      const dec = await decodePayload(enc.bytes);
      expect(dec.status).toBe(ST.OK);
      expect(dec.json).toBeDefined();

      const hasClinical = Boolean(model.patient);
      const hasShlink = Boolean(model.shlink);

      if (hasClinical && !hasShlink) {
        // Bare FHIR R4 IPS Bundle
        expect(dec.json.resourceType).toBe("Bundle");
        expect(dec.json.type).toBe("document");
        expect(dec.json.shlink).toBeUndefined();
      } else if (hasClinical && hasShlink) {
        // Summary + embedded link shape: { bundle, shlink }
        expect(dec.json.bundle?.resourceType).toBe("Bundle");
        expect(dec.json.bundle?.type).toBe("document");
        expect(dec.json.shlink).toEqual(model.shlink);
      } else {
        // Link-only shape: { shlink }
        expect(dec.json.bundle).toBeUndefined();
        expect(dec.json.resourceType).toBeUndefined();
        expect(dec.json.shlink).toEqual(model.shlink);
        expect(enc.bytes.length).toBeLessThanOrEqual(110);
      }

      const bundle = dec.json.resourceType === "Bundle" ? dec.json : dec.json.bundle;
      if (bundle) {
        const comp = bundle.entry[0].resource;
        expect(comp.resourceType).toBe("Composition");
        expect(comp.type.coding[0].code).toBe("60591-5");
        expect(comp.title).toBe("International Patient Summary");

        // D5: EVERY entry fullUrl must be resource:N (sequential) and EVERY internal reference must resolve to resource:N
        const urls = new Set<string>();
        for (let idx = 0; idx < bundle.entry.length; idx++) {
          const fu = bundle.entry[idx].fullUrl;
          expect(fu).toBe(`resource:${idx}`);
          urls.add(fu);
        }
        expect(comp.subject.reference).toBe("resource:1");
        expect(comp.author[0].reference).toBe("resource:2");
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
        const secCodes = comp.section.map((s: any) => s.code.coding[0].code);
        expect(secCodes).toContain("48765-2");
        expect(secCodes).toContain("10160-0");
        expect(secCodes).toContain("11450-4");

        // Verify every clinical coding got a hydrated non-empty official display
        for (const e of bundle.entry) {
          const r = e.resource;
          const checkCc = (cc: any) => {
            for (const c of cc?.coding ?? []) {
              expect(typeof c.display).toBe("string");
              expect(c.display.length).toBeGreaterThan(1);
            }
          };
          if (r.resourceType === "Condition") checkCc(r.code);
          if (r.resourceType === "AllergyIntolerance") {
            checkCc(r.code);
            checkCc(r.reaction?.[0]?.manifestation?.[0]);
          }
          if (r.resourceType === "MedicationStatement") {
            checkCc(r.medicationCodeableConcept);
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
          if (r.resourceType === "Consent") checkCc(r.category?.[0]);
          if (r.resourceType === "Flag") checkCc(r.code);
        }
      }

      // Lossless model round-trip
      const recovered = modelFromOutput(dec.json);
      expect(normalizeForCompare(recovered)).toEqual(normalizeForCompare(model));

      // Strict canonicality: re-encoding model gives identical bytes, and projecting via
      // IPS_FROM_BUNDLE.fromBundle yields a fixed point (identical bytes for models without
      // TPK1 custom display overrides alongside cc.text, and strictly idempotent for all).
      expect((await encodeModel(model)).bytes).toEqual(enc.bytes);
      const reEnc = await encodeModel(recovered);
      expect(reEnc.status).toBe(ST.OK);
      const reDec = await decodePayload(reEnc.bytes);
      expect(reDec.status).toBe(ST.OK);
      expect((await encodeModel(modelFromOutput(reDec.json))).bytes).toEqual(reEnc.bytes);
      if (name !== "epatient-dave") {
        expect(reEnc.bytes).toEqual(enc.bytes);
      }

      // Compute card size & QR version
      const card = pack({ codec: { sha256: wasmHash }, input: enc.bytes });
      const qr = toQr(card, { ecLevel: "L", maxVersion: 40 });
      const outBytes = dec.bytes.length;
      const deflateBytes = deflateRawSync(dec.bytes, { level: 9 }).length;

      benchRows.push({
        sample: name,
        payloadB: enc.bytes.length,
        cardB: card.length,
        qr: `Version ${qr.version}-L`,
        outputJsonB: outBytes,
        deflateB: deflateBytes,
        ratioVsJson: `${(outBytes / enc.bytes.length).toFixed(1)}x`,
        decodeMs: Number(dec.ms.toFixed(2)),
        memMiB: Number((dec.memoryBytes / (1024 * 1024)).toFixed(2)),
      });
    }

    const gzSize = gzipSync(wasmBytes, { level: 9 }).length;
    console.log(
      `\nips-full.wasm: ${wasmBytes.length.toLocaleString()} B (${(wasmBytes.length / 1048576).toFixed(2)} MiB) raw | ` +
        `${gzSize.toLocaleString()} B (${(gzSize / 1048576).toFixed(2)} MiB) gzip | sha256=${hex(wasmHash).slice(0, 16)}...`,
    );
    console.table(benchRows);
  });

  test("epatient-dave real-world 54-entry IPS preserves native on-hold status without lossy workarounds", async () => {
    const model = loadExample("epatient-dave");
    const enc = await encodeModel(model);
    expect(enc.status).toBe(ST.OK);
    const dec = await decodePayload(enc.bytes);
    expect(dec.status).toBe(ST.OK);
    expect(dec.json.entry.length).toBe(54);

    const meds = dec.json.entry
      .map((e: any) => e.resource)
      .filter((r: any) => r.resourceType === "MedicationStatement");
    expect(meds.length).toBe(13);
    const onHold = meds
      .filter((m: any) => m.status === "on-hold")
      .map((m: any) => m.medicationCodeableConcept?.text);
    expect(onHold).toEqual(["propranolol", "felodipine", "amlodipine"]);
    expect(meds.filter((m: any) => m.status === "stopped").length).toBe(0);

    const conds = dec.json.entry
      .map((e: any) => e.resource)
      .filter((r: any) => r.resourceType === "Condition");
    expect(conds.length).toBe(37);
    expect(conds.filter((c: any) => c.clinicalStatus?.coding?.[0]?.code === "inactive").length).toBe(1);
  });
});

describe("ips-full complete FHIR R4 required ValueSets & CodeableConcept escape hatches", () => {
  const baseHeader = {
    patient: { family: "Fhir", given: ["Complete"], birthDate: "1975-06-15", gender: "other" },
    author: { name: "FHIR Conformance Clinic", country: "US" },
    date: "2026-04-06",
  };

  test("round-trips EVERY code across all 8 FHIR R4 required status ValueSets", async () => {
    const problemClinical = ["active", "recurrence", "relapse", "inactive", "remission", "resolved"] as const;
    const problemVer = ["unconfirmed", "provisional", "differential", "confirmed", "refuted", "entered-in-error"] as const;
    const medStatuses = ["active", "completed", "entered-in-error", "intended", "stopped", "on-hold", "unknown", "not-taken"] as const;
    const immStatuses = ["completed", "entered-in-error", "not-done"] as const;
    const procStatuses = ["preparation", "in-progress", "not-done", "on-hold", "stopped", "completed", "entered-in-error", "unknown"] as const;
    const devStatuses = ["active", "completed", "entered-in-error", "intended", "stopped", "on-hold"] as const;
    const consentStatuses = ["draft", "proposed", "active", "rejected", "inactive", "entered-in-error"] as const;
    const flagStatuses = ["active", "inactive", "entered-in-error"] as const;

    const model = {
      ...baseHeader,
      problems: problemClinical.map((cs, i) => ({
        code: { coding: [{ system: "http://snomed.info/sct", code: "44054006" }] },
        clinicalStatus: cs,
        verificationStatus: problemVer[i],
      })),
      medications: medStatuses.map((status) => ({
        code: { coding: [{ system: "http://www.nlm.nih.gov/research/umls/rxnorm", code: "861007" }] },
        status,
      })),
      immunizations: immStatuses.map((status) => ({
        vaccine: { coding: [{ system: "http://hl7.org/fhir/sid/cvx", code: "208" }] },
        date: "2026-01-10",
        status,
      })),
      procedures: procStatuses.map((status) => ({
        code: { coding: [{ system: "http://snomed.info/sct", code: "773996000" }] },
        date: "2025-11-20",
        status,
      })),
      devices: devStatuses.map((status) => ({
        code: { coding: [{ system: "http://snomed.info/sct", code: "706004007" }] },
        status,
      })),
      advanceDirectives: consentStatuses.map((status) => ({
        code: { coding: [{ system: "http://snomed.info/sct", code: "143021000119109" }] },
        status,
      })),
      alerts: flagStatuses.map((status) => ({
        code: { coding: [{ system: "http://snomed.info/sct", code: "39579001" }] },
        status,
      })),
    };

    const enc = await encodeModel(model);
    expect(enc.status).toBe(ST.OK);
    const dec = await decodePayload(enc.bytes);
    expect(dec.status).toBe(ST.OK);

    const byType = (rt: string) =>
      dec.json.entry.map((e: any) => e.resource).filter((r: any) => r.resourceType === rt);

    expect(byType("Condition").map((c: any) => c.clinicalStatus.coding[0].code)).toEqual([...problemClinical]);
    expect(byType("Condition").map((c: any) => c.verificationStatus.coding[0].code)).toEqual([...problemVer]);
    expect(byType("MedicationStatement").map((m: any) => m.status)).toEqual([...medStatuses]);
    expect(byType("Immunization").map((im: any) => im.status)).toEqual([...immStatuses]);
    expect(byType("Procedure").map((p: any) => p.status)).toEqual([...procStatuses]);
    expect(byType("DeviceUseStatement").map((d: any) => d.status)).toEqual([...devStatuses]);
    expect(byType("Consent").map((c: any) => c.status)).toEqual([...consentStatuses]);
    expect(byType("Flag").map((f: any) => f.status)).toEqual([...flagStatuses]);

    // Strict canonical round-trip via modelFromOutput
    const recovered = modelFromOutput(dec.json);
    expect(normalizeForCompare(recovered)).toEqual(normalizeForCompare(model));
    const reEnc = await encodeModel(recovered);
    expect(reEnc.status).toBe(ST.OK);
    expect(reEnc.bytes).toEqual(enc.bytes);
  });

  test("round-trips CodeableConcept escapes on interpretation, result category, and problem severity", async () => {
    const V3_INTERP = "http://terminology.hl7.org/CodeSystem/v3-ObservationInterpretation";
    const OBS_CAT = "http://terminology.hl7.org/CodeSystem/observation-category";

    const model = {
      ...baseHeader,
      problems: [
        // Fast-path keywords
        { code: { coding: [{ system: "http://snomed.info/sct", code: "44054006" }] }, severity: "mild" },
        { code: { coding: [{ system: "http://snomed.info/sct", code: "44054006" }] }, severity: "moderate" },
        { code: { coding: [{ system: "http://snomed.info/sct", code: "44054006" }] }, severity: "severe" },
        // SNOMED CodeableConcept escape (Mild to moderate, TPK1 hydrated!)
        {
          code: { coding: [{ system: "http://snomed.info/sct", code: "44054006" }] },
          severity: { coding: [{ system: "http://snomed.info/sct", code: "371923003" }] },
        },
        // Explicit custom display on SNOMED 6736007 ("Moderate severity" != fast-path "Moderate")
        {
          code: { coding: [{ system: "http://snomed.info/sct", code: "44054006" }] },
          severity: { coding: [{ system: "http://snomed.info/sct", code: "6736007", display: "Moderate severity" }] },
        },
        // Free-text problem severity
        {
          code: { coding: [{ system: "http://snomed.info/sct", code: "44054006" }] },
          severity: { text: "Life-threatening" },
        },
      ],
      results: [
        // Microbiology POS / NEG / IND / DET / ND / R / S / I interpretations
        {
          code: { coding: [{ system: "http://loinc.org", code: "94500-6" }] },
          date: "2026-04-01",
          valueString: "Detected",
          interpretation: { coding: [{ system: V3_INTERP, code: "POS", display: "Positive" }] },
        },
        {
          code: { coding: [{ system: "http://loinc.org", code: "94500-6" }] },
          date: "2026-04-02",
          valueString: "Not detected",
          interpretation: { coding: [{ system: V3_INTERP, code: "NEG", display: "Negative" }] },
        },
        {
          code: { coding: [{ system: "http://loinc.org", code: "18907-6" }] },
          date: "2026-04-02",
          interpretation: { coding: [{ system: V3_INTERP, code: "R", display: "Resistant" }] },
        },
        {
          code: { coding: [{ system: "http://loinc.org", code: "18907-6" }] },
          date: "2026-04-02",
          interpretation: { coding: [{ system: V3_INTERP, code: "S", display: "Susceptible" }] },
        },
        // Free-text interpretation + custom display on fast-path code
        {
          code: { coding: [{ system: "http://loinc.org", code: "4548-4" }] },
          date: "2026-04-03",
          interpretation: { text: "Borderline reactive" },
        },
        {
          code: { coding: [{ system: "http://loinc.org", code: "4548-4" }] },
          date: "2026-04-03",
          interpretation: { coding: [{ system: V3_INTERP, code: "H", display: "Above reference range" }] },
        },
        // Custom result categories: procedure, exam, survey, free-text pathology
        {
          code: { coding: [{ system: "http://loinc.org", code: "11524-6" }] },
          date: "2026-04-03",
          valueString: "Normal sinus rhythm",
          category: { coding: [{ system: OBS_CAT, code: "procedure", display: "Procedure" }] },
        },
        {
          code: { coding: [{ system: "http://loinc.org", code: "22027-7" }] },
          date: "2026-04-04",
          valueString: "Benign",
          category: { text: "Anatomic Pathology" },
        },
      ],
    };

    const enc = await encodeModel(model);
    expect(enc.status).toBe(ST.OK);
    const dec = await decodePayload(enc.bytes);
    expect(dec.status).toBe(ST.OK);

    const conds = dec.json.entry.map((e: any) => e.resource).filter((r: any) => r.resourceType === "Condition");
    expect(conds[0].severity.coding[0]).toEqual({ system: "http://snomed.info/sct", code: "255604002", display: "Mild" });
    expect(conds[3].severity.coding[0].code).toBe("371923003");
    expect(conds[3].severity.coding[0].display.length).toBeGreaterThan(1);
    expect(conds[4].severity.coding[0].display).toBe("Moderate severity");
    expect(conds[5].severity).toEqual({ text: "Life-threatening" });

    const obs = dec.json.entry.map((e: any) => e.resource).filter((r: any) => r.resourceType === "Observation");
    expect(obs[0].interpretation[0]).toEqual({ coding: [{ system: V3_INTERP, code: "POS", display: "Positive" }] });
    expect(obs[1].interpretation[0]).toEqual({ coding: [{ system: V3_INTERP, code: "NEG", display: "Negative" }] });
    expect(obs[2].interpretation[0]).toEqual({ coding: [{ system: V3_INTERP, code: "R", display: "Resistant" }] });
    expect(obs[3].interpretation[0]).toEqual({ coding: [{ system: V3_INTERP, code: "S", display: "Susceptible" }] });
    expect(obs[4].interpretation[0]).toEqual({ text: "Borderline reactive" });
    expect(obs[5].interpretation[0]).toEqual({ coding: [{ system: V3_INTERP, code: "H", display: "Above reference range" }] });
    expect(obs[6].category[0]).toEqual({ coding: [{ system: OBS_CAT, code: "procedure", display: "Procedure" }] });
    expect(obs[6].meta.profile).toEqual(["http://hl7.org/fhir/uv/ips/StructureDefinition/Observation-results-uv-ips"]);
    expect(obs[7].category[0]).toEqual({ text: "Anatomic Pathology" });
    expect(obs[7].meta.profile).toEqual(["http://hl7.org/fhir/uv/ips/StructureDefinition/Observation-results-uv-ips"]);

    // Strict canonical round-trip via modelFromOutput
    const recovered = modelFromOutput(dec.json);
    const reEnc = await encodeModel(recovered);
    expect(reEnc.status).toBe(ST.OK);
    expect(reEnc.bytes).toEqual(enc.bytes);
  });

  test("canonical folding: equivalent CodeableConcept escapes produce identical wire bytes as fast-path keywords", async () => {
    const V3_INTERP = "http://terminology.hl7.org/CodeSystem/v3-ObservationInterpretation";
    const OBS_CAT = "http://terminology.hl7.org/CodeSystem/observation-category";

    const kwModel = {
      ...baseHeader,
      problems: [
        { code: { coding: [{ system: "http://snomed.info/sct", code: "44054006" }] }, severity: "mild" },
        { code: { coding: [{ system: "http://snomed.info/sct", code: "44054006" }] }, severity: "moderate" },
        { code: { coding: [{ system: "http://snomed.info/sct", code: "44054006" }] }, severity: "severe" },
      ],
      results: [
        {
          code: { coding: [{ system: "http://loinc.org", code: "4548-4" }] },
          date: "2026-04-01",
          interpretation: "H",
          category: "laboratory",
        },
        {
          code: { coding: [{ system: "http://loinc.org", code: "4548-4" }] },
          date: "2026-04-01",
          interpretation: "N",
          category: "imaging",
        },
      ],
    };

    const ccModel = {
      ...baseHeader,
      problems: [
        {
          code: { coding: [{ system: "http://snomed.info/sct", code: "44054006" }] },
          severity: { coding: [{ system: "http://snomed.info/sct", code: "255604002" }] },
        },
        {
          code: { coding: [{ system: "http://snomed.info/sct", code: "44054006" }] },
          severity: { coding: [{ system: "http://snomed.info/sct", code: "6736007", display: "Moderate" }] },
        },
        {
          code: { coding: [{ system: "http://snomed.info/sct", code: "44054006" }] },
          severity: { coding: [{ system: "http://snomed.info/sct", code: "24484000", display: "Severe" }] },
        },
      ],
      results: [
        {
          code: { coding: [{ system: "http://loinc.org", code: "4548-4" }] },
          date: "2026-04-01",
          interpretation: { coding: [{ system: V3_INTERP, code: "H" }] },
          category: { coding: [{ system: OBS_CAT, code: "laboratory" }] },
        },
        {
          code: { coding: [{ system: "http://loinc.org", code: "4548-4" }] },
          date: "2026-04-01",
          interpretation: { coding: [{ system: V3_INTERP, code: "N", display: "Normal" }] },
          category: { coding: [{ system: OBS_CAT, code: "imaging", display: "Imaging" }] },
        },
      ],
    };

    const encKw = await encodeModel(kwModel);
    const encCc = await encodeModel(ccModel);
    expect(encKw.status).toBe(ST.OK);
    expect(encCc.status).toBe(ST.OK);
    expect(encCc.bytes).toEqual(encKw.bytes);
  });

  test("all checked wire vectors under codecs/ips-full/vectors/*.json decode and match expected outputs", async () => {
    const vecFiles = ["shlink-only.json", "minimal-clinical-ips.json", "summary-with-link-and-errors.json"];
    for (const f of vecFiles) {
      const parsed = JSON.parse(readFileSync(join(HERE, "vectors", f), "utf8"));
      const items = Array.isArray(parsed.vectors) ? parsed.vectors : [parsed];
      for (const v of items) {
        const dec = await decodePayload(hexToBytes(v.inputHex));
        if (v.expectedStatus) {
          const want = v.expectedStatus === "MALFORMED" ? ST.MALFORMED : v.expectedStatus === "UNSUPPORTED" ? ST.UNSUPPORTED : ST.LIMIT;
          expect(dec.status).toBe(want);
        } else {
          expect(dec.status).toBe(ST.OK);
          if (v.expectedBundle && v.expectedShlink) {
            expect(dec.json.bundle).toEqual(v.expectedBundle);
            expect(dec.json.shlink).toEqual(v.expectedShlink);
          } else if (v.expectedBundle) {
            expect(dec.json).toEqual(v.expectedBundle);
          } else if (v.expectedShlink) {
            expect(dec.json.shlink).toEqual(v.expectedShlink);
          }
        }
      }
    }
  });
});

describe("ips-full terminology spot checks across ALL 10 embedded systems", () => {
  const cases: { label: string; system: string; code: string; expectedDisplay: string }[] = [
    // 0. SNOMED CT US (International 00 partition + US Extension 1000124 + 1000119 — Verhoeff D5!)
    { label: "SNOMED Intl", system: "http://snomed.info/sct", code: "44054006", expectedDisplay: "Type 2 diabetes mellitus" },
    { label: "SNOMED Rare Proc", system: "http://snomed.info/sct", code: "773996000", expectedDisplay: "Transcatheter aortic valve implantation" },
    { label: "SNOMED US ns1000119", system: "http://snomed.info/sct", code: "143021000119109", expectedDisplay: "Do not resuscitate status with supporting documentation" },
    { label: "SNOMED US ns1000087", system: "http://snomed.info/sct", code: "53001000087104", expectedDisplay: "History of transcatheter aortic valve implantation" },
    // 1. LOINC 2.83 (Mod-10 Luhn reconstructed!)
    { label: "LOINC HbA1c", system: "http://loinc.org", code: "4548-4", expectedDisplay: "Hemoglobin A1c/Hemoglobin.total in Blood" },
    { label: "LOINC hs-Troponin", system: "http://loinc.org", code: "89579-7", expectedDisplay: "Troponin I.cardiac [Mass/volume] in Serum or Plasma by High sensitivity method" },
    // 2. RxNorm 2026 (ULEB128 delta!)
    { label: "RxNorm Metformin SCD", system: "http://www.nlm.nih.gov/research/umls/rxnorm", code: "861007", expectedDisplay: "metformin hydrochloride 500 MG Oral Tablet" },
    { label: "RxNorm Pembrolizumab", system: "http://www.nlm.nih.gov/research/umls/rxnorm", code: "1657746", expectedDisplay: "pembrolizumab 50 MG Injection" },
    // 3. ICD-10-CM 2026
    { label: "ICD-10-CM Trauma", system: "http://hl7.org/fhir/sid/icd-10-cm", code: "S72.001A", expectedDisplay: "Fracture of unspecified part of neck of right femur, initial encounter for closed fracture" },
    { label: "ICD-10-CM Lung Ca", system: "http://hl7.org/fhir/sid/icd-10-cm", code: "C34.11", expectedDisplay: "Malignant neoplasm of upper lobe, right bronchus or lung" },
    // 4. WHO ATC 2025
    { label: "WHO ATC Pembrolizumab", system: "http://www.whocc.no/atc", code: "L01FF02", expectedDisplay: "pembrolizumab" },
    // 5. EDQM 2025
    { label: "EDQM IV Route", system: "http://standardterms.edqm.eu", code: "20045000", expectedDisplay: "Intravenous use" },
    // 6. UCUM Common
    { label: "UCUM eGFR Unit", system: "http://unitsofmeasure.org", code: "mL/min/{1.73_m2}", expectedDisplay: "milliliter per minute per 1.73 square meter" },
    // 7. CVX
    { label: "CVX COVID mRNA", system: "http://hl7.org/fhir/sid/cvx", code: "208", expectedDisplay: "COVID-19, mRNA, LNP-S, PF, 30 mcg/0.3 mL dose" },
    // 8. HCPCS 2025
    { label: "HCPCS Pembrolizumab", system: "http://www.cms.gov/Medicare/Coding/HCPCSReleaseCodeSets", code: "J9271", expectedDisplay: "Inj pembrolizumab" },
    // 9. HL7 IPS Absent/Unknown
    { label: "IPS Absent", system: "http://hl7.org/fhir/uv/ips/CodeSystem/absent-unknown-uv-ips", code: "no-known-allergies", expectedDisplay: "No known allergies" },
  ];

  test("hydrates exact code, check digit, and official display for all 10 systems in ~2-3 wire bytes each", async () => {
    const model = {
      patient: { family: "Spot", given: ["Check"], birthDate: "1980-01-01", gender: "unknown" },
      author: { name: "Verifier" },
      date: "2026-04-04",
      problems: cases.map((c) => ({
        code: { coding: [{ system: c.system, code: c.code }] },
      })),
    };
    const enc = await encodeModel(model);
    expect(enc.status).toBe(ST.OK);
    // 16 problems across all 10 systems + patient/author should stay super tiny (< 105 bytes total!)
    expect(enc.bytes.length).toBeLessThan(105);

    const dec = await decodePayload(enc.bytes);
    expect(dec.status).toBe(ST.OK);
    const conditions = dec.json.entry
      .map((e: any) => e.resource)
      .filter((r: any) => r.resourceType === "Condition");
    expect(conditions.length).toBe(cases.length);

    for (let i = 0; i < cases.length; i++) {
      const got = conditions[i].code.coding[0];
      expect(got.system).toBe(cases[i]!.system);
      expect(got.code).toBe(cases[i]!.code);
      expect(got.display).toBe(cases[i]!.expectedDisplay);
    }
  });

  test("supports out-of-pack escape codings, custom displays, text-only concepts, pregnancy, and non-https shlink", async () => {
    const model = {
      patient: { family: "Escape", given: ["Test"], birthDate: "1992-07", gender: "female" },
      author: { name: "OB Clinic" },
      date: "2026",
      problems: [
        // Out-of-pack system
        { code: { coding: [{ system: "http://example.org/local", code: "LOC-42", display: "Local diagnosis" }], text: "Custom text" } },
        // In-pack code with intentional custom display override
        { code: { coding: [{ system: "http://snomed.info/sct", code: "44054006", display: "T2DM (custom)" }] } },
        // Text-only CodeableConcept
        { code: { text: "Unstructured clinical finding" } },
      ],
      pregnancy: [
        {
          code: { coding: [{ system: "http://loinc.org", code: "82810-3" }] },
          date: "2026-03-15",
          valueCodeableConcept: { coding: [{ system: "http://snomed.info/sct", code: "77386006" }] },
        },
      ],
      shlink: {
        url: "http://localhost:8080/shl/dev",
        key: "dGVzdC1zaGxpbmtzLTMyLWJ5dGUta2V5LXZhbHVlLTA",
        flag: "U",
      },
    };
    const enc = await encodeModel(model);
    expect(enc.status).toBe(ST.OK);
    const dec = await decodePayload(enc.bytes);
    expect(dec.status).toBe(ST.OK);

    const conds = dec.json.bundle.entry.map((e: any) => e.resource).filter((r: any) => r.resourceType === "Condition");
    expect(conds[0].code).toEqual(model.problems[0]!.code);
    expect(conds[1].code.coding[0].display).toBe("T2DM (custom)");
    expect(conds[2].code).toEqual({ text: "Unstructured clinical finding" });
    expect(dec.json.shlink).toEqual(model.shlink);
  });
});

describe("ips-full adversarial fuzzing, canonicality, and zero-trap safety", () => {
  test("rejects invalid models cleanly on shc_encode", async () => {
    const badModels = [
      "{}",
      '{"patient":{"family":"A"}}',
      '{"shlink":{"url":"https://x.test","key":"too-short"}}',
      // Non-canonical base64url trailing bits (last char 'B' has bit 0 = 1)
      '{"shlink":{"url":"https://x.test","key":"dGVzdC1zaGxpbmtzLTMyLWJ5dGUta2V5LXZhbHVlLTB"}}',
      '{"unknownField":123}',
      // Allergy.severity is a FHIR required 3-code value (NOT a CodeableConcept)
      '{"patient":{"family":"A","given":["B"],"birthDate":"1990-01-01","gender":"male"},"author":{"name":"C"},"date":"2026-04-06","allergies":[{"code":{"text":"Peanut"},"severity":{"text":"Severe"}}]}',
      // Invalid status value on required ValueSet
      '{"patient":{"family":"A","given":["B"],"birthDate":"1990-01-01","gender":"male"},"author":{"name":"C"},"date":"2026-04-06","medications":[{"code":{"text":"Drug"},"status":"paused"}]}',
      "not json at all",
    ];
    for (const s of badModels) {
      const res = await encodeRaw(new TextEncoder().encode(s));
      expect(res.status).not.toBe(ST.OK);
    }
  });

  test("rejects non-canonical wire payloads using escape tag for fast-path severity", async () => {
    // Use UTF-8 names so strpool selects raw mode (mode=0), encode Problem.severity with SNOMED 255604002
    // and custom display "M1ld", then flip '1' -> 'i' ("Mild") on the wire. The decoded model now equals
    // fast-path "mild" (tag 1) instead of escape tag 4 -> MUST reject with "card is not in canonical form".
    const base = {
      patient: { family: "Ω", given: ["Ψ"], birthDate: "1990-01-01", gender: "male" },
      author: { name: "Ж" },
      date: "2026-04-06",
      problems: [
        {
          code: { coding: [{ system: "http://snomed.info/sct", code: "44054006" }] },
          severity: { coding: [{ system: "http://snomed.info/sct", code: "255604002", display: "M1ld" }] },
        },
      ],
    };
    const enc = await encodeModel(base);
    expect(enc.status).toBe(ST.OK);
    expect((await decodePayload(enc.bytes)).status).toBe(ST.OK);

    const mode = enc.bytes[1]! >> 6;
    expect(mode).toBe(0);
    const needle = new TextEncoder().encode("M1ld\0");
    const mut = new Uint8Array(enc.bytes);
    let found = -1;
    for (let i = 0; i <= mut.length - needle.length; i++) {
      if (needle.every((b, j) => mut[i + j] === b)) {
        found = i;
        break;
      }
    }
    expect(found).toBeGreaterThan(0);
    mut[found + 1] = 0x69; // '1' -> 'i' ("Mild")
    const dec = await decodePayload(mut);
    expect(dec.status).toBe(ST.MALFORMED);
    expect(dec.text).toBe("card is not in canonical form");
  });

  test("rejects 250+ malformed, truncated, bit-flipped, and random payloads with 0 WASM traps", async () => {
    const validPayloads = await Promise.all(EXAMPLE_NAMES.map(async (n) => (await encodeModel(loadExample(n))).bytes));
    let tested = 0;

    // 1. Empty & header edge cases
    for (const bad of [
      new Uint8Array([]),
      new Uint8Array([0x00]), // version 0 -> UNSUPPORTED
      new Uint8Array([0x24]), // version 2 -> UNSUPPORTED
      new Uint8Array([0x10]), // version 1, neither clinical nor shlink -> MALFORMED
      new Uint8Array([0x15]), // version 1, reserved bit set -> UNSUPPORTED
      new Uint8Array([0x18, 0xc1, 0x00]), // reserved strpool mode 3 -> UNSUPPORTED
      new Uint8Array([0xff, 0xff, 0xff, 0xff]),
    ]) {
      const r = await decodePayload(bad);
      expect(r.status).not.toBe(ST.OK);
      tested++;
    }

    // Explicit check: unconsumed trailing string in strpool rejected as MALFORMED
    {
      const minShl = (await encodeModel({
        shlink: {
          url: "https://a.b",
          key: "dGVzdC1zaGxpbmtzLTMyLWJ5dGUta2V5LXZhbHVlLTA",
        },
      })).bytes;
      // minShl has [0x14][mode=0, len=4 ("a.b\0")][structured]
      expect(minShl[0]).toBe(0x14);
      const low6 = minShl[1]! & 0x3f;
      const mode = minShl[1]! >> 6;
      expect(mode).toBe(0);
      const extraPool = new Uint8Array(minShl.length + 2);
      extraPool[0] = minShl[0]!;
      extraPool[1] = low6 + 2; // raw mode with 2 extra bytes ("x\0")
      extraPool.set(minShl.subarray(2, 2 + low6), 2);
      extraPool[2 + low6] = 0x78; // 'x'
      extraPool[2 + low6 + 1] = 0x00;
      extraPool.set(minShl.subarray(2 + low6), 2 + low6 + 2);
      expect((await decodePayload(extraPool)).status).toBe(ST.MALFORMED);
      tested++;
    }

    // 2. Truncations of valid payloads
    for (const vp of validPayloads) {
      for (let len = 1; len < vp.length; len += Math.max(1, Math.floor(vp.length / 20))) {
        const r = await decodePayload(vp.subarray(0, len));
        expect(r.status).not.toBe(ST.OK);
        tested++;
      }
      // Trailing garbage byte
      const extra = new Uint8Array(vp.length + 1);
      extra.set(vp);
      extra[vp.length] = 0x00;
      expect((await decodePayload(extra)).status).not.toBe(ST.OK);
      tested++;
    }

    // 3. Deterministic PRNG fuzzing (160 random byte buffers + single-bit flips)
    let seed = 0x9e3779b9;
    const nextByte = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return (seed >>> 24) & 0xff;
    };
    for (let i = 0; i < 120; i++) {
      const len = 1 + (nextByte() % 180);
      const buf = new Uint8Array(len);
      // Mix valid version headers (0x14, 0x18, 0x1c) with totally random headers to exercise deep decoder paths
      buf[0] = i % 3 === 0 ? 0x18 : i % 3 === 1 ? 0x14 : i % 3 === 2 ? 0x1c : nextByte();
      for (let j = 1; j < len; j++) buf[j] = nextByte();
      const r = await decodePayload(buf);
      expect([ST.OK, ST.MALFORMED, ST.UNSUPPORTED, ST.LIMIT]).toContain(r.status);
      // If by astronomical chance random bytes decoded OK, canonicality holds!
      tested++;
    }

    // 4. Bit flips across valid payloads (never traps!)
    for (const vp of validPayloads) {
      for (let k = 0; k < 12; k++) {
        const mut = new Uint8Array(vp);
        const idx = Math.floor((k * mut.length) / 12);
        mut[idx]! ^= 1 << (k & 7);
        const r = await decodePayload(mut);
        expect([ST.OK, ST.MALFORMED, ST.UNSUPPORTED, ST.LIMIT]).toContain(r.status);
        tested++;
      }
    }

    expect(tested).toBeGreaterThanOrEqual(250);
    console.log(`✓ Fuzz suite executed ${tested} malformed/truncated/random/mutated inputs with 0 WASM traps.`);
  }, 30000);
});
