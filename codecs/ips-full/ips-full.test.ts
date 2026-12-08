import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { deflateRawSync, gzipSync } from "node:zlib";
import { auditWasm } from "../../src/wasm-audit.ts";
import { callCodecExport, hex, hexToBytes, readCodecInfo, sha256 } from "../../src/host.ts";
import { pack } from "../../src/card.ts";
import { toQr } from "../../src/transport.ts";
import { fromBundle, IPS_FROM_BUNDLE, SHC2_IPS_BUNDLE_PROFILE } from "./from-bundle.ts";
import { FromBundleSafetyError } from "../../src/from-bundle.ts";
import { BUDGET_STEPS } from "./budget.ts";
import type {
  CompositionSection,
  IpsFullModel,
  Shc2IpsBundle,
  Shc2IpsBundleEntry,
  Shc2IpsResource,
} from "./model.d.ts";

const ST = { OK: 0, MALFORMED: 1, UNSUPPORTED: 2, LIMIT: 3 };
const HERE = dirname(fileURLToPath(import.meta.url));
const wasmBytes = new Uint8Array(readFileSync(join(HERE, "ips-full.wasm")));
const wasmMod = await WebAssembly.compile(wasmBytes);
const wasmHash = await sha256(wasmBytes);

const SHC2_BASE = "https://lab.smarthealth.cards/StructureDefinition";
const DAR_UNKNOWN = [{ url: "http://hl7.org/fhir/StructureDefinition/data-absent-reason" as const, valueCode: "unknown" as const }];
const UCUM = "http://unitsofmeasure.org" as const;
const LOINC = "http://loinc.org";
const SCT = "http://snomed.info/sct";
const RXNORM = "http://www.nlm.nih.gov/research/umls/rxnorm";
const OBS_CAT = "http://terminology.hl7.org/CodeSystem/observation-category";
const COND_CAT = "http://terminology.hl7.org/CodeSystem/condition-category";
const COND_CLIN = "http://terminology.hl7.org/CodeSystem/condition-clinical";
const COND_VER = "http://terminology.hl7.org/CodeSystem/condition-ver-status";
const ALLERGY_CLIN = "http://terminology.hl7.org/CodeSystem/allergyintolerance-clinical";
const ALLERGY_VER = "http://terminology.hl7.org/CodeSystem/allergyintolerance-verification";
const LIST_EMPTY = "http://terminology.hl7.org/CodeSystem/list-empty-reason";
const CONSENT_SCOPE = "http://terminology.hl7.org/CodeSystem/consentscope";

const encodeRaw = (jsonBytes: Uint8Array) => callCodecExport(wasmMod, "shc_encode", jsonBytes);
const encodeModel = (model: IpsFullModel | Record<string, any>) =>
  callCodecExport(wasmMod, "shc_encode", JSON.stringify(model));
async function decodePayload(payload: Uint8Array) {
  const res = await callCodecExport(wasmMod, "shc_decode", payload);
  const json = res.status === ST.OK ? JSON.parse(res.text) : undefined;
  return { ...res, json, ms: res.milliseconds };
}

const EXAMPLE_NAMES = [
  "us-polypharmacy-ips",
  "ed-trauma-transfer",
  "oncology-traveler",
  "hybrid-ips-with-shlink",
  "shlink-only-compact",
  "epatient-dave",
  "mikko-virtanen-eu-ips",
] as const;

function loadExample(name: string): IpsFullModel {
  return JSON.parse(readFileSync(join(HERE, "examples", `${name}.json`), "utf8"));
}

function genDiv(text: string) {
  return { status: "generated" as const, div: `<div xmlns="http://www.w3.org/1999/xhtml">${text}</div>` };
}

function emptySec(title: string, code: string, reason: "nilknown" | "unavailable" | "notasked" | "closed" = "nilknown"): CompositionSection {
  return {
    title,
    code: { coding: [{ system: LOINC, code }] },
    text: genDiv(title),
    emptyReason: { coding: [{ system: LIST_EMPTY, code: reason }] },
  };
}

function makeClosedBundle(opts: {
  metaTag?: { system: "http://terminology.hl7.org/CodeSystem/v3-ObservationValue"; code: "SUBSETTED"; display?: "subsetted" }[];
  identifier?: { system?: string; value: string };
  timestamp?: string;
  date?: string;
  patient?: Partial<Extract<Shc2IpsResource, { resourceType: "Patient" }>>;
  author?: { name: string; country?: string };
  sections?: Partial<Record<string, { title: string; entries: Shc2IpsResource[] }>>;
  extraEntries?: Shc2IpsBundleEntry[];
}): Shc2IpsBundle {
  const date = opts.date ?? "2026-04-06T00:00:00Z";
  const entries: Shc2IpsBundleEntry[] = [];
  let nextId = 3;

  const pat: Extract<Shc2IpsResource, { resourceType: "Patient" }> = {
    resourceType: "Patient",
    id: "1",
    meta: { profile: [`${SHC2_BASE}/shc2-ips-patient`] },
    identifier: [{ system: "urn:oid:2.16.840.1.113883.19.5", value: "MRN-42" }],
    name: [{ family: "Fhir", given: ["Complete"] }],
    gender: "other",
    birthDate: "1975-06-15",
    ...opts.patient,
  };
  const org: Extract<Shc2IpsResource, { resourceType: "Organization" }> = {
    resourceType: "Organization",
    id: "2",
    meta: { profile: [`${SHC2_BASE}/shc2-ips-organization`] },
    name: opts.author?.name ?? "FHIR Conformance Clinic",
    ...(opts.author?.country !== undefined
      ? opts.author.country
        ? { address: [{ country: opts.author.country }] }
        : {}
      : { address: [{ country: "US" }] }),
  };

  const secDefs: { code: string; title: string; mandatory: boolean }[] = [
    { code: "48765-2", title: "Allergies and Intolerances", mandatory: true },
    { code: "10160-0", title: "Medication List", mandatory: true },
    { code: "11450-4", title: "Problem List", mandatory: true },
    { code: "11369-6", title: "Immunizations", mandatory: false },
    { code: "47519-4", title: "History of Procedures", mandatory: false },
    { code: "30954-2", title: "Diagnostic Results", mandatory: false },
    { code: "8716-3", title: "Vital Signs", mandatory: false },
    { code: "46264-8", title: "Medical Devices", mandatory: false },
    { code: "29762-2", title: "Social History", mandatory: false },
    { code: "10162-6", title: "History of Pregnancy", mandatory: false },
    { code: "42348-3", title: "Advance Directives", mandatory: false },
    { code: "104605-1", title: "Alerts", mandatory: false },
  ];

  const compSections: CompositionSection[] = [];
  const clinicalEntries: Shc2IpsBundleEntry[] = [];

  for (const def of secDefs) {
    const provided = opts.sections?.[def.code];
    if (!provided || provided.entries.length === 0) {
      if (def.mandatory) {
        compSections.push(emptySec(def.title, def.code));
      }
      continue;
    }
    const refs: { reference: string }[] = [];
    for (const r of provided.entries) {
      const id = r.id ?? String(nextId++);
      const fullUrl = `resource:${id}`;
      clinicalEntries.push({ fullUrl, resource: { ...r, id } as Shc2IpsResource });
      refs.push({ reference: fullUrl });
    }
    compSections.push({
      title: provided.title ?? def.title,
      code: { coding: [{ system: LOINC, code: def.code }] },
      text: genDiv(`<ul><li>${def.title}</li></ul>`),
      entry: refs,
    });
  }

  const comp: Extract<Shc2IpsResource, { resourceType: "Composition" }> = {
    resourceType: "Composition",
    id: "0",
    meta: { profile: [`${SHC2_BASE}/shc2-ips-composition`] },
    status: "final",
    type: { coding: [{ system: LOINC, code: "60591-5", display: "Patient summary Document" }] },
    subject: { reference: "resource:1" },
    date,
    author: [{ reference: "resource:2" }],
    title: "International Patient Summary",
    custodian: { reference: "resource:2" },
    section: compSections,
  };

  entries.push({ fullUrl: "resource:0", resource: comp });
  entries.push({ fullUrl: "resource:1", resource: pat });
  entries.push({ fullUrl: "resource:2", resource: org });
  entries.push(...clinicalEntries);
  if (opts.extraEntries) entries.push(...opts.extraEntries);

  return {
    resourceType: "Bundle",
    meta: {
      profile: [SHC2_IPS_BUNDLE_PROFILE],
      ...(opts.metaTag ? { tag: opts.metaTag } : {}),
    },
    ...(opts.identifier ? { identifier: opts.identifier } : {}),
    type: "document",
    timestamp: opts.timestamp ?? date,
    entry: entries,
  };
}

describe("ips-full WASM codec ABI v0.2 & security audit", () => {
  test("passes auditWasm({ mode: 'codec' }) with 0 violations, 0 imports, and expected exports", () => {
    const audit = auditWasm(wasmBytes, { mode: "codec" });
    expect(audit.violations).toEqual([]);
    expect(WebAssembly.Module.imports(wasmMod)).toEqual([]);
    const exports = WebAssembly.Module.exports(wasmMod)
      .map((e) => e.name)
      .sort();
    expect(exports).toEqual(["memory", "shc_alloc", "shc_decode", "shc_encode", "shc_info"]);
    expect(wasmBytes.length).toBeLessThan(9 * 1024 * 1024);
  });

  test("exports valid static shc_info() metadata JSON", async () => {
    const info = await readCodecInfo(wasmMod);
    expect(info).toEqual({
      abi: "0.2",
      name: "ips-full",
      version: "3.0.0",
      fhirVersion: "4.0.1",
      bundleType: "document",
      canonical: false,
      preserveOriginalIds: true,
      profileHints: [
        SHC2_IPS_BUNDLE_PROFILE,
        "http://hl7.org/fhir/uv/ips/StructureDefinition/Bundle-uv-ips",
      ],
      maxMemoryPages: 1024,
      hasEncode: true,
    });
  });
});

describe("ips-full 6 showcase examples (closed FHIR card contents + 732k terminology hydration)", () => {
  test("lossless round-trip, bit-for-bit idempotence, card contents output shapes, and benchmarks", async () => {
    const benchRows: any[] = [];

    for (const name of EXAMPLE_NAMES) {
      const model = loadExample(name) as any;
      const enc = await encodeModel(model);
      expect(enc.status).toBe(ST.OK);
      expect(enc.bytes.length).toBeGreaterThan(10);
      expect(enc.bytes.length).toBeLessThanOrEqual(4096);

      const dec = await decodePayload(enc.bytes);
      expect(dec.status).toBe(ST.OK);
      expect(dec.json).toBeDefined();

      const hasClinical = Boolean(model.bundle);
      const hasShlink = Boolean(model.shlink);

      // Single canonical card-contents contract: { bundle?, shlink? }
      expect(dec.json.resourceType).toBeUndefined();
      if (hasClinical && !hasShlink) {
        expect(Object.keys(dec.json)).toEqual(["bundle"]);
        expect(dec.json.bundle?.resourceType).toBe("Bundle");
        expect(dec.json.bundle?.type).toBe("document");
      } else if (hasClinical && hasShlink) {
        expect(Object.keys(dec.json)).toEqual(["bundle", "shlink"]);
        expect(dec.json.bundle?.resourceType).toBe("Bundle");
        expect(dec.json.bundle?.type).toBe("document");
        expect(dec.json.shlink).toEqual(model.shlink);
      } else {
        expect(Object.keys(dec.json)).toEqual(["shlink"]);
        expect(dec.json.shlink).toEqual(model.shlink);
        expect(enc.bytes.length).toBeLessThanOrEqual(150);
      }

      // Bit-for-bit idempotence: shc_encode(shc_decode(wire)) === wire
      const reEnc = await encodeRaw(dec.bytes);
      expect(reEnc.status).toBe(ST.OK);
      expect(reEnc.bytes).toEqual(enc.bytes);

      const bundle = dec.json.bundle;
      if (bundle) {
        expect(bundle.meta?.profile).toEqual([SHC2_IPS_BUNDLE_PROFILE]);
        expect(typeof bundle.identifier?.system).toBe("string");
        expect(typeof bundle.identifier?.value).toBe("string");
        if (name !== "mikko-virtanen-eu-ips") {
          expect(bundle.identifier?.system).toBe("urn:ietf:rfc:3986");
          expect(bundle.identifier?.value).toMatch(/^urn:uuid:[0-9a-f-]{36}$/);
        }

        const comp = bundle.entry[0].resource;
        expect(comp.resourceType).toBe("Composition");
        expect(comp.type.coding[0].code).toBe("60591-5");
        expect(comp.title).toBe("International Patient Summary");

        // EVERY entry fullUrl must be resource:N (sequential), zero contained resources, and EVERY internal reference must resolve
        const urls = new Set<string>();
        for (let idx = 0; idx < bundle.entry.length; idx++) {
          const fu = bundle.entry[idx].fullUrl;
          expect(fu).toBe(`resource:${idx}`);
          expect(bundle.entry[idx].resource.contained).toBeUndefined();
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
            expect(ref).toMatch(/^resource:\d+$/);
            expect(urls.has(ref)).toBe(true);
          }
          for (const v of Object.values(obj)) walkRefs(v);
        };
        walkRefs(bundle);

        const secCodes = comp.section.map((s: any) => s.code.coding[0].code);
        expect(secCodes).toContain("48765-2");
        expect(secCodes).toContain("10160-0");
        expect(secCodes).toContain("11450-4");

        // Strict fromBundle projection returns 0 clinicalUnmapped and produces a valid round-trip Bundle
        const proj = IPS_FROM_BUNDLE.fromBundle(bundle);
        expect(proj.clinicalUnmapped).toEqual([]);
        const projCard = hasShlink ? { ...proj.model, shlink: dec.json.shlink } : proj.model;
        const projEnc = await encodeModel(projCard);
        expect(projEnc.status).toBe(ST.OK);
        const projDec = await decodePayload(projEnc.bytes);
        expect(projDec.status).toBe(ST.OK);
        expect(projDec.memoryBytes).toBeLessThanOrEqual(64 * 1024 * 1024);
      }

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
  }, 120_000);

  test("epatient-dave real-world 53-entry IPS preserves native on-hold status and emptyReason=unavailable", async () => {
    const model = loadExample("epatient-dave");
    const enc = await encodeModel(model);
    expect(enc.status).toBe(ST.OK);
    const dec = await decodePayload(enc.bytes);
    expect(dec.status).toBe(ST.OK);
    expect(dec.json.bundle.entry.length).toBe(53);

    const comp = dec.json.bundle.entry[0].resource;
    const allergySec = comp.section.find((s: any) => s.code.coding[0].code === "48765-2");
    expect(allergySec.emptyReason.coding[0].code).toBe("unavailable");

    const meds = dec.json.bundle.entry
      .map((e: any) => e.resource)
      .filter((r: any) => r.resourceType === "MedicationStatement");
    expect(meds.length).toBe(13);
    const onHold = meds
      .filter((m: any) => m.status === "on-hold")
      .map((m: any) => m.medicationCodeableConcept?.text);
    expect(onHold).toEqual(["propranolol", "felodipine", "amlodipine"]);
    expect(meds.filter((m: any) => m.status === "stopped").length).toBe(0);

    const conds = dec.json.bundle.entry
      .map((e: any) => e.resource)
      .filter((r: any) => r.resourceType === "Condition");
    expect(conds.length).toBe(37);
    expect(conds.filter((c: any) => c.clinicalStatus?.coding?.[0]?.code === "inactive").length).toBe(1);
  }, 180_000);
});

describe("ips-full closed FHIR ValueSets, CodeableConcept fast-paths & IPS 2.0.1 features", () => {
  test("round-trips EVERY valid code across all closed IPS status ValueSets (excluding entered-in-error)", async () => {
    const condClinical = ["active", "recurrence", "relapse", "inactive", "remission", "resolved"] as const;
    const condVer = ["unconfirmed", "provisional", "differential", "confirmed", "refuted"] as const;
    const allergyVer = ["unconfirmed", "confirmed", "refuted"] as const;
    const medStmtStatuses = ["active", "completed", "intended", "stopped", "on-hold", "unknown", "not-taken"] as const;
    const medReqStatuses = ["active", "on-hold", "completed", "stopped", "unknown"] as const;
    const immStatuses = ["completed", "not-done"] as const;
    const procStatuses = ["preparation", "in-progress", "not-done", "on-hold", "stopped", "completed", "unknown"] as const;
    const resStatuses = ["final", "preliminary", "amended", "corrected"] as const;
    const devStatuses = ["active", "completed", "intended", "stopped", "on-hold"] as const;
    const consentStatuses = ["draft", "proposed", "active", "rejected", "inactive"] as const;

    const extraEntries: Shc2IpsBundleEntry[] = [];
    const medResources: Shc2IpsResource[] = [];
    let extraId = 500;

    medStmtStatuses.forEach((status, i) => {
      if (i % 2 === 0) {
        medResources.push({
          resourceType: "MedicationStatement",
          status,
          medicationCodeableConcept: { coding: [{ system: RXNORM, code: "861007" }] },
          subject: { reference: "resource:1" },
          _effectiveDateTime: { extension: DAR_UNKNOWN },
        });
      } else {
        const medId = String(extraId++);
        extraEntries.push({
          fullUrl: `resource:${medId}`,
          resource: {
            resourceType: "Medication",
            id: medId,
            code: { coding: [{ system: RXNORM, code: "861007" }] },
            ...(i === 1 ? { form: { coding: [{ system: "http://standardterms.edqm.eu", code: "10219000" }] } } : {}),
          },
        });
        medResources.push({
          resourceType: "MedicationStatement",
          status,
          medicationReference: { reference: `resource:${medId}` },
          subject: { reference: "resource:1" },
          _effectiveDateTime: { extension: DAR_UNKNOWN },
        });
      }
    });

    medReqStatuses.forEach((status, i) => {
      if (i % 2 === 0) {
        medResources.push({
          resourceType: "MedicationRequest",
          status,
          intent: "order",
          medicationCodeableConcept: { coding: [{ system: RXNORM, code: "314076" }] },
          subject: { reference: "resource:1" },
          authoredOn: "2026-03-01",
        });
      } else {
        const medId = String(extraId++);
        extraEntries.push({
          fullUrl: `resource:${medId}`,
          resource: {
            resourceType: "Medication",
            id: medId,
            code: { coding: [{ system: RXNORM, code: "314076" }] },
          },
        });
        medResources.push({
          resourceType: "MedicationRequest",
          status,
          intent: "plan",
          medicationReference: { reference: `resource:${medId}` },
          subject: { reference: "resource:1" },
          authoredOn: "2026-03-01",
        });
      }
    });

    const devResources: Shc2IpsResource[] = devStatuses.map((status) => {
      const devId = String(extraId++);
      extraEntries.push({
        fullUrl: `resource:${devId}`,
        resource: {
          resourceType: "Device",
          id: devId,
          type: { coding: [{ system: SCT, code: "14106009" }] },
          patient: { reference: "resource:1" },
        },
      });
      return {
        resourceType: "DeviceUseStatement",
        status,
        subject: { reference: "resource:1" },
        _timingDateTime: { extension: DAR_UNKNOWN },
        device: { reference: `resource:${devId}` },
      };
    });

    const bundle = makeClosedBundle({
      sections: {
        "11450-4": {
          title: "Problem List",
          entries: condClinical.map((cs, i) => ({
            resourceType: "Condition",
            clinicalStatus: { coding: [{ system: COND_CLIN, code: cs }] },
            verificationStatus: { coding: [{ system: COND_VER, code: condVer[i % condVer.length]! }] },
            category: [{ coding: [{ system: COND_CAT, code: "problem-list-item" }] }],
            code: { coding: [{ system: SCT, code: "44054006" }] },
            subject: { reference: "resource:1" },
            ...(cs === "resolved" ? { abatementDateTime: "2026-01-15" } : {}),
            recordedDate: "2025-01-01",
          })),
        },
        "48765-2": {
          title: "Allergies and Intolerances",
          entries: allergyVer.map((vs, i) => ({
            resourceType: "AllergyIntolerance",
            clinicalStatus: { coding: [{ system: ALLERGY_CLIN, code: vs === "refuted" ? "inactive" : "active" }] },
            verificationStatus: { coding: [{ system: ALLERGY_VER, code: vs }] },
            type: i % 2 === 0 ? "allergy" : "intolerance",
            code: { coding: [{ system: SCT, code: "764146007" }] },
            patient: { reference: "resource:1" },
          })),
        },
        "10160-0": { title: "Medication List", entries: medResources },
        "11369-6": {
          title: "Immunizations",
          entries: immStatuses.map((status) => ({
            resourceType: "Immunization",
            status,
            vaccineCode: { coding: [{ system: "http://hl7.org/fhir/sid/cvx", code: "208" }] },
            patient: { reference: "resource:1" },
            occurrenceDateTime: "2026-01-10",
          })),
        },
        "47519-4": {
          title: "History of Procedures",
          entries: procStatuses.map((status) => ({
            resourceType: "Procedure",
            status,
            code: { coding: [{ system: SCT, code: "773996000" }] },
            subject: { reference: "resource:1" },
            performedDateTime: "2025-11-20",
          })),
        },
        "30954-2": {
          title: "Diagnostic Results",
          entries: resStatuses.map((status) => ({
            resourceType: "Observation",
            status,
            category: [{ coding: [{ system: OBS_CAT, code: "laboratory" }] }],
            code: { coding: [{ system: LOINC, code: "4548-4" }] },
            subject: { reference: "resource:1" },
            effectiveDateTime: "2026-04-01",
            performer: [{ extension: DAR_UNKNOWN }],
            valueQuantity: { value: 6.2, unit: "%", system: UCUM, code: "%" },
          })),
        },
        "46264-8": { title: "Medical Devices", entries: devResources },
        "42348-3": {
          title: "Advance Directives",
          entries: consentStatuses.map((status) => ({
            resourceType: "Consent",
            status,
            scope: { coding: [{ system: CONSENT_SCOPE, code: "adr" }] },
            category: [{ coding: [{ system: SCT, code: "143021000119109" }] }],
            patient: { reference: "resource:1" },
            policyRule: { text: "Advance directive on file" },
          })),
        },
        "104605-1": {
          title: "Alerts",
          entries: [
            {
              resourceType: "Flag",
              status: "active",
              code: { coding: [{ system: SCT, code: "39579001" }] },
              subject: { reference: "resource:1" },
              period: { start: "2025-01-01", end: "2027-01-01" },
            },
          ],
        },
      },
      extraEntries,
    });

    const enc = await encodeModel({ bundle });
    expect(enc.status).toBe(ST.OK);
    const dec = await decodePayload(enc.bytes);
    expect(dec.status).toBe(ST.OK);

    // Bit-for-bit idempotence (including UUID v5 folding when input omitted Bundle.identifier!)
    const reEnc = await encodeRaw(dec.bytes);
    expect(reEnc.status).toBe(ST.OK);
    expect(reEnc.bytes).toEqual(enc.bytes);

    const byType = (rt: string) =>
      dec.json.bundle.entry.map((e: any) => e.resource).filter((r: any) => r.resourceType === rt);

    expect(byType("Condition").map((c: any) => c.clinicalStatus.coding[0].code)).toEqual([...condClinical]);
    expect(byType("Condition").map((c: any) => c.verificationStatus.coding[0].code)).toEqual(
      condClinical.map((_, i) => condVer[i % condVer.length]),
    );
    expect(byType("AllergyIntolerance").map((a: any) => a.verificationStatus.coding[0].code)).toEqual([...allergyVer]);
    expect(byType("MedicationStatement").map((m: any) => m.status)).toEqual([...medStmtStatuses]);
    expect(byType("MedicationRequest").map((m: any) => m.status)).toEqual([...medReqStatuses]);
    expect(byType("Immunization").map((im: any) => im.status)).toEqual([...immStatuses]);
    expect(byType("Procedure").map((p: any) => p.status)).toEqual([...procStatuses]);
    expect(byType("Observation").map((o: any) => o.status)).toEqual([...resStatuses]);
    expect(byType("DeviceUseStatement").map((d: any) => d.status)).toEqual([...devStatuses]);
    expect(byType("Consent").map((c: any) => c.status)).toEqual([...consentStatuses]);
    expect(byType("Flag").map((f: any) => f.status)).toEqual(["active"]);

    // Strict canonical round-trip via fromBundle (0 clinicalUnmapped)
    const proj = IPS_FROM_BUNDLE.fromBundle(dec.json.bundle);
    expect(proj.clinicalUnmapped).toEqual([]);
    const projEnc = await encodeModel(proj.model);
    expect(projEnc.status).toBe(ST.OK);
    const projDec = await decodePayload(projEnc.bytes);
    expect(projDec.status).toBe(ST.OK);
    const projReEnc = await encodeRaw(projDec.bytes);
    expect(projReEnc.status).toBe(ST.OK);
    expect(projReEnc.bytes).toEqual(projEnc.bytes);
  }, 180_000);

  test("round-trips explicit Bundle.identifier and Bundle.timestamp distinct from Composition.date", async () => {
    const bundle = makeClosedBundle({
      identifier: {
        system: "urn:ietf:rfc:3986",
        value: "urn:uuid:7c41d3c2-8b4d-4c88-a5b7-60d2f18a9104",
      },
      timestamp: "2026-04-06T14:30:00Z",
      date: "2026-04-06T00:00:00Z",
    });
    const enc = await encodeModel({ bundle });
    expect(enc.status).toBe(ST.OK);
    const dec = await decodePayload(enc.bytes);
    expect(dec.status).toBe(ST.OK);
    expect(dec.json.bundle.identifier).toEqual(bundle.identifier);
    expect(dec.json.bundle.timestamp).toBe("2026-04-06T14:30:00Z");
    expect(dec.json.bundle.entry[0].resource.date).toBe("2026-04-06T00:00:00Z");

    const reEnc = await encodeRaw(dec.bytes);
    expect(reEnc.status).toBe(ST.OK);
    expect(reEnc.bytes).toEqual(enc.bytes);

    const proj = fromBundle(dec.json.bundle, { strict: true });
    expect(proj.clinicalUnmapped).toEqual([]);
    const projEnc = await encodeModel(proj.model);
    expect(projEnc.status).toBe(ST.OK);
    const projDec = await decodePayload(projEnc.bytes);
    expect(projDec.status).toBe(ST.OK);
    expect(projDec.json.bundle.identifier).toEqual(bundle.identifier);
  }, 180_000);

  test("canonical folding: omitted vs official display on fast-path severity and interpretation produce identical wire bytes", async () => {
    const V3_INTERP = "http://terminology.hl7.org/CodeSystem/v3-ObservationInterpretation";
    const makeBundleForDisplays = (includeDisplay: boolean) =>
      makeClosedBundle({
        sections: {
          "11450-4": {
            title: "Problem List",
            entries: [
              ["255604002", "Mild"],
              ["6736007", "Moderate severity"],
              ["24484000", "Severe"],
            ].map(([code, display]) => ({
              resourceType: "Condition",
              category: [{ coding: [{ system: COND_CAT, code: "problem-list-item" }] }],
              severity: { coding: [{ system: SCT, code: code!, ...(includeDisplay ? { display } : {}) }] },
              code: { coding: [{ system: SCT, code: "44054006" }] },
              subject: { reference: "resource:1" },
            })),
          },
          "30954-2": {
            title: "Diagnostic Results",
            entries: [
              ["H", "High", 7.2],
              ["N", "Normal", 5.1],
            ].map(([code, display, value]) => ({
              resourceType: "Observation",
              status: "final",
              category: [{ coding: [{ system: OBS_CAT, code: "laboratory" }] }],
              code: { coding: [{ system: LOINC, code: "4548-4" }] },
              subject: { reference: "resource:1" },
              effectiveDateTime: "2026-04-01",
              performer: [{ extension: DAR_UNKNOWN }],
              valueQuantity: { value: value as number, unit: "%", system: UCUM, code: "%" },
              interpretation: [{ coding: [{ system: V3_INTERP, code: code as string, ...(includeDisplay ? { display: display as string } : {}) }] }],
            })),
          },
        },
      });

    const enc1 = await encodeModel({ bundle: makeBundleForDisplays(false) });
    const enc2 = await encodeModel({ bundle: makeBundleForDisplays(true) });
    expect(enc1.status).toBe(ST.OK);
    expect(enc2.status).toBe(ST.OK);
    expect(enc2.bytes).toEqual(enc1.bytes);
  });

  test("all checked wire vectors under codecs/ips-full/vectors/*.json decode to { bundle?, shlink? } and re-encode bit-for-bit", async () => {
    const vecFiles = ["shlink-only.json", "minimal-clinical-ips.json", "summary-with-link-and-errors.json"];
    for (const f of vecFiles) {
      const parsed = JSON.parse(readFileSync(join(HERE, "vectors", f), "utf8"));
      const items = Array.isArray(parsed.vectors) ? parsed.vectors : [parsed];
      for (const v of items) {
        const inputBytes = hexToBytes(v.inputHex);
        const dec = await decodePayload(inputBytes);
        if (v.expectedStatus) {
          const want = v.expectedStatus === "MALFORMED" ? ST.MALFORMED : v.expectedStatus === "UNSUPPORTED" ? ST.UNSUPPORTED : ST.LIMIT;
          expect(dec.status).toBe(want);
        } else {
          expect(dec.status).toBe(ST.OK);
          if (v.expectedBundle) {
            expect(dec.json.bundle).toEqual(v.expectedBundle);
          } else {
            expect(dec.json.bundle).toBeUndefined();
          }
          if (v.expectedShlink) {
            expect(dec.json.shlink).toEqual(v.expectedShlink);
          } else {
            expect(dec.json.shlink).toBeUndefined();
          }
          const reEnc = await encodeRaw(dec.bytes);
          expect(reEnc.status).toBe(ST.OK);
          expect(reEnc.bytes).toEqual(inputBytes);
        }
      }
    }
  });
});

describe("ips-full terminology spot checks across ALL 10 embedded systems", () => {
  const cases: { label: string; system: string; code: string; expectedDisplay: string }[] = [
    { label: "SNOMED Intl", system: "http://snomed.info/sct", code: "44054006", expectedDisplay: "Type 2 diabetes mellitus" },
    { label: "SNOMED Rare Proc", system: "http://snomed.info/sct", code: "773996000", expectedDisplay: "Transcatheter aortic valve implantation" },
    { label: "SNOMED US ns1000119", system: "http://snomed.info/sct", code: "143021000119109", expectedDisplay: "Do not resuscitate status with supporting documentation" },
    { label: "SNOMED US ns1000087", system: "http://snomed.info/sct", code: "53001000087104", expectedDisplay: "History of transcatheter aortic valve implantation" },
    { label: "LOINC HbA1c", system: "http://loinc.org", code: "4548-4", expectedDisplay: "Hemoglobin A1c/Hemoglobin.total in Blood" },
    { label: "LOINC hs-Troponin", system: "http://loinc.org", code: "89579-7", expectedDisplay: "Troponin I.cardiac [Mass/volume] in Serum or Plasma by High sensitivity method" },
    { label: "RxNorm Metformin SCD", system: "http://www.nlm.nih.gov/research/umls/rxnorm", code: "861007", expectedDisplay: "metformin hydrochloride 500 MG Oral Tablet" },
    { label: "RxNorm Pembrolizumab", system: "http://www.nlm.nih.gov/research/umls/rxnorm", code: "1657746", expectedDisplay: "pembrolizumab 50 MG Injection" },
    { label: "ICD-10-CM Trauma", system: "http://hl7.org/fhir/sid/icd-10-cm", code: "S72.001A", expectedDisplay: "Fracture of unspecified part of neck of right femur, initial encounter for closed fracture" },
    { label: "ICD-10-CM Lung Ca", system: "http://hl7.org/fhir/sid/icd-10-cm", code: "C34.11", expectedDisplay: "Malignant neoplasm of upper lobe, right bronchus or lung" },
    { label: "WHO ATC Pembrolizumab", system: "http://www.whocc.no/atc", code: "L01FF02", expectedDisplay: "pembrolizumab" },
    { label: "EDQM IV Route", system: "http://standardterms.edqm.eu", code: "20045000", expectedDisplay: "Intravenous use" },
    { label: "UCUM eGFR Unit", system: "http://unitsofmeasure.org", code: "mL/min/{1.73_m2}", expectedDisplay: "milliliter per minute per 1.73 square meter" },
    { label: "CVX COVID mRNA", system: "http://hl7.org/fhir/sid/cvx", code: "208", expectedDisplay: "COVID-19, mRNA, LNP-S, PF, 30 mcg/0.3 mL dose" },
    { label: "HCPCS Pembrolizumab", system: "http://www.cms.gov/Medicare/Coding/HCPCSReleaseCodeSets", code: "J9271", expectedDisplay: "Inj pembrolizumab" },
    { label: "IPS Absent", system: "http://hl7.org/fhir/uv/ips/CodeSystem/absent-unknown-uv-ips", code: "no-known-allergies", expectedDisplay: "No known allergies" },
  ];

  test("hydrates exact code, check digit, and official display for all 10 systems in ~2-3 wire bytes each", async () => {
    const bundle = makeClosedBundle({
      patient: { name: [{ family: "Spot", given: ["Check"] }], birthDate: "1980-01-01", gender: "unknown", identifier: undefined },
      author: { name: "Verifier", country: "" },
      date: "2026-04-04T00:00:00Z",
      sections: {
        "11450-4": {
          title: "Problem List",
          entries: cases.map((c) => ({
            resourceType: "Condition",
            category: [{ coding: [{ system: COND_CAT, code: "problem-list-item" }] }],
            code: { coding: [{ system: c.system, code: c.code }] },
            subject: { reference: "resource:1" },
          })),
        },
      },
    });
    const enc = await encodeModel({ bundle });
    expect(enc.status).toBe(ST.OK);
    expect(enc.bytes.length).toBeLessThan(260);

    const dec = await decodePayload(enc.bytes);
    expect(dec.status).toBe(ST.OK);
    const conditions = dec.json.bundle.entry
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

  test("supports out-of-pack escape codings, custom displays, text-only concepts, pregnancy status+EDD, and non-https shlink", async () => {
    const eddEntry: Shc2IpsBundleEntry = {
      fullUrl: "resource:90",
      resource: {
        resourceType: "Observation",
        id: "90",
        status: "final",
        category: [{ coding: [{ system: OBS_CAT, code: "exam" }] }],
        code: { coding: [{ system: LOINC, code: "11778-8" }] },
        subject: { reference: "resource:1" },
        effectiveDateTime: "2026-03-15",
        valueDateTime: "2026-10-15",
      },
    };
    const bundle = makeClosedBundle({
      patient: { name: [{ family: "Escape", given: ["Test"] }], birthDate: "1992-07", gender: "female", identifier: undefined },
      author: { name: "OB Clinic", country: "" },
      date: "2026-01-01T00:00:00Z",
      sections: {
        "11450-4": {
          title: "Problem List",
          entries: [
            {
              resourceType: "Condition",
              category: [{ coding: [{ system: COND_CAT, code: "problem-list-item" }] }],
              code: { coding: [{ system: "http://example.org/local", code: "LOC-42", display: "Local diagnosis" }], text: "Custom text" },
              subject: { reference: "resource:1" },
            },
            {
              resourceType: "Condition",
              category: [{ coding: [{ system: COND_CAT, code: "problem-list-item" }] }],
              code: { coding: [{ system: SCT, code: "44054006", display: "T2DM (custom)" }] },
              subject: { reference: "resource:1" },
            },
            {
              resourceType: "Condition",
              category: [{ coding: [{ system: COND_CAT, code: "problem-list-item" }] }],
              code: { text: "Unstructured clinical finding" },
              subject: { reference: "resource:1" },
            },
          ],
        },
        "10162-6": {
          title: "History of Pregnancy",
          entries: [
            {
              resourceType: "Observation",
              status: "final",
              category: [{ coding: [{ system: OBS_CAT, code: "exam" }] }],
              code: { coding: [{ system: LOINC, code: "82810-3" }] },
              subject: { reference: "resource:1" },
              effectiveDateTime: "2026-03-15",
              valueCodeableConcept: { coding: [{ system: SCT, code: "77386006" }] },
              hasMember: [{ reference: "resource:90" }],
            },
          ],
        },
      },
      extraEntries: [eddEntry],
    });
    const shlink = {
      url: "http://localhost:8080/shl/dev",
      key: "dGVzdC1zaGxpbmtzLTMyLWJ5dGUta2V5LXZhbHVlLTA",
      flag: "U",
    };

    const enc = await encodeModel({ bundle, shlink });
    expect(enc.status).toBe(ST.OK);
    const dec = await decodePayload(enc.bytes);
    expect(dec.status).toBe(ST.OK);

    const reEnc = await encodeRaw(dec.bytes);
    expect(reEnc.status).toBe(ST.OK);
    expect(reEnc.bytes).toEqual(enc.bytes);

    const conds = dec.json.bundle.entry.map((e: any) => e.resource).filter((r: any) => r.resourceType === "Condition");
    expect(conds[0].code).toEqual({
      coding: [{ system: "http://example.org/local", code: "LOC-42", display: "Local diagnosis" }],
      text: "Custom text",
    });
    expect(conds[1].code.coding[0].display).toBe("T2DM (custom)");
    expect(conds[2].code).toEqual({ text: "Unstructured clinical finding" });
    expect(dec.json.shlink).toEqual(shlink);

    const pregObs = dec.json.bundle.entry.map((e: any) => e.resource).filter((r: any) => r.resourceType === "Observation");
    expect(pregObs).toHaveLength(2);
    expect(pregObs[0].hasMember).toEqual([{ reference: `resource:${pregObs[1].id}` }]);
    expect(pregObs[1].valueDateTime).toBe("2026-10-15");
  }, 180_000);

  test("round-trips Bundle.meta.tag SUBSETTED, Consent policy.uri + permit/deny provisions, clinical .notes (up to 1024 B), and MedicationRequest instance-order", async () => {
    const OBS_VAL = "http://terminology.hl7.org/CodeSystem/v3-ObservationValue" as const;
    const ACT_REASON = "http://terminology.hl7.org/CodeSystem/v3-ActReason";
    const CONSENT_ACTION = "http://terminology.hl7.org/CodeSystem/consentaction";
    const CONSENT_CAT = "http://terminology.hl7.org/CodeSystem/consentcategorycodes";
    const CONSENT_POLICY_RULE = "http://terminology.hl7.org/CodeSystem/v3-ActCode";
    const longNote = "Clinical summary note: " + "A".repeat(700); // > 512 B, <= 1024 B

    const devEntry: Shc2IpsBundleEntry = {
      fullUrl: "resource:95",
      resource: {
        resourceType: "Device",
        id: "95",
        type: { coding: [{ system: SCT, code: "14106009" }] },
        patient: { reference: "resource:1" },
      },
    };

    const bundle = makeClosedBundle({
      metaTag: [{ system: OBS_VAL, code: "SUBSETTED", display: "subsetted" }],
      sections: {
        "11450-4": {
          title: "Problem List",
          entries: [
            {
              resourceType: "Condition",
              clinicalStatus: { coding: [{ system: COND_CLIN, code: "active" }] },
              category: [{ coding: [{ system: COND_CAT, code: "problem-list-item" }] }],
              code: { coding: [{ system: SCT, code: "44054006" }] },
              subject: { reference: "resource:1" },
              note: [{ text: longNote }],
            },
          ],
        },
        "48765-2": {
          title: "Allergies and Intolerances",
          entries: [
            {
              resourceType: "AllergyIntolerance",
              clinicalStatus: { coding: [{ system: ALLERGY_CLIN, code: "active" }] },
              code: { coding: [{ system: SCT, code: "764146007" }] },
              patient: { reference: "resource:1" },
              note: [{ text: "Avoid all beta-lactams." }],
            },
          ],
        },
        "10160-0": {
          title: "Medication List",
          entries: [
            {
              resourceType: "MedicationStatement",
              status: "active",
              medicationCodeableConcept: { coding: [{ system: RXNORM, code: "861007" }] },
              subject: { reference: "resource:1" },
              _effectiveDateTime: { extension: DAR_UNKNOWN },
              note: [{ text: "Take with dinner." }],
            },
            {
              resourceType: "MedicationRequest",
              status: "active",
              intent: "instance-order",
              medicationCodeableConcept: { coding: [{ system: RXNORM, code: "314076" }] },
              subject: { reference: "resource:1" },
              authoredOn: "2026-04-01",
              note: [{ text: "Dispense 30-day supply." }],
            },
          ],
        },
        "11369-6": {
          title: "Immunizations",
          entries: [
            {
              resourceType: "Immunization",
              status: "completed",
              vaccineCode: { coding: [{ system: "http://hl7.org/fhir/sid/cvx", code: "208" }] },
              patient: { reference: "resource:1" },
              occurrenceDateTime: "2026-01-10",
              note: [{ text: "Left deltoid; no reaction." }],
            },
          ],
        },
        "47519-4": {
          title: "History of Procedures",
          entries: [
            {
              resourceType: "Procedure",
              status: "completed",
              code: { coding: [{ system: SCT, code: "773996000" }] },
              subject: { reference: "resource:1" },
              performedDateTime: "2025-11-20",
              note: [{ text: "Uncomplicated transfemoral access." }],
            },
          ],
        },
        "30954-2": {
          title: "Diagnostic Results",
          entries: [
            {
              resourceType: "Observation",
              status: "final",
              category: [{ coding: [{ system: OBS_CAT, code: "laboratory" }] }],
              code: { coding: [{ system: LOINC, code: "4548-4" }] },
              subject: { reference: "resource:1" },
              effectiveDateTime: "2026-04-01",
              performer: [{ extension: DAR_UNKNOWN }],
              valueQuantity: { value: 6.4, unit: "%", system: UCUM, code: "%" },
              note: [{ text: "Fasting sample confirmed." }],
            },
          ],
        },
        "46264-8": {
          title: "Medical Devices",
          entries: [
            {
              resourceType: "DeviceUseStatement",
              status: "active",
              subject: { reference: "resource:1" },
              _timingDateTime: { extension: DAR_UNKNOWN },
              device: { reference: "resource:95" },
              note: [{ text: "Interrogated every 6 months." }],
            },
          ],
        },
        "42348-3": {
          title: "Advance Directives",
          entries: [
            {
              resourceType: "Consent",
              status: "active",
              scope: { coding: [{ system: CONSENT_SCOPE, code: "adr" }] },
              category: [{ coding: [{ system: CONSENT_CAT, code: "acd" }] }],
              patient: { reference: "resource:1" },
              dateTime: "2026-02-01",
              policy: [{ uri: "https://example.org/policies/gdpr-opt-out" }],
              provision: {
                type: "deny",
                action: [{ coding: [{ system: CONSENT_ACTION, code: "disclose" }] }],
                purpose: [
                  { system: ACT_REASON, code: "HRESCH" },
                  { system: ACT_REASON, code: "HMARKT" },
                ],
              },
            },
            {
              resourceType: "Consent",
              status: "active",
              scope: { coding: [{ system: CONSENT_SCOPE, code: "adr" }] },
              category: [{ coding: [{ system: SCT, code: "143021000119109" }] }],
              patient: { reference: "resource:1" },
              dateTime: "2026-02-01",
              policyRule: { coding: [{ system: CONSENT_POLICY_RULE, code: "OPTIN" }] },
              provision: {
                type: "permit",
                purpose: [{ system: ACT_REASON, code: "TREAT" }],
              },
            },
          ],
        },
      },
      extraEntries: [devEntry],
    });

    const enc = await encodeModel({ bundle });
    expect(enc.status).toBe(ST.OK);
    const dec = await decodePayload(enc.bytes);
    expect(dec.status).toBe(ST.OK);

    // Bit-for-bit idempotence
    const reEnc = await encodeRaw(dec.bytes);
    expect(reEnc.status).toBe(ST.OK);
    expect(reEnc.bytes).toEqual(enc.bytes);

    // SUBSETTED tag preserved
    expect(dec.json.bundle.meta.tag).toEqual([{ system: OBS_VAL, code: "SUBSETTED", display: "subsetted" }]);

    const byType = (rt: string) =>
      dec.json.bundle.entry.map((e: any) => e.resource).filter((r: any) => r.resourceType === rt);

    // Notes preserved on all 8 clinical resource families (including >512 B note)
    expect(byType("Condition")[0].note).toEqual([{ text: longNote }]);
    expect(byType("AllergyIntolerance")[0].note).toEqual([{ text: "Avoid all beta-lactams." }]);
    expect(byType("MedicationStatement")[0].note).toEqual([{ text: "Take with dinner." }]);
    expect(byType("MedicationRequest")[0].note).toEqual([{ text: "Dispense 30-day supply." }]);
    expect(byType("MedicationRequest")[0].intent).toBe("instance-order");
    expect(byType("Immunization")[0].note).toEqual([{ text: "Left deltoid; no reaction." }]);
    expect(byType("Procedure")[0].note).toEqual([{ text: "Uncomplicated transfemoral access." }]);
    expect(byType("Observation")[0].note).toEqual([{ text: "Fasting sample confirmed." }]);
    expect(byType("DeviceUseStatement")[0].note).toEqual([{ text: "Interrogated every 6 months." }]);

    // Consents with policy.uri + deny + policyRule + permit preserved with canonical HL7 displays
    const consents = byType("Consent");
    expect(consents).toHaveLength(2);
    expect(consents[0].policy).toEqual([{ uri: "https://example.org/policies/gdpr-opt-out" }]);
    expect(consents[0].policyRule).toBeUndefined();
    expect(consents[0].provision).toEqual({
      type: "deny",
      action: [{ coding: [{ system: CONSENT_ACTION, code: "disclose", display: "Disclose" }] }],
      purpose: [
        { system: ACT_REASON, code: "HRESCH", display: "healthcare research" },
        { system: ACT_REASON, code: "HMARKT", display: "healthcare marketing" },
      ],
    });
    expect(consents[1].policy).toBeUndefined();
    expect(consents[1].policyRule).toEqual({
      coding: [{ system: CONSENT_POLICY_RULE, code: "OPTIN", display: "opt-in" }],
    });
    expect(consents[1].provision).toEqual({
      type: "permit",
      purpose: [{ system: ACT_REASON, code: "TREAT", display: "treatment" }],
    });

    // Strict fromBundle preserves everything with 0 clinicalUnmapped and valid idempotent round-trip
    const proj = fromBundle(dec.json.bundle, { strict: true });
    expect(proj.clinicalUnmapped).toEqual([]);
    const projEnc = await encodeModel(proj.model);
    expect(projEnc.status).toBe(ST.OK);
    const projDec = await decodePayload(projEnc.bytes);
    expect(projDec.status).toBe(ST.OK);
    const projReEnc = await encodeRaw(projDec.bytes);
    expect(projReEnc.status).toBe(ST.OK);
    expect(projReEnc.bytes).toEqual(projEnc.bytes);
  }, 180_000);

  test("rejects non-SUBSETTED Bundle.meta.tag, entry meta.tag, Consent violating ppc-1, and note >1024 B or note.authorString", async () => {
    const OBS_VAL = "http://terminology.hl7.org/CodeSystem/v3-ObservationValue";
    const badTagBundle: any = makeClosedBundle({});
    badTagBundle.meta.tag = [{ system: OBS_VAL, code: "OTHER" }];
    expect((await encodeModel({ bundle: badTagBundle })).status).toBe(ST.MALFORMED);

    const entryTagBundle: any = makeClosedBundle({});
    entryTagBundle.entry[1].resource.meta.tag = [{ system: OBS_VAL, code: "SUBSETTED", display: "subsetted" }];
    expect((await encodeModel({ bundle: entryTagBundle })).status).toBe(ST.MALFORMED);

    const ppc1Violation: any = makeClosedBundle({
      sections: {
        "42348-3": {
          title: "Advance Directives",
          entries: [
            {
              resourceType: "Consent",
              status: "active",
              scope: { coding: [{ system: CONSENT_SCOPE, code: "adr" }] },
              category: [{ coding: [{ system: SCT, code: "143021000119109" }] }],
              patient: { reference: "resource:1" },
            } as any,
          ],
        },
      },
    });
    expect((await encodeModel({ bundle: ppc1Violation })).status).toBe(ST.MALFORMED);

    const noteAuthorBundle: any = makeClosedBundle({
      sections: {
        "11450-4": {
          title: "Problem List",
          entries: [
            {
              resourceType: "Condition",
              category: [{ coding: [{ system: COND_CAT, code: "problem-list-item" }] }],
              code: { coding: [{ system: SCT, code: "44054006" }] },
              subject: { reference: "resource:1" },
              note: [{ text: "Note", authorString: "Dr. Smith" }],
            } as any,
          ],
        },
      },
    });
    expect((await encodeModel({ bundle: noteAuthorBundle })).status).toBe(ST.MALFORMED);

    const oversizeNoteBundle: any = makeClosedBundle({
      sections: {
        "11450-4": {
          title: "Problem List",
          entries: [
            {
              resourceType: "Condition",
              category: [{ coding: [{ system: COND_CAT, code: "problem-list-item" }] }],
              code: { coding: [{ system: SCT, code: "44054006" }] },
              subject: { reference: "resource:1" },
              note: [{ text: "X".repeat(1025) }],
            },
          ],
        },
      },
    });
    expect((await encodeModel({ bundle: oversizeNoteBundle })).status).toBe(ST.LIMIT);
  });

  test("BUDGET_STEPS apply within-resource narrowings cleanly and stamp SUBSETTED only on subsetting steps", async () => {
    const OBS_VAL = "http://terminology.hl7.org/CodeSystem/v3-ObservationValue";
    const stepById = (id: string) => {
      const s = BUDGET_STEPS.find((x) => x.id === id);
      expect(s).toBeDefined();
      return s!;
    };

    const bundle = makeClosedBundle({
      sections: {
        "11450-4": {
          title: "Problem List",
          entries: [
            {
              resourceType: "Condition",
              clinicalStatus: { coding: [{ system: COND_CLIN, code: "active" }] },
              category: [{ coding: [{ system: COND_CAT, code: "problem-list-item" }] }],
              code: {
                coding: [
                  { system: "urn:oid:1.2.246.537.6.1", code: "E11", display: "Local code" },
                  { system: SCT, code: "44054006", display: "Type 2 diabetes mellitus" },
                ],
                text: "Type 2 diabetes",
              },
              subject: { reference: "resource:1" },
              note: [{ text: "Well controlled on metformin." }],
            },
          ],
        },
        "11369-6": {
          title: "Immunizations",
          entries: [
            {
              resourceType: "Immunization",
              status: "completed",
              vaccineCode: { coding: [{ system: "http://hl7.org/fhir/sid/cvx", code: "208" }] },
              patient: { reference: "resource:1" },
              occurrenceDateTime: "2024-01-10",
              lotNumber: "LOT-OLD",
            },
            {
              resourceType: "Immunization",
              status: "completed",
              vaccineCode: { coding: [{ system: "http://hl7.org/fhir/sid/cvx", code: "208" }] },
              patient: { reference: "resource:1" },
              occurrenceDateTime: "2025-09-15",
              lotNumber: "LOT-NEW",
            },
          ],
        },
        "30954-2": {
          title: "Diagnostic Results",
          entries: [
            {
              resourceType: "Observation",
              status: "final",
              category: [{ coding: [{ system: OBS_CAT, code: "laboratory" }] }],
              code: { coding: [{ system: LOINC, code: "4548-4" }] },
              subject: { reference: "resource:1" },
              effectiveDateTime: "2026-03-10T10:15:00Z",
              performer: [{ extension: DAR_UNKNOWN }],
              valueQuantity: { value: 6.1, unit: "%", system: UCUM, code: "%" },
              referenceRange: [
                {
                  low: { value: 4.0, unit: "%", system: UCUM, code: "%" },
                  high: { value: 5.6, unit: "%", system: UCUM, code: "%" },
                  text: "Normal reference range 4.0-5.6%",
                },
              ],
              note: [{ text: "Lab note" }],
            },
            {
              resourceType: "Observation",
              status: "final",
              category: [{ coding: [{ system: OBS_CAT, code: "laboratory" }] }],
              code: { coding: [{ system: LOINC, code: "4548-4" }] },
              subject: { reference: "resource:1" },
              effectiveDateTime: "2023-01-10T08:00:00Z",
              performer: [{ extension: DAR_UNKNOWN }],
              valueQuantity: { value: 7.4, unit: "%", system: UCUM, code: "%" },
            },
          ],
        },
        "42348-3": {
          title: "Advance Directives",
          entries: [
            {
              resourceType: "Consent",
              status: "active",
              scope: { coding: [{ system: CONSENT_SCOPE, code: "adr" }] },
              category: [{ coding: [{ system: SCT, code: "143021000119109" }] }],
              patient: { reference: "resource:1" },
              dateTime: "2026-02-01T12:00:00Z",
              policy: [{ uri: "https://example.org/policies/adr-1" }],
            },
          ],
        },
      },
    });

    const runStep = (id: string, m: any) => {
      const res = stepById(id).apply(m);
      expect(res.changed, `step ${id} should change the bundle`).toBe(true);
      return res.model as any;
    };

    // Step 2: deduplicate-codings (lossless-semantic, does NOT stamp SUBSETTED)
    let cur = runStep("deduplicate-codings", { bundle });
    const cond1 = cur.bundle.entry.find((e: any) => e.resource.resourceType === "Condition").resource;
    expect(cond1.code.coding).toHaveLength(1);
    expect(cond1.code.coding[0].system).toBe(SCT);
    expect(cur.bundle.meta.tag).toBeUndefined();

    // Step 3: drop-coded-concept-text (lossless-semantic, does NOT stamp SUBSETTED)
    cur = runStep("drop-coded-concept-text", cur);
    const cond2 = cur.bundle.entry.find((e: any) => e.resource.resourceType === "Condition").resource;
    expect(cond2.code.text).toBeUndefined();
    expect(cur.bundle.meta.tag).toBeUndefined();

    // Step 4: drop-reference-range-text (lossless-semantic, keeps low/high)
    cur = runStep("drop-reference-range-text", cur);
    const obs1 = cur.bundle.entry.find((e: any) => e.resource.resourceType === "Observation").resource;
    expect(obs1.referenceRange[0].text).toBeUndefined();
    expect(obs1.referenceRange[0].low.value).toBe(4.0);
    expect(cur.bundle.meta.tag).toBeUndefined();

    // Step 5: drop-medication-notes drops .note across ALL clinical resources AND stamps SUBSETTED
    cur = runStep("drop-medication-notes", cur);
    expect(cur.bundle.entry.some((e: any) => e.resource.note !== undefined)).toBe(false);
    expect(cur.bundle.meta.tag).toEqual([{ system: OBS_VAL, code: "SUBSETTED", display: "subsetted" }]);

    // Step 6: drop-reference-range
    cur = runStep("drop-reference-range", cur);
    expect(cur.bundle.entry.find((e: any) => e.resource.resourceType === "Observation").resource.referenceRange).toBeUndefined();

    // Step 7: compact-metadata-and-dates truncates obs/consent dates, drops lotNumber & policy.uri (preserving ppc-1 via policyRule fallback)
    cur = runStep("compact-metadata-and-dates", cur);
    const obs2 = cur.bundle.entry.find((e: any) => e.resource.resourceType === "Observation").resource;
    expect(obs2.effectiveDateTime).toBe("2026-03-10");
    const consent = cur.bundle.entry.find((e: any) => e.resource.resourceType === "Consent").resource;
    expect(consent.dateTime).toBe("2026-02-01");
    expect(consent.policy).toBeUndefined();
    expect(consent.policyRule).toBeDefined();
    expect(cur.bundle.entry.filter((e: any) => e.resource.resourceType === "Immunization").every((e: any) => e.resource.lotNumber === undefined)).toBe(true);

    // Step 8: keep-latest-per-vaccine keeps only 2025-09-15 dose
    cur = runStep("keep-latest-per-vaccine", cur);
    const imms = cur.bundle.entry.filter((e: any) => e.resource.resourceType === "Immunization").map((e: any) => e.resource);
    expect(imms).toHaveLength(1);
    expect(imms[0].occurrenceDateTime).toBe("2025-09-15");

    // Step 9: keep-recent-labs-12m drops the 2023 lab
    cur = runStep("keep-recent-labs-12m", cur);
    const labs = cur.bundle.entry.filter((e: any) => e.resource.resourceType === "Observation").map((e: any) => e.resource);
    expect(labs).toHaveLength(1);
    expect(labs[0].effectiveDateTime).toBe("2026-03-10");

    // Final narrowed bundle encodes and round-trips cleanly through WASM
    const enc = await encodeModel(cur);
    expect(enc.status).toBe(ST.OK);
    const dec = await decodePayload(enc.bytes);
    expect(dec.status).toBe(ST.OK);
    const reEnc = await encodeRaw(dec.bytes);
    expect(reEnc.status).toBe(ST.OK);
    expect(reEnc.bytes).toEqual(enc.bytes);
  });
});

describe("ips-full adversarial fuzzing, canonicality, and zero-trap safety", () => {
  test("rejects invalid envelopes and non-conformant FHIR Bundles cleanly on shc_encode", async () => {
    const validBundle = makeClosedBundle({});
    const badInputs = [
      "{}",
      JSON.stringify(validBundle), // bare Bundle without { bundle } wrapper rejected
      JSON.stringify({ bundle: validBundle, extra: 1 }),
      '{"shlink":{"url":"https://x.test","key":"too-short"}}',
      '{"shlink":{"url":"https://x.test","key":"dGVzdC1zaGxpbmtzLTMyLWJ5dGUta2V5LXZhbHVlLTB"}}',
      '{"unknownField":123}',
      "not json at all",
      // con-4 violation: abatementDateTime with active clinicalStatus
      JSON.stringify({
        bundle: makeClosedBundle({
          sections: {
            "11450-4": {
              title: "Problem List",
              entries: [
                {
                  resourceType: "Condition",
                  clinicalStatus: { coding: [{ system: COND_CLIN, code: "active" }] },
                  category: [{ coding: [{ system: COND_CAT, code: "problem-list-item" }] }],
                  code: { text: "x" },
                  subject: { reference: "resource:1" },
                  abatementDateTime: "2025-01-01",
                },
              ],
            },
          },
        }),
      }),
      // Radiology YYYY-MM violation (ips-1)
      JSON.stringify({
        bundle: makeClosedBundle({
          sections: {
            "30954-2": {
              title: "Diagnostic Results",
              entries: [
                {
                  resourceType: "Observation",
                  status: "final",
                  category: [{ coding: [{ system: OBS_CAT, code: "imaging" }] }],
                  code: { text: "CXR" },
                  subject: { reference: "resource:1" },
                  effectiveDateTime: "2026-04",
                  performer: [{ extension: DAR_UNKNOWN }],
                  valueString: "Clear",
                },
              ],
            },
          },
        }),
      }),
    ];
    for (const s of badInputs) {
      const res = await encodeRaw(new TextEncoder().encode(s));
      expect(res.status).not.toBe(ST.OK);
    }
  });

  test("open-world zero-coercion lossless mode round-trips upstream HL7 IPS with extra extensions & resources verbatim", async () => {
    const upstreamIpsBundle = {
      resourceType: "Bundle",
      id: "upstream-ips-open-world-1",
      meta: {
        profile: ["http://hl7.org/fhir/uv/ips/StructureDefinition/Bundle-uv-ips"],
        lastUpdated: "2026-04-06T12:00:00Z",
      },
      identifier: { system: "urn:ietf:rfc:3986", value: "urn:uuid:11111111-2222-4333-8444-555555555555" },
      type: "document",
      timestamp: "2026-04-06T12:00:00Z",
      entry: [
        {
          fullUrl: "urn:uuid:comp-001",
          resource: {
            resourceType: "Composition",
            id: "comp-001",
            status: "final",
            type: { coding: [{ system: LOINC, code: "60591-5", display: "Patient summary Document" }] },
            subject: { reference: "urn:uuid:pat-001", display: "Alex Rivera" },
            date: "2026-04-06T12:00:00Z",
            author: [{ reference: "urn:uuid:prac-001", display: "Dr. Gregory House" }],
            title: "Upstream Open-World IPS",
            section: [
              {
                title: "Plan of Care",
                code: { coding: [{ system: LOINC, code: "18776-5", display: "Plan of care note" }] },
                text: { status: "additional", div: '<div xmlns="http://www.w3.org/1999/xhtml">Follow up in 3 months</div>' },
              },
            ],
          },
        },
        {
          fullUrl: "urn:uuid:pat-001",
          resource: {
            resourceType: "Patient",
            id: "pat-001",
            extension: [
              { url: "http://hl7.org/fhir/StructureDefinition/patient-birthPlace", valueAddress: { city: "Helsinki", country: "FI" } },
            ],
            name: [{ family: "Rivera", given: ["Alex"], prefix: ["Mx."] }],
            telecom: [{ system: "phone", value: "+1-555-0199", use: "mobile" }],
            gender: "other",
            birthDate: "1985-07-22",
          },
        },
        {
          fullUrl: "urn:uuid:prac-001",
          resource: {
            resourceType: "Practitioner",
            id: "prac-001",
            identifier: [{ system: "http://hl7.org/fhir/sid/us-npi", value: "1234567890" }],
            name: [{ family: "House", given: ["Gregory"], prefix: ["Dr."] }],
          },
        },
        {
          fullUrl: "urn:uuid:img-001",
          resource: {
            resourceType: "ImagingStudy",
            id: "img-001",
            status: "available",
            subject: { reference: "urn:uuid:pat-001" },
            description: "Chest CT without contrast",
          },
        },
      ],
    };

    const enc = await encodeModel({ bundle: upstreamIpsBundle });
    expect(enc.status).toBe(ST.OK);
    expect(enc.memoryBytes).toBeLessThanOrEqual(64 * 1024 * 1024);

    const dec = await decodePayload(enc.bytes);
    expect(dec.status).toBe(ST.OK);
    expect(dec.memoryBytes).toBeLessThanOrEqual(64 * 1024 * 1024);
    expect(isDeepStrictEqual(dec.json.bundle, upstreamIpsBundle)).toBe(true);

    // Bit-for-bit idempotence in open-world mode as well
    const reEnc = await encodeRaw(dec.bytes);
    expect(reEnc.status).toBe(ST.OK);
    expect(reEnc.bytes).toEqual(enc.bytes);
  }, 180_000);

  test("rejects 250+ malformed, truncated, bit-flipped, and random payloads with 0 WASM traps", async () => {
    const validPayloads = await Promise.all(EXAMPLE_NAMES.map(async (n) => (await encodeModel(loadExample(n))).bytes));
    let tested = 0;

    for (const bad of [
      new Uint8Array([]),
      new Uint8Array([0x00]),
      new Uint8Array([0x01]),
      new Uint8Array([0x03, 0x00]),
      new Uint8Array([0x0c, 0x00]),
      new Uint8Array([0x10, 0x00]),
      new Uint8Array([0xff, 0xff, 0xff, 0xff]),
    ]) {
      const r = await decodePayload(bad);
      expect(r.status).not.toBe(ST.OK);
      tested++;
    }

    {
      const minShl = (await encodeModel({
        shlink: {
          url: "https://a.b",
          key: "dGVzdC1zaGxpbmtzLTMyLWJ5dGUta2V5LXZhbHVlLTA",
        },
      })).bytes;
      expect(minShl[0]).toBe(0x80);
      const extra = new Uint8Array(minShl.length + 1);
      extra.set(minShl);
      extra[minShl.length] = 0x00;
      expect((await decodePayload(extra)).status).toBe(ST.MALFORMED);
      tested++;
    }

    for (const vp of validPayloads) {
      for (let len = 1; len < vp.length; len += Math.max(1, Math.floor(vp.length / 20))) {
        const r = await decodePayload(vp.subarray(0, len));
        expect(r.status).not.toBe(ST.OK);
        tested++;
      }
      const extra = new Uint8Array(vp.length + 1);
      extra.set(vp);
      extra[vp.length] = 0x00;
      expect((await decodePayload(extra)).status).not.toBe(ST.OK);
      tested++;
    }

    let seed = 0x9e3779b9;
    const nextByte = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return (seed >>> 24) & 0xff;
    };
    for (let i = 0; i < 120; i++) {
      const len = 1 + (nextByte() % 180);
      const buf = new Uint8Array(len);
      buf[0] = i % 3 === 0 ? 0x09 : i % 3 === 1 ? 0x05 : i % 3 === 2 ? 0x80 : nextByte();
      for (let j = 1; j < len; j++) buf[j] = nextByte();
      const r = await decodePayload(buf);
      expect([ST.OK, ST.MALFORMED, ST.UNSUPPORTED, ST.LIMIT]).toContain(r.status);
      tested++;
    }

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
  }, 120_000);
});

describe("ips-full Rule A/C pocket-card upgrades & Stage 1 safety gate", () => {
  test("round-trips Procedure._performedDateTime (DAR unknown) and Consent.provision.code[] with optional provision.type", async () => {
    const CONSENT_CAT = "http://terminology.hl7.org/CodeSystem/consentcategorycodes";
    const bundle = makeClosedBundle({
      sections: {
        "47519-4": {
          title: "History of Procedures",
          entries: [
            {
              resourceType: "Procedure",
              status: "completed",
              code: { coding: [{ system: SCT, code: "36969009", display: "Placement of stent in coronary artery" }] },
              subject: { reference: "resource:1" },
              _performedDateTime: { extension: DAR_UNKNOWN },
            },
          ],
        },
        "42348-3": {
          title: "Advance Directives",
          entries: [
            {
              resourceType: "Consent",
              status: "active",
              scope: { coding: [{ system: CONSENT_SCOPE, code: "adr" }] },
              category: [{ coding: [{ system: CONSENT_CAT, code: "dnr" }] }],
              patient: { reference: "resource:1" },
              dateTime: "2021-09-01",
              policyRule: { text: "Advance directive on file" },
              provision: {
                code: [{ coding: [{ system: SCT, code: "304253006", display: "Not for resuscitation" }] }],
              },
            },
            {
              resourceType: "Consent",
              status: "active",
              scope: { coding: [{ system: CONSENT_SCOPE, code: "adr" }] },
              category: [{ coding: [{ system: CONSENT_CAT, code: "acd" }] }],
              patient: { reference: "resource:1" },
              policy: [{ uri: "https://example.org/policies/dnr-deny" }],
              provision: {
                type: "deny",
                code: [{ coding: [{ system: SCT, code: "304253006" }] }],
              },
            },
          ],
        },
      },
    });

    const enc = await encodeModel({ bundle });
    expect(enc.status).toBe(ST.OK);
    const dec = await decodePayload(enc.bytes);
    expect(dec.status).toBe(ST.OK);

    // Bit-for-bit idempotence
    const reEnc = await encodeRaw(dec.bytes);
    expect(reEnc.status).toBe(ST.OK);
    expect(reEnc.bytes).toEqual(enc.bytes);

    const procs = dec.json.bundle.entry.map((e: any) => e.resource).filter((r: any) => r.resourceType === "Procedure");
    expect(procs).toHaveLength(1);
    expect(procs[0].performedDateTime).toBeUndefined();
    expect(procs[0]._performedDateTime).toEqual({ extension: DAR_UNKNOWN });

    const consents = dec.json.bundle.entry.map((e: any) => e.resource).filter((r: any) => r.resourceType === "Consent");
    expect(consents).toHaveLength(2);
    expect(consents[0].provision).toEqual({
      code: [{ coding: [{ system: SCT, code: "304253006", display: "Not for resuscitation" }] }],
    });
    expect(consents[0].provision.type).toBeUndefined();
    expect(consents[1].provision).toEqual({
      type: "deny",
      code: [{ coding: [{ system: SCT, code: "304253006", display: "Not for resuscitation" }] }],
    });

    // Strict fromBundle projection returns 0 clinicalUnmapped and valid idempotent round-trip
    const proj = fromBundle(dec.json.bundle, { strict: true });
    expect(proj.clinicalUnmapped).toEqual([]);
    const projEnc = await encodeModel(proj.model);
    expect(projEnc.status).toBe(ST.OK);
    const projDec = await decodePayload(projEnc.bytes);
    expect(projDec.status).toBe(ST.OK);
    const projReEnc = await encodeRaw(projDec.bytes);
    expect(projReEnc.status).toBe(ST.OK);
    expect(projReEnc.bytes).toEqual(projEnc.bytes);

    // Empty Consent.provision ({}) must be rejected
    const emptyProvBundle: any = makeClosedBundle({
      sections: {
        "42348-3": {
          title: "Advance Directives",
          entries: [
            {
              resourceType: "Consent",
              status: "active",
              scope: { coding: [{ system: CONSENT_SCOPE, code: "adr" }] },
              category: [{ coding: [{ system: CONSENT_CAT, code: "dnr" }] }],
              patient: { reference: "resource:1" },
              policyRule: { text: "Advance directive on file" },
              provision: {} as any,
            },
          ],
        },
      },
    });
    expect((await encodeModel({ bundle: emptyProvBundle })).status).toBe(ST.MALFORMED);
  }, 180_000);

  test("fromBundle fails closed on modifierExtension & safety-critical extensions, and honestly accounts for timing.repeat, abatement, flag-priority, and Practitioner author", async () => {
    const baseBundle: any = {
      resourceType: "Bundle",
      type: "document",
      timestamp: "2026-04-06T00:00:00Z",
      entry: [
        {
          fullUrl: "urn:uuid:comp",
          resource: {
            resourceType: "Composition",
            status: "final",
            type: { coding: [{ system: LOINC, code: "60591-5" }] },
            subject: { reference: "urn:uuid:pat" },
            date: "2026-04-06",
            author: [{ reference: "urn:uuid:prac" }],
            title: "IPS",
          },
        },
        {
          fullUrl: "urn:uuid:pat",
          resource: {
            resourceType: "Patient",
            name: [{ family: "Smith", given: ["Alex"] }],
            gender: "female",
            birthDate: "1980-01-01",
          },
        },
        {
          fullUrl: "urn:uuid:prac",
          resource: {
            resourceType: "Practitioner",
            name: [{ family: "House", given: ["Gregory"], prefix: ["Dr."] }],
            telecom: [{ system: "phone", value: "555-0100" }],
          },
        },
        {
          fullUrl: "urn:uuid:alg",
          resource: {
            resourceType: "AllergyIntolerance",
            clinicalStatus: { coding: [{ system: ALLERGY_CLIN, code: "resolved" }] },
            code: { coding: [{ system: SCT, code: "764146007", display: "Penicillin" }] },
            patient: { reference: "urn:uuid:pat" },
            extension: [
              { url: "http://hl7.org/fhir/StructureDefinition/allergyintolerance-abatement", valueDateTime: "2020-01-01" },
            ],
          },
        },
        {
          fullUrl: "urn:uuid:med",
          resource: {
            resourceType: "MedicationStatement",
            status: "active",
            medicationCodeableConcept: { coding: [{ system: RXNORM, code: "861007" }] },
            subject: { reference: "urn:uuid:pat" },
            dosage: [
              {
                timing: { repeat: { count: 1, periodUnit: "d" } },
                route: { coding: [{ system: "http://standardterms.edqm.eu", code: "20053000" }] },
              },
            ],
          },
        },
        {
          fullUrl: "urn:uuid:flag",
          resource: {
            resourceType: "Flag",
            status: "active",
            code: { coding: [{ system: SCT, code: "129839007", display: "At risk for falls" }] },
            subject: { reference: "urn:uuid:pat" },
            extension: [
              {
                url: "http://hl7.org/fhir/StructureDefinition/flag-priority",
                valueCodeableConcept: { coding: [{ system: "http://hl7.org/fhir/flag-priority-code", code: "PH", display: "High priority" }] },
              },
            ],
          },
        },
        {
          fullUrl: "urn:uuid:proc",
          resource: {
            resourceType: "Procedure",
            status: "completed",
            code: { coding: [{ system: SCT, code: "36969009", display: "Placement of stent in coronary artery" }] },
            subject: { reference: "urn:uuid:pat" },
            _performedDateTime: { extension: DAR_UNKNOWN },
          },
        },
      ],
    };

    const res = fromBundle(baseBundle);
    // timing.repeat projected into dosage.text AND explicitly logged in clinicalUnmapped
    const bundleModel = "bundle" in res.model ? res.model.bundle : undefined;
    const med = bundleModel?.entry.find((e) => e.resource.resourceType === "MedicationStatement")?.resource as any;
    expect(med.dosage?.[0]?.text).toBe("1x per d");
    expect(res.clinicalUnmapped.some((u) => u.resourceType === "MedicationStatement" && u.path === "dosage[0].timing.repeat")).toBe(true);
    // allergyintolerance-abatement logged explicitly
    expect(res.clinicalUnmapped.some((u) => u.resourceType === "AllergyIntolerance" && Boolean(u.path?.includes("allergyintolerance-abatement")))).toBe(true);
    // flag-priority logged explicitly
    expect(res.clinicalUnmapped.some((u) => u.resourceType === "Flag" && Boolean(u.path?.includes("flag-priority")))).toBe(true);
    // Practitioner author flattening logged explicitly
    expect(res.clinicalUnmapped.some((u) => u.resourceType === "Practitioner" && u.path === "author")).toBe(true);
    // Procedure with DAR unknown rescued with 0 unmapped on Procedure
    expect(res.clinicalUnmapped.some((u) => u.resourceType === "Procedure")).toBe(false);
    const enc = await encodeModel(res.model);
    expect(enc.status).toBe(ST.OK);

    // Stage 1 safety gate: modifierExtension throws FromBundleSafetyError
    const modExtBundle = structuredClone(baseBundle);
    modExtBundle.entry[3].resource.modifierExtension = [{ url: "http://example.org/ext/negated", valueBoolean: true }];
    expect(() => fromBundle(modExtBundle)).toThrow(FromBundleSafetyError);

    // Stage 1 safety gate: default safety-critical extension (allergyintolerance-certainty) throws FromBundleSafetyError
    const safetyExtBundle = structuredClone(baseBundle);
    safetyExtBundle.entry[3].resource.extension.push({
      url: "http://hl7.org/fhir/StructureDefinition/allergyintolerance-certainty",
      valueCodeableConcept: { coding: [{ code: "unlikely" }] },
    });
    expect(() => fromBundle(safetyExtBundle)).toThrow(FromBundleSafetyError);
  });
});
